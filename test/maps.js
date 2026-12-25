// Maps test. Everything is synchronous and driven from the console, so it also works in a background tab.
//   M.load(id)            builds the map with the real renderer, collision world and navigation grid
//   M.eye(x,y,z,yaw,pitch) / M.look(x,y,z, tx,ty,tz) / M.top(cutY, zoom) then M.shot()
//   M.sheet([[label, fn], ...], cols)   contact sheet;  M.spawnSheet()   every duel spawn at eye level
//   M.check(id)           automated checks;  M.checkAll()
//   M.reach()             every place a player can get to by walking, jumping and climbing, and every trap among them
//   M.coplanar()          faces that fight for the same plane;  M.props()  props that float or run into something
//   M.sight()             which places see the most of the map
import * as THREE from 'three';
import { SketchRenderer } from '../js/render/renderer.js';
import * as materials from '../js/render/materials.js';
import { World } from '../js/world/world.js';
import { NavGrid } from '../js/world/nav.js';
import { MAPS, buildMap } from '../js/world/maps.js';
import { MapBuilder, DRAW } from '../js/world/mapbuilder.js';
import { DEFAULTS } from '../js/core/settings.js';
import { loadProps } from '../js/world/props3d.js';
import { Rng } from '../js/core/math.js';

const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 800)); ce(...a); };

await loadProps();
const canvas = document.getElementById('game'), out = document.getElementById('shot'), cx = out.getContext('2d');
const settings = JSON.parse(JSON.stringify(DEFAULTS)); settings.quality = 'high';
// Without WebGL (graphics process switched off) everything but the pictures still works: collision, navigation, checks.
let R, pictures = true;
try { R = new SketchRenderer(canvas, settings); } catch (err) { pictures = false; errors.length = 0; R = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), baseFov: 90, bakeShadows() {}, setEnvironment() {}, resize() {}, render() {}, stats: { calls: 0, tris: 0 } }; }
R.fixedScale = 1;
const world = new World();
const fx = { time: 0, exposure: 1.05, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.35, indoor: 0 };
const RAD = 0.28, STAND = 1.78, EYE = 1.62;
const ms = (f) => { const t = performance.now(); f(); return +(performance.now() - t).toFixed(1); };

const M = window.M = {
  R, world, fx, errors, THREE, MAPS, gl: pictures, map: null, nav: null, times: {},
  /** Bare build without the renderer: collision, data and geometry only. */
  build(id) { world.clear(); let m; const t = { build: ms(() => { m = buildMap(id, world, materials); }), world: ms(() => world.build()) }; return { m, t }; },
  load(id, light = true) {
    if (M.map) { R.scene.remove(M.map.group); M.map.group.traverse((o) => o.geometry && o.geometry.dispose()); }
    const { m, t } = M.build(id);
    M.map = m; M.times = t;
    m.group.traverse((o) => { o.updateMatrixWorld(true); o.matrixAutoUpdate = false; });
    R.scene.add(m.group);
    t.shadows = ms(() => R.bakeShadows(m.bounds, m.sun.dir));
    if (light) t.light = ms(() => R.setEnvironment(m, world));
    M.nav = new NavGrid(world, m.bounds); t.nav = ms(() => M.nav.build());
    M.reset();
    return { times: t, stats: m.stats, errors: errors.slice(0, 5) };
  },
  reset() { R.camera.near = 0.05; R.camera.far = 140; R.camera.fov = R.baseFov; fx.lens = 0.7; R._fov = 0; },
  eye(x, y, z, yaw = 0, pitch = 0) { M.reset(); R.camera.position.set(x, y, z); R.camera.rotation.set(pitch, yaw, 0); return M; },
  look(x, y, z, tx, ty, tz) { return M.eye(x, y, z, Math.atan2(-(tx - x), -(tz - z)), Math.atan2(ty - y, Math.hypot(tx - x, tz - z))); },
  /** Plan view; everything above cutY is clipped away. */
  top(cutY = 1.9, margin = 1.02) {
    const b = M.map.bounds, w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], fov = 30, H = cutY + (Math.max(d, w * canvas.height / canvas.width) * margin) / (2 * Math.tan((fov * Math.PI) / 360));
    R.camera.position.set((b.min[0] + b.max[0]) / 2, H, (b.min[2] + b.max[2]) / 2); R.camera.rotation.set(-Math.PI / 2, 0, 0);
    R.camera.fov = fov; R.camera.near = H - cutY; R.camera.far = H + 20; fx.lens = 0; R._fov = 0;
    return M;
  },
  draw(n = 1) { for (let i = 0; i < n; i++) { fx.time += 1 / 60; R.render(1 / 60, fx); } return M; },
  size(w, h) { canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; R.resize(); return M; },
  shot(o = {}) {
    M.draw(2);
    const w = canvas.width, h = canvas.height, s = { x: 0, y: 0, w, h, zoom: Math.min(innerWidth / w, innerHeight / h), ...o };
    out.width = Math.round(s.w * s.zoom); out.height = Math.round(s.h * s.zoom);
    cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
    cx.drawImage(canvas, s.x, s.y, s.w, s.h, 0, 0, out.width, out.height);
    return { calls: R.stats.calls, tris: R.stats.tris, view: [innerWidth, innerHeight], canvas: [w, h], errors: errors.slice(0, 4) };
  },
  sheet(list, cols = 2) {
    const cw = Math.floor(innerWidth / cols), ch = Math.round((cw * canvas.height) / canvas.width);
    out.width = cw * cols; out.height = ch * Math.ceil(list.length / cols); cx.font = '13px sans-serif'; cx.imageSmoothingQuality = 'high';
    const r = [];
    list.forEach(([label, fn], i) => {
      fn(); M.draw(2); const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      cx.drawImage(canvas, 0, 0, canvas.width, canvas.height, x, y, cw, ch); r.push(R.stats.calls);
      cx.fillStyle = '#000'; cx.fillText(label, x + 7, y + 15); cx.fillStyle = '#ff6'; cx.fillText(label, x + 6, y + 14);
    });
    return { calls: r, errors: errors.slice(0, 4) };
  },
  spawnSheet(kind = 'duel', from = 0, n = 6, cols = 3) {
    const l = []; const s = M.map.spawns;
    if (kind === 'duel') s.duel.forEach((d, k) => d.forEach((p, i) => l.push([`duel ${k}.${i}`, p]))); else s[kind].forEach((p, i) => l.push([kind + ' ' + i, p]));
    return M.sheet(l.slice(from, from + n).map(([t, p]) => [t, () => M.eye(p.x, p.y + EYE, p.z, p.yaw, 0)]), cols);
  },

  check(id, steps = 20000) {
    const fail = [], warn = [], { m, t } = M.build(id), S = m.spawns;
    const all = []; for (const k of ['a', 'b', 'ffa']) S[k].forEach((s, i) => all.push([k + i, s])); S.duel.forEach((d, k) => d.forEach((s, i) => all.push([`duel${k}.${i}`, s])));
    const nav = new NavGrid(world, m.bounds); t.nav = ms(() => nav.build());
    const b0 = m.bounds;
    // Spawns: on a floor, room for the whole body and one step around, connected.
    const home = all[0][1], path = [];
    for (const [name, s] of all) {
      const f = world.floorBelow(s.x, s.y + 0.02, s.z, 0.2);
      if (Math.abs(f - s.y) > 0.02) fail.push(`${name} not on a floor (${f})`);
      if (!world.canStand(s.x, s.y, s.z, RAD, STAND)) fail.push(`${name} blocked`);
      if (!world.canStand(s.x, s.y + 0.43, s.z, 0.42, STAND - 0.45)) warn.push(`${name} tight`);
      if (!Number.isFinite(s.yaw)) fail.push(`${name} yaw`);
      const n = nav.nearest(s.x, s.y, s.z);
      if (!n || Math.hypot(n.x - s.x, n.y - s.y, n.z - s.z) > 0.6) fail.push(`${name} away from the main nav area`);
      if (!nav.findPath(home.x, home.y, home.z, s.x, s.y, s.z, path)) fail.push(`${name} unreachable`);
      const fw = [-Math.sin(s.yaw), -Math.cos(s.yaw)], hit = {};
      if (world.raycast(s.x, s.y + EYE, s.z, fw[0], 0, fw[1], 40, hit, 'sight') && hit.t < 1.6) warn.push(`${name} faces a wall at ${hit.t.toFixed(1)} m`);
      let ahead = 0; for (let i = -2; i <= 2; i++) { const a = s.yaw + i * 0.22; ahead += world.raycast(s.x, s.y + EYE, s.z, -Math.sin(a), 0, -Math.cos(a), 12, hit, 'sight') ? hit.t : 12; }
      if (ahead / 5 < 3) warn.push(`${name} has a dull view (${(ahead / 5).toFixed(1)} m on average)`);
    }
    m.pois.forEach((p, i) => {
      const n = nav.nearest(p.x, p.y, p.z);
      if (!n || Math.hypot(n.x - p.x, n.y - p.y, n.z - p.z) > 0.9) fail.push(`poi${i} (${p.x},${p.y},${p.z}) off the nav area`);
      else if (!nav.findPath(home.x, home.y, home.z, p.x, p.y, p.z, path)) fail.push(`poi${i} unreachable`);
    });
    // Duel sets: nobody sees anybody, standing or crouching, also half a step to either side.
    const dist = [];
    S.duel.forEach((d, k) => {
      if (d.length !== 4) fail.push(`duel${k} has ${d.length} spawns`);
      let lo = Infinity, hi = 0;
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
        let seen = 0, n = 0;
        for (let a = 0; a < 9; a++) for (let e = 0; e < 9; e++) for (const h of [0.9, 1.62]) {
          const p = d[i], q = d[j], o = (v, c) => (v % 3 - 1) * 0.4 * (c ? 1 : 0) + (c ? 0 : (Math.floor(v / 3) - 1) * 0.4);
          n++; if (world.losClear(p.x + o(a, 1), p.y + 1.62, p.z + o(a, 0), q.x + o(e, 1), q.y + h, q.z + o(e, 0))) seen++;
        }
        if (seen) fail.push(`duel${k}: ${i} sees ${j} on ${seen}/${n} rays`);
        nav.findPath(d[i].x, d[i].y, d[i].z, d[j].x, d[j].y, d[j].z, path);
        let L = 0, x = d[i].x, z = d[i].z, y = d[i].y; for (const p of path) { L += Math.hypot(p.x - x, p.y - y, p.z - z); x = p.x; y = p.y; z = p.z; }
        lo = Math.min(lo, L); hi = Math.max(hi, L);
      }
      dist.push(`${lo.toFixed(0)}-${hi.toFixed(0)} m`);
    });
    // Random walks with jumps, crouching and climbing from every spawn.
    const r = new Rng(11); let worst = null, escapes = 0, low = Infinity, high = -Infinity, stuck = 0;
    for (const [name, s] of all) {
      const b = { x: s.x, y: s.y, z: s.z, vx: 0, vy: 0, vz: 0, radius: RAD, height: STAND, step: 0.42, grounded: true, groundMat: '' };
      let vx = 0, vz = 0, ax = b.x, az = b.z, far = 0;
      for (let i = 0; i < steps; i++) {
        if (i % 45 === 0) { const a = r.range(0, 6.283), v = r.range(1.5, 6.5); vx = Math.cos(a) * v; vz = Math.sin(a) * v; }
        if (b.grounded && r.next() < 0.02) b.vy = 3.45;
        if (b.grounded && r.next() < 0.03) {                     // climbing, as Actor does it
          const l = Math.hypot(vx, vz) || 1, hit = {};
          if (world.raycast(b.x, b.y + 0.5, b.z, vx / l, 0, vz / l, 0.85, hit, 'walk')) {
            const x = b.x + (vx / l) * (hit.t + 0.34), z = b.z + (vz / l) * (hit.t + 0.34), top = world.floorBelow(x, b.y + 1.38, z, 1), up = top - b.y;
            if (up > 0.42 && up < 1.3 && world.canStand(x, top + 0.02, z, RAD * 0.95, 1.15) && world.canStand(b.x, b.y + up + 0.05, b.z, RAD * 0.9, 1.15)) { b.x = x; b.y = top; b.z = z; b.vy = 0; b.height = 1.15; }
          }
        }
        if (b.height < STAND && world.canStand(b.x, b.y + 0.02, b.z, RAD * 0.95, STAND)) b.height = STAND;
        else if (b.height === STAND && r.next() < 0.002) b.height = 1.15;
        b.vx = vx; b.vz = vz; b.vy -= 12.2 / 60;
        world.moveBody(b, 1 / 60);
        far = Math.max(far, Math.hypot(b.x - ax, b.z - az)); low = Math.min(low, b.y); high = Math.max(high, b.y);
        if (i % 3000 === 2999) { if (far < 0.7) { stuck++; worst = `${name} stuck at ${b.x.toFixed(2)},${b.y.toFixed(2)},${b.z.toFixed(2)}`; } ax = b.x; az = b.z; far = 0; }
        if (b.x < b0.min[0] || b.x > b0.max[0] || b.z < b0.min[2] || b.z > b0.max[2] || b.y < b0.min[1] || b.y > b0.max[1] || !Number.isFinite(b.x + b.y + b.z)) { escapes++; worst = `${name} out at ${b.x.toFixed(1)},${b.y.toFixed(1)},${b.z.toFixed(1)}`; break; }
      }
    }
    if (escapes) fail.push(`${escapes} walks left the bounds`); if (stuck) warn.push(`${stuck} times confined for 50 s`);
    const st = nav.debugStats();
    let tris = 0, meshes = 0; m.group.traverse((o) => { if (o.isMesh) { meshes++; tris += o.geometry.index.count / 3; } });
    if (meshes > 25) fail.push(`${meshes} meshes`); if (tris > 100000) fail.push(`${tris} triangles`); else if (tris > 90000) warn.push(`${tris} triangles (budget in view: 90000, see M.cost)`);
    m.group.traverse((o) => o.geometry && o.geometry.dispose());
    return { id, ok: !fail.length, fail, warn, worst, meshes, tris, boxes: world.count, times: t, nav: { nodes: st.nodes, comps: st.components, main: st.mainSize, crouch: st.crouchNodes, ms: +st.buildMs.toFixed(0) }, duelPaths: dist, y: [+low.toFixed(2), +high.toFixed(2)], spawns: all.length, pois: m.pois.length, errors: errors.slice(0, 3) };
  },
  checkAll(steps) { const r = MAPS.map((m) => M.check(m.id, steps)); if (M.map) M.load(M.map.id); return r; },
  /** Share of rays (percent) between candidate spots [[x,y,z],...]: 0 = never see each other. */
  sees(list) {
    const o = [-0.4, 0, 0.4], r = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      let n = 0, s = 0; const p = list[i], q = list[j];
      for (const a of o) for (const b of o) for (const c of o) for (const d of o) for (const h of [0.9, 1.62]) { n++; if (world.losClear(p[0] + a, p[1] + 1.62, p[2] + b, q[0] + c, q[1] + h, q[2] + d)) s++; }
      if (s) r.push(`${i}-${j}: ${Math.round((s / n) * 100)}%`);
    }
    return r.join(', ') || 'hidden';
  },
  /**
   * Finds sets of four mutually hidden places: random standing points with room around them, far apart by foot
   * and with even distances. Prints the best few, to pick spawns from.
   */
  hunt(seed = 1, tries = 400, minPath = 9, ideal = 40) {
    const r = new Rng(seed), P = [], res = [], path = [], ok = (p) => world.canStand(p.x, p.y + 0.43, p.z, 0.55, 1.3);
    for (let i = 0; i < 4000 && P.length < 90; i++) { const p = M.nav.randomPoint(r, {}); if (!p.crouch && ok(p)) P.push([+p.x.toFixed(1), +p.y.toFixed(2), +p.z.toFixed(1)]); }
    const n = P.length, vis = new Uint8Array(n * n), len = new Float32Array(n * n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      vis[i * n + j] = vis[j * n + i] = M.sees([P[i], P[j]]) === 'hidden' ? 0 : 1;
      if (vis[i * n + j]) continue;
      let L = 0, a = P[i]; if (M.nav.findPath(...P[i], ...P[j], path)) for (const q of path) { L += Math.hypot(q.x - a[0], q.y - a[1], q.z - a[2]); a = [q.x, q.y, q.z]; }
      len[i * n + j] = len[j * n + i] = L;
    }
    for (let t = 0; t < tries; t++) {
      const s = [r.int(0, n - 1)];
      for (let k = 0; k < n * 2 && s.length < 4; k++) { const c = r.int(0, n - 1); if (!s.includes(c) && s.every((q) => !vis[q * n + c] && len[q * n + c] > minPath)) s.push(c); }
      if (s.length < 4) continue;
      const near = s.map((a) => Math.min(...s.filter((b) => b !== a).map((b) => len[a * n + b])));
      res.push({ even: +(Math.max(...near) / Math.min(...near)).toFixed(2), near: +Math.min(...near).toFixed(1), s: s.map((k) => P[k].join(',')).join(' | ') });
    }
    return res.sort((a, b) => a.even - b.even + (Math.abs(a.near - ideal) - Math.abs(b.near - ideal)) * 0.06).slice(0, 6);
  },
  /** Isolated walkable areas bigger than n cells: places where a bot or player could be cut off. */
  islands(n = 3) {
    const c = new Map(); const g = M.nav;
    for (let i = 0; i < g.count; i++) { const k = g.comp[i]; if (k === g.main) continue; const e = c.get(k) || { n: 0, x: g.px[i], y: g.py[i], z: g.pz[i] }; e.n++; c.set(k, e); }
    return [...c.values()].filter((e) => e.n >= n).sort((a, b) => b.n - a.n).slice(0, 25).map((e) => `${e.n}@${e.x.toFixed(1)},${e.y.toFixed(1)},${e.z.toFixed(1)}`);
  },
  bench(n = 60) { const g = R.ctx, p = new Uint8Array(4), a = performance.now(); for (let i = 0; i < n; i++) { M.draw(1); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, p); } return { ms: +((performance.now() - a) / n).toFixed(2), calls: R.stats.calls, tris: R.stats.tris }; },
};

// ---------------------------------------------------------------------------------- deeper analyses

/** Notes every prop while a map is being built: its drawn extent and its colliders. */
const seen = { props: [], stack: [], owner: [] };
{
  const P = MapBuilder.prototype, put = P.put, fan = P._fan, fin = P.finish;
  P.put = function (name, x, z, deg, o = {}) {
    if (!this._watched) { this._watched = true; seen.props.length = 0; seen.owner.length = 0; }
    const top = !seen.stack.length, rec = top ? { name, lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9], deco: !!o.deco || this.deco, first: world.count, on: o.y || 0 } : null;
    seen.stack.push(rec || seen.stack[seen.stack.length - 1]);
    try { return put.call(this, name, x, z, deg, o); } finally { seen.stack.pop(); if (top) { rec.last = world.count; seen.props.push(rec); } }
  };
  P._fan = function (pts, n, c, id) {
    const r = seen.stack[seen.stack.length - 1], T = this.T;
    if (r) for (const p of pts) { const q = [T.x + p[0] * T.c + p[2] * T.s, T.y + p[1], T.z - p[0] * T.s + p[2] * T.c]; for (let k = 0; k < 3; k++) { r.lo[k] = Math.min(r.lo[k], q[k]); r.hi[k] = Math.max(r.hi[k], q[k]); } }
    return fan.call(this, pts, n, c, id);
  };
  P.finish = function (...a) { this._watched = false; return fin.apply(this, a); };
}
/** Notes what was hung on or drawn onto walls, to see afterwards whether there is a wall behind it. */
const hung = [];
{
  const note = (name, b, F, u0, v0, u1, v1) => { if (!b.deco && !seen.stack.length) hung.push({ name, m: b.mapNo, o: [...F.o], u: F.u, v: F.v, n: F.n, r: [u0, v0, u1, v1], T: { ...b.T } }); };
  for (const [k, box] of Object.entries({ poster: (a) => [a[0], a[1], a[0] + a[2], a[1] + a[3]], sign: (a) => [a[0], a[1], a[0] + a[2], a[1] + a[3]], frame: (a) => [a[0], a[1], a[0] + a[2], a[1] + a[3]], doodle: (a) => [a[0] + 0.1 * a[2], a[1] + 0.1, a[0] + a[2] * 0.5, a[1] + a[2] * 0.7], board: (a) => [a[0], a[1], a[0] + (a[2] || 1.2), a[1] + (a[3] || 0.8)], meters: (a) => [a[0], a[1], a[0] + 1.3, a[1] + 0.4] })) { const f = DRAW[k]; DRAW[k] = function (b, F, ...a) { note(k, b, F, ...box(a)); return f.call(this, b, F, ...a); }; }
  const sc = MapBuilder.prototype.scar; MapBuilder.prototype.scar = function (F, u, v, ru, rv, ...a) { note('scar', this, F, u - ru, v - rv, u + ru, v + rv); return sc.call(this, F, u, v, ru, rv, ...a); };
}
/** Wall drawings with nothing behind one of their corners. */
M.hanging = (id) => {
  hung.length = 0; M.load(id); const bad = [], h = {};
  for (const q of hung) {
    const miss = [[0, 1], [2, 1], [2, 3], [0, 3]].filter(([a, c]) => { const p = [0, 1, 2].map((k) => q.o[k] + q.u[k] * q.r[a] + q.v[k] * q.r[c] + q.n[k] * 0.02), T = q.T, x = T.x + p[0] * T.c + p[2] * T.s, z = T.z - p[0] * T.s + p[2] * T.c, y = T.y + p[1], n = [q.n[0] * T.c + q.n[2] * T.s, q.n[1], -q.n[0] * T.s + q.n[2] * T.c]; return !world.raycast(x, y, z, -n[0], -n[1], -n[2], 0.1, h, 'bullets'); }).length;
    if (miss) bad.push(`${q.name} ${miss} corner(s) at ${at3(q.o[0] + q.u[0] * q.r[0], q.o[1] + q.r[1], q.o[2] + q.u[2] * q.r[0])}`);
  }
  return { drawn: hung.length, bad };
};
const f2 = (v) => +v.toFixed(2), at3 = (x, y, z) => `${f2(x)},${f2(y)},${f2(z)}`;

/**
 * Explores the loaded (or just built) map with the rules of Actor: walk, crouch-walk, jump with a run-up, drop,
 * climb. Every state keeps its exits, so afterwards we know where one can get to and from where one cannot return.
 */
M.reach = (spawns = M.map.spawns, bounds = M.map.bounds) => {
  const t0 = performance.now(), CELL = 0.42, keys = new Map(), N = [], out = [], b = { radius: RAD, step: 0.42 }, hit = {};
  const add = (x, y, z) => { const k = `${Math.round(x / CELL)},${Math.round(z / CELL)},${Math.round(y / 0.35)}`; let i = keys.get(k); if (i === undefined) { i = N.length; keys.set(k, i); N.push([x, y, z]); out.push([]); } return i; };
  const roots = []; for (const k of ['a', 'b', 'ffa']) for (const s of spawns[k]) roots.push(add(s.x, s.y, s.z)); for (const d of spawns.duel) for (const s of d) roots.push(add(s.x, s.y, s.z));
  const start = (p, h) => { b.x = p[0]; b.y = p[1]; b.z = p[2]; b.vx = b.vy = b.vz = 0; b.height = h; b.grounded = true; b.groundMat = ''; };
  let escaped = null, runs = 0;
  const run = (vx, vz, vy, move) => {          // -> index of the place where the body comes to rest
    b.vy = vy; if (vy > 0) b.grounded = false; runs++;
    for (let s = 0; s < 240; s++) {
      const go = s < move; b.vx = go ? vx : 0; b.vz = go ? vz : 0; b.vy -= 12.2 / 60; world.moveBody(b, 1 / 60);
      if (b.x < bounds.min[0] || b.x > bounds.max[0] || b.z < bounds.min[2] || b.z > bounds.max[2] || b.y < bounds.min[1] - 0.5) { escaped = escaped || at3(b.x, b.y, b.z); return -1; }
      if (s >= Math.min(move, 6) && b.grounded && (vy > 0 || s >= move)) return add(b.x, b.y, b.z);
    }
    return add(b.x, b.y, b.z);
  };
  const link = (i, j) => { if (j >= 0 && j !== i && !out[i].includes(j)) out[i].push(j); };
  for (let i = 0; i < N.length && i < 60000; i++) {
    const p = N[i], up = world.canStand(p[0], p[1] + 0.02, p[2], RAD * 0.95, STAND);
    for (let a = 0; a < 8; a++) {
      const dx = Math.cos(a * 0.7854), dz = Math.sin(a * 0.7854);
      start(p, up ? STAND : 1.15); link(i, run(dx * 3.5, dz * 3.5, 0, 9));
      if (up) { start(p, 1.15); link(i, run(dx * 1.5, dz * 1.5, 0, 19)); start(p, STAND); link(i, run(dx * 5.7, dz * 5.7, 3.45, 90)); start(p, STAND); link(i, run(dx * 2.4, dz * 2.4, 3.45, 90)); }
      if (world.raycast(p[0], p[1] + 0.5, p[2], dx, 0, dz, 0.85, hit, 'walk')) {
        const x = p[0] + dx * (hit.t + 0.34), z = p[2] + dz * (hit.t + 0.34), top = world.floorBelow(x, p[1] + 1.38, z, 1), rise = top - p[1];
        if (rise > 0.42 && rise < 1.3 && world.canStand(x, top + 0.02, z, RAD * 0.95, 1.15) && world.canStand(p[0], p[1] + rise + 0.05, p[2], RAD * 0.9, 1.15)) link(i, add(x, top, z));
      }
    }
  }
  // Backwards from the first spawn: everything that is not found has no way home.
  const into = N.map(() => []); out.forEach((l, i) => l.forEach((j) => into[j].push(i)));
  const home = new Uint8Array(N.length), q = [roots[0]]; home[roots[0]] = 1; while (q.length) for (const j of into[q.pop()]) if (!home[j]) { home[j] = 1; q.push(j); }
  const traps = []; for (let i = 0; i < N.length; i++) if (!home[i] && !traps.some((t) => Math.hypot(t[0] - N[i][0], t[1] - N[i][1], t[2] - N[i][2]) < 1)) traps.push(N[i]);
  M.places = N;
  return { places: N.length, runs, traps: traps.map((t) => at3(...t)), escaped, highest: f2(Math.max(...N.map((p) => p[1]))), ms: Math.round(performance.now() - t0) };
};
/** Reachable places above a height, thinned out: what can people climb onto? */
M.perches = (y0, gap = 1.6) => { const r = []; for (const p of M.places) if (p[1] > y0 && !r.some((q) => Math.abs(q[1] - p[1]) < 0.3 && Math.hypot(q[0] - p[0], q[2] - p[2]) < gap)) r.push(p); return r.map((p) => at3(...p)); };

/** Faces with the same direction in the same plane that overlap although they differ in colour or outline. */
M.coplanar = (minGap = 0.0012, limit = 40) => {
  const buckets = new Map(), T = [], res = new Map();
  M.map.group.traverse((o) => {
    if (o.name !== 'chunk') return; const g = o.geometry, p = g.attributes.position.array, n = g.attributes.normal, c = g.attributes.color, a = g.attributes.aId.array, x = g.index.array;
    for (let i = 0; i < x.length; i += 3) {
      const A = x[i], N = [n.getX(A), n.getY(A), n.getZ(A)], k = N.findIndex((v) => Math.abs(v) > 0.999); if (k < 0) continue;
      const u = (k + 1) % 3, v = (k + 2) % 3, P = [A, x[i + 1], x[i + 2]].map((q) => [p[q * 3 + u], p[q * 3 + v]]), d = p[A * 3 + k];
      if (Math.abs(p[x[i + 1] * 3 + k] - d) > 1e-3 || Math.abs(p[x[i + 2] * 3 + k] - d) > 1e-3) continue;
      T.push({ k, s: Math.sign(N[k]), d, P, id: a[A], c: c.getX(A) * 7 + c.getY(A) * 5 + c.getZ(A) * 3 });
    }
  });
  const inside = (P, x, y, e) => { let s = 0; for (let i = 0; i < 3; i++) { const A = P[i], B = P[(i + 1) % 3], L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, w = ((B[0] - A[0]) * (y - A[1]) - (B[1] - A[1]) * (x - A[0])) / L; if (Math.abs(w) < e) return false; if (s === 0) s = Math.sign(w); else if (s !== Math.sign(w)) return false; } return true; };
  T.forEach((t, i) => { const lo = [Math.min(...t.P.map((p) => p[0])), Math.min(...t.P.map((p) => p[1]))], hi = [Math.max(...t.P.map((p) => p[0])), Math.max(...t.P.map((p) => p[1]))]; for (const e of [0, 1]) { const D = Math.floor(t.d / 0.01) + e; for (let a = Math.floor(lo[0]); a <= hi[0]; a++) for (let c = Math.floor(lo[1]); c <= hi[1]; c++) { const key = `${t.k}${t.s}|${D}|${a}|${c}`; let l = buckets.get(key); if (!l) buckets.set(key, (l = [])); l.push(i); } } });
  for (const l of buckets.values()) for (const i of l) { const t = T[i], m = [(t.P[0][0] + t.P[1][0] + t.P[2][0]) / 3, (t.P[0][1] + t.P[1][1] + t.P[2][1]) / 3]; for (const j of l) { const q = T[j]; if (i === j || Math.abs(q.d - t.d) > minGap || (q.id === t.id && Math.abs(q.c - t.c) < 0.02) || !inside(q.P, m[0], m[1], 0.004)) continue; const w = [0, 0, 0]; w[t.k] = t.d; w[(t.k + 1) % 3] = m[0]; w[(t.k + 2) % 3] = m[1]; res.set(w.map((v) => Math.round(v * 2) / 2).join(), 'xyz'[t.k] + (t.s > 0 ? '+ ' : '- ') + at3(...w)); } }
  return { n: res.size, list: [...res.values()].slice(0, limit) };
};

/** Props that hang in the air, sink into a wall or stand inside each other. */
M.props = (tol = 0.035) => {
  const P = seen.props, B = world.box, r = { floating: [], inWall: [], clash: [] }, size = (p) => `${p.name}@${at3((p.lo[0] + p.hi[0]) / 2, p.lo[1], (p.lo[2] + p.hi[2]) / 2)}`;
  const owner = new Int32Array(world.count).fill(-1); P.forEach((p, i) => { for (let k = p.first; k < p.last; k++) owner[k] = i; });
  P.forEach((p, i) => {
    if (p.hi[0] < p.lo[0]) return;
    let best = Infinity; for (let k = 0; k < world.count; k++) { if (k >= p.first && k < p.last) continue; const o = k * 6; if (B[o] > p.hi[0] || B[o + 3] < p.lo[0] || B[o + 2] > p.hi[2] || B[o + 5] < p.lo[2]) continue; best = Math.min(best, Math.abs(p.lo[1] - B[o + 4])); }
    if (best > tol && !['toolwall', 'shelf', 'desklamp'].includes(p.name)) r.floating.push(size(p) + ` gap ${f2(best)}`);
    for (let k = 0; k < world.count; k++) {
      if (k >= p.first && k < p.last) continue; const o = k * 6, own = owner[k]; if (own >= 0 && own < i) continue;
      const d = [0, 1, 2].map((a) => Math.min(p.hi[a], B[o + 3 + a]) - Math.max(p.lo[a], B[o + a])), m = Math.min(...d);
      if (m > tol + 0.03 && world.flags[k] !== 1) (own >= 0 ? r.clash : r.inWall).push(size(p) + (own >= 0 ? ' x ' + size(P[own]) : ` box ${at3(B[o], B[o + 1], B[o + 2])}..${at3(B[o + 3], B[o + 4], B[o + 5])}`) + ` by ${f2(m)}`);
    }
  });
  for (const k in r) r[k] = [...new Set(r[k])];
  return r;
};

/** Share of the map (standing points) each place sees; a dominating spot sticks out. */
M.sight = (n = 260, top = 10) => {
  const r = new Rng(5), P = []; for (let i = 0; i < n; i++) { const p = M.nav.randomPoint(r, {}); P.push([p.x, p.y, p.z, 0, 0]); }
  let long = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j && world.losClear(P[i][0], P[i][1] + EYE, P[i][2], P[j][0], P[j][1] + 1.2, P[j][2])) { P[i][3]++; const d = Math.hypot(P[i][0] - P[j][0], P[i][2] - P[j][2]); if (d > long) long = d; P[i][4] = Math.max(P[i][4], d); }
  P.sort((a, b) => b[3] - a[3]); const pc = (v) => Math.round((v / n) * 100);
  return { mean: pc(P.reduce((s, p) => s + p[3], 0) / n), median: pc(P[n >> 1][3]), longest: f2(long), top: P.slice(0, top).map((p) => `${pc(p[3])}% ${at3(p[0], p[1], p[2])} far ${f2(p[4])}`) };
};
/** Most triangles and draw calls the camera ever has in front of it, from a sample of standing points. */
M.cost = (n = 60) => { const r = new Rng(3); let t = 0, c = 0, w = ''; for (let i = 0; i < n; i++) { const p = M.nav.randomPoint(r, {}); M.eye(p.x, p.y + EYE, p.z, r.range(0, 6.28), 0); M.draw(1); if (R.stats.tris > t) { t = R.stats.tris; w = at3(p.x, p.y, p.z); } c = Math.max(c, R.stats.calls); } return { tris: t, calls: c, at: w }; };
M.deep = (id) => { M.load(id); const q = M.reach(); return { id, reach: q, coplanar: M.coplanar(), props: M.props(), sight: M.sight(), cost: M.cost() }; };

/**
 * Pictures without a hand on the console, e.g. for a headless browser:
 *   maps.html#szpital|cols|x,y,z,tx,ty,tz|x,y,z,tx,ty,tz,t|top,cutY   t = with the torch on; the page title becomes "done"
 */
M.torch = (on = true) => { const c = R.camera, p = c.position, d = new THREE.Vector3(0, 0, -1).applyEuler(c.rotation), s = new THREE.Vector3(0.12, -0.22, -0.3).applyEuler(c.rotation).add(p); if (R.setFlashlight) R.setFlashlight(on, s, d); return M; };
M.pictures = (hash) => {
  const [id, cols, ...views] = decodeURIComponent(hash).split('|'), r = M.load(id);
  fx.indoor = 1; const list = views.map((v) => { const n = v.split(','); return [v, () => { if (n[0] === 'top') { M.torch(false); M.top(+n[1]); } else { M.look(...n.slice(0, 6).map(Number)); M.torch(n[6] === 't'); } for (let i = 0; i < 4; i++) { fx.time += 0.4; R.render(0.4, fx); } }]; });
  const s = M.sheet(list, +cols || 2); document.title = 'done'; return { r, s };
};
M.ready = true;
if (location.hash.length > 1) { try { const r = M.pictures(location.hash.slice(1)); cx.fillStyle = '#c00'; cx.fillText(JSON.stringify([r.r.stats, r.s.calls, R.stats.tris, r.s.errors]).slice(0, 220), 6, 28); } catch (err) { document.title = 'error'; document.body.append(String(err.stack)); } }
