# Performance and test results

Measured on 2026-12-01 on the development machine: i5-12500H (16 threads), 15.7 GB RAM, Iris Xe + RTX 3050, Windows 11. Release build. The WebView2 renders on the GPU Windows assigns (Iris Xe under "low-power"). CPU figures include **all** of Lumi's processes, i.e. `lumi.exe` plus its WebView2 children, measured with `scripts/perf.ps1` over 30 s.

## Idle cost

| State | CPU (% of one core) | CPU (% of machine) | Private memory | Working set |
|---|---|---|---|---|
| Idle, 3D avatar, normal quality (10 fps) | 7.5 % | 0.47 % | 295 MB* | 584 MB* |
| Idle, 3D avatar, low-performance mode (6 fps, 0.75× resolution, no AA) | 2.2 % | 0.14 % | 188 MB | 464 MB |
| Idle, 2D avatar | 0.47 % | 0.03 % | 185 MB | 466 MB |
| Idle, avatar hidden | 0.10 % | 0.01 % | 183 MB | 465 MB |
| Minimised, 3D avatar (after fix) | 0.36 % | 0.02 % | 186 MB | 420 MB |
| Minimised, 3D avatar (before fix) | 6.2 % | 0.39 % | 196 MB | 480 MB |

\* This sample included a warm Piper process (89 MB private), which is released automatically after 60 s of silence.

Notes:
* The baseline memory is WebView2 (six to seven Chromium processes). Lumi's own Rust process is small. Working set counts pages shared between those processes, so private memory is the better number to compare.
* The minimised case exposed a bug: WebView2 keeps the page "visible" when the window is minimised. The avatar now listens to the window's minimise state and stops rendering completely.
* No timers, polling or capture loops run while idle. The only periodic task is a 20 s check that frees an idle Piper process. Lecture capture runs only while you have turned it on, and shows a visible indicator.

## Active cost

| Operation | Time | Memory while active |
|---|---|---|
| whisper.cpp tiny.en, 3 s utterance, 4 threads | 0.57–0.68 s (incl. model load) | 144 MB peak, freed on exit |
| whisper.cpp base.en, 3 s utterance, 4 threads | 0.91–1.0 s | 211 MB peak, freed on exit |
| Piper first sentence (cold: spawns process + loads voice) | 0.65 s | 89 MB private while warm |
| Piper next sentence (warm) | 0.15 s | — |
| Screen capture, 1920×1080 display | 23–72 ms | full frame held only until released |
| Windows OCR, 1920×1080 | 82–251 ms | transient |
| LLM, qwen2.5:1.5b via Ollama, short answer | 0.5–1.1 s total (213–559 prompt tokens) | Ollama's own process (~1.5–2 GB) |
| Cached repeat question | ~0 ms, 0 tokens | — |
| Voice question → first spoken audio (LLM + first sentence TTS) | ≈ 2.2 s | — |

## Token economy, observed

| Request | Path | Prompt tokens |
|---|---|---|
| "what is 18% of 450" | local calculator | 0 |
| "switch to coding mode", "hello" | local commands / rules | 0 |
| "Explain recursion in two short sentences." | LLM | 213 |
| Same question again | response cache | 0 |
| "Give a tiny Python example of it." (follow-up) | LLM with pruned history | 305 |
| "Why is this code giving an error?" with a shared Notepad window | OCR → relevant lines → LLM | 559 |

The hard prompt budget (default 2,200 tokens) is enforced in `llm/context.rs` and covered by unit tests.

## Sizes

| Artifact | Size |
|---|---|
| `lumi.exe` (release, LTO, stripped) | 8.5 MB |
| NSIS installer | 3.3 MB |
| `avatar.glb` (generated) | 255 KB, ~8.4k triangles |
| UI bundle | 382 KB JS (123 KB gzip) + 29 KB CSS. The 3D engine (623 KB) is loaded only when the 3D avatar is shown |
| Engines downloaded on demand | whisper bin 9 MB, tiny.en 31 MB / base.en 57 MB, Piper 22 MB + voice 63 MB |

## Functional tests that were actually run

Automated:
* `npm test`: 24 tests (router intents, calculator, speech chunker, markdown stripping, screen classification, relevance extraction under budget, lecture de-duplication, flashcard parsing).
* `cargo test`: 11 tests (SQLite schema, history, cache, usage, Leitner review, **Windows OCR reading a rendered image**, **Credential Manager round-trip**, context pruning and summary, cache-key and standalone detection, FTS5 import and search, whisper output cleanup, SSE line buffering).

End-to-end in the running app (driven through the WebView2 DevTools protocol):
* The local layer answered maths, commands and greetings with no LLM call.
* A real Ollama answer streamed; the cache hit returned 0 tokens; a follow-up resolved "it" from history.
* Shared a Notepad window containing a Python `KeyError`. OCR read the traceback, classified it as `error`, and the model named the missing `"chemistry"` key.
* Typing into Notepad by window handle landed at the cursor (checked through UI Automation). Typing **aborted** when focus moved to another window, and **aborted** on emergency stop.
* The in-app engine installer downloaded and installed whisper.cpp, tiny/base models, Piper and the voice.
* Piper TTS → 16 kHz resample → the app's WAV encoder → whisper STT round-trip came back with the correct text.
* Spoken answer pipeline: status went thinking → speaking, the first audio played at about 2.2 s, and lip-sync levels reached the avatar.
* A real person spoke into the microphone during testing; the app transcribed it ("Where's your voice? I can't hear you.") and replied.

Not verified by automation: how the voice sounds through the speakers, on-screen visual quality beyond screenshots, the NSIS installer run (it was built, not installed), and behaviour on a genuinely low-end PC. The low-end figures in ARCHITECTURE.md §8 are estimates scaled from the measurements above.
