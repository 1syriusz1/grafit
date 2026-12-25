// Blokowisko: a worn large-panel housing estate in November, invented for this game.
//
// Axes: x east, z south, y up. The block stands across the north of the map with two staircases, eight flats and a
// cellar under all of it. In front of it a pavement and a road, 0.8 m lower the playground, the carpet frame, the
// rubbish shed, garages and a transformer hut; behind it lawns, balconies and a prefab fence.
//
// Levels: cellar -1.2, entrance halls 0, ground-floor flats 1.4, first-floor flats 4.2, lower yard -0.8.
//
// WEAR holds the marks that neglect leaves on walls and ground. The other maps use it as well.

import { C, DRAW, dim, mix } from './mapbuilder.js';

const TAU = Math.PI * 2;
const COLD = 0xdfe6dc, DULL = 0xf2d9a4;
const RUST = [0.52, 0.36, 0.27], TAR = [0.27, 0.27, 0.29], MUD = [0.45, 0.41, 0.35], WET = [0.56, 0.60, 0.64], LEAF = [[0.55, 0.43, 0.27], [0.47, 0.37, 0.25], [0.60, 0.50, 0.31], [0.42, 0.34, 0.26]];

// ----------------------------------------------------------------------------------------------- wear

export const WEAR = {
  /**
   * Damp patch: nothing but tone, two shades deep, with the outline of the wall it sits in. (u, v) = middle of the edge it
   * grows from; upwards from the floor, or downwards from the ceiling with hang. c = colour of the wall.
   */
  damp(b, F, u, v, w, h, c, hang = false) {
    const r = b.rng, s = hang ? -1 : 1, ph = r.range(0, 6), was = b.mute;
    b.mute = was || !b.backed(F, u - w / 2, v, u + w / 2, v + s * h);
    for (let k = 0; k < 2; k++) {
      const q = 1 - k * 0.36, pts = [[u - (w / 2) * q, v], [u + (w / 2) * q, v]];
      for (let i = 0; i < 8; i++) { const a = (i / 7) * Math.PI, e = 0.86 + 0.14 * Math.sin(a * 3 + ph); pts.push([u + Math.cos(a) * (w / 2) * q * e, v + s * (0.12 + Math.sin(a) * e) * h * q * 0.89]); }
      F.poly(pts, dim(c, k ? 0.68 : 0.82), { id: 0, l: 0.35 + k * 0.35 });
    }
    b.mute = was;
    return this;
  },
  /** Dirty water running down from a sill, a gutter or a bracket. */
  streak(b, F, u, v, len, w, c, k = 0.78) {
    const r = b.rng, e = r.range(0.1, 0.35), was = b.mute;
    b.mute = was || !b.backed(F, u - w / 2, v - len, u + w / 2, v);
    F.poly([[u - w / 2, v], [u + w / 2, v], [u + w * e, v - len * r.range(0.82, 1)], [u - w * 0.12, v - len]], dim(c, k), { id: 0, l: r.range(0.2, 0.6) });
    b.mute = was;
    return this;
  },
  /** Soot above a window, a stove or a fire on the floor: widening upwards, black at the root. */
  soot(b, F, u, v, w, h, c = C.grey) {
    if (!b.backed(F, u - w / 2, v, u + w / 2, v + h)) return this;
    for (let k = 0; k < 3; k++) { const q = 1 - k * 0.24, t = v + h * (1 - k * 0.27); F.poly([[u - (w / 2) * 0.62 * q, v], [u + (w / 2) * 0.62 * q, v], [u + (w / 2) * q, v + (t - v) * 0.62], [u + w * 0.2 * q, t], [u - w * 0.26 * q, t - h * 0.05], [u - (w / 2) * q, v + (t - v) * 0.55]], mix(c, C.black, 0.34 + k * 0.24), { id: 0, l: 0.5 + k * 0.5 }); }
    return this;
  },
  /** Paint that has let go: the coat underneath shows, a few flakes stand off its rim. */
  peel(b, F, u, v, ru, rv, under = C.grey, l = 1.3) {
    if (!b.claim(F, u - ru, v - rv, u + ru, v + rv, 0.03, l > 2) || !b.backed(F, u - ru, v - rv, u + ru, v + rv)) return this;
    const r = b.rng, id = b.nid(), pts = [], n = 11, ph = r.range(0, 6);
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU, k = 1 + 0.14 * Math.sin(a * 2 + ph) + 0.12 * Math.sin(a * 5 + ph); pts.push([u + Math.cos(a) * ru * k, v + Math.sin(a) * rv * k]); }
    F.poly(pts, under, { id, l }).poly(b._blot(u + ru * 0.1, v - rv * 0.1, ru * 0.45, rv * 0.4), dim(under, 0.86), { id, l: l + 0.5 });
    for (let i = 0; i < 4; i++) { const p = pts[r.int(0, n - 1)], s = r.range(0.03, 0.07); F.poly([[p[0] - s, p[1]], [p[0] + s * 0.6, p[1] + s], [p[0] + s, p[1] - s * 0.8]], dim(under, 1.12), { l: l + 1 }); }
    return this;
  },
  /** Standing water: a dark wet rim, dull sky in it and two streaks of light. */
  puddle(b, x, z, ru, rv, y = b.y, ground = C.ash) {
    const F = b.face('U', x, y, z), id = b.nid();
    F.poly(b._blot(0.04, -0.03, ru * 1.22, rv * 1.26, 11), dim(ground, 0.8), { id, l: 2.4 }).poly(b._blot(0, 0, ru, rv, 11), WET, { l: 3.2 });
    F.line([[-ru * 0.5, rv * 0.1], [ru * 0.25, rv * 0.2]], 0.016, C.paper, { l: 4 }).line([[-ru * 0.1, -rv * 0.3], [ru * 0.5, -rv * 0.22]], 0.012, C.paper, { l: 4 });
    b.data.wet.push({ min: [x - ru, y - 0.1, z - rv], max: [x + ru, y + 0.4, z + rv] });
    return this;
  },
  /** Fallen leaves, flat on the ground. */
  leaves(b, x0, z0, x1, z1, n, y = b.y) {
    const r = b.rng, F = b.face('U', 0, y, 0);
    for (let i = 0; i < n; i++) { const u = r.range(x0, x1), v = -r.range(z0, z1), a = r.range(0, TAU), s = r.range(0.05, 0.09), c = Math.cos(a) * s, d = Math.sin(a) * s; F.poly([[u - c, v - d], [u - d * 0.5, v + c * 0.5], [u + c, v + d], [u + d * 0.5, v - c * 0.5]], r.pick(LEAF), { l: 4.6 + (i % 3) * 0.4 }); }
    return this;
  },
  /** Tree without a leaf left. Solid trunk, everything above it is decoration. */
  bareTree(b, x, z, { h = 5.2, r = 0.16, spread = 1, y = 0, nest = false } = {}) {
    b.at(x, (b.T.local ? 0 : b.y) + y, z, 0, () => {
      const g = b.rng, id = b.nid(), c = [0.40, 0.35, 0.31], fork = h * 0.32, lx = g.range(-0.16, 0.16), lz = g.range(-0.16, 0.16);
      b.col(-r, 0, -r * 0.6, r, h * 0.8, r * 0.6, 'wood'); b.col(-r * 0.6, 0, -r, r * 0.6, h * 0.8, r, 'wood');
      b.tube(0, 0, 0, lx * 0.6, fork, lz * 0.6, r * 1.15, c, { n: 8, r1: r * 0.85, id, caps: false });
      const grow = (px, py, pz, dx, dy, dz, len, w, d) => {
        const qx = px + dx * len, qy = py + dy * len, qz = pz + dz * len;
        b.tube(px, py, pz, qx, qy, qz, w, c, { n: d > 2 ? 6 : d > 1 ? 4 : 3, r1: w * 0.62, id, caps: false });
        if (!d) return;
        // The first shoot carries on, the others leave it sideways; long thin ends, nothing at the same height twice.
        const m = d > 2 ? 4 : 3, a0 = g.range(0, TAU);
        for (let i = 0; i < m; i++) {
          const t = i ? g.range(0.45, 0.95) : 1, a = a0 + (i / m) * TAU + g.range(-0.5, 0.5), out = (i ? g.range(0.7, 1.25) : 0.22) * spread, ex = dx * 0.8 + Math.cos(a) * out, ey = dy * 0.7 + g.range(0.1, 0.5), ez = dz * 0.8 + Math.sin(a) * out, l = Math.hypot(ex, ey, ez);
          grow(px + dx * len * t, py + dy * len * t, pz + dz * len * t, ex / l, ey / l, ez / l, len * g.range(0.62, 0.95), w * (i ? 0.5 : 0.62), d - 1);
        }
      };
      grow(lx * 0.6, fork, lz * 0.6, lx, 1, lz, h * 0.24, r * 0.85, 3);
      if (nest) b.ball(lx * 2 + 0.2, h * 0.84, lz * 2, 0.26, MUD, { n: 7, m: 4, sy: 0.6, bump: 0.5 });
    });
    return this;
  },
  /** Leafless bush: a fan of thin rods. */
  scrub(b, x, z, s = 0.8, y = b.y) {
    const r = b.rng, id = b.nid();
    for (let i = 0; i < 9; i++) { const a = r.range(0, TAU), k = r.range(0.25, 0.6) * s, h = r.range(0.6, 1.15) * s, mx = x + Math.cos(a) * k * 0.5, mz = z + Math.sin(a) * k * 0.5; b.beam(x + Math.cos(a) * 0.06, y, z + Math.sin(a) * 0.06, mx, y + h * 0.6, mz, 0.016, 0.016, C.bark, { caps: false, id }); for (const q of [-0.5, 0.5]) b.beam(mx, y + h * 0.6, mz, x + Math.cos(a + q) * k * 1.25, y + h, z + Math.sin(a + q) * k * 1.25, 0.01, 0.01, C.bark, { caps: false, id }); }
    return this;
  },
  /** Rubbish bags, bottles and a newspaper around a spot; for show. */
  litter(b, x, z, n = 3, y = b.y) {
    const r = b.rng, F = b.face('U', x, y, z);
    for (let i = 0; i < n; i++) { const a = r.range(0, TAU), k = r.range(0.1, 0.55), px = x + Math.cos(a) * k, pz = z + Math.sin(a) * k; b.ball(px, y + 0.16, pz, r.range(0.17, 0.26), r.pick([C.black, C.slate, [0.55, 0.58, 0.60]]), { n: 7, m: 4, sy: 0.85, bump: 0.35, low: y }); }
    for (let i = 0; i < n; i++) { const a = r.range(0, TAU), k = r.range(0.5, 0.95), px = x + Math.cos(a) * k, pz = z + Math.sin(a) * k; b.tube(px, y + 0.035, pz, px + Math.cos(a * 3) * 0.17, y + 0.035, pz + Math.sin(a * 3) * 0.17, 0.035, r.pick([C.moss, C.glass, RUST]), { n: 5, r1: 0.022 }); }
    const u = r.range(-0.7, 0.4), v = r.range(-0.7, 0.4); F.poly([[u, v], [u + 0.34, v + 0.06], [u + 0.29, v + 0.32], [u - 0.05, v + 0.25]], C.paper, { l: 2 }).line([[u + 0.04, v + 0.2], [u + 0.25, v + 0.24]], 0.02, C.lead, { l: 3 }).line([[u + 0.04, v + 0.12], [u + 0.26, v + 0.16]], 0.01, C.lead, { l: 3 });
    return this;
  },
};

// -------------------------------------------------------------------------------------------- pieces

const PANEL = [0.74, 0.74, 0.71], BASE = [0.55, 0.55, 0.54], STRIP = [0.58, 0.64, 0.55];

/** Position along a wall -> horizontal coordinate of a Face with its origin at 0. */
const across = (dir, a) => (dir === 'S' || dir === 'W' ? a : -a);

/** Joints between the panels, sealed with tar that has run. us, vs: positions of the joints on face F. */
function joints(b, F, us, vs, u0, u1, v0, v1) {
  const r = b.rng, id = b.nid();
  for (const u of us) { F.line([[u, v0], [u, v1]], 0.045, TAR, { l: 1, id }); for (let v = v0 + 1.4; v < v1; v += 2.8) if (r.next() < 0.4) F.poly([[u - 0.09, v + 0.5], [u + 0.07, v + 0.42], [u + 0.1, v - 0.3], [u - 0.05, v - 0.5]], dim(TAR, 1.25), { l: 1.5, id }); }
  for (const v of vs) F.line([[u0, v], [u1, v]], 0.04, TAR, { l: 1, id });
}

/** Plain window of a house one never enters: frame, two panes, sometimes a curtain or a light, dirt under the sill. */
function pane(b, F, u, v, w, h, wall) {
  const r = b.rng, lit = r.next() < 0.1, dark = lit ? C.light : mix([0.36, 0.39, 0.42], [0.55, 0.60, 0.62], r.next()), id = b.nid();
  WEAR.streak(b, F, u + w * r.range(0.15, 0.85), v, r.range(0.5, 1.2), 0.2, wall, 0.84);
  F.rect(u, v, u + w, v + h, r.next() < 0.5 ? C.white : C.woodD, { id }).rect(u + 0.06, v + 0.06, u + w * 0.48, v + h - 0.06, dark, { l: 2 }).rect(u + w * 0.52, v + 0.06, u + w - 0.06, v + h - 0.06, dark, { l: 2 });
  if (!lit && r.next() < 0.55) F.rect(u + 0.06, v + 0.06, u + w * r.range(0.25, 0.46), v + h - 0.06, r.pick([C.paper, C.cream, C.ash]), { l: 3 });
  F.rect(u - 0.06, v - 0.07, u + w + 0.06, v, C.ash, { l: 2.5 });
}

/** Fence of prefab concrete panels between posts. Bodies are stopped far above it. X: runs along x. */
function prefab(b, X, at, a0, a1, side, y = 0, h = 2.15) {
  const c = [0.66, 0.66, 0.63], id = b[X ? 'wallX' : 'wallZ'](at, a0, a1, { y0: y, y1: y + h, t: 0.12, s: ['concrete', c], cap: true }), dir = X ? (side > 0 ? 'S' : 'N') : side > 0 ? 'E' : 'W';
  const F = X ? b.face(dir, 0, y, at + side * 0.06, id) : b.face(dir, at + side * 0.06, y, 0, id), n = Math.round((a1 - a0) / 2.2), w = (a1 - a0) / n, r = b.rng;
  for (let i = 0; i <= n; i++) { const a = a0 + i * w, q = 0.08, z0 = Math.min(at, at + side * 0.13), z1 = Math.max(at, at + side * 0.13); if (X) b.vis(a - q, y, z0, a + q, y + h + 0.06, z1, dim(c, 0.92)); else b.vis(z0, y, a - q, z1, y + h + 0.06, a + q, dim(c, 0.92)); }
  for (let i = 0; i < n; i++) {
    const a = a0 + (i + 0.5) * w, u = across(dir, a), k = w / 2 - 0.14;
    for (const v of [0.72, 1.44]) F.line([[u - k, v], [u + k, v]], 0.018, dim(c, 0.55));
    // The top panel has a row of arched holes cast in it; painted, nothing can be seen through them.
    for (let q = -2; q <= 2; q++) F.poly([[u + q * 0.36 - 0.1, 1.58], [u + q * 0.36 + 0.1, 1.58], [u + q * 0.36 + 0.1, 1.86], [u + q * 0.36, 1.96], [u + q * 0.36 - 0.1, 1.86]], dim(c, 0.72), { l: 2, id: b.kin(id, 2) });
    if (r.next() < 0.45) WEAR.damp(b, F, u + r.range(-0.4, 0.4), 0, r.range(0.8, 1.6), r.range(0.4, 0.8), c);
  }
  const f = [y + h, y + 16]; if (X) b.fence(a0, f[0], at - 0.1, a1, f[1], at + 0.1); else b.fence(at - 0.1, f[0], a0, at + 0.1, f[1], a1);
  return F;
}

/** Lattice of a storage cage: slats with gaps one can see and shoot through. gates: [[start, width]] left open. */
function lattice(b, X, at, a0, a1, y, h, gates = []) {
  const r = b.rng, c = C.wood; let from = a0;
  for (const g of [...gates, [a1, 0]]) {
    const to = g[0];
    if (to - from > 0.05) {
      if (X) b.hull(from, y, at - 0.03, to, y + h, at + 0.03); else b.hull(at - 0.03, y, from, at + 0.03, y + h, to);
      const id = b.nid(), n = Math.max(1, Math.round((to - from) / 0.27)), w = (to - from) / n;
      for (let i = 0; i < n; i++) { const p = from + i * w + 0.05, q = p + w - 0.1, t = y + h - r.range(0, 0.04), k = { c: dim(c, r.range(0.82, 1.04)), id: b.kin(id, i & 3), walk: false, skip: 'UD' }; if (X) b.box(p, y, at - 0.012, q, t, at + 0.012, 'wood', k); else b.box(at - 0.012, y, p, at + 0.012, t, q, 'wood', k); }
      for (const v of [0.35, h - 0.35]) if (X) b.vis(from, y + v, at - 0.045, to, y + v + 0.08, at - 0.012, C.woodD, { under: true }); else b.vis(at - 0.045, y + v, from, at - 0.012, y + v + 0.08, to, C.woodD, { under: true });
    }
    from = g[0] + g[1];
  }
}

/** Old wallpaper over a piece of wall: stripes or small sprigs, and a corner that has come loose. */
function wallpaper(b, F, u0, u1, v0, v1, c, kind) {
  const r = b.rng, d = dim(c, 0.8);
  if (kind === 'stripes') for (let u = u0 + 0.12; u < u1 - 0.05; u += 0.3) F.line([[u, v0], [u, v1]], 0.05, d, { l: 1, id: 0 });
  else for (let u = u0 + 0.2, i = 0; u < u1 - 0.1; u += 0.42, i++) for (let v = v0 + 0.25 + (i & 1) * 0.22; v < v1 - 0.1; v += 0.44) F.poly([[u - 0.05, v], [u, v - 0.09], [u + 0.05, v], [u, v + 0.09]], d, { l: 1, id: 0 });
  const u = r.range(u0 + 0.4, u1 - 0.4), w = r.range(0.25, 0.4), h = r.range(0.5, 0.9);
  F.poly([[u - w, v1], [u + w, v1], [u + w * 0.7, v1 - h], [u - w * 0.5, v1 - h * 0.8]], C.ash, { l: 2 }).poly([[u - w * 0.5, v1 - h * 0.8], [u + w * 0.7, v1 - h], [u + w * 0.5, v1 - h - 0.22], [u - w * 0.3, v1 - h - 0.12]], dim(c, 1.1), { l: 4 });
}

/** Balcony sticking out to the north, slab top at y. front: 'sheet' corrugated, 'board' cement board, 'bars'. gap: free piece of an end rail. */
function balcony(b, x0, x1, y, front, c, o = {}) {
  const z0 = -14.3, z1 = -13, k = o.solid === false ? { solid: false } : {};
  b.box(x0, y - 0.16, z0, x1, y, z1, 'concrete', { c: [0.62, 0.62, 0.60], under: true, ...k });
  const S = b.face('N', x1, y - 0.16, z0), w = x1 - x0;
  for (let i = 0; i < 3; i++) WEAR.streak(b, S, b.rng.range(0.2, w - 0.2), 0.16, 0.14, 0.3, [0.62, 0.62, 0.60], 0.7);
  if (front === 'bars' && k.solid !== false) b.rail(x0 + 0.03, y, z0 + 0.04, x1 - 0.03, y, z0 + 0.04, 'pipe', { c: RUST, top: RUST });
  else {
    b.box(x0, y + 0.1, z0, x1, y + 0.98, z0 + 0.05, front === 'sheet' ? 'metal' : 'concrete', { c, under: true, ...k }); b.vis(x0, y + 0.98, z0 - 0.02, x1, y + 1.04, z0 + 0.07, RUST, { under: true });
    for (const [dir, x, z] of [['N', x1, z0], ['S', x0, z0 + 0.05]]) { const F = b.face(dir, x, y + 0.1, z), q = front === 'sheet' ? 0.2 : 1.05; if (dir === 'S' && k.solid === false) continue; for (let u = q; u < w - 0.05; u += q) F.line([[u, 0], [u, 0.88]], front === 'sheet' ? 0.03 : 0.02, dim(c, 0.62)); WEAR.streak(b, F, w * b.rng.range(0.2, 0.8), 0.88, 0.75, 0.35, c); }
  }
  for (const s of [0, 1]) if (!(o.open || '').includes(String(s))) {
    const x = s ? x1 - 0.04 : x0 + 0.04;
    if (k.solid === false) { b.beam(x, y + 1.0, z0, x, y + 1.0, z1, 0.05, 0.05, RUST); for (let i = 1; i < 5; i++) b.beam(x, y, z0 + i * 0.26, x, y + 1, z0 + i * 0.26, 0.025, 0.025, RUST, { caps: false }); } else b.rail(x, y, z0 + 0.05, x, y, z1, 'pipe', { c: RUST, top: RUST });
  }
}

/** Block of flats on the horizon. */
function farBlock(b, x, z, w, h, deg, c) {
  const wash = (k, t = 0.42) => mix(k, [0.80, 0.82, 0.83], t), n = Math.round(w / 3.3), m = Math.round(h / 2.8);
  b.at(x, -2, z, deg, () => {
    const id = b.nid(), col = wash(c); b._visBox(-w / 2, 0, -5, w / 2, h + 2, 5, col, id, { skip: 'D' });
    const F = b.face('S', 0, 2, 5, id);
    for (let k = 0; k < m; k++) { F.line([[-w / 2, k * 2.8], [w / 2, k * 2.8]], 0.05, wash(C.slate), { l: 6 }); for (let i = 0; i < n; i++) if (b.rng.next() < 0.93) F.rect(-w / 2 + (i + 0.5) * (w / n) - 0.75, k * 2.8 + 0.8, -w / 2 + (i + 0.5) * (w / n) + 0.75, k * 2.8 + 2.1, b.rng.next() < 0.05 ? C.light : wash([0.40, 0.43, 0.47], b.rng.range(0.05, 0.4)), { l: 14 }); }
    for (const s of [-0.3, 0.25]) b._visBox(s * w - 1.4, h + 2, -2, s * w + 1.4, h + 3.6, 2, wash(C.ash), b.nid(), { skip: 'D' });
  });
}

/** Concrete lamp post with a bent steel arm towards +z. on: the lamp still works. */
function streetLamp(b, x, z, deg, on) {
  b.at(x, b.y, z, deg, () => {
    b.col(-0.09, 0, -0.09, 0.09, 5.4, 0.09, 'concrete'); b.tube(0, 0, 0, 0, 5.2, 0, 0.11, C.ash, { n: 8, r1: 0.075, caps: false }); b.tube(0, 0, 0, 0, 0.4, 0, 0.15, dim(C.ash, 0.85), { n: 8, r1: 0.14 });
    b.face('S', -0.06, 0.7, 0.112).rect(0, 0, 0.12, 0.36, C.iron); b.tube(0, 5.15, 0, 0, 5.62, 0.5, 0.035, C.iron, { n: 6 }); b.tube(0, 5.62, 0.5, 0, 5.72, 1.15, 0.035, C.iron, { n: 6 });
    b.box(-0.13, 5.64, 1.0, 0.13, 5.78, 1.55, 'metal', { c: C.slate, solid: false, under: true }); b.vis(-0.1, 5.58, 1.05, 0.1, 5.64, 1.5, on ? C.light : C.ash, { under: true });
  });
}

// ----------------------------------------------------------------------------------------- playground

function playground(b) {
  const iron = dim(RUST, 1.1);
  // Slide: ladder, platform, chute one can also walk up.
  b.at(-13.2, b.y, 9.6, 0, () => {
    for (const x of [-0.45, 0.45]) for (const z of [-0.45, 0.45]) { b.tube(x, 0, z, x, 2.05, z, 0.03, iron, { n: 6 }); b.col(x - 0.03, 0, z - 0.03, x + 0.03, 1.15, z + 0.03, 'metal'); }
    b.box(-0.48, 1.12, -0.48, 0.48, 1.2, 0.48, 'metal', { c: C.slate, under: true });
    for (const x of [-0.45, 0.45]) { b.beam(x, 2.03, -0.45, x, 2.03, 0.45, 0.05, 0.05, C.teal); b.beam(x, 1.6, -0.45, x, 1.6, 0.45, 0.03, 0.03, C.teal); b.hull(x - 0.03, 1.2, -0.45, x + 0.03, 2.05, 0.45, 'metal'); }
    for (let i = 1; i < 5; i++) b.beam(-0.32, i * 0.24, -0.47 - (1.2 - i * 0.24) * 0.3, 0.32, i * 0.24, -0.47 - (1.2 - i * 0.24) * 0.3, 0.035, 0.035, iron); for (const x of [-0.33, 0.33]) b.beam(x, 0, -0.84, x, 1.25, -0.46, 0.04, 0.04, iron);
    b.beam(0, 1.19, 0.48, 0, 0.24, 2.6, 0.52, 0.03, C.ash); for (const x of [-0.27, 0.27]) b.beam(x, 1.28, 0.48, x, 0.33, 2.6, 0.03, 0.16, C.teal); b.vis(-0.25, 0, 2.5, 0.25, 0.22, 2.56, iron);
    for (let i = 0; i < 5; i++) b.col(-0.27, Math.max(0, 0.9 - i * 0.19), 0.48 + i * 0.424, 0.27, 1.15 - i * 0.19, 0.48 + (i + 1) * 0.424, 'metal');
  });
  // Swings: one seat hangs by one chain, one is gone.
  b.at(-8.6, b.y, 8.4, 0, () => {
    for (const x of [-1.6, 1.6]) { for (const s of [-1, 1]) { b.tube(x, 0, s * 0.75, x, 2.25, 0, 0.035, C.ochre, { n: 6 }); b.col(x - 0.05, 0, s * 0.62 - 0.12, x + 0.05, 0.7, s * 0.62 + 0.12, 'metal'); } b.beam(x, 1.0, -0.42, x, 1.0, 0.42, 0.03, 0.03, iron); }
    b.tube(-1.65, 2.25, 0, 1.65, 2.25, 0, 0.035, C.ochre, { n: 6 });
    for (const x of [-1.05, -0.6]) b.tube(x, 0.48, 0.12, x, 2.25, 0, 0.009, C.iron, { n: 3, caps: false }); b.vis(-1.1, 0.44, 0.0, -0.55, 0.48, 0.24, C.woodD, { under: true });
    b.tube(0.55, 0.42, 0, 0.55, 2.25, 0, 0.009, C.iron, { n: 3, caps: false }); b.beam(0.55, 0.42, 0, 0.72, 0.03, 0.05, 0.2, 0.035, C.woodD); b.tube(1.0, 1.5, 0, 1.0, 2.25, 0, 0.009, C.iron, { n: 3, caps: false });
    const F = b.face('U', 0, 0, 0); for (const x of [-0.82, 0.78]) F.poly(b._blot(x, 0, 0.42, 0.7, 10), dim(MUD, 0.85), { l: 1 });
  });
  // Roundabout, stuck at an angle.
  b.at(-9.2, b.y, 13.4, 18, () => {
    b.cyl(0, 0, 0.16, 0.32, 1.0, ['metal', C.slate], { n: 14, caps: true, top: RUST }); b.tube(0, 0, 0, 0, 1.0, 0, 0.06, iron, { n: 7 });
    for (let i = 0; i < 4; i++) { const a = i * 1.571 + 0.3, c = Math.cos(a), s = Math.sin(a); b.tube(c * 0.92, 0.32, s * 0.92, c * 0.92, 0.95, s * 0.92, 0.022, C.teal, { n: 5 }); b.tube(c * 0.92, 0.95, s * 0.92, 0, 0.98, 0, 0.022, C.teal, { n: 5 }); }
  });
  // Climbing arch.
  b.at(-14.6, b.y, 14.6, 0, () => { for (const z of [-0.5, 0.5]) for (let i = 0; i < 9; i++) { const p = (i / 9) * Math.PI, q = ((i + 1) / 9) * Math.PI; b.tube(Math.cos(p) * 1.5, Math.sin(p) * 1.9, z, Math.cos(q) * 1.5, Math.sin(q) * 1.9, z, 0.026, C.wine, { n: 5, caps: false }); if (z < 0 && i) b.tube(Math.cos(p) * 1.5, Math.sin(p) * 1.9, -0.5, Math.cos(p) * 1.5, Math.sin(p) * 1.9, 0.5, 0.02, iron, { n: 5, caps: false }); } for (const x of [-1.42, 1.42]) b.hull(x - 0.06, 0, -0.52, x + 0.06, 0.85, 0.52, 'metal'); });
  // Sandpit nobody has filled for years.
  b.at(-5.4, b.y, 13.2, 0, () => { for (const [x0, z0, x1, z1] of [[-1.3, -1.3, 1.3, -1.12], [-1.3, 1.12, 1.3, 1.3], [-1.3, -1.12, -1.12, 1.12], [1.12, -1.12, 1.3, 1.12]]) b.box(x0, 0, z0, x1, 0.28, z1, 'concrete', { c: C.ash, j: 0.012 }); b.box(-1.12, 0, -1.12, 1.12, 0.1, 1.12, 'dirt', { c: MUD }); WEAR.puddle(b, 0.35, 0.3, 0.5, 0.35, 0.1, MUD); b.tube(-0.5, 0.1, -0.3, -0.5, 0.3, -0.3, 0.08, C.red, { r1: 0.11, n: 8 }); });
  for (let i = 0; i < 26; i++) b.tuft(-5.4 + b.rng.range(-1.1, 1.1), b.y + 0.1, 13.2 + b.rng.range(-1.1, 1.1), b.rng.range(0.1, 0.3), LEAF[2]);
}

// ------------------------------------------------------------------------------------------- the block

/** The four flats of a floor. xs = wall towards the staircase, m = which way the flat lies from it, d = its depth. */
const FLATS = { A: { xs: -9.5, m: -1, d: 6.2 }, B: { xs: -6.5, m: 1, d: 6.4 }, C: { xs: 6.5, m: -1, d: 6.4 }, D: { xs: 9.5, m: 1, d: 6.2 } };
const WELL = [-8, 8], P = 1.4, H = 2.8, CELLAR = -1.2, TOP = 15.4;

function block(b) {
  const r = b.rng, idF = b.nid(), out = { c: PANEL }, foot = { c: BASE }, glass = { glass: true, c: C.white }, open = { c: C.white }, wood = { glass: true, c: C.woodD };
  const X = (f, d) => f.xs + f.m * d, op = (f, kind, d, w, ...q) => [kind, f.m > 0 ? f.xs + d : f.xs - d - w, w, ...q], span = (f, d0, d1) => (f.m > 0 ? [f.xs + d0, f.xs + d1] : [f.xs - d1, f.xs - d0]);
  // How each flat looks inside: wall colour, skirting, pattern, floors.
  const look = [
    { A: { c: [0.80, 0.74, 0.58], pat: 'sprig', fl: C.wood }, B: { c: [0.72, 0.72, 0.70], raw: 1, fl: C.grey }, C: { c: [0.62, 0.66, 0.58], fl: C.woodD }, D: { c: [0.72, 0.66, 0.60], pat: 'stripes', fl: C.wood } },
    { A: { c: [0.60, 0.58, 0.56], burnt: 1, fl: C.bark }, B: { c: [0.70, 0.74, 0.70], pat: 'stripes', fl: C.woodL }, C: { c: [0.76, 0.70, 0.52], pat: 'sprig', fl: C.wood }, D: { c: [0.62, 0.66, 0.70], fl: C.woodD } },
  ];
  const seg = { A: [-16, -9.4], B: [-6.6, 0], C: [0, 6.6], D: [9.4, 16] };

  // ---- walls to the street, to the lawns and between the flats, floor by floor
  for (let k = 0; k < 2; k++) {
    const Y = P + k * H, w = { y0: Y, y1: Y + H, t: 0.3, s: ['concrete', PANEL], id: idF, ends: '' }, inner = { y0: Y, y1: Y + 2.6, t: 0.2, s: ['concrete', C.white] };
    for (const n in FLATS) {
      const f = FLATS[n], L = look[k][n], ins = { c: L.c, bands: [{ to: 0.09, c: C.woodD }] }, hall = { c: dim(L.c, 0.94), bands: [{ to: 0.09, c: C.woodD }] }, kit = L.burnt ? { c: [0.46, 0.45, 0.45] } : { c: C.white, bands: [{ to: 1.45, c: [0.62, 0.68, 0.66] }] }, end = n === 'A' || n === 'D';
      const [a0, a1] = span(f, 0, f.d);
      b.wallX(-3.15, ...seg[n], { ...w, neg: ins, pos: out, open: [op(f, 'win', 0.85, 1.2, 0.95, 2.2, k === 0 && n === 'C' ? open : L.burnt ? { c: C.black, sill: C.iron } : glass), op(f, 'win', 3.9, 1.6, 0.85, 2.2, n === 'B' && k === 0 ? open : k === 1 && n === 'D' ? { ...glass, flung: -1 } : wood)] });
      const north = end ? [op(f, 'door', 2.2, 1.1, 2.15, 0, { c: C.white, leaf: [1, f.m > 0 ? 0 : 1, C.white] }), op(f, 'win', 3.5, 1.3, 0.85, 2.15, k ? wood : open)] : [op(f, 'win', 0.9, 1.3, 0.85, 2.15, L.raw ? open : glass), op(f, 'door', 3.4, 1.1, 2.15, 0, { c: C.white }), op(f, 'win', 4.7, 1.3, 0.85, 2.15, k ? glass : wood)];
      b.wallX(-12.85, ...seg[n], { ...w, pos: ins, neg: out, open: north });
      // Hall, kitchen, small room to the south, large room to the north; everything can be walked around.
      b.wallX(-9.0, a0, a1, { ...inner, neg: ins, pos: hall, open: [op(f, 'door', 1.1, 1.2, 2.12, 0, { c: C.white }), op(f, L.raw || L.burnt ? 'hole' : 'door', 3.9, 1.2, ...(L.raw || L.burnt ? [0, 2.2] : [2.12, 0, { c: C.white }]))] });
      b.wallX(-6.9, ...span(f, 0, 2.95), { ...inner, neg: hall, pos: kit, open: [op(f, 'door', 1.3, 1.2, 2.12, 0, { c: C.white })] });
      b.wallZ(X(f, 3.05), -8.9, -3.3, { ...inner, [f.m > 0 ? 'neg' : 'pos']: kit, [f.m > 0 ? 'pos' : 'neg']: ins, open: [['door', -8.5, 1.2, 2.12, 0, { c: C.white }], ['hole', -5.8, 1.3, 0, 2.2]] });
      // Floors: worn parquet in the rooms, lino in hall and kitchen.
      const fo = { t: 0.2, ceil: k ? C.white : [0.62, 0.62, 0.60] }; b.y = Y;
      b.floor(a0, -12.7, a1, -9.0, L.raw ? 'concrete' : 'boards', { ...fo, c: dim(L.fl, 0.9), dir: n === 'B' || n === 'D' ? 'z' : 'x', w: 0.3 }); b.floor(...rect(span(f, 3.05, f.d), -9.0, -3.3), L.raw ? 'concrete' : 'boards', { ...fo, c: dim(L.fl, 0.82), dir: 'x', w: 0.3 }); b.floor(...rect(span(f, 0, 3.05), -9.0, -3.3), 'checker', { ...fo, w: 0.36, c: [0.76, 0.73, 0.64], c2: n === 'A' || n === 'C' ? [0.50, 0.42, 0.38] : [0.45, 0.50, 0.48] });
      // Wallpaper, damp under the ceiling, tiles that fell off.
      const nw = b.face('N', 0, Y, -9.1), sw = b.face('S', 0, Y, -12.7), gw = b.face(f.m > 0 ? 'W' : 'E', X(f, f.d), Y, 0), us = span(f, 0, f.d);
      if (L.pat) { wallpaper(b, gw, f.m > 0 ? -12.6 : 9.1, f.m > 0 ? -9.1 : 12.6, 0.1, 2.58, L.c, L.pat); const g = span(f, 5.15, f.d); wallpaper(b, nw, -g[1], -g[0], 0.1, 2.58, L.c, L.pat); }
      if (!L.burnt) WEAR.damp(b, sw, us[0] + 0.5, 2.6, 0.9, 0.7, L.c, true); WEAR.damp(b, gw, f.m > 0 ? -4.4 : 4.4, 2.6, 1.6, 0.8, L.c, true); WEAR.damp(b, gw, f.m > 0 ? -7.4 : 7.4, 0, 1.3, 0.5, L.c);
      WEAR.peel(b, gw, f.m > 0 ? -6.1 : 6.1, 1.2, 0.36, 0.3, C.ash);
      if (!L.burnt && !L.raw) b.bricks(b.face('S', 0, Y, -6.8), Math.min(X(f, 0.05), X(f, 1.2)), 0.1, Math.max(X(f, 0.05), X(f, 1.2)), 1.45, 3, [0.62, 0.68, 0.66], [], 0.15, 0.15);
    }
    // Walls between the staircases and the flats, and the one between the two halves of the house.
    for (const s of WELL) {
      const L = look[k][s < 0 ? 'A' : 'C'], R = look[k][s < 0 ? 'B' : 'D'], stair = { c: [0.78, 0.76, 0.68], bands: [{ to: 1.3, c: STRIP }, { to: 1.36, c: dim(STRIP, 0.7) }] }, end = s < 0 ? -1 : 1;
      const side = (q) => { const o = [['door', -8.4, 1.2, 2.12, 0, { c: C.woodD, leaf: [q, q > 0 ? 0 : 1, C.woodD] }]]; if (k === 1 || q === end) o.unshift(['hole', -11.6, 1.3, 0, 2.15]); return o; };
      // Flats end at the wall, the stairs run on: two pieces, so that both sides keep their own paint.
      b.wallZ(s - 1.4, -12.7, -3.3, { ...inner, neg: { c: L.c }, pos: stair, open: side(-1) }); b.wallZ(s + 1.4, -12.7, -3.3, { ...inner, neg: stair, pos: { c: R.c }, open: side(1) });
      b.wallX(-8.7, s - 1.3, s + 1.3, { ...inner, neg: { c: C.grey }, pos: stair, open: k ? [] : [['door', s - 0.6, 1.2, 2.12, 0, { c: C.woodD }]] });
      b.wallX(-12.85, s - 1.4, s + 1.4, { ...w, pos: { c: C.grey }, neg: out, open: [['win', s - 0.6, 1.2, 0.95, 2.15, k ? glass : { c: C.white }]] });
      b.y = Y; b.floor(s - 1.3, -12.7, s + 1.3, -8.7, 'concrete', { t: 0.2, c: C.ash, ceil: k ? C.white : [0.62, 0.62, 0.60] }); b.floor(s - 1.3, -8.7, s + 1.3, -6.96, 'tiles', { t: 0.2, w: 0.44, c: [0.66, 0.65, 0.62], ceil: C.white, edges: 'S', edge: C.ash });
    }
    b.wallZ(0, -12.7, -3.3, { ...inner, neg: { c: look[k].B.c }, pos: { c: look[k].C.c }, open: k ? [] : [['hole', -11.8, 1.6, 0, 2.1]] });
  }

  // ---- foundation, cellar windows and the way in from the west
  const low = { y0: CELLAR, y1: P, t: 0.3, s: ['concrete', BASE], id: b.nid(), ends: '' }, white = { c: [0.74, 0.74, 0.70], bands: [{ to: 0.5, c: C.ash }] }, cw = { glass: true, c: C.iron }, lid = (a) => ['win', a, 0.9, 1.5, 2.0, cw];
  for (const [n, ws] of [['A', [-14.8, -11.4]], ['B', [-5.4, -2.2]], ['C', [1.2, 4.4]], ['D', [10.4, 13.8]]]) { b.wallX(-3.15, ...seg[n], { ...low, neg: white, pos: foot, open: ws.map(lid) }); b.wallX(-12.85, ...seg[n], { ...low, pos: white, neg: foot, open: ws.map(lid) }); }
  for (const s of WELL) b.wallX(-12.85, s - 1.4, s + 1.4, { ...low, pos: white, neg: foot, open: [lid(s - 0.45)] });
  b.wallZ(-15.85, -13, -3, { ...low, neg: foot, pos: white, open: [['door', -7.55, 1.2, 2.12, 0, { c: C.iron, leaf: [1, 1, C.slate] }]] }); b.wallZ(15.85, -13, -3, { ...low, neg: white, pos: foot });
  for (let k = 0; k < 2; k++) { const Y = P + k * H, g = { y0: Y, y1: Y + H, t: 0.3, s: ['concrete', PANEL], id: idF, ends: '' }; b.wallZ(-15.85, -13, -3, { ...g, neg: out, pos: { c: look[k].A.c } }); b.wallZ(15.85, -13, -3, { ...g, pos: out, neg: { c: look[k].D.c } }); }

  // ---- the floors above: shut, only drawn
  const up = { y0: P + 2 * H, y1: TOP, t: 0.3, s: ['concrete', PANEL], id: idF, ends: '' };
  b.y = 0; b.box(-15.75, 6.8, -12.75, 15.75, 7.0, -6.96, 'concrete', { c: C.white, under: true, skip: 'NEW' }); for (const [x0, x1] of [[-15.75, -9.4], [-6.6, 6.6], [9.4, 15.75]]) b.box(x0, 6.8, -6.96, x1, 7.0, -3.25, 'concrete', { c: C.white, under: true, skip: 'NSEW' });
  for (const [x0, x1] of [[-16, -9.4], [-6.6, 6.6], [9.4, 16]]) b.wallX(-3.15, x0, x1, { ...up, pos: out }); b.wallX(-12.85, -16, 16, { ...up, neg: out }); b.wallZ(-15.85, -13, -3, { ...up, neg: out }); b.wallZ(15.85, -13, -3, { ...up, pos: out });
  b.box(-16.2, TOP, -13.2, 16.2, TOP + 0.5, -2.8, 'concrete', { c: C.ash, under: true });

  // ---- staircases
  WELL.forEach((s, n) => {
    const st = { s: ['concrete', [0.60, 0.60, 0.58]], riser: 0.2 }, thin = { ...st, t: 0.2 }, x0 = s - 1.3, x1 = s + 1.3, stair = { c: [0.78, 0.76, 0.68] };
    b.y = 0;
    // Tower of landings behind the front wall, painted green once.
    const front = { t: 0.3, s: ['concrete', STRIP], ends: '', y0: 0, y1: TOP, neg: stair, pos: { c: STRIP } }, hole = [s - 0.65, 1.3];
    const id = b.wallX(-3.15, s - 1.4, s + 1.4, { ...front, open: [['door', ...hole, 2.15, 0, { c: C.iron, leaf: [1, n ? 0 : 1, C.iron] }], ['win', ...hole, 3.7, 4.9, { glass: true, c: C.iron }], ['win', ...hole, 6.5, 7.7, { glass: true, c: C.iron }]] });
    const F = b.face('S', 0, 0, -3, id); for (const y of [9.3, 12.1]) pane(b, F, s - 0.65, y, 1.3, 1.2, STRIP); for (const y of [3.0, 5.8, 8.6, 11.4]) F.line([[s - 1.4, y], [s + 1.4, y]], 0.03, TAR, { l: 1 });
    for (const [u, v, a] of [[s - 1.0, 6.2, 2.2], [s + 1.1, 9.0, 2.8], [s - 0.9, 12.0, 2.4]]) WEAR.streak(b, F, u, v, a, 0.4, STRIP); WEAR.peel(b, F, s + 1.05, 3.4, 0.24, 0.42, C.ash); WEAR.peel(b, F, s - 1.05, 7.4, 0.26, 0.5, C.ash);
    // The walls of the shaft where there is no flat behind them.
    for (const x of [s - 1.4, s + 1.4]) { b.wallZ(x, -7.9, -3.3, { y0: CELLAR, y1: 1.2, t: 0.2, neg: white, pos: white }); b.wallZ(x, -6.96, -3.3, { y0: 6.8, y1: 8.4, t: 0.2, neg: stair, pos: stair }); for (const y of [1.2, 4.0]) b.box(x - 0.1, y, -6.96, x + 0.1, y + 0.2, -3.3, 'concrete', { c: [0.78, 0.76, 0.68], under: true }); }
    b.wallX(-6.86, x0, x1, { y0: 6.8, y1: 8.4, t: 0.2, neg: stair, pos: stair }); b.box(s - 1.5, 8.2, -7, s + 1.5, 8.4, -3.2, 'concrete', { c: C.white, under: true });
    // Hall and flights.
    b.floor(x0, -5.0, x1, -3.3, 'tiles', { y: 0, t: 0.2, w: 0.34, c: [0.64, 0.62, 0.58], ceil: false }); b.col(x0, CELLAR, -5.0, x1, -0.2, -3.3, 'concrete');
    b.stairs(x0, -6.96, s - 0.05, -5.0, 0, P, 'z-', st); b.stairs(s + 0.05, -6.68, x1, -5.0, CELLAR, 0, 'z+', st); b.wallZ(s, -7.9, -5.0, { y0: CELLAR, y1: 0.02, t: 0.1, neg: white, pos: white }); b.wallZ(s, -7.9, -6.96, { y0: 0.02, y1: 1.2, t: 0.1, neg: white, pos: white });
    b.stairs(s + 0.05, -6.96, x1, -5.0, P, 2.8, 'z+', thin); b.box(x0, 2.6, -5.0, x1, 2.8, -3.3, 'concrete', { c: [0.62, 0.62, 0.60], under: true }); b.stairs(x0, -6.96, s - 0.05, -5.0, 2.8, 4.2, 'z-', thin);
    b.rail(s, 0.19, -5.02, s, P, -6.94); b.rail(s, P + 0.19, -6.94, s, 2.8, -5.02); b.rail(s, 2.99, -5.02, s, 4.2, -6.94);
    // The flight to the second floor: a grating with a padlock, stairs behind it that lead into the dark.
    b.stairs(s + 0.05, -6.96, x1, -5.0, 4.2, 5.6, 'z+', thin); b.box(x0, 5.4, -5.0, x1, 5.6, -3.3, 'concrete', { c: [0.62, 0.62, 0.60], under: true }); b.stairs(x0, -6.96, s - 0.05, -5.0, 5.6, 7.0, 'z-', thin);
    b.hull(s - 0.03, 4.2, -7.0, x1, 6.8, -6.94, 'metal'); b.hull(s - 0.03, 4.2, -6.96, s + 0.03, 6.8, -5.0, 'metal'); b.hull(x0, 5.6, -5.0, x1, 8.2, -3.3, 'metal'); b.hull(x0, 6.6, -6.96, s, 8.2, -5.0, 'metal'); for (let i = 0; i < 9; i++) b.vis(s + 0.03 + i * 0.155, 4.2, -6.985, s + 0.055 + i * 0.155, 6.8, -6.96, C.iron, { skip: 'UD' }); for (let i = 1; i < 8; i++) b.vis(s - 0.012, 4.2, -6.96 + i * 0.26, s + 0.012, 6.8, -6.935 + i * 0.26, C.iron, { skip: 'UD' });
    for (const y of [4.35, 5.4, 6.6]) { b.vis(s, y, -6.99, x1, y + 0.05, -6.95, C.iron, { under: true }); b.vis(s - 0.02, y, -6.96, s + 0.02, y + 0.05, -5.0, C.iron, { under: true }); } b.vis(s + 0.6, 5.2, -7.03, s + 0.74, 5.36, -6.98, C.straw, { under: true });
    // Letter boxes, notices, what people wrote on the paint.
    const E = b.face('E', x0, 0, 0), W = b.face('W', x1, 0, 0);
    for (let i = 0; i < 10; i++) { const u = 3.5 + (i % 5) * 0.27, v = 1.15 + Math.floor(i / 5) * 0.34, bad = r.next() < 0.3; E.rect(u, v, u + 0.25, v + 0.31, bad ? C.black : [0.45, 0.50, 0.50], { l: 2 }); if (bad) E.poly([[u, v], [u + 0.09, v - 0.05], [u + 0.09, v + 0.25], [u, v + 0.31]], [0.45, 0.50, 0.50], { l: 5 }); else E.line([[u + 0.05, v + 0.24], [u + 0.2, v + 0.24]], 0.014, C.black, { l: 3 }).text(String(i + 1 + n * 10), u + 0.06, v + 0.06, 0.07, C.paper, { l: 3 }); }
    DRAW.board(b, W, -4.75, 1.42, 1.1, 0.7); WEAR.damp(b, W, -3.6, 0, 0.9, 0.7, STRIP); b.vis(x0, 0.0, -3.36, x1, 0.02, -3.3, C.iron);
    const lt = b.face('S', 0, P, -8.6); for (const [k, t] of [[0, 'PARTER'], [1, 'I PIĘTRO']]) { const G2 = b.face('S', 0, P + k * H, -8.6); G2.text(t, s - 1.24, 2.4, 0.13, dim(STRIP, 0.55), { w: 0.022 }); if (k) { shut(G2, s - 0.5, 0, C.woodD, n ? '17' : '7', 1.0); WEAR.peel(b, G2, s + 0.95, 0.8, 0.22, 0.3, C.ash); } }
    lt.text(n ? 'WÓZKI' : 'SUSZARNIA', s, 2.24, 0.1, C.lead, { mid: true }); const mid = b.face('E', x0, 2.8, 0); mid.text(n ? 'ZOŚKA' : 'MIREK 87', 3.6, 0.9, 0.15, C.lead, { w: 0.018 }); DRAW.doodle(b, b.face('W', x1, 2.8, 0), -4.6, 0.75, 0.6, n ? 'cat' : 'heart', C.lead);
    b.vis(x0 + 0.2, 2.8, -3.75, x0 + 0.32, 3.0, -3.63, C.ash); b.tube(x0 + 0.26, 3.0, -3.7, x0 + 0.26, 3.1, -3.7, 0.05, C.woodD, { n: 6 });
    b.pipe([[x1 - 0.1, 0.05, -4.6], [x1 - 0.1, 2.55, -4.6]], 0.035, C.ash); b.put('radiator', s + 0.55, -3.45, 180, { y: 2.8, w: 0.8, h: 0.6 });
    if (!n) { b.lamp(s, 2.38, -4.2, 'wall', { r: 4.5, i: 0.75, color: DULL }); b.lamp(s, P + 2.4, -7.9, 'bulb', { top: P + 2.6, r: 5, i: 0.8, color: DULL }); } else b.lamp(s, 4.2 + 2.35, -7.9, 'bulb', { top: 6.8, r: 5.5, i: 0.75, color: DULL });
    b.indoor(x0, CELLAR, -8.7, x1, 8.2, -3.3);
    // Outside: canopy, wind screen, intercom, list of tenants, number.
    b.box(s - 1.7, 2.5, -3, s + 1.7, 2.66, -1.3, 'concrete', { c: C.ash, under: true, top: TAR }); b.box(s + 1.52, 0, -3, s + 1.66, 2.5, -1.5, 'concrete', { c: [0.62, 0.62, 0.60] }); b.tube(s - 1.55, 0, -1.45, s - 1.55, 2.5, -1.45, 0.035, RUST, { n: 6 }); b.col(s - 1.58, 0, -1.48, s - 1.52, 2.5, -1.42, 'metal');
    F.rect(s + 0.86, 1.2, s + 1.12, 1.68, C.slate, { l: 2 }).rect(s + 0.9, 1.56, s + 1.08, 1.64, C.black, { l: 3 }); for (let i = 0; i < 8; i++) F.ell(s + 0.94 + (i & 1) * 0.1, 1.5 - (i >> 1) * 0.075, 0.022, 0.022, C.paper, { l: 3, n: 6 });
    F.rect(s - 1.3, 1.25, s - 0.86, 1.85, C.paper, { l: 2 }).text('LOKATORZY', s - 1.27, 1.75, 0.05, C.lead, { l: 3 }); for (let i = 0; i < 7; i++) F.line([[s - 1.25, 1.68 - i * 0.055], [s - 1.25 + r.range(0.15, 0.34), 1.68 - i * 0.055]], 0.009, C.lead, { l: 3 }); DRAW.sign(b, F, s - 0.42, 2.72, 0.84, 0.3, n ? 'KLATKA II' : 'KLATKA I', C.navy);
    b.vis(s - 0.9, 0, -2.9, s + 0.9, 0.03, -2.2, C.iron); const mat = b.face('U', s - 0.9, 0.03, -2.2); for (let i = 1; i < 12; i++) mat.line([[i * 0.15, 0.02], [i * 0.15, 0.68]], 0.02, C.black, { l: 1 });
  });

  facade(b, idF);
  cellar(b, white);
  furnish(b, look);
}
const rect = ([x0, x1], z0, z1) => [x0, z0, x1, z1];

/** Closed door painted on a wall; (u, v) = lower left corner. */
function shut(F, u, v, c, no, w = 1.0, h = 2.06) {
  F.rect(u - 0.08, v, u + w + 0.08, v + h + 0.08, C.white, { l: 1 }).rect(u, v, u + w, v + h, c, { l: 2 }).ell(u + w / 2, v + 1.5, 0.02, 0.02, C.straw, { l: 3, n: 6 }).rect(u + w - 0.14, v + 0.95, u + w - 0.05, v + 1.12, C.iron, { l: 3 }); if (no) F.text(no, u + w / 2, v + 1.62, 0.12, C.paper, { mid: true, l: 3 });
  for (let i = 1; i < 4; i++) F.line([[u + 0.08, v + i * 0.48], [u + w - 0.08, v + i * 0.48]], 0.012, dim(c, 0.6), { l: 3 });
}

/** Joints, blind windows, balconies and stains on the outside of the block. */
function facade(b, id) {
  const r = b.rng, S = b.face('S', 0, 0, -3, id), N = b.face('N', 0, 0, -13, id), W = b.face('W', -16, 0, 0, id), E = b.face('E', 16, 0, 0, id), ys = [1.4, 4.2, 7.0, 9.8, 12.6];
  joints(b, S, [-12.7, -9.4, -6.6, -3.3, 0, 3.3, 6.6, 9.4, 12.7], [], 0, 0, 1.4, TOP); for (const [u0, u1] of [[-16, -9.4], [-6.6, 6.6], [9.4, 16]]) joints(b, S, [], ys, u0, u1);
  joints(b, N, [-12.7, -9.4, -6.6, -3.3, 0, 3.3, 6.6, 9.4, 12.7], ys, -16, 16, 1.4, TOP); joints(b, W, [-9.7, -6.35], ys, -13, -3, 1.4, TOP); joints(b, E, [9.7, 6.35], ys, 3, 13, 1.4, TOP);
  for (let k = 2; k < 5; k++) {
    const y = P + k * H;
    for (const x of [-14.2, -10.95, -5.05, -1.8, 1.8, 5.05, 10.95, 14.2]) { const w = Math.abs(Math.abs(x) - 14.2) < 0.1 || Math.abs(x) < 2 ? 1.6 : 1.2; pane(b, S, x - w / 2, y + 0.9, w, 1.3, PANEL); }
    for (const x of [-8, 8, -5, 5]) pane(b, N, x - 0.65, y + 0.9, 1.3, 1.25, PANEL);
    for (const x of [-13, 13, -2.4, 2.4]) { pane(b, N, x + 0.1, y + 0.9, 1.3, 1.25, PANEL); N.rect(x - 0.95, y, x + 0.0, y + 2.15, C.white, { l: 2 }).rect(x - 0.86, y + 0.7, x - 0.09, y + 2.06, [0.42, 0.45, 0.47], { l: 3 }); }
    for (const [x0, x1] of [[-14.6, -11.4], [-3.4, 3.4], [11.4, 14.6]]) balcony(b, x0, x1, y, r.pick(['sheet', 'board']), r.pick([[0.56, 0.60, 0.58], [0.64, 0.58, 0.46], [0.55, 0.50, 0.46], [0.60, 0.62, 0.62]]), { solid: false });
  }
  // Rain has been running down the same lines for forty years.
  for (const x of [-15.2, -13.0, -9.9, -5.9, -3.0, 0.6, 3.6, 6.2, 10.0, 12.4, 15.4]) { WEAR.streak(b, S, x, r.range(TOP - 1.2, TOP), r.range(2.2, 5), r.range(0.3, 0.7), PANEL, 0.86); WEAR.streak(b, N, x, TOP, r.range(2.5, 6), r.range(0.3, 0.8), PANEL, 0.82); }
  for (const [F, u, v, a, c] of [[S, -12.0, 4.6, 0.4, 0.3], [S, 3.0, 7.3, 0.5, 0.28], [S, 13.0, 1.75, 0.34, 0.24], [W, -11.6, 3.1, 0.5, 0.5], [E, 5.2, 5.2, 0.6, 0.45], [N, 6.0, 4.6, 0.4, 0.26]]) WEAR.peel(b, F, u, v, a, c, C.ash);
  // Gables: a slogan nobody has believed for decades, a name in letters as tall as a man.
  W.rect(-12.4, 8.2, -3.6, 13.2, mix(PANEL, [0.60, 0.42, 0.36], 0.45), { l: 1.9 }).text('RAZEM', -8, 11.4, 1.15, [0.80, 0.78, 0.70], { mid: true, l: 2.5, w: 0.2 }).text('BUDUJEMY', -8, 10.0, 0.95, [0.80, 0.78, 0.70], { mid: true, l: 2.5, w: 0.16 }).text('DOM', -8, 8.6, 0.95, [0.80, 0.78, 0.70], { mid: true, l: 2.5, w: 0.16 });
  WEAR.peel(b, W, -5.2, 11.6, 0.9, 0.7, PANEL, 4); WEAR.peel(b, W, -10.6, 8.9, 0.7, 0.5, PANEL, 4); for (const u of [-11.2, -6.4, -4.4]) WEAR.streak(b, W, u, 8.2, r.range(2, 4), 0.5, PANEL, 0.82);
  E.text('BLOK 9', 8, 11.0, 1.5, [0.42, 0.44, 0.47], { mid: true, w: 0.24 }); for (const u of [4.0, 7.1, 11.8]) WEAR.streak(b, E, u, TOP, r.range(4, 7), 0.7, PANEL, 0.84); E.text('NIC SIĘ NIE DZIEJE', 4.0, 2.0, 0.3, C.wine, { w: 0.045 });
  S.text('ADA', -15.7, 0.35, 0.5, C.navy, { w: 0.06 }); S.text('TU MIESZKA NUDA', 0.2, 0.86, 0.22, C.lead, { w: 0.03 }); DRAW.sign(b, S, -4.35, 2.35, 1.4, 0.36, 'NIE PARKOWAĆ', C.white, C.red); for (const x of [-15.4, -7.0, 0.7, 7.4, 13.0]) { WEAR.damp(b, S, x, 0, r.range(1.2, 2), r.range(0.4, 0.8), BASE); WEAR.damp(b, N, x, 0, r.range(1.4, 2.4), r.range(0.5, 0.9), BASE); }
  for (const [x, z, d] of [[-9.4, -3, 'S'], [9.4, -3, 'S'], [-6.6, -13, 'N'], [6.6, -13, 'N']]) b.drain(x, z, 0, TOP, d, C.slate);

  // Balconies one can stand on. Ground floor left: steps of pallets. Right: a bank of earth. First floor: one long one between the staircases.
  balcony(b, -14.6, -11.4, P, 'board', [0.62, 0.57, 0.46], { open: '0' }); balcony(b, 11.4, 14.6, P, 'sheet', [0.52, 0.57, 0.55], { open: '1' }); balcony(b, -3.4, 3.4, P, 'sheet', [0.58, 0.58, 0.56]);
  balcony(b, -14.6, -11.4, P + H, 'sheet', [0.56, 0.52, 0.47]); balcony(b, 11.4, 14.6, P + H, 'board', [0.56, 0.60, 0.60]); balcony(b, -3.4, 3.4, P + H, 'board', [0.62, 0.62, 0.58]);
  b.box(-0.05, P, -14.24, 0.05, P + 2.1, -13, 'concrete', { c: C.ash }); b.box(-0.05, P + H, -14.24, 0.05, P + H + 0.5, -14.1, 'concrete', { c: C.ash }); b.vis(-0.05, P + H + 1.95, -14.24, 0.05, P + H + 2.12, -13, C.ash, { under: true });
  for (let i = 0; i < 3; i++) { const x = -16.25 + i * 0.55, h = 0.35 * (i + 1); b.box(x, 0, -14.25, -14.6, h, -13.05, 'wood', { c: dim(C.wood, 0.8), top: C.woodD, j: 0.004 }); const F = b.face('N', -14.6, h - 0.35, -14.256); for (let q = 0; q < 2; q++) F.rect(0.02, 0.06 + q * 0.16, 1.63 - i * 0.55, 0.15 + q * 0.16, C.woodD); }
  b.stairs(14.6, -14.4, 17.1, -13.02, 0, P, 'x-', { s: ['dirt', [0.50, 0.47, 0.36]], riser: 0.28, lip: false }); for (let i = 0; i < 30; i++) { const x = r.range(14.7, 17.4); b.tuft(x, Math.max(0, Math.ceil((17.1 - x) / 0.5) * 0.28), r.range(-14.3, -13.1), r.range(0.1, 0.24), LEAF[2]); }
  // Junk on the balconies.
  const j = (x, y, fn) => { b.y = y; b.at(x, y, -13.7, 0, fn); };
  j(-11.9, P, () => { b.put('crate', 0, 0, 0, { w: 0.6, h: 0.7, d: 0.6 }); b.put('carton', 0, 0, 12, { y: 0.7, w: 0.45, h: 0.3, d: 0.4, deco: true }); }); j(13.9, P, () => { b.put('tyres', 0, 0, 0, { n: 3 }); });
  j(-13.9, P + H, () => { b.put('crate', 0, 0.05, 0, { w: 0.7, h: 0.55, d: 0.6 }); b.at(0.9, 0, 0, 82, () => b.put('bicycle', 0, 0, 0, { deco: true, c: RUST })); }); j(2.9, P + H, () => b.put('carton', 0, 0, 0, { w: 0.6, h: 0.6, d: 0.5, open: true })); j(-3.0, P + H, () => b.put('bin', 0, 0, 0, { c: C.ash })); j(13.8, P + H, () => b.put('fridge', 0, 0.1, 0, { h: 1.3 }));
  b.washing(-14.4, -14.12, -11.6, -14.12, P + 2 * H + 2.2, [['sheet', 0.2, 1.0, 1.0, C.ash], ['shirt', 1.4, 0.5, 0.55, C.slate], ['trousers', 2.1, 0.4, 0.8, C.navy]], true); b.washing(0.3, -14.12, 3.2, -14.12, P + 3 * H + 2.2, [['trousers', 0.2, 0.4, 0.85, C.slate], ['sheet', 0.9, 1.4, 1.1, C.paper, C.ash]], true); b.washing(-3.2, -14.1, -0.2, -14.1, P + 2.15, [['shirt', 0.4, 0.5, 0.55, C.wine], ['sock', 1.1, 0.12, 0.3, C.slate], ['trousers', 1.5, 0.4, 0.85, C.navy]], true);
  for (const [x, y] of [[-14.3, 8.6], [3.2, 11.4], [12.0, 14.2]]) b.at(x, y, -13.05, 0, () => { b.tube(0, 0, 0, 0, 0, -0.4, 0.02, C.iron, { n: 4 }); b.tube(0, 0, -0.4, 0.05, 0.05, -0.52, 0.08, C.ash, { n: 10, r1: 0.34, c2: C.white }); });
  b.y = 0;
}

/** Cellar: two corridors that do not meet, cages to the north, laundry and drying room as the only way across. */
function cellar(b, white) {
  const r = b.rng, Y = CELLAR; b.y = Y; b.h = 2.4;
  const w = { y0: Y, y1: 1.2, t: 0.2, s: ['concrete', white.c], neg: white, pos: white }, d = (a, q = 1.2, e = {}) => ['door', a, q, 2.1, 0, { c: C.iron, ...e }];
  b.floor(-15.7, -12.7, 15.7, -3.3, 'concrete', { c: [0.56, 0.55, 0.53], ceil: false, t: 0.2, dens: 0.7 });
  b.wallX(-8.0, -15.7, -8.0, { ...w, open: [d(-12.6, 1.2, { leaf: [-1, 0, C.slate] })] }); b.wallX(-8.0, -6.7, 0, { ...w, open: [d(-5.6)] }); b.wallX(-8.0, 0, 8.0, { ...w, open: [d(3.0, 1.2, { leaf: [1, 1, C.slate] })] }); b.wallX(-8.0, 9.3, 15.7, { ...w, open: [d(10.2), d(13.9)] });
  b.wallZ(0, -12.7, -3.3, { ...w, open: [['hole', -11.9, 1.2, 0, 1.45], d(-5.4)] });
  // Cages. Some are open, some partitions have been kicked in.
  const h = 2.25; lattice(b, true, -9.75, -15.7, -0.1, Y, h, [[-14.9, 1.15], [-12.4, 1.15], [-7.2, 1.15], [-1.9, 1.15]]); lattice(b, true, -9.75, 0.1, 15.7, Y, h, [[0.8, 1.15], [3.4, 1.15], [8.6, 1.15], [14.0, 1.15]]);
  for (const [x, gate] of [[-13.2, -11.6], [-10.6, 0], [-8.0, 0], [-5.4, -12.2], [-2.8, -11.4], [2.6, -11.8], [5.2, 0], [7.8, 0], [10.4, -11.2], [13.0, -12.1]]) lattice(b, false, x, -12.7, -9.78, Y, h, gate ? [[gate, 1.2]] : []);
  const cf = b.face('S', 0, Y, -9.7); [-14.45, -11.9, -9.3, -6.7, -4.1, -1.4, 1.3, 3.9, 6.5, 9.1, 11.7, 14.5].forEach((x, i) => { if (![0, 1, 3, 5, 6, 7, 9, 11].includes(i)) cf.rect(x - 0.13, 1.5, x + 0.13, 1.72, C.paper, { l: 5 }).text(String(i + 1), x, 1.55, 0.11, C.lead, { mid: true, l: 6 }); });
  b.put('shelf', -14.4, -12.5, 0, { w: 1.5, h: 1.7, kind: 'jars' }); b.put('crate', -12.6, -10.4, 0, { w: 0.8, h: 0.8, d: 0.7 }); b.put('sacks', -11.6, -12.3, 0, { n: 2, c: C.earth }); b.put('wardrobe', -9.3, -12.35, 0, { w: 1.4, h: 1.8 }); b.at(-9.3, Y, -10.8, 90, () => b.put('bicycle', 0, 0, 0, { deco: true, c: C.slate })); b.put('coal', -6.9, -12.0, 0, { w: 1.6, d: 1.0 }); b.put('carton', -4.9, -10.3, 0, { w: 0.7, h: 0.5, d: 0.6 }); b.put('shelf', -3.6, -12.5, 0, { w: 1.3, h: 1.7, kind: 'boxes' }); b.put('trunk', -0.75, -12.3, 0, { w: 0.9 });
  b.put('suitcases', 2.0, -12.3, 0); b.put('shelf', 4.0, -12.5, 0, { w: 1.6, h: 1.7, kind: 'mix' }); b.put('tyres', 6.5, -12.1, 0, { n: 4 }); b.put('carton', 6.4, -10.7, 0, { w: 0.9, h: 0.7, d: 0.7 }); b.put('crate', 9.6, -12.2, 0, { w: 0.9, h: 0.9, d: 0.8, mark: 'SŁOIKI' }); b.put('ladder', 12.5, -12.6, 180, { h: 2.0, lean: -0.5 }); b.put('barrel', 11.0, -10.3, 0, { c: C.slate }); b.put('shelf', 14.8, -12.5, 0, { w: 1.4, h: 1.7, kind: 'jars' });
  // Heating plant: pipes in dirty lagging, valves, gauges.
  b.box(-14.9, Y, -5.0, -12.8, Y + 1.3, -3.9, 'metal', { c: [0.50, 0.55, 0.55] }); const bf = b.face('N', -12.8, Y, -5.0); bf.rect(0.15, 0.2, 0.95, 1.1, [0.44, 0.48, 0.48]).ell(1.3, 0.95, 0.13, 0.13, C.paper, { n: 12 }).line([[1.3, 0.95], [1.37, 1.03]], 0.014, C.red, { l: 3 }).ell(1.7, 0.95, 0.13, 0.13, C.paper, { n: 12 }).line([[1.7, 0.95], [1.62, 1.02]], 0.014, C.red, { l: 3 }).rect(1.2, 0.25, 1.9, 0.6, C.iron); b.cyl(-10.6, -4.3, Y, Y + 1.9, 0.42, ['metal', [0.62, 0.62, 0.60]], { n: 14 });
  b.pipe([[-15.5, 0.85, -7.7], [-15.5, 0.85, -4.4], [-10.6, 0.85, -4.4]], 0.11, [0.66, 0.65, 0.62]); b.pipe([[-10.6, 0.95, -7.8], [-10.6, 0.95, -4.4]], 0.09, RUST); b.put('barrel', -9.95, -7.4, 0, { c: RUST }); b.put('workbench', -13.9, -7.55, 0, { w: 1.7 });
  // Mains along both corridors.
  b.pipe([[-15.6, 0.98, -8.3], [-0.2, 0.98, -8.3]], 0.1, [0.66, 0.65, 0.62]); b.pipe([[-15.6, 0.96, -8.58], [-0.2, 0.96, -8.58]], 0.055, RUST); b.pipe([[0.2, 0.98, -8.3], [15.6, 0.98, -8.3]], 0.1, [0.66, 0.65, 0.62]); b.pipe([[0.2, 0.96, -8.58], [15.6, 0.96, -8.58]], 0.055, RUST);
  for (const x of [-13.5, -10.2, -5.0, 2.2, 6.4, 12.6]) b.vis(x - 0.05, 0.84, -8.68, x + 0.05, 1.2, -8.18, C.iron, { under: true });
  // Laundry: boiler, basins, a dead washing machine. Next door the lines, still full.
  const lf = b.face('N', 0, Y, -3.3); b.bricks(lf, 0.4, 0.1, 6.3, 1.5, 9, [0.66, 0.70, 0.68], [], 0.16, 0.16); b.put('sink', -1.6, -3.62, 180, { w: 1.8, c: C.ash }); b.put('washer', -3.2, -3.62, 180); b.put('washer', -4.0, -3.62, 180); b.cyl(-5.7, -4.0, Y, Y + 0.95, 0.44, ['metal', [0.50, 0.50, 0.50]], { n: 14, top: TAR }); b.pipe([[-5.7, -0.25, -4.0], [-5.7, 0.95, -4.0], [-5.7, 0.95, -3.4]], 0.07, C.iron); WEAR.soot(b, lf, 5.7, 0.95, 1.0, 1.3, white.c);
  b.put('table', -3.6, -6.4, 0, { w: 1.5, d: 0.8, c: C.ash }); b.put('bathtub', -0.62, -7.0, 0); b.face('S', 0, Y, -7.9).text('PRALNIA', -3.8, 1.75, 0.24, [0.36, 0.42, 0.46], { w: 0.034 }); DRAW.sign(b, b.face('S', 0, Y, -7.9), -2.0, 1.1, 1.3, 0.3, 'GASIĆ ŚWIATŁO', C.white, C.red);
  b.washing(0.3, -6.2, 6.4, -6.2, 1.95, [['sheet', 0.5, 1.5, 1.35, C.ash, C.paper], ['shirt', 2.3, 0.6, 0.6, C.slate], ['sheet', 3.3, 1.6, 1.4, C.cream]]); b.washing(0.3, -4.6, 6.4, -4.6, 1.95, [['trousers', 0.9, 0.42, 0.9, C.navy], ['sheet', 1.9, 1.5, 1.35, [0.66, 0.68, 0.70]], ['sock', 4.0, 0.12, 0.3, C.ash], ['shirt', 4.8, 0.6, 0.6, C.wine]]); b.put('crate', 5.9, -3.8, 0, { w: 0.8, h: 0.8, d: 0.7 }); b.face('S', 0, Y, -7.9).text('SUSZARNIA', 0.5, 1.75, 0.24, [0.36, 0.42, 0.46], { w: 0.034 });
  // Bicycle room.
  for (const [x, a, c] of [[12.0, 78, C.wine], [12.8, 100, C.slate], [14.6, 88, RUST]]) b.at(x, Y, -4.3, a - 90, () => b.put('bicycle', 0, 0, 0, { deco: true, c })); b.put('pram', 10.2, -4.2, 0); b.put('crate', 12.6, -6.4, 0, { w: 1.0, h: 1.0, d: 0.9 }); b.put('carton', 15.2, -6.6, 0, { w: 0.6, h: 0.9, d: 0.8 });
  // Damp everywhere.
  for (const [dir, x, z, u, t, q] of [['E', -15.7, 0, 9.0, 1.4, 0.9], ['E', -15.7, 0, 5.6, 2.0, 0.6], ['W', 15.7, 0, -5.4, 1.8, 0.8], ['N', 0, -8.1, 4.4, 1.6, 0.7], ['N', 0, -8.1, -1.8, 1.8, 0.9], ['N', 0, -3.3, -3.0, 2.4, 0.8], ['N', 0, -3.3, -12.0, 2.0, 0.6]]) WEAR.damp(b, b.face(dir, x, Y, z), u, 0, t, q, C.ash);
  WEAR.puddle(b, -9.6, -8.9, 0.8, 0.4, Y, [0.56, 0.55, 0.53]); WEAR.puddle(b, 7.2, -8.9, 0.6, 0.35, Y, [0.56, 0.55, 0.53]); WEAR.puddle(b, -4.6, -5.0, 0.7, 0.45, Y, [0.56, 0.55, 0.53]); b.face('N', 0, Y, -8.1).text('SCHRON', -5.6, 1.2, 0.3, [0.42, 0.44, 0.47], { w: 0.045 });
  for (const [x, z, i] of [[-11.4, -8.95, 0.7], [-2.4, -8.95, 0.55], [-12.4, -5.8, 0.75], [-3.2, -5.6, 0.8], [3.4, -5.4, 0.6], [5.0, -8.95, 0.6], [12.4, -8.95, 0.65], [13.0, -5.8, 0.55]]) b.lamp(x, 1.98, z, 'bulb', { top: 2.4, r: 5, i, color: DULL });
  b.indoor(-15.7, Y, -12.7, 15.7, 1.2, -3.3); b.y = 0; b.h = 3;
}

/** What eight households left behind. */
function furnish(b, look) {
  const L = (k) => P + k * H, r = b.rng;
  // Ground floor west: an old lady, everything in its place, everything forty years old.
  b.y = L(0);
  b.put('wardrobe', -15.35, -10.6, 90, { w: 1.6, c: C.woodD }); b.put('shelf', -15.46, -12.0, 90, { w: 1.1, h: 2.05, kind: 'books', c: C.woodD }); b.put('sofa', -10.0, -11.7, 270, { w: 1.7, c: C.wine }); b.put('table', -12.2, -10.6, 0, { w: 1.1, d: 0.7, h: 0.6, cloth: C.paper, set: true }); b.rug(-13.6, -11.7, -10.9, -9.6, C.wine, C.earth); b.put('tv', -14.1, -9.5, 180); b.put('bed', -14.55, -4.6, 0, { w: 1.2, d: 2.0, c: C.earth }); b.put('dresser', -15.4, -7.0, 90, { w: 1.1, c: C.woodD });
  b.put('stove', -9.85, -4.6, 270); b.put('sink', -9.86, -6.0, 270, { w: 1.2, c: C.ash }); b.put('table', -11.9, -3.85, 0, { w: 0.9, d: 0.7, cloth: C.ash, set: true }); b.put('chair', -11.0, -3.8, 270); DRAW.frame(b, b.face('E', -15.7, L(0), 0), 4.4, 1.35, 0.55, 0.7, 1); DRAW.frame(b, b.face('W', -9.5, L(0), 0), -10.1, 1.35, 0.7, 0.5, 0); b.lamp(-12.4, 2.1, -10.8, 'dish', { top: 2.6, r: 5.5, i: 0.75, shade: C.wine, color: DULL }); b.lamp(-11.0, 2.2, -5.0, 'bulb', { top: 2.6, r: 4, i: 0.55, color: DULL });
  // Drying room and pram room behind the stairs.
  b.put('crate', -7.2, -12.2, 0, { w: 0.8, h: 0.9, d: 0.8 }); b.put('carton', -8.9, -9.3, 0, { w: 0.6, h: 0.5, d: 0.6 }); b.model('pram', 8.8, -11.9, 20, { core: 'pram' }); b.put('crate', 7.2, -9.4, 0, { w: 0.8, h: 0.9, d: 0.7 }); for (const s of WELL) { WEAR.damp(b, b.face('S', 0, L(0), -12.7), s - 0.9, 2.6, 0.7, 0.9, C.grey, true); WEAR.peel(b, b.face('N', 0, L(0), -8.8), -s - 1.0, 1.4, 0.22, 0.3, C.ash); }
  // Ground floor, next door: gutted, the money ran out halfway.
  b.put('pallet', -4.6, -10.2, 0, { w: 1.2, d: 0.9, h: 0.95, kind: 'bricks' }); b.put('sacks', -5.7, -12.2, 0, { n: 3, c: C.ash }); b.put('ladder', -3.9, -9.24, 180, { h: 2.4, lean: 0.55 }); b.put('sacks', -1.4, -8.0, 0, { n: 2, c: C.ash }); b.put('barrel', -2.3, -3.9, 0, { c: C.slate }); b.put('crate', -5.6, -3.85, 0, { w: 0.9, h: 0.9, d: 0.8, mark: 'CEMENT' }); b.put('workbench', -1.0, -5.4, 270, { w: 1.6 }); b.cloth(-3.0, -11.1, -3.0, -9.15, L(0) + 0.35, L(0) + 2.5, [0.68, 0.70, 0.70], { wave: 0.07 });
  for (const [dir, x, z, u0, u1] of [['S', 0, -12.7, -6.4, -5.7], ['W', -0.1, 0, -9.8, -9.2], ['W', -0.1, 0, -8.8, -3.5]]) b.bricks(b.face(dir, x, L(0), z), u0, 0.1, u1, 2.5, Math.max(1, Math.round((u1 - u0) * 1.4)), C.brick, [], 0.25, 0.085); for (const [x, z] of [[-2.2, -10.4], [2.0, -11.4]]) WEAR.litter(b, x, z, 1, L(0)); { const F = b.face('U', 0, L(0), 0); for (let i = 0; i < 16; i++) { const x = r.range(-1.6, 1.5), z = r.range(-11.9, -10.0), s = r.range(0.04, 0.1); b.vis(x - s, L(0), z - s, x + s, L(0) + s, z + s * 1.3, r.next() < 0.5 ? C.brick : C.ash, { j: 0.015 }); } F.poly(b._blot(0.1, 10.9, 1.2, 0.8, 11), C.ash, { l: 1 }); }
  b.lamp(-3.4, 2.1, -5.4, 'bulb', { top: 2.6, r: 5, i: 0.6, color: COLD });
  // Ground floor of the second staircase: somebody has been sleeping here.
  b.vis(3.6, L(0), -12.5, 5.6, L(0) + 0.18, -11.5, [0.58, 0.55, 0.50], { j: 0.02 }); b.vis(3.65, L(0) + 0.18, -12.45, 4.1, L(0) + 0.3, -11.6, C.slate, { j: 0.03, under: false }); b.model('sofaOld', 4.4, -9.6, 0, { core: 'sofa', w: 1.6, c: C.earth }); b.put('crate', 2.7, -11.6, 0, { w: 0.6, h: 0.45, d: 0.6 }); WEAR.litter(b, 2.6, -10.6, 3, L(0)); WEAR.litter(b, 5.6, -10.8, 2, L(0)); b.put('barrel', 0.75, -4.0, 0, { c: RUST }); WEAR.soot(b, b.face('N', 0, L(0), -3.3), -0.55, 0.95, 0.9, 1.6, look[0].C.c); b.put('wardrobe', 1.4, -8.55, 0, { w: 1.4, h: 1.95 }); b.put('crate', 2.7, -4.1, 0, { w: 0.9, h: 0.95, d: 0.9 }); b.put('sink', 6.14, -5.6, 270, { w: 1.2, c: C.moss }); b.put('fridge', 5.9, -3.7, 180, { c: C.ash }); { const F = b.face('W', 6.5, L(0), 0); F.text('NIE MA NIKOGO', -12.6, 1.6, 0.17, C.wine, { w: 0.022 }); }
  // Ground floor east: moved out in a hurry.
  b.put('sofa', 13.2, -9.6, 180, { w: 1.8, c: C.ash }); b.put('carton', 10.2, -12.3, 0, { w: 0.7, h: 0.6, d: 0.6 }); b.put('carton', 10.2, -12.3, 9, { y: 0.6, w: 0.5, h: 0.4, d: 0.45, deco: true, open: true }); b.put('carton', 11.0, -12.2, 0, { w: 0.6, h: 0.45, d: 0.5 }); b.put('wardrobe', 15.35, -11.6, 270, { w: 1.5 }); b.rug(11.4, -11.6, 13.9, -10.0, C.navy, C.ash, L(0)); b.put('dresser', 15.42, -6.6, 270, { w: 1.1 }); b.put('crate', 13.2, -7.6, 0, { w: 0.8, h: 0.9, d: 0.8 }); b.put('bed', 14.4, -4.45, 90, { w: 0.9, d: 1.9, c: C.slate }); b.put('stove', 9.85, -5.0, 90); b.put('table', 11.6, -3.9, 0, { w: 0.9, d: 0.7, c: C.ash }); b.put('chair', 10.8, -3.9, 90); { const F = b.face('W', 15.7, L(0), 0); for (const u of [-7.6, -6.6]) F.rect(u, 1.2, u + 0.6, 1.95, dim(look[0].D.c, 1.13), { l: 1.6 }); } b.lamp(12.6, 2.1, -10.8, 'bulb', { top: 2.6, r: 5, i: 0.6, color: DULL });

  // First floor west: burnt out last winter.
  b.y = L(1);
  const k = look[1].A.c, S = b.face('S', 0, L(1), -12.7), Es = b.face('E', -15.7, L(1), 0), Nn = b.face('N', 0, L(1), -9.1), Ks = b.face('N', 0, L(1), -3.3); WEAR.soot(b, Es, 10.8, 0.1, 2.6, 2.4, k); WEAR.soot(b, S, -15.25, 0.1, 0.8, 2.3, k); WEAR.soot(b, Nn, 10.1, 0.4, 0.9, 2.1, k); WEAR.soot(b, Nn, 12.6, 0.1, 1.0, 2.4, k); WEAR.soot(b, Ks, 14.95, 0.3, 0.7, 2.1, k); WEAR.soot(b, b.face('S', 0, 0, -3), -10.95, 6.42, 1.7, 2.1, PANEL); { const F = b.face('U', 0, L(1), 0), D = b.face('D', 0, L(1) + 2.6, 0); F.poly(b._blot(-13.4, 10.9, 1.6, 1.1, 12), TAR, { l: 1 }); D.poly(b._blot(-13.4, -10.8, 1.9, 1.3, 12), [0.34, 0.33, 0.33], { l: 1 }).poly(b._blot(-11.0, -5.2, 1.2, 1.2, 12), [0.42, 0.41, 0.41], { l: 1 }); }
  b.box(-15.3, L(1), -11.6, -13.5, L(1) + 0.4, -10.8, 'metal', { c: TAR, j: 0.02 }); for (let i = 0; i < 6; i++) b.beam(-15.2 + i * 0.32, L(1) + 0.4, -11.5, -15.1 + i * 0.32, L(1) + 0.55, -10.9, 0.02, 0.02, RUST); b.put('wardrobe', -10.3, -9.45, 180, { w: 1.2, h: 1.9, c: [0.30, 0.28, 0.27] }); b.beam(-13.0, L(1) + 0.05, -12.3, -11.6, L(1) + 0.3, -10.6, 0.12, 0.1, [0.28, 0.26, 0.25]); b.beam(-12.6, L(1) + 0.05, -10.4, -11.0, L(1) + 0.12, -12.0, 0.1, 0.08, [0.30, 0.27, 0.26]); b.put('stove', -9.85, -4.4, 270, { c: C.slate }); b.put('crate', -13.3, -4.2, 0, { w: 0.9, h: 0.95, d: 0.9, c: [0.36, 0.32, 0.30] }); b.put('dresser', -15.42, -5.6, 90, { c: [0.33, 0.30, 0.28], top: false }); for (let i = 0; i < 18; i++) { const x = r.range(-15.2, -10), z = r.range(-12.4, -9.4), s = r.range(0.03, 0.08); b.vis(x - s, L(1), z - s, x + s, L(1) + s, z + s, r.pick([TAR, C.lead, [0.35, 0.31, 0.29]]), { j: 0.02 }); }
  b.put('barrel', -8.8, -12.2, 0, { c: C.slate }); b.put('crate', -7.1, -9.4, 0, { w: 0.7, h: 0.8, d: 0.7 }); b.put('shelf', 8.0, -8.99, 180, { w: 1.4, h: 1.8, kind: 'boxes' }); b.put('carton', 7.1, -12.2, 0, { w: 0.6, h: 0.7, d: 0.6 });
  // First floor middle: a family of five.
  b.put('sofa', -5.55, -10.2, 90, { w: 1.4, c: C.sage }); b.put('shelf', -0.36, -10.2, 270, { w: 1.9, h: 2.05, kind: 'mix', c: C.woodD }); b.put('table', -3.3, -10.7, 0, { w: 1.1, d: 0.8, cloth: C.ash, set: true }); b.put('chair', -3.3, -9.95, 180); b.rug(-4.7, -11.9, -2.0, -9.9, C.teal, C.ash); b.put('bed', -0.7, -4.4, 0, { w: 1.0, d: 1.9, c: C.navy }); b.put('bed', -2.75, -4.4, 0, { w: 0.9, d: 1.9, c: C.wine }); b.put('desk', -0.5, -7.4, 270, { w: 1.2 }); b.put('sink', -6.14, -5.8, 90, { w: 1.2, c: C.teal }); b.put('stove', -6.15, -4.7, 90); b.put('fridge', -4.0, -3.7, 180); b.lamp(-3.3, 2.1, -10.8, 'dish', { top: 2.6, r: 6, i: 0.8, shade: C.sage, color: DULL }); b.lamp(-4.9, 2.2, -5.2, 'bulb', { top: 2.6, r: 4, i: 0.55, color: DULL }); DRAW.doodle(b, b.face('W', -0.1, L(1), 0), -8.3, 0.7, 0.8, 'house', C.lead); DRAW.doodle(b, b.face('W', -0.1, L(1), 0), -6.4, 0.6, 0.7, 'figure', C.navy);
  // The man who repairs television sets.
  b.put('workbench', 0.5, -11.0, 90, { w: 2.0 }); b.model('tvOld', 5.6, -9.45, 0, { core: 'tv' }); b.put('tv', 2.6, -9.45, 180); b.put('shelf', 6.28, -12.0, 270, { w: 1.1, h: 2.0, kind: 'boxes' }); b.put('crate', 4.5, -11.2, 0, { w: 0.8, h: 0.85, d: 0.8, mark: 'LAMPY' }); for (const [x, y, z] of [[4.5, 0.85, -11.2]]) b.at(x, y + L(1), z, 12, () => { b.vis(-0.3, 0, -0.2, 0.3, 0.42, 0.2, C.woodD, { j: 0.005 }); b.face('S', -0.3, 0, 0.205).rect(0.04, 0.05, 0.42, 0.37, C.black).poly([[0.08, 0.1], [0.38, 0.1], [0.36, 0.32], [0.1, 0.32]], [0.44, 0.50, 0.50], { l: 2 }); }); b.put('sofa', 1.0, -7.6, 0, { w: 1.6, c: C.ochre }); b.put('wardrobe', 0.45, -5.4, 90, { w: 1.4 }); b.put('table', 2.2, -4.1, 0, { w: 1.2, d: 0.8, c: C.woodD, set: true }); b.put('sink', 6.14, -5.8, 270, { w: 1.2, c: C.ochre }); b.put('stove', 6.15, -4.6, 270); b.put('chair', 4.4, -3.9, 90); b.lamp(2.6, 2.1, -11.0, 'dish', { top: 2.6, r: 6, i: 0.85, shade: C.slate, color: COLD }); b.lamp(4.9, 2.2, -5.2, 'bulb', { top: 2.6, r: 4, i: 0.5, color: DULL });
  // First floor east: a hoarder; paths between piles of paper.
  b.put('pallet', 10.7, -10.6, 0, { w: 1.1, d: 0.8, h: 1.0, c: C.sand }); b.put('carton', 12.6, -9.6, 0, { w: 0.9, h: 0.9, d: 0.7 }); b.put('carton', 12.6, -9.6, 7, { y: 0.9, w: 0.7, h: 0.4, d: 0.5, deco: true }); b.put('shelf', 15.48, -11.0, 270, { w: 2.0, h: 2.05, kind: 'books', c: C.woodD }); b.put('pallet', 14.2, -11.9, 0, { w: 1.0, d: 0.7, h: 0.8, c: C.ash }); b.put('wardrobe', 13.25, -3.7, 180, { w: 0.9, h: 2.0 }); b.put('carton', 15.2, -4.0, 0, { w: 0.8, h: 1.0, d: 0.8 }); b.put('carton', 14.4, -7.3, 0, { w: 0.8, h: 0.95, d: 0.7 }); b.put('sofa', 15.2, -6.0, 270, { w: 1.2, c: C.slate }); b.put('sink', 9.86, -5.6, 90, { w: 1.2, c: C.slate }); b.put('table', 11.7, -3.9, 0, { w: 0.9, d: 0.7, c: C.woodD, set: true }); WEAR.litter(b, 10.7, -4.1, 2, L(1)); b.lamp(13.0, 2.1, -10.8, 'bulb', { top: 2.6, r: 5.5, i: 0.65, color: DULL });
  for (const q of [[-15.7, P, -12.7, 15.7, 4.0, -3.3], [-15.7, P + H, -12.7, 15.7, 6.8, -3.3]]) b.indoor(...q);
  b.y = 0;
}

// ------------------------------------------------------------------------------------------ outside

function yard(b) {
  const r = b.rng, LOW = -0.8, asphalt = [0.55, 0.55, 0.56], lawn = [0.56, 0.53, 0.41], blade = [0.50, 0.47, 0.32];
  // ---- upper level: lawns behind the house, passages, pavement, road
  b.y = 0;
  const g = { ceil: false, t: 0.3 };
  b.keep(-22, -3, 22, 0.6, 0);
  b.floor(-22, -20, 22, -14.4, 'grass', { ...g, c: lawn, blade, dens: 0.34 }); b.floor(-22, -14.4, 22, -13, 'grass', { ...g, c: dim(lawn, 0.93), blade, dens: 0.2 }); b.floor(-22, -13, -16, -3, 'concrete', { ...g, c: asphalt, holes: [[-17.5, -7.8, -16, -4.6]], edge: C.ash }); b.floor(16, -13, 22, -3, 'grass', { ...g, c: dim(lawn, 0.96), blade, dens: 0.4 });
  b.floor(-22, -3, 22, 0.6, 'concrete', { ...g, c: [0.62, 0.61, 0.58], dens: 0 }); b.floor(-22, 0.6, 22, 5.6, 'asphalt', { ...g, c: asphalt, dens: 1.6, edges: 'S', edge: C.ash });
  b.slabs(-21.6, -1.35, 21.6, 0.5, 0.92, 0.92, [0.66, 0.65, 0.61]); for (const s of WELL) b.slabs(s - 1.6, -3, s + 1.45, -1.4, 0.76, 0.8, [0.62, 0.61, 0.58]); b.vis(-22, 0, 0.5, 22, 0.05, 0.66, C.ash);
  // Under the windows: earth and what is left of flower beds.
  { const F = b.face('U', 0, 0, 0); for (const [x0, x1] of [[-15.8, -9.8], [-6.2, 6.2], [9.9, 15.8]]) { F.rect(x0, 1.45, x1, 2.98, dim(lawn, 0.88), { l: 1 }); for (let i = 0; i < (x1 - x0) * 3; i++) b.tuft(r.range(x0 + 0.1, x1 - 0.1), 0, r.range(-2.9, -1.55), r.range(0.08, 0.22), blade); b.vis(x0, 0, -1.47, x1, 0.12, -1.38, C.ash); } }
  // Way down to the cellar.
  const pw = { y0: CELLAR, y1: 0, t: 0.14, s: ['concrete', C.ash] }; b.floor(-17.5, -7.8, -16, -6.28, 'concrete', { y: CELLAR, c: C.ash, ceil: false, t: 0.2, dens: 0 }); b.stairs(-17.5, -6.28, -16, -4.6, CELLAR, 0, 'z+', { s: ['concrete', C.ash], riser: 0.2 }); b.wallZ(-17.56, -7.92, -4.6, pw); b.wallX(-7.86, -17.48, -16, pw); b.rail(-17.57, 0, -7.87, -17.57, 0, -4.6, 'pipe', { c: RUST, top: RUST }); b.rail(-17.57, 0, -7.87, -16.02, 0, -7.87, 'pipe', { c: RUST, top: RUST }); DRAW.sign(b, b.face('W', -16, 0, 0), -5.9, 1.2, 0.9, 0.28, 'PIWNICE', C.slate); WEAR.leaves(b, -17.3, -7.7, -16.2, -6.5, 14, CELLAR);
  // ---- lower level
  b.box(-22, LOW, 5.45, 22, -0.3, 5.6, 'concrete', { c: C.ash, skip: 'UDNEW' }); b.floor(-22, 5.6, 22, 19.2, 'grass', { ...g, y: LOW, c: lawn, blade, dens: 0.2 }); b.y = LOW;
  const steps = [[-19.4, -17.4], [-1.2, 1.2], [15.4, 17.4]]; for (const [x0, x1] of steps) { b.stairs(x0, 5.6, x1, 6.8, LOW, 0, 'z-', { s: ['concrete', [0.62, 0.61, 0.58]], riser: 0.2 }); for (const x of [x0 - 0.12, x1]) b.box(x, LOW, 5.6, x + 0.12, 0.05, 6.8, 'concrete', { c: C.ash }); }
  for (const [x0, x1] of [[-22, -19.52], [-17.28, -1.32], [1.32, 15.28], [17.52, 22]]) { b.box(x0, 0, 5.3, x1, 0.34, 5.6, 'concrete', { c: [0.64, 0.64, 0.61], j: 0.004 }); }
  { const F = b.face('S', 0, LOW, 5.6); for (let x = -21; x < 22; x += 2.6) if (!steps.some(([a, c]) => x > a - 0.4 && x < c + 0.4)) { F.line([[x, 0], [x, 1.12]], 0.02, dim(C.ash, 0.6), { l: 2 }); if (r.next() < 0.6) WEAR.damp(b, F, x + 0.9, 0, r.range(0.8, 1.6), r.range(0.3, 0.6), C.ash); } F.text('JESTEŚMY TU', 3.4, 0.3, 0.36, C.wine, { w: 0.05, l: 3 }); }
  // Trodden paths and asphalt patches.
  { const F = b.face('U', 0, LOW, 0), path = (p, w) => { for (let i = 0; i + 1 < p.length; i++) F.line([[p[i][0], -p[i][1]], [p[i + 1][0], -p[i + 1][1]]], w, dim(MUD, 1.1), { l: 1 + i * 0.12, id: 77 }); }; path([[0, 6.8], [-0.3, 9.6], [-1.6, 12.4], [-2.2, 16.2], [-6, 18]], 1.0); path([[-18.4, 6.8], [-17.0, 9.4], [-15.4, 12.0], [-16.2, 17.4]], 0.9); b.slabs(-0.9, 13.4, 21.8, 15.1, 1.6, 0.85, [0.60, 0.59, 0.57], LOW); path([[1.0, 7.2], [3.4, 8.8]], 0.9); path([[16.4, 6.8], [16.2, 10.0], [15.8, 13.3]], 1.0); }
  playground(b);
  // Trzepak with a runner somebody forgot, benches, concrete table.
  b.put('trzepak', -1.6, 9.9, 90, { w: 2.6, rug: [0.42, 0.34, 0.33] }); b.put('bench', -4.6, 7.0, 0, { c: C.woodD }); b.put('bench', -11.0, 16.9, 180, { c: C.moss });
  b.box(-3.6, LOW, 15.9, -2.1, LOW + 0.72, 16.9, 'concrete', { c: [0.62, 0.62, 0.60] }); b.box(-4.0, LOW + 0.72, 15.6, -1.7, LOW + 0.82, 17.2, 'concrete', { c: [0.66, 0.66, 0.63], under: true }); b.vis(-2.87, LOW + 0.82, 15.6, -2.83, LOW + 0.96, 17.2, RUST);
  // Rubbish shed: walls of prefab slabs, half a roof, two ways through.
  const sw = { y0: LOW, y1: LOW + 2.1, t: 0.16, s: ['concrete', [0.62, 0.60, 0.56]], cap: true, bands: [{ to: 0.4, c: C.ash }] };
  b.wallX(7.5, 4.2, 10.6, { ...sw, open: [['hole', 5.0, 1.4, 0, 2.1]] }); b.wallX(11.1, 4.2, 10.6, { ...sw, open: [['hole', 8.6, 1.4, 0, 2.1]] }); b.wallZ(4.2, 7.42, 11.18, sw); b.wallZ(10.6, 7.42, 11.18, { ...sw, y1: LOW + 1.1 }); b.box(3.9, LOW + 2.1, 7.2, 8.0, LOW + 2.2, 11.4, 'metal', { c: RUST, under: true });
  { const F = b.face('W', 4.12, LOW, 0), Nf = b.face('N', 0, LOW, 7.42), Ro = b.face('U', 3.9, LOW + 2.2, 11.4); for (let u = 0.25; u < 4.1; u += 0.3) Ro.line([[u, 0], [u, 4.2]], 0.03, dim(RUST, 0.7)); F.text('NIE WYSYPYWAĆ', 7.7, 1.45, 0.2, C.lead, { w: 0.028 }); DRAW.doodle(b, F, 9.0, 0.45, 0.8, 'figure', C.navy); WEAR.damp(b, Nf, -8.0, 0, 1.8, 0.8, [0.62, 0.60, 0.56]); WEAR.peel(b, Nf, -9.4, 1.3, 0.4, 0.3, C.ash); }
  b.put('dumpster', 5.2, 10.3, 180, { c: C.moss }); b.put('dumpster', 6.8, 10.3, 180, { c: C.slate }); b.put('dumpster', 9.7, 8.4, 270, { c: RUST }); WEAR.litter(b, 7.2, 8.6, 3, LOW); WEAR.litter(b, 11.5, 9.6, 4, LOW); WEAR.litter(b, 3.4, 10.2, 3, LOW); b.put('sofa', 12.2, 8.2, 262, { w: 1.7, c: C.earth }); b.at(11.6, LOW, 11.0, 24, () => { b.box(-0.35, 0, -0.3, 0.35, 0.55, 0.25, 'wood', { c: C.woodD, j: 0.01 }); b.face('S', -0.35, 0, 0.26).rect(0.05, 0.08, 0.5, 0.47, C.black); });
  garages(b, LOW);
  // Transformer hut.
  b.box(-20.4, LOW, 14.2, -17.0, LOW + 3.1, 17.6, 'concrete', { c: [0.64, 0.62, 0.56] }); b.box(-20.6, LOW + 3.1, 14.0, -16.8, LOW + 3.28, 17.8, 'concrete', { c: C.ash, under: true, top: TAR }); { const F = b.face('E', -17.0, LOW, 17.6), Nf = b.face('N', -17.0, LOW, 14.2); F.rect(0.9, 0.1, 2.5, 2.3, C.slate); for (const u of [0.97, 1.74]) { F.rect(u, 0.18, u + 0.7, 2.22, [0.46, 0.50, 0.48], { l: 2 }); for (let i = 0; i < 6; i++) F.rect(u + 0.1, 0.35 + i * 0.1, u + 0.6, 0.4 + i * 0.1, C.black, { l: 3 }); } F.poly([[1.3, 1.3], [2.1, 1.3], [1.7, 2.0]], C.straw, { l: 4 }).line([[1.74, 1.86], [1.63, 1.63], [1.77, 1.63], [1.66, 1.4]], 0.028, C.black, { l: 5 }); Nf.text('NIE DOTYKAĆ', 0.35, 1.7, 0.22, C.wine, { w: 0.034 }); for (let i = 0; i < 5; i++) Nf.rect(2.2, 0.5 + i * 0.12, 3.1, 0.56 + i * 0.12, C.black, { l: 2 }); WEAR.damp(b, Nf, 1.2, 0, 1.8, 0.9, [0.64, 0.62, 0.56]); WEAR.damp(b, F, 0.4, 0, 0.7, 1.1, [0.64, 0.62, 0.56]); WEAR.streak(b, F, 2.9, 3.1, 1.6, 0.4, [0.64, 0.62, 0.56]); WEAR.peel(b, Nf, 2.7, 2.4, 0.5, 0.28, C.ash); b.scar(b.face('S', -20.4, LOW, 17.6), 1.6, 1.5, 0.6, 0.4); }

  // ---- the road: cars nobody has moved, a wreck on bricks
  b.y = 0; b.model('bench', -5.4, -1.95, 180, { core: 'bench', w: 1.7 }); b.model('bench', 10.7, -1.95, 180, { core: 'bench', w: 1.7 }); b.put('bin', -4.2, -2.1, 0, { c: C.slate }); b.put('bin', 11.9, -2.1, 0, { c: C.slate });
  b.y = 0; b.put('car', -12.6, 2.0, 90, { c: [0.60, 0.58, 0.50] }); b.put('car', 4.6, 3.9, 270, { c: [0.45, 0.52, 0.52] }); b.put('car', 18.2, -9.0, 8, { c: RUST }); { const F = b.face('U', 0, 0, 0); for (const [x, z, u, v] of [[-3.2, 2.6, 0.7, 0.45], [9.8, 1.6, 0.6, 0.4], [-18.6, 3.4, 0.8, 0.5]]) F.poly(b._blot(x, -z, u, v, 11), TAR, { l: 1 }); for (const x of [-15, -10.2, 2.0, 7.2]) F.line([[x, -0.9], [x, -3.0]], 0.08, [0.72, 0.72, 0.70], { l: 1 }); }
  b.box(-6.6, 0, 3.0, -5.4, 1.05, 4.0, 'concrete', { c: [0.64, 0.64, 0.61], j: 0.006, top: MUD }); b.box(11.0, 0, 2.6, 12.2, 1.05, 3.6, 'concrete', { c: [0.64, 0.64, 0.61], j: 0.006, top: MUD }); for (const [x, z] of [[-6, 3.5], [11.6, 3.1]]) for (let i = 0; i < 7; i++) b.tuft(x + r.range(-0.45, 0.45), 1.05, z + r.range(-0.35, 0.35), r.range(0.12, 0.35), LEAF[i & 3]);
  streetLamp(b, 2.2, 5.0, 180, true); streetLamp(b, -14.8, 5.0, 180, false); streetLamp(b, 19.4, 5.0, 180, false); b.y = 0; b.lamp(2.2, 5.4, 3.7, 'none', { r: 8, i: 0.7, color: DULL, flicker: 0.8 });
  // ---- west: district heating pipes on concrete feet, up and over in a loop
  { const tin = [0.66, 0.66, 0.64]; for (const [x, q] of [[-21.35, 0], [-20.75, 0.02]]) { b.pipe([[x, 0.62 + q, -19.6], [x, 0.62 + q, -2.4], [x, 2.5 + q, -2.4], [x, 2.5 + q, 0.6], [x, 0.62 + q, 0.6], [x, 0.62 + q, 5.2]], 0.24, q ? tin : dim(tin, 0.92)); } b.col(-21.6, 0.38, -19.7, -20.5, 0.88, -2.15, 'metal'); b.col(-21.6, 0.38, 0.35, -20.5, 0.88, 5.3, 'metal'); b.col(-21.6, 0.38, -2.65, -20.5, 2.74, -2.15, 'metal'); b.col(-21.6, 0.38, 0.35, -20.5, 2.74, 0.85, 'metal'); b.col(-21.6, 2.26, -2.4, -20.5, 2.74, 0.6, 'metal'); for (const z of [-18, -14.4, -10.8, -7.2, -3.6, 2.4, 4.8]) b.box(-21.65, 0, z - 0.15, -20.45, 0.4, z + 0.15, 'concrete', { c: C.ash }); for (const [z, u] of [[-16.2, 0.4], [-9.0, 0.5], [3.6, 0.3]]) b.tube(-20.75, 0.64, z - u, -20.75, 0.64, z + u, 0.252, [0.54, 0.46, 0.30], { n: 10, caps: false }); }
  // ---- behind the house: drying posts, a dead garden, rings of concrete
  for (const x of [-8.4, -3.6]) { b.box(x - 0.045, 0, -17.45, x + 0.045, 2.1, -17.35, 'metal', { c: RUST }); b.vis(x - 0.04, 2.02, -17.9, x + 0.04, 2.1, -16.9, RUST, { under: true }); } b.washing(-8.4, -17.8, -3.6, -17.8, 2.05, [['sheet', 0.3, 1.5, 1.4, C.ash, C.paper], ['shirt', 2.2, 0.55, 0.6, C.slate], ['sheet', 3.0, 1.4, 1.35, [0.60, 0.62, 0.64]]]); b.washing(-8.4, -17.0, -3.6, -17.0, 2.05, [['trousers', 0.8, 0.42, 0.9, C.navy], ['sock', 1.5, 0.12, 0.3, C.ash], ['shirt', 3.4, 0.55, 0.6, C.wine]]);
  const ring = (x, z, n) => { b.cyl(x, z, 0, n * 0.52, 0.62, ['concrete', [0.66, 0.65, 0.62]], { n: 16, caps: false }); const F = b.face('U', x, n * 0.52, z); F.ell(0, 0, 0.61, 0.61, [0.66, 0.65, 0.62], { l: 1, n: 16 }).ell(0, 0, 0.5, 0.5, C.black, { l: 2, n: 14 }); if (n > 1) b.tube(x, 0.5, z, x, 0.53, z, 0.626, dim(C.ash, 0.7), { n: 16, caps: false }); }; ring(4.6, -17.4, 2); ring(6.0, -17.9, 2); ring(5.5, -16.6, 1); ring(19.6, -14.6, 2); ring(-19.0, -12.0, 2);
  for (let i = 0; i < 3; i++) b.box(9.6 + i * 0.12, i * 0.34, -18.9, 13.0 - i * 0.2, (i + 1) * 0.34, -17.4 - i * 0.1, 'concrete', { c: dim([0.66, 0.65, 0.62], 1 - i * 0.03), j: 0.012 }); b.put('crate', 0.6, -16.4, 0, { w: 1.1, h: 1.05, d: 1.0 }); b.model('sofaOld', -10.0, -13.55, 180, { core: 'sofa', w: 1.6, c: C.wine }); WEAR.litter(b, 9.2, -13.8, 4, 0); WEAR.litter(b, -4.6, -13.7, 2, 0); b.put('barrel', 17.6, -4.2, 0, { c: RUST }); b.put('barrel', 18.3, -3.9, 0, { c: C.slate }); b.put('pallet', 20.6, -7.2, 90, { w: 1.3, d: 1.0, h: 1.1, kind: 'bricks' }); b.put('crate', -18.6, -16.6, 0, { w: 1.1, h: 1.05, d: 1.1 });
  { const F = b.face('U', 0, 0, 0); for (const z of [-19.2, -18.4, -17.6]) F.rect(-15.8, -z - 0.24, -11.4, -z + 0.24, MUD, { l: 1 }); for (let i = 0; i < 24; i++) b.beam(-15.6 + (i % 8) * 0.56, 0, -19.2 + (i >> 3) * 0.8, -15.5 + (i % 8) * 0.56 + r.range(-0.1, 0.1), r.range(0.25, 0.7), -19.2 + (i >> 3) * 0.8, 0.014, 0.014, LEAF[i & 3], { caps: false }); }
  // ---- bare trees, leaves, puddles
  for (const [x, z, h, y, nest] of [[-11.8, -16.2, 6.2, 0, 1], [1.8, -18.2, 6.8, 0, 0], [15.6, -17.2, 6.0, 0, 0], [20.4, -1.2, 5.4, 0, 0], [-16.6, 8.6, 6.4, LOW, 0], [2.6, 12.4, 6.6, LOW, 1], [13.8, 12.2, 5.6, LOW, 0], [-6.6, 17.6, 6.0, LOW, 0]]) { b.y = 0; WEAR.bareTree(b, x, z, { h, y, r: 0.15 + h * 0.006, nest: !!nest }); WEAR.leaves(b, x - 2.2, z - 1.6, x + 2.2, Math.min(z + 1.8, y ? 18.8 : z < 0 && z > -13 ? -0.1 : z + 1.8), 34, y); }
  for (const [x, z, s, y] of [[-15.2, -2.2, 0.8, 0], [-3.4, -2.2, 0.7, 0], [2.8, -2.3, 0.8, 0], [14.6, -2.2, 0.7, 0], [-21.2, 9.0, 1.0, LOW], [21.0, 8.4, 1.1, LOW], [9.0, -14.6, 0.9, 0], [-20.0, -18.8, 1.0, 0], [21.0, -18.6, 1.0, 0]]) WEAR.scrub(b, x, z, s, y);
  for (const [x, z, u, v] of [[-8.6, 2.2, 1.3, 0.6], [-0.6, 4.0, 0.9, 0.4], [8.0, 2.1, 1.1, 0.5], [14.6, 3.9, 1.5, 0.7], [-18.6, 1.4, 1.0, 0.5], [-18.6, -9.6, 0.9, 0.6]]) WEAR.puddle(b, x, z, u, v, 0, asphalt); for (const [x, z, u, v] of [[-7.0, 10.6, 0.8, 0.5], [3.0, 16.4, 0.4, 0.3], [13.2, 14.2, 1.0, 0.45], [-12.2, 12.2, 0.7, 0.5], [18.8, 11.0, 1.1, 0.6]]) WEAR.puddle(b, x, z, u, v, LOW, lawn); WEAR.leaves(b, -21, 0.8, 21, 5.2, 60, 0); WEAR.leaves(b, -16, -2.9, 16, -1.5, 40, 0);
  { const F = b.face('U', 0, 0, 0); F.ell(-1.4, -1.6, 0.36, 0.36, C.iron, { l: 2, n: 14 }).ell(-1.4, -1.6, 0.3, 0.3, C.slate, { l: 3, n: 14 }); F.rect(6.0, -5.2, 6.7, -4.8, C.black, { l: 2 }); for (let i = 0; i < 5; i++) F.rect(6.05 + i * 0.13, -5.17, 6.11 + i * 0.13, -4.83, C.iron, { l: 3 }); }
  for (const [x, z, d, y] of [[-2.2, 1.8, 40, 0], [-1.7, 2.3, 200, 0], [-3.0, 1.5, 300, 0], [6.0, -0.4, 100, 0]]) b.at(x, y, z, d, () => b.put('pigeon', 0, 0, 0, { deco: true, c: C.slate })); b.put('cat', -13.9, -14.0, 140, { y: 0 });

  // ---- edges of the estate
  const NF = prefab(b, true, -20.06, -22, 22, 1), WF = prefab(b, false, -22.06, -20, 5.6, 1), EF = prefab(b, false, 22.06, -20, 5.6, -1); prefab(b, false, -22.06, 5.6, 19.2, 1, LOW, 2.95); prefab(b, false, 22.06, 5.6, 19.2, -1, LOW, 2.95);
  NF.text('CHCĘ STĄD WYJECHAĆ', -4.0, 0.9, 0.42, C.navy, { w: 0.06, l: 4 }); WF.text('BASIA', 12.6, 0.82, 0.5, C.wine, { w: 0.07, l: 4 }); EF.text('JUTRO', 0.4, 0.86, 0.46, C.lead, { w: 0.06, l: 4 });
  // The neighbours to the south: another block, close enough to look into its windows.
  const nc = [0.70, 0.67, 0.58], id = b.wallX(19.35, -22.2, 22.2, { y0: LOW, y1: 13.2, t: 0.3, s: ['concrete', nc], neg: { c: nc, bands: [{ to: 1.3, c: BASE }] }, ends: '' }), F = b.face('N', 0, LOW, 19.2, id);
  joints(b, F, [-19.8, -16.5, -13.2, -9.9, -6.6, -3.3, 0, 3.3, 6.6, 9.9, 13.2, 16.5, 19.8], [1.3, 4.1, 6.9, 9.7, 12.5], -22.2, 22.2, 1.3, 14); for (let k = 0; k < 4; k++) for (let i = 0; i < 13; i++) { const w = i % 3 ? 1.6 : 1.2; pane(b, F, -19.8 + i * 3.3 - w / 2, 2.2 + k * 2.8, w, 1.3, nc); } for (const u of [-18, -11.6, -4.8, 1.7, 8.4, 14.9]) WEAR.streak(b, F, u, 13.6, r.range(2, 5), 0.6, nc, 0.84); for (const u of [18.4, 12.0, 4.6, -1.8]) WEAR.damp(b, F, u, 0, r.range(1.6, 2.8), r.range(0.6, 1.0), BASE);
  b.box(-22.4, 13.2, 19.0, 22.4, 13.6, 19.6, 'concrete', { c: C.ash, under: true }); F.text('OGŁOSZEŃ NIE WIESZAĆ', 5.0, 0.6, 0.24, C.lead, { w: 0.034 }); DRAW.poster(b, F, 13.6, 0.25, 0.75, 1.0, ['SKUP', 'ZŁOMU'], C.slate); DRAW.poster(b, F, 14.5, 0.2, 0.75, 1.0, ['WĘGIEL'], C.earth); WEAR.peel(b, F, 15.6, 0.7, 0.3, 0.34, C.ash);
  // Horizon.
  b.far(() => { for (const [x, z, w, h, a, c] of [[-38, -58, 40, 22, 4, PANEL], [20, -66, 27, 31, -3, nc], [58, -50, 30, 17, -30, PANEL], [-66, -26, 34, 20, 84, nc], [-62, 22, 20, 31, 100, PANEL], [68, -10, 36, 23, -92, PANEL], [62, 34, 20, 17, -120, nc]]) farBlock(b, x, z, w, h, a, c); b.tube(-14, -2, -62, -14, 38, -62, 1.7, [0.72, 0.66, 0.62], { n: 10, r1: 1.1 }); for (const k of [30, 34]) b.tube(-14, k, -62, -14, k + 1.6, -62, 1.42, [0.66, 0.50, 0.46], { n: 10, r1: 1.34, caps: false }); for (let i = 0; i < 6; i++) b.ball(-13 + i * i * 0.6, 39.5 + i * 1.5, -62, 1.3 + i * 0.6, [0.80, 0.80, 0.80], { n: 8, m: 5, bump: 0.3, sy: 0.7 }); });
}

/** Row of five garages with their backs to the neighbours; three stand open and are joined inside. A pile of road slabs leads to the roof. */
function garages(b, Y) {
  const c = [0.66, 0.64, 0.58], z0 = 15.3, z1 = 19.2, x0 = 6.4, w = 3.08, h = 2.3, t = { y0: Y, y1: Y + h, t: 0.16, s: ['concrete', c], bands: [{ to: 0.4, c: C.ash }] }, X = (i) => x0 + i * w;
  b.y = Y; b.wallX(z0, x0, X(5), { ...t, open: [1, 2, 3].map((i) => ['hole', X(i) + 0.4, 2.3, 0, i === 2 ? 1.4 : 2.1]) });
  for (let i = 0; i <= 5; i++) b.wallZ(X(i), z0 + 0.08, z1, { ...t, open: i === 2 ? [['hole', 17.4, 1.25, 0, 2.1]] : i === 3 ? [['hole', 16.0, 1.25, 0, 2.1]] : [] });
  b.floor(x0, z0, X(5), z1, 'concrete', { y: Y + 0.012, t: 0.1, c: [0.56, 0.55, 0.53], ceil: false, dens: 0.8 }); b.box(x0 - 0.15, Y + h, z0 - 0.35, X(5) + 0.15, Y + h + 0.16, z1, 'concrete', { c: C.ash, top: TAR, under: true });
  const F = b.face('N', 0, Y, z0 - 0.08), R = b.face('U', 0, Y + h + 0.16, 0), rgb = [[0.45, 0.50, 0.50], [0.54, 0.44, 0.38], [0.50, 0.52, 0.44], [0.48, 0.50, 0.54], [0.56, 0.48, 0.36]];
  for (let i = 0; i < 5; i++) {
    const a = X(i) + 0.4; F.text(String(i + 14), -(a + 1.15), 2.12, 0.13, C.lead, { mid: true });
    if (i === 0 || i === 4) { F.rect(-a - 2.3, 0.02, -a, 2.08, rgb[i], { l: 1 }).line([[-a - 1.15, 0.02], [-a - 1.15, 2.08]], 0.03, C.black).rect(-a - 1.36, 0.9, -a - 1.22, 1.06, C.iron, { l: 2 }); for (const k of [0.6, 1.2, 1.8]) F.line([[-a - 2.26, k], [-a - 0.04, k]], 0.014, dim(rgb[i], 0.6)); WEAR.damp(b, F, -a - 1.6, 0.02, 1.0, 0.7, rgb[i]); } else if (i === 2) { b.vis(a, Y + 1.4, z0 - 0.07, a + 2.3, Y + 2.1, z0 - 0.1, rgb[i], { under: true }); for (let k = 0; k < 3; k++) F.line([[-a - 2.3, 1.58 + k * 0.2], [-a, 1.58 + k * 0.2]], 0.014, dim(rgb[i], 0.6), { l: 6 }); } else for (const [hx, s] of [[a, -1], [a + 2.3, 1]]) b.box(hx, Y + 0.03, z0 - 1.05, hx + s * 0.05, Y + 2.05, z0, 'metal', { c: rgb[i] });
    WEAR.streak(b, F, -X(i) - 0.15, h, 1.2, 0.2, c); R.line([[X(i), -z0 + 0.2], [X(i), -z1 + 0.1]], 0.03, C.lead, { l: 1 });
  }
  F.text('WYJAZD', -X(1) - 2.9, 2.12, 0.1, C.wine); WEAR.puddle(b, X(3) + 1.2, 17.8, 0.7, 0.4, Y + h + 0.16, TAR); WEAR.leaves(b, x0 + 0.3, z0, X(5) - 0.3, z1 - 0.3, 30, Y + h + 0.16);
  b.put('workbench', X(1) + 1.5, z1 - 0.45, 180, { w: 1.8 }); b.put('tyres', X(1) + 0.5, 16.2, 0, { n: 4 }); b.put('shelf', X(2) + 1.6, z1 - 0.32, 180, { w: 1.6, h: 1.8, kind: 'boxes' }); b.put('crate', X(2) + 0.65, 16.3, 0, { w: 0.8, h: 0.9, d: 0.8 }); b.put('barrel', X(3) + 2.6, 18.6, 0, { c: RUST }); b.put('barrel', X(3) + 1.9, 18.75, 0, { c: C.slate }); b.put('sacks', X(3) + 0.8, 18.7, 180, { n: 2, c: C.ash }); b.at(X(3) + 2.7, Y, 16.8, 5, () => b.put('bicycle', 0, 0, 0, { deco: true, c: C.slate }));
  { const G = b.face('U', 0, Y + 0.012, 0); G.poly(b._blot(X(1) + 1.6, -17.2, 0.6, 0.45, 11), TAR, { l: 1.4 }).poly(b._blot(X(3) + 1.5, -17.0, 0.5, 0.35, 11), TAR, { l: 1.4 }); }
  b.lamp(X(1) + 1.54, 1.95, 17.4, 'bulb', { top: h, r: 4.5, i: 0.6, color: DULL }); b.lamp(X(3) + 1.54, 1.95, 17.4, 'bulb', { top: h, r: 4.5, i: 0.55, color: DULL }); b.indoor(x0, Y, z0, X(5), Y + h, z1);
  // Road slabs, one step after another up to the roof.
  for (let i = 0; i < 6; i++) { const a = 2.75 + i * 0.6, q = Y + (i + 1) * 0.41; if (i < 5) b.box(a, Y + i * 0.41, 17.0 + (i & 1) * 0.06, x0 - 0.16, q, 18.7 - (i % 3) * 0.05, 'concrete', { c: dim([0.66, 0.65, 0.62], 0.94 + (i % 3) * 0.04), j: 0.01, under: true }); }
  // On the roof: something to hide behind.
  b.put('crate', X(1) + 0.6, 18.3, 0, { y: h + 0.16, w: 1.1, h: 0.95, d: 0.9 }); b.box(X(4) - 0.6, Y + h + 0.16, 16.4, X(4) + 0.5, Y + h + 1.15, 17.2, 'concrete', { c: C.ash }); b.tube(X(2) + 1, Y + h, 16.4, X(2) + 1, Y + h + 0.8, 16.4, 0.08, C.iron, { n: 7 });
  b.y = 0;
}

export function blokowisko(b) {
  const D = b.data;
  D.bounds = { min: [-22.4, -1.7, -20.4], max: [22.4, 16.4, 19.6] };
  // Low cloud: hardly any sun, a dull sky everywhere. The street lamp by the steps is dying.
  b.env({ sun: { dir: [-0.42, 0.76, 0.5], strength: 0.9 }, ambient: 0.7 });
  yard(b);
  block(b);

  b.duel([[-10.6, -0.8, 14.4, -6, 12], [-17.1, 0, -14.6, -18.6, -8], [19.4, 0, -5.7, 19, 0], [11.4, 4.2, -5.7, 11, -9]]);
  b.duel([[-18.1, -0.8, 11.4, -12, 10], [-6.7, 0, -14.6, -2, -16.5], [3.3, 4.2, -11.6, 5, -9], [19.9, -0.8, 7.8, 15, 9]]);
  b.duel([[-17.1, -0.8, 12.9, -12, 11], [11.4, -1.2, -5.2, 14.5, -6], [16.4, 0, -17.1, 10, -16], [-6.2, 4.2, -7.7, -3, -7.9]]);
  b.duel([[-6.2, 4.2, -7.7, -3, -7.9], [14.4, 1.4, -7.7, 14.2, -4], [-6.2, -0.8, 7.3, -10, 10], [-5.7, 0, -18.6, 0, -17]]);
  b.spawns('a', [[-19.4, 0, -14.0, -16, -15], [-18.6, 0, -2.0, -14, -1], [-19.6, -0.8, 12.4, -16, 11], [-14.0, 0, -18.0, -10, -17], [-16.4, -0.8, 18.4, -12, 17.4], [-19.4, 0, -18.0, -16, -17]]);
  b.spawns('b', [[19.6, 0, -17.0, 16, -16], [19.4, 0, -2.6, 16, -1], [20.4, -0.8, 13.6, 17, 12], [16.6, 0, -11.4, 17, -15], [11.3, -0.788, 17.2, 11, 14], [17.4, 0, 2.6, 13, 2]]);
  b.spawns('ffa', [[-19.4, 0, -14.0, -16, -15], [19.6, 0, -17.0, 16, -16], [-19.6, -0.8, 12.4, -16, 11], [20.4, -0.8, 13.6, 17, 12], [-13.4, 1.4, -6.6, -14, -4], [13.4, 4.2, -8.0, 11, -8], [-1.6, 4.2, -8.3, -2, -5], [2.4, 1.4, -6.6, 1.6, -4], [-11.2, -1.2, -6.4, -12, -8.8], [14.4, -1.2, -5.6, 11, -5.4], [2.0, 0, -16.2, 6, -16], [-6.0, -0.8, 16.0, -3, 13], [8.2, -0.8, 12.8, 4, 13], [-1.0, 0, 0.4, 4, 0]]);
  b.pois([[-8, 0, -4.2], [8, 0, -4.2], [-8, 1.4, -7.8], [8, 1.4, -7.8], [-8, 4.2, -7.8], [8, 4.2, -7.8], [-12.6, 1.4, -11.6], [13.0, 1.4, -11.8], [0, 1.4, -11.0], [-1.6, 4.2, -13.6], [-12.4, 4.2, -10.0], [12.0, 4.2, -11.8], [-10.4, -1.2, -9.0], [-3.6, -1.2, -5.2], [4.6, -1.2, -9.0], [12.4, -1.2, -9.0], [0, 0, 2.6], [-9.6, 0, 1.0], [14.6, 0, 1.6], [0, -0.8, 8.0], [-11.0, -0.8, 11.4], [7.0, -0.8, 8.8], [11.0, -0.8, 17.0], [12.6, 1.66, 16.4], [-1.0, 0, -15.6], [19.0, 0, -12.6], [-19.0, 0, -8.6]]);
}
