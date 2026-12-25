// Drives the running game by hand and records how the body camera moves.
// In the console of http://localhost:8123/ :  const F = await import('/test/feel.js'); await F.start('podworko');
//   F.run(script, hz, seconds)   script(t, f) is called before every tick and holds keys; returns the recorded curves
//   F.judge(rec)                 largest step, speed and jerk per channel
//   F.strip(moments, cols)       film strip of the picture at chosen moments, as a full-screen overlay
//   F.all()                      runs every check at 30, 60, 120 and 240 Hz and returns a table of failures
const G = window.GRAFIT;
// The game's own loop stops after its next frame; one-shot callers (the loading screen) still get theirs.
window.requestAnimationFrame = (f) => { setTimeout(() => f(performance.now()), 0); return 0; };
let clock = performance.now() + 1000;
export const FIELDS = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'bx', 'by', 'bz', 'offX', 'offY', 'fov', 'lean', 'gx', 'gy', 'gz', 'wall'];
const N = FIELDS.length;
const V = () => new G.THREE.Vector3();
const _p = V(), _d = V();

/** The real loop must not run next to ours: it is stopped by replacing the frame callback. */
export function hold() { window.requestAnimationFrame = () => 0; }

export async function start(map = 'podworko', mode = 'duel', players = 2) {
  await G.startSolo({ mode, players, map, rounds: 5, skill: 0.5 });
  hold();
  G.input.locked = true; G.input.enabled = true;
  for (const a of G.game.actors) if (a.brain) { a.brain = null; a.cmd.fire = false; a.cmd.mx = a.cmd.mz = 0; }
  G.game.phaseT = 0; G.game.timer = 1e9;
  tick(1 / 60, 3);
  document.getElementById('ui') && (document.getElementById('ui').style.opacity = 0);
  return G.game.phase;
}
export function tick(dt, n = 1, draw = false) { for (let i = 0; i < n; i++) { clock += dt * 1000; G.tick(clock, draw); } }
export function keys(...list) { const k = G.input.keys; k.clear(); for (const c of list) if (c) k.add(c); }
export function place(x, y, z, yaw = 0, pitch = 0) {
  const a = G.game.local, b = a.body;
  a.alive = true; a.hp = 100; a.frozen = false; a.stamina = 1;
  b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; b.grounded = true; b.stepDelta = 0;
  a.crouch = 0; a.lean = 0; a.ads = 0; a.sprint = 0; a.mantle = null; a.landSlow = 0; a.stepDist = 0; a.cmd.yaw = yaw;
  G.player.onSpawn(); G.player.aimYaw = yaw; G.player.aimPitch = pitch; a.yaw = yaw; a.pitch = pitch;
  keys(); tick(1 / 60, 40);
}
function sample(out, o) {
  const p = G.player, b = G.game.local.body, c = p.out;
  G.viewmodel.getShot(_p, _d);
  const row = [c.x, c.y, c.z, c.yaw, c.pitch, c.roll, b.x, b.y, b.z, p.offX, p.offY, G.renderer.camera.fov, G.game.local.lean, _d.x, _d.y, _p.z, p.wall];
  for (let i = 0; i < N; i++) out[o * N + i] = row[i];
}
export function run(script, hz, seconds) {
  const n = Math.round(hz * seconds), data = new Float64Array(n * N), dt = 1 / hz;
  for (let i = 0; i < n; i++) { script(i * dt, i, dt); tick(dt); sample(data, i); }
  keys();
  return { hz, n, data, col: (f) => { const k = FIELDS.indexOf(f), a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = data[i * N + k]; return a; } };
}
export function judge(rec, fields = ['x', 'y', 'z', 'yaw', 'pitch', 'roll']) {
  const out = {};
  for (const f of fields) {
    const a = rec.col(f), h = rec.hz; let step = 0, vel = 0, acc = 0, lo = 1e9, hi = -1e9, at = 0;
    for (let i = 0; i < a.length; i++) {
      lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]);
      if (i) step = Math.max(step, Math.abs(a[i] - a[i - 1]));
      if (i > 1) { const q = Math.abs(a[i] - 2 * a[i - 1] + a[i - 2]) * h * h; if (q > acc) { acc = q; at = i / h; } }
    }
    vel = step * h;
    const s = f === 'yaw' || f === 'pitch' || f === 'roll' ? 57.2958 : 1;
    out[f] = { span: +((hi - lo) * s).toFixed(3), vel: +(vel * s).toFixed(2), acc: +(acc * s).toFixed(0), at: +at.toFixed(3) };
  }
  return out;
}
/** Curves as an SVG-like canvas overlay: one row per field. */
export function plot(recs, fields, title = '') {
  let c = document.getElementById('feelplot');
  if (!c) { c = document.createElement('canvas'); c.id = 'feelplot'; c.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff'; document.body.appendChild(c); }
  c.width = 1280; c.height = 720; c.style.display = 'block';
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1280, 720); g.font = '13px sans-serif';
  const h = 700 / fields.length, cols = ['#c22', '#26c', '#282', '#a6a'];
  fields.forEach((f, k) => {
    let lo = 1e9, hi = -1e9;
    for (const r of recs) for (const v of r.col(f)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(1e-6, (hi - lo) * 0.08); lo -= pad; hi += pad;
    recs.forEach((r, j) => {
      const a = r.col(f); g.strokeStyle = cols[j % 4]; g.beginPath();
      for (let i = 0; i < a.length; i++) { const x = 90 + (i / a.length) * 1180, y = 10 + h * k + (1 - (a[i] - lo) / (hi - lo)) * (h - 8); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    });
    const s = f === 'yaw' || f === 'pitch' || f === 'roll' || f === 'offX' || f === 'offY' ? 57.2958 : 1;
    g.fillStyle = '#000'; g.fillText(f, 4, 10 + h * k + h / 2); g.fillText((hi * s).toFixed(3), 30, 20 + h * k); g.fillText((lo * s).toFixed(3), 30, 2 + h * (k + 1));
    g.strokeStyle = '#ccc'; g.beginPath(); g.moveTo(0, 6 + h * (k + 1)); g.lineTo(1280, 6 + h * (k + 1)); g.stroke();
  });
  g.fillStyle = '#000'; g.fillText(title, 500, 14);
}
export function hide() { const c = document.getElementById('feelplot'); if (c) c.style.display = 'none'; }
/** Film strip: shots = [[seconds from now, label]], script as in run(). */
export function strip(script, hz, times, cols = 4, crop = null) {
  let c = document.getElementById('feelplot');
  if (!c) { c = document.createElement('canvas'); c.id = 'feelplot'; c.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff'; document.body.appendChild(c); }
  c.style.display = 'block'; c.width = innerWidth * 1; c.height = innerHeight * 1; c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px';
  const g = c.getContext('2d'), src = G.renderer.gl.domElement, rows = Math.ceil(times.length / cols), w = c.width / cols, h = c.height / rows;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  const dt = 1 / hz; let k = 0;
  for (let i = 0; k < times.length && i < hz * 30; i++) {
    const t = i * dt; script(t, i, dt);
    const shot = t + dt * 0.5 >= times[k];
    tick(dt, 1, true);
    if (!shot) continue;
    const q = crop || [0, 0, 1, 1], sw = src.width, sh = src.height;
    const a = (q[2] * sw) / (q[3] * sh), dw = Math.min(w - 4, (h - 4) * a), dh = dw / a;
    g.drawImage(src, q[0] * sw, q[1] * sh, q[2] * sw, q[3] * sh, (k % cols) * w + 2, Math.floor(k / cols) * h + 2, dw, dh);
    g.fillStyle = '#c22'; g.font = '14px sans-serif'; g.fillText(times[k].toFixed(3), (k % cols) * w + 8, Math.floor(k / cols) * h + 18);
    k++;
  }
  keys();
}
export { G };
/** Boxes of the running map that match a test, as {x0,y0,z0,x1,y1,z1}. */
export function boxes(fn) {
  const w = G.world, out = [];
  for (let i = 0; i < w.count; i++) { const k = i * 6, b = w.box, q = { i, x0: b[k], y0: b[k + 1], z0: b[k + 2], x1: b[k + 3], y1: b[k + 4], z1: b[k + 5] }; if (fn(q)) out.push(q); }
  return out;
}
/** A free spot to climb a ledge of about `h` metres from: { x, y, z, yaw, h }. */
export function ledge(lo = 0.8, hi = 1.25) {
  const w = G.world;
  for (const q of boxes((b) => b.x1 - b.x0 > 0.7 && b.z1 - b.z0 > 0.7)) {
    const cx = (q.x0 + q.x1) / 2, cz = (q.z0 + q.z1) / 2;
    for (const [dx, dz, yaw] of [[1, 0, -Math.PI / 2], [-1, 0, Math.PI / 2], [0, 1, Math.PI], [0, -1, 0]]) {
      const x = cx - dx * ((q.x1 - q.x0) / 2 + 0.45), z = cz - dz * ((q.z1 - q.z0) / 2 + 0.45), y = w.floorBelow(x, q.y1 + 0.1, z, 2.2), h = q.y1 - y;
      if (h > lo && h < hi && w.canStand(x, y + 0.02, z, 0.32, 1.8) && w.canStand(cx, q.y1 + 0.02, cz, 0.3, 1.8) && w.canStand(x, y + h, z, 0.3, 1.5)) return { x, y, z, yaw, h };
    }
  }
  return null;
}
/** Puts a weapon into the player's hands at once. */
export function arm(id, sight = 'iron', extra = {}) {
  const a = G.game.local, two = G.game.local.slots[2] && ['szpak', 'dzieciol', 'kruk', 'kos'].includes(id);
  a.loadout = { ...a.loadout, sight, laser: false, suppressor: false, ...extra, ...(two ? { secondary: id } : { primary: id }) };
  a.reset(); a.alive = true;
  if (two) { a.slot = 2; a.weapon = a.slots[2]; }
  a._enter('draw', 0.01); G.game.onEquip(a);
  tick(1 / 120, 200);
}
/** Error between where the sight points and where the round goes, in degrees at 5, 15 and 40 m, over one second. */
export function parallax(id, sight, held = []) {
  const vm = G.viewmodel, out = [[0, 0], [0, 0], [0, 0]], s = V();
  arm(id, sight); keys('Mouse2', ...held); tick(1 / 120, 150);
  for (let i = 0; i < 120; i++) {
    tick(1 / 120);
    s.copy(vm.rig.anchors.sight).applyQuaternion(vm.wquat).add(vm.wpos); vm.getShot(_p, _d);
    if (G.player.scope > 0.5) { _p.set(0, 0, -0.3); _d.set(0, 0, -1); s.set(0, 0, -1); }
    [5, 15, 40].forEach((D, k) => {
      const t = (D + _p.z) / -_d.z, x = (_p.x + _d.x * t) / D - s.x / -s.z, y = (_p.y + _d.y * t) / D - s.y / -s.z;
      out[k][0] += (x * 57.3) / 120; out[k][1] += (y * 57.3) / 120;
    });
  }
  keys();
  return `${id} ${G.game.local.weapon.sight} ${held.join('+')}: ` + out.map((q) => q.map((v) => v.toFixed(2)).join('/')).join('  ');
}
/** The nearest wall in front: how far the muzzle stays out of it while walking up to it. */
export function wallTest(id, sight = 'iron', yaw = -Math.PI / 2, x = -8, z = -5) {
  arm(id, sight); place(x, 0, z, yaw);
  const hit = { t: 0 }, m = V(), d = V(), rows = [];
  let worst = 0;
  keys('KeyW');
  for (let i = 0; i < 1200; i++) {
    tick(1 / 120);
    if (i === 900) keys('KeyW', 'Mouse2');
    G.viewmodel.getShot(m, d); m.applyMatrix4(G.renderer.camera.matrixWorld);
    const o = G.player.out, dx = m.x - o.x, dy = m.y - o.y, dz = m.z - o.z, l = Math.hypot(dx, dy, dz);
    if (G.world.raycast(o.x, o.y, o.z, dx / l, dy / l, dz / l, l, hit, 'bullets')) worst = Math.max(worst, l - hit.t);
    if (i === 890 || i === 1190) rows.push([+G.player.wall.toFixed(2), +G.game.local.body.x.toFixed(2)]);
  }
  keys();
  return { id, muzzleInWall: +worst.toFixed(3), rows };
}
/** Stands an opponent in front of the player and turns both towards each other. */
export function face(dist = 6, x = -1, z = -5, yaw = Math.PI / 2) {
  const foe = G.game.actors.find((a) => a !== G.game.local), b = foe.body;
  place(x, 0, z, yaw);
  if (!foe.alive) { foe.spawn(0, 0, 0, 0); foe.sm.respawn(); }
  b.x = x - Math.sin(yaw) * dist; b.z = z - Math.cos(yaw) * dist; b.y = 0; b.vx = b.vz = 0;
  foe.frozen = false; foe.protect = 0; foe.hp = 100; foe.cmd.yaw = yaw + Math.PI; foe.cmd.pitch = 0; foe.weapon.state = 'idle'; foe.weapon.ammo = 30;
  tick(1 / 120, 40);
  return foe;
}
/** Random play for `seconds` on the loaded map: the lens must never touch a wall and the picture must never jump. */
export function fuzz(seconds = 60, hz = 60, seed = 1) {
  let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const hit = { t: 0 }, w = G.world, o = G.player.out, a = G.game.local, sp = G.game.map.spawns.ffa, bad = { near: 9, at: null, inside: 0, nan: 0, jump: 0, jumpAt: null, turn: 0, turnAt: null };
  const held = new Set(), pool = ['KeyW', 'KeyW', 'KeyA', 'KeyD', 'KeyS', 'ShiftLeft', 'KeyQ', 'KeyE', 'Mouse2', 'Mouse0'];
  let px, py, pz, pp, pr, turn = 0;
  for (let i = 0; i < seconds * hz; i++) {
    if (i % (hz * 12) === 0) { const q = sp[(rnd() * sp.length) | 0]; place(q.x, q.y, q.z, q.yaw); held.clear(); px = undefined; }
    a.hp = 100; a.protect = 9; a.stamina = Math.max(a.stamina, 0.3);
    if (rnd() < 3 / hz) { const k = pool[(rnd() * pool.length) | 0]; if (held.has(k)) held.delete(k); else held.add(k); }
    if (rnd() < 1.5 / hz) turn = (rnd() - 0.5) * 9;
    G.input.keys.clear(); for (const k of held) G.input.keys.add(k);
    if (rnd() < 0.9 / hz) G.input.keys.add('Space');
    if (rnd() < 0.5 / hz) G.input.hits.add('KeyC');
    if (rnd() < 0.3 / hz) G.input.hits.add('KeyR');
    if (rnd() < 0.2 / hz) G.input.hits.add(rnd() < 0.5 ? 'Digit1' : 'Digit2');
    G.input.dx = (turn / 0.0021) / hz; G.input.dy = Math.sin(i / hz) * 200 / hz;
    tick(1 / hz);
    if (!Number.isFinite(o.x + o.y + o.z + o.yaw + o.pitch + o.roll)) { bad.nan++; continue; }
    for (let k = 0; k < 8; k++) {
      const c = Math.cos(k * 0.785), q = Math.sin(k * 0.785);
      if (w.raycast(o.x, o.y, o.z, c, 0, q, 0.3, hit, 'walk') && hit.t < bad.near) { bad.near = +hit.t.toFixed(3); bad.at = [o.x, o.y, o.z, a.lean, a.crouch, a.mantle ? 1 : 0].map((v) => +v.toFixed(2)); }
    }
    if (w.raycast(a.body.x, o.y, a.body.z, o.x - a.body.x, 0, o.z - a.body.z, 1, hit, 'walk')) bad.inside++;
    if (px !== undefined) {
      const j = Math.hypot(o.x - px, o.y - py, o.z - pz) * hz, r = Math.max(Math.abs(o.pitch - pp - 0), Math.abs(o.roll - pr)) * hz * 57.3;
      if (j > bad.jump) { bad.jump = +j.toFixed(2); bad.jumpAt = [o.x, o.y, o.z, a.mantle ? 1 : 0, a.body.vy].map((v) => +v.toFixed(2)); }
      if (r > bad.turn) { bad.turn = +r.toFixed(0); bad.turnAt = [+(o.pitch * 57).toFixed(1), +(o.roll * 57).toFixed(1), a.weapon.id]; }
    }
    px = o.x; py = o.y; pz = o.z; pp = o.pitch; pr = o.roll;
  }
  keys();
  return bad;
}
/** Clicks must all count. times = seconds of 10 ms clicks; returns rounds fired. */
export function clicks(id, times, hz, held = () => []) {
  arm(id); place(-8, 0, -5, -Math.PI / 2);
  const w = G.game.local.weapon, n = w.ammo; let k = 0;
  run((t) => {
    keys(...held(t));
    if (k < times.length && t >= times[k]) { k++; G.input.hits.add('Mouse0'); if (1 / hz > 0.012) G.input.keys.delete('Mouse0'); else G.input.keys.add('Mouse0'); }
  }, hz, times[times.length - 1] + 0.8);
  return n - w.ammo;
}
