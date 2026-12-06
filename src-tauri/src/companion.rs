//! Desktop-companion window behaviour:
//! * smart click-through: only the character and visible panels take the mouse; the transparent rest
//!   of the window passes clicks to whatever is behind it,
//! * hover detection for the floating controls (works even while the window ignores the mouse),
//! * remembering the window position.
//!
//! One small thread checks the cursor ~16×/s while the window is visible, using direct Win32 calls
//! (microseconds, no round-trips to the UI thread). When hidden/minimised it only wakes 2×/s.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect, IsIconic, IsWindowVisible};

pub struct Companion {
    pub click_through: AtomicBool,
    regions: Mutex<Vec<[f64; 4]>>, // x, y, w, h in CSS px relative to the window
}

impl Companion {
    pub fn new(click_through: bool) -> Self {
        Self { click_through: AtomicBool::new(click_through), regions: Mutex::new(Vec::new()) }
    }
    pub fn set_regions(&self, r: Vec<[f64; 4]>) {
        *self.regions.lock().unwrap() = r;
    }
    fn inside(&self, x: f64, y: f64) -> bool {
        self.regions.lock().unwrap().iter().any(|[rx, ry, rw, rh]| x >= *rx && y >= *ry && x <= rx + rw && y <= ry + rh)
    }
}

pub fn start(app: AppHandle, hwnd: isize) {
    std::thread::Builder::new()
        .name("yuki-companion".into())
        .spawn(move || run(app, hwnd))
        .ok();
}

fn run(app: AppHandle, hwnd: isize) {
    let h = HWND(hwnd as *mut _);
    let mut ignoring = false;
    let mut hovering = false;
    let mut last_pos: Option<(i32, i32)> = None;
    let mut pos_changed_at: Option<Instant> = None;
    let mut last_cursor = (0.0f64, 0.0f64);
    let mut last_cursor_emit = Instant::now();
    loop {
        let visible = unsafe { IsWindowVisible(h).as_bool() && !IsIconic(h).as_bool() };
        if !visible {
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        let Some(comp) = app.try_state::<Companion>() else {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        };
        let mut cur = POINT::default();
        let mut rect = RECT::default();
        let ok = unsafe { GetCursorPos(&mut cur).is_ok() && GetWindowRect(h, &mut rect).is_ok() };
        if ok {
            let scale = (unsafe { GetDpiForWindow(h) }.max(96)) as f64 / 96.0;
            let lx = (cur.x - rect.left) as f64 / scale;
            let ly = (cur.y - rect.top) as f64 / scale;
            // where the mouse is, relative to her window centre (CSS px), so her eyes/head can follow it
            let cx = lx - (rect.right - rect.left) as f64 / scale / 2.0;
            let cy = ly - (rect.bottom - rect.top) as f64 / scale / 3.0; // roughly her face height
            if (cx - last_cursor.0).abs() + (cy - last_cursor.1).abs() > 12.0 && last_cursor_emit.elapsed() > Duration::from_millis(100) {
                last_cursor = (cx, cy);
                last_cursor_emit = Instant::now();
                let _ = app.emit("cursor", (cx.round(), cy.round()));
            }
            let inside = comp.inside(lx, ly);
            if inside != hovering {
                hovering = inside;
                let _ = app.emit("companion-hover", inside);
            }
            let want_ignore = comp.click_through.load(Ordering::Relaxed) && !inside;
            if want_ignore != ignoring {
                ignoring = want_ignore;
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_ignore_cursor_events(want_ignore);
                }
            }

            // persist the position once it has been still for 600 ms
            let p = (rect.left, rect.top);
            if last_pos != Some(p) {
                if last_pos.is_some() {
                    pos_changed_at = Some(Instant::now());
                }
                last_pos = Some(p);
            } else if pos_changed_at.map(|t| t.elapsed() > Duration::from_millis(600)).unwrap_or(false) {
                pos_changed_at = None;
                if let Some(st) = app.try_state::<crate::AppState>() {
                    let _ = crate::db::set_setting(&st.db.lock().unwrap(), "window_pos", &format!("{},{}", p.0, p.1));
                }
            }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

/// Puts the window back where the student left it, if that spot is still on a connected monitor.
pub fn restore_position(win: &WebviewWindow, saved: Option<String>) {
    let Some((x, y)) = saved.and_then(|s| {
        let (a, b) = s.split_once(',')?;
        Some((a.trim().parse::<i32>().ok()?, b.trim().parse::<i32>().ok()?))
    }) else {
        return;
    };
    let on_screen = win.available_monitors().unwrap_or_default().iter().any(|m| {
        let (mp, ms) = (m.position(), m.size());
        x + 80 > mp.x && y + 40 > mp.y && x < mp.x + ms.width as i32 - 80 && y < mp.y + ms.height as i32 - 40
    });
    if on_screen {
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}
