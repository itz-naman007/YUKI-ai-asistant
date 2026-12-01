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
}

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
            piper_voice: "en_US-lessac-medium".into(),
            speech_rate: 1.0,
            hands_free: false,
            vad_sensitivity: 0.5,
            speak_responses: true,
            avatar_mode: "3d".into(),
            quality: "high".into(),
            custom_avatar: "".into(),
            layout: "compact".into(),
            study_mode: "learning".into(),
            level: "intermediate".into(),
            save_history: true,
            typing_mode: "auto".into(),
        }
    }
}

impl Settings {
    pub fn load(conn: &rusqlite::Connection) -> Self {
        crate::db::get_setting(conn, "settings")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }
}
