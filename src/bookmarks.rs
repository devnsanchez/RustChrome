//! Import started from the local extension. Only the file picked by the owner
//! is opened, read-only. No Chrome profile files are discovered automatically.
use serde_json::{Value, json};
use std::{env, fs::File, io::Read, process::Command};
use url::Url;

const MAX_FILE: u64 = 32 * 1024 * 1024;
const TOO_LARGE: &str =
    "Fichier trop volumineux. Utilisez l’import de fichier dans Transfert depuis Chrome.";
fn clean(link: &str) -> bool {
    if link.len() > 8192 {
        return false;
    }
    let Ok(u) = Url::parse(link) else {
        return false;
    };
    if !matches!(u.scheme(), "http" | "https") || !u.username().is_empty() || u.password().is_some()
    {
        return false;
    }
    if matches!(
        u.host_str(),
        Some("accounts.google.com" | "login.microsoftonline.com" | "login.live.com")
    ) {
        return false;
    }
    for part in std::iter::once(u.query().unwrap_or_default())
        .chain(u.fragment().unwrap_or_default().split('?'))
    {
        if url::form_urlencoded::parse(part.as_bytes()).any(|(name, _)| {
            matches!(
                name.to_ascii_lowercase().replace(['_', '-'], "").as_str(),
                "code"
                    | "state"
                    | "token"
                    | "accesstoken"
                    | "refreshtoken"
                    | "idtoken"
                    | "password"
                    | "passwd"
                    | "clientsecret"
                    | "apikey"
                    | "xamzsignature"
                    | "codechallenge"
            )
        }) {
            return false;
        }
    }
    true
}
fn walk(
    node: &Value,
    path: &mut Vec<String>,
    items: &mut Vec<Value>,
    bytes: &mut usize,
) -> Result<(), String> {
    let title = node["name"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(256)
        .collect::<String>();
    match node["type"].as_str() {
        Some("folder") => {
            path.push(title);
            if let Some(children) = node["children"].as_array() {
                for child in children {
                    walk(child, path, items, bytes)?
                }
            }
            path.pop();
        }
        Some("url") => {
            if let Some(link) = node["url"].as_str().filter(|s| clean(s)) {
                let row = json!({"path":path,"title":title,"url":link});
                *bytes += row.to_string().len() + 1;
                if *bytes > 990_000 {
                    return Err(TOO_LARGE.into());
                }
                items.push(row);
            }
        }
        _ => {}
    }
    Ok(())
}

fn parse(data: &[u8]) -> Result<Value, String> {
    let bad = "Sélectionnez le fichier Bookmarks du profil Chrome.";
    let tree: Value = serde_json::from_slice(data).map_err(|_| bad)?;
    let roots = tree["roots"].as_object().ok_or(bad)?;
    let (mut items, mut bytes) = (Vec::new(), 0);
    for node in roots.values() {
        walk(node, &mut vec![], &mut items, &mut bytes)?
    }
    if items.is_empty() {
        return Err("Aucun favori web compatible trouvé dans ce fichier.".into());
    }
    Ok(json!({"items":items}))
}
pub fn choose() -> Result<Value, String> {
    let mut picker = rfd::FileDialog::new()
        .set_title("Chrome · Ouvrir le fichier Bookmarks dans Default ou Profile N");
    if let Some(base) = env::var_os("LOCALAPPDATA") {
        let path = std::path::PathBuf::from(base).join(r"Google\Chrome\User Data");
        if path.is_dir() {
            picker = picker.set_directory(path)
        }
    }
    let Some(file) = picker.pick_file() else {
        return Ok(Value::Null);
    };
    if !file
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("Bookmarks"))
    {
        return Err("Sélectionnez le fichier nommé Bookmarks, sans extension.".into());
    }
    let mut buf = Vec::new();
    File::open(file)
        .and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut buf))
        .map_err(|_| "Lecture des favoris impossible.")?;
    if buf.len() as u64 > MAX_FILE {
        return Err(TOO_LARGE.into());
    }
    parse(&buf)
}

pub fn open_helper() -> Result<Value, String> {
    let missing = "Assistant absent. Réinstallez RustChrome.";
    let path = crate::app_home()
        .map_err(|_| missing)?
        .join("Transfert-Chrome");
    if !path.join("manifest.json").is_file() {
        return Err(missing.into());
    }
    let win = env::var_os("SystemRoot").ok_or(missing)?;
    Command::new(std::path::PathBuf::from(win).join("explorer.exe"))
        .arg(path)
        .spawn()
        .map_err(|_| "Explorateur indisponible.")?;
    Ok(json!(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_nested_folders_and_omits_private_urls() {
        let tree = json!({"roots":{"bar":{"type":"folder","name":"Barre","children":[{"type":"folder","name":"Travail","children":[
         {"type":"url","url":"https://example.org","name":"Site"},
         {"type":"url","url":"https://example.org/#/cb?access_token=X"},
         {"type":"url","url":"chrome://settings/"},
         {"type":"url","url":"https://a:b@example.org/"},
         {"type":"url","url":"http://127.0.0.1/?%63ode=fictif"}
        ]}]}}});
        assert_eq!(
            parse(tree.to_string().as_bytes()).unwrap(),
            json!({"items":[{"url":"https://example.org","title":"Site","path":["Barre","Travail"]}]})
        );
        assert!(parse(b"{}").is_err());
        assert!(parse(b"x").is_err());
    }
}
