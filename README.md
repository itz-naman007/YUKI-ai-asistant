<div align="center">

<img src="docs/assets/banner.png" alt="Yuki, your AI anime companion" width="100%">

<br>

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?style=for-the-badge)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-backend-B7410E?style=for-the-badge&logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-UI-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-local%20AI-111111?style=for-the-badge&logo=ollama&logoColor=white)

**An anime girl who lives on your Windows desktop.<br>Talk to her, study with her, show her your screen, or just chat.**

[Features](#-features) · [Quick start](#-quick-start) · [How it works](#-how-it-works) · [AI models](#-ai-models) · [How it was made](#-how-it-was-made) · [Docs](#-documentation)

</div>

---

## 🌸 What is Yuki?

Yuki is a transparent desktop companion. There is no window around her: she stands on your screen, follows your mouse with her eyes, listens when you talk, and answers out loud with a lip-synced voice.

With the default settings the speech recognition, the language model, the voice and the screen reading **all run on your own PC**. No account and no subscription.

## ✨ Features

| | Feature | What she does |
|:-:|---|---|
| 🎙️ | **Voice conversation** | Tap or hold the mic, use a hotkey, or go hands-free with "Yuki, …". Talk over her and she stops. |
| 💬 | **Two personalities** | **Study** is a patient tutor. **Chat** is a cheerful friend who can start conversations herself. |
| 🖥️ | **Sees your screen** | Share a window, then ask "why is this code giving an error?". She reads it with Windows OCR. |
| 📚 | **Study tools** | Flashcards with spaced repetition, searchable notes and PDFs, lecture capture, quizzes. |
| ⌨️ | **Types for you** | Types or pastes an answer into another app, after you confirm the text and the target window. |
| 🌐 | **Live information** | Optional web search (Tavily or Brave) for news, prices and other current questions. |
| 🎭 | **Animated avatar** | 3D anime character with blinking, gaze, breathing and lip sync, or your own `.glb` model. |
| 🇮🇳 | **English, Hindi, Hinglish** | Multilingual speech recognition and a Hindi voice. |
| ⚡ | **Light when idle** | Commands, maths and notes need no AI. Engines start on demand and shut down again. |

<div align="center">
<img src="docs/assets/character.png" width="320" alt="The built-in character">

*Model by [ScarletJadeDream](https://sketchfab.com/ScarletJadeDream), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), modified · [credits](CREDITS.md)*

</div>

## ⬇️ Download

**[Download the latest Windows installer](https://github.com/itz-naman007/YUKI-ai-asistant/releases/latest)**, then follow steps 2 and 3 below. To build from source instead, start at step 1.

## 🚀 Quick start

### You need

| | Minimum | Recommended |
|---|---|---|
| OS | Windows 10 (2004 or newer) | Windows 11 |
| RAM | 4 GB (with a cloud model or AI off) | 8–16 GB |
| CPU | 2 cores | 4+ cores; a GPU speeds up the language model |
| To build | [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) (MSVC), [VS Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with "Desktop development with C++" | |

### 1. Get the code and run it

```powershell
git clone https://github.com/itz-naman007/YUKI-ai-asistant.git
cd YUKI-ai-asistant
npm install
npm run tauri dev
```

The first build takes a few minutes while Rust compiles.

### 2. Give her a brain

Install [Ollama](https://ollama.com), then download the two default models:

```powershell
ollama pull qwen2.5:1.5b
ollama pull qwen2.5:3b
```

The 1.5B model gives most answers. To use the 3B model in Chat mode, type `qwen2.5:3b` in **Settings → AI model → Chat-mode model**.

### 3. Give her ears and a voice

Open **Settings → Voice** and click **Install** for speech recognition and the voice. For the most natural voice pick **✨ Aiko** and click **Get** (about 360 MB, one time).

### 4. Optional: live internet info

Create a free key at [tavily.com](https://tavily.com) and paste it in **Settings → Live info**.

### Build an installer

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1
```

You get a portable app in `release\Yuki\` and an installer in `release\`.

## 🎮 Using her

| Do this | What happens |
|---|---|
| **Hover** over her | Her control bar appears |
| **Tap** the mic | She listens until you stop talking, then replies |
| **Hold** the mic or the hotkey | Push-to-talk. Default `Ctrl+Alt+Space`; if taken, the next free key is used and shown on the mic |
| **Drag** her | Move her anywhere |
| **Ctrl + scroll**, or the corner grip | Resize her |
| **Double-click** her | Open or close the conversation panel |
| **`Ctrl+Alt+X`** | Emergency stop for speech, AI and typing |

**Try saying**

> *"explain recursion simply"* · *"why is this code giving an error?"* · *"make flashcards about photosynthesis"* · *"what is 18% of 450"* · *"type the answer"* · *"search the web for …"* · *"chat mode"*

## 🧠 How it works

```mermaid
flowchart LR
    You(["🧑 You"]) -->|voice| STT["👂 whisper.cpp"]
    You -->|text| R
    STT --> R{"🧭 Intent router"}
    R -->|command, maths, notes| L["⚡ Answered locally<br/>no AI"]
    R -->|real question| C["📝 Context builder"]
    S["🖥️ Screen OCR"] -.-> C
    N["📚 Your notes"] -.-> C
    W["🌐 Web search"] -.-> C
    C --> LLM["🧠 Language model"]
    L --> T["🗣️ Kokoro / Piper"]
    LLM --> T
    T --> A(["🌸 Yuki speaks"])
```

The cheapest option always goes first. "What is 18% of 450?" never reaches a language model. When one is needed, its answer streams sentence by sentence into the voice, so she starts talking before the whole answer is ready.

Full details: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

## 🤖 AI models

| Job | Default | Alternatives |
|---|---|---|
| 🧠 Thinking | Qwen2.5 1.5B (Ollama) | Qwen2.5 3B, any Ollama model, OpenAI-compatible APIs, Anthropic Claude |
| 👂 Hearing | Whisper `base.en` (whisper.cpp) | `tiny.en`, `base`, `small.en`, `small` |
| 🗣️ Speaking | Piper `hfc_female` | Kokoro-82M (anime voices), other Piper voices, Windows voice |
| 👁️ Reading the screen | Windows built-in OCR | Tesseract, or an optional vision model |

No model was trained for this project: Yuki combines existing open models. Sizes, sources and licences: **[docs/MODELS.md](docs/MODELS.md)**

## 🔒 Privacy and safety

- **Local by default.** Chats, settings and notes stay in `%LOCALAPPDATA%\com.yuki.companion`.
- **What can leave your PC:** your question, recent chat and any attached context if you choose a cloud model; just the question if you turn on web search.
- **API keys** live in Windows Credential Manager, never in files.
- **Microphone:** open only while listening, always with a visible indicator.
- **Screen:** nothing is captured until you share something. While you share in Chat mode she also glances every few minutes; you can turn that off.
- **Typing:** always asks first, and stops if the target window loses focus. She can't click, delete or submit anything.

## 🛠️ How it was made

Yuki began as a small study assistant with a 3D avatar and grew into a desktop companion, built in AI-assisted sessions with Claude Code.

| Stage | What changed |
|---|---|
| **1. Study assistant** | Tauri app, local voice pipeline, screen reading, flashcards |
| **2. Anime companion** | Transparent window, smart click-through, hand-coded 2D anime rig |
| **3. 3D avatars** | Support for bone-rigged `.glb` anime models |
| **4. Personality** | Natural Kokoro voice, Study and Chat modes, web search, conversations she starts |
| **5. Livelier** | Moving eyes, mouse-following gaze, breathing |
| **6. Yuki 0.3** | Renamed from Lumi, full bug audit, new documentation |
| **7. Yuki 0.4** | One 3D character, friend-style Chat mode, public installer |

The whole story, including what went wrong: **[docs/HOW_IT_WAS_MADE.md](docs/HOW_IT_WAS_MADE.md)**

## 📁 Project structure

```
├── src/                  React + TypeScript interface
│   ├── app/              layout, state, click-through regions
│   ├── avatar/           3D engine and face-bone rig
│   ├── brain/            intent router, orchestrator, calculator
│   ├── voice/            microphone, voice detection, speech queue
│   └── ui/               chat, study tools, settings, dialogs
├── src-tauri/            Rust backend
│   ├── src/              AI, voice, OCR, database, automation
│   └── helpers/          Kokoro voice helper (C source + exe)
├── scripts/              release build, profiler
└── docs/                 documentation
```

## 🧪 Tests

```powershell
npm test
cargo test --manifest-path src-tauri\Cargo.toml
```

## 🩹 Troubleshooting

| Problem | Fix |
|---|---|
| Can't see her | Tray icon → **Reset position** |
| Clicks pass through her | Tray icon → **Toggle click-through** |
| She doesn't answer questions | Start Ollama and check **Settings → AI model** |
| She can't hear you | Check that the mic isn't off and the speech model is installed |
| "Windows protected your PC" | The installer isn't code-signed: **More info → Run anyway** |

## 📖 Documentation

| Document | What's inside |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | Diagrams, modules, data flow, safety design |
| [AI models](docs/MODELS.md) | Every model, its size, why it was chosen, its licence |
| [How it was made](docs/HOW_IT_WAS_MADE.md) | The development story and lessons learned |
| [Performance](docs/PERFORMANCE.md) | Measured CPU, memory and latency |

## ⚖️ Licence

The code is [MIT licensed](LICENSE). The character model is CC BY 4.0; see [CREDITS.md](CREDITS.md).

---

<div align="center">

**Made with 💜 by [itz-naman007](https://github.com/itz-naman007)**

*If Yuki made you smile, give her a ⭐*

</div>
