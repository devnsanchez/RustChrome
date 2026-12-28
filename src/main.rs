#![windows_subsystem = "windows"]
mod bookmarks;
mod host;
mod password_import;
mod performance;
mod profiles;
mod records;
mod rustpilot;
mod sillage_channel;
mod sync;
mod tray;
mod updates;
mod window_theme;
mod windows_options;

use serde_json::json;
use std::{
    env, fs, io,
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
};
use url::Url;
use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_WOW64_64KEY, KEY_WRITE},
};

const ORIGIN: &str = "chrome-extension://gdgfboeebmbhjbnalhbmfbnalfjmmojl/";
const NATIVE_NAME: &str = "fr.sillage.browser";

fn app_home() -> io::Result<PathBuf> {
    let exe = env::current_exe()?;
    let here = exe
        .parent()
        .ok_or_else(|| io::Error::other("Chemin de l’application introuvable"))?;
    if here.join("extension/manifest.json").is_file() {
        return Ok(here.to_owned());
    }
    // Find a local development checkout at runtime. Never embed the developer's
    // absolute project path in an executable distributed to other machines.
    if let Some(target) = here.parent()
        && target.ends_with("target")
        && let Some(dev) = target.parent()
        && dev.join("Cargo.toml").is_file()
        && dev.join("extension/manifest.json").is_file()
    {
        return Ok(dev.to_owned());
    }
    Err(io::Error::other(
        "Le dossier extension est manquant. Réinstallez RustChrome.",
    ))
}

fn register(root: &Path) -> io::Result<()> {
    let path = root.join("native.json");
    let manifest = serde_json::to_vec_pretty(
        &json!({"name":NATIVE_NAME, "description":"RustChrome", "type":"stdio","path":env::current_exe()?,"allowed_origins":[ORIGIN]}),
    )?;
    if fs::read(&path).ok().as_deref() != Some(&manifest) {
        profiles::write_atomic(&path, &manifest)?;
    }
    let hk = RegKey::predef(HKEY_CURRENT_USER);
    let subkey = format!(r"Software\Chromium\NativeMessagingHosts\{NATIVE_NAME}");
    if hk
        .open_subkey_with_flags(&subkey, KEY_QUERY_VALUE | KEY_WOW64_64KEY)
        .and_then(|key| key.get_value::<std::ffi::OsString, _>(""))
        .is_ok_and(|value| value == path.as_os_str())
    {
        return Ok(());
    }
    let (key, _) = hk.create_subkey_with_flags(subkey, KEY_WRITE | KEY_WOW64_64KEY)?;
    key.set_value("", &path.as_os_str())?;
    Ok(())
}

fn url_or_path(input: &str) -> Option<Url> {
    if let Ok(url) = Url::parse(input)
        && matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
    {
        return Some(url);
    }
    let p = Path::new(input);
    if matches!(p.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        && p.is_absolute()
        && p.extension().and_then(|v| v.to_str()).is_some_and(|s| {
            ["html", "htm", "pdf", "mhtml", "mht"]
                .iter()
                .any(|e| s.eq_ignore_ascii_case(e))
        })
        && p.is_file()
    {
        return Url::from_file_path(p).ok();
    }
    None
}

fn start_browser(root: &Path, arg: Option<&str>) -> io::Result<()> {
    let idle = tray::regular(arg).then(tray::idle).flatten();
    let mut child = spawn_browser(root, arg, arg.is_none() && idle.is_some())?;
    if !tray::regular(arg) {
        return Ok(());
    }
    if let Some(event) = idle {
        tray::handover(event);
    }
    // Native messaging, registration, guest requests and URL handlers must
    // never start a second update check.
    #[cfg(not(test))]
    if arg.is_none() {
        updates::check_on_startup();
    }
    loop {
        match tray::after_exit(root, child)? {
            tray::Action::Restore => child = spawn_browser(root, None, true)?,
            tray::Action::HandedOver => return Ok(()),
            tray::Action::Quit => break,
        }
    }
    let updater = app_home()?.join("RustChromeUpdate.exe");
    if updater.is_file() && arg.is_none() {
        let _ = Command::new(updater).spawn();
    }
    Ok(())
}

fn spawn_browser(root: &Path, arg: Option<&str>, restore: bool) -> io::Result<std::process::Child> {
    let base = app_home()?;
    let bin = base.join("engine/Chrome-bin/RustChrome.exe");
    if !bin.exists() {
        return Err(io::Error::other(
            "Relancez le programme d’installation de RustChrome pour restaurer le moteur manquant.",
        ));
    }
    register(root)?;
    let mut launch = Command::new(bin);
    launch
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .current_dir(&base)
        .arg(format!(
            "--user-data-dir={}",
            root.join("Navigation").display()
        ))
        .arg(format!(
            "--load-extension={}",
            base.join("extension").display()
        ))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--lang=fr",
            "--class=RustChrome",
        ]);
    launch.args(performance::flags(root));
    append_target(&mut launch, arg, restore)?;
    let theme = window_theme::initial_color(root, arg);
    if let Some(color) = theme {
        launch.arg(color);
    }
    let child = launch.spawn()?;
    if theme.is_some() {
        window_theme::mark_requested(root);
    }
    Ok(child)
}

fn append_target(launch: &mut Command, arg: Option<&str>, restore: bool) -> io::Result<()> {
    match arg {
        None if restore => {
            launch.arg("--restore-last-session");
        }
        None => {}
        Some("--private") => {
            launch.arg("--incognito");
        }
        Some("--new-window") => {
            launch.arg("--new-window");
        }
        Some("--guest") => {
            launch.arg("--guest");
        }
        Some("--profiles") => {
            launch.arg("chrome://profile-picker/");
        }
        Some(a) => {
            let url = url_or_path(a).ok_or_else(|| {
                io::Error::other(
                    "Seuls les liens web sans identifiants et fichiers HTML, MHTML ou PDF locaux sont acceptés.",
                )
            })?;
            launch.arg(url.as_str());
        }
    }
    Ok(())
}

fn default_apps() -> Result<serde_json::Value, String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows_sys::w;
    // SAFETY: Fixed null-terminated system URI. The user chooses any association in Windows.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            w!("open"),
            w!("ms-settings:defaultapps?registeredAppUser=RustChrome"),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("Ouvrez Applications par défaut dans les paramètres de Windows.".into());
    }
    Ok(json!(true))
}

fn run(first: Option<&str>) -> io::Result<()> {
    let root = PathBuf::from(
        env::var_os("LOCALAPPDATA")
            .ok_or_else(|| io::Error::other("Dossier Windows indisponible"))?,
    )
    // Keep the existing data root, including the native host and encrypted vault.
    .join("Sillage");
    fs::create_dir_all(&root)?;
    if first == Some(ORIGIN) {
        return host::serve(&root, io::stdin(), io::stdout().lock());
    }
    if first == Some("--register-host") {
        return register(&root);
    }
    start_browser(&root, first)
}

fn main() {
    let first = env::args_os().nth(1);
    let arg = first.as_ref().and_then(|x| x.to_str());
    if let Err(e) = run(arg) {
        if arg != Some(ORIGIN) {
            let msg: Vec<u16> = e.to_string().encode_utf16().chain([0]).collect();
            // SAFETY: Both strings are NUL-terminated and live until MessageBoxW returns.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    msg.as_ptr(),
                    windows_sys::w!("RustChrome"),
                    MB_ICONERROR,
                );
            }
        }
        std::process::exit(1)
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn restore_only_for_ordinary_tray_reopen() {
        for (arg, restore, expected) in [
            (None, false, None),
            (None, true, Some("--restore-last-session")),
            (Some("--private"), true, Some("--incognito")),
            (Some("--guest"), true, Some("--guest")),
            (Some("--profiles"), true, Some("chrome://profile-picker/")),
            (Some("--new-window"), true, Some("--new-window")),
            (
                Some("https://example.test/"),
                true,
                Some("https://example.test/"),
            ),
        ] {
            let mut command = std::process::Command::new("test-only");
            super::append_target(&mut command, arg, restore).unwrap();
            assert!(command.get_args().eq(expected));
        }
    }

    #[test]
    fn windows_launch_arguments() {
        for v in [
            "--disable-web-security",
            "javascript:void(0)",
            "chrome://flags",
            "file:///c:/test.exe",
            "data:text/html,hi",
            "--no-sandbox",
            "https://",
            "https://nom:secret@example.com/",
            "https://nom@example.com/",
        ] {
            assert!(super::url_or_path(v).is_none())
        }
        assert_eq!(
            super::url_or_path("https://example.com/a b")
                .unwrap()
                .as_str(),
            "https://example.com/a%20b"
        );
    }
}
