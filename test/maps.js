// Maps test. Everything is synchronous and driven from the console, so it also works in a background tab.
//   M.load(id)            builds the map with the real renderer, collision world and navigation grid
//   M.eye(x,y,z,yaw,pitch) / M.look(x,y,z, tx,ty,tz) / M.top(cutY, zoom) then M.shot()
//   M.sheet([[label, fn], ...], cols)   contact sheet;  M.spawnSheet()   every duel spawn at eye level
//   M.check(id)           automated checks;  M.checkAll()
import * as THREE from 'three';
import { SketchRenderer } from '../js/render/renderer.js';
import * as materials from '../js/render/materials.js';
import { World } from '../js/world/world.js';
import { NavGrid } from '../js/world/nav.js';
import { MAPS, buildMap } from '../js/world/maps.js';
import { DEFAULTS } from '../js/core/settings.js';
import { Rng } from '../js/core/math.js';

const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 800)); ce(...a); };

const canvas = document.getElementById('game'), out = document.getElementById('shot'), cx = out.getContext('2d');
const settings = JSON.parse(JSON.stringify(DEFAULTS)); settings.quality = 'high';
const R = new SketchRenderer(canvas, settings);
R.fixedScale = 1;
const world = new World();
const fx = { time: 0, exposure: 1.05, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.35, indoor: 0 };
const RAD = 0.28, STAND = 1.78, EYE = 1.62;
const ms = (f) => { const t = performance.now(); f(); return +(performance.now() - t).toFixed(1); };

const M = window.M = {
  R, world, fx, errors, THREE, MAPS, map: null, nav: null, times: {},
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
    if (meshes > 25) fail.push(`${meshes} meshes`); if (tris > 60000) fail.push(`${tris} triangles`);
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
  hunt(seed = 1, tries = 400, minPath = 9) {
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
    return res.sort((a, b) => a.even - b.even - (a.near - b.near) * 0.06).slice(0, 6);
  },
  /** Isolated walkable areas bigger than n cells: places where a bot or player could be cut off. */
  islands(n = 3) {
    const c = new Map(); const g = M.nav;
    for (let i = 0; i < g.count; i++) { const k = g.comp[i]; if (k === g.main) continue; const e = c.get(k) || { n: 0, x: g.px[i], y: g.py[i], z: g.pz[i] }; e.n++; c.set(k, e); }
    return [...c.values()].filter((e) => e.n >= n).sort((a, b) => b.n - a.n).slice(0, 25).map((e) => `${e.n}@${e.x.toFixed(1)},${e.y.toFixed(1)},${e.z.toFixed(1)}`);
  },
  bench(n = 60) { const g = R.ctx, p = new Uint8Array(4), a = performance.now(); for (let i = 0; i < n; i++) { M.draw(1); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, p); } return { ms: +((performance.now() - a) / n).toFixed(2), calls: R.stats.calls, tris: R.stats.tris }; },
};
M.ready = true;
