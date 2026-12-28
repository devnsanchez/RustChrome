//! Optional post-exit updater. The URL and Ed25519 verification key are fixed by
//! the distributor at build time. There is deliberately no command-line override.
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]

use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::{Url, blocking::Client};
use ring::{digest, signature};
use serde::Deserialize;
use std::{
    env, fs,
    io::{self, Read},
    process::{Command, ExitCode},
    time::{Duration, SystemTime},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_MANIFEST: u64 = 32 * 1024;
const MAX_INSTALLER: u64 = 1024 * 1024 * 1024;
const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    target: String,
    version: String,
    url: String,
    bytes: u64,
    sha256: String,
}

fn version(text: &str) -> Result<[u16; 3]> {
    let parts: Vec<_> = text
        .split('.')
        .map(str::parse::<u16>)
        .collect::<std::result::Result<_, _>>()?;
    let [a, b, c] = parts.as_slice() else {
        return Err("invalid version".into());
    };
    if format!("{a}.{b}.{c}") != text {
        return Err("non-canonical version".into());
    }
    Ok([*a, *b, *c])
}

fn checked_url(text: &str) -> Result<Url> {
    let url = Url::parse(text)?;
    if url.scheme() != "https"
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid distribution URL".into());
    }
    Ok(url)
}

fn release(bytes: &[u8], key: &[u8], installed: &str) -> Result<Option<Release>> {
    if bytes.len() as u64 > MAX_MANIFEST {
        return Err("manifest too large".into());
    }
    let envelope: Envelope = serde_json::from_slice(bytes)?;
    let raw = STANDARD.decode(envelope.payload)?;
    let sig = STANDARD.decode(envelope.signature)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, key)
        .verify(&raw, &sig)
        .map_err(|_| "invalid manifest signature")?;

    let item: Release = serde_json::from_slice(&raw)?;
    if item.target != "sillage-windows-x64-stable"
        || !(1..=MAX_INSTALLER).contains(&item.bytes)
        || STANDARD.decode(&item.sha256)?.len() != digest::SHA256_OUTPUT_LEN
    {
        return Err("wrong target, size or digest".into());
    }
    checked_url(&item.url)?;
    Ok((version(&item.version)? > version(installed)?).then_some(item))
}

fn verify_installer(mut stream: impl Read, release: &Release) -> Result<()> {
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buffer = [0; 64 * 1024];
    let mut size = 0u64;
    loop {
        let n = stream.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > release.bytes {
            return Err("unexpected installer length".into());
        }
        hash.update(&buffer[..n]);
    }
    if size != release.bytes || STANDARD.encode(hash.finish()) != release.sha256 {
        return Err("installer digest or length mismatch".into());
    }
    Ok(())
}

fn run() -> Result<()> {
    let (Some(feed), Some(key)) = (
        option_env!("SILLAGE_UPDATE_URL"),
        option_env!("SILLAGE_UPDATE_KEY"),
    ) else {
        // A local, unconfigured build must not contact any service.
        return Ok(());
    };
    let feed = checked_url(feed)?;
    let key = STANDARD.decode(key)?;
    if key.len() != 32 {
        return Err("invalid distributor key".into());
    }

    let local = env::var_os("LOCALAPPDATA").ok_or("missing local application directory")?;
    let folder = std::path::PathBuf::from(local)
        .join("Sillage")
        .join("Updates");
    fs::create_dir_all(&folder)?;
    let stamp = folder.join("last-check");
    if let Ok(last) = fs::metadata(&stamp).and_then(|item| item.modified())
        && SystemTime::now()
            .duration_since(last)
            .is_ok_and(|age| age < CHECK_INTERVAL)
    {
        return Ok(());
    }

    let client = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
        .build()?;
    let mut bytes = vec![];
    client
        .get(feed)
        .timeout(Duration::from_secs(30))
        .send()?
        .error_for_status()?
        .take(MAX_MANIFEST + 1)
        .read_to_end(&mut bytes)?;
    let installed = option_env!("SILLAGE_INSTALLED_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"));
    let Some(item) = release(&bytes, &key, installed)? else {
        fs::write(stamp, [])?;
        return Ok(());
    };

    let response = client
        .get(checked_url(&item.url)?)
        .send()?
        .error_for_status()?;
    let mut temp = tempfile::NamedTempFile::new_in(&folder)?;
    if io::copy(&mut response.take(item.bytes + 1), &mut temp)? != item.bytes {
        return Err("incorrect installer length".into());
    }
    temp.as_file().sync_all()?;
    // Close the writer before locking against changes, keeping the lock through CreateProcess.
    let path = temp.into_temp_path();
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ
    }
    let handle = options.open(&path)?;
    verify_installer(&handle, &item)?;
    // Windows requires a .exe suffix. Persist the verified download, reopen it with a
    // write/delete exclusion lock and check again after the rename.
    drop(handle);
    let installer = folder.join("RustChrome-Setup.exe");
    path.persist(&installer)?;
    let handle = options.open(&installer)?;
    verify_installer(&handle, &item)?;
    let _child = Command::new(&installer).arg("/S").spawn()?;
    drop(handle);
    // Let NSIS replace this process after exit. A spawned setup can still fail,
    // so only the no-new-release branch above records a successful check.
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use serde_json::{Value, json};

    fn key() -> Ed25519KeyPair {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn item() -> Value {
        json!({
            "version":"0.2.0", "target":"sillage-windows-x64-stable",
            "url":"https://example.com/installer.exe", "bytes":3,
            "sha256": STANDARD.encode(digest::digest(&digest::SHA256, b"abc"))
        })
    }

    fn signed(key: &Ed25519KeyPair, payload: &Value) -> Vec<u8> {
        let raw = serde_json::to_vec(payload).unwrap();
        serde_json::to_vec(&json!({
            "signature": STANDARD.encode(key.sign(&raw)),
            "payload": STANDARD.encode(raw)
        }))
        .unwrap()
    }

    #[test]
    fn only_a_newer_signed_release_is_eligible() {
        let signer = key();
        let data = signed(&signer, &item());
        let public = signer.public_key().as_ref();
        assert!(release(&data, public, "0.1.0").unwrap().is_some());
        assert!(release(&data, public, "0.2.0").unwrap().is_none());
        assert!(release(&data, public, "0.10.0").unwrap().is_none());
        assert!(release(&data, key().public_key().as_ref(), "0.1.0").is_err());
        assert!(release(&serde_json::to_vec(&item()).unwrap(), public, "0.1.0").is_err());
    }

    #[test]
    fn altered_payload_is_refused() {
        let signer = key();
        let mut data: Value = serde_json::from_slice(&signed(&signer, &item())).unwrap();
        data["payload"] = json!(STANDARD.encode(b"{}"));
        assert!(
            release(
                &serde_json::to_vec(&data).unwrap(),
                signer.public_key().as_ref(),
                "0.1.0"
            )
            .is_err()
        );
    }

    #[test]
    fn invalid_data_is_refused_even_when_signed() {
        let signer = key();
        for (field, value) in [
            ("target", json!("sillage-linux-x64-stable")),
            ("version", json!("0.3.0-beta")),
            ("url", json!("http://example.com/test.exe")),
            ("url", json!("file:///C:/test.exe")),
            ("bytes", json!(MAX_INSTALLER + 1)),
            ("sha256", json!("bad")),
        ] {
            let mut payload = item();
            payload[field] = value;
            assert!(
                release(
                    &signed(&signer, &payload),
                    signer.public_key().as_ref(),
                    "0.1.0"
                )
                .is_err()
            );
        }
    }

    #[test]
    fn both_length_and_hash_are_checked() {
        let item: Release = serde_json::from_value(item()).unwrap();
        assert!(verify_installer(&b"abc"[..], &item).is_ok());
        for body in [&b"ab"[..], &b"abd"[..], &b"abcd"[..]] {
            assert!(verify_installer(body, &item).is_err());
        }
    }
}
