//! Controlled desktop interaction: type, paste, scroll, copy. Nothing here clicks, deletes or submits.
//! Every long-running action checks the shared abort flag (set by the emergency-stop hotkey).
use anyhow::{anyhow, Result};
use enigo::{Axis, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

fn enigo() -> Result<Enigo> {
    Enigo::new(&Settings::default()).map_err(|e| anyhow!("input backend: {e}"))
}

/// Stops on emergency-stop, and whenever the target window is no longer the focused one.
fn check(abort: &AtomicBool, target: isize) -> Result<()> {
    if abort.load(Ordering::SeqCst) {
        return Err(anyhow!("stopped"));
    }
    if !crate::focus::is_foreground(target) {
        return Err(anyhow!("focus moved away from the target window, so I stopped typing"));
    }
    Ok(())
}

/// Types text character-by-character in small chunks. Returns characters typed.
pub fn type_text(text: &str, abort: &AtomicBool, target: isize) -> Result<usize> {
    let mut e = enigo()?;
    let mut typed = 0usize;
    for (i, line) in text.replace("\r\n", "\n").split('\n').enumerate() {
        check(abort, target)?;
        if i > 0 {
            e.key(Key::Return, Direction::Click).map_err(|e| anyhow!("{e}"))?;
            typed += 1;
        }
        let chars: Vec<char> = line.chars().collect();
        for chunk in chars.chunks(16) {
            check(abort, target)?;
            let s: String = chunk.iter().collect();
            e.text(&s).map_err(|e| anyhow!("{e}"))?;
            typed += chunk.len();
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    Ok(typed)
}

/// Puts text on the clipboard and sends Ctrl+V (keeps code indentation intact in auto-indenting editors).
pub fn paste_text(text: &str, abort: &AtomicBool, target: isize) -> Result<usize> {
    check(abort, target)?;
    copy(text)?;
    std::thread::sleep(Duration::from_millis(80));
    check(abort, target)?;
    let mut e = enigo()?;
    e.key(Key::Control, Direction::Press).map_err(|e| anyhow!("{e}"))?;
    let r = e.key(Key::Unicode('v'), Direction::Click);
    e.key(Key::Control, Direction::Release).map_err(|e| anyhow!("{e}"))?;
    r.map_err(|e| anyhow!("{e}"))?;
    Ok(text.chars().count())
}

pub fn scroll(amount: i32) -> Result<()> {
    let mut e = enigo()?;
    e.scroll(amount, Axis::Vertical).map_err(|e| anyhow!("{e}"))
}

pub fn copy(text: &str) -> Result<()> {
    let mut cb = arboard::Clipboard::new()?;
    cb.set_text(text.to_string())?;
    Ok(())
}

pub fn read_clipboard() -> Result<String> {
    let mut cb = arboard::Clipboard::new()?;
    Ok(cb.get_text().unwrap_or_default())
}
