mod automation;
mod commands;
mod db;
mod engines;
mod focus;
mod llm;
mod materials;
mod ocr;
mod screen;
mod secrets;
mod settings;
mod stt;
mod tts;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// The hotkeys that were actually registered: (push-to-talk, stop).
pub static HOTKEYS: Mutex<(String, String)> = Mutex::new((String::new(), String::new()));

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub data_dir: PathBuf,
    pub tts: tts::Tts,
    pub abort: Arc<AtomicBool>,
    pub llm_gen: AtomicU64,
    pub last_capture: Mutex<Option<image::RgbaImage>>,
    pub http: reqwest::Client,
}

/// Emergency stop: aborts typing/pasting, cancels LLM streaming, tells the UI to stop audio.
pub fn trigger_stop(app: &AppHandle) {
    if let Some(s) = app.try_state::<AppState>() {
        s.abort.store(true, Ordering::SeqCst);
        s.llm_gen.fetch_add(1, Ordering::SeqCst);
    }
    let _ = app.emit("emergency-stop", ());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Push-to-talk candidates: the first one not taken by another app wins.
    let ptt_candidates: Vec<(Shortcut, &'static str)> = vec![
        (Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space), "Ctrl+Alt+Space"),
        (Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space), "Ctrl+Shift+Space"),
        (Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyL), "Alt+Shift+L"),
        (Shortcut::new(None, Code::F8), "F8"),
    ];
    let ptt_ids: Vec<u32> = ptt_candidates.iter().map(|(s, _)| s.id()).collect();
    let stop = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyX);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, ev| {
                    if ptt_ids.contains(&sc.id()) {
                        let _ = app.emit("ptt", ev.state() == ShortcutState::Pressed);
                    } else if sc == &stop && ev.state() == ShortcutState::Pressed {
                        trigger_stop(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let data_dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = db::open(&data_dir.join("lumi.db"))?;
            let s = settings::Settings::load(&conn);
            if !s.save_history {
                let _ = conn.execute("DELETE FROM messages", []);
            }
            let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(5)).build()?;
            app.manage(AppState {
                db: Mutex::new(conn),
                data_dir,
                tts: tts::Tts::new(),
                abort: Arc::new(AtomicBool::new(false)),
                llm_gen: AtomicU64::new(0),
                last_capture: Mutex::new(None),
                http,
            });

            let gs = app.global_shortcut();
            let mut ptt_label = String::new();
            for (sc, label) in &ptt_candidates {
                match gs.register(*sc) {
                    Ok(()) => {
                        ptt_label = label.to_string();
                        break;
                    }
                    Err(e) => eprintln!("[lumi] {label} unavailable: {e}"),
                }
            }
            let stop_label = if gs.register(stop).is_ok() { "Ctrl+Alt+X" } else { "" };
            *HOTKEYS.lock().unwrap() = (ptt_label, stop_label.to_string());

            focus::install();
            // Keep Lumi out of its own screenshots (LUMI_ALLOW_CAPTURE=1 disables this for UI testing).
            if std::env::var("LUMI_ALLOW_CAPTURE").is_err() {
                if let Some(w) = app.get_webview_window("main") {
                    if let Ok(h) = w.hwnd() {
                        screen::exclude_from_capture(h.0 as isize);
                    }
                }
            }

            // Free the Piper process after a minute of silence.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                    if let Some(s) = handle.try_state::<AppState>() {
                        s.tts.reap_if_idle().await;
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let tauri::WindowEvent::Destroyed = ev {
                if let Some(s) = w.app_handle().try_state::<AppState>() {
                    tauri::async_runtime::block_on(s.tts.shutdown());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::set_api_key,
            commands::has_api_key,
            commands::engines_status,
            commands::engines_install,
            commands::stt_transcribe,
            commands::tts_speak,
            commands::tts_warmup,
            commands::chat_send,
            commands::chat_cancel,
            commands::llm_models,
            commands::history_get,
            commands::history_latest_session,
            commands::history_add,
            commands::history_clear,
            commands::history_delete_all,
            commands::cache_clear,
            commands::usage_get,
            commands::screen_sources,
            commands::screen_capture,
            commands::screen_release,
            commands::automation_run,
            commands::automation_scroll,
            commands::clipboard_copy,
            commands::clipboard_read,
            commands::emergency_stop,
            commands::cards_add,
            commands::cards_due,
            commands::cards_all,
            commands::card_review,
            commands::card_delete,
            commands::materials_import,
            commands::materials_list,
            commands::materials_remove,
            commands::materials_search,
            commands::read_avatar_file,
            commands::emit_ready,
            commands::hotkeys,
            commands::typing_target,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lumi");
}
