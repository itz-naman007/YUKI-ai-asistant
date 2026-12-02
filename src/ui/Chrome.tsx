import { useState, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore, MODE_LABEL } from "../app/store";
import { Icon } from "./icons";
import { handleInput, interrupt, pttDown, pttUp, stopSharing, updateSettings, openPanel, captureScreen, stopLecture } from "../brain/assistant";
import type { StudyMode } from "../lib/ipc";

export function TitleBar() {
  const layout = useStore((s) => s.settings?.layout ?? "compact");
  const mode = useStore((s) => s.settings?.studyMode ?? "study");
  const win = getCurrentWindow();
  return (
    <div data-tauri-drag-region className="flex h-10 shrink-0 items-center gap-2 px-3">
      <div data-tauri-drag-region className="flex items-center gap-2 text-[13px] font-semibold tracking-wide">
        <span className="grid h-5 w-5 place-items-center rounded-md bg-gradient-to-br from-violet to-teal text-[10px] font-bold text-base">L</span>
        Lumi
      </div>
      <select
        aria-label="Study mode"
        value={mode}
        onChange={(e) => updateSettings({ studyMode: e.target.value as StudyMode })}
        className="ml-1 h-7 rounded-lg !py-0 text-xs"
      >
        {(Object.keys(MODE_LABEL) as StudyMode[]).map((m) => (
          <option key={m} value={m}>
            {MODE_LABEL[m]}
          </option>
        ))}
      </select>
      <div data-tauri-drag-region className="flex-1 self-stretch" />
      <button className="icon-btn" title="Settings" onClick={() => openPanel("settings")}>
        <Icon name="settings" size={16} />
      </button>
      <button className="icon-btn" title={layout === "compact" ? "Expand workspace" : "Compact assistant"} onClick={() => updateSettings({ layout: layout === "compact" ? "expanded" : "compact" })}>
        <Icon name={layout === "compact" ? "expand" : "compact"} size={16} />
      </button>
      <button className="icon-btn" title="Minimize" onClick={() => win.minimize()}>
        <Icon name="minus" size={16} />
      </button>
      <button className="icon-btn hover:!bg-rose/20 hover:!text-rose" title="Close" onClick={() => win.close()}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  idle: "Ready",
  listening: "Listening…",
  transcribing: "Got it…",
  thinking: "Thinking",
  speaking: "Speaking",
};

/** Always-visible privacy indicators: mic live, screen shared, lecture capture. */
export function StatusLine({ compact = false }: { compact?: boolean }) {
  const status = useStore((s) => s.status);
  const micOpen = useStore((s) => s.micOpen);
  const level = useStore((s) => s.micLevel);
  const screen = useStore((s) => s.screen);
  const lecture = useStore((s) => s.lecture);
  const handsFree = useStore((s) => s.settings?.handsFree);
  const micDisabled = useStore((s) => s.settings?.micEnabled === false);
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-center gap-1.5 px-3 text-xs">
      {!(compact && status === "idle") && (
      <span className="flex items-center gap-1.5 rounded-full bg-[#14122b]/80 px-2.5 py-1 text-muted ring-1 ring-white/10">
        {status === "thinking" ? (
          <span className="dots">
            Thinking<span>.</span>
            <span>.</span>
            <span>.</span>
          </span>
        ) : (
          STATUS_TEXT[status]
        )}
      </span>
      )}
      {micDisabled && (
        <span className="flex items-center gap-1.5 rounded-full bg-[#14122b]/80 px-2.5 py-1 text-muted ring-1 ring-white/10" title="Microphone is turned off">
          <Icon name="micOff" size={12} /> Mic off
        </span>
      )}
      {micOpen && (
        <span className="flex items-center gap-1.5 rounded-full bg-rose/15 px-2.5 py-1 text-[#ffd2dc]" title="Your microphone is on">
          <span className="live-dot" />
          Mic {handsFree ? "on (hands-free)" : "on"}
          <span className="h-1.5 w-8 overflow-hidden rounded-full bg-white/10">
            <span className="block h-full bg-rose transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%` }} />
          </span>
        </span>
      )}
      {screen.source && (
        <span className="flex items-center gap-1.5 rounded-full bg-teal/15 py-1 pl-2.5 pr-1 text-[#c7fffb]" title={`Sharing: ${screen.source.title}`}>
          <Icon name="screen" size={13} />
          <span className="max-w-28 truncate">{screen.source.kind === "monitor" ? "Display shared" : screen.source.title}</span>
          <button className="rounded-full px-1.5 hover:bg-white/10" onClick={() => void captureScreen(true)} title="Capture now">
            <Icon name="camera" size={12} />
          </button>
          <button className="rounded-full px-1.5 hover:bg-white/10" onClick={stopSharing} title="Stop sharing">
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
      {lecture.on && (
        <span className="flex items-center gap-1.5 rounded-full bg-amber/15 py-1 pl-2.5 pr-1 text-[#ffe9c7]">
          <span className="live-dot !bg-amber" /> Lecture notes · {Math.round(lecture.chars / 5)} words
          <button className="rounded-full px-1.5 hover:bg-white/10" onClick={stopLecture} title="Stop lecture capture">
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
    </div>
  );
}

export function ControlBar() {
  const status = useStore((s) => s.status);
  const settings = useStore((s) => s.settings);
  const screen = useStore((s) => s.screen.source);
  const set = useStore((s) => s.set);
  const holding = useRef(false);
  const pttKey = useStore((s) => s.pttKey);
  if (!settings) return null;
  const busy = status === "thinking" || status === "speaking";
  const listening = status === "listening";

  const down = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    holding.current = true;
    void pttDown();
  };
  const up = () => {
    if (!holding.current) return;
    holding.current = false;
    void pttUp();
  };

  return (
    <div className="flex items-center justify-center gap-3 px-3 pb-1 pt-1">
      <button
        className={`icon-btn !h-10 !w-10 glass !rounded-full ${settings.speakResponses ? "" : "!text-rose"}`}
        title={settings.speakResponses ? "Mute voice replies" : "Unmute voice replies"}
        onClick={() => {
          if (settings.speakResponses) interrupt();
          void updateSettings({ speakResponses: !settings.speakResponses });
        }}
      >
        <Icon name={settings.speakResponses ? "volume" : "mute"} />
      </button>
      <button
        className={`icon-btn !h-10 !w-10 glass !rounded-full ${screen ? "on" : ""}`}
        title={screen ? "Stop screen sharing" : "Share screen"}
        onClick={() => (screen ? stopSharing() : set({ pickerOpen: true }))}
      >
        <Icon name="screen" />
      </button>
      <button
        onPointerDown={down}
        onPointerUp={up}
        onPointerCancel={up}
        title={pttKey ? `Hold to talk (or hold ${pttKey} anywhere)` : "Hold to talk"}
        aria-label="Hold to talk"
        className={`relative grid h-14 w-14 place-items-center rounded-full text-white shadow-lg transition-transform active:scale-95 ${
          listening ? "bg-rose" : "bg-gradient-to-br from-violet to-[#5b4fd6]"
        }`}
        style={listening ? { animation: "pulse-ring 1.2s ease-out infinite" } : undefined}
      >
        <Icon name="mic" size={24} />
      </button>
      {busy ? (
        <button className="icon-btn !h-10 !w-10 !rounded-full bg-rose/20 !text-rose" title="Stop (Ctrl+Alt+X)" onClick={interrupt}>
          <Icon name="stop" />
        </button>
      ) : (
        <button
          className={`icon-btn !h-10 !w-10 glass !rounded-full ${settings.handsFree ? "on" : ""}`}
          title={settings.handsFree ? "Hands-free is on (click to turn off)" : "Turn on hands-free listening"}
          onClick={() => void updateSettings({ handsFree: !settings.handsFree })}
        >
          <Icon name="bolt" />
        </button>
      )}
      <button
        className="icon-btn !h-10 !w-10 glass !rounded-full"
        title={settings.avatarMode === "off" ? "Show avatar" : "Hide avatar"}
        onClick={() => void updateSettings({ avatarMode: settings.avatarMode === "off" ? "3d" : "off" })}
      >
        <Icon name={settings.avatarMode === "off" ? "eye" : "eyeOff"} />
      </button>
    </div>
  );
}

export function Composer() {
  const [text, setText] = useState("");
  const submit = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    void handleInput(t, "text");
  };
  return (
    <form
      className="flex items-end gap-2 px-3 pb-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Ask anything, or type “help”…"
        className="max-h-32 min-h-[38px] flex-1 resize-none"
      />
      <button type="submit" className="btn btn-primary !h-[38px] !w-[38px] !p-0" title="Send" disabled={!text.trim()}>
        <Icon name="send" size={16} />
      </button>
    </form>
  );
}

export function Toast() {
  const toast = useStore((s) => s.toast);
  if (!toast) return null;
  return (
    <div className="fade-up pointer-events-none absolute inset-x-3 bottom-24 z-50 mx-auto w-fit max-w-[90%] rounded-xl bg-raised px-3.5 py-2 text-center text-xs shadow-xl ring-1 ring-line">
      {toast}
    </div>
  );
}
