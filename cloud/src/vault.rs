//! All sensitive local state is bound to the Windows user and profile.
use crate::{Provider, Result, error};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::{
    aead, digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use windows_dpapi::{Scope, decrypt_data, encrypt_data};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

const MAGIC: &[u8] = b"SILLAGE\x01";
const ACCOUNT_MAGIC: &[u8] = b"SILLAGE\x02";
const WRONG_KEY: &str = "Données illisibles. Vérifiez la clé de récupération et le compte.";
const INVALID_KEY: &str = "Clé RustChrome invalide ou incomplète.";
const LOCAL: &str =
    "Le coffre local est inaccessible. Vérifiez le compte Windows et l’espace disque.";
pub const LIMIT: usize = 4 * 1024 * 1024;
pub type Key = [u8; 32];

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| error("Générateur aléatoire indisponible."))?;
    Ok(bytes)
}

pub fn fingerprint(bytes: &[u8]) -> String {
    B64.encode(digest::digest(&digest::SHA256, bytes))
}

pub fn recovery(key: &Key) -> String {
    let mut payload = Zeroizing::new(Vec::from(key.as_slice()));
    payload.extend_from_slice(&digest::digest(&digest::SHA256, key).as_ref()[..5]);
    format!("SIL1-{}", B64.encode(&*payload))
}

pub fn parse_recovery(text: &str) -> Result<Key> {
    let value = text
        .trim()
        .strip_prefix("SIL1-")
        .filter(|s| s.len() == 50)
        .ok_or_else(|| error(INVALID_KEY))?;
    let bytes = Zeroizing::new(B64.decode(value).map_err(|_| error(INVALID_KEY))?);
    let (key, checksum) = bytes
        .split_at_checked(32)
        .ok_or_else(|| error(INVALID_KEY))?;
    if &digest::digest(&digest::SHA256, key).as_ref()[..5] != checksum {
        return Err(error(INVALID_KEY));
    }
    key.try_into().map_err(|_| error(INVALID_KEY))
}

fn cipher(key: &Key) -> Result<aead::LessSafeKey> {
    aead::UnboundKey::new(&aead::AES_256_GCM, key)
        .map(aead::LessSafeKey::new)
        .map_err(|_| error(INVALID_KEY))
}

pub fn seal(value: &Value, key: &Key, provider: Provider) -> Result<Vec<u8>> {
    seal_with_aad(value, key, MAGIC, provider.id())
}

pub fn seal_for_account(value: &Value, key: &Key, owner: &str) -> Result<Vec<u8>> {
    seal_with_aad(value, key, ACCOUNT_MAGIC, owner)
}

fn seal_with_aad(value: &Value, key: &Key, magic: &[u8], aad: &str) -> Result<Vec<u8>> {
    let mut data =
        Zeroizing::new(serde_json::to_vec(value).map_err(|_| error("Document invalide."))?);
    let nonce = random::<12>()?;
    if data.len() > LIMIT - MAGIC.len() - nonce.len() - aead::AES_256_GCM.tag_len() {
        return Err(error("Le document de synchronisation dépasse 4 Mio."));
    }
    cipher(key)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad),
            &mut *data,
        )
        .map_err(|_| error("Impossible de chiffrer les données."))?;
    Ok([magic, &nonce, &data].concat())
}

pub fn unseal(bytes: &[u8], key: &Key, provider: Provider) -> Result<Value> {
    unseal_with_aad(bytes, key, MAGIC, provider.id())
}

pub fn unseal_for_account(bytes: &[u8], key: &Key, owner: &str) -> Result<Value> {
    if bytes.starts_with(MAGIC) {
        return unseal(bytes, key, Provider::Google);
    }
    unseal_with_aad(bytes, key, ACCOUNT_MAGIC, owner)
}

fn unseal_with_aad(bytes: &[u8], key: &Key, magic: &[u8], aad: &str) -> Result<Value> {
    let (nonce, encrypted) = bytes
        .strip_prefix(magic)
        .and_then(|b| b.split_at_checked(12))
        .ok_or_else(|| error(WRONG_KEY))?;
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| error(WRONG_KEY))?;
    let mut data = Zeroizing::new(encrypted.to_vec());
    let plaintext = cipher(key)?
        .open_in_place(nonce, aead::Aad::from(aad), &mut data)
        .map_err(|_| error(WRONG_KEY))?;
    serde_json::from_slice(plaintext).map_err(|_| error(WRONG_KEY))
}

#[derive(Default, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Credentials {
    pub key: Option<Key>,
    pub client_id: Option<String>,
    pub refresh: Option<String>,
    #[serde(default)]
    pub personal_client: Option<PersonalClient>,
    #[serde(default)]
    pub google: Option<GoogleIdentity>,
    #[serde(default)]
    pub google_needs_key: bool,
    #[serde(default)]
    pub folder_path: Option<String>,
    #[serde(default)]
    pub binding: Option<String>,
    #[serde(default)]
    pub checkpoint: Option<Checkpoint>,
}

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct GoogleIdentity {
    pub sub: String,
    pub email: String,
    pub email_verified: bool,
}

// Kept separate from client_id, which records the client that obtained the
// current refresh token. A desktop app may be configured but disconnected.
#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct PersonalClient {
    pub id: String,
    pub secret: String,
}

impl Credentials {
    pub fn disconnect(&mut self) {
        self.google = None;
        self.google_needs_key = false;
        self.refresh.take().zeroize();
        self.client_id.take().zeroize();
    }
}

#[derive(Serialize, Deserialize, Zeroize)]
pub struct Checkpoint {
    pub writer: String,
    pub sequence: u64,
    pub hash: String,
}

pub struct Vault {
    _lock: File,
    path: PathBuf,
    entropy: String,
    pub state: Credentials,
}

impl Vault {
    pub fn acquire(root: &Path, provider: Provider, profile: &str) -> Result<Self> {
        if profile.is_empty()
            || profile.len() > 80
            || !profile
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err(error("Identifiant de profil invalide."));
        }
        let dir = root.join("sillage-cloud");
        fs::create_dir_all(&dir).map_err(|_| error(LOCAL))?;
        let stem = format!("{}-{profile}", provider.id());
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join(format!("{stem}.lock")))
            .map_err(|_| error(LOCAL))?;
        lock.try_lock()
            .map_err(|_| error("Cette synchronisation est déjà en cours."))?;
        let path = dir.join(format!("{stem}.dpapi"));
        let entropy = format!("sillage-cloud-v1:{stem}");
        let state = match fs::metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Credentials::default(),
            Ok(meta) if (1..=128 * 1024).contains(&meta.len()) => {
                let blob = fs::read(&path).map_err(|_| error(LOCAL))?;
                let plain = Zeroizing::new(
                    decrypt_data(&blob, Scope::User, Some(entropy.as_bytes()))
                        .map_err(|_| error(LOCAL))?,
                );
                serde_json::from_slice(&plain).map_err(|_| error(LOCAL))?
            }
            _ => return Err(error(LOCAL)),
        };
        Ok(Self {
            _lock: lock,
            path,
            entropy,
            state,
        })
    }

    pub fn save(&self) -> Result<()> {
        let raw = Zeroizing::new(serde_json::to_vec(&self.state).map_err(|_| error(LOCAL))?);
        let blob = encrypt_data(&raw, Scope::User, Some(self.entropy.as_bytes()))
            .map_err(|_| error(LOCAL))?;
        let mut file =
            tempfile::NamedTempFile::new_in(self.path.parent().ok_or_else(|| error(LOCAL))?)
                .map_err(|_| error(LOCAL))?;
        file.write_all(&blob)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| error(LOCAL))?;
        file.persist(&self.path).map_err(|_| error(LOCAL))?;
        Ok(())
    }

    pub fn ensure_key(&mut self) -> Result<&Key> {
        if self.state.key.is_none() {
            self.state.key = Some(random()?);
            self.save()?;
        }
        self.state.key.as_ref().ok_or_else(|| error(LOCAL))
    }
}
