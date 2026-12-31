use crate::{profiles, sync};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
};
use uuid::Uuid;

const MAX_REQUEST: usize = 4 * 1024 * 1024;
const MAX_RESPONSE: usize = 1_000_000;

// Each OAuth host serves exactly one browser request. After its launch frame
// any further input is a cancellation. A disconnected pipe also ends the wait.
fn login_cancelled() -> bool {
    use std::{os::windows::io::AsRawHandle, ptr::null_mut};
    use windows_sys::Win32::System::Pipes::PeekNamedPipe;
    let input = io::stdin();
    let mut available = 0;
    // SAFETY: the input handle remains owned by stdin. We peek at the byte
    // count only. No data are read and all optional buffers are null.
    let ok = unsafe {
        PeekNamedPipe(
            input.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut available,
            null_mut(),
        )
    };
    ok == 0 || available > 0
}

// Each native request runs in a separate process. The vault locks individual
// calls, but a change of account must also be excluded *between* pull and push.
fn transaction(root: &Path, id: Uuid, provider: &str) -> Result<File, String> {
    if !matches!(provider, "google" | "microsoft" | "folder" | "folder2") {
        return Err("Compte non reconnu.".into());
    }
    let dir = root.join("sillage-cloud");
    fs::create_dir_all(&dir).map_err(|_| "Dossier de synchronisation indisponible.")?;
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{provider}-{id}.transaction.lock")))
        .map_err(|_| "Verrou de synchronisation indisponible.")?;
    // Never queue a pending transfer across a disconnect or account change.
    file.try_lock()
        .map_err(|_| "Opération déjà en cours pour ce compte. Réessayez ensuite.")?;
    Ok(file)
}

fn dispatch(root: &Path, cmd: Value, out: &mut impl Write) -> Result<Value, String> {
    let id: Uuid =
        serde_json::from_value(cmd["profile"].clone()).map_err(|_| "Profil non reconnu.")?;
    if cmd["profile"] != id.to_string() {
        return Err("Identifiant non canonique.".into());
    }
    match cmd["op"].as_str() {
        Some("hello") => {
            let pin: Value = serde_json::from_str(include_str!("../engine-release.json"))
                .map_err(|_| "Version du moteur absente.")?;
            if cfg!(feature = "fjord-preview") {
                let (version, _) = pin["tag"]
                    .as_str()
                    .and_then(|tag| tag.strip_prefix('v'))
                    .and_then(|tag| tag.split_once("-r"))
                    .ok_or("Version du moteur absente.")?;
                return Ok(json!({
                    "version":env!("CARGO_PKG_VERSION"),"name":"RustChrome",
                    "engine":format!("Chromium {version}"),"published":null,
                    "channel":false,"preview":true
                }));
            }
            let channel =
                crate::app_home().is_ok_and(|base| base.join("RustChromeUpdate.exe").is_file());
            // Informational only. The launch decision never trusts the environment.
            let interface = match std::env::var("RUSTCHROME_ENGINE").as_deref() {
                Ok("fjord") => Some("fjord"),
                Ok("compat") => Some("compat"),
                _ => None,
            };
            Ok(json!({
                "version":env!("CARGO_PKG_VERSION"),"name":"RustChrome",
                "engine":pin["tag"],"interface":interface,"channel":channel
            }))
        }
        Some("chromeBookmarks") => crate::bookmarks::choose(),
        Some("transferFolder") => crate::bookmarks::open_helper(),
        Some("passwordImport") => crate::password_import::dispatch(root, id, &cmd),
        Some("performance") => crate::performance::report(root),
        Some("setPerformance") => crate::performance::set_mode(root, &cmd),
        Some("windowsOptions" | "setWindowsOption") => crate::windows_options::dispatch(root, &cmd),
        Some("accounts") => {
            let mut list = serde_json::Map::new();
            for provider in ["google", "microsoft", "folder", "folder2"] {
                let _guard = transaction(root, id, provider)?;
                let status = json!({"op":"status","provider":provider,"profile":id});
                list.insert(provider.to_owned(), sillage_cloud::handle(root, &status)?);
            }
            Ok(Value::Object(list))
        }
        #[cfg(feature = "fjord-preview")]
        Some("engineCheck" | "appUpdate" | "defaultApps") => {
            Err("Cette commande est indisponible dans la prévisualisation RustChrome Fjord.".into())
        }
        #[cfg(not(feature = "fjord-preview"))]
        Some("engineCheck") => crate::updates::check(),
        #[cfg(not(feature = "fjord-preview"))]
        Some("appUpdate") => crate::updates::open_assistant(),
        #[cfg(not(feature = "fjord-preview"))]
        Some("defaultApps") => crate::default_apps(),
        Some("guest") => crate::start_browser(root, Some("--guest"))
            .map(|()| json!(true))
            .map_err(|e| e.to_string()),
        Some("backupSpaces") => profiles::backup_dialog(root, id, false),
        Some("restoreSpaces") => profiles::backup_dialog(root, id, true),
        Some("spaces" | "saveSpace" | "removeSpace" | "renameSpace") => {
            profiles::spaces(root, id, &cmd)
        }
        Some("vaultList" | "vaultSave" | "vaultDelete" | "vaultRead") => {
            crate::records::dispatch(root, id, &cmd)
        }
        Some(
            op @ ("sync" | "status" | "configureOAuth" | "clearOAuth" | "importGoogleClient"
            | "connect" | "disconnect" | "restore" | "recovery"),
        ) => {
            let provider = cmd["provider"].as_str().ok_or("Compte non reconnu.")?;
            let _guard = transaction(root, id, provider)?;
            if op == "sync" {
                sync::exchange(root, id, &cmd)
            } else if op == "connect" && matches!(provider, "google" | "microsoft") {
                sillage_cloud::handle_with_cancellation(
                    root,
                    &cmd,
                    |url| {
                        send(out, &json!({"event":"openOAuth","url":url}))
                            .map_err(|_| "Retour au profil impossible.".to_string())
                    },
                    login_cancelled,
                )
            } else {
                sillage_cloud::handle(root, &cmd)
            }
        }
        _ => Err("Commande RustChrome inconnue.".into()),
    }
}

fn read_message(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut prefix = [0; 4];
    input.read_exact(&mut prefix)?;
    let len = u32::from_le_bytes(prefix) as usize;
    if !(2..=MAX_REQUEST).contains(&len) {
        return Err(io::Error::other("Taille de message incorrecte"));
    }
    let mut buf = vec![0; len];
    input.read_exact(&mut buf)?;
    Ok(buf)
}

fn pilot_reply(mut value: Value) -> Result<Value, String> {
    if value["ok"] == true {
        // Move large lists out of the envelope instead of copying every row.
        Ok(value
            .get_mut("data")
            .map(Value::take)
            .unwrap_or(Value::Null))
    } else {
        Err(value["error"]
            .as_str()
            .unwrap_or("Action refusée")
            .to_owned())
    }
}

// A persistent extension port carries only the narrow browser action set.
// The native host never forwards raw dispatch requests or vault operations.
fn bridge(root: &Path, mut input: impl Read + Send, mut out: impl Write) -> io::Result<()> {
    use std::{sync::mpsc, time::Duration};
    enum Event {
        Ready,
        Answer(Value),
        Closed,
    }
    let (tx, rx) = mpsc::sync_channel(2);
    let notify = tx.clone();
    static CHANNEL: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    let exe = std::env::current_exe()?;
    let name = CHANNEL.get_or_init(|| crate::sillage_channel::channel(&exe));
    let server = crate::rustpilot::start(name, move || {
        let _ = notify.try_send(Event::Ready);
    });
    std::thread::scope(|scope| {
        scope.spawn(move || {
            while let Ok(buf) = read_message(&mut input) {
                let Ok(answer) = serde_json::from_slice(&buf) else {
                    break;
                };
                if tx.send(Event::Answer(answer)).is_err() {
                    return;
                }
            }
            let _ = tx.send(Event::Closed);
        });
        let mut serial = 0u64;
        let mut disconnected = false;
        while !disconnected {
            match rx.recv() {
                Ok(Event::Closed) | Err(_) => break,
                Ok(Event::Answer(_)) => continue,
                Ok(Event::Ready) => server.poll(|action, args| {
                    // This read is local to the connected installation. No extension
                    // round trip or extra native process is needed for a snapshot.
                    if action == "performance.get" && args.as_object().is_some_and(|p| p.is_empty()) {
                        return crate::performance::report(root);
                    }
                    serial += 1;
                    send(&mut out,&json!({"serial":serial,"action":action,"args":args})).map_err(|_|"Port RustChrome fermé")?;
                    let end = std::time::Instant::now() + Duration::from_secs(7);
                    loop {
                        let left = end.saturating_duration_since(std::time::Instant::now());
                        match rx.recv_timeout(left) {
                            Ok(Event::Answer(value)) if value["serial"] == serial => {
                                if action == "app.quit" && value["ok"] == true {
                                    crate::tray::pilot_quit();
                                }
                                return pilot_reply(value);
                            }
                            Ok(Event::Answer(_)) if !left.is_zero() => continue,
                            Ok(Event::Closed) => {disconnected = true; return Err("Port RustChrome fermé".into())}
                            _ => return Err("Réponse RustChrome indisponible. Vérifier l’état avant de répéter la commande.".into()),
                        }
                    }
                }),
            }
        }
    });
    Ok(())
}

pub fn serve(root: &Path, mut input: impl Read + Send, mut out: impl Write) -> io::Result<()> {
    // Drop the input buffer before dispatch, including for large sync messages.
    let request = serde_json::from_slice::<Value>(&read_message(&mut input)?);
    if request
        .as_ref()
        .is_ok_and(|v| v["op"] == "pilotSubscribe" && v["v"] == 1)
    {
        drop(request);
        return bridge(root, input, out);
    }
    let reply = match request
        .map_err(|_| "Message invalide.".to_string())
        .and_then(|v| dispatch(root, v, &mut out))
    {
        Ok(data) => {
            // Move the entire reply. Serializing it into a second JSON tree
            // can otherwise duplicate a full set of bookmarks or tabs.
            let mut envelope = json!({"ok":true});
            envelope["data"] = data;
            envelope
        }
        Err(e) => json!({"ok":false,"error":e}),
    };
    send(&mut out, &reply)
}
fn send(out: &mut impl Write, reply: &Value) -> io::Result<()> {
    let mut encoded = serde_json::to_vec(reply)?;
    if encoded.len() > MAX_RESPONSE {
        encoded = serde_json::to_vec(
            &json!({"ok":false,"error":"Trop de données pour un seul transfert. Sélectionnez moins de catégories."}),
        )?;
    }
    out.write_all(&(encoded.len() as u32).to_le_bytes())?;
    out.write_all(&encoded)?;
    out.flush()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "fjord-preview")]
    #[test]
    fn fjord_has_no_stable_update_or_windows_registration_actions() {
        let dir = tempfile::tempdir().unwrap();
        let profile = Uuid::new_v4();
        let request = |op| {
            dispatch(
                dir.path(),
                json!({"op":op, "profile":profile}),
                &mut io::sink(),
            )
        };
        let info = request("hello").unwrap();
        assert_eq!(info["preview"], true);
        assert_eq!(info["channel"], false);
        assert_eq!(info["published"], Value::Null);
        assert!(info["engine"].as_str().unwrap().starts_with("Chromium "));
        for op in ["appUpdate", "engineCheck", "defaultApps"] {
            assert!(request(op).unwrap_err().contains("prévisualisation"));
        }
        let options = request("windowsOptions").unwrap();
        assert_eq!(options["startup"], Value::Null);
        assert_eq!(options["tray"], false);
        assert!(
            options["startupError"]
                .as_str()
                .unwrap()
                .contains("prévisualisation")
        );
    }

    #[test]
    fn pilot_preserves_reply_shape_without_copying_lists() {
        let response = json!({"serial":1,"ok":true,"data":{"items":["été","automne"]}});
        let pointer = response["data"]["items"][0].as_str().unwrap().as_ptr();
        let result = pilot_reply(response).unwrap();
        assert_eq!(result, json!({"items":["été","automne"]}));
        assert_eq!(pointer, result["items"][0].as_str().unwrap().as_ptr());
        assert_eq!(pilot_reply(json!({"ok":true})), Ok(Value::Null));
        assert_eq!(
            pilot_reply(json!({"ok":false,"error":"refus"})),
            Err("refus".into())
        );
    }
    #[test]
    fn account_switch_cannot_interrupt_a_sync() {
        let d = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let guard = transaction(d.path(), id, "google").unwrap();
        for op in ["connect", "disconnect", "sync", "recovery", "restore"] {
            let cmd = json!({"op":op,"provider":"google","profile":id});
            assert!(
                dispatch(d.path(), cmd, &mut io::sink())
                    .unwrap_err()
                    .contains("déjà en cours")
            );
        }
        assert!(transaction(d.path(), id, "microsoft").is_ok());
        assert!(transaction(d.path(), Uuid::new_v4(), "google").is_ok());
        assert!(transaction(d.path(), id, "../other").is_err());
        drop(guard);
        assert!(
            dispatch(
                d.path(),
                json!({"op":"status","provider":"google","profile":id}),
                &mut io::sink()
            )
            .is_ok()
        );
    }
    #[test]
    fn messages() {
        let d = tempfile::tempdir().unwrap();
        for (c, success) in [
            (json!({"op":"hello","profile":Uuid::new_v4()}), true),
            (json!({"op":"spaces","profile":"../a"}), false),
            (json!({"op":"open","profile":Uuid::new_v4()}), false),
        ] {
            let body = c.to_string();
            let bytes = [
                (body.len() as u32).to_le_bytes().as_slice(),
                body.as_bytes(),
            ]
            .concat();
            let mut out = vec![];
            serve(d.path(), bytes.as_slice(), &mut out).unwrap();
            assert_eq!(
                u32::from_le_bytes(out[..4].try_into().unwrap()) as usize,
                out.len() - 4
            );
            let v: Value = serde_json::from_slice(&out[4..]).unwrap();
            assert_eq!(v["ok"], success);
        }
        assert!(serve(d.path(), [255; 4].as_slice(), vec![]).is_err());
    }
}
