import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../app/store";
import { api, type Settings } from "../lib/ipc";
import { updateSettings, refreshEngines } from "../brain/assistant";
import { speaker, VOICE_SAMPLES } from "../voice/speaker";
import { CHARACTERS } from "../avatar/anime/characters";
import { Icon } from "./icons";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[13px]">{label}</div>
        {hint && <div className="text-[11px] leading-snug text-faint">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-4 rounded-2xl px-4 py-2 glass">
      <h3 className="pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted">{title}</h3>
      <div className="divide-y divide-line">{children}</div>
    </section>
  );
}

function useField<K extends keyof Settings>(k: K): [Settings[K], (v: Settings[K]) => void] {
  const v = useStore((s) => s.settings![k]);
  return [v, (nv) => void updateSettings({ [k]: nv } as Partial<Settings>)];
}

function Toggle<K extends keyof Settings>({ k }: { k: K }) {
  const [v, set] = useField(k);
  return <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked as Settings[K])} />;
}

function Text<K extends keyof Settings>({ k, w = "w-48", placeholder }: { k: K; w?: string; placeholder?: string }) {
  const [v, set] = useField(k);
  const [local, setLocal] = useState(String(v ?? ""));
  useEffect(() => setLocal(String(v ?? "")), [v]);
  return <input className={w} value={local} placeholder={placeholder} onChange={(e) => setLocal(e.target.value)} onBlur={() => set(local.trim() as Settings[K])} />;
}

function Num<K extends keyof Settings>({ k, min, max, step = 1 }: { k: K; min: number; max: number; step?: number }) {
  const [v, set] = useField(k);
  return (
    <>
      <input type="range" min={min} max={max} step={step} value={Number(v)} onChange={(e) => set(Number(e.target.value) as Settings[K])} className="w-28" />
      <span className="w-10 text-right text-xs tabular-nums text-muted">{Number(v)}</span>
    </>
  );
}

function Select<K extends keyof Settings>({ k, options, bool }: { k: K; options: [string, string][]; bool?: boolean }) {
  const [v, set] = useField(k);
  return (
    <select value={String(v)} onChange={(e) => set((bool ? e.target.value === "true" : e.target.value) as Settings[K])}>
      {options.map(([val, label]) => (
        <option key={val} value={val}>
          {label}
        </option>
      ))}
    </select>
  );
}

function EngineInstaller() {
  const engines = useStore((s) => s.engines);
  const s = useStore((s) => s.settings!);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const install = async (components: string[]) => {
    for (const c of components) {
      setBusy(c);
      try {
        await api.enginesInstall(c, (e) => {
          if (e.event === "progress")
            setProgress(`${e.file}: ${(e.received / 1048576).toFixed(1)}${e.total ? ` / ${(e.total / 1048576).toFixed(1)}` : ""} MB`);
          else if (e.event === "extracting") setProgress(`Extracting ${e.file}…`);
        });
      } catch (err) {
        useStore.getState().showToast(`Install failed: ${err}`);
        break;
      }
    }
    setBusy(null);
    setProgress("");
    speaker.resetFallback();
    await refreshEngines();
  };
  if (!engines) return null;
  const sttOk = engines.whisperBin && engines.whisperModel;
  const ttsOk = engines.piperBin && engines.piperVoice;
  const sttParts = [!engines.whisperBin && "whisper-bin", !engines.whisperModel && `whisper-model:${s.sttModel}`].filter(Boolean) as string[];
  const ttsParts = s.piperVoice.startsWith("kokoro") ? ["kokoro"] : [!engines.piperBin && "piper-bin", !engines.piperVoice && `piper-voice:${s.piperVoice}`].filter(Boolean) as string[];
  const Status = ({ ok }: { ok: boolean }) => (
    <span className={`rounded-full px-2 py-0.5 text-[11px] ${ok ? "bg-teal/15 text-teal" : "bg-amber/15 text-amber"}`}>{ok ? "Installed" : "Not installed"}</span>
  );
  return (
    <>
      <Row label="Speech recognition (whisper.cpp)" hint={`Runs locally. ${s.sttModel === "tiny.en" ? "tiny.en ≈ 40 MB" : "base.en ≈ 66 MB"} download.`}>
        <Status ok={sttOk} />
        {!sttOk && (
          <button className="btn" disabled={!!busy} onClick={() => install(sttParts)}>
            <Icon name="download" size={14} /> Install
          </button>
        )}
      </Row>
      <Row label="Natural voice (Piper)" hint="Runs locally. ≈ 85 MB download. Without it the Windows voice is used.">
        <Status ok={ttsOk} />
        {!ttsOk && (
          <button className="btn" disabled={!!busy} onClick={() => install(ttsParts)}>
            <Icon name="download" size={14} /> Install
          </button>
        )}
      </Row>
      <Row label="Screen reading (OCR)" hint={engines.windowsOcr ? "Built into Windows, nothing to install." : "Add an OCR language in Windows Settings → Time & language → Language."}>
        <Status ok={engines.windowsOcr || engines.tesseract} />
      </Row>
      {busy && <div className="py-2 text-xs text-muted">Installing {busy}… {progress}</div>}
    </>
  );
}

function ApiKey({ provider }: { provider: string }) {
  const [has, setHas] = useState(false);
  const [val, setVal] = useState("");
  useEffect(() => {
    api.hasApiKey(provider).then(setHas);
  }, [provider]);
  return (
    <Row label="API key" hint="Stored in Windows Credential Manager, never in plain files.">
      <input type="password" className="w-44" placeholder={has ? "•••••••• (saved)" : "Paste key"} value={val} onChange={(e) => setVal(e.target.value)} />
      <button
        className="btn"
        onClick={async () => {
          await api.setApiKey(provider, val);
          setVal("");
          setHas(!!val);
          useStore.getState().showToast(val ? "Key saved securely." : "Key removed.");
        }}
      >
        {val ? "Save" : has ? "Remove" : "Save"}
      </button>
    </Row>
  );
}

function ModelPicker({ k, label, hint }: { k: "modelSmall" | "modelLarge" | "modelVision" | "chatModel"; label: string; hint?: string }) {
  const s = useStore((st) => st.settings!);
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    const url = s.llmProvider === "ollama" ? s.ollamaUrl : s.openaiUrl;
    api.llmModels(s.llmProvider, url).then(setModels, () => setModels([]));
  }, [s.llmProvider, s.ollamaUrl, s.openaiUrl]);
  return (
    <Row label={label} hint={hint}>
      <Text k={k} w="w-44" placeholder={k === "modelVision" ? "none" : ""} />
      {models.length > 0 && (
        <select className="w-28" value="" onChange={(e) => e.target.value && updateSettings({ [k]: e.target.value })}>
          <option value="">Installed…</option>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
    </Row>
  );
}

const EN_VOICES: [string, string][] = [
  ["kokoro#37", "✨ Aiko — anime girl (Kokoro, natural) · 360 MB"],
  ["kokoro#39", "✨ Nezumi — anime girl, playful (Kokoro)"],
  ["kokoro#40", "✨ Tebukuro — anime girl, gentle (Kokoro)"],
  ["kokoro#38", "✨ Gongitsune — storyteller (Kokoro)"],
  ["kokoro#10", "✨ Sky — young, bright (Kokoro)"],
  ["kokoro#2", "✨ Bella — warm, expressive (Kokoro)"],
  ["kokoro#6", "✨ Nicole — soft, calm (Kokoro)"],
  ["en_US-libritts_r-medium#60", "Hana (anime girl, bright) — 78 MB"],
  ["en_US-libritts_r-medium#150", "Yui (anime girl, soft)"],
  ["en_US-libritts_r-medium#765", "Mika (anime girl, lively)"],
  ["en_US-hfc_female-medium", "HFC (US female) — default"],
  ["en_US-kristin-medium", "Kristin (US female, warm)"],
  ["en_GB-jenny_dioco-medium", "Jenny (British female)"],
  ["en_US-amy-medium", "Amy (US female)"],
  ["en_GB-cori-high", "Cori (British female, high quality, 114 MB)"],
  ["en_US-lessac-medium", "Lessac (US)"],
];
const HI_VOICES: [string, string][] = [["hi_IN-priyamvada-medium", "Priyamvada (Hindi female)"]];

function testVoice(lang: "en" | "hi") {
  speaker.stop();
  speaker.resetFallback();
  speaker.enqueue(VOICE_SAMPLES[lang]);
}

function VoicePicker({ k, label, voices, hint }: { k: "piperVoice" | "piperVoiceHi"; label: string; voices: [string, string][]; hint?: string }) {
  const [v, set] = useField(k);
  const [installed, setInstalled] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const load = () => api.voicesInstalled().then(setInstalled);
  useEffect(() => {
    void load();
  }, []);
  const ok = installed.includes(v.split("#")[0]);
  return (
    <Row label={label} hint={ok ? hint : `Not downloaded yet (${v.startsWith("kokoro") ? "~360 MB" : "~63 MB"}). ${hint ?? ""}`}>
      <select className="w-56" value={v} onChange={(e) => set(e.target.value)}>
        {voices.map(([id, name]) => (
          <option key={id} value={id}>
            {installed.includes(id.split("#")[0]) ? "✓ " : ""}
            {name}
          </option>
        ))}
      </select>
      {!ok && (
        <button
          className="btn"
          disabled={!!busy}
          onClick={async () => {
            setBusy("…");
            try {
              const piperMissing = !v.startsWith("kokoro") && !useStore.getState().engines?.piperBin;
              for (const c of v.startsWith("kokoro") ? ["kokoro"] : [...(piperMissing || k === "piperVoiceHi" && !installed.some((x) => x !== "kokoro") ? ["piper-bin"] : []), `piper-voice:${v}`])
                await api.enginesInstall(c, (e) => e.event === "progress" && setBusy(`${Math.round((e.received / (e.total || 1)) * 100)}%`));
            } catch (err) {
              useStore.getState().showToast(`Download failed: ${err}`);
            }
            setBusy("");
            speaker.resetFallback();
            void load();
            void refreshEngines();
          }}
        >
          <Icon name="download" size={14} /> {busy || "Get"}
        </button>
      )}
    </Row>
  );
}

function Persona({ k = "persona", label = "Study personality & teaching style", hint = "System prompt for Study mode. Leave empty for the built-in friendly tutor." }: { k?: "persona" | "chatPersona"; label?: string; hint?: string }) {
  const [v, set] = useField(k);
  const [local, setLocal] = useState(v);
  useEffect(() => setLocal(v), [v]);
  return (
    <div className="py-2">
      <div className="text-[13px]">{label}</div>
      <div className="mb-1.5 text-[11px] text-faint">{hint}</div>
      <textarea
        rows={4}
        className="w-full resize-y text-xs"
        placeholder="Leave empty to use the built-in default"
        value={local}
        onChange={(e) => setLocal(e.target.value)}
        onBlur={() => local !== v && set(local)}
      />
    </div>
  );
}

export function SettingsPanel() {
  const s = useStore((st) => st.settings);
  const showToast = useStore((st) => st.showToast);
  if (!s) return null;
  return (
    <div className="scroll h-full px-4 py-3">
      <Section title="AI model">
        <Row label="Provider" hint="Local Ollama keeps everything on this PC. Yuki still works with “Off” for commands, maths, notes and OCR.">
          <Select
            k="llmProvider"
            options={[
              ["ollama", "Ollama (local)"],
              ["openai", "OpenAI-compatible"],
              ["anthropic", "Anthropic"],
              ["off", "Off"],
            ]}
          />
        </Row>
        {s.llmProvider === "ollama" && (
          <Row label="Ollama URL">
            <Text k="ollamaUrl" />
          </Row>
        )}
        {s.llmProvider === "openai" && (
          <>
            <Row label="Base URL" hint="OpenAI, Groq, OpenRouter, LM Studio, llama.cpp server…">
              <Text k="openaiUrl" w="w-56" />
            </Row>
            <ApiKey provider="openai" />
          </>
        )}
        {s.llmProvider === "anthropic" && <ApiKey provider="anthropic" />}
        {s.llmProvider !== "off" && (
          <>
            <ModelPicker k="modelSmall" label="Default (small) model" hint="Used for most answers." />
            <ModelPicker k="modelLarge" label="Large model" hint="Only used when auto-escalation decides a question is hard." />
            <Row label="Auto-escalate hard questions" hint="Problem-solving mode, long code, “in detail”.">
              <Toggle k="autoEscalate" />
            </Row>
            <ModelPicker k="modelVision" label="Vision model (optional)" hint="e.g. qwen2.5vl / llava. Used only for diagrams when allowed below." />
            <Row label="Allow screenshots to AI" hint="Off by default: only OCR text is sent. When on, a downscaled image is sent for diagrams.">
              <Toggle k="allowImages" />
            </Row>
            <Row label="Creativity (temperature)">
              <Num k="temperature" min={0} max={1.2} step={0.1} />
            </Row>
            <Row label="Max answer length (tokens)">
              <Num k="maxTokens" min={150} max={2000} step={50} />
            </Row>
            <Row label="Prompt budget (tokens)" hint="Hard cap on history + screen + notes sent per request.">
              <Num k="contextBudget" min={800} max={8000} step={100} />
            </Row>
            <Row label="Recent turns remembered" hint="Older turns are reduced to a short topic list.">
              <Num k="historyTurns" min={1} max={12} />
            </Row>
            <Persona />
            <Persona k="chatPersona" label="Chat-mode personality" hint="How she talks in Chat mode. Leave empty for the built-in cheerful companion." />
            <ModelPicker k="chatModel" label="Chat-mode model" hint="Empty = default model. A 3B model stays in character much better than 1.5B." />
            <Row label="Her name" hint="Used when she introduces herself, in her prompts, and as a hands-free wake word.">
              <Text k="companionName" w="w-36" />
            </Row>
            <Row label="Chat personality preset">
              <button className="btn" onClick={async () => updateSettings({ chatPersona: await api.yukiPersona() })}>
                Use “Yuki” (girlfriend)
              </button>
            </Row>
            <Row label="React to my shared screen (Chat mode)" hint="When she's unmuted and you share your screen, she glances every few minutes (local OCR) and comments when something new is on it.">
              <Toggle k="screenReactions" />
            </Row>
            <Row label="She talks on her own (Chat mode)" hint="Starts conversations, checks on you, says hello. Never interrupts; quiet while minimised.">
              <Toggle k="freeWill" />
              <Select
                k="freeWillLevel"
                options={[
                  ["rare", "Rarely (~15 min)"],
                  ["normal", "Sometimes (~7 min)"],
                  ["chatty", "Chatty (~3 min)"],
                ]}
              />
            </Row>
            <Row label="Cache repeated questions">
              <Toggle k="cacheEnabled" />
              <button className="btn" onClick={() => api.cacheClear().then(() => showToast("Cache cleared."))}>
                Clear
              </button>
            </Row>
          </>
        )}
      </Section>

      <Section title="Avatar">
        <Row label="Character">
          <Select k="character" options={Object.entries(CHARACTERS).map(([id, c]) => [id, c.name])} />
        </Row>
        <Row label="Avatar type" hint="Anime 2D is the lightest. 3D loads a .glb model (custom avatars).">
          <Select
            k="avatarMode"
            options={[
              ["anime", "Anime (2D, recommended)"],
              ["3d", "3D model (.glb)"],
              ["off", "Hidden (small bubble only)"],
            ]}
          />
        </Row>
        <Row label="Size" hint="Tip: Ctrl + scroll over Yuki also resizes her.">
          <Num k="avatarScale" min={0.6} max={1.6} step={0.05} />
        </Row>
        <Row label="Always on top">
          <Toggle k="alwaysOnTop" />
        </Row>
        <Row label="Click-through around her" hint="Clicks on the transparent area go to the app behind. Tray menu toggles this too.">
          <Toggle k="clickThrough" />
        </Row>
        <Row label="Position">
          <button className="btn" onClick={() => api.resetPosition()}>
            Reset to corner
          </button>
        </Row>
        <Row label="Custom 3D avatar (.glb)" hint={s.customAvatar || "A GLB with ARKit/Oculus blendshapes (e.g. a VRM exported to GLB)."}>
          <button
            className="btn"
            onClick={async () => {
              const p = await open({ filters: [{ name: "GLB avatar", extensions: ["glb"] }] });
              if (typeof p === "string") void updateSettings({ customAvatar: p, avatarMode: "3d" });
            }}
          >
            Choose…
          </button>
          {s.customAvatar && (
            <button className="btn" onClick={() => updateSettings({ customAvatar: "", avatarMode: "anime" })}>
              Reset
            </button>
          )}
        </Row>
      </Section>

      <Section title="Live info (internet)">
        <Row label="Web search for current questions" hint="News, “latest…”, prices, weather, who-is-currently… Only the question is sent, and only when needed. Tavily: 1,000 free searches/month (tavily.com). Brave: free tier (api.search.brave.com).">
          <Select
            k="webProvider"
            options={[
              ["off", "Off"],
              ["tavily", "Tavily"],
              ["brave", "Brave Search"],
            ]}
          />
        </Row>
        {s.webProvider !== "off" && <ApiKey provider={s.webProvider} />}
      </Section>

      <Section title="Voice">
        <EngineInstaller />
        <VoicePicker k="piperVoice" label="Her voice (English)" voices={EN_VOICES} />
        <VoicePicker k="piperVoiceHi" label="Hindi voice" voices={HI_VOICES} hint="Used automatically for Hindi (Devanagari) sentences." />
        <Row label="Test voice">
          <button className="btn" onClick={() => testVoice("en")}>
            <Icon name="volume" size={14} /> English
          </button>
          <button className="btn" onClick={() => testVoice("hi")}>
            हिन्दी
          </button>
        </Row>
        <Row label="Voice style" hint="Anime raises pitch and brightness while keeping a natural speed.">
          <select
            value={String(s.voicePitch ?? 0)}
            onChange={(e) => updateSettings({ voicePitch: Number(e.target.value) })}
          >
            <option value="0">Natural</option>
            <option value="1.5">Soft anime</option>
            <option value="2.5">Anime</option>
            <option value="4">Extra cute</option>
          </select>
        </Row>
        <Row label="Pitch (fine-tune)">
          <Num k="voicePitch" min={-2} max={6} step={0.5} />
        </Row>
        <Row label="Volume">
          <Num k="volume" min={0} max={1} step={0.05} />
        </Row>
        <Row label="Speaking speed">
          <Num k="speechRate" min={0.7} max={1.5} step={0.05} />
        </Row>
        <Row label="Reply voice engine">
          <Select
            k="ttsEngine"
            options={[
              ["piper", "Piper (natural, local)"],
              ["system", "Windows voice"],
              ["off", "Text only"],
            ]}
          />
        </Row>
        <Row label="Speak replies aloud">
          <Toggle k="speakResponses" />
        </Row>
        <Row label="Language you speak" hint="Hindi/Hinglish is written back in Latin script (Hinglish). Needs the multilingual model below.">
          <Select
            k="language"
            options={[
              ["en", "English"],
              ["hi", "Hindi / Hinglish"],
              ["auto", "English + Hinglish"],
            ]}
          />
        </Row>
        <Row label="Speech recognition model" hint="tiny.en: fastest. base.en: accurate English. base: multilingual (Hindi/Hinglish), 57 MB.">
          <Select
            k="sttModel"
            options={[
              ["tiny.en", "tiny.en (fast)"],
              ["base.en", "base.en (accurate)"],
              ["base", "base (multilingual)"],
              ["small.en", "small.en (most accurate, ~190 MB)"],
              ["small", "small (multilingual, best Hinglish)"],
            ]}
          />
        </Row>
        <Row label="CPU threads for speech">
          <Num k="sttThreads" min={1} max={8} />
        </Row>
        <Row label="Microphone" hint="Master switch. Off = mic fully released: no hands-free, no push-to-talk.">
          <Toggle k="micEnabled" />
        </Row>
        <Row label="Hands-free listening" hint="Mic stays on and detects when you speak. Talk over her to interrupt.">
          <Toggle k="handsFree" />
        </Row>
        <Row label="Hands-free: answer only when called by name" hint="Stops videos and people nearby from triggering her. Follow-ups within 20 s of her reply don't need the name.">
          <Toggle k="wakeWord" />
        </Row>
        <Row label="Voice detection sensitivity">
          <Num k="vadSensitivity" min={0.1} max={0.9} step={0.05} />
        </Row>
      </Section>

      <Section title="Appearance">
        <Row label="Mode" hint="Companion: just Yuki on your desktop. Study: adds the conversation panel. Double-click her to switch.">
          <Select
            k="uiMode"
            options={[
              ["companion", "Companion"],
              ["study", "Study"],
            ]}
          />
        </Row>
        <Row label="Floating controls">
          <Select
            k="controls"
            options={[
              ["hover", "Show on hover"],
              ["always", "Always visible"],
            ]}
          />
        </Row>
        <Row label="Close button" hint="Hide to tray keeps her running in the background (tray icon brings her back).">
          <Select
            k="hideToTray"
            options={[
              ["false", "Exits Yuki"],
              ["true", "Hides to tray"],
            ] as [string, string][]}
            bool
          />
        </Row>
      </Section>

      <Section title="Performance">
        <Row label="Low-resource mode" hint="Fewer animation frames and lighter rendering. Good for 8 GB / integrated-GPU PCs on battery.">
          <input
            type="checkbox"
            checked={s.quality === "low"}
            onChange={(e) => updateSettings(e.target.checked ? { quality: "low", idleFps: 8 } : { quality: "high", idleFps: 12 })}
          />
        </Row>
        <Row label="Idle animation FPS" hint="Speaking always runs smoother (20–30 fps); nothing renders while hidden or minimised.">
          <Num k="idleFps" min={4} max={30} />
        </Row>
      </Section>

      <Section title="Study">
        <Row label="My level">
          <Select
            k="level"
            options={[
              ["beginner", "Beginner"],
              ["intermediate", "Intermediate"],
              ["advanced", "Advanced"],
            ]}
          />
        </Row>
        <Row label="Typing method" hint="Paste keeps code indentation; typing works where paste is blocked.">
          <Select
            k="typingMode"
            options={[
              ["auto", "Automatic"],
              ["type", "Always type"],
              ["paste", "Always paste"],
            ]}
          />
        </Row>
      </Section>

      <Section title="Privacy">
        <Row label="Keep conversation history" hint="Stored only on this PC (SQLite). When off, history is wiped on start.">
          <Toggle k="saveHistory" />
        </Row>
        <Row label="Delete all history and cache">
          <button
            className="btn btn-danger"
            onClick={async () => {
              if (!confirm("Delete all conversations and cached answers? This cannot be undone.")) return;
              await api.historyDeleteAll();
              useStore.getState().set({ messages: [] });
              showToast("History deleted.");
            }}
          >
            <Icon name="trash" size={14} /> Delete
          </button>
        </Row>
        <div className="py-2 text-[11px] leading-relaxed text-faint">
          Hotkeys: hold <b>{useStore.getState().pttKey || "—"}</b> to talk · <b>Ctrl+Alt+X</b> emergency stop (speech, AI, typing). Data folder: {useStore.getState().engines?.dataDir}
        </div>
      </Section>
    </div>
  );
}
