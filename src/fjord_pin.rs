//! One-time, best-effort pin of the existing RustChrome action. Only called
//! before launching the stable compatibility engine. Never repair preferences,
//! copy a pin list between stores or retry a user's subsequent unpin.
use serde::de::{self, Deserializer, MapAccess, Visitor};
use serde_json::value::RawValue;
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, Prefix},
};
use windows_sys::Win32::{
    Security::{
        DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION, GetKernelObjectSecurity,
        OWNER_SECURITY_INFORMATION,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_NORMAL,
        FILE_ATTRIBUTE_NOT_CONTENT_INDEXED, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_DELETE_ON_CLOSE, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FileStreamInfo,
        GetFileInformationByHandle, GetFileInformationByHandleEx,
    },
};
use zeroize::Zeroizing;

const ID: &str = "gdgfboeebmbhjbnalhbmfbnalfjmmojl";
const DONE: &str = ".fjord-pin-v1";
const LIMIT: u64 = 32 * 1024 * 1024;
const INVALID: io::ErrorKind = io::ErrorKind::InvalidData;

pub(crate) fn prepare(root: &Path) {
    // Failure must neither prevent startup nor log any personal data.
    let _ = try_prepare(root);
}

// Keep only object keys and borrowed byte ranges. Duplicate keys at any
// level we traverse would make the intended insertion point ambiguous.
type Fields<'a> = BTreeMap<String, &'a RawValue>;

fn fields(text: &str) -> io::Result<Fields<'_>> {
    struct Object;
    impl<'de> Visitor<'de> for Object {
        type Value = Fields<'de>;
        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("object")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut fields = Fields::new();
            while let Some((name, value)) = map.next_entry()? {
                if fields.insert(name, value).is_some() {
                    return Err(de::Error::custom("duplicate key"));
                }
            }
            Ok(fields)
        }
    }
    let mut decoder = serde_json::Deserializer::from_str(text);
    let result = decoder.deserialize_map(Object)?;
    decoder.end()?;
    Ok(result)
}

fn required<'a>(map: &Fields<'a>, name: &str) -> io::Result<&'a str> {
    Ok(map.get(name).ok_or(INVALID)?.get())
}

fn check_index(text: &str, name: &str) -> io::Result<()> {
    let profile = fields(required(&fields(text)?, "profile")?)?;
    let cache = fields(required(&profile, "info_cache")?)?;
    let entry = fields(required(&cache, name)?)?;
    if cache.len() != 1
        || entry
            .get("is_ephemeral")
            .is_some_and(|v| v.get() != "false")
        || entry.get("is_omitted").is_some_and(|v| v.get() != "false")
    {
        return Err(INVALID.into());
    }
    if let Some(last) = profile.get("last_used")
        && serde_json::from_str::<&str>(last.get())? != name
    {
        return Err(INVALID.into());
    }
    if let Some(active) = profile.get("last_active_profiles") {
        let names = serde_json::from_str::<Vec<&str>>(active.get())?;
        if !names.is_empty() && names != [name] {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

// Chromium 159 registers this public toolbar list with kWriteToBoth and
// kNone (no merging). Validate each existing copy independently. Never
// create an account store, transfer unrelated pins, or edit other settings.
fn insertions(text: &str) -> io::Result<Vec<(usize, String)>> {
    let prefs = fields(text)?;
    let profile = fields(required(&prefs, "profile")?)?;
    if required(&profile, "exit_type")? != r#""Normal""# {
        return Err(INVALID.into());
    }
    let local = prefs
        .get("extensions")
        .map(|v| fields(v.get()))
        .transpose()?
        .unwrap_or_default();
    let account = prefs
        .get("account_values")
        .map(|v| fields(v.get()))
        .transpose()?
        .unwrap_or_default();
    let synced = account
        .get("extensions")
        .map(|v| fields(v.get()))
        .transpose()?
        .unwrap_or_default();
    let mut changes = vec![];
    let mut found = false;
    for entries in [&local, &synced] {
        let Some(list) = entries.get("pinned_extensions") else {
            continue;
        };
        found = true;
        let pins = serde_json::from_str::<Vec<&str>>(list.get())?;
        let mut unique = BTreeSet::new();
        for id in &pins {
            if id.len() != 32
                || !id.bytes().all(|b| (b'a'..=b'p').contains(&b))
                || !unique.insert(*id)
            {
                return Err(INVALID.into());
            }
        }
        if unique.contains(ID) {
            continue;
        }
        let comma = if pins.is_empty() { "" } else { "," };
        changes.push((closing(text, list.get())?, format!(r#"{comma}"{ID}""#)));
    }
    if !found {
        let extensions = required(&prefs, "extensions")?;
        let comma = if local.is_empty() { "" } else { "," };
        changes.push((
            closing(text, extensions)?,
            format!(r#"{comma}"pinned_extensions":["{ID}"]"#),
        ));
    }
    changes.sort_unstable_by_key(|(at, _)| *at);
    Ok(changes)
}

fn closing(text: &str, container: &str) -> io::Result<usize> {
    let start = (container.as_ptr() as usize)
        .checked_sub(text.as_ptr() as usize)
        .ok_or(INVALID)?;
    let end = start.checked_add(container.len()).ok_or(INVALID)?;
    if text.get(start..end) != Some(container) {
        return Err(INVALID.into());
    }
    Ok(end - 1)
}

// Hold directory handles without sharing deletion, from the volume down.
// Never resolve a profile name originating from a JSON document as a path.
fn directory(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(INVALID.into());
    }
    Ok(file)
}

fn regular_profile(nav: &Path) -> io::Result<std::path::PathBuf> {
    let mut found = None;
    for item in fs::read_dir(nav)? {
        let item = item?;
        if item.file_type()?.is_symlink() {
            return Err(INVALID.into());
        }
        let name = item.file_name().into_string().map_err(|_| INVALID)?;
        let lower = name.to_ascii_lowercase();
        if lower != "default" && !lower.starts_with("profile ") {
            // Guest and System Profile are Chromium's own non-regular
            // profiles. An unindexed custom profile is ambiguous.
            if item.file_type()?.is_dir()
                && !matches!(name.as_str(), "Guest Profile" | "System Profile")
            {
                let _guard = directory(&item.path())?;
                match item.path().join("Preferences").symlink_metadata() {
                    Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                    _ => return Err(INVALID.into()),
                }
            }
            continue;
        }
        let numbered = name.strip_prefix("Profile ").is_some_and(|s| {
            !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u32>().is_ok()
        });
        if found.is_some() || (name != "Default" && !numbered) {
            return Err(INVALID.into());
        }
        found = Some(item.path());
    }
    Ok(found.ok_or(INVALID)?)
}

fn identity(file: &File) -> io::Result<(u32, u32, u32)> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle remains open and the output has its declared size.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1
        || info.dwFileAttributes
            & !(FILE_ATTRIBUTE_ARCHIVE | FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED)
            != 0
        || info.nFileIndexHigh == 0 && info.nFileIndexLow == 0
    {
        return Err(INVALID.into());
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn source(path: &Path, share: u32) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(share)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    identity(&file)?;
    Ok(file)
}

fn read(mut file: &File) -> io::Result<Zeroizing<String>> {
    let size = file.metadata()?.len();
    if !(1..=LIMIT).contains(&size) {
        return Err(INVALID.into());
    }
    let mut text = Zeroizing::new(String::with_capacity(size as usize));
    if file.read_to_string(&mut text)? != size as usize {
        return Err(INVALID.into());
    }
    Ok(text)
}

fn permissions(file: &File) -> io::Result<Vec<u32>> {
    let mut bytes = vec![0u32; 16384];
    let mut len = 0;
    // SAFETY: descriptor buffer is aligned and its size is passed in bytes.
    let ok = unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION,
            bytes.as_mut_ptr().cast(),
            (bytes.len() * 4) as u32,
            &mut len,
        )
    };
    if ok == 0 || len == 0 {
        return Err(INVALID.into());
    }
    bytes.truncate(len.div_ceil(4) as usize);
    Ok(bytes)
}

fn single_stream(file: &File) -> io::Result<()> {
    // The first DWORD of FILE_STREAM_INFO is NextEntryOffset. A nonzero
    // offset, unsupported query or insufficient buffer means we cannot
    // safely replace this file without risking loss of another stream.
    let mut info = [0u64; 32];
    // SAFETY: this is an aligned output buffer of the size passed below.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileStreamInfo,
            info.as_mut_ptr().cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    if ok == 0 || info[0] as u32 != 0 {
        return Err(INVALID.into());
    }
    Ok(())
}

fn mark(root: &Path) -> io::Result<()> {
    // Claim once *before* committing. In an interruption between the two,
    // missing a pin is preferable to re-pinning after a user's removal.
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(root.join(DONE))?
        .sync_all()
}

fn try_prepare(root: &Path) -> io::Result<()> {
    if !root.is_absolute()
        || !matches!(root.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
    {
        return Err(INVALID.into());
    }
    let nav = root.join("Navigation");
    let mut parents: Vec<_> = nav.ancestors().collect();
    parents.reverse();
    let _held = parents
        .into_iter()
        .map(directory)
        .collect::<io::Result<Vec<_>>>()?;
    if !matches!(root.join(DONE).symlink_metadata(), Err(e) if e.kind() == io::ErrorKind::NotFound)
    {
        return Ok(());
    }
    // Same filename as ProcessSingleton::Create on Windows. CREATE_NEW
    // never touches an existing lock, including stale locks and links.
    let _lock = OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(nav.join("lockfile"))?;
    let profile = regular_profile(&nav)?;
    let _profile = directory(&profile)?;
    let name = profile
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or(INVALID)?;
    let state = source(&nav.join("Local State"), FILE_SHARE_READ)?;
    check_index(&read(&state)?, name)?;
    let path = profile.join("Preferences");
    let share = FILE_SHARE_READ | FILE_SHARE_DELETE;
    let prefs = source(&path, share)?;
    let original = read(&prefs)?;
    let changes = insertions(&original)?;
    if changes.is_empty() {
        return mark(root);
    }
    single_stream(&prefs)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&profile)?;
    tmp.as_file()
        .set_permissions(prefs.metadata()?.permissions())?;
    let staging_id = identity(tmp.as_file())?;
    if permissions(&prefs)? != permissions(tmp.as_file())? {
        return Err(INVALID.into());
    }
    // Never reserialize any existing byte, including whitespace.
    let mut start = 0;
    for (at, extra) in &changes {
        tmp.write_all(&original.as_bytes()[start..*at])?;
        tmp.write_all(extra.as_bytes())?;
        start = *at;
    }
    tmp.write_all(&original.as_bytes()[start..])?;
    tmp.as_file().sync_all()?;
    let mut staged = tmp.into_temp_path();
    let written = source(&staged, share)?;
    single_stream(&written)?;
    if staging_id != identity(&written)? || permissions(&prefs)? != permissions(&written)? {
        return Err(INVALID.into());
    }
    let check = read(&written)?;
    let mut remaining = check.as_str();
    let mut start = 0;
    for (at, extra) in &changes {
        remaining = remaining
            .strip_prefix(&original[start..*at])
            .and_then(|s| s.strip_prefix(extra))
            .ok_or(INVALID)?;
        start = *at;
    }
    if remaining != &original[start..]
        || !insertions(&check)?.is_empty()
        || identity(&source(&path, share)?)? != identity(&prefs)?
        || regular_profile(&nav)? != profile
    {
        return Err(INVALID.into());
    }
    mark(root)?;
    if identity(&source(&path, share)?)? != identity(&prefs)?
        || identity(&source(&staged, share)?)? != identity(&written)?
    {
        return Err(INVALID.into());
    }
    // Same directory, single rename. Never delete or truncate Preferences.
    fs::rename(&staged, &path)?;
    staged.disable_cleanup(true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATE: &str = r#"{"profile":{"info_cache":{"Default":{}},"last_used":"Default"}}"#;
    const EMPTY: &str = r#"{"profile":{"exit_type":"Normal"},"extensions":{}}"#;

    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let nav = tmp.path().join("Navigation");
        let profile = nav.join("Default");
        fs::create_dir_all(&profile).unwrap();
        fs::write(nav.join("Local State"), STATE).unwrap();
        let path = profile.join("Preferences");
        fs::write(&path, EMPTY).unwrap();
        (tmp, path)
    }

    #[test]
    fn one_insertion_then_respect_unpin() {
        assert_eq!(crate::ORIGIN, format!("chrome-extension://{ID}/"));
        let (tmp, path) = fixture();
        let before = r#" { "profile":{"exit_type":"Normal"}, "extensions":{"pinned_extensions": [ "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ]}, "other": 1.2300e+21 } "#;
        fs::write(&path, before).unwrap();
        try_prepare(tmp.path()).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            before.replace(']', &format!(r#","{ID}"]"#))
        );
        assert_eq!(
            fs::read_to_string(tmp.path().join("Navigation/Local State")).unwrap(),
            STATE
        );
        assert!(!tmp.path().join("Navigation/lockfile").exists());
        fs::write(&path, before).unwrap();
        prepare(tmp.path());
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
    }

    #[test]
    fn inserts_absent_list_and_preserves_every_other_byte() {
        for body in [
            "",
            "  ",
            r#""other":{"pinned_extensions":[]}"#,
            r#""pinned_extensions":[ ]"#,
        ] {
            let text = EMPTY.replace(r#""extensions":{}"#, &format!(r#""extensions":{{{body}}}"#));
            let (at, extra) = insertions(&text).unwrap().pop().unwrap();
            let mut changed = text.clone();
            changed.insert_str(at, &extra);
            assert!(insertions(&changed).unwrap().is_empty());
            changed.replace_range(at..at + extra.len(), "");
            assert_eq!(text, changed);
        }
    }

    #[test]
    fn both_toolbar_lists_are_independent_and_existing_pins_stay_put() {
        for (local, synced) in [
            (
                r#"["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]"#,
                r#"["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]"#,
            ),
            ("[]", r#"["gdgfboeebmbhjbnalhbmfbnalfjmmojl"]"#),
            (r#"["gdgfboeebmbhjbnalhbmfbnalfjmmojl"]"#, "[]"),
            (
                r#"["gdgfboeebmbhjbnalhbmfbnalfjmmojl"]"#,
                r#"["gdgfboeebmbhjbnalhbmfbnalfjmmojl"]"#,
            ),
        ] {
            let (tmp, path) = fixture();
            let json = |a: &str, b: &str| {
                format!(
                    r#"{{"account_values":{{"other": "untouched", "extensions":{{"pinned_extensions":{b}}}}},"profile":{{"exit_type":"Normal"}},"extensions":{{"pinned_extensions":{a}}}}}"#
                )
            };
            let expected = |s: &str| match s {
                "[]" => format!(r#"["{ID}"]"#),
                s if s.contains(ID) => s.to_owned(),
                _ => s.replace(']', &format!(r#","{ID}"]"#)),
            };
            fs::write(&path, json(local, synced)).unwrap();
            try_prepare(tmp.path()).unwrap();
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                json(&expected(local), &expected(synced))
            );
            assert!(tmp.path().join(DONE).exists());
            fs::write(&path, json("[]", "[]")).unwrap();
            prepare(tmp.path());
            assert_eq!(fs::read_to_string(&path).unwrap(), json("[]", "[]"));
        }
    }

    #[test]
    fn account_only_list_does_not_create_local_mirror() {
        let (tmp, path) = fixture();
        let text = r#"{"profile":{"exit_type":"Normal"},"extensions":{},"account_values":{"extensions":{"pinned_extensions":[]}}}"#;
        fs::write(&path, text).unwrap();
        try_prepare(tmp.path()).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            text.replace("[]", &format!(r#"["{ID}"]"#))
        );
    }

    #[test]
    fn account_only_without_local_extensions_never_creates_any_other_keys() {
        let (tmp, path) = fixture();
        let text = r#"{"account_values":{"extensions":{"pinned_extensions":[]}},"profile":{"exit_type":"Normal"}}"#;
        fs::write(&path, text).unwrap();
        try_prepare(tmp.path()).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            text.replace("[]", &format!(r#"["{ID}"]"#))
        );
    }

    #[test]
    fn accept_unique_numbered_profile_but_not_unindexed_user_profile() {
        let (tmp, path) = fixture();
        let nav = tmp.path().join("Navigation");
        fs::rename(nav.join("Default"), nav.join("Profile 3")).unwrap();
        assert!(!path.exists());
        fs::write(
            nav.join("Local State"),
            STATE.replace("Default", "Profile 3"),
        )
        .unwrap();
        let extra = nav.join("Unindexed");
        fs::create_dir(&extra).unwrap();
        fs::write(extra.join("Preferences"), "untouched").unwrap();
        prepare(tmp.path());
        assert!(!tmp.path().join(DONE).exists());
        fs::rename(extra, nav.join("System Profile")).unwrap();
        try_prepare(tmp.path()).unwrap();
        assert!(
            fs::read_to_string(nav.join("Profile 3/Preferences"))
                .unwrap()
                .contains(ID)
        );
        assert_eq!(
            fs::read_to_string(nav.join("System Profile/Preferences")).unwrap(),
            "untouched"
        );
    }

    #[test]
    fn decline_unknown_sync_crash_or_ambiguous_preferences() {
        let (tmp, path) = fixture();
        for data in [
            "{",
            "null",
            r#"{"extensions":{}}"#,
            r#"{"profile":{"exit_type":"Crashed"},"extensions":{}}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":null}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":{},"extensions":{}}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":{"pinned_extensions":null}}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":{"pinned_extensions":["bad"]}}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":{},"account_values":{"extensions":{"pinned_extensions":null}}}"#,
            r#"{"profile":{"exit_type":"Normal"},"extensions":{},"account_values":{"extensions":{"pinned_extensions":[1]}}}"#,
        ] {
            fs::write(&path, data).unwrap();
            prepare(tmp.path());
            assert_eq!(fs::read_to_string(&path).unwrap(), data);
            assert!(!tmp.path().join(DONE).exists());
        }
    }

    #[test]
    fn decline_inconsistent_index_extra_profile_and_active_browser() {
        let (tmp, path) = fixture();
        let nav = tmp.path().join("Navigation");
        for state in [
            r#"{"profile":{"info_cache":{"Default":{},"Default":{}}}}"#,
            r#"{"profile":{"info_cache":{"Default":{"is_ephemeral":true}}}}"#,
            r#"{"profile":{"info_cache":{"../outside":{}}}}"#,
            r#"{"profile":{"info_cache":{"Default":{}},"last_used":"Profile 2"}}"#,
        ] {
            fs::write(nav.join("Local State"), state).unwrap();
            prepare(tmp.path());
            assert!(!tmp.path().join(DONE).exists());
        }
        fs::write(nav.join("Local State"), STATE).unwrap();
        fs::create_dir(nav.join("Profile 2")).unwrap();
        prepare(tmp.path());
        assert!(!tmp.path().join(DONE).exists());
        fs::remove_dir(nav.join("Profile 2")).unwrap();
        fs::write(nav.join("lockfile"), "busy").unwrap();
        prepare(tmp.path());
        assert_eq!(fs::read_to_string(nav.join("lockfile")).unwrap(), "busy");
        assert_eq!(fs::read_to_string(&path).unwrap(), EMPTY);
        assert!(!tmp.path().join(DONE).exists());
    }

    #[test]
    fn decline_hard_links_and_concurrent_writers() {
        let (tmp, path) = fixture();
        let writer = OpenOptions::new().write(true).open(&path).unwrap();
        prepare(tmp.path());
        assert!(!tmp.path().join(DONE).exists());
        drop(writer);
        fs::hard_link(&path, tmp.path().join("other")).unwrap();
        prepare(tmp.path());
        assert_eq!(fs::read_to_string(&path).unwrap(), EMPTY);
        assert!(!tmp.path().join(DONE).exists());
    }

    #[test]
    fn preserve_non_default_file_streams() {
        let (tmp, path) = fixture();
        let mut alternate = path.as_os_str().to_os_string();
        alternate.push(":extra");
        fs::write(&alternate, "must survive").unwrap();
        prepare(tmp.path());
        assert_eq!(fs::read_to_string(&path).unwrap(), EMPTY);
        assert_eq!(fs::read_to_string(&alternate).unwrap(), "must survive");
        assert!(!tmp.path().join(DONE).exists());
    }
}
