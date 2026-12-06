//! Locating and (on request) downloading the optional local AI engines.
//! Nothing here runs in the background; downloads only start from an explicit user action.
use anyhow::{anyhow, Context, Result};
use futures_util::StreamExt;
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;

pub const WHISPER_ZIP: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
pub const PIPER_ZIP: &str = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";

pub fn engines_dir(data: &Path) -> PathBuf {
    data.join("engines")
}
pub fn whisper_cli(data: &Path) -> PathBuf {
    engines_dir(data).join("whisper").join("whisper-cli.exe")
}
pub fn whisper_model(data: &Path, name: &str) -> PathBuf {
    engines_dir(data).join("whisper").join("models").join(format!("ggml-{name}-q5_1.bin"))
}
pub fn piper_exe(data: &Path) -> PathBuf {
    engines_dir(data).join("piper").join("piper").join("piper.exe")
}
pub fn kokoro_dir(data: &Path) -> PathBuf {
    engines_dir(data).join("kokoro")
}
/// Installations made before the rename contain "lumi-kokoro.exe" (same program).
pub fn kokoro_exe(data: &Path) -> PathBuf {
    let d = kokoro_dir(data);
    let old = d.join("lumi-kokoro.exe");
    let new = d.join("yuki-kokoro.exe");
    if !new.is_file() && old.is_file() { old } else { new }
}
pub fn kokoro_installed(data: &Path) -> bool {
    let d = kokoro_dir(data);
    kokoro_exe(data).is_file() && d.join("model").join("model.onnx").is_file()
}
/// sherpa-onnx v1.13.x keeps the espeak fallback for words missing from the lexicon (v2 drops them).
pub const SHERPA_ZIP: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-win-x64-shared-MD-Release.tar.bz2";
pub const KOKORO_MODEL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2";

/// Extracts a .tar.bz2 with Windows' built-in bsdtar (no extra crates).
fn untar(archive: &Path, dest: &Path) -> Result<()> {
    std::fs::create_dir_all(dest)?;
    let st = std::process::Command::new("tar")
        .arg("-xjf")
        .arg(archive)
        .arg("-C")
        .arg(dest)
        .status_no_window()?;
    if !st.success() {
        return Err(anyhow!("could not extract {}", archive.display()));
    }
    Ok(())
}

trait NoWindowStatus {
    fn status_no_window(&mut self) -> std::io::Result<std::process::ExitStatus>;
}
impl NoWindowStatus for std::process::Command {
    fn status_no_window(&mut self) -> std::io::Result<std::process::ExitStatus> {
        use std::os::windows::process::CommandExt;
        self.creation_flags(crate::stt::CREATE_NO_WINDOW).status()
    }
}

fn copy_dir(src: &Path, dst: &Path) -> Result<()> {
    std::fs::create_dir_all(dst)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let to = dst.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &to)?;
        } else {
            std::fs::copy(e.path(), to)?;
        }
    }
    Ok(())
}

pub fn piper_voice(data: &Path, voice: &str) -> PathBuf {
    let voice = crate::tts::split_voice(voice).0;
    engines_dir(data).join("piper").join("voices").join(format!("{voice}.onnx"))
}

fn whisper_model_url(name: &str) -> String {
    format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{name}-q5_1.bin")
}
fn piper_voice_url(voice: &str) -> Result<String> {
    let voice = crate::tts::split_voice(voice).0;
    // en_US-lessac-medium -> en/en_US/lessac/medium/en_US-lessac-medium.onnx
    let parts: Vec<&str> = voice.split('-').collect();
    if parts.len() != 3 {
        return Err(anyhow!("voice name must look like en_US-lessac-medium"));
    }
    let lang_family = parts[0].split('_').next().unwrap_or("en");
    Ok(format!(
        "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/{lang_family}/{}/{}/{}/{voice}.onnx",
        parts[0], parts[1], parts[2]
    ))
}

pub fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|p| p.join(exe)).find(|p| p.is_file())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnginesStatus {
    pub whisper_bin: bool,
    pub whisper_model: bool,
    pub piper_bin: bool,
    pub piper_voice: bool,
    pub windows_ocr: bool,
    pub tesseract: bool,
    pub kokoro: bool,
    pub data_dir: String,
}

pub fn status(data: &Path, stt_model: &str, voice: &str) -> EnginesStatus {
    // a Kokoro voice needs neither Piper nor a Piper voice file
    let kokoro = kokoro_installed(data);
    let uses_kokoro = crate::tts::split_voice(voice).0 == "kokoro";
    EnginesStatus {
        whisper_bin: whisper_cli(data).is_file(),
        whisper_model: whisper_model(data, stt_model).is_file(),
        piper_bin: if uses_kokoro { kokoro } else { piper_exe(data).is_file() },
        piper_voice: if uses_kokoro { kokoro } else { piper_voice(data, voice).is_file() },
        windows_ocr: crate::ocr::windows_ocr_available(),
        tesseract: which("tesseract.exe").is_some(),
        kokoro,
        data_dir: data.display().to_string(),
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "event")]
pub enum DownloadEvent {
    Progress { file: String, received: u64, total: u64 },
    Extracting { file: String },
    Done,
    Error { message: String },
}

async fn download(http: &reqwest::Client, url: &str, dest: &Path, ch: &Channel<DownloadEvent>) -> Result<()> {
    let file = dest.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    if let Some(p) = dest.parent() {
        tokio::fs::create_dir_all(p).await?;
    }
    let resp = http.get(url).send().await?.error_for_status().with_context(|| format!("GET {url}"))?;
    let total = resp.content_length().unwrap_or(0);
    let tmp = dest.with_extension("part");
    let mut out = std::fs::File::create(&tmp)?;
    let mut received = 0u64;
    let mut last = 0u64;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        out.write_all(&chunk)?;
        received += chunk.len() as u64;
        if received - last > 512 * 1024 || received == total {
            last = received;
            let _ = ch.send(DownloadEvent::Progress { file: file.clone(), received, total });
        }
    }
    out.flush()?;
    drop(out);
    std::fs::rename(&tmp, dest)?;
    Ok(())
}

/// Extract entries whose path starts with `prefix` (stripped) and passes `keep`, into `dest`.
fn extract(zip_path: &Path, dest: &Path, prefix: &str, keep: impl Fn(&str) -> bool) -> Result<usize> {
    let f = std::fs::File::open(zip_path)?;
    let mut z = zip::ZipArchive::new(f)?;
    let mut n = 0;
    for i in 0..z.len() {
        let mut e = z.by_index(i)?;
        let Some(name) = e.enclosed_name() else { continue };
        let name = name.to_string_lossy().replace('\\', "/");
        let Some(rel) = name.strip_prefix(prefix) else { continue };
        if rel.is_empty() || e.is_dir() || !keep(rel) {
            continue;
        }
        let out = dest.join(rel);
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p)?;
        }
        let mut o = std::fs::File::create(&out)?;
        std::io::copy(&mut e, &mut o)?;
        n += 1;
    }
    Ok(n)
}

pub async fn install(
    http: &reqwest::Client,
    data: &Path,
    component: &str,
    ch: &Channel<DownloadEvent>,
    helper: Option<&Path>,
) -> Result<()> {
    let eng = engines_dir(data);
    match component.split_once(':').unwrap_or((component, "")) {
        ("whisper-bin", _) => {
            let zip = eng.join("whisper-bin-x64.zip");
            download(http, WHISPER_ZIP, &zip, ch).await?;
            let _ = ch.send(DownloadEvent::Extracting { file: "whisper".into() });
            let dest = eng.join("whisper");
            extract(&zip, &dest, "Release/", |r| r == "whisper-cli.exe" || (r.ends_with(".dll") && !r.contains('/')))?;
            let _ = std::fs::remove_file(&zip);
        }
        ("whisper-model", name) => {
            let name = if name.is_empty() { "base.en" } else { name };
            download(http, &whisper_model_url(name), &whisper_model(data, name), ch).await?;
        }
        ("piper-bin", _) => {
            let zip = eng.join("piper_windows_amd64.zip");
            download(http, PIPER_ZIP, &zip, ch).await?;
            let _ = ch.send(DownloadEvent::Extracting { file: "piper".into() });
            let dest = eng.join("piper").join("piper");
            extract(&zip, &dest, "piper/", |_| true)?;
            let _ = std::fs::remove_file(&zip);
        }
        ("piper-voice", voice) => {
            let voice = crate::tts::split_voice(voice).0;
            let url = piper_voice_url(voice)?;
            let dest = piper_voice(data, voice);
            download(http, &url, &dest, ch).await?;
            let json_dest = PathBuf::from(format!("{}.json", dest.display()));
            download(http, &format!("{url}.json"), &json_dest, ch).await?;
        }
        ("kokoro", _) => {
            // helper exe ships with the app; runtime DLLs + model are downloaded (≈ 360 MB)
            let helper = helper.ok_or_else(|| anyhow!("yuki-kokoro helper missing from the installation"))?;
            let dir = kokoro_dir(data);
            let tmp = eng.join("kokoro-tmp");
            let _ = std::fs::remove_dir_all(&tmp);
            let a = tmp.join("sherpa.tar.bz2");
            download(http, SHERPA_ZIP, &a, ch).await?;
            let b = tmp.join("kokoro.tar.bz2");
            download(http, KOKORO_MODEL, &b, ch).await?;
            let _ = ch.send(DownloadEvent::Extracting { file: "kokoro".into() });
            untar(&a, &tmp)?;
            untar(&b, &tmp)?;
            std::fs::create_dir_all(dir.join("model"))?;
            let sherpa = std::fs::read_dir(&tmp)?
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .find(|p| p.is_dir() && p.file_name().map(|n| n.to_string_lossy().starts_with("sherpa-onnx")).unwrap_or(false))
                .ok_or_else(|| anyhow!("sherpa-onnx files not found"))?;
            for dll in ["sherpa-onnx-c-api.dll", "onnxruntime.dll", "onnxruntime_providers_shared.dll"] {
                std::fs::copy(sherpa.join("lib").join(dll), dir.join(dll))?;
            }
            let km = tmp.join("kokoro-multi-lang-v1_0");
            for f in ["model.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-gb-en.txt", "LICENSE"] {
                std::fs::copy(km.join(f), dir.join("model").join(f))?;
            }
            copy_dir(&km.join("espeak-ng-data"), &dir.join("model").join("espeak-ng-data"))?;
            copy_dir(&km.join("dict"), &dir.join("model").join("dict"))?;
            std::fs::copy(helper, dir.join("yuki-kokoro.exe"))?;
            let _ = std::fs::remove_dir_all(&tmp);
        }
        _ => return Err(anyhow!("unknown component {component}")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn voice_url() {
        assert_eq!(
            super::piper_voice_url("en_US-lessac-medium").unwrap(),
            "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx"
        );
        assert!(super::piper_voice_url("bad").is_err());
    }
}
