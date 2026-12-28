//! Separate installed and temporary browsers even when they share one Windows session.
//! The private pipe ACL and the exact executable-path check remain authoritative.
pub fn channel(exe: &std::path::Path) -> String {
    // Stable FNV-1a identifier across toolchains, used only to shorten the pipe name.
    let path = exe.to_string_lossy();
    let normalized = path.trim_start_matches(r"\\?\").to_ascii_lowercase();
    let key = normalized.bytes().fold(0xcbf29ce484222325_u64, |v, ch| {
        (v ^ u64::from(ch)).wrapping_mul(0x100000001b3)
    });
    format!("sillage.{key:016x}")
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    #[test]
    fn separate_portable_browser() {
        let home = channel(Path::new(r"C:\User\Programs\Sillage.exe"));
        assert_eq!(
            home,
            channel(Path::new(r"\\?\C:\user\PROGRAMS\SILLAGE.EXE"))
        );
        assert_ne!(home, channel(Path::new(r"C:\Temp\Programs\Sillage.exe")));
    }
}
