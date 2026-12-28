//! Keep the informational Chromium check separate from RustChrome updates.
//! Never derive paths, URLs or arguments from a web response.
use reqwest::{blocking::Client, redirect::Policy};
use serde_json::{Value, json};
use std::{
    io::Read,
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

const API: &str = "https://api.github.com/repos/Hibbiki/chromium-win64/releases/latest";
const INVALID: &str = "Version du moteur non reconnue.";
const NETWORK: &str = "Vérification indisponible. Vérifiez la connexion puis réessayez.";
const LIMIT: u64 = 512 * 1024;

const ASSISTANT_ERROR: &str =
    "Impossible d’ouvrir l’assistant RustPilot. Consultez les versions sur GitHub.";

fn opened(success: bool, stdout: &[u8]) -> Result<Value, String> {
    if success && serde_json::from_slice::<Value>(stdout).is_ok_and(|v| v["opened"] == true) {
        Ok(json!({"opened":true}))
    } else {
        Err(ASSISTANT_ERROR.into())
    }
}

fn assistant(startup: bool) -> Option<Command> {
    let home = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())?;
    let pilot = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join(r"Programs\RustApps\RustPilot\rustpilot.exe"))
        .filter(|p| p.is_absolute() && p.is_file())
        .unwrap_or_else(|| home.join(r".cargo\bin\rustpilot.exe"));
    let mut command = Command::new(pilot);
    command.env_remove("RUSTPILOT_BATCH_V1");
    command
        .args(["update", "sillage"])
        .creation_flags(CREATE_NO_WINDOW);
    if startup {
        command
            .env("RUSTPILOT_UPDATE_STARTUP", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
    } else {
        command.env_remove("RUSTPILOT_UPDATE_STARTUP");
    }
    Some(command)
}

#[cfg(not(test))]
pub fn check_on_startup() {
    // One watcher in the regular launcher, even across tray restorations.
    let _ = std::thread::Builder::new()
        .name("release-check".into())
        .spawn(|| {
            loop {
                if let Some(mut command) = assistant(true) {
                    let _ = command.status();
                }
                std::thread::sleep(Duration::from_secs(6 * 60 * 60));
            }
        });
}

// Each request already has a dedicated native host. The extension sends no
// arguments and only the local assistant can ask for installation consent.
pub fn open_assistant() -> Result<Value, String> {
    let output = assistant(false)
        .ok_or(ASSISTANT_ERROR)?
        .output()
        .map_err(|_| ASSISTANT_ERROR)?;
    opened(output.status.success(), &output.stdout)
}

fn version(tag: &str) -> Option<[u32; 4]> {
    let (version, build) = tag.strip_prefix('v')?.split_once("-r")?;
    build.parse::<u32>().ok()?;
    let mut parts = version.split('.');
    let mut result = [0; 4];
    for x in &mut result {
        *x = parts.next()?.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

fn report(body: &[u8]) -> Result<Value, String> {
    let pinned: Value =
        serde_json::from_str(include_str!("../engine-release.json")).map_err(|_| INVALID)?;
    let release: Value = serde_json::from_slice(body).map_err(|_| INVALID)?;
    if release["draft"] != false || release["prerelease"] != false {
        return Err(INVALID.into());
    }
    let installed = pinned["tag"].as_str().ok_or(INVALID)?;
    let latest = release["tag_name"].as_str().ok_or(INVALID)?;
    let newer = version(latest).ok_or(INVALID)? > version(installed).ok_or(INVALID)?;
    Ok(json!({"installed":installed,"latest":latest,"newer":newer}))
}

pub fn check() -> Result<Value, String> {
    let response = Client::builder()
        .user_agent("RustChrome-Engine-Check")
        .redirect(Policy::none())
        .https_only(true)
        .timeout(Duration::from_secs(12))
        .build()
        .and_then(|client| client.get(API).send())
        .map_err(|_| NETWORK)?;
    if !response.status().is_success() {
        return Err(NETWORK.into());
    }
    let mut bytes = vec![];
    response
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| NETWORK)?;
    if bytes.len() as u64 > LIMIT {
        return Err(INVALID.into());
    }
    report(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_automatic_check_sets_the_child_startup_flag() {
        use std::ffi::OsStr;
        let flag = OsStr::new("RUSTPILOT_UPDATE_STARTUP");
        for startup in [false, true] {
            let command = assistant(startup).expect("Windows user profile");
            assert!(std::path::Path::new(command.get_program()).is_absolute());
            assert!(command.get_args().eq(["update", "sillage"]));
            let value = command.get_envs().find(|(k, _)| *k == flag).unwrap().1;
            assert_eq!(value, startup.then_some(OsStr::new("1")));
        }
    }

    #[test]
    fn assistant_requires_success_and_an_explicit_opened_flag() {
        let valid = br#"{"opened":true,"other":"ignored"}"#;
        assert_eq!(opened(true, valid).unwrap(), json!({"opened":true}));
        assert!(opened(false, valid).is_err());
        for invalid in [r#"{"opened":false}"#, r#"{"opened":"true"}"#, "{}", "bad"] {
            assert!(opened(true, invalid.as_bytes()).is_err());
        }
    }
    #[test]
    fn compares_numbers_and_accepts_pinned_version() {
        let pinned: Value = serde_json::from_str(include_str!("../engine-release.json")).unwrap();
        let data = json!({"tag_name":pinned["tag"],"draft":false,"prerelease":false});
        assert_eq!(report(data.to_string().as_bytes()).unwrap()["newer"], false);
        assert!(version("v160.0.0.11-r1").unwrap() > version("v160.0.0.9-r5").unwrap());
    }
    #[test]
    fn discards_invalid_or_preview_metadata() {
        for tag in [
            "v2.0-r1",
            "v1.2.3.4.5-r2",
            "https://example.com",
            "v1.0.0.2-r1/",
        ] {
            assert!(version(tag).is_none());
        }
        let preview = json!({"draft":false,"prerelease":true,"tag_name":"v999.0.2.3-r1"});
        assert!(report(preview.to_string().as_bytes()).is_err());
        assert!(report(b"{}").is_err());
    }
}
