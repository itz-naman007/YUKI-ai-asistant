import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore, MODE_LABEL, type Panel } from "./store";
import { StatusLine, Composer, Toast } from "../ui/Chrome";
import { ChatView } from "../ui/Chat";
import { ScreenPicker, ConfirmDialog } from "../ui/Dialogs";
import { AvatarView } from "../avatar/AvatarView";
import { Icon } from "../ui/icons";
import { api, type StudyMode } from "../lib/ipc";
import { companionSize, handleInput, interrupt, openPanel, pttDown, pttUp, stopSharing, updateSettings } from "../brain/assistant";
import { stripMarkdown } from "../brain/speech";
import { useHitRegions } from "./hitRegions";

const SettingsPanel = lazy(() => import("../ui/Settings").then((m) => ({ default: m.SettingsPanel })));
const StudyPanel = lazy(() => import("../ui/Study").then((m) => ({ default: m.StudyPanel })));
const UsagePanel = lazy(() => import("../ui/Study").then((m) => ({ default: m.UsagePanel })));

// ---------------------------------------------------------------- speech bubble
function Bubble() {
  const bubble = useStore((s) => s.bubble);
  const status = useStore((s) => s.status);
  const set = useStore((s) => s.set);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!bubble) return;
    const t = setTimeout(() => tick((n) => n + 1), 9200);
    return () => clearTimeout(t);
  }, [bubble]);
  const fresh = bubble && Date.now() - bubble.at < 9000;
  const busy = status === "thinking" || status === "speaking";
  if (status === "thinking" && !(bubble && Date.now() - bubble.at < 400)) {
    return (
      <div data-hit className="fade-up mx-auto w-fit rounded-2xl rounded-bl-md bg-white/92 px-4 py-2 text-[13px] text-[#2a2045] shadow-lg">
        <span className="dots">
          Hmm, let me think<span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      </div>
    );
  }
  if (!bubble || !(fresh || busy)) return null;
  const plain = stripMarkdown(bubble.text.replace(/```[\s\S]*?(```|$)/g, " [code] "));
  const shown = plain.length > 240 ? "…" + plain.slice(-240) : plain;
  return (
    <div
      data-hit
      className="fade-up relative mx-auto max-h-full w-full cursor-pointer overflow-hidden rounded-2xl rounded-bl-md bg-white/92 px-3.5 py-2.5 text-[13px] leading-snug text-[#2a2045] shadow-lg"
      onClick={() => openPanel("chat")}
      title="Open the conversation"
    >
      {shown}
      <button
        className="absolute right-1 top-1 rounded-full p-0.5 text-[#2a2045]/50 hover:bg-black/5"
        onClick={(e) => {
          e.stopPropagation();
          set({ bubble: null });
        }}
        aria-label="Dismiss"
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- floating controls
function Controls({ show }: { show: boolean }) {
  const s = useStore((st) => st.settings!);
  const status = useStore((st) => st.status);
  const screen = useStore((st) => st.screen.source);
  const inputOpen = useStore((st) => st.inputOpen);
  const pttKey = useStore((st) => st.pttKey);
  const set = useStore((st) => st.set);
  const holding = useRef(false);
  const listening = status === "listening";
  const busy = status === "thinking" || status === "speaking";
  const win = getCurrentWindow();
  const Btn = (p: { icon: string; title: string; on?: boolean; danger?: boolean; onClick: () => void }) => (
    <button
      onClick={p.onClick}
      title={p.title}
      aria-label={p.title}
      className={`grid h-8 w-8 place-items-center rounded-full transition hover:bg-white/15 ${p.on ? "text-teal" : p.danger ? "text-rose" : "text-white/85"}`}
    >
      <Icon name={p.icon} size={16} />
    </button>
  );
  return (
    <div
      data-hit={show ? "" : undefined}
      className={`absolute inset-x-0 bottom-2 z-20 flex justify-center transition-all duration-200 ${show ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"}`}
    >
      <div className="flex items-center gap-0.5 rounded-full bg-[#14122b]/85 px-1.5 py-1 shadow-xl ring-1 ring-white/10">
        <button
          onPointerDown={(e) => {
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            holding.current = true;
            void pttDown();
          }}
          onPointerUp={() => {
            if (holding.current) {
              holding.current = false;
              void pttUp();
            }
          }}
          onPointerCancel={() => {
            if (holding.current) {
              holding.current = false;
              void pttUp();
            }
          }}
          title={pttKey ? `Hold to talk (or hold ${pttKey})` : "Hold to talk"}
          aria-label="Hold to talk"
          className={`grid h-9 w-9 place-items-center rounded-full text-white ${listening ? "bg-rose" : "bg-gradient-to-br from-violet to-[#5b4fd6]"}`}
          style={listening ? { animation: "pulse-ring 1.2s ease-out infinite" } : undefined}
        >
          <Icon name="mic" size={17} />
        </button>
        {busy ? (
          <Btn icon="stop" title="Stop talking (Ctrl+Alt+X)" danger onClick={interrupt} />
        ) : (
          <Btn icon="keyboard" title="Type a message" on={inputOpen} onClick={() => set({ inputOpen: !inputOpen })} />
        )}
        <Btn icon="screen" title={screen ? "Stop screen sharing" : "Share screen"} on={!!screen} onClick={() => (screen ? stopSharing() : set({ pickerOpen: true }))} />
        <Btn icon="chat" title={s.uiMode === "study" ? "Companion mode" : "Study mode (conversation)"} on={s.uiMode === "study"} onClick={() => updateSettings({ uiMode: s.uiMode === "study" ? "companion" : "study" })} />
        <Btn icon="settings" title="Settings" onClick={() => openPanel("settings")} />
        <Btn
          icon={s.speakResponses ? "volume" : "mute"}
          title={s.speakResponses ? "Mute her voice" : "Unmute her voice"}
          danger={!s.speakResponses}
          onClick={() => {
            if (s.speakResponses) interrupt();
            void updateSettings({ speakResponses: !s.speakResponses });
          }}
        />
        <Btn icon="minus" title="Minimize" onClick={() => win.minimize()} />
        <Btn icon="close" title={s.hideToTray ? "Hide to tray" : "Exit Lumi"} onClick={() => (s.hideToTray ? win.hide() : win.close())} />
      </div>
    </div>
  );
}

function QuickInput() {
  const open = useStore((s) => s.inputOpen);
  const set = useStore((s) => s.set);
  const [text, setText] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) setTimeout(() => ref.current?.focus(), 30);
  }, [open]);
  if (!open) return null;
  return (
    <form
      data-hit
      className="fade-up absolute inset-x-3 bottom-14 z-30 flex gap-1.5 rounded-2xl bg-[#14122b]/90 p-1.5 shadow-xl ring-1 ring-white/10"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text.trim();
        if (!t) return;
        setText("");
        set({ inputOpen: false });
        void handleInput(t, "text");
      }}
    >
      <input
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && set({ inputOpen: false })}
        placeholder="Ask Lumi anything…"
        className="min-w-0 flex-1 !rounded-xl !border-0 !bg-white/10"
      />
      <button className="btn btn-primary !h-9 !w-9 !rounded-xl !p-0" title="Send" disabled={!text.trim()}>
        <Icon name="send" size={15} />
      </button>
    </form>
  );
}

// ---------------------------------------------------------------- companion column (character)
function CompanionColumn() {
  const s = useStore((st) => st.settings!);
  const hover = useStore((st) => st.hover);
  const pinned = useStore((st) => st.pinned);
  const inputOpen = useStore((st) => st.inputOpen);
  const status = useStore((st) => st.status);
  const set = useStore((st) => st.set);
  const [lingering, setLingering] = useState(false);
  useEffect(() => {
    if (hover) setLingering(true);
    else {
      const t = setTimeout(() => setLingering(false), 1400);
      return () => clearTimeout(t);
    }
  }, [hover]);
  const show = s.controls === "always" || hover || lingering || pinned || inputOpen || status === "listening";
  const size = companionSize(s.avatarScale);
  const down = useRef<{ x: number; y: number; dragging: boolean } | null>(null);

  return (
    <div className="relative flex h-full shrink-0 flex-col" style={{ width: size.w }}>
      <div className="flex shrink-0 items-end px-3 pb-1" style={{ height: Math.round(size.h * 0.24) }}>
        {s.uiMode === "companion" && <Bubble />}
      </div>
      <div
        className="relative min-h-0 flex-1 cursor-grab touch-none"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          down.current = { x: e.screenX, y: e.screenY, dragging: false };
        }}
        onPointerMove={(e) => {
          const d = down.current;
          if (d && !d.dragging && Math.hypot(e.screenX - d.x, e.screenY - d.y) > 4) {
            d.dragging = true;
            void getCurrentWindow().startDragging();
          }
        }}
        onPointerUp={() => {
          const d = down.current;
          down.current = null;
          if (d && !d.dragging) set({ pinned: !pinned });
        }}
        onDoubleClick={() => updateSettings({ uiMode: s.uiMode === "study" ? "companion" : "study" })}
        onWheel={(e) => {
          if (!e.ctrlKey) return;
          const next = Math.round(Math.min(1.6, Math.max(0.6, s.avatarScale + (e.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
          if (next !== s.avatarScale) void updateSettings({ avatarScale: next });
        }}
        title="Drag to move · click for controls · double-click for study mode · Ctrl+scroll to resize"
      >
        {s.avatarMode === "off" ? (
          <div className="grid h-full place-items-end justify-center pb-16">
            <div data-avatar-hit className="grid h-20 w-20 place-items-center rounded-full bg-gradient-to-br from-violet to-teal text-2xl font-bold text-base shadow-xl">
              L
            </div>
          </div>
        ) : (
          <AvatarView />
        )}
        <div className="pointer-events-none absolute inset-x-0 top-1 z-10 flex justify-center">
          <div className="pointer-events-auto" data-hit>
            <StatusLine compact />
          </div>
        </div>
        <QuickInput />
        <Controls show={show} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- study panel
const TABS: [Panel, string, string][] = [
  ["chat", "Chat", "chat"],
  ["study", "Study", "book"],
  ["settings", "Settings", "settings"],
  ["usage", "Usage", "chart"],
];

function StudyPane() {
  const panel = useStore((s) => s.panel);
  const mode = useStore((s) => s.settings?.studyMode ?? "learning");
  const set = useStore((s) => s.set);
  return (
    <div data-hit className="shell fade-up my-3 ml-3 flex min-w-0 flex-1 flex-col overflow-hidden rounded-[20px] shadow-2xl">
      <div data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-1 px-2">
        {TABS.map(([id, label, icon]) => (
          <button
            key={id}
            onClick={() => set({ panel: id })}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition ${panel === id ? "bg-white/10 text-ink" : "text-muted hover:bg-white/5"}`}
          >
            <Icon name={icon} size={14} /> {label}
          </button>
        ))}
        <div data-tauri-drag-region className="flex-1 self-stretch" />
        <select aria-label="Study mode" value={mode} onChange={(e) => updateSettings({ studyMode: e.target.value as StudyMode })} className="h-7 !py-0 text-xs">
          {(Object.keys(MODE_LABEL) as StudyMode[]).map((m) => (
            <option key={m} value={m}>
              {MODE_LABEL[m]}
            </option>
          ))}
        </select>
        <button className="icon-btn" title="Back to companion mode" onClick={() => updateSettings({ uiMode: "companion" })}>
          <Icon name="compact" size={15} />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <Suspense fallback={<div className="p-4 text-xs text-muted">Loading…</div>}>
          {panel === "chat" && (
            <div className="flex h-full flex-col">
              <ChatView />
              <EnginesBanner />
              <Composer />
            </div>
          )}
          {panel === "study" && <StudyPanel />}
          {panel === "settings" && <SettingsPanel />}
          {panel === "usage" && <UsagePanel />}
        </Suspense>
      </div>
    </div>
  );
}

function EnginesBanner() {
  const e = useStore((s) => s.engines);
  const s = useStore((s) => s.settings);
  if (!e || !s) return null;
  const sttMissing = !e.whisperBin || !e.whisperModel;
  const ttsMissing = s.ttsEngine === "piper" && (!e.piperBin || !e.piperVoice);
  if (!sttMissing && !ttsMissing) return null;
  return (
    <button onClick={() => openPanel("settings")} className="mx-3 mb-1 flex items-center gap-2 rounded-xl bg-amber/10 px-3 py-2 text-left text-xs text-[#ffe9c7] ring-1 ring-amber/25 hover:bg-amber/15">
      <Icon name="download" size={14} />
      <span className="flex-1">{sttMissing ? "Install the local speech engine to talk to me" : "Install my natural local voice"} (one-time download).</span>
      <span className="font-semibold">Set up</span>
    </button>
  );
}

export function App() {
  const settings = useStore((s) => s.settings);
  useHitRegions();
  useEffect(() => {
    void api.setClickThrough(settings?.clickThrough ?? true).catch(() => {});
  }, [settings?.clickThrough]);
  if (!settings) return null; // nothing drawn until settings load: the window stays fully transparent
  return (
    <div className="relative flex h-full w-full justify-end">
      {settings.uiMode === "study" && <StudyPane />}
      <CompanionColumn />
      <ScreenPicker />
      <ConfirmDialog />
      <Toast />
    </div>
  );
}
