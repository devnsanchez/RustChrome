use super::*;
use crate::handle;
use serde_json::json;
use std::collections::BTreeMap;

const GOOGLE_ID: &str = "123456789-sillage-fixture.apps.googleusercontent.com";
const MS_ID: &str = "01234567-89ab-cdef-0123-456789abcdef";
const TEST_SECRET: &str = "Sillage-test-only-desktop-value";

fn protect_fixture(bytes: &[u8]) -> Result<Vec<u8>> {
    // Independent installer contract. No trailing NUL or byte-order mark.
    windows_dpapi::encrypt_data(
        bytes,
        Scope::User,
        Some(b"Sillage Google Desktop Client v1"),
    )
    .map_err(|_| error("Protection de la fixture indisponible."))
}

fn legacy_fixture(root: &Path) -> Result<()> {
    let legacy = json!({
        "google_client_id":"old.apps.googleusercontent.com",
        "google_client_secret":"old-fixture",
        "microsoft_client_id":MS_ID
    });
    fs::write(root.join("sillage-cloud.json"), legacy.to_string()).map_err(|e| e.to_string())
}

#[test]
fn desktop_registration_precedence_and_no_secret_mixing() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let root = temp.path();
    let mut vault = Vault::acquire(root, Provider::Google, "offline")?;
    let default = |v: &Vault| ClientInfo::load_from(Provider::Google, v, Some(root), |_| None);
    assert!(default(&vault).id.is_empty());
    legacy_fixture(root)?;
    let old = default(&vault);
    assert_eq!(old.id, "old.apps.googleusercontent.com");
    assert_eq!(old.secret.as_str(), "old-fixture");

    let protected = root.join("sillage-google.dpapi");
    let json = json!({"installed":{"client_id":GOOGLE_ID,"client_secret":TEST_SECRET}});
    let blob = protect_fixture(json.to_string().as_bytes())?;
    assert!(
        !blob
            .windows(TEST_SECRET.len())
            .any(|s| s == TEST_SECRET.as_bytes())
    );
    fs::write(&protected, &blob).map_err(|e| e.to_string())?;
    let common = default(&vault);
    assert_eq!(common.id, GOOGLE_ID);
    assert_eq!(common.secret.as_str(), TEST_SECRET);
    let state = crate::google::status(root, "offline", &common, &vault)?;
    assert_eq!(state["configured"], true);
    assert_eq!(state["customClient"], false);
    assert_eq!(state["connected"], false);
    assert!(!state.to_string().contains(GOOGLE_ID));
    assert!(!state.to_string().contains(TEST_SECRET));
    assert!(
        !common
            .authorization_url("http://127.0.0.1:50000/", "test", "verifier")?
            .as_str()
            .contains(TEST_SECRET)
    );

    let env_id = "env.apps.googleusercontent.com";
    let supplied = ClientInfo::load_from(Provider::Google, &vault, Some(root), |name| match name {
        "SILLAGE_GOOGLE_CLIENT_ID" => Some(env_id.into()),
        "SILLAGE_GOOGLE_CLIENT_SECRET" => Some("env-only".into()),
        _ => None,
    });
    assert_eq!(supplied.id, env_id);
    assert_eq!(supplied.secret.as_str(), "env-only");
    let id_only = ClientInfo::load_from(Provider::Google, &vault, Some(root), |name| {
        (name == "SILLAGE_GOOGLE_CLIENT_ID").then(|| env_id.to_owned())
    });
    assert_eq!(id_only.id, env_id);
    assert!(id_only.secret.is_empty());
    let orphan = ClientInfo::load_from(Provider::Google, &vault, Some(root), |name| {
        (name == "SILLAGE_GOOGLE_CLIENT_SECRET").then(|| "orphan".to_owned())
    });
    assert!(orphan.id.is_empty() && orphan.secret.is_empty());

    vault.state.personal_client = Some(desktop_client(
        Provider::Google,
        "profile.apps.googleusercontent.com",
        "",
    )?);
    let personal = ClientInfo::load_from(Provider::Google, &vault, Some(root), |_| {
        panic!("profile must win")
    });
    assert_eq!(personal.id, "profile.apps.googleusercontent.com");
    assert!(personal.secret.is_empty());
    vault.state.personal_client = None;
    let no_secret = json!({"installed":{"client_id":GOOGLE_ID}});
    fs::write(
        &protected,
        protect_fixture(no_secret.to_string().as_bytes())?,
    )
    .map_err(|e| e.to_string())?;
    let common = default(&vault);
    assert_eq!(common.id, GOOGLE_ID);
    assert!(common.secret.is_empty());
    Ok(())
}

#[test]
fn unreadable_or_invalid_protected_registration_blocks_only_google_fallback() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let root = temp.path();
    let google = Vault::acquire(root, Provider::Google, "offline")?;
    let ms = Vault::acquire(root, Provider::Microsoft, "offline")?;
    legacy_fixture(root)?;
    let protected = root.join("sillage-google.dpapi");
    let assert_disabled = || {
        let client = ClientInfo::load_from(Provider::Google, &google, Some(root), |_| None);
        assert!(client.id.is_empty() && client.secret.is_empty());
        let other = ClientInfo::load_from(Provider::Microsoft, &ms, Some(root), |_| None);
        assert_eq!(other.id, MS_ID);
    };
    let installed = json!({"installed":{"client_id":GOOGLE_ID,"client_secret":TEST_SECRET}});
    let bad_entropy = windows_dpapi::encrypt_data(
        installed.to_string().as_bytes(),
        Scope::User,
        Some(b"Sillage Google Desktop Client v1\0"),
    )
    .map_err(|_| error("Fixture DPAPI invalide"))?;
    for blob in [
        vec![],
        vec![0; DESKTOP_LIMIT + 1],
        bad_entropy,
        installed.to_string().into_bytes(),
        protect_fixture(b"not-json")?,
        protect_fixture(&[0xff, 0xff])?,
        protect_fixture(
            json!({"web":{"client_id":GOOGLE_ID}})
                .to_string()
                .as_bytes(),
        )?,
        protect_fixture(
            json!({"installed":{"client_id":MS_ID}})
                .to_string()
                .as_bytes(),
        )?,
        protect_fixture(
            json!({"installed":{"client_id":GOOGLE_ID,"client_secret":123}})
                .to_string()
                .as_bytes(),
        )?,
        protect_fixture(
            json!({"installed":{"client_id":GOOGLE_ID,"client_secret":"bad\nvalue"}})
                .to_string()
                .as_bytes(),
        )?,
        protect_fixture(
            json!({"installed":{"client_id":GOOGLE_ID,"client_secret":"A".repeat(513)}})
                .to_string()
                .as_bytes(),
        )?,
    ] {
        fs::write(&protected, blob).map_err(|e| e.to_string())?;
        assert_disabled();
    }
    let mut too_big = installed.to_string().into_bytes();
    too_big.resize(DESKTOP_LIMIT + 1, b' ');
    assert!(desktop_json(&too_big).is_err());
    fs::remove_file(&protected).map_err(|e| e.to_string())?;
    fs::create_dir(&protected).map_err(|e| e.to_string())?;
    assert_disabled();
    Ok(())
}

fn fixture_identity() -> crate::vault::GoogleIdentity {
    crate::vault::GoogleIdentity {
        sub: "offline-account".into(),
        email: "fixture@example.invalid".into(),
        email_verified: true,
    }
}

#[test]
fn installed_download_stays_native_and_can_only_supply_client_fields() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let root = temp.path();
    let path = root.join("sillage-google-client.json");
    let installed = json!({"client_id":GOOGLE_ID, "client_secret":TEST_SECRET,
        "auth_uri":"https://example.invalid/endpoint","token_uri":"https://example.invalid/token",
        "redirect_uris":["https://example.invalid/"]});
    for bad in [
        json!({"web":installed}),
        json!({"installed":installed,"web":installed}),
        json!({"installed":{"client_id":MS_ID}}),
        json!({"installed":{"client_id":GOOGLE_ID,"client_secret":"bad value"}}),
    ] {
        fs::write(&path, bad.to_string()).map_err(|e| e.to_string())?;
        assert!(import_desktop_file(&path).is_err());
    }
    fs::write(&path, vec![b'X'; 65537]).map_err(|e| e.to_string())?;
    assert!(import_desktop_file(&path).is_err());
    let download = json!({"installed":installed});
    fs::write(&path, download.to_string()).map_err(|e| e.to_string())?;
    let imported = import_desktop_file(&path)?;
    assert_eq!(imported.id, GOOGLE_ID);
    assert_eq!(imported.secret, TEST_SECRET);
    let mut vault = Vault::acquire(root, Provider::Google, "A")?;
    vault.state.personal_client = Some(imported);
    vault.save()?;
    drop(vault);
    for field in ["path", "file", "clientSecret", "url"] {
        let mut command = json!({"op":"importGoogleClient","profile":"A","provider":"google"});
        command[field] = json!(path);
        assert!(handle(root, &command).is_err());
    }
    let connect = json!({"op":"connect","provider":"google","profile":"A"});
    let mut opened = false;
    // Cancel at the browser callback, before any HTTP request can occur.
    let reply = crate::handle_with_browser(root, &connect, |address| {
        opened = true;
        let url = Url::parse(address).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("accounts.google.com"));
        assert_eq!(url.path(), "/o/oauth2/v2/auth");
        let params: BTreeMap<_, _> = url.query_pairs().collect();
        assert_eq!(params["client_id"], GOOGLE_ID);
        assert_eq!(params["code_challenge_method"], "S256");
        assert!(params["redirect_uri"].starts_with("http://127.0.0.1:"));
        assert!(!address.contains(TEST_SECRET));
        assert!(!address.contains("example.invalid"));
        Err("Interruption simulée".into())
    });
    assert!(opened);
    assert_eq!(reply, Err("Interruption simulée".into()));
    let state = handle(
        root,
        &json!({"op":"status","provider":"google","profile":"A"}),
    )?;
    assert_eq!(state["configured"], true);
    assert_eq!(state["connected"], false);
    assert!(!state.to_string().contains(TEST_SECRET));
    assert!(!state.to_string().contains(GOOGLE_ID));
    Ok(())
}

#[test]
fn profile_registration_is_isolated_protected_and_removable() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dir = temp.path();
    let request = |op, profile, provider| json!({"op":op,"profile":profile,"provider":provider});
    let status = |profile, provider| handle(dir, &request("status", profile, provider));
    let before = status("one", "google")?;
    assert_eq!(before["customClient"], false);
    let mut setup = request("configureOAuth", "one", "google");
    setup["clientId"] = json!(format!("  {GOOGLE_ID} "));
    setup["clientSecret"] = json!(TEST_SECRET);
    let configured = handle(dir, &setup)?;
    assert_eq!(
        configured,
        json!({"configured":true,"customClient":true,"connected":false,"hasKey":false,
            "needsKey":false,"binding":null,"email":null,"emailVerified":false})
    );
    assert_eq!(status("one", "google")?, configured);
    assert_eq!(status("two", "google")?["customClient"], false);
    assert_eq!(status("one", "microsoft")?["customClient"], false);
    let protected =
        fs::read(dir.join("sillage-cloud/google-one.dpapi")).map_err(|e| e.to_string())?;
    for text in [GOOGLE_ID, TEST_SECRET] {
        assert!(!protected.windows(text.len()).any(|s| s == text.as_bytes()));
        assert!(!configured.to_string().contains(text));
    }
    assert!(handle(dir, &request("recovery", "one", "google")).is_err());
    let legacy_key;
    {
        let mut vault = Vault::acquire(dir, Provider::Google, "one")?;
        let client = ClientInfo::load(Provider::Google, &vault);
        assert_eq!(client.id, GOOGLE_ID);
        assert_eq!(client.secret.as_str(), TEST_SECRET);
        let url = client.authorization_url("http://127.0.0.1:50000/", "test", "verifier")?;
        assert!(!url.as_str().contains(TEST_SECRET));
        vault.state.client_id = Some(client.id);
        vault.state.refresh = Some("dummy-transition".into());
        vault.state.google = Some(fixture_identity());
        legacy_key = *vault.ensure_key()?;
        vault.save()?;
    }
    assert_eq!(status("one", "google")?["connected"], true);
    let mut ms = request("configureOAuth", "one", "microsoft");
    ms["clientId"] = json!(MS_ID);
    assert_eq!(handle(dir, &ms)?["customClient"], true);
    assert_eq!(status("one", "google")?["connected"], true);
    let cleared = handle(dir, &request("clearOAuth", "one", "google"))?;
    assert_eq!(cleared["configured"], before["configured"]);
    assert_eq!(cleared["connected"], false);
    assert_eq!(cleared["customClient"], false);
    assert_eq!(status("one", "microsoft")?["customClient"], true);
    assert!(handle(dir, &request("recovery", "one", "google")).is_err());
    let vault = Vault::acquire(dir, Provider::Google, "one")?;
    assert_eq!(vault.state.key, Some(legacy_key));
    assert!(vault.state.google.is_none());
    assert!(vault.state.personal_client.is_none());
    assert!(vault.state.refresh.is_none());
    assert!(vault.state.client_id.is_none());
    Ok(())
}

#[test]
fn an_optional_secret_is_never_reused_after_reconfiguration() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dir = temp.path();
    let mut setup = json!({"op":"configureOAuth","provider":"google","profile":"one",
                           "clientId":GOOGLE_ID,"clientSecret":TEST_SECRET});
    handle(dir, &setup)?;
    {
        let mut vault = Vault::acquire(dir, Provider::Google, "one")?;
        vault.state.client_id = Some(GOOGLE_ID.into());
        vault.state.refresh = Some("offline-only".into());
        vault.state.google = Some(fixture_identity());
        vault.save()?;
    }
    let mut rejected = setup.clone();
    rejected["clientId"] = json!("invalid");
    assert!(handle(dir, &rejected).is_err());
    let status = json!({"op":"status","provider":"google","profile":"one"});
    assert_eq!(handle(dir, &status)?["connected"], true);
    setup.as_object_mut().unwrap().remove("clientSecret");
    assert_eq!(handle(dir, &setup)?["connected"], false);
    let vault = Vault::acquire(dir, Provider::Google, "one")?;
    assert!(vault.state.refresh.is_none());
    let client = ClientInfo::load(Provider::Google, &vault);
    assert_eq!(client.id, GOOGLE_ID);
    assert!(client.secret.is_empty());
    Ok(())
}

#[test]
fn reject_bad_app_credentials_and_never_accept_external_oauth_endpoints() -> Result<()> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    for (provider, id, secret) in [
        ("google", "", TEST_SECRET),
        (
            "google",
            "fixture.apps.googleusercontent.com.invalid",
            TEST_SECRET,
        ),
        (
            "google",
            "https://example.invalid/a.apps.googleusercontent.com",
            TEST_SECRET,
        ),
        ("google", GOOGLE_ID, "bad\nvalue"),
        ("microsoft", GOOGLE_ID, ""),
        ("microsoft", "00000000-0000-0000-0000-000000000000", ""),
        ("microsoft", MS_ID, TEST_SECRET),
        ("folder", GOOGLE_ID, TEST_SECRET),
        ("folder2", GOOGLE_ID, TEST_SECRET),
    ] {
        let cmd = json!({"op":"configureOAuth","profile":"fixture","provider":provider,
                         "clientId":id,"clientSecret":secret});
        let message = handle(temp.path(), &cmd).unwrap_err();
        assert!(!message.contains(TEST_SECRET));
        assert!(!message.contains(GOOGLE_ID));
    }
    for field in [
        "redirectUri",
        "scope",
        "issuer",
        "accessToken",
        "refreshToken",
        "client_secret",
    ] {
        let mut cmd = json!({"op":"configureOAuth","profile":"fixture","provider":"google","clientId":GOOGLE_ID});
        cmd[field] = json!("https://example.invalid");
        assert!(handle(temp.path(), &cmd).is_err());
    }
    let status = handle(
        temp.path(),
        &json!({"op":"status","profile":"fixture","provider":"google"}),
    )?;
    assert_eq!(status["customClient"], false);
    Ok(())
}

#[test]
fn auth_uses_the_expected_issuer_scope_and_pkce() -> Result<()> {
    // RFC 7636, appendix B. Only the challenge travels in the URL.
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    for (provider, expected_host, expected_scope) in [
        (
            Provider::Google,
            "accounts.google.com",
            "openid email https://www.googleapis.com/auth/drive.appdata",
        ),
        (
            Provider::Microsoft,
            "login.microsoftonline.com",
            "offline_access https://graph.microsoft.com/Files.ReadWrite.AppFolder",
        ),
    ] {
        let client = ClientInfo {
            provider,
            id: "example".into(),
            secret: Zeroizing::new("not-a-real-secret".into()),
        };
        let url = client.authorization_url("http://127.0.0.1:50000/", "nonce", verifier)?;
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some(expected_host));
        let params: BTreeMap<_, _> = url.query_pairs().collect();
        assert_eq!(&params["scope"], expected_scope);
        assert_eq!(
            &params["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(&params["code_challenge_method"], "S256");
        assert_eq!(&params["state"], "nonce");
        assert!(!url.as_str().contains(verifier));
        assert!(!url.as_str().contains("not-a-real-secret"));
    }
    Ok(())
}

#[test]
fn callbacks_must_match_the_initial_request() {
    let addr = "127.0.0.1:47118";
    let parse = |path, host| {
        parse_callback(
            &format!("GET /?{path} HTTP/1.1\r\nHost: {host}\r\n\r\n"),
            addr,
            "nonce",
        )
    };
    assert_eq!(
        parse("state=nonce&code=ok%2B1", addr),
        Some(Ok("ok+1".into()))
    );
    assert_eq!(
        parse("state=nonce&error=access_denied", addr),
        Some(Err(error(REAUTH)))
    );
    assert_eq!(
        parse("state=nonce&code=a&code=b", addr),
        Some(Err(error(REAUTH)))
    );
    assert_eq!(parse("state=nonce&code=a", "example.com"), None);
    assert_eq!(parse("state=other&code=a", addr), None);
    assert_eq!(parse("code=a", addr), None);
    assert_eq!(parse("state=nonce&state=nonce&code=a", addr), None);
}
