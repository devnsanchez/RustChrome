//! Per-Windows-user settings. No changes to Chromium profiles or cloud sync.
use serde_json::{Value, json};
use std::{env, fs, io, path::Path};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, KEY_WOW64_64KEY},
};

const TRAY: &str = "close-to-tray.txt";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "RustChrome";

pub fn close_to_tray(root: &Path) -> bool {
    fs::read(root.join(TRAY))
        .as_deref()
        .is_ok_and(|v| v == b"on")
}

fn set_tray(root: &Path, enabled: bool) -> io::Result<()> {
    crate::profiles::write_atomic(&root.join(TRAY), if enabled { b"on" } else { b"off" })
}

fn command(exe: &Path) -> io::Result<String> {
    let exe = exe.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    let path = exe.strip_prefix(r"\\?\").unwrap_or(exe);
    let cmd = format!("\"{path}\"");
    // Explorer's Run command limit is 260 characters, including quotes.
    if path.contains('"') || !Path::new(path).is_absolute() || cmd.encode_utf16().count() > 260 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(cmd)
}

fn owned(existing: Option<&str>, expected: &str) -> io::Result<bool> {
    match existing {
        None => Ok(false),
        Some(v) if v.eq_ignore_ascii_case(expected) => Ok(true),
        // Never replace another installation or a customized Run command.
        Some(_) => Err(io::ErrorKind::AlreadyExists.into()),
    }
}

fn startup(change: Option<bool>) -> io::Result<bool> {
    if cfg!(feature = "fjord-preview") {
        // Do not inspect or claim the stable browser's Run entry.
        return Err(io::ErrorKind::Unsupported.into());
    }
    let expected = command(&env::current_exe()?)?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let access = KEY_QUERY_VALUE | KEY_WOW64_64KEY;
    let key = if change == Some(true) {
        hkcu.create_subkey_with_flags(RUN, access | KEY_SET_VALUE)?
            .0
    } else {
        let flags = if change.is_some() {
            access | KEY_SET_VALUE
        } else {
            access
        };
        match hkcu.open_subkey_with_flags(RUN, flags) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            result => result?,
        }
    };
    let read = || match key.get_value::<String, _>(NAME) {
        Ok(v) => owned(Some(&v), &expected),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    };
    let current = read()?;
    if let Some(enabled) = change
        && current != enabled
    {
        if enabled {
            key.set_value(NAME, &expected)?;
        } else {
            key.delete_value(NAME)?;
        }
        if read()? != enabled {
            return Err(io::Error::other("Valeur de démarrage non confirmée."));
        }
        return Ok(enabled);
    }
    Ok(current)
}

fn startup_error(err: io::Error) -> &'static str {
    match err.kind() {
        io::ErrorKind::Unsupported if cfg!(feature = "fjord-preview") => {
            "Le démarrage avec Windows est désactivé dans la prévisualisation RustChrome Fjord."
        }
        io::ErrorKind::AlreadyExists => {
            "Une autre commande RustChrome est déjà inscrite au démarrage."
        }
        _ => "Windows n’a pas pu accéder au démarrage de RustChrome.",
    }
}

pub fn dispatch(root: &Path, cmd: &Value) -> Result<Value, String> {
    if cmd["op"] == "windowsOptions" {
        let startup = startup(None).map_err(startup_error);
        return Ok(json!({
            "tray":close_to_tray(root),
            "startup":startup.as_ref().ok(),
            "startupError":startup.err()
        }));
    }
    let enabled = cmd["enabled"].as_bool().ok_or("Choix incorrect.")?;
    match cmd["key"].as_str() {
        Some("tray") => {
            set_tray(root, enabled).map_err(|_| "Impossible d’enregistrer la fermeture.")?;
            Ok(json!(close_to_tray(root)))
        }
        Some("startup") => Ok(json!(startup(Some(enabled)).map_err(startup_error)?)),
        _ => Err("Option Windows inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_defaults_off_and_only_uses_its_own_setting() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(!close_to_tray(root));
        fs::write(root.join(TRAY), b"invalid").unwrap();
        assert!(!close_to_tray(root));
        for enabled in [true, true, false] {
            let request = json!({"op":"setWindowsOption","key":"tray","enabled":enabled});
            assert_eq!(dispatch(root, &request).unwrap(), enabled);
            assert_eq!(close_to_tray(root), enabled);
        }
        for (key, enabled) in [
            ("startup", json!(1)),
            ("tray", json!("on")),
            ("cmd", json!(true)),
        ] {
            let request = json!({"op":"setWindowsOption","key":key,"enabled":enabled});
            assert!(dispatch(root, &request).is_err());
        }
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }

    #[test]
    fn startup_is_quoted_and_only_recognizes_this_launcher() {
        let cmd = command(Path::new(r"\\?\C:\Dossier partagé\RustChrome.exe")).unwrap();
        assert_eq!(cmd, r#""C:\Dossier partagé\RustChrome.exe""#);
        assert!(!owned(None, &cmd).unwrap());
        assert!(owned(Some(&cmd.to_ascii_lowercase()), &cmd).unwrap());
        assert!(owned(Some(r#""D:\Portable\RustChrome.exe""#), &cmd).is_err());
        assert!(owned(Some(&format!("{cmd} --private")), &cmd).is_err());
        assert!(command(Path::new("RustChrome.exe")).is_err());
        let long_path = format!(r"C:\{}\RustChrome.exe", "x".repeat(250));
        assert!(command(Path::new(&long_path)).is_err());
    }
}
