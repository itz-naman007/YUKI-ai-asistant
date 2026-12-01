import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../app/store";
import { speaker } from "../voice/speaker";
import { api } from "../lib/ipc";
import type { AvatarEngine, AvatarState } from "./AvatarEngine";

function avatarState(status: string): AvatarState {
  if (status === "listening" || status === "transcribing") return "listening";
  if (status === "thinking") return "thinking";
  if (status === "speaking") return "speaking";
  return "idle";
}

/** 3D avatar (lazy-loaded so the three.js bundle is only fetched when used). */
function Avatar3D() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const status = useStore((s) => s.status);
  const quality = useStore((s) => s.settings?.quality ?? "high");
  const custom = useStore((s) => s.settings?.customAvatar ?? "");
  const lastError = useStore((s) => s.messages[s.messages.length - 1]?.error);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const { AvatarEngine } = await import("./AvatarEngine");
        if (disposed || !canvas.current) return;
        const e = new AvatarEngine(canvas.current, quality, () => speaker.level());
        engine.current = e;
        const buf = custom ? await api.readAvatarFile(custom).catch(() => undefined) : undefined;
        await e.load(buf);
      } catch (err) {
        setFailed(String(err));
      }
    })();
    return () => {
      disposed = true;
      engine.current?.dispose();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custom]);

  // WebView2 keeps the page "visible" when the window is minimised, so stop rendering explicitly.
  useEffect(() => {
    const w = getCurrentWindow();
    const check = async () => engine.current?.setVisible(!(await w.isMinimized().catch(() => false)));
    const unlisten = [w.onResized(check), w.onFocusChanged(check)];
    return () => unlisten.forEach((p) => p.then((u) => u()));
  }, []);
  useEffect(() => engine.current?.setState(avatarState(status)), [status]);
  useEffect(() => engine.current?.setQuality(quality), [quality]);
  useEffect(() => engine.current?.setEmotion(lastError ? "concerned" : "happy"), [lastError]);

  if (failed) return <Avatar2D />;
  return <canvas ref={canvas} className="block h-full w-full" />;
}

/** Very cheap SVG face: CSS blink, mouth driven only while speaking. */
export function Avatar2D() {
  const status = useStore((s) => s.status);
  const mouth = useRef<SVGEllipseElement>(null);
  useEffect(() => {
    if (status !== "speaking") {
      mouth.current?.setAttribute("ry", "2");
      return;
    }
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last > 50) {
        last = t;
        mouth.current?.setAttribute("ry", String(2 + speaker.level() * 14));
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [status]);
  const tilt = status === "listening" ? 6 : status === "thinking" ? -5 : 0;
  const look = status === "thinking" ? 5 : 0;
  return (
    <div className="face2d grid h-full w-full place-items-center">
      <svg viewBox="0 0 200 200" className="h-[85%] max-h-56" style={{ transform: `rotate(${tilt}deg)`, transition: "transform .4s" }}>
        <defs>
          <linearGradient id="a2g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#8b7bff" />
            <stop offset="1" stopColor="#3dd6d0" />
          </linearGradient>
        </defs>
        <circle cx="100" cy="104" r="78" fill="url(#a2g)" opacity=".9" />
        <ellipse cx="100" cy="108" rx="62" ry="60" fill="#f7d8c6" />
        <path d="M38 96 Q100 20 162 96 Q150 60 100 56 Q50 60 38 96Z" fill="#2f2a55" />
        <g className="blink" style={{ transformBox: "fill-box" }}>
          <ellipse cx={78 + look} cy={104 - look / 2} rx="8" ry="11" fill="#1f1d38" />
          <ellipse cx={122 + look} cy={104 - look / 2} rx="8" ry="11" fill="#1f1d38" />
        </g>
        <circle cx={81 + look} cy="100" r="3" fill="#fff" />
        <circle cx={125 + look} cy="100" r="3" fill="#fff" />
        <ellipse cx="62" cy="124" rx="9" ry="5" fill="#ff9fb0" opacity=".5" />
        <ellipse cx="138" cy="124" rx="9" ry="5" fill="#ff9fb0" opacity=".5" />
        <ellipse ref={mouth} cx="100" cy="136" rx="9" ry="2" fill="#7a2f45" />
        <path d="M88 132 Q100 142 112 132" stroke="#c0506a" strokeWidth="3" fill="none" strokeLinecap="round" opacity={status === "speaking" ? 0 : 1} />
      </svg>
    </div>
  );
}

export function AvatarView() {
  const mode = useStore((s) => s.settings?.avatarMode ?? "3d");
  if (mode === "off") return null;
  return mode === "3d" ? <Avatar3D /> : <Avatar2D />;
}
