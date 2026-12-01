// Draws the anime rig as pre-rasterised layer bitmaps on a <canvas>.
// Each layer of the SVG source art is rendered to an ImageBitmap once (on load / resize / character
// change); every frame then only composites ~20 bitmaps with transforms, plus two tiny vector paths
// (mouth, iris clip). That is far cheaper than re-rasterising vector art on every frame.

type Pose = Record<string, Record<string, string>>;

interface Layer {
  id: string;
  chain: string[]; // pose parts whose transforms apply, outermost first ("@blinkL" = blink about the eye centre)
  bitmap: ImageBitmap | null;
  box: [number, number, number, number]; // where the cropped bitmap sits, in viewBox units
  alphaPart?: string; // pose part whose opacity attribute gates/fades this layer
}

const VB_W = 400;
const VB_H = 520;
const EYE = { L: { x: 166, flip: false }, R: { x: 234, flip: true } } as const;

/** Parses the small SVG transform subset the rig emits into a matrix. */
export function parseTransform(t: string | undefined): DOMMatrix {
  const m = new DOMMatrix();
  if (!t) return m;
  for (const [, fn, args] of t.matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)) {
    const a = args.trim().split(/[\s,]+/).map(Number);
    if (fn === "translate") m.translateSelf(a[0] || 0, a[1] || 0);
    else if (fn === "scale") m.scaleSelf(a[0], a.length > 1 ? a[1] : a[0]);
    else if (a.length >= 3) m.translateSelf(a[1], a[2]).rotateSelf(a[0]).translateSelf(-a[1], -a[2]);
    else m.rotateSelf(a[0]);
  }
  return m;
}

function eyeLocal(side: "L" | "R") {
  const m = new DOMMatrix().translateSelf(EYE[side].x, 238);
  return EYE[side].flip ? m.scaleSelf(-1, 1) : m;
}

export class CanvasRenderer {
  private ctx: CanvasRenderingContext2D;
  private layers: Layer[] = [];
  private base = new DOMMatrix();
  private sclera: Path2D;
  private ready = false;
  private building = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private svg: SVGSVGElement,
    private quality: () => number, // extra resolution factor (1 normal, 0.75 low)
  ) {
    this.ctx = canvas.getContext("2d", { alpha: true, desynchronized: false })!;
    this.sclera = new Path2D(svg.querySelector("#scleraL path")?.getAttribute("d") ?? "");
  }

  /** (Re)builds the layer bitmaps for the current size and palette. */
  async build() {
    const job = ++this.building;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = (window.devicePixelRatio || 1) * this.quality();
    const W = Math.max(1, Math.round(rect.width * dpr));
    const H = Math.max(1, Math.round(rect.height * dpr));
    this.canvas.width = W;
    this.canvas.height = H;
    const k = Math.min(W / VB_W, H / VB_H);
    this.base = new DOMMatrix().translateSelf((W - VB_W * k) / 2, (H - VB_H * k) / 2).scaleSelf(k, k);
    const bw = Math.round(VB_W * k);
    const bh = Math.round(VB_H * k);

    const q = (sel: string) => this.svg.querySelector(`[data-part="${sel}"]`);
    const html = (el: Element | null, strip = true) => {
      if (!el) return "";
      const c = el.cloneNode(true) as Element;
      if (strip) {
        c.removeAttribute("transform");
        c.removeAttribute("opacity");
      }
      return c.outerHTML;
    };
    const wrapEye = (side: "L" | "R", inner: string) =>
      `<g transform="translate(${EYE[side].x} 238)${EYE[side].flip ? " scale(-1 1)" : ""}">${inner}</g>`;
    const eyeWhite = (side: "L" | "R") => {
      const eye = q(`eye${side}`);
      if (!eye) return "";
      return wrapEye(side, [...eye.children].filter((c) => !c.hasAttribute("clip-path")).map((c) => c.outerHTML).join(""));
    };
    const headBase = () => {
      const head = q("head");
      if (!head) return "";
      return [...head.children].filter((c) => !["features", "hairFront", "phones"].includes((c as HTMLElement).dataset?.part ?? "")).map((c) => c.outerHTML).join("");
    };
    const phones = () => {
      const p = q("phones")?.cloneNode(true) as Element | undefined;
      if (!p) return "";
      p.querySelectorAll('[data-part="led"],[data-part="ledGlow"]').forEach((e) => e.remove());
      p.removeAttribute("transform");
      return p.outerHTML;
    };

    const defs: [string, string[], string, string?][] = [
      ["hairBack", ["hairBack"], html(q("hairBack"))],
      ["body", ["body"], html(q("body"))],
      ["headBase", ["head"], headBase()],
      ["blush", ["head", "features"], html(q("blush")), "blush"],
      ["nose", ["head", "features"], html(q("nose"))],
      ["eyeWhiteL", ["head", "features", "@blinkL"], eyeWhite("L"), "eyeL"],
      ["irisL", ["head", "features", "@blinkL", "@irisL"], wrapEye("L", html(q("irisL"))), "eyeL"],
      ["eyeClosedL", ["head", "features"], wrapEye("L", html(q("eyeClosedL"))), "eyeClosedL"],
      ["eyeHappyL", ["head", "features"], wrapEye("L", html(q("eyeHappyL"))), "eyeHappyL"],
      ["eyeWhiteR", ["head", "features", "@blinkR"], eyeWhite("R"), "eyeR"],
      ["irisR", ["head", "features", "@blinkR", "@irisR"], wrapEye("R", html(q("irisR"))), "eyeR"],
      ["eyeClosedR", ["head", "features"], wrapEye("R", html(q("eyeClosedR"))), "eyeClosedR"],
      ["eyeHappyR", ["head", "features"], wrapEye("R", html(q("eyeHappyR"))), "eyeHappyR"],
      ["browL", ["head", "features", "browL"], html(q("browL"))],
      ["browR", ["head", "features", "browR"], html(q("browR"))],
      ["@mouth", ["head", "features"], ""],
      ["crown", ["head", "hairFront"], html(q("crown"))],
      ["lockL", ["head", "hairFront", "lockL"], html(q("lockL"))],
      ["lockR", ["head", "hairFront", "lockR"], html(q("lockR"))],
      ["bangs", ["head", "hairFront"], html(q("bangs"))],
      ["ahoge", ["head", "hairFront", "ahoge"], html(q("ahoge"))],
      ["phones", ["head"], phones()],
      ["@led", ["head"], ""],
      ["fxSparkle", [], html(q("fxSparkle")), "fxSparkle"],
      ["fxThink", ["fxThink"], html(q("fxThink")), "fxThink"],
      ["fxQuestion", [], html(q("fxQuestion")), "fxQuestion"],
      ["fxBang", [], html(q("fxBang")), "fxBang"],
    ];
    const style = this.svg.getAttribute("style") ?? "";
    const defsHtml = this.svg.querySelector("defs")?.outerHTML ?? "";
    const layers = await Promise.all(
      defs.map(async ([id, chain, content, alphaPart]): Promise<Layer> => {
        if (id.startsWith("@") || !content) return { id, chain, bitmap: null, alphaPart, box: [0, 0, 0, 0] };
        const src = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VB_W} ${VB_H}" width="${bw}" height="${bh}" style="${style}">${defsHtml}${content}</svg>`;
        const url = URL.createObjectURL(new Blob([src], { type: "image/svg+xml" }));
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          // Crop to the visible pixels: most layers (eyes, brows, ahoge…) cover a tiny part of the frame.
          const off = new OffscreenCanvas(bw, bh);
          const octx = off.getContext("2d", { willReadFrequently: true })!;
          octx.drawImage(img, 0, 0, bw, bh);
          const data = octx.getImageData(0, 0, bw, bh).data;
          let x0 = bw, y0 = bh, x1 = -1, y1 = -1;
          for (let y = 0; y < bh; y++) {
            const row = y * bw * 4;
            for (let x = 0; x < bw; x++) {
              if (data[row + x * 4 + 3] > 2) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
              }
            }
          }
          if (x1 < 0) return { id, chain, alphaPart, bitmap: null, box: [0, 0, 0, 0] };
          x0 = Math.max(0, x0 - 1);
          y0 = Math.max(0, y0 - 1);
          const w = Math.min(bw - x0, x1 - x0 + 3);
          const h = Math.min(bh - y0, y1 - y0 + 3);
          const bitmap = await createImageBitmap(off, x0, y0, w, h);
          const kx = VB_W / bw;
          const ky = VB_H / bh;
          return { id, chain, alphaPart, bitmap, box: [x0 * kx, y0 * ky, w * kx, h * ky] };
        } finally {
          URL.revokeObjectURL(url);
        }
      }),
    );
    if (job !== this.building) {
      layers.forEach((l) => l.bitmap?.close());
      return;
    }
    this.layers.forEach((l) => l.bitmap?.close());
    this.layers = layers;
    this.ready = true;
  }

  private matrix(chain: string[], pose: Pose): DOMMatrix {
    const m = DOMMatrix.fromMatrix(this.base);
    for (const p of chain) {
      if (p === "@blinkL" || p === "@blinkR") {
        const side = p.endsWith("L") ? "L" : "R";
        const s = parseTransform(pose[`eye${side}`]?.transform); // "scale(1 s)" about the eye centre
        m.translateSelf(EYE[side].x, 238).multiplySelf(s).translateSelf(-EYE[side].x, -238);
      } else if (p === "@irisL" || p === "@irisR") {
        const side = p.endsWith("L") ? "L" : "R";
        const t = parseTransform(pose[`iris${side}`]?.transform); // local (possibly mirrored) offset
        m.translateSelf(EYE[side].flip ? -t.e : t.e, t.f);
      } else m.multiplySelf(parseTransform(pose[p]?.transform));
    }
    return m;
  }

  draw(pose: Pose) {
    if (!this.ready) return;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const l of this.layers) {
      let alpha = 1;
      if (l.alphaPart) {
        const o = pose[l.alphaPart]?.opacity;
        alpha = o === undefined ? (l.alphaPart.startsWith("fx") || l.alphaPart.startsWith("eyeClosed") || l.alphaPart.startsWith("eyeHappy") ? 0 : 1) : Number(o);
        if (alpha <= 0.01) continue;
      }
      const m = this.matrix(l.chain, pose);
      if (l.id === "@mouth") {
        this.drawMouth(m, pose);
        continue;
      }
      if (l.id === "@led") {
        this.drawLed(m, pose);
        continue;
      }
      if (!l.bitmap) continue;
      ctx.globalAlpha = alpha;
      if (l.id === "irisL" || l.id === "irisR") {
        const side = l.id.endsWith("L") ? "L" : "R";
        ctx.save();
        ctx.setTransform(this.matrix(l.chain.slice(0, -1), pose));
        const clip = new Path2D();
        clip.addPath(this.sclera, eyeLocal(side));
        ctx.clip(clip);
        ctx.setTransform(m);
        ctx.drawImage(l.bitmap, l.box[0], l.box[1], l.box[2], l.box[3]);
        ctx.restore();
      } else {
        ctx.setTransform(m);
        ctx.drawImage(l.bitmap, l.box[0], l.box[1], l.box[2], l.box[3]);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawMouth(m: DOMMatrix, pose: Pose) {
    const mp = pose.mouth ?? {};
    const d = mp.d ?? "M191 287 Q200 293 209 287";
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.setTransform(m);
    const path = new Path2D(d);
    if (mp.fill && mp.fill !== "none") {
      ctx.fillStyle = mp.fill;
      ctx.fill(path);
      const t = pose.tongue ?? {};
      const ry = Number(t.ry ?? 0);
      if (ry > 0.05) {
        ctx.save();
        ctx.clip(path);
        ctx.fillStyle = "#ff8fa3";
        ctx.beginPath();
        ctx.ellipse(200, Number(t.cy ?? 292), Number(t.rx ?? 5), ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.strokeStyle = "#b8405e";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(path);
  }

  private drawLed(m: DOMMatrix, pose: Pose) {
    const ctx = this.ctx;
    ctx.setTransform(m);
    const glow = Number(pose.ledGlow?.opacity ?? 0);
    const color = pose.led?.fill ?? "#3dd6d0";
    if (glow > 0.02) {
      ctx.globalAlpha = glow * 0.5;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(119, 242, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = Number(pose.led?.opacity ?? 0.25);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(119, 242, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  dispose() {
    this.layers.forEach((l) => l.bitmap?.close());
    this.layers = [];
    this.ready = false;
  }
}
