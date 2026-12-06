//! Study materials: import text/markdown/code/PDF files, chunk them, full-text search with SQLite FTS5 (BM25).
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;

const TEXT_EXT: &[&str] = &[
    "txt", "md", "markdown", "rst", "csv", "json", "py", "js", "ts", "tsx", "jsx", "java", "c", "h", "cpp", "hpp", "cs",
    "go", "rs", "rb", "php", "html", "css", "sql", "kt", "swift", "m", "r", "tex", "yaml", "yml", "toml", "ipynb",
];

pub fn read_file(path: &Path) -> Result<String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if ext == "pdf" {
        if std::fs::metadata(path)?.len() > 50 * 1024 * 1024 {
            return Err(anyhow!("PDF too large (>50 MB)"));
        }
        let bytes = std::fs::read(path)?;
        // pdf-extract can panic on malformed files
        return std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(&bytes))
            .map_err(|_| anyhow!("this PDF is damaged or uses an unsupported format"))?
            .map_err(|e| anyhow!("PDF read failed: {e}"));
    }
    if TEXT_EXT.contains(&ext.as_str()) {
        let meta = std::fs::metadata(path)?;
        if meta.len() > 20 * 1024 * 1024 {
            return Err(anyhow!("file too large (>20 MB)"));
        }
        return Ok(String::from_utf8_lossy(&std::fs::read(path)?).to_string());
    }
    Err(anyhow!("unsupported file type .{ext}"))
}

/// Paragraph-aware chunks of roughly `target` characters.
pub fn chunk(text: &str, target: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for para in text.split("\n\n") {
        let para = para.trim();
        if para.is_empty() {
            continue;
        }
        if cur.len() + para.len() > target && !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
        if para.len() > target * 2 {
            // hard-split very long paragraphs on line/sentence boundaries
            for piece in para.split_inclusive(['\n', '.']) {
                if cur.len() + piece.len() > target && !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                cur.push_str(piece);
            }
        } else {
            if !cur.is_empty() {
                cur.push_str("\n\n");
            }
            cur.push_str(para);
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

/// Slow part (file + PDF parsing); run it without holding the database lock.
pub fn load_chunks(path: &Path) -> Result<Vec<String>> {
    Ok(chunk(&read_file(path)?.replace("\r\n", "\n"), 900))
}

pub fn import(c: &mut Connection, path: &Path, chunks: &[String]) -> Result<(i64, usize)> {
    if chunks.is_empty() {
        return Err(anyhow!("no text found in file"));
    }
    let name = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let tx = c.transaction()?;
    // importing the same file again replaces it instead of duplicating every excerpt
    let full = path.display().to_string();
    tx.execute("DELETE FROM chunks WHERE material_id IN (SELECT id FROM materials WHERE path=?1)", [&full])?;
    tx.execute("DELETE FROM materials WHERE path=?1", [&full])?;
    tx.execute(
        "INSERT INTO materials(name,path,chunks,added_at) VALUES(?1,?2,?3,?4)",
        params![name, full, chunks.len() as i64, crate::db::now()],
    )?;
    let id = tx.last_insert_rowid();
    {
        let mut st = tx.prepare("INSERT INTO chunks(content, material_id) VALUES(?1, ?2)")?;
        for ch in chunks {
            st.execute(params![ch, id])?;
        }
    }
    tx.commit()?;
    Ok((id, chunks.len()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub id: i64,
    pub name: String,
    pub chunks: i64,
}
pub fn list(c: &Connection) -> Result<Vec<Material>> {
    let mut st = c.prepare("SELECT id,name,chunks FROM materials ORDER BY id DESC")?;
    let v = st
        .query_map([], |r| Ok(Material { id: r.get(0)?, name: r.get(1)?, chunks: r.get(2)? }))?
        .collect::<Result<_, _>>()?;
    Ok(v)
}
pub fn remove(c: &Connection, id: i64) -> Result<()> {
    c.execute("DELETE FROM chunks WHERE material_id=?1", [id])?;
    c.execute("DELETE FROM materials WHERE id=?1", [id])?;
    Ok(())
}

const STOP: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "all", "can", "her", "was", "one", "our", "out", "has", "have", "what",
    "when", "where", "which", "who", "why", "how", "this", "that", "with", "from", "they", "will", "would", "there", "their",
    "about", "explain", "tell", "does", "mean", "please", "notes", "my", "search", "find",
];

pub fn fts_query(q: &str) -> Option<String> {
    let terms: Vec<String> = q
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !STOP.contains(w))
        .take(12)
        .map(|w| format!("\"{w}\""))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" OR "))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub material: String,
    pub content: String,
    pub score: f64,
}
pub fn search(c: &Connection, q: &str, limit: i64) -> Result<Vec<Hit>> {
    let Some(fq) = fts_query(q) else { return Ok(vec![]) };
    let mut st = c.prepare(
        "SELECT m.name, x.content, x.s FROM
           (SELECT content, material_id, bm25(chunks) AS s FROM chunks WHERE chunks MATCH ?1 ORDER BY s LIMIT ?2) x
         JOIN materials m ON m.id = x.material_id ORDER BY x.s",
    )?;
    let v = st
        .query_map(params![fq, limit], |r| Ok(Hit { material: r.get(0)?, content: r.get(1)?, score: -r.get::<_, f64>(2)? }))?
        .collect::<Result<_, _>>()?;
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import_and_search() {
        let dir = std::env::temp_dir().join(format!("yuki-mat-{}", crate::db::now()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut c = crate::db::open(&dir.join("t.db")).unwrap();
        let f = dir.join("bio.md");
        std::fs::write(&f, "# Cells\n\nMitochondria are the powerhouse of the cell.\n\nRibosomes build proteins.").unwrap();
        let chunks = load_chunks(&f).unwrap();
        import(&mut c, &f, &chunks).unwrap();
        let (_, n) = import(&mut c, &f, &chunks).unwrap();
        assert_eq!(list(&c).unwrap().len(), 1, "re-import must not duplicate");
        assert!(n >= 1);
        let hits = search(&c, "what do mitochondria do?", 3).unwrap();
        assert!(!hits.is_empty());
        assert!(hits[0].content.contains("powerhouse"));
        assert!(search(&c, "the and", 3).unwrap().is_empty());
    }
    #[test]
    fn chunking() {
        let t = "a".repeat(500) + "\n\n" + &"b".repeat(500) + "\n\n" + &"c".repeat(100);
        let c = chunk(&t, 900);
        assert_eq!(c.len(), 2);
    }
}

#[cfg(test)]
mod file_tests {
    #[test]
    fn broken_pdf_is_an_error_not_a_crash_and_crlf_paragraphs_split() {
        let dir = std::env::temp_dir();
        let pdf = dir.join(format!("yuki-bad-{}.pdf", std::process::id()));
        std::fs::write(&pdf, b"%PDF-1.4 garbage").unwrap();
        assert!(super::load_chunks(&pdf).is_err());
        let txt = dir.join(format!("yuki-crlf-{}.txt", std::process::id()));
        std::fs::write(&txt, "a".repeat(600) + "\r\n\r\n" + &"b".repeat(600)).unwrap();
        assert_eq!(super::load_chunks(&txt).unwrap().len(), 2);
        let _ = (std::fs::remove_file(pdf), std::fs::remove_file(txt));
    }
}
