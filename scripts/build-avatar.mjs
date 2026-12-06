// Builds the default Yuki avatar as a small GLB (public/avatar.glb).
// The model is original and stylised; parts are named so the runtime can animate them
// (HeadPivot, EyeL/EyeR, BrowL/BrowR, MouthInner, Smile, Body).
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { writeFileSync, mkdirSync } from "node:fs";

// Minimal FileReader for GLTFExporter under Node.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = b;
      this.onload?.({ target: this });
      this.onloadend?.({ target: this });
    });
  }
  readAsDataURL(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(b).toString("base64")}`;
      this.onload?.({ target: this });
      this.onloadend?.({ target: this });
    });
  }
};

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });
const C = {
  skin: mat(0xf7d8c6),
  skinShade: mat(0xefc0a8),
  hair: mat(0x2f2a55),
  eye: mat(0x1f1d38),
  white: mat(0xffffff),
  mouth: mat(0x7a2f45),
  lip: mat(0xc0506a),
  cheek: mat(0xff9fb0, { transparent: true, opacity: 0.45 }),
  hoodie: mat(0x5b4fd6),
  hoodieDark: mat(0x463cb0),
  accent: mat(0x3dd6d0),
  pad: mat(0x2b2850),
};

function mesh(name, geo, material, pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) {
  const m = new THREE.Mesh(geo, material);
  m.name = name;
  m.position.set(...pos);
  m.rotation.set(...rot);
  m.scale.set(...scale);
  return m;
}
const sphere = (r, w = 16, h = 12) => new THREE.SphereGeometry(r, w, h);

const root = new THREE.Group();
root.name = "Avatar";

// ---- body ----
const body = new THREE.Group();
body.name = "Body";
const torsoProfile = [
  [0.0, 0.0],
  [0.62, 0.0],
  [0.66, 0.12],
  [0.64, 0.45],
  [0.52, 0.72],
  [0.3, 0.86],
  [0.16, 0.9],
  [0.0, 0.9],
].map(([x, y]) => new THREE.Vector2(x, y));
body.add(mesh("Torso", new THREE.LatheGeometry(torsoProfile, 24), C.hoodie, [0, 0.05, 0], [0, 0, 0], [1, 1, 0.72]));
body.add(mesh("Collar", new THREE.TorusGeometry(0.2, 0.06, 10, 32), C.hoodieDark, [0, 0.9, 0.02], [Math.PI / 2, 0, 0], [1, 0.8, 1]));
body.add(mesh("StringL", new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6), C.white, [-0.07, 0.74, 0.31], [0.25, 0, 0]));
body.add(mesh("StringR", new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6), C.white, [0.07, 0.74, 0.31], [0.25, 0, 0]));
body.add(mesh("Badge", new THREE.CircleGeometry(0.06, 20), C.accent, [0.3, 0.58, 0.38], [-0.25, 0.35, 0]));
root.add(body);
root.add(mesh("Neck", new THREE.CylinderGeometry(0.11, 0.13, 0.25, 16), C.skinShade, [0, 1.0, 0]));

// ---- head ----
const headPivot = new THREE.Group();
headPivot.name = "HeadPivot";
headPivot.position.set(0, 1.12, 0);
root.add(headPivot);
const head = new THREE.Group();
head.name = "Head";
head.position.set(0, 0.42, 0);
headPivot.add(head);

head.add(mesh("Face", sphere(0.48, 32, 24), C.skin, [0, 0, 0], [0, 0, 0], [1, 1.02, 0.95]));
// hair cap covering top and back
head.add(mesh("HairCap", new THREE.SphereGeometry(0.505, 32, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), C.hair, [0, 0.01, -0.02], [-0.42, 0, 0], [1, 1.04, 0.98]));
// fringe
const fr = [
  [-0.2, 0.3, 0.33, 0.5],
  [0.0, 0.33, 0.36, 0.0],
  [0.19, 0.3, 0.33, -0.5],
];
fr.forEach(([x, y, z, rz], i) => head.add(mesh(`Fringe${i}`, sphere(0.16, 14, 10), C.hair, [x, y, z], [0.5, 0, rz], [1.05, 0.55, 0.5])));
head.add(mesh("Nose", sphere(0.035, 12, 8), C.skinShade, [0, -0.06, 0.455]));

// eyes
for (const [side, x] of [
  ["L", -0.165],
  ["R", 0.165],
]) {
  const eye = new THREE.Group();
  eye.name = `Eye${side}`;
  eye.position.set(x, 0.03, 0.405);
  eye.add(mesh(`EyeBall${side}`, sphere(0.08, 20, 14), C.eye, [0, 0, 0], [0, 0, 0], [0.85, 1.12, 0.55]));
  eye.add(mesh(`Glint${side}`, sphere(0.022, 10, 8), C.white, [0.022, 0.035, 0.04]));
  eye.add(mesh(`Glint2${side}`, sphere(0.01, 8, 6), C.white, [-0.02, -0.03, 0.042]));
  head.add(eye);
  const brow = mesh(`Brow${side}`, new THREE.CapsuleGeometry(0.016, 0.09, 4, 8), C.hair, [x, 0.17, 0.42], [0, 0, Math.PI / 2 + (side === "L" ? -0.12 : 0.12)]);
  head.add(brow);
  head.add(mesh(`Cheek${side}`, sphere(0.07, 16, 10), C.cheek, [x * 1.65, -0.1, 0.355], [0, 0, 0], [1.2, 0.6, 0.4]));
}

// mouth
const mouth = new THREE.Group();
mouth.name = "Mouth";
mouth.position.set(0, -0.18, 0.43);
mouth.add(mesh("MouthInner", sphere(0.065, 20, 12), C.mouth, [0, -0.005, 0], [0, 0, 0], [1, 0.08, 0.35]));
mouth.add(mesh("Smile", new THREE.TorusGeometry(0.06, 0.011, 6, 24, Math.PI), C.lip, [0, 0.025, 0.012], [0, 0, Math.PI]));
head.add(mouth);

// headphones (study vibe) — band over the head and two ear cups
head.add(mesh("Band", new THREE.TorusGeometry(0.535, 0.03, 8, 40, Math.PI), C.pad, [0, 0.02, -0.04], [0, 0, 0]));
for (const [side, x] of [
  ["L", -0.5],
  ["R", 0.5],
]) {
  head.add(mesh(`Cup${side}`, new THREE.CylinderGeometry(0.13, 0.13, 0.1, 24), C.accent, [x, 0.0, -0.02], [0, 0, Math.PI / 2]));
  head.add(mesh(`CupCap${side}`, new THREE.CylinderGeometry(0.085, 0.085, 0.11, 20), C.pad, [x * 1.02, 0.0, -0.02], [0, 0, Math.PI / 2]));
}

const exporter = new GLTFExporter();
const glb = await exporter.parseAsync(root, { binary: true });
mkdirSync("public", { recursive: true });
writeFileSync("public/avatar.glb", Buffer.from(glb));
let tris = 0;
root.traverse((o) => {
  if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
});
console.log(`avatar.glb written: ${(glb.byteLength / 1024).toFixed(1)} KB, ${Math.round(tris)} triangles`);
