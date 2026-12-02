// Drives bone-rigged anime models (e.g. Blender Auto-Rig Pro exports from Sketchfab) that have no
// facial blendshapes: jaw bone = mouth, eyelid bones = blink, eye bones = gaze, lip-corner bones = smile,
// head/neck bones = head motion. Also prepares such models for a cheap desktop companion:
// strips scenery, uses unlit materials (anime textures already contain the shading), applies the
// model's own rest pose and plays its idle/breath loop.
import * as THREE from "three";

export interface RigInputs {
  mouth: number; // 0..1
  blink: number; // 0..1
  smile: number; // -1..1
  lookX: number; // -1..1
  lookY: number; // -1..1
  nod: number; // radians
  tilt: number; // radians
  turn: number; // radians
  brow: number; // -1..1
  squint?: number; // 0..1 happy/soft eyes (partial lid close)
  breath?: number; // -1..1 breathing phase
  sway?: number; // radians, gentle upper-body sway
}

type Axis = "x" | "y" | "z";
interface Drive {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  restPos: THREE.Vector3;
}

/** Per-bone calibration: which local axis to rotate/move and by how much. Tuned against real exports. */
export const CALIB = {
  jaw: { axis: "x" as Axis, amount: 0.24 },
  lid: { axis: "x" as Axis, amount: -0.62 },
  eyeX: { axis: "y" as Axis, amount: 0.25 },
  eyeY: { axis: "x" as Axis, amount: -0.15 },
  smile: { axis: "y" as Axis, amount: 0.005 }, // translation in bone-local units (scaled by model size)
  head: { nod: "x" as Axis, turn: "y" as Axis, tilt: "z" as Axis, sign: 1 },
  brow: { axis: "y" as Axis, amount: 0.004 },
  irisX: 0.03, // texture-space slide of the eye texture at full gaze
  irisY: 0.02,
  breath: { axis: "x" as Axis, swayAxis: "y" as Axis, shoulderAxis: "z" as Axis, spine: 0.012, chest: 0.018, shoulder: 0.02 },
};

const PATTERNS: Record<string, RegExp> = {
  head: /^headx_\d+$/i,
  neck: /^neckx_\d+$/i,
  jaw: /^jawbonex_\d+$/i,
  lidL: /^eyelid_topl_\d+$/i, // deform bones (the c_ controllers do not deform after export)
  lidR: /^eyelid_topr_\d+$/i,
  eyeL: /^c_eyel_\d+$/i,
  eyeR: /^c_eyer_\d+$/i,
  smileL: /^c_lips_smilel_\d+$/i,
  smileR: /^c_lips_smiler_\d+$/i,
  browL: /^c_eyebrow_fulll_\d+$/i,
  browR: /^c_eyebrow_fullr_\d+$/i,
  spine: /^spine_02x_\d+$/i,
  chest: /^spine_03x_\d+$/i,
  shoulderL: /^shoulderl_\d+$/i,
  shoulderR: /^shoulderr_\d+$/i,
};

const SCENERY = /^(Map_|Platform|Wall|Blackboard|Floor|Ground|Plane)/i;
const OFFSCREEN = /(Shoes|Socks|Underwear|Boots|Leg)/i; // never visible in a head-and-shoulders view
const OUTLINE = /OutLine|Outline/;

/** Downscales a decoded texture in place. Sketchfab exports often ship 4K maps; at desktop-companion
 * size 1024 px is visually identical and uses ~16x less memory. */
function shrinkTexture(tex: THREE.Texture | null | undefined, max: number, done: Set<THREE.Texture>) {
  if (!tex || done.has(tex)) return;
  done.add(tex);
  const img = tex.image as (ImageBitmap | HTMLImageElement | HTMLCanvasElement) & { close?: () => void };
  if (!img || !img.width || Math.max(img.width, img.height) <= max) return;
  const k = max / Math.max(img.width, img.height);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  tex.image = c;
  tex.needsUpdate = true;
}

function disposeMaterial(m: THREE.Material) {
  for (const v of Object.values(m)) {
    if (v && (v as THREE.Texture).isTexture) {
      ((v as THREE.Texture).image as { close?: () => void })?.close?.();
      (v as THREE.Texture).dispose();
    }
  }
  m.dispose();
}

export class BoneRig {
  private drives: Record<string, Drive> = {};
  private mixer: THREE.AnimationMixer | null = null;
  private outlines: THREE.Object3D[] = [];
  /** Anime-style eyes: the iris moves by sliding the eye texture (the eye bones don't deform this mesh). */
  private eyeTex: THREE.Texture | null = null;
  private scale = 1;
  triangles = 0;
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();

  /** Returns a rig if the model has a recognisable head bone and no blendshape face. */
  static detect(
    root: THREE.Object3D,
    clips: THREE.AnimationClip[],
    nameOf: (o: THREE.Object3D) => string = (o) => o.name,
    maxTexture = 1024,
  ): BoneRig | null {
    let head = false;
    let morphs = false;
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone && PATTERNS.head.test(o.name)) head = true;
      const m = o as THREE.Mesh;
      if (m.isMesh && m.morphTargetDictionary && Object.keys(m.morphTargetDictionary).length) morphs = true;
    });
    return head && !morphs ? new BoneRig(root, clips, nameOf, maxTexture) : null;
  }

  private constructor(
    private root: THREE.Object3D,
    clips: THREE.AnimationClip[],
    nameOf: (o: THREE.Object3D) => string,
    maxTexture = 1024,
  ) {
    const shrunk = new Set<THREE.Texture>();
    // 1) scenery out, unlit materials, offscreen parts hidden
    const remove: THREE.Object3D[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const name = nameOf(m); // original glTF mesh name (scene nodes are often just "Object_N")
      if (SCENERY.test(name)) {
        remove.push(m);
        (Array.isArray(m.material) ? m.material : [m.material]).forEach(disposeMaterial);
        m.geometry.dispose();
        return;
      }
      if (OFFSCREEN.test(name)) {
        m.visible = false;
        return;
      }
      if (OUTLINE.test(name)) this.outlines.push(m);
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const unlit = mats.map((src) => {
        const s = src as THREE.MeshStandardMaterial;
        // "Shadeless" exports (Sketchfab anime models) keep the texture/colour in the emissive slot
        // with a black base colour; unlit rendering should show exactly that.
        const emissiveOnly = !s.map && (!!s.emissiveMap || (s.emissive && s.emissive.getHex() !== 0));
        const b = new THREE.MeshBasicMaterial({
          map: s.map ?? s.emissiveMap ?? null,
          color: emissiveOnly ? (s.emissiveMap ? new THREE.Color(0xffffff) : s.emissive.clone()) : (s.color ?? new THREE.Color(0xffffff)),
          transparent: s.transparent,
          opacity: s.opacity,
          alphaTest: s.alphaTest,
          side: s.side,
          depthWrite: s.depthWrite,
        });
        if (b.map) {
          b.map.colorSpace = THREE.SRGBColorSpace;
          shrinkTexture(b.map, maxTexture, shrunk);
        }
        s.dispose();
        return b;
      });
      m.material = Array.isArray(m.material) ? unlit : unlit[0];
      if (/(^|_)Eye_[LR](_|$)/.test(name) && !Array.isArray(m.material) && (m.material as THREE.MeshBasicMaterial).map) {
        // give the eyes their own texture object (same image) so sliding it doesn't move the eyelashes
        const mat = (m.material as THREE.MeshBasicMaterial).clone();
        if (!this.eyeTex) {
          this.eyeTex = mat.map!.clone();
          this.eyeTex.needsUpdate = true;
        }
        mat.map = this.eyeTex;
        m.material = mat;
      }
      m.frustumCulled = false; // skinned bounds are bind-pose; avoid popping
      const g = m.geometry;
      this.triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    remove.forEach((o) => o.removeFromParent());

    // 2) the model's own rest pose + breathing/hair loop
    this.mixer = new THREE.AnimationMixer(root);
    for (const clip of clips) {
      const a = this.mixer.clipAction(clip);
      if (clip.duration < 0.05) {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
      a.play();
    }
    this.mixer.update(0);

    // 3) bones we drive, with their rest transforms
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!(o as THREE.Bone).isBone) return;
      for (const [key, re] of Object.entries(PATTERNS)) {
        if (!this.drives[key] && re.test(o.name)) {
          this.drives[key] = { bone: o as THREE.Bone, rest: o.quaternion.clone(), restPos: o.position.clone() };
        }
      }
    });
    const box = new THREE.Box3().setFromObject(root);
    this.scale = Math.max(1e-3, box.getSize(new THREE.Vector3()).y);
  }

  get found() {
    return Object.keys(this.drives);
  }

  setLowQuality(low: boolean) {
    this.outlines.forEach((o) => (o.visible = !low)); // outlines double the triangle count
  }

  /** World position of the head bone (for framing). */
  headWorld(): THREE.Vector3 | null {
    const h = this.drives.head?.bone;
    if (!h) return null;
    this.root.updateMatrixWorld(true);
    return h.getWorldPosition(new THREE.Vector3());
  }

  private rot(key: string, axis: Axis, angle: number, extra?: [Axis, number][]) {
    const d = this.drives[key];
    if (!d) return;
    this.tmpE.set(0, 0, 0);
    this.tmpE[axis] = angle;
    for (const [a, v] of extra ?? []) this.tmpE[a] += v;
    this.tmpQ.setFromEuler(this.tmpE);
    d.bone.quaternion.copy(d.rest).multiply(this.tmpQ);
  }

  private move(key: string, axis: Axis, delta: number) {
    const d = this.drives[key];
    if (!d) return;
    d.bone.position.copy(d.restPos);
    d.bone.position[axis] += delta;
  }

  update(dt: number, p: RigInputs) {
    this.mixer?.update(dt);
    const C = CALIB;
    const s = C.head.sign;
    // head: neck takes a third, head the rest (more natural than a stiff neck)
    this.rot("neck", C.head.nod, p.nod * 0.35 * s, [
      [C.head.turn, p.turn * 0.35],
      [C.head.tilt, p.tilt * 0.35],
    ]);
    this.rot("head", C.head.nod, p.nod * 0.65 * s, [
      [C.head.turn, p.turn * 0.65],
      [C.head.tilt, p.tilt * 0.65],
    ]);
    this.rot("jaw", C.jaw.axis, p.mouth * C.jaw.amount);
    const lid = Math.min(1, Math.max(p.blink, (p.squint ?? 0) * 0.35)) * C.lid.amount;
    this.rot("lidL", C.lid.axis, lid);
    this.rot("lidR", C.lid.axis, lid);
    if (this.eyeTex) {
      // positive lookX = her eyes to the viewer's right; calibrated against the Mahiro export
      this.eyeTex.offset.set(-p.lookX * C.irisX, p.lookY * C.irisY);
    } else {
      this.rot("eyeL", C.eyeX.axis, p.lookX * C.eyeX.amount, [[C.eyeY.axis, p.lookY * C.eyeY.amount]]);
      this.rot("eyeR", C.eyeX.axis, p.lookX * C.eyeX.amount, [[C.eyeY.axis, p.lookY * C.eyeY.amount]]);
    }
    const breathe = p.breath ?? 0;
    this.rot("spine", C.breath.axis, breathe * C.breath.spine, [[C.breath.swayAxis, p.sway ?? 0]]);
    this.rot("chest", C.breath.axis, breathe * C.breath.chest);
    this.rot("shoulderL", C.breath.shoulderAxis, breathe * C.breath.shoulder);
    this.rot("shoulderR", C.breath.shoulderAxis, -breathe * C.breath.shoulder);
    const sm = p.smile * C.smile.amount * this.scale;
    this.move("smileL", C.smile.axis, sm);
    this.move("smileR", C.smile.axis, sm);
    const br = p.brow * C.brow.amount * this.scale;
    this.move("browL", C.brow.axis, br);
    this.move("browR", C.brow.axis, br);
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.mixer = null;
  }
}
