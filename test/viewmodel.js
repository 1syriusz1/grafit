// Film strips and automatic checks for js/weapons/viewmodel.js. Driven by hand, works in a background tab.
//   T.strip({ id, act, at:[...], cols, orbit, ... })   one action, sampled at the given fractions of its length
//   T.sheet([{ id, sight, p:{...} }...], cols)         one still per entry after settling
//   T.checkAim()  T.bench(n)  T.kicks(ids, brace, ads)   automatic checks
// ?numbers in the address: no WebGL at all, only for the checks that measure.
// ?plain in the address draws in software: slower, but clear for contacts and independent of the GPU.
import * as THREE from 'three';
import { sketchMaterial } from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';
import { WEAPONS, WEAPON_IDS } from '../js/weapons/defs.js';
import { ViewModel } from '../js/weapons/viewmodel.js';

const errors = [];
addEventListener('error', (e) => errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 1200)); ce(...a); };

const canvas = document.getElementById('game'), out = document.getElementById('shot'), cx = out.getContext('2d');
const settings = JSON.parse(JSON.stringify(DEFAULTS));
settings.quality = 'high'; settings.freeAim = 1;
/** Software rasteriser (z-buffer, light, outlines between part ids): needs no GPU, so it works whatever other pages do to it. */
class Plain {
  constructor(cv) {
    this.cv = cv; this.g = cv.getContext('2d'); this.stats = { calls: 0, tris: 0 };
    this.scene = new THREE.Scene(); this.viewRoot = new THREE.Group(); this.view = new THREE.Scene(); this.view.add(this.viewRoot);
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 200);
  }
  bakeShadows() {}
  resize() { this.cv.width = Math.round(canvas.clientWidth * devicePixelRatio); this.cv.height = Math.round(canvas.clientHeight * devicePixelRatio); }
  _draw(root, inv, W, H, k, img, Z, I) {
    const m = new THREE.Matrix4(), L = [-0.42, 0.72, 0.55];
    root.updateMatrixWorld(true);
    root.traverseVisible((o) => {
      if (!o.isMesh || !o.geometry.index || o.name === 'lens' || !o.geometry.attributes.color || !o.geometry.attributes.aId) return;
      m.multiplyMatrices(inv, o.matrixWorld); const e = m.elements, A = o.geometry.attributes, P = A.position.array, N = A.normal.array, C = A.color.array, D = A.aId.array, X = o.geometry.index.array, n = P.length / 3;
      const v = new Float32Array(n * 3), c = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], a = N[i * 3], b = N[i * 3 + 1], q = N[i * 3 + 2], w = e[2] * x + e[6] * y + e[10] * z + e[14];
        v[i * 3] = W / 2 + (e[0] * x + e[4] * y + e[8] * z + e[12]) / -w * k; v[i * 3 + 1] = H / 2 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / -w * k; v[i * 3 + 2] = -w;
        c[i] = 0.55 + 0.6 * Math.max(0, (e[0] * a + e[4] * b + e[8] * q) * L[0] + (e[1] * a + e[5] * b + e[9] * q) * L[1] + (e[2] * a + e[6] * b + e[10] * q) * L[2]);
      }
      this.stats.calls++;
      const r = o.geometry.drawRange, end = Math.min(X.length, r.start + r.count);
      for (let t = r.start; t < end; t += 3) {
        const a = X[t], b = X[t + 1], d = X[t + 2], az = v[a * 3 + 2], bz = v[b * 3 + 2], dz = v[d * 3 + 2];
        if (az < 0.012 || bz < 0.012 || dz < 0.012) continue;
        const ax = v[a * 3], ay = v[a * 3 + 1], bx = v[b * 3], by = v[b * 3 + 1], dx = v[d * 3], dy = v[d * 3 + 1], S = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
        if (S >= 0) continue;
        this.stats.tris++;
        const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, dx))), x1 = Math.min(W - 1, Math.floor(Math.max(ax, bx, dx))), y0 = Math.max(0, Math.ceil(Math.min(ay, by, dy))), y1 = Math.min(H - 1, Math.floor(Math.max(ay, by, dy)));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const u = ((bx - x) * (dy - y) - (by - y) * (dx - x)) / S, w = ((dx - x) * (ay - y) - (dy - y) * (ax - x)) / S, q = 1 - u - w;
          if (u < -1e-4 || w < -1e-4 || q < -1e-4) continue;
          const z = 1 / (u / az + w / bz + q / dz), p = y * W + x;
          if (z >= Z[p]) continue;
          Z[p] = z; I[p] = D[a] + 1; const s = (u * c[a] + w * c[b] + q * c[d]) * 255;
          img[p * 4] = C[a * 3] * s; img[p * 4 + 1] = C[a * 3 + 1] * s; img[p * 4 + 2] = C[a * 3 + 2] * s;
        }
      }
    });
  }
  render() {
    const W = this.cv.width, H = this.cv.height, d = this.g.createImageData(W, H), img = d.data, Z = new Float32Array(W * H).fill(1e9), I = new Float32Array(W * H), k = H / 2 / Math.tan(this.camera.fov * Math.PI / 360);
    for (let i = 0; i < img.length; i += 4) { img[i] = 236; img[i + 1] = 232; img[i + 2] = 222; img[i + 3] = 255; }
    this.stats.calls = this.stats.tris = 0; this.camera.updateMatrixWorld();
    this._draw(this.scene, this.camera.matrixWorldInverse, W, H, k, img, Z, I); Z.fill(1e9); I.fill(0);
    this._draw(this.view, new THREE.Matrix4(), W, H, k, img, Z, I);
    for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) { const p = y * W + x; if (I[p] !== I[p + 1] || I[p] !== I[p + W]) for (let j = 0; j < 3; j++) img[p * 4 + j] *= 0.35; }
    this.g.putImageData(d, 0, 0);
  }
}
/** No pictures at all, for the checks that only count and measure. */
class Blind {
  constructor() { this.scene = new THREE.Scene(); this.viewRoot = new THREE.Group(); this.camera = new THREE.PerspectiveCamera(); this.stats = { calls: 0, tris: 0 }; }
  bakeShadows() {} resize() {} render() {}
}
const R = location.search.includes('numbers') ? new Blind() : location.search.includes('plain') ? new Plain(canvas) : new (await import('../js/render/renderer.js')).SketchRenderer(canvas, settings);
R.fixedScale = 1;

// A plain room to look at.
const P = [], N = [], C = [], I = [], X = [], solids = [];
let id = 0;
function box(x0, y0, z0, x1, y1, z1, col) {
  id++; solids.push([x0, y0, z0, x1, y1, z1]);
  const v = []; for (let i = 0; i < 8; i++) v.push([i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]);
  for (const q of [[1, 5, 7, 3, 1, 0, 0], [4, 0, 2, 6, -1, 0, 0], [2, 3, 7, 6, 0, 1, 0], [4, 5, 1, 0, 0, -1, 0], [5, 4, 6, 7, 0, 0, 1], [0, 1, 3, 2, 0, 0, -1]]) {
    const b = P.length / 3;
    for (let k = 0; k < 4; k++) { P.push(...v[q[k]]); N.push(q[4], q[5], q[6]); C.push(...col); I.push(id); }
    X.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
}
box(-8, -0.2, -26, 8, 0, 6, [0.93, 0.87, 0.74]); box(-8, 0, -26.2, 8, 3.2, -26, [0.83, 0.62, 0.52]);
box(-8.2, 0, -26, -8, 3.2, 6, [0.80, 0.82, 0.78]); box(8, 0, -26, 8.2, 3.2, 6, [0.80, 0.82, 0.78]);
box(-6, 0, -10, -4.2, 1.1, -8.6, [0.80, 0.63, 0.42]); box(3.2, 0, -14, 5.4, 2.1, -12.8, [0.58, 0.70, 0.80]); box(-1.2, 0, -21, 0.6, 1.7, -20, [0.62, 0.72, 0.55]);
box(5, 0, -6, 6.6, 0.8, -4, [0.95, 0.80, 0.42]);
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); geo.setAttribute('aId', new THREE.Float32BufferAttribute(I, 1)); geo.setIndex(X);
R.scene.add(new THREE.Mesh(geo, sketchMaterial('static')));
R.bakeShadows({ min: [-8, 0, -26], max: [8, 4, 6] }, [0.4, 0.8, 0.45]);
const world = {
  raycast(ox, oy, oz, dx, dy, dz, max, o) {
    let best = max;
    for (const s of solids) {
      let a = 0, b = best;
      for (let k = 0; k < 3; k++) {
        const q = k === 0 ? ox : k === 1 ? oy : oz, d = (k === 0 ? dx : k === 1 ? dy : dz) || 1e-9;
        const t0 = (s[k] - q) / d, t1 = (s[k + 3] - q) / d; a = Math.max(a, Math.min(t0, t1)); b = Math.min(b, Math.max(t0, t1));
      }
      if (a < b && a > 0) best = a;
    }
    o.t = best; return best < max;
  },
};

const log = [];
let now = 0;
const audio = { foley(n, v) { log.push([+now.toFixed(3), 's', n, v]); } };
const fx = {
  shell(p, v, k) { log.push([+now.toFixed(3), 'shell', k, p.toArray().map((x) => +x.toFixed(2)), v.toArray().map((x) => +x.toFixed(2))]); },
  dropMag(p, v, q, w) { log.push([+now.toFixed(3), 'mag', w, p.toArray().map((x) => +x.toFixed(2)), v.toArray().map((x) => +x.toFixed(2)), q.length()]); },
};
const vm = new ViewModel({ viewRoot: R.viewRoot, settings, world, audio, fx, camera: R.camera });

const base = () => ({ vx: 0, vz: 0, speed: 0, grounded: true, crouch: 0, lean: 0, ads: 0, sprint: 0, airborne: 0, yawRate: 0, pitchRate: 0, aimX: 0, aimY: 0, wall: 0, breath: 1, stamina: 1, dead: false, ammo: 30, reloading: false });
let p = base();
const DT = 1 / 120;
const F = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.3, indoor: 0 };

function size(w, h) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; R.resize(); R.fixedScale = 1; }
const VF = (h) => 2 * Math.atan(Math.tan(h * Math.PI / 360) * 9 / 16) * 180 / Math.PI;
let orbit = null;
function camera() {
  const c = R.camera, k = vm.camKick;
  c.position.set(0 + k.x, 1.54 + k.y, 0 + k.z);
  c.rotation.set(k.pitch, k.yaw, -p.lean * 9.5 * Math.PI / 180 + k.roll, 'YXZ');
  const z = p.ads * 0.17 + 1;
  c.fov = 2 * Math.atan(Math.tan(VF(settings.fov) * Math.PI / 360) / z) * 180 / Math.PI;
  c.updateMatrixWorld();
  R.viewRoot.position.set(0, 0, 0); R.viewRoot.quaternion.identity();
  if (orbit) {
    // Looks at the hands from outside: the view model itself is turned in front of the lens.
    const o = orbit, e = new THREE.Euler(o.pitch || 0, o.yaw || 0, 0, 'XYZ'), t = o.at === 'L' || o.at === 'R' ? vm[o.at].p.clone() : new THREE.Vector3(...(o.at || [0.05, -0.15, -0.4]));
    R.viewRoot.quaternion.setFromEuler(e);
    R.viewRoot.position.copy(t).applyQuaternion(R.viewRoot.quaternion).negate(); R.viewRoot.position.z -= o.dist || 0.6;
    c.fov = o.fov || 45;
  }
}
function step(dt = DT) { now += dt; F.time += dt; vm.update(dt, p); }
function run(t, dt = DT, each) { for (let i = 0; i < Math.round(t / dt); i++) { if (each) each(i * dt); step(dt); } }
function draw() { camera(); F.aim = p.ads; F.scope = 0; R.render(DT, F); }
function equip(w, at = {}) {
  p = base(); T.p = p; p.ammo = WEAPONS[w].mag; vm.visible = true;
  vm.equip(w, { sight: 'iron', suppressor: false, laser: false, light: false, ...at });
  run(2.2);
}
function label(t, x, y) { cx.font = '13px system-ui'; cx.fillStyle = '#fff'; cx.fillText(t, x + 7, y + 16); cx.fillStyle = '#a02'; cx.fillText(t, x + 6, y + 15); }

const ACT = {
  reload: (o) => { const d = WEAPONS[o.id], r = d.reload; const n = o.shells || 2; const dur = r.style === 'tube' ? r.start + n * r.shell + r.end : r.tactical; if (o.ammo === undefined) p.ammo = Math.floor(d.mag / 2); vm.startReload(false, dur, n); return dur; },
  empty: (o) => { const d = WEAPONS[o.id], r = d.reload; const n = o.shells || 2; p.ammo = 0; const dur = r.style === 'tube' ? r.start + n * r.shell + r.end : r.empty; vm.fire({ last: true }); run(0.4); vm.startReload(true, dur, n); return dur; },
  cycle: (o) => { const d = WEAPONS[o.id]; vm.fire({}); run(0.14); vm.startCycle(d.cycleTime); return d.cycleTime; },
  fire: () => { vm.fire({}); return 0.4; },
  auto: (o) => { p.ammo = 90; o.each = ((n) => (t) => { const g = 60 / WEAPONS[o.id].rpm; while (n * g <= t && t < 0.5) { n++; vm.fire({}); } })(0); return 0.8; },
  melee: () => { vm.melee(); return 0.55; }, throw: (o) => { vm.throwItem(o.type || 'frag'); return 0.95; },
  inspect: () => { vm.inspect(); return 3.4; }, check: () => { vm.checkMag(0.5); return 1.55; }, dry: () => { p.ammo = 0; vm.dryFire(); return 0.9; }, mode: () => { vm.switchMode(); return 0.34; },
  switch: (o) => { const d = WEAPONS[o.to || 'szpak']; vm.equip(o.to || 'szpak', { sight: 'iron' }); return d.draw; },
  draw: (o) => { vm.equip('kruk', {}); run(1); vm.equip(o.id, { sight: o.sight || 'iron' }); return WEAPONS[o.id].draw; },
  none: (o) => o.dur || 1,
};
/** Drawn motion of the weapon after one shot (n = 0) or in a burst: times in ms, angles in degrees, millimetres. */
function trace(id, o = {}) {
  equip(id, o); p.ammo = 200; Object.assign(p, o.p || {}); run(1.5);
  const d = vm.rig.def, gap = 60 / d.rpm, h = 1 / 1000, n = o.n || 1, len = o.len || 0.9, S = [];
  const q0 = vm.wquat.clone(), p0 = vm.wpos.clone(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), v = new THREE.Vector3();
  let k = 0;
  for (let t = 0; t < len; t += h) {
    if (k < n && t >= k * gap) { k++; vm.fire({}); }
    vm.update(h, p);
    q.copy(q0).invert().multiply(vm.wquat); e.setFromQuaternion(q);
    const c = vm.camKick; v.copy(vm.wpos).sub(p0);
    S.push([t + h, e.x / RAD, e.y / RAD, e.z / RAD, (vm.backF.x) * 1000, c.pitch / RAD, c.z * 1000, c.roll / RAD, v.y * 1000, vm.jolt.x * 1000]);
  }
  return S;
}
const RAD = Math.PI / 180;
const T = window.T = {
  trace,
  /** One line per weapon: when and how far the first shot throws it, the swing past rest, and a 12-round burst. */
  kicks(ids = WEAPON_IDS, brace = 0.8, ads = 1) {
    return ids.map((id) => {
      const s = trace(id, { p: { ads, brace } }), top = (i, a = 0, b = 9, sg = 1) => s.reduce((m, r) => (r[0] >= a && r[0] <= b && r[i] * sg > m[1] ? [r[0] * 1000, r[i] * sg] : m), [0, 0]);
      const P = top(1), B = top(4), U = top(1, 0.08, 9, -1), Bu = top(4, 0.08, 9, -1), C = top(5), J = top(9), last = s.findLast((r) => Math.abs(r[1]) > 0.08 * P[1]);
      const f = (m, u = 2) => m[1].toFixed(u) + '@' + m[0].toFixed(0);
      let burst = '';
      if (WEAPONS[id].modes.includes('auto')) { const b = trace(id, { n: 14, len: 14 * 60 / WEAPONS[id].rpm + 0.8, p: { ads, brace } }), on = b.filter((r) => r[0] > 0.3 && r[0] < 14 * 60 / WEAPONS[id].rpm); const mm = (i) => { let a = 1e9, z = -1e9; for (const r of on) { a = Math.min(a, r[i]); z = Math.max(z, r[i]); } return a.toFixed(1) + '..' + z.toFixed(1); }; burst = ' | burst pitch ' + mm(1) + ' yaw ' + mm(2) + ' roll ' + mm(3) + ' cam ' + mm(5); }
      return id + ' rise ' + f(P) + ' past ' + f(U) + ' shove ' + f(B, 0) + ' past ' + f(Bu, 1) + ' cam ' + f(C) + ' elbow ' + f(J, 0) + ' calm ' + (last[0] * 1000).toFixed(0) + burst;
    });
  },
  R, THREE, vm, errors, draw, size, log, p, F, settings, step, run, equip, WEAPONS, WEAPON_IDS,
  set(o) { Object.assign(p, o); },
  orbit(o) { orbit = o; },
  one(o = {}) {
    const w = o.w || 1200, h = o.h || 675; size(w / devicePixelRatio, h / devicePixelRatio);
    orbit = o.orbit || null;
    draw(); draw(); out.width = w; out.height = h; cx.drawImage(canvas, 0, 0, w, h); return { errors: errors.slice(0, 4), calls: R.stats.calls, tris: R.stats.tris };
  },
  /** Contact sheet of one action. at = fractions of its duration (may exceed 1). */
  strip(o) {
    const cols = o.cols || 4, n = o.at.length, cw = Math.floor((o.width || 1200) / cols), ch = Math.round(cw * (o.ratio || 0.5625));
    if (!o.keep) equip(o.id, o);
    if (o.p) { Object.assign(p, o.p); run(1.2); }
    out.width = cw * cols; out.height = ch * Math.ceil(n / cols);
    size(cw * 1.5 / devicePixelRatio, ch * 1.5 / devicePixelRatio);
    orbit = o.orbit || null;
    log.length = 0; now = 0;
    const dur = (ACT[o.act || 'none'])(o); now = 0;
    let t = 0;
    o.at.forEach((f, i) => {
      const to = f * dur;
      while (t < to - 1e-6) { if (o.each) o.each(t); step(DT); t += DT; }
      draw();
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      cx.imageSmoothingQuality = 'high'; cx.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, cw, ch);
      label(`${o.id} ${o.act || ''} ${f}`, x, y); cx.strokeStyle = '#0003'; cx.strokeRect(x + 0.5, y + 0.5, cw, ch);
    });
    orbit = null;
    return { errors: errors.slice(0, 4), dur };
  },
  sheet(list, cols = 4, o = {}) {
    const cw = Math.floor((o.width || 1200) / cols), ch = Math.round(cw * (o.ratio || 0.5625));
    out.width = cw * cols; out.height = ch * Math.ceil(list.length / cols);
    { const k = 1.5 * Math.max(1, (o.crop || 1) * 0.67); size(cw * k / devicePixelRatio, ch * k / devicePixelRatio); }
    list.forEach((q, i) => {
      equip(q.id, q); if (q.p) Object.assign(p, q.p); run(q.t || 1.4); orbit = q.orbit || o.orbit || null; draw();
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      const z = o.crop || 1, W = canvas.width, H = canvas.height, oy = (o.cy || 0) * H;
      cx.imageSmoothingQuality = 'high'; cx.drawImage(canvas, W * (0.5 - 0.5 / z), H * (0.5 - 0.5 / z) + oy, W / z, H / z, x, y, cw, ch);
      label(q.id + ' ' + (q.sight || '') + ' ' + (q.label || ''), x, y); cx.strokeStyle = '#0003'; cx.strokeRect(x + 0.5, y + 0.5, cw, ch);
    });
    orbit = null;
    return errors.slice(0, 4);
  },
  /** Bore against the view axis, and the sight point against the view axis, over 4 s of quiet aiming. */
  checkAim() {
    const rows = [], a = new THREE.Vector3(), d = new THREE.Vector3(), s = new THREE.Vector3(); let worst = 0;
    for (const w of WEAPON_IDS) for (const k of WEAPONS[w].sights) {
      equip(w, { sight: k }); p.ads = 1; run(1.5);
      let m = 0, off = 0;
      for (let i = 0; i < 480; i++) {
        step(); vm.getShot(a, d); m = Math.max(m, Math.acos(Math.min(1, -d.z / d.length())) * 180 / Math.PI);
        s.copy(vm.rig.anchors.sight).applyQuaternion(vm.wquat).add(vm.wpos); off = Math.max(off, Math.hypot(s.x, s.y) / -s.z * 180 / Math.PI);
      }
      worst = Math.max(worst, m); rows.push(`${w}/${k} bore ${m.toFixed(3)} sight ${off.toFixed(3)}`);
    }
    return { ok: worst < 0.4, worst: +worst.toFixed(3), rows };
  },
  bench(n = 6000) {
    const r = {};
    for (const w of ['szpak', 'sokol', 'zuraw']) {
      equip(w, { sight: WEAPONS[w].sights[1], laser: true }); vm.startReload(true, 1e6, 3); p.speed = 3; p.vz = 3;
      for (let i = 0; i < 2000; i++) vm.update(DT, p);
      const t = performance.now(); for (let i = 0; i < n; i++) vm.update(DT, p); r[w] = +((performance.now() - t) / n).toFixed(4);
    }
    return r;
  },
};
size(960, 540);
equip('sokol', { sight: 'dot' });
T.ready = true;
T.one();
