//! One encrypted remote document per account. Keep each device's contribution
//! independent, so that a late laptop cannot overwrite another PC's snapshot.
use crate::records;
use serde_json::{Map, Value, json};
use std::{
    borrow::Cow,
    collections::{BTreeSet, HashSet},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const SYNCABLE: [&str; 5] = ["bookmarks", "history", "settings", "tabs", "extensions"];
fn validate_categories(input: &Value, categories: &BTreeSet<&str>) -> Result<(), String> {
    for &key in categories {
        if let Some(value) = input.get(key)
            && ((key == "settings" && !value.is_object())
                || (key != "settings" && !value.is_array()))
        {
            return Err(format!("Format invalide pour {key}."));
        }
    }
    Ok(())
}

// Earlier documents only have a device timestamp. Freeze that value for each
// existing category before a change to an unrelated category updates "at".
fn revision(entry: &Value, category: &str) -> u64 {
    entry["versions"][category]
        .as_u64()
        .or_else(|| entry["at"].as_u64())
        .unwrap_or(0)
}

// The source rows stay alive throughout the merge. Keep keys as references
// and copy only the distinct rows that actually go back to the extension.
#[derive(PartialEq, Eq, Hash)]
enum RowKey<'a> {
    Field(&'a Value),
    Bookmark([&'a Value; 3]),
}
fn row_key<'a>(category: &str, row: &'a Value) -> RowKey<'a> {
    match category {
        "tabs" | "history" if row["url"].is_string() => RowKey::Field(&row["url"]),
        "extensions" if row["id"].is_string() => RowKey::Field(&row["id"]),
        // A rename retires precisely the old title. Different simultaneous
        // titles are independent until the user resolves that conflict.
        "bookmarks" if row["path"].is_array() => {
            RowKey::Bookmark([&row["path"], &row["url"], &row["title"]])
        }
        // Preserve the equality of legacy array-shaped keys and typed rows.
        "bookmarks" if row.as_array().is_some_and(|v| v.len() == 3) => {
            RowKey::Bookmark([&row[0], &row[1], &row[2]])
        }
        _ => RowKey::Field(row),
    }
}

fn row_digest(category: &str, row: &Value) -> String {
    let fields = if category == "bookmarks" {
        json!([row["path"], row["url"], row["title"]])
    } else {
        json!([row["url"]])
    };
    sillage_cloud::change_digest(fields.to_string().as_bytes())
}

fn markers(group: &Value, category: &str) -> Result<BTreeSet<String>, String> {
    let Some(list) = group.get(category) else {
        return Ok(BTreeSet::new());
    };
    let invalid = "Marqueurs de retrait invalides.";
    list.as_array()
        .ok_or(invalid)?
        .iter()
        .map(|value| {
            value
                .as_str()
                .filter(|s| {
                    s.len() == 64
                        && s.bytes()
                            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                })
                .map(str::to_owned)
                .ok_or_else(|| invalid.into())
        })
        .collect()
}

// An empty local snapshot is not a request to erase a category. Only explicit
// removals transmitted by the extension may retire matching revisions.
fn apply_removals(
    doc: &mut Cow<'_, Value>,
    local: &mut Cow<'_, Value>,
    active: &BTreeSet<&str>,
) -> Result<Value, String> {
    let mut reply = json!({});
    for cat in ["bookmarks", "history"]
        .into_iter()
        .filter(|c| active.contains(c))
    {
        if doc.get("changes").is_some_and(|v| !v.is_object()) {
            return Err("Historique des retraits illisible.".into());
        }
        let mut removed = markers(&doc["changes"], cat)?;
        let newly_removed = markers(&local["changes"], cat)?;
        let restored = markers(&local["restored"], cat)?;
        if !restored.is_empty() {
            let present: BTreeSet<_> = local[cat]
                .as_array()
                .ok_or("Liste incomplète.")?
                .iter()
                .map(|v| row_digest(cat, v))
                .collect();
            for key in restored.intersection(&present) {
                removed.remove(key);
            }
        }
        removed.extend(newly_removed);
        if !removed.is_empty() {
            let prune = |entries: &mut Vec<Value>| {
                entries.retain(|row| !removed.contains(&row_digest(cat, row)))
            };
            if let Some(items) = local.to_mut()[cat].as_array_mut() {
                prune(items);
            }
            if let Some(devices) = doc.to_mut()["devices"].as_object_mut() {
                for device in devices.values_mut() {
                    if let Some(items) = device
                        .get_mut("content")
                        .and_then(|v| v.get_mut(cat))
                        .and_then(Value::as_array_mut)
                    {
                        prune(items);
                    }
                }
            }
        }
        reply[cat] = json!(removed);
        if (!removed.is_empty() || doc["changes"].get(cat).is_some())
            && doc["changes"][cat] != reply[cat]
        {
            doc.to_mut()["changes"][cat] = reply[cat].clone();
        }
    }
    Ok(reply)
}

// Keep an unchanged remote document borrowed, including its inactive categories.
// Only an actual local edit, a deletion or a vault operation needs a private copy.
fn reconcile_into(
    cloud: &mut Cow<'_, Value>,
    id: Uuid,
    snapshot: &Value,
    active: &BTreeSet<&str>,
    now: u64,
) -> Result<Value, String> {
    let key = id.to_string();
    if cloud.is_null() {
        *cloud = Cow::Owned(json!({"format":1,"devices":{}}));
    }
    if cloud["format"] != 1 {
        return Err("Format distant incompatible, copie conservée.".into());
    }
    let devices = cloud["devices"]
        .as_object()
        .ok_or("Sauvegarde illisible.")?;
    if devices.values().any(|entry| {
        !entry["content"].is_object()
            || entry
                .get("versions")
                .is_some_and(|versions| !versions.is_object())
    }) {
        return Err("Historique des versions illisible. Copie distante préservée.".into());
    }
    validate_categories(snapshot, active)?;
    let old = devices.get(&key);
    let mut updates = Vec::new();
    let mut inbound = Map::new();
    for &cat in active {
        let current = snapshot
            .get(cat)
            .ok_or("Lecture de la catégorie incomplète.")?;
        let previous = old.and_then(|v| v["content"].get(cat));
        let local_rev = old.map_or(0, |v| revision(v, cat));
        let mut peers: Vec<_> = devices
            .iter()
            .filter(|(device, _)| **device != key)
            .filter_map(|(_, entry)| entry["content"].get(cat).map(|v| (revision(entry, cat), v)))
            .collect();
        peers.sort_by_key(|(rev, _)| std::cmp::Reverse(*rev));
        let latest_rev = peers
            .first()
            .map_or(local_rev, |(rev, _)| (*rev).max(local_rev));
        let mut adopted = None;
        if cat == "settings" {
            if peers.iter().any(|(_, v)| !v.is_object()) {
                return Err("Paramètres distants invalides.".into());
            }
            if let Some((rev, remote)) = peers
                .into_iter()
                .find(|(_, v)| v.as_object().is_some_and(|s| !s.is_empty()))
            {
                // A local edit (including the first sync of a configured PC)
                // wins over older copies. An empty PC can always import.
                let bootstrap = current.as_object().is_some_and(Map::is_empty);
                if current == remote {
                    // Acknowledging an import must not publish another edit.
                    adopted = Some(rev);
                } else if bootstrap || (previous == Some(current) && rev > local_rev) {
                    inbound.insert(cat.to_owned(), remote.clone());
                }
            }
        } else {
            // Most recent copy wins within each category. Preserve the order
            // inside a device and deduplicate before the native message limit.
            let mut rows = Vec::new();
            let mut seen = HashSet::new();
            for (_, peer) in peers {
                for row in peer.as_array().ok_or("Liste distante invalide.")? {
                    if seen.insert(row_key(cat, row)) {
                        rows.push(row.clone());
                    }
                }
            }
            if !rows.is_empty() {
                inbound.insert(cat.to_owned(), Value::Array(rows));
            }
        }
        if previous != Some(current) {
            let next = match adopted {
                Some(rev) => rev,
                None => now.max(
                    latest_rev
                        .checked_add(1)
                        .ok_or("Version distante invalide.")?,
                ),
            };
            updates.push((cat, next, current));
        }
    }
    if !updates.is_empty() {
        // Inactive categories remain untouched. Only an explicit delete may
        // remove their previously stored copies.
        let devices = cloud.to_mut()["devices"]
            .as_object_mut()
            .ok_or("Sauvegarde illisible.")?;
        let local = devices.entry(key).or_insert_with(|| json!({"content":{}}));
        // Freeze old timestamps only if a write will change the device time.
        if let Some(fields) = local["content"].as_object() {
            for field in fields.keys().cloned().collect::<Vec<_>>() {
                local["versions"][&field] = json!(revision(local, &field));
            }
        }
        for (cat, next, current) in updates {
            local["versions"][cat] = json!(next);
            local["content"][cat] = current.clone();
        }
        local["at"] = json!(now);
    }
    Ok(Value::Object(inbound))
}

pub fn exchange(root: &Path, id: Uuid, cmd: &Value) -> Result<Value, String> {
    exchange_using(root, id, cmd, sillage_cloud::handle)
}

// Validate the exact wire size before any commit without materialising a
// second copy of the peer response. Stop serialising at the transfer limit.
fn fits_transfer(value: &Value, bytes: usize) -> bool {
    struct Budget(usize);
    impl std::io::Write for Budget {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(data.len())
                .ok_or(std::io::ErrorKind::FileTooLarge)?;
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(Budget(bytes), value).is_ok()
}

fn exchange_using(
    root: &Path,
    id: Uuid,
    cmd: &Value,
    mut transport: impl FnMut(&Path, &Value) -> Result<Value, String>,
) -> Result<Value, String> {
    let provider = cmd["provider"]
        .as_str()
        .filter(|s| ["google", "microsoft", "folder", "folder2"].contains(s))
        .ok_or("Compte non reconnu.")?;
    if matches!(provider, "folder" | "folder2" | "google") && !cmd["binding"].is_string() {
        return Err("Sélectionnez de nouveau le compte ou le dossier avant tout échange.".into());
    }
    let selected: BTreeSet<_> = cmd["categories"]
        .as_array()
        .ok_or("Catégories manquantes.")?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    if records::KINDS.iter().any(|k| cmd["data"].get(*k).is_some()) {
        return Err("Le coffre doit être lu directement par RustChrome.".into());
    }
    let active: BTreeSet<_> = selected
        .iter()
        .copied()
        .filter(|s| SYNCABLE.contains(s))
        .collect();
    let private: Vec<_> = records::KINDS
        .into_iter()
        .filter(|s| selected.contains(s))
        .collect();
    if (active.is_empty() && private.is_empty())
        || active.iter().any(|k| cmd["data"].get(*k).is_none())
    {
        return Err("Aucune donnée sélectionnée ou lecture incomplète.".into());
    }
    let request = |op| {
        let mut request = json!({"op":op,"provider":provider,"profile":id});
        if let Some(binding) = cmd.get("binding").filter(|v| !v.is_null()) {
            request["binding"] = binding.clone();
        }
        request
    };
    let fetched = transport(root, &request("pull"))?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Horloge incorrecte.")?
        .as_secs();
    let mut doc = Cow::Borrowed(&fetched["data"]);
    if doc.is_null() {
        doc = Cow::Owned(json!({"format":1,"devices":{}}));
    }
    if doc["format"] != 1 || !doc["devices"].is_object() {
        return Err("Format distant incompatible. Copie conservée.".into());
    }
    let mut local = Cow::Borrowed(&cmd["data"]);
    let markers = apply_removals(&mut doc, &mut local, &active)?;
    let mut peer = reconcile_into(&mut doc, id, &local, &active, now)?;
    drop(local);
    if markers.as_object().is_some_and(|m| !m.is_empty()) {
        peer["changes"] = markers;
    }
    if !fits_transfer(&peer, 940_000) {
        return Err("Trop de données sur les autres PC. Réduisez la sélection.".into());
    }
    let mut pending = Vec::new();
    for kind in private {
        pending.push(records::prepare(root, id, kind, doc.to_mut())?);
    }
    if let Cow::Owned(doc) = doc
        && doc != fetched["data"]
    {
        let mut push = request("push");
        push["version"] = fetched["version"].clone();
        push["data"] = doc;
        transport(root, &push)?;
    }
    for vault in pending {
        vault.commit()?;
    }
    Ok(peer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_limit_counts_escaped_and_utf8_bytes_exactly() {
        for value in [
            json!({"é":["\n", "é", "abc", 9, null, "\\"]}),
            json!({"title":"a".repeat(940_000)}),
        ] {
            let size = value.to_string().len();
            assert!(fits_transfer(&value, size));
            assert!(!fits_transfer(&value, size - 1));
            assert_eq!(fits_transfer(&value, 940_000), size <= 940_000);
        }
    }

    fn reconcile(
        doc: &Value,
        id: Uuid,
        snapshot: &Value,
        active: &BTreeSet<&str>,
        now: u64,
    ) -> Result<(Value, Value), String> {
        let mut cloud = Cow::Borrowed(doc);
        let incoming = reconcile_into(&mut cloud, id, snapshot, active, now)?;
        Ok((cloud.into_owned(), incoming))
    }

    fn merge_removals(
        doc: &mut Value,
        local: &mut Value,
        active: &BTreeSet<&str>,
    ) -> Result<Value, String> {
        let mut remote = Cow::Borrowed(&*doc);
        let mut snapshot = Cow::Borrowed(&*local);
        let reply = apply_removals(&mut remote, &mut snapshot, active)?;
        if let Cow::Owned(value) = remote {
            *doc = value;
        }
        if let Cow::Owned(value) = snapshot {
            *local = value;
        }
        Ok(reply)
    }

    #[test]
    fn unchanged_snapshots_stay_borrowed_until_an_edit() {
        let id = Uuid::new_v4();
        let active = BTreeSet::from(["history"]);
        let content = json!({"history":[{"url":"https://test.invalid/"}]});
        let mut prior = json!({"format":1,"devices":{},"changes":{"history":[]}});
        prior["devices"][id.to_string()] = json!({"at":7,"content":content});
        let mut doc = Cow::Borrowed(&prior);
        let mut local = Cow::Borrowed(&content);
        apply_removals(&mut doc, &mut local, &active).unwrap();
        reconcile_into(&mut doc, id, &local, &active, 9).unwrap();
        assert!(matches!(doc, Cow::Borrowed(_)));
        assert!(matches!(local, Cow::Borrowed(_)));
        let change = json!({"history":[{"url":"https://updated.invalid/"}]});
        reconcile_into(&mut doc, id, &change, &active, 10).unwrap();
        assert!(matches!(doc, Cow::Owned(_)));
        assert_eq!(doc["devices"][id.to_string()]["content"], change);
        assert_eq!(prior["devices"][id.to_string()]["content"], content);
    }
    #[test]
    fn two_profiles_exchange_encrypted_bookmarks_and_removals_through_a_chosen_folder() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("app");
        let share = temp.path().join("partage");
        std::fs::create_dir(&share).unwrap();
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let first =
            sillage_cloud::bind_selected_folder(&app, &a.to_string(), "folder", &share).unwrap();
        assert_eq!(first["hasKey"], true);
        assert_eq!(first["needsKey"], false);
        let key = sillage_cloud::handle(
            &app,
            &json!({"op":"recovery","provider":"folder","profile":a}),
        )
        .unwrap();
        let bookmark = json!({"title":"Sillage été","path":["Été"],"url":"https://example.com/"});
        let visit = json!({"url":"https://example.com/","lastVisitTime":10});
        let old = json!({"bookmarks":[bookmark],"history":[visit]});
        let empty = json!({"bookmarks":[],"history":[]});
        let sync = |id, data: &Value| {
            let provider = if id == a { "folder" } else { "folder2" };
            exchange(
                &app,
                id,
                &json!({
                    "provider": provider, "op":"sync", "binding":first["binding"],
                    "categories":["bookmarks","history"], "data":data
                }),
            )
        };
        assert_eq!(sync(a, &old).unwrap(), json!({"changes":empty}));
        let second =
            sillage_cloud::bind_selected_folder(&app, &b.to_string(), "folder2", &share).unwrap();
        assert_eq!(second["needsKey"], true);
        assert_eq!(second["binding"], first["binding"]);
        assert!(sync(b, &empty).is_err());
        let restore = |value: &Value| {
            sillage_cloud::handle(
                &app,
                &json!({"op":"restore","provider":"folder2","profile":b,"key":value}),
            )
        };
        assert!(restore(&json!("clé factice")).is_err());
        assert_eq!(restore(&key["key"]).unwrap()["hasKey"], true);
        let mut expected = old.clone();
        expected["changes"] = empty.clone();
        assert_eq!(sync(b, &empty).unwrap(), expected);
        let bookmark_digest = row_digest("bookmarks", &bookmark);
        // Web Crypto SHA-256 of JSON.stringify([path, url, title]) as UTF-8.
        assert_eq!(
            bookmark_digest,
            "268fdaefe24651b99fac57c75eb9c9139d59969a76c5e5a85695896f824b1ec3"
        );
        let changes =
            json!({"bookmarks":[bookmark_digest],"history":[row_digest("history", &visit)]});
        let mut renamed = bookmark.clone();
        renamed["title"] = json!("Nouveau nom");
        let update = json!({"bookmarks":[renamed],"history":[],"changes":changes});
        assert_eq!(sync(b, &update).unwrap(), json!({"changes":changes}));
        // A late PC must not bring back stale entries after an explicit deletion.
        assert_eq!(
            sync(a, &old).unwrap(),
            json!({"bookmarks":[renamed],"changes":changes})
        );
        let stored =
            sillage_cloud::handle(&app, &json!({"op":"pull","provider":"folder","profile":a}))
                .unwrap();
        for device in stored["data"]["devices"].as_object().unwrap().values() {
            assert_eq!(device["content"]["history"], json!([]));
            assert!(
                !device["content"]["bookmarks"]
                    .as_array()
                    .unwrap()
                    .contains(&bookmark)
            );
        }
        let restored = json!({"bookmarks":[renamed],"history":[visit],"restored":{"history":changes["history"]}});
        assert_eq!(sync(b, &restored).unwrap()["changes"]["history"], json!([]));
        assert_eq!(sync(a, &empty).unwrap()["history"], old["history"]);
        for entry in std::fs::read_dir(share.join("Sillage-Sync")).unwrap() {
            let file = std::fs::read(entry.unwrap().path()).unwrap();
            assert!(file.starts_with(b"SILLAGE\x01"));
            assert!(!String::from_utf8_lossy(&file).contains("example.com"));
        }
    }

    #[test]
    fn markers_must_be_valid_and_cannot_apply_to_unselected_categories() {
        let item = json!({"url":"https://example.com/"});
        let mut doc = json!({"devices":{"a":{"content":{"history":[item]}}}});
        let original = doc.clone();
        let mut data = json!({"bookmarks":[],"history":[],"changes":{"history":["bad"]}});
        let bookmarks = BTreeSet::from(["bookmarks"]);
        assert_eq!(
            merge_removals(&mut doc, &mut data, &bookmarks).unwrap(),
            json!({"bookmarks":[]})
        );
        assert_eq!(doc, original);
        let history = BTreeSet::from(["history"]);
        assert!(merge_removals(&mut doc, &mut data, &history).is_err());
        let delete = json!({"history":[row_digest("history", &item)]});
        data["changes"] = delete.clone();
        assert_eq!(
            merge_removals(&mut doc, &mut data, &history).unwrap(),
            delete
        );
        data["changes"] = json!({});
        data["restored"] = delete.clone();
        assert_eq!(
            merge_removals(&mut doc, &mut data, &history).unwrap(),
            delete
        );
    }

    #[test]
    fn sync_never_exposes_native_records_in_web_messages() {
        let dir = tempfile::tempdir().unwrap();
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let title = "TEST COFFRE";
        let saved=records::dispatch(dir.path(),a,&json!({"op":"vaultSave","kind":"passwords","entry":{"title":title,"url":"https://example.com","password":"FAUX SECRET"}})).unwrap();
        records::dispatch(dir.path(),a,&json!({"op":"vaultSave","kind":"autofill","entry":{"title":"Adresse","email":"demo@example.com"}})).unwrap();
        let mut remote = Value::Null;
        let mut run = |id, categories: Value, data: Value| {
            let cmd = json!({"provider":"google","binding":"fixture","op":"sync","categories":categories,"data":data});
            exchange_using(dir.path(), id, &cmd, |_, message| {
                if message["op"] == "pull" {
                    return Ok(json!({"data":remote,"version":"test"}));
                }
                if message["op"] != "push" || message["version"] != "test" {
                    return Err("Requête inattendue".into());
                }
                remote = message["data"].clone();
                Ok(json!({"version":"test"}))
            })
        };
        assert!(run(a, json!(["passwords"]), json!({"passwords":[]})).is_err());
        assert_eq!(run(a, json!(["passwords"]), json!({})).unwrap(), json!({}));
        let incoming = run(b, json!(["passwords", "autofill"]), json!({})).unwrap();
        assert_eq!(incoming, json!({}));
        let list = json!({"op":"vaultList","kind":"autofill"});
        assert_eq!(records::dispatch(dir.path(), b, &list).unwrap(), json!([]));
        assert_eq!(
            records::dispatch(
                dir.path(),
                b,
                &json!({"op":"vaultRead","kind":"passwords","id":saved[0]["id"]})
            )
            .unwrap()["password"],
            "FAUX SECRET"
        );
        assert_eq!(run(a, json!(["autofill"]), json!({})).unwrap(), json!({}));
        assert_eq!(
            run(b, json!(["autofill", "tabs"]), json!({"tabs":[]})).unwrap(),
            json!({})
        );
        assert_eq!(
            records::dispatch(dir.path(), b, &list).unwrap()[0]["email"],
            "demo@example.com"
        );
    }

    #[test]
    fn failed_upload_does_not_apply_partial_imports() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let mut remote = json!({"format":1,"devices":{}});
        for (profile, city) in [(a, "Paris"), (b, "Lille")] {
            records::dispatch(dir.path(),profile,&json!({"op":"vaultSave","kind":"autofill","entry":{"title":"Exemple","city":city}})).unwrap();
        }
        records::prepare(dir.path(), a, "autofill", &mut remote)
            .unwrap()
            .commit()
            .unwrap();
        let result = exchange_using(
            dir.path(),
            b,
            &json!({"provider":"microsoft","categories":["autofill"],"data":{}}),
            |_, request| {
                if request["op"] == "pull" {
                    Ok(json!({"data":remote,"version":"prev"}))
                } else {
                    Err("Conflit".into())
                }
            },
        );
        assert_eq!(result, Err("Conflit".into()));
        let remaining =
            records::dispatch(dir.path(), b, &json!({"op":"vaultList","kind":"autofill"})).unwrap();
        assert_eq!(remaining.as_array().unwrap().len(), 1);
        assert_eq!(remaining[0]["city"], "Lille");
    }
    #[test]
    fn privacy_between_categories() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let active = BTreeSet::from(["tabs"]);
        let full = json!({"tabs":[{"title":"Test","url":"https://example.com/"}],"history":["NE PAS PARTAGER"],"passwords":["SECRET"]});
        let (first, empty) = reconcile(&Value::Null, a, &full, &active, 1).unwrap();
        assert_eq!(empty, json!({}));
        assert!(!first.to_string().contains("SECRET"));
        assert!(!first.to_string().contains("PARTAGER"));
        let (second, received) = reconcile(&first, b, &json!({"tabs":[]}), &active, 2).unwrap();
        assert_eq!(received["tabs"], full["tabs"]);
        assert_eq!(second["devices"].as_object().unwrap().len(), 2);
        let (again, _) = reconcile(&second, b, &json!({"tabs":[]}), &active, 3).unwrap();
        assert_eq!(second, again);
        assert!(reconcile(&json!({"format":2}), a, &full, &active, 1).is_err());
    }

    #[test]
    fn a_new_pc_bootstraps_without_overwriting_the_existing_pc() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let selected = BTreeSet::from(["settings"]);
        let dark = json!({"settings":{"theme":"dark"}});
        let light = json!({"settings":{"theme":"light"}});
        let blank = json!({"settings":{}});
        let (one, _) = reconcile(&Value::Null, a, &dark, &selected, 10).unwrap();
        let (two, initial) = reconcile(&one, b, &blank, &selected, 20).unwrap();
        assert_eq!(initial, dark);
        let (three, echo) = reconcile(&two, b, &dark, &selected, 30).unwrap();
        assert_eq!(echo, json!({}));
        assert_eq!(three["devices"][b.to_string()]["versions"]["settings"], 10);
        let (four, unchanged) = reconcile(&three, a, &dark, &selected, 40).unwrap();
        assert_eq!(four, three);
        assert_eq!(unchanged, json!({}));
        // A PC already configured locally keeps its choices on first sync.
        let (five, existing) = reconcile(&one, b, &light, &selected, 5).unwrap();
        assert_eq!(existing, json!({}));
        assert_eq!(five["devices"][b.to_string()]["versions"]["settings"], 11);
        // B's actual edit reaches A even when B's clock is behind.
        let (six, edited) = reconcile(&five, a, &dark, &selected, 50).unwrap();
        assert_eq!(edited, light);
        let (seven, ack) = reconcile(&six, a, &light, &selected, 51).unwrap();
        assert_eq!(ack, json!({}));
        let (stable, received) = reconcile(&seven, b, &light, &selected, 52).unwrap();
        assert_eq!(stable, seven);
        assert_eq!(received, json!({}));
        // Unsynced local edits take precedence over a stale peer.
        let other = json!({"settings":{"theme":"auto"}});
        let (local, conflict) = reconcile(&five, a, &other, &selected, 60).unwrap();
        assert_eq!(conflict, json!({}));
        assert_eq!(local["devices"][a.to_string()]["content"], other);
    }

    #[test]
    fn toggling_categories_preserves_prior_values_and_versions() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let old = json!({"settings":{"theme":"dark"},"history":[{"url":"https://example.com/"}]});
        let mut legacy = json!({"format":1,"devices":{}});
        legacy["devices"][a.to_string()] = json!({"at":7,"content":old});
        let active = BTreeSet::from(["tabs"]);
        let (changed, response) = reconcile(
            &legacy,
            a,
            &json!({"tabs":[],"history":["LOCAL ONLY"]}),
            &active,
            100,
        )
        .unwrap();
        let own = &changed["devices"][a.to_string()];
        assert_eq!(response, json!({}));
        assert_eq!(
            own["versions"],
            json!({"history":7,"settings":7,"tabs":100})
        );
        assert_eq!(own["content"]["history"], old["history"]);
        assert_eq!(own["content"]["settings"], old["settings"]);
        let active = BTreeSet::from(["settings"]);
        let light = json!({"settings":{"theme":"light"}});
        let (next, _) = reconcile(&changed, b, &light, &active, 101).unwrap();
        let (updated, _) = reconcile(
            &next,
            a,
            &json!({"tabs":[{"url":"https://example.org/"}]}),
            &BTreeSet::from(["tabs"]),
            102,
        )
        .unwrap();
        let (_, received) = reconcile(&updated, b, &light, &active, 103).unwrap();
        assert_eq!(received, json!({}));
        let (_, received) = reconcile(&updated, a, &old, &active, 104).unwrap();
        assert_eq!(received, light);
    }

    #[test]
    fn rows_are_deduplicated_by_category_before_response() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let c = Uuid::new_v4();
        let selected = BTreeSet::from(["history", "tabs", "extensions", "bookmarks"]);
        let row = |title| {
            json!({
                "tabs":[{"title":title,"url":"https://example.com"}],
                "history":[{"url":"https://example.com","lastVisitTime":title}],
                "extensions":[{"id":"a","name":title}],
                "bookmarks":[{"path":["A"],"url":"https://example.com","title":title},
                             {"path":["B"],"url":"https://example.com","title":title},
                             {"path":["A"],"title":"Dossier"}]
            })
        };
        let (first, _) = reconcile(&Value::Null, a, &row("old"), &selected, 10).unwrap();
        let (second, _) = reconcile(&first, b, &row("new"), &selected, 20).unwrap();
        let blank = json!({"tabs":[],"extensions":[],"history":[],"bookmarks":[]});
        let (_, received) = reconcile(&second, c, &blank, &selected, 30).unwrap();
        let mut expected = row("new");
        let old = row("old");
        expected["bookmarks"]
            .as_array_mut()
            .unwrap()
            .extend(old["bookmarks"].as_array().unwrap().iter().take(2).cloned());
        assert_eq!(received, expected);
    }
}
