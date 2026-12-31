//! Both engines use the existing user-data directory. Chromium's native
//! primary account is tied to the OAuth client of the original build.
//! Decide before spawning anything, for the entire profile picker.
pub(crate) const COMPAT: &str = r"engine\Chrome-bin\RustChrome.exe";
pub(crate) const FJORD: &str = r"engine\Fjord\Chrome-bin\RustChrome.exe";

#[cfg(not(feature = "fjord-preview"))]
pub(crate) fn select(root: &std::path::Path) -> &'static str {
    if matches!(profiles::compatible(&root.join("Navigation")), Ok(true)) {
        FJORD
    } else {
        COMPAT
    }
}

#[cfg(not(feature = "fjord-preview"))]
mod profiles {
    use serde::{Deserialize, Deserializer, de::IgnoredAny};
    use std::{collections::BTreeMap, fs, io, os::windows::fs::MetadataExt, path::Path};
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    use zeroize::Zeroizing;

    // Discard all other fields, including OS encryption settings. Do not
    // retain or log account identifiers, or inspect any cookie or token DB.
    fn present<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
        Ok(!String::deserialize(d)?.is_empty())
    }

    #[derive(Deserialize)]
    struct State {
        profile: ProfileIndex,
    }
    #[derive(Deserialize)]
    struct ProfileIndex {
        info_cache: BTreeMap<String, Entry>,
    }
    #[derive(Deserialize)]
    struct Entry {
        #[serde(default, deserialize_with = "present")]
        gaia_id: bool,
        #[serde(default, deserialize_with = "present")]
        user_name: bool,
        #[serde(default)]
        is_consented_primary_account: bool,
    }
    #[derive(Default, Deserialize)]
    struct Services {
        #[serde(default, deserialize_with = "present")]
        account_id: bool,
        #[serde(default)]
        consented_to_sync: bool,
    }
    #[derive(Default, Deserialize)]
    struct Google {
        #[serde(default)]
        services: Services,
    }
    #[derive(Deserialize)]
    struct Preferences {
        #[serde(default)]
        google: Google,
        #[serde(default)]
        account_info: Vec<IgnoredAny>,
    }

    fn plain(path: &Path) -> io::Result<fs::Metadata> {
        let m = path.symlink_metadata()?;
        if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(m)
    }

    fn read<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<T> {
        let meta = plain(path)?;
        if !meta.is_file() || meta.len() > 32 * 1024 * 1024 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let bytes = Zeroizing::new(fs::read(path)?);
        Ok(serde_json::from_slice(&bytes)?)
    }

    pub(super) fn compatible(dir: &Path) -> io::Result<bool> {
        match plain(dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(true),
            other => other?,
        };
        if fs::read_dir(dir)?.next().is_none() {
            return Ok(true);
        }
        let state: State = read(&dir.join("Local State"))?;
        let mut profiles = state.profile.info_cache;
        if profiles.is_empty()
            || profiles
                .values()
                .any(|e| e.gaia_id || e.user_name || e.is_consented_primary_account)
        {
            return Ok(false);
        }
        // Only use paths returned by the filesystem. Never join a component
        // taken from Local State. An unindexed regular profile is ambiguous.
        for item in fs::read_dir(dir)? {
            let item = item?;
            let name = item
                .file_name()
                .into_string()
                .map_err(|_| io::ErrorKind::InvalidData)?;
            let path = item.path();
            if profiles.remove(&name).is_none() {
                if name == "Default" || name.starts_with("Profile ") {
                    return Ok(false);
                }
                continue;
            }
            if !plain(&path)?.is_dir() {
                return Ok(false);
            }
            for file in ["Preferences", "Secure Preferences"] {
                let prefs: Preferences = read(&path.join(file))?;
                let service = prefs.google.services;
                if service.account_id || service.consented_to_sync || !prefs.account_info.is_empty()
                {
                    return Ok(false);
                }
            }
        }
        Ok(profiles.is_empty())
    }
}

#[cfg(all(test, not(feature = "fjord-preview")))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn one_connected_profile_protects_the_whole_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let dir = root.join("Navigation");
        assert_eq!(select(root), FJORD);
        fs::create_dir(&dir).unwrap();
        assert_eq!(select(root), FJORD);
        for profile in ["Default", "Profile 1"] {
            let p = dir.join(profile);
            fs::create_dir(&p).unwrap();
            for file in ["Preferences", "Secure Preferences"] {
                fs::write(p.join(file), "{}").unwrap();
            }
        }
        let state = dir.join("Local State");
        assert_eq!(select(root), COMPAT);
        for entry in [
            r#"{"gaia_id":"test"}"#,
            r#"{"user_name":"test"}"#,
            r#"{"is_consented_primary_account":true}"#,
            "{}",
        ] {
            let data =
                format!(r#"{{"profile":{{"info_cache":{{"Default":{{}},"Profile 1":{entry}}}}}}}"#);
            fs::write(&state, &data).unwrap();
            assert_eq!(select(root), if entry == "{}" { FJORD } else { COMPAT });
            assert_eq!(fs::read_to_string(&state).unwrap(), data);
        }
        for file in ["Preferences", "Secure Preferences"] {
            let path = dir.join("Profile 1").join(file);
            for data in [
                r#"{"google":{"services":{"account_id":"test"}}}"#,
                r#"{"google":{"services":{"consented_to_sync":true}}}"#,
                r#"{"account_info":[{}]}"#,
                "{",
                "null",
            ] {
                fs::write(&path, data).unwrap();
                assert_eq!(select(root), COMPAT);
                assert_eq!(fs::read_to_string(&path).unwrap(), data);
            }
            fs::write(&path, "{}").unwrap();
            assert_eq!(select(root), FJORD);
        }
        fs::create_dir(dir.join("Profile 2")).unwrap();
        assert_eq!(select(root), COMPAT);
    }
}
