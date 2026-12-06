//! Speech-to-text: whisper.cpp CLI spawned per utterance (zero idle memory).
use anyhow::{anyhow, Result};
use std::path::Path;
use std::time::Instant;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct Transcript {
    pub text: String,
    pub ms: u128,
}

pub async fn transcribe(data: &Path, model: &str, threads: u32, lang: &str, wav: &[u8]) -> Result<Transcript> {
    let cli = crate::engines::whisper_cli(data);
    let model_path = crate::engines::whisper_model(data, model);
    if !cli.is_file() {
        return Err(anyhow!("Speech engine not installed (Settings → Voice → Install)"));
    }
    if !model_path.is_file() {
        return Err(anyhow!("Whisper model '{model}' not downloaded (Settings → Voice)"));
    }
    if wav.len() < 44 + 16000 / 2 {
        return Ok(Transcript { text: String::new(), ms: 0 }); // < ~0.25 s of audio
    }
    // unique per call: two utterances can be transcribed at the same time
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("yuki-stt-{}-{n}.wav", std::process::id()));
    tokio::fs::write(&tmp, wav).await?;
    let t0 = Instant::now();
    let out = tokio::process::Command::new(&cli)
        .arg("-m")
        .arg(&model_path)
        .arg("-f")
        .arg(&tmp)
        .args(["-nt", "-np", "-t"])
        .arg(threads.clamp(1, 16).to_string())
        .args(language_args(lang))
        .current_dir(cli.parent().unwrap())
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true)
        .output()
        .await;
    let _ = tokio::fs::remove_file(&tmp).await; // also on failure: never leave recordings behind
    let out = out?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("whisper failed: {}", err.lines().last().unwrap_or("unknown error")));
    }
    let text = clean(&String::from_utf8_lossy(&out.stdout));
    Ok(Transcript { text, ms: t0.elapsed().as_millis() })
}

/// Hindi/Hinglish speech: small Whisper models often write Hindi in Urdu script, and non-ASCII prompts
/// cannot pass through whisper-cli's argv on Windows. Decoding as Hindi with a romanised Hinglish prompt
/// gives Latin-script Hinglish and leaves English speech as normal English (verified), which is what a
/// Hinglish learner types anyway and what the LLM understands best.
pub fn language_args(lang: &str) -> Vec<String> {
    match lang {
        "hi" | "auto" => vec![
            "-l".into(),
            "hi".into(),
            "--prompt".into(),
            "Namaste! Aaj hum binary search padhenge. Mujhe yeh samajh nahi aaya, please explain karo.".into(),
        ],
        other => vec!["-l".into(), other.into()],
    }
}

/// Remove whisper's non-speech annotations and common silence hallucinations.
pub fn clean(raw: &str) -> String {
    let mut s = String::new();
    let mut depth = 0i32;
    let mut star = false;
    for ch in raw.chars() {
        match ch {
            '*' => star = !star,
            '[' | '(' => depth += 1,
            ']' | ')' => depth = (depth - 1).max(0),
            _ if depth == 0 && !star => s.push(ch),
            _ => {}
        }
    }
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = s.trim_matches(|c| c == '"' || c == '\'' || c == '“' || c == '”').trim().to_string();
    let lower = s.to_lowercase();
    let junk = ["thank you.", "thanks for watching!", "you", "bye.", "."];
    if junk.contains(&lower.as_str()) {
        return String::new();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::clean;
    #[test]
    fn cleans_annotations() {
        assert_eq!(clean(" [BLANK_AUDIO]\n"), "");
        assert_eq!(clean(" Hello (music) world [noise] "), "Hello world");
        assert_eq!(clean(" *laughs* what is a closure?"), "what is a closure?");
        assert_eq!(clean(" Thank you."), "");
        assert_eq!(clean(" \"Why is it wrong?\""), "Why is it wrong?");
    }
}
