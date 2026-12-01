import { lazy, Suspense } from "react";
import { useStore, type Panel } from "./store";
import { TitleBar, StatusLine, ControlBar, Composer, Toast } from "../ui/Chrome";
import { ChatView } from "../ui/Chat";
import { ScreenPicker, ConfirmDialog } from "../ui/Dialogs";
import { AvatarView } from "../avatar/AvatarView";
import { Icon } from "../ui/icons";
import { openPanel } from "../brain/assistant";

// Panels that compact mode never shows are loaded on demand.
const SettingsPanel = lazy(() => import("../ui/Settings").then((m) => ({ default: m.SettingsPanel })));
const StudyPanel = lazy(() => import("../ui/Study").then((m) => ({ default: m.StudyPanel })));
const UsagePanel = lazy(() => import("../ui/Study").then((m) => ({ default: m.UsagePanel })));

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
      <span className="flex-1">
        {sttMissing ? "Install the local speech engine to talk to me" : "Install the natural local voice"} (one-time download). Typing works now.
      </span>
      <span className="font-semibold">Set up</span>
    </button>
  );
}

function ScreenPreview() {
  const screen = useStore((s) => s.screen);
  if (!screen.source) return null;
  return (
    <div className="mx-3 mb-2 overflow-hidden rounded-xl ring-1 ring-line">
      {screen.thumb ? (
        <img src={`data:image/jpeg;base64,${screen.thumb}`} alt="Last capture of the shared screen" className="block max-h-32 w-full object-cover object-top" />
      ) : (
        <div className="h-16 bg-black/30" />
      )}
      <div className="flex items-center gap-2 bg-black/30 px-2.5 py-1.5 text-[11px] text-muted">
        <span className="truncate">{screen.busy ? "Reading screen…" : `Last read: ${screen.kind || "—"} · ${screen.text.length} chars`}</span>
      </div>
    </div>
  );
}

const TABS: [Panel, string, string][] = [
  ["chat", "Chat", "chat"],
  ["study", "Study", "book"],
  ["settings", "Settings", "settings"],
  ["usage", "Usage", "chart"],
];

export function App() {
  const settings = useStore((s) => s.settings);
  const panel = useStore((s) => s.panel);
  const set = useStore((s) => s.set);
  if (!settings) return <div className="shell grid h-full place-items-center rounded-[18px] text-muted">Starting Lumi…</div>;
  const avatarOn = settings.avatarMode !== "off";

  if (settings.layout === "compact") {
    return (
      <div className="shell relative flex h-full flex-col overflow-hidden rounded-[18px]">
        <TitleBar />
        {avatarOn && (
          <div className="h-[210px] shrink-0">
            <AvatarView />
          </div>
        )}
        <StatusLine />
        <ChatView compact />
        <EnginesBanner />
        <ControlBar />
        <Composer />
        <ScreenPicker />
        <ConfirmDialog />
        <Toast />
      </div>
    );
  }

  return (
    <div className="shell relative flex h-full flex-col overflow-hidden rounded-[18px]">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[320px] shrink-0 flex-col border-r border-line pb-3">
          <div className="min-h-0 flex-1">{avatarOn ? <AvatarView /> : <div className="grid h-full place-items-center text-xs text-faint">Avatar hidden</div>}</div>
          <StatusLine />
          <div className="h-2" />
          <ScreenPreview />
          <ControlBar />
        </aside>
        <main className="flex min-w-0 flex-1 flex-col">
          <nav className="flex gap-1 px-3 pt-1">
            {TABS.map(([id, label, icon]) => (
              <button
                key={id}
                onClick={() => set({ panel: id })}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition ${panel === id ? "bg-white/10 text-ink" : "text-muted hover:bg-white/5"}`}
              >
                <Icon name={icon} size={14} /> {label}
              </button>
            ))}
          </nav>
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
        </main>
      </div>
      <ScreenPicker />
      <ConfirmDialog />
      <Toast />
    </div>
  );
}
