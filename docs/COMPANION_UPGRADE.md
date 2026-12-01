# Anime companion upgrade (v0.2)

This upgrade turns Lumi from a chat window into a transparent anime desktop companion. It was built on the existing code: no features were removed, and no framework migration was needed.

## 1. Assessment of the existing prototype

| Area | Before | Decision |
|---|---|---|
| Desktop framework | Tauri 2 (Rust + WebView2), window already `transparent`, `decorations: false`, `shadow: false` | **Keep.** Tauri's native transparency is genuine (per-pixel alpha in WebView2). Only the UI drew an opaque panel |
| Frontend | React 19 + TypeScript + Tailwind 4, zustand store | Keep. The new UI reuses chat, study, settings and usage panels |
| Avatar | Chibi 3D GLB, Three.js with an FPS governor | Replaced as the **default** by a 2D anime rig. The 3D engine stays as an option for custom GLB models |
| Voice | whisper.cpp per utterance, Piper persistent process, AudioWorklet VAD, amplitude lip sync | Keep the pipeline. Female default voice, Hindi voice, volume, multilingual STT, hands-free noise filter |
| LLM | Hybrid router → Ollama / OpenAI-compatible / Anthropic | Keep. The fixed tutor prompt became a configurable persona |
| Screen / OCR / typing | xcap + Windows OCR, verified-target typing | Keep unchanged (re-verified after the upgrade) |
| Database | SQLite settings blob, history, cache, cards, FTS | Keep. Settings gain v2 fields with a one-time migration |

### Why not Live2D?

Live2D Cubism needs the proprietary Cubism Core runtime, which you must download yourself after accepting Live2D's licence, plus a model whose licence allows your use. Sample models carry their own terms. OpenAmika uses Live2D, but its assets can't be copied into this project. The lightweight route the brief allows is a **layered 2D character**, built here as an original SVG rig:

* No licence to accept, nothing to download, and it's crisp at any size.
* It runs on any integrated GPU: a few transform updates per frame, at 12 fps when idle and 0 fps when hidden.
* It's swappable. `AvatarView` picks a driver (`anime`, `3d`, `off`), and characters are palettes in `src/avatar/anime/characters.ts`. A Live2D driver can be added later as another component exposing the same `setState / setExpression / level` inputs.

## 2. What changed

### Window (Phase 2)
* Companion mode: the window holds only the character. HTML and body are transparent, there's no title bar or border, and Windows 11 draws no shadow.
* **Smart click-through** (`src-tauri/src/companion.rs`): the UI reports the character's silhouette boxes and any open panel (`data-hit`). A small thread checks the cursor 16× per second while visible, using direct Win32 calls (`GetCursorPos`, `GetWindowRect`). It costs 0.05% of a core; the first version used Tauri window calls and cost 2.6%. While hidden it checks only 2× per second. Over transparent pixels the window ignores the mouse, so clicks reach the app behind. Over Lumi or a panel it catches the mouse. The same check emits hover events that show the floating controls.
* Dragging: press and drag on her. Click pins the controls; double-click toggles study mode; Ctrl + scroll resizes (0.6×–1.6×).
* Position is remembered (saved 600 ms after a move, restored at start only if still on a connected monitor), and the window starts hidden until positioned, so there's no flicker.
* Always-on-top toggle, minimize, hide/exit button, and a tray icon (show/hide, toggle click-through, reset position, quit).

### Anime avatar (Phases 3–4)
`src/avatar/anime/AnimeSvg.tsx` and `rig.ts`:
* About 25 animated layers: back hair, body, ribbon, head, facial features (parallax), front hair, two side locks, an ahoge, cat-ear headphones with a state LED, eyes (sclera, iris, highlights, lids), brows, and mouth/tongue.
* Idle motion: breathing, slow head turns with parallax, hair sway, blinking at 2.2–6 s with occasional double blinks, eye saccades.
* Expressions: neutral, happy (^^ eyes, sparkles), listening (attentive tilt), thinking (looks up, thought bubble), confused (? and sweat drop), surprised (!), explaining, sad.
* The state comes from the voice engine (idle / listening / thinking / speaking). The expression comes from a timed override chosen by cheap keyword rules on her reply: praise → happy, uncertainty → confused, errors → sad. A barge-in during speech shows a quick surprised look, then listening.
* Lip sync is driven by audio amplitude from an `AnalyserNode` placed before the volume control, so it works at any volume. The mouth closes fully when speech ends.
* **Rendering: pre-rasterised layer bitmaps on a canvas** (`canvasRenderer.ts`). The SVG is the source art. At load, on resize, and when the character changes, each of 25 layers is rasterised once and cropped to its visible pixels (0.77 MB in total). Each frame then composites those bitmaps with the rig's transforms and draws just two tiny vectors: the mouth and the iris clip. That takes **0.87 ms** of JavaScript per frame. The first version re-rendered the SVG every frame and cost 26% of a CPU core at idle; the bitmap renderer brought that down to 8%. If canvas set-up fails, the live SVG is used as a fallback.
* Frame rates: 12 fps idle (configurable 4–30), 20 listening, 16 thinking, 24 speaking. Nothing renders when hidden, minimised or in the tray. Low-resource mode cuts every rate by a third and renders at 0.75× resolution.
* Three original presets: Lumi (violet), Sora (honey), Yuki (silver).

### Female voice (Phase 5)
Piper's English single-speaker voices are all about 63 MB; there's no smaller variant. Each candidate was scored by synthesizing a tutoring sentence and having whisper transcribe it:

| Voice | Words recognised | Pace |
|---|---|---|
| **en_US-hfc_female-medium (default)** | 32/32 | 175 wpm |
| en_US-kristin-medium | 32/32 | 157 wpm |
| en_GB-jenny_dioco-medium | 31/32 | 166 wpm |

* Optional higher quality: `en_GB-cori-high` (114 MB), downloaded only if you pick it in Settings → Voice.
* Hindi: `hi_IN-priyamvada-medium` (female). It's used automatically for Devanagari sentences, and both voices can be warm at once.
* Volume, speed, voice selection and a **Test voice** button are in Settings. The Windows voice fallback prefers female voices (Aria, Jenny, Zira).
* No cloud TTS is required.

### Conversation (Phase 6)
* Unchanged: push-to-talk, hands-free VAD, barge-in, streaming sentence-by-sentence speech.
* New: hands-free protection against background audio. During testing, a video playing on the PC was transcribed and answered by the LLM ("In this episode, I will see you in the next video."). Three layers now prevent that:
  1. The VAD needs at least ~0.5 s of clearly voiced audio.
  2. 1–2 word fragments that aren't commands are dropped.
  3. **Wake name (on by default):** in hands-free mode Lumi answers only when addressed as "Lumi" (several Whisper spellings are accepted), or within 20 s after her last reply so follow-ups flow naturally.

  Push-to-talk is never filtered.
* New: multilingual speech recognition (`base`, 57 MB, optional). Small Whisper models write Hindi in Urdu script, and non-ASCII prompts can't be passed to whisper-cli on Windows. Lumi decodes as Hindi with a **romanised Hinglish prompt**. Measured results: Hindi speech came back as romanised Hinglish ("Namaste! Aaj hum binary search tree ke baare mein padhenge."), and English stays exact English.

### UI (Phase 7)
* **Companion mode**: the character, a speech bubble showing what she's saying (fades after 9 s, click to open the conversation), floating controls on hover (mic, type, screen share, study mode, settings, mute, minimize, exit), a quick text input, and always-visible privacy chips (mic live, screen shared, lecture capture).
* **Study mode**: a semi-transparent glass panel beside her (Chat · Study · Settings · Usage, plus the study-mode selector). The window grows to the left, so she doesn't move.
* New settings: wake name for hands-free, character, avatar type, size, always-on-top, click-through, reset position; English and Hindi voice pickers with download, test voice, volume, language, STT model; mode, controls visibility, close behaviour; low-resource mode, idle FPS; persona prompt.

### Persona
`settings.persona` (Settings → AI). When empty, Lumi uses the built-in friendly, patient, slightly playful tutor persona. That persona covers programming, maths, AI/ML, DSA, debugging, PDFs, revision and assignments, and replies in Hinglish when you write Hinglish.

## 3. Data safety
* Code baseline committed as `7c68987` on branch `anime-companion` before any change.
* Database backed up to `%LOCALAPPDATA%\com.lumi.studycompanion\lumi.backup-2026-12-01-pre-anime.db` (38 messages) with SQLite's online backup API.
* Settings migration v1 → v2 runs once. It switches the avatar, voice (only if it was the old Lessac default) and mode, and keeps every other value. This is covered by a unit test and was verified on your real settings: provider, level and history unchanged.

## 4. New dependencies
* Tauri feature `tray-icon`, which is part of Tauri itself. No new npm packages or Rust crates were added.
* Optional downloads (only when chosen): the Hindi voice (63 MB, installed), the multilingual whisper `base` (57 MB, installed for testing) and extra English voices (63–114 MB each).

## 5. Measurements (release build, i5-12500H, Iris Xe driving the WebView)

Measured with `scripts/perf.ps1 -Detail`, over all Lumi processes (lumi.exe plus the WebView2 children):

| State | CPU, % of one core | CPU, % of machine | Private memory |
|---|---|---|---|
| Companion idle, 12 fps (bitmap renderer) | 8.2 % | 0.51 % | 230–330 MB (see note) |
| Companion idle, low-resource (8 fps, 0.75× res) | 4.1 % | 0.26 % | ~280 MB |
| Study mode idle | 9.8 % | 0.61 % | ~320 MB |
| Speaking animation (measured at 30 fps; now capped at 24) | 21 % | 1.3 % | n/a |
| Minimised / in tray | 0.3 % | 0.02 % | n/a |
| Avatar paused (baseline: WebView + click-through thread) | 2.6 % | 0.16 % | ~230 MB |
| Per-frame draw cost (in page) | 0.87 ms avg, 1.5 ms max | | layer bitmaps 0.77 MB |

Note: memory ranges depend on whether a Piper voice was still warm (≈89 MB, freed after 60 s of silence).

Comparison with the first anime build, which re-rendered the SVG every frame: idle went from 26% to 8.2% of one core, and Lumi's own process from 2.6% to 0.05%.

Active engines (measured earlier, unchanged): whisper tiny.en 144 MB / base.en 211 MB peak (exits after each utterance), multilingual base ≈ 1.8 s per utterance, Piper 89 MB per warm voice (at most two warm).

**For an 8 GB RAM, integrated-GPU PC:** the app itself needs ~0.3 GB. With `qwen2.5:1.5b` in Ollama (~1.5–2 GB while loaded), the total stays under ~2.5 GB. Recommended settings there: low-resource mode, tiny.en, push-to-talk or hands-free with the wake name. Hands-free with constant background speech costs CPU, because every detected utterance is transcribed.

Caveat: these figures come from this development PC (12-core i5-12500H, 16 GB). I have not run Lumi on an actual 8 GB / integrated-GPU machine, so per-core percentages there will be higher, roughly in proportion to single-core speed.

## 6. Custom 3D model support (bone-rigged anime models)

`src/avatar/boneRig.ts` adds support for anime GLB models whose faces are driven by bones rather than blendshapes, such as Blender Auto-Rig Pro exports from Sketchfab. The first model used was `mahiro.glb` (24 MB, 817 bones, 309k triangles). Lumi keeps its own copy at `%LOCALAPPDATA%\com.lumi.studycompanion\avatars\`. On load, the rig:

* **Prepares the model.** Scenery (platform, wall, blackboards) is removed using the original glTF mesh names; scene nodes are just `Object_N`, so names come from the parser associations. Legwear, which is never in frame, is hidden.
* **Uses unlit materials.** Exports like this are "shadeless": the texture sits in the emissive slot and the base colour is black. Lumi renders that emissive texture or colour directly.
* **Shrinks textures.** 4K textures are reduced to 1024 px (768 in low-resource mode). Private memory went from **1.8 GB → 372 MB**.
* **Plays the model's own animations.** The rest pose ("Idel", which brings the arms down) is applied, and the 10 s "Breath" hair-sway loop plays.
* **Drives the face from Lumi's state.** Calibrated visually against the model:
  * jaw bone → mouth (lip-sync), +X 0.24 rad
  * deform eyelid bones `eyelid_top.l/r` → blink, −X 0.62 rad. The `c_` controller bones don't deform after export.
  * lip-corner bones → subtle smile (stronger values distort this model's small mouth)
  * head and neck bones → nods, turns and tilts
  * Eye bones don't deform this mesh, so gaze is expressed through head turns.
* **Low-resource mode** hides the inverted-hull outline meshes, which halves the triangles (138k drawn).
* **Fix:** the release CSP now allows `blob:` and `data:` in `connect-src`. three.js fetches embedded GLB textures from blob URLs; without this the model rendered white in release builds only.

Measured (release build, same PC as §5):

| State | CPU, % of one core | Private memory |
|---|---|---|
| Idle, normal | 9.7 % | 372 MB |
| Idle, low-resource | 9.4 % | ~250 MB (before the texture fix; lower now) |
| Speaking | 21.6 % | 365 MB |

Render time is 1.6 ms per frame, with 71 draw calls.

To use another model: Settings → Avatar → *Custom 3D avatar (.glb)*. Models with ARKit/VRM blendshapes use the blendshape path; bone-rigged Auto-Rig Pro models use the bone path.

Licence note: this is a fan-made model of a character from *Onii-chan wa Oshimai!*, downloaded from Sketchfab. It is fine for private use. Do not redistribute it with the app.
