//! Launch choices and one-shot accounting for our own Chromium binaries.
//! No long-lived sampler, process termination or profile database manipulation.
use serde_json::{Value, json};
use std::{fs, mem::size_of, os::windows::ffi::OsStrExt, path::Path, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW},
    },
};

const LIGHT: &[&str] = &[
    "--disable-background-mode",
    // Keep the most recent back/forward entry, never evict a live tab.
    // The browser still creates its native panels and renderers on demand.
    concat!(
        "--enable-features=BackForwardCacheSize:cache_size/1,",
        // Avoid parsing the temporary blank document, then start with the
        // first HTML chunk in the main frame. Leave subframes and later
        // chunks on Chromium's regular scheduling path.
        "ProcessHtmlDataImmediately:main/true/first/true,StreamlineRendererInit,",
        "PMLoadingPageVoterV2,IsolatesPriorityUseProcessPriority,",
        "PartitionAllocAdjustSizeWhenInForeground:background-ring-size/16,",
        "OmniboxWebUIPopupDeferCreation:create_on_focus/true,",
        "OmniboxAimPopupDeferCreation:create_on_first_presentation/false"
    ),
    concat!(
        "--disable-features=PreloadTopChromeWebUI,SpareRendererForSitePerProcess,",
        "PartitionAllocLargeThreadCacheSize"
    ),
];
const FILE: &str = "performance.txt";

fn light(root: &Path) -> bool {
    fs::read_to_string(root.join(FILE)).ok().as_deref() != Some("standard")
}
// V8 still makes the idle decision and the JS heap is not capped. On machines
// with enough concurrent workers, allow a second baseline compilation task.
fn launch_options(enabled: bool, parallelism: usize) -> Vec<String> {
    if !enabled {
        return Vec::new();
    }
    let mut options = LIGHT.iter().map(|&s| s.to_owned()).collect::<Vec<_>>();
    // Reuse renderers for compatible tabs. Site isolation can exceed this
    // budget and stays under the control of the browser and its sandbox.
    options.push("--process-per-site".to_owned());
    let renderers = (parallelism / 3).clamp(3, 5);
    options.push(format!("--renderer-process-limit={renderers}"));
    let mut js = String::from(
        "--js-flags=--gc-memory-reducer-start-delay-ms=1200 --memory-reducer-delay-ms=900",
    );
    if parallelism >= 8 {
        js.push_str(" --concurrent-sparkplug-max-threads=2");
    }
    options.push(js);
    options
}
pub fn flags(root: &Path) -> Vec<String> {
    launch_options(
        light(root),
        std::thread::available_parallelism().map_or(1, usize::from),
    )
}
pub fn set_mode(root: &Path, cmd: &Value) -> Result<Value, String> {
    let mode = match cmd["mode"].as_str() {
        Some(v @ ("light" | "standard")) => v,
        _ => return Err("Choix de performance inconnu.".into()),
    };
    crate::profiles::write_atomic(&root.join(FILE), mode.as_bytes())
        .map_err(|_| "Impossible d’enregistrer ce mode.")?;
    Ok(json!({"light":mode=="light"}))
}

struct Owned(HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: constructed below only for valid handles, owned for one iteration.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

// Compare Windows' UTF-16 buffers directly. Keep the original ASCII-only
// case folding, including when a user directory contains non-ASCII text.
fn same_image(actual: &[u16], expected: &[u16]) -> bool {
    actual == expected
        || (actual.len() == expected.len()
            && actual.iter().zip(expected).all(|(&a, &b)| {
                a == b || (a < 128 && b < 128 && (a as u8).eq_ignore_ascii_case(&(b as u8)))
            }))
}

fn image_path(path: &Path) -> Vec<u16> {
    let mut name: Vec<_> = path.as_os_str().encode_wide().collect();
    let prefix = (*b"\\\\?\\").map(u16::from);
    if name.starts_with(&prefix) {
        name.drain(..prefix.len());
    }
    name
}

fn measure(id: u32, images: &[Vec<u16>], buf: &mut [u16]) -> Option<Option<usize>> {
    // SAFETY: read-only identifier supplied by the process snapshot.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
    if process.is_null() {
        return None;
    }
    let process = Owned(process);
    let mut len = buf.len() as u32;
    // SAFETY: The buffer has len writable UTF-16 elements, the process is still open.
    if unsafe { QueryFullProcessImageNameW(process.0, 0, buf.as_mut_ptr(), &mut len) } == 0 {
        return None;
    }
    if !images
        .iter()
        .any(|exe| same_image(&buf[..len as usize], exe))
    {
        return None;
    }
    let mut counters = PROCESS_MEMORY_COUNTERS_EX {
        cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    // SAFETY: counters is the extended struct with the same initial fields and cb.
    let ok = unsafe {
        K32GetProcessMemoryInfo(process.0, ptr::from_mut(&mut counters).cast(), counters.cb)
    };
    Some((ok != 0).then_some(counters.PrivateUsage))
}

pub fn report(root: &Path) -> Result<Value, String> {
    let home = crate::app_home().map_err(|e| e.to_string())?;
    let images = [crate::engine::COMPAT, crate::engine::FJORD].map(|p| image_path(&home.join(p)));
    // SAFETY: valid snapshot flags and ignored optional PID.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE {
        return Err("Compteurs Windows indisponibles.".into());
    }
    let snap = Owned(snap);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // Any longer path cannot be ours. Include the terminator and reuse one
    // scratch buffer for the entire snapshot, even for long installations.
    let mut buf = vec![0u16; images.iter().map(Vec::len).max().unwrap() + 1];
    let name = (*b"RustChrome.exe\0").map(u16::from);
    let (mut processes, mut bytes, mut measured) = (0, 0usize, 0);
    // SAFETY: initialized writable structure, valid live snapshot for both calls.
    let mut more = unsafe { Process32FirstW(snap.0, &mut entry) };
    while more != 0 {
        if same_image(&entry.szExeFile[..name.len()], &name)
            && let Some(data) = measure(entry.th32ProcessID, &images, &mut buf)
        {
            processes += 1;
            if let Some(value) = data {
                bytes = bytes.saturating_add(value);
                measured += 1;
            }
        }
        // SAFETY: same structure and snapshot as above.
        more = unsafe { Process32NextW(snap.0, &mut entry) };
    }
    Ok(json!({"light":light(root),"processes":processes,"measured":measured,"privateBytes":bytes}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn startup_presets_only() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path();
        assert!(flags(path).starts_with(&LIGHT.iter().map(|&s| s.to_owned()).collect::<Vec<_>>()));
        set_mode(path, &json!({"mode":"standard"})).unwrap();
        assert!(flags(path).is_empty());
        assert!(set_mode(path, &json!({"mode":"--extra-switch"})).is_err());
        assert!(flags(path).is_empty());
        set_mode(path, &json!({"mode":"light"})).unwrap();
        assert!(!flags(path).is_empty());
    }
    #[test]
    fn scheduler_respects_the_machine_and_standard_mode() {
        for cores in [1, 4, 7, 8, 12, 64] {
            assert!(launch_options(false, cores).is_empty());
            let args = launch_options(true, cores);
            for flag in ["--js-flags=", "--enable-features=", "--disable-features="] {
                assert_eq!(args.iter().filter(|s| s.starts_with(flag)).count(), 1);
            }
            assert_eq!(
                args.iter().any(|s| s.contains("sparkplug-max-threads=2")),
                cores >= 8
            );
            assert!(args.iter().all(|arg| !arg.contains("site-isolation")
                && !arg.contains("sandbox")
                && !arg.contains("discard")
                && !arg.contains("backgrounding")));
        }
    }
    #[test]
    fn reuses_compatible_renderers_without_disabling_isolation() {
        for (threads, limit) in [(1, 3), (7, 3), (8, 3), (12, 4), (15, 5), (64, 5)] {
            let args = launch_options(true, threads);
            assert!(args.iter().any(|a| a == "--process-per-site"));
            assert!(!args.iter().any(|a| a.contains("no-sandbox")
                || a.contains("disable-site-isolation")
                || a.contains("single-process")));
            let targets = args
                .iter()
                .filter_map(|s| s.strip_prefix("--renderer-process-limit="))
                .collect::<Vec<_>>();
            assert_eq!(targets, [limit.to_string()]);
        }
    }
    #[test]
    fn navigation_tuning_is_scoped_and_leaves_the_heap_elastic() {
        for n in [2, 8, 12, 14, 16] {
            let args = launch_options(true, n);
            let features = args
                .iter()
                .find_map(|s| s.strip_prefix("--enable-features="))
                .unwrap()
                .split(',')
                .collect::<Vec<_>>();
            assert!(features.contains(&"ProcessHtmlDataImmediately:main/true/first/true"));
            assert!(features.contains(&"StreamlineRendererInit"));
            assert!(features.contains(&"BackForwardCacheSize:cache_size/1"));
            let js = args.iter().find(|s| s.starts_with("--js-flags=")).unwrap();
            assert!(js.contains("--gc-memory-reducer-start-delay-ms=1200 "));
            assert!(js.contains("--memory-reducer-delay-ms=900"));
            assert!(!js.contains("memory-saver-mode") && !js.contains("space-size"));
        }
    }
    #[test]
    fn image_match_keeps_the_complete_path_and_ascii_case_rules() {
        let expected = image_path(Path::new(r"\\?\C:\Été\RustChrome.exe"));
        let matches = |path: &str| same_image(&path.encode_utf16().collect::<Vec<_>>(), &expected);
        assert!(matches(r"c:\Été\RUSTCHROME.EXE"));
        assert!(!matches(r"C:\été\RustChrome.exe"));
        assert!(!matches(r"D:\Été\RustChrome.exe"));
        assert!(!matches(r"C:\Été\RustChrome.exe.bak"));
        assert!(!matches(r"C:\Été\chrome.ex"));
        assert!(!same_image(&[0x0161], &[0x61]));
        assert!(!same_image(&[0xd800], &[0xd801]));
        let long = format!(r"C:\{}\RustChrome.exe", "été".repeat(100));
        assert_eq!(
            image_path(Path::new(&long)),
            long.encode_utf16().collect::<Vec<_>>()
        );
    }
    #[test]
    fn counter_accepts_only_matching_executable_path() {
        let exe = image_path(&std::env::current_exe().unwrap());
        let mut buf = vec![0u16; exe.len() + 1];
        let pid = std::process::id();
        assert!(measure(pid, &[], &mut buf).is_none());
        assert!(
            measure(pid, &[vec![0], exe], &mut buf)
                .flatten()
                .is_some_and(|n| n > 0)
        );
    }
}
