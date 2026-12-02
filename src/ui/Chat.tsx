import { useEffect, useRef } from "react";
import { useStore, type UiMessage } from "../app/store";
import { Markdown } from "./Markdown";
import { Icon } from "./icons";
import { api } from "../lib/ipc";
import { requestTyping, newSession } from "../brain/assistant";
import { toPlainNotes } from "../brain/speech";

const SOURCE_BADGE: Record<string, string> = {
  local: "⚡ local",
  "free-will": "💭 on her own",
  cache: "↺ cached",
  voice: "🎙",
};

function Bubble({ m }: { m: UiMessage }) {
  const mine = m.role === "user";
  return (
    <div className={`fade-up flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`group max-w-[88%] rounded-2xl px-3.5 py-2.5 ${
          mine ? "rounded-br-md bg-violet/25 text-ink" : m.error ? "rounded-bl-md bg-rose/10 ring-1 ring-rose/30" : "rounded-bl-md glass"
        }`}
      >
        {m.pending && !m.content ? (
          <span className="dots text-muted">
            <span>●</span> <span>●</span> <span>●</span>
          </span>
        ) : mine ? (
          <div className="md whitespace-pre-wrap">{m.content}</div>
        ) : (
          <Markdown text={m.content} />
        )}
        {!mine && !m.pending && m.content && (
          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-faint">
            {m.source && SOURCE_BADGE[m.source] && <span className="mr-1">{SOURCE_BADGE[m.source]}</span>}
            {m.meta && <span className="truncate">{m.meta}</span>}
            <span className="flex-1" />
            <button className="rounded px-1.5 py-0.5 opacity-0 transition hover:bg-white/10 group-hover:opacity-100" title="Copy" onClick={() => api.clipboardCopy(toPlainNotes(m.content))}>
              <Icon name="copy" size={13} />
            </button>
            <button
              className="rounded px-1.5 py-0.5 opacity-0 transition hover:bg-white/10 group-hover:opacity-100"
              title="Type into another app"
              onClick={() => requestTyping(toPlainNotes(m.content), "Type this answer?")}
            >
              <Icon name="keyboard" size={13} />
            </button>
          </div>
        )}
        {mine && m.source === "voice" && <div className="mt-0.5 text-right text-[10px] text-faint">🎙 voice</div>}
      </div>
    </div>
  );
}

export function ChatView({ compact }: { compact?: boolean }) {
  const messages = useStore((s) => s.messages);
  const pttKey = useStore((s) => s.pttKey);
  const ref = useRef<HTMLDivElement>(null);
  const shown = compact ? messages.slice(-4) : messages;
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);
  return (
    <div ref={ref} className="scroll flex min-h-0 flex-1 flex-col gap-2.5 px-3 py-2">
      {!messages.length && (
        <div className="m-auto max-w-72 text-center text-xs leading-relaxed text-muted">
          Hold the mic{pttKey && <> (or <b className="text-ink">{pttKey}</b>)</>} and ask a question, share your screen, or type below.
          <br />
          Try: “explain recursion simply”, “what is 18% of 450”, “share my screen”.
        </div>
      )}
      {shown.map((m) => (
        <Bubble key={m.id} m={m} />
      ))}
      {!compact && messages.length > 0 && (
        <button className="mx-auto mt-1 text-[11px] text-faint hover:text-muted" onClick={() => newSession()}>
          Start a new conversation
        </button>
      )}
    </div>
  );
}
