import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../app/store";
import { speaker } from "../voice/speaker";
import { api } from "../lib/ipc";
import type { AvatarEngine, AvatarState } from "./AvatarEngine";
import { AnimeSvg } from "./anime/AnimeSvg";
import { AnimeRig, type RigState } from "./anime/rig";
import { CanvasRenderer } from "./anime/canvasRenderer";
import { CHARACTERS, type Expression } from "./anime/characters";

function rigState(status: string): RigState {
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

function AnimeAvatar() {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rig = useRef<AnimeRig | null>(null);
  const status = useStore((s) => s.status);
  const character = useStore((s) => s.settings?.character ?? "yuki");
  const quality = useStore((s) => s.settings?.quality ?? "high");
  const idleFps = useStore((s) => s.settings?.idleFps ?? 12);
  const expression = useExpression();
  const palette = CHARACTERS[character] ?? CHARACTERS.yuki;

  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  useEffect(() => {
    const svg = ref.current?.querySelector("svg");
    const canvas = canvasRef.current;
    if (!svg || !canvas) return;
    const r = new AnimeRig(svg, () => speaker.level());
    rig.current = r;
    (window as unknown as { __rig?: AnimeRig }).__rig = r;
    // Bitmap-layer canvas renderer: rasterise once, composite per frame. Falls back to live SVG on failure.
    const renderer = new CanvasRenderer(canvas, svg, () => (qualityRef.current === "low" ? 0.75 : 1));
    let timer = 0;
    const rebuild = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        renderer
          .build()
          .then(() => {
            r.renderer = renderer;
            setCanvasMode(true);
          })
          .catch(() => {
            r.renderer = null;
            setCanvasMode(false);
          });
      }, 120);
    };
    rebuild();
    const ro = new ResizeObserver(rebuild);
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      clearTimeout(timer);
      r.dispose();
      renderer.dispose();
      rig.current = null;
    };
  }, [character]);
  const [canvasMode, setCanvasMode] = useState(false);
  useEffect(() => rig.current?.setState(rigState(status)), [status, character]);
  useEffect(() => rig.current?.setExpression(expression), [expression, character]);
  useEffect(() => {
    if (!rig.current) return;
    rig.current.idleFps = idleFps;
    rig.current.lowQuality = quality === "low";
    void rig.current.renderer?.build();
    rig.current.schedule();
  }, [idleFps, quality, character]);
  useWindowShown((shown) => rig.current?.setVisible(shown));

  return (
    <div ref={ref} className="relative h-full w-full">
      {/* static source art; also provides the silhouette used for click-through */}
      <div className="h-full w-full" style={{ visibility: canvasMode ? "hidden" : "visible" }}>
        <AnimeSvg palette={palette} />
      </div>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" style={{ visibility: canvasMode ? "visible" : "hidden" }} />
    </div>
  );
}

/** Optional 3D/GLB avatar (custom models). Lazy-loaded so three.js costs nothing unless chosen. */
function Avatar3D() {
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
      if (!disposed) e.setState(rigState(useStore.getState().status) as AvatarState);
    })();
    return () => {
      disposed = true;
      engine.current?.dispose();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custom]);
  useEffect(() => engine.current?.setState(rigState(status) as AvatarState), [status]);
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

export function AvatarView() {
  const mode = useStore((s) => s.settings?.avatarMode ?? "anime");
  if (mode === "off") return null;
  return mode === "3d" ? <Avatar3D /> : <AnimeAvatar />;
}
