import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../app/store";
import { api, type Settings } from "../lib/ipc";
import { updateSettings, refreshEngines } from "../brain/assistant";
import { speaker } from "../voice/speaker";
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

function Select<K extends keyof Settings>({ k, options }: { k: K; options: [string, string][] }) {
  const [v, set] = useField(k);
  return (
    <select value={String(v)} onChange={(e) => set(e.target.value as Settings[K])}>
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
  const ttsParts = [!engines.piperBin && "piper-bin", !engines.piperVoice && `piper-voice:${s.piperVoice}`].filter(Boolean) as string[];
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

function ModelPicker({ k, label, hint }: { k: "modelSmall" | "modelLarge" | "modelVision"; label: string; hint?: string }) {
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

export function SettingsPanel() {
  const s = useStore((st) => st.settings);
  const showToast = useStore((st) => st.showToast);
  if (!s) return null;
  return (
    <div className="scroll h-full px-4 py-3">
      <Section title="AI model">
        <Row label="Provider" hint="Local Ollama keeps everything on this PC. Lumi still works with “Off” for commands, maths, notes and OCR.">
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
            <Row label="Cache repeated questions">
              <Toggle k="cacheEnabled" />
              <button className="btn" onClick={() => api.cacheClear().then(() => showToast("Cache cleared."))}>
                Clear
              </button>
            </Row>
          </>
        )}
      </Section>

      <Section title="Voice">
        <EngineInstaller />
        <Row label="Speech model" hint="tiny: fastest, any CPU. base: more accurate, 4+ cores.">
          <Select
            k="sttModel"
            options={[
              ["tiny.en", "tiny.en (fast)"],
              ["base.en", "base.en (accurate)"],
            ]}
          />
        </Row>
        <Row label="CPU threads for speech">
          <Num k="sttThreads" min={1} max={8} />
        </Row>
        <Row label="Reply voice">
          <Select
            k="ttsEngine"
            options={[
              ["piper", "Piper (natural, local)"],
              ["system", "Windows voice"],
              ["off", "Text only"],
            ]}
          />
        </Row>
        <Row label="Piper voice" hint="medium sounds better; low is lighter.">
          <Select
            k="piperVoice"
            options={[
              ["en_US-lessac-medium", "Lessac (US) medium"],
              ["en_US-lessac-low", "Lessac (US) low"],
              ["en_US-amy-medium", "Amy (US) medium"],
              ["en_GB-alba-medium", "Alba (UK) medium"],
            ]}
          />
        </Row>
        <Row label="Speaking speed">
          <Num k="speechRate" min={0.7} max={1.5} step={0.05} />
        </Row>
        <Row label="Speak replies aloud">
          <Toggle k="speakResponses" />
        </Row>
        <Row label="Hands-free listening" hint="Mic stays on and detects when you speak. You can interrupt me by talking.">
          <Toggle k="handsFree" />
        </Row>
        <Row label="Voice detection sensitivity">
          <Num k="vadSensitivity" min={0.1} max={0.9} step={0.05} />
        </Row>
      </Section>

      <Section title="Avatar & performance">
        <Row label="Avatar">
          <Select
            k="avatarMode"
            options={[
              ["3d", "3D"],
              ["2d", "2D (lightest)"],
              ["off", "Hidden"],
            ]}
          />
        </Row>
        <Row label="Rendering quality" hint="Low: lower resolution, no anti-aliasing, fewer frames. For older or integrated GPUs.">
          <Select
            k="quality"
            options={[
              ["high", "Normal"],
              ["low", "Low-performance"],
            ]}
          />
        </Row>
        <Row label="Custom avatar (.glb)" hint={s.customAvatar || "Ready-made GLB with ARKit/Oculus blendshapes works best."}>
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
            <button className="btn" onClick={() => updateSettings({ customAvatar: "" })}>
              Reset
            </button>
          )}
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
