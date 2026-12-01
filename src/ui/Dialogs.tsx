import { useEffect, useState } from "react";
import { useStore } from "../app/store";
import { api, type ScreenSource } from "../lib/ipc";
import { startSharing } from "../brain/assistant";
import { Icon } from "./icons";

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div data-modal className="fixed inset-0 z-40 grid place-items-center rounded-[20px] bg-black/55 p-3" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fade-up flex max-h-full w-full max-w-lg flex-col rounded-2xl bg-panel p-4 shadow-2xl ring-1 ring-line">{children}</div>
    </div>
  );
}

export function ScreenPicker() {
  const open = useStore((s) => s.pickerOpen);
  const set = useStore((s) => s.set);
  const [sources, setSources] = useState<ScreenSource[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!open) return;
    setSources(null);
    setErr("");
    api.screenSources().then(setSources, (e) => setErr(String(e)));
  }, [open]);
  if (!open) return null;
  const close = () => set({ pickerOpen: false });
  const monitors = sources?.filter((s) => s.kind === "monitor") ?? [];
  const windows = sources?.filter((s) => s.kind === "window") ?? [];
  return (
    <Modal onClose={close}>
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Icon name="screen" /> Share your screen with Lumi
      </div>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        Lumi only looks when you ask a question about your screen (or capture). Text is read on this PC with Windows OCR; nothing is uploaded unless you
        use a cloud model. Lumi's own window is never captured.
      </p>
      {err && <div className="mb-2 text-xs text-rose">{err}</div>}
      {!sources && !err && <div className="py-6 text-center text-xs text-muted">Finding windows…</div>}
      <div className="scroll -mx-1 flex min-h-0 flex-col gap-1 px-1">
        {monitors.length > 0 && <div className="mt-1 text-[11px] uppercase tracking-wider text-faint">Displays</div>}
        {monitors.map((s) => (
          <SourceRow key={`m${s.id}`} s={s} />
        ))}
        {windows.length > 0 && <div className="mt-2 text-[11px] uppercase tracking-wider text-faint">Windows</div>}
        {windows.map((s) => (
          <SourceRow key={`w${s.id}`} s={s} />
        ))}
      </div>
      <div className="mt-3 flex justify-end">
        <button className="btn" onClick={close}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function SourceRow({ s }: { s: ScreenSource }) {
  return (
    <button className="flex items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-white/5" onClick={() => void startSharing(s)}>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/5 text-muted">
        <Icon name={s.kind === "monitor" ? "screen" : "chat"} size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px]">{s.title}</span>
        <span className="block truncate text-[11px] text-faint">
          {s.kind === "monitor" ? `${s.width}×${s.height}${s.primary ? " · primary" : ""}` : s.app || "Window"}
        </span>
      </span>
    </button>
  );
}

export function ConfirmDialog() {
  const c = useStore((s) => s.confirm);
  const [action, setAction] = useState<"type" | "paste">("type");
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (c) {
      setAction(c.action);
      setSecs(1);
      const t = setTimeout(() => setSecs(0), 900); // brief pause so a stray Enter can't approve instantly
      return () => clearTimeout(t);
    }
  }, [c]);
  if (!c) return null;
  return (
    <Modal onClose={() => c.resolve(false, action)}>
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Icon name="keyboard" /> {c.title}
      </div>
      <p className="mb-2 text-xs leading-relaxed text-muted">
        Lumi will {action === "paste" ? "paste" : "type"} this into the window below, at its cursor. It stops if that window loses focus, and{" "}
        <b className="text-ink">Ctrl+Alt+X</b> stops it at any time.
      </p>
      <div className="mb-2 flex items-center gap-2 rounded-xl bg-teal/10 px-3 py-2 text-xs text-[#c7fffb] ring-1 ring-teal/25">
        <Icon name="screen" size={14} /> Target: <b className="truncate">{c.target.title}</b>
      </div>
      <pre className="scroll mb-3 max-h-56 whitespace-pre-wrap rounded-xl bg-black/30 p-3 font-mono text-xs ring-1 ring-line">{c.text}</pre>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input type="radio" checked={action === "type"} onChange={() => setAction("type")} /> Type keys
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted" title="Faster, and keeps code indentation intact. Uses the clipboard.">
          <input type="radio" checked={action === "paste"} onChange={() => setAction("paste")} /> Paste (best for code)
        </label>
        <span className="flex-1" />
        <button className="btn" onClick={() => c.resolve(false, action)}>
          Cancel
        </button>
        <button className="btn btn-primary" disabled={secs > 0} onClick={() => c.resolve(true, action)}>
          {action === "paste" ? "Paste it" : "Type it"} ({c.text.length} chars)
        </button>
      </div>
    </Modal>
  );
}
