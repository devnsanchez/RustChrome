//! RustChrome-only records, entered manually or imported from a selected CSV.
//! No Chromium databases or cookies.
//! Each category has its own DPAPI file. Only selected files are opened by sync.
//! Edits retire the observed revision and create a fresh immutable revision.
//! An offline edit concurrent with a deletion survives as an independent copy.
//! Tombstones are UUIDs only. They are retained for offline devices and can
//! grow until the size limit. Old backups and provider history are not erased.
use crate::profiles;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};
use url::Url;
use uuid::Uuid;
use windows_dpapi::{Scope, decrypt_data, encrypt_data};
use zeroize::{Zeroize, Zeroizing};

pub const KINDS: [&str; 2] = ["passwords", "autofill"];
const LIMIT: usize = 850_000;
const INVALID: &str = "Coffre RustChrome illisible. Copie conservée.";
const MISSING: &str = "Entrée du coffre introuvable. Actualisez la liste.";
const FULL: &str = "Le coffre dépasse sa capacité. Aucune entrée supprimée automatiquement.";
type Result<T> = std::result::Result<T, String>;

fn field(entry: &Value, name: &str, limit: usize) -> Result<String> {
    let value = match entry.get(name) {
        None => "",
        Some(Value::String(s)) => s.as_str(),
        Some(_) => return Err("Champ de coffre invalide.".into()),
    };
    if value.contains('\0') || value.chars().count() > limit {
        return Err("Champ de coffre trop long ou invalide.".into());
    }
    Ok(if name == "password" {
        value
    } else {
        value.trim()
    }
    .to_owned())
}

fn clean(kind: &str, entry: &Value, old: Option<&Value>) -> Result<Value> {
    let fields = entry.as_object().ok_or("Fiche absente.")?;
    let title = field(entry, "title", 160)?;
    if title.is_empty() {
        return Err("Choisissez un titre pour cette fiche.".into());
    }
    let mut output = json!({"title":title});
    if kind == "passwords" {
        let input = field(entry, "url", 2048)?;
        let origin = Url::parse(&input)
            .ok()
            .filter(|url| {
                url.scheme() == "https"
                    && url.has_host()
                    && url.username().is_empty()
                    && url.password().is_none()
            })
            .map(|url| url.origin().ascii_serialization())
            .ok_or("Indiquez un site HTTPS sans identifiants dans son adresse.")?;
        let mut password = field(entry, "password", 4096)?;
        if password.is_empty() {
            let existing = old.ok_or("Saisissez un mot de passe.")?;
            if existing["url"] != origin {
                return Err("Nouvelle origine. Ressaisissez le mot de passe.".into());
            }
            password = field(existing, "password", 4096)?;
        }
        if password.is_empty() {
            return Err("Saisissez un mot de passe.".into());
        }
        output["url"] = json!(origin);
        output["username"] = json!(field(entry, "username", 320)?);
        output["password"] = Value::String(password);
    } else {
        let mut filled = false;
        for key in [
            "firstName",
            "lastName",
            "email",
            "phone",
            "address",
            "city",
            "postcode",
            "country",
        ] {
            let v = field(entry, key, if key == "address" { 2048 } else { 512 })?;
            filled |= !v.is_empty();
            output[key] = json!(v);
        }
        if !filled {
            return Err("Renseignez au moins une coordonnée.".into());
        }
    }
    if fields.keys().any(|k| k != "id" && output.get(k).is_none()) {
        return Err("Champ non pris en charge dans cette fiche.".into());
    }
    Ok(output)
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Record {
    revision: Uuid,
    fields: Value,
}

impl Drop for Record {
    fn drop(&mut self) {
        if let Some(Value::String(password)) = self.fields.get_mut("password") {
            password.zeroize();
        }
    }
}

#[derive(Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct State {
    live: BTreeMap<Uuid, Record>,
    removed: BTreeSet<Uuid>,
}

impl State {
    fn validate(&self, kind: &str) -> Result<()> {
        let mut seen = BTreeSet::new();
        for (&id, record) in &self.live {
            if id.is_nil()
                || record.revision.is_nil()
                || !seen.insert(record.revision)
                || self.removed.contains(&record.revision)
                || clean(kind, &record.fields, None)? != record.fields
            {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }

    fn save(&mut self, kind: &str, entry: &Value) -> Result<()> {
        let id = match entry.get("id") {
            Some(id) => parse_id(id)?,
            None => Uuid::new_v4(),
        };
        let old = self.live.get(&id);
        if entry.get("id").is_some() && old.is_none() {
            return Err(MISSING.into());
        }
        let fields = clean(kind, entry, old.map(|r| &r.fields))?;
        if let Some(record) = old {
            if fields == record.fields {
                return Ok(());
            }
            self.removed.insert(record.revision);
        }
        self.live.insert(
            id,
            Record {
                revision: Uuid::new_v4(),
                fields,
            },
        );
        Ok(())
    }

    fn merge(&mut self, other: State) -> Result<()> {
        self.removed.extend(other.removed);
        // Key by revision first, so that replaying a previously split conflict
        // cannot duplicate the entry even when one replica still has its old ID.
        let mut revisions = BTreeMap::new();
        for (id, record) in std::mem::take(&mut self.live).into_iter().chain(other.live) {
            if self.removed.contains(&record.revision) {
                continue;
            }
            let slot = revisions
                .entry(record.revision)
                .or_insert_with(|| (id, record.fields.clone()));
            if slot.1 != record.fields {
                return Err(INVALID.into());
            }
            if id == record.revision {
                slot.0 = id;
            }
        }
        for (revision, (id, fields)) in revisions {
            let id = if self.live.contains_key(&id) {
                revision
            } else {
                id
            };
            if self.live.insert(id, Record { revision, fields }).is_some() {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }

    fn present(&self, id: Uuid, reveal: bool) -> Result<Value> {
        let mut row = self.live.get(&id).ok_or(MISSING)?.fields.clone();
        if !reveal {
            row.as_object_mut().ok_or(INVALID)?.remove("password");
        }
        row["id"] = json!(id);
        Ok(row)
    }

    fn list(&self) -> Result<Value> {
        let rows = self
            .live
            .keys()
            .map(|id| self.present(*id, false))
            .collect::<Result<Vec<_>>>()?;
        Ok(Value::Array(rows))
    }
}

fn parse_id(v: &Value) -> Result<Uuid> {
    serde_json::from_value(v.clone()).map_err(|_| MISSING.into())
}

pub struct Vault {
    _lock: File,
    path: PathBuf,
    entropy: String,
    state: State,
    staged: Option<Vec<u8>>,
}

impl Vault {
    fn location(root: &Path, profile: Uuid, kind: &str) -> Result<(PathBuf, String)> {
        if !KINDS.contains(&kind) {
            return Err("Type de coffre inconnu.".into());
        }
        let name = format!("{profile}-{kind}");
        let path = root.join("Coffre").join(format!("{name}.dpapi"));
        Ok((path, format!("sillage-records-v1:{name}")))
    }

    fn lock(path: &Path) -> Result<File> {
        fs::create_dir_all(path.parent().ok_or(INVALID)?).map_err(|_| INVALID)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path.with_extension("lock"))
            .map_err(|_| INVALID)?;
        lock.try_lock()
            .map_err(|_| "Le coffre est utilisé. Réessayez après la synchronisation.")?;
        Ok(lock)
    }

    fn read(path: &Path) -> Result<Option<Vec<u8>>> {
        match fs::metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Ok(meta) if (1..=1_000_000).contains(&meta.len()) => {
                Ok(Some(fs::read(path).map_err(|_| INVALID)?))
            }
            _ => Err(INVALID.into()),
        }
    }

    fn decode(kind: &str, entropy: &str, raw: Option<&[u8]>) -> Result<State> {
        let Some(raw) = raw else {
            return Ok(State::default());
        };
        let clear = Zeroizing::new(
            decrypt_data(raw, Scope::User, Some(entropy.as_bytes())).map_err(|_| INVALID)?,
        );
        let state: State = serde_json::from_slice(&clear).map_err(|_| INVALID)?;
        state.validate(kind)?;
        Ok(state)
    }

    fn open(root: &Path, profile: Uuid, kind: &str) -> Result<Self> {
        let (path, entropy) = Self::location(root, profile, kind)?;
        let lock = Self::lock(&path)?;
        let state = Self::decode(kind, &entropy, Self::read(&path)?.as_deref())?;
        Ok(Self {
            _lock: lock,
            path,
            entropy,
            state,
            staged: None,
        })
    }

    fn protect(state: &State, entropy: &str) -> Result<Vec<u8>> {
        let clear = Zeroizing::new(serde_json::to_vec(state).map_err(|_| INVALID)?);
        if clear.len() > LIMIT {
            return Err(FULL.into());
        }
        encrypt_data(&clear, Scope::User, Some(entropy.as_bytes()))
            .map_err(|_| "Protection Windows indisponible.".into())
    }

    fn stage(&mut self) -> Result<()> {
        self.staged = Some(Self::protect(&self.state, &self.entropy)?);
        Ok(())
    }

    pub fn commit(self) -> Result<()> {
        if let Some(bytes) = self.staged {
            profiles::write_atomic(&self.path, &bytes)
                .map_err(|_| "Enregistrement du coffre impossible.")?;
        }
        Ok(())
    }
}

/// Hold only Windows-protected bytes during the native confirmation dialog.
/// A concurrent edit or sync invalidates this exact copy, even if the counts match.
pub(crate) struct PasswordBatch {
    path: PathBuf,
    previous: Option<Vec<u8>>,
    protected: Vec<u8>,
    pub added: usize,
}

impl PasswordBatch {
    pub fn prepare(
        root: &Path,
        profile: Uuid,
        entries: impl Iterator<Item = (String, String, Zeroizing<String>)>,
    ) -> Result<Self> {
        let (path, entropy) = Vault::location(root, profile, "passwords")?;
        let previous = Vault::read(&path)?;
        let mut state = Vault::decode("passwords", &entropy, previous.as_deref())?;
        // Never compare an incoming password with the stored one. Even the
        // duplicate count must not reveal whether a guessed password is right.
        let mut accounts: BTreeSet<_> = state
            .live
            .values()
            .map(|record| {
                let f = &record.fields;
                (
                    f["url"].as_str().unwrap_or_default().to_owned(),
                    f["username"].as_str().unwrap_or_default().to_owned(),
                )
            })
            .collect();
        let mut added = 0;
        for (origin, username, password) in entries {
            if !accounts.insert((origin.clone(), username.clone())) {
                continue;
            }
            let mut fields = json!({
                "title":origin.strip_prefix("https://").ok_or(INVALID)?,
                "url":origin, "username":username, "password":password.as_str()
            });
            let result = state.save("passwords", &fields);
            if let Value::String(value) = &mut fields["password"] {
                value.zeroize();
            }
            result?;
            added += 1;
        }
        let protected = if added == 0 {
            Vec::new()
        } else {
            Vault::protect(&state, &entropy)?
        };
        Ok(Self {
            path,
            previous,
            protected,
            added,
        })
    }

    pub fn commit(self) -> Result<()> {
        if self.added == 0 {
            return Ok(());
        }
        let _lock = Vault::lock(&self.path)?;
        if Vault::read(&self.path)? != self.previous {
            return Err(
                "Le coffre a changé. Relancez l’import pour vérifier le nouveau bilan.".into(),
            );
        }
        profiles::write_atomic(&self.path, &self.protected)
            .map_err(|_| "Enregistrement du coffre impossible.".into())
    }
}

/// Keep the records out of the web-facing categories and merge once per
/// account. The caller commits the staged DPAPI file after cloud success.
pub fn prepare(root: &Path, profile: Uuid, kind: &str, doc: &mut Value) -> Result<Vault> {
    let mut vault = Vault::open(root, profile, kind)?;
    let records = doc
        .as_object_mut()
        .ok_or(INVALID)?
        .entry("vault")
        .or_insert_with(|| json!({}));
    let section = records.as_object_mut().ok_or(INVALID)?;
    if let Some(remote) = section.get(kind) {
        let incoming: State = serde_json::from_value(remote.clone()).map_err(|_| INVALID)?;
        incoming.validate(kind)?;
        let before = serde_json::to_value(&vault.state).map_err(|_| INVALID)?;
        vault.state.merge(incoming)?;
        if before != serde_json::to_value(&vault.state).map_err(|_| INVALID)? {
            vault.stage()?;
        }
    }
    if !vault.state.live.is_empty() || !vault.state.removed.is_empty() {
        section.insert(
            kind.into(),
            serde_json::to_value(&vault.state).map_err(|_| INVALID)?,
        );
    }
    Ok(vault)
}

pub fn dispatch(root: &Path, profile: Uuid, cmd: &Value) -> Result<Value> {
    let kind = cmd["kind"].as_str().ok_or("Type de coffre absent.")?;
    let mut vault = Vault::open(root, profile, kind)?;
    match cmd["op"].as_str() {
        Some("vaultList") => return vault.state.list(),
        Some("vaultRead") => return vault.state.present(parse_id(&cmd["id"])?, true),
        Some("vaultSave") => vault.state.save(kind, &cmd["entry"])?,
        Some("vaultDelete") => {
            let removed = vault
                .state
                .live
                .remove(&parse_id(&cmd["id"])?)
                .ok_or(MISSING)?;
            vault.state.removed.insert(removed.revision);
        }
        _ => return Err("Commande de coffre inconnue.".into()),
    }
    vault.stage()?;
    let result = vault.state.list()?;
    vault.commit()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dpapi_origin_and_explicit_reveal() {
        let d = tempfile::tempdir().unwrap();
        let profile = Uuid::new_v4();
        let request = |command| dispatch(d.path(), profile, &command);
        let original = json!({"title":"Exemple","url":"https://EXAMPLE.com:443/a?secret=ignored","username":"demo@example.com","password":"  TEST UNIQUEMENT  "});
        let saved = request(json!({"op":"vaultSave","kind":"passwords","entry":original})).unwrap();
        assert_eq!(saved[0]["url"], "https://example.com");
        assert!(saved[0].get("password").is_none());
        let id = saved[0]["id"].clone();
        let read = json!({"op":"vaultRead","kind":"passwords","id":id});
        assert_eq!(
            request(read.clone()).unwrap()["password"],
            original["password"]
        );
        let mut edited = saved[0].clone();
        edited["title"] = json!("Autre titre");
        edited["password"] = json!("");
        let result = request(json!({"op":"vaultSave","kind":"passwords","entry":edited})).unwrap();
        assert_eq!(result[0]["id"], id);
        assert_eq!(
            request(read.clone()).unwrap()["password"],
            original["password"]
        );
        edited["url"] = json!("https://example.org/");
        assert!(request(json!({"op":"vaultSave","kind":"passwords","entry":edited})).is_err());
        let path = d.path().join(format!("Coffre/{profile}-passwords.dpapi"));
        let bytes = fs::read(path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("TEST UNIQUEMENT"));
        assert!(!String::from_utf8_lossy(&bytes).contains("example.com"));
        assert!(dispatch(d.path(), Uuid::new_v4(), &read).is_err());
        let list = json!({"op":"vaultList","kind":"passwords"});
        assert_eq!(request(list.clone()).unwrap(), result);
        assert_eq!(
            request(json!({"op":"vaultDelete","kind":"passwords","id":id})).unwrap(),
            json!([])
        );
        assert!(request(read).is_err());
        assert_eq!(request(list).unwrap(), json!([]));
    }

    #[test]
    fn strict_known_fields_and_safe_origins() {
        for bad in [
            "https://user:pass@example.com/",
            "https://user@example.com",
            "http://example.com",
            "chrome://settings",
            "file:///local",
            "data:bad",
            "https://",
        ] {
            assert!(
                clean(
                    "passwords",
                    &json!({"title":"Test","url":bad,"password":"TEST"}),
                    None
                )
                .is_err()
            );
        }
        let site = json!({"title":"TesT","url":"https://example.com:8443/path","password":"demo"});
        assert_eq!(
            clean("passwords", &site, None).unwrap()["url"],
            "https://example.com:8443"
        );
        for bad in [
            json!({"title":"Fiche","card":"TEST"}),
            json!({"title":"E","email":"a@example.com","password":"NON"}),
            json!({"title":"Incomplet"}),
            json!({"title":"Long","address":"x".repeat(2049)}),
        ] {
            assert!(clean("autofill", &bad, None).is_err());
        }
        assert!(
            dispatch(
                Path::new("."),
                Uuid::new_v4(),
                &json!({"op":"vaultList","kind":"../path"})
            )
            .is_err()
        );
    }

    #[test]
    fn stale_replica_respects_deletion_but_concurrent_edits_survive() {
        let d = tempfile::tempdir().unwrap();
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let save = |profile, entry| {
            dispatch(
                d.path(),
                profile,
                &json!({"op":"vaultSave","kind":"autofill","entry":entry}),
            )
            .unwrap()
        };
        let list = |profile| {
            dispatch(
                d.path(),
                profile,
                &json!({"op":"vaultList","kind":"autofill"}),
            )
            .unwrap()
        };
        let sync = |profile, doc: &mut Value| {
            prepare(d.path(), profile, "autofill", doc)
                .unwrap()
                .commit()
                .unwrap()
        };
        let mut doc = json!({});
        let saved = save(
            a,
            json!({"title":"Exemple","firstName":"Test","city":"Paris"}),
        );
        sync(a, &mut doc);
        sync(b, &mut doc);
        assert_eq!(list(b), saved);
        let mut left = saved[0].clone();
        let mut right = saved[0].clone();
        left["city"] = json!("Brest");
        right["city"] = json!("Lyon");
        save(a, left);
        save(b, right);
        sync(a, &mut doc);
        sync(b, &mut doc);
        sync(a, &mut doc);
        let both = list(a);
        assert_eq!(both.as_array().unwrap().len(), 2);
        assert_ne!(both[0]["city"], both[1]["city"]);
        assert_ne!(both[0]["id"], both[1]["id"]);
        assert_eq!(both, list(b));
        let stable = doc.clone();
        sync(b, &mut doc);
        assert_eq!(doc, stable);
        let kept = dispatch(
            d.path(),
            a,
            &json!({"op":"vaultDelete","kind":"autofill","id":both[0]["id"]}),
        )
        .unwrap();
        sync(a, &mut doc);
        sync(b, &mut doc);
        assert_eq!(kept, list(b));
        assert_eq!(kept.as_array().unwrap().len(), 1);
        assert!(!doc.to_string().contains(both[0]["city"].as_str().unwrap()));
    }
}
