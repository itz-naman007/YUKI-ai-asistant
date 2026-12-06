# 🤖 AI models

[← README](../README.md) · [Architecture](ARCHITECTURE.md) · [How it was made](HOW_IT_WAS_MADE.md) · [Performance](PERFORMANCE.md)

Yuki combines existing models; none were trained or fine-tuned for this project. Her personality comes from prompts. Model files are downloaded on request and are not stored in this repository.

## 🧠 Thinking: language models

| Model | Download | Used for |
|---|---|---|
| **Qwen2.5 1.5B** (`qwen2.5:1.5b`) | about 1 GB | Default for every answer |
| **Qwen2.5 3B** (`qwen2.5:3b`) | about 1.9 GB | Hard questions with auto-escalate on; recommended for Chat mode |
| Vision model, e.g. `qwen2.5vl:3b` | varies | Optional, for diagrams |

**Why Qwen2.5?** The 1.5B model is small enough for an ordinary laptop. The 3B model stays in character noticeably better.

| Setting | Default |
|---|---|
| Temperature | 0.4 (not sent to Anthropic) |
| Longest answer | 600 tokens |
| Prompt budget | 2,200 tokens |
| Turns remembered | 6 |

| Provider | Examples |
|---|---|
| Ollama (local) | Any model you have pulled |
| OpenAI-compatible | OpenAI, Groq, OpenRouter, LM Studio, llama.cpp server |
| Anthropic | Claude |
| Off | Commands, maths, notes and OCR still work |

## 👂 Hearing: Whisper

Speech is transcribed by [whisper.cpp](https://github.com/ggml-org/whisper.cpp) with 5-bit quantised models.

| Model | Best for |
|---|---|
| `tiny.en` (31 MB) | Slow PCs |
| **`base.en`** (57 MB) | **Default.** Good English |
| `base` (57 MB) | Hindi and Hinglish |
| `small.en` (about 190 MB) | Most accurate English |
| `small` | Best Hinglish |

**The Hinglish trick.** Small Whisper models often write Hindi in Urdu script. Yuki decodes as Hindi with a romanised Hinglish example prompt, which gives Latin-script Hinglish and leaves English as English.

Voice activity detection is a simple energy detector, not a neural model.

## 🗣️ Speaking

| Engine | Download | Character |
|---|---|---|
| **Piper** `en_US-hfc_female-medium` | about 85 MB | **Default.** Light and fast |
| **Kokoro-82M** (multi-lang v1.0) | about 360 MB | Most natural; includes anime-style voices |
| Piper `hi_IN-priyamvada-medium` | about 63 MB | Hindi |
| Windows voice | none | Fallback |

Kokoro runs through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 1.13.8 with a small C helper, [`yuki-kokoro.c`](../src-tauri/helpers/yuki-kokoro.c), that keeps the model loaded.

| Kokoro voice | Speaker ID |
|---|---|
| Aiko (anime girl) | 37 |
| Gongitsune (storyteller) | 38 |
| Nezumi (playful) | 39 |
| Tebukuro (gentle) | 40 |
| Sky (young, bright) | 10 |
| Bella (warm) | 2 |
| Nicole (soft) | 6 |

**The anime voice style** synthesises speech slower and plays it faster. Pitch rises and the pace stays natural.

## 👁️ Seeing

| Method | When |
|---|---|
| Windows OCR | Always tried first |
| Tesseract | If Windows OCR fails and Tesseract is installed |
| Vision model | Only if you set one and allow screenshots |

## 📜 Licences

Check these yourself before redistributing anything or using it commercially.

| Component | Licence |
|---|---|
| Qwen2.5 1.5B | Apache 2.0 |
| Qwen2.5 3B | Qwen Research License (**non-commercial**) |
| Whisper, whisper.cpp | MIT |
| Kokoro-82M, sherpa-onnx | Apache 2.0 |
| Piper (`rhasspy/piper`) | MIT; bundles espeak-ng (GPL-3.0). Each voice has its own model card |
| 2D characters and `avatar.glb` | Made for this project |

Custom 3D models belong to their creators and are not part of this repository.
