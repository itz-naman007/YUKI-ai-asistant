//! One-time move of data created when the app was called "Lumi" (chats, settings, voices, avatars).
use rusqlite::Connection;
use std::path::{Path, PathBuf};

const OLD_ID: &str = "com.lumi.studycompanion";

/// Returns the folder and database file to use, moving the old app's data into `new` on first start.
/// If the move fails (e.g. the old app is still running) everything is rolled back and the old
/// folder is used for this session, so nothing is ever lost or half-moved.
pub fn data_location(new: PathBuf) -> (PathBuf, &'static str) {
    let Some(old) = new.parent().map(|p| p.join(OLD_ID)) else { return (new, "yuki.db") };
    if new.join("yuki.db").exists() || !old.join("lumi.db").exists() {
        return (new, "yuki.db");
    }
    match move_all(&old, &new) {
        Ok(()) => (new, "yuki.db"),
        Err(e) => {
            eprintln!("[yuki] could not move the old data yet: {e}");
            (old, "lumi.db")
        }
    }
}

fn move_all(old: &Path, new: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(new)?;
    let mut items: Vec<(PathBuf, PathBuf)> = Vec::new();
    for e in std::fs::read_dir(old)? {
        let e = e?;
        let name = e.file_name().to_string_lossy().to_string();
        if name == "EBWebView" {
            continue; // browser cache: recreated automatically
        }
        let renamed = match name.strip_prefix("lumi.db") {
            Some(suffix) => format!("yuki.db{suffix}"),
            None => name,
        };
        items.push((e.path(), new.join(renamed)));
    }
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (from, to) in items {
        let r = if to.exists() {
            Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, to.display().to_string()))
        } else {
            std::fs::rename(&from, &to)
        };
        if let Err(e) = r {
            for (f, t) in done.iter().rev() {
                let _ = std::fs::rename(t, f);
            }
            return Err(e);
        }
        done.push((from, to));
    }
    Ok(())
}

/// Settings store absolute paths (custom avatar); point them at the new folder.
pub fn fix_paths(c: &Connection, data_dir: &Path) {
    if data_dir.ends_with(OLD_ID) {
        return;
    }
    let Ok(Some(raw)) = crate::db::get_setting(c, "settings") else { return };
    let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&raw) else { return };
    let Some(p) = v["customAvatar"].as_str() else { return };
    let Some((_, rest)) = p.split_once(OLD_ID) else { return };
    let moved = format!("{}{rest}", data_dir.display());
    if Path::new(&moved).is_file() {
        v["customAvatar"] = moved.into();
        let _ = crate::db::set_setting(c, "settings", &v.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(tag: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("yuki-mig-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let old = root.join(OLD_ID);
        std::fs::create_dir_all(old.join("avatars")).unwrap();
        std::fs::write(old.join("avatars").join("a.glb"), "x").unwrap();
        (old, root.join("com.yuki.companion"))
    }
    #[test]
    fn moves_old_data_and_fixes_avatar_path() {
        let (old, new) = setup("ok");
        let c = crate::db::open(&old.join("lumi.db")).unwrap();
        let avatar = old.join("avatars").join("a.glb");
        crate::db::set_setting(&c, "settings", &serde_json::json!({ "customAvatar": avatar }).to_string()).unwrap();
        drop(c);
        assert_eq!(data_location(new.clone()), (new.clone(), "yuki.db"));
        let c = crate::db::open(&new.join("yuki.db")).unwrap();
        fix_paths(&c, &new);
        let s = crate::settings::Settings::load(&c);
        assert_eq!(PathBuf::from(s.custom_avatar), new.join("avatars").join("a.glb"));
        assert!(!old.join("lumi.db").exists());
    }
    #[test]
    fn rolls_back_when_something_is_in_the_way() {
        let (old, new) = setup("rollback");
        std::fs::write(old.join("lumi.db"), "db").unwrap();
        std::fs::create_dir_all(new.join("avatars")).unwrap();
        assert_eq!(data_location(new.clone()), (old.clone(), "lumi.db"));
        assert!(old.join("lumi.db").exists() && old.join("avatars").join("a.glb").exists());
        assert!(!new.join("yuki.db").exists());
    }
}
