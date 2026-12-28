//! An explicit, local Google/Chrome CSV import. No path, CSV content or
//! credential crosses the native messaging boundary. Never open a browser DB.
use crate::records::PasswordBatch;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
};
use url::Url;
use uuid::Uuid;
use windows_sys::Win32::{
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    },
    UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    },
};
use zeroize::Zeroizing;

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ROWS: usize = 10_000;
const INVALID: &str = "Export Google ou Chrome attendu au format CSV UTF-8. Vérifiez le fichier.";
const TOO_LARGE: &str = "Export trop volumineux. Maximum de 8 Mio et 10 000 lignes.";
const LOCAL_FILE: &str = "Choisissez un fichier CSV local lisible sur ce PC.";
type Result<T> = std::result::Result<T, String>;
type Accounts = BTreeMap<(String, String), (Option<Zeroizing<String>>, usize)>;

#[derive(Default)]
struct Counts {
    total: usize,
    ready: usize,
    duplicates: usize,
    conflicts: usize,
    ignored: usize,
}

impl Counts {
    fn response(&self, cancelled: bool) -> Value {
        json!({
            "cancelled":cancelled, "total":self.total,
            "imported": if cancelled { 0 } else { self.ready },
            "duplicates":self.duplicates, "conflicts":self.conflicts, "ignored":self.ignored
        })
    }

    fn prompt(&self) -> String {
        format!(
            "Lignes lues\t\t\t{}\nFiches à ajouter\t\t\t{}\nDoublons\t\t\t{}\nLignes en conflit\t\t\t{}\nLignes non prises en charge\t{}\n\nAucune fiche existante ne sera remplacée. Les notes ne sont pas importées.\n\nSi la synchronisation des mots de passe est active, ces fiches pourront être synchronisées.\n\nAjouter les fiches au coffre RustChrome de ce profil ?",
            self.total, self.ready, self.duplicates, self.conflicts, self.ignored
        )
    }
}

fn choose() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("RustChrome · Choisissez votre export Google ou Chrome")
        .add_filter("Fichier CSV", &["csv"])
        .pick_file()
}

fn confirm(counts: &Counts) -> bool {
    let text: Vec<u16> = counts.prompt().encode_utf16().chain([0]).collect();
    // SAFETY: both UTF-16 strings are NUL-terminated and remain alive for the call.
    let answer = unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            windows_sys::w!("RustChrome · Confirmer l’importation"),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    };
    answer == IDYES
}

fn read_csv(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
        || !path
            .file_name()
            .is_some_and(|s| !s.to_string_lossy().contains(':'))
    {
        return Err(LOCAL_FILE.into());
    }
    let file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| LOCAL_FILE)?;
    let meta = file.metadata().map_err(|_| LOCAL_FILE)?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(LOCAL_FILE.into());
    }
    if meta.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Zeroizing::new(Vec::with_capacity(meta.len() as usize + 1));
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| LOCAL_FILE)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    Ok(bytes)
}

// csv accepts an unterminated quoted field at EOF. Reject ambiguous records
// before parsing so a truncated export cannot silently alter a password.
fn check_quotes(bytes: &[u8]) -> Result<()> {
    enum Field {
        Start,
        Bare,
        Quoted,
        Closed,
    }
    let mut state = Field::Start;
    let mut columns = 1;
    for byte in bytes {
        state = match (state, byte) {
            (Field::Quoted, b'"') => Field::Closed,
            (Field::Quoted, _) => Field::Quoted,
            (_, b',') => {
                // Bound the parser's field-offset allocation even for a
                // malformed multi-megabyte line consisting only of commas.
                columns += 1;
                if columns > 5 {
                    return Err(INVALID.into());
                }
                Field::Start
            }
            (_, b'\r' | b'\n') => {
                columns = 1;
                Field::Start
            }
            (Field::Start | Field::Closed, b'"') => Field::Quoted,
            (Field::Bare, b'"') | (Field::Closed, _) => return Err(INVALID.into()),
            (_, _) => Field::Bare,
        }
    }
    if matches!(state, Field::Quoted) {
        return Err(INVALID.into());
    }
    Ok(())
}

fn origin(raw: &str) -> Option<String> {
    if raw.len() > 2048
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || raw.contains(['\\', '?', '#'])
        || !raw.get(..8)?.eq_ignore_ascii_case("https://")
        || raw[8..].starts_with('/')
        || raw[8..].split('/').next()?.contains('@')
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    // Never resolve a candidate through DNS. Reject IP literals, unqualified
    // names and local suffixes offline. Store no path, parameters or fragment.
    let domain = url.domain()?;
    let (_, suffix) = domain.rsplit_once('.')?;
    if suffix.len() < 2
        || matches!(
            suffix,
            "localhost"
                | "local"
                | "localdomain"
                | "lan"
                | "home"
                | "internal"
                | "intranet"
                | "corp"
                | "private"
                | "arpa"
                | "onion"
                | "test"
                | "invalid"
        )
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return None;
    }
    let normalized = url.origin().ascii_serialization();
    (normalized.len() <= 168).then_some(normalized)
}

fn parse(bytes: &[u8]) -> Result<(Counts, Accounts)> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    check_quotes(bytes)?;
    let mut csv = csv::ReaderBuilder::new().from_reader(bytes);
    let headers = csv.headers().map_err(|_| INVALID)?;
    let mut columns = BTreeMap::new();
    for (index, key) in headers.iter().enumerate() {
        if !matches!(key, "name" | "url" | "username" | "password" | "note")
            || columns.insert(key.to_owned(), index).is_some()
        {
            return Err(INVALID.into());
        }
    }
    let url = *columns.get("url").ok_or(INVALID)?;
    let user = *columns.get("username").ok_or(INVALID)?;
    let secret = *columns.get("password").ok_or(INVALID)?;
    let mut counts = Counts::default();
    let mut accounts = Accounts::new();
    for item in csv.records() {
        counts.total += 1;
        if counts.total > MAX_ROWS {
            return Err(TOO_LARGE.into());
        }
        let row = item.map_err(|_| INVALID)?;
        let username = &row[user];
        let password = &row[secret];
        let Some(site) = origin(&row[url]) else {
            counts.ignored += 1;
            continue;
        };
        if username.trim() != username
            || username.chars().any(char::is_control)
            || username.chars().count() > 320
            || password.is_empty()
            || password.contains('\0')
            || password.chars().count() > 4096
        {
            counts.ignored += 1;
            continue;
        }
        let (candidate, size) = accounts
            .entry((site, username.to_owned()))
            .or_insert_with(|| (Some(Zeroizing::new(password.to_owned())), 0));
        *size += 1;
        if candidate.as_ref().is_some_and(|v| v.as_str() != password) {
            *candidate = None;
        }
    }
    // Conflicting CSV rows are all excluded, regardless of their order.
    accounts.retain(|_, (password, size)| {
        if password.is_some() {
            counts.duplicates += *size - 1;
            true
        } else {
            counts.conflicts += *size;
            false
        }
    });
    Ok((counts, accounts))
}

fn import(
    root: &Path,
    profile: Uuid,
    cmd: &Value,
    pick: impl FnOnce() -> Option<PathBuf>,
    approve: impl FnOnce(&Counts) -> bool,
) -> Result<Value> {
    if *cmd != json!({"op":"passwordImport","profile":profile}) {
        return Err("Commande d’import invalide.".into());
    }
    let Some(path) = pick() else {
        return Ok(Counts::default().response(true));
    };
    let (mut counts, accounts) = parse(&read_csv(&path)?)?;
    if accounts.is_empty() {
        return Ok(counts.response(false));
    }
    let candidates = accounts.len();
    let batch = PasswordBatch::prepare(
        root,
        profile,
        accounts
            .into_iter()
            .filter_map(|((site, user), (password, _))| password.map(|p| (site, user, p))),
    )?;
    counts.ready = batch.added;
    counts.duplicates += candidates - batch.added;
    if counts.ready > 0 {
        if !approve(&counts) {
            return Ok(counts.response(true));
        }
        batch.commit()?;
    }
    Ok(counts.response(false))
}

pub fn dispatch(root: &Path, profile: Uuid, cmd: &Value) -> Result<Value> {
    import(root, profile, cmd, choose, confirm)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records;

    fn command(profile: Uuid) -> Value {
        json!({"op":"passwordImport","profile":profile})
    }

    fn read(root: &Path, profile: Uuid) -> Value {
        records::dispatch(root, profile, &json!({"op":"vaultList","kind":"passwords"})).unwrap()
    }

    #[test]
    fn only_a_selected_file_and_no_writes_on_cancel() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let profile = Uuid::new_v4();
        let cmd = command(profile);
        let mut injected = cmd.clone();
        injected["path"] = json!("impossible.csv");
        assert!(import(root, profile, &injected, || panic!(), |_| panic!()).is_err());
        assert_eq!(
            import(root, profile, &cmd, || None, |_| panic!()).unwrap()["cancelled"],
            true
        );
        let path = root.join("fixture.csv");
        std::fs::write(
            &path,
            "url,username,password\nhttps://example.com,user,FICTIF\n",
        )
        .unwrap();
        let reply = import(
            root,
            profile,
            &cmd,
            || Some(path),
            |counts| {
                assert_eq!(counts.ready, 1);
                assert!(!root.join("Coffre").exists());
                assert!(!counts.prompt().contains("example.com"));
                assert!(!counts.prompt().contains("FICTIF"));
                false
            },
        )
        .unwrap();
        assert_eq!(reply["cancelled"], true);
        assert_eq!(reply["imported"], 0);
        assert!(!root.join("Coffre").exists());
    }

    #[test]
    fn google_csv_bom_multiline_dedup_conflicts_and_replay() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let profile = Uuid::new_v4();
        let path = root.join("fixture.CSV");
        let text = concat!(
            "\u{feff}name,url,username,password,note\r\n",
            "Exemple,https://EXAMPLE.com:443/a,user,\" FICTIF,\"\"1\"\"\r\nsuite \",secret-note\r\n",
            "Exemple,https://example.com/b,user,\" FICTIF,\"\"1\"\"\r\nsuite \",\r\n",
            "Exemple,https://example.com:8443,,FICTIF2,\r\n",
            "Exemple,https://example.com,other,FICTIF3,\r\n",
            "Exemple,https://example.com,other,FICTIF4,\r\n",
            "Exemple,http://example.com,other,FICTIF5,\r\n",
            "Exemple,https://localhost,other,FICTIF6,\r\n"
        );
        std::fs::write(&path, text).unwrap();
        let pick = || Some(path.clone());
        let reply = import(root, profile, &command(profile), pick, |counts| {
            assert_eq!(counts.ready, 2);
            assert!(!root.join("Coffre").exists());
            true
        })
        .unwrap();
        assert_eq!(
            reply,
            json!({"total":7,"imported":2,"duplicates":1,"conflicts":2,"ignored":2,"cancelled":false})
        );
        let rows = read(root, profile);
        assert_eq!(rows.as_array().unwrap().len(), 2);
        let row = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["username"] == "user")
            .unwrap();
        assert_eq!(row["url"], "https://example.com");
        assert_eq!(row["title"], "example.com");
        assert!(!rows.to_string().contains("FICTIF"));
        assert!(!rows.to_string().contains("secret-note"));
        let read_secret = || {
            records::dispatch(
                root,
                profile,
                &json!({"op":"vaultRead","kind":"passwords","id":row["id"]}),
            )
            .unwrap()["password"]
                .clone()
        };
        assert_eq!(read_secret(), " FICTIF,\"1\"\r\nsuite ");
        let disk = root.join(format!("Coffre/{profile}-passwords.dpapi"));
        let protected = std::fs::read(&disk).unwrap();
        assert!(!String::from_utf8_lossy(&protected).contains("FICTIF"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        // Existing credentials are never overwritten, even if a replacement is proposed.
        std::fs::write(
            &path,
            "url,username,password\nhttps://example.com,user,NOUVEAU\n",
        )
        .unwrap();
        let replay = import(root, profile, &command(profile), pick, |_| panic!()).unwrap();
        assert_eq!(replay["duplicates"], 1);
        assert_eq!(replay["imported"], 0);
        assert_eq!(std::fs::read(disk).unwrap(), protected);
        assert_eq!(read_secret(), " FICTIF,\"1\"\r\nsuite ");
        assert_eq!(read(root, Uuid::new_v4()), json!([]));
    }

    #[test]
    fn concurrent_change_invalidates_confirmation_without_overwriting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let profile = Uuid::new_v4();
        let path = root.join("fixture.csv");
        std::fs::write(
            &path,
            "url,username,password\nhttps://example.com,user,FICTIF\n",
        )
        .unwrap();
        let result =
            import(
                root,
                profile,
                &command(profile),
                || Some(path),
                |_| {
                    records::dispatch(root,profile,&json!({
                "op":"vaultSave","kind":"passwords",
                "entry":{"title":"Intervenu","url":"https://example.org","password":"TEST"}
            })).unwrap();
                    true
                },
            );
        assert!(result.unwrap_err().contains("changé"));
        let rows = read(root, profile);
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["title"], "Intervenu");
    }

    #[test]
    fn invalid_or_truncated_exports_fail_closed() {
        for raw in [
            "url,username,token\nhttps://example.com,x,FICTIF",
            "url,username,password,password\nhttps://example.com,x,FICTIF,REJET",
            "url,username,password\nhttps://example.com,x,\"FICTIF",
            "url,username,password\nhttps://example.com,x,FICTIF\"",
            "url,username,password\nhttps://example.com,x,FICTIF\nincomplet",
        ] {
            let error = parse(raw.as_bytes()).err().unwrap();
            assert_eq!(error, INVALID);
        }
        let large = format!(
            "url,username,password\n{}",
            "https://example.com,x,FICTIF\n".repeat(MAX_ROWS + 1)
        );
        assert_eq!(parse(large.as_bytes()).err().unwrap(), TOO_LARGE);
        for bad in [
            "http://example.com",
            "android://example.com",
            "https://user@example.com",
            "https://:@example.com",
            "https:////example.com",
            "https://example.com?token=TEST",
            "https://example.com/#test",
            "https://intranet",
            "https://site.localhost",
            "https://app.internal",
            "https://box.local",
            "https://127.1",
            "https://10.0.0.1",
            "https://[::1]",
            "https://[fd00::1]",
        ] {
            assert!(origin(bad).is_none());
        }
    }

    #[test]
    fn oversized_batch_writes_nothing_and_discloses_no_content() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let profile = Uuid::new_v4();
        let path = root.join("fixture.csv");
        let mut file = String::from("url,username,password\n");
        for i in 0..220 {
            file.push_str(&format!(
                "https://example.com,user{i},{}\n",
                "x".repeat(4096)
            ));
        }
        std::fs::write(&path, file).unwrap();
        let error = import(
            root,
            profile,
            &command(profile),
            || Some(path.clone()),
            |_| panic!(),
        )
        .unwrap_err();
        assert!(error.contains("capacité"));
        assert!(!root.join("Coffre").exists());
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert_eq!(read_csv(&path).err().unwrap(), TOO_LARGE);
    }
}
