import { useState } from "react";
import { useStore } from "../app/store";
import { Icon } from "./icons";
import { handleInput, stopSharing, captureScreen, stopLecture } from "../brain/assistant";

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
