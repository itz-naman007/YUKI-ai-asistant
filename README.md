# Lumi: a lightweight 3D voice study companion

Lumi is a small desktop tutor for Windows. You can talk to it, it answers out loud with an animated 3D avatar, it reads your screen when you share it, and it types notes or code into other apps when you ask and confirm.

It's built to run on low-end PCs. Speech recognition, the voice, OCR and the default AI model all run on your machine. Most requests never reach an LLM: commands, maths, note search, screen reading and repeated questions are answered locally.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, and [docs/PERFORMANCE.md](docs/PERFORMANCE.md) for measured numbers.

## Features

| Area | What works |
|---|---|
| Voice | Hold-to-talk (mic button or the global hotkey), optional hands-free mode with voice detection, barge-in (start talking to interrupt), local whisper.cpp speech recognition, local Piper voice that starts speaking after the first sentence, Windows voice as fallback |
| Avatar | Original GLB avatar (Three.js, cel-shaded, ~8k triangles) with blinking, breathing, head motion, gaze, lip-sync from the audio level, and listening/thinking/speaking/concerned states. Frame rate drops to 10 fps when idle and 0 when hidden or minimised. There's also a 2D SVG avatar, a "hidden" mode, a low-quality mode, and support for custom GLBs with ARKit/Oculus blendshapes |
| Screen | Share a whole display or one window. A capture happens only when a question needs it, or when you press capture. Text is read with Windows' built-in OCR (Tesseract is used as a fallback if installed), classified as code / error / maths / prose / UI, and trimmed to the relevant lines before anything reaches the model. Screenshots go to a vision model only if you turn that on. Lumi's own window is excluded from captures |
| Typing | "type the answer", "type the code", "copy the answer", "scroll down", or the Type / Copy buttons on any answer or code block. Lumi always shows a confirmation naming the target window, types only while that exact window has focus, and stops on **Ctrl+Alt+X**. There is no click, delete or submit automation |
| AI | Ollama (default `qwen2.5:1.5b`), any OpenAI-compatible server (llama.cpp, LM Studio, OpenAI, Groq, OpenRouter) or Anthropic. Includes small/large model routing, token budget, an extractive summary of older turns, response cache, streaming, temperature and usage tracking |
| Study | Learning, coding, revision, problem-solving (hints first) and lecture modes. Flashcards with Leitner spaced repetition, study-material search (PDF/text/code, SQLite FTS5) that is attached to questions automatically, lecture capture (local OCR every 20 s with de-duplication, then one summary call), and quick actions |
| Privacy | Mic, screen-share and lecture-capture indicators are always visible. API keys go in Windows Credential Manager, history stays in local SQLite, and you can delete all history and cache from Settings |

## Requirements

* Windows 10 (1809+) or 11, x64. WebView2 comes with Windows 11; the installer fetches it on Windows 10 if missing.
* Minimum: 2 cores, 4 GB RAM (use tiny.en, the 2D avatar, and a cloud or very small model). Recommended: 4 cores, 8 GB RAM.
* Optional: [Ollama](https://ollama.com) for local AI, e.g. `ollama pull qwen2.5:1.5b`.

Per-component hardware needs are in [docs/ARCHITECTURE.md §8](docs/ARCHITECTURE.md).

## Install (end users)

1. Run `Lumi_0.1.0_x64-setup.exe`. It installs per-user, with no admin rights needed.
2. Start Lumi. On first run, open **Settings → Voice** and click **Install** for speech recognition and the Piper voice. This is a one-time download of about 150 MB from the official whisper.cpp and Piper releases. Typing to Lumi works immediately, before the download.
3. For local AI, install Ollama and run `ollama pull qwen2.5:1.5b`. To use a cloud provider instead, choose it in **Settings → AI** and paste your API key.

## Build from source

Prerequisites: Node 20+, Rust (stable, MSVC), and Visual Studio Build Tools with the "Desktop development with C++" workload.

```powershell
npm install
npm run avatar        # regenerates public/avatar.glb (already committed)
npm run tauri dev     # development
npm run tauri build   # release exe + NSIS installer
```

Output: `src-tauri\target\release\lumi.exe` and `src-tauri\target\release\bundle\nsis\Lumi_0.1.0_x64-setup.exe`.

Tests:

```powershell
npm test                              # router, calculator, speech chunker, screen-context (vitest)
cd src-tauri; cargo test              # DB, OCR, credential store, context pruning, FTS search, STT cleanup
```

Performance check (while Lumi runs): `powershell -File scripts\perf.ps1 -Seconds 30 -Label "idle"`.

## Using Lumi

| Say or type | What happens | LLM? |
|---|---|---|
| "stop", "mute", "hide avatar", "expand", "open settings", "clear the chat" | Runs as a local command | no |
| "what is 17% of 240", "square root of 144", "what time is it" | Answered locally | no |
| "share my screen", "read my screen", "stop sharing" | Opens the screen picker, or runs OCR locally | no |
| "search my notes for recursion", "review my flashcards" | Local FTS search / flashcard review | no |
| "copy the code", "type the answer", "scroll down" | Clipboard or confirmed typing | no |
| "why is this code giving an error?", "explain this diagram", "summarize this page and type the notes" | Capture → OCR → relevant lines → model | yes |
| "make flashcards about photosynthesis" | Model writes cards, which are saved locally | yes |
| "start lecture notes" … "summarize this lecture" | Local OCR every 20 s, then one summary call | once |

Hotkeys: hold the push-to-talk key shown under the mic. Lumi uses **Ctrl+Alt+Space**, or if another app has it, Ctrl+Shift+Space, Alt+Shift+L or F8. **Ctrl+Alt+X** is the emergency stop for speech, AI and typing.

## Configuration

All settings are in the app and stored in `%LOCALAPPDATA%\com.lumi.studycompanion\lumi.db`. Downloaded engines go in `...\engines`. `.env.example` lists the only environment switches, which are for developers.

## Project layout

```
src/                React UI
  app/              store, layouts
  avatar/           Three.js engine (FPS governor), 2D fallback
  brain/            router (Layer 1/2), calculator, speech chunker, screen context, orchestrator
  voice/            mic + AudioWorklet VAD, speaker queue
  ui/               chat, dialogs, settings, study, usage
src-tauri/src/      Rust backend
  llm/              providers + token-budgeted context builder
  db.rs  stt.rs  tts.rs  ocr.rs  screen.rs  focus.rs  automation.rs  materials.rs  engines.rs  secrets.rs
public/             avatar.glb, vad-worklet.js
scripts/            build-avatar.mjs, perf.ps1
```
