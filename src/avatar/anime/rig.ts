// Animation engine for the layered anime character. It only touches a few transform attributes per frame
// and renders at the lowest frame rate the current state needs (0 when hidden).
import type { Expression } from "./characters";
import type { CanvasRenderer } from "./canvasRenderer";

export type RigState = "idle" | "listening" | "thinking" | "speaking";

interface Targets {
  smile: number; // -1 frown .. 1 big smile
  eyeOpen: number; // 1 = normal
  eyeSmile: number; // 0..1 (^^ eyes)
  browY: number; // px, negative = raised
  browTilt: number; // deg, positive = inner ends raised (worried)
  browAsym: number; // px, extra raise on the left brow (skeptical/thinking)
  blush: number;
  tilt: number; // head tilt deg
  gazeX: number; // -1..1
  gazeY: number; // -1..1
  round: number; // 0..1 "o" mouth
  fx: "" | "sparkle" | "think" | "question" | "bang";
}

const BASE: Targets = { smile: 0.45, eyeOpen: 1, eyeSmile: 0, browY: 0, browTilt: 0, browAsym: 0, blush: 0.4, tilt: 0, gazeX: 0, gazeY: 0, round: 0, fx: "" };

const EXPRESSIONS: Record<Expression, Partial<Targets>> = {
  neutral: {},
  happy: { smile: 1, eyeSmile: 1, blush: 0.75, browY: -2, fx: "sparkle" },
  listening: { smile: 0.3, eyeOpen: 1.07, browY: -3, tilt: 4 },
  thinking: { smile: 0.05, browY: -2, browAsym: 3, gazeX: -0.75, gazeY: -0.8, tilt: -5, fx: "think" },
  confused: { smile: -0.35, browTilt: 9, browY: -1, tilt: 7, gazeX: 0.3, fx: "question" },
  surprised: { eyeOpen: 1.22, browY: -7, round: 0.55, smile: 0, fx: "bang" },
  explaining: { smile: 0.65, browY: -2.5 },
  sad: { smile: -0.5, browTilt: 10, eyeOpen: 0.88, blush: 0.2, gazeY: 0.4 },
};

const LED: Record<RigState, string> = { idle: "#3dd6d0", listening: "#3dd6d0", thinking: "#ffc46b", speaking: "#ff6f91" };

export class AnimeRig {
  private parts: Record<string, Element> = {};
  private state: RigState = "idle";
  private expr: Expression = "neutral";
  private cur: Targets = { ...BASE };
  private visible = true;
  private timer: number | null = null;
  private raf: number | null = null;
  private last = performance.now();
  private t = Math.random() * 100;
  private blink = 0;
  private blinkT = -1;
  private nextBlink = 1.5;
  private sacc = { x: 0, y: 0, next: 1 };
  private mouth = 0;
  private nod = 0;
  private turn = 0;
  private turnTarget = 0;
  private turnNext = 3;
  private fxOn = "";
  private surpriseUntil = 0;
  private pose: Record<string, Record<string, string>> = {};
  renderer: CanvasRenderer | null = null;
  idleFps = 12;
  lowQuality = false;
  frames = 0;

  constructor(
    root: SVGSVGElement,
    private getLevel: () => number,
  ) {
    root.querySelectorAll("[data-part]").forEach((el) => (this.parts[(el as HTMLElement).dataset.part!] = el));
    document.addEventListener("visibilitychange", this.schedule);
    this.schedule();
  }

  setState(s: RigState) {
    if (s === this.state) return;
    // Interrupted while speaking: a quick surprised blink, then attentive.
    if (this.state === "speaking" && s === "listening") this.surpriseUntil = performance.now() + 450;
    this.state = s;
    this.schedule();
  }
  setExpression(e: Expression) {
    this.expr = e;
    this.schedule();
  }
  setVisible(v: boolean) {
    if (v === this.visible) return;
    this.visible = v;
    this.schedule();
  }

  private fps() {
    const hi = { idle: this.idleFps, listening: 20, thinking: 16, speaking: 24 }[this.state];
    return this.lowQuality ? Math.max(4, Math.round(hi * 0.66)) : hi;
  }

  schedule = () => {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.timer = this.raf = null;
    if (!this.visible || document.hidden) return;
    const tick = () => {
      this.raf = requestAnimationFrame(() => {
        this.update();
        this.renderer?.draw(this.pose);
        this.frames++;
        this.timer = window.setTimeout(tick, 1000 / this.fps());
      });
    };
    this.last = performance.now();
    tick();
  };

  private set(part: string, attr: string, value: string) {
    if (this.renderer) {
      (this.pose[part] ||= {})[attr] = value; // canvas mode: the SVG stays static source art
      return;
    }
    const el = this.parts[part];
    if (el && el.getAttribute(attr) !== value) el.setAttribute(attr, value);
  }

  private update() {
    const now = performance.now();
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.t += dt;
    const t = this.t;
    const k = (rate: number) => 1 - Math.exp(-rate * dt);

    // ---- targets from state + expression ----
    const surprised = now < this.surpriseUntil;
    const exprKey: Expression = surprised ? "surprised" : this.expr;
    const tg: Targets = { ...BASE, ...EXPRESSIONS[exprKey] };
    if (this.state === "listening" && !surprised && this.expr !== "happy") Object.assign(tg, EXPRESSIONS.listening);

    // ---- smoothing ----
    const c = this.cur;
    for (const key of ["smile", "eyeOpen", "eyeSmile", "browY", "browTilt", "browAsym", "blush", "tilt", "gazeX", "gazeY", "round"] as const) {
      (c[key] as number) += ((tg[key] as number) - (c[key] as number)) * k(key === "eyeOpen" || key === "round" ? 14 : 6);
    }

    // ---- lip sync (audio amplitude) ----
    const level = this.state === "speaking" ? this.getLevel() : 0;
    const target = Math.min(1, level * 1.5);
    this.mouth += (target - this.mouth) * k(target > this.mouth ? 32 : 16);
    if (this.state !== "speaking" && this.mouth < 0.02) this.mouth = 0; // mouth fully closes after speech
    if (this.state === "speaking") this.nod += (level * 1 - this.nod) * k(5);
    else this.nod *= 1 - k(4);

    // ---- blinking (natural intervals, occasional double blink) ----
    if (this.blinkT < 0 && t > this.nextBlink) this.blinkT = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const p = this.blinkT / 0.15;
      this.blink = p < 0.5 ? p * 2 : Math.max(0, 2 - p * 2);
      if (p >= 1) {
        this.blinkT = -1;
        this.blink = 0;
        this.nextBlink = t + (Math.random() < 0.15 ? 0.25 : 2.2 + Math.random() * 3.8);
      }
    }

    // ---- gaze: saccades when idle, look at the student when listening ----
    if (t > this.sacc.next) {
      this.sacc.x = (Math.random() - 0.5) * 0.9;
      this.sacc.y = (Math.random() - 0.5) * 0.5;
      this.sacc.next = t + 1 + Math.random() * 2.8;
    }
    const idleish = this.state === "idle" && this.expr === "neutral";
    const gx = c.gazeX + (idleish ? this.sacc.x : this.state === "speaking" ? this.sacc.x * 0.3 : 0);
    const gy = c.gazeY + (idleish ? this.sacc.y : 0);

    // ---- slow head turns (parallax) ----
    if (t > this.turnNext) {
      this.turnTarget = this.state === "listening" ? 0 : (Math.random() - 0.5) * (this.state === "speaking" ? 1.2 : 0.8);
      this.turnNext = t + 2.5 + Math.random() * 4;
    }
    this.turn += (this.turnTarget + gx * 0.25 - this.turn) * k(1.6);

    const breath = Math.sin(t * 2.1);
    const sway = Math.sin(t * 0.9) * 1.6;
    const tilt = c.tilt + sway + (this.state === "thinking" ? Math.sin(t * 1.3) * 2.5 : 0);
    const turn = this.turn;

    // ---- apply ----
    this.set("body", "transform", `translate(0 ${(breath * 1.1).toFixed(2)})`);
    this.set("ribbon", "transform", `rotate(${(breath * 1.2).toFixed(2)} 200 424)`);
    this.set("hairBack", "transform", `translate(${(-turn * 3).toFixed(2)} ${(breath * 1.5).toFixed(2)}) rotate(${(-tilt * 0.35).toFixed(2)} 200 120)`);
    this.set("head", "transform", `translate(${(turn * 5).toFixed(2)} ${(breath * 1.6 + this.nod * 4).toFixed(2)}) rotate(${tilt.toFixed(2)} 200 300)`);
    this.set("features", "transform", `translate(${(turn * 7 + gx * 1.2).toFixed(2)} ${(gy * 1.5).toFixed(2)})`);
    this.set("hairFront", "transform", `translate(${(turn * 5.5).toFixed(2)} 0)`);
    const lock = Math.sin(t * 1.7) * 2 - tilt * 0.4;
    this.set("lockL", "transform", `rotate(${lock.toFixed(2)} 148 176)`);
    this.set("lockR", "transform", `rotate(${(Math.sin(t * 1.7 + 0.8) * 2 - tilt * 0.4).toFixed(2)} 252 176)`);
    const bounce = this.state === "speaking" ? level * 10 : 0;
    this.set("ahoge", "transform", `rotate(${(Math.sin(t * 2.6) * 5 + bounce).toFixed(2)} 210 94)`);

    // eyes
    const happyEyes = c.eyeSmile > 0.5;
    const open = Math.max(0.06, c.eyeOpen * (1 - this.blink));
    for (const s of ["L", "R"] as const) {
      this.set(`eye${s}`, "transform", `scale(1 ${open.toFixed(3)})`);
      this.set(`eye${s}`, "opacity", happyEyes || this.blink > 0.85 ? "0" : "1");
      this.set(`eyeClosed${s}`, "opacity", !happyEyes && this.blink > 0.85 ? "1" : "0");
      this.set(`eyeHappy${s}`, "opacity", happyEyes ? "1" : "0");
      const ix = (s === "L" ? gx : -gx) * 6;
      this.set(`iris${s}`, "transform", `translate(${ix.toFixed(2)} ${(gy * 4).toFixed(2)})`);
    }
    // brows
    const by = c.browY - this.mouth * 1.2;
    this.set("browL", "transform", `translate(0 ${(by - c.browAsym).toFixed(2)}) rotate(${(-c.browTilt).toFixed(2)} 165 199)`);
    this.set("browR", "transform", `translate(0 ${by.toFixed(2)}) rotate(${c.browTilt.toFixed(2)} 235 199)`);

    // mouth
    const o = Math.max(this.mouth, c.round * 0.6);
    const s = c.smile * (1 - this.mouth * 0.5);
    const w = 9 + this.mouth * 2.5 - c.round * 3.5 + Math.max(0, s) * 1.5;
    if (o < 0.06) {
      this.set("mouth", "d", `M${(200 - w).toFixed(1)} 287 Q200 ${(287 + 6 * s).toFixed(1)} ${(200 + w).toFixed(1)} 287`);
      this.set("mouth", "fill", "none");
      this.set("tongue", "ry", "0");
    } else {
      const top = 286 - 1 - o * 2 + Math.max(0, s) * 3;
      const bottom = 287 + 4 + o * 16 + s * 2;
      this.set("mouth", "d", `M${(200 - w).toFixed(1)} 287 Q200 ${top.toFixed(1)} ${(200 + w).toFixed(1)} 287 Q200 ${bottom.toFixed(1)} ${(200 - w).toFixed(1)} 287 Z`);
      this.set("mouth", "fill", "#a8324f");
      this.set("tongue", "cy", (287 + o * 9).toFixed(1));
      this.set("tongue", "rx", (w * 0.5).toFixed(1));
      this.set("tongue", "ry", (o * 3.4).toFixed(1));
    }
    this.set("blush", "opacity", Math.min(1, c.blush * 1.6).toFixed(2));

    // headphone LED shows the state
    const led = LED[this.state];
    const ledOn = this.state !== "idle";
    const pulse = ledOn ? 0.6 + 0.4 * Math.sin(t * (this.state === "thinking" ? 5 : 3)) : 0.25;
    this.set("led", "fill", led);
    this.set("led", "opacity", pulse.toFixed(2));
    this.set("ledGlow", "fill", led);
    this.set("ledGlow", "opacity", ledOn ? (pulse * 0.8).toFixed(2) : "0");

    // effects
    const fx = tg.fx;
    if (fx !== this.fxOn) {
      for (const [name, part] of [["sparkle", "fxSparkle"], ["think", "fxThink"], ["question", "fxQuestion"], ["bang", "fxBang"]] as const) {
        this.set(part, "opacity", fx === name ? "1" : "0");
      }
      this.fxOn = fx;
    }
    if (fx === "think") this.set("fxThink", "transform", `translate(0 ${(Math.sin(t * 2) * 3).toFixed(2)})`);
    if (fx === "sparkle") this.set("fxSparkle", "opacity", (0.6 + 0.4 * Math.sin(t * 4)).toFixed(2));
  }

  dispose() {
    this.visible = false;
    this.schedule();
    document.removeEventListener("visibilitychange", this.schedule);
  }
}
