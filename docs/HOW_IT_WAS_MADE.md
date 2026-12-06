# 🛠️ How Yuki was made

[← README](../README.md) · [Architecture](ARCHITECTURE.md) · [Models](MODELS.md) · [Performance](PERFORMANCE.md)

## The idea

A study helper you can talk to, that can see what you're stuck on, and that doesn't need a subscription or a powerful PC. Then it became something friendlier: a character who lives on your desktop.

The project was built in AI-assisted sessions: the ideas, direction and feedback came from its owner, and the code was written with [Claude Code](https://claude.com/claude-code).

## Timeline

```mermaid
timeline
    title From Lumi to Yuki
    Study assistant : Voice pipeline : Screen reading : Flashcards
    Anime companion : Transparent window : 2D anime rig
    3D avatars : Bone-rigged GLB models
    Personality : Kokoro voice : Chat mode : Web search
    Livelier : Eye movement : Mouse-following gaze
    Yuki 0.3 : New name : Bug audit : Documentation
    Yuki 0.4 : One 3D character : Friend-style Chat mode : Public installer
```

## Built step by step

### 1. The shell
**Tauri** instead of Electron: it uses the browser engine already in Windows, so the program itself is only about 12 MB.

### 2. Ears and voice
Whisper starts for each sentence and exits, so it costs nothing while idle. The voice engine stays loaded between sentences because loading it is the slow part. Long answers are split into sentences, and the first plays while the rest are still being written.

### 3. A brain that avoids thinking
A language model is slow for "mute" or "what is 18% of 450". The router handles those with plain rules, and the model only sees questions that need it.

### 4. Eyes
Sharing a window captures a picture, Windows OCR turns it into text, and a filter keeps the relevant lines: an error message and the code around it, for example.

### 5. A body
Live2D was considered, but its runtime and models carry their own licences. The first companion was drawn in code as about 25 SVG layers instead. Animating SVG directly is expensive, so each layer was turned into a bitmap once and moved on a canvas. Version 0.4 replaced it with a single 3D character whose face bones are animated live.

### 6. A presence
The hard part of a transparent window is the mouse: clicks on empty space must reach the app behind. A background thread checks whether the cursor is over her.

### 7. A personality
Chat mode has its own prompt, can use its own model, and has "free will": now and then she starts a conversation, but never while you're talking, she's busy or she's hidden.

## Problems and what fixed them

| Problem | Fix |
|---|---|
| A video playing nearby was transcribed and answered | Wake name, voice-length check, fragment filter |
| The avatar kept rendering while minimised | Follow the window state instead of the browser's "visible" flag |
| Whisper wrote Hindi in Urdu script | Romanised Hinglish example prompt |
| Small models called the user "Yuki" | Clearer prompt plus a filter on replies |
| Newer sherpa-onnx skipped unknown words | Stay on 1.13.x, which has a pronunciation fallback |

## The 0.3 bug audit

**Backend**
- A malformed PDF could crash the whole app
- "Stop" did nothing until the model produced its first word
- Opening the app twice ran two copies that fought over hotkeys
- Two quick sentences could overwrite each other's recording
- Kokoro voices were reported as missing when no Piper voice was installed
- Text files with Windows line endings were split badly, and re-importing duplicated them
- Anthropic requests sent a temperature that current models reject
- Cached answers ignored a changed personality
- Alt+F4 ignored the "hide to tray" setting

**Interface**
- She could keep talking after being interrupted
- The status could stick on "Listening…" or "Got it…"
- Hindi-script replies were never spoken
- "Yuki, mute" went to the language model instead of muting
- "Expand" and "compact" commands did nothing
- Resizing on a left-hand second monitor moved her to the main one
- Tall anime hair was cut off at the top of 3D avatars
- A broken 3D model left an empty window
- A failed microphone start blocked the next attempt

## Lessons

1. **Small models need help.** Good context and rules matter more than size on a laptop.
2. **Perceived speed beats real speed.** Speaking the first sentence early feels faster than finishing early.
3. **Interruptions are the hard part of voice.** Every async step must know it may already be out of date.
