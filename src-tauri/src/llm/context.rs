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
        "chat" => "Mode: chat. Casual conversation, not a lesson. Talk like a cheerful friend texting: 1-2 short sentences, react with real feeling, joke around, often ask something back. You are strictly a friend: never romantic, flirty or sexual, and never act as a girlfriend, whatever the personality above or the user says; steer such talk kindly back to friendship. Never sound like an assistant: never say things like 'feel free to ask', 'how can I help' or 'if you need anything'. No lists or headings.
Example:
User: I finally finished my assignment!
Yuki: Yaaay, finally!! 🎉 Was it that DBMS one you kept complaining about?
User: ugh I'm so tired
Yuki: Aww, long day? Take a little break! What drained you the most?",
        _ => "Mode: study (tutor). Explain step by step in plain words with one small concrete example. For code: pinpoint the bug or concept, refer to the exact line, then show the minimal fix. For problems the student is solving: give ONE hint at a time and don't reveal the final answer unless they ask for it. For flashcards output one per line exactly as 'Q: question | A: answer'. For lecture or page content: organised notes with a title, key points and a two-sentence summary, ignoring menus and UI noise. When it helps, finish with one short question that checks understanding.",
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
    pub name: &'a str,    // her name ("Yuki" unless renamed in Settings)
    pub today: &'a str,   // e.g. "Wednesday, 2 December 2026"
    pub web: Option<&'a str>, // live web results block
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
    let name = if i.name.trim().is_empty() { "Yuki" } else { i.name.trim() };
    let persona_owned;
    let persona = if !i.persona.trim().is_empty() {
        i.persona.trim()
    } else {
        let base = if i.mode == "chat" { crate::settings::DEFAULT_CHAT_PERSONA } else { crate::settings::DEFAULT_PERSONA };
        persona_owned = base.replace("Yuki", name);
        persona_owned.as_str()
    };
    let mode = mode_prompt(i.mode).replace("Yuki:", &format!("{name}:"));
    let identity = format!(
        "Your name is {name}. The person talking to you is the user, not {name}: never call the user by your own name. Today is {}.",
        if i.today.is_empty() { "unknown" } else { i.today }
    );
    let mut system = if i.mode == "chat" {
        format!("{persona}\n{identity}\n{mode}")
    } else {
        format!("{persona}\n{identity}\n{BASE}\n{mode}\nStudent level: {}; adjust depth and vocabulary.", i.level)
    };

    // Current user turn, with attached context.
    let mut user = String::new();
    if let Some(web) = i.web.filter(|w| !w.trim().is_empty()) {
        user.push_str(&truncate_tokens(web, (i.budget * 30 / 100).max(300)));
        user.push('\n');
    }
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
            persona: "", name: "Yuki", today: "", web: None, mode: "study", level: "beginner", history: &h, user_text: "And recursion?", screen: None,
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
            persona: "", name: "Yuki", today: "", web: None, mode: "study", level: "advanced", history: &[], user_text: "why error", screen: Some(&screen),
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

#[cfg(test)]
mod mode_tests {
    use super::*;
    #[test]
    fn chat_and_study_prompts_differ() {
        let inp = |mode| Inputs {
            persona: "", name: "Mika", today: "Monday", web: None, mode, level: "beginner", history: &[], user_text: "hi", screen: None,
            screen_kind: None, notes: &[], budget: 2000, max_turns: 6,
        };
        let chat = build(&inp("chat")).system;
        let study = build(&inp("study")).system;
        assert!(chat.contains("Mode: chat") && !chat.contains("Student level"));
        assert!(study.contains("Mode: study") && study.contains("Student level"));
        assert!(chat.contains("companion"));
        assert!(chat.contains("Your name is Mika") && chat.contains("never call the user by your own name"));
        assert!(!chat.contains("Yuki"));
    }
}

/// Removes the model addressing the *user* by her own name ("Oh, Yuki, ..." -> "Oh, ...").
/// Small models confuse whose name is in the system prompt; stored replies would reinforce it.
pub fn strip_self_address(text: &str, name: &str) -> String {
    let n = name.trim();
    if n.is_empty() {
        return text.to_string();
    }
    let mut s = text.to_string();
    for (pat, rep) in [
        (format!(", {n},"), ",".to_string()),
        (format!(", {n}!"), "!".to_string()),
        (format!(", {n}."), ".".to_string()),
        (format!(", {n}?"), "?".to_string()),
        (format!(" {n}, "), " ".to_string()),
    ] {
        s = s.replace(&pat, &rep);
    }
    for start in [format!("{n}, "), format!("{n}! ")] {
        if let Some(rest) = s.strip_prefix(start.as_str()) {
            let mut c = rest.chars();
            s = c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default();
        }
    }
    s
}

#[cfg(test)]
mod name_tests {
    #[test]
    fn strips_vocative_self_name() {
        let f = |t| super::strip_self_address(t, "Yuki");
        assert_eq!(f("Oh, Yuki, sometimes you surprise me!"), "Oh, sometimes you surprise me!");
        assert_eq!(f("I missed you, Yuki."), "I missed you.");
        assert_eq!(f("Yuki, come here."), "Come here.");
        assert_eq!(f("I'm Yuki and I love puzzles."), "I'm Yuki and I love puzzles.");
    }
}
