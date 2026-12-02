//! The IPC surface exposed to the UI.
use crate::llm::{self, context};
use crate::{automation, db, engines, materials, screen, secrets, settings::Settings, AppState};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, State};

type R<T> = Result<T, String>;
fn e<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------------- settings / secrets ----------------
#[tauri::command]
pub fn get_settings(state: State<AppState>) -> R<Settings> {
    Ok(Settings::load(&state.db.lock().unwrap()))
}

#[tauri::command]
pub fn save_settings(state: State<AppState>, settings: Settings) -> R<()> {
    let json = serde_json::to_string(&settings).map_err(e)?;
    db::set_setting(&state.db.lock().unwrap(), "settings", &json).map_err(e)
}

#[tauri::command]
pub fn set_api_key(provider: String, key: String) -> R<()> {
    secrets::set(&provider, key.trim()).map_err(e)
}

#[tauri::command]
pub fn has_api_key(provider: String) -> bool {
    secrets::get(&provider).is_some()
}

// ---------------- engines ----------------
/// Which Piper voices are installed (for the voice picker).
#[tauri::command]
pub fn voices_installed(state: State<AppState>) -> Vec<String> {
    let dir = engines::engines_dir(&state.data_dir).join("piper").join("voices");
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".onnx")).map(String::from))
                .chain(engines::kokoro_installed(&state.data_dir).then(|| "kokoro".to_string()))
                .collect()
        })
        .unwrap_or_default()
}

#[tauri::command]
pub fn engines_status(state: State<AppState>) -> engines::EnginesStatus {
    let s = Settings::load(&state.db.lock().unwrap());
    engines::status(&state.data_dir, &s.stt_model, &s.piper_voice)
}

#[tauri::command]
pub async fn engines_install(app: AppHandle, state: State<'_, AppState>, component: String, on_event: Channel<engines::DownloadEvent>) -> R<()> {
    use tauri::Manager;
    let helper = app.path().resource_dir().ok().map(|d| d.join("helpers").join("lumi-kokoro.exe")).filter(|p| p.is_file());
    match engines::install(&state.http, &state.data_dir, &component, &on_event, helper.as_deref()).await {
        Ok(()) => {
            let _ = on_event.send(engines::DownloadEvent::Done);
            Ok(())
        }
        Err(err) => {
            let _ = on_event.send(engines::DownloadEvent::Error { message: err.to_string() });
            Err(e(err))
        }
    }
}

// ---------------- voice ----------------
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SttResult {
    text: String,
    ms: u128,
}

#[tauri::command]
pub async fn stt_transcribe(state: State<'_, AppState>, request: Request<'_>) -> R<SttResult> {
    let InvokeBody::Raw(wav) = request.body() else { return Err("expected raw WAV bytes".into()) };
    let s = Settings::load(&state.db.lock().unwrap());
    let lang = if s.stt_model.ends_with(".en") {
        "en".to_string()
    } else {
        s.language.clone()
    };
    let t = crate::stt::transcribe(&state.data_dir, &s.stt_model, s.stt_threads, &lang, wav).await.map_err(e)?;
    Ok(SttResult { text: t.text, ms: t.ms })
}

#[tauri::command]
pub async fn tts_speak(state: State<'_, AppState>, text: String, voice: Option<String>) -> R<Response> {
    let s = Settings::load(&state.db.lock().unwrap());
    let voice = voice.filter(|v| !v.is_empty()).unwrap_or(s.piper_voice.clone());
    let wav = state.tts.synth(&state.data_dir, &voice, synth_rate(&s), &text).await.map_err(e)?;
    Ok(Response::new(wav))
}

/// The UI plays audio `2^(pitch/12)` times faster to raise the pitch, so Piper speaks that much slower
/// and the tempo stays at the chosen speaking speed.
fn synth_rate(s: &Settings) -> f32 {
    s.speech_rate / 2f32.powf(s.voice_pitch.clamp(-4.0, 6.0) / 12.0)
}

#[tauri::command]
pub async fn tts_warmup(state: State<'_, AppState>) -> R<()> {
    let s = Settings::load(&state.db.lock().unwrap());
    if s.tts_engine == "piper" {
        state.tts.warmup(&state.data_dir, &s.piper_voice, synth_rate(&s)).await.map_err(e)?;
    }
    Ok(())
}

// ---------------- LLM chat ----------------
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatArgs {
    session_id: i64,
    text: String,
    mode: String,
    #[serde(default)]
    display_text: Option<String>,
    #[serde(default)]
    screen_text: Option<String>,
    #[serde(default)]
    screen_kind: Option<String>,
    #[serde(default)]
    use_image: bool,
    #[serde(default)]
    use_large: bool,
    #[serde(default)]
    source: String,
    /// She speaks on her own (Chat mode "free will"): `text` is an instruction, not something the user said.
    #[serde(default)]
    proactive: bool,
    /// Router decided the question needs fresh, real-world info.
    #[serde(default)]
    web: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "event")]
pub enum ChatEvent {
    Token { text: String },
    Done { full: String, model: String, cached: bool, prompt_tokens: i64, completion_tokens: i64, ms: u128, notes_used: usize, web_results: usize },
    Error { message: String },
}

fn heavy_request(a: &ChatArgs) -> bool {
    let t = a.text.to_lowercase();
    a.mode == "study" && ["solve", "prove", "derive"].iter().any(|k| a.text.to_lowercase().contains(k))
        || a.screen_text.as_ref().map(|s| s.len() > 2500).unwrap_or(false)
        || ["in detail", "step by step", "prove", "derive", "complex", "deep dive"].iter().any(|k| t.contains(k))
}

#[tauri::command]
pub async fn chat_send(state: State<'_, AppState>, args: ChatArgs, on_event: Channel<ChatEvent>) -> R<()> {
    let t0 = Instant::now();
    let gen = state.llm_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let s = Settings::load(&state.db.lock().unwrap());

    // History before this turn, then store the user's turn.
    let (history, notes) = {
        let c = state.db.lock().unwrap();
        let h = db::messages(&c, args.session_id, (s.history_turns as i64 * 2 + 20).max(10)).map_err(e)?;
        let display = args.display_text.clone().unwrap_or_else(|| args.text.clone());
        if !args.proactive {
            db::add_message(&c, args.session_id, "user", &display, &args.mode, &args.source).map_err(e)?;
        }
        let notes: Vec<String> = if args.proactive { Vec::new() } else { materials::search(&c, &args.text, 3).unwrap_or_default() }
            .into_iter()
            .filter(|h| h.score > 1.0)
            .map(|h| format!("({}) {}", h.material, h.content))
            .collect();
        (h, notes)
    };

    if s.llm_provider == "off" {
        let msg = "The AI model is turned off. I can still handle commands, maths, note search and screen reading. Turn on a model in Settings → AI for explanations.";
        let _ = on_event.send(ChatEvent::Error { message: msg.into() });
        return Ok(());
    }

    let image = if args.use_image && s.allow_images {
        let cap = state.last_capture.lock().unwrap();
        cap.as_ref().and_then(|img| screen::jpeg_b64(img, 1280, 70).ok())
    } else {
        None
    };
    let model = if image.is_some() && !s.model_vision.is_empty() {
        s.model_vision.clone()
    } else if args.mode == "chat" && !s.chat_model.trim().is_empty() {
        s.chat_model.trim().to_string()
    } else if args.use_large || (s.auto_escalate && heavy_request(&args)) {
        s.model_large.clone()
    } else {
        s.model_small.clone()
    };

    // Live web info for time-sensitive questions (only if a provider + key are configured).
    let today = today_text();
    let mut web_note = String::new();
    let mut web_hits = 0usize;
    if args.web && s.web_provider != "off" {
        match secrets::get(&s.web_provider) {
            Some(key) => match crate::web::search(&state.http, &s.web_provider, &key, &args.text).await {
                Ok(r) => {
                    web_hits = r.hits.len();
                    web_note = crate::web::to_context(&r, &today);
                }
                Err(err) => web_note = format!("[Live web search failed: {err}. Say you could not check the latest info.]"),
            },
            None => web_note = "[Live web search is not set up (no API key). If the question needs current info, say you can't check right now.]".into(),
        }
    }
    let built = context::build(&context::Inputs {
        name: &s.companion_name,
        today: &today,
        web: if web_note.is_empty() { None } else { Some(&web_note) },
        persona: if args.mode == "chat" { &s.chat_persona } else { &s.persona },
        mode: &args.mode,
        level: &s.level,
        history: &history,
        user_text: &args.text,
        screen: args.screen_text.as_deref(),
        screen_kind: args.screen_kind.as_deref(),
        notes: &notes,
        budget: s.context_budget as usize,
        max_turns: s.history_turns as usize,
    });

    // Response cache (only for questions that don't depend on earlier turns).
    // casual chat is never cached: she would repeat herself (and replies depend on her personality)
    let cacheable = !args.proactive && !args.web && args.mode != "chat" && s.cache_enabled && image.is_none() && context::is_standalone(&args.text, args.screen_text.is_some());
    let key = context::fnv(&[
        &s.llm_provider,
        &model,
        &args.mode,
        &s.level,
        &context::normalize(&args.text),
        args.screen_text.as_deref().unwrap_or(""),
        &notes.join("|"),
    ]);
    if cacheable {
        let hit = db::cache_get(&state.db.lock().unwrap(), &key).ok().flatten();
        if let Some(full) = hit {
            let _ = on_event.send(ChatEvent::Token { text: full.clone() });
            let c = state.db.lock().unwrap();
            let _ = db::add_message(&c, args.session_id, "assistant", &full, &args.mode, "cache");
            let _ = db::usage_add(&c, "cache", &model, 0, 0);
            let _ = on_event.send(ChatEvent::Done {
                full, model, cached: true, prompt_tokens: 0, completion_tokens: 0, ms: t0.elapsed().as_millis(), notes_used: notes.len(), web_results: 0,
            });
            return Ok(());
        }
    }

    let base_url = match s.llm_provider.as_str() {
        "ollama" => s.ollama_url.clone(),
        "openai" => s.openai_url.clone(),
        _ => String::new(),
    };
    let req = llm::LlmRequest {
        provider: s.llm_provider.clone(),
        base_url,
        api_key: secrets::get(&s.llm_provider),
        model: model.clone(),
        system: built.system,
        messages: built.messages,
        temperature: s.temperature,
        max_tokens: s.max_tokens,
        image_jpeg_b64: image,
        // room for prompt + answer, rounded up to 1k; stays constant for a given setting (no model reloads)
        num_ctx: (((s.context_budget + s.max_tokens + 512) as f32 / 1024.0).ceil() as u32 * 1024).clamp(4096, 16384),
    };
    let mut full = String::new();
    let res = llm::stream(
        &state.http,
        req,
        |t| {
            full.push_str(t);
            let _ = on_event.send(ChatEvent::Token { text: t.to_string() });
        },
        || state.llm_gen.load(Ordering::SeqCst) != gen,
    )
    .await;
    match res {
        Ok(mut u) => {
            if args.mode == "chat" {
                full = context::strip_self_address(&full, &s.companion_name);
            }
            if u.prompt == 0 {
                u.prompt = built.prompt_tokens_est as i64;
            }
            if u.completion == 0 {
                u.completion = context::estimate_tokens(&full) as i64;
            }
            let interrupted = state.llm_gen.load(Ordering::SeqCst) != gen;
            {
                let c = state.db.lock().unwrap();
                if !full.trim().is_empty() {
                    let stored = if interrupted { format!("{full} …(interrupted)") } else { full.clone() };
                    let src = if args.proactive { "free-will" } else { s.llm_provider.as_str() };
                    let _ = db::add_message(&c, args.session_id, "assistant", &stored, &args.mode, src);
                }
                let _ = db::usage_add(&c, &s.llm_provider, &model, u.prompt, u.completion);
                if cacheable && !interrupted && full.len() > 20 {
                    let _ = db::cache_put(&c, &key, &full, &model);
                }
            }
            let _ = on_event.send(ChatEvent::Done {
                full, model, cached: false, prompt_tokens: u.prompt, completion_tokens: u.completion, ms: t0.elapsed().as_millis(),
                notes_used: notes.len(),
                web_results: web_hits,
            });
        }
        Err(err) => {
            let _ = on_event.send(ChatEvent::Error { message: err.to_string() });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn chat_cancel(state: State<AppState>) {
    state.llm_gen.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
pub async fn llm_models(state: State<'_, AppState>, provider: String, base_url: String) -> R<Vec<String>> {
    llm::list_models(&state.http, &provider, &base_url, secrets::get(&provider)).await.map_err(e)
}

// ---------------- history / usage ----------------
#[tauri::command]
pub fn history_get(state: State<AppState>, session_id: i64) -> R<Vec<db::Message>> {
    db::messages(&state.db.lock().unwrap(), session_id, 200).map_err(e)
}
#[tauri::command]
pub fn history_latest_session(state: State<AppState>) -> R<i64> {
    db::latest_session(&state.db.lock().unwrap()).map_err(e)
}
#[tauri::command]
pub fn history_add(state: State<AppState>, session_id: i64, role: String, content: String, mode: String, source: String) -> R<i64> {
    let c = state.db.lock().unwrap();
    if role == "assistant" && source == "local" {
        let _ = db::usage_add(&c, "local", "rules", 0, 0);
    }
    db::add_message(&c, session_id, &role, &content, &mode, &source).map_err(e)
}
#[tauri::command]
pub fn history_clear(state: State<AppState>, session_id: i64) -> R<()> {
    db::clear_session(&state.db.lock().unwrap(), session_id).map_err(e)
}
#[tauri::command]
pub fn history_delete_all(state: State<AppState>) -> R<()> {
    db::delete_all_history(&state.db.lock().unwrap()).map_err(e)
}
#[tauri::command]
pub fn cache_clear(state: State<AppState>) -> R<()> {
    db::cache_clear(&state.db.lock().unwrap()).map_err(e)
}
#[tauri::command]
pub fn usage_get(state: State<AppState>) -> R<Vec<db::UsageRow>> {
    db::usage_rows(&state.db.lock().unwrap()).map_err(e)
}

// ---------------- screen ----------------
#[tauri::command]
pub async fn screen_sources() -> R<Vec<screen::Source>> {
    tauri::async_runtime::spawn_blocking(screen::list).await.map_err(e)?.map_err(e)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    text: String,
    width: u32,
    height: u32,
    thumb: String,
    ms_capture: u128,
    ms_ocr: u128,
}

#[tauri::command]
pub async fn screen_capture(state: State<'_, AppState>, source: screen::SourceRef, thumb: bool) -> R<CaptureResult> {
    let (img, text, msc, mso) = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<_> {
        let t0 = Instant::now();
        let img = screen::capture(&source)?;
        let msc = t0.elapsed().as_millis();
        let t1 = Instant::now();
        let text = crate::ocr::recognize(&img)?;
        Ok((img, text, msc, t1.elapsed().as_millis()))
    })
    .await
    .map_err(e)?
    .map_err(e)?;
    let thumb_b64 = if thumb { screen::jpeg_b64(&img, 480, 60).unwrap_or_default() } else { String::new() };
    let (width, height) = img.dimensions();
    *state.last_capture.lock().unwrap() = Some(img);
    Ok(CaptureResult { text, width, height, thumb: thumb_b64, ms_capture: msc, ms_ocr: mso })
}

#[tauri::command]
pub fn screen_release(state: State<AppState>) {
    *state.last_capture.lock().unwrap() = None;
}

// ---------------- automation ----------------
#[derive(Serialize)]
pub struct Target {
    hwnd: isize,
    title: String,
}

/// The window the student was using before Lumi; shown in the typing confirmation.
#[tauri::command]
pub fn typing_target() -> Option<Target> {
    crate::focus::last_target().map(|(hwnd, title)| Target { hwnd, title })
}

/// Types/pastes into exactly `target`. Nothing is sent unless that window is confirmed to have focus.
#[tauri::command]
pub async fn automation_run(state: State<'_, AppState>, action: String, text: String, target: isize) -> R<usize> {
    state.abort.store(false, Ordering::SeqCst);
    let abort = state.abort.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::focus::activate(target) {
            return Err(anyhow::anyhow!(
                "couldn't bring “{}” to the front, so nothing was typed. Click into it and try again.",
                crate::focus::title(target)
            ));
        }
        std::thread::sleep(Duration::from_millis(150));
        match action.as_str() {
            "type" => automation::type_text(&text, &abort, target),
            "paste" => automation::paste_text(&text, &abort, target),
            _ => Err(anyhow::anyhow!("unknown action")),
        }
    })
    .await
    .map_err(e)?
    .map_err(e)
}

#[tauri::command]
pub async fn automation_scroll(amount: i32, target: isize) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::focus::activate(target) {
            return Err(anyhow::anyhow!("couldn't focus “{}”", crate::focus::title(target)));
        }
        automation::scroll(amount)
    })
    .await
    .map_err(e)?
    .map_err(e)
}

#[tauri::command]
pub fn clipboard_copy(text: String) -> R<()> {
    automation::copy(&text).map_err(e)
}
#[tauri::command]
pub fn clipboard_read() -> R<String> {
    automation::read_clipboard().map_err(e)
}

#[tauri::command]
pub fn emergency_stop(app: AppHandle) {
    crate::trigger_stop(&app);
}

// ---------------- study ----------------
#[tauri::command]
pub fn cards_add(state: State<AppState>, deck: String, cards: Vec<(String, String)>) -> R<usize> {
    db::cards_add(&state.db.lock().unwrap(), &deck, &cards).map_err(e)
}
#[tauri::command]
pub fn cards_due(state: State<AppState>, limit: i64) -> R<Vec<db::Card>> {
    db::cards_due(&state.db.lock().unwrap(), limit).map_err(e)
}
#[tauri::command]
pub fn cards_all(state: State<AppState>) -> R<Vec<db::Card>> {
    db::cards_all(&state.db.lock().unwrap()).map_err(e)
}
#[tauri::command]
pub fn card_review(state: State<AppState>, id: i64, correct: bool) -> R<()> {
    db::card_review(&state.db.lock().unwrap(), id, correct).map_err(e)
}
#[tauri::command]
pub fn card_delete(state: State<AppState>, id: i64) -> R<()> {
    db::card_delete(&state.db.lock().unwrap(), id).map_err(e)
}

#[tauri::command]
pub async fn materials_import(state: State<'_, AppState>, paths: Vec<String>) -> R<Vec<String>> {
    let mut out = Vec::new();
    for p in paths {
        let path = std::path::PathBuf::from(&p);
        let r = {
            let mut c = state.db.lock().unwrap();
            materials::import(&mut c, &path)
        };
        let name = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or(p);
        out.push(match r {
            Ok((_, n)) => format!("{name}: {n} sections indexed"),
            Err(err) => format!("{name}: {err}"),
        });
    }
    Ok(out)
}
#[tauri::command]
pub fn materials_list(state: State<AppState>) -> R<Vec<materials::Material>> {
    materials::list(&state.db.lock().unwrap()).map_err(e)
}
#[tauri::command]
pub fn materials_remove(state: State<AppState>, id: i64) -> R<()> {
    materials::remove(&state.db.lock().unwrap(), id).map_err(e)
}
#[tauri::command]
pub fn materials_search(state: State<AppState>, query: String) -> R<Vec<materials::Hit>> {
    materials::search(&state.db.lock().unwrap(), &query, 5).map_err(e)
}

/// Reads a user-chosen avatar file (.glb/.gltf only).
#[tauri::command]
pub fn read_avatar_file(path: String) -> R<Response> {
    let p = std::path::Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if ext != "glb" {
        return Err("Only .glb avatar files are supported".into());
    }
    let bytes = std::fs::read(p).map_err(e)?;
    if bytes.len() > 30 * 1024 * 1024 {
        return Err("Avatar file too large (max 30 MB)".into());
    }
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn emit_ready(app: AppHandle) {
    let _ = app.emit("backend-ready", true);
}

#[tauri::command]
pub fn hotkeys() -> (String, String) {
    crate::HOTKEYS.lock().unwrap().clone()
}

/// Rectangles (CSS px, window-relative) that should receive the mouse: the character and open panels.
#[tauri::command]
pub fn set_hit_regions(comp: State<crate::companion::Companion>, regions: Vec<[f64; 4]>) {
    comp.set_regions(regions);
}

#[tauri::command]
pub fn set_click_through(comp: State<crate::companion::Companion>, enabled: bool) {
    comp.click_through.store(enabled, Ordering::SeqCst);
}

/// Moves the companion to the bottom-right of the primary monitor.
#[tauri::command]
pub fn reset_position(app: AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        if let (Ok(Some(m)), Ok(size)) = (w.primary_monitor(), w.outer_size()) {
            let (mp, ms) = (m.position(), m.size());
            let x = mp.x + ms.width as i32 - size.width as i32 - 40;
            let y = mp.y + ms.height as i32 - size.height as i32 - 60;
            let _ = w.set_position(tauri::PhysicalPosition::new(x.max(mp.x), y.max(mp.y)));
            let _ = w.unminimize();
            let _ = w.show();
        }
    }
}

/// Exit button: quit the whole app (closing the window alone can leave the tray process alive).
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// The built-in "Yuki" chat personality (used to fill the Chat-mode personality box).
#[tauri::command]
pub fn yuki_persona() -> String {
    crate::settings::YUKI_PERSONA.to_string()
}

/// "Wednesday, 2 December 2026" in the local time zone (Windows API, no extra crates).
fn today_text() -> String {
    use windows::Win32::Foundation::SYSTEMTIME;
    use windows::Win32::System::SystemInformation::GetLocalTime;
    let t: SYSTEMTIME = unsafe { GetLocalTime() };
    const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    format!(
        "{}, {} {} {}",
        DAYS[(t.wDayOfWeek as usize) % 7],
        t.wDay,
        MONTHS[((t.wMonth as usize).max(1) - 1) % 12],
        t.wYear
    )
}
