# ⚡ Performance

[← README](../README.md) · [Architecture](ARCHITECTURE.md) · [Models](MODELS.md) · [How it was made](HOW_IT_WAS_MADE.md)

> These are historical measurements of the first version (then called Lumi, with the 3D avatar as default). They were not repeated for 0.3.

Measured on 2026-12-01 on the development machine: i5-12500H (16 threads), 15.7 GB RAM, Iris Xe + RTX 3050, Windows 11. Release build. The WebView2 renders on the GPU Windows assigns (Iris Xe under "low-power"). CPU figures include **all** of Yuki's processes, i.e. `yuki.exe` plus its WebView2 children, measured with `scripts/perf.ps1` over 30 s.

## Idle cost

| State | CPU (% of one core) | CPU (% of machine) | Private memory | Working set |
|---|---|---|---|---|
| Idle, 3D avatar, normal quality (10 fps) | 7.5 % | 0.47 % | 295 MB* | 584 MB* |
| Idle, 3D avatar, low-performance mode (6 fps, 0.75× resolution, no AA) | 2.2 % | 0.14 % | 188 MB | 464 MB |
| Idle, 2D avatar (up to 0.3) | 0.47 % | 0.03 % | 185 MB | 466 MB |
| Idle, avatar hidden | 0.10 % | 0.01 % | 183 MB | 465 MB |
| Minimised, 3D avatar (after fix) | 0.36 % | 0.02 % | 186 MB | 420 MB |
| Minimised, 3D avatar (before fix) | 6.2 % | 0.39 % | 196 MB | 480 MB |

\* This sample included a warm Piper process (89 MB private), which is released automatically after 60 s of silence.

Notes:
* The baseline memory is WebView2 (six to seven Chromium processes). Yuki's own Rust process is small. Working set counts pages shared between those processes, so private memory is the better number to compare.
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
| `yuki.exe` (release, LTO, stripped) | 8.5 MB |
| NSIS installer | 3.3 MB |
| `avatar.glb` (generated) | 255 KB, ~8.4k triangles |
| UI bundle | 382 KB JS (123 KB gzip) + 29 KB CSS. The 3D engine (623 KB) is loaded only when the 3D avatar is shown |
| Engines downloaded on demand | whisper bin 9 MB, tiny.en 31 MB / base.en 57 MB, Piper 22 MB + voice 63 MB |
