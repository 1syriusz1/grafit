// Drives FX and Projectiles by hand with the real renderer and the real World.
// window.T: pose(), step(n, dt), shot(), strip(list) -> filmstrip, atlas(), bench(), and one function per effect.
import * as THREE from 'three';
import { SketchRenderer } from '../js/render/renderer.js';
import { sketchMaterial } from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';
import { World } from '../js/world/world.js';
import { FX, Tumbler } from '../js/fx/fx.js';
import { Projectiles } from '../js/fx/projectiles.js';

const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 1500)); ce(...a); };

const canvas = document.getElementById('game');
const settings = JSON.parse(JSON.stringify(DEFAULTS));
settings.quality = 'high';
const R = new SketchRenderer(canvas, settings);
R.fixedScale = 1;

// ------------------------------------------------------------------ a proving ground: one bay per material
const world = new World();
const P = [], N = [], C = [], I = [], X = [];
let id = 0;
const COL = { concrete: [0.82, 0.82, 0.81], brick: [0.84, 0.56, 0.46], plaster: [0.97, 0.96, 0.92], wood: [0.82, 0.66, 0.45], metal: [0.62, 0.68, 0.74], glass: [0.74, 0.86, 0.9], dirt: [0.72, 0.62, 0.46], carpet: [0.66, 0.45, 0.42], tile: [0.85, 0.92, 0.9] };
function box(x0, y0, z0, x1, y1, z1, mat, col = COL[mat]) {
  world.addBox(x0, y0, z0, x1, y1, z1, mat);
  id = (id % 250) + 1;
  const v = [];
  for (let i = 0; i < 8; i++) v.push([i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]);
  for (const q of [[1, 5, 7, 3, 1, 0, 0], [4, 0, 2, 6, -1, 0, 0], [2, 3, 7, 6, 0, 1, 0], [4, 5, 1, 0, 0, -1, 0], [5, 4, 6, 7, 0, 0, 1], [0, 1, 3, 2, 0, 0, -1]]) {
    const b = P.length / 3;
    for (let k = 0; k < 4; k++) { P.push(...v[q[k]]); N.push(q[4], q[5], q[6]); C.push(...col); I.push(id); }
    X.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
}
box(-14, -0.3, -20, 14, 0, 12, 'concrete', [0.93, 0.88, 0.76]);
box(-14, 0, -20.3, 14, 3.6, -20, 'brick');
box(-14.3, 0, -20, -14, 3.6, 12, 'brick'); box(14, 0, -20, 14.3, 3.6, 12, 'brick');
box(-14, 0, 12, 14, 3.6, 12.3, 'plaster');
// nine material panels along z = -8, one metre and a half wide
Object.keys(COL).forEach((m, i) => box(-6.75 + i * 1.5, 0, -8.2, -5.3 + i * 1.5, 2.6, -8, m));
// a free block for the test of all six normals
box(-9.6, 1.2, 0.2, -8.4, 2.2, 1.4, 'plaster');
// room with a doorway, x 6..12, z 2..10
box(6, 0, 2, 6.2, 2.8, 10, 'plaster'); box(12, 0, 2, 12.2, 2.8, 10, 'plaster'); box(6, 0, 10, 12.2, 2.8, 10.2, 'plaster');
box(6, 0, 1.8, 8.4, 2.8, 2, 'plaster'); box(9.6, 0, 1.8, 12.2, 2.8, 2, 'plaster'); box(8.4, 2.15, 1.8, 9.6, 2.8, 2, 'plaster');
box(6, 2.8, 1.8, 12.2, 3, 10.2, 'concrete');
// stairs, a crate, a very thin panel
for (let i = 0; i < 6; i++) box(-4, 0, 4 + i * 0.3, -2, 0.19 * (i + 1), 4.3 + i * 0.3, 'concrete');
box(-4, 0, 5.8, -2, 1.14, 8, 'concrete');
box(1, 0, 3, 2, 1, 4, 'wood');
box(-12, 0, -4, -9, 2, -3.99, 'metal');
world.build();

const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
geo.setAttribute('aId', new THREE.Float32BufferAttribute(I, 1));
geo.setIndex(X);
R.scene.add(new THREE.Mesh(geo, sketchMaterial('static')));
const map = {
  bounds: { min: [-14.3, -0.3, -20.3], max: [14.3, 3.6, 12.3] }, sun: { dir: [0.45, 0.75, 0.5], strength: 1 }, ambient: 0.6,
  indoor: [{ min: [6.2, 0, 2], max: [12, 2.8, 10] }], lamps: [{ x: 9.1, y: 2.6, z: 6, color: 0xffe2a8, radius: 6, intensity: 1.0 }],
};
R.bakeShadows(map.bounds, map.sun.dir); R.setEnvironment(map, world);

// ------------------------------------------------------------------ modules under test
const heard = [];
const audio = {
  shell: (mat, x, y, z, kind) => heard.push(['shell', mat, kind]), foley: (name, vol) => heard.push(['foley', name, +vol.toFixed(2)]),
};
const fx = new FX({ scene: R.scene, world, renderer: R, audio, settings });
const shakes = [];
fx.onShake = (x, y, z, p) => shakes.push([x, y, z, p]);
const nades = new Projectiles({ scene: R.scene, world, fx, audio });
const booms = [];
nades.onDetonate = (type, x, y, z, owner) => {
  booms.push({ type, x, y, z, owner });
  if (type === 'smoke') fx.smokeCloud(x, y, z, 4.2, 14); else if (type === 'flash') fx.flashbang(x, y, z); else fx.explosion(x, y, z);
};

const look = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.5, grain: 0.4, indoor: 0 };
const out = document.getElementById('shot'), cx = out.getContext('2d');
const V = (x, y, z) => ({ x, y, z });
const hit = {};
let guns = 0;

const T = window.T = {
  THREE, R, world, fx, nades, heard, shakes, booms, errors, look, Tumbler, V,
  pose(x, y, z, yaw = 0, pitch = 0) { R.camera.position.set(x, y, z); R.camera.rotation.set(pitch, yaw, 0); return T; },
  size(w, h) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; R.resize(); return T; },
  /** One frame of the game without drawing: simulation in the order game.js uses. */
  sim(n = 1, dt = 1 / 60) { for (let i = 0; i < n; i++) { nades.update(dt); fx.update(dt, R.camera); look.time += dt; } return T; },
  draw() { R.render(1 / 60, look); return T; },
  step(n = 1, dt = 1 / 60) { for (let i = 0; i < n; i++) { nades.update(dt); fx.update(dt, R.camera); look.time += dt; R.render(dt, look); } return T; },
  info() { return { ...fx.stats, calls: R.stats.calls, tris: R.stats.tris, errors: errors.slice(0, 4) }; },
  shot(o = {}) {
    T.draw();
    const w = canvas.width, h = canvas.height, s = { x: 0, y: 0, w, h, zoom: Math.min(innerWidth / w, innerHeight / h), ...o };
    out.width = Math.round(s.w * s.zoom); out.height = Math.round(s.h * s.zoom);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.drawImage(canvas, s.x, s.y, s.w, s.h, 0, 0, out.width, out.height);
    return { canvas: [w, h], ...T.info() };
  },
  /** Filmstrip. frames = times in seconds after now; crop = part of the picture in 0..1. */
  strip(frames, { cols = 4, crop = [0, 0, 1, 1], dt = 1 / 60, each = null } = {}) {
    const cw = Math.floor(innerWidth / cols), W = canvas.width * (crop[2] - crop[0]), H = canvas.height * (crop[3] - crop[1]), ch = Math.round((cw * H) / W);
    out.width = cw * cols; out.height = ch * Math.ceil(frames.length / cols);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high'; cx.font = '13px sans-serif';
    let t = 0, first = true;
    frames.forEach((at, i) => {
      while (first || t < at - 1e-6) { if (each) each(t, dt); nades.update(dt); fx.update(dt, R.camera); look.time += dt; if (!first) t += dt; first = false; }
      R.render(dt, look);
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      cx.drawImage(canvas, canvas.width * crop[0], canvas.height * crop[1], W, H, x, y, cw, ch);
      cx.fillStyle = '#fff'; cx.fillRect(x + 3, y + 3, 56, 17); cx.fillStyle = '#000'; cx.fillText((at * 1000).toFixed(0) + ' ms', x + 7, y + 16);
    });
    return T.info();
  },
  atlas() { const a = fx.atlas.image; out.width = out.height = Math.min(innerWidth, innerHeight); cx.drawImage(a, 0, 0, out.width, out.height); return errors.slice(0, 3); },
  clear() { fx.clear(); nades.clear(); return T; },
  /** Fires one round from o along d, the way the game does it. */
  gun(o, d, { size = 1, own = false, speed = 880, kind = 'rifle', big = false, body = false } = {}) {
    const l = Math.hypot(d.x, d.y, d.z); d.x /= l; d.y /= l; d.z /= l;
    fx.muzzle(o, d, size, own);
    if (!own) fx.shell(V(o.x - d.x * 0.4, o.y, o.z - d.z * 0.4), V(-d.z * 2 + Math.random() * 0.8 - 0.4, 1.6, d.x * 2 + Math.random() * 0.8 - 0.4), kind);
    const h = world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, 60, hit, 'bullets');
    if (h) fx.impact(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, hit.mat, big);
    fx.tracer(o.x, o.y, o.z, hit.x, hit.y, hit.z, speed);
    if (body) fx.ink(o.x + d.x * 3, o.y, o.z + d.z * 3, d.x, d.y, d.z, 1);
    guns++;
    return h;
  },
  /** Six automatic weapons, three smokes, two explosions; cost per frame. */
  bench(frames = 240, dt = 1 / 120, w = 1920, h = 1080) {
    T.clear(); T.size(w / Math.min(devicePixelRatio, 1.5), h / Math.min(devicePixelRatio, 1.5));
    T.pose(0, 1.6, 6, 0, -0.05);
    fx.smokeCloud(-5, 0, -3, 4.2, 14); fx.smokeCloud(1, 0, -5, 4.2, 14); fx.smokeCloud(6, 0, -2, 4.2, 14);
    T.sim(120, dt);
    const g = R.ctx, px = new Uint8Array(4), sync = () => g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
    const res = { fxMs: 0, fxMax: 0, spawnMs: 0, frameMs: 0, particles: 0, drawn: 0, streaks: 0, calls: 0 };
    const cool = new Float32Array(6);
    T.step(3, dt); sync();
    for (let f = 0; f < frames; f++) {
      const a = performance.now();
      if (f === 10) fx.explosion(-2, 0, -2);
      if (f === 40) fx.explosion(3, 0, -1);
      for (let i = 0; i < 6; i++) {
        cool[i] -= dt;
        if (cool[i] > 0) continue;
        cool[i] += 60 / (650 + i * 60);
        T.gun(V(-5 + i * 2, 1.4, 1 + (i & 1)), V((Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.12, -1), { own: i === 0 });
      }
      const b = performance.now();
      nades.update(dt); fx.update(dt, R.camera); look.time += dt;
      const c = performance.now();
      R.render(dt, look); sync();
      const d = performance.now();
      res.spawnMs += b - a; res.fxMs += c - b; res.fxMax = Math.max(res.fxMax, c - b); res.frameMs += d - c;
      res.particles = Math.max(res.particles, fx.stats.particles); res.drawn = Math.max(res.drawn, fx.stats.drawn); res.streaks = Math.max(res.streaks, fx.stats.streaks); res.calls = Math.max(res.calls, R.stats.calls);
    }
    for (const k of ['fxMs', 'spawnMs', 'frameMs']) res[k] = +(res[k] / frames).toFixed(3);
    res.fxMax = +res.fxMax.toFixed(2);
    T.clear(); T.step(6, dt); sync();
    const e = performance.now();
    for (let f = 0; f < 60; f++) { T.step(1, dt); sync(); }
    res.emptyFrameMs = +((performance.now() - e) / 60).toFixed(3); res.emptyCalls = R.stats.calls; res.canvas = [canvas.width, canvas.height]; res.gpu = R.stats.gpu; res.errors = errors.slice(0, 4);
    return res;
  },
};
T.pose(0, 1.6, 2);
T.ready = R.warmup().then(() => { T.step(2); T.isReady = true; });
