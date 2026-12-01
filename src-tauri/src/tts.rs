//! Text-to-speech with a persistent Piper process (json-input mode).
//! Spawned lazily on first use, killed after IDLE_SECS without requests, so idle RAM is zero.
use anyhow::{anyhow, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::Mutex;

const IDLE_SECS: u64 = 60;

struct Proc {
    child: Child,
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
    rate_key: String,
    last_used: Instant,
}

/// Up to two warm voices (e.g. English + Hindi); each is freed after IDLE_SECS.
pub struct Tts {
    procs: Mutex<HashMap<String, Proc>>,
    last_used: StdMutex<Instant>,
    counter: AtomicU64,
    out_dir: PathBuf,
}

impl Tts {
    pub fn new() -> Self {
        let out_dir = std::env::temp_dir().join("lumi-tts");
        let _ = std::fs::create_dir_all(&out_dir);
        Self { procs: Mutex::new(HashMap::new()), last_used: StdMutex::new(Instant::now()), counter: AtomicU64::new(0), out_dir }
    }

    async fn spawn(&self, data: &Path, voice: &str, rate: f32) -> Result<Proc> {
        let exe = crate::engines::piper_exe(data);
        let model = crate::engines::piper_voice(data, voice);
        if !exe.is_file() {
            return Err(anyhow!("Piper is not installed (Settings → Voice → Install)"));
        }
        if !model.is_file() {
            return Err(anyhow!("Piper voice '{voice}' is not downloaded"));
        }
        let length_scale = (1.0 / rate.clamp(0.5, 2.0)).to_string();
        let mut child = tokio::process::Command::new(&exe)
            .arg("-m")
            .arg(&model)
            .arg("--json-input")
            .arg("--output_dir")
            .arg(&self.out_dir)
            .args(["--length_scale", &length_scale, "--sentence_silence", "0.1"])
            .current_dir(exe.parent().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(crate::stt::CREATE_NO_WINDOW)
            .kill_on_drop(true)
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let stdout = BufReader::new(child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?).lines();
        Ok(Proc { child, stdin, stdout, rate_key: rate.to_string(), last_used: Instant::now() })
    }

    /// Make sure the process is running (called when the user starts talking to hide model-load latency).
    pub async fn warmup(&self, data: &Path, voice: &str, rate: f32) -> Result<()> {
        let mut g = self.procs.lock().await;
        self.ensure(&mut g, data, voice, rate).await?;
        *self.last_used.lock().unwrap() = Instant::now();
        Ok(())
    }

    async fn ensure(&self, g: &mut HashMap<String, Proc>, data: &Path, voice: &str, rate: f32) -> Result<()> {
        if g.get(voice).map(|p| p.rate_key != rate.to_string()).unwrap_or(true) {
            if let Some(mut old) = g.remove(voice) {
                let _ = old.child.kill().await;
            }
            // keep at most two voices resident
            if g.len() >= 2 {
                if let Some(k) = g.iter().min_by_key(|(_, p)| p.last_used).map(|(k, _)| k.clone()) {
                    if let Some(mut p) = g.remove(&k) {
                        let _ = p.child.kill().await;
                    }
                }
            }
            let p = self.spawn(data, voice, rate).await?;
            g.insert(voice.to_string(), p);
        }
        Ok(())
    }

    pub async fn synth(&self, data: &Path, voice: &str, rate: f32, text: &str) -> Result<Vec<u8>> {
        let text = text.trim();
        if text.is_empty() {
            return Err(anyhow!("empty text"));
        }
        let mut g = self.procs.lock().await;
        *self.last_used.lock().unwrap() = Instant::now();
        for attempt in 0..2 {
            self.ensure(&mut g, data, voice, rate).await?;
            let p = g.get_mut(voice).unwrap();
            p.last_used = Instant::now();
            let n = self.counter.fetch_add(1, Ordering::Relaxed);
            let out = self.out_dir.join(format!("s{}-{n}.wav", std::process::id()));
            let line = serde_json::json!({ "text": text, "output_file": out.to_string_lossy() }).to_string() + "\n";
            let res: Result<()> = async {
                p.stdin.write_all(line.as_bytes()).await?;
                p.stdin.flush().await?;
                match tokio::time::timeout(Duration::from_secs(30), p.stdout.next_line()).await {
                    Ok(Ok(Some(_))) => Ok(()),
                    Ok(Ok(None)) => Err(anyhow!("piper exited")),
                    Ok(Err(e)) => Err(e.into()),
                    Err(_) => Err(anyhow!("piper timed out")),
                }
            }
            .await;
            match res {
                Ok(()) => {
                    let bytes = tokio::fs::read(&out).await?;
                    let _ = tokio::fs::remove_file(&out).await;
                    *self.last_used.lock().unwrap() = Instant::now();
                    return Ok(bytes);
                }
                Err(e) if attempt == 0 => {
                    log::warn(&format!("piper error, restarting: {e}"));
                    if let Some(mut old) = g.remove(voice) {
                        let _ = old.child.kill().await;
                    }
                }
                Err(e) => return Err(e),
            }
        }
        unreachable!()
    }

    pub async fn shutdown(&self) {
        for (_, mut p) in self.procs.lock().await.drain() {
            let _ = p.child.kill().await;
        }
    }

    /// Called periodically; frees the Piper process after inactivity.
    pub async fn reap_if_idle(&self) {
        if let Ok(mut g) = self.procs.try_lock() {
            let idle: Vec<String> = g
                .iter()
                .filter(|(_, p)| p.last_used.elapsed() > Duration::from_secs(IDLE_SECS))
                .map(|(k, _)| k.clone())
                .collect();
            for k in idle {
                if let Some(mut p) = g.remove(&k) {
                    let _ = p.child.kill().await;
                }
            }
        }
    }
}

mod log {
    pub fn warn(s: &str) {
        eprintln!("[lumi] {s}");
    }
}
