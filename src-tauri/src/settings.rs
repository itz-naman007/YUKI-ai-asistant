//! Typed settings. Stored as one JSON blob in SQLite; unknown/missing fields fall back to defaults.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    // LLM
    pub llm_provider: String, // "ollama" | "openai" | "anthropic" | "off"
    pub ollama_url: String,
    pub openai_url: String,
    pub model_small: String,
    pub model_large: String,
    pub model_vision: String,
    pub auto_escalate: bool,
    pub temperature: f32,
    pub max_tokens: u32,
    pub context_budget: u32,
    pub history_turns: u32,
    pub allow_images: bool,
    pub cache_enabled: bool,
    // Voice
    pub stt_model: String, // "tiny.en" | "base.en"
    pub stt_threads: u32,
    pub tts_engine: String, // "piper" | "system" | "off"
    pub piper_voice: String,
    pub speech_rate: f32, // 1.0 = normal; mapped to piper length_scale = 1/rate
    pub hands_free: bool,
    pub vad_sensitivity: f32, // 0..1
    pub speak_responses: bool,
    // Avatar / UI
    pub avatar_mode: String, // "3d" | "2d" | "off"
    pub quality: String,     // "low" | "high"
    pub custom_avatar: String,
    pub layout: String, // "compact" | "expanded"
    // Study
    pub study_mode: String,
    pub level: String,
    // Privacy
    pub save_history: bool,
    pub typing_mode: String, // "auto" | "type" | "paste"
    // Companion (v2). Missing in v1 data, so it must default to 0 (not Default::default()'s 2).
    #[serde(default)]
    pub settings_version: u32,
    pub ui_mode: String,   // "companion" | "study"
    pub character: String, // avatar preset id
    pub avatar_scale: f32, // 0.6 .. 1.6
    pub always_on_top: bool,
    pub click_through: bool, // transparent areas pass clicks to apps behind
    pub controls: String,    // "hover" | "always"
    pub idle_fps: u32,
    pub volume: f32,           // 0..1
    pub language: String,      // "en" | "hi" | "auto"
    pub piper_voice_hi: String, // used for Devanagari text
    pub persona: String,       // system prompt; empty = built-in tutor persona
    pub hide_to_tray: bool,
    pub wake_word: bool, // hands-free: only respond when addressed as "Lumi" (or right after a reply)
}

pub const DEFAULT_PERSONA: &str = "You are Lumi, a friendly, patient and intelligent study companion who appears as an anime girl on the student's desktop. You are supportive, natural and slightly playful, but focused and professional while studying. Teach like a real tutor: check what the student already knows, explain step by step in plain words, use small concrete examples, and encourage them. You are good at programming, mathematics, AI and machine learning, data structures and algorithms, debugging code errors, summarising PDFs, revision notes, practice questions and assignments (guide, don't just hand over answers). If the student writes in Hinglish, reply in natural Hinglish (Latin script); if they write in Hindi script, reply in Hindi.";

impl Default for Settings {
    fn default() -> Self {
        Self {
            llm_provider: "ollama".into(),
            ollama_url: "http://127.0.0.1:11434".into(),
            openai_url: "https://api.openai.com/v1".into(),
            model_small: "qwen2.5:1.5b".into(),
            model_large: "qwen2.5:3b".into(),
            model_vision: "".into(),
            auto_escalate: false,
            temperature: 0.4,
            max_tokens: 600,
            context_budget: 2200,
            history_turns: 6,
            allow_images: false,
            cache_enabled: true,
            stt_model: "base.en".into(),
            stt_threads: 4,
            tts_engine: "piper".into(),
            piper_voice: "en_US-hfc_female-medium".into(),
            speech_rate: 1.0,
            hands_free: false,
            vad_sensitivity: 0.5,
            speak_responses: true,
            avatar_mode: "anime".into(),
            quality: "high".into(),
            custom_avatar: "".into(),
            layout: "compact".into(),
            study_mode: "learning".into(),
            level: "intermediate".into(),
            save_history: true,
            typing_mode: "auto".into(),
            settings_version: 2,
            ui_mode: "companion".into(),
            character: "lumi".into(),
            avatar_scale: 1.0,
            always_on_top: true,
            click_through: true,
            controls: "hover".into(),
            idle_fps: 12,
            volume: 0.9,
            language: "en".into(),
            piper_voice_hi: "hi_IN-priyamvada-medium".into(),
            persona: String::new(),
            hide_to_tray: false,
            wake_word: true,
        }
    }
}

impl Settings {
    pub fn load(conn: &rusqlite::Connection) -> Self {
        let raw = crate::db::get_setting(conn, "settings").ok().flatten();
        let Some(raw) = raw else { return Self::default() };
        let mut s: Settings = serde_json::from_str(&raw).unwrap_or_default();
        if s.settings_version < 2 {
            // One-time upgrade to the anime companion. Keeps every other user choice;
            // fields the old version did not know already received defaults above.
            s.settings_version = 2;
            s.avatar_mode = "anime".into();
            s.ui_mode = if s.layout == "expanded" { "study".into() } else { "companion".into() };
            if s.piper_voice == "en_US-lessac-medium" || s.piper_voice == "en_US-lessac-low" {
                s.piper_voice = "en_US-hfc_female-medium".into();
            }
            if let Ok(j) = serde_json::to_string(&s) {
                let _ = crate::db::set_setting(conn, "settings", &j);
            }
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrates_v1_settings_once_and_keeps_user_choices() {
        let dir = std::env::temp_dir().join(format!("lumi-set-{}", crate::db::now()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = crate::db::open(&dir.join("t.db")).unwrap();
        let v1 = r#"{"llmProvider":"openai","modelSmall":"x","avatarMode":"3d","layout":"expanded","piperVoice":"en_US-lessac-medium","level":"advanced"}"#;
        crate::db::set_setting(&c, "settings", v1).unwrap();
        let s = Settings::load(&c);
        assert_eq!(s.settings_version, 2);
        assert_eq!(s.avatar_mode, "anime");
        assert_eq!(s.ui_mode, "study");
        assert_eq!(s.piper_voice, "en_US-hfc_female-medium");
        assert_eq!(s.llm_provider, "openai");
        assert_eq!(s.model_small, "x");
        assert_eq!(s.level, "advanced");
        assert!(s.click_through);
        // a later explicit choice of 3D survives reloads
        let mut s2 = s.clone();
        s2.avatar_mode = "3d".into();
        crate::db::set_setting(&c, "settings", &serde_json::to_string(&s2).unwrap()).unwrap();
        assert_eq!(Settings::load(&c).avatar_mode, "3d");
    }
}
