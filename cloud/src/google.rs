//! Google account data is accepted only from Google's HTTPS UserInfo endpoint.
//! A profile can reconnect to several accounts without sharing encryption keys.
use crate::{
    Provider, Result, change_digest, error,
    oauth::ClientInfo,
    remote::{Store, read_limited},
    required,
    vault::{self, GoogleIdentity, Vault},
};
use reqwest::blocking::Client;
use serde_json::{Value, json};
use std::path::Path;
use zeroize::{Zeroize, Zeroizing};

const USERINFO: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const INVALID: &str =
    "Google n’a pas confirmé le compte et son adresse e-mail. Vérifiez les autorisations.";
const REAUTH: &str = "Reconnectez ce profil à Google avant de continuer.";
const NEEDS_KEY: &str = "Importez la clé de récupération de ce compte Google.";

fn verified(json: &[u8]) -> Result<GoogleIdentity> {
    let identity: GoogleIdentity = serde_json::from_slice(json).map_err(|_| error(INVALID))?;
    let valid_sub = (1..=255).contains(&identity.sub.len())
        && identity.sub.bytes().all(|c| c.is_ascii_graphic());
    let valid_email = identity.email.len() <= 320
        && !identity
            .email
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
        && identity
            .email
            .split_once('@')
            .is_some_and(|(local, domain)| {
                !local.is_empty() && !domain.is_empty() && !domain.contains('@')
            });
    if !identity.email_verified || !valid_sub || !valid_email {
        return Err(error(INVALID));
    }
    Ok(identity)
}

pub fn userinfo(client: &Client, access_token: &str) -> Result<GoogleIdentity> {
    // The shared client enforces HTTPS, certificate validation and no redirects.
    let response = client
        .get(USERINFO)
        .bearer_auth(access_token)
        .send()
        .map_err(|_| error("Service d’identité Google indisponible."))?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(error(INVALID));
    }
    let bytes = Zeroizing::new(read_limited(response, 32768)?);
    verified(&bytes)
}

fn identity<'a>(vault: &'a Vault, info: &ClientInfo) -> Option<&'a GoogleIdentity> {
    vault.state.google.as_ref().filter(|g| {
        g.email_verified
            && !info.id.is_empty()
            && vault.state.refresh.is_some()
            && vault.state.client_id.as_ref() == Some(&info.id)
    })
}

pub fn require_disconnected(vault: &Vault, info: &ClientInfo) -> Result<()> {
    if identity(vault, info).is_some() {
        return Err(error(
            "Déconnectez le compte Google actuel avant d’en choisir un autre.",
        ));
    }
    Ok(())
}

pub struct Account {
    pub binding: String,
    pub keys: Vault,
}

impl Account {
    pub fn open(root: &Path, profile: &str, info: &ClientInfo, vault: &Vault) -> Result<Self> {
        let user = identity(vault, info).ok_or(REAUTH)?;
        // The local key namespace also includes the profile and OAuth client.
        // The authenticated document owner is independent of the local PC.
        let binding = change_digest(
            json!(["Google", profile, info.id, user.sub])
                .to_string()
                .as_bytes(),
        );
        let mut keys = Vault::acquire(root, Provider::Google, &format!("key-{binding}"))?;
        keys.state.binding = Some(format!(
            "Sillage-Google-v2:{}",
            change_digest(user.sub.as_bytes())
        ));
        Ok(Self { binding, keys })
    }

    pub fn check(&self, cmd: &Value) -> Result<()> {
        if (matches!(cmd["op"].as_str(), Some("pull" | "push")) || cmd.get("binding").is_some())
            && cmd["binding"] != self.binding
        {
            return Err(error(
                "Le compte Google a changé. Vérifiez la sélection de synchronisation.",
            ));
        }
        Ok(())
    }

    pub fn provision(&mut self, local: &mut Vault, drive: &impl Store) -> Result<()> {
        let Some(document) = drive.lookup()? else {
            self.keys.ensure_key()?;
            local.state.google_needs_key = false;
            return Ok(());
        };
        let remote = drive.download(&document)?;
        let owner = self.keys.state.binding.as_deref().ok_or(REAUTH)?;
        // An older installation may have a single unscoped key. Never reuse
        // it to create a new account. Migrate only after authenticating the
        // encrypted document already present in this account's private Drive.
        let candidate = self.keys.state.key.or(local.state.key);
        let valid = candidate.filter(|key| vault::unseal_for_account(&remote, key, owner).is_ok());
        local.state.google_needs_key = valid.is_none();
        if let Some(key) = valid
            && self.keys.state.key.is_none()
        {
            self.keys.state.key = Some(key);
            self.keys.save()?;
            // Once migrated, an old unscoped key must not migrate a second time.
            local.state.key.take().zeroize();
        }
        Ok(())
    }

    pub fn restore(&mut self, local: &mut Vault, cmd: &Value, drive: &impl Store) -> Result<()> {
        let key = Zeroizing::new(vault::parse_recovery(required(cmd, "key")?)?);
        if self.keys.state.key.is_some_and(|old| old != *key) && cmd["replace"] != true {
            return Err(error(
                "Sauvegardez la clé locale avant de confirmer son remplacement.",
            ));
        }
        let doc = drive
            .lookup()?
            .ok_or("Aucune copie chiffrée à vérifier sur ce compte Google.")?;
        let bytes = drive.download(&doc)?;
        vault::unseal_for_account(
            &bytes,
            &key,
            self.keys.state.binding.as_deref().ok_or(REAUTH)?,
        )?;
        if drive.lookup()?.as_ref() != Some(&doc) {
            return Err(error(crate::remote::CONFLICT));
        }
        self.keys.state.key = Some(*key);
        self.keys.save()?;
        local.state.google_needs_key = false;
        local.save()
    }

    pub fn require_key(&self, local: &Vault) -> Result<&vault::Key> {
        self.keys
            .state
            .key
            .as_ref()
            .filter(|_| !local.state.google_needs_key)
            .ok_or_else(|| error(NEEDS_KEY))
    }
}

pub fn status(root: &Path, profile: &str, info: &ClientInfo, vault: &Vault) -> Result<Value> {
    let mut result = json!({
        "configured":!info.id.is_empty(), "customClient":vault.state.personal_client.is_some(),
        "connected":false,"hasKey":false,"needsKey":false,"binding":null,
        "email":null,"emailVerified":false
    });
    if let Some(user) = identity(vault, info) {
        let account = Account::open(root, profile, info, vault)?;
        result["connected"] = json!(true);
        result["email"] = json!(user.email);
        result["emailVerified"] = json!(true);
        result["binding"] = json!(account.binding);
        result["hasKey"] = json!(account.keys.state.key.is_some());
        result["needsKey"] = json!(account.require_key(vault).is_err());
    }
    Ok(result)
}

#[test]
fn userinfo_requires_a_verified_email_and_a_stable_subject() {
    for invalid in [
        json!({"sub":"","email":"test@example.invalid","email_verified":true}),
        json!({"sub":"one","email":"test@example.invalid","email_verified":false}),
        json!({"sub":"one","email":"test@example.invalid","email_verified":"true"}),
        json!({"sub":"one","email":"test@example.invalid"}),
        json!({"email":"test@example.invalid","email_verified":true}),
        json!({"sub":"one","email":"not an email","email_verified":true}),
    ] {
        assert!(verified(invalid.to_string().as_bytes()).is_err());
    }
    let valid =
        json!({"sub":"one","email":"test@example.invalid","email_verified":true,"other":"ignored"});
    let identity = verified(valid.to_string().as_bytes()).unwrap();
    assert_eq!(identity.email, "test@example.invalid");
    assert_eq!(identity.sub, "one");
}
