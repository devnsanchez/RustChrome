//! Synchronisation de profils RustChrome sur Windows.
#![forbid(unsafe_code)]
mod folder;
mod google;
mod oauth;
mod remote;
#[cfg(test)]
mod tests;
mod vault;

pub use folder::bind_selected_folder;
use oauth::ClientInfo;
use remote::{CONFLICT, Drive, Store};
use serde_json::{Value, json};
use std::path::Path;
use vault::{Vault, fingerprint, seal, unseal};

/// Stable identity of an explicitly removed bookmark or history URL.
/// The extension hashes the identical UTF-8 bytes with Web Crypto.
pub fn change_digest(bytes: &[u8]) -> String {
    const HEX: &[u8] = b"0123456789abcdef";
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let mut output = String::with_capacity(64);
    for &byte in digest.as_ref() {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 15) as usize] as char);
    }
    output
}

type Result<T> = std::result::Result<T, String>;
fn error(message: &str) -> String {
    message.to_owned()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Provider {
    Google,
    Microsoft,
    Folder,
}
impl Provider {
    fn id(self) -> &'static str {
        match self {
            Provider::Google => "google",
            Provider::Microsoft => "microsoft",
            Provider::Folder => "folder",
        }
    }
}

fn required<'a>(cmd: &'a Value, field: &str) -> Result<&'a str> {
    cmd.get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Champ {field} manquant."))
}

fn status(
    dir: &Path,
    profile: &str,
    provider: Provider,
    client: &ClientInfo,
    vault: &Vault,
) -> Result<Value> {
    if provider == Provider::Google {
        return google::status(dir, profile, client, vault);
    }
    let configured = !client.id.is_empty();
    Ok(json!({
        "configured": configured,
        "customClient": vault.state.personal_client.is_some(),
        "connected": configured && vault.state.refresh.is_some() && vault.state.client_id.as_ref() == Some(&client.id),
        "hasKey": vault.state.key.is_some()
    }))
}

/// Blocking native requests. Call only from the trusted browser interface.
/// The function never extracts, reads or migrates Chromium credentials.
pub fn handle(dir: &Path, command: &Value) -> std::result::Result<Value, String> {
    handle_with_browser(dir, command, |_| {
        Err(error(
            "Autorisez la connexion depuis une fenêtre RustChrome.",
        ))
    })
}

/// The callback must open the supplied HTTPS authorization URL in a normal
/// RustChrome tab. It never receives an access token, code or client secret.
pub fn handle_with_browser(
    dir: &Path,
    command: &Value,
    open: impl FnOnce(&str) -> Result<()>,
) -> Result<Value> {
    handle_with_cancellation(dir, command, open, || false)
}

/// Poll a nonblocking cancellation callback only while waiting for the
/// browser's OAuth redirect. A cancelled request never exchanges a code.
pub fn handle_with_cancellation(
    dir: &Path,
    command: &Value,
    open: impl FnOnce(&str) -> Result<()>,
    cancelled: impl FnMut() -> bool,
) -> Result<Value> {
    let provider = match required(command, "provider")? {
        "google" => Provider::Google,
        "microsoft" => Provider::Microsoft,
        "folder" | "folder2" => Provider::Folder,
        _ => return Err(error("Fournisseur inconnu.")),
    };
    let op = required(command, "op")?;
    let profile = required(command, "profile")?;
    if provider == Provider::Folder {
        if matches!(op, "configureOAuth" | "clearOAuth" | "importGoogleClient") {
            return Err(error(
                "Les dossiers ne nécessitent aucune application OAuth.",
            ));
        }
        return folder::handle(dir, profile, op, command);
    }
    let mut vault = Vault::acquire(dir, provider, profile)?;
    if matches!(op, "configureOAuth" | "clearOAuth" | "importGoogleClient") {
        oauth::update_registration(provider, command, &mut vault)?;
    }
    let info = ClientInfo::load(provider, &vault);
    let report = |v: &Vault| status(dir, profile, provider, &info, v);
    if provider == Provider::Google {
        if op == "connect" {
            google::require_disconnected(&vault, &info)?;
        }
        if op == "disconnect" && command.get("binding").is_some() {
            google::Account::open(dir, profile, &info, &vault)?.check(command)?;
        }
    }
    if provider == Provider::Google && matches!(op, "recovery" | "restore" | "pull" | "push") {
        let mut account = google::Account::open(dir, profile, &info, &vault)?;
        account.check(command)?;
        if op == "recovery" {
            return Ok(json!({"key":vault::recovery(account.require_key(&vault)?)}));
        }
        if op != "restore" {
            account.require_key(&vault)?;
        }
        let client = remote::client()?;
        let token = info.refresh(&client, &mut vault)?;
        let store = Drive {
            client: &client,
            token: &token,
            provider,
        };
        if op == "restore" {
            account.restore(&mut vault, command, &store)?;
            drop(account);
            return report(&vault);
        }
        return synchronize(command, &mut account.keys, provider, &store);
    }
    match op {
        "status" | "configureOAuth" | "clearOAuth" | "importGoogleClient" => report(&vault),
        "disconnect" => {
            vault.state.disconnect();
            vault.save()?;
            report(&vault)
        }
        "recovery" => Ok(json!({"key":vault::recovery(vault.ensure_key()?)})),
        "restore" => {
            let key = vault::parse_recovery(required(command, "key")?)?;
            if vault.state.key.is_some_and(|k| k != key)
                && command.get("replace") != Some(&Value::Bool(true))
            {
                return Err(error(
                    "Une autre clé locale existe. Sauvegardez-la puis confirmez son remplacement.",
                ));
            }
            vault.state.key = Some(key);
            vault.save()?;
            Ok(json!({"hasKey":true}))
        }
        "connect" | "pull" | "push" => {
            if info.id.is_empty() {
                return Err(error(
                    "Configurez d’abord une application de bureau pour ce fournisseur dans Mon profil.",
                ));
            }
            let client = remote::client()?;
            if op == "connect" {
                let access = info.connect(&client, &mut vault, open, cancelled)?;
                if provider == Provider::Google {
                    let mut account = google::Account::open(dir, profile, &info, &vault)?;
                    account.provision(
                        &mut vault,
                        &Drive {
                            client: &client,
                            token: &access,
                            provider,
                        },
                    )?;
                }
                vault.save()?;
                return report(&vault);
            }
            let token = info.refresh(&client, &mut vault)?;
            let store = Drive {
                client: &client,
                token: &token,
                provider,
            };
            synchronize(command, &mut vault, provider, &store)
        }
        _ => Err(error("Commande de synchronisation inconnue.")),
    }
}

#[test]
fn closing_the_oauth_port_releases_the_profile_without_exchanging_a_code() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dir = temp.path();
    let command = |op| json!({"op":op,"provider":"google","profile":"cancel-test"});
    let mut setup = command("configureOAuth");
    setup["clientId"] = json!("cancel-test.apps.googleusercontent.com");
    let before = handle_with_cancellation(
        dir,
        &setup,
        |_| panic!("Setup must not open a browser"),
        || panic!("Only the OAuth wait may poll cancellation"),
    )?;
    let mut opened = None;
    let mut polls = 0;
    // No browser, incoming request or provider server. Simulate an open
    // port for one poll, followed by a disconnect on the next poll.
    let result = handle_with_cancellation(
        dir,
        &command("connect"),
        |_| {
            opened = Some(std::time::Instant::now());
            Ok(())
        },
        || {
            polls += 1;
            polls >= 2
        },
    );
    assert_eq!(result, Err(error("Connexion annulée.")));
    assert_eq!(polls, 2);
    assert!(opened.unwrap().elapsed() < std::time::Duration::from_secs(3));
    assert_eq!(handle(dir, &command("status"))?, before);
    Ok(())
}

fn synchronize(
    cmd: &Value,
    vault: &mut Vault,
    provider: Provider,
    store: &impl Store,
) -> Result<Value> {
    let document = store.lookup()?;
    let owner = vault
        .state
        .binding
        .clone()
        .filter(|_| provider == Provider::Google);
    let mut current = None;
    let mut version = None;
    if let Some(doc) = &document {
        let key = vault
            .state
            .key
            .as_ref()
            .ok_or_else(|| error("Une sauvegarde existe. Importez sa clé de récupération."))?;
        let bytes = store.download(doc)?;
        current = Some(match &owner {
            Some(owner) => vault::unseal_for_account(&bytes, key, owner)?,
            None => unseal(&bytes, key, provider)?,
        });
        version = Some(fingerprint(&bytes));
    }
    if cmd["op"] == "pull" {
        return Ok(json!({"data": current, "version": version}));
    }
    if cmd.get("version") != Some(&json!(version)) {
        return Err(error(CONFLICT));
    }
    let value = cmd
        .get("data")
        .filter(|v| !v.is_null())
        .ok_or_else(|| error("Document manquant."))?;
    if current.as_ref() == Some(value) {
        return Ok(json!({"version": version}));
    }
    let output = match &owner {
        Some(owner) => vault::seal_for_account(value, vault.ensure_key()?, owner)?,
        None => seal(value, vault.ensure_key()?, provider)?,
    };
    // Recheck the revision even for providers that omit their entity tag.
    if store.lookup()? != document {
        return Err(error(CONFLICT));
    }
    store.upload(document.as_ref(), &output)?;
    let saved = store.lookup()?.ok_or_else(|| error(CONFLICT))?;
    if store.download(&saved)? != output {
        return Err(error(CONFLICT));
    }
    Ok(json!({"version":fingerprint(&output)}))
}
