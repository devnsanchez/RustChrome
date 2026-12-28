//! Chromium owns its windows. Never intercept their close checks. Only the
//! launcher remains after a clean exit, without a renderer or a browser port.
//! The extension's windows.onRemoved arrives after the window is gone.
//! The background permission would also opt the user into login startup
//! without keeping closed tabs alive, and light mode disables it.
//! https://developer.chrome.com/docs/extensions/reference/api/windows#event-onRemoved
//! https://developer.chrome.com/docs/extensions/reference/permissions-list#background
use std::{
    env, io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    process::Child,
    ptr::{null, null_mut},
};
use tray_icon::{
    Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem},
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0},
    System::Threading::{
        CreateEventW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, SetEvent, WaitForMultipleObjects,
        WaitForSingleObject,
    },
    UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, MWMO_INPUTAVAILABLE, MsgWaitForMultipleObjectsEx, PM_REMOVE,
        PeekMessageW, QS_ALLINPUT, TranslateMessage, WM_QUIT,
    },
};

const QUIT: &str = "quit";
const IDLE: &str = "idle";

// Named events are local to this Windows session and installation. They carry
// no paths, URLs or commands. Last handle closed also removes the event.
fn name(kind: &str) -> io::Result<Vec<u16>> {
    let id = crate::sillage_channel::channel(&env::current_exe()?);
    Ok(format!(r"Local\{id}.tray.{kind}")
        .encode_utf16()
        .chain([0])
        .collect())
}

fn claim(kind: &str) -> io::Result<Option<OwnedHandle>> {
    let name = name(kind)?;
    // SAFETY: NUL-terminated name, default security, non-inheritable auto-reset event.
    unsafe {
        let raw = CreateEventW(null(), 0, 0, name.as_ptr());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let existing = GetLastError() == ERROR_ALREADY_EXISTS;
        let event = OwnedHandle::from_raw_handle(raw);
        Ok((!existing).then_some(event))
    }
}

fn existing(kind: &str) -> Option<OwnedHandle> {
    let name = name(kind).ok()?;
    // SAFETY: valid NUL-terminated name. Each successful open owns one handle.
    unsafe {
        let raw = OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr());
        (!raw.is_null()).then(|| OwnedHandle::from_raw_handle(raw))
    }
}

fn signal(event: OwnedHandle) {
    // SAFETY: the live event was opened for EVENT_MODIFY_STATE.
    unsafe {
        SetEvent(event.as_raw_handle());
    }
}

pub fn pilot_quit() {
    if let Some(event) = existing(QUIT) {
        signal(event);
    }
}

pub fn idle() -> Option<OwnedHandle> {
    existing(IDLE)
}

pub fn handover(event: OwnedHandle) {
    signal(event);
}

pub fn regular(arg: Option<&str>) -> bool {
    !matches!(arg, Some("--guest" | "--private" | "--profiles"))
}

// An explicit, confirmed RustPilot exit must release the launcher for updates.
// If Chromium cancels that exit, do not consume the next manual close later.
fn quitting(child: &Child, quit: &OwnedHandle) -> bool {
    let handles = [quit.as_raw_handle(), child.as_raw_handle()];
    // SAFETY: both owned handles remain open for all waits. No child is stopped.
    unsafe {
        while WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) == WAIT_OBJECT_0 {
            if WaitForSingleObject(handles[1], 15_000) == WAIT_OBJECT_0 {
                return true;
            }
        }
    }
    false
}

#[derive(Debug, PartialEq)]
pub enum Action {
    Restore,
    Quit,
    HandedOver,
}

pub fn after_exit(root: &Path, mut child: Child) -> io::Result<Action> {
    // Only the first launcher waits for the browser. A URL sent to an already
    // running process must never create a second icon or launch an updater.
    let Some(quit) = claim(QUIT)? else {
        return Ok(Action::HandedOver);
    };
    let requested = quitting(&child, &quit);
    let success = child.wait()?.success();
    drop(quit);
    if !success {
        return Ok(Action::HandedOver);
    }
    if requested || !crate::windows_options::close_to_tray(root) {
        return Ok(Action::Quit);
    }
    let Some(reopened) = claim(IDLE)? else {
        return Ok(Action::HandedOver);
    };
    icon(reopened)
}

fn icon(reopened: OwnedHandle) -> io::Result<Action> {
    let restore = MenuItem::new("Rouvrir RustChrome", true, None);
    let quit = MenuItem::new("Quitter RustChrome", true, None);
    let menu = Menu::with_items(&[&restore, &quit]).map_err(io::Error::other)?;
    let tray = TrayIconBuilder::new()
        .with_icon(Icon::from_resource(1, None).map_err(io::Error::other)?)
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .build()
        .map_err(io::Error::other)?;
    // Confirm registration even if Explorer was unavailable during NIM_ADD.
    tray.set_tooltip(Some("RustChrome · Rouvrir le navigateur"))
        .map_err(io::Error::other)?;
    let handle = reopened.as_raw_handle();
    loop {
        let mut msg = MSG::default();
        // SAFETY: this thread dispatches only its own tray queue. Wait without a
        // timer until a message arrives or a normal launcher takes over.
        unsafe {
            match MsgWaitForMultipleObjectsEx(
                1,
                &handle,
                INFINITE,
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            ) {
                WAIT_OBJECT_0 => return Ok(Action::HandedOver),
                1 => {}
                _ => return Err(io::Error::last_os_error()),
            }
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                if msg.message == WM_QUIT {
                    return Ok(Action::Quit);
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        for event in MenuEvent::receiver().try_iter() {
            if event.id == *quit.id() {
                return Ok(Action::Quit);
            }
            if event.id == *restore.id() {
                return Ok(Action::Restore);
            }
        }
        for event in TrayIconEvent::receiver().try_iter() {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                return Ok(Action::Restore);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_private_guest_or_profile_picker_restore() {
        for arg in ["--private", "--guest", "--profiles"] {
            assert!(!regular(Some(arg)));
        }
        for arg in [None, Some("--new-window"), Some("https://example.test/")] {
            assert!(regular(arg));
        }
    }

    #[test]
    fn one_owner_per_installation_and_handover() {
        let key = uuid::Uuid::new_v4().to_string();
        let owner = claim(&key).unwrap().unwrap();
        assert!(claim(&key).unwrap().is_none());
        signal(existing(&key).unwrap());
        // SAFETY: local test event, nonblocking check.
        unsafe {
            assert_eq!(WaitForSingleObject(owner.as_raw_handle(), 0), WAIT_OBJECT_0);
        }
        drop(owner);
        assert!(existing(&key).is_none());
    }
}
