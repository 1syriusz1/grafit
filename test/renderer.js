// Drives SketchRenderer by hand (the tab may be in the background, where rAF sleeps).
// window.T: pose(x,y,z,yaw,pitch), fx, draw(n, dt), shot(scale | {x,y,w,h,zoom}), bench(n), world parts.
import * as THREE from 'three';
import { SketchRenderer } from '../js/render/renderer.js';
import { sketchMaterial, sketchMaterials, inkMaterial, inkQuads, limbGeometry, sketch } from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';
import { Rng } from '../js/core/math.js';

const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason && e.reason.stack || e.reason)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 1500)); ce(...a); };

const canvas = document.getElementById('game');
const settings = JSON.parse(JSON.stringify(DEFAULTS));
settings.quality = 'high';
const R = new SketchRenderer(canvas, settings);

// ------------------------------------------------------------------ a tiny level
const solids = [];
const P = [], N = [], C = [], I = [], X = [];
let id = 0;
const r = new Rng(5);
function box(x0, y0, z0, x1, y1, z1, col, sameId = false) {
  if (!sameId) id = (id % 250) + 1;
  solids.push([x0, y0, z0, x1, y1, z1]);
  const j = () => r.range(-0.006, 0.006);
  const v = [];
  for (let i = 0; i < 8; i++) v.push([(i & 1 ? x1 : x0) + j(), (i & 2 ? y1 : y0) + j(), (i & 4 ? z1 : z0) + j()]);
  const f = [[1, 5, 7, 3, 1, 0, 0], [4, 0, 2, 6, -1, 0, 0], [2, 3, 7, 6, 0, 1, 0], [4, 5, 1, 0, 0, -1, 0], [5, 4, 6, 7, 0, 0, 1], [0, 1, 3, 2, 0, 0, -1]];
  for (const q of f) {
    const b = P.length / 3;
    for (let k = 0; k < 4; k++) { P.push(...v[q[k]]); N.push(q[4], q[5], q[6]); C.push(...col); I.push(id); }
    X.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
}
const white = [1, 1, 1], brick = [0.83, 0.55, 0.45], wood = [0.80, 0.63, 0.42], blue = [0.58, 0.70, 0.80], green = [0.62, 0.72, 0.55],
  sand = [0.93, 0.87, 0.74], grey = [0.80, 0.80, 0.80], yellow = [0.95, 0.80, 0.42], red = [0.80, 0.40, 0.36];
box(-14, -0.3, -46, 14, 0, 14, sand);                                       // ground
box(-14, 0, -46.3, 14, 3.4, -46, brick);                                    // far wall
box(-14.3, 0, -46, -14, 3.2, 14, brick); box(14, 0, -46, 14.3, 3.2, 14, brick);
// room x -5..5, z -9..0 with a doorway to the south and a window to the west
box(-5, 0, 0, -1, 2.8, 0.2, white); box(0.3, 0, 0, 5, 2.8, 0.2, white, true); box(-1, 2.2, 0, 0.3, 2.8, 0.2, white, true);
box(-5.2, 0, -9, -5, 0.9, 0.2, green); box(-5.2, 2.1, -9, -5, 2.8, 0.2, green, true); box(-5.2, 0.9, -9, -5, 2.1, -5.4, green, true); box(-5.2, 0.9, -3, -5, 2.1, 0.2, green, true);
box(5, 0, -9, 5.2, 2.8, 0.2, white);
box(-5, 0, -9.2, 1.4, 2.8, -9, blue); box(2.8, 0, -9.2, 5, 2.8, -9, blue, true); box(1.4, 2.15, -9.2, 2.8, 2.8, -9, blue, true);
box(-5.2, 2.8, -9.2, 5.2, 3.0, 0.2, grey);                                  // ceiling
box(-4.95, 0, -8.95, 4.95, 0.015, -0.02, wood);                             // floor boards
box(3.6, 0, -8.6, 4.8, 0.75, -6.4, wood); box(3.7, 0.75, -7.8, 4.3, 1.15, -7.0, grey);
box(-4.6, 0, -8.6, -3.4, 1.9, -8.2, wood); for (let i = 0; i < 4; i++) box(-4.55, 0.1 + i * 0.45, -8.25, -3.45, 0.4 + i * 0.45, -8.12, [red, yellow, blue, green][i]);
box(-1.5, 2.72, -5.2, -0.3, 2.79, -4.6, yellow);                            // lamp
for (let i = 0; i < 8; i++) box(8, 0, 2 - i * 0.3, 10.4, 0.19 * (i + 1), 2.3 - i * 0.3, grey);   // stairs
box(8, 0, -4, 10.4, 1.52, -0.1, grey); box(8, 1.52, -4, 8.1, 2.4, -0.1, wood);
box(-9, 0, 3, -7.8, 1.2, 4.2, wood); box(-7.6, 0, 3.3, -6.6, 1.0, 4.3, wood); box(-8.6, 1.2, 3.2, -7.6, 2.1, 4.1, yellow);
box(2.5, 0, 4.0, 4.3, 1.05, 4.4, brick); box(-3, 0, 5, -1.2, 1.05, 5.4, brick);
for (let i = 0; i < 7; i++) { const z = -14 - i * 4.6, s = i % 2 ? 1 : -1; box(s * 5 - 1, 0, z, s * 5 + 1, 1.1 + (i % 3) * 0.6, z + 1.2, [wood, red, blue, green, yellow, grey, wood][i]); }
box(-12, 0, -30, -7, 3.6, -22, white); box(8, 0, -40, 12, 5.2, -30, brick);

const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
geo.setAttribute('aId', new THREE.Float32BufferAttribute(I, 1));
geo.setIndex(X);
R.scene.add(new THREE.Mesh(geo, sketchMaterial('static')));
// round things
const cyl = new THREE.CylinderGeometry(0.29, 0.29, 0.88, 20);
for (const [x, z, a] of [[-10.5, 1, 201], [-10.0, 1.7, 202], [1.6, -14, 203]]) {
  const g = cyl.clone().translate(x, 0.44, z), n = g.attributes.position.count;
  g.setAttribute('aId', new THREE.BufferAttribute(new Float32Array(n).fill(a), 1));
  const col = new Float32Array(n * 3); for (let i = 0; i < n; i++) { col[i * 3] = 0.45; col[i * 3 + 1] = 0.60; col[i * 3 + 2] = 0.66; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  R.scene.add(new THREE.Mesh(g, sketchMaterial('static')));
}
// a prop with a non-uniformly scaled, rotated transform
const prop = new THREE.Mesh(new THREE.TorusKnotGeometry(0.22, 0.07, 80, 10), sketchMaterial('object'));
prop.position.set(-8.1, 2.55, 3.6); prop.scale.set(1, 1.4, 0.8); prop.rotation.set(0.4, 0.5, 0);
R.scene.add(prop);

// ------------------------------------------------------------------ figures
const MAXL = 400;
const limbs = new THREE.InstancedMesh(limbGeometry(9, 3), sketchMaterial('instanced'), MAXL);
const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 18, 12), sketchMaterial('instanced'), 40);
for (const m of [limbs, heads]) {
  m.frustumCulled = false; m.layers.enable(2);
  m.geometry.setAttribute('aInstId', new THREE.InstancedBufferAttribute(new Float32Array(m.instanceMatrix.count), 1));
}
const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const col = new THREE.Color();
let nl = 0, nh = 0;
function bone(a, b, rad, c, who) {
  A.set(...a); B.set(...b); D.subVectors(B, A); const len = D.length(); D.divideScalar(len || 1);
  Q.setFromUnitVectors(UP, D); S.set(rad, len, rad);
  limbs.setMatrixAt(nl, M.compose(A.add(B).multiplyScalar(0.5), Q, S)); limbs.setColorAt(nl, c);
  limbs.geometry.attributes.aInstId.setX(nl, who); nl++;
}
function figure(x, y, z, yaw, tint, who) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw), t = (px, py, pz) => [x + px * cs + pz * sn, y + py, z - px * sn + pz * cs];
  col.setRGB(...tint, THREE.LinearSRGBColorSpace);
  const hip = t(0, 0.92, 0), neck = t(0, 1.46, -0.04);
  bone(hip, neck, 0.045, col, who);
  bone(hip, t(-0.13, 0.5, -0.12), 0.036, col, who); bone(t(-0.13, 0.5, -0.12), t(-0.15, 0.05, 0.05), 0.034, col, who); bone(t(-0.15, 0.04, 0.05), t(-0.16, 0.04, -0.12), 0.036, col, who);
  bone(hip, t(0.13, 0.5, 0.02), 0.036, col, who); bone(t(0.13, 0.5, 0.02), t(0.17, 0.05, 0.22), 0.034, col, who); bone(t(0.17, 0.04, 0.22), t(0.18, 0.04, 0.05), 0.036, col, who);
  bone(neck, t(-0.2, 1.2, -0.1), 0.032, col, who); bone(t(-0.2, 1.2, -0.1), t(0.0, 1.22, -0.42), 0.03, col, who);
  bone(neck, t(0.2, 1.18, 0), 0.032, col, who); bone(t(0.2, 1.18, 0), t(0.08, 1.25, -0.2), 0.03, col, who);
  bone(t(0.08, 1.3, 0.12), t(0.03, 1.31, -0.75), 0.028, col, who);
  A.set(...t(0, 1.65, -0.05)); Q.identity(); S.set(0.12, 0.135, 0.12);
  heads.setMatrixAt(nh, M.compose(A, Q, S)); heads.setColorAt(nh, col); heads.geometry.attributes.aInstId.setX(nh, who); nh++;
}
const dark = [0.16, 0.16, 0.19], rust = [0.42, 0.13, 0.10], navy = [0.10, 0.17, 0.34];
figure(1.6, 0, -5.2, 0.5, dark, 1); figure(-2.6, 0, -7.4, 3.4, rust, 2);                       // inside
figure(-0.6, 0, -13.5, 3.0, navy, 3); figure(3.0, 0, -20, 2.6, dark, 4);
figure(-3.0, 0, -30, 0.2, dark, 5); figure(1.2, 0, -40, 0.4, dark, 6); figure(6.4, 0, -36, 1.4, rust, 7);
figure(9.2, 1.52, -2, 3.3, dark, 8); figure(-5.4, 0, 6.6, 2.4, navy, 9); figure(5.6, 0, 1.6, 4.0, rust, 10);
limbs.count = nl; heads.count = nh;
R.scene.add(limbs, heads);

// ------------------------------------------------------------------ ink
const puffs = new THREE.Mesh(inkQuads(16), inkMaterial({ mode: 'billboard', shape: 'puff' }));
const bursts = new THREE.Mesh(inkQuads(8), inkMaterial({ mode: 'billboard', shape: 'burst' }));
const decals = new THREE.Mesh(inkQuads(32), inkMaterial({ mode: 'decal', shape: 'hole' }));
const splats = new THREE.Mesh(inkQuads(8), inkMaterial({ mode: 'decal', shape: 'splat' }));
const blobs = new THREE.Mesh(inkQuads(16), inkMaterial({ mode: 'decal', shape: 'blob' }));
const dashes = new THREE.Mesh(inkQuads(8), inkMaterial({ mode: 'streak', shape: 'dash', minPx: 1.6 }));
function put(mesh, i, p, d, c, e) {
  const g = mesh.geometry;
  g.attributes.iPos.setXYZW(i, ...p); g.attributes.iDir.setXYZW(i, ...d); g.attributes.iColor.setXYZW(i, ...c); g.attributes.iData.setXYZW(i, ...e);
  for (const k of ['iPos', 'iDir', 'iColor', 'iData']) g.attributes[k].needsUpdate = true;
  g.instanceCount = Math.max(g.instanceCount, i + 1);
}
for (const m of [puffs, bursts, decals, splats, blobs, dashes]) { m.frustumCulled = false; R.scene.add(m); }
blobs.renderOrder = -1;
put(puffs, 0, [-5.6, 1.1, 1.2, 1.6], [0, 0, 1, 0.3], [0.93, 0.92, 0.9, 0.95], [0.4, 0.2, 0, 0]);
put(puffs, 1, [-6.2, 1.7, 1.0, 1.3], [0, 0, 1, 1.3], [0.93, 0.92, 0.9, 0.95], [0.4, 0.7, 0, 0]);
put(bursts, 0, [0.9, 1.35, -5.9, 0.5], [0, 0, 1, 0.3], [1, 0.72, 0.25, 1], [0, 0.4, 0, 1]);
for (let i = 0; i < 6; i++) put(decals, i, [2.7 + i * 0.36, 1.2 + 0.5 * Math.sin(i * 2.1), 0.2, 0.16], [0, 0, 1, i], [0.13, 0.13, 0.15, 1], [0, i * 0.17, 0, 0]);
put(splats, 0, [4.4, 1.5, 0.2, 0.7], [0, 0, 1, 0], [0.55, 0.12, 0.10, 0.9], [0, 0.3, 0, 0]);
[[1.6, -5.2], [-2.6, -7.4], [-0.6, -13.5], [3, -20], [-5.4, 6.6], [5.6, 1.6]].forEach(([x, z], i) => put(blobs, i, [x, 0.02, z, 0.9], [0, 1, 0, 0], [0.15, 0.15, 0.18, 0.55], [0, i * 0.13, 0, 0]));
put(dashes, 0, [0.9, 1.35, -5.9, 0.03], [-0.35, 0.02, 0.936, 0], [0.2, 0.18, 0.15, 0.8], [0, 0.4, 9, 0]);
const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2).rotateY(Math.PI / 2), inkMaterial({ mode: 'mesh', shape: 'glass' }));
pane.position.set(-5.1, 1.5, -4.2); R.scene.add(pane);

// ------------------------------------------------------------------ dummy weapon and hands in view space
const vm = sketchMaterial('view');
const gun = new THREE.Group();
function part(g, x, y, z, c, a, rx = 0) {
  const n = g.attributes.position.count, cc = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) cc.set(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(cc, 3)); g.setAttribute('aId', new THREE.BufferAttribute(new Float32Array(n).fill(a), 1));
  const m = new THREE.Mesh(g, vm); m.position.set(x, y, z); m.rotation.x = rx; gun.add(m); return m;
}
const steel = [0.42, 0.44, 0.48], black = [0.28, 0.28, 0.31], tan = [0.72, 0.60, 0.44];
part(new THREE.BoxGeometry(0.045, 0.07, 0.30), 0, 0.05, -0.12, steel, 1);
part(new THREE.CylinderGeometry(0.010, 0.010, 0.30, 12).rotateX(Math.PI / 2), 0, 0.06, -0.42, black, 2);
part(new THREE.CylinderGeometry(0.024, 0.026, 0.20, 12).rotateX(Math.PI / 2), 0, 0.055, -0.36, tan, 3);
part(new THREE.BoxGeometry(0.03, 0.17, 0.06), 0, -0.05, -0.17, black, 4, 0.15);
part(new THREE.BoxGeometry(0.034, 0.10, 0.045), 0, -0.025, 0.01, tan, 5, -0.3);
part(new THREE.BoxGeometry(0.034, 0.045, 0.06), 0, 0.107, -0.12, black, 6);
part(new THREE.TorusGeometry(0.019, 0.004, 8, 20), 0, 0.135, -0.12, black, 7);
part(limbGeometry(10, 3), 0.05, -0.09, 0.14, dark, 8).scale.set(0.024, 0.26, 0.024); gun.children[7].rotation.set(1.0, 0, -0.2);
part(limbGeometry(10, 3), -0.09, -0.10, -0.16, dark, 9).scale.set(0.024, 0.30, 0.024); gun.children[8].rotation.set(1.05, 0, 0.55);
part(new THREE.SphereGeometry(0.034, 14, 10), 0.0, -0.02, 0.03, dark, 10); part(new THREE.SphereGeometry(0.034, 14, 10), -0.02, 0.025, -0.30, dark, 11);
gun.position.set(0.10, -0.17, -0.42); gun.rotation.set(0.04, 0.06, 0);
R.viewRoot.add(gun);

// ------------------------------------------------------------------ map data and a small ray test for the light volume
const world = { losClear(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  for (let i = 0; i < solids.length; i++) {
    const s = solids[i]; let t0 = 0, t1 = 1;
    let a = (s[0] - ax) / (dx || 1e-9), b = (s[3] - ax) / (dx || 1e-9); t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    a = (s[1] - ay) / (dy || 1e-9); b = (s[4] - ay) / (dy || 1e-9); t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    a = (s[2] - az) / (dz || 1e-9); b = (s[5] - az) / (dz || 1e-9); t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    if (t0 < t1) return false;
  }
  return true;
} };
const map = {
  bounds: { min: [-14.3, -0.3, -46.3], max: [14.3, 5.4, 14] }, sun: { dir: [-0.55, 0.72, 0.42], strength: 1 }, ambient: 0.6,
  indoor: [{ min: [-5, 0, -9], max: [5, 2.8, 0] }], lamps: [{ x: -0.9, y: 2.65, z: -4.9, color: 0xffe2a8, radius: 6, intensity: 1.0 }],
};
const t0 = performance.now(); R.bakeShadows(map.bounds, map.sun.dir);
const t1 = performance.now(); R.setEnvironment(map, world);
const t2 = performance.now();

// ------------------------------------------------------------------ driver
const fx = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.6, indoor: 0 };
const out = document.getElementById('shot'), cx = out.getContext('2d');
const T = window.T = {
  R, THREE, sketch, fx, errors, map, world, gun, limbs, heads, puffs, prop, settings, sketchMaterials, bake: [t1 - t0, t2 - t1],
  pose(x, y, z, yaw = 0, pitch = 0) { R.camera.position.set(x, y, z); R.camera.rotation.set(pitch, yaw, 0); return T; },
  set(o) { Object.assign(fx, o); return T; },
  size(w, h) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; R.resize(); return T; },
  draw(n = 1, dt = 1 / 120) { for (let i = 0; i < n; i++) { fx.time += dt; R.render(dt, fx); } return T; },
  /** Copies the frame to the visible canvas: whole picture scaled, or a magnified crop in canvas pixels. */
  shot(o = {}) {
    T.draw(1);
    const w = canvas.width, h = canvas.height;
    const s = { x: 0, y: 0, w, h, zoom: Math.min(innerWidth / w, innerHeight / h), ...o };
    out.width = Math.round(s.w * s.zoom); out.height = Math.round(s.h * s.zoom);
    cx.imageSmoothingEnabled = s.zoom < 1; cx.imageSmoothingQuality = 'high';
    cx.drawImage(canvas, s.x, s.y, s.w, s.h, 0, 0, out.width, out.height);
    return { canvas: [w, h], internal: [R._iw, R._ih], view: [innerWidth, innerHeight], stats: { ...R.stats }, errors: errors.slice(0, 4) };
  },
  /** Canvas of exactly w x h pixels whatever the device pixel ratio. */
  real(w, h) { const d = Math.min(devicePixelRatio, [1, 1.25, 1.5][R.tier]); return T.size(w / d, h / d); },
  /** Contact sheet: each entry is { label, fx, before() }; everything is reset between cells. */
  sheet(list, cols = 2) {
    const base = { ...fx }, cw = Math.floor(innerWidth / cols), ch = Math.round(cw * canvas.height / canvas.width);
    out.width = cw * cols; out.height = ch * Math.ceil(list.length / cols);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = "high"; cx.font = "14px sans-serif";
    list.forEach((o, i) => {
      Object.assign(fx, base, { time: fx.time }); T.draw(2); if (o.before) o.before(); Object.assign(fx, o.fx || {}); T.draw(1);
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      cx.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, cw, ch);
      cx.fillStyle = "#000"; cx.fillText(o.label, x + 7, y + 17); cx.fillStyle = "#fff"; cx.fillText(o.label, x + 6, y + 16);
    });
    Object.assign(fx, base, { time: fx.time });
    return errors.slice(0, 4);
  },
  /** Mean cost of a frame in ms: JS only, and until the GPU has really finished. */
  bench(n = 120) {
    const g = R.ctx, px = new Uint8Array(4);
    T.draw(8); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
    let js = 0; const a = performance.now();
    for (let i = 0; i < n; i++) { const b = performance.now(); T.draw(1); js += performance.now() - b; g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px); }
    return { ms: +((performance.now() - a) / n).toFixed(3), js: +(js / n).toFixed(3), internal: [R._iw, R._ih], calls: R.stats.calls, tris: R.stats.tris, gpu: +R.stats.gpuMs.toFixed(3) };
  },
};
T.pose(0.4, 1.35, 9.5, 0, 0);
T.ready = R.warmup().then(() => { T.draw(2); T.isReady = true; });
