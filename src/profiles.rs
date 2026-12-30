use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::Path,
};
use url::Url;
use uuid::Uuid;
use windows_dpapi::{Scope, decrypt_data, encrypt_data};

pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("Dossier absent"))?;
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

// The flat, ordered list is also readable by 0.1.0. No Chromium window, tab or
// group handles are persisted: window and group numbers are local to the space.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
struct Group {
    id: u32,
    title: String,
    color: String,
    collapsed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Tab {
    title: String,
    url: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    window: u16,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pinned: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<Group>,
}
fn is_zero(window: &u16) -> bool {
    *window == 0
}
#[derive(Serialize, Deserialize)]
struct Space {
    id: Uuid,
    name: String,
    tabs: Vec<Tab>,
    #[serde(default)]
    revision: u64,
}
#[derive(Serialize, Deserialize, Default)]
struct Profile {
    spaces: Vec<Space>,
}

fn secret_param(query: &str) -> bool {
    url::form_urlencoded::parse(query.as_bytes()).any(|(name, _)| {
        matches!(
            name.to_ascii_lowercase().replace(['_', '-'], "").as_str(),
            "code"
                | "codechallenge"
                | "redirecturi"
                | "token"
                | "accesstoken"
                | "refreshtoken"
                | "idtoken"
                | "password"
                | "passwd"
                | "clientsecret"
                | "apikey"
                | "xamzsignature"
        )
    })
}

fn validate_tab(tab: &Tab) -> bool {
    if tab.url.len() > 8192 || tab.title.len() > 1024 || tab.url.contains(['\r', '\n', '\t']) {
        return false;
    }
    Url::parse(&tab.url).is_ok_and(|v| {
        matches!(v.scheme(), "https" | "http")
            && v.has_host()
            && !matches!(
                v.host_str(),
                Some("accounts.google.com" | "login.microsoftonline.com" | "login.live.com")
            )
            && v.username().is_empty()
            && v.password().is_none()
            && !v.query().is_some_and(secret_param)
            && !v.fragment().is_some_and(|s| s.split('?').any(secret_param))
    })
}

fn layout(input: &Value, dedupe: bool) -> Result<Vec<Tab>, String> {
    let mut tabs = Vec::<Tab>::deserialize(input).map_err(|_| "Liste d’onglets incorrecte.")?;
    if tabs.is_empty() || tabs.len() > 500 || !tabs.iter().all(validate_tab) {
        return Err(
            "Choisissez de 1 à 500 pages web sans identifiants ni jetons dans les liens.".into(),
        );
    }
    if dedupe {
        let mut seen = HashSet::new();
        tabs.retain(|t| seen.insert(t.url.clone()));
    }
    // Removing duplicates or editing the list can leave gaps in window IDs.
    let mut windows = HashSet::new();
    for (number, window) in tabs.chunk_by_mut(|a, b| a.window == b.window).enumerate() {
        if number >= 32 || !windows.insert(window[0].window) {
            return Err(
                "Choisissez au plus 32 fenêtres et conservez leurs onglets ensemble.".into(),
            );
        }
        let mut active = None;
        let mut pinned_end = false;
        for (i, tab) in window.iter_mut().enumerate() {
            tab.window = number as u16;
            if tab.pinned && (pinned_end || tab.group.is_some()) {
                return Err(
                    "Placez les onglets épinglés en tête de fenêtre, hors des groupes.".into(),
                );
            }
            pinned_end |= !tab.pinned;
            if tab.active && active.replace(i).is_some() {
                return Err("Un seul onglet peut être actif par fenêtre.".into());
            }
        }
        let current = active.unwrap_or_else(|| {
            window
                .iter()
                .position(|t| t.group.as_ref().is_none_or(|g| !g.collapsed))
                .unwrap_or(0)
        });
        window[current].active = true;
        let mut groups = HashSet::new();
        for members in window
            .chunk_by_mut(|a, b| a.group.as_ref().map(|g| g.id) == b.group.as_ref().map(|g| g.id))
        {
            let Some(group) = members[0].group.as_ref() else {
                continue;
            };
            if group.title.len() > 1024
                || !matches!(
                    group.color.as_str(),
                    "grey"
                        | "blue"
                        | "red"
                        | "yellow"
                        | "green"
                        | "pink"
                        | "purple"
                        | "cyan"
                        | "orange"
                )
                || !groups.insert(group.id)
                || members.iter().any(|t| t.group.as_ref() != Some(group))
            {
                return Err("Groupe d’onglets invalide ou réparti en plusieurs blocs.".into());
            }
            if group.collapsed && members.iter().any(|t| t.active) {
                for tab in members {
                    if let Some(g) = &mut tab.group {
                        g.collapsed = false;
                    }
                }
            }
        }
    }
    Ok(tabs)
}

fn selected(profile: &Profile, cmd: &Value) -> Result<usize, String> {
    let sid: Uuid = serde_json::from_value(cmd["id"].clone()).map_err(|_| "Espace inconnu.")?;
    let index = profile
        .spaces
        .iter()
        .position(|v| v.id == sid)
        .ok_or("Espace introuvable.")?;
    if let Some(expected) = cmd.get("revision")
        && expected.as_u64() != Some(profile.spaces[index].revision)
    {
        return Err("Cet espace a été modifié dans une autre fenêtre. Rouvrez Mes espaces.".into());
    }
    Ok(index)
}
fn load(path: &Path) -> Result<Profile, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let decoded = decrypt_data(&bytes, Scope::User, None)
                .map_err(|_| "Espaces illisibles sur ce compte Windows.")?;
            serde_json::from_slice(&decoded)
                .map_err(|_| "Fichier d’espaces invalide. Copie préservée.".to_owned())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Profile::default()),
        Err(e) => Err(e.to_string()),
    }
}

const BACKUP_CONTEXT: &[u8] = b"RustChrome/espaces/1";
const INVALID_BACKUP: &str = "Sauvegarde invalide ou protégée par un autre compte Windows.";

fn encode_backup(spaces: &Value) -> Result<Vec<u8>, String> {
    let clear = zeroize::Zeroizing::new(serde_json::to_vec(spaces).map_err(|_| INVALID_BACKUP)?);
    encrypt_data(&clear, Scope::User, Some(BACKUP_CONTEXT))
        .map_err(|_| "Protection Windows indisponible.".into())
}

fn decode_backup(bytes: &[u8]) -> Result<Vec<Space>, String> {
    if bytes.is_empty() || bytes.len() > 900_000 {
        return Err(INVALID_BACKUP.into());
    }
    let clear = zeroize::Zeroizing::new(
        decrypt_data(bytes, Scope::User, Some(BACKUP_CONTEXT)).map_err(|_| INVALID_BACKUP)?,
    );
    let mut list: Vec<Space> = serde_json::from_slice(&clear).map_err(|_| INVALID_BACKUP)?;
    if list.is_empty() {
        return Err(INVALID_BACKUP.into());
    }
    let mut seen = HashSet::new();
    for space in &mut list {
        if space.name.trim().is_empty() || space.name.chars().count() > 64 || !seen.insert(space.id)
        {
            return Err(INVALID_BACKUP.into());
        }
        space.tabs = layout(&json!(&space.tabs), false)?;
        space.revision = 1;
    }
    Ok(list)
}

fn restore_backup(root: &Path, id: Uuid, bytes: &[u8]) -> Result<Value, String> {
    let spaces = decode_backup(bytes)?;
    // No serialized command can supply these records directly. Recheck under
    // the profile lock and commit the entire batch with a single atomic write.
    change(root, id, &json!({"op":"restoreSpaces"}), Some(spaces))
}

pub fn backup_dialog(root: &Path, id: Uuid, restore: bool) -> Result<Value, String> {
    let chooser = rfd::FileDialog::new().add_filter("Espaces RustChrome", &["rustspaces"]);
    if restore {
        let Some(path) = chooser
            .set_title("Restaurer les espaces sur ce compte Windows")
            .pick_file()
        else {
            return Ok(Value::Null);
        };
        let mut bytes = Vec::new();
        let file = fs::File::open(path).map_err(|_| INVALID_BACKUP)?;
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 900_000)
        {
            return Err(INVALID_BACKUP.into());
        }
        io::Read::read_to_end(&mut io::Read::take(file, 900_001), &mut bytes)
            .map_err(|_| INVALID_BACKUP)?;
        return restore_backup(root, id, &bytes);
    }
    let list = spaces(root, id, &json!({"op":"spaces"}))?;
    let count = list.as_array().map_or(0, Vec::len);
    if count == 0 {
        return Err("Aucun espace à sauvegarder.".into());
    }
    let Some(path) = chooser
        .set_title("Sauvegarder dans un nouveau fichier")
        .set_file_name("Mes espaces.rustspaces")
        .save_file()
    else {
        return Ok(Value::Null);
    };
    if path.extension().and_then(|s| s.to_str()) != Some("rustspaces") {
        return Err("Utilisez l’extension .rustspaces.".into());
    }
    let bytes = encode_backup(&list)?;
    let dir = path.parent().ok_or("Dossier absent.")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "Dossier indisponible.")?;
    tmp.write_all(&bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| "Échec de la sauvegarde.")?;
    tmp.persist_noclobber(path)
        .map_err(|_| "Choisissez un nouveau fichier accessible.")?;
    Ok(json!({"count":count}))
}

pub fn spaces(root: &Path, id: Uuid, cmd: &Value) -> Result<Value, String> {
    change(root, id, cmd, None)
}

fn change(
    root: &Path,
    id: Uuid,
    cmd: &Value,
    incoming: Option<Vec<Space>>,
) -> Result<Value, String> {
    let dir = root.join("Espaces");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{id}.lock")))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    let file = dir.join(format!("{id}.bin"));
    let mut p = load(&file)?;
    let action = cmd["op"].as_str().ok_or("Action manquante")?;
    let name = || {
        cmd["name"]
            .as_str()
            .map(str::trim)
            .filter(|n| !n.is_empty() && n.chars().count() <= 64)
            .ok_or("Choisissez un nom de 1 à 64 caractères.")
    };
    match action {
        "spaces" => {}
        "restoreSpaces" => {
            if !p.spaces.is_empty() {
                return Err(
                    "Restauration réservée à un profil sans espaces pour éviter tout écrasement."
                        .into(),
                );
            }
            p.spaces = incoming.ok_or(INVALID_BACKUP)?;
        }
        "saveSpace" => {
            let tabs = layout(&cmd["tabs"], cmd["dedupe"] == true)?;
            if cmd.get("id").is_some() {
                let i = selected(&p, cmd)?;
                let space = &mut p.spaces[i];
                space.name = name()?.into();
                space.tabs = tabs;
                space.revision += 1;
            } else {
                p.spaces.insert(
                    0,
                    Space {
                        id: Uuid::new_v4(),
                        name: name()?.into(),
                        tabs,
                        revision: 1,
                    },
                );
            }
        }
        "removeSpace" | "renameSpace" => {
            let i = selected(&p, cmd)?;
            if action == "removeSpace" {
                p.spaces.remove(i);
            } else {
                p.spaces[i].name = name()?.into();
                p.spaces[i].revision += 1;
            }
        }
        _ => return Err("Action inconnue.".into()),
    }
    if action != "spaces" {
        let clear = serde_json::to_vec(&p).map_err(|e| e.to_string())?;
        if clear.len() > 850_000 {
            return Err("Espace de stockage rempli. Supprimez un ancien espace.".into());
        }
        let protected = encrypt_data(&clear, Scope::User, None)
            .map_err(|_| "Protection Windows indisponible.")?;
        write_atomic(&file, &protected).map_err(|e| e.to_string())?;
    }
    if action == "restoreSpaces" {
        return Ok(json!({"count":p.spaces.len()}));
    }
    Ok(json!(p.spaces))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_restore_is_atomic_and_never_replaces_existing_spaces() {
        let dir = tempfile::tempdir().unwrap();
        let original = Uuid::new_v4();
        let target = Uuid::new_v4();
        let before = spaces(
            dir.path(),
            original,
            &json!({"op":"saveSpace","name":"Ma veille",
           "tabs":[{"title":"Site","url":"https://example.org/"}]}),
        )
        .unwrap();
        let bytes = encode_backup(&before).unwrap();
        assert!(!bytes.windows(11).any(|s| s == b"example.org"));
        let read = || spaces(dir.path(), target, &json!({"op":"spaces"})).unwrap();
        assert!(restore_backup(dir.path(), target, &bytes[..bytes.len() / 2]).is_err());
        let mut invalid = before.clone();
        invalid[0]["tabs"][0]["url"] = json!("file:///local");
        assert!(restore_backup(dir.path(), target, &encode_backup(&invalid).unwrap()).is_err());
        assert!(spaces(dir.path(), target, &json!({"op":"restoreSpaces"})).is_err());
        assert_eq!(read(), json!([]));
        assert_eq!(
            restore_backup(dir.path(), target, &bytes).unwrap()["count"],
            1
        );
        assert!(restore_backup(dir.path(), target, &bytes).is_err());
        assert_eq!(read(), before);
        assert!(decode_backup(&vec![0; 900_001]).is_err());
    }
    #[test]
    fn isolation_and_crud() {
        let dir = tempfile::tempdir().unwrap();
        let a = Uuid::new_v4();
        let go = |cmd: Value| spaces(dir.path(), a, &cmd).unwrap();
        let v = go(
            json!({"op":"saveSpace","name":"Ma veille","tabs":[{"title":"Web","url":"https://example.com/"}]}),
        );
        assert_eq!(go(json!({"op":"spaces"})), v);
        assert_eq!(
            spaces(dir.path(), Uuid::new_v4(), &json!({"op":"spaces"})).unwrap(),
            json!([])
        );
        let id = &v[0]["id"];
        assert_eq!(
            go(json!({"op":"renameSpace","id":id,"name":"Renommé"}))[0]["name"],
            "Renommé"
        );
        assert_eq!(go(json!({"op":"removeSpace","id":id})), json!([]))
    }
    #[test]
    fn multi_window_restore_and_concurrent_edits() {
        let dir = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let run = |cmd: Value| spaces(dir.path(), id, &cmd);
        let group = json!({"title":"Articles", "color":"cyan","collapsed":true,"id":1});
        let tabs = json!([
            {"url":"https://example.com/a","title":"A","pinned":true,"active":true},
            {"url":"https://example.com/b","title":"B","group":group},
            {"url":"https://example.com/a","title":"A","window":3},
            {"url":"https://example.com/c","title":"C","window":4,"active":true}
        ]);
        let before = run(json!({"op":"saveSpace","name":"Projet","tabs":tabs})).unwrap();
        let saved = &before[0];
        assert_eq!(saved["tabs"][0]["pinned"], true);
        assert_eq!(saved["tabs"][1]["group"], group);
        assert_eq!(saved["tabs"][2]["active"], true);
        assert_eq!(saved["tabs"][3]["window"], 2);
        let update = json!({"op":"saveSpace","name":"Modifié","tabs":tabs,
            "id":saved["id"],"revision":saved["revision"],"dedupe":true});
        let after = run(update.clone()).unwrap();
        assert_eq!(after[0]["id"], saved["id"]);
        assert_eq!(after[0]["tabs"].as_array().unwrap().len(), 3);
        assert_eq!(after[0]["tabs"][2]["window"], 1);
        assert!(run(update).is_err());
        assert_eq!(run(json!({"op":"spaces"})).unwrap(), after);
    }

    #[test]
    fn legacy_encrypted_space_can_be_edited() {
        let dir = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let file = dir.path().join("Espaces").join(format!("{id}.bin"));
        let legacy = json!({"spaces":[{"id":Uuid::new_v4(),"name":"Avant",
            "tabs":[{"title":"Première page","url":"https://example.com/"}]}]});
        let protected =
            encrypt_data(&serde_json::to_vec(&legacy).unwrap(), Scope::User, None).unwrap();
        write_atomic(&file, &protected).unwrap();
        let result = spaces(dir.path(), id, &json!({"op":"spaces"})).unwrap();
        assert_eq!(result[0]["tabs"], legacy["spaces"][0]["tabs"]);
        assert_eq!(fs::read(&file).unwrap(), protected);
        let renamed = spaces(
            dir.path(),
            id,
            &json!({"op":"renameSpace","id":result[0]["id"],
            "name":"Après","revision":0}),
        )
        .unwrap();
        assert_eq!(renamed[0]["name"], "Après");
        assert_eq!(renamed[0]["tabs"], result[0]["tabs"]);
    }

    #[test]
    fn invalid_layouts_are_rejected() {
        let tab = json!({"url":"https://example.com","title":"Test"});
        let group = json!({"title":"Nom","color":"green","id":1,"collapsed":true});
        let mut grouped = tab.clone();
        grouped["group"] = group;
        let mut second = tab.clone();
        second["pinned"] = true.into();
        assert!(layout(&json!([tab, second]), false).is_err());
        assert!(layout(&json!([grouped, tab, grouped]), false).is_err());
        let only = layout(&json!([grouped]), false).unwrap();
        assert!(only[0].active);
        assert!(!only[0].group.as_ref().unwrap().collapsed);
        grouped["group"]["color"] = "invalid".into();
        assert!(layout(&json!([grouped]), false).is_err());
        second["incognito"] = true.into();
        assert!(layout(&json!([second]), false).is_err());
        assert!(layout(&json!([]), false).is_err());
    }

    #[test]
    fn reject_invalid() {
        for url in [
            "data:text/html,x",
            "https://a:b@example.com",
            "https://example.com/?access_token=test",
            "https://example.com/#/return?code=test",
            "https://example.com/#id_token=test",
            "https://example.com/#/return?code=example?tab=about",
            "https://example.com/?code-challenge=example",
            "https://example.com/#/return?redirect_uri=example",
            "https://accounts.google.com/",
            "file:///C:/Windows",
            "javascript:alert()",
        ] {
            assert!(layout(&json!([{"url":url,"title":"Test"}]), false).is_err());
        }
    }
}
