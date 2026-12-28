//! Native OAuth with PKCE. The browser never supplies an issuer or a redirect URI.
use crate::{
    Provider, Result, error, google,
    remote::read_limited,
    vault::{PersonalClient, Vault, fingerprint, random},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use reqwest::blocking::Client;
use serde::Deserialize;
use serde_json::Value;
use std::{
    env, fs,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::Path,
    thread,
    time::{Duration, Instant},
};
use url::Url;
use windows_dpapi::{Scope, decrypt_data};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

#[cfg(test)]
mod tests;

const REAUTH: &str = "Connexion refusée ou expirée. Reconnectez le compte.";
const NETWORK: &str = "Connexion au service d’authentification impossible.";
const DESKTOP_FILE_ERROR: &str =
    "Choisissez le fichier JSON d’un client Google de type Application de bureau.";
const GOOGLE_ENTROPY: &[u8] = b"Sillage Google Desktop Client v1";
const DESKTOP_LIMIT: usize = 64 * 1024;

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
struct Registration {
    #[serde(default)]
    google_client_id: String,
    #[serde(default)]
    google_client_secret: String,
    #[serde(default)]
    microsoft_client_id: String,
}

pub struct ClientInfo {
    pub id: String,
    secret: Zeroizing<String>,
    provider: Provider,
}

fn google_id(id: &str) -> bool {
    id.len() <= 256
        && id
            .strip_suffix(".apps.googleusercontent.com")
            .is_some_and(|label| {
                label.starts_with(|c: char| c.is_ascii_alphanumeric())
                    && label.ends_with(|c: char| c.is_ascii_alphanumeric())
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
}

fn microsoft_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
        && id != "00000000-0000-0000-0000-000000000000"
}

fn personal_client(provider: Provider, cmd: &Value) -> Result<PersonalClient> {
    let id = crate::required(cmd, "clientId")?.trim();
    let secret = match cmd.get("clientSecret") {
        None => "",
        Some(value) => value
            .as_str()
            .ok_or("Paramètre client_secret incorrect.")?
            .trim(),
    };
    desktop_client(provider, id, secret)
}

fn desktop_client(provider: Provider, id: &str, secret: &str) -> Result<PersonalClient> {
    match provider {
        Provider::Google => {
            if !google_id(id) {
                return Err(error(
                    "Saisissez l’identifiant du client Google de bureau se terminant par .apps.googleusercontent.com.",
                ));
            }
            if secret.len() > 512
                || !secret
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.~".contains(&c))
            {
                return Err(error(
                    "Vérifiez le paramètre client_secret du client Google de bureau.",
                ));
            }
        }
        Provider::Microsoft => {
            if !microsoft_id(id) {
                return Err(error(
                    "Saisissez l’ID d’application Microsoft au format 8-4-4-4-12.",
                ));
            }
            if !secret.is_empty() {
                return Err(error(
                    "Une application Microsoft de bureau utilise uniquement l’ID client.",
                ));
            }
        }
        Provider::Folder => return Err(error("Fournisseur OAuth inconnu.")),
    }
    Ok(PersonalClient {
        id: id.into(),
        secret: secret.into(),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GoogleDownload {
    installed: InstalledClient,
}

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
struct InstalledClient {
    client_id: String,
    #[serde(default)]
    client_secret: String,
}

// Bound both the metadata and the read itself. Keep even a failed partial
// read in a zeroizing buffer, including the legacy plaintext registration.
fn read_registration(path: &Path, limit: usize) -> Option<Zeroizing<Vec<u8>>> {
    let info = fs::symlink_metadata(path).ok()?;
    if !info.is_file() || !(1..=limit as u64).contains(&info.len()) {
        return None;
    }
    let mut bytes = Zeroizing::new(Vec::with_capacity(limit + 1));
    fs::File::open(path)
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (1..=limit).contains(&bytes.len()).then_some(bytes)
}

fn desktop_json(bytes: &[u8]) -> Result<PersonalClient> {
    if !(1..=DESKTOP_LIMIT).contains(&bytes.len()) {
        return Err(error(DESKTOP_FILE_ERROR));
    }
    // Deliberately ignore all provider URLs and redirect URIs supplied by
    // downloaded JSON. The native implementation pins the actual endpoints.
    let download: GoogleDownload =
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
            .map_err(|_| error(DESKTOP_FILE_ERROR))?;
    desktop_client(
        Provider::Google,
        &download.installed.client_id,
        &download.installed.client_secret,
    )
}

fn import_desktop_file(path: &Path) -> Result<PersonalClient> {
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        return Err(error(DESKTOP_FILE_ERROR));
    }
    let bytes = read_registration(path, DESKTOP_LIMIT).ok_or(DESKTOP_FILE_ERROR)?;
    desktop_json(&bytes)
}

fn legacy_registration(directory: &Path) -> Option<Registration> {
    let data = read_registration(&directory.join("sillage-cloud.json"), 16 * 1024)?;
    serde_json::from_slice(&data).ok()
}

fn common_google(
    directory: Option<&Path>,
    variable: impl Fn(&str) -> Option<String>,
) -> Option<PersonalClient> {
    // Never mix an ID from one source with the desktop parameter of another.
    let id = variable("SILLAGE_GOOGLE_CLIENT_ID");
    let secret = variable("SILLAGE_GOOGLE_CLIENT_SECRET").map(Zeroizing::new);
    if id.is_some() || secret.is_some() {
        return desktop_client(
            Provider::Google,
            id?.trim(),
            secret.as_ref().map_or("", |s| s.trim()),
        )
        .ok();
    }
    let directory = directory?;
    let protected = directory.join("sillage-google.dpapi");
    match fs::symlink_metadata(&protected) {
        Ok(_) => {
            let blob = read_registration(&protected, DESKTOP_LIMIT)?;
            let plain =
                Zeroizing::new(decrypt_data(&blob, Scope::User, Some(GOOGLE_ENTROPY)).ok()?);
            desktop_json(&plain).ok()
        }
        // Only a missing file permits a downgrade to plaintext configuration.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let legacy = legacy_registration(directory)?;
            desktop_client(
                Provider::Google,
                legacy.google_client_id.trim(),
                legacy.google_client_secret.trim(),
            )
            .ok()
        }
        Err(_) => None,
    }
}

/// Only accept desktop client credentials. Origins, scopes, issuers, callback
/// addresses and endpoints are fixed by the native OAuth implementation.
pub fn update_registration(provider: Provider, cmd: &Value, vault: &mut Vault) -> Result<()> {
    let configure = cmd["op"] == "configureOAuth";
    if cmd.as_object().is_none_or(|fields| {
        fields.keys().any(|key| {
            !matches!(key.as_str(), "op" | "profile" | "provider")
                && !(configure && matches!(key.as_str(), "clientId" | "clientSecret"))
        })
    }) {
        return Err(error("Paramètres d’application inattendus."));
    }
    let next = if configure {
        Some(personal_client(provider, cmd)?)
    } else if cmd["op"] == "importGoogleClient" && provider == Provider::Google {
        let path = rfd::FileDialog::new()
            .set_title("RustChrome • Choisissez le client Google de bureau")
            .add_filter("Client Google de bureau", &["json"])
            .pick_file()
            .ok_or("Importation du client Google annulée.")?;
        Some(import_desktop_file(&path)?)
    } else if cmd["op"] == "clearOAuth" {
        if vault.state.personal_client.is_none() {
            return Ok(());
        }
        None
    } else {
        return Err(error("Commande OAuth inconnue."));
    };
    // Validate before changing anything. Invalidate old tokens and replace
    // the registration in one atomic DPAPI write, retaining the recovery key.
    vault.state.disconnect();
    vault.state.personal_client = next;
    vault.save()
}

impl ClientInfo {
    pub fn load(provider: Provider, vault: &Vault) -> Self {
        Self::load_from(
            provider,
            vault,
            env::current_exe().ok().as_deref().and_then(Path::parent),
            |name| env::var_os(name).map(|s| s.into_string().unwrap_or_default()),
        )
    }

    fn load_from(
        provider: Provider,
        vault: &Vault,
        directory: Option<&Path>,
        variable: impl Fn(&str) -> Option<String>,
    ) -> Self {
        if let Some(personal) = &vault.state.personal_client {
            return Self {
                id: personal.id.clone(),
                secret: Zeroizing::new(personal.secret.clone()),
                provider,
            };
        }
        let mut info = Self {
            id: String::new(),
            secret: Zeroizing::new(String::new()),
            provider,
        };
        match provider {
            Provider::Folder => {}
            Provider::Google => {
                if let Some(mut client) = common_google(directory, variable) {
                    info.id = std::mem::take(&mut client.id);
                    info.secret = Zeroizing::new(std::mem::take(&mut client.secret));
                }
            }
            Provider::Microsoft => {
                info.id = variable("SILLAGE_MICROSOFT_CLIENT_ID")
                    .or_else(|| {
                        directory
                            .and_then(legacy_registration)
                            .map(|r| r.microsoft_client_id.clone())
                    })
                    .unwrap_or_default()
                    .trim()
                    .to_owned();
            }
        }
        info
    }

    fn authorization_url(&self, redirect: &str, state: &str, verifier: &str) -> Result<Url> {
        let (auth, scope) = match self.provider {
            Provider::Folder => return Err(error(REAUTH)),
            Provider::Google => (
                "https://accounts.google.com/o/oauth2/v2/auth",
                "openid email https://www.googleapis.com/auth/drive.appdata",
            ),
            Provider::Microsoft => (
                "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
                "offline_access https://graph.microsoft.com/Files.ReadWrite.AppFolder",
            ),
        };
        let mut url = Url::parse(auth).map_err(|_| error(NETWORK))?;
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.id.as_str()),
            ("redirect_uri", redirect),
            ("scope", scope),
            ("response_type", "code"),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("code_challenge", &fingerprint(verifier.as_bytes())),
        ]);
        if self.provider == Provider::Google {
            url.query_pairs_mut()
                .append_pair("access_type", "offline")
                .append_pair("prompt", "consent select_account");
        } else {
            url.query_pairs_mut()
                .append_pair("prompt", "select_account");
        }
        Ok(url)
    }

    pub fn connect(
        &self,
        client: &Client,
        vault: &mut Vault,
        open: impl FnOnce(&str) -> Result<()>,
        cancelled: impl FnMut() -> bool,
    ) -> Result<Zeroizing<String>> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| error(NETWORK))?;
        let host = match self.provider {
            Provider::Folder => return Err(error(REAUTH)),
            Provider::Google => "127.0.0.1",
            Provider::Microsoft => "localhost",
        };
        let authority = format!(
            "{host}:{}",
            listener.local_addr().map_err(|_| error(NETWORK))?.port()
        );
        let redirect = format!("http://{authority}/");
        let state = B64.encode(random::<32>()?);
        let verifier = Zeroizing::new(B64.encode(random::<48>()?));
        let url = self.authorization_url(&redirect, &state, &verifier)?;
        open(url.as_str())?;
        let code = Zeroizing::new(wait_for_code(listener, &authority, &state, cancelled)?);
        let tokens = self.exchange(
            client,
            vec![
                ("grant_type", "authorization_code"),
                ("redirect_uri", &redirect),
                ("code", &code),
                ("code_verifier", &verifier),
            ],
        )?;
        let access = Zeroizing::new(tokens.access_token);
        vault.state.disconnect();
        if self.provider == Provider::Google {
            vault.state.google = Some(google::userinfo(client, &access)?);
        }
        vault.state.refresh = Some(tokens.refresh_token.ok_or_else(|| error(REAUTH))?);
        vault.state.client_id = Some(self.id.clone());
        // The caller verifies Drive access and account ownership before commit.
        Ok(access)
    }

    pub fn refresh(&self, client: &Client, vault: &mut Vault) -> Result<Zeroizing<String>> {
        if vault.state.client_id.as_ref() != Some(&self.id) {
            return Err(error(REAUTH));
        }
        let refresh = vault
            .state
            .refresh
            .as_deref()
            .ok_or_else(|| error(REAUTH))?;
        let tokens = self.exchange(
            client,
            vec![("grant_type", "refresh_token"), ("refresh_token", refresh)],
        )?;
        let access = Zeroizing::new(tokens.access_token);
        let mut changed = false;
        if self.provider == Provider::Google {
            let identity = google::userinfo(client, &access)?;
            let previous = vault.state.google.as_ref().ok_or(REAUTH)?;
            if identity.sub != previous.sub {
                return Err(error(
                    "Le compte Google a changé. Reconnectez-vous dans ce profil.",
                ));
            }
            if identity.email != previous.email {
                vault.state.google = Some(identity);
                changed = true;
            }
        }
        if let Some(replacement) = tokens.refresh_token {
            vault.state.refresh = Some(replacement);
            changed = true;
        }
        if changed {
            vault.save()?;
        }
        Ok(access)
    }

    fn exchange<'a>(
        &'a self,
        client: &Client,
        mut values: Vec<(&'a str, &'a str)>,
    ) -> Result<Tokens> {
        let endpoint = match self.provider {
            Provider::Folder => return Err(error(REAUTH)),
            Provider::Google => "https://oauth2.googleapis.com/token",
            Provider::Microsoft => "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
        };
        values.push(("client_id", &self.id));
        if !self.secret.is_empty() {
            values.push(("client_secret", &self.secret));
        }
        let response = client
            .post(endpoint)
            .form(&values)
            .send()
            .map_err(|_| error(NETWORK))?;
        if !response.status().is_success() {
            return Err(error(REAUTH));
        }
        let body = Zeroizing::new(read_limited(response, 65536)?);
        let tokens: Tokens = serde_json::from_slice(&body).map_err(|_| error(REAUTH))?;
        if tokens.access_token.is_empty()
            || tokens.refresh_token.as_ref().is_some_and(String::is_empty)
        {
            return Err(error(REAUTH));
        }
        Ok(tokens)
    }
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
}

fn wait_for_code(
    listener: TcpListener,
    host: &str,
    state: &str,
    mut cancelled: impl FnMut() -> bool,
) -> Result<String> {
    listener.set_nonblocking(true).map_err(|_| error(NETWORK))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        if cancelled() {
            return Err(error("Connexion annulée."));
        }
        let mut stream = match listener.accept() {
            Ok((socket, peer)) if peer.ip().is_loopback() => socket,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(75));
                continue;
            }
            _ => return Err(error(NETWORK)),
        };
        // On Windows an accepted socket can inherit non-blocking mode. Only
        // the listener needs it. The stream uses bounded read/write timeouts.
        if stream.set_nonblocking(false).is_err() {
            continue;
        }
        let code = parse_request(&mut stream, host, state);
        if cancelled() {
            return Err(error("Connexion annulée."));
        }
        let (status, msg) = match &code {
            Some(Ok(_)) => (
                "200 OK",
                "Autorisation reçue. Vous pouvez revenir dans RustChrome.",
            ),
            Some(Err(_)) => (
                "400 Bad Request",
                "Autorisation refusée. Revenez dans RustChrome.",
            ),
            None => ("400 Bad Request", "Requête ignorée."),
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{msg}",
            msg.len()
        );
        // The reply includes its exact length and requests Connection: close.
        // Give the browser a bounded chance to consume it before closing
        // the Windows socket or exiting the short-lived native process.
        if stream.write_all(response.as_bytes()).is_ok()
            && stream
                .set_read_timeout(Some(Duration::from_millis(150)))
                .is_ok()
        {
            let _ = stream.read(&mut [0; 1]);
            let _ = stream.shutdown(Shutdown::Write);
        }
        if let Some(result) = code {
            return result;
        }
    }
    Err(error("Temps de connexion dépassé. Relancez la connexion."))
}

fn parse_request(stream: &mut TcpStream, host: &str, state: &str) -> Option<Result<String>> {
    let start = Instant::now();
    let timeout = Duration::from_secs(2);
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    let mut buffer = [0; 16384];
    let mut len = 0;
    while len < buffer.len() && start.elapsed() < timeout {
        let n = stream.read(&mut buffer[len..]).ok()?;
        if n == 0 {
            return None;
        }
        len += n;
        if buffer[..len].windows(4).any(|s| s == b"\r\n\r\n") {
            return parse_callback(std::str::from_utf8(&buffer[..len]).ok()?, host, state);
        }
    }
    None
}

fn parse_callback(request: &str, host: &str, state: &str) -> Option<Result<String>> {
    let (headers, _) = request.split_once("\r\n\r\n")?;
    let mut lines = headers.lines();
    let query = lines
        .next()?
        .strip_prefix("GET /?")?
        .strip_suffix(" HTTP/1.1")?;
    let mut hosts = lines
        .filter_map(|line| line.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
    if hosts.next()?.1.trim() != host || hosts.next().is_some() {
        return None;
    }
    let pairs = url::form_urlencoded::parse(query.as_bytes()).collect::<Vec<_>>();
    let mut states = pairs.iter().filter(|(k, _)| k == "state");
    if states.next()?.1 != state || states.next().is_some() {
        return None;
    }
    let mut codes = pairs.iter().filter(|(k, _)| k == "code");
    let code = codes.next();
    if pairs.iter().any(|(k, _)| k == "error") || codes.next().is_some() {
        return Some(Err(error(REAUTH)));
    }
    Some(
        code.filter(|(_, v)| !v.is_empty())
            .map(|(_, v)| v.to_string())
            .ok_or_else(|| error(REAUTH)),
    )
}
