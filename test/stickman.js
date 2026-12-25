// Filmstrips and measurements for js/chars. Everything is driven by hand (no requestAnimationFrame).
//   T.film(name, { n, view, from, to, w, h, dist })  -> several moments of one scenario side by side
//   T.measure(name)                                   -> foot slide, bone lengths, hand errors, NaN, knee side
//   T.bench()                                         -> ms per update with 10 figures
import * as THREE from 'three';
import { SketchRenderer } from '../js/render/renderer.js';
import * as materials from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';
import { World } from '../js/world/world.js';
import { Actor, newCmd } from '../js/game/actor.js';
import { WEAPONS, WEAPON_IDS } from '../js/weapons/defs.js';
import { StickmanSystem, preloadStickmen } from '../js/chars/stickman.js';
import * as J from '../js/chars/ragdoll.js';
import { Track } from '../js/net/net.js';

const errors = [];
addEventListener('error', (e) => errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));

const canvas = document.getElementById('game'), out = document.getElementById('shot'), cx = out.getContext('2d');
const settings = JSON.parse(JSON.stringify(DEFAULTS));
settings.quality = 'high';
const R = new SketchRenderer(canvas, settings);

// ------------------------------------------------------------------ floor, stairs, walls
const world = new World();
const P = [], N = [], C = [], I = [], X = [];
let id = 0;
function box(x0, y0, z0, x1, y1, z1, col) {
  world.addBox(x0, y0, z0, x1, y1, z1, 'concrete');
  id = (id % 200) + 100;
  const v = [];
  for (let i = 0; i < 8; i++) v.push([i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0]);
  for (const q of [[1, 5, 7, 3, 1, 0, 0], [4, 0, 2, 6, -1, 0, 0], [2, 3, 7, 6, 0, 1, 0], [4, 5, 1, 0, 0, -1, 0], [5, 4, 6, 7, 0, 0, 1], [0, 1, 3, 2, 0, 0, -1]]) {
    const b = P.length / 3;
    for (let k = 0; k < 4; k++) { P.push(...v[q[k]]); N.push(q[4], q[5], q[6]); C.push(...col); I.push(id); }
    X.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
}
const white = [1, 1, 1], sand = [0.95, 0.92, 0.84];
for (let i = -10; i < 10; i++) box(-30, -0.4, i * 3, 30, 0, i * 3 + 3, i & 1 ? sand : white);
const RISE = 0.19, TREAD = 0.29;
for (let i = 0; i < 9; i++) box(8, 0, -2 - i * TREAD, 10.5, RISE * (i + 1), -2 - (i + 1) * TREAD, sand);      // stairs going up toward -Z
box(8, 0, -2 - 9 * TREAD - 6, 10.5, RISE * 9, -2 - 9 * TREAD, white);
box(-9, 0, -4, -8.7, 2.8, 4, white);                                                                       // wall
box(-14, 0, -3, -12, 1.0, -1, sand);                                                                       // crate
world.build();
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); geo.setAttribute('aId', new THREE.Float32BufferAttribute(I, 1)); geo.setIndex(X);
R.scene.add(new THREE.Mesh(geo, materials.sketchMaterial('static')));
R.bakeShadows({ min: [-30, -0.4, -30], max: [30, 4, 30] }, [0.35, 0.85, 0.4]);

const t0 = performance.now(); preloadStickmen(); const preload = performance.now() - t0;
const sys = new StickmanSystem(R.scene, { max: 16, world, materials });

// ------------------------------------------------------------------ actors
const COLORS = ['#c8402f', '#2f68b5', '#3b8a4a', '#d9862a', '#7a4fa3', '#1f8f93', '#c65a8a', '#8a6236', '#5d6b78', '#a3a02c'];
const NOP = () => {};
const hooks = new Proxy({
  onLand: (a, v) => a.sm.land(v), onShot: (a) => a.sm.fire(),
}, { get: (o, k) => o[k] || NOP });
const loadout = (primary, secondary = 'szpak', sight = 'iron') => ({ primary, secondary, sight, suppressor: false, laser: false, light: false, throwable: 'frag' });
let nid = 0;
function actor(x, y, z, yaw, weapon = 'sokol', sight = 'iron') {
  const slot2 = WEAPONS[weapon].slot === 2;
  const a = new Actor(nid, 'bot', { name: 'T', color: COLORS[nid % 10], loadout: slot2 ? loadout('sokol', weapon, sight) : loadout(weapon, 'szpak', sight) }, world, hooks);
  nid++;
  a.sm = sys.create({ color: a.color, name: 'T' });
  a.spawn(x, y, z, yaw);
  if (slot2) { a.slot = 2; a.weapon = a.slots[2]; }
  a.weapon.state = 'idle';
  a.sm.state.visible = true;
  a.sm.respawn();
  return a;
}
/** With `net` on, the figure is a puppet: 30 states a second, 25-45 ms late, played back through the real Track. */
const net = { on: false, track: new Track(), next: 0, wire: [], out: new Float64Array(12) };
function puppet(a) {
  const b = a.body, w = a.weapon, s = a.sm.state, ms = time * 1000;
  if (ms >= net.next) {
    net.next = ms + 33.3;
    net.wire.push({ at: ms + 25 + Math.random() * 20, ms, r: { x: b.x, y: b.y, z: b.z, yaw: a.yaw, pitch: a.pitch, vx: b.vx, vy: b.vy, vz: b.vz, crouch: a.crouch, lean: a.lean, ads: a.ads, sprint: a.sprint, alive: true, grounded: b.grounded, light: false, laser: false, action: a.action(), actionT: Math.round(a.actionT() * 255) / 255, weapon: w.id, sight: w.sight, suppressor: false, hp: 100 } });
  }
  while (net.wire.length && net.wire[0].at <= ms) { const m = net.wire.shift(); net.track.push(m.r, m.ms, ms); }
  const m = net.track.sample(ms, net.out), o = net.out;
  if (!m) return false;
  s.x = o[0]; s.y = o[1]; s.z = o[2]; s.yaw = o[3]; s.pitch = o[4]; s.vx = o[5]; s.vy = o[6]; s.vz = o[7]; s.crouch = o[8]; s.lean = o[9]; s.ads = o[10]; s.sprint = o[11];
  s.grounded = m.grounded; s.weapon = m.weapon; s.sight = m.sight; s.action = m.action; s.actionT = m.actionT;
  return true;
}
function pose(a) {
  if (net.on && puppet(a)) return;
  const s = a.sm.state, b = a.body, w = a.weapon;
  s.x = b.x; s.y = b.y; s.z = b.z; s.yaw = a.yaw; s.pitch = a.pitch; s.vx = b.vx; s.vy = b.vy; s.vz = b.vz;
  s.crouch = a.crouch; s.lean = a.lean; s.grounded = b.grounded; s.ads = a.ads; s.sprint = a.sprint;
  s.weapon = w.id; s.sight = w.sight; s.suppressor = w.suppressor; s.light = w.light; s.action = a.action(); s.actionT = a.actionT();
}
let cast = [], time = 0;
const clear = () => { net.track.clear(); net.wire.length = 0; net.next = 0; while (sys.list.length) sys.remove(sys.list[0]); cast = []; nid = 0; time = 0; };
function step(dt, script) {
  time += dt;
  for (const a of cast) {
    if (script) script(a, time, dt);
    if (a.alive) { a.step(dt); a.cmd.reload = a.cmd.melee = a.cmd.throwing = false; a.cmd.slot = 0; pose(a); }
  }
  sys.update(dt, cam.x, cam.y, cam.z);
}
const kill = (a, dx, dy, dz, f, part) => { if (!a.alive) return; a.alive = false; a.sm.die(dx, dy, dz, f, part); };

// ------------------------------------------------------------------ scenarios: { x,y,z,yaw, weapon, dur, run(a,t) }
const go = (o) => (a, t) => { const c = a.cmd; c.mx = o.mx || 0; c.mz = o.mz === undefined ? 0 : o.mz; c.walk = !!o.walk; c.sprint = !!o.sprint; c.crouch = !!o.crouch; c.ads = !!o.ads; c.lean = o.lean || 0; c.pitch = o.pitch || 0; if (o.also) o.also(a, t); };
const S = {
  idle: { dur: 3, run: go({}) },
  walk: { z: 6, dur: 4, run: go({ mz: 1, walk: true }) },
  jog: { z: 14, dur: 4, run: go({ mz: 1 }) },
  sprint: { z: 18, dur: 4, run: go({ mz: 1, sprint: true }) },
  adswalk: { z: 6, dur: 4, run: go({ mz: 1, ads: true }) },
  strafeL: { x: 6, dur: 4, run: go({ mx: -1 }) },
  strafeR: { x: -6, dur: 4, run: go({ mx: 1 }) },
  strafeAds: { x: 6, dur: 4, run: go({ mx: -1, ads: true }) },
  back: { z: -6, dur: 4, run: go({ mz: -1 }) },
  backwalk: { z: -4, dur: 4, run: go({ mz: -1, walk: true }) },
  diag: { x: -4, z: 6, dur: 4, run: go({ mz: 1, mx: 1 }) },
  startstop: { z: 6, dur: 4, run: (a, t) => { a.cmd.mz = (t > 0.6 && t < 1.8) || (t > 2.8 && t < 3.4) ? 1 : 0; } },
  zigzag: { dur: 5, run: (a, t) => { a.cmd.mx = Math.floor(t / 0.7) & 1 ? 1 : -1; } },
  turn: { dur: 4, run: (a, t) => { a.cmd.yaw = Math.min(Math.PI, Math.max(0, t - 0.5) * 1.6); } },
  turnfast: { dur: 3, run: (a, t) => { a.cmd.yaw = t > 0.5 ? Math.min(2.6, (t - 0.5) * 9) : 0; } },
  crouch: { dur: 3, run: (a, t) => { a.cmd.crouch = t > 0.5 && t < 2; } },
  crouchwalk: { z: 4, dur: 4, run: go({ mz: 1, crouch: true }) },
  crouchads: { dur: 2.5, run: go({ crouch: true, ads: true }) },
  stairsup: { x: 9.2, z: 0.5, dur: 4, run: go({ mz: 1, walk: true }) },
  stairsjog: { x: 9.2, z: 2, dur: 3, run: go({ mz: 1 }) },
  stairsdown: { x: 9.2, y: RISE * 9, z: -7, yaw: Math.PI, dur: 5, run: go({ mz: 1, walk: true }) },
  stairsdownjog: { x: 9.2, y: RISE * 9, z: -8, yaw: Math.PI, dur: 4, run: go({ mz: 1 }) },
  standup: { x: 9.2, y: RISE * 4, z: -3, dur: 3, run: (a, t) => { a.cmd.crouch = t > 1; a.cmd.mz = t > 0.1 && t < 0.45 ? 0.6 : 0; } },
  standdown: { x: 9.2, y: RISE * 4, z: -3, yaw: Math.PI, dur: 3, run: (a, t) => { a.cmd.crouch = t > 1; a.cmd.mz = t > 0.1 && t < 0.45 ? 0.6 : 0; } },
  standside: { x: 9.2, y: RISE * 4, z: -3, yaw: Math.PI / 2, dur: 3, run: (a, t) => { a.cmd.crouch = t > 1; a.cmd.mz = t > 0.1 && t < 0.45 ? 0.6 : 0; } },
  jump: { dur: 2, run: (a, t) => { a.cmd.jump = t > 0.5 && t < 0.6; } },
  runjump: { z: 10, dur: 2.6, run: (a, t) => { a.cmd.mz = 1; a.cmd.jump = t > 1.2 && t < 1.3; } },
  mantle: { x: -13, z: 0.6, dur: 2.6, run: (a, t) => { a.cmd.mz = t < 1.3 ? 1 : 0; a.cmd.jump = t > 0.45 && t < 0.5; } },
  leanR: { dur: 2.4, run: (a, t) => { a.cmd.lean = t > 0.4 && t < 1.7 ? 1 : 0; a.cmd.ads = true; } },
  leanL: { dur: 2.4, run: (a, t) => { a.cmd.lean = t > 0.4 && t < 1.7 ? -1 : 0; a.cmd.ads = true; } },
  aim: { dur: 2.5, run: (a, t) => { a.cmd.ads = t > 0.3 && t < 1.9; } },
  aimup: { dur: 2, run: go({ ads: true, pitch: 0.9 }) },
  aimdown: { dur: 2, run: go({ ads: true, pitch: -0.8 }) },
  fire: { dur: 1.5, run: (a, t) => { a.cmd.ads = true; a.cmd.fire = t > 0.5 && t < 1.1; } },
  reload: { dur: 3, start: (a) => { a.weapon.ammo = 0; }, run: (a, t) => { a.cmd.reload = t > 0.1 && t < 0.13; } },
  cycle: { dur: 1.6, run: (a, t) => { a.cmd.fire = t > 0.1 && t < 0.15; a.cmd.ads = false; } },
  draw: { dur: 1.4, run: (a, t) => { if (t > 0.1 && a.slot === 1) a.cmd.slot = 2; } },
  melee: { dur: 1, run: (a, t) => { a.cmd.melee = t > 0.1 && t < 0.12; } },
  throw: { dur: 1.4, run: (a, t) => { a.cmd.throwing = t > 0.1 && t < 0.12; } },
  hit: { dur: 1.5, run: (a, t, dt) => { if (t >= 0.4 && t - dt < 0.4) a.sm.hit(0, 0, 1, 'torso', 1.2); } },
  hithead: { dur: 1.5, run: (a, t, dt) => { if (t >= 0.4 && t - dt < 0.4) a.sm.hit(0.7, 0, 0.7, 'head', 1); } },
  hitleg: { dur: 1.5, run: (a, t, dt) => { if (t >= 0.4 && t - dt < 0.4) a.sm.hit(1, 0, 0, 'leg', 1.2); } },
  die: { dur: 4, run: (a, t) => { if (t > 0.3) kill(a, 0, 0, 1, 2.5, 'torso'); } },
  diehead: { dur: 4, run: (a, t) => { if (t > 0.3) kill(a, 0, 0, 1, 4, 'head'); } },
  dieleg: { dur: 4, run: (a, t) => { if (t > 0.3) kill(a, 1, 0, 0, 1.5, 'leg'); } },
  diejog: { z: 6, dur: 5, run: (a, t) => { a.cmd.mz = 1; if (t > 1.2) kill(a, 0, 0, 1, 2, 'torso'); } },
  diesprint: { z: 8, dur: 5, run: (a, t) => { a.cmd.mz = 1; a.cmd.sprint = true; if (t > 1.2) kill(a, 0.6, 0, -0.4, 2, 'torso'); } },
  diecrouch: { dur: 4, run: (a, t) => { a.cmd.crouch = true; if (t > 0.8) kill(a, 1, 0, 0, 2, 'torso'); } },
  diestairs: { x: 9.2, z: 1.2, dur: 5, run: (a, t) => { a.cmd.mz = 1; if (t > 1.0) kill(a, 0, 0.1, 1, 3, 'torso'); } },
  diewall: { x: -8.1, dur: 4, run: (a, t) => { if (t > 0.3) kill(a, -1, 0, 0, 5, 'torso'); } },
};

function begin(name, o = {}) {
  clear();
  const s = S[name];
  const a = actor(s.x || 0, s.y || 0, s.z || 0, s.yaw || 0, o.weapon || 'sokol', o.sight || 'iron');
  a.cmd.yaw = s.yaw || 0;
  if (s.start) s.start(a);
  cast = [a];
  return a;
}

// ------------------------------------------------------------------ camera and pictures
const cam = { x: 0, y: 1.2, z: 5 };
const fx = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0, grain: 0, indoor: 0 };
const VIEW = { side: -Math.PI / 2, left: Math.PI / 2, front: Math.PI, back: 0, q: -Math.PI * 0.78, ql: Math.PI * 0.75, bq: -0.6 };
function look(x, y, z, angle, dist, fov, pitch = -0.06) {
  cam.x = x - Math.sin(angle) * -dist; cam.z = z - Math.cos(angle) * -dist; cam.y = y - Math.sin(pitch) * dist;
  R.camera.position.set(cam.x, cam.y, cam.z); R.camera.rotation.set(pitch, angle, 0, 'YXZ'); R.camera.fov = fov;
}
const draw = () => { fx.time += 1 / 60; R.render(1 / 60, fx); };
function size(w, h) { const d = Math.min(devicePixelRatio, [1, 1.25, 1.5][R.tier]); canvas.style.width = w / d + 'px'; canvas.style.height = h / d + 'px'; R.resize(); }

const T = window.T = {
  R, sys, world, errors, S, J, THREE, net, preload, actor, step, clear, kill, pose, begin, look, draw, size, fx,
  get cast() { return cast; }, set cast(v) { cast = v; },
  /** Contact sheet of one scenario. `view` may be a name or angle; the camera follows the body. */
  film(name, o = {}) {
    const s = S[name], n = o.n || 10, from = o.from || 0, to = o.to || s.dur, fps = o.fps || 120, cols = o.cols || n, W = Math.floor(innerWidth / cols), Hh = o.h || Math.min(innerHeight, Math.round(W * 1.7));
    const rows = Math.ceil(n / cols), views = [].concat(o.view || 'side');
    out.width = W * cols; out.height = Hh * rows * views.length;
    size(W, Hh);
    const a = begin(name, o);
    let k = 0;
    for (let f = 0; k < n; f++) {
      const t = f / fps, want = from + ((to - from) * k) / Math.max(1, n - 1);
      if (t >= want - 1e-6) {
        views.forEach((v, vi) => {
          const p = a.sm.P, dead = !a.sm.alive, x = o.still ? (s.x || 0) : p[0], z = o.still ? (s.z || 0) : p[2], y = a.body.y;
          look(x, y + (o.y ?? (dead ? 0.55 : 0.88)), z, (typeof v === 'number' ? v : VIEW[v]) + (s.yaw || 0), o.dist || 5, o.fov || 26, o.pitch ?? -0.05);
          R.fixedScale = 1; draw(); draw();
          const X0 = (k % cols) * W, Y0 = (Math.floor(k / cols) + vi * rows) * Hh;
          cx.drawImage(canvas, 0, 0, canvas.width, canvas.height, X0, Y0, W, Hh);
          cx.fillStyle = '#000'; cx.font = '11px sans-serif'; cx.fillText(t.toFixed(2), X0 + 4, Y0 + 12);
          cx.strokeStyle = '#888'; cx.strokeRect(X0 + 0.5, Y0 + 0.5, W, Hh);
        });
        k++; f--; if (k >= n) break; continue;
      }
      step(1 / fps, s.run);
    }
    return errors.slice(0, 3);
  },
  /** Numbers instead of impressions. */
  measure(name, o = {}) {
    const s = S[name], fps = o.fps || 120, a = begin(name, o), sm = a.sm, p = sm.P;
    const m = { slide: 0, slideAt: 0, bone: 0, handL: 0, handR: 0, hyper: 0, nan: 0, popP: 0, popAt: 0, popJ: 0, popJn: '', steps: 0, dropMax: 0, com: 0, under: 0 };
    const st = [{ on: false }, { on: false }];
    const bones = [[J.PEL, J.SP1], [J.SP1, J.SP2], [J.SP2, J.NEK], [J.NEK, J.HED], [J.NEK, J.SHL], [J.NEK, J.SHR], [J.SHL, J.ELL], [J.SHR, J.ELR], [J.ELL, J.HAL], [J.ELR, J.HAR], [J.HIL, J.KNL], [J.HIR, J.KNR], [J.KNL, J.ANL], [J.KNR, J.ANR], [J.HEL, J.TOL], [J.HER, J.TOR]];
    const D = (i, j) => Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);
    let rest = null, prev = null, pv = null, pp = null;
    for (let f = 0; f < s.dur * fps; f++) {
      step(1 / fps, s.run);
      if (!sm.alive) break;
      for (let i = 0; i < 63; i++) if (!Number.isFinite(p[i])) m.nan++;
      const L = bones.map(([i, j]) => D(i, j)); rest = rest || L.slice();
      L.forEach((l, i) => { m.bone = Math.max(m.bone, Math.abs(l / rest[i] - 1)); });
      if (sm.handErrL > m.handL) { m.handL = sm.handErrL; m.handLt = +sm.state.actionT.toFixed(2); }
      if (sm.handErrR > m.handR) { m.handR = sm.handErrR; m.handRt = +sm.state.actionT.toFixed(2); }
      m.dropMax = Math.max(m.dropMax, sm.drop0);
      for (let i = 0; i < 2; i++) {
        const F = sm.feet[i], q = st[i];
        if (F.mode === 0) {
          const j = (F.pitch >= 0 ? J.TOL + i : J.HEL + i) * 3;
          if (!q.on) { q.on = true; q.j = -1; }
          if (q.j !== j) { q.j = j; q.x = p[j]; q.z = p[j + 2]; q.y = p[j + 1]; }
          const e = Math.hypot(p[j] - q.x, p[j + 2] - q.z);
          if (e > m.slide) { m.slide = e; m.slideAt = f / fps; }
        } else q.on = false;
        // Knee in front of the hip-ankle line, seen along the foot.
        const h = (J.HIL + i) * 3, k = (J.KNL + i) * 3, n = (J.ANL + i) * 3, fxx = -Math.sin(F.yaw) - Math.sin(sm.pYaw), fzz = -Math.cos(F.yaw) - Math.cos(sm.pYaw);
        const mxx = (p[h] + p[n]) / 2, mz = (p[h + 2] + p[n + 2]) / 2, fr = (p[k] - mxx) * fxx + (p[k + 2] - mz) * fzz;
        if (Math.hypot(p[n] - p[h], p[n + 2] - p[h + 2]) < 0.4) m.hyper = Math.min(m.hyper, fr);
        const low = Math.min(p[(J.TOL + i) * 3 + 1], p[(J.HEL + i) * 3 + 1]) - 0.03;
        if (F.mode === 1) m.under = Math.min(m.under, low - Math.min(F.floor, F.ty));
      }
      // Popping: jumps of the acceleration of the drawn joints, body motion removed.
      if (prev) {
        const cur = new Float64Array(63);
        for (let i = 0; i < 63; i++) cur[i] = (p[i] - prev[i]) * fps;
        if (pv && f > 3) for (let i = 0; i < 21; i++) {
          const dv = Math.hypot(cur[i * 3] - pv[i * 3], cur[i * 3 + 1] - pv[i * 3 + 1], cur[i * 3 + 2] - pv[i * 3 + 2]);
          if (dv > m.popJ) { m.popJ = dv; m.popJn = i + '@' + (f / fps).toFixed(3); }
          if (i === 0 && dv > m.popP) { m.popP = dv; m.popAt = f / fps; }
        }
        pv = cur;
      }
      prev = p.slice();
    }
    m.steps = sm.steps;
    for (const k in m) if (typeof m[k] === 'number') m[k] = +m[k].toFixed(4);
    return m;
  },
  /** Frame by frame state of the feet around a moment. */
  trace(name, t0, t1, o = {}) {
    const s = S[name], fps = 120, a = begin(name, o), sm = a.sm, rows = [];
    for (let f = 0; f < t1 * fps; f++) {
      step(1 / fps, s.run);
      const t = f / fps;
      if (t < t0) continue;
      const q = (v) => (+v).toFixed(3);
      rows.push([q(t), "y" + q(a.body.y), "yo" + q(sm.yOff), "pel" + q(sm.P[1]), "ph" + q(sm.phase), "d" + q(sm.drop0), ...sm.feet.map((F, i) => `| m${F.mode} s${q(F.s)} q${q(F.quick)} b${q(F.bx)},${q(F.by)},${q(F.bz)} t${q(F.tx)},${q(F.ty)},${q(F.tz)} a${q(F.ax)},${q(F.ay)},${q(F.az)} p${q(F.pitch)} kn${q(sm.P[(13 + i) * 3 + 1])},${q(sm.P[(13 + i) * 3 + 2])}`)].join(" "));
    }
    return rows.join("\n");
  },
  /** Death run: energy, stretch, rest time, lowest point. */
  death(name, o = {}) {
    const s = S[name], fps = o.fps || 120, a = begin(name, o), sm = a.sm, p = sm.P, r = sm.ragdoll, m = { e1: 0, e2: 0, e3: 0, sleep: -1, weapon: -1, stretch: 0, low: 9, max: 0, nan: 0, jerk: 0, first: 0, pop: 0 };
    let t = 0, last = null, before = null, bv = null;
    for (let f = 0; f < 6 * fps; f++) {
      const was = sm.alive;
      if (sm.alive) { bv = before; before = p.slice(); }
      step(1 / fps, s.run);
      if (sm.alive) continue;
      if (was) { for (let i = 0; i < 63; i++) m.first = Math.max(m.first, Math.abs(p[i] - before[i]) * fps); last = p.slice(); continue; }
      t += 1 / fps;
      const e = r.energy();
      m.max = Math.max(m.max, e);
      if (t < 1) m.e1 = e; else if (t < 2) m.e2 = e; else if (t < 3) m.e3 = e;
      if (r.asleep && m.sleep < 0) m.sleep = t;
      if (sm.drop.asleep && m.weapon < 0) m.weapon = t;
      m.stretch = Math.max(m.stretch, r.stretch());
      for (let i = 0; i < 63; i++) { if (!Number.isFinite(p[i])) m.nan++; if (last) m.jerk = Math.max(m.jerk, Math.abs(p[i] - last[i]) * fps); }
      for (let i = 0; i < 21; i++) m.low = Math.min(m.low, p[i * 3 + 1] - r.r[i]);
      last = p.slice();
    }
    m.headY = p[J.HED * 3 + 1]; m.pelY = p[1];
    for (const k in m) m[k] = +m[k].toFixed(3);
    return m;
  },
  bench(n = 10, frames = 600) {
    clear();
    const ids = WEAPON_IDS;
    cast = [];
    for (let i = 0; i < n; i++) cast.push(actor(-10 + i * 2, 0, 5, 0, ids[(i * 3) % ids.length]));
    cam.x = 0; cam.y = 1.6; cam.z = 12;
    const run = (a, t) => { const c = a.cmd, k = Math.floor(t * 0.8 + a.id) % 5; c.mx = k === 0 ? 1 : k === 1 ? -1 : 0; c.mz = k === 2 ? 1 : k === 3 ? -1 : 0; c.ads = k === 4; c.fire = k === 4; if (a.weapon.ammo === 0) c.reload = true; };
    const each = [];
    for (let f = 0; f < frames; f++) {
      time += 1 / 120;
      for (const a of cast) { run(a, time); a.step(1 / 120); a.cmd.reload = false; pose(a); }
      const b = performance.now(); sys.update(1 / 120, cam.x, cam.y, cam.z); each.push(performance.now() - b);
    }
    const w = each.slice(60).sort((p, q) => p - q);
    return { mean: +(w.reduce((p, q) => p + q, 0) / w.length).toFixed(4), median: w[w.length >> 1], p99: w[Math.floor(w.length * 0.99)], max: w[w.length - 1] };
  },
  /** Every frame in which a joint changes its speed by more than `th` m/s: time, joint, jump, state of the feet. */
  pops(name, th = 6, o = {}) {
    const s = S[name], fps = o.fps || 120, a = begin(name, o), sm = a.sm, p = sm.P, ev = [];
    let prev = null, pv = null;
    for (let f = 0; f < s.dur * fps; f++) {
      step(1 / fps, s.run);
      if (!sm.alive) break;
      if (prev) {
        const c = new Float64Array(63);
        for (let i = 0; i < 63; i++) c[i] = (p[i] - prev[i]) * fps;
        if (pv && f > 3) {
          let b = 0, j = 0;
          for (let i = 0; i < 21; i++) { const d = Math.hypot(c[i * 3] - pv[i * 3], c[i * 3 + 1] - pv[i * 3 + 1], c[i * 3 + 2] - pv[i * 3 + 2]); if (d > b) { b = d; j = i; } }
          if (b > th) ev.push([(f / fps).toFixed(3), j, b.toFixed(1), sm.feet.map((F) => F.mode + ':' + F.s.toFixed(2) + ':' + F.pitch.toFixed(2)).join('/'), 'd' + sm.drop0.toFixed(3), 'yo' + sm.yOff.toFixed(3), 'y' + a.body.y.toFixed(2)].join(' '));
        }
        pv = c;
      }
      prev = p.slice();
    }
    return ev;
  },
  /** Several filmstrips under each other: [[name, options], ...], ten moments each. */
  multi(list, h = 225) {
    const keep = document.createElement('canvas'), k = keep.getContext('2d');
    keep.width = innerWidth; keep.height = h * list.length;
    list.forEach(([n, o], i) => { T.film(n, { h, n: 10, cols: 10, ...o }); k.drawImage(out, 0, i * h); k.fillStyle = '#b00'; k.font = 'bold 13px sans-serif'; k.fillText(n + ' ' + ((o && o.view) || 'side') + ' ' + ((o && o.weapon) || ''), 50, i * h + 13); });
    out.width = keep.width; out.height = keep.height; cx.drawImage(keep, 0, 0);
    return errors.slice(0, 3);
  },
  /** Ten falls: how they look `at` seconds after the hit. dirs in degrees relative to the facing (0 = shot from behind). */
  gallery(at = 2.5, o = {}) {
    const W = Math.floor(innerWidth / 10), Hh = o.h || 220, rows = o.rows || 1, bad = [];
    const keep = document.createElement('canvas'), k = keep.getContext('2d');
    keep.width = W * 10; keep.height = Hh * rows;
    size(W, Hh);
    const names = o.names || ['idle', 'jog', 'sprint', 'crouch', 'strafeL', 'back', 'walk', 'adswalk', 'crouchwalk', 'idle'], parts = ['torso', 'head', 'torso', 'arm', 'leg'];
    for (let n = 0; n < rows * 10; n++) {
      const name = names[n % names.length], s = S[name], a = begin(name, { weapon: WEAPON_IDS[(n * 5) % WEAPON_IDS.length], ...o }), p = a.sm.P, dir = o.dir ?? n * 0.7;
      for (let f = 0; f < 130; f++) step(1 / 120, name === 'crouch' ? S.crouchads.run : s.run);
      kill(a, Math.sin(dir), 0, Math.cos(dir), o.force || 2 + (n % 3), o.part || parts[n % 5]);
      let mx = 0, last = p.slice();
      for (let f = 0; f < at * 120; f++) { step(1 / 120, null); for (let i = 0; i < 63; i++) { mx = Math.max(mx, Math.abs(p[i] - last[i]) * 120); last[i] = p[i]; } }
      let low = 9; for (let i = 0; i < 21; i++) low = Math.min(low, p[i * 3 + 1] - a.sm.ragdoll.r[i]);
      bad.push(`${name} ${o.part || parts[n % 5]} vmax ${mx.toFixed(1)} stretch ${a.sm.ragdoll.stretch().toFixed(3)} low ${low.toFixed(3)} asleep ${a.sm.ragdoll.asleep}`);
      look((p[0] + p[9]) / 2, 0.2, (p[2] + p[11]) / 2, o.angle ?? 0.5, 4.2, 30, o.pitch ?? -0.6); R.fixedScale = 1; draw(); draw();
      const x = (n % 10) * W, y = Math.floor(n / 10) * Hh;
      k.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, W, Hh); k.fillStyle = '#b00'; k.font = '11px sans-serif'; k.fillText(name + ' ' + (o.part || parts[n % 5]), x + 4, y + 12); k.strokeRect(x + 0.5, y + 0.5, W, Hh);
    }
    out.width = keep.width; out.height = keep.height; cx.drawImage(keep, 0, 0);
    return bad;
  },
  /** Joints that move faster than `th` m/s in N falls: counts per joint and the first examples. */
  snaps(N = 60, th = 9) {
    const ev = {}, list = [], names = ['idle', 'jog', 'sprint', 'crouch', 'strafeL', 'back', 'walk'];
    let awake = 0, total = 0, stretch = 0;
    for (let n = 0; n < N; n++) {
      const nm = names[n % 7], a = begin(nm), p = a.sm.P;
      for (let f = 0; f < 100; f++) step(1 / 120, nm === 'crouch' ? S.crouchads.run : S[nm].run);
      kill(a, Math.sin(n * 0.7), 0, Math.cos(n * 0.7), 2 + (n % 3), ['torso', 'head', 'torso', 'arm', 'leg'][n % 5]);
      let last = p.slice(), sleep = 0;
      for (let f = 0; f < 500; f++) {
        step(1 / 120, null);
        stretch = Math.max(stretch, a.sm.ragdoll.stretch());
        if (!sleep && a.sm.ragdoll.asleep) sleep = f / 120;
        for (let j = 0; j < 21; j++) {
          const d = Math.hypot(p[j * 3] - last[j * 3], p[j * 3 + 1] - last[j * 3 + 1], p[j * 3 + 2] - last[j * 3 + 2]) * 120;
          if (d > th) { ev[j] = (ev[j] || 0) + 1; if (list.length < 30) list.push(`${n}:${j}@${(f / 120).toFixed(2)}=${d.toFixed(0)}`); }
        }
        last = p.slice();
      }
      total += sleep; if (!sleep) awake++;
    }
    return JSON.stringify({ ev, list, meanSleep: +(total / N).toFixed(2), awake, stretch });
  },
  /** One line per movement scenario. */
  sweep(names = ['walk', 'jog', 'sprint', 'adswalk', 'strafeL', 'strafeR', 'strafeAds', 'back', 'backwalk', 'diag', 'startstop', 'zigzag', 'turn', 'turnfast', 'crouch', 'crouchwalk', 'stairsup', 'stairsjog', 'stairsdown', 'stairsdownjog', 'jump', 'runjump', 'leanR', 'aimup', 'aimdown'], o = {}) {
    return names.map((n) => { const m = T.measure(n, o); return `${n}: slide ${m.slide} pop ${m.popJ} (${m.popJn}) pelvis ${m.popP}@${m.popAt} knee ${m.hyper} under ${m.under} hands ${m.handL}/${m.handR} drop ${m.dropMax} nan ${m.nan} steps ${m.steps}`; }).join('\n');
  },
  joint(i) { const p = cast[0].sm.P; return [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]].map((v) => +v.toFixed(3)); },
};
R.warmup().then(() => { T.ready = true; });
