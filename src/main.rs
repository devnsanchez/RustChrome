#![windows_subsystem = "windows"]
mod bookmarks;
mod engine;
#[cfg(not(feature = "fjord-preview"))]
mod fjord_pin;
mod host;
mod password_import;
mod performance;
mod profiles;
mod records;
mod rustpilot;
mod sillage_channel;
mod sync;
mod tray;
#[cfg(not(feature = "fjord-preview"))]
mod updates;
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
const STABLE_NATIVE_NAME: &str = "fr.sillage.browser";
#[cfg(not(feature = "fjord-preview"))]
const NATIVE_NAME: &str = STABLE_NATIVE_NAME;
#[cfg(feature = "fjord-preview")]
const NATIVE_NAME: &str = "fr.rustchrome.fjord";

// Keep the installed browser's existing data, including its encrypted vault.
// The preview has its own Chromium profiles, host manifest and Rust storage.
const DATA_DIRECTORY: &str = if cfg!(feature = "fjord-preview") {
    "RustChromeFjordPreview"
} else {
    "Sillage"
};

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
    #[cfg(not(feature = "fjord-preview"))]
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

#[cfg(feature = "fjord-preview")]
fn check_preview_worker(base: &Path) -> io::Result<()> {
    // A copy of the stable extension would contact the user's installed host
    // even with a separate --user-data-dir. Fail before registering or opening.
    let worker = fs::read_to_string(base.join("extension/worker.js"))?;
    if !worker.contains(&format!("const nativeHost='{NATIVE_NAME}'"))
        || worker.contains(STABLE_NATIVE_NAME)
    {
        return Err(io::Error::other(
            "L’extension de prévisualisation RustChrome Fjord est absente ou incompatible.",
        ));
    }
    Ok(())
}

fn register(root: &Path) -> io::Result<()> {
    #[cfg(feature = "fjord-preview")]
    check_preview_worker(&app_home()?)?;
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
    #[cfg(not(any(test, feature = "fjord-preview")))]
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
    #[cfg(not(feature = "fjord-preview"))]
    {
        let updater = app_home()?.join("RustChromeUpdate.exe");
        if updater.is_file() && arg.is_none() {
            let _ = Command::new(updater).spawn();
        }
    }
    Ok(())
}

fn spawn_browser(root: &Path, arg: Option<&str>, restore: bool) -> io::Result<std::process::Child> {
    let base = app_home()?;
    let classic = arg == Some("--classic-toolbar");
    let mut launch = browser_command_with_toolbar(&base, root, !classic);
    if !Path::new(launch.get_program()).exists() {
        return Err(io::Error::other(
            "Relancez le programme d’installation de RustChrome pour restaurer le moteur manquant.",
        ));
    }
    register(root)?;
    if !classic {
        append_target(&mut launch, arg, restore)?;
        #[cfg(not(feature = "fjord-preview"))]
        if arg.is_none() && !restore {
            append_home(&mut launch, &base, root);
        }
        #[cfg(not(feature = "fjord-preview"))]
        if tray::regular(arg) && base.join("fjord-theme/manifest.json").is_file() {
            prepare_compass(&base, root);
        }
    }
    launch.spawn()
}

// Chromium can paint its own start page before it registers an unpacked
// new-tab provider. A cold start uses a local, offline waiting page instead.
// The extension replaces only that tab once it can serve chrome://newtab/.
#[cfg(not(feature = "fjord-preview"))]
fn append_home(launch: &mut Command, base: &Path, root: &Path) {
    let start = base.join("extension/fjord-start.html");
    if matches!(root.join("Navigation/lockfile").symlink_metadata(),
        Err(e) if e.kind() == io::ErrorKind::NotFound)
        && start.is_file()
        && let Ok(mut url) = Url::from_file_path(start)
    {
        url.set_fragment(Some("fjord-start"));
        launch.arg(url.as_str());
    }
}

// Never prepare pins during a handoff to an existing session. An exclusive
// write handle is denied on a mapped Windows executable. Hold both handles
// until the profile lock has been released, without writing either image.
#[cfg(not(feature = "fjord-preview"))]
fn prepare_compass(base: &Path, root: &Path) {
    use std::os::windows::fs::OpenOptionsExt;
    let reserve = |file: &str| {
        fs::OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(base.join(file))
    };
    if let Ok(_original) = reserve(engine::COMPAT)
        && let Ok(_fjord) = reserve(engine::FJORD)
    {
        fjord_pin::prepare(root);
    }
}

#[cfg(test)]
fn browser_command(base: &Path, root: &Path) -> Command {
    browser_command_with_toolbar(base, root, true)
}

// Chromium only honors one copy of each feature switch. Preserve the
// performance preset's existing list, including its feature parameters.
fn append_features(flags: &mut Vec<String>, prefix: &str, features: &str) {
    if let Some(list) = flags.iter_mut().find(|f| f.starts_with(prefix)) {
        list.push(',');
        list.push_str(features);
    } else {
        flags.push(format!("{prefix}{features}"));
    }
}

fn browser_command_with_toolbar(base: &Path, root: &Path, styled: bool) -> Command {
    #[cfg(not(feature = "fjord-preview"))]
    let executable = engine::select(root);
    #[cfg(feature = "fjord-preview")]
    let executable = engine::COMPAT; // The standalone preview contains one engine.
    let mut launch = Command::new(base.join(executable));
    let fjord_ui = styled && !cfg!(feature = "fjord-preview");
    let mut extensions = base.join("extension").display().to_string();
    if fjord_ui && !extensions.contains(',') {
        extensions.push(',');
        extensions.push_str(&base.join("fjord-theme").display().to_string());
    }
    launch.env(
        "RUSTCHROME_ENGINE",
        if executable == engine::FJORD {
            "fjord"
        } else {
            "compat"
        },
    );
    launch
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .current_dir(base)
        .arg(format!(
            "--user-data-dir={}",
            root.join("Navigation").display()
        ))
        .arg(format!("--load-extension={extensions}"))
        .args(["--no-first-run", "--no-default-browser-check", "--lang=fr"])
        .arg(if cfg!(feature = "fjord-preview") {
            "--class=RustChromeFjordPreview"
        } else {
            "--class=RustChrome"
        });
    let mut flags = performance::flags(root);
    // Both the address bar and its editing popup ask Chromium's AIM
    // eligibility service. Leave the user's synced preference untouched.
    #[cfg(not(feature = "fjord-preview"))]
    append_features(&mut flags, "--disable-features=", "AimEnabled");
    // The History shortcut uses Chromium's by-date panel, including profiles
    // where history clusters are not available.
    if fjord_ui {
        append_features(
            &mut flags,
            "--enable-features=",
            "InitialWebUI,WebUIToolbar,ByDateHistoryInSidePanel",
        );
    }
    launch.args(flags);
    launch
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

#[cfg(not(feature = "fjord-preview"))]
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
    .join(DATA_DIRECTORY);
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
    fn launcher_identity_and_profile_are_bound_to_the_build() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("Application");
        let root = dir.path().join(super::DATA_DIRECTORY);
        let command = super::browser_command(&base, &root);
        let engine = if cfg!(feature = "fjord-preview") {
            super::engine::COMPAT
        } else {
            super::engine::FJORD
        };
        assert_eq!(command.get_program(), base.join(engine));
        let (directory, host, class) = if cfg!(feature = "fjord-preview") {
            (
                "RustChromeFjordPreview",
                "fr.rustchrome.fjord",
                "RustChromeFjordPreview",
            )
        } else {
            ("Sillage", super::STABLE_NATIVE_NAME, "RustChrome")
        };
        assert_eq!(super::NATIVE_NAME, host);
        let profile = dir.path().join(directory).join("Navigation");
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(args[0], format!("--user-data-dir={}", profile.display()));
        assert_eq!(
            args[1],
            if cfg!(feature = "fjord-preview") {
                format!("--load-extension={}", base.join("extension").display())
            } else {
                format!(
                    "--load-extension={},{}",
                    base.join("extension").display(),
                    base.join("fjord-theme").display()
                )
            }
        );
        assert!(args.contains(&"--no-default-browser-check".into()));
        assert!(args.iter().any(|arg| *arg == format!("--class={class}")));
    }

    #[cfg(feature = "fjord-preview")]
    #[test]
    fn fjord_rejects_an_unmodified_or_mixed_extension() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        std::fs::create_dir(base.join("extension")).unwrap();
        let target = base.join("extension/worker.js");
        let worker = include_str!("../extension/worker.js");
        assert!(super::check_preview_worker(base).is_err());
        std::fs::write(&target, worker).unwrap();
        assert!(super::check_preview_worker(base).is_err());
        let preview = worker.replace(super::STABLE_NATIVE_NAME, super::NATIVE_NAME);
        std::fs::write(&target, format!("{preview}\n{worker}")).unwrap();
        assert!(super::check_preview_worker(base).is_err());
        std::fs::write(target, preview).unwrap();
        super::check_preview_worker(base).unwrap();
    }

    #[cfg(not(feature = "fjord-preview"))]
    #[test]
    fn primary_account_preserves_the_original_engine_and_profile_for_every_launch() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("Programs/Sillage");
        let root = dir.path().join("Sillage");
        let nav = root.join("Navigation");
        std::fs::create_dir_all(&nav).unwrap();
        std::fs::write(
            nav.join("Local State"),
            r#"{"profile":{"info_cache":{"Default":{"gaia_id":"test"}}}}"#,
        )
        .unwrap();
        for target in [
            None,
            Some("--profiles"),
            Some("--guest"),
            Some("--private"),
            Some("https://example.test/"),
        ] {
            let mut launch = super::browser_command(&base, &root);
            super::append_target(&mut launch, target, false).unwrap();
            assert_eq!(launch.get_program(), base.join(super::engine::COMPAT));
            let args = launch
                .get_args()
                .map(|a| a.to_string_lossy())
                .collect::<Vec<_>>();
            assert_eq!(args[0], format!("--user-data-dir={}", nav.display()));
            assert_eq!(
                args[1],
                format!(
                    "--load-extension={},{}",
                    base.join("extension").display(),
                    base.join("fjord-theme").display()
                )
            );
            let enabled = args
                .iter()
                .filter(|a| a.starts_with("--enable-features="))
                .collect::<Vec<_>>();
            assert_eq!(enabled.len(), 1);
            assert!(enabled[0].ends_with(",InitialWebUI,WebUIToolbar,ByDateHistoryInSidePanel"));
            assert!(enabled[0].contains("BackForwardCacheSize"));
            assert!(!enabled[0].contains("Webium"));
            assert!(
                !args
                    .iter()
                    .any(|a| a.starts_with("--install-autogenerated-theme"))
            );
        }
    }

    #[cfg(not(feature = "fjord-preview"))]
    #[test]
    fn compass_initialization_waits_for_both_engines_and_only_adds_its_button() {
        use std::{fs, os::windows::fs::OpenOptionsExt};
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("Programs/Sillage");
        let root = tmp.path().join("Sillage");
        let nav = root.join("Navigation");
        fs::create_dir_all(nav.join("Default")).unwrap();
        let settings = nav.join("Default/Preferences");
        let data = r#"{"extensions":{"pinned_extensions":[]},"profile":{"exit_type":"Normal"},"account_values":{"extensions":{"pinned_extensions":[]}}}"#;
        fs::write(&settings, data).unwrap();
        fs::write(
            nav.join("Local State"),
            r#"{"profile":{"info_cache":{"Default":{"gaia_id":"fixture"}}}}"#,
        )
        .unwrap();
        for image in [super::engine::COMPAT, super::engine::FJORD] {
            let path = base.join(image);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "fixture").unwrap();
            let _guard = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&path)
                .unwrap();
            super::prepare_compass(&base, &root);
            assert_eq!(fs::read_to_string(&settings).unwrap(), data);
        }
        super::prepare_compass(&base, &root);
        assert_eq!(
            fs::read_to_string(&settings).unwrap(),
            data.replace("[]", r#"["gdgfboeebmbhjbnalhbmfbnalfjmmojl"]"#)
        );
    }

    #[cfg(not(feature = "fjord-preview"))]
    #[test]
    fn ai_mode_stays_off_for_both_engines_and_performance_presets() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for engine in [super::engine::FJORD, super::engine::COMPAT] {
            if engine == super::engine::COMPAT {
                let nav = root.join("Navigation");
                std::fs::create_dir(&nav).unwrap();
                std::fs::write(nav.join("Local State"), "{}").unwrap();
            }
            for preset in ["light", "standard"] {
                std::fs::write(root.join("performance.txt"), preset).unwrap();
                for styled in [true, false] {
                    let cmd = super::browser_command_with_toolbar(root, root, styled);
                    assert_eq!(cmd.get_program(), root.join(engine));
                    let mut lists = cmd
                        .get_args()
                        .filter_map(|arg| arg.to_str()?.strip_prefix("--disable-features="));
                    let features = lists.next().unwrap().split(',').collect::<Vec<_>>();
                    assert!(lists.next().is_none());
                    assert_eq!(features.last(), Some(&"AimEnabled"));
                    assert_eq!(
                        features.contains(&"PreloadTopChromeWebUI"),
                        preset == "light"
                    );
                }
            }
        }
    }

    #[cfg(not(feature = "fjord-preview"))]
    #[test]
    fn standard_preset_and_toolbar_recovery_keep_the_same_browser() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::create_dir(root.join("Navigation")).unwrap();
        std::fs::write(root.join("Navigation/Local State"), "{}").unwrap();
        std::fs::write(root.join("performance.txt"), "standard").unwrap();
        for styled in [true, false] {
            let cmd = super::browser_command_with_toolbar(root, root, styled);
            assert_eq!(cmd.get_program(), root.join(super::engine::COMPAT));
            assert_eq!(
                cmd.get_args()
                    .any(|a| a
                        == "--enable-features=InitialWebUI,WebUIToolbar,ByDateHistoryInSidePanel"),
                styled
            );
            assert_eq!(
                cmd.get_args()
                    .any(|a| a.to_string_lossy().contains("fjord-theme")),
                styled
            );
        }
    }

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

    #[cfg(not(feature = "fjord-preview"))]
    #[test]
    fn local_home_is_only_added_for_a_cold_start_with_the_bundled_page() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let base = root.join("Rust Chrome");
        std::fs::create_dir_all(base.join("extension")).unwrap();
        std::fs::create_dir(root.join("Navigation")).unwrap();
        let mut launch = std::process::Command::new("fixture");
        super::append_home(&mut launch, &base, root);
        assert_eq!(launch.get_args().len(), 0);
        std::fs::write(base.join("extension/fjord-start.html"), "fixture").unwrap();
        super::append_home(&mut launch, &base, root);
        let target = launch.get_args().next().unwrap().to_string_lossy();
        assert!(target.starts_with("file:///"));
        assert!(target.ends_with("Rust%20Chrome/extension/fjord-start.html#fjord-start"));
        std::fs::write(root.join("Navigation/lockfile"), "active").unwrap();
        super::append_home(&mut launch, &base, root);
        assert_eq!(launch.get_args().len(), 1);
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
