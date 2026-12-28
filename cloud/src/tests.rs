use super::*;
use crate::remote::Document;
use std::{
    cell::{Cell, RefCell},
    fs,
};
use tempfile::tempdir;

#[derive(Default)]
struct DriveStub {
    bytes: RefCell<Option<Vec<u8>>>,
    revision: Cell<usize>,
    change_before_upload: Cell<bool>,
}

impl Store for DriveStub {
    fn lookup(&self) -> Result<Option<Document>> {
        Ok(self.bytes.borrow().as_ref().map(|_| Document {
            id: "id".into(),
            revision: self.revision.get().to_string(),
            etag: None,
        }))
    }
    fn download(&self, _: &Document) -> Result<Vec<u8>> {
        if self.change_before_upload.replace(false) {
            self.revision.set(self.revision.get() + 1);
        }
        self.bytes
            .borrow()
            .clone()
            .ok_or_else(|| error("Fichier absent"))
    }
    fn upload(&self, doc: Option<&Document>, data: &[u8]) -> Result<()> {
        if self.lookup()?.as_ref() != doc {
            return Err(error(CONFLICT));
        }
        self.revision.set(self.revision.get() + 1);
        self.bytes.replace(Some(data.to_vec()));
        Ok(())
    }
}

fn stage_google_identity(
    root: &Path,
    profile: &str,
    sub: &str,
    email: &str,
    drive: &DriveStub,
) -> Result<Value> {
    let mut vault = Vault::acquire(root, Provider::Google, profile)?;
    vault.state.personal_client = Some(vault::PersonalClient {
        id: "fixture.apps.googleusercontent.com".into(),
        secret: String::new(),
    });
    let info = ClientInfo::load(Provider::Google, &vault);
    vault.state.disconnect();
    vault.state.client_id = Some(info.id.clone());
    vault.state.refresh = Some("test-refresh".into());
    vault.state.google = Some(vault::GoogleIdentity {
        sub: sub.into(),
        email: email.into(),
        email_verified: true,
    });
    let mut account = google::Account::open(root, profile, &info, &vault)?;
    account.provision(&mut vault, drive)?;
    vault.save()?;
    drop(account);
    google::status(root, profile, &info, &vault)
}

#[test]
fn google_keys_follow_the_verified_subject_and_require_a_matching_encrypted_copy() -> Result<()> {
    let temp = tempdir().map_err(|e| e.to_string())?;
    let root = temp.path();
    let (a, b) = (DriveStub::default(), DriveStub::default());
    let recovery = |profile| {
        handle(
            root,
            &json!({"op":"recovery","provider":"google","profile":profile}),
        )
    };
    let first = stage_google_identity(root, "one", "subject-A", "a@example.invalid", &a)?;
    assert_eq!(first["emailVerified"], true);
    assert_eq!(first["hasKey"], true);
    assert_eq!(first["needsKey"], false);
    assert!(!first.to_string().contains("subject-A"));
    let key_a = recovery("one")?;
    let data = json!({"format":1,"devices":{"one":{"content":{"tabs":[]}}}});
    {
        let vault = Vault::acquire(root, Provider::Google, "one")?;
        let info = ClientInfo::load(Provider::Google, &vault);
        let mut account = google::Account::open(root, "one", &info, &vault)?;
        account.check(&json!({"op":"push","binding":first["binding"]}))?;
        synchronize(
            &json!({"op":"push","data":data,"version":null}),
            &mut account.keys,
            Provider::Google,
            &a,
        )?;
    }
    let blob = fs::read(root.join("sillage-cloud/google-one.dpapi")).map_err(|e| e.to_string())?;
    assert!(!String::from_utf8_lossy(&blob).contains("subject-A"));
    assert!(!String::from_utf8_lossy(&blob).contains("a@example.invalid"));
    assert!(
        a.bytes
            .borrow()
            .as_ref()
            .unwrap()
            .starts_with(b"SILLAGE\x02")
    );
    // Same e-mail string, different stable subject. No prior key or options may follow.
    let second = stage_google_identity(root, "one", "subject-B", "a@example.invalid", &b)?;
    assert_ne!(first["binding"], second["binding"]);
    assert_ne!(key_a, recovery("one")?);
    for op in ["pull", "push", "recovery", "restore", "disconnect"] {
        assert!(
            handle(
                root,
                &json!({"op":op,"provider":"google","profile":"one","binding":first["binding"]})
            )
            .is_err()
        );
    }
    let another = handle_with_browser(
        root,
        &json!({"op":"connect","provider":"google","profile":"one"}),
        |_| panic!("A second login must fail before invoking the browser"),
    );
    assert!(another.unwrap_err().contains("Déconnectez"));
    {
        let mut vault = Vault::acquire(root, Provider::Google, "one")?;
        let info = ClientInfo::load(Provider::Google, &vault);
        let mut account = google::Account::open(root, "one", &info, &vault)?;
        let original = account.keys.state.key;
        let replace = json!({"replace":true,"key":key_a["key"]});
        assert!(account.restore(&mut vault, &replace, &b).is_err());
        // Even a copy of A's ciphertext and its correct key cannot become B's.
        b.bytes.replace(a.bytes.borrow().clone());
        assert!(account.restore(&mut vault, &replace, &b).is_err());
        assert_eq!(account.keys.state.key, original);
    }
    let disconnected = handle(
        root,
        &json!({"op":"disconnect","provider":"google","profile":"one","binding":second["binding"]}),
    )?;
    assert_eq!(disconnected["connected"], false);
    let again = stage_google_identity(root, "one", "subject-A", "renamed@example.invalid", &a)?;
    assert_eq!(again["binding"], first["binding"]);
    assert_eq!(again["email"], "renamed@example.invalid");
    assert_eq!(key_a, recovery("one")?);
    let peer = stage_google_identity(root, "two", "subject-A", "renamed@example.invalid", &a)?;
    assert_eq!(peer["hasKey"], false);
    assert_eq!(peer["needsKey"], true);
    assert!(recovery("two").is_err());
    {
        let mut vault = Vault::acquire(root, Provider::Google, "two")?;
        let info = ClientInfo::load(Provider::Google, &vault);
        let mut account = google::Account::open(root, "two", &info, &vault)?;
        let wrong = json!({"key":vault::recovery(&vault::random()?)});
        assert!(account.restore(&mut vault, &wrong, &a).is_err());
        assert!(account.keys.state.key.is_none());
        account.restore(&mut vault, &key_a, &a)?;
        let read = synchronize(
            &json!({"op":"pull"}),
            &mut account.keys,
            Provider::Google,
            &a,
        )?;
        assert_eq!(read["data"], data);
    }
    assert_eq!(key_a, recovery("two")?);
    let detached = handle(
        root,
        &json!({"op":"disconnect","provider":"google","profile":"two"}),
    )?;
    assert!(detached["email"].is_null());
    assert!(detached["binding"].is_null());
    assert!(recovery("two").is_err());
    Ok(())
}

#[test]
fn a_legacy_token_is_not_an_identity_or_permission_to_reuse_the_old_key() -> Result<()> {
    let temp = tempdir().map_err(|e| e.to_string())?;
    let root = temp.path();
    let drive = DriveStub::default();
    let legacy = {
        let mut vault = Vault::acquire(root, Provider::Google, "old")?;
        let id = "fixture.apps.googleusercontent.com";
        vault.state.personal_client = Some(vault::PersonalClient {
            id: id.into(),
            secret: String::new(),
        });
        vault.state.refresh = Some("test-refresh".into());
        vault.state.client_id = Some(id.into());
        *vault.ensure_key()?
    };
    let status = handle(
        root,
        &json!({"op":"status","provider":"google","profile":"old"}),
    )?;
    assert_eq!(status["connected"], false);
    stage_google_identity(root, "old", "subject-B", "b@example.invalid", &drive)?;
    let recovery = || {
        handle(
            root,
            &json!({"op":"recovery","provider":"google","profile":"old"}),
        )
    };
    assert_ne!(recovery()?["key"], vault::recovery(&legacy));
    let bytes = seal(&json!({"format":1,"devices":{}}), &legacy, Provider::Google)?;
    drive.bytes.replace(Some(bytes));
    stage_google_identity(root, "old", "subject-A", "a@example.invalid", &drive)?;
    assert_eq!(recovery()?["key"], vault::recovery(&legacy));
    let untrusted = stage_google_identity(root, "old", "subject-C", "c@example.invalid", &drive)?;
    assert_eq!(untrusted["needsKey"], true);
    Ok(())
}

#[test]
fn two_devices_sync_only_after_key_transfer() -> Result<()> {
    let root = tempdir().map_err(|e| e.to_string())?;
    for provider in [Provider::Microsoft, Provider::Google] {
        let mut a = Vault::acquire(root.path(), provider, "A")?;
        let mut b = Vault::acquire(root.path(), provider, "B")?;
        let drive = DriveStub::default();
        let pull = json!({"op":"pull"});
        let first =
            json!({"op":"push","version":null,"data":{"favoris":["https://example.com/été"]}});
        assert_eq!(
            synchronize(&pull, &mut a, provider, &drive)?,
            json!({"data":null,"version":null})
        );
        let saved = synchronize(&first, &mut a, provider, &drive)?;
        assert!(saved["version"].is_string());
        assert!(synchronize(&pull, &mut b, provider, &drive).is_err());
        assert!(synchronize(&first, &mut b, provider, &drive).is_err());
        let key = vault::recovery(a.ensure_key()?);
        b.state.key = Some(vault::parse_recovery(&key)?);
        let second = synchronize(&pull, &mut b, provider, &drive)?;
        assert_eq!(second["data"], first["data"]);
        assert_eq!(second["version"], saved["version"]);
        let mut edit =
            json!({"op":"push","version":second["version"],"data":{"favoris":["A","B"]}});
        let updated = synchronize(&edit, &mut b, provider, &drive)?;
        assert_ne!(saved["version"], updated["version"]);
        assert_eq!(
            synchronize(&edit, &mut a, provider, &drive),
            Err(error(CONFLICT))
        );
        assert_eq!(
            synchronize(&pull, &mut a, provider, &drive)?["data"],
            edit["data"]
        );
        edit["version"] = updated["version"].clone();
        assert_eq!(synchronize(&edit, &mut a, provider, &drive)?, updated);
        assert_eq!(drive.revision.get(), 2);
        edit["data"] = json!({"favoris":["C"]});
        drive.change_before_upload.set(true);
        assert_eq!(
            synchronize(&edit, &mut a, provider, &drive),
            Err(error(CONFLICT))
        );
        drive.bytes.replace(None);
        assert_eq!(
            synchronize(&edit, &mut a, provider, &drive),
            Err(error(CONFLICT))
        );
    }
    Ok(())
}

#[test]
fn encrypted_document_detects_damage_and_wrong_key() -> Result<()> {
    let key = vault::random()?;
    let data = json!({"site":"https://example.com","name":"favorite-should-remain-local"});
    let mut blob = seal(&data, &key, Provider::Google)?;
    assert_ne!(blob, seal(&data, &key, Provider::Google)?);
    assert!(!String::from_utf8_lossy(&blob).contains("favorite-should-remain-local"));
    assert_eq!(unseal(&blob, &key, Provider::Google)?, data);
    assert!(unseal(&blob, &vault::random()?, Provider::Google).is_err());
    assert!(unseal(&blob, &key, Provider::Microsoft).is_err());
    assert!(unseal(&blob[..10], &key, Provider::Google).is_err());
    blob[25] ^= 1;
    assert!(unseal(&blob, &key, Provider::Google).is_err());
    assert!(seal(&json!("X".repeat(vault::LIMIT)), &key, Provider::Google).is_err());
    Ok(())
}

#[test]
fn dpapi_state_is_locked_atomic_and_not_plaintext() -> Result<()> {
    let dir = tempdir().map_err(|e| e.to_string())?;
    let provider = Provider::Google;
    let mut v = Vault::acquire(dir.path(), provider, "profile")?;
    assert!(Vault::acquire(dir.path(), provider, "profile").is_err());
    let key = *v.ensure_key()?;
    let token = "offline-fake-refresh-token-only-for-tests";
    v.state.refresh = Some(token.into());
    v.save()?;
    drop(v);
    let file = dir.path().join("sillage-cloud/google-profile.dpapi");
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    assert!(!String::from_utf8_lossy(&bytes).contains(token));
    assert!(!bytes.windows(key.len()).any(|x| x == key));
    let loaded = Vault::acquire(dir.path(), provider, "profile")?;
    assert_eq!(loaded.state.key, Some(key));
    assert_eq!(loaded.state.refresh.as_deref(), Some(token));
    drop(loaded);
    fs::write(&file, b"broken").map_err(|e| e.to_string())?;
    assert!(Vault::acquire(dir.path(), provider, "profile").is_err());
    assert_eq!(fs::read(&file).map_err(|e| e.to_string())?, b"broken");
    Ok(())
}

#[test]
fn local_api_cannot_overwrite_a_key_without_confirmation() -> Result<()> {
    let d = tempdir().map_err(|e| e.to_string())?;
    let request = |profile, op| json!({"op":op,"provider":"microsoft","profile":profile});
    let run = |cmd| handle(d.path(), &cmd);
    assert!(run(request("../../profile", "status")).is_err());
    assert!(run(request("a", "unknown")).is_err());
    assert!(run(json!({"provider":"other","op":"status","profile":"a"})).is_err());
    assert_eq!(run(request("a", "status"))?["hasKey"], false);
    let k1 = run(request("a", "recovery"))?;
    assert_eq!(run(request("a", "status"))?["hasKey"], true);
    assert_eq!(run(request("a", "disconnect"))?["connected"], false);
    assert_eq!(run(request("a", "recovery"))?, k1);
    let k2 = run(request("b", "recovery"))?;
    assert_ne!(k1, k2);
    let mut restore = request("b", "restore");
    restore["key"] = json!("SIL1-bad");
    assert!(run(restore.clone()).is_err());
    restore["key"] = k1["key"].clone();
    assert!(run(restore.clone()).is_err());
    assert_eq!(run(request("b", "recovery"))?, k2);
    restore["replace"] = json!(true);
    assert_eq!(run(restore)?["hasKey"], true);
    assert_eq!(run(request("b", "recovery"))?, k1);
    Ok(())
}
