//! Tracks which window the student was last using (event-driven, no polling), so typing goes to an
//! explicit, named target. Typing is refused whenever that exact window is not in the foreground.
use std::sync::atomic::{AtomicIsize, Ordering};
use std::time::Duration;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsWindow, SetForegroundWindow, EVENT_SYSTEM_FOREGROUND,
    WINEVENT_OUTOFCONTEXT,
};

static LAST: AtomicIsize = AtomicIsize::new(0);

fn pid_of(h: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

fn remember(h: HWND) {
    if !h.0.is_null() && pid_of(h) != std::process::id() && !title(h.0 as isize).is_empty() {
        LAST.store(h.0 as isize, Ordering::SeqCst);
    }
}

unsafe extern "system" fn on_foreground(_: HWINEVENTHOOK, _: u32, hwnd: HWND, _: i32, _: i32, _: u32, _: u32) {
    remember(hwnd);
}

/// Must be called on a thread with a message loop (Tauri's main thread).
pub fn install() {
    unsafe {
        remember(GetForegroundWindow());
        SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_foreground), 0, 0, WINEVENT_OUTOFCONTEXT);
    }
}

pub fn title(h: isize) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(HWND(h as *mut _), &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// The window the student used most recently before Yuki (handle, title).
pub fn last_target() -> Option<(isize, String)> {
    let h = LAST.load(Ordering::SeqCst);
    if h == 0 || !unsafe { IsWindow(Some(HWND(h as *mut _))) }.as_bool() {
        return None;
    }
    Some((h, title(h)))
}

pub fn is_foreground(h: isize) -> bool {
    unsafe { GetForegroundWindow() }.0 as isize == h
}

/// Brings the target to the front and confirms it actually got focus.
pub fn activate(h: isize) -> bool {
    for _ in 0..3 {
        unsafe {
            let _ = SetForegroundWindow(HWND(h as *mut _));
        }
        std::thread::sleep(Duration::from_millis(250));
        if is_foreground(h) {
            return true;
        }
    }
    false
}
