# Lumi: your anime desktop companion

An anime girl who lives on your Windows desktop. Talk to her, study with her, or just chat. She runs on your own PC.

---

## ▶ How to open the app

**Option 1: Run it directly (this PC)**

Double-click:

```
release\Lumi\Lumi.exe
```

Tip: right-click `Lumi.exe` → **Send to → Desktop (create shortcut)** so you can start her from your desktop.

**Option 2: Install it (this PC or a friend's PC)**

Run `release\Lumi_0.2.0_x64-setup.exe`. It installs for the current user only, so no admin rights are needed. Lumi then appears in the Start menu.
If Windows shows "Windows protected your PC", click **More info → Run anyway** (the app isn't code-signed).

To close her completely: hover over her → **✕**, or right-click the tray icon → **Quit Lumi**.

---

## First-time setup (on a new PC)

1. **Voice and speech recognition.** Open **Settings → Voice** and click **Install** for speech recognition and the voice (a one-time download). For the anime voice, pick **✨ Aiko** and click **Get** (≈ 360 MB).
2. **AI answers.** Install [Ollama](https://ollama.com), then run:
   ```
   ollama pull qwen2.5:1.5b
   ollama pull qwen2.5:3b
   ```
   1.5B handles study answers; 3B handles Chat mode (it follows her personality better).
3. **Optional: live internet info.** Get a free key from [tavily.com](https://tavily.com) and paste it in **Settings → Live info**.

Without Ollama she still handles commands, maths, screen reading and note search.

---

## Using her

| Do this | What happens |
|---|---|
| **Hover** over her | Her control bar appears |
| **Tap** the mic | She listens until you stop talking, then replies |
| **Hold** the mic (or **Ctrl+Shift+Space**) | Push-to-talk |
| Say **"Yuki, …"** | Hands-free talking (when hands-free is on) |
| **Mic-off** button | Turns the microphone completely off |
| **Book / heart** button | Switch between **Study** and **Chat** mode |
| **Screen** button | Share a window or screen so she can see it |
| **Drag** her | Move her anywhere |
| **Corner grip** (top-left) or **Ctrl + scroll** | Resize her |
| **Double-click** her | Open or close the chat panel |
| **Ctrl+Alt+X** | Emergency stop: speech, AI and typing |

### Two modes
- **Study**: a patient tutor. Explains concepts, debugs code on your screen, makes flashcards and notes, gives hints before answers.
- **Chat**: Yuki, your affectionate girlfriend companion. She also talks on her own and comments on your shared screen.

### Useful things to say
"explain this error" (with screen shared) · "make flashcards about photosynthesis" · "review my flashcards" ·
"what is 18% of 450" · "type the answer" · "copy the code" · "search the web for …" · "chat mode" / "study mode" · "mic off"

---

## Settings you may want
- **Settings → AI**: her name, Chat personality, Chat model, "talks on her own", screen reactions
- **Settings → Voice**: voice, voice style (Anime / Natural), volume, speed, speech model, hands-free, microphone
- **Settings → Avatar**: 2D or 3D model, size, always-on-top, click-through, reset position
- **Settings → Performance**: low-resource mode for slower PCs

## Troubleshooting
| Problem | Fix |
|---|---|
| Can't see her | Tray icon → **Reset position** |
| Clicks pass through her | Tray icon → **Toggle click-through** |
| She doesn't answer questions | Start Ollama (tray icon) and check Settings → AI → model |
| She can't hear you | Check the mic isn't switched off ("Mic off" label) and the speech model is installed |
| Push-to-talk hotkey doesn't work | Another app may use it; the active key is shown when you hover over the mic |

Your data (chats, settings, models, voices) is stored only on this PC in `%LOCALAPPDATA%\com.lumi.studycompanion`.

---

## For developers

```powershell
npm install
npm run tauri dev                              # run from source
powershell -File scripts\build-release.ps1     # build the shareable installer (strips personal paths, verifies)
npm test                                       # frontend tests
cd src-tauri; cargo test                       # backend tests
```

The first build after cleaning takes ~5 minutes; it needs Rust (MSVC) and VS Build Tools.
The build output lands in `src-tauri\target\release\` (copy `lumi.exe` and `helpers\` into `release\Lumi\`).

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/COMPANION_UPGRADE.md](docs/COMPANION_UPGRADE.md) · [docs/PERFORMANCE.md](docs/PERFORMANCE.md)
