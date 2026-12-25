// GRAFIT effects: everything that flashes, flies, smokes, splashes or falls on the floor.
//
// HOW IT IS DRAWN (at most 5 draw calls + one per visible dropped magazine)
//   soft     one instanced billboard batch for flashes, paint balls, paint on people, dust, chips, smoke and motes,
//            sorted back to front
//   streaks  one instanced ribbon batch for the smear behind a ball, sparks and flying drops of paint
//   decals   one instanced batch: 16 contact shadows / shock rings, 192 scuffs, 640 splats of paint, 16 scorch marks
//   brass    two InstancedMeshes: metal cases and shotgun hulls
// Pencil shapes come from one 1536 px atlas that is drawn with a wobbling pencil at start-up:
//   green = body of the shape (a height field: the threshold rises while a cloud dissolves),
//   red   = pencil lines, blue = hot core (flashes).
// Paint comes from a second atlas: the thickness of 16 different splats as a height field. The shader turns and
// stretches it along the flight of the ball, cuts it off where the wall ends and lets it run down.
// Shapes are redrawn (warped, swapped) at the boil rate of the whole picture, positions move smoothly.
// inkMaterial() lights everything but the fire, so nothing glows in a dark cellar.
//
// A round is a ball of paint. What it hits is decided at once by the game; the ball is seen flying there, and
// impact() and ink() that follow a muzzle() in the same frame show their paint when the ball arrives.
//
// Nothing is allocated after the constructor, except when a magazine model is needed for the first time.
//
// Beyond the contract:
//   onShake(x, y, z, power)            set by the game
//   flashbang(x, y, z)                 a paper-white burst, meant to replace puff() for the flash grenade
//   wisp(x, y, z, size, life)          a thin curl of smoke
//   shadow(x, y, z, size, alpha)       contact shadow for THIS frame only, call it before update()
//   smokeAt(x, y, z)                   optical density (1/m) at a point
//   Tumbler                            the rigid body shared with projectiles.js
//   figures = null                     the StickmanSystem: with it, paint sticks to the limb that was hit
//   muzzle(pos, dir, size, own, def, device)   def = weapon definition, device = 'none'|'suppressor'|'brake'|'comp'
//   stats                              live counters { particles, streaks, decals, awake, smokes, drawn }

import * as THREE from 'three';
import { Rng, TAU, clamp, clamp01, lerp, noise1, smooth01, smoothstep, easeOutCubic } from '../core/math.js';
import { sketch, sketchMaterial, inkMaterial, inkQuads } from '../render/materials.js';
import { getWeaponModel } from '../weapons/models.js';

const G = 9.81;
const rnd = Math.random;
const rr = (a, b) => a + (b - a) * Math.random();
const sgn = () => (Math.random() < 0.5 ? -1 : 1);

// ------------------------------------------------------------------------------------------------ atlas

const COLS = 6;
const CELL = 256;
const A = {
  BURST: 0, TONGUE: 4, PUFF: 6, CURL: 10, FIRE: 12, RING: 15, PING: 16, CHIP: 17, SPLINTER: 20, SHARD: 22, DOT: 23,
  STONE: 24, WOOD: 27, METAL: 28, GLASS: 29, JET: 30, POOL: 33, SCORCH: 34, BLOB: 35, VEIL: 36, BALL: 37, PAINT: 64,
};

function drawAtlas() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = COLS * CELL;
  const g = cv.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, cv.width, cv.height);
  g.lineCap = 'round'; g.lineJoin = 'round';
  const r = new Rng(20817);
  const R = (a, b) => r.range(a, b);
  const tone = (ch, v) => {
    const k = Math.round(clamp01(v) * 255);
    return ch === 'r' ? `rgb(${k},0,0)` : ch === 'g' ? `rgb(0,${k},0)` : `rgb(0,0,${k})`;
  };
  // 'lighten' keeps the maximum per channel, so the three drawings in one cell never disturb each other.
  const cell = (i, draw) => {
    const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL;
    g.save();
    g.beginPath(); g.rect(x, y, CELL, CELL); g.clip();
    g.translate(x + CELL / 2, y + CELL / 2); g.scale(CELL * 0.45, -CELL * 0.45);
    g.globalCompositeOperation = 'lighten';
    draw();
    g.restore();
  };
  const curve = (n, fn) => { const p = []; for (let i = 0; i <= n; i++) { const q = fn(i / n); p.push(q[0], q[1]); } return p; };
  const arc = (x, y, rad, a0, a1, wob = 0.03) => {
    const s = R(0, 90), n = Math.max(6, Math.ceil(Math.abs(a1 - a0) * 9));
    return curve(n, (u) => { const a = lerp(a0, a1, u), k = rad * (1 + wob * noise1(u * 4 + s, 1)); return [x + Math.cos(a) * k, y + Math.sin(a) * k]; });
  };

  /** One pencil stroke along a polyline: lands hard, leaves light, pressure and width never quite steady. */
  const line = (p, w, v = 1, ch = 'r', ta = 0.1, tb = 0.35, wob = 0.007) => {
    let L = 0;
    for (let i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
    if (L < 1e-4) return;
    const s0 = R(0, 200);
    let px = p[0], py = p[1], s = 0;
    for (let i = 2; i < p.length; i += 2) {
      const dx = p[i] - p[i - 2], dy = p[i + 1] - p[i - 1], l = Math.hypot(dx, dy);
      if (l < 1e-5) continue;
      const n = Math.max(1, Math.ceil(l / 0.045));
      for (let k = 1; k <= n; k++) {
        const u = (s + (l * k) / n) / L, off = wob * noise1(u * L * 9 + s0, 2);
        const x = p[i - 2] + (dx * k) / n - (dy / l) * off, y = p[i - 1] + (dy * k) / n + (dx / l) * off;
        const taper = Math.min(1, u / ta) * Math.min(1, (1 - u) / tb), press = 0.82 + 0.18 * noise1(u * L * 5 + s0, 4);
        g.strokeStyle = tone(ch, v * (0.45 + 0.55 * taper) * press);
        g.lineWidth = Math.max(0.006, w * (0.25 + 0.75 * taper) * press);
        g.beginPath(); g.moveTo(px, py); g.lineTo(x, y); g.stroke();
        px = x; py = y;
      }
      s += l;
    }
  };
  const fill = (p, ch, v = 1) => {
    g.fillStyle = tone(ch, v);
    g.beginPath(); g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.closePath(); g.fill();
  };
  const close = (p) => { p.push(p[0], p[1]); return p; };
  const scaled = (p, k) => p.map((v) => v * k);
  const glow = (x, y, rad, ch, v = 1) => {
    const q = g.createRadialGradient(x, y, 0, x, y, rad);
    q.addColorStop(0, tone(ch, v)); q.addColorStop(1, tone(ch, 0));
    g.fillStyle = q; g.beginPath(); g.arc(x, y, rad, 0, TAU); g.fill();
  };
  /** Lobe of a cloud: level in the middle, falling off over the last quarter, so neighbours melt into one body. */
  const dome = (x, y, rad) => {
    const q = g.createRadialGradient(x, y, 0, x, y, rad);
    q.addColorStop(0, tone('g', 1)); q.addColorStop(0.66, tone('g', 0.94)); q.addColorStop(0.85, tone('g', 0.52)); q.addColorStop(1, tone('g', 0));
    g.fillStyle = q; g.beginPath(); g.arc(x, y, rad, 0, TAU); g.fill();
  };
  /** Irregular closed outline, n points around radius rad. */
  const lump = (n, rad, rough, sx = 1, sy = 1, x = 0, y = 0) => {
    const p = [], a0 = R(0, TAU);
    for (let i = 0; i < n; i++) {
      const a = a0 + ((i + R(-0.28, 0.28)) / n) * TAU, k = rad * (1 + R(-rough, rough));
      p.push(x + Math.cos(a) * k * sx, y + Math.sin(a) * k * sy);
    }
    return p;
  };
  /** Closed Catmull-Rom through the points of an outline. */
  const round = (p, sub = 5) => {
    const n = p.length / 2, o = [];
    for (let i = 0; i < n; i++) {
      const a = ((i + n - 1) % n) * 2, b = i * 2, c = ((i + 1) % n) * 2, d = ((i + 2) % n) * 2;
      for (let k = 0; k < sub; k++) {
        const t = k / sub, t2 = t * t, t3 = t2 * t;
        for (let e = 0; e < 2; e++) {
          o.push(0.5 * (2 * p[b + e] + (p[c + e] - p[a + e]) * t + (2 * p[a + e] - 5 * p[b + e] + 4 * p[c + e] - p[d + e]) * t2
            + (3 * p[b + e] - p[a + e] - 3 * p[c + e] + p[d + e]) * t3));
        }
      }
    }
    return o;
  };
  /** Loose looping scribble inside a disc. */
  const loops = (x, y, rad, turns, w, v) => {
    const s = R(0, 90);
    line(curve(Math.ceil(turns * 16), (u) => {
      const a = u * turns * TAU, k = rad * (0.25 + 0.75 * Math.abs(noise1(u * turns * 1.3 + s, 3)) ** 0.6);
      return [x + Math.cos(a) * k + noise1(u * turns + s, 5) * rad * 0.35, y + Math.sin(a) * k * 0.8 + noise1(u * turns + s, 6) * rad * 0.35];
    }), w, v, 'r', 0.03, 0.06);
  };
  /** Jagged crack that starts at (x, y) in direction a; forks now and then. */
  const crack = (x, y, a, len, w, fork = 0.35) => {
    const n = Math.max(3, Math.round(len / 0.13)), p = [x, y];
    for (let i = 0; i < n; i++) {
      a += R(-0.55, 0.55);
      const st = (len / n) * R(0.7, 1.3);
      x += Math.cos(a) * st; y += Math.sin(a) * st; p.push(x, y);
      if (i > 0 && i < n - 1 && r.next() < fork) crack(x, y, a + r.sign() * R(0.6, 1.1), len * R(0.25, 0.45), w * 0.65, 0);
    }
    line(p, w, 1, 'r', 0.02, 0.8, 0.003);
  };

  /** Cloud of round lobes: height field, scalloped contour where a lobe is outermost, a few curls and hatching. */
  const cloud = (lobes, contour = 0.95, curls = 3) => {
    for (const l of lobes) dome(l[0], l[1], l[2] * 1.08);
    const inside = (x, y, skip, k = 0.94) => lobes.some((l, i) => i !== skip && Math.hypot(x - l[0], y - l[1]) < l[2] * (k + 0.02));
    lobes.forEach((l, i) => {
      let run = [];
      const flush = () => { if (run.length > 8) line(run, R(0.022, 0.034), contour, 'r', 0.15, 0.3); run = []; };
      const a0 = R(0, TAU);
      for (let k = 0; k <= 64; k++) {
        const a = a0 + (k / 64) * TAU, x = l[0] + Math.cos(a) * l[2] * 0.96, y = l[1] + Math.sin(a) * l[2] * 0.96;
        if (inside(x, y, i) || r.next() < 0.018) flush(); else run.push(x, y);
      }
      flush();
    });
    for (let i = 0; i < curls; i++) {
      const l = r.pick(lobes), a = R(0, TAU), k = l[2] * R(0.45, 0.7);
      line(curve(18, (u) => { const q = a + u * 4.2, m = k * (1 - 0.72 * u); return [l[0] + Math.cos(q) * m, l[1] + Math.sin(q) * m]; }), 0.02, 0.55);
    }
    for (let t = -1; t < 1; t += 0.085) {
      // Strokes from upper right to lower left, only in the shaded lower half.
      let run = [];
      const to = R(0.3, 0.75);
      for (let s = -1; s < 1; s += 0.05) {
        const x = t * 0.71 + s * 0.71, y = -t * 0.71 + s * 0.71;
        if (x * 0.45 - y * 0.9 > to * 0.62 + 0.05 && inside(x, y, -1, 0.86)) run.push(x, y);
        else { if (run.length > 4) line(run, 0.017, 0.42, 'r', 0.2, 0.4); run = []; }
      }
      if (run.length > 4) line(run, 0.017, 0.42, 'r', 0.2, 0.4);
    }
  };

  // --- muzzle flashes, seen from the front: every one with its own number of spikes
  for (let c = 0; c < 4; c++) cell(A.BURST + c, () => {
    const n = [7, 9, 6, 10][c], p = [], tips = [];
    for (let i = 0; i < n; i++) {
      const a = ((i + R(-0.22, 0.22)) / n) * TAU, b = ((i + 0.5 + R(-0.12, 0.12)) / n) * TAU;
      const long = i % 2 ? R(0.72, 0.98) : R(0.42, 0.7), low = R(0.2, 0.3);
      p.push(Math.cos(a) * long, Math.sin(a) * long, Math.cos(b) * low, Math.sin(b) * low);
      tips.push(a, long);
    }
    fill(p, 'g'); fill(scaled(p, 0.66), 'b'); glow(0, 0, 0.5, 'b');
    const m = p.length / 2;
    for (let i = 0; i < m; i++) {
      const a = i * 2, b = ((i + 1) % m) * 2;
      line([p[a], p[a + 1], p[b] * 1.02, p[b + 1] * 1.02], 0.034, 0.95, 'r', 0.05, 0.25);
    }
    for (let i = 0; i < tips.length; i += 2) {
      const a = tips[i] + (Math.PI / n) * R(0.6, 1.4), k = R(0.45, 0.6);
      if (r.next() < 0.75) line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(a) * (k + R(0.18, 0.36)), Math.sin(a) * (k + R(0.18, 0.36))], 0.022, 0.8);
      line([Math.cos(tips[i]) * 0.26, Math.sin(tips[i]) * 0.26, Math.cos(tips[i]) * tips[i + 1] * 0.72, Math.sin(tips[i]) * tips[i + 1] * 0.72], 0.016, 0.45);
    }
  });

  // --- flame tongues from the side, base at the left edge
  for (let c = 0; c < 2; c++) cell(A.TONGUE + c, () => {
    // Each lick leaves the jet, bends forward to a tip and is cut back underneath.
    const side = (s) => {
      const o = [], n = 3 + ((c + (s > 0 ? 1 : 0)) & 1);
      for (let i = 0; i < n; i++) {
        const u = i / n, bx = -0.92 + 1.45 * u, h = R(0.42, 0.62) * (1 - 0.55 * u), tx = Math.min(0.9, bx + R(0.5, 0.72)), by = 0.12 + 0.12 * (1 - u);
        for (let k = 0; k <= 6; k++) { const q = k / 6; o.push(lerp(bx, tx, q ** 1.35), s * lerp(by, h, Math.sin(q * 1.57))); }
        const ex = -0.92 + (1.45 * (i + 1)) / n, ey = 0.12 + 0.12 * (1 - (i + 1) / n);
        o.push(lerp(tx, ex, 0.55), s * lerp(h, ey, 0.75));
      }
      return o;
    };
    const up = side(1), lo = side(-1), p = [-0.97, 0.12, ...up, 0.98, R(-0.05, 0.05)];
    for (let i = lo.length - 2; i >= 0; i -= 2) p.push(lo[i], lo[i + 1]);
    p.push(-0.97, -0.12);
    fill(p, 'g');
    fill([-0.97, 0.07, -0.5, 0.2, 0.05, 0.15, 0.6, 0, 0.05, -0.15, -0.5, -0.2, -0.97, -0.07], 'b');
    line(p, 0.036, 0.95, 'r', 0.01, 0.02);
    line([-0.4, 0.05, 0.7, 0.02], 0.018, 0.4); line([-0.5, -0.1, 0.35, -0.08], 0.016, 0.35);
  });

  // --- dust and smoke
  for (let c = 0; c < 4; c++) cell(A.PUFF + c, () => {
    const lobes = [[R(-0.1, 0.1), R(-0.1, 0.1), 0.58]], n = 6 + c, a0 = R(0, TAU);
    for (let i = 0; i < n; i++) {
      const a = a0 + ((i + R(-0.34, 0.34)) / n) * TAU, q = i % 3 === 0 ? R(0.4, 0.5) : R(0.2, 0.34), k = Math.min(0.96 - q, R(0.46, 0.68));
      lobes.push([Math.cos(a) * k, Math.sin(a) * k, q]);
    }
    cloud(lobes);
  });
  for (let c = 0; c < 2; c++) cell(A.CURL + c, () => {
    const s = c ? 1 : -1;
    const path = (u, d) => {
      const y = -0.92 + 1.55 * u, k = 0.12 + 0.3 * u;
      return [s * Math.sin(u * 6.4 + 0.3) * k + d * (0.5 + 1.2 * u), y];
    };
    for (let i = 0; i < 26; i++) { const u = i / 25, q = path(u, 0); glow(q[0], q[1], 0.09 + 0.15 * u, 'g', 0.55 + 0.3 * Math.sin(u * 3.1)); }
    line(curve(26, (u) => path(u, -0.05)), 0.026, 0.85, 'r', 0.25, 0.3);
    line(curve(22, (u) => path(0.12 + 0.8 * u, 0.07)), 0.02, 0.6, 'r', 0.3, 0.4);
    const e = path(1, 0);
    line(curve(20, (u) => { const a = s * (1.2 + u * 5.2), k = 0.21 * (1 - 0.78 * u); return [e[0] - s * 0.16 + Math.cos(a) * k * s, e[1] + 0.02 + Math.sin(a) * k]; }), 0.024, 0.8);
  });

  // --- fireball: uneven lobes, a few bent licks on one side, the heat off-centre
  for (let c = 0; c < 3; c++) cell(A.FIRE + c, () => {
    const lobes = [[R(-0.12, 0.12), R(-0.12, 0.12), 0.5]], n = 7 + c, a0 = R(0, TAU);
    for (let i = 0; i < n; i++) {
      const a = a0 + ((i + R(-0.35, 0.35)) / n) * TAU, q = i % 3 === 0 ? R(0.34, 0.44) : R(0.16, 0.28), k = Math.min(0.9 - q, R(0.42, 0.64));
      lobes.push([Math.cos(a) * k, Math.sin(a) * k, q]);
    }
    const lean = R(0, TAU);
    for (let i = 0; i < 4; i++) {
      const a = lean + (i - 1.5) * R(0.42, 0.62), bend = R(0.18, 0.4) * r.sign(), t = R(0.8, 0.97), w = R(0.12, 0.2), p = [];
      for (let k = 0; k <= 8; k++) { const u = k / 8, b = a + bend * u * u - w * (1 - u) ** 0.7; p.push(Math.cos(b) * lerp(0.42, t, u), Math.sin(b) * lerp(0.42, t, u)); }
      for (let k = 7; k >= 0; k--) { const u = k / 8, b = a + bend * u * u + w * (1 - u) ** 0.7; p.push(Math.cos(b) * lerp(0.42, t, u), Math.sin(b) * lerp(0.42, t, u)); }
      fill(p, 'g', 0.8); line(p, 0.026, 0.85, 'r', 0.05, 0.05);
    }
    cloud(lobes, 0.9, 1);
    const hx = R(-0.2, 0.2), hy = R(-0.25, 0.1);
    glow(hx, hy, 0.6, 'b', 1); glow(hx + R(-0.3, 0.3), hy + R(-0.3, 0.3), 0.34, 'b', 0.9);
    for (let i = 0; i < 4; i++) { const a = R(0, TAU); line(arc(R(-0.35, 0.35), R(-0.35, 0.35), R(0.12, 0.3), a, a + r.sign() * R(1.8, 3.6), 0.16), 0.022, 0.6, 'r', 0.15, 0.4); }
  });
  cell(A.RING, () => {
    for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU + R(-0.2, 0.2); line(arc(0, 0, R(0.86, 0.93), a, a + R(1.5, 2.6), 0.02), R(0.026, 0.042), R(0.8, 1), 'r', 0.2, 0.4); }
    for (let i = 0; i < 4; i++) { const a = R(0, TAU); line(arc(0, 0, R(0.72, 0.8), a, a + R(0.6, 1.7), 0.03), 0.016, 0.55, 'r', 0.2, 0.5); }
    for (let i = 0; i < 26; i++) { const a = R(0, TAU), k = R(0.6, 0.78); line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(a) * (k + R(0.08, 0.2)), Math.sin(a) * (k + R(0.08, 0.2))], 0.014, 0.5); }
  });
  cell(A.PING, () => {
    for (let i = 0; i < 9; i++) {
      const a = ((i + R(-0.3, 0.3)) / 9) * TAU, k = R(0.3, 0.42), l = i % 2 ? R(0.38, 0.55) : R(0.16, 0.28);
      line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(a) * (k + l), Math.sin(a) * (k + l)], 0.036, 1, 'r', 0.05, 0.5);
    }
    for (let i = 0; i < 3; i++) line(arc(0, 0, 0.5 + i * 0.2, 0.35 + i * 0.05, 1.25 + i * 0.12), 0.026, 0.85 - i * 0.15, 'r', 0.2, 0.3);
    for (let i = 0; i < 2; i++) line(arc(0, 0, 0.55 + i * 0.2, 3.5, 4.3 + i * 0.1), 0.024, 0.75 - i * 0.15, 'r', 0.2, 0.3);
  });

  // --- solids
  for (let c = 0; c < 3; c++) cell(A.CHIP + c, () => {
    const p = lump(5 + c, 0.74, 0.24, 1, 0.8 + 0.1 * c);
    fill(p, 'g'); line(close(p.slice()), 0.1, 1, 'r', 0.02, 0.05);
    line([p[0], p[1], R(-0.15, 0.15), R(-0.15, 0.15), p[6], p[7]], 0.06, 0.7);
    line([p[0] * 0.4 + 0.1, p[1] * 0.4 - 0.2, p[6] * 0.5 + 0.1, p[7] * 0.5 - 0.2], 0.05, 0.5);
  });
  for (let c = 0; c < 2; c++) cell(A.SPLINTER + c, () => {
    const p = [-0.96, -0.02, -0.4, 0.11 + 0.05 * c, 0.3, 0.09, 0.97, 0.02, 0.5, -0.04, 0.62, -0.1, 0.05, -0.12, -0.5, -0.09];
    fill(p, 'g'); line(close(p.slice()), 0.055, 1, 'r', 0.02, 0.05); line([-0.6, 0, 0.6, 0.02], 0.03, 0.6);
  });
  cell(A.SHARD, () => {
    const p = [-0.7, -0.55, 0.82, -0.2, -0.1, 0.85];
    fill(p, 'g', 0.8); line(close(p.slice()), 0.075, 1, 'r', 0.02, 0.05); line([-0.25, -0.2, 0.05, 0.3], 0.045, 0.5); line([-0.05, -0.25, 0.25, 0.15], 0.04, 0.4);
  });
  cell(A.DOT, () => { glow(0, 0, 0.5, 'r', 0.95); line([-0.35, -0.1, 0.45, 0.2], 0.3, 0.8); });

  // --- bullet marks
  const flakes = (n, rad) => {
    const p = lump(n, rad, 0.26);
    fill(p, 'g');
    // The far rim of the crater is in shade: a broken line on one side, short strokes on the slope.
    for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length; if (p[i + 1] + p[j + 1] > -0.1 || r.next() < 0.35) line([p[i], p[i + 1], p[j], p[j + 1]], 0.026, 0.85, 'r', 0.1, 0.2); }
    for (let i = 0; i < 9; i++) { const a = R(0.2, 2.9), k = rad * R(0.5, 0.62); line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(a) * rad * 0.88, Math.sin(a) * rad * 0.88], 0.016, 0.6); }
  };
  for (let c = 0; c < 3; c++) cell(A.STONE + c, () => {
    flakes(8 + c, 0.42);
    fill(round(lump(8, 0.19, 0.22)), 'r'); loops(0, 0, 0.19, 3, 0.03, 1);
    const n = 5 + c, a0 = R(0, TAU);
    for (let i = 0; i < n; i++) { const a = a0 + ((i + R(-0.3, 0.3)) / n) * TAU; crack(Math.cos(a) * 0.2, Math.sin(a) * 0.2, a, R(0.35, 0.78), 0.036); }
    for (let i = 0; i < 9; i++) { const a = R(0, TAU), k = R(0.5, 0.92); g.fillStyle = tone('r', 0.8); g.beginPath(); g.arc(Math.cos(a) * k, Math.sin(a) * k, R(0.012, 0.026), 0, TAU); g.fill(); }
  });
  cell(A.WOOD, () => {
    // Torn along the grain (the x axis), pale inside.
    fill([-0.86, 0.02, -0.4, 0.15, -0.1, 0.24, 0.25, 0.2, 0.7, 0.1, 0.92, -0.02, 0.45, -0.12, 0.1, -0.24, -0.3, -0.19, -0.62, -0.08], 'g');
    fill(round(lump(8, 0.16, 0.2, 1.25, 0.95)), 'r'); loops(0, 0, 0.17, 3, 0.03, 1);
    for (const [y, a, b] of [[0.1, -0.7, -0.12], [-0.08, -0.85, -0.14], [0.02, 0.15, 0.95], [-0.13, 0.12, 0.62], [0.16, 0.05, 0.55], [0.2, -0.5, 0.1], [-0.2, -0.36, 0.3]]) {
      line(curve(8, (u) => [lerp(a, b, u), y * (1 - 0.5 * Math.abs(lerp(a, b, u))) + R(-0.012, 0.012)]), 0.028, 0.9, 'r', 0.15, 0.4);
    }
  });
  cell(A.METAL, () => {
    glow(0, 0, 0.74, 'g', 1);
    fill(round(lump(9, 0.2, 0.12)), 'r'); loops(0, 0, 0.19, 3, 0.03, 1);
    line(arc(0, 0, 0.31, 0.2, 5.6), 0.03, 0.9, 'r', 0.1, 0.2); line(arc(0, 0, 0.44, 2.2, 7.2), 0.022, 0.7, 'r', 0.2, 0.3);
    for (let i = 0; i < 7; i++) { const a = ((i + R(-0.3, 0.3)) / 7) * TAU; line([Math.cos(a) * 0.21, Math.sin(a) * 0.21, Math.cos(a) * 0.32, Math.sin(a) * 0.32], 0.028, 0.9); }
    for (let i = 0; i < 5; i++) { const a = R(0, TAU); line([Math.cos(a) * 0.52, Math.sin(a) * 0.52, Math.cos(a) * R(0.65, 0.85), Math.sin(a) * R(0.65, 0.85)], 0.016, 0.55); }
  });
  cell(A.GLASS, () => {
    const n = 12, rays = [];
    for (let i = 0; i < n; i++) rays.push(((i + R(-0.3, 0.3)) / n) * TAU, i % 2 ? R(0.8, 0.98) : R(0.5, 0.75));
    glow(0, 0, 0.3, 'g', 1);
    for (let i = 0; i < n; i++) {
      const a = rays[i * 2], l = rays[i * 2 + 1];
      line([Math.cos(a) * 0.07, Math.sin(a) * 0.07, Math.cos(a + 0.05) * l * 0.5, Math.sin(a + 0.05) * l * 0.5, Math.cos(a - 0.02) * l, Math.sin(a - 0.02) * l], 0.028, 1, 'r', 0.02, 0.6, 0.002);
      const b = rays[((i + 1) % n) * 2] + (i === n - 1 ? TAU : 0);
      for (const k of [0.24, 0.45, 0.66]) if (r.next() < 0.78 - k * 0.5) line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(b) * k * R(0.92, 1.08), Math.sin(b) * k * R(0.92, 1.08)], 0.02, 0.85, 'r', 0.1, 0.1, 0.002);
    }
    fill(lump(7, 0.075, 0.3), 'r');
  });

  // --- gas that leaves through the ports of a muzzle device: thin, hard, torn at the end. Base at the left edge.
  for (let c = 0; c < 3; c++) cell(A.JET + c, () => {
    const up = [], lo = [], n = 9;
    for (let i = 0; i <= n; i++) {
      const u = i / n, w = (0.07 + 0.34 * u) * (1 - u ** 5), x = lerp(-0.96, 0.62, u);
      up.push(x + (i & 1 ? R(0.02, 0.09) : 0), w * (i & 1 ? 1.12 : 0.82)); lo.push(x + (i & 1 ? 0 : R(0.02, 0.09)), -w * (i & 1 ? 0.8 : 1.1));
    }
    const p = up.slice();
    for (let i = 0; i < 4; i++) { const y = 0.2 - i * 0.13; p.push(R(0.72, 0.97), y, R(0.42, 0.58), y - 0.065); }
    for (let i = lo.length - 2; i >= 0; i -= 2) p.push(lo[i], lo[i + 1]);
    fill(p, 'g'); fill([-0.96, 0.05, -0.2, 0.15, 0.45, 0.03, -0.2, -0.14, -0.96, -0.05], 'b');
    line(close(p.slice()), 0.03, 0.8, 'r', 0.02, 0.05);
    for (let i = 0; i < 4; i++) { const y = R(-0.14, 0.14); line([-0.5, y * 0.4, R(0.2, 0.6), y], 0.016, 0.5); }
  });

  // --- a burst of paint in the air
  const satellites = (n, y0, k0, k1) => {
    for (let i = 0; i < n; i++) {
      const a = R(0, TAU), k = R(k0, k1), q = R(0.018, 0.055) * (1.5 - k), x = Math.cos(a) * k, y = y0 + Math.sin(a) * k;
      line([x, y, x + Math.cos(a) * q * 2.4, y + Math.sin(a) * q * 2.4], q * 1.6, 1, 'g', 0.5, 0.5, 0);
    }
  };
  const fingers = (n, y0, k0, k1) => {
    for (let i = 0; i < n; i++) {
      const a = ((i + R(-0.45, 0.45)) / n) * TAU, e = lerp(k0, k1, r.next() ** 2.2), w = R(0.022, 0.06), ca = Math.cos(a), sa = Math.sin(a);
      fill([ca * k0 * 0.8 - sa * w * 1.9, y0 + sa * k0 * 0.8 + ca * w * 1.9, ca * e - sa * w * 0.35, y0 + sa * e + ca * w * 0.35, ca * e + sa * w * 0.35, y0 + sa * e - ca * w * 0.35, ca * k0 * 0.8 + sa * w * 1.9, y0 + sa * k0 * 0.8 - ca * w * 1.9], 'g');
      g.fillStyle = tone('g', 1); g.beginPath(); g.arc(ca * e, y0 + sa * e, w * R(0.6, 1.1), 0, TAU); g.fill();
    }
  };
  cell(A.POOL, () => {
    const p = round(lump(15, 0.42, 0.2));
    fill(p, 'g'); fingers(19, 0, 0.36, 0.92); satellites(34, 0, 0.5, 0.95);
    line(p.slice(0, 76), 0.022, 0.8, 'r', 0.1, 0.2); loops(0.04, 0, 0.26, 3, 0.022, 0.5);
  });
  cell(A.SCORCH, () => {
    for (let i = 0; i < 150; i++) {
      const a = R(0, TAU), k = R(0, 0.34), l = Math.abs(r.gauss()) * 0.24 + 0.12, b = a + R(-0.16, 0.16), e = Math.min(0.96, k + l);
      line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(b) * e, Math.sin(b) * e], R(0.02, 0.06), R(0.45, 0.9), 'r', 0.05, 0.75);
    }
    glow(0, 0, 0.5, 'r', 0.75); loops(0, 0, 0.42, 7, 0.03, 0.95);
    for (let i = 0; i < 30; i++) { const a = R(0, TAU), k = R(0.6, 0.95); line([Math.cos(a) * k, Math.sin(a) * k, Math.cos(a) * (k + 0.03), Math.sin(a) * (k + 0.03)], 0.03, 0.7); }
  });
  cell(A.BLOB, () => { glow(0, 0, 0.8, 'r', 0.5); for (let t = -0.62; t < 0.62; t += 0.1) { const h = Math.sqrt(0.42 - t * t) * 0.72; line([t - h * 0.7, -h + R(-0.05, 0.05), t + h * 0.7, h + R(-0.05, 0.05)], 0.05, 0.85, 'r', 0.2, 0.3); } });
  return cv;
}

// Splats as a field of thickness: round ones, fans thrown along +x, and loose drops. Lobes add up, so they melt together.
const PCOLS = 4, PCELL = 256;
const S = { ROUND: 0, ROUNDS: 7, FAN: 7, FANS: 5, MIST: 12, MISTS: 4 };

function drawPaint() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = PCOLS * PCELL;
  const g = cv.getContext('2d'), r = new Rng(90210), R = (a, b) => r.range(a, b);
  g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height);
  /** Drop with the visible radius rad, drawn out by `long` along the angle a. */
  const drop = (x, y, rad, long = 1, a = 0) => {
    const q = g.createRadialGradient(0, 0, 0, 0, 0, rad / 0.64);
    q.addColorStop(0, 'rgba(255,0,0,1)'); q.addColorStop(0.35, 'rgba(255,0,0,0.88)'); q.addColorStop(0.62, 'rgba(255,0,0,0.52)'); q.addColorStop(0.82, 'rgba(255,0,0,0.2)'); q.addColorStop(1, 'rgba(255,0,0,0)');
    g.save(); g.translate(x, y); g.rotate(a); g.scale(long, 1); g.fillStyle = q; g.beginPath(); g.arc(0, 0, rad / 0.64, 0, TAU); g.fill(); g.restore();
  };
  /** A finger: from (x, y) outwards, thinner and thinner, with a bead where it stopped. */
  const finger = (x, y, a, k0, k1, w) => {
    const n = Math.max(3, Math.ceil((k1 - k0) / 0.045)), bend = R(-0.22, 0.22);
    for (let i = 0; i <= n; i++) { const u = i / n, k = lerp(k0, k1, u), b = a + bend * u * u; drop(x + Math.cos(b) * k, y + Math.sin(b) * k, w * lerp(1, 0.32, Math.sqrt(u)), 1.5, b); }
    drop(x + Math.cos(a + bend) * k1, y + Math.sin(a + bend) * k1, w * R(0.6, 1.05));
  };
  for (let c = 0; c < PCOLS * PCOLS; c++) {
    g.save();
    g.beginPath(); g.rect((c % PCOLS) * PCELL, (PCOLS - 1 - Math.floor(c / PCOLS)) * PCELL, PCELL, PCELL); g.clip();
    g.translate((c % PCOLS + 0.5) * PCELL, (PCOLS - 0.5 - Math.floor(c / PCOLS)) * PCELL); g.scale(PCELL * 0.49, PCELL * 0.49);
    g.globalCompositeOperation = 'lighter';
    if (c < S.FAN) {
      const core = R(0.24, 0.31), n = 8 + (c & 3), a0 = R(0, TAU), heavy = R(0, TAU);
      drop(0, 0, core);
      for (let i = 0; i < n; i++) { const a = a0 + ((i + R(-0.3, 0.3)) / n) * TAU, k = core * R(0.72, 1.08); drop(Math.cos(a) * k, Math.sin(a) * k, core * R(0.24, 0.46)); }
      const f = 10 + c;
      for (let i = 0; i < f; i++) { const a = a0 + ((i + R(-0.42, 0.42)) / f) * TAU, more = 0.75 + 0.25 * Math.cos(a - heavy); finger(0, 0, a, core * 0.85, lerp(0.42, 0.93, r.next() ** 1.9) * more, R(0.03, 0.062)); }
      for (let i = 0; i < 34; i++) { const a = R(0, TAU), k = lerp(0.42, 0.95, r.next() ** 0.9); drop(Math.cos(a) * k, Math.sin(a) * k, R(0.008, 0.03) * (1.5 - k), R(1, 2.4), a); }
    } else if (c < S.MIST) {
      const ox = -0.52, core = R(0.17, 0.22);
      drop(ox, 0, core, 1.35);
      for (let i = 0; i < 7; i++) drop(ox + R(-0.1, 0.34), R(-0.16, 0.16), core * R(0.3, 0.6), 1.4);
      for (let i = 0; i < 11; i++) { const a = R(-0.62, 0.62) * R(0.5, 1); finger(ox, 0, a, core * 0.8, lerp(0.5, 1.42, r.next() ** 1.3) * (1 - 0.45 * Math.abs(a)), R(0.026, 0.055)); }
      for (let i = 0; i < 40; i++) { const a = R(-0.6, 0.6) * R(0.4, 1), k = lerp(0.5, 1.46, r.next() ** 0.8); drop(ox + Math.cos(a) * k, Math.sin(a) * k, R(0.008, 0.028) * (1.6 - k * 0.6), R(1.3, 3.6), a); }
      for (let i = 0; i < 8; i++) { const a = R(1.6, 4.7), k = R(0.2, 0.4); drop(ox + Math.cos(a) * k, Math.sin(a) * k, R(0.008, 0.022)); }
    } else {
      for (let i = 0; i < 46; i++) { const a = R(0, TAU), k = Math.min(0.95, Math.abs(r.gauss()) * 0.42), big = i < 5 ? 2.1 : 1; drop(Math.cos(a) * k, Math.sin(a) * k, R(0.01, 0.034) * big * (1.25 - 0.6 * k), R(1, 1.9), a); }
    }
    g.restore();
  }
  return cv;
}

// ------------------------------------------------------------------------------------------------ shaders

// Shapes for inkMaterial(), which also lights them. gGlow = how much of a pixel shines by itself in the dark.
const INK_GLSL = /* glsl */`
uniform sampler2D uAtlas;
uniform sampler2D uPaint;
vec4 cellTex(vec2 uv, float cell) {
  vec2 c = vec2(mod(cell, ${COLS}.0), ${COLS - 1}.0 - floor(cell / ${COLS}.0));
  return texture(uAtlas, (c + clamp(uv, 0.006, 0.994)) / ${COLS}.0);
}
/** Thickness of the paint, q = -0.5..0.5 across one cell. */
float thick(vec2 q, float cell) {
  vec2 a = abs(q);
  return texture(uPaint, (vec2(mod(cell, ${PCOLS}.0), floor(cell / ${PCOLS}.0)) + clamp(q, -0.49, 0.49) + 0.5) / ${PCOLS}.0).r * step(max(a.x, a.y), 0.49);
}
/** Pigment pooled along the rim, a gleam where the wet edge turns up to the light. h = thickness, up = the same a little higher. */
vec3 wetPaint(vec3 c, float h, float up, float wet, float grain) {
  c *= (1.0 - 0.46 * (1.0 - smoothstep(0.48, 0.74, h))) * (0.90 + 0.20 * grain);
  c *= 1.0 - 0.22 * smoothstep(0.05, 0.35, up - h);
  return mix(c, vec3(1.0, 0.995, 0.97), 0.78 * wet * smoothstep(0.10, 0.34, h - up) * smoothstep(0.52, 0.66, h));
}
`;
/** Swaps a piece of a shader that belongs to materials.js; complains instead of failing silently when it has moved. */
function swap(code, from, to) {
  if (!code.includes(from)) console.warn('fx: shader piece not found: ' + from);
  return code.replace(from, () => to);
}

// data: x = how far the shape has dissolved 0..1, y = seed, w = atlas cell + strength of the lines (fraction)
const SOFT_GLSL = /* glsl */`${INK_GLSL}
vec4 ink(vec2 uv, vec4 color, vec4 data) {
  float cell = floor(data.w), press = fract(data.w) * 1.02;
  vec2 q = uv - 0.5;
  vec4 o;
  gGlow = 0.0;
  if (cell > ${A.PAINT - 1}.5) {
    // Paint in the air or on somebody.
    vec2 b = q + (noiseTex(q * 0.21 + data.y * 5.3).xy - 0.5) * 0.10;
    float k = cell - ${A.PAINT}.0, h = thick(b, k);
    o = vec4(wetPaint(color.rgb, h, thick(b + vec2(0.0, 0.03), k), 0.8, noiseTex(q * 0.5 + data.y).x), smoothstep(0.42, 0.52, h) * color.a);
  } else if (cell > ${A.BALL - 1}.5) {
    // The ball: a glossy sphere with a hard dark outline.
    vec2 p = q * 2.0;
    float r = length(p), z = sqrt(max(0.0, 1.0 - r * r));
    vec3 c = color.rgb * (0.50 + 0.62 * clamp(dot(vec3(p, z), vec3(-0.40, 0.66, 0.63)), 0.0, 1.0));
    c = mix(c, vec3(1.0), 0.92 * (1.0 - smoothstep(0.13, 0.27, length(p - vec2(-0.30, 0.36)))));
    c = mix(c, color.rgb * 0.22, smoothstep(0.72, 0.86, r));
    gGlow = 0.6;                                       // or nobody could follow it in the dark
    o = vec4(c, color.a * (1.0 - smoothstep(0.90, 1.0, r)));
  } else if (cell > ${A.VEIL - 1}.5) {
    // The eye is inside a cloud: slow streaks of grey over everything.
    vec4 m = noiseTex(q * 0.16 + vec2(uTime * 0.006, data.y));
    float s = hatchTex(q * 1.7 + m.xy * 0.10 + floor(uTime * 8.0) * 0.137).r;
    o = vec4(color.rgb * (0.93 + 0.16 * m.x) * (1.0 - 0.20 * s * smoothstep(0.42, 0.60, m.y)), color.a);
  } else {
    vec2 boil = noiseTex(q * 0.13 + data.y * 7.1 + uBoil * 0.0371).xy - 0.5;
    vec4 t = cellTex(uv + boil * 0.06, cell);
    float gone = data.x, h = t.g, th = 0.16, lead = t.r * press * 0.4;
    if (gone > 0.002) {
      h *= 1.0 - 0.45 * smoothstep(0.12, 0.5, length(q)) * min(1.0, gone * 2.0);
      th += gone * (0.32 + 1.55 * noiseTex(q * 0.21 + data.y * 3.3).y);
      lead *= mix(1.0, smoothstep(th - 0.10, th + 0.04, h) * (1.0 - gone * 0.7), min(1.0, gone * 8.0));
      // The torn rim of a dissolving cloud gets a thin line of its own.
      lead = max(lead, 0.55 * press * (1.0 - smoothstep(0.03, 0.10, abs(h - th - 0.07))) * smoothstep(0.12, 0.3, gone) * (1.0 - gone));
    }
    float body = smoothstep(th - 0.06, th + 0.06, h), hot = step(cell, 14.5) + step(${A.JET - 1}.5, cell) * step(cell, ${A.JET + 2}.5);
    vec3 c = mix(color.rgb, vec3(1.0, 0.99, 0.93), t.b * hot * (1.0 - gone) * smoothstep(0.40, 0.95, color.r));
    c = mix(c, color.rgb * 0.24, min(1.0, lead * 1.1));
    gGlow = hot * (1.0 - step(5.5, cell) * step(cell, 11.5)) * smoothstep(0.30, 0.60, color.r - color.b);
    o = vec4(c, max(body, lead) * color.a);
  }
  return o;
}`;

// data.x = time of birth, y = seed, z = height / width, w = cell.
// Paint: vAim = angle of flight, stretch, length of the drips and one metre (both in units of the size); vClip = how far
// the wall goes on to the left, right, down and up. The splat jumps open, the drips run for a second or two.
const DECAL_GLSL = /* glsl */`${INK_GLSL}
flat in vec4 vAim;
flat in vec4 vClip;
vec4 ink(vec2 uv, vec4 color, vec4 data) {
  float age = uTime - data.x;
  if (age < 0.0 && age > -3.0) return vec4(0.0);
  if (age < 0.0) age = 60.0;                          // a clock that was set back shows old marks at once
  float cell = floor(data.w);
  if (cell > ${A.PAINT - 1}.5) {
    cell -= ${A.PAINT}.0;
    float seed = data.y;
    vec2 p = (uv - 0.5) * vec2(1.0, data.z);
    if (p.x < -vClip.x || p.x > vClip.y || p.y < -vClip.z || p.y > vClip.w) return vec4(0.0);
    vec2 b = p - vec2(0.0, (data.z - 1.0) * 0.5), dir = vec2(cos(vAim.x), sin(vAim.x));
    vec2 q = b / (0.45 + 0.55 * smoothstep(0.0, 0.075, age)) + (noiseTex(b * 0.19 + seed * 7.7).xy - 0.5) * 0.085;
    vec2 u = vec2(0.0, 0.016);
    q = vec2(dot(q, dir), dot(q, vec2(-dir.y, dir.x)) * vAim.y);
    u = vec2(dot(u, dir), dot(u, vec2(-dir.y, dir.x)) * vAim.y);
    float h = thick(q, cell), up = thick(q + u, cell);
    if (vAim.z > 0.01) {
      vec2 from = cell > ${S.FAN - 1}.5 ? dir * -0.24 : vec2(0.0);
      for (int i = 0; i < 4; i++) {
        float k = float(i), r1 = hash1(seed * 3.7 + k * 1.31), r2 = hash1(seed * 5.9 + k * 2.17), r3 = hash1(seed * 7.3 + k * 0.77);
        float w = max(0.0062 * vAim.w * (0.65 + 0.75 * r3), fwidth(b.x) * 0.8);      // a thread stays a line, however flat it is seen
        float run = 1.0 - exp(-max(0.0, age - 0.10 - 0.35 * r3) * (0.9 + 1.3 * r2));
        float end = from.y - 0.10 - vAim.z * (0.12 + 0.88 * r2 * r2) * run;
        float x = b.x - from.x - (r1 - 0.5) * 0.25 - (noiseTex(vec2(b.y * 0.10 * vAim.z + r1, r2)).x - 0.5) * 2.4 * w;
        float near = 1.0 - smoothstep(0.0, 5.0 * w, b.y - end);
        float d = length(vec2(x, max(0.0, end - b.y) * 0.8)) / (w * (0.72 + 0.62 * near));
        float f = (1.0 - 0.62 * smoothstep(0.35, 1.15, d)) * step(b.y, from.y + 0.02) * step(d, 1.6);
        if (f > h) { h = f; up = f - 0.5 * near * smoothstep(0.0, 0.8, x / w * -1.0) + 0.05; }
      }
    }
    float wet = 0.25 + 0.75 * exp(-age * 0.06);
    vec3 c = wetPaint(color.rgb, h, up, wet, noiseTex(b * 0.6 + seed).x);
    c *= 1.0 - 0.13 * hatchTex(p / vAim.w * 1.3 + seed).r * (1.0 - wet * 0.6);
    return vec4(c, smoothstep(0.42, 0.52, h) * color.a);
  }
  vec4 t = cellTex(uv, cell);
  float body = smoothstep(0.32, 0.55, t.g);
  return vec4(mix(color.rgb, vec3(0.11, 0.11, 0.135), min(1.0, t.r * 1.15)), max(body, t.r) * color.a);
}`;
// data: y = seed, z = length in metres, w = 1 spark, 2 drop of paint, 3 smear behind a ball. The head is at u = 1.
const STREAK_GLSL = /* glsl */`
uniform sampler2D uAtlas;
vec4 ink(vec2 uv, vec4 color, vec4 data) {
  float v = abs(uv.y * 2.0 - 1.0), u = uv.x;
  if (data.w > 2.5) {
    // A smear: full behind the ball, thinner and torn by the pencil towards its end.
    float w = 0.16 + 0.84 * u * sqrt(u), torn = smoothstep(0.30, 0.52, noiseTex(vec2(u * data.z * 0.12 + data.y * 9.0, data.y)).x + 0.75 * u - 0.12);
    gGlow = 0.6;
    return vec4(mix(color.rgb * 0.62, color.rgb, u), color.a * u * (0.30 + 0.70 * u) * torn * (1.0 - smoothstep(w - 0.3, w, v)));
  }
  bool drop = data.w > 1.5;
  gGlow = drop ? 0.0 : 1.0;
  float w = drop ? 0.25 + 0.75 * smoothstep(0.0, 0.8, u) * sqrt(max(0.0, 1.0 - pow(max(0.0, u - 0.72) / 0.28, 2.0))) : 0.2 + 0.8 * u;
  float k = 1.0 - smoothstep(w - 0.25, w, v);
  float core = drop ? 0.0 : (1.0 - smoothstep(0.1, 0.5, v / w)) * smoothstep(0.35, 0.8, u);
  return vec4(mix(color.rgb, vec3(1.0, 0.98, 0.86), core), color.a * k);
}`;

// ---------------------------------------------------------------------------------------------- materials

// dust = colour of the cloud, chip = colour of the broken surface, mark = atlas cell, marks = variants
const MATERIALS = {
  concrete: { dust: [0.86, 0.85, 0.82], chip: [0.95, 0.94, 0.90], mark: A.STONE, marks: 3, bits: A.CHIP, bitN: 3, count: 6, puff: 1, size: 0.23 },
  brick: { dust: [0.88, 0.66, 0.56], chip: [0.94, 0.72, 0.60], mark: A.STONE, marks: 3, bits: A.CHIP, bitN: 3, count: 6, puff: 1, size: 0.23 },
  plaster: { dust: [0.96, 0.95, 0.91], chip: [0.99, 0.98, 0.95], mark: A.STONE, marks: 3, bits: A.CHIP, bitN: 3, count: 6, puff: 1.35, size: 0.27 },
  wood: { dust: [0.90, 0.79, 0.62], chip: [0.96, 0.85, 0.65], mark: A.WOOD, marks: 1, bits: A.SPLINTER, bitN: 2, count: 7, puff: 0.6, size: 0.27 },
  metal: { dust: [0.74, 0.76, 0.80], chip: [0.90, 0.92, 0.95], mark: A.METAL, marks: 1, bits: 0, bitN: 0, count: 0, puff: 0.35, size: 0.16 },
  glass: { dust: [0.87, 0.94, 0.96], chip: [0.97, 0.99, 1.0], mark: A.GLASS, marks: 1, bits: A.SHARD, bitN: 1, count: 7, puff: 0.3, size: 0.42 },
  dirt: { dust: [0.76, 0.67, 0.53], chip: [0.52, 0.43, 0.32], mark: A.STONE, marks: 3, bits: A.CHIP, bitN: 3, count: 8, puff: 1.2, size: 0.16 },
  carpet: { dust: [0.78, 0.72, 0.68], chip: [0.70, 0.64, 0.60], mark: A.METAL, marks: 1, bits: A.SPLINTER, bitN: 2, count: 4, puff: 0.7, size: 0.1 },
  tile: { dust: [0.92, 0.94, 0.93], chip: [0.97, 0.98, 0.97], mark: A.GLASS, marks: 1, bits: A.SHARD, bitN: 1, count: 6, puff: 0.7, size: 0.22 },
};
// How a falling thing meets the ground: share of the bounce that is left, friction.
const FEEL = {
  concrete: [1, 0.42], brick: [0.95, 0.5], plaster: [0.85, 0.45], wood: [0.82, 0.38], metal: [1.08, 0.28],
  glass: [1, 0.25], dirt: [0.35, 0.85], carpet: [0.3, 0.8], tile: [1.08, 0.24],
};

// ---------------------------------------------------------------------------------------------- rigid body

const _hit = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: 'concrete', thickness: 0 };

/**
 * A small falling thing. The centre is swept with rays, so it can never cross a wall however thin; its extent along
 * the contact normal follows its real orientation. Two kinds: 'roll' (capsule along local Y: cases, grenades) and
 * 'box' (magazines: they slide and drop onto their flat side, the local X axis).
 * step() returns the speed of the hardest bounce in this call (0 = none); `mat` is the surface that was hit.
 */
export class Tumbler {
  constructor() {
    this.x = this.y = this.z = 0; this.vx = this.vy = this.vz = 0;
    this.qx = this.qy = this.qz = 0; this.qw = 1; this.wx = this.wy = this.wz = 0;
    this.shape(0.03, 0.02);
    this.grounded = false; this.asleep = false; this.still = 0; this.age = 0; this.hits = 0; this.mat = 'concrete'; this.floor = 0;
    this.rng = null;
  }
  /** Capsule: radius and half length of its axis (without the caps). */
  shape(r, half, { bounce = 0.42, roll = 1.6, spin = 24 } = {}) {
    this.box = false; this.r = r; this.hx = r; this.hy = half; this.hz = r;
    this.bounce = bounce; this.roll = roll; this.spin = spin;
    return this;
  }
  /** Box: half extents, the smallest along X. */
  boxShape(hx, hy, hz, { bounce = 0.24, roll = 5, spin = 13 } = {}) {
    this.box = true; this.r = hx; this.hx = hx; this.hy = hy; this.hz = hz;
    this.bounce = bounce; this.roll = roll; this.spin = spin;
    return this;
  }
  start(x, y, z, vx, vy, vz) {
    this.x = x; this.y = y; this.z = z; this.vx = vx; this.vy = vy; this.vz = vz;
    this.grounded = false; this.asleep = false; this.still = 0; this.age = 0; this.hits = 0;
    return this;
  }
  rand() { return this.rng ? this.rng.next() : Math.random(); }

  // Local axes in world space.
  _yx() { return 2 * (this.qx * this.qy - this.qw * this.qz); }
  _yy() { return 1 - 2 * (this.qx * this.qx + this.qz * this.qz); }
  _yz() { return 2 * (this.qy * this.qz + this.qw * this.qx); }
  /** Half extent along a direction. */
  extent(nx, ny, nz) {
    const { qx, qy, qz, qw } = this;
    const y = Math.abs(this._yx() * nx + this._yy() * ny + this._yz() * nz);
    if (!this.box) return this.r + this.hy * y;
    const x = Math.abs((1 - 2 * (qy * qy + qz * qz)) * nx + 2 * (qx * qy + qw * qz) * ny + 2 * (qx * qz - qw * qy) * nz);
    const z = Math.abs(2 * (qx * qz + qw * qy) * nx + 2 * (qy * qz - qw * qx) * ny + (1 - 2 * (qx * qx + qy * qy)) * nz);
    return this.hx * x + this.hy * y + this.hz * z;
  }

  step(world, dt, gravity = G) {
    if (this.asleep || !(dt > 0)) return 0;
    this.age += dt;
    const n = Math.max(1, Math.ceil(dt * 119)), h = dt / n;
    let hard = 0;
    for (let i = 0; i < n && !this.asleep; i++) { const v = this._sub(world, h, gravity); if (v > hard) hard = v; }
    return hard;
  }

  _sub(world, h, g) {
    let hard = 0;
    if (this.grounded) {
      const e = this.extent(0, 1, 0);
      if (world.raycast(this.x, this.y + 0.02, this.z, 0, -1, 0, e + 0.05, _hit)) {
        this.mat = _hit.mat; this.floor = _hit.y;
        this.y = _hit.y + e;
        this._ground(h, g);
      } else this.grounded = false;          // rolled over an edge
    }
    // Half the pull before the move, half after it: the arc is the exact parabola at any step length.
    const flying = !this.grounded, hits = this.hits;
    if (flying) this.vy -= g * h * 0.5;

    let left = h;
    for (let k = 0; k < 3; k++) {
      const v = Math.sqrt(this.vx * this.vx + this.vy * this.vy + this.vz * this.vz);
      if (v < 1e-4) break;
      const dx = this.vx / v, dy = this.vy / v, dz = this.vz / v, dist = v * left;
      const reach = this.hy + this.hz + this.r;
      if (!world.raycast(this.x, this.y, this.z, dx, dy, dz, dist + reach * 3, _hit)) { this._go(dx, dy, dz, dist); break; }
      const nx = _hit.nx, ny = _hit.ny, nz = _hit.nz, cos = -(dx * nx + dy * ny + dz * nz);
      const e = this.extent(nx, ny, nz), free = _hit.t - e / Math.max(cos, 0.2);
      if (free >= dist) { this._go(dx, dy, dz, dist); break; }
      const go = free > 0 ? free : 0;
      const t = _hit.t, fy = _hit.y;
      this.mat = _hit.mat;
      this._go(dx, dy, dz, go);
      // Keep the surface clear, but never by pushing the centre through whatever is on the other side.
      const deep = e - (t - go) * cos;
      if (deep > 0) {
        const room = world.raycast(this.x, this.y, this.z, nx, ny, nz, deep + 0.004, _hit) ? _hit.t * 0.5 : deep;
        this._go(nx, ny, nz, Math.min(deep, room));
      }
      left *= dist > 0 ? 1 - go / dist : 0;
      const s = this._bounce(nx, ny, nz, e);
      if (s > hard) hard = s;
      if (ny > 0.7 && this.vy < 0.45) { this.vy = 0; this.grounded = true; this.floor = fy; }
      if (left < 1e-5) break;
    }

    if (flying && (!this.grounded || hits === this.hits)) this.vy -= g * h * 0.5;

    // Orientation: exact rotation about the momentary axis.
    const w = Math.sqrt(this.wx * this.wx + this.wy * this.wy + this.wz * this.wz);
    if (w > 1e-4) {
      const a = w * h * 0.5, s = Math.sin(a) / w, c = Math.cos(a), ax = this.wx * s, ay = this.wy * s, az = this.wz * s;
      const { qx, qy, qz, qw } = this;
      const x = c * qx + ax * qw + ay * qz - az * qy, y = c * qy + ay * qw + az * qx - ax * qz;
      const z = c * qz + az * qw + ax * qy - ay * qx, u = c * qw - ax * qx - ay * qy - az * qz;
      const l = 1 / Math.sqrt(x * x + y * y + z * z + u * u);
      this.qx = x * l; this.qy = y * l; this.qz = z * l; this.qw = u * l;
    }
    return hard;
  }
  _go(dx, dy, dz, d) { this.x += dx * d; this.y += dy * d; this.z += dz * d; }

  _bounce(nx, ny, nz, e) {
    const vn = this.vx * nx + this.vy * ny + this.vz * nz;
    if (vn >= 0) return 0;
    const speed = -vn, feel = FEEL[this.mat] || FEEL.concrete;
    // Slow contacts do not bounce at all: this is what ends the chatter.
    const rest = this.bounce * feel[0] * smoothstep(0.25, 1.6, speed);
    const jn = (1 + rest) * speed;
    this.vx += nx * jn; this.vy += ny * jn; this.vz += nz * jn;
    // Friction acts on the slip of the contact point and trades speed for spin.
    const vt = this.vx * nx + this.vy * ny + this.vz * nz;
    let sx = this.vx - nx * vt - (this.wy * nz - this.wz * ny) * e;
    let sy = this.vy - ny * vt - (this.wz * nx - this.wx * nz) * e;
    let sz = this.vz - nz * vt - (this.wx * ny - this.wy * nx) * e;
    const s = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (s > 1e-4) {
      sx /= s; sy /= s; sz /= s;
      const j = Math.min(feel[1] * jn, s * 0.2857), k = (2.5 * j) / e;
      this.vx -= sx * j; this.vy -= sy * j; this.vz -= sz * j;
      this.wx += (ny * sz - nz * sy) * k; this.wy += (nz * sx - nx * sz) * k; this.wz += (nx * sy - ny * sx) * k;
    }
    // It is not a ball: every knock turns it a little differently.
    const q = Math.min(speed, 5), kick = q * 2.6;
    this.wx += (this.rand() - 0.5) * kick; this.wy += (this.rand() - 0.5) * kick; this.wz += (this.rand() - 0.5) * kick;
    const side = q * 0.13;
    this.vx += (this.rand() - 0.5) * side * (1 - Math.abs(nx)); this.vz += (this.rand() - 0.5) * side * (1 - Math.abs(nz));
    const w = Math.sqrt(this.wx * this.wx + this.wy * this.wy + this.wz * this.wz);
    if (w > this.spin) { const c = this.spin / w; this.wx *= c; this.wy *= c; this.wz *= c; }
    this.hits++;
    return speed;
  }

  /** Lying on something: tip over onto the side, then roll or slide to a stop. */
  _ground(h, g) {
    const feel = FEEL[this.mat] || FEEL.concrete;
    this.vy = 0;
    let tx, tz, tilt;                               // turning towards the resting pose
    let ty = this.wy * Math.exp(-3.5 * h);
    const slide = feel[1] * g * h;
    if (this.box) {
      const { qx, qy, qz, qw } = this;
      const ax = 1 - 2 * (qy * qy + qz * qz), ay = 2 * (qx * qy + qw * qz), az = 2 * (qx * qz - qw * qy), s = ay < 0 ? -1 : 1;
      tx = -az * s; tz = ax * s; tilt = Math.sqrt(tx * tx + tz * tz);     // cross(axis, up)
      const v = Math.sqrt(this.vx * this.vx + this.vz * this.vz), c = v > slide ? 1 - slide / v : 0;
      this.vx *= c; this.vz *= c;
      tx *= 13; tz *= 13;
    } else {
      const ax = this._yx(), ay = this._yy(), az = this._yz(), l = Math.sqrt(ax * ax + az * az);
      tilt = l > 0.05 ? Math.abs(ay) : 0;
      const ux = l > 0.05 ? ax / l : 1, uz = l > 0.05 ? az / l : 0;
      // Along the axis it scrapes, across the axis it rolls.
      let along = this.vx * ux + this.vz * uz, across = -this.vx * uz + this.vz * ux;
      along = along > slide ? along - slide : along < -slide ? along + slide : 0;
      const res = this.roll * (0.5 + 1.2 * feel[1]) * h;
      across = across > res ? across - res : across < -res ? across + res : 0;
      this.vx = ux * along - uz * across; this.vz = uz * along + ux * across;
      const k = across / this.r;
      tx = ux * k; tz = uz * k;
      // cross(Y, Y flattened) is the turn that lays the axis on the floor.
      const lay = (12 * ay) / Math.max(l, 0.2);
      tx += az * lay; tz -= ax * lay;
      ty *= Math.exp(-2 * h);
    }
    const b = 1 - Math.exp(-26 * h);
    this.wx += (tx - this.wx) * b; this.wz += (tz - this.wz) * b; this.wy = ty;
    const calm = this.vx * this.vx + this.vz * this.vz < 0.0012 && tilt < 0.06 && Math.abs(ty) < 0.5;
    this.still = calm ? this.still + h : 0;
    if (this.still > 0.12) { this.asleep = true; this.vx = this.vz = this.wx = this.wy = this.wz = 0; }
  }
}

// ---------------------------------------------------------------------------------------------- brass

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Vector3();

/** Lathe along Y from [y, radius, r, g, b] rows; flat shading between rows of different colour or steep steps. */
function lathe(rows, seg = 9) {
  const pos = [], nor = [], col = [], idx = [];
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i], b = rows[i + 1], dy = b[0] - a[0], dr = b[1] - a[1], l = Math.hypot(dy, dr) || 1, base = pos.length / 3;
    for (let j = 0; j <= seg; j++) {
      const t = (j / seg) * TAU, c = Math.cos(t), s = Math.sin(t);
      for (const q of [a, b]) { pos.push(c * q[1], q[0], s * q[1]); nor.push((c * dy) / l, -dr / l, (s * dy) / l); col.push(b[2], b[3], b[4]); }
    }
    for (let j = 0; j < seg; j++) { const o = base + j * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

// Drawn half as big again as life, or nobody would ever see them land. half = half length without the "caps".
const CASES = {
  pistol: { r: 0.0072, half: 0.0072, set: 0, sy: 0.0144, tint: [0.82, 0.66, 0.34] },
  rifle: { r: 0.0074, half: 0.0225, set: 0, sy: 0.0299, tint: [0.80, 0.62, 0.32] },
  shotgun: { r: 0.0145, half: 0.0255, set: 1, sy: 0.04, tint: [1, 1, 1] },
};
const BRASS = 72;
const HULLS = 40;
const MAGS = 5;

// ---------------------------------------------------------------------------------------------- pools

const PMAX = 720;             // particles
const PS = 24;                // floats per particle
const X = 0, VX = 3, AGE = 6, LIFE = 7, S0 = 8, S1 = 9, ROT = 10, ROTV = 11, CR = 12, CA = 15, SEED = 16, CELLF = 17, DRAG = 18,
  GRAV = 19, ASP = 20, FLOOR = 21, MODE = 22, FRESH = 23;
const M_PUFF = 0, M_FLASH = 1, M_CHIP = 2, M_JET = 3, M_FIRE = 4, M_CURL = 5, M_MARK = 6, M_BALL = 7;

const TMAX = 320;             // streaks
const TS = 18;                // type, xyz, velocity xyz, age, life, width, rgba, seed, longest, floor, fresh
const T_SPARK = 1, T_DROP = 2, T_SMEAR = 3;

const CLOUDS = 6;
const LUMPS = 18;             // puffs per smoke cloud: they are what is seen AND what blocks the view
const SMOKE_K = 0.62;         // optical density per metre in the middle of one lump

const TEMP = 16, HOLES = 192, STAINS = 640, BURNS = 16;
const DMAX = TEMP + HOLES + STAINS + BURNS;
const BODY = 64;              // splats that sit on somebody
const BS = 20;                // on, piece, instance, place xyz and direction xyz in its frame, size, rgb, birth, seed, cell, world xyz, facing
const BUCKETS = 512;
const DRAWN = 1100;           // most billboards drawn at once

// What leaves the muzzle, per class: star, tongue ahead, petals of flame, sparks, smoke, light and how far it reaches (m),
// width of the splat a ball leaves (m).
const BLAST = {
  pistol: { star: 0.84, ahead: 0.85, petals: 1, sparks: 3, smoke: 0.6, light: 1.0, reach: 6.0, splat: 0.33 },
  smg: { star: 0.90, ahead: 1.0, petals: 1, sparks: 3, smoke: 0.65, light: 1.1, reach: 6.5, splat: 0.31 },
  rifle: { star: 1.12, ahead: 1.25, petals: 2, sparks: 5, smoke: 0.9, light: 1.5, reach: 8.2, splat: 0.40 },
  lmg: { star: 1.22, ahead: 1.2, petals: 3, sparks: 7, smoke: 1.0, light: 1.55, reach: 8.3, splat: 0.40 },
  marksman: { star: 1.30, ahead: 1.5, petals: 2, sparks: 6, smoke: 1.2, light: 1.75, reach: 8.8, splat: 0.48 },
  sniper: { star: 1.55, ahead: 1.7, petals: 3, sparks: 10, smoke: 1.6, light: 2.1, reach: 9.6, splat: 0.60 },
  shotgun: { star: 1.72, ahead: 1.1, petals: 4, sparks: 13, smoke: 2.0, light: 2.1, reach: 9.4, splat: 0.23 },
};
/** Seen speed of a ball: slow enough for the eye, still quick enough to be fired at somebody. */
const ballSpeed = (v) => 105 + 0.12 * v;

/** Partial buffer upload without allocating: one range object per attribute, extended while it is still pending. */
class Range {
  constructor(attr) { this.attr = attr; this.r = { start: 0, count: 0 }; }
  touch(first, n) {
    const u = this.attr.updateRanges, r = this.r, a = first * 4, b = (first + n) * 4;
    if (u.length === 0 || u[0] !== r) { u.length = 0; r.start = a; r.count = b - a; u.push(r); }
    else { const e = Math.max(r.start + r.count, b); r.start = Math.min(r.start, a); r.count = e - r.start; }
    this.attr.needsUpdate = true;
  }
}

class Batch {
  constructor(scene, max, material, order) {
    this.g = inkQuads(max);
    if (material.defines.I_DECAL) {
      for (const name of ['iAim', 'iClip']) this.g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage));
      this.aim = this.g.attributes.iAim.array; this.clip = this.g.attributes.iClip.array;
      this.r4 = new Range(this.g.attributes.iAim); this.r5 = new Range(this.g.attributes.iClip);
    }
    this.mesh = new THREE.Mesh(this.g, material);
    this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.renderOrder = order; this.mesh.visible = false;
    this.mesh.userData.noShadow = true;
    const a = this.g.attributes;
    this.pos = a.iPos.array; this.dir = a.iDir.array; this.col = a.iColor.array; this.dat = a.iData.array;
    this.r0 = new Range(a.iPos); this.r1 = new Range(a.iDir); this.r2 = new Range(a.iColor); this.r3 = new Range(a.iData);
    scene.add(this.mesh);
  }
  touch(first, n) { this.r0.touch(first, n); this.r1.touch(first, n); this.r2.touch(first, n); this.r3.touch(first, n); if (this.aim) { this.r4.touch(first, n); this.r5.touch(first, n); } }
  show(n) { this.g.instanceCount = n; this.mesh.visible = n > 0; }
}

// ------------------------------------------------------------------------------------------------ FX

export class FX {
  constructor({ scene, world, renderer = null, audio = null, settings = null }) {
    this.scene = scene; this.world = world; this.renderer = renderer; this.audio = audio; this.settings = settings;
    this.onShake = null;
    this.figures = null; this.bodyOf = null; this.pieces = null;
    this.stats = { particles: 0, streaks: 0, decals: 0, awake: 0, smokes: 0, drawn: 0 };

    const atlas = new THREE.CanvasTexture(drawAtlas());
    atlas.colorSpace = THREE.NoColorSpace;
    atlas.minFilter = THREE.LinearMipmapLinearFilter; atlas.magFilter = THREE.LinearFilter; atlas.anisotropy = 4;
    this.atlas = atlas;
    const paint = new THREE.CanvasTexture(drawPaint());
    paint.colorSpace = THREE.NoColorSpace;
    paint.minFilter = THREE.LinearMipmapLinearFilter; paint.magFilter = THREE.LinearFilter; paint.anisotropy = 4;
    this.paint = paint;

    const uniforms = { uAtlas: { value: atlas }, uPaint: { value: paint } };
    const ink = (opts) => {
      const m = inkMaterial({ ...opts, uniforms });
      if (!m.fragmentShader.includes('float gGlow')) m.fragmentShader = m.fragmentShader.replace('uniform sampler2D uAtlas;', 'float gGlow = 0.0;\nuniform sampler2D uAtlas;');
      return m;
    };
    const mark = ink({ mode: 'decal', shape: DECAL_GLSL, side: 'front', wet: false });
    mark.vertexShader = swap(mark.vertexShader, 'flat out vec4 vData;', 'flat out vec4 vData;\nin vec4 iAim;\nin vec4 iClip;\nflat out vec4 vAim;\nflat out vec4 vClip;');
    mark.vertexShader = swap(mark.vertexShader, 'vData = iData;', 'vData = iData; vAim = iAim; vClip = iClip;');
    // The stock decal lift is a constant in depth-buffer units, which grows to decimetres far away. Here the mark is
    // pulled along the line of sight instead: it stays put on the screen and clears hand-drawn, uneven walls.
    mark.vertexShader = swap(mark.vertexShader, 'gl_Position.z -= 0.00015 * gl_Position.w;',
      'vec3 toEye = uCamPos - w; float far = length(toEye);\n  gl_Position = projectionMatrix * (viewMatrix * vec4(w + toEye / max(far, 1e-3) * min(0.012 + 0.0025 * far, far * 0.3), 1.0));');
    this.decals = new Batch(scene, DMAX, mark, -2);
    const cloudy = ink({ mode: 'billboard', shape: SOFT_GLSL });
    // Ink normally leaves the normals alone, so the outlines of a wall would shine through thick smoke. Where a flash or
    // a cloud is nearly opaque it writes the empty normal instead: nothing behind it is outlined any more, and the
    // final pass draws one contour round the whole cloud. Not at night: there an empty normal means black sky.
    const day = cloudy.fragmentShader.includes('uniform float uDark;') ? ' * step(uDark, 0.3)' : '';
    cloudy.fragmentShader = swap(cloudy.fragmentShader, 'oNormal = vec4(0.0);',
      `oNormal = vec4(0.5, 0.5, 0.5, step(0.84, c.a)${day} * (step(vData.w, 9.99) + step(11.99, vData.w) * step(vData.w, 14.99) + step(35.5, vData.w)));`);
    this.soft = new Batch(scene, DRAWN, cloudy, 1);
    this.lines = new Batch(scene, TMAX, ink({ mode: 'streak', shape: STREAK_GLSL, minPx: 1.7 }), 2);

    // Particles and streaks: dense arrays, the last one fills a gap. One spare slot swallows what does not fit.
    this.P = new Float32Array((PMAX + 1) * PS); this.pn = 0;
    this.T = new Float32Array((TMAX + 1) * TS); this.tn = 0;
    this.count = new Uint16Array(BUCKETS + 1);
    this.key = new Uint16Array(PMAX + CLOUDS * LUMPS + BODY);
    this.item = new Uint16Array(PMAX + CLOUDS * LUMPS + BODY);
    this.order = new Uint16Array(PMAX + CLOUDS * LUMPS + BODY);
    this.B = new Float32Array(BODY * BS); this.bodyI = 0; this.bodyN = 0;
    this.wait = 0;                                // new particles are born this much later: the ball is still on its way
    this.from = { x: 0, y: 0, z: 0, at: -1, splat: 0.4, speed: 200 };          // the last shot
    this.inks = new Map();                        // '#rrggbb' -> rgb

    this.holeI = this.holeN = this.stainI = this.stainN = this.burnI = this.burnN = 0;
    this.temp = 0; this.tempWas = 0;
    this.blobs = new Float32Array(TEMP * 5);      // x y z size alpha
    this.blobN = 0;
    this.rings = new Float32Array(4 * 5);         // x y z age(-1 = off) size
    for (let i = 0; i < 4; i++) this.rings[i * 5 + 3] = -1;

    // Clouds.
    this.clouds = [];
    for (let i = 0; i < CLOUDS; i++) {
      this.clouds.push({ on: false, age: 0, life: 1, x: 0, y: 0, z: 0, R: 1, reach: 1, k: 0, o: new Float32Array(LUMPS * 8), p: new Float32Array(LUMPS * 5) });
    }
    this.cloudN = 0;

    // Cases.
    const mat = sketchMaterial('instanced');
    const brass = lathe([[-1, 0, 0.8, 0.8, 0.8], [-1, 1.08, 0.8, 0.8, 0.8], [-0.88, 1.08, 1, 1, 1], [-0.84, 0.86, 0.55, 0.55, 0.55], [-0.76, 1, 1, 1, 1], [0.52, 0.96, 1, 1, 1], [0.68, 0.72, 1, 1, 1], [1, 0.72, 1, 1, 1], [0.8, 0.55, 0.25, 0.25, 0.25], [0.8, 0, 0.25, 0.25, 0.25]]);
    const hull = lathe([[-1, 0, 0.8, 0.66, 0.36], [-1, 1.12, 0.8, 0.66, 0.36], [-0.88, 1.12, 0.84, 0.68, 0.36], [-0.88, 1, 0.84, 0.68, 0.36], [-0.5, 1, 0.84, 0.68, 0.36], [-0.5, 0.95, 0.74, 0.30, 0.24], [0.94, 0.95, 0.76, 0.30, 0.24], [1, 0.86, 0.6, 0.22, 0.18], [0.8, 0.6, 0.25, 0.12, 0.1], [0.8, 0, 0.25, 0.12, 0.1]], 11);
    this.brass = this._casePool(brass, mat, BRASS);
    this.hulls = this._casePool(hull, mat, HULLS);

    // Magazines.
    this.magMat = sketchMaterial('object');
    this.magGeo = new Map();
    this.mags = [];
    const plain = new THREE.BoxGeometry(0.024, 0.15, 0.055);
    const grey = new Float32Array(plain.attributes.position.count * 3).fill(0.42);
    plain.setAttribute('color', new THREE.BufferAttribute(grey, 3)); plain.computeBoundingBox(); plain.computeBoundingSphere();
    this.plainMag = this._magInfo(plain);
    for (let i = 0; i < MAGS; i++) {
      const mesh = new THREE.Mesh(plain, this.magMat);
      mesh.visible = false; mesh.matrixAutoUpdate = false; mesh.layers.enable(2); mesh.userData.noShadow = true;
      scene.add(mesh);
      this.mags.push({ on: false, body: new Tumbler(), mesh, info: this.plainMag, sounds: 0 });
    }
    this.magI = 0;

    // Camera as seen by the last update: position, right, up, forward.
    this.cam = new Float32Array(12); this.cam[3] = 1; this.cam[7] = 1; this.cam[11] = -1;
    this.heat = 0; this.heatT = 9; this.wispT = 0;
    this.gun = new Float32Array(3);               // own muzzle in camera space
    this.lastCurl = 0; this.now = 0; this.motes = 0;
    this.k = 1;
  }

  _casePool(geometry, material, max) {
    const mesh = new THREE.InstancedMesh(geometry, material, max);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3);
    geometry.setAttribute('aInstId', new THREE.InstancedBufferAttribute(Float32Array.from({ length: max }, (_, i) => 180 + (i % 60)), 1));
    mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.count = 0; mesh.visible = false; mesh.userData.noShadow = true;
    this.scene.add(mesh);
    const list = [];
    for (let i = 0; i < max; i++) list.push({ on: false, body: new Tumbler(), kind: CASES.pistol, name: 'pistol', sounds: 0, soundT: 0 });
    return { mesh, list, next: 0, used: 0, max, dirty: false };
  }

  _magInfo(geometry) {
    const b = geometry.boundingBox, cx = (b.min.x + b.max.x) / 2, cy = (b.min.y + b.max.y) / 2, cz = (b.min.z + b.max.z) / 2;
    return { geometry, cx, cy, cz, hx: Math.max(0.006, (b.max.x - b.min.x) / 2), hy: (b.max.y - b.min.y) / 2, hz: (b.max.z - b.min.z) / 2 };
  }

  // -------------------------------------------------------------------------------------------- particles

  /** Returns the offset of a new particle in this.P; the caller sets what differs from the defaults. */
  _spawn(mode, cell, x, y, z, vx, vy, vz, life, s0, s1) {
    const room = mode === M_FLASH || mode === M_JET || mode === M_FIRE ? PMAX : PMAX - 60;
    const o = (this.pn < room ? this.pn++ : PMAX) * PS, p = this.P;
    p[o] = x; p[o + 1] = y; p[o + 2] = z; p[o + 3] = vx; p[o + 4] = vy; p[o + 5] = vz;
    p[o + AGE] = -this.wait; p[o + LIFE] = life; p[o + S0] = s0; p[o + S1] = s1; p[o + ROT] = rnd() * TAU; p[o + ROTV] = 0;
    p[o + CR] = p[o + 13] = p[o + 14] = p[o + CA] = 1; p[o + SEED] = rnd(); p[o + CELLF] = cell + 0.9;
    p[o + DRAG] = 0; p[o + GRAV] = 0; p[o + ASP] = 1; p[o + FLOOR] = -1e9; p[o + MODE] = mode; p[o + FRESH] = 1;
    return o;
  }
  _tint(o, r, g, b, a = 1) { const p = this.P; p[o + CR] = r; p[o + 13] = g; p[o + 14] = b; p[o + CA] = a; }
  _dust(x, y, z, vx, vy, vz, life, s0, s1, c, a) {
    const o = this._spawn(M_PUFF, A.PUFF + (rnd() * 4 | 0), x, y, z, vx, vy, vz, life, s0, s1);
    const v = rr(0.95, 1.03);
    this._tint(o, c[0] * v, c[1] * v, c[2] * v, a);
    this.P[o + ROTV] = rr(-0.8, 0.8); this.P[o + DRAG] = 5;
    return o;
  }
  _streak(type, x, y, z, vx, vy, vz, life, width) {
    const o = (this.tn < TMAX ? this.tn++ : TMAX) * TS, t = this.T;
    t[o] = type; t[o + 1] = x; t[o + 2] = y; t[o + 3] = z; t[o + 4] = vx; t[o + 5] = vy; t[o + 6] = vz; t[o + 7] = -this.wait; t[o + 8] = life; t[o + 9] = width;
    t[o + 10] = 1; t[o + 11] = 0.7; t[o + 12] = 0.2; t[o + 13] = 1; t[o + 14] = rnd(); t[o + 15] = 0; t[o + 16] = -1e9; t[o + 17] = 1;
    return o;
  }

  /** How many of n pieces the quality level and the load of the pool allow. */
  _few(n) {
    const load = this.pn / PMAX, k = this.k * (load < 0.5 ? 1 : 1.35 - 0.7 * load) * n, f = Math.floor(k);
    return f + (rnd() < k - f ? 1 : 0);
  }

  // -------------------------------------------------------------------------------------------- guns

  /** One explosion of a few hundredths of a second. The fitted device decides where the fire goes. */
  muzzle(pos, dir, size = 1, own = false, def = null, device = 'none') {
    const x = pos.x, y = pos.y, z = pos.z, dx = dir.x, dy = dir.y, dz = dir.z;
    const quiet = size < 0.5 || device === 'suppressor', far = own ? 0 : Math.hypot(x - this.cam[0], y - this.cam[1], z - this.cam[2]);
    const k = (def && BLAST[def.cls]) || (size >= 1.3 ? BLAST.shotgun : size < 0.8 && !quiet ? BLAST.pistol : BLAST.rifle);
    const f0 = this.from;
    f0.x = x; f0.y = y; f0.z = z; f0.at = this.now; f0.splat = k.splat; f0.speed = ballSpeed(def ? def.velocity : 700);
    // A calm picture also wants a calmer flash.
    const calm = this.settings ? 0.62 + 0.38 * clamp01(this.settings.shake / 0.7) : 1, more = (def && def.flash) || (device === 'brake' ? 1.45 : 1);
    // Somebody else's flash is what gives him away: it is drawn bigger the further off it is, and one drawing longer.
    const s = (quiet ? 0.13 : (own ? 0.35 : 0.44 * clamp(far / 6, 1, 2.6)) * k.star) * rr(0.85, 1.18) * (0.55 + 0.45 * calm), hold = own || quiet ? 1 : 1.5;
    // Across the bore: u to the side, w up.
    const l = Math.hypot(dx, dz) || 1, ux = -dz / l, uz = dx / l, wx = -uz * dy, wy = uz * dx - ux * dz, wz = ux * dy;
    let o;
    if (!quiet) {
      const star = device === 'brake' ? 0.8 : device === 'comp' ? 0.85 : 1;
      o = this._spawn(M_FLASH, A.BURST + (rnd() * 4 | 0), x + dx * 0.03, y + dy * 0.03, z + dz * 0.03, 0, 0, 0, 0.031 * hold, s * star, s * star * 1.15);
      this._tint(o, 1, rr(0.66, 0.80), rr(0.20, 0.34));
      if (device === 'brake') {
        // Two chambers: flat blades of fire out to both sides, a little backwards, the front pair bigger.
        for (let i = 0; i < 4; i++) {
          const e = i & 1 ? 1 : -1, b = i < 2 ? 0 : 0.035, q = (i < 2 ? 1.5 : 1.0) * s * rr(0.85, 1.2);
          this._jet(A.JET + (rnd() * 3 | 0), x - dx * b, y - dy * b, z - dz * b, ux * e - dx * 0.24, rr(-0.10, 0.12) - dy * 0.24, uz * e - dz * 0.24, 0.036 * hold, q, rr(0.40, 0.55));
        }
      } else if (device === 'comp') {
        // Slots on the top: three tongues that push the muzzle down.
        for (let i = -1; i < 2; i++) {
          const q = s * (i ? 0.95 : 1.3) * rr(0.85, 1.15), e = i * 0.62;
          this._jet(A.JET + (rnd() * 3 | 0), x - dx * 0.02, y - dy * 0.02, z - dz * 0.02, wx + ux * e + dx * 0.2, wy + dy * 0.2, wz + uz * e + dz * 0.2, 0.034 * hold, q, rr(0.42, 0.55));
        }
      } else {
        const n = k.petals + (rnd() < 0.5 ? 1 : 0), a0 = rnd() * TAU;
        for (let i = 0; i < n; i++) {
          const a = a0 + (i / n) * TAU + rr(-0.5, 0.5), c = Math.cos(a), e = Math.sin(a), f = rr(0.25, 0.8);
          this._jet(A.TONGUE + (rnd() * 2 | 0), x, y, z, ux * c + wx * e + dx * f, wy * e + dy * f, uz * c + wz * e + dz * f, 0.028 * hold, s * rr(0.5, 0.9), rr(0.34, 0.5));
        }
      }
    }
    const len = s * k.ahead * rr(1.0, 1.5) * (device === 'brake' ? 0.62 : 1);
    o = this._jet(A.TONGUE + (rnd() * 2 | 0), x, y, z, dx, dy, dz, 0.031 * hold, len, rr(0.36, 0.56) * (k === BLAST.shotgun ? 1.35 : 1));
    if (quiet) this.P[o + CA] = 0.55;
    // Burning grains: they outrun the flame and die at once.
    for (let i = quiet ? 0 : this._few(k.sparks * more); i > 0; i--) {
      const v = rr(7, 26), a = rnd() * TAU, e = rr(0.04, 0.3) * v, side = device === 'brake' && i & 1 ? sgn() * v * 0.7 : 0;
      o = this._streak(T_SPARK, x, y, z, dx * v + (ux * Math.cos(a) + wx * Math.sin(a)) * e + ux * side, dy * v + wy * Math.sin(a) * e, dz * v + (uz * Math.cos(a) + wz * Math.sin(a)) * e + uz * side, rr(0.035, 0.13), rr(0.006, 0.012));
      this.T[o + 11] = rr(0.62, 0.86); this.T[o + 12] = rr(0.2, 0.42);
    }
    if (this.renderer) {
      const q = (quiet ? 0.10 : k.light * more) * calm * rr(0.88, 1.1);
      this.renderer.addLight(x + dx * 0.18, y + dy * 0.18, z + dz * 0.18, 2.3 * q, 1.62 * q, 0.80 * q, quiet ? 1.6 : k.reach * Math.pow(more, 0.35), quiet ? 0.035 : 0.062);
    }
    size *= k.smoke;
    // Gas is thrown forward and stops almost at once.
    for (let i = quiet ? 1 : this._few(0.5 + 0.7 * k.smoke); i > 0; i--) {
      const v = rr(2.2, 4.2);
      o = this._dust(x + dx * 0.08, y + dy * 0.08, z + dz * 0.08, dx * v + rr(-0.3, 0.3), dy * v + rr(0.1, 0.5), dz * v + rr(-0.3, 0.3), rr(0.28, 0.5), s * 0.35, (s + 0.1) * rr(0.9, 1.4), GAS, own ? 0.30 : 0.5);
      this.P[o + CELLF] = Math.floor(this.P[o + CELLF]) + 0.5; this.P[o + DRAG] = 8;
    }
    if (this.now - this.lastCurl > 0.16 || this.now < this.lastCurl) {
      this.lastCurl = this.now;
      this.wisp(x, y, z, 0.2 + 0.16 * size, rr(0.7, 1.15));
    }
    if (own) {
      const c = this.cam, px = x - c[0], py = y - c[1], pz = z - c[2];
      this.gun[0] = px * c[3] + py * c[4] + pz * c[5]; this.gun[1] = px * c[6] + py * c[7] + pz * c[8]; this.gun[2] = px * c[9] + py * c[10] + pz * c[11];
      this.heat = Math.min(1, this.heat + 0.1 + 0.16 * size); this.heatT = 0;
    }
  }

  /** A curl of smoke that uncoils while it rises. */
  wisp(x, y, z, size = 0.3, life = 1) {
    const o = this._spawn(M_CURL, A.CURL + (rnd() * 2 | 0), x, y + size * 0.3, z, rr(-0.09, 0.09), rr(0.32, 0.5), rr(-0.09, 0.09), life, size * 0.45, size * 1.25);
    this._tint(o, 0.80, 0.80, 0.83, 0.62);
    this.P[o + ROT] = rr(-0.35, 0.35); this.P[o + ROTV] = rr(-0.25, 0.25); this.P[o + ASP] = rr(1.1, 1.5); this.P[o + DRAG] = 0.5;
  }

  /** A tongue of fire from (x, y, z) along (dx, dy, dz), any length of vector. */
  _jet(cell, x, y, z, dx, dy, dz, life, len, wide) {
    const q = 1 / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1), o = this._spawn(M_JET, cell, x, y, z, dx * q, dy * q, dz * q, life, len, len * 1.12);
    this._tint(o, 1, rr(0.58, 0.76), rr(0.17, 0.3)); this.P[o + ASP] = wide;
    return o;
  }

  /** '#rrggbb' -> three numbers, a little deeper than on the screen: it is wet. */
  _ink(color) {
    if (!color) return INK;
    let c = this.inks.get(color);
    if (!c) {
      const v = parseInt(String(color).slice(1), 16) || 0, r = (v >> 16 & 255) / 255, g = (v >> 8 & 255) / 255, b = (v & 255) / 255, m = (r + g + b) / 3;
      c = [clamp01(m + (r - m) * 1.08) * 0.9, clamp01(m + (g - m) * 1.08) * 0.9, clamp01(m + (b - m) * 1.08) * 0.9];
      this.inks.set(color, c);
    }
    return c;
  }
  /** Seconds until the ball of the shot that is being worked out right now gets to a point. */
  _late(x, y, z) {
    const f = this.from;
    return f.at === this.now ? Math.min(0.5, Math.hypot(x - f.x, y - f.y, z - f.z) / f.speed) : 0;
  }

  /** The ball of paint on its way from a to b. speed = that of the weapon, m/s. */
  tracer(ax, ay, az, bx, by, bz, speed = 700, color = null) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(l > 0.5)) return;
    const v = ballSpeed(speed), life = Math.min(l, 90) / v, c = this._ink(color);
    dx *= v / l; dy *= v / l; dz *= v / l;
    let o = this._spawn(M_BALL, A.BALL, ax, ay, az, dx, dy, dz, life, 0.036, 0.036);
    this._tint(o, c[0], c[1], c[2]); this.P[o + ROT] = 0;
    o = this._streak(T_SMEAR, ax, ay, az, dx, dy, dz, life, 0.034);
    const t = this.T;
    t[o + 10] = c[0]; t[o + 11] = c[1]; t[o + 12] = c[2]; t[o + 13] = 0.85; t[o + 15] = v * 0.0085;
  }

  /** A ball bursts on a wall: wet paint first, then what the knock takes off the wall. */
  impact(x, y, z, nx, ny, nz, mat = 'concrete', big = false, color = null) {
    const m = MATERIALS[mat] || MATERIALS.concrete, w = this.world, f = this.from;
    let k = big ? 1.45 : 1;
    const floor = this._floorUnder(x + nx * 0.25, y + ny * 0.05, z + nz * 0.25);
    if (color) {
      const c = this._ink(color), shot = f.at === this.now, wide = shot ? f.splat : big ? 0.48 : 0.36;
      let dx = -nx, dy = -ny, dz = -nz;
      if (shot) { const l = Math.hypot(x - f.x, y - f.y, z - f.z); if (l > 0.05) { dx = (x - f.x) / l; dy = (y - f.y) / l; dz = (z - f.z) / l; } }
      this.wait = this._late(x, y, z);
      this._splat(x, y, z, nx, ny, nz, dx, dy, dz, wide * rr(0.82, 1.2), c, 0, this.wait, floor);
      // The crown that jumps back off the wall, and drops that go on the way the ball went.
      let o = this._spawn(M_MARK, A.PAINT + (rnd() * S.ROUNDS | 0), x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, nx * 0.9, ny * 0.9, nz * 0.9, 0.085, wide * 0.3, wide * 0.95);
      this._tint(o, c[0], c[1], c[2], 0.95);
      const vn = dx * nx + dy * ny + dz * nz, tx = dx - nx * vn, ty = dy - ny * vn, tz = dz - nz * vn;
      for (let i = this._few(wide > 0.28 ? 7 : 3); i > 0; i--) {
        const v = rr(1.2, 5), e = rr(0.4, 1);
        o = this._streak(T_DROP, x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, (nx * e + tx * 1.3 + rr(-0.6, 0.6)) * v, (ny * e + ty * 1.3 + rr(-0.3, 0.8)) * v, (nz * e + tz * 1.3 + rr(-0.6, 0.6)) * v, rr(0.18, 0.5), rr(0.009, 0.021));
        const t = this.T, q = rr(0.8, 1.1);
        t[o + 10] = c[0] * q; t[o + 11] = c[1] * q; t[o + 12] = c[2] * q; t[o + 16] = floor;
      }
      k *= 0.72;
    }
    // The mark.
    const size = m.size * k * rr(0.85, 1.18), cell = m.mark + (rnd() * m.marks | 0);
    this._mark(0, x, y, z, nx, ny, nz, size, m.mark === A.WOOD ? rr(-0.1, 0.1) + (rnd() < 0.5 ? Math.PI : 0) : rnd() * TAU, m.chip[0], m.chip[1], m.chip[2], 1, cell, this.wait);

    // Dust: one slow lump that stays, one jet along the normal.
    let n = this._few(2.2 * k);
    for (let i = 0; i < n; i++) {
      const v = i ? rr(1.6, 3.4) : rr(0.5, 1.1), s = (0.115 + 0.055 * i) * k * m.puff;
      this._dust(x + nx * 0.03, y + ny * 0.03, z + nz * 0.03, nx * v + rr(-0.5, 0.5), ny * v + rr(-0.1, 0.6), nz * v + rr(-0.5, 0.5),
        rr(0.38, 0.75) * (0.7 + 0.3 * m.puff), s, s * rr(2.6, 4.2), m.dust, 0.92);
    }
    n = m.count ? this._few(m.count * k) : 0;
    for (let i = 0; i < n; i++) {
      const v = rr(1.2, 4.2), o = this._spawn(M_CHIP, m.bits + (rnd() * m.bitN | 0), x + nx * 0.02, y + ny * 0.02, z + nz * 0.02,
        nx * v + rr(-1.5, 1.5), ny * v + rr(-0.6, 2.2), nz * v + rr(-1.5, 1.5), rr(0.6, 1.15), 0, 0);
      const s = (m.bits === A.SPLINTER ? rr(0.05, 0.12) : rr(0.018, 0.046)) * (big ? 1.25 : 1), q = rr(0.88, 1.04), c = i & 1 ? m.dust : m.chip, p = this.P;
      p[o + S0] = p[o + S1] = s; p[o + ROTV] = rr(-16, 16); p[o + GRAV] = G; p[o + FLOOR] = floor + s * 0.3;
      this._tint(o, c[0] * q, c[1] * q, c[2] * q, mat === 'glass' ? 0.8 : 1);
    }
    if (mat === 'metal') {
      let o = this._spawn(M_MARK, A.PING, x + nx * 0.03, y + ny * 0.03, z + nz * 0.03, 0, 0, 0, 0.11, 0.16 * k, 0.34 * k);
      this._tint(o, 0.55, 0.55, 0.6); this.P[o + ROTV] = 0;
      n = this._few((color ? 3 : 9) * k);
      for (let i = 0; i < n; i++) {
        const v = rr(2.5, 8.5);
        o = this._streak(T_SPARK, x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, nx * v * 0.6 + rr(-3.4, 3.4), ny * v * 0.6 + rr(-1.5, 4), nz * v * 0.6 + rr(-3.4, 3.4), rr(0.14, 0.42), rr(0.010, 0.018));
        this.T[o + 11] = rr(0.55, 0.8); this.T[o + 12] = rr(0.1, 0.3); this.T[o + 16] = floor;
      }
      if (this.renderer && !color) this.renderer.addLight(x + nx * 0.1, y + ny * 0.1, z + nz * 0.1, 0.9, 0.62, 0.3, 1.5, 0.05);
    } else if (w && (mat === 'glass' || mat === 'tile')) {
      const o = this._spawn(M_MARK, A.PING, x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, 0, 0, 0, 0.08, 0.12 * k, 0.24 * k);
      this._tint(o, 0.6, 0.66, 0.7, 0.8);
    } else if (mat !== 'carpet') {
      // The knock itself: a few hard pencil ticks round the hole, gone after three drawings.
      const o = this._spawn(M_MARK, A.PING, x + nx * 0.04, y + ny * 0.04, z + nz * 0.04, 0, 0, 0, 0.085, 0.13 * k, 0.36 * k);
      this._tint(o, 0.36, 0.34, 0.34, mat === 'dirt' ? 0.55 : 0.85);
    }
    this.wait = 0;
  }

  // -------------------------------------------------------------------------------------------- paint

  /** Somebody is hit at (x, y, z) by a ball flying along d: a burst, a splat on the limb, spray behind and below. */
  ink(x, y, z, dx, dy, dz, amount = 1, color = null) {
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1, w = this.world, c = this._ink(color);
    dx /= l; dy /= l; dz /= l;
    const late = this.wait = this._late(x, y, z), few = amount < 0.6;
    this._stick(x, y, z, dx, dy, dz, few ? rr(0.12, 0.17) : rr(0.20, 0.27) * (0.8 + 0.2 * amount), c, late);
    let o = this._spawn(M_MARK, A.PAINT + (rnd() * S.ROUNDS | 0), x - dx * 0.05, y - dy * 0.05, z - dz * 0.05, -dx * 0.8, 0.2, -dz * 0.8, 0.13, 0.10 * amount + 0.05, 0.34 * amount + 0.14);
    this._tint(o, c[0], c[1], c[2], 0.95);
    o = this._dust(x + dx * 0.08, y + dy * 0.08, z + dz * 0.08, dx * 1.6, dy * 1.6 + 0.2, dz * 1.6, 0.26, 0.08, 0.26 * amount + 0.06, c, 0.36);

    const n = this._few(4 + 9 * amount), floor = this._floorUnder(x, y, z), t = this.T;
    for (let i = 0; i < n; i++) {
      const v = rr(2.5, 8), e = i % 3 === 0 ? -0.4 : 1, q = rr(0.75, 1.12);                  // a third comes back towards the shooter
      o = this._streak(T_DROP, x, y, z, (dx * e + rr(-0.42, 0.42)) * v, (dy * e + rr(-0.25, 0.55)) * v, (dz * e + rr(-0.42, 0.42)) * v, rr(0.22, 0.5), rr(0.010, 0.026));
      t[o + 10] = c[0] * q; t[o + 11] = c[1] * q; t[o + 12] = c[2] * q; t[o + 16] = floor;
    }
    // Spray on what is behind: the stronger the hit the more of it, the further the wall the wider and thinner.
    for (let i = amount > 1 ? 3 : amount > 0.6 ? 2 : 1; i > 0; i--) {
      const s = i > 1 ? 0.2 : 0.05;
      let ex = dx + rr(-s, s), ey = dy + rr(-s, s) - (i === 3 ? 0.3 : 0), ez = dz + rr(-s, s);
      const q = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez); ex *= q; ey *= q; ez *= q;
      if (!w.raycast(x, y, z, ex, ey, ez, 4.2, _hit)) continue;
      const d = _hit.t;
      this._splat(_hit.x, _hit.y, _hit.z, _hit.nx, _hit.ny, _hit.nz, ex, ey, ez, (i === 1 ? rr(0.42, 0.55) + d * 0.09 : rr(0.24, 0.38)) * (0.6 + 0.4 * Math.min(1.3, amount)), c, i === 1 || d > 1.6 ? 1 : 0, late + d / 14, floor);
    }
    for (let i = amount > 0.6 ? 2 : 1; i > 0; i--) {
      const k = rr(0.1, 0.8), px = x + dx * k + rr(-0.22, 0.22), pz = z + dz * k + rr(-0.22, 0.22);
      if (w.raycast(px, y, pz, 0, -1, 0, 2.6, _hit)) this._splat(_hit.x, _hit.y, _hit.z, _hit.nx, _hit.ny, _hit.nz, dx * 0.4, -1, dz * 0.4, rr(0.2, 0.42) * (0.6 + 0.4 * amount), c, i & 1, late + 0.12 + _hit.t * 0.22, floor);
    }
    this.wait = 0;
  }

  /** How far the wall goes on from (x, y, z) along one axis, at most `need` metres. `box` = the wall that was hit. */
  _goesOn(x, y, z, nx, ny, nz, dx, dy, dz, need, box) {
    if (box < 0) return need;
    const w = this.world, i = Math.abs(dx) > 0.5 ? 0 : Math.abs(dy) > 0.5 ? 1 : 2, s = dx + dy + dz, o = box * 6 + i, c = i === 0 ? x : i === 1 ? y : z;
    const gap = s > 0 ? w.box[o + 3] - c : c - w.box[o];
    if (gap >= need) return need;
    // It may go on in the next box: look a little past the edge.
    const e = Math.max(0, gap) + 0.03;
    return w.raycast(x + nx * 0.03 + dx * e, y + ny * 0.03 + dy * e, z + nz * 0.03 + dz * e, -nx, -ny, -nz, 0.06, _hit) ? need : Math.max(0, gap);
  }

  /**
   * Wet paint on a surface. d = where the ball was going, size = width of the stain when hit head-on, thin = 1 for loose
   * drops, late = seconds until it gets there. Recycles the oldest one.
   */
  _splat(x, y, z, nx, ny, nz, dx, dy, dz, size, c, thin, late, floor) {
    const D = this.decals, i = TEMP + HOLES + this.stainI, o = i * 4, w = this.world, wall = Math.abs(ny) < 0.6;
    this.stainI = (this.stainI + 1) % STAINS;
    if (this.stainN < STAINS) this.stainN++;
    // The same two axes across the surface as in the shader.
    let ax = nz, ay = 0, az = -nx;
    if (Math.abs(ny) > 0.9) { ax = ny; ay = -nx; az = 0; }
    const q = 1 / (Math.sqrt(ax * ax + ay * ay + az * az) || 1); ax *= q; ay *= q; az *= q;
    const bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax;
    const tu = dx * ax + dy * ay + dz * az, tv = dx * bx + dy * by + dz * bz, graze = Math.min(1, Math.sqrt(tu * tu + tv * tv));
    const fan = !thin && graze > rr(0.42, 0.66), angle = graze > 0.12 ? Math.atan2(tv, tu) + rr(-0.18, 0.18) : rnd() * TAU;
    const stretch = 1 + (fan ? 0.55 : 0.35) * graze * graze, W = size * stretch * (fan ? 1.25 : 1), shift = fan ? W * 0.22 : 0;
    const su = Math.cos(angle) * shift, sv = Math.sin(angle) * shift;
    // Only thick paint on a wall runs, and not beyond the skirting board.
    let run = wall && !thin && rnd() < 0.86 ? size * rr(0.7, 2.3) : 0;
    if (run) run = clamp(y + sv - W * 0.3 - floor, 0, run);
    const down = W * 0.5 + run, box = w && w.box && w.raycast(x + nx * 0.03, y + ny * 0.03, z + nz * 0.03, -nx, -ny, -nz, 0.08, _hit) ? _hit.box : -1;
    const L = this._goesOn(x, y, z, nx, ny, nz, -ax, -ay, -az, W, box), R = this._goesOn(x, y, z, nx, ny, nz, ax, ay, az, W, box);
    const B = this._goesOn(x, y, z, nx, ny, nz, -bx, -by, -bz, down + W * 0.5, box), U = this._goesOn(x, y, z, nx, ny, nz, bx, by, bz, W, box);
    const cv = sv - run * 0.5, e = 1 / W;
    D.pos[o] = x + ax * su + bx * cv; D.pos[o + 1] = y + ay * su + by * cv; D.pos[o + 2] = z + az * su + bz * cv; D.pos[o + 3] = W;
    D.dir[o] = nx; D.dir[o + 1] = ny; D.dir[o + 2] = nz; D.dir[o + 3] = 0;
    const v = rr(0.9, 1.06);
    D.col[o] = c[0] * v; D.col[o + 1] = c[1] * v; D.col[o + 2] = c[2] * v; D.col[o + 3] = 0.97;
    D.dat[o] = sketch.uTime.value + late; D.dat[o + 1] = rnd(); D.dat[o + 2] = 1 + run * e;
    D.dat[o + 3] = A.PAINT + (thin ? S.MIST + (rnd() * S.MISTS | 0) : fan ? S.FAN + (rnd() * S.FANS | 0) : rnd() * S.ROUNDS | 0) + 0.5;
    D.aim[o] = angle; D.aim[o + 1] = stretch; D.aim[o + 2] = run * e; D.aim[o + 3] = e;
    D.clip[o] = (L + su) * e; D.clip[o + 1] = (R - su) * e; D.clip[o + 2] = (B + cv) * e; D.clip[o + 3] = (U - cv) * e;
    D.touch(i, 1);
  }

  /** The instanced pieces the figures are drawn with: [mesh, centre and half size of its shape], found once. */
  _pieces() {
    const F = this.figures;
    if (!F || !F.group) return null;
    if (this.bodyOf !== F) {
      this.bodyOf = F; this.pieces = [];
      for (const mesh of F.group.children) {
        if (!mesh.isInstancedMesh) continue;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const b = mesh.geometry.boundingBox;
        this.pieces.push({ mesh, cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2, cz: (b.min.z + b.max.z) / 2, hx: (b.max.x - b.min.x) / 2, hy: (b.max.y - b.min.y) / 2, hz: (b.max.z - b.min.z) / 2 });
      }
    }
    return this.pieces;
  }
  /**
   * Paint that stays on the piece of a body it hit, a ball flying along d. It is kept in the frame of that drawn piece,
   * so it follows the figure through everything it does.
   */
  _stick(x, y, z, dx, dy, dz, size, c, late) {
    const list = this._pieces();
    if (!list) return;
    let best = 0.12, which = -1, inst = 0, u = 0, v = 0, w = 0;
    for (let k = 0; k < list.length; k++) {
      const q = list[k], m = q.mesh.instanceMatrix.array, n = q.mesh.count;
      for (let i = 0; i < n; i++) {
        const o = i * 16, px = x - m[o + 12], py = y - m[o + 13], pz = z - m[o + 14];
        if (px * px + py * py + pz * pz > 0.2) continue;
        const sx = m[o] * m[o] + m[o + 1] * m[o + 1] + m[o + 2] * m[o + 2], sy = m[o + 4] * m[o + 4] + m[o + 5] * m[o + 5] + m[o + 6] * m[o + 6], sz = m[o + 8] * m[o + 8] + m[o + 9] * m[o + 9] + m[o + 10] * m[o + 10];
        const lx = Math.sqrt(sx), ly = Math.sqrt(sy), lz = Math.sqrt(sz);
        if (!(Math.min(q.hx * lx, q.hy * ly, q.hz * lz) > 0.018)) continue;          // eyes, straps and whatever is not drawn now
        const a = (px * m[o] + py * m[o + 1] + pz * m[o + 2]) / sx - q.cx, b = (px * m[o + 4] + py * m[o + 5] + pz * m[o + 6]) / sy - q.cy, e = (px * m[o + 8] + py * m[o + 9] + pz * m[o + 10]) / sz - q.cz;
        const ca = clamp(a, -q.hx, q.hx), cb = clamp(b, -q.hy, q.hy), ce = clamp(e, -q.hz, q.hz), d = Math.hypot((a - ca) * lx, (b - cb) * ly, (e - ce) * lz);
        if (d < best) { best = d; which = k; inst = i; u = ca + q.cx; v = cb + q.cy; w = ce + q.cz; }
      }
    }
    if (which < 0) return;
    const m = list[which].mesh.instanceMatrix.array, o = inst * 16, b = this.B, e = this.bodyI * BS;
    this.bodyI = (this.bodyI + 1) % BODY;
    b[e] = 1; b[e + 1] = which; b[e + 2] = inst; b[e + 3] = u; b[e + 4] = v; b[e + 5] = w;
    // It faces where the ball came from, in the turned but not stretched frame of the piece.
    for (let a = 0; a < 3; a++) { const q = o + a * 4, s = 1 / (Math.hypot(m[q], m[q + 1], m[q + 2]) || 1); b[e + 6 + a] = -(dx * m[q] + dy * m[q + 1] + dz * m[q + 2]) * s; }
    b[e + 9] = size; b[e + 10] = c[0]; b[e + 11] = c[1]; b[e + 12] = c[2]; b[e + 13] = this.now + late; b[e + 14] = rnd(); b[e + 15] = A.PAINT + (rnd() * S.ROUNDS | 0);
    b[e + 16] = x; b[e + 17] = y; b[e + 18] = z; b[e + 19] = 0;
  }
  /** Where the paint on people is now. A figure that jumped to another place is a new one: it starts clean. */
  _moveBody() {
    const list = this._pieces(), b = this.B, c = this.cam;
    this.bodyN = 0;
    if (!list) return;
    for (let i = 0; i < BODY; i++) {
      const e = i * BS;
      if (!b[e]) continue;
      const M = list[b[e + 1]].mesh, m = M.instanceMatrix.array, o = b[e + 2] * 16, u = b[e + 3], v = b[e + 4], w = b[e + 5];
      b[e + 19] = 0;
      if (b[e + 2] >= M.count) { b[e] = 0; continue; }
      const r0 = Math.hypot(m[o], m[o + 1], m[o + 2]), r1 = Math.hypot(m[o + 4], m[o + 5], m[o + 6]), r2 = Math.hypot(m[o + 8], m[o + 9], m[o + 10]);
      if (r1 < 1e-4 || r0 < 1e-4 || r2 < 1e-4) continue;                  // not drawn right now
      const p = b[e + 6] / r0, q = b[e + 7] / r1, s = b[e + 8] / r2;
      const nx = m[o] * p + m[o + 4] * q + m[o + 8] * s, ny = m[o + 1] * p + m[o + 5] * q + m[o + 9] * s, nz = m[o + 2] * p + m[o + 6] * q + m[o + 10] * s;
      const x = m[o + 12] + m[o] * u + m[o + 4] * v + m[o + 8] * w, y = m[o + 13] + m[o + 1] * u + m[o + 5] * v + m[o + 9] * w, z = m[o + 14] + m[o + 2] * u + m[o + 6] * v + m[o + 10] * w;
      if (Math.abs(x - b[e + 16]) + Math.abs(y - b[e + 17]) + Math.abs(z - b[e + 18]) > 2.5) { b[e] = 0; continue; }
      b[e + 16] = x; b[e + 17] = y; b[e + 18] = z;
      const vx = c[0] - x, vy = c[1] - y, vz = c[2] - z, d = Math.hypot(vx, vy, vz) || 1;
      b[e + 19] = b[e + 13] <= this.now ? smoothstep(-0.35, 0.1, (nx * vx + ny * vy + nz * vz) / d) : 0;
      this.bodyN++;
    }
  }

  // -------------------------------------------------------------------------------------------- marks

  /** Largest half size of a mark that does not hang over the edge of the surface it lies on. */
  _fit(x, y, z, nx, ny, nz, half) {
    const w = this.world, ax = Math.abs(nx) > 0.9 ? 0 : Math.abs(ny) > 0.9 ? 1 : Math.abs(nz) > 0.9 ? 2 : -1;
    if (!w || ax < 0 || !w.box || !w.raycast(x + nx * 0.03, y + ny * 0.03, z + nz * 0.03, -nx, -ny, -nz, 0.08, _hit) || _hit.box < 0) return half;
    const b = w.box, k = _hit.box * 6, least = half * 0.4;
    for (let i = 0; i < 3; i++) {
      if (i === ax) continue;
      const c = i === 0 ? x : i === 1 ? y : z;
      for (let s = -1; s < 2; s += 2) {
        const gap = s < 0 ? c - b[k + i] : b[k + 3 + i] - c;
        if (gap >= half) continue;
        // The wall may go on in the next box: look a little past the edge.
        const e = (gap + Math.min(half - gap, 0.06) * 0.7) * s;
        if (w.raycast(x + nx * 0.03 + (i === 0 ? e : 0), y + ny * 0.03 + (i === 1 ? e : 0), z + nz * 0.03 + (i === 2 ? e : 0), -nx, -ny, -nz, 0.06, _hit)) continue;
        half = Math.max(least, gap);
      }
    }
    return half;
  }

  /** set: 0 scuffs, 2 scorch marks. The oldest mark of its own set is replaced. */
  _mark(set, x, y, z, nx, ny, nz, size, rot, r, g, b, a, cell, delay) {
    let i;
    if (set === 0) { i = TEMP + this.holeI; this.holeI = (this.holeI + 1) % HOLES; if (this.holeN < HOLES) this.holeN++; }
    else { i = TEMP + HOLES + STAINS + this.burnI; this.burnI = (this.burnI + 1) % BURNS; if (this.burnN < BURNS) this.burnN++; }
    this._putMark(i, x, y, z, nx, ny, nz, this._fit(x, y, z, nx, ny, nz, size * 0.45) / 0.45, rot, r, g, b, a, cell, sketch.uTime.value + delay);
    this.decals.touch(i, 1);
  }
  _putMark(i, x, y, z, nx, ny, nz, size, rot, r, g, b, a, cell, born) {
    const d = this.decals, o = i * 4;
    d.pos[o] = x; d.pos[o + 1] = y; d.pos[o + 2] = z; d.pos[o + 3] = size;
    d.dir[o] = nx; d.dir[o + 1] = ny; d.dir[o + 2] = nz; d.dir[o + 3] = rot;
    d.col[o] = r; d.col[o + 1] = g; d.col[o + 2] = b; d.col[o + 3] = a;
    d.dat[o] = born; d.dat[o + 1] = rnd(); d.dat[o + 2] = 1; d.dat[o + 3] = cell + 0.5;
  }
  _floorUnder(x, y, z) { const f = this.world ? this.world.floorBelow(x, y, z, 6) : -Infinity; return f > -1e8 ? f : -1e9; }

  /** Contact shadow for the coming frame. */
  shadow(x, y, z, size, alpha) {
    if (this.blobN >= TEMP - 4 || alpha < 0.02) return;
    const o = this.blobN++ * 5, b = this.blobs;
    b[o] = x; b[o + 1] = y; b[o + 2] = z; b[o + 3] = size; b[o + 4] = alpha;
  }

  // -------------------------------------------------------------------------------------------- things that fall

  shell(pos, vel, kind = 'rifle') {
    const c = CASES[kind] || CASES.rifle, set = c.set ? this.hulls : this.brass;
    const i = set.next, s = set.list[i];
    set.next = (set.next + 1) % set.max;
    if (set.used < set.max) set.used++;
    s.on = true; s.kind = c; s.name = CASES[kind] ? kind : 'rifle'; s.sounds = 0; s.soundT = 0;
    const b = s.body;
    b.shape(c.r, c.half, { bounce: c.set ? 0.3 : 0.44, roll: c.set ? 0.9 : 1.1, spin: 46 }).start(pos.x, pos.y, pos.z, vel.x, vel.y, vel.z);
    // Leaves the port lying along the direction it is thrown across, spinning end over end.
    _q.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    b.qx = _q.x; b.qy = _q.y; b.qz = _q.z; b.qw = _q.w;
    b.wx = rr(14, 34) * sgn(); b.wy = rr(-14, 14); b.wz = rr(14, 34) * sgn();
    const v = rr(0.92, 1.05);
    set.mesh.instanceColor.setXYZ(i, c.tint[0] * v, c.tint[1] * v, c.tint[2] * v);
    set.mesh.instanceColor.needsUpdate = true;
    set.dirty = true;
  }

  /** pos / quat: where the origin of the magazine part of the weapon model is right now, in world space. */
  dropMag(pos, vel, quat, weaponId, geometry = null) {
    const key = geometry || weaponId;          // the geometry tells an extended magazine from a plain one
    let info = this.magGeo.get(key);
    if (!info && geometry) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      info = this._magInfo(geometry); this.magGeo.set(key, info);
    }
    if (!info) {
      info = this.plainMag;
      try {
        const parts = getWeaponModel(weaponId).parts, p = parts.mag || parts.speedloader;
        if (p) { if (!p.geometry.boundingBox) p.geometry.computeBoundingBox(); info = this._magInfo(p.geometry); }
      } catch { /* unknown weapon: the plain box will do */ }
      this.magGeo.set(weaponId, info);
    }
    const m = this.mags[this.magI];
    this.magI = (this.magI + 1) % MAGS;
    m.on = true; m.info = info; m.sounds = 0; m.mesh.geometry = info.geometry;
    if (quat) _q.set(quat.x, quat.y, quat.z, quat.w).normalize(); else _q.set(0, 0, 0, 1);
    _c.set(info.cx, info.cy, info.cz).applyQuaternion(_q);
    const b = m.body, v = vel || ZERO;
    b.boxShape(info.hx, info.hy, info.hz).start(pos.x + _c.x, pos.y + _c.y, pos.z + _c.z, v.x, v.y, v.z);
    b.qx = _q.x; b.qy = _q.y; b.qz = _q.z; b.qw = _q.w;
    b.wx = rr(-2.6, 2.6); b.wy = rr(-1.5, 1.5); b.wz = rr(-2.6, 2.6);
  }

  _moveCases(set, dt) {
    if (!set.used) return 0;
    const list = set.list, e = set.mesh.instanceMatrix.array;
    let awake = 0, moved = set.dirty;
    for (let i = 0; i < set.used; i++) {
      const s = list[i], b = s.body;
      if (!s.on || (b.asleep && !set.dirty)) continue;
      if (!b.asleep) {
        awake++; moved = true;
        const v = b.step(this.world, dt);
        if (b.y < -80) { b.asleep = true; s.on = false; }
        s.soundT += dt;
        // One recording holds a whole tumble; a second one only after a real second fall.
        if (v > 0.9 && this.audio && (s.sounds === 0 || (s.sounds === 1 && s.soundT > 0.55 && v > 1.8))) {
          s.sounds++; s.soundT = 0; this.audio.shell(b.mat, b.x, b.y, b.z, s.name);
        }
      }
      const c = s.kind, o = i * 16, { qx, qy, qz, qw } = b, r = s.on ? c.r : 0, h = s.on ? c.sy : 0;
      e[o] = (1 - 2 * (qy * qy + qz * qz)) * r; e[o + 1] = 2 * (qx * qy + qw * qz) * r; e[o + 2] = 2 * (qx * qz - qw * qy) * r; e[o + 3] = 0;
      e[o + 4] = 2 * (qx * qy - qw * qz) * h; e[o + 5] = (1 - 2 * (qx * qx + qz * qz)) * h; e[o + 6] = 2 * (qy * qz + qw * qx) * h; e[o + 7] = 0;
      e[o + 8] = 2 * (qx * qz + qw * qy) * r; e[o + 9] = 2 * (qy * qz - qw * qx) * r; e[o + 10] = (1 - 2 * (qx * qx + qy * qy)) * r; e[o + 11] = 0;
      e[o + 12] = b.x; e[o + 13] = b.y; e[o + 14] = b.z; e[o + 15] = 1;
    }
    set.dirty = false;
    if (moved) set.mesh.instanceMatrix.needsUpdate = true;
    set.mesh.count = set.used; set.mesh.visible = true;
    return awake;
  }

  _moveMags(dt) {
    let awake = 0;
    for (let i = 0; i < MAGS; i++) {
      const m = this.mags[i], b = m.body;
      if (!m.on) continue;
      if (!b.asleep) {
        awake++;
        const v = b.step(this.world, dt);
        if (b.y < -80) { m.on = false; m.mesh.visible = false; continue; }
        if (v > 0.8 && m.sounds < 2 && this.audio) {
          this.audio.foley('magTap', m.sounds ? 0.5 : Math.min(1.3, 0.5 + v * 0.18), b);
          if (!m.sounds) this.audio.shell(b.mat, b.x, b.y, b.z, 'shotgun');
          m.sounds++;
        }
        _q.set(b.qx, b.qy, b.qz, b.qw); _c.set(m.info.cx, m.info.cy, m.info.cz).applyQuaternion(_q);
        m.mesh.matrix.compose(_p.set(b.x - _c.x, b.y - _c.y, b.z - _c.z), _q, _s.set(1, 1, 1));
        m.mesh.matrixWorldNeedsUpdate = true;
        m.mesh.visible = true;
      }
      if (b.grounded) this.shadow(b.x, b.floor, b.z, 0.13 + b.hy * 1.6, 0.5);
    }
    return awake;
  }

  // -------------------------------------------------------------------------------------------- clouds and bangs

  puff(x, y, z, size = 0.5, life = 0.8) {
    const n = Math.max(1, this._few(4));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd(), v = size * rr(0.4, 1.3);
      this._dust(x + Math.cos(a) * size * 0.14, y + rr(0, size * 0.2), z + Math.sin(a) * size * 0.14, Math.cos(a) * v, rr(0.2, 0.7) * size + 0.15, Math.sin(a) * v,
        life * rr(0.75, 1.15), size * 0.3, size * rr(0.75, 1.05), PALE, 0.9);
    }
  }

  flashbang(x, y, z) {
    let o = this._spawn(M_FLASH, A.BURST + (rnd() * 4 | 0), x, y + 0.1, z, 0, 0, 0, 0.09, 2.4, 3.4);
    this._tint(o, 1, 0.96, 0.78);
    o = this._spawn(M_FLASH, A.BURST + (rnd() * 4 | 0), x, y + 0.1, z, 0, 0, 0, 0.06, 1.4, 2.0);
    this._tint(o, 1, 0.9, 0.55);
    o = this._spawn(M_MARK, A.RING, x, y + 0.1, z, 0, 0, 0, 0.16, 0.6, 4.4);
    this._tint(o, 0.6, 0.6, 0.64, 0.8);
    this.puff(x, y + 0.15, z, 0.9, 0.9);
    for (let i = this._few(16); i > 0; i--) {
      const v = rr(4, 11), a = rnd() * TAU, e = rr(0.05, 1.2);
      o = this._streak(T_SPARK, x, y + 0.08, z, Math.cos(a) * Math.cos(e) * v, Math.sin(e) * v, Math.sin(a) * Math.cos(e) * v, rr(0.2, 0.55), rr(0.012, 0.02));
      this.T[o + 11] = 0.86; this.T[o + 12] = 0.4; this.T[o + 16] = y;
    }
    if (this.renderer) this.renderer.addLight(x, y + 0.5, z, 3, 2.9, 2.5, 15, 0.2);
  }

  explosion(x, y, z) {
    const w = this.world;
    let o = this._spawn(M_FLASH, A.BURST + (rnd() * 4 | 0), x, y + 0.45, z, 0, 0, 0, 0.055, 4.2, 5.4);
    this._tint(o, 1, 0.82, 0.36);
    // Fireball: lumps race outwards, stall, and turn from paper-white through orange to soot.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU * 5 + rnd() * 0.6, e = i < 5 ? rr(0.7, 1.35) : rr(0.05, 0.6), v = rr(8, 17), c = Math.cos(e);
      o = this._spawn(M_FIRE, A.FIRE + (rnd() * 3 | 0), x, y + 0.25, z, Math.cos(a) * c * v, Math.sin(e) * v, Math.sin(a) * c * v, rr(0.5, 0.85), 1.1, rr(1.9, 3.0));
      this.P[o + DRAG] = 8; this.P[o + ROTV] = rr(-2, 2); this._tint(o, 1, rr(0.58, 0.72), rr(0.16, 0.26));
    }
    // Soot that hangs about.
    let n = Math.max(4, this._few(9));
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU, v = rr(0.8, 2.6), q = rr(0.42, 0.68);
      o = this._dust(x + rr(-0.4, 0.4), y + rr(0.3, 1.0), z + rr(-0.4, 0.4), Math.cos(a) * v, rr(0.9, 2.4), Math.sin(a) * v, rr(1.6, 3.2), 0.7, rr(1.8, 2.9), SOOT, 0.9);
      this._tint(o, q, q * 0.98, q * 0.97, 0.88); this.P[o + DRAG] = 1.9; this.P[o + AGE] = -rr(0.04, 0.16); this.P[o + ROTV] = rr(-0.4, 0.4);
    }
    // A skirt of dust along the floor.
    n = Math.max(7, this._few(14));
    for (let i = 0; i < n; i++) {
      const a = ((i + rnd() * 0.6) / n) * TAU, v = rr(7, 12);
      o = this._dust(x + Math.cos(a) * 0.3, y + 0.15, z + Math.sin(a) * 0.3, Math.cos(a) * v, rr(0.3, 1.1), Math.sin(a) * v, rr(0.55, 1.1), 0.35, rr(0.8, 1.35), DIRTY, 0.9);
      this.P[o + DRAG] = 4.2;
    }
    const floor = this._floorUnder(x, y + 0.05, z);
    for (let i = this._few(26); i > 0; i--) {
      const a = rnd() * TAU, e = rr(0.25, 1.35), v = rr(4, 11), s = rr(0.03, 0.1);
      o = this._spawn(M_CHIP, A.CHIP + (rnd() * 3 | 0), x, y + 0.12, z, Math.cos(a) * Math.cos(e) * v, Math.sin(e) * v, Math.sin(a) * Math.cos(e) * v, rr(0.9, 1.7), s, s);
      const q = rr(0.4, 0.85); this._tint(o, q, q * 0.96, q * 0.9);
      this.P[o + GRAV] = G; this.P[o + ROTV] = rr(-18, 18); this.P[o + FLOOR] = floor + s * 0.3; this.P[o + DRAG] = 0.4;
    }
    for (let i = this._few(22); i > 0; i--) {
      const a = rnd() * TAU, e = rr(0.1, 1.3), v = rr(6, 17);
      o = this._streak(T_SPARK, x, y + 0.15, z, Math.cos(a) * Math.cos(e) * v, Math.sin(e) * v, Math.sin(a) * Math.cos(e) * v, rr(0.25, 0.7), rr(0.016, 0.03));
      this.T[o + 11] = rr(0.45, 0.75); this.T[o + 12] = 0.14; this.T[o + 16] = floor;
    }
    o = this._spawn(M_MARK, A.RING, x, y + 0.5, z, 0, 0, 0, 0.2, 0.8, 7.5);
    this._tint(o, 0.45, 0.45, 0.5, 0.8);
    if (floor > -1e8 && y - floor < 1.5) {
      for (let i = 0; i < 4; i++) {
        const q = i * 5, g = this.rings;
        if (g[q + 3] < 0) { g[q] = x; g[q + 1] = floor; g[q + 2] = z; g[q + 3] = 0; g[q + 4] = 8.5; break; }
      }
      this._mark(2, x, floor, z, 0, 1, 0, rr(2.0, 2.5), rnd() * TAU, 0.4, 0.38, 0.36, 0.95, A.SCORCH, 0);
    }
    for (let i = 0; i < 4; i++) {
      const dx = i === 0 ? 1 : i === 1 ? -1 : 0, dz = i === 2 ? 1 : i === 3 ? -1 : 0;
      if (w.raycast(x, y + 0.35, z, dx, 0, dz, 1.3, _hit)) this._mark(2, _hit.x, _hit.y + 0.15, _hit.z, _hit.nx, _hit.ny, _hit.nz, rr(1.5, 1.9) * (1.15 - _hit.t * 0.6), rnd() * TAU, 0.4, 0.38, 0.36, 0.85, A.SCORCH, 0);
    }
    // Indoors the ceiling answers a moment later.
    if (w.raycast(x, y + 0.3, z, 0, 1, 0, 4.5, _hit)) {
      const top = _hit.y;
      for (let i = this._few(12); i > 0; i--) {
        const a = rnd() * TAU, k = rr(0.2, 2.4), s = rr(0.02, 0.05);
        o = this._spawn(M_CHIP, A.CHIP + (rnd() * 3 | 0), x + Math.cos(a) * k, top - 0.04, z + Math.sin(a) * k, 0, 0, 0, rr(1, 1.5), s, s);
        this._tint(o, 0.92, 0.91, 0.87); this.P[o + GRAV] = G; this.P[o + ROTV] = rr(-9, 9); this.P[o + FLOOR] = floor + s * 0.3; this.P[o + AGE] = -rr(0.08, 0.6);
      }
      for (let i = this._few(4); i > 0; i--) {
        const a = rnd() * TAU, k = rr(0.3, 2);
        o = this._dust(x + Math.cos(a) * k, top - 0.12, z + Math.sin(a) * k, 0, -0.5, 0, rr(0.9, 1.5), 0.2, 0.7, PALE, 0.8);
        this.P[o + AGE] = -rr(0.08, 0.4); this.P[o + DRAG] = 0.5; this.P[o + GRAV] = 0.7;
      }
    }
    if (this.renderer) { this.renderer.addLight(x, y + 0.8, z, 3, 2.1, 1.0, 14, 0.16); this.renderer.addLight(x, y + 0.6, z, 1.3, 0.62, 0.2, 8, 0.55); }
    if (this.onShake) this.onShake(x, y, z, 1);
  }

  /** Smoke for `life` seconds. Its lumps are led around corners, so it fills rooms instead of leaking through walls. */
  smokeCloud(x, y, z, radius = 4.2, life = 14) {
    let c = null, old = -1;
    for (let i = 0; i < CLOUDS; i++) {
      const q = this.clouds[i];
      if (!q.on) { c = q; break; }
      if (q.age / q.life > old) { old = q.age / q.life; c = q; }
    }
    c.on = true; c.age = 0; c.life = Math.max(3, life); c.x = x; c.y = y; c.z = z; c.R = radius; c.k = 0; c.reach = radius;
    const w = this.world, oy = y + 0.35;
    const top = w && w.raycast(x, y + 0.1, z, 0, 1, 0, radius + 1, _hit) ? _hit.y - y : radius + 1;
    for (let i = 0; i < LUMPS; i++) {
      const o = i * 8, f = (i + 0.5) / LUMPS, a = i * 2.39996 + rnd() * 0.3, size = radius * rr(0.35, 0.43);
      // Two storeys: a wide one near the floor and a narrower one above it.
      const high = i % 3 === 2, k = radius * (high ? 0.5 : 0.74) * Math.sqrt(f), r = Math.min(size, Math.max(0.7, top * 0.62));
      const h = Math.min(high ? radius * 0.55 : radius * 0.2 + r * 0.35, Math.max(0.35, top - r * 0.55));
      let dx = Math.cos(a), dz = Math.sin(a), px = x, pz = z, go = k;
      for (let n = 0; n < 3 && go > 0.05 && w; n++) {
        const l = Math.hypot(dx, dz);
        if (l < 1e-3) break;
        dx /= l; dz /= l;
        if (!w.raycast(px, oy, pz, dx, 0, dz, go + 0.5, _hit)) { px += dx * go; pz += dz * go; go = 0; break; }
        const s = Math.max(0, _hit.t - 0.5);
        px += dx * s; pz += dz * s; go -= s;
        const v = dx * _hit.nx + dz * _hit.nz; dx -= _hit.nx * v; dz -= _hit.nz * v;
      }
      const q = c.o;
      q[o] = px - x; q[o + 1] = h; q[o + 2] = pz - z; q[o + 3] = r; q[o + 4] = rnd(); q[o + 5] = rnd() * TAU; q[o + 6] = rr(0.9, 1.0); q[o + 7] = rr(0, 1);
    }
    // The first hiss: thin jets before the cloud stands.
    for (let i = this._few(10); i > 0; i--) {
      const a = rnd() * TAU, v = rr(2, 6);
      const o = this._dust(x, y + 0.1, z, Math.cos(a) * v, rr(0.4, 2.2), Math.sin(a) * v, rr(0.5, 0.9), 0.15, rr(0.7, 1.2), SMOKE, 0.9);
      this.P[o + DRAG] = 3.4;
    }
    this._moveClouds(0);
  }

  _moveClouds(dt) {
    let n = 0;
    for (let i = 0; i < CLOUDS; i++) {
      const c = this.clouds[i];
      if (!c.on) continue;
      c.age += dt;
      if (c.age >= c.life) { c.on = false; continue; }
      n++;
      const grow = easeOutCubic(c.age / 1.7), t = c.age, q = c.o, p = c.p, end = Math.min(4.2, c.life * 0.35);
      let far = 0;
      for (let k = 0; k < LUMPS; k++) {
        const o = k * 8, d = k * 5, s = q[o + 4] * 90;
        const come = smooth01((t - q[o + 7] * 0.25) / 0.3);
        // Every lump leaves at its own time during the last seconds.
        const gone = smooth01((t - (c.life - end) - q[o + 7] * end * 0.5) / (end * 0.5));
        const wob = 0.16 * q[o + 3] * grow, ox = q[o] * grow + noise1(t * 0.23 + s, 1) * wob, oz = q[o + 2] * grow + noise1(t * 0.21 + s, 2) * wob;
        p[d] = c.x + ox; p[d + 1] = c.y + 0.12 + q[o + 1] * (0.25 + 0.75 * grow) + noise1(t * 0.27 + s, 3) * wob * 0.7 + gone * 0.7; p[d + 2] = c.z + oz;
        p[d + 3] = q[o + 3] * (0.2 + 0.8 * grow) * (1 + 0.06 * noise1(t * 0.4 + s, 4) + 0.12 * gone);
        p[d + 4] = come * (1 - gone);
        const m = Math.sqrt(ox * ox + oz * oz) + p[d + 3];
        if (m > far) far = m;
      }
      c.reach = Math.max(far, c.R * 0.3);
    }
    this.cloudN = n;
  }

  /** Smoke per metre at a point. */
  smokeAt(x, y, z) {
    let v = 0;
    for (let i = 0; i < CLOUDS; i++) {
      const c = this.clouds[i];
      if (!c.on) continue;
      const p = c.p;
      for (let k = 0; k < LUMPS; k++) {
        const o = k * 5, dx = x - p[o], dy = y - p[o + 1], dz = z - p[o + 2], q = 1 - (dx * dx + dy * dy + dz * dz) / (p[o + 3] * p[o + 3]);
        if (q > 0) v += q * p[o + 4];
      }
    }
    return v * SMOKE_K;
  }

  /** Share of the view between two points that smoke takes away, 0..1. Density in a lump falls off as 1 - (r/R)^2. */
  smokeBlocks(ax, ay, az, bx, by, bz) {
    if (!this.cloudN) return 0;
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-4) return 0;
    dx /= l; dy /= l; dz /= l;
    let depth = 0;
    for (let i = 0; i < CLOUDS; i++) {
      const c = this.clouds[i];
      if (!c.on) continue;
      // Whole cloud first: horizontal distance from its middle to the segment.
      let ex = c.x - ax, ey = 0, ez = c.z - az;
      const flat = dx * dx + dz * dz;
      let s = flat > 1e-9 ? clamp((ex * dx + ez * dz) / flat, 0, l) : 0;
      ex -= dx * s; ez -= dz * s;
      if (ex * ex + ez * ez > c.reach * c.reach) continue;
      const p = c.p;
      for (let k = 0; k < LUMPS; k++) {
        const o = k * 5, r2 = p[o + 3] * p[o + 3];
        if (p[o + 4] < 0.01) continue;
        ex = p[o] - ax; ey = p[o + 1] - ay; ez = p[o + 2] - az;
        s = ex * dx + ey * dy + ez * dz;
        const q = r2 - (ex * ex + ey * ey + ez * ez - s * s);
        if (q <= 0) continue;
        const half = Math.sqrt(q), a = Math.max(-half, -s), b = Math.min(half, l - s);
        if (b <= a) continue;
        depth += p[o + 4] * ((q / r2) * (b - a) - (b * b * b - a * a * a) / (3 * r2));
      }
      if (depth > 12) break;
    }
    return 1 - Math.exp(-depth * SMOKE_K);
  }

  // -------------------------------------------------------------------------------------------- frame

  clear() {
    this.pn = this.tn = 0; this.motes = 0;
    this.holeI = this.holeN = this.stainI = this.stainN = this.burnI = this.burnN = 0;
    this.decals.pos.fill(0); this.decals.touch(0, DMAX);
    this.blobN = 0; this.tempWas = 0;
    this.B.fill(0); this.bodyI = this.bodyN = 0; this.from.at = -1;
    for (let i = 0; i < 4; i++) this.rings[i * 5 + 3] = -1;
    for (const c of this.clouds) c.on = false;
    this.cloudN = 0;
    for (const s of [this.brass, this.hulls]) { s.used = s.next = 0; s.mesh.count = 0; s.mesh.visible = false; for (const b of s.list) { b.on = false; b.body.asleep = true; } }
    for (const m of this.mags) { m.on = false; m.mesh.visible = false; }
    this.heat = 0; this.heatT = 9;
    this.soft.show(0); this.lines.show(0); this.decals.show(0);
  }

  update(dt, camera) {
    dt = dt > 0 ? Math.min(dt, 0.1) : 0;
    this.now += dt;
    if (camera) {
      camera.updateMatrixWorld();
      const e = camera.matrixWorld.elements, c = this.cam;
      c[0] = e[12]; c[1] = e[13]; c[2] = e[14]; c[3] = e[0]; c[4] = e[1]; c[5] = e[2]; c[6] = e[4]; c[7] = e[5]; c[8] = e[6]; c[9] = -e[8]; c[10] = -e[9]; c[11] = -e[10];
    }
    const tier = this.renderer && this.renderer.tier !== undefined ? this.renderer.tier : 2;
    this.k = tier === 2 ? 1 : tier === 1 ? 0.8 : 0.55;

    this._barrel(dt);
    this._moveParticles(dt);
    this._moveStreaks(dt);
    this._moveClouds(dt);
    this._moveBody();
    const st = this.stats;
    st.awake = this._moveCases(this.brass, dt) + this._moveCases(this.hulls, dt) + this._moveMags(dt);
    this._keepMotes(tier === 2 ? 34 : tier === 1 ? 16 : 0);
    this._drawMarks(dt);
    this._drawSoft();
    this._drawStreaks();
    st.particles = this.pn; st.streaks = this.tn; st.smokes = this.cloudN; st.decals = this.holeN + this.stainN + this.burnN;
  }

  /** The player's own barrel goes on smoking for a moment after a burst, wherever it points now. */
  _barrel(dt) {
    this.heatT += dt;
    if (this.heat <= 0) return;
    this.heat = Math.max(0, this.heat - dt * (this.heatT > 0.1 ? 0.75 : 0.1));
    if (this.heatT < 0.1 || this.heatT > 0.8 || this.heat < 0.25) return;
    this.wispT -= dt;
    if (this.wispT > 0) return;
    this.wispT = 0.075;
    const c = this.cam, g = this.gun;
    this.wisp(c[0] + c[3] * g[0] + c[6] * g[1] + c[9] * g[2], c[1] + c[4] * g[0] + c[7] * g[1] + c[10] * g[2], c[2] + c[5] * g[0] + c[8] * g[1] + c[11] * g[2],
      0.12 + 0.12 * this.heat, rr(0.5, 0.85));
  }

  _moveParticles(dt) {
    const p = this.P;
    for (let i = 0; i < this.pn;) {
      const o = i * PS;
      // A new effect is always shown once as it was born, however long the frame.
      const fresh = p[o + FRESH] === 1;
      p[o + FRESH] = 0;
      if (fresh && p[o + AGE] >= 0) { i++; continue; }
      const age = (p[o + AGE] += dt);
      if (age >= p[o + LIFE]) {
        const last = --this.pn * PS;
        if (last !== o) p.copyWithin(o, last, last + PS);
        continue;
      }
      i++;
      const mode = p[o + MODE];
      if (age < 0 || mode === M_FLASH || mode === M_JET) continue;
      if (p[o + DRAG] > 0) { const k = Math.exp(-p[o + DRAG] * dt); p[o + 3] *= k; p[o + 4] *= k; p[o + 5] *= k; }
      p[o + 4] -= p[o + GRAV] * dt;
      if (mode === M_PUFF && p[o + 4] < 0.12) p[o + 4] += 0.25 * dt;
      p[o] += p[o + 3] * dt; p[o + 1] += p[o + 4] * dt; p[o + 2] += p[o + 5] * dt;
      p[o + ROT] += p[o + ROTV] * dt;
      if (mode === M_CHIP && p[o + 1] < p[o + FLOOR]) {
        p[o + 1] = p[o + FLOOR];
        const v = -p[o + 4];
        if (v > 1.2) { p[o + 4] = v * rr(0.22, 0.4); p[o + 3] *= 0.55; p[o + 5] *= 0.55; p[o + ROTV] *= -0.6; }
        else { p[o + 4] = 0; p[o + 3] *= 0.7; p[o + 5] *= 0.7; p[o + ROTV] = 0; }
      }
    }
  }

  _moveStreaks(dt) {
    const t = this.T;
    for (let i = 0; i < this.tn;) {
      const o = i * TS, fresh = t[o + 17] === 1;
      t[o + 17] = 0;
      if (fresh && t[o + 7] >= 0) { i++; continue; }
      t[o + 7] += dt;
      if (t[o + 7] >= t[o + 8]) {
        const last = --this.tn * TS;
        if (last !== o) t.copyWithin(o, last, last + TS);
        continue;
      }
      i++;
      if (t[o + 7] < 0) continue;
      if (t[o] !== T_SMEAR) t[o + 5] -= G * dt;
      t[o + 1] += t[o + 4] * dt; t[o + 2] += t[o + 5] * dt; t[o + 3] += t[o + 6] * dt;
      if (t[o + 2] < t[o + 16]) {
        if (t[o] === T_DROP) { t[o + 7] = t[o + 8]; continue; }
        t[o + 2] = t[o + 16] + 0.004; t[o + 5] *= -0.42; t[o + 4] *= 0.6; t[o + 6] *= 0.6;
      }
    }
  }

  /** Specks of graphite in the air around the camera. */
  _keepMotes(want) {
    const p = this.P, c = this.cam;
    let have = 0;
    for (let i = 0; i < this.pn; i++) {
      const o = i * PS;
      if (p[o + MODE] !== M_CURL || p[o + CELLF] < A.DOT || p[o + CELLF] >= A.DOT + 1) continue;
      have++;
      // Left behind: come back on the other side.
      for (let k = 0; k < 3; k++) { const d = p[o + k] - c[k], h = k === 1 ? 1.6 : 3.6; if (d > h) p[o + k] -= 2 * h; else if (d < -h) p[o + k] += 2 * h; }
    }
    if (this.pn > PMAX * 0.5) return;
    for (let n = 0; have < want && n < 2; n++, have++) {
      const s = rr(0.004, 0.0085), o = this._spawn(M_CURL, A.DOT, c[0] + rr(-3.6, 3.6), c[1] + rr(-1.6, 1.6), c[2] + rr(-3.6, 3.6), rr(-0.05, 0.05), rr(-0.03, 0.02), rr(-0.05, 0.05), rr(5, 11), s, s);
      this._tint(o, 0.6, 0.58, 0.56, 0.5); p[o + ROTV] = rr(-0.6, 0.6);
    }
  }

  _drawMarks(dt) {
    let n = 0;
    const g = this.rings, b = this.blobs;
    for (let i = 0; i < 4; i++) {
      const o = i * 5;
      if (g[o + 3] < 0) continue;
      const u = g[o + 3] / 0.3;
      if (u >= 1) { g[o + 3] = -1; continue; }
      this._putMark(n++, g[o], g[o + 1] + 0.01, g[o + 2], 0, 1, 0, g[o + 4] * (0.1 + 0.9 * easeOutCubic(u)), i, 0.4, 0.4, 0.44, (1 - u) * 0.85, A.RING, sketch.uTime.value - 9);
      g[o + 3] += dt;
    }
    for (let i = 0; i < this.blobN; i++) {
      const o = i * 5;
      this._putMark(n++, b[o], b[o + 1], b[o + 2], 0, 1, 0, b[o + 3], 0.5, 0.2, 0.2, 0.24, b[o + 4], A.BLOB, sketch.uTime.value - 9);
    }
    this.blobN = 0;
    const was = this.tempWas;
    for (let i = n; i < was; i++) this.decals.pos[i * 4 + 3] = 0;
    if (n || was) this.decals.touch(0, Math.max(n, was));
    this.tempWas = n;
    this.decals.show(this.burnN ? TEMP + HOLES + STAINS + this.burnN : this.stainN ? TEMP + HOLES + this.stainN : this.holeN ? TEMP + this.holeN : n);
  }

  /** Counting sort by distance, then one pass that writes the instances from far to near. */
  _drawSoft() {
    const p = this.P, c = this.cam, count = this.count, key = this.key, item = this.item, order = this.order;
    count.fill(0);
    let n = 0;
    for (let i = 0; i < this.pn; i++) {
      const o = i * PS;
      if (p[o + AGE] < 0) continue;
      const d = (p[o] - c[0]) * c[9] + (p[o + 1] - c[1]) * c[10] + (p[o + 2] - c[2]) * c[11];
      if (d < 0.06 && (d < -1 || p[o + S1] < 1)) continue;
      const k = d <= 0 ? 0 : Math.min(BUCKETS - 1, Math.sqrt(d) * 56 | 0);
      key[n] = k; item[n++] = i; count[k]++;
    }
    const fog = this.cloudN ? 1 - Math.exp(-this.smokeAt(c[0], c[1], c[2]) * 0.75) : 0;
    for (let i = 0; i < CLOUDS; i++) {
      const q = this.clouds[i];
      if (!q.on) continue;
      for (let j = 0; j < LUMPS; j++) {
        const o = j * 5, l = q.p;
        if (l[o + 4] < 0.01) continue;
        const d = (l[o] - c[0]) * c[9] + (l[o + 1] - c[1]) * c[10] + (l[o + 2] - c[2]) * c[11];
        if (d < 0.35) continue;                              // the veil takes over
        // Inside a cloud every lump covers the screen: leave out those that nearer smoke hides completely.
        if (fog > 0.2 && d > l[o + 3] + 0.8 && this._buried(l[o], l[o + 1], l[o + 2], l[o + 3])) continue;
        const k = Math.min(BUCKETS - 1, Math.sqrt(d) * 56 | 0);
        key[n] = k; item[n++] = PMAX + i * LUMPS + j; count[k]++;
      }
    }
    if (this.bodyN) {
      const b = this.B;
      for (let i = 0; i < BODY; i++) {
        const o = i * BS;
        if (!b[o] || b[o + 19] < 0.02) continue;
        const d = (b[o + 16] - c[0]) * c[9] + (b[o + 17] - c[1]) * c[10] + (b[o + 18] - c[2]) * c[11];
        if (d < 0.15) continue;
        const k = Math.min(BUCKETS - 1, Math.sqrt(d) * 56 | 0);
        key[n] = k; item[n++] = PMAX + CLOUDS * LUMPS + i; count[k]++;
      }
    }
    // Far buckets first.
    let sum = 0;
    for (let k = BUCKETS - 1; k >= 0; k--) { const m = count[k]; count[k] = sum; sum += m; }
    for (let i = 0; i < n; i++) order[count[key[i]]++] = item[i];

    let w = 0;
    for (let i = 0; i < n && w < DRAWN - 1; i++) {
      const id = order[i];
      w = id < PMAX ? this._putParticle(w, id * PS) : id < PMAX + CLOUDS * LUMPS ? this._putLump(w, id - PMAX) : this._putBody(w, (id - PMAX - CLOUDS * LUMPS) * BS);
    }
    if (fog > 0.01) {
      w = this._put(w, c[0] + c[9] * 0.2, c[1] + c[10] * 0.2, c[2] + c[11] * 0.2, 1.6, 0, 0.80, 0.80, 0.83, fog, 0, 0.3, 1, A.VEIL);
    }
    if (w) this.soft.touch(0, w);
    this.soft.show(w);
    this.stats.drawn = w;
  }

  /** Is less than one percent left to see of a ball, at its middle and near its rim on all four sides? */
  _buried(x, y, z, r) {
    const c = this.cam;
    x -= c[9] * r; y -= c[10] * r; z -= c[11] * r;
    if (this.smokeBlocks(c[0], c[1], c[2], x, y, z) < 0.99) return false;
    const e = r * 0.95;
    for (let s = -1; s < 2; s += 2) {
      if (this.smokeBlocks(c[0], c[1], c[2], x + c[3] * e * s, y + c[4] * e * s, z + c[5] * e * s) < 0.99) return false;
      if (this.smokeBlocks(c[0], c[1], c[2], x + c[6] * e * s, y + c[7] * e * s, z + c[8] * e * s) < 0.99) return false;
    }
    return true;
  }

  _put(w, x, y, z, size, rot, r, g, b, a, gone, seed, aspect, cell) {
    const s = this.soft, o = w * 4;
    s.pos[o] = x; s.pos[o + 1] = y; s.pos[o + 2] = z; s.pos[o + 3] = size;
    s.dir[o + 3] = rot;
    s.col[o] = r; s.col[o + 1] = g; s.col[o + 2] = b; s.col[o + 3] = a;
    s.dat[o] = gone; s.dat[o + 1] = seed; s.dat[o + 2] = aspect; s.dat[o + 3] = cell;
    return w + 1;
  }

  _putParticle(w, o) {
    const p = this.P, c = this.cam, mode = p[o + MODE], u = clamp01(p[o + AGE] / p[o + LIFE]);
    let x = p[o], y = p[o + 1], z = p[o + 2], size = lerp(p[o + S0], p[o + S1], easeOutCubic(u)), rot = p[o + ROT], a = p[o + CA], gone = 0;
    let r = p[o + CR], g = p[o + 13], b = p[o + 14], cell = p[o + CELLF], asp = p[o + ASP];
    const d = (x - c[0]) * c[9] + (y - c[1]) * c[10] + (z - c[2]) * c[11];
    if (mode === M_JET) {
      // Drawn lying in the page: turned and shortened as its direction is seen from here.
      const sx = p[o + 3] * c[3] + p[o + 4] * c[4] + p[o + 5] * c[5], sy = p[o + 3] * c[6] + p[o + 4] * c[7] + p[o + 5] * c[8], q = Math.sqrt(sx * sx + sy * sy);
      const len = size * (u > 0.55 ? 0.7 : 1), wide = len * asp, long = Math.max(len * q, wide * 0.8);
      x += p[o + 3] * len * 0.46; y += p[o + 4] * len * 0.46; z += p[o + 5] * len * 0.46;
      rot = Math.atan2(sy, sx); asp = wide / long; size = long;
    } else if (mode === M_FLASH) {
      // Two drawings: the full star, then a smaller one with other spikes.
      if (u > 0.52) { cell = A.BURST + ((Math.floor(cell) - A.BURST + 1) & 3) + 0.9; size *= 0.72; rot += 0.5; g *= 0.86; b *= 0.7; }
    } else if (mode === M_BALL) {
      // Never smaller than a few pixels, or nobody would see it cross a yard.
      size = Math.max(size, d * 0.0072); rot = 0;
    } else if (mode === M_CHIP) {
      a *= clamp01((1 - u) * 5);
    } else if (mode === M_MARK) {
      a *= 1 - u * u;
    } else if (mode === M_CURL) {
      const dot = p[o + S1] < 0.02;
      a *= Math.min(1, u * 7) * (dot ? Math.min(1, (1 - u) * 5) * clamp01((d - 0.4) * 1.5) : 1);
      gone = dot ? 0 : smoothstep(0.3, 1, u) * 0.95;
      if (d < 0.6 && !dot) a *= clamp01((d - 0.15) * 2.2);
    } else {
      gone = smoothstep(0.32, 1, u);
      a *= Math.min(1, u * 14 + 0.35) * clamp01((1 - u) * 6);
      if (mode === M_FIRE) {
        const k = smoothstep(0.22, 0.72, u);
        r = lerp(r, 0.36, k); g = lerp(g, 0.33, k); b = lerp(b, 0.32, k);
        gone = smoothstep(0.45, 1, u);
        cell = A.FIRE + ((Math.floor(cell) - A.FIRE + (u * 5 | 0)) % 3) + 0.9;
      } else {
        // Lines press harder on small, fresh dust than on big old clouds.
        if (d < 1.3) a *= clamp01((d - 0.25) * 0.95);
      }
      rot = p[o + ROT] - p[o + ROTV] * (p[o + AGE] % 0.0833);          // turns in steps, twelve drawings a second
    }
    if (a < 0.01) return w;
    return this._put(w, x, y, z, size, rot, r, g, b, a, gone, p[o + SEED], asp, cell);
  }

  _putBody(w, o) {
    const b = this.B, c = this.cam, x = b[o + 16], y = b[o + 17], z = b[o + 18];
    // Lifted towards the eye by the thickness of the limb, so the round limb does not cut into it.
    const vx = c[0] - x, vy = c[1] - y, vz = c[2] - z, k = Math.min(0.045, 0.3 * Math.hypot(vx, vy, vz)) / (Math.hypot(vx, vy, vz) || 1), grow = 0.55 + 0.45 * smooth01((this.now - b[o + 13]) / 0.08);
    return this._put(w, x + vx * k, y + vy * k, z + vz * k, b[o + 9] * grow, b[o + 14] * TAU, b[o + 10], b[o + 11], b[o + 12], 0.97 * b[o + 19], 0, b[o + 14], 1, b[o + 15] + 0.5);
  }

  _putLump(w, k) {
    const q = this.clouds[(k / LUMPS) | 0], j = k % LUMPS, p = q.p, o = j * 5, s = q.o, e = j * 8, c = this.cam;
    const x = p[o], y = p[o + 1], z = p[o + 2], r = p[o + 3];
    const d = (x - c[0]) * c[9] + (y - c[1]) * c[10] + (z - c[2]) * c[11];
    const near = clamp01((d - 0.5) / Math.min(1.4, r));
    if (near < 0.02) return w;
    const v = s[e + 6], cell = A.PUFF + (j & 3), dens = p[o + 4];
    const beat = Math.floor((q.age + s[e + 4]) * 12) / 12;
    return this._put(w, x, y, z, r * 2.25, s[e + 5] + beat * (s[e + 4] - 0.5) * 0.3, 0.88 * v, 0.88 * v, 0.905 * v, 0.9 * near * Math.min(1, dens * 1.6),
      (1 - dens) * 0.95, s[e + 4], 1, cell + 0.62);
  }

  _drawStreaks() {
    const t = this.T, l = this.lines, c = this.cam, smoky = this.cloudN > 0;
    let n = 0;
    for (let i = 0; i < this.tn; i++) {
      const o = i * TS, type = t[o], age = t[o + 7], life = t[o + 8], q = n * 4;
      let a = t[o + 13];
      if (age < 0) continue;
      const v = Math.sqrt(t[o + 4] * t[o + 4] + t[o + 5] * t[o + 5] + t[o + 6] * t[o + 6]) || 1, k = 1 / v;
      const len = type === T_SMEAR ? Math.min(t[o + 15], v * age) : clamp(v * (type === T_DROP ? 0.016 : 0.022), type === T_DROP ? 0.025 : 0.02, 0.4);
      if (len < 0.01) continue;
      l.dir[q] = t[o + 4] * k; l.dir[q + 1] = t[o + 5] * k; l.dir[q + 2] = t[o + 6] * k;
      l.pos[q] = t[o + 1] - l.dir[q] * len; l.pos[q + 1] = t[o + 2] - l.dir[q + 1] * len; l.pos[q + 2] = t[o + 3] - l.dir[q + 2] * len;
      l.dat[q] = 0; l.dat[q + 2] = len;
      if (type !== T_SMEAR) a *= clamp01((1 - age / life) * 4);
      if (smoky) a *= 1 - this.smokeBlocks(c[0], c[1], c[2], t[o + 1], t[o + 2], t[o + 3]);
      if (a < 0.02) continue;
      l.pos[q + 3] = t[o + 9];
      if (type === T_DROP) {
        // A drop on its way past the lens is a streak, not a curtain.
        const near = Math.abs(t[o + 1] - c[0]) + Math.abs(t[o + 2] - c[1]) + Math.abs(t[o + 3] - c[2]);
        if (near < 1.2) l.pos[q + 3] *= Math.max(0.3, near / 1.2);
      }
      l.col[q] = t[o + 10]; l.col[q + 1] = t[o + 11]; l.col[q + 2] = t[o + 12]; l.col[q + 3] = a;
      l.dat[q + 1] = t[o + 14]; l.dat[q + 3] = type;
      n++;
    }
    if (n) l.touch(0, n);
    l.show(n);
  }

  dispose() {
    for (const b of [this.decals, this.soft, this.lines]) { this.scene.remove(b.mesh); b.g.dispose(); b.mesh.material.dispose(); }
    for (const s of [this.brass, this.hulls]) { this.scene.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh.dispose(); }
    for (const m of this.mags) this.scene.remove(m.mesh);
    this.plainMag.geometry.dispose(); this.atlas.dispose(); this.paint.dispose();
  }
}

const ZERO = { x: 0, y: 0, z: 0 };
const GAS = [0.84, 0.84, 0.86];
const PALE = [0.94, 0.93, 0.90];
const DIRTY = [0.80, 0.77, 0.72];
const SOOT = [0.55, 0.54, 0.53];
const SMOKE = [0.88, 0.88, 0.905];
const INK = [0.34, 0.045, 0.06];
