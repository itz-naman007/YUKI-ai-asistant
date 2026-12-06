import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../app/store";
import { speaker } from "../voice/speaker";
import { api } from "../lib/ipc";
import type { AvatarEngine, AvatarState } from "./AvatarEngine";
import type { Expression } from "./expression";

function rigState(status: string): AvatarState {
  if (status === "listening" || status === "transcribing") return "listening";
  if (status === "thinking") return "thinking";
  if (status === "speaking") return "speaking";
  return "idle";
}

/** Expression shown right now: a timed override from the conversation, else one derived from the state. */
export function useExpression(): Expression {
  const status = useStore((s) => s.status);
  const override = useStore((s) => s.expression);
  const until = useStore((s) => s.expressionUntil);
  const [, force] = useState(0);
  useEffect(() => {
    const left = until - Date.now();
    if (left > 0) {
      const t = setTimeout(() => force((n) => n + 1), left + 20);
      return () => clearTimeout(t);
    }
  }, [until]);
  if (override && until > Date.now()) return override;
  if (status === "thinking") return "thinking";
  if (status === "speaking") return "explaining";
  if (status === "listening" || status === "transcribing") return "listening";
  return "neutral";
}

/** Stops rendering while the window is minimised or hidden to tray (WebView2 keeps the page "visible"). */
function useWindowShown(cb: (shown: boolean) => void) {
  const latest = useRef(cb);
  latest.current = cb;
  useEffect(() => {
    const w = getCurrentWindow();
    const check = async () => latest.current(!(await w.isMinimized().catch(() => false)) && (await w.isVisible().catch(() => true)));
    const un = [w.onResized(check), w.onFocusChanged(check)];
    return () => un.forEach((p) => p.then((u) => u()));
  }, []);
}

/** The built-in model or the user's own GLB. Lazy-loaded so three.js costs nothing while hidden. */
export function AvatarView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const status = useStore((s) => s.status);
  const quality = useStore((s) => s.settings?.quality ?? "high");
  const custom = useStore((s) => s.settings?.customAvatar ?? "");
  const expression = useExpression();
  useEffect(() => {
    let disposed = false;
    (async () => {
      const { AvatarEngine } = await import("./AvatarEngine");
      if (disposed || !canvas.current) return;
      const e = new AvatarEngine(canvas.current, quality, () => speaker.level());
      engine.current = e;
      e.idleFps = useStore.getState().settings?.idleFps ?? 12;
      (window as unknown as { __engine?: AvatarEngine }).__engine = e;
      const buf = custom ? await api.readAvatarFile(custom).catch(() => undefined) : undefined;
      await e.load(buf).catch((err) => {
        useStore.getState().showToast(`Couldn't load that 3D model: ${err}`);
        return disposed ? undefined : e.load(); // fall back to the built-in avatar
      });
      if (!disposed) e.setState(rigState(useStore.getState().status));
    })();
    return () => {
      disposed = true;
      engine.current?.dispose();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custom]);
  useEffect(() => engine.current?.setState(rigState(status)), [status]);
  useEffect(() => engine.current?.setQuality(quality), [quality]);
  const idleFps = useStore((s) => s.settings?.idleFps ?? 12);
  useEffect(() => {
    if (engine.current) engine.current.idleFps = idleFps;
  }, [idleFps]);
  useEffect(() => {
    engine.current?.setEmotion(expression === "happy" ? "happy" : expression === "confused" || expression === "sad" ? "concerned" : "neutral");
    engine.current?.setExpression(expression);
  }, [expression]);
  useEffect(() => {
    const un = listen<[number, number]>("cursor", (ev) => engine.current?.setCursor(ev.payload[0], ev.payload[1]));
    return () => void un.then((u) => u());
  }, []);
  useWindowShown((shown) => engine.current?.setVisible(shown));
  return <canvas ref={canvas} className="block h-full w-full" />;
}

