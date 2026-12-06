# 🏗️ Architecture

[← README](../README.md) · [Models](MODELS.md) · [How it was made](HOW_IT_WAS_MADE.md) · [Performance](PERFORMANCE.md)

## 1. Design principles

1. **Nothing runs unless it's needed.** AI engines start on demand and are released when idle.
2. **Cheapest layer first.** Local command → local tool → cached answer → language model.
3. **Every AI part is optional.** Without Piper she uses the Windows voice. Without a language model she still does commands, maths, notes and OCR.
4. **You control the mic, screen and keyboard.** Visible indicators, confirmation before typing, a global emergency stop.

## 2. The big picture

```mermaid
flowchart TB
    subgraph UI["🖼️ Interface: React + TypeScript in WebView2"]
        Avatar["Avatar<br/>2D rig / Three.js"]
        Brain["Brain<br/>router + orchestrator"]
        Voice["Voice<br/>mic, VAD, speech queue"]
        Panels["Panels<br/>chat, study, settings"]
    end
    subgraph Core["⚙️ Backend: Rust + Tauri 2"]
        Cmd["commands.rs"]
        LLM["llm/"]
        Speech["stt.rs + tts.rs"]
        Screen["screen.rs + ocr.rs"]
        Auto["automation.rs + focus.rs"]
        DB[("SQLite")]
    end
    subgraph Local["💻 Engines on your PC"]
        Ollama["Ollama"]
        Whisper["whisper.cpp"]
        TTS["Kokoro / Piper"]
        Win["Windows OCR"]
    end
    Cloud["☁️ Optional: cloud LLM, web search"]

    Brain & Voice & Panels <-->|Tauri IPC| Cmd
    Brain --> Avatar
    Voice --> Avatar
    Cmd --> LLM & Speech & Screen & Auto & DB
    LLM --> Ollama
    LLM -.-> Cloud
    Speech --> Whisper & TTS
    Screen --> Win
```

## 3. Technology

| Concern | Choice | Why |
|---|---|---|
| App shell | **Tauri 2** | A small binary that uses the WebView2 already in Windows |
| Interface | React 19, TypeScript, Vite, Tailwind 4, zustand | Fast to build, small output |
| 2D avatar | SVG layers rasterised once, composited on a canvas | Crisp at any size, very few CPU cycles |
| 3D avatar | Plain Three.js | Exact control of the render loop; loaded only if chosen |
| Speech to text | whisper.cpp, one process per utterance | Uses no memory between sentences |
| Text to speech | Kokoro through sherpa-onnx, or Piper | Persistent process, so sentences follow each other quickly |
| OCR | `Windows.Media.Ocr` | Built into Windows |
| Screen capture | `xcap` | A whole display or one window |
| Typing | `enigo` + `arboard` | Native input, no extra process |
| Storage | SQLite with FTS5 | History, settings, cache, flashcards, note search |
| Secrets | Windows Credential Manager | Keys never touch the disk in plain text |

## 4. What happens when you speak

```mermaid
sequenceDiagram
    actor U as You
    participant M as Microphone + VAD
    participant W as whisper.cpp
    participant R as Router
    participant L as Language model
    participant T as Kokoro / Piper
    participant A as Avatar

    U->>M: "Yuki, explain recursion"
    M->>M: detect speech, wait for silence
    M->>W: 16 kHz WAV
    W->>R: text
    alt command, maths, greeting
        R->>T: instant local reply
    else needs thinking
        R->>L: prompt + pruned context
        loop every sentence
            L-->>T: finished sentence
            T-->>A: audio + loudness for lip sync
            A-->>U: 🌸 speaks
        end
    end
    U->>M: talks over her
    M->>L: cancel
    M->>T: stop
```

**Interruptions.** Every request has a run number. A new question, a barge-in or the stop key bumps it, and callbacks from older runs may no longer speak. The backend checks for cancellation every 80 ms, even while a model is still loading.

**Hands-free filtering.** Three checks stop a nearby video from triggering her: a minimum of about 0.5 s of clear voice, dropping one- and two-word fragments that aren't commands, and the wake name. Push-to-talk is never filtered.

## 5. The router

`src/brain/router.ts` decides what each message needs.

| Layer | Examples | Cost |
|---|---|---|
| 1. Commands | "mute", "share my screen", "chat mode" | no AI |
| 2. Local tools | maths, time, greetings, note search | no AI |
| 3. Cache | a standalone Study question asked before | no AI |
| 4. Language model | everything else | tokens |

The router also decides whether the model needs your **screen**, a **web search** or the **tutor prompt**.

## 6. Prompt building

`src-tauri/src/llm/context.rs` keeps each prompt near a token budget (2,200 by default):

```mermaid
flowchart LR
    P["Persona + mode + date"] --> B["📦 Prompt<br/>2,200 token budget"]
    H["Recent turns<br/>up to 6"] --> B
    O["Topics of older turns"] --> B
    S["Screen text, up to 45%"] --> B
    N["Note excerpts, up to 25%"] --> B
    W["Web results, up to 30%"] --> B
    B --> M["Language model"]
```

Older turns become a short topic list without calling a model. Screen text is classified (code, error, maths, prose) and only relevant lines are kept.

**Model choice:** vision model if an image is attached → Chat-mode model if set → large model for hard questions if auto-escalate is on → small model.

## 7. The transparent window

The window is a rectangle but only Yuki should catch the mouse. The interface reports the boxes covering her and any open panel. A small Rust thread compares them with the cursor about 16 times a second and tells Windows whether to pass clicks through. The same thread drives hover detection, the 3D avatar's gaze and saving her position.

## 8. Avatar

| | 2D anime (default) | 3D |
|---|---|---|
| Source | Hand-written SVG, about 25 layers | Bundled `avatar.glb` or your own |
| Face | Expressions, blinking, lip sync | Blendshapes, or face bones on rigs without them |
| Frame rate | 12 idle, 24 speaking | 12 idle, 30 speaking |
| Hidden or minimised | 0 fps | 0 fps |

Lip sync measures the loudness of the audio before the volume control, so it works at any volume.

## 9. Data

Everything is in `%LOCALAPPDATA%\com.yuki.companion`:

| Item | Contents |
|---|---|
| `yuki.db` | Tables: `settings`, `messages`, `llm_cache`, `usage`, `cards`, `materials`, `chunks` (FTS5) |
| `engines\` | Downloaded speech engines, models and voices |

Flashcards use the Leitner system: correct answers move a card to boxes due after 1, 3, 7 and 14 days.

**Upgrading from Lumi.** The app used to be called Lumi. On first start `migrate.rs` moves the old folder's data across. If any file can't be moved, everything is rolled back and the old folder is used for that session.

## 10. Safety

| Risk | Protection |
|---|---|
| Typing into the wrong window | You confirm the text and the window's name; focus is re-checked throughout |
| Runaway action | `Ctrl+Alt+X` stops typing, speech and generation |
| Hidden recording | Mic and screen indicators; audio files are deleted after transcription |
| Yuki appearing in captures | Her window is excluded from screen capture |
| Malicious content in an answer | Markdown sanitised with DOMPurify, strict CSP, links don't navigate |
| Damaged PDF | Parser failures are contained and reported |

## 11. Backend modules

| File | Job |
|---|---|
| `lib.rs` | Start-up, tray, hotkeys, single instance |
| `commands.rs` | Every function the interface can call |
| `llm/mod.rs` | Streaming from Ollama, OpenAI-compatible servers and Anthropic |
| `llm/context.rs` | Prompt building and token budget |
| `stt.rs`, `tts.rs` | Hearing and speaking |
| `engines.rs` | Finds and downloads speech engines |
| `screen.rs`, `ocr.rs` | Screen capture and reading |
| `automation.rs`, `focus.rs` | Safe typing into other windows |
| `companion.rs` | Click-through, hover, window position |
| `materials.rs` | Note and PDF import, full-text search |
| `web.rs` | Tavily and Brave search |
| `db.rs`, `settings.rs`, `secrets.rs`, `migrate.rs` | Storage |

## 12. Developer switches

| Environment variable | Effect |
|---|---|
| `YUKI_ALLOW_CAPTURE=1` | Lets Yuki appear in screenshots |
| `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` | Lets DevTools attach |
