//! SQLite storage: history, settings, LLM cache, usage, flashcards, study materials (FTS5).
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        r#"
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
        CREATE TABLE IF NOT EXISTS llm_cache (
            key TEXT PRIMARY KEY, response TEXT NOT NULL, model TEXT NOT NULL,
            created_at INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS usage (
            day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
            requests INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (day, provider, model)
        );
        CREATE TABLE IF NOT EXISTS cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT, front TEXT NOT NULL, back TEXT NOT NULL,
            deck TEXT NOT NULL DEFAULT 'General', box INTEGER NOT NULL DEFAULT 1,
            due INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS materials (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, path TEXT NOT NULL,
            chunks INTEGER NOT NULL, added_at INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(content, material_id UNINDEXED, tokenize='porter unicode61');
        "#,
    )?;
    Ok(conn)
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn today() -> String {
    // UTC day is fine for usage buckets.
    let days = now() / 86_400;
    // civil-from-days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

// ---------- settings ----------
pub fn get_setting(c: &Connection, key: &str) -> Result<Option<String>> {
    Ok(c.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0)).optional()?)
}
pub fn set_setting(c: &Connection, key: &str, value: &str) -> Result<()> {
    c.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}

// ---------- messages ----------
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: i64,
    pub session_id: i64,
    pub role: String,
    pub content: String,
    pub mode: String,
    pub source: String,
    pub created_at: i64,
}

pub fn add_message(c: &Connection, session: i64, role: &str, content: &str, mode: &str, source: &str) -> Result<i64> {
    c.execute(
        "INSERT INTO messages(session_id,role,content,mode,source,created_at) VALUES(?1,?2,?3,?4,?5,?6)",
        params![session, role, content, mode, source, now()],
    )?;
    Ok(c.last_insert_rowid())
}

pub fn messages(c: &Connection, session: i64, limit: i64) -> Result<Vec<Message>> {
    let mut st = c.prepare(
        "SELECT id,session_id,role,content,mode,source,created_at FROM messages WHERE session_id=?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let mut v: Vec<Message> = st
        .query_map(params![session, limit], |r| {
            Ok(Message {
                id: r.get(0)?,
                session_id: r.get(1)?,
                role: r.get(2)?,
                content: r.get(3)?,
                mode: r.get(4)?,
                source: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    v.reverse();
    Ok(v)
}

pub fn latest_session(c: &Connection) -> Result<i64> {
    Ok(c.query_row("SELECT COALESCE(MAX(session_id),1) FROM messages", [], |r| r.get(0))?)
}

pub fn clear_session(c: &Connection, session: i64) -> Result<()> {
    c.execute("DELETE FROM messages WHERE session_id=?1", [session])?;
    Ok(())
}

pub fn delete_all_history(c: &Connection) -> Result<()> {
    c.execute_batch("DELETE FROM messages; DELETE FROM llm_cache; VACUUM;")?;
    Ok(())
}

// ---------- cache ----------
pub fn cache_get(c: &Connection, key: &str) -> Result<Option<String>> {
    let r: Option<String> = c
        .query_row("SELECT response FROM llm_cache WHERE key=?1", [key], |r| r.get(0))
        .optional()?;
    if r.is_some() {
        c.execute("UPDATE llm_cache SET hits=hits+1 WHERE key=?1", [key])?;
    }
    Ok(r)
}
pub fn cache_put(c: &Connection, key: &str, response: &str, model: &str) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO llm_cache(key,response,model,created_at,hits) VALUES(?1,?2,?3,?4,0)",
        params![key, response, model, now()],
    )?;
    // keep the cache small
    c.execute(
        "DELETE FROM llm_cache WHERE key NOT IN (SELECT key FROM llm_cache ORDER BY created_at DESC LIMIT 500)",
        [],
    )?;
    Ok(())
}
pub fn cache_clear(c: &Connection) -> Result<()> {
    c.execute("DELETE FROM llm_cache", [])?;
    Ok(())
}

// ---------- usage ----------
pub fn usage_add(c: &Connection, provider: &str, model: &str, prompt: i64, completion: i64) -> Result<()> {
    c.execute(
        "INSERT INTO usage(day,provider,model,requests,prompt_tokens,completion_tokens) VALUES(?1,?2,?3,1,?4,?5)
         ON CONFLICT(day,provider,model) DO UPDATE SET requests=requests+1,
           prompt_tokens=prompt_tokens+excluded.prompt_tokens, completion_tokens=completion_tokens+excluded.completion_tokens",
        params![today(), provider, model, prompt, completion],
    )?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRow {
    pub day: String,
    pub provider: String,
    pub model: String,
    pub requests: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
}
pub fn usage_rows(c: &Connection) -> Result<Vec<UsageRow>> {
    let mut st = c.prepare(
        "SELECT day,provider,model,requests,prompt_tokens,completion_tokens FROM usage ORDER BY day DESC, provider LIMIT 200",
    )?;
    let v = st
        .query_map([], |r| {
            Ok(UsageRow {
                day: r.get(0)?,
                provider: r.get(1)?,
                model: r.get(2)?,
                requests: r.get(3)?,
                prompt_tokens: r.get(4)?,
                completion_tokens: r.get(5)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(v)
}

// ---------- flashcards (Leitner) ----------
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: i64,
    pub front: String,
    pub back: String,
    pub deck: String,
    pub r#box: i64,
    pub due: i64,
}
const BOX_DAYS: [i64; 6] = [0, 0, 1, 3, 7, 14];

pub fn cards_add(c: &Connection, deck: &str, cards: &[(String, String)]) -> Result<usize> {
    let t = now();
    let mut n = 0;
    for (f, b) in cards {
        if f.trim().is_empty() || b.trim().is_empty() {
            continue;
        }
        c.execute(
            "INSERT INTO cards(front,back,deck,box,due,created_at) VALUES(?1,?2,?3,1,?4,?4)",
            params![f.trim(), b.trim(), deck, t],
        )?;
        n += 1;
    }
    Ok(n)
}
fn map_card(r: &rusqlite::Row) -> rusqlite::Result<Card> {
    Ok(Card { id: r.get(0)?, front: r.get(1)?, back: r.get(2)?, deck: r.get(3)?, r#box: r.get(4)?, due: r.get(5)? })
}
pub fn cards_due(c: &Connection, limit: i64) -> Result<Vec<Card>> {
    let mut st = c.prepare("SELECT id,front,back,deck,box,due FROM cards WHERE due<=?1 ORDER BY box, due LIMIT ?2")?;
    let v = st.query_map(params![now(), limit], map_card)?.collect::<Result<_, _>>()?;
    Ok(v)
}
pub fn cards_all(c: &Connection) -> Result<Vec<Card>> {
    let mut st = c.prepare("SELECT id,front,back,deck,box,due FROM cards ORDER BY id DESC LIMIT 1000")?;
    let v = st.query_map([], map_card)?.collect::<Result<_, _>>()?;
    Ok(v)
}
pub fn card_review(c: &Connection, id: i64, correct: bool) -> Result<()> {
    let b: i64 = c.query_row("SELECT box FROM cards WHERE id=?1", [id], |r| r.get(0))?;
    let nb = if correct { (b + 1).min(5) } else { 1 };
    let due = now() + BOX_DAYS[nb as usize] * 86_400 + if correct { 0 } else { 60 };
    c.execute("UPDATE cards SET box=?1, due=?2 WHERE id=?3", params![nb, due, id])?;
    Ok(())
}
pub fn card_delete(c: &Connection, id: i64) -> Result<()> {
    c.execute("DELETE FROM cards WHERE id=?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn schema_and_roundtrip() {
        let dir = std::env::temp_dir().join(format!("yuki-test-{}", now()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = open(&dir.join("t.db")).unwrap();
        add_message(&c, 1, "user", "hi", "learning", "text").unwrap();
        assert_eq!(messages(&c, 1, 10).unwrap().len(), 1);
        cache_put(&c, "k", "v", "m").unwrap();
        assert_eq!(cache_get(&c, "k").unwrap().as_deref(), Some("v"));
        usage_add(&c, "ollama", "m", 10, 5).unwrap();
        usage_add(&c, "ollama", "m", 10, 5).unwrap();
        let u = usage_rows(&c).unwrap();
        assert_eq!(u[0].requests, 2);
        assert_eq!(u[0].prompt_tokens, 20);
        cards_add(&c, "d", &[("q".into(), "a".into())]).unwrap();
        let due = cards_due(&c, 10).unwrap();
        assert_eq!(due.len(), 1);
        card_review(&c, due[0].id, true).unwrap();
        assert_eq!(cards_due(&c, 10).unwrap().len(), 0);
        assert_eq!(today().len(), 10);
    }
}
