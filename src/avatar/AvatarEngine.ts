// Three.js avatar with an FPS governor: renders only as often as the current state needs,
// and not at all when hidden. Works with the bundled avatar.glb or any GLB with ARKit/Oculus blendshapes.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BoneRig } from "./boneRig";

export type AvatarState = "idle" | "listening" | "thinking" | "speaking";
export type Emotion = "happy" | "neutral" | "concerned";
export type Quality = "low" | "high";

const FPS: Record<AvatarState, [number, number]> = {
  // [high, low]
  idle: [10, 6],
  listening: [24, 15],
  thinking: [15, 10],
  speaking: [30, 20],
};

interface MorphRef {
  mesh: THREE.Mesh;
  index: number;
}

export class AvatarEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50);
  private clock = new THREE.Timer();
  private model: THREE.Object3D | null = null;
  private modelTop = -Infinity; // highest visible point (top of the hair)
  private parts: Record<string, THREE.Object3D | undefined> = {};
  private morphs: Record<string, MorphRef[]> = {};
  private timer: number | null = null;
  private raf: number | null = null;
  private visible = true;
  private ro: ResizeObserver;
  private state: AvatarState = "idle";
  private emotion: Emotion = "happy";
  private quality: Quality;
  // smoothed animation values
  private v = { mouth: 0, tiltZ: 0, lean: 0, lookX: 0, lookY: 0, brow: 0, smile: 1, blink: 0 };
  private nextBlink = 2;
  private blinkT = -1;
  private saccade = { x: 0, y: 0, next: 1 };
  private nod = 0;
  frames = 0;
  idleFps = 0; // from settings; 0 = built-in default
  bone: BoneRig | null = null;
  /** Mouse position relative to her face (CSS px) and when it last moved; she follows it with eyes and head. */
  private cursor = { x: 0, y: 0, at: 0 };
  private expr = "neutral";
  private gx = 0;
  private gy = 0;
  private gesture = { tilt: 0, until: 0, next: 0 };
  setCursor(x: number, y: number) {
    this.cursor = { x, y, at: performance.now() };
  }
  setExpression(e: string) {
    this.expr = e;
  }
  facing = 1; // +1: model faces +Z (glTF convention); -1 if it was exported facing away

  constructor(
    private canvas: HTMLCanvasElement,
    quality: Quality,
    private getLevel: () => number,
  ) {
    this.quality = quality;
    this.renderer = this.makeRenderer();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x5b4fd6, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(1.5, 2.5, 3);
    this.scene.add(key);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  private makeRenderer() {
    const r = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: this.quality === "high",
      alpha: true,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });
    r.setPixelRatio(this.quality === "high" ? Math.min(window.devicePixelRatio, 1.5) : Math.min(window.devicePixelRatio, 1) * 0.75);
    r.outputColorSpace = THREE.SRGBColorSpace;
    return r;
  }

  private onVisibility = () => this.schedule();

  async load(buffer?: ArrayBuffer) {
    const loader = new GLTFLoader();
    const gltf = buffer ? await loader.parseAsync(buffer, "") : await loader.loadAsync("/avatar.glb");
    if (this.model) {
      this.scene.remove(this.model);
      disposeObject(this.model);
    }
    this.model = gltf.scene;
    this.parts = {};
    this.morphs = {};
    const gradient = toonGradient();
    this.model.traverse((o) => {
      if (o.name) this.parts[o.name] = o;
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        // Cheap cel shading for the bundled avatar; keep PBR for custom models.
        if (!buffer) {
          const src = m.material as THREE.MeshStandardMaterial;
          m.material = new THREE.MeshToonMaterial({
            color: src.color,
            gradientMap: gradient,
            transparent: src.transparent,
            opacity: src.opacity,
          });
          src.dispose();
        }
        if (m.morphTargetDictionary) {
          for (const [name, index] of Object.entries(m.morphTargetDictionary)) {
            (this.morphs[name] ||= []).push({ mesh: m, index });
          }
        }
      }
    });
    // Custom rigs: find a head bone to drive.
    if (!this.parts.HeadPivot) {
      let head: THREE.Object3D | undefined;
      this.model.traverse((o) => {
        if (!head && /head/i.test(o.name) && !/top|end/i.test(o.name)) head = o;
      });
      this.parts.HeadPivot = head;
    }
    // Bone-rigged anime models without blendshapes (e.g. Auto-Rig Pro exports): drive face bones.
    this.bone?.dispose();
    const parser = gltf.parser as unknown as { json: { meshes?: { name?: string }[] }; associations: Map<THREE.Object3D, { meshes?: number }> };
    const nameOf = (o: THREE.Object3D) => {
      const a = parser.associations.get(o);
      return (a?.meshes !== undefined && parser.json.meshes?.[a.meshes]?.name) || o.name;
    };
    this.bone = buffer ? BoneRig.detect(this.model, gltf.animations, nameOf, this.quality === "low" ? 768 : 2048) : null;
    if (this.bone) {
      this.parts.HeadPivot = undefined;
      this.bone.setLowQuality(this.quality === "low");
    }
    this.scene.add(this.model);
    this.model.updateMatrixWorld(true);
    this.modelTop = -Infinity;
    if (this.bone) {
      // precise (skinned) bounds are slow, so they are measured once per model
      this.model.traverseVisible((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) this.modelTop = Math.max(this.modelTop, new THREE.Box3().setFromObject(o, true).max.y);
      });
    }
    this.frame();
    this.resize();
    this.schedule();
  }

  private frame() {
    if (!this.model) return;
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const head = this.bone?.headWorld();
    if (head) {
      // head-and-shoulders: from just above the head to the chest
      const H = size.y;
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      // Head bones sit at the neck and anime hair is tall: frame up to the real top of the hair.
      const top = Math.max(head.y + H * 0.125, Math.min(this.modelTop, head.y + H * 0.45)) + H * 0.015;
      const bottom = head.y - H * 0.275;
      const viewH = top - bottom;
      const center = new THREE.Vector3(head.x, (top + bottom) / 2, head.z);
      const dist = Math.max((viewH / 2) / tanHalf, (H * 0.13) / (tanHalf * Math.max(0.3, this.camera.aspect)));
      this.camera.near = dist * 0.05;
      this.camera.far = dist * 20;
      this.camera.updateProjectionMatrix();
      this.camera.position.set(center.x, center.y, center.z + dist * this.facing);
      this.camera.lookAt(center);
      return;
    }
    // Head-and-shoulders framing: look at the upper ~40% of the model.
    const target = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y - size.y * 0.3, (box.min.z + box.max.z) / 2);
    // Fit the head-and-shoulders region in both directions (narrow sidebars are width-limited).
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const distH = (size.y * 0.55) / tanHalf;
    const distW = (Math.max(size.x, size.z) * 0.62) / (tanHalf * Math.max(0.3, this.camera.aspect));
    const dist = Math.max(distH, distW);
    this.camera.position.set(target.x, target.y + size.y * 0.03, target.z + dist);
    this.camera.lookAt(target);
  }

  private resize() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.frame();
    this.renderOnce();
  }

  setState(s: AvatarState) {
    if (s === this.state) return;
    this.state = s;
    this.schedule();
  }
  setEmotion(e: Emotion) {
    this.emotion = e;
  }
  setVisible(v: boolean) {
    this.visible = v;
    this.schedule();
  }
  setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    this.bone?.setLowQuality(q === "low");
    this.renderer.setPixelRatio(q === "high" ? Math.min(window.devicePixelRatio, 1.5) : Math.min(window.devicePixelRatio, 1) * 0.75);
    this.resize();
    this.schedule();
  }

  /** (Re)starts the loop at the FPS the current state needs; stops it entirely when hidden. */
  private schedule() {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.timer = this.raf = null;
    if (!this.visible || document.hidden || !this.model) return;
    const base = FPS[this.state][this.quality === "high" ? 0 : 1];
    const fps = this.state === "idle" && this.idleFps ? (this.quality === "high" ? this.idleFps : Math.max(4, Math.round(this.idleFps * 0.6))) : base;
    const tick = () => {
      this.raf = requestAnimationFrame(() => {
        this.update();
        this.renderer.render(this.scene, this.camera);
        this.frames++;
        this.timer = window.setTimeout(tick, 1000 / fps);
      });
    };
    tick();
  }

  private renderOnce() {
    if (this.model) this.renderer.render(this.scene, this.camera);
  }

  private update() {
    this.clock.update();
    const dt = Math.min(0.2, this.clock.getDelta());
    const t = this.clock.getElapsed();
    const v = this.v;
    const k = (rate: number) => 1 - Math.exp(-rate * dt); // frame-rate independent smoothing
    const s = this.state;

    // targets per state
    const level = s === "speaking" ? this.getLevel() : 0;
    const mouthTarget = Math.min(1, level * 1.6);
    v.mouth += (mouthTarget - v.mouth) * k(mouthTarget > v.mouth ? 30 : 14);
    v.tiltZ += ((s === "listening" ? 0.12 : s === "thinking" ? -0.07 : 0) - v.tiltZ) * k(4);
    v.lean += ((s === "listening" ? 0.08 : s === "thinking" ? -0.06 : 0) - v.lean) * k(4);
    v.brow += ((s === "listening" ? 0.025 : s === "thinking" ? 0.018 : this.emotion === "concerned" ? -0.01 : 0) - v.brow) * k(5);
    v.smile += ((this.emotion === "concerned" ? -0.5 : this.emotion === "neutral" ? 0.5 : 1) - v.smile) * k(3);

    // eye saccades / thinking gaze
    if (t > this.saccade.next) {
      this.saccade.x = (Math.random() - 0.5) * 0.025;
      this.saccade.y = (Math.random() - 0.5) * 0.015;
      this.saccade.next = t + 1.2 + Math.random() * 2.5;
    }
    const lookX = s === "thinking" ? 0.022 : s === "listening" ? 0 : this.saccade.x;
    const lookY = s === "thinking" ? 0.02 : s === "listening" ? 0 : this.saccade.y;
    v.lookX += (lookX - v.lookX) * k(8);
    v.lookY += (lookY - v.lookY) * k(8);

    // blinking
    if (this.blinkT < 0 && t > this.nextBlink) this.blinkT = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const p = this.blinkT / 0.16;
      v.blink = p < 0.5 ? p * 2 : Math.max(0, 2 - p * 2);
      if (p >= 1) {
        this.blinkT = -1;
        v.blink = 0;
        this.nextBlink = t + 2 + Math.random() * 4 + (Math.random() < 0.2 ? -1.7 : 0);
      }
    }

    // speech nods
    if (s === "speaking") this.nod += (level * 0.07 - this.nod) * k(6);
    else this.nod *= 1 - k(4);

    if (this.bone) {
      const now = performance.now();
      const e = this.expr;
      // gaze target: the mouse if it moved in the last 4 s, else idle glances; moods override
      const following = now - this.cursor.at < 4000;
      let tx = following ? THREE.MathUtils.clamp(this.cursor.x / 420, -1, 1) : THREE.MathUtils.clamp(v.lookX / 0.025, -1, 1);
      let ty = following ? THREE.MathUtils.clamp(-this.cursor.y / 320, -1, 1) : THREE.MathUtils.clamp(v.lookY / 0.02, -1, 1);
      if (s === "thinking" || e === "thinking") [tx, ty] = [-0.6, 0.7]; // looks up and aside while thinking
      if (s === "listening" && !following) [tx, ty] = [0, 0]; // attentive: looks at you
      if (e === "sad") ty = -0.6;
      this.gx += (tx - this.gx) * k(following ? 7 : 4);
      this.gy += (ty - this.gy) * k(following ? 7 : 4);
      // small head gestures while talking (a new tilt every couple of sentences)
      if (s === "speaking" && t > this.gesture.next) {
        this.gesture = { tilt: (Math.random() - 0.5) * 0.12, until: t + 1.2, next: t + 1.8 + Math.random() * 2.5 };
      }
      const gestureTilt = t < this.gesture.until ? this.gesture.tilt : 0;
      const moodTilt = e === "confused" ? 0.16 : e === "happy" ? 0.08 : e === "sad" ? -0.04 : 0;
      const moodNod = e === "sad" ? 0.08 : e === "surprised" ? -0.06 : 0;
      this.bone.update(dt, {
        mouth: e === "surprised" ? Math.max(v.mouth, 0.35) : v.mouth,
        blink: e === "surprised" ? 0 : v.blink,
        smile: e === "happy" ? 1 : e === "sad" || e === "confused" ? -0.3 : v.smile,
        squint: e === "happy" ? 1 : 0,
        lookX: this.gx,
        lookY: this.gy,
        nod: Math.sin(t * 0.7) * 0.02 + v.lean + this.nod + moodNod - this.gy * 0.08,
        turn: Math.sin(t * 0.33) * 0.06 + this.gx * 0.22 + (s === "thinking" ? 0.12 : 0),
        tilt: Math.sin(t * 0.5) * 0.02 + v.tiltZ + moodTilt + gestureTilt,
        brow: v.brow / 0.025,
        breath: Math.sin(t * 1.9),
        sway: Math.sin(t * 0.42) * 0.015,
      });
      return;
    }

    // ---- apply to the bundled rig ----
    const P = this.parts;
    const head = P.HeadPivot;
    if (head) {
      head.rotation.x = Math.sin(t * 0.7) * 0.025 + v.lean + this.nod;
      head.rotation.y = Math.sin(t * 0.33) * 0.09 + (s === "thinking" ? 0.14 : 0);
      head.rotation.z = Math.sin(t * 0.5) * 0.02 + v.tiltZ;
    }
    if (P.Body) P.Body.scale.y = 1 + Math.sin(t * 1.7) * 0.01;
    for (const side of ["L", "R"]) {
      const eye = P[`Eye${side}`];
      if (eye) {
        eye.scale.y = Math.max(0.08, 1 - v.blink);
        eye.position.x = (side === "L" ? -0.165 : 0.165) + v.lookX;
        eye.position.y = 0.03 + v.lookY;
      }
      const brow = P[`Brow${side}`];
      if (brow) brow.position.y = 0.17 + v.brow + v.mouth * 0.01;
    }
    if (P.MouthInner) P.MouthInner.scale.y = 0.08 + v.mouth * 0.75;
    if (P.Smile) {
      P.Smile.scale.y = v.smile * (1 - v.mouth * 0.6);
      P.Smile.scale.x = 1 + v.mouth * 0.15;
    }

    // ---- apply to blendshape rigs (custom avatars) ----
    this.setMorph(["jawOpen", "mouthOpen", "viseme_aa", "MouthOpen", "A"], v.mouth);
    this.setMorph(["eyeBlinkLeft", "eyeBlink_L", "Blink_L"], v.blink);
    this.setMorph(["eyeBlinkRight", "eyeBlink_R", "Blink_R"], v.blink);
    this.setMorph(["eyesClosed", "Blink", "blink"], v.blink);
    this.setMorph(["mouthSmile", "mouthSmileLeft", "mouthSmileRight", "Joy", "Fun"], Math.max(0, v.smile) * 0.4);
    this.setMorph(["browInnerUp"], v.brow * 20);
  }

  private setMorph(names: string[], value: number) {
    for (const n of names) {
      const refs = this.morphs[n];
      if (!refs) continue;
      for (const r of refs) if (r.mesh.morphTargetInfluences) r.mesh.morphTargetInfluences[r.index] = THREE.MathUtils.clamp(value, 0, 1);
    }
  }

  dispose() {
    this.visible = false;
    this.schedule();
    this.ro.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.bone?.dispose();
    if (this.model) disposeObject(this.model);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

function toonGradient() {
  const data = new Uint8Array([90, 90, 90, 255, 180, 180, 180, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function disposeObject(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mat) => mat.dispose());
    }
  });
}
