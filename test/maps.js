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
import { loadProps, propMesh } from '../js/world/props3d.js';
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
  build(id) { world.clear(); let m; const t = { build: ms(() => { m = buildMap(id, world, materials); }), world: ms(() => world.build()) }; world.ghosts(true); return { m, t }; },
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
            if (up > 0.42 && up < 1.3 && world.canStand(x, top + 0.02, z, RAD * 0.95, 1.15) && world.canStand(b.x, b.y + up + 0.05, b.z, RAD * 0.9, 1.15) && world.canStand((b.x + x) / 2, top + 0.04, (b.z + z) / 2, RAD * 0.8, 1.15)) { b.x = x; b.y = top; b.z = z; b.vy = 0; b.height = 1.15; }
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
    let tris = 0, meshes = 0; m.group.traverse((o) => { if (o.isMesh && o.name !== 'doors') { meshes++; tris += o.geometry.index.count / 3; } });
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
        if (rise > 0.42 && rise < 1.3 && world.canStand(x, top + 0.02, z, RAD * 0.95, 1.15) && world.canStand(p[0], p[1] + rise + 0.05, p[2], RAD * 0.9, 1.15) && world.canStand((p[0] + x) / 2, top + 0.04, (p[2] + z) / 2, RAD * 0.8, 1.15)) link(i, add(x, top, z));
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

// ---------------------------------------------------------------------------- holes and colliders
//
//   M.holes(id)    rays from every place one can stand: the inside of a wall seen (a hole), a way out of the world,
//                  things seen that stop no bullet, colliders nobody can see
//   M.solidity()   every drawn object of some size and how much of its surface stops bullets and bodies
//   M.lens()       the real Player camera pressed into every wall and corner: does the near plane cut anything?
//   M.solidAll()   all of it on all maps, short

/** Whoever draws or adds a collider is noted: outermost builder call = one object. */
const made = { objs: [], cur: null, raw: null, box: [] };
{
  const P = MapBuilder.prototype, add = World.prototype.addBox, skip = new Set(['constructor', 'at', 'fine', 'far', 'face', 'nid', 'kin', 'tint', 'claim', 'finish', 'keep', 'env', 'indoor', 'spawns', 'duel', 'pois', 'shaft', 'lamp']);
  /** Line of the map file that asked for it. */
  const where = () => { const l = new Error().stack.split('\n').filter((s) => /\/world\/map/.test(s)), q = l.find((s) => !/mapbuilder|DrabBuilder/.test(s)) || l[0] || '', m = /([\w-]+\.js)(?:\?[^:]*)?:(\d+):(\d+)/.exec(q); return m ? `${m[1]}:${m[2]}:${m[3]}` : ''; };
  const fresh = () => { made.objs = []; made.box = []; made.cur = null; };
  for (const k of Object.getOwnPropertyNames(P)) {
    if (k[0] === '_' || skip.has(k)) continue; const f = P[k];
    P[k] = function (...a) {
      if (made.cur) return f.apply(this, a);
      const o = made.cur = { name: k === 'put' || k === 'model' ? a[0] : k, far: this.distant, i: made.objs.length, by: where() }; made.objs.push(o);
      try { return f.apply(this, a); } finally { made.cur = null; }
    };
  }
  const ch = P._chunk, fan = P._fan, mesh = P._mesh, fin = P.finish; let last = null;
  P._chunk = function (x, z) { return (last = ch.call(this, x, z)); };
  const note = (f) => function (...a) { last = null; const r = f.apply(this, a); if (last) { const o = last.own || (last.own = []); const w = made.cur || { name: 'drawing', by: where() }; while (o.length < last.idx.length / 3) o.push(w); } return r; };
  P._fan = note(fan); P._mesh = note(mesh);
  P.finish = function (...a) { this._closeEnds(); made.raw = [...this.chunks.entries()].map(([k, c]) => ({ key: k, pos: Float32Array.from(c.pos), nor: Float32Array.from(c.nor), idx: Uint32Array.from(c.idx), own: c.own || [] })); return fin.apply(this, a); };
  World.prototype.addBox = function (...a) { if (!this.count) fresh(); const i = add.apply(this, a); made.box[i] = made.cur; return i; };
}

/** Bounding volume tree over all drawn triangles except the far scenery. Rays meet both sides; s < 0: the back of a face. */
class Tris {
  constructor(raw) {
    let n = 0; for (const c of raw) if (c.key !== 'far') n += c.idx.length / 3;
    const V = this.V = new Float32Array(n * 9), N = this.N = new Float32Array(n * 3), own = this.own = new Array(n); let t = 0;
    for (const c of raw) if (c.key !== 'far') for (let i = 0; i < c.idx.length; i += 3, t++) {
      for (let e = 0; e < 3; e++) for (let k = 0; k < 3; k++) V[t * 9 + e * 3 + k] = c.pos[c.idx[i + e] * 3 + k];
      const o = t * 9, ax = V[o + 3] - V[o], ay = V[o + 4] - V[o + 1], az = V[o + 5] - V[o + 2], bx = V[o + 6] - V[o], by = V[o + 7] - V[o + 1], bz = V[o + 8] - V[o + 2];
      N[t * 3] = ay * bz - az * by; N[t * 3 + 1] = az * bx - ax * bz; N[t * 3 + 2] = ax * by - ay * bx; own[t] = c.own[i / 3];
    }
    this.n = n; const id = this.id = new Uint32Array(n), C = new Float32Array(n * 3); for (let i = 0; i < n; i++) { id[i] = i; for (let k = 0; k < 3; k++) C[i * 3 + k] = (V[i * 9 + k] + V[i * 9 + 3 + k] + V[i * 9 + 6 + k]) / 3; }
    const box = [], kid = []; this.box = box; this.kid = kid;
    const make = (a, b) => {
      const at = kid.length / 2; kid.push(0, 0); const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], cl = [1e9, 1e9, 1e9], ch = [-1e9, -1e9, -1e9];
      for (let i = a; i < b; i++) for (let k = 0; k < 3; k++) { const q = id[i]; for (let e = 0; e < 3; e++) { const v = V[q * 9 + e * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } const v = C[q * 3 + k]; if (v < cl[k]) cl[k] = v; if (v > ch[k]) ch[k] = v; }
      box.push(...lo, ...hi);
      if (b - a <= 6) { kid[at * 2] = -(a + 1); kid[at * 2 + 1] = b - a; return at; }
      let k = 0; for (let e = 1; e < 3; e++) if (ch[e] - cl[e] > ch[k] - cl[k]) k = e;
      const s = id.subarray(a, b).slice().sort((p, q) => C[p * 3 + k] - C[q * 3 + k]); id.set(s, a); const m = (a + b) >> 1;
      const l = make(a, m), r = make(m, b); kid[at * 2] = l; kid[at * 2 + 1] = r; return at;
    };
    make(0, n); this.box = Float32Array.from(box); this.kid = Int32Array.from(kid); this.st = new Int32Array(96);
  }
  /** -> { t, s, tri } of the nearest triangle, or null. */
  ray(ox, oy, oz, dx, dy, dz, max, out = {}) {
    const { V, N, box: B, kid: K, id, st } = this, ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12); let sp = 0, best = max, hit = -1; st[sp++] = 0;
    while (sp) {
      const q = st[--sp], b = q * 6; let a0 = (B[b] - ox) * ix, a1 = (B[b + 3] - ox) * ix; if (a0 > a1) { const s = a0; a0 = a1; a1 = s; } let c0 = (B[b + 1] - oy) * iy, c1 = (B[b + 4] - oy) * iy; if (c0 > c1) { const s = c0; c0 = c1; c1 = s; } let e0 = (B[b + 2] - oz) * iz, e1 = (B[b + 5] - oz) * iz; if (e0 > e1) { const s = e0; e0 = e1; e1 = s; }
      const lo = Math.max(a0, c0, e0, 0), hi = Math.min(a1, c1, e1, best); if (lo > hi + 1e-6) continue;
      const k = K[q * 2]; if (k >= 0) { st[sp++] = k; st[sp++] = K[q * 2 + 1]; continue; }
      for (let i = -k - 1, e = i + K[q * 2 + 1]; i < e; i++) {
        const T = id[i], o = T * 9, ux = V[o + 3] - V[o], uy = V[o + 4] - V[o + 1], uz = V[o + 5] - V[o + 2], vx = V[o + 6] - V[o], vy = V[o + 7] - V[o + 1], vz = V[o + 8] - V[o + 2];
        const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz; if (Math.abs(det) < 1e-12) continue;
        const f = 1 / det, tx = ox - V[o], ty = oy - V[o + 1], tz = oz - V[o + 2], u = (tx * px + ty * py + tz * pz) * f; if (u < -1e-5 || u > 1.00001) continue;
        const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux, v = (dx * qx + dy * qy + dz * qz) * f; if (v < -1e-5 || u + v > 1.00001) continue;
        const t = (vx * qx + vy * qy + vz * qz) * f; if (t > 1e-4 && (t < best - 2e-4 || (t < best + 2e-4 && hit >= 0 && dx * N[T * 3] + dy * N[T * 3 + 1] + dz * N[T * 3 + 2] < 0))) { best = Math.min(best, t); hit = T; }
      }
    }
    if (hit < 0) return null; out.t = best; out.tri = hit; out.s = dx * N[hit * 3] + dy * N[hit * 3 + 1] + dz * N[hit * 3 + 2] > 0 ? -1 : 1; return out;
  }
}
const nm = (o) => (o ? o.name : 'drawing');
/** Groups findings that lie close together, the most frequent first. */
const heap = (list, r = 0.7) => { const g = []; for (const q of list) { const e = g.find((p) => p.what === q.what && Math.hypot(p.p[0] - q.p[0], p.p[1] - q.p[1], p.p[2] - q.p[2]) < r); if (e) e.n++; else g.push({ ...q, n: 1 }); } return g.sort((a, b) => b.n - a.n); };
const show = (g, n) => g.slice(0, n).map((q) => `${q.n}x ${q.what} @${at3(...q.p)} from ${at3(...q.eye)} ${q.by || ''}${q.face ? ' face ' + q.face : ''}`);
M.made = made;
M.holes = (id, o = {}) => {
  if (id) { const { m } = M.build(id); M.map = M.gl && !o.keep ? M.map : m; M.data = m; M.nav = new NavGrid(world, m.bounds); M.nav.build(); } else M.data = M.map;
  const T = M.tris = new Tris(made.raw), r = new Rng(o.seed || 7), g = M.nav, b = M.data.bounds, hit = {}, w = {}, back = [], leak = [], ghost = [], blind = [], n = o.rays || 500000, near = {};
  const P = []; for (let i = 0; i < g.count; i++) if (g.comp[i] === g.main) P.push(i);
  let back0 = 0;
  for (let i = 0; i < n; i++) {
    const p = P[(i * 7919) % P.length], hgt = [1.62, 1.03, 1.45, 0.5][i & 3], ex = g.px[p] + r.range(-0.2, 0.2), ey = g.py[p] + hgt, ez = g.pz[p] + r.range(-0.2, 0.2);
    if (!world.canStand(ex, g.py[p] + 0.3, ez, 0.12, hgt)) continue;
    const a = r.range(0, 6.2832), e = r.range(-1, 1), pt = e * Math.abs(e) * 1.4, c = Math.cos(pt), dx = Math.sin(a) * c, dy = Math.sin(pt), dz = Math.cos(a) * c, eye = [ex, ey, ez];
    const v = T.ray(ex, ey, ez, dx, dy, dz, 90, hit), q = (t) => [ex + dx * t, ey + dy * t, ez + dz * t];
    const k = world.raycast(ex, ey, ez, dx, dy, dz, 90, w, 'bullets') ? w.t : 90;
    if (!v) { if (k < 90 && w.mat !== 'glass') { const z = q(k); if (z[0] > b.min[0] && z[0] < b.max[0] && z[2] > b.min[2] && z[2] < b.max[2]) leak.push({ what: 'nothing drawn, collider ' + nm(made.box[w.box]), p: z, eye }); } else if (dy < -0.02) leak.push({ what: 'out of the world', p: q(5), eye }); continue; }
    if (v.s < 0) {
      // Backs are not drawn: what does one see instead? Something just behind (two sheets of a window frame) is no hole.
      const t0 = v.t, tri = v.tri; let t = t0, see = null; for (let j = 0; j < 12 && t - t0 < (o.thin || 0.06); j++) { const z = q(t + 1e-3); see = T.ray(z[0], z[1], z[2], dx, dy, dz, 90, hit); if (!see) break; t += see.t + 1e-3; if (see.s > 0) break; }
      if (see && see.s > 0 && t - t0 < (o.thin || 0.06)) continue;
      // A sheet that lies on its wall shows its back only in the few millimetres between the two.
      const z = q(t0); let on = false; if (k > t0 - 0.03) for (let j = 0; j < world.count && !on; j++) { const b6 = j * 6, W = world.box; on = world.flags[j] === 7 && z[0] > W[b6] - 0.025 && z[0] < W[b6 + 3] + 0.025 && z[1] > W[b6 + 1] - 0.025 && z[1] < W[b6 + 4] + 0.025 && z[2] > W[b6 + 2] - 0.025 && z[2] < W[b6 + 5] + 0.025; }
      if (on) continue;
      back0++; const far = see ? t - t0 : 99, V = T.V, a9 = tri * 9; back.push({ what: 'back of ' + nm(T.own[tri]), by: T.own[tri].by, p: z, eye, far, face: [0, 3, 6].map((e) => at3(V[a9 + e], V[a9 + e + 1], V[a9 + e + 2])).join(' ') }); continue;
    }
    if (k > v.t + 0.12) { const z = q(v.t), own = T.own[v.tri]; if (o.skip && o.skip.includes(own.name)) continue; if (z[0] > b.min[0] - 0.5 && z[0] < b.max[0] + 0.5 && z[2] > b.min[2] - 0.5 && z[2] < b.max[2] + 0.5) ghost.push({ what: nm(own), by: own.by, p: z, eye }); } else if (k < v.t - 0.12 && w.mat !== 'glass') blind.push({ what: nm(made.box[w.box]), by: made.box[w.box] && made.box[w.box].by, p: q(k), eye });
  }
  const B = heap(back), L = heap(leak), H = heap(ghost, 1.2), D = heap(blind, 1.2), S = o.show || 14;
  return { id: M.data.id, places: P.length, rays: n, tris: T.n, holes: { rays: back0, spots: B.length, list: show(B, S) }, leaks: { rays: leak.length, spots: L.length, list: show(L, S) }, ghosts: { rays: ghost.length, spots: H.length, list: show(H, S) }, invisible: { rays: blind.length, spots: D.length, list: show(D, S) } };
};

/** Needs M.holes() before it. One line per kind of object whose surface is not solid enough. */
M.solidity = (o = {}) => {
  const T = M.tris, r = new Rng(3), W = world, B = W.box, cell = new Map(), key = (x, z) => Math.floor(x) * 4096 + Math.floor(z);
  for (let i = 0; i < W.count; i++) for (let x = Math.floor(B[i * 6] - 0.1); x <= Math.floor(B[i * 6 + 3] + 0.1); x++) for (let z = Math.floor(B[i * 6 + 2] - 0.1); z <= Math.floor(B[i * 6 + 5] + 0.1); z++) { const k = x * 4096 + z, l = cell.get(k); if (l) l.push(i); else cell.set(k, [i]); }
  const inside = (p, f, e) => { for (const i of cell.get(key(p[0], p[2])) || []) if (W.flags[i] & f && p[0] > B[i * 6] - e && p[0] < B[i * 6 + 3] + e && p[1] > B[i * 6 + 1] - e && p[1] < B[i * 6 + 4] + e && p[2] > B[i * 6 + 2] - e && p[2] < B[i * 6 + 5] + e) return true; return false; };
  const by = new Map(); for (let t = 0; t < T.n; t++) { const w = T.own[t]; if (!w || w.name === 'drawing') continue; let e = by.get(w); if (!e) by.set(w, (e = { t: [], lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] })); e.t.push(t); for (let k = 0; k < 9; k++) { const v = T.V[t * 9 + k]; if (v < e.lo[k % 3]) e.lo[k % 3] = v; if (v > e.hi[k % 3]) e.hi[k % 3] = v; } }
  const sum = new Map(), each = []; let n = 0, bad = 0; const loose = new Set(o.loose || ['litter', 'puddle', 'rubble', 'tufts', 'tuft', 'wires', 'slabs', 'rug', 'cloth', 'washing', 'crack', 'bricks', 'scar', 'poster', 'sign', 'doodle', 'leaves']);
  for (const [w, e] of by) {
    const s = [0, 1, 2].map((k) => e.hi[k] - e.lo[k]).sort((a, b) => b - a), foot = W.floorBelow((e.lo[0] + e.hi[0]) / 2, e.lo[1] + 0.3, (e.lo[2] + e.hi[2]) / 2, 9), up = e.lo[1] - foot;
    if (s[0] < 0.25 || s[1] < 0.12 || s[2] < 0.03 || (up > 2 && up < 8) || loose.has(w.name)) continue;
    n++; const area = e.t.map((t) => Math.hypot(T.N[t * 3], T.N[t * 3 + 1], T.N[t * 3 + 2])), all = area.reduce((a, b) => a + b, 0); let bl = 0, wk = 0, sk = 0, m = 0, low = 0;
    for (let i = 0; i < 80; i++) { let q = r.next() * all, j = 0; while (j < area.length - 1 && (q -= area[j]) > 0) j++; let u = r.next(), v = r.next(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const t = e.t[j] * 9, V = T.V, p = [0, 1, 2].map((k) => V[t + k] + (V[t + 3 + k] - V[t + k]) * u + (V[t + 6 + k] - V[t + k]) * v); m++; if (inside(p, 2, 0.05)) bl++; if (p[1] < foot + 1.8) { low++; if (inside(p, 1, 0.06)) wk++; } }
    bl /= m; { const c = [(e.lo[0] + e.hi[0]) / 2, (e.lo[2] + e.hi[2]) / 2], g = M.nav.nearest(c[0], foot, c[1]); if (!g || foot - g.y > 0.3 || up > 1.75) low = 0; } wk = low ? wk / low : 1; const k = w.name, g = sum.get(k) || { n: 0, b: 1, w: 1, bm: 0, wm: 0, size: '', at: '', atw: '' }; g.n++; g.bm += bl; g.wm += wk; if (bl < g.b || !g.size) { g.b = bl; g.size = s.map(f2).join('x'); g.at = at3((e.lo[0] + e.hi[0]) / 2, e.lo[1], (e.lo[2] + e.hi[2]) / 2); } if (wk < g.w) { g.w = wk; g.atw = at3((e.lo[0] + e.hi[0]) / 2, e.lo[1], (e.lo[2] + e.hi[2]) / 2); } sum.set(k, g); if (bl < 0.6 || wk < 0.5) { bad++; each.push(`${k} b${f2(bl)} w${f2(wk)} ${at3(...e.lo)}..${at3(...e.hi)} up ${f2(up)} ${w.by}`); }
  }
  return { objects: n, bad, each: o.each ? each.filter((q) => o.each === true || o.each.test(q)) : undefined, kinds: [...sum].filter(([, g]) => g.b < (o.min || 0.75) || g.w < 0.6).sort((a, b) => a[1].b - b[1].b).map(([k, g]) => `${k} x${g.n} bullets ${f2(g.bm / g.n)} worst ${f2(g.b)} @${g.at} size ${g.size} | bodies ${f2(g.wm / g.n)} worst ${f2(g.w)} ${g.w < 0.6 ? '@' + g.atw : ''}`) };
};

/**
 * The camera of the real Player against every wall of the loaded world: from standing places near something it walks, leans and
 * turns into the corner at full speed, standing and crouched. Counts frames in which a corner of the near plane has
 * something drawn, or a collider, between itself and the eye, and frames with the eye inside a wall.
 * o: { n places, hz, fov, aspect }
 */
M.lens = async (id, o = {}) => {
  if (id || !M.tris) M.holes(id, { rays: 1 });
  const { Player } = await import('../js/game/player.js'), { Actor } = await import('../js/game/actor.js').catch(() => ({})), T = M.tris, r = new Rng(o.seed || 5), g = M.nav, dt = 1 / (o.hz || 60), hit = {}, bad = [];
  const none = () => {}, vm = new Proxy({ camKick: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 }, phase: 0, visible: true }, { get: (t, k) => (k in t ? t[k] : none), set: (t, k, v) => { t[k] = v; return true; } });
  const st = { ...settings, fov: o.fov || settings.fov, shake: 1, freeAim: 1 }, pl = new Player({ settings: st, input: { down: () => false, code: () => false, pressed: () => false, codePressed: () => false, keys: new Set() }, renderer: R, viewmodel: vm, world, audio: vm });
  const a = new Actor(1, 'local', { name: 't', color: 0, team: 0, loadout: JSON.parse(JSON.stringify(settings.loadout || DEFAULTS.loadout)) }, world, new Proxy({}, { get: () => none })); pl.attach(a);
  const P = []; for (let i = 0; i < g.count; i++) if (g.comp[i] === g.main && !world.canStand(g.px[i], g.py[i] + 0.43, g.pz[i], 0.75, 1.2)) P.push(i);
  const cam = new THREE.PerspectiveCamera(60, o.aspect || 16 / 9, 0.05, 100), v = new THREE.Vector3(), n = o.n || 400; let frames = 0, worst = 1;
  for (let i = 0; i < n; i++) {
    const p = P[(i * 7919) % P.length], yaw = (i & 3) * 1.5708 + (i & 4 ? r.range(-0.8, 0.8) : 0), low = (i >> 3) & 1; a.spawn(g.px[p], g.py[p], g.pz[p], yaw); pl.onSpawn(); pl.aimYaw = yaw; a.frozen = false; a.alive = true;
    let lean = 0, mx = 0, mz = 1, turn = 0;
    for (let f = 0; f < (o.frames || 120); f++) {
      if (f % 30 === 0) { lean = [0, 1, -1, 1, -1][r.int(0, 4)]; mx = r.int(-1, 1); mz = r.int(-1, 1); turn = r.next() < 0.5 ? r.range(-5, 5) : 0; }
      const c = a.cmd; c.mx = mx; c.mz = mz; c.lean = lean; c.crouch = !!low; c.sprint = false; c.jump = f === 60 && !low; pl._lead(-turn * dt, 0); pl.aimYaw += turn * dt; pl.aimPitch = Math.sin(f * 0.05) * 0.9; c.yaw = pl.aimYaw; c.pitch = pl.aimPitch;
      a.step ? a.step(dt) : a.update(dt); pl.update(dt); pl.applyCamera(cam); frames++;
      const E = pl.out; let cut = '';
      for (const [sx, sy] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1], [0, -1], [1, 0], [-1, 0]]) {
        v.set(sx, sy, -1).applyMatrix4(cam.projectionMatrixInverse).applyMatrix4(cam.matrixWorld); const dx = v.x - E.x, dy = v.y - E.y, dz = v.z - E.z, d = Math.hypot(dx, dy, dz), h = T.ray(E.x, E.y, E.z, dx / d, dy / d, dz / d, 0.4, hit);
        if (h) { worst = Math.min(worst, h.t - d); if (h.t < d) cut = nm(T.own[h.tri]) + ' ' + ((T.own[h.tri] || {}).by || ''); }
      }
      const W = world.box; for (let k = 0; k < world.count && !cut; k++) { const q = k * 6; if (world.flags[k] === 7 && E.x > W[q] && E.x < W[q + 3] && E.y > W[q + 1] && E.y < W[q + 4] && E.z > W[q + 2] && E.z < W[q + 5]) cut = 'eye inside ' + nm(made.box[k]); }
      if (cut) bad.push({ what: cut, p: [E.x, E.y, E.z], eye: [a.body.x, a.body.y, a.body.z] });
    }
  }
  return { id: M.data.id, places: n, frames, cuts: bad.length, nearest: f2(worst), list: show(heap(bad), 12) };
};
/** Floor (storey heights ys) that can only be reached through something narrower than w: a flood of a wide body from every spawn. */
M.narrow = (ys, w = 0.9, step = 0.1) => {
  const b = M.data.bounds, g = M.nav, nx = Math.ceil((b.max[0] - b.min[0]) / step), nz = Math.ceil((b.max[2] - b.min[2]) / step), out = {}, S = M.data.spawns, all = [...S.a, ...S.b, ...S.ffa, ...S.duel.flat()];
  for (const y of ys) {
    const ok = new Uint8Array(nx * nz), seen2 = new Uint8Array(nx * nz), q = [], X = (i) => b.min[0] + (i + 0.5) * step, Z = (k) => b.min[2] + (k + 0.5) * step;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) ok[k * nx + i] = world.canStand(X(i), y + 0.13, Z(k), w / 2, 1.6) && Math.abs(world.floorBelow(X(i), y + 0.1, Z(k), 0.4) - y) < 0.1 ? 1 : 0;
    let best = null; for (const s of all) if (Math.abs(s.y - y) < 0.3) { let near = -1, d = 1.5; const si = Math.floor((s.x - b.min[0]) / step), sk = Math.floor((s.z - b.min[2]) / step); for (let e = -12; e <= 12; e++) for (let f = -12; f <= 12; f++) { const c = (sk + e) * nx + si + f; if (ok[c] && Math.hypot(e, f) * step < d) { d = Math.hypot(e, f) * step; near = c; } } if (near < 0 || seen2[near]) continue; const st = [near]; seen2[near] = 1; let n = 0; while (st.length) { const c = st.pop(); n++; for (const o of [1, -1, nx, -nx]) if (ok[c + o] && !seen2[c + o]) { seen2[c + o] = 1; st.push(c + o); } } q.push({ from: at3(s.x, s.y, s.z), m2: f2(n * step * step) }); best = q; }
    const far = []; for (let i = 0; i < g.count; i++) if (g.comp[i] === g.main && Math.abs(g.py[i] - y) < 0.1) { let hit = false; const si = Math.floor((g.px[i] - b.min[0]) / step), sk = Math.floor((g.pz[i] - b.min[2]) / step), R = Math.ceil((w / 2 + 0.35) / step); for (let e = -R; e <= R && !hit; e++) for (let f = -R; f <= R && !hit; f++) hit = !!seen2[(sk + e) * nx + si + f]; if (!hit) far.push({ what: 'cut off', p: [g.px[i], g.py[i], g.pz[i]] }); }
    out[y] = { areas: q, cut: heap(far, 1.5).slice(0, 12).map((e) => `${e.n}@${at3(...e.p)}`) };
  }
  return out;
};
/** Every map built with and without the sculpted meshes must have exactly the same colliders. */
M.twins = () => MAPS.map((m) => {
  const take = (off) => { propMesh.off = off; M.build(m.id); propMesh.off = false; return [world.count, ...world.box.slice(0, world.count * 6), ...world.flags.slice(0, world.count), ...world.mat.slice(0, world.count)]; }, a = take(false), b = take(true);
  return m.id + (a.length === b.length && a.every((v, i) => v === b[i]) ? ' same' : ' DIFFERENT');
});
/** Short verdict on every map. */
M.solidAll = async (rays = 300000) => { const r = []; for (const m of MAPS) { const h = M.holes(m.id, { rays }), s = M.solidity(), l = await M.lens(null, { n: 200 }); r.push({ id: m.id, holes: h.holes.rays, ghosts: h.ghosts.rays, invisible: h.invisible.rays, notSolid: s.bad + '/' + s.objects, lens: l.cuts + '/' + l.frames }); } return r; };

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

// ---------------------------------------------------------------------------------- what cannot be seen

/** Every drawn triangle in a hash of 25 cm cells. near(x, y, z, r) -> distance to the closest one, or r. */
function visibleMesh(group) {
  const S = 0.25, H = new Map(), P = [], key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    if (!o.isMesh || o.name === 'shafts' || o.name === 'doors' || o.userData.noShadow) return;
    const p = o.geometry.attributes.position, x = o.geometry.index.array, v = new THREE.Vector3(), W = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z; }
    for (let i = 0; i < x.length; i += 3) {
      const t = P.length / 9, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (let e = 0; e < 3; e++) for (let k = 0; k < 3; k++) { const q = W[x[i + e] * 3 + k]; P.push(q); lo[k] = Math.min(lo[k], q); hi[k] = Math.max(hi[k], q); }
      const n = [P[t * 9 + 4] - P[t * 9 + 1], 0, 0], a = P.slice(t * 9, t * 9 + 9), e1 = [a[3] - a[0], a[4] - a[1], a[5] - a[2]], e2 = [a[6] - a[0], a[7] - a[1], a[8] - a[2]];
      const N = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...N) || 1, d = (N[0] * a[0] + N[1] * a[1] + N[2] * a[2]) / l; n.length = 0;
      for (let c0 = Math.floor(lo[0] / S); c0 <= Math.floor(hi[0] / S); c0++) for (let c1 = Math.floor(lo[1] / S); c1 <= Math.floor(hi[1] / S); c1++) for (let c2 = Math.floor(lo[2] / S); c2 <= Math.floor(hi[2] / S); c2++) {
        if (Math.abs(((c0 + 0.5) * N[0] + (c1 + 0.5) * N[1] + (c2 + 0.5) * N[2]) * S / l - d) > S * 0.87) continue;      // the plane misses this cell
        const k = key(c0, c1, c2), h = H.get(k); if (h) h.push(t); else H.set(k, [t]);
      }
    }
  });
  const T = new Float32Array(P);
  const dist2 = (t, x, y, z) => {                 // Ericson, closest point on a triangle
    const o = t * 9, ax = T[o], ay = T[o + 1], az = T[o + 2], ux = T[o + 3] - ax, uy = T[o + 4] - ay, uz = T[o + 5] - az, wx = T[o + 6] - ax, wy = T[o + 7] - ay, wz = T[o + 8] - az, px = x - ax, py = y - ay, pz = z - az;
    const d1 = ux * px + uy * py + uz * pz, d2 = wx * px + wy * py + wz * pz, at = (s, q) => (px - ux * s - wx * q) ** 2 + (py - uy * s - wy * q) ** 2 + (pz - uz * s - wz * q) ** 2;
    if (d1 <= 0 && d2 <= 0) return at(0, 0);
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz, d3 = d1 - uu, d4 = d2 - uw; if (d3 >= 0 && d4 <= d3) return at(1, 0);
    const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
    const d5 = d1 - uw, d6 = d2 - ww; if (d6 >= 0 && d5 <= d6) return at(0, 1);
    const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const q = (d4 - d3) / (d4 - d3 + d5 - d6); return at(1 - q, q); }
    const n = va + vb + vc || 1; return at(vb / n, vc / n);
  };
  return (x, y, z, r) => {
    let best = r * r;
    for (let a = Math.floor((x - r) / S); a <= Math.floor((x + r) / S); a++) for (let b = Math.floor((y - r) / S); b <= Math.floor((y + r) / S); b++) for (let c = Math.floor((z - r) / S); c <= Math.floor((z + r) / S); c++) {
      const h = H.get(key(a, b, c)); if (!h) continue; for (let i = 0; i < h.length; i++) { const d = dist2(h[i], x, y, z); if (d < best) best = d; }
    }
    return Math.sqrt(best);
  };
}

/**
 * Invisible walls. Three questions, asked wherever a body can really get to (M.reach):
 *   walls    columns on the sides of 'walk' colliders where a body is stopped although nothing is drawn within tol of it,
 *            anywhere between shin and head;   floors: places where one stands on air;   shots: the same for bullets
 *   snags    a body that slides over the floor and stops at something lower than a step, or at nothing at all
 * Grouped by the prop (or box) that owns the collider, worst first.
 */
M.unseen = (id, { tol = 0.06, limit = 30, light = false } = {}) => {
  const t0 = performance.now(); if (id) M.map = M.build(id).m; const m = M.map;
  M.reach(m.spawns, m.bounds); const near = visibleMesh(m.group), B = world.box, F = world.flags, ground = new Map(), pk = (x, z) => Math.floor(x / 0.42) * 4096 + Math.floor(z / 0.42);
  for (const p of M.places) { const k = pk(p[0], p[2]), l = ground.get(k); if (l) l.push(p); else ground.set(k, [p]); }
  const levels = (x, z) => { const r = []; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of ground.get(pk(x + i * 0.42, z + j * 0.42)) || []) if (Math.hypot(p[0] - x, p[2] - z) < 0.34) { const y = p[1]; if (!r.some((q) => Math.abs(q - y) < 0.1)) r.push(y); } return r; };
  const owner = (i) => { const p = seen.props.find((q) => i >= q.first && i < q.last); return p ? `${p.name}@${at3((p.lo[0] + p.hi[0]) / 2, p.lo[1], (p.lo[2] + p.hi[2]) / 2)}` : `box ${at3(B[i * 6], B[i * 6 + 1], B[i * 6 + 2])}..${at3(B[i * 6 + 3], B[i * 6 + 4], B[i * 6 + 5])}`; };
  const out = { walls: new Map(), shots: new Map(), floors: new Map(), snags: new Map() }, note = (k, who, d, x, y, z) => { const e = out[k].get(who); if (!e) out[k].set(who, { n: 1, d, at: at3(x, y, z) }); else { e.n++; if (d > e.d) { e.d = d; e.at = at3(x, y, z); } } };
  let columns = 0, points = 0;
  const inside = (x, y, z, me, bit) => { const g = world, c = Math.floor((z - g.gz0) * g.inv) * g.nx + Math.floor((x - g.gx0) * g.inv); for (let s = g.start[c]; s < g.start[c + 1]; s++) { const i = g.items[s], o = i * 6; if (i !== me && F[i] & bit && x > B[o] && x < B[o + 3] && y > B[o + 1] && y < B[o + 4] && z > B[o + 2] && z < B[o + 5]) return true; } return false; };
  for (let i = 0; i < world.count; i++) {
    const o = i * 6, body = (F[i] & 1) !== 0, shot = (F[i] & 2) !== 0; if (!body && !shot) continue;
    for (let f = 0; f < 4; f++) {
      const X = f < 2, s = f & 1 ? 1 : -1, at = X ? B[o + (s > 0 ? 3 : 0)] : B[o + (s > 0 ? 5 : 2)], a0 = X ? B[o + 2] : B[o], a1 = X ? B[o + 5] : B[o + 3], n = Math.max(1, Math.ceil((a1 - a0) / 0.12));
      for (let q = 0; q < n; q++) {
        const u = a0 + ((a1 - a0) * (q + 0.5)) / n, x = X ? at : u, z = X ? u : at, nx = X ? s : 0, nz = X ? 0 : s;
        for (const y of levels(x + nx * 0.3, z + nz * 0.3)) {
          const lo = Math.max(y + 0.42, B[o + 1]), hi = Math.min(y + 1.78, B[o + 4]); if (hi - lo < 0.02) continue;
          if (body && world.canStand(x + nx * 0.285, y + 0.01, z + nz * 0.285, RAD - 0.005, 1.15) && !inside(x + nx * 0.004, (lo + hi) / 2, z + nz * 0.004, i, 1)) {
            columns++; let d = 0.4; for (let h = Math.max(y + 0.12, B[o + 1]); h <= hi + 0.06 && d > tol; h += 0.09) d = Math.min(d, near(x, h, z, 0.4)); d = Math.min(d, near(x, hi, z, 0.4));
            if (d > tol) note('walls', owner(i), d, x, (lo + hi) / 2, z);
          }
          if (shot && q % 2 === 0) for (let h = lo + 0.02; h < hi; h += 0.24) { if (inside(x + nx * 0.004, h, z + nz * 0.004, i, 2)) continue; points++; const d = near(x, h, z, 0.3); if (d > tol + 0.03) note('shots', owner(i), d, x, h, z); }
        }
      }
    }
  }
  // Standing on air, and sliding along everything.
  const b = { radius: RAD, step: 0.42, height: STAND }; let slides = 0;
  for (const p of M.places) {
    let d = 0.4; for (let a = 0; a < 25 && d > 0.07; a++) { const q = a > 16 ? 0.27 : a > 8 ? 0.2 : a ? 0.1 : 0; d = Math.min(d, near(p[0] + Math.cos(a * 0.785) * q, p[1], p[2] + Math.sin(a * 0.785) * q, 0.4)); }
    if (d > 0.07) { const w = {}; world.raycast(p[0], p[1] + 0.1, p[2], 0, -1, 0, 0.3, w, 'walk'); note('floors', w.box >= 0 ? owner(w.box) : 'edge', d, ...p); }
    if (!world.canStand(p[0], p[1] + 0.02, p[2], RAD * 0.95, STAND)) continue;
    for (let a = 0; a < 8; a++) {
      const vx = Math.cos(a * 0.785 + 0.05) * 3.7, vz = Math.sin(a * 0.785 + 0.05) * 3.7; b.x = p[0]; b.y = p[1]; b.z = p[2]; b.vy = 0; b.grounded = true; slides++;
      for (let s = 0; s < 8; s++) { const x0 = b.x, z0 = b.z; b.vx = vx; b.vz = vz; b.vy = -0.2; world.moveBody(b, 1 / 60); if (Math.hypot(b.x - x0, b.z - z0) > 0.012) continue;
        // Stopped dead. By what, and does one see it?
        const x = b.x + (vx / 3.7) * 0.3, z = b.z + (vz / 3.7) * 0.3; let e = 0.4; for (let h = b.y + 0.05; h < b.y + 1.8 && e > 0.13; h += 0.1) for (const k of [-0.6, 0, 0.6]) e = Math.min(e, near(b.x + Math.cos(a * 0.785 + 0.05 + k) * 0.29, h, b.z + Math.sin(a * 0.785 + 0.05 + k) * 0.29, 0.4));
        let free = true; for (let f = 1; f < 5 && free; f++) free = world.canStand(b.x + (vx / 3.7) * f * 0.08, b.y + 0.42, b.z + (vz / 3.7) * f * 0.08, RAD, STAND); if (world.supportAt(b.x, b.y, b.z, 0.14, 0.02, 0.42) < -1e8) break;             // hanging on by the edge of a shoe: no snag
        if (e > 0.13 || free) note('snags', free ? 'step ' + at3(Math.round(b.x * 2) / 2, b.y, Math.round(b.z * 2) / 2) : 'nothing ' + at3(Math.round(b.x * 2) / 2, b.y, Math.round(b.z * 2) / 2), e, b.x, b.y, b.z); break; }
    }
  }
  const r = { id: m.id, columns, points, slides, places: M.places.length, ms: Math.round(performance.now() - t0) };
  for (const k in out) { const l = [...out[k]].sort((p, q) => q[1].n - p[1].n); r[k] = { n: l.reduce((s, e) => s + e[1].n, 0), owners: l.length, list: l.slice(0, limit).map(([w, e]) => `${w}: ${e.n}, ${f2(e.d)} m at ${e.at}`) }; }
  return r;
};

/** Doors: how many, how far they swing, which openings stayed without, spawns that a leaf could hit; ladders: do they arrive somewhere? */
M.moving = (id) => {
  const { m } = M.build(id), D = m.doors, lad = [];
  for (const l of m.ladders) {
    const x = l.x + l.nx * 0.34, z = l.z + l.nz * 0.34, foot = world.standAt(x, l.y0 + 0.02, z, RAD, STAND, 0.3, 0.5); let way = 0; for (let y = l.y0 + 0.05; y < l.y1 - 0.9; y += 0.1) if (!world.canStand(x, y, z, RAD - 0.01, 1.15)) way = way || f2(y);
    const top = [0.36, 0.5, 0.65, 0.8].map((e) => { const X = l.x - l.nx * e, Z = l.z - l.nz * e, y = world.floorBelow(X, l.y1 + 0.35, Z, 0.7); return Math.abs(y - l.y1) < 0.4 && world.canStand(X, y + 0.02, Z, RAD * 0.95, 1.15) ? e : 0; }).find((e) => e) || 0;
    lad.push(`${at3(l.x, l.y0, l.z)} up to ${f2(l.y1)}: foot ${foot > -1e9 ? 'ok' : 'BLOCKED'}, ${way ? 'BLOCKED at ' + way : 'way free'}, ${top ? 'exit ' + top : 'NO EXIT'}`);
  }
  const hits = []; const S = m.spawns, all = [...S.a, ...S.b, ...S.ffa, ...S.duel.flat()];
  D.list.forEach((d, i) => d.leaves.forEach((l) => all.forEach((s) => { if (Math.abs(s.y - d.y) < 1 && Math.hypot(s.x - l.x, s.z - l.z) < l.w + 0.35) hits.push(`${i}@${at3(d.x, d.y, d.z)} spawn ${at3(s.x, s.y, s.z)}`); })));
  return { id, doors: D.n, leaves: D.list.reduce((s, d) => s + d.leaves.length, 0), double: D.list.filter((d) => d.leaves.length > 1).length, shut: D.goal.filter((g) => g === 0).length, oneWay: D.list.filter((d) => Math.min(...d.lim) < 60).length, skipped: D.skipped.map((q) => at3(q.x, q.y, q.z)), nearSpawn: [...new Set(hits)].length, ladders: lad, errors: errors.slice(0, 3) };
};
