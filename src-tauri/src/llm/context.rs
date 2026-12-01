//! Prompt assembly under a token budget: mode prompt + extractive summary of older turns +
//! recent turns + pruned screen context + retrieved notes. No LLM calls are used for summarising.
use super::ChatMsg;
use crate::db::Message;

pub fn estimate_tokens(s: &str) -> usize {
    // ~4 chars/token for English, slightly denser for code; conservative and allocation-free.
    (s.chars().count() + 3) / 4
}

pub fn truncate_tokens(s: &str, max_tokens: usize) -> String {
    let max_chars = max_tokens * 4;
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    if let Some(p) = out.rfind('\n') {
        if p > max_chars / 2 {
            out.truncate(p);
        }
    }
    out.push_str("\n…[truncated]");
    out
}

const BASE: &str = "Be clear and concise: short paragraphs, small concrete examples, no filler. Use Markdown and fenced code blocks for code. Replies may be read aloud, so start with a direct one- or two-sentence answer before details. If you are unsure, say so instead of guessing.";

pub fn mode_prompt(mode: &str) -> &'static str {
    match mode {
        "coding" => "Mode: coding mentor. Pinpoint the bug or concept, refer to the exact line, explain why in plain words, then show the minimal corrected code.",
        "revision" => "Mode: revision. Produce compact bullet summaries and key terms. When asked for flashcards output one per line exactly as 'Q: question | A: answer'. When asked for practice questions, number them and put answers at the end.",
        "problem" => "Mode: problem-solving coach. Break the problem into steps. Give ONE hint at a time and do not reveal the final answer unless the student explicitly asks for the answer or full solution.",
        "lecture" => "Mode: lecture notes. Turn content into organised notes: a title, key points as bullets, definitions, then a two-sentence summary. Ignore menus and other UI noise in screen text.",
        _ => "Mode: learning. Explain step by step, define difficult terms simply, give one concrete example, and finish with one short question that checks understanding.",
    }
}

/// Extractive summary of turns that no longer fit: just the topics the student asked about.
pub fn summarize_older(older: &[Message], max_chars: usize) -> String {
    let mut topics: Vec<String> = Vec::new();
    for m in older.iter().filter(|m| m.role == "user") {
        let first: String = m.content.split(['\n', '?', '.']).next().unwrap_or("").trim().chars().take(90).collect();
        if first.len() > 3 && !topics.contains(&first) {
            topics.push(first);
        }
    }
    let mut s = String::new();
    for t in topics.iter().rev() {
        if s.len() + t.len() + 2 > max_chars {
            break;
        }
        if !s.is_empty() {
            s.insert_str(0, "; ");
        }
        s.insert_str(0, t);
    }
    s
}

pub struct Built {
    pub system: String,
    pub messages: Vec<ChatMsg>,
    pub prompt_tokens_est: usize,
}

pub struct Inputs<'a> {
    pub persona: &'a str, // empty = built-in tutor persona
    pub mode: &'a str,
    pub level: &'a str,
    pub history: &'a [Message], // previous messages, oldest first (excludes the current user text)
    pub user_text: &'a str,
    pub screen: Option<&'a str>,
    pub screen_kind: Option<&'a str>,
    pub notes: &'a [String],
    pub budget: usize,
    pub max_turns: usize,
}

pub fn build(i: &Inputs) -> Built {
    let persona = if i.persona.trim().is_empty() { crate::settings::DEFAULT_PERSONA } else { i.persona.trim() };
    let mut system = format!("{persona}\n{BASE}\n{}\nStudent level: {}; adjust depth and vocabulary.", mode_prompt(i.mode), i.level);

    // Current user turn, with attached context.
    let mut user = String::new();
    if let Some(screen) = i.screen.filter(|s| !s.trim().is_empty()) {
        let cap = (i.budget * 45 / 100).max(200);
        user.push_str(&format!(
            "[Text from my screen via OCR ({}), may contain recognition errors]\n```\n{}\n```\n\n",
            i.screen_kind.unwrap_or("text"),
            truncate_tokens(screen, cap)
        ));
    }
    if !i.notes.is_empty() {
        let cap = i.budget * 25 / 100;
        let mut used = 0;
        user.push_str("[Relevant excerpts from my study notes]\n");
        for n in i.notes {
            let t = estimate_tokens(n);
            if used + t > cap {
                break;
            }
            used += t;
            user.push_str("- ");
            user.push_str(n.trim());
            user.push('\n');
        }
        user.push('\n');
    }
    user.push_str(i.user_text);

    let fixed = estimate_tokens(&system) + estimate_tokens(&user) + 40;
    let mut remaining = i.budget.saturating_sub(fixed);

    // Recent turns, newest first, while they fit.
    let recent_start = i.history.len().saturating_sub(i.max_turns * 2);
    let mut kept: Vec<ChatMsg> = Vec::new();
    let mut cut = i.history.len();
    for (idx, m) in i.history.iter().enumerate().skip(recent_start).rev() {
        if m.role != "user" && m.role != "assistant" {
            continue;
        }
        // Long old answers are clipped rather than dropped entirely.
        let content = if m.role == "assistant" { truncate_tokens(&m.content, 220) } else { truncate_tokens(&m.content, 160) };
        let t = estimate_tokens(&content) + 4;
        if t > remaining {
            break;
        }
        remaining -= t;
        cut = idx;
        kept.push(ChatMsg { role: m.role.clone(), content });
    }
    kept.reverse();
    // Messages must start with a user turn for some providers.
    while kept.first().map(|m| m.role != "user").unwrap_or(false) {
        kept.remove(0);
    }
    let older = &i.history[..cut.min(i.history.len())];
    if !older.is_empty() {
        let s = summarize_older(older, 500);
        if !s.is_empty() {
            system.push_str(&format!("\nEarlier in this session the student asked about: {s}."));
        }
    }
    kept.push(ChatMsg { role: "user".into(), content: user });
    let prompt_tokens_est = estimate_tokens(&system) + kept.iter().map(|m| estimate_tokens(&m.content) + 4).sum::<usize>();
    Built { system, messages: kept, prompt_tokens_est }
}

/// Stable 64-bit FNV-1a hash for cache keys.
pub fn fnv(parts: &[&str]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for p in parts {
        for b in p.as_bytes().iter().chain(std::iter::once(&0x1f)) {
            h ^= *b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    format!("{h:016x}")
}

/// Questions that refer back to earlier turns can't be answered from cache.
pub fn is_standalone(q: &str, has_screen: bool) -> bool {
    let q = q.to_lowercase();
    let words: Vec<&str> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    if words.len() < 3 {
        return false;
    }
    let deictic = ["it", "this", "that", "these", "those", "above", "previous", "more", "again", "continue", "next", "another", "same"];
    has_screen || !words.iter().any(|w| deictic.contains(w))
}

pub fn normalize(q: &str) -> String {
    q.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn m(role: &str, c: &str) -> Message {
        Message { id: 0, session_id: 1, role: role.into(), content: c.into(), mode: String::new(), source: String::new(), created_at: 0 }
    }
    #[test]
    fn prunes_to_budget_and_summarises() {
        let mut h = Vec::new();
        for i in 0..30 {
            h.push(m("user", &format!("What is topic number {i}? {}", "x".repeat(200))));
            h.push(m("assistant", &"answer ".repeat(150)));
        }
        let b = build(&Inputs {
            persona: "", mode: "learning", level: "beginner", history: &h, user_text: "And recursion?", screen: None,
            screen_kind: None, notes: &[], budget: 1200, max_turns: 6,
        });
        assert!(b.prompt_tokens_est <= 1300, "{}", b.prompt_tokens_est);
        assert!(b.system.contains("Earlier in this session"));
        assert_eq!(b.messages.last().unwrap().content, "And recursion?");
        assert_eq!(b.messages.first().unwrap().role, "user");
    }
    #[test]
    fn screen_context_is_capped() {
        let screen = "line of code;\n".repeat(2000);
        let b = build(&Inputs {
            persona: "", mode: "coding", level: "advanced", history: &[], user_text: "why error", screen: Some(&screen),
            screen_kind: Some("code"), notes: &[], budget: 2000, max_turns: 6,
        });
        assert!(estimate_tokens(&b.messages[0].content) < 1000);
    }
    #[test]
    fn standalone_detection() {
        assert!(is_standalone("What is a binary search tree", false));
        assert!(!is_standalone("explain it again", false));
        assert!(is_standalone("explain this error", true));
        assert_eq!(fnv(&["a", "b"]), fnv(&["a", "b"]));
        assert_ne!(fnv(&["ab", ""]), fnv(&["a", "b"]));
    }
}
