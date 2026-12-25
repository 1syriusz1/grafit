// Tests for js/world/world.js, js/world/nav.js and js/ai/bots.js.
// Everything hangs on window and runs synchronously: the page also works in a background tab.
import { World } from '../js/world/world.js';
import { NavGrid } from '../js/world/nav.js';
import { BotBrain, STATE_NAMES, LEAN_OFFSET, THROW_SPEED, THROW_LIFT, missingClasses } from '../js/ai/bots.js';
import { WEAPONS, damageAt, THROWABLES } from '../js/weapons/defs.js';
import { Rng, DEG, damp, approach, wrapAngle, rayCapsule, rng as gameRng } from '../js/core/math.js';

const R = 0.28, STAND = 1.78, CROUCH = 1.15;

// ------------------------------------------------------------------------------------------ level

/** Two storeys, narrow doors, two staircases, crates, a crawl gap and a glass pane. About 28 x 20 m. */
function buildLevel(w) {
  const wall = (x0, z0, x1, z1, y0 = 0, y1 = 2.8, m = 'plaster') => w.addBox(x0, y0, z0, x1, y1, z1, m);
  w.addBox(-14, -0.3, -10, 14, 0, 10, 'concrete');
  // Shell. The walls are made of several boxes on purpose (seams).
  for (let i = 0; i < 7; i++) {
    wall(-14 + i * 4, -10.2, -10 + i * 4, -10, 0, 6);
    wall(-14 + i * 4, 10, -10 + i * 4, 10.2, 0, 6);
  }
  for (let i = 0; i < 5; i++) {
    wall(-14.2, -10 + i * 4, -14, -6 + i * 4, 0, 6);
    wall(14, -10 + i * 4, 14.2, -6 + i * 4, 0, 6);
  }
  // Inner walls of the ground floor, doors 1.1 m wide and 2.1 m high.
  const doorX = (x, z0, z1, d) => { wall(x, z0, x + 0.15, d); wall(x, d + 1.1, x + 0.15, z1); wall(x, d, x + 0.15, d + 1.1, 2.1, 2.8); };
  const doorZ = (z, x0, x1, d) => { wall(x0, z, d, z + 0.15); wall(d + 1.1, z, x1, z + 0.15); wall(d, z, d + 1.1, z + 0.15, 2.1, 2.8); };
  doorX(-5, -10, -1, -7); doorX(-5, -1, 10, 5);
  doorX(4, -10, -2, -4.5); doorX(4, -2, 10, 7);
  doorZ(-1, -14, -9, -12.5); doorZ(-1, -9, -5, -8); doorZ(-2, 4.15, 9, 6); doorZ(-2, 9, 14, 11.5);
  // Middle hall: pillars, crates, a low counter, a beam to crawl under with a detour around it.
  for (const [x, z] of [[-2.5, -5], [1.5, -5], [-2.5, 5], [1.5, 5]]) w.addBox(x, 0, z, x + 0.4, 2.8, z + 0.4, 'concrete');
  w.addBox(-1.4, 0, -1, 0.6, 1.1, 0.2, 'wood');
  w.addBox(-1.4, 0, 0.2, -0.6, 0.55, 1, 'wood');
  w.addBox(-3.4, 0, 2.2, -2.3, 1, 3.3, 'wood');
  w.addBox(2.2, 0, -8, 3.3, 1.2, -6.9, 'metal');
  w.addBox(-4.85, 1.3, 1.4, -2.2, 2.8, 1.7, 'metal');
  w.addBox(-2.2, 0, 1.4, 4, 1.05, 1.55, 'brick');
  w.addBox(-2.2, 0, 1.4, -2.05, 2.8, 1.55, 'brick');
  // Side rooms.
  w.addBox(-12, 0, -8, -10.8, 1.1, -6.8, 'wood'); w.addBox(-8, 0, -4, -6.6, 1, -3.3, 'wood');
  w.addBox(-12.5, 0, 3, -11.3, 0.9, 5.4, 'carpet'); w.addBox(-9, 0, 6.5, -7.4, 1.2, 7.4, 'wood');
  w.addBox(7, 0, -8.5, 8.2, 1.1, -7.5, 'wood'); w.addBox(10, 0, -6, 11.6, 1.3, -5.2, 'metal');
  w.addBox(9.5, 0, 6, 10.7, 1.1, 7.2, 'wood');
  w.addBox(4.15, 0.9, 3, 4.2, 2.1, 4.4, 'glass', { walk: true, bullets: true, sight: false });
  // Upper floor over the east and west rooms, joined by a gallery along the north wall.
  const y1 = 3, y0 = 2.8;
  w.addBox(-14, y0, -10, -5, y1, 4, 'wood');
  w.addBox(4, y0, -10, 14, y1, 3.6, 'wood');
  w.addBox(-5, y0, -10, 4, y1, -7.6, 'wood');
  // Railings and an upper partition with a door.
  w.addBox(-5, y1, -7.7, 4, y1 + 1, -7.6, 'metal'); w.addBox(-5.1, y1, -7.6, -5, y1 + 1, 4, 'metal'); w.addBox(4, y1, -7.6, 4.1, y1 + 1, 3.6, 'metal');
  w.addBox(-14, y1, -4, -9, 5.6, -3.85, 'plaster'); w.addBox(-7.9, y1, -4, -5, 5.6, -3.85, 'plaster'); w.addBox(-9, y1 + 2.1, -4, -7.9, 5.6, -3.85, 'plaster');
  w.addBox(8, y1, -6, 9.4, y1 + 1.1, -5, 'wood'); w.addBox(-12, y1, 0, -10.9, y1 + 1.1, 1, 'wood');
  // Two staircases, 15 risers of 0.2 m: west one from z = 8.2 down to z = 4, east one likewise.
  for (let i = 0; i < 15; i++) {
    const y = (i + 1) * 0.2, z = 8.2 - i * 0.28;
    w.addBox(-14, 0, z - 0.28, -12.7, y, z, 'wood');
    w.addBox(12.6, 0, z - 0.68, 14, y, z - 0.4, 'concrete');
  }
  w.build();
  return { min: [-14, -0.5, -10], max: [14, 6, 10] };
}

const world = new World();
const bounds = buildLevel(world);
const nav = new NavGrid(world, bounds, 0.5).build();
window.world = world; window.nav = nav; window.World = World; window.NavGrid = NavGrid;

const body = (x, y, z, h = STAND) => ({ x, y, z, vx: 0, vy: 0, vz: 0, radius: R, height: h, step: 0.42, grounded: false, groundMat: 'concrete', stepDelta: 0, hitWall: false });

/** Deepest overlap of a body with any solid (brute force). */
function overlap(w, b) {
  let worst = 0;
  for (let i = 0; i < w.count; i++) {
    if (!(w.flags[i] & 1)) continue;
    const k = i * 6, B = w.box;
    const oy = Math.min(B[k + 4] - b.y, b.y + b.height - B[k + 1]);
    if (oy <= 0) continue;
    const dx = Math.max(B[k] - b.x, 0, b.x - B[k + 3]), dz = Math.max(B[k + 2] - b.z, 0, b.z - B[k + 5]);
    const inside = dx === 0 && dz === 0;
    const o = inside ? b.radius + Math.min(b.x - B[k], B[k + 3] - b.x, b.z - B[k + 2], B[k + 5] - b.z) : b.radius - Math.hypot(dx, dz);
    worst = Math.max(worst, Math.min(o, oy));
  }
  return worst;
}

// ------------------------------------------------------------------------------------- unit tests

const tests = {};
const check = (list, name, ok, info = '') => list.push({ name, ok: !!ok, info: String(info) });

tests.randomWalk = (steps = 20000, seed = 7) => {
  const r = new Rng(seed), out = [];
  for (const dt of [1 / 240, 1 / 60, 0.05]) {
    const b = body(0, 0, 8);
    let vx = 0, vz = 0, worst = 0, escaped = 0, climbs = 0, tall = STAND, maxJump = 0;
    for (let s = 0; s < steps; s++) {
      if (s % 40 === 0 || r.next() < dt * 0.8) { const a = r.range(0, 7), v = r.range(0, 12); vx = Math.cos(a) * v; vz = Math.sin(a) * v; }
      if (b.grounded && r.next() < dt) b.vy = r.range(3, 7);
      if (r.next() < dt * 0.5) { const want = tall === STAND ? CROUCH : STAND; if (want === CROUCH || world.canStand(b.x, b.y, b.z, R, STAND)) tall = want; b.height = tall; }
      b.vx = vx; b.vz = vz; b.vy -= 9.81 * dt;
      const px = b.x, pz = b.z;
      world.moveBody(b, dt);
      maxJump = Math.max(maxJump, Math.hypot(b.x - px, b.z - pz) - Math.hypot(vx, vz) * dt);
      worst = Math.max(worst, overlap(world, b));
      if (b.y > 2.9) climbs++;
      if (Math.abs(b.x) > 14 || Math.abs(b.z) > 10 || b.y < -0.01 || !Number.isFinite(b.x + b.y + b.z)) escaped++;
    }
    check(out, `walk ${steps} steps dt=${dt.toFixed(4)}`, worst < 2.5e-3 && !escaped, `max overlap ${worst.toExponential(1)} m, escaped ${escaped}, on 1st floor ${climbs}, max teleport ${maxJump.toExponential(1)}`);
  }
  return out;
};

tests.tunnel = () => {
  const out = [], w = new World();
  w.addBox(-40, -1, -20, 40, 0, 20);
  w.addBox(-40, 0, 2, 40, 3, 2.02);            // 2 cm sheet
  w.build();
  let bad = 0;
  for (let a = 0; a < 200; a++) {
    const b = body((a % 20) - 10, 0, 0); b.grounded = true;
    for (let i = 0; i < 40; i++) { b.vx = Math.sin(a) * 6; b.vz = 12; b.vy = -0.5; w.moveBody(b, 0.05); }
    if (b.z > 2 - R + 1e-3) bad++;
  }
  check(out, 'no tunnelling through a 2 cm wall at 12 m/s, dt 0.05', bad === 0, bad);
  const f = body(0, 60, -5); let land = 0;
  for (let i = 0; i < 200; i++) { f.vy -= 9.81 * 0.05; w.moveBody(f, 0.05); land = Math.max(land, f.landSpeed); }
  check(out, 'fall from 60 m lands on the floor', f.y === 0 && f.grounded, `y ${f.y}, landSpeed ${land.toFixed(1)}`);
  return out;
};

tests.slide = () => {
  const out = [], w = new World();
  w.addBox(-20, -1, -20, 20, 0, 20);
  for (let i = 0; i < 40; i++) w.addBox(-20 + i, 0, 2, -19 + i, 3, 2.3);   // seams every metre
  w.addBox(10, 0, -5, 10.3, 3, 2);                                       // makes a corner
  w.build();
  const b = body(-10, 0, 1.6); b.grounded = true;
  let maxDz = 0, minV = 9, lastX = b.x;
  for (let i = 0; i < 240; i++) {
    b.vx = 5; b.vz = 5; w.moveBody(b, 1 / 120);
    if (i > 5) { maxDz = Math.max(maxDz, Math.abs(b.z - (2 - R))); minV = Math.min(minV, (b.x - lastX) * 120); }
    lastX = b.x;
  }
  check(out, 'slides along a seamed wall at full tangential speed', maxDz < 1e-3 && minV > 4.99, `z error ${maxDz.toExponential(1)}, min speed ${minV.toFixed(3)}`);
  for (let i = 0; i < 600; i++) { b.vx = 5; b.vz = 5; w.moveBody(b, 1 / 120); }
  let jit = 0; const cx = b.x, cz = b.z;
  for (let i = 0; i < 300; i++) { const a = i * 0.1; b.vx = 5 + Math.sin(a); b.vz = 5 + Math.cos(a); w.moveBody(b, i % 2 ? 1 / 30 : 1 / 144); jit = Math.max(jit, Math.hypot(b.x - cx, b.z - cz)); }
  check(out, 'rests in a corner without jitter', jit < 1e-4 && Math.abs(b.x - (10 - R)) < 1e-3, `jitter ${jit.toExponential(1)}, x ${b.x.toFixed(4)}`);
  // Wedge narrower than the body.
  const v = new World(); v.addBox(-9, -1, -9, 9, 0, 9); v.addBox(-3, 0, 0, -0.25, 2, 1); v.addBox(0.25, 0, 0, 3, 2, 1); v.build();
  const g = body(0.01, 0, -1); g.grounded = true; let j2 = 0;
  for (let i = 0; i < 400; i++) { g.vx = 0.2; g.vz = 4; const ox = g.x, oz = g.z; v.moveBody(g, 1 / 60); if (i > 100) j2 = Math.max(j2, Math.hypot(g.x - ox, g.z - oz)); }
  check(out, 'gap narrower than the body blocks without shaking', g.z < 0 && j2 < 2e-3, `z ${g.z.toFixed(3)}, movement ${j2.toExponential(1)} m/frame`);
  return out;
};

tests.stairs = () => {
  const out = [];
  for (const dt of [1 / 240, 1 / 60, 0.05]) {
    const b = body(-13.35, 0, 9); b.grounded = true;
    let air = 0, sum = 0, maxStep = 0;
    for (let t = 0; t < 2.4; t += dt) { b.vx = 0; b.vz = -3.5; b.vy -= 9.81 * dt; world.moveBody(b, dt); if (!b.grounded) air++; sum += b.stepDelta; maxStep = Math.max(maxStep, Math.abs(b.stepDelta)); }
    check(out, `climbs stairs dt=${dt.toFixed(3)}`, Math.abs(b.y - 3) < 1e-9 && air === 0, `y ${b.y.toFixed(3)}, airborne frames ${air}, stepDelta sum ${sum.toFixed(2)} max ${maxStep.toFixed(2)}`);
    air = 0; sum = 0;
    for (let t = 0; t < 2.4; t += dt) { b.vx = 0; b.vz = 4; b.vy -= 9.81 * dt; world.moveBody(b, dt); if (!b.grounded) air++; sum += b.stepDelta; }
    check(out, `snaps down stairs dt=${dt.toFixed(3)}`, Math.abs(b.y) < 1e-9 && air === 0, `y ${b.y.toFixed(3)}, airborne frames ${air}, stepDelta sum ${sum.toFixed(2)}`);
  }
  const side = body(-12.45, 0, 9); side.grounded = true; let high = 0;
  for (let i = 0; i < 200; i++) { side.vx = 0; side.vz = -3; side.vy -= 0.16; world.moveBody(side, 1 / 60); high = Math.max(high, side.y); }
  check(out, 'walking along the side of a staircase does not climb it', high < 0.45 && side.y === 0, `highest ${high.toFixed(2)}, z ${side.z.toFixed(2)}`);
  const w = new World();
  w.addBox(-5, -1, -5, 5, 0, 5); w.addBox(0, 0, -5, 5, 0.4, 5); w.addBox(1, 0, -5, 2, 0.9, 5); w.addBox(-5, 2, -5, -2, 3, 5); w.addBox(-4, 0, -5, -3.2, 0.35, 5);
  w.build();
  const b = body(-1, 0, 0); b.grounded = true;
  for (let i = 0; i < 120; i++) { b.vx = 2; b.vy -= 0.16; w.moveBody(b, 1 / 60); }
  check(out, '0.4 m kerb climbed, 0.5 m ledge not', Math.abs(b.y - 0.4) < 1e-9 && Math.abs(b.x - (1 - R)) < 1e-3, `x ${b.x.toFixed(3)} y ${b.y}`);
  const c = body(-1, 0, 0); c.grounded = true;
  for (let i = 0; i < 120; i++) { c.vx = -2; c.vy -= 0.16; w.moveBody(c, 1 / 60); }
  check(out, 'no step-up without head room (blocked by the step)', c.y === 0 && Math.abs(c.x - (-3.2 + R)) < 1e-3, `x ${c.x.toFixed(3)} y ${c.y}`);
  const j = body(-3, 0, 0); j.vy = 6; let top = 0;
  for (let i = 0; i < 30; i++) { j.vy -= 9.81 / 60; w.moveBody(j, 1 / 60); top = Math.max(top, j.y + j.height); }
  check(out, 'ceiling stops a jump', top <= 2 && top > 1.99, top.toFixed(4));
  const s = body(3, 0.15, 3); w.moveBody(s, 1 / 60);
  check(out, 'spawn slightly inside the floor is lifted out', s.y === 0.4 && s.x === 3 && s.z === 3, `y ${s.y}`);
  return out;
};

function bruteRay(w, ox, oy, oz, dx, dy, dz, max, mask) {
  let best = max, bi = -1, ex = 0;
  const o = [ox, oy, oz], d = [dx, dy, dz];
  for (let i = 0; i < w.count; i++) {
    if (!(w.flags[i] & mask)) continue;
    let tn = -Infinity, tf = Infinity;
    for (let a = 0; a < 3; a++) {
      const lo = w.box[i * 6 + a], hi = w.box[i * 6 + 3 + a];
      if (d[a] === 0) { if (o[a] <= lo || o[a] >= hi) { tn = Infinity; } continue; }
      const p = (lo - o[a]) / d[a], q = (hi - o[a]) / d[a];
      tn = Math.max(tn, Math.min(p, q)); tf = Math.min(tf, Math.max(p, q));
    }
    if (tn < tf && tn >= 0 && tn < best) { best = tn; bi = i; ex = tf - tn; }
  }
  return { t: best, i: bi, th: ex };
}

tests.raycast = (n = 5000) => {
  const r = new Rng(3), out = [], h = {};
  for (const [filter, mask] of [['bullets', 2], ['sight', 4], ['walk', 1]]) {
    let bad = 0, hits = 0, badN = 0, badL = 0;
    for (let i = 0; i < n; i++) {
      const ox = r.range(-18, 18), oy = r.range(-1, 6), oz = r.range(-14, 14);
      let dx = r.gauss(), dy = r.gauss() * 0.4, dz = r.gauss();
      if (i % 10 === 0) { dx = 0; dy = 0; dz = r.sign(); } else if (i % 10 === 1) { dy = -1; dx = dz = 0; } else if (i % 10 === 2) { dz = 0; }
      const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      const max = r.range(1, 45);
      const got = world.raycast(ox, oy, oz, dx, dy, dz, max, h, filter), b = bruteRay(world, ox, oy, oz, dx, dy, dz, max, mask);
      if (got !== (b.i >= 0) || Math.abs(h.t - b.t) > 1e-6 || (got && h.box === b.i && Math.abs(h.thickness - b.th) > 1e-6)) bad++;
      if (got) {
        hits++;
        if (h.nx * dx + h.ny * dy + h.nz * dz >= 0 || Math.abs(h.nx) + Math.abs(h.ny) + Math.abs(h.nz) !== 1) badN++;
      }
      if (filter === 'sight' && max > 1e-3 && world.losClear(ox, oy, oz, ox + dx * max, oy + dy * max, oz + dz * max) === got) badL++;
    }
    check(out, `raycast '${filter}' = brute force on ${n} rays`, bad === 0 && badN === 0 && badL === 0, `mismatches ${bad}, bad normals ${badN}, los mismatches ${badL}, hits ${hits}`);
  }
  const p = {};
  world.raycast(6, 1.5, 3.7, -1, 0, 0, 5, p, 'sight'); const a = p.t;
  world.raycast(6, 1.5, 3.7, -1, 0, 0, 5, p, 'bullets');
  check(out, 'glass: transparent for sight, solid for bullets, thickness reported', Math.abs(a - 1.85) < 1e-9 && p.mat === 'glass' && Math.abs(p.thickness - 0.05) < 1e-9, `${p.mat} ${p.thickness.toFixed(3)}`);
  return out;
};

/** Walks a body along a path the way a careless controller would. Returns seconds or -1. */
function followPath(ax, ay, az, path, dt = 1 / 60) {
  const b = body(ax, ay, az); b.grounded = true;
  let i = 0, t = 0;
  while (i < path.length && t < 60) {
    const p = path[i], dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz);
    if (d < 0.2 && Math.abs(p.y - b.y) < 1) { i++; continue; }
    b.height = p.crouch || (i && path[i - 1].crouch) || !world.canStand(b.x, b.y, b.z, R, STAND) ? CROUCH : STAND;
    b.vx = (dx / d) * 3.5; b.vz = (dz / d) * 3.5; b.vy -= 9.81 * dt;
    world.moveBody(b, dt); t += dt;
  }
  return i >= path.length ? t : -1;
}

tests.nav = (n = 400) => {
  const r = new Rng(11), out = [], path = [], st = nav.debugStats();
  let fail = 0, walkFail = 0, stairs = 0, pts = 0, len = 0, ms = 0;
  const failed = [];
  for (let i = 0; i < n; i++) {
    const a = nav.randomPoint(r), b = nav.randomPoint(r);
    const t0 = performance.now();
    const ok = nav.findPath(a.x, a.y, a.z, b.x, b.y, b.z, path);
    ms += performance.now() - t0;
    if (!ok) { fail++; continue; }
    if (Math.abs(a.y - b.y) > 2) stairs++;
    pts += path.length;
    let px = a.x, pz = a.z; for (const p of path) { len += Math.hypot(p.x - px, p.z - pz); px = p.x; pz = p.z; }
    const t = followPath(a.x, a.y, a.z, path);
    if (t < 0) { walkFail++; failed.push([a, b, path.map((p) => [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)])]); }
  }
  window.lastNavFailures = failed;
  check(out, `paths between ${n} random pairs`, fail === 0, `missing ${fail}, between storeys ${stairs}, avg corners ${(pts / n).toFixed(1)}, avg length ${(len / n).toFixed(1)} m, avg ${(ms / n).toFixed(3)} ms, max ${st.maxPathMs.toFixed(2)} ms`);
  check(out, 'a body can physically walk every one of them', walkFail === 0, `stuck ${walkFail}`);
  check(out, 'nav build', st.buildMs < 400, JSON.stringify(st, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
  // Cover really hides.
  let cov = 0, exposed = 0, cms = 0; const c = {};
  for (let i = 0; i < 300; i++) {
    const a = nav.randomPoint(r), t = nav.randomPoint(r);
    const t0 = performance.now();
    const ok = nav.coverPoint(a.x, a.y, a.z, t.x, t.y + 1.62, t.z, 14, c);
    cms += performance.now() - t0;
    if (!ok) continue;
    cov++;
    if (world.losClear(t.x, t.y + 1.62, t.z, c.x, c.y + (c.crouch ? 1.08 : 1.68), c.z)) exposed++;
  }
  check(out, 'coverPoint hides from the threat', cov > 270 && exposed === 0, `found ${cov}/300, exposed ${exposed}, avg ${(cms / 300).toFixed(3)} ms`);
  // Crawl gap: the way under the beam must be known as a crouch passage.
  check(out, 'crouch-only cells are flagged', st.crouchNodes > 0, st.crouchNodes);
  return out;
};

/** Timing on a synthetic 45 x 45 m map with two storeys and hundreds of boxes. */
tests.bigMap = () => {
  const out = [], w = new World(), r = new Rng(5);
  w.addBox(-23, -0.5, -23, 23, 0, 23);
  for (let gx = -23; gx < 23; gx += 5.75) for (let gz = -23; gz < 23; gz += 5.75) if (r.next() < 0.7) w.addBox(gx, 3, gz, gx + 5.75, 3.2, gz + 5.75);
  for (let i = 0; i < 700; i++) { const x = r.range(-22, 22), z = r.range(-22, 22), l = r.range(0.4, 3), t = r.range(0.1, 0.6), y = r.next() < 0.3 ? 3.2 : 0; if (r.next() < 0.5) w.addBox(x, y, z, x + l, y + r.range(0.5, 2.8), z + t); else w.addBox(x, y, z, x + t, y + r.range(0.5, 2.8), z + l); }
  for (let i = 0; i < 16; i++) w.addBox(0 + i * 0.28, 0, 10, 0.28 + i * 0.28, (i + 1) * 0.2, 12);
  const t0 = performance.now(); w.build(); const tb = performance.now() - t0;
  const n = new NavGrid(w, { min: [-23, -0.5, -23], max: [23, 7, 23] }).build(), st = n.debugStats();
  const h = {}, N = 200000, o = new Float64Array(N * 6);
  for (let i = 0; i < N; i++) { const a = r.range(0, 7); o[i * 6] = r.range(-22, 22); o[i * 6 + 1] = r.range(0.5, 2.5); o[i * 6 + 2] = r.range(-22, 22); const p = r.range(-0.2, 0.2); o[i * 6 + 3] = Math.cos(a) * Math.cos(p); o[i * 6 + 4] = Math.sin(p); o[i * 6 + 5] = Math.sin(a) * Math.cos(p); }
  let t1 = performance.now(), hits = 0;
  for (let i = 0; i < N; i++) if (w.raycast(o[i * 6], o[i * 6 + 1], o[i * 6 + 2], o[i * 6 + 3], o[i * 6 + 4], o[i * 6 + 5], 60, h)) hits++;
  const rayUs = ((performance.now() - t1) / N) * 1000;
  const b = body(0.5, 0, -0.5); b.grounded = true;
  t1 = performance.now();
  for (let i = 0; i < 100000; i++) { if (i % 60 === 0) { const a = r.range(0, 7); b.dx = Math.cos(a) * 5; b.dz = Math.sin(a) * 5; } b.vx = b.dx; b.vz = b.dz; b.vy -= 0.08; w.moveBody(b, 1 / 120); }
  const moveUs = (performance.now() - t1) / 100;
  const path = []; let ok = 0; t1 = performance.now();
  for (let i = 0; i < 200; i++) { const a = n.randomPoint(r), c = n.randomPoint(r); if (n.findPath(a.x, a.y, a.z, c.x, c.y, c.z, path)) ok++; }
  const pathMs = (performance.now() - t1) / 200;
  check(out, 'world build', tb < 50, `${w.count} boxes in ${tb.toFixed(2)} ms`);
  check(out, 'nav build on 46 x 46 m, 2 storeys < 400 ms', st.buildMs < 400, `${st.buildMs.toFixed(0)} ms, ${st.nodes} nodes, ${st.links} links, main ${st.mainSize}`);
  check(out, 'raycast time', rayUs < 3, `${rayUs.toFixed(3)} us (${hits} hits of ${N})`);
  check(out, 'moveBody time', moveUs < 6, `${moveUs.toFixed(3)} us`);
  check(out, 'findPath time', ok === 200, `${pathMs.toFixed(3)} ms avg, ${st.maxPathMs.toFixed(2)} ms max, ${ok}/200 found`);
  return out;
};

tests.tables = () => { const out = []; check(out, 'every weapon class has bot tables', missingClasses().length === 0, missingClasses()); return out; };

window.runTests = (only) => {
  const all = [];
  for (const k in tests) if (!only || only === k) { try { all.push(...tests[k]()); } catch (e) { all.push({ name: k, ok: false, info: e.stack }); } }
  document.getElementById('log').textContent = all.map((t) => `${t.ok ? 'PASS' : 'FAIL'}  ${t.name}  -  ${t.info}`).join('\n');
  return { pass: all.filter((t) => t.ok).length, fail: all.filter((t) => !t.ok).length, list: all };
};
window.tests = tests;

// -------------------------------------------------------------------------------- stub actor + sim

class StubActor {
  constructor(id, team, weapon) {
    this.id = id; this.team = team; this.alive = true; this.hp = 100;
    this.body = body(0, 0, 0);
    this.yaw = 0; this.pitch = 0; this.crouch = 0; this.lean = 0;
    this.primary = weapon;
    this.throwable = { type: 'frag', count: 0 };
    this.cmd = { mx: 0, mz: 0, yaw: 0, pitch: 0, jump: false, crouch: false, sprint: false, walk: false, lean: 0, fire: false, ads: false, reload: false, slot: 0, melee: false, throwing: false };
    this.kills = 0; this.deaths = 0; this.shots = 0; this.hits = 0; this.dist = 0; this.steps = 0; this.respawnT = 0; this.trail = [];
  }
  give(id) {
    const def = WEAPONS[id];
    this.guns = this.guns || {};
    if (!this.guns[def.slot] || this.guns[def.slot].id !== id) this.guns[def.slot] = { id, def, ammo: def.mag, reserve: def.reserve, state: 'draw', mode: def.modes[0], t: def.draw, cool: 0, held: false };
    this.weapon = this.guns[def.slot];
    this.weapon.state = 'draw'; this.weapon.t = def.draw;
  }
  spawn(p, yaw) {
    const b = this.body;
    b.x = p.x; b.y = p.y; b.z = p.z; b.vx = b.vy = b.vz = 0; b.grounded = true;
    this.yaw = this.cmd.yaw = yaw; this.pitch = 0; this.hp = 100; this.alive = true; this.crouch = 0; this.lean = 0;
    this.guns = null; this.give('szpak'); this.give(this.primary);
    const T = ['frag', 'flash', 'smoke']; this.throwable.type = T[this.id % 3]; this.throwable.count = 2; this.heldThrow = false;
  }
  eyeY() { return this.body.y + 1.54 - 0.56 * this.crouch; }
}

class Sim {
  constructor({ n = 4, mode = 'duel', skill = 0.6, teams = false, seed = 1, real = false, weapons = ['sokol', 'jaskolka', 'puchacz', 'jastrzab', 'orlik', 'krogulec', 'kos', 'zuraw', 'orzel', 'dzieciol'] } = {}) {
    gameRng.s = seed >>> 0;
    this.rng = new Rng(seed + 100);
    this.smokes = [];
    this.env = {
      world, nav, actors: [], mode, time: 0,
      pois: [[-11, 0, -4], [-9, 0, 2], [0, 0, -8.5], [0, 0, 8], [9, 0, -4], [9, 0, 2], [6, 0, 8.5], [-10, 3, -7], [-7, 3, 2], [9, 3, -8], [8, 3, 0]].map(([x, y, z]) => ({ x, y, z })),
      isEnemy: (a, b) => a !== b && (!teams || a.team !== b.team),
      fx: { smokeBlocks: (ax, ay, az, bx, by, bz) => {
        let m = 0;
        for (const s of this.smokes) {
          const dx = bx - ax, dy = by - ay, dz = bz - az, l2 = dx * dx + dy * dy + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((s.x - ax) * dx + (s.y + 1 - ay) * dy + (s.z - az) * dz) / l2));
          m = Math.max(m, 1 - Math.hypot(ax + dx * t - s.x, ay + dy * t - s.y - 1, az + dz * t - s.z) / 3);
        }
        return Math.min(1, m * 2);
      } },
    };
    this.brains = []; this.nades = []; this.tracers = []; this.events = [];
    this.log = { time: 0, shots: 0, hits: 0, kills: 0, friendly: 0, throughSmoke: 0, throughMate: 0, melee: 0, reloads: 0, nades: { frag: 0, flash: 0, smoke: 0 }, states: {}, leanT: 0, crouchT: 0, sprintT: 0, idleT: 0, walls: 0, stuckMax: 0, thinkMs: 0, thinkFrames: 0, thinkMax: 0, firstContact: null, killDist: [], maxTurn: 0, upstairs: 0, overlap: 0, nan: 0, slot2: 0, blockedShots: 0, reaction: [] };
    for (let i = 0; i < n; i++) {
      const id = weapons[i % weapons.length], team = teams ? i % 2 : i;
      const a = real ? this.realActor(i, team, id) : new StubActor(i, team, id);
      this.env.actors.push(a);
      this.respawn(a);
      a.brain = new BotBrain(a, this.env, Array.isArray(skill) ? skill[i % skill.length] : skill);
      this.brains.push(a.brain);
    }
  }
  realActor(i, team, id) {
    const pistol = WEAPONS[id].slot === 2;
    const loadout = { primary: pistol ? 'sokol' : id, secondary: pistol ? id : 'szpak', sight: 'dot', suppressor: false, laser: false, light: false, throwable: ['frag', 'flash', 'smoke'][i % 3] };
    const a = new window.Actor(i, 'bot', { name: `B${i}`, color: '#000', team, loadout }, world, this);
    return Object.assign(a, { primary: id, kills: 0, deaths: 0, shots: 0, hits: 0, dist: 0, respawnT: 0 });
  }
  respawn(a) {
    let best = null, bs = -1;
    for (let k = 0; k < 24; k++) {
      const p = nav.randomPoint(this.rng);
      let s = 99;
      for (const o of this.env.actors) if (o !== a && o.alive && o.body) { let d = Math.hypot(o.body.x - p.x, o.body.z - p.z); if (world.losClear(p.x, p.y + 1.6, p.z, o.body.x, o.eyeY(), o.body.z)) d *= 0.3; s = Math.min(s, d); }
      if (s > bs) { bs = s; best = p; }
    }
    const yaw = this.rng.range(-3, 3);
    if (a instanceof StubActor) a.spawn(best, yaw); else { a.spawn(best.x, best.y, best.z, yaw); if (a.brain) a.brain.reset(); }
  }
  hurt(v, dmg, by) {
    if (!v.alive) return;
    v.hp -= dmg;
    this.brains[v.id].damaged(by);
    if (v.hp <= 0) {
      v.alive = false; v.deaths++; v.respawnT = 2.5; this.log.kills++;
      if (by && by !== v) { by.kills++; this.log.killDist.push(+Math.hypot(v.body.x - by.body.x, v.body.z - by.body.z).toFixed(1)); if (!this.env.isEnemy(by, v)) this.log.friendly++; }
    }
  }
  noise(x, y, z, l, src) { for (const b of this.brains) b.hear(x, y, z, l, src); }
  shoot(a) {
    const w = a.weapon, d = w.def, b = a.body, L = this.log, r = this.rng, h = {};
    const ox = b.x + Math.cos(a.yaw) * a.lean * LEAN_OFFSET, oz = b.z - Math.sin(a.yaw) * a.lean * LEAN_OFFSET, oy = a.eyeY() - 0.05;
    a.shots++; L.shots++; if (d.slot === 2) L.slot2++;
    const br = this.brains[a.id], tg = br.target;
    if (tg && this.env.fx.smokeBlocks(ox, oy, oz, tg.actor.body.x, tg.actor.eyeY(), tg.actor.body.z) > 0.6) L.throughSmoke++;
    let any = false;
    for (let p = 0; p < d.pellets; p++) {
      const sp = (d.spread + (a.adsT > 0.1 ? 0 : d.hip * 1.4) + Math.hypot(b.vx, b.vz) * 0.12) * DEG;
      const yaw = a.yaw + r.gauss() * sp * 0.5, pit = a.pitch + r.gauss() * sp * 0.5, c = Math.cos(pit);
      const dx = -Math.sin(yaw) * c, dy = Math.sin(pit), dz = -Math.cos(yaw) * c;
      world.raycast(ox, oy, oz, dx, dy, dz, 80, h);
      let t = h.t, v = null, head = false;
      for (const o of this.env.actors) {
        if (o === a || !o.alive) continue;
        const e = o.eyeY(), lx = Math.cos(o.yaw) * o.lean * LEAN_OFFSET, lz = -Math.sin(o.yaw) * o.lean * LEAN_OFFSET;
        const th = rayCapsule(ox, oy, oz, dx, dy, dz, o.body.x + lx, e, o.body.z + lz, o.body.x + lx, e + 0.05, o.body.z + lz, 0.12);
        const tb = rayCapsule(ox, oy, oz, dx, dy, dz, o.body.x, o.body.y + 0.25, o.body.z, o.body.x + lx * 0.7, e - 0.35, o.body.z + lz * 0.7, 0.17);
        if (th >= 0 && th < t) { t = th; v = o; head = true; }
        if (tb >= 0 && tb < t) { t = tb; v = o; head = false; }
      }
      if (v) { any = true; if (!this.env.isEnemy(a, v)) L.throughMate++; this.hurt(v, damageAt(d, t) * (head ? d.headMul : 1), a); }
      if (p < 3) this.tracers.push([ox, oy, oz, ox + dx * t, oy + dy * t, oz + dz * t, 0.12, v ? 1 : 0]);
      if (!v && h.t < 0.7) L.blockedShots++;
    }
    if (any) { a.hits++; L.hits++; }
    this.noise(b.x, b.y, b.z, 60, a);
  }
  throwItem(a) {
    const v = THROW_SPEED, c = Math.cos(a.pitch);
    this.nades.push({ type: a.throwable.type, by: a, t: THROWABLES[a.throwable.type].fuse, b: { x: a.body.x, y: a.eyeY() - 0.05, z: a.body.z, vx: -Math.sin(a.yaw) * c * v, vy: Math.sin(a.pitch) * v + THROW_LIFT, vz: -Math.cos(a.yaw) * c * v } });
    a.throwable.count--; this.log.nades[a.throwable.type]++;
  }
  boom(g) {
    const b = g.b, info = THROWABLES[g.type];
    if (g.type === 'smoke') { this.smokes.push({ x: b.x, y: b.y, z: b.z, t: info.life }); return; }
    for (const o of this.env.actors) {
      if (!o.alive) continue;
      const d = Math.hypot(o.body.x - b.x, o.body.y + 1 - b.y, o.body.z - b.z);
      if (d > info.radius || !world.losClear(b.x, b.y + 0.2, b.z, o.body.x, o.eyeY(), o.body.z)) continue;
      if (g.type === 'frag') this.hurt(o, info.dmg * (1 - d / info.radius), g.by);
      else { const off = Math.abs(wrapAngle(Math.atan2(-(b.x - o.body.x), -(b.z - o.body.z)) - o.yaw)); const k = (off < 1.2 ? 1 : 0.35) * (1 - d / info.radius / 1.3); if (o.blind !== undefined) o.blind = Math.max(o.blind, 3.6 * k); else this.brains[o.id].flashed(k); }
    }
    this.noise(b.x, b.y, b.z, 50, null);
  }
  tick(dt) {
    const env = this.env, L = this.log;
    env.time += dt; L.time = env.time;
    const t0 = performance.now();
    for (const b of this.brains) b.think(dt);
    const ms = performance.now() - t0; L.thinkMs += ms; L.thinkFrames++; L.thinkMax = Math.max(L.thinkMax, ms);
    for (const a of env.actors) {
      const c = a.cmd, b = a.body, br = this.brains[a.id];
      if (!a.alive) { a.respawnT -= dt; if (a.respawnT <= 0 && !this.noRespawn) this.respawn(a); continue; }
      if (![c.mx, c.mz, c.yaw, c.pitch, c.lean].every(Number.isFinite)) L.nan++;
      L.maxTurn = Math.max(L.maxTurn, Math.abs(c.yaw - a.yaw) / dt);
      a.yaw = c.yaw; a.pitch = c.pitch;
      let wantC = c.crouch ? 1 : 0;
      if (!wantC && a.crouch > 0 && !world.canStand(b.x, b.y, b.z, R, STAND)) wantC = 1;
      a.crouch = approach(a.crouch, wantC, dt * 4.5); b.height = STAND - (STAND - CROUCH) * a.crouch;
      a.lean = damp(a.lean, c.lean, 10, dt);
      a.adsT = c.ads ? Math.min(1, (a.adsT || 0) + dt / a.weapon.def.ads) : 0;
      const sp = (c.sprint ? 5.6 : c.walk ? 1.7 : 3.5) * (1 - 0.5 * a.crouch) * (c.ads ? 0.65 : 1);
      const l = Math.max(1, Math.hypot(c.mx, c.mz)), s = Math.sin(a.yaw), k = Math.cos(a.yaw);
      const wx = ((c.mx * k - c.mz * s) / l) * sp, wz = ((-c.mx * s - c.mz * k) / l) * sp;
      b.vx = damp(b.vx, wx, 10, dt); b.vz = damp(b.vz, wz, 10, dt);
      if (c.jump && b.grounded) { b.vy = 4.4; b.grounded = false; }
      b.vy -= 9.81 * dt;
      const ox = b.x, oz = b.z;
      world.moveBody(b, dt);
      const m = Math.hypot(b.x - ox, b.z - oz); a.dist += m; a.steps += m;
      const v = m / dt;
      if (a.steps > (c.sprint ? 1.2 : 0.8)) { a.steps = 0; this.noise(b.x, b.y, b.z, c.sprint ? 13 : v < 2 ? 3 : 7, a); }
      if (b.hitWall) L.walls += dt;
      const st = STATE_NAMES[br.state]; L.states[st] = (L.states[st] || 0) + dt;
      if (Math.abs(a.lean) > 0.3) L.leanT += dt; if (a.crouch > 0.5) L.crouchT += dt; if (c.sprint) L.sprintT += dt; if (b.y > 2.5) L.upstairs += dt;
      L.stuckMax = Math.max(L.stuckMax, br.stuck);
      if (br.target && L.firstContact === null) L.firstContact = +env.time.toFixed(2);
      // Weapon state machine.
      if (c.slot && a.guns[c.slot] && a.guns[c.slot] !== a.weapon) a.give(a.guns[c.slot].id);
      const w = a.weapon, d = w.def;
      w.cool -= dt;
      if (w.state !== 'idle') { w.t -= dt; if (w.t <= 0) { if (w.state === 'reload') { const n = Math.min(d.mag - w.ammo, w.reserve); w.ammo += n; w.reserve -= n; } w.state = 'idle'; } }
      if (c.reload && w.state === 'idle' && w.ammo < d.mag && w.reserve > 0) { w.state = 'reload'; w.t = d.reload.tactical ? (w.ammo ? d.reload.tactical : d.reload.empty) : d.reload.start + d.reload.end + d.reload.shell * (d.mag - w.ammo); L.reloads++; this.noise(b.x, b.y, b.z, 7, a); }
      const trig = c.fire && (w.mode === 'auto' || !w.held);
      w.held = c.fire;
      if (trig && w.state === 'idle' && w.cool <= 0 && w.ammo > 0) { w.ammo--; w.cool = 60 / d.rpm; if (d.cycle) { w.state = 'cycle'; w.t = d.cycleTime; } this.shoot(a); }
      if (c.melee) { L.melee++; for (const o of env.actors) if (o !== a && o.alive && Math.hypot(o.body.x - b.x, o.body.z - b.z) < 1.7) this.hurt(o, 60, a); }
      if (c.throwing) a.heldThrow = true; else if (a.heldThrow) { a.heldThrow = false; if (a.throwable.count > 0) this.throwItem(a); }
    }
    this.flyAndFade(dt);
  }
  flyAndFade(dt) {
    for (let i = this.nades.length - 1; i >= 0; i--) {
      const g = this.nades[i], b = g.b, h = {};
      g.t -= dt; b.vy -= 9.81 * dt;
      const v = Math.hypot(b.vx, b.vy, b.vz);
      if (v > 0.05 && world.raycast(b.x, b.y, b.z, b.vx / v, b.vy / v, b.vz / v, v * dt + 0.04, h)) { const n = b.vx * h.nx + b.vy * h.ny + b.vz * h.nz; b.vx = (b.vx - 1.4 * n * h.nx) * 0.6; b.vy = (b.vy - 1.4 * n * h.ny) * 0.6; b.vz = (b.vz - 1.4 * n * h.nz) * 0.6; } else { b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; }
      if (g.t <= 0) { this.boom(g); this.nades.splice(i, 1); }
    }
    for (let i = this.smokes.length - 1; i >= 0; i--) if ((this.smokes[i].t -= dt) <= 0) this.smokes.splice(i, 1);
    for (let i = this.tracers.length - 1; i >= 0; i--) if ((this.tracers[i][6] -= dt) <= 0) this.tracers.splice(i, 1);
  }
  run(seconds, dt = 1 / 120) { const n = Math.round(seconds / dt); for (let i = 0; i < n; i++) this.tick(dt); return this.report(); }
  report() {
    const L = this.log, t = L.time * this.env.actors.length || 1, pc = (v) => +((v / t) * 100).toFixed(1);
    const st = {}; for (const k in L.states) st[k] = pc(L.states[k]);
    return {
      time: +L.time.toFixed(1), kills: L.kills, shots: L.shots, acc: +(L.hits / Math.max(1, L.shots)).toFixed(3), friendlyKills: L.friendly, throughMate: L.throughMate, throughSmoke: L.throughSmoke,
      melee: L.melee, reloads: L.reloads, slot2: L.slot2, nades: L.nades, statesPct: st, leanPct: pc(L.leanT), crouchPct: pc(L.crouchT), sprintPct: pc(L.sprintT), upstairsPct: pc(L.upstairs), wallPct: pc(L.walls),
      speed: +(this.env.actors.reduce((s, a) => s + a.dist, 0) / t).toFixed(2), stuckMax: L.stuckMax, firstContact: L.firstContact, thinkAvgMs: +(L.thinkMs / L.thinkFrames).toFixed(4), thinkMaxMs: +L.thinkMax.toFixed(2),
      maxTurnRadS: +L.maxTurn.toFixed(1), blockedShots: L.blockedShots, nan: L.nan, killDist: L.killDist.slice(0, 20), score: this.env.actors.map((a) => `${a.primary}:${a.kills}/${a.deaths} ${(a.hits / Math.max(1, a.shots)).toFixed(2)}`),
    };
  }
}
/** Runs a sim and measures how human the output looks: reaction, jitter, flips. */
window.measure = (opt, T = 200, dt = 1 / 120) => {
  const s = newSim(opt), st = {}, prev = {}, react = [];
  let wish = 0, lean = 0, states = 0, crouch = 0, alive = 0, fireFlip = 0;
  for (let i = 0; i < T / dt; i++) {
    s.tick(dt);
    for (const a of s.env.actors) {
      const br = s.brains[a.id], c = a.cmd, t = s.env.time;
      if (!a.alive) { st[a.id] = null; prev[a.id] = null; continue; }
      alive += dt;
      const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), wx = c.mx * cy - c.mz * sy, wz = -c.mx * sy - c.mz * cy, l = Math.hypot(wx, wz);
      const p = prev[a.id];
      if (p) {
        if (l > 0.5 && p.l > 0.5 && (wx * p.wx + wz * p.wz) / (l * p.l) < 0.3) wish++;
        if (c.lean !== p.lean) lean++;
        if (br.state !== p.state) states++;
        if (c.crouch !== p.crouch) crouch++;
        if (c.fire !== p.fire) fireFlip++;
      }
      prev[a.id] = { wx, wz, l, lean: c.lean, state: br.state, crouch: c.crouch, fire: c.fire };
      const any = br.mems.find((m) => m.visible), q = st[a.id];
      if (any) {
        if (!q || (q.end && t - q.end > 1.5)) st[a.id] = { t0: t, shots: a.shots };
        else { q.end = 0; if (!q.done && a.shots > q.shots) { q.done = 1; react.push(+(t - q.t0).toFixed(3)); } }
      } else if (q && !q.end) q.end = t;
    }
  }
  react.sort((a, b) => a - b);
  const Q = (f) => react[Math.floor(f * (react.length - 1))], m = (v) => +((v / alive) * 60).toFixed(1), r = s.report();
  return { firstShot: { n: react.length, min: Q(0), p25: Q(0.25), med: Q(0.5), p75: Q(0.75) }, perMinute: { wish: m(wish), lean: m(lean), states: m(states), crouch: m(crouch), kills: +(r.kills / (T / 60)).toFixed(1) }, acc: r.acc, states: r.statesPct, stuckMax: r.stuckMax, wallPct: r.wallPct, nan: r.nan, think: r.thinkAvgMs, friendly: r.friendlyKills, smoke: r.throughSmoke, nades: r.nades, melee: r.melee };
};
window.Sim = Sim;

/** The same fight with the real Actor (js/game/actor.js) and the shot model of the game loop. */
class RealSim extends Sim {
  onEquip() {} onJump() {} onReloadEnd() {} onShell() {} onCycle() {} onMode() {} onThrow() {}
  onMantle() { this.log.mantles = (this.log.mantles || 0) + 1; }
  onDry() { this.log.dry = (this.log.dry || 0) + 1; }
  onReload() { this.log.reloads++; }
  onMelee() { this.log.melee++; }
  onLand(a, v) { this.noise(a.body.x, a.body.y, a.body.z, 6 + v * 2, a); }
  onStep(a, l) { if (l > 0.12) this.noise(a.body.x, a.body.y, a.body.z, 13 * l, a); }
  onMeleeHit(a) {
    for (const o of this.env.actors) {
      if (o === a || !o.alive || !this.env.isEnemy(a, o)) continue;
      const dx = o.body.x - a.body.x, dz = o.body.z - a.body.z, d = Math.hypot(dx, dz);
      if (d < 1.7 && (-Math.sin(a.yaw) * dx - Math.cos(a.yaw) * dz) / d > 0.62) { this.hurt(o, 60, a); return; }
    }
  }
  onThrowRelease(a, type) {
    const c = Math.cos(a.pitch), dx = -Math.sin(a.yaw) * c, dy = Math.sin(a.pitch), dz = -Math.cos(a.yaw) * c, e = a.eye({});
    this.nades.push({ type, by: a, t: THROWABLES[type].fuse, b: { x: e.x + dx * 0.35, y: e.y + dy * 0.35, z: e.z + dz * 0.35, vx: dx * 13.5 + a.body.vx * 0.6, vy: dy * 13.5 + 2.6, vz: dz * 13.5 + a.body.vz * 0.6 } });
    this.log.nades[type]++;
  }
  onShot(a) {
    // Lend the stub's shot routine the angles and the cone the round really leaves with.
    const { yaw, pitch } = a, w = a.weapon, def = w.def, b = a.body, vx = b.vx, vz = b.vz;
    a.yaw = yaw + a.recoilY; a.pitch = pitch + a.recoilP; a.adsT = 1; b.vx = b.vz = 0;
    w.def = { ...def, spread: a.spread() / DEG };
    this.shoot(a);
    w.def = def; a.yaw = yaw; a.pitch = pitch; b.vx = vx; b.vz = vz;
  }
  tick(dt) {
    const env = this.env, L = this.log;
    env.time += dt; L.time = env.time;
    const t0 = performance.now();
    for (const b of this.brains) if (b.actor.alive) b.think(dt);
    const ms = performance.now() - t0; L.thinkMs += ms; L.thinkFrames++; L.thinkMax = Math.max(L.thinkMax, ms);
    for (const a of env.actors) {
      const b = a.body, br = a.brain, c = a.cmd;
      if (!a.alive) { a.respawnT -= dt; if (a.respawnT <= 0 && !this.noRespawn) this.respawn(a); continue; }
      if (![c.mx, c.mz, c.yaw, c.pitch, c.lean].every(Number.isFinite)) L.nan++;
      const ox = b.x, oz = b.z, n = Math.max(1, Math.ceil(dt / 0.0168));
      for (let k = 0; k < n; k++) { a.step(dt / n); c.reload = false; c.slot = 0; c.melee = false; c.throwing = false; }
      a.dist += Math.hypot(b.x - ox, b.z - oz);
      if (b.hitWall) L.walls += dt;
      const st = STATE_NAMES[br.state]; L.states[st] = (L.states[st] || 0) + dt;
      if (Math.abs(a.lean) > 0.3) L.leanT += dt; if (a.crouch > 0.5) L.crouchT += dt; if (a.sprint > 0.5) L.sprintT += dt; if (b.y > 2.5) L.upstairs += dt;
      L.stuckMax = Math.max(L.stuckMax, br.stuck);
      if (br.target && L.firstContact === null) L.firstContact = +env.time.toFixed(2);
    }
    this.flyAndFade(dt);
  }
}
window.newSim = (o) => (window.sim = o && o.real ? new RealSim(o) : new Sim(o));
window.step = (s = 0.1, dt = 1 / 120) => window.sim.run(s, dt);

// ------------------------------------------------------------------------------------ bot scenarios

const place = (s, i, x, y, z, yaw = 0) => { const a = s.env.actors[i], b = a.body; b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; b.grounded = true; a.yaw = a.cmd.yaw = yaw; s.brains[i].reset(); s.brains[i].wasAlive = true; };
const freeze = (s, i) => { const br = s.brains[i], a = s.env.actors[i], x = a.body.x, z = a.body.z; br.think = () => { const c = a.cmd; c.mx = c.mz = 0; c.fire = c.reload = c.melee = c.throwing = c.crouch = c.sprint = c.ads = false; c.lean = 0; c.slot = 0; a.body.x = x; a.body.z = z; }; };

window.botTests = {
  peek() {
    const out = [], s = newSim({ n: 2, seed: 5 }), r = new Rng(77), a = s.env.actors[0], br = s.brains[0];
    let plans = 0, hiddenIn = 0, visOut = 0, needLean = 0, tall = 0, tried = 0, blockedOut = 0;
    for (let i = 0; i < 1500; i++) {
      const p = nav.randomPoint(r), q = nav.randomPoint(r);
      if (Math.abs(p.y - q.y) > 1 || Math.hypot(p.x - q.x, p.z - q.z) > 14 || world.losClear(p.x, p.y + 1.54, p.z, q.x, q.y + 1.45, q.z)) continue;
      tried++;
      place(s, 0, p.x, p.y, p.z);
      if (!br._planPeek({ x: q.x, y: q.y, z: q.z })) continue;
      if (br.peekTall) { tall++; continue; }
      plans++;
      if (!world.losClear(br.inX, p.y + 1.54, br.inZ, q.x, q.y + 1.45, q.z)) hiddenIn++;
      const yaw = Math.atan2(-(q.x - br.outX), -(q.z - br.outZ));
      const lx = Math.cos(yaw) * br.peekSide * LEAN_OFFSET, lz = -Math.sin(yaw) * br.peekSide * LEAN_OFFSET;
      if (world.losClear(br.outX + lx, p.y + 1.5, br.outZ + lz, q.x, q.y + 1.45, q.z)) visOut++;
      if (!world.losClear(br.outX, p.y + 1.54, br.outZ, q.x, q.y + 1.45, q.z)) needLean++;
      if (!world.canStand(br.outX, p.y, br.outZ, R, STAND)) blockedOut++;
    }
    check(out, 'peek: starts hidden, leaning out sees the spot, out position is free', plans > 40 && hiddenIn === plans && visOut / plans > 0.97 && blockedOut === 0, `${plans} plans of ${tried} hidden pairs, hidden ${hiddenIn}, sees ${visOut}, body still behind cover ${needLean}, blocked ${blockedOut}`);
    return out;
  },
  smoke() {
    const out = [];
    for (const smoke of [false, true]) {
      const s = newSim({ n: 2, seed: 6, skill: 0.8, weapons: ['sokol'] });
      place(s, 0, 0, 0, 9, 0); place(s, 1, 0, 0, 2.6, Math.PI); freeze(s, 1);
      s.env.actors[1].hp = 1e9; s.env.actors[0].throwable.count = 0;
      if (smoke) s.smokes.push({ x: 0, y: 0, z: 5.8, t: 99 });
      s.run(1.6);
      const shots = s.env.actors[0].shots;
      check(out, smoke ? 'holds fire while smoke hides the target' : 'fires at the same target without smoke', smoke ? s.log.throughSmoke === 0 && shots === 0 : shots > 2, `shots ${shots}`);
    }
    return out;
  },
  mate() {
    const out = [], s = newSim({ n: 4, teams: true, mode: 'teams', seed: 8, skill: 0.8, weapons: ['sokol'] });
    // 0 shoots at 1; 2 is a friend standing exactly between them; 3 is parked away.
    place(s, 0, 0, 0, 9.4, 0); place(s, 1, 0, 0, 3, Math.PI); place(s, 2, 0, 0, 6.5, 0); place(s, 3, -11, 3, -9);
    for (const i of [1, 2, 3]) { freeze(s, i); s.env.actors[i].hp = 1e9; }
    s.env.actors[0].throwable.count = 0;
    s.run(6);
    check(out, 'never shoots through a friend, moves until the lane is open', s.log.throughMate === 0 && s.env.actors[0].shots > 0, `shots ${s.env.actors[0].shots}, on friend ${s.log.throughMate}, friend hp ${s.env.actors[2].hp === 1e9}`);
    return out;
  },
  hearing() {
    const out = [], s = newSim({ n: 2, seed: 9 });
    place(s, 0, -9, 0, 1, 0); place(s, 1, 10, 0, 1, 0); freeze(s, 1);
    const b = s.brains[0];
    b.hear(10, 0, 1, 60, s.env.actors[1]);
    const m = b._mem(s.env.actors[1]);
    check(out, 'hears a gunshot 19 m away with a position error', s.env.time - m.t < 0.01 && Math.hypot(m.x - 10, m.z - 1) > 0.01, `error ${Math.hypot(m.x - 10, m.z - 1).toFixed(1)} m`);
    m.t = -1e9; b.hear(10, 0, 1, 4, s.env.actors[1]);
    check(out, 'does not hear quiet steps at that distance', m.t < 0);
    s.run(6);
    b.hear(10, 0, 1, 60, s.env.actors[1]); s.run(1);
    check(out, 'reacts to the sound', b.state !== 0, STATE_NAMES[b.state]);
    b.damaged(s.env.actors[1]); b.damaged(null); b.flashed(1); b.suppressed(0.5); s.run(0.5);
    check(out, 'hooks accept null and leave finite output', Number.isFinite(s.env.actors[0].cmd.yaw + s.env.actors[0].cmd.pitch));
    return out;
  },
  unknownObstacles() {
    // Boxes the nav grid knows nothing about, right on the routes: bots must still get around.
    const out = [], w = new World(), bo = buildLevel(w), n2 = new NavGrid(w, bo, 0.5).build(), r = new Rng(12);
    let added = 0;
    for (let i = 0; i < 400 && added < 14; i++) { const p = n2.randomPoint(r); if (w.canStand(p.x, p.y, p.z, 1.15, 1.5)) { w.addBox(p.x - 0.3, p.y, p.z - 0.3, p.x + 0.3, p.y + 1.5, p.z + 0.3, 'wood'); added++; } }
    w.build();
    const s = newSim({ n: 4, seed: 13 });
    s.env.world = w; s.env.nav = n2; s.env.isEnemy = () => false;
    const keep = world.moveBody; world.moveBody = (b, dt) => w.moveBody(b, dt);
    let worst = 0;
    const last = s.env.actors.map((a) => ({ x: a.body.x, z: a.body.z, t: 0 }));
    try {
      for (let i = 0; i < 120 * 120; i++) {
        s.tick(1 / 120);
        s.env.actors.forEach((a, k) => { const l = last[k]; if (Math.hypot(a.body.x - l.x, a.body.z - l.z) > 1.5) { l.x = a.body.x; l.z = a.body.z; l.t = s.env.time; } else worst = Math.max(worst, s.env.time - l.t); });
      }
    } finally { world.moveBody = keep; }
    check(out, `patrols past ${added} obstacles missing from the nav grid`, worst < 9, `longest time within 1.5 m: ${worst.toFixed(1)} s, speed ${s.report().speed} m/s, stuckMax ${s.log.stuckMax}`);
    return out;
  },
  rounds(count = 24) {
    const out = [];
    for (const n of [2, 3, 4]) {
      const T = [], first = []; let open = 0; const wins = new Array(n).fill(0);
      for (let k = 0; k < count; k++) {
        const s = newSim({ n, seed: 100 * n + k, skill: 0.6, weapons: ['sokol'] });
        s.noRespawn = true;
        while (s.env.time < 150 && s.env.actors.filter((a) => a.alive).length > 1) s.tick(1 / 60);
        if (s.env.time >= 150) open++; else { T.push(s.env.time); const w = s.env.actors.findIndex((a) => a.alive); if (w >= 0) wins[w]++; }
        first.push(s.log.firstContact || 0);
      }
      T.sort((a, b) => a - b); first.sort((a, b) => a - b);
      check(out, `${n} players, last one standing: every round ends`, open === 0, `rounds ${count}, median ${T[T.length >> 1].toFixed(0)} s, longest ${T[T.length - 1].toFixed(0)} s, first contact median ${first[count >> 1].toFixed(1)} s, unfinished ${open}, wins ${wins}`);
    }
    return out;
  },
  skill() {
    const out = [], s = newSim({ n: 2, seed: 31, skill: [0.1, 0.95], weapons: ['sokol'] });
    s.run(400);
    const [a, b] = s.env.actors;
    check(out, 'skill matters: 0.95 beats 0.1', b.kills > a.kills * 1.5, `${b.kills}:${a.kills}`);
    return out;
  },
  weapons() {
    const out = [], bad = [];
    for (const id in WEAPONS) {
      const s = newSim({ n: 2, seed: 41, skill: 0.7, weapons: [id] });
      s.run(100);
      const r = s.report();
      if (!r.shots || !r.kills || !r.reloads || r.nan) bad.push(id);
      out.info = `${out.info || ''}${id} ${r.kills}k/${r.shots}s `;
    }
    const list = [];
    check(list, 'bots can use every weapon (shoot, kill, reload)', bad.length === 0, bad.join() || out.info);
    return list;
  },
  budget() {
    const out = [], s = newSim({ n: 10, mode: 'ffa', seed: 51, skill: 0.6 });
    s.run(20); s.log.thinkMs = 0; s.log.thinkFrames = 0; s.log.thinkMax = 0; s.run(120);
    const avg = s.log.thinkMs / s.log.thinkFrames;
    check(out, '10 fighting bots < 1 ms per frame at 120 fps', avg < 1, `avg ${avg.toFixed(4)} ms, worst frame ${s.log.thinkMax.toFixed(2)} ms`);
    return out;
  },
};
window.runBotTests = (only) => {
  const all = [];
  for (const k in window.botTests) if (!only || only === k) { try { all.push(...window.botTests[k]()); } catch (e) { all.push({ name: k, ok: false, info: e.stack }); } }
  return `${all.filter((t) => t.ok).length}/${all.length}\n` + all.map((t) => `${t.ok ? 'PASS' : 'FAIL'}  ${t.name}  -  ${t.info}`).join('\n');
};

// ------------------------------------------------------------------------------------ 2D view

const cv = document.getElementById('map'), g = cv.getContext('2d');
const SC = 21;
const COL = ['#c0392b', '#2471a3', '#1e8449', '#b9770e', '#7d3c98', '#117a65', '#922b21', '#515a5a', '#d35400', '#2e4053'];

window.shot = ({ showNav = false, trails = true } = {}) => {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#fbf8f0'; g.fillRect(0, 0, cv.width, cv.height);
  for (let floor = 0; floor < 2; floor++) {
    const ox = 14.4 * SC + floor * 29.4 * SC, oz = 11.5 * SC, base = floor * 3;
    const X = (x) => ox + x * SC, Z = (z) => oz + z * SC;
    g.fillStyle = '#444'; g.font = '13px Consolas'; g.fillText(floor ? 'pietro' : 'parter', X(-14), Z(-10.6));
    for (let i = 0; i < world.count; i++) {
      const k = i * 6, B = world.box, y0 = B[k + 1] - base, y1 = B[k + 4] - base;
      let c = null;
      if (Math.abs(y1) < 0.05) c = '#efe9da'; else if (y1 > 0.05 && y0 < 1.6 && y1 < 5.5) c = y1 > 1.7 && y0 < 0.5 ? '#6b665c' : y0 > 0.8 ? 'rgba(90,120,160,.35)' : `rgba(150,130,100,${0.25 + y1 * 0.3})`;
      if (!c || (floor === 1 && y1 < -0.05)) continue;
      g.fillStyle = c; g.fillRect(X(B[k]), Z(B[k + 2]), (B[k + 3] - B[k]) * SC, (B[k + 5] - B[k + 2]) * SC);
    }
    if (showNav) nav.debugNodes((x, y, z, cr, ti, ok) => { if (y < base - 1.5 || y > base + 1.5) return; g.fillStyle = !ok ? '#d22' : cr ? '#a0f' : ti ? '#e80' : '#2a7'; g.fillRect(X(x) - 1.5, Z(z) - 1.5, 3, 3); });
    const s = window.sim; if (!s) continue;
    for (const m of s.smokes) if (Math.abs(m.y - base) < 1.5) { g.fillStyle = 'rgba(120,120,120,.4)'; g.beginPath(); g.arc(X(m.x), Z(m.z), 3 * SC, 0, 7); g.fill(); }
    for (const n of s.nades) if (n.b.y - base > -0.2 && n.b.y - base < 3) { g.fillStyle = '#000'; g.fillRect(X(n.b.x) - 3, Z(n.b.z) - 3, 6, 6); }
    for (const t of s.tracers) if (Math.abs(t[1] - 1.5 - base) < 1.5) { g.strokeStyle = t[7] ? '#e00' : '#999'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(t[0]), Z(t[2])); g.lineTo(X(t[3]), Z(t[5])); g.stroke(); }
    for (const a of s.env.actors) {
      const b = a.body, br = s.brains[a.id], col = COL[a.id % 10];
      if (Math.abs(b.y - base) > 1.5) continue;
      if (trails && a.alive && br.path.length && !br.arrived) { g.strokeStyle = col; g.globalAlpha = 0.45; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(X(b.x), Z(b.z)); for (let i = br.pi; i < br.path.length; i++) g.lineTo(X(br.path[i].x), Z(br.path[i].z)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
      g.globalAlpha = a.alive ? 1 : 0.25; g.fillStyle = col;
      g.beginPath(); g.arc(X(b.x), Z(b.z), R * SC * (1 - 0.25 * a.crouch), 0, 7); g.fill();
      const hx = b.x + Math.cos(a.yaw) * a.lean * LEAN_OFFSET, hz = b.z - Math.sin(a.yaw) * a.lean * LEAN_OFFSET;
      g.strokeStyle = '#111'; g.lineWidth = 2; g.beginPath(); g.moveTo(X(hx), Z(hz)); g.lineTo(X(hx - Math.sin(a.yaw) * 0.9), Z(hz - Math.cos(a.yaw) * 0.9)); g.stroke();
      g.fillStyle = '#111'; g.font = '11px Consolas'; g.fillText(`${a.id} ${STATE_NAMES[br.state]} ${Math.max(0, a.hp | 0)}`, X(b.x) + 8, Z(b.z) - 8);
      g.globalAlpha = 1;
    }
  }
  return 'ok';
};
window.shot({ showNav: true });
try { window.Actor = (await import('../js/game/actor.js')).Actor; } catch (e) { console.warn('js/game/actor.js not available', e); }
window.ready = true;
