// MapBuilder: the pen that draws GRAFIT's levels. One call makes the picture and the collider together.
//
// Picture: quads with position, normal, colour and an outline id (aId), merged into square chunks. The renderer
// inks a line wherever two neighbouring pixels have different ids, so boards, bricks and tiles are simply flat
// patches with their own id: rich drawing, almost no triangles. Marks that should read as pencil strokes
// (writing, cracks) reuse the id of the surface they lie on and only bring their colour.
//
// Colliders: axis-aligned boxes in World. Three flavours besides the plain solid:
//   hull()          stops bodies only (furniture you cannot stand inside, railings)
//   { walk: false } stops bullets and sight only (the real parts inside a hull)
//   cloth           stops sight only
// Nothing drawn is a ghost: vis, beam, tube and prism add colliders for bullets by themselves (_auto), so a prop only has
// to say where bodies stop. Left alone are thin sheets, wires and whatever is smaller than a hand.
//
// Frames: at(x, y, z, degrees, fn) runs fn in a local frame. Props are written once, front towards +z.
// Walls and floors need quarter turns; props may stand at any angle.
//
// Units are metres. b.y is the floor of the current storey and b.h its wall height.
//
// Sculpted props:  b.model(id, x, z, deg, { core, y, k, dim }) draws a mesh from props3d.js. Its front looks towards
//   -z at 0 degrees (put() props look towards +z). core: 'propName' names the
//   ordinary prop's place: that prop is the picture when the mesh is missing. The colliders come from PROPS[id] in
//   props3d.js in any case, so they are the same on every machine.
// Wear and small things on walls, F = b.face(...), (u, v) in face units, give the face the id of its wall:
//   DRAW.damp(b, F, u, v, ru, rv)       tide-marked wet patch         DRAW.runs(b, F, u, v, w, len)   rust or water runs below v
//   DRAW.peel(b, F, u, v, w, h)         paint coming off in flakes    DRAW.mould(b, F, u, v, r)       specks, best in corners
//   DRAW.cracks(b, F, u, v, len)        crack with branches           DRAW.cable(b, F, [[u, v], ...]) clipped cable, loose end
//   DRAW.fitting(b, F, u, v, kind)      fuse | switch | socket | alarm | gas | bell | vent
//   DRAW.notice(b, F, u, v, w, h, kind) memo | plan | eyes | body | calendar | torn      DRAW.clock(b, F, u, v, r)
//   DRAW.scrawl(b, F, text, u, v, h, c) sprayed letters with runs     (already there: scar, bricks, meters, board, poster)
// On the ground (no colliders, a few triangles each):
//   b.litter(x0, z0, x1, z1, n, kind)   paper | leaves | plaster | glass | tiles     b.puddle(x, z, rx, rz)
//   b.rubble(x, z, r)  low heap         b.tufts(x0, z0, x1, z1, n)  grass            b.wires(x, z, len, n)  from the ceiling
//   b.planks(F, u, v, w, h, o)  boards nailed over an opening, with gaps; F = the side they are nailed to

import * as THREE from 'three';
import { Rng, TAU, clamp } from '../core/math.js';
import { PROPS as SCULPTED, propMesh } from './props3d.js';

/** Coloured pencils, display space 0..1. */
export const C = {
  paper: [0.97, 0.96, 0.93], white: [0.93, 0.93, 0.92], cream: [0.95, 0.89, 0.74], straw: [0.94, 0.84, 0.58], ochre: [0.89, 0.74, 0.47],
  orange: [0.92, 0.65, 0.38], pink: [0.92, 0.76, 0.71], rose: [0.84, 0.56, 0.54], red: [0.80, 0.38, 0.33], wine: [0.58, 0.30, 0.32],
  mint: [0.77, 0.87, 0.77], sage: [0.64, 0.75, 0.60], green: [0.48, 0.64, 0.44], moss: [0.42, 0.51, 0.36], teal: [0.46, 0.65, 0.65],
  sky: [0.76, 0.86, 0.92], blue: [0.50, 0.65, 0.81], navy: [0.35, 0.43, 0.59], violet: [0.66, 0.60, 0.78],
  brick: [0.84, 0.57, 0.45], brickD: [0.74, 0.46, 0.37], tile: [0.83, 0.50, 0.38],
  wood: [0.83, 0.67, 0.47], woodL: [0.91, 0.79, 0.60], woodD: [0.62, 0.45, 0.31], bark: [0.52, 0.41, 0.31],
  grey: [0.83, 0.83, 0.82], ash: [0.70, 0.70, 0.70], slate: [0.53, 0.55, 0.59], iron: [0.40, 0.42, 0.46], black: [0.24, 0.24, 0.27],
  lead: [0.36, 0.36, 0.40], sand: [0.92, 0.85, 0.69], earth: [0.68, 0.56, 0.43], glass: [0.70, 0.83, 0.90], light: [1.0, 0.95, 0.72],
};

/** Styles: [collision material, colour]. Wherever a style is expected, a colour name or [material, colour] works too. */
const STYLES = {
  plaster: ['plaster', C.cream], brick: ['brick', C.brick], concrete: ['concrete', C.grey], wood: ['wood', C.wood], metal: ['metal', C.iron],
  dirt: ['dirt', C.earth], carpet: ['carpet', C.wine], tile: ['tile', C.white], glass: ['glass', C.glass],
};

const LIFT = 0.0045;                 // distance between drawn layers on a surface
const QUARTER = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] };

const hash2 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const dim = (c, k) => [clamp(c[0] * k, 0, 1), clamp(c[1] * k, 0, 1), clamp(c[2] * k, 0, 1)];

/** Rectangle minus holes, as rectangles. Everything is [x0, z0, x1, z1]. */
export function cutRects(r, holes) {
  let out = [r];
  for (const h of holes || []) {
    const next = [];
    for (const q of out) {
      const a = Math.max(q[0], h[0]), b = Math.max(q[1], h[1]), c = Math.min(q[2], h[2]), d = Math.min(q[3], h[3]);
      if (a >= c - 1e-6 || b >= d - 1e-6) { next.push(q); continue; }
      if (b > q[1] + 1e-6) next.push([q[0], q[1], q[2], b]);
      if (d < q[3] - 1e-6) next.push([q[0], d, q[2], q[3]]);
      if (a > q[0] + 1e-6) next.push([q[0], b, a, d]);
      if (c < q[2] - 1e-6) next.push([c, b, q[2], d]);
    }
    out = next;
  }
  return out;
}

// ----------------------------------------------------------------------------------------- lettering

// Block letters as pencil strokes on a 4 x 6 grid; '|' lifts the pencil.
const ACUTE = '|1.8 7 2.9 8.1', OGON = '|3.5 0 3 -1 4.1 -1.4';
const G = {
  A: '0 0 2 6 4 0|.8 2.2 3.2 2.2', B: '0 0 0 6 3 6 3.8 5 3 3.3 0 3.3|3 3.3 4 1.8 3 0 0 0', C: '4 5 3 6 1 6 0 4.4 0 1.6 1 0 3 0 4 1',
  D: '0 0 0 6 2.4 6 4 4.2 4 1.8 2.4 0 0 0', E: '4 6 0 6 0 0 4 0|0 3 3 3', F: '4 6 0 6 0 0|0 3 3 3', G: '4 5 3 6 1 6 0 4.4 0 1.6 1 0 3 0 4 1.2 4 2.8 2.4 2.8',
  H: '0 0 0 6|4 0 4 6|0 3 4 3', I: '2 0 2 6', J: '3.4 6 3.4 1.3 2.4 0 1 0 .2 1.2', K: '0 0 0 6|3.8 6 0 2.6|1.3 3.7 4 0', L: '0 6 0 0 3.8 0',
  M: '0 0 0 6 2 2.8 4 6 4 0', N: '0 0 0 6 4 0 4 6', O: '1 0 0 1.6 0 4.4 1 6 3 6 4 4.4 4 1.6 3 0 1 0', P: '0 0 0 6 3 6 4 4.8 3 3 0 3',
  Q: '1 0 0 1.6 0 4.4 1 6 3 6 4 4.4 4 1.6 3 0 1 0|2.6 1.4 4.2 -.5', R: '0 0 0 6 3 6 4 4.8 3 3 0 3|2 3 4 0', S: '3.9 5 3 6 1 6 .1 4.8 1 3.4 3 2.7 4 1.3 3 0 1 0 0 1',
  T: '0 6 4 6|2 6 2 0', U: '0 6 0 1.4 1 0 3 0 4 1.4 4 6', V: '0 6 2 0 4 6', W: '0 6 .9 0 2 4 3.1 0 4 6', X: '0 0 4 6|0 6 4 0', Y: '0 6 2 3 4 6|2 3 2 0',
  Z: '0 6 4 6 0 0 4 0', 0: '1 0 0 1.6 0 4.4 1 6 3 6 4 4.4 4 1.6 3 0 1 0', 1: '.8 4.6 2.3 6 2.3 0', 2: '0 4.8 1 6 3 6 4 4.6 0 0 4 0', 3: '.2 5.2 1.4 6 3.4 5.6 3.4 3.8 1.6 3.1 3.8 2.4 3.6 .6 1.6 0 0 .9',
  4: '3 0 3 6 0 1.8 4 1.8', 5: '3.8 6 .4 6 .2 3.4 2.4 3.7 4 2.2 3.2 .3 1.4 0 0 .8', 6: '3.6 5.6 1.8 6 .2 3.4 .2 1.2 1.4 0 3.2 .2 3.9 1.8 3 3.3 .4 2.6', 7: '0 6 4 6 1.4 0',
  8: '1.2 3.2 .3 4.6 1.2 6 2.8 6 3.7 4.6 2.8 3.2 1.2 3.2 0 1.6 1 0 3 0 4 1.6 2.8 3.2', 9: '3.6 3.4 1 2.7 .1 4.2 .8 5.8 2.6 6 3.8 4.8 3.8 2.6 2.2 0',
  '-': '.8 3 3.2 3', '.': '1.8 0 2.2 .4', '!': '2 6 2 2|2 .5 2 0', '?': '.4 4.8 1.4 6 3 5.8 3.4 4.4 2 3 2 2|2 .5 2 0', ':': '2 1 2 1.5|2 4 2 4.5', '/': '0 0 4 6', '+': '2 1 2 5|0 3 4 3', ' ': '',
};
G['Ą'] = G.A + OGON; G['Ć'] = G.C + ACUTE; G['Ę'] = G.E + OGON; G['Ł'] = G.L + '|-.8 2.2 1.8 3.9'; G['Ń'] = G.N + ACUTE; G['Ó'] = G.O + ACUTE;
G['Ś'] = G.S + ACUTE; G['Ź'] = G.Z + ACUTE; G['Ż'] = G.Z + '|1.8 7.2 2.2 7.6';
const GLYPHS = new Map(Object.keys(G).map((k) => [k, G[k].split('|').filter(Boolean).map((s) => {
  const n = s.split(' ').map(Number), pts = [];
  for (let i = 0; i < n.length; i += 2) pts.push([n[i], n[i + 1]]);
  return pts;
})]));

/** Strokes of a word as point lists, k = metres per grid unit; for lettering that does not run level. */
export function LETTERS(str, k) {
  const out = [];
  [...String(str).toUpperCase()].forEach((ch, i) => { for (const st of GLYPHS.get(ch) || []) out.push(st.map((p) => [(p[0] + i * 5.7) * k, p[1] * k])); });
  return out;
}

/**
 * A drawing board on a vertical or horizontal surface. u runs to the right as the viewer sees it, v upwards.
 * dir is where the surface faces: 'N' -z, 'S' +z, 'E' +x, 'W' -x, 'U' up, 'D' down.
 */
class Face {
  constructor(b, dir, x, y, z, id) {
    this.b = b; this.o = [x, y, z]; this.id = id || 0;
    const f = { S: [1, 0, 0, 0, 1, 0, 0, 0, 1], N: [-1, 0, 0, 0, 1, 0, 0, 0, -1], E: [0, 0, -1, 0, 1, 0, 1, 0, 0], W: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      U: [1, 0, 0, 0, 0, -1, 0, 1, 0], D: [1, 0, 0, 0, 0, 1, 0, -1, 0] }[dir];
    this.u = f.slice(0, 3); this.v = f.slice(3, 6); this.n = f.slice(6, 9);
  }
  at(u, v, l) {
    const { o, n } = this, d = l * LIFT;
    return [o[0] + this.u[0] * u + this.v[0] * v + n[0] * d, o[1] + this.u[1] * u + this.v[1] * v + n[1] * d, o[2] + this.u[2] * u + this.v[2] * v + n[2] * d];
  }
  _id(o) { return o.id === undefined ? this.b.nid() : o.id === 0 ? this.id || this.b.nid() : o.id; }
  /** Convex patch. id 0 = blend into the surface, otherwise it gets its own outline. */
  poly(pts, c, o = {}) {
    const l = o.l || 1;
    this.b._fan(pts.map((p) => this.at(p[0], p[1], l)), this.n, c, this._id(o));
    return this;
  }
  rect(u0, v0, u1, v1, c, o = {}) { return this.poly([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], c, o); }
  ell(u, v, ru, rv, c, o = {}) {
    const n = o.n || 12, pts = [];
    for (let i = 0; i < n; i++) pts.push([u + Math.cos((i / n) * TAU) * ru, v + Math.sin((i / n) * TAU) * rv]);
    return this.poly(pts, c, o);
  }
  /** Pencil line through points, w metres wide. */
  line(pts, w = 0.012, c = C.lead, o = {}) {
    const l = o.l || 2, id = o.id === undefined ? this.id || this.b.nid() : this._id(o), h = w / 2;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const d = Math.hypot(bx - ax, by - ay) || 1, ex = ((bx - ax) / d) * h, ey = ((by - ay) / d) * h;
      this.b._fan([this.at(ax - ex + ey, ay - ey - ex, l), this.at(bx + ex + ey, by + ey - ex, l), this.at(bx + ex - ey, by + ey + ex, l), this.at(ax - ex - ey, ay - ey + ex, l)], this.n, c, id);
    }
    return this;
  }
  loop(u, v, ru, rv, w, c, o = {}) {
    const n = o.n || 12, pts = [];
    for (let i = 0; i <= n; i++) pts.push([u + Math.cos((i / n) * TAU) * ru, v + Math.sin((i / n) * TAU) * rv]);
    return this.line(pts, w, c, o);
  }
  /** Hand lettering; h = cap height, (u, v) = left end of the baseline, or its middle with o.mid. */
  text(str, u, v, h, c = C.lead, o = {}) {
    const k = h / 6, s = String(str).toUpperCase(), adv = 5.7 * k, w = o.w || h * 0.13;
    if (o.mid) u -= (s.length * adv - 1.7 * k) / 2;
    const r = this.b.rng;
    for (let i = 0; i < s.length; i++) {
      const g = GLYPHS.get(s[i]);
      if (!g) continue;
      const lift = r.range(-0.25, 0.25) * k, tilt = r.range(-0.05, 0.05);
      for (const st of g) this.line(st.map((p) => [u + (p[0] + p[1] * tilt) * k, v + p[1] * k + lift]), w, c, { l: o.l || 2, id: o.id });
      u += adv;
    }
    return this;
  }
}

// ------------------------------------------------------------------------------------------- builder

export class MapBuilder {
  /** @param world World, @param materials namespace with sketchMaterial/inkMaterial, @param opts {seed, chunk} */
  constructor(world, materials, opts = {}) {
    this.world = world; this.materials = materials;
    this.rng = new Rng(opts.seed || 1);
    this.cell = opts.chunk || 12; this.fineCell = 17;         // metres; fineCell may be set before the first call of fine()
    this.chunks = new Map();
    this.panes = { pos: [], nor: [], col: [], idx: [] };
    this.shafts = [];                                        // sunlight falling in, see beam()
    this.open = []; this.sheets = []; this.flats = []; this.rims = [];                        // wall ends left out by the maps, and the painted sides of walls
    this.taken = new Map();                                  // patches of wall and floor that carry a drawing
    this.distant = this.tiny = this.mute = false;            // mute: colliders only, nothing is drawn
    this.y = 0; this.h = 3;
    this.T = { x: 0, y: 0, z: 0, c: 1, s: 0, local: false };
    this._n = 0;
    this.deco = false; this.inProp = 0;
    this.leafFor = null;                                     // (x, z, width, wall colour, thickness) -> leaf for doorways that name none, or null
    this.tris = 0;
    this.data = {
      bounds: { min: [0, 0, 0], max: [0, 0, 0] }, spawns: { a: [], b: [], ffa: [], duel: [] }, pois: [], indoor: [], lamps: [], wet: [], shards: [], doors: [], ladders: [],
      sun: { dir: [0.4, 0.8, 0.4], strength: 1 }, ambient: 0.6,
    };
  }

  /** Next outline id. Consecutive ids are far apart, so things drawn one after another always differ. */
  nid() { this._n++; return (this._n * 97) % 251 + 1; }
  /** Id with almost the same hatching direction: for the boards of one floor or the bricks of one wall. */
  kin(id, k) { return (id - 1 + [0, 34, 89, 144, 55, 123][k % 6]) % 251 + 1; }
  tint(c, amt = 0.04) { const k = 1 + this.rng.range(-amt, amt), w = this.rng.range(-amt, amt) * 0.5; return [clamp(c[0] * k + w, 0, 1), clamp(c[1] * k, 0, 1), clamp(c[2] * k - w, 0, 1)]; }
  _style(s) {
    if (Array.isArray(s)) return typeof s[0] === 'string' ? s : ['wood', s];
    if (STYLES[s]) return STYLES[s];
    if (C[s]) return ['wood', C[s]];
    throw new Error('MapBuilder: unknown style ' + s);
  }

  // ------------------------------------------------------------------------------------ local frames

  at(x, y, z, deg, fn) {
    const P = this.T, q = QUARTER[((deg % 360) + 360) % 360];
    const c = q ? q[0] : Math.cos((deg * Math.PI) / 180), s = q ? q[1] : Math.sin((deg * Math.PI) / 180);
    this.T = { x: P.x + x * P.c + z * P.s, y: P.y + y, z: P.z - x * P.s + z * P.c, c: c * P.c - s * P.s, s: s * P.c + c * P.s, local: true };
    fn(this);
    this.T = P;
    return this;
  }
  /** Places a prop standing on the current floor (or o.y above it). */
  put(name, x, z, deg = 0, o = {}) {
    const p = PROPS[name];
    if (!p) throw new Error('MapBuilder: unknown prop ' + name);
    this.inProp++;
    this.at(x, (this.T.local ? 0 : this.y) + (o.y || 0), z, deg, () => p(this, o));
    this.inProp--;
    return this;
  }
  /**
   * Sculpted prop, see the top of the file. o: { core, y, k scale, dim (darker < 1), plus whatever core takes }
   * The colliders always come from the static table PROPS[id], never from the mesh or its stand-in: a machine that could
   * not load the file has the same world as everybody else. Without the mesh the core prop is drawn, or plain boxes.
   */
  model(id, x, z, deg = 0, o = {}) {
    const m = propMesh(id), P = SCULPTED[id], k = o.k || 1;
    if (o.core) { const was = this.mute, d = this.deco; this.mute = was || !!m; this.deco = true; this.put(o.core, x, z, deg + 180, o); this.mute = was; this.deco = d; }
    this.at(x, (this.T.local ? 0 : this.y) + (o.y || 0), z, deg, () => {
      if (m) this._mesh(m, k, o.dim || 1); else if (!o.core && P) for (const s of P.solids) this._visBox(s[0] * k, s[1] * k, s[2] * k, s[3] * k, s[4] * k, s[5] * k, C.ash, this.nid(), {});
      if (!P) return;
      for (const s of P.solids) { const w = [s[3] - s[0], s[4] - s[1], s[5] - s[2]].sort((a, b) => b - a); this._solid(s[0] * k, s[1] * k, s[2] * k, s[3] * k, s[4] * k, s[5] * k, s[6] || 'metal', { walk: false, sight: w[1] >= 0.25 }); }
      for (const s of P.body) this.hull(s[0] * k, s[1] * k, s[2] * k, s[3] * k, s[4] * k, s[5] * k, 'metal');
    });
    return this;
  }
  /** Copies a mesh into the chunk it stands in: every triangle with its own flat normal, one outline id for all. */
  _mesh(m, k, tone) {
    if (this.mute) return;
    const T = this.T, P = m.position, X = m.index, K = m.color, id = this.nid(), c = this._chunk(T.x, T.z), W = new Float64Array(9);
    let n = c.pos.length / 3;
    for (let i = 0; i < X.length; i += 3) {
      for (let e = 0; e < 3; e++) {
        const q = X[i + e] * 3, x = P[q] * k, z = P[q + 2] * k;
        W[e * 3] = T.x + x * T.c + z * T.s; W[e * 3 + 1] = T.y + P[q + 1] * k; W[e * 3 + 2] = T.z - x * T.s + z * T.c;
      }
      const ax = W[3] - W[0], ay = W[4] - W[1], az = W[5] - W[2], bx = W[6] - W[0], by = W[7] - W[1], bz = W[8] - W[2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.hypot(nx, ny, nz);
      if (l < 1e-10) continue;
      for (let e = 0; e < 3; e++) {
        const q = X[i + e] * 3;
        c.pos.push(W[e * 3], W[e * 3 + 1], W[e * 3 + 2]); c.nor.push(nx / l, ny / l, nz / l); c.id.push(id);
        c.col.push(Math.min(1, (K[q] / 255) * tone), Math.min(1, (K[q + 1] / 255) * tone), Math.min(1, (K[q + 2] / 255) * tone));
      }
      c.idx.push(n, n + 1, n + 2); n += 3; this.tris++;
    }
  }
  face(dir, x, y, z, id) { return new Face(this, dir, x, y, z, id); }

  /**
   * Books a patch of a surface for a drawing. False (and nothing booked) when something is there already, so
   * brickwork, scars and setts never pile up into a black knot. force: book it whatever lies underneath.
   */
  claim(F, u0, v0, u1, v1, pad = 0.05, force = false) {
    const T = this.T;
    if (Math.abs(T.c * T.s) > 1e-9) return true;
    const a = F.at(u0, v0, 0), b = F.at(u1, v1, 0), W = (p) => [T.x + p[0] * T.c + p[2] * T.s, T.y + p[1], T.z - p[0] * T.s + p[2] * T.c], A = W(a), B = W(b);
    const n = [F.n[0] * T.c + F.n[2] * T.s, F.n[1], -F.n[0] * T.s + F.n[2] * T.c], k = Math.abs(n[0]) > 0.5 ? 0 : Math.abs(n[1]) > 0.5 ? 1 : 2, i = (k + 1) % 3, j = (k + 2) % 3;
    return this._claim(k, Math.sign(n[k]), A[k], Math.min(A[i], B[i]) - pad, Math.min(A[j], B[j]) - pad, Math.max(A[i], B[i]) + pad, Math.max(A[j], B[j]) + pad, force);
  }
  /** Is there something solid behind every part of this patch? Stains must not hang in a doorway. */
  backed(F, u0, v0, u1, v1) {
    if (this.deco) return true;
    const T = this.T, W = this.world, B = W.box;
    for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) {
      const u = u0 + (u1 - u0) * (0.06 + i * 0.22), v = v0 + (v1 - v0) * (0.06 + k * 0.44), p = [0, 1, 2].map((e) => F.o[e] + F.u[e] * u + F.v[e] * v - F.n[e] * 0.02);
      const x = T.x + p[0] * T.c + p[2] * T.s, y = T.y + p[1], z = T.z - p[0] * T.s + p[2] * T.c;
      let hit = false; for (let q = W.count - 1; q >= 0 && !hit; q--) { const o = q * 6; hit = (W.flags[q] & 2) !== 0 && x > B[o] - 0.01 && x < B[o + 3] + 0.01 && y > B[o + 1] - 0.01 && y < B[o + 4] + 0.01 && z > B[o + 2] - 0.01 && z < B[o + 5] + 0.01; }
      if (!hit) return false;
    }
    return true;
  }
  _claim(k, s, d, a0, b0, a1, b1, force) {
    const at = Math.round(d / 0.05);
    if (!force) for (let e = -1; e <= 1; e++) for (const r of this.taken.get(`${k}${s}|${at + e}`) || []) if (a0 < r[2] && a1 > r[0] && b0 < r[3] && b1 > r[1]) return false;
    const key = `${k}${s}|${at}`, l = this.taken.get(key);
    if (l) l.push([a0, b0, a1, b1]); else this.taken.set(key, [[a0, b0, a1, b1]]);
    return true;
  }

  // ------------------------------------------------------------------------------------- raw drawing

  /** Everything drawn by fn is far-away scenery: one mesh of its own, casts no shadow, never collides. */
  far(fn) { const was = this.deco; this.distant = this.deco = true; fn(this); this.distant = false; this.deco = was; return this; }

  /** Small things nobody can make out from across the map (jars, books, crockery): left out beyond some 20 metres. */
  fine(fn) { const was = this.tiny; this.tiny = true; fn(this); this.tiny = was; return this; }

  _chunk(x, z) {
    const k = this.distant ? 'far' : this.tiny ? `f${Math.floor(x / this.fineCell)},${Math.floor(z / this.fineCell)}` : Math.floor(x / this.cell) * 4096 + Math.floor(z / this.cell);
    let c = this.chunks.get(k);
    if (!c) this.chunks.set(k, (c = { pos: [], nor: [], col: [], id: [], idx: [] }));
    return c;
  }

  /** Convex polygon with one normal (n = [x,y,z]) or one per vertex (array of arrays). Winding is fixed here. */
  _fan(pts, n, c, id) {
    if (this.mute) return;
    const T = this.T, m = pts.length, smooth = Array.isArray(n[0]);
    let mx = 0, mz = 0;
    const W = [];
    for (let i = 0; i < m; i++) {
      const p = pts[i], x = T.x + p[0] * T.c + p[2] * T.s, z = T.z - p[0] * T.s + p[2] * T.c;
      W.push(x, T.y + p[1], z); mx += x; mz += z;
    }
    const k = this._chunk(mx / m, mz / m), base = k.pos.length / 3;
    let gx = 0, gy = 0, gz = 0;
    for (let i = 0; i < m; i++) {
      const q = smooth ? n[i] : n, nx = q[0] * T.c + q[2] * T.s, nz = -q[0] * T.s + q[2] * T.c;
      k.pos.push(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]); k.nor.push(nx, q[1], nz); k.col.push(c[0], c[1], c[2]); k.id.push(id);
      gx += nx; gy += q[1]; gz += nz;
    }
    // Newell normal against the wanted one decides the order.
    let ax = 0, ay = 0, az = 0;
    for (let i = 0; i < m; i++) {
      const a = i * 3, b = ((i + 1) % m) * 3;
      ax += (W[a + 1] - W[b + 1]) * (W[a + 2] + W[b + 2]); ay += (W[a + 2] - W[b + 2]) * (W[a] + W[b]); az += (W[a] - W[b]) * (W[a + 1] + W[b + 1]);
    }
    const flip = ax * gx + ay * gy + az * gz < 0;
    for (let i = 1; i + 1 < m; i++) { if (flip) k.idx.push(base, base + i + 1, base + i); else k.idx.push(base, base + i, base + i + 1); }
    this.tris += m - 2;
  }

  _solid(x0, y0, z0, x1, y1, z1, mat, o) {
    if (this.deco) return;
    const T = this.T;
    if (Math.abs(T.c * T.s) > 1e-9) { this._turned(x0, y0, z0, x1, y1, z1, mat, o); return; }
    const ax = T.x + x0 * T.c + z0 * T.s, az = T.z - x0 * T.s + z0 * T.c, bx = T.x + x1 * T.c + z1 * T.s, bz = T.z - x1 * T.s + z1 * T.c;
    this.world.addBox(ax, T.y + y0, az, bx, T.y + y1, bz, mat, o);
  }
  /**
   * Prop standing at a free angle: thin slices that follow the drawn outline. For bodies they are cut at the corners and
   * fine enough that nobody is stopped more than 5 cm away from what he sees; bullets and eyes get the full reach of each slice.
   */
  _turned(x0, y0, z0, x1, y1, z1, mat, o) {
    const T = this.T, hx = Math.abs(x1 - x0) / 2, hz = Math.abs(z1 - z0) / 2;
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, cx = T.x + mx * T.c + mz * T.s, cz = T.z - mx * T.s + mz * T.c, lo = T.y + y0, hi = T.y + y1;
    const f = o || {}, sight = f.sight === undefined ? f.bullets !== false : f.sight;
    // Outline of the turned rectangle, cut into slices along world x.
    const P = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([a, c]) => [cx + a * T.c + c * T.s, cz - a * T.s + c * T.c]);
    if (f.walk !== false) {
      const xs = P.map((p) => p[0]).sort((a, b) => a - b);
      for (let e = 0; e < 3; e++) {
        const u = xs[e], v = xs[e + 1]; if (v - u < 1e-4) continue;
        const cut = (m) => { let p = Infinity, q = -Infinity, k = 0; for (let i = 0; i < 4; i++) { const A = P[i], B = P[(i + 1) & 3]; if ((A[0] - m) * (B[0] - m) >= 0) continue; const s = (B[1] - A[1]) / (B[0] - A[0]), z = A[1] + s * (m - A[0]); p = Math.min(p, z); q = Math.max(q, z); k = Math.max(k, Math.abs(s)); } return [p, q, k]; };
        const n = Math.ceil((v - u) / clamp(0.08 / Math.max(0.01, cut((u + v) / 2)[2]), 0.09, 3));
        for (let i = 0; i < n; i++) { const [p, q] = cut(u + ((v - u) * (i + 0.5)) / n); if (q > p) this.world.addBox(u + ((v - u) * i) / n, lo, p, u + ((v - u) * (i + 1)) / n, hi, q, mat, { walk: true, bullets: false, sight: false }); }
      }
    }
    if (f.bullets === false && !sight) return;
    let l = Infinity, r = -Infinity; for (const p of P) { l = Math.min(l, p[0]); r = Math.max(r, p[0]); }
    const n = clamp(Math.ceil((r - l) / 0.12), 2, 16);
    for (let i = 0; i < n; i++) {
      const a = l + ((r - l) * i) / n, b = l + ((r - l) * (i + 1)) / n; let p = Infinity, q = -Infinity;
      for (let k = 0; k < 4; k++) {        // reach of the outline along z anywhere in the slice: thin boards leave no gaps
        const A = P[k], B = P[(k + 1) & 3]; if (A[0] >= a && A[0] <= b) { p = Math.min(p, A[1]); q = Math.max(q, A[1]); }
        for (const m of [a, b]) if ((A[0] - m) * (B[0] - m) < 0) { const z = A[1] + ((B[1] - A[1]) * (m - A[0])) / (B[0] - A[0]); p = Math.min(p, z); q = Math.max(q, z); }
      }
      if (q > p) this.world.addBox(a, lo, p, b, hi, q, mat, { walk: false, bullets: f.bullets !== false, sight });
    }
  }
  /**
   * What is drawn as "decoration" and is big enough to be hit stops bullets too: every vis, beam, tube and prism comes
   * through here. Bodies are not concerned (they have the hulls), eyes only when it is as wide as a head. Parts that lie
   * inside a collider of the same thing are left alone.
   */
  _auto(x0, y0, z0, x1, y1, z1, c, thin = 0.05) {
    if (this.deco) return;
    const d = [Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0)].sort((a, b) => b - a);
    if (d[0] < 0.25 || d[1] < thin || d[2] < 0.012) return;
    const T = this.T, W = this.world, B = W.box, n = W.count, from = Math.max(0, n - 300);
    let free = false;
    for (let k = 0; k < 9 && !free; k++) {
      const q = k === 8 ? [0.5, 0.5, 0.5] : [k & 1 ? 0.9 : 0.1, k & 2 ? 0.9 : 0.1, k & 4 ? 0.9 : 0.1], lx = x0 + (x1 - x0) * q[0], lz = z0 + (z1 - z0) * q[2];
      const x = T.x + lx * T.c + lz * T.s, y = T.y + y0 + (y1 - y0) * q[1], z = T.z - lx * T.s + lz * T.c;
      free = true;
      for (let i = n - 1; i >= from; i--) { const o = i * 6; if (W.flags[i] & 2 && x > B[o] - 0.02 && x < B[o + 3] + 0.02 && y > B[o + 1] - 0.02 && y < B[o + 4] + 0.02 && z > B[o + 2] - 0.02 && z < B[o + 5] + 0.02) { free = false; break; } }
    }
    if (!free) return;
    const grey = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 0.085;
    this._solid(x0, y0, z0, x1, y1, z1, grey ? 'metal' : 'wood', { walk: false, sight: d[1] >= 0.3 });
  }
  /**
   * The same for a bar from a to b: a slanting one gets a chain of small boxes. ext = how far its corners reach from the
   * middle line along x, y, z; w, h = its thickness both ways. An upright post from the floor stops bodies as well.
   */
  _bar(ax, ay, az, bx, by, bz, ext, w, h, c) {
    const L = Math.hypot(bx - ax, by - ay, bz - az), lo = Math.min(w, h), hi = Math.max(w, h), min = this.inProp ? 0.018 : 0.028;
    if (this.deco || L < 0.25 || (hi < (L < 0.5 ? 0.05 : min)) || lo < 0.012) return;
    const D = [Math.abs(bx - ax), Math.abs(by - ay), Math.abs(bz - az)], d = [...D].sort((p, q) => q - p), n = clamp(Math.ceil(d[1] / Math.max(0.09, lo * 0.5)), 1, 20), grey = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 0.085;
    const g = ext.map((v, k) => (D[k] > L * 0.9999 ? 0 : v * 0.96)), post = !this.inProp && D[1] > L * 0.99 && L > 0.6 && lo > 0.045 && Math.min(ay, by) < 1;
    for (let i = 0; i < n; i++) {
      const s = i / n, t = (i + 1) / n, X = [ax + (bx - ax) * s, ax + (bx - ax) * t], Y = [ay + (by - ay) * s, ay + (by - ay) * t], Z = [az + (bz - az) * s, az + (bz - az) * t];
      const q = [Math.min(...X) - g[0], Math.min(...Y) - g[1], Math.min(...Z) - g[2], Math.max(...X) + g[0], Math.max(...Y) + g[1], Math.max(...Z) + g[2]];
      if (post) this._solid(...q, grey ? 'metal' : 'wood', { sight: lo > 0.3 }); else if (n === 1) this._auto(...q, c, 0.018); else this._solid(...q, grey ? 'metal' : 'wood', { walk: false, sight: lo > 0.3 });
    }
  }
  /** Thick round things along an axis of the frame: three boxes that follow the circle. False when it is not one. */
  _round(ax, ay, az, bx, by, bz, r, c) {
    const D = [Math.abs(bx - ax), Math.abs(by - ay), Math.abs(bz - az)], L = Math.hypot(...D), k = D.indexOf(Math.max(...D));
    if (r < 0.12 || D[k] < L * 0.85 || L < 0.012) return false;
    if (this.deco) return true;
    const a = [ax, ay, az], b = [bx, by, bz], i = (k + 1) % 3, j = (k + 2) % 3, grey = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 0.085;
    for (const [p, q] of [[1, 0.4], [0.4, 1], [0.73, 0.73]]) { const lo = [], hi = []; lo[k] = Math.min(a[k], b[k]); hi[k] = Math.max(a[k], b[k]); lo[i] = a[i] - r * p; hi[i] = a[i] + r * p; lo[j] = a[j] - r * q; hi[j] = a[j] + r * q; this._solid(...lo, ...hi, grey ? 'metal' : 'wood', { walk: false, sight: r > 0.2 && L > 0.3 }); }
    return true;
  }
  /** Collider without a picture; only for things drawn by other calls. */
  col(x0, y0, z0, x1, y1, z1, mat = 'wood', o) { this._solid(x0, y0, z0, x1, y1, z1, mat, o); return this; }
  /** Bodies stop at a thin upright sheet from (ax, az) to (bx, bz), whichever way it runs. */
  leaf(ax, az, bx, bz, y0, y1, t = 0.04, mat = 'metal') { const L = Math.hypot(bx - ax, bz - az); return this.at((ax + bx) / 2, 0, (az + bz) / 2, Math.atan2(-(bz - az), bx - ax) * 180 / Math.PI, () => this.hull(-L / 2, y0, -t / 2, L / 2, y1, t / 2, mat)); }
  /** Bodies stop at a slanting bar as well: small boxes along it. */
  bar(ax, ay, az, bx, by, bz, t) { const n = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay), Math.abs(bz - az)) / 0.11); for (let i = 0; i < n; i++) { const p = (s) => [ax + (bx - ax) * s, ay + (by - ay) * s, az + (bz - az) * s], a = p(i / n), b = p((i + 1) / n), e = t * 0.4; this.hull(Math.min(a[0], b[0]) - e, Math.min(a[1], b[1]) - e, Math.min(a[2], b[2]) - e, Math.max(a[0], b[0]) + e, Math.max(a[1], b[1]) + e, Math.max(a[2], b[2]) + e); } return this; }
  /** Stops bodies, lets bullets and eyes through. */
  hull(x0, y0, z0, x1, y1, z1, mat = 'wood') { this._solid(x0, y0, z0, x1, y1, z1, mat, { walk: true, bullets: false, sight: false }); return this; }

  _visBox(x0, y0, z0, x1, y1, z1, c, id, o) {
    const j = o.j || 0, r = this.rng, V = [];
    for (let i = 0; i < 8; i++) V.push([(i & 1 ? x1 : x0) + (j && r.range(-j, j)), (i & 2 ? y1 : y0) + (j && r.range(-j, j) * 0.6), (i & 4 ? z1 : z0) + (j && r.range(-j, j))]);
    const skip = o.skip || '', floor = this.T.local ? 0 : this.y;
    const down = o.under === undefined ? Math.abs(y0 - floor) > 0.03 : o.under;
    if (!skip.includes('E')) this._fan([V[1], V[3], V[7], V[5]], [1, 0, 0], c, id);
    if (!skip.includes('W')) this._fan([V[0], V[2], V[6], V[4]], [-1, 0, 0], c, id);
    if (!skip.includes('U')) this._fan([V[2], V[3], V[7], V[6]], [0, 1, 0], o.top || c, id);
    if (down && !skip.includes('D')) this._fan([V[0], V[1], V[5], V[4]], [0, -1, 0], c, id);
    if (!skip.includes('S')) this._fan([V[4], V[5], V[7], V[6]], [0, 0, 1], c, id);
    if (!skip.includes('N')) this._fan([V[0], V[1], V[3], V[2]], [0, 0, -1], c, id);
  }

  /**
   * Solid box: picture and collider. o: { c, id, j (corner unevenness), skip 'NSEWUD', under, top (colour),
   * walk, bullets, sight (false turns it off), solid: false (decoration only) }. Returns the outline id.
   */
  box(x0, y0, z0, x1, y1, z1, style = 'wood', o = {}) {
    const st = this._style(style), id = o.id || this.nid();
    if (x0 > x1) { const t = x0; x0 = x1; x1 = t; } if (y0 > y1) { const t = y0; y0 = y1; y1 = t; } if (z0 > z1) { const t = z0; z0 = z1; z1 = t; }
    if (o.solid !== false) this._solid(x0, y0, z0, x1, y1, z1, o.mat || st[0], o);
    else this._auto(x0, y0, z0, x1, y1, z1, o.c || st[1]);
    this._visBox(x0, y0, z0, x1, y1, z1, o.c || st[1], id, o);
    return id;
  }
  /** Decoration only. */
  vis(x0, y0, z0, x1, y1, z1, c, o = {}) { o.solid = false; return this.box(x0, y0, z0, x1, y1, z1, c, o); }

  /** Straight bar of w x h between two points; decoration. */
  beam(ax, ay, az, bx, by, bz, w, h, c, o = {}) {
    const col = this._style(c)[1], id = o.id || this.nid();
    let dx = bx - ax, dy = by - ay, dz = bz - az; const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L;
    let sx = -dz, sz = dx; const s = Math.hypot(sx, sz);
    if (s < 1e-4) { sx = 1; sz = 0; } else { sx /= s; sz /= s; }
    const ux = -dy * sz, uy = dx * sz - dz * sx, uz = dy * sx;
    const U = [ux, uy, uz], ul = Math.hypot(ux, uy, uz) || 1; U[0] /= ul; U[1] /= ul; U[2] /= ul;
    if (U[1] < 0) { U[0] = -U[0]; U[1] = -U[1]; U[2] = -U[2]; }
    this._bar(ax, ay, az, bx, by, bz, [Math.abs(sx) * w / 2 + Math.abs(U[0]) * h / 2, Math.abs(U[1]) * h / 2, Math.abs(sz) * w / 2 + Math.abs(U[2]) * h / 2], w, h, col);
    const P = (e, i, k) => [(e ? bx : ax) + sx * w * i + U[0] * h * k, (e ? by : ay) + U[1] * h * k, (e ? bz : az) + sz * w * i + U[2] * h * k];
    const S = [sx, 0, sz], a = 0.5;
    this._fan([P(0, a, -a), P(1, a, -a), P(1, a, a), P(0, a, a)], S, col, id);
    this._fan([P(0, -a, -a), P(1, -a, -a), P(1, -a, a), P(0, -a, a)], [-S[0], 0, -S[2]], col, id);
    this._fan([P(0, -a, a), P(1, -a, a), P(1, a, a), P(0, a, a)], U, col, id);
    this._fan([P(0, -a, -a), P(1, -a, -a), P(1, a, -a), P(0, a, -a)], [-U[0], -U[1], -U[2]], col, id);
    if (o.caps !== false) {
      this._fan([P(0, -a, -a), P(0, a, -a), P(0, a, a), P(0, -a, a)], [-dx, -dy, -dz], col, id);
      this._fan([P(1, -a, -a), P(1, a, -a), P(1, a, a), P(1, -a, a)], [dx, dy, dz], col, id);
    }
    return id;
  }

  /** Round bar between two points; decoration. o: { n sides, r1 end radius, caps, c2 cap colour } */
  tube(ax, ay, az, bx, by, bz, r, c, o = {}) {
    const col = this._style(c)[1], id = o.id || this.nid(), n = o.n || 6, r1 = o.r1 === undefined ? r : o.r1;
    if (!o.hit) { const R = (r + r1) / 2; if (!this._round(ax, ay, az, bx, by, bz, R, col)) { const e = R > 0.12 ? R * 0.75 : R; this._bar(ax, ay, az, bx, by, bz, [e, e, e], R * 2, R * 2, col); } }
    let dx = bx - ax, dy = by - ay, dz = bz - az; const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L;
    let e = Math.abs(dy) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const k = e[0] * dx + e[1] * dy + e[2] * dz;
    e = [e[0] - dx * k, e[1] - dy * k, e[2] - dz * k]; const l = Math.hypot(e[0], e[1], e[2]); e = [e[0] / l, e[1] / l, e[2] / l];
    const f = [dy * e[2] - dz * e[1], dz * e[0] - dx * e[2], dx * e[1] - dy * e[0]];
    const N = [], A = [], B = [], sl = (r - r1) / L;
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * TAU, p = Math.cos(a), q = Math.sin(a), v = [e[0] * p + f[0] * q, e[1] * p + f[1] * q, e[2] * p + f[2] * q];
      N.push([v[0] + dx * sl, v[1] + dy * sl, v[2] + dz * sl]);
      A.push([ax + v[0] * r, ay + v[1] * r, az + v[2] * r]); B.push([bx + v[0] * r1, by + v[1] * r1, bz + v[2] * r1]);
    }
    for (const v of N) { const q = Math.hypot(v[0], v[1], v[2]); v[0] /= q; v[1] /= q; v[2] /= q; }
    for (let i = 0; i < n; i++) { const m = (i + 1) % n; this._fan([A[i], A[m], B[m], B[i]], [N[i], N[m], N[m], N[i]], col, id); }
    if (o.caps !== false) {
      const cc = o.c2 || col;
      if (r > 0.004 && o.caps !== 1) this._fan(A, [-dx, -dy, -dz], cc, id);
      if (r1 > 0.004) this._fan(B, [dx, dy, dz], cc, id);
    }
    return id;
  }

  /** Upright cylinder or cone, solid unless o.solid is false. */
  cyl(x, z, y0, y1, r, style, o = {}) {
    const st = this._style(style);
    if (o.solid !== false) {
      const m = o.mat || st[0], R = Math.max(r, o.r1 === undefined ? r : o.r1);
      if (R < 0.16) this._solid(x - R * 0.9, y0, z - R * 0.9, x + R * 0.9, y1, z + R * 0.9, m, o);
      else {
        this._solid(x - R, y0, z - R * 0.4, x + R, y1, z + R * 0.4, m, o);
        this._solid(x - R * 0.4, y0, z - R, x + R * 0.4, y1, z + R, m, o);
        this._solid(x - R * 0.73, y0, z - R * 0.73, x + R * 0.73, y1, z + R * 0.73, m, o);
      }
    }
    return this.tube(x, y0, z, x, y1, z, r, o.c || st[1], { hit: o.solid !== false, n: o.n || 12, r1: o.r1, id: o.id, c2: o.top, caps: o.caps === undefined ? (y0 < 0.03 ? 1 : true) : o.caps });
  }

  /** Lumpy ball (foliage, sacks, cushions); decoration. */
  ball(x, y, z, r, c, o = {}) {
    const col = this._style(c)[1], id = o.id || this.nid(), n = o.n || 8, m = o.m || 5, sy = o.sy || 1, sx = o.sx || 1, sz = o.sz || 1, bump = o.bump || 0, low = o.low === undefined ? -Infinity : o.low;
    const seed = this.rng.int(0, 9999), P = [], N = [];
    for (let i = 0; i <= m; i++) {
      const a = (i / m) * Math.PI, row = [], nr = [];
      for (let j = 0; j < n; j++) {
        const t = (j / n) * TAU, q = 1 + bump * (hash2(seed + i * 31 * (i % m ? 1 : 0), i % m ? j : 0) - 0.5);
        const v = [Math.sin(a) * Math.cos(t), Math.cos(a), Math.sin(a) * Math.sin(t)];
        row.push([x + v[0] * r * sx * q, Math.max(low, y + v[1] * r * sy * q), z + v[2] * r * sz * q]);
        const w = [v[0] / sx, v[1] / sy, v[2] / sz], l = Math.hypot(w[0], w[1], w[2]);
        nr.push([w[0] / l, w[1] / l, w[2] / l]);
      }
      P.push(row); N.push(nr);
    }
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        const k = (j + 1) % n;
        if (i === 0) this._fan([P[0][0], P[1][k], P[1][j]], [N[0][0], N[1][k], N[1][j]], col, id);
        else if (i === m - 1) this._fan([P[i][j], P[i][k], P[m][0]], [N[i][j], N[i][k], N[m][0]], col, id);
        else this._fan([P[i][j], P[i][k], P[i + 1][k], P[i + 1][j]], [N[i][j], N[i][k], N[i + 1][k], N[i + 1][j]], col, id);
      }
    }
    return id;
  }

  /** Convex outline [[z, y], ...] pulled from x0 to x1; decoration. */
  prism(pts, x0, x1, c, o = {}) {
    const col = this._style(c)[1], id = o.id || this.nid(), n = pts.length;
    let cz = 0, cy = 0; for (const p of pts) { cz += p[0] / n; cy += p[1] / n; }
    { // colliders: slices across z that follow the outline
      const a = Math.min(...pts.map((p) => p[0])), b = Math.max(...pts.map((p) => p[0])), k = clamp(Math.ceil((b - a) / 0.16), 1, 10);
      for (let i = 0; i < k; i++) { const m = a + ((b - a) * (i + 0.5)) / k; let lo = Infinity, hi = -Infinity; for (let e = 0; e < n; e++) { const p = pts[e], q = pts[(e + 1) % n]; if ((p[0] - m) * (q[0] - m) < 0) { const y = p[1] + ((q[1] - p[1]) * (m - p[0])) / (q[0] - p[0]); lo = Math.min(lo, y); hi = Math.max(hi, y); } } if (hi > lo) this._auto(x0, lo, a + ((b - a) * i) / k, x1, hi, a + ((b - a) * (i + 1)) / k, col, 0.04); }
    }
    this._fan(pts.map((p) => [x1, p[1], p[0]]), [1, 0, 0], col, id);
    this._fan(pts.map((p) => [x0, p[1], p[0]]), [-1, 0, 0], col, id);
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      let nz = b[1] - a[1], ny = a[0] - b[0]; const l = Math.hypot(nz, ny) || 1; nz /= l; ny /= l;
      if (nz * ((a[0] + b[0]) / 2 - cz) + ny * ((a[1] + b[1]) / 2 - cy) < 0) { nz = -nz; ny = -ny; }
      this._fan([[x0, a[1], a[0]], [x1, a[1], a[0]], [x1, b[1], b[0]], [x0, b[1], b[0]]], [0, ny, nz], (o.faces && o.faces[i]) || col, id);
    }
    return id;
  }

  /** Glass sheet: see-through, bullets pass at a small cost, bodies do not. Corners as in a box, one side is thin. */
  glass(x0, y0, z0, x1, y1, z1, o = {}) {
    if (o.solid !== false) this._solid(x0, y0, z0, x1, y1, z1, 'glass', { walk: true, bullets: true, sight: false });
    if (this.mute) return this;
    const T = this.T, g = this.panes, base = g.pos.length / 3;
    const X = Math.abs(x1 - x0) < Math.abs(z1 - z0), flat = Math.abs(y1 - y0) < 0.1;
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2;
    const q = o.quad || (flat ? [[x0, my, z0], [x1, my, z0], [x1, my, z1], [x0, my, z1]] : X ? [[mx, y0, z0], [mx, y0, z1], [mx, y1, z1], [mx, y1, z0]] : [[x0, y0, mz], [x1, y0, mz], [x1, y1, mz], [x0, y1, mz]]);
    const n = o.quad ? o.n : flat ? [0, 1, 0] : X ? [1, 0, 0] : [0, 0, 1], c = o.c || C.glass;
    for (const p of q) {
      g.pos.push(T.x + p[0] * T.c + p[2] * T.s, T.y + p[1], T.z - p[0] * T.s + p[2] * T.c);
      g.nor.push(n[0] * T.c + n[2] * T.s, n[1], -n[0] * T.s + n[2] * T.c); g.col.push(c[0], c[1], c[2]);
    }
    g.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.tris += 2;
    return this;
  }

  /** Hanging cloth between two points: hides, but stops neither bodies nor bullets. */
  cloth(ax, az, bx, bz, y0, y1, c, o = {}) {
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(L / 0.35)), nx = -(bz - az) / L, nz = (bx - ax) / L, id = o.id || this.nid(), r = this.rng;
    const top = [], bot = [], w = o.wave === undefined ? 0.05 : o.wave, ph = r.range(0, 6);
    for (let i = 0; i <= n; i++) {
      const t = i / n, d = Math.sin(t * L * 4.2 + ph) * w, sag = Math.sin(t * Math.PI) * (o.sag || 0);
      top.push([ax + (bx - ax) * t + nx * d * 0.25, y1 - sag, az + (bz - az) * t + nz * d * 0.25]);
      bot.push([ax + (bx - ax) * t + nx * d, y0 + r.range(-0.025, 0.025), az + (bz - az) * t + nz * d]);
    }
    const col = this._style(c)[1];
    for (let i = 0; i < n; i++) {
      const q = [bot[i], bot[i + 1], top[i + 1], top[i]], cc = o.stripe && i % 2 ? o.stripe : col;
      const s = (bot[i + 1][0] - bot[i][0]) * nx + (bot[i + 1][2] - bot[i][2]) * nz, k = -s / (L / n), l = Math.hypot(1, k);
      const N = [(nx + ((bx - ax) / L) * k) / l, 0, (nz + ((bz - az) / L) * k) / l];
      this._fan(q, N, cc, id); this._fan(q, [-N[0], 0, -N[2]], cc, id);
    }
    if (o.solid !== false) {
      const e = 0.012, X = Math.abs(bx - ax) > Math.abs(bz - az);
      this._solid(Math.min(ax, bx) - (X ? 0 : e), y0 + 0.02, Math.min(az, bz) - (X ? e : 0), Math.max(ax, bx) + (X ? 0 : e), y1 - (o.sag || 0), Math.max(az, bz) + (X ? e : 0), 'carpet', { walk: false, bullets: false, sight: true });
    }
    return id;
  }

  // ------------------------------------------------------------------------------------ architecture

  /**
   * Floor slab with its top at y and an optional ceiling colour underneath.
   * o: { t thickness, holes [[x0,z0,x1,z1]], dir 'x'|'z' of the boards, c, c2, ceil colour|false, edge colour, w board/tile size }
   * kinds: boards, tiles, checker, concrete, cobbles, asphalt, grass, sand, plain
   */
  floor(x0, z0, x1, z1, kind = 'boards', o = {}) {
    const y = o.y === undefined ? this.y : o.y, t = o.t || 0.22, id = o.id || this.nid();
    const K = { boards: ['wood', C.wood], tiles: ['tile', C.white], checker: ['tile', C.paper], concrete: ['concrete', C.grey], cobbles: ['concrete', C.grey], asphalt: ['concrete', C.ash], grass: ['dirt', C.sage], sand: ['dirt', C.sand], plain: ['concrete', C.grey] }[kind];
    if (!K) throw new Error('MapBuilder: unknown floor ' + kind);
    const c = o.c || K[1], rects = cutRects([x0, z0, x1, z1], o.holes), mat = o.mat || K[0];
    for (const r of rects) {
      this._solid(r[0], y - t, r[1], r[2], y, r[3], mat);
      this._floorTop(r, y, kind, c, id, o);
      if (o.ceil !== false) this._fan([[r[0], y - t, r[1]], [r[2], y - t, r[1]], [r[2], y - t, r[3]], [r[0], y - t, r[3]]], [0, -1, 0], o.ceil || C.paper, this.kin(id, 1));
    }
    const ec = o.edge || dim(c, 0.92), eid = this.kin(id, 2);
    for (const h of o.holes || []) {
      if (h[0] > x0) this._fan([[h[0], y - t, h[1]], [h[0], y - t, h[3]], [h[0], y, h[3]], [h[0], y, h[1]]], [1, 0, 0], ec, eid);
      if (h[2] < x1) this._fan([[h[2], y - t, h[1]], [h[2], y - t, h[3]], [h[2], y, h[3]], [h[2], y, h[1]]], [-1, 0, 0], ec, eid);
      if (h[1] > z0) this._fan([[h[0], y - t, h[1]], [h[2], y - t, h[1]], [h[2], y, h[1]], [h[0], y, h[1]]], [0, 0, 1], ec, eid);
      if (h[3] < z1) this._fan([[h[0], y - t, h[3]], [h[2], y - t, h[3]], [h[2], y, h[3]], [h[0], y, h[3]]], [0, 0, -1], ec, eid);
    }
    const e = o.edges || '', T = this.T;
    if (!this.mute && !this.deco) for (const [k, d, s, n] of [[1, z0, -1, 'N'], [1, z1, 1, 'S'], [0, x0, -1, 'W'], [0, x1, 1, 'E']]) if (!e.includes(n)) for (const [v0, v1] of rects.filter((r) => Math.abs((k ? r[s > 0 ? 3 : 1] : r[s > 0 ? 2 : 0]) - d) < 1e-6).map((r) => (k ? [r[0], r[2]] : [r[1], r[3]]))) this.rims.push({ T, y0: y - t, y1: y, p: k ? [v0, 0, d] : [d, 0, v0], q: k ? [v1, 0, d] : [d, 0, v1], n: k ? [0, 0, s] : [s, 0, 0], c: ec, id: eid });
    if (e.includes('N')) this._fan([[x0, y - t, z0], [x1, y - t, z0], [x1, y, z0], [x0, y, z0]], [0, 0, -1], ec, eid);
    if (e.includes('S')) this._fan([[x0, y - t, z1], [x1, y - t, z1], [x1, y, z1], [x0, y, z1]], [0, 0, 1], ec, eid);
    if (e.includes('W')) this._fan([[x0, y - t, z0], [x0, y - t, z1], [x0, y, z1], [x0, y, z0]], [-1, 0, 0], ec, eid);
    if (e.includes('E')) this._fan([[x1, y - t, z0], [x1, y - t, z1], [x1, y, z1], [x1, y, z0]], [1, 0, 0], ec, eid);
    return id;
  }

  _flat(x0, z0, x1, z1, y, c, id) { this._fan([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, 1, 0], c, id); }

  _floorTop(r, y, kind, c, id, o) {
    const rng = this.rng, [x0, z0, x1, z1] = r;
    if (kind === 'boards') {
      const w = o.w || 0.24, along = o.dir !== 'z', a0 = along ? x0 : z0, a1 = along ? x1 : z1, b0 = along ? z0 : x0, b1 = along ? z1 : x1;
      for (let k = Math.floor(b0 / w + 1e-6); k * w < b1 - 1e-6; k++) {
        const p0 = Math.max(b0, k * w), p1 = Math.min(b1, (k + 1) * w);
        // Joints come from a hash of the board, so the boards run on across cut pieces of one floor.
        let s = Math.floor(a0 / 3.1) * 3.1 + hash2(k, id) * 3.1 - 3.1;
        for (let n = 0; s < a1; n++) {
          const h = hash2(k * 13 + Math.round(s * 10), id + 7), e = s + 2.0 + h * 2.2, q0 = Math.max(a0, s), q1 = Math.min(a1, e);
          s = e;
          if (q1 - q0 < 1e-6) continue;
          const bid = h < 0.42 ? id : this.kin(id, 1 + ((k + n) & 3)), cc = dim(c, 0.93 + 0.13 * hash2(k, n + 91));
          if (along) this._flat(q0, p0, q1, p1, y, cc, bid); else this._flat(p0, q0, p1, q1, y, cc, bid);
        }
      }
      return;
    }
    if (kind === 'tiles' || kind === 'checker') {
      const w = o.w || 0.5, c2 = o.c2 || (kind === 'checker' ? C.slate : dim(c, 0.9));
      for (let i = Math.floor(x0 / w + 1e-6); i * w < x1 - 1e-6; i++) {
        for (let k = Math.floor(z0 / w + 1e-6); k * w < z1 - 1e-6; k++) {
          const h = hash2(i * 7 + 3, k * 5 + id), odd = (i + k) & 1;
          const own = kind === 'checker' ? (odd ? this.kin(id, 1) : id) : h < 0.35 ? this.kin(id, 1 + Math.floor(h * 11)) : id;
          this._flat(Math.max(x0, i * w), Math.max(z0, k * w), Math.min(x1, (i + 1) * w), Math.min(z1, (k + 1) * w), y, dim(kind === 'checker' || o.c2 ? (odd ? c2 : c) : c, 0.96 + 0.08 * h), own);
        }
      }
      return;
    }
    // Large plain surfaces: a few patches of slightly different pressure, then the texture on top.
    const s = 5;
    for (let i = Math.floor(x0 / s); i * s < x1 - 1e-6; i++) for (let k = Math.floor(z0 / s); k * s < z1 - 1e-6; k++) this._flat(Math.max(x0, i * s), Math.max(z0, k * s), Math.min(x1, (i + 1) * s), Math.min(z1, (k + 1) * s), y, dim(c, 0.98 + 0.04 * hash2(i, k)), id);
    const area = (x1 - x0) * (z1 - z0), F = this.face('U', 0, y, 0, id), dens = o.dens === undefined ? 1 : o.dens;
    const spot = (m) => (x1 - x0 < m * 2.2 || z1 - z0 < m * 2.2 ? null : [rng.range(x0 + m, x1 - m), -rng.range(z0 + m, z1 - m)]);
    if (kind === 'cobbles') {
      for (let n = Math.round(area * 0.07 * dens), tries = n * 4; n > 0 && tries > 0; tries--) {
        const p = spot(0.95);
        if (!p) break;
        if (!this.claim(F, p[0] - 0.8, p[1] - 0.6, p[0] + 0.8, p[1] + 0.6, 0.15)) continue;
        n--;
        // A few rows of setts, as if the artist had started to draw them and moved on.
        const rows = rng.int(2, 3), a = rng.range(-0.12, 0.12) + (rng.next() < 0.3 ? 1.57 : 0), ca = Math.cos(a), sa = Math.sin(a);
        for (let q = 0; q < rows; q++) for (let m = rng.int(0, 1), e = rng.int(3, 4); m < e; m++) {
          const u = (m - 1.5) * 0.33 + (q & 1) * 0.165, v = (q - 1) * 0.29, hu = 0.148 + rng.range(-0.014, 0.008), hv = 0.128 + rng.range(-0.014, 0.006), pts = [];
          for (const [pu, pv] of [[-hu, -hv * 0.6], [-hu * 0.7, -hv], [hu * 0.75, -hv], [hu, -hv * 0.5], [hu * 0.95, hv * 0.7], [hu * 0.6, hv], [-hu * 0.8, hv * 0.95]]) pts.push([p[0] + (u + pu) * ca - (v + pv) * sa, p[1] + (u + pu) * sa + (v + pv) * ca]);
          F.poly(pts, dim(c, rng.range(0.88, 1.05)), { id: this.kin(id, 1 + ((q + m) & 3)) });
        }
      }
    } else if (kind === 'concrete' || kind === 'asphalt' || kind === 'plain') {
      for (let n = Math.round(area * 0.045 * dens); n > 0; n--) {
        const p = spot(0.9);
        if (!p) break;
        let a = rng.range(0, TAU), u = p[0], v = p[1]; const pts = [[u, v]];
        for (let k = rng.int(3, 6); k > 0; k--) { a += rng.range(-0.9, 0.9); const l = rng.range(0.12, 0.3); u += Math.cos(a) * l; v += Math.sin(a) * l; pts.push([clamp(u, x0 + 0.05, x1 - 0.05), clamp(v, -z1 + 0.05, -z0 - 0.05)]); }
        F.line(pts, 0.012, dim(c, 0.5));
      }
      for (let n = Math.round(area * 0.012 * dens); n > 0; n--) {
        const p = spot(0.8);
        if (p && this.claim(F, p[0] - 0.75, p[1] - 0.6, p[0] + 0.75, p[1] + 0.6)) F.poly(this._blot(p[0], p[1], rng.range(0.3, 0.75), rng.range(0.25, 0.6)), dim(c, rng.range(0.88, 0.95)), { id: this.kin(id, rng.int(1, 4)) });
      }
    } else if (kind === 'grass') {
      for (let n = Math.round(area * 1.6 * dens); n > 0; n--) { const p = spot(0.15); if (p) this.tuft(p[0], y, -p[1], rng.range(0.08, 0.2), o.blade || C.green); }
    } else if (kind === 'sand') {
      for (let n = Math.round(area * 0.9 * dens); n > 0; n--) { const p = spot(0.3); if (p) F.line([[p[0] - 0.12, p[1]], [p[0], p[1] + 0.03], [p[0] + 0.14, p[1]]], 0.012, dim(c, 0.72)); }
    }
  }
  _blot(u, v, ru, rv, n = 9) {
    const pts = [], ph = this.rng.range(0, 6);
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU, k = 1 + 0.13 * Math.sin(a * 2 + ph) + 0.08 * Math.sin(a * 3 - ph); pts.push([u + Math.cos(a) * ru * k, v + Math.sin(a) * rv * k]); }
    return pts;
  }
  /** Three blades of grass. */
  tuft(x, y, z, h, c = C.green) {
    const id = this.nid(), r = this.rng, a = r.range(0, TAU), nx = Math.sin(a), nz = Math.cos(a);
    for (let i = -1; i <= 1; i++) {
      const bx = x + nz * i * 0.03, bz = z - nx * i * 0.03, tx = bx + nz * i * h * 0.45, tz = bz - nx * i * h * 0.45, w = 0.012, hh = h * r.range(0.7, 1.1);
      const q = [[bx - nz * w, y, bz + nx * w], [bx + nz * w, y, bz - nx * w], [tx, y + hh, tz]];
      this._fan(q, [nx, 0, nz], c, id); this._fan(q, [-nx, 0, -nz], c, id);
    }
  }

  /**
   * Straight wall. wallX runs along x at z = c, wallZ along z at x = c.
   * o: { y0, y1, t, s style, c colour, id, neg/pos: { c, bands } for the side facing -/+ , bands [{ to, c }] for both,
   *      open: [[kind, start, width, a, b, extra]], cap (draw the top), ends: '' | '01', blank: 'neg' | 'pos' side nobody sees }
   * openings: ['door', start, width, head = 2.15, _, { leaf: see door(), trim }], ['win', start, width, sill, head, { glass, bars, trim }],
   *           ['arch', start, width, head], ['hole', start, width, lo, hi]; heights are above y0.
   *           trim: 'flat' draws frames as flat bands (a quarter of the triangles).
   */
  wallX(z, x0, x1, o = {}) { return this._wall(true, z, x0, x1, o); }
  wallZ(x, z0, z1, o = {}) { return this._wall(false, x, z0, z1, o); }

  _wall(X, c, a0, a1, o) {
    const y0 = o.y0 === undefined ? this.y : o.y0, y1 = o.y1 === undefined ? this.y + this.h : o.y1, t = (o.t || 0.2) / 2;
    const st = this._style(o.s || 'plaster'), id = o.id || this.nid(), base = o.c || st[1];
    const sides = [o.neg || {}, o.pos || {}].map((s) => ({ c: s.c || base, bands: (s.bands || o.bands || []).map((b, i) => ({ to: y0 + b.to, c: b.c, id: this.kin(id, 1 + i) })) }));
    const P = X ? (a, y, d) => [a, y, c + d] : (a, y, d) => [c + d, y, a];
    const N = X ? (s) => [0, 0, s] : (s) => [s, 0, 0], A = X ? (s) => [s, 0, 0] : (s) => [0, 0, s];
    const panel = (a, b, lo, hi) => {
      for (let s = 0; s < 2; s++) {
        if (o.blank === (s ? 'pos' : 'neg')) continue;
        const S = sides[s], d = s ? t : -t;
        let from = lo;
        for (const q of S.bands) {
          if (q.to <= from) continue;
          const e = Math.min(hi, q.to);
          this._fan([P(a, from, d), P(b, from, d), P(b, e, d), P(a, e, d)], N(s ? 1 : -1), q.c, q.id);
          from = e;
          if (from >= hi) break;
        }
        if (from < hi - 1e-6) this._fan([P(a, from, d), P(b, from, d), P(b, hi, d), P(a, hi, d)], N(s ? 1 : -1), S.c, id);
      }
    };
    const solid = (a, b, lo, hi) => { if (b - a < 1e-6 || hi - lo < 1e-6) return; if (!this.mute) { if (lo === y0) this.flats.push({ up: -1, y: lo, p: P(a, 0, -t), q: P(b, 0, t), T: this.T, c: base, id }); if (hi === y1 && !o.cap) this.flats.push({ up: 1, y: hi, p: P(a, 0, -t), q: P(b, 0, t), T: this.T, c: base, id }); } const p = P(a, lo, -t), q = P(b, hi, t); this._solid(p[0], p[1], p[2], q[0], q[1], q[2], st[0], o.flags); };
    const ops = (o.open || []).map((q) => {
      const [kind, a, w, p, r, e] = q;
      if (kind === 'door' || kind === 'arch') return { kind, a, b: a + w, lo: y0, hi: y0 + (p || 2.15), e: e || {} };
      return { kind, a, b: a + w, lo: y0 + p, hi: y0 + r, e: e || {} };
    }).sort((p, q) => p.a - q.a || p.lo - q.lo);
    let from = a0, last = null;        // openings with the same start and width may be stacked
    for (const q of ops) for (const s of [-1, 1]) { if (X) this._claim(2, s, c + s * t, q.a - 0.14, q.lo - 0.1, q.b + 0.14, q.hi + 0.14, true); else this._claim(0, s, c + s * t, q.lo - 0.1, q.a - 0.14, q.hi + 0.14, q.b + 0.14, true); }
    const rc = mix(base, C.paper, 0.35);
    for (let i = 0; i < ops.length; i++) {
      const q = ops[i], next = ops[i + 1], stacked = last && Math.abs(last.a - q.a) < 1e-6 && Math.abs(last.b - q.b) < 1e-6 && q.lo >= last.hi - 1e-6;
      const under = stacked ? last.hi : y0, over = next && Math.abs(next.a - q.a) < 1e-6 && Math.abs(next.b - q.b) < 1e-6 ? q.hi : y1;
      last = q;
      if (stacked) from = q.a;
      if (q.a < from - 1e-6 || q.b > a1 + 1e-6) throw new Error(`MapBuilder: opening ${q.a}..${q.b} does not fit into wall ${a0}..${a1} at ${c}`);
      if (q.a > from + 1e-6) { solid(from, q.a, y0, y1); panel(from, q.a, y0, y1); }
      if (q.lo > under + 1e-6) { solid(q.a, q.b, under, q.lo); panel(q.a, q.b, under, q.lo); this._fan([P(q.a, q.lo, -t), P(q.b, q.lo, -t), P(q.b, q.lo, t), P(q.a, q.lo, t)], [0, 1, 0], rc, id); }
      if (q.hi < y1 - 1e-6) { if (over > q.hi) { solid(q.a, q.b, q.hi, over); panel(q.a, q.b, q.hi, over); } if (q.kind !== 'arch') this._fan([P(q.a, q.hi, -t), P(q.b, q.hi, -t), P(q.b, q.hi, t), P(q.a, q.hi, t)], [0, -1, 0], rc, id); }
      const jh = q.kind === 'arch' ? q.hi - (q.b - q.a) * 0.32 : q.hi;
      this._fan([P(q.a, q.lo, -t), P(q.a, q.lo, t), P(q.a, jh, t), P(q.a, jh, -t)], A(1), rc, id);
      this._fan([P(q.b, q.lo, -t), P(q.b, q.lo, t), P(q.b, jh, t), P(q.b, jh, -t)], A(-1), rc, id);
      if (q.kind === 'arch') this._arch(q, jh, t, P, N, solid, sides, rc, id, o);
      if (q.kind === 'door' && q.e.trim !== false) this._doorTrim(q, t, X, c, q.e);
      if (q.kind === 'door' && !q.e.bare) { const l = q.e.leaf || (this.leafFor && this.leafFor(X ? q.a : c, X ? c : q.a, q.b - q.a, base, 2 * t)); if (l) this._along(X, c, q.a, q.lo, () => this.door(q.b - q.a, q.hi - q.lo, l)); }
      if (q.kind === 'win') this._window(q, t, X, c, q.e);
      from = q.b;
    }
    if (from < a1 - 1e-6) { solid(from, a1, y0, y1); panel(from, a1, y0, y1); }
    const ends = o.ends === undefined ? '01' : o.ends;
    for (const e of [0, 1]) {
      const a = e ? a1 : a0, s = e ? 1 : -1;
      if (ends.includes(String(e))) this._fan([P(a, y0, -t), P(a, y0, t), P(a, y1, t), P(a, y1, -t)], A(s), base, id);
      else if (!this.mute) this.open.push({ X, c, t, a, s, y0, y1, id, T: this.T, at: [P(a, 0, -t), P(a, 0, t)], n: A(s), sides });
    }
    if (!this.mute) for (const s of [0, 1]) if (o.blank !== (s ? 'pos' : 'neg')) this.sheets.push({ n: N(s ? 1 : -1), at: [P(a0, 0, s ? t : -t), P(a1, 0, s ? t : -t)], y0, y1, T: this.T, S: sides[s], id });
    if (o.cap) {                       // not over openings that go right up to the top: from below it would hang in the air
      let at = a0; for (const q of [...ops.filter((p) => p.hi >= y1 - 1e-6), { a: a1, b: a1 }]) { if (q.a > at + 1e-6) this._fan([P(at, y1, -t), P(q.a, y1, -t), P(q.a, y1, t), P(at, y1, t)], [0, 1, 0], o.cap === true ? rc : o.cap, id); at = Math.max(at, q.b); }
    }
    return id;
  }

  /**
   * Ends the maps left out (ends: '') because another wall stands there. Whatever part of such an end is not really
   * covered by something solid gets its face now, in the paint of the wall it is flush with: otherwise one looks
   * between the two sides of the wall and right through it.
   */
  _closeEnds() {
    const W = this.world, B = W.box, was = this.T, flat = (T, p) => [T.x + p[0] * T.c + p[2] * T.s, T.z - p[0] * T.s + p[2] * T.c], turn = (T, n) => [n[0] * T.c + n[2] * T.s, -n[0] * T.s + n[2] * T.c];
    const S = this.sheets.map((q) => { const a = flat(q.T, q.at[0]), b = flat(q.T, q.at[1]), n = turn(q.T, q.n); return { k: Math.abs(n[0]) > 0.5 ? 0 : 1, s: Math.sign(Math.abs(n[0]) > 0.5 ? n[0] : n[1]), a, b, n, q }; });
    this.T = { x: 0, y: 0, z: 0, c: 1, s: 0, local: true };
    for (const e of this.open) {
      const a = flat(e.T, e.at[0]), b = flat(e.T, e.at[1]), n = turn(e.T, e.n), y0 = e.T.y + e.y0, y1 = e.T.y + e.y1, k = Math.abs(n[0]) > 0.5 ? 0 : 1, m = 1 - k;
      const d = a[k], q = d + (k ? n[1] : n[0]) * 0.012, u0 = Math.min(a[m], b[m]), u1 = Math.max(a[m], b[m]), holes = [];
      for (let i = 0; i < W.count; i++) { const o = i * 6; if (W.flags[i] !== 7 || B[o + k * 2] > q || B[o + 3 + k * 2] < q || W.matNames[W.mat[i]] === 'glass') continue; holes.push([B[o + m * 2], B[o + 1], B[o + 3 + m * 2], B[o + 4]]); }
      const rest = cutRects([u0, y0, u1, y1], holes).filter((r) => r[2] - r[0] > 0.004 && r[3] - r[1] > 0.004);
      if (!rest.length) continue;
      const at = (u, y) => (k ? [u, y, d] : [d, y, u]), N = k ? [0, 0, Math.sign(n[1])] : [Math.sign(n[0]), 0, 0];
      const mate = S.find((p) => p.k === k && p.s === Math.sign(k ? n[1] : n[0]) && Math.abs(p.a[k] - d) < 0.02 && Math.min(p.a[m], p.b[m]) < u1 + 0.02 && Math.max(p.a[m], p.b[m]) > u0 - 0.02 && p.q.T.y + p.q.y0 < y1 - 0.1 && p.q.T.y + p.q.y1 > y0 + 0.1);
      const own = mate ? mate.q.S : e.sides[0].bands.length >= e.sides[1].bands.length ? e.sides[0] : e.sides[1], id = mate ? mate.q.id : e.id, ty = mate ? mate.q.T.y : e.T.y;
      for (const r of rest) {
        let from = r[1];
        for (const p of [...own.bands.map((p) => ({ to: ty + p.to, c: p.c, id: p.id })), { to: r[3], c: own.c, id }]) { const to = Math.min(r[3], p.to); if (to <= from + 1e-6) continue; this._fan([at(r[0], from), at(r[2], from), at(r[2], to), at(r[0], to)], N, p.c, p.id); from = to; }
        this.closed = (this.closed || 0) + 1;
      }
    }
    // Rims of floors that end in the open.
    for (const e of this.rims) {
      const a = flat(e.T, e.p), b = flat(e.T, e.q), n = turn(e.T, e.n), k = Math.abs(n[0]) > 0.5 ? 0 : 1, m = 1 - k, s = Math.sign(n[k]), d = a[k], q = d + s * 0.012, holes = [];
      if (Math.abs(e.T.c * e.T.s) > 1e-9) continue;
      for (let i = 0; i < W.count; i++) { const o = i * 6; if (W.flags[i] !== 7 || B[o + k * 2] > q || B[o + 3 + k * 2] < q || W.matNames[W.mat[i]] === 'glass') continue; holes.push([B[o + m * 2], B[o + 1], B[o + 3 + m * 2], B[o + 4]]); }
      for (const r of cutRects([Math.min(a[m], b[m]), e.T.y + e.y0, Math.max(a[m], b[m]), e.T.y + e.y1], holes)) {
        if (r[2] - r[0] < 0.01 || r[3] - r[1] < 0.01) continue;
        const at = (u, y) => (k ? [u, y, d] : [d, y, u]); this._fan([at(r[0], r[1]), at(r[2], r[1]), at(r[2], r[3]), at(r[0], r[3])], k ? [0, 0, s] : [s, 0, 0], e.c, e.id); this.closed = (this.closed || 0) + 1;
      }
    }
    // The same for the undersides and tops of walls, seen from stairwells and through holes in the floors.
    for (const e of this.flats) {
      const a = flat(e.T, e.p), b = flat(e.T, e.q), y = e.T.y + e.y, q = y + e.up * 0.012, holes = [];
      for (let i = 0; i < W.count; i++) { const o = i * 6; if (W.flags[i] !== 7 || B[o + 1] > q || B[o + 4] < q || W.matNames[W.mat[i]] === 'glass') continue; holes.push([B[o], B[o + 2], B[o + 3], B[o + 5]]); }
      for (const r of cutRects([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], holes)) {
        if (r[2] - r[0] < 0.01 || r[3] - r[1] < 0.01) continue;
        this._fan([[r[0], y, r[1]], [r[2], y, r[1]], [r[2], y, r[3]], [r[0], y, r[3]]], [0, e.up, 0], e.c, e.id); this.closed = (this.closed || 0) + 1;
      }
    }
    this.T = was; this.open.length = this.sheets.length = this.flats.length = this.rims.length = 0;
  }

  /** Round head: the corners are filled with slices that follow the curve, for the eye and for bullets alike. */
  _arch(q, spring, t, P, N, solid, sides, rc, id) {
    const m = (q.a + q.b) / 2, R = (q.b - q.a) / 2, H = q.hi - spring, n = 10;
    let pa = q.a, py = spring;
    for (let i = 1; i <= n; i++) {
      const a = Math.PI - (i / n) * Math.PI, x = m + Math.cos(a) * R, y = spring + Math.sin(a) * H;
      for (let s = 0; s < 2; s++) if (q.hi - Math.min(py, y) > 1e-4) this._fan([P(pa, py, s ? t : -t), P(x, y, s ? t : -t), P(x, q.hi, s ? t : -t), P(pa, q.hi, s ? t : -t)], N(s ? 1 : -1), sides[s].c, id);
      const e = P(1, 0, 0), dir = e[0] === 1 ? 0 : 2, nn = [0, 0, 0];
      nn[dir] = -(Math.cos(a + Math.PI / n / 2) / R); nn[1] = -(Math.sin(a + Math.PI / n / 2) / H);
      const l = Math.hypot(nn[0], nn[1], nn[2]); nn[0] /= l; nn[1] /= l; nn[2] /= l;
      this._fan([P(pa, py, -t), P(x, y, -t), P(x, y, t), P(pa, py, t)], nn, rc, id);
      solid(pa, x, Math.max(py, y), q.hi);
      pa = x; py = y;
    }
  }

  /** Runs fn in a frame at the start of an opening: x along the wall, y up from its bottom, z towards +side. */
  _along(X, c, a, y, fn) { if (X) this.at(a, y, c, 0, fn); else this.at(c, y, a, 270, fn); }

  /**
   * A door that opens and closes (doors.js). Call it in the frame of its opening: x along the wall from the start of the opening,
   * y up from the floor, z = 0 in the middle of the wall. leaf: { style: 'wood' | 'glass' | 'metal' | 'planks', c, hinge: 0 | 1, start: 'shut' | 'open' },
   * or the short form [_, hinge, colour]. Openings from 1.6 m on get two leaves.
   */
  door(w, h, leaf) {
    if (this.deco || this.mute) return this;
    const T = this.T, o = Array.isArray(leaf) ? { hinge: leaf[1], c: leaf[2] } : leaf, st = o.style || (o.c === C.iron || o.c === C.slate ? 'metal' : 'wood');
    this.data.doors.push({ x: T.x, y: T.y, z: T.z, ux: T.c, uz: -T.s, w, h, style: st, c: this._tone(o.c || C.wood), hinge: o.hinge ? 1 : 0, pair: w >= 1.6, start: o.start });
    return this;
  }
  /** door() in a wall one draws oneself: X = the wall runs along x at z = c. */
  doorAt(X, c, a, w, h, leaf) { this._along(X, c, a, this.T.local ? 0 : this.y, () => this.door(w, h, leaf)); return this; }
  _tone(c) { return c; }

  /**
   * Ladder one can climb, from the floor at y0 to the edge at y1, hanging on whatever is behind it: at 0 degrees people stand on
   * its +z side and step off towards -z, onto a floor at y1. o: { w, c, wood }
   */
  ladder(x, y0, z, y1, deg = 0, o = {}) {
    const w = o.w || 0.44, c = o.c || C.iron, r = o.wood ? 0.032 : 0.02, id = this.nid(), H = y1 - y0;
    this.at(x, y0 - (this.T.local ? 0 : 0), z, deg, () => {
      const T = this.T; this.data.ladders.push({ x: T.x, z: T.z, nx: T.s, nz: T.c, y0: T.y, y1: T.y + H, w, mat: o.wood ? 'wood' : 'metal' });
      for (const s of [-1, 1]) this.beam(s * w / 2, 0, 0, s * w / 2, H + (o.over || 0), 0, r * 1.6, r * 2.4, c, { id });
      for (let y = 0.28; y < H - 0.05; y += 0.29) this.beam(-w / 2, y, 0, w / 2, y, 0, r * 1.5, r * 1.5, dim(c, 1.12), { id: this.kin(id, 1), caps: false });
      if (o.back) for (const y of [0.4, H / 2, H - 0.3]) for (const s of [-1, 1]) this.beam(s * w / 2, y, 0, s * w / 2, y, -o.back, 0.02, 0.02, c, { id, caps: false });
      this.hull(-w / 2 - 0.02, 0.02, -0.03, w / 2 + 0.02, H - 0.02, 0.03, o.wood ? 'wood' : 'metal');
    });
    return this;
  }

  _doorTrim(q, t, X, c, e) {
    const w = q.b - q.a, h = q.hi - q.lo, col = e.c || C.woodL, F = 0.09, d = 0.022;
    this._along(X, c, q.a, q.lo, () => {
      const s = X ? 1 : -1;      // in the turned frame z points the other way
      const id = this.nid();
      if (e.trim === 'flat') for (const k of [1, -1]) {
        const f = this.face(k > 0 ? 'S' : 'N', 0, 0, k * t), q = (a, v0, c, v1, i) => f.rect(k > 0 ? a : -c, v0, k > 0 ? c : -a, v1, col, { l: 2, id: i });
        q(-F, 0, 0, h, id); q(w, 0, w + F, h, id); q(-F - 0.03, h, w + F + 0.03, h + F, this.kin(id, 1));
      } else for (const k of [1, -1]) {
        const z0 = k * t, z1 = k * (t + d);
        this.vis(-F, 0, z0, 0, h, z1, col, { id, skip: k > 0 ? 'N' : 'S' });
        this.vis(w, 0, z0, w + F, h, z1, col, { id, skip: k > 0 ? 'N' : 'S' });
        this.vis(-F - 0.03, h, z0, w + F + 0.03, h + F, z1 + k * 0.01, col, { id: this.kin(id, 1), skip: k > 0 ? 'N' : 'S' });
      }
      if (e.trim === 'flat') this.face('U', 0, 0, t).rect(0, 0, w, 2 * t, dim(col, 0.8), { l: 1.5 }); else this.vis(0, 0, -t, w, 0.015, t, dim(col, 0.85));
    });
  }

  _window(q, t, X, c, e) {
    const w = q.b - q.a, h = q.hi - q.lo, col = e.c || C.white, f = 0.055;
    this._along(X, c, q.a, q.lo, () => {
      const id = this.nid(), d = Math.min(0.05, t);
      if (e.trim === 'flat') {           // frame, mullions and transom in one plane, a sill on the side e.side (+1/-1)
        const n = Math.max(1, Math.round(w / 0.75)), y = h * 0.66, g = 0.024;
        for (const k of [1, -1]) {
          if (e.one && k !== (e.side || 1) * (X ? 1 : -1)) continue;          // one: only the side with the sill is ever seen
          const F = this.face(k > 0 ? 'S' : 'N', 0, 0, 0), q = (a, v0, c, v1) => F.rect(k > 0 ? a : -c, v0, k > 0 ? c : -a, v1, col, { l: 2, id });
          q(0, 0, f, h); q(w - f, 0, w, h); q(f, h - f, w - f, h); q(f, 0, w - f, f); if (h > 0.9 && !e.bare) q(f, y - g, w - f, y + g); for (let i = 1; i < n && !e.bare; i++) q((w * i) / n - g, f, (w * i) / n + g, h - f);
        }
        const k = (e.side || 1) * (X ? 1 : -1); this.vis(-0.06, -0.045, k * (t - 0.02), w + 0.06, 0, k * (t + 0.07), e.sill || C.white, { under: true, skip: k > 0 ? 'N' : 'S' });
      } else if (e.trim !== false) {
        this.vis(0, 0, -d, f, h, d, col, { id, skip: 'WUD' }); this.vis(w - f, 0, -d, w, h, d, col, { id, skip: 'EUD' });
        this.vis(f, h - f, -d, w - f, h, d, col, { id, skip: 'EWU' }); this.vis(f, 0, -d, w - f, f, d, col, { id, skip: 'EWD' });
        for (const k of [1, -1]) this.vis(-0.06, -0.045, k * (t - 0.02), w + 0.06, 0, k * (t + 0.07), e.sill || C.white, { under: true, skip: k > 0 ? 'N' : 'S' });
      }
      if (e.bars !== false && e.glass && e.trim !== 'flat') {
        const n = Math.max(1, Math.round(w / 0.75)), b = 0.02;
        for (let i = 1; i < n; i++) this.vis((w * i) / n - b, f, -b, (w * i) / n + b, h - f, b, col, { id });
        if (h > 0.9) this.vis(f, h * 0.68 - b, -b, w - f, h * 0.68 + b, b, col, { id });
      }
      if (e.glass) this.glass(0, 0, -0.012, w, h, 0.012);
      // Casements thrown open: [side]
      if (e.flung) {
        const s = e.flung * (X ? 1 : -1), z = s * t;
        for (const x of [0.02, w - 0.02]) {
          const g = this.nid(), k = 0.03, L = Math.min(w / 2, 0.62) * s;
          this.vis(x - k / 2, 0.04, z, x + k / 2, 0.1, z + L, col, { id: g }); this.vis(x - k / 2, h - 0.1, z, x + k / 2, h - 0.04, z + L, col, { id: g });
          this.vis(x - k / 2, 0.1, z, x + k / 2, h - 0.1, z + 0.055 * s, col, { id: g }); this.vis(x - k / 2, 0.1, z + L - 0.055 * s, x + k / 2, h - 0.1, z + L, col, { id: g });
          this.glass(x, 0.1, z, x, h - 0.1, z + L, { solid: false });
        }
      }
    });
  }

  /**
   * Stairs filling the rectangle, climbing towards dir ('x+','x-','z+','z-') from y0 to y1; the last step is
   * level with y1. o: { s style, t: thickness of the flight (default: solid down to y0), nose colour, side colour }
   */
  stairs(x0, z0, x1, z1, y0, y1, dir, o = {}) {
    const n = Math.max(1, Math.round((y1 - y0) / (o.riser || 0.19))), r = (y1 - y0) / n, st = this._style(o.s || 'concrete'), X = dir[0] === 'x', up = dir[1] === '+';
    const a0 = X ? x0 : z0, a1 = X ? x1 : z1, run = (a1 - a0) / n, id = o.id || this.nid(), c = o.c || st[1], tread = o.nose || mix(c, C.paper, 0.3);
    for (let i = 0; i < n; i++) {
      const p = up ? a0 + i * run : a1 - (i + 1) * run, q = p + run, top = y0 + (i + 1) * r, bot = o.t ? Math.max(y0, top - o.t) : y0;
      const B = X ? [p, bot, z0, q, top, z1] : [x0, bot, p, x1, top, q];
      this._solid(B[0], B[1], B[2], B[3], B[4], B[5], st[0]);
      const back = X ? (up ? 'E' : 'W') : up ? 'S' : 'N';
      this._visBox(B[0], B[1], B[2], B[3], B[4], B[5], c, id, { top: tread, under: !!o.t, skip: o.t || i === n - 1 ? '' : back });
      if (o.lip !== false) {
        const e = up ? p : q, l = up ? -0.02 : 0.02;
        if (X) this.vis(e, top - 0.035, z0, e + l, top, z1, tread, { id: this.kin(id, 1), under: true }); else this.vis(x0, top - 0.035, e, x1, top, e + l, tread, { id: this.kin(id, 1), under: true });
      }
    }
    return { n, r, run };
  }

  /**
   * Railing from (ax, ay, az) to (bx, by, bz), feet heights. Bodies stop, bullets and eyes pass between the bars.
   * kinds: iron, wood, pipe
   */
  rail(ax, ay, az, bx, by, bz, kind = 'iron', o = {}) {
    const L = Math.hypot(bx - ax, bz - az), h = o.h || 1.0, col = this._style(o.c || (kind === 'wood' ? 'woodD' : 'iron'))[1], id = this.nid();
    const p = (t, y) => [ax + (bx - ax) * t, ay + (by - ay) * t + y, az + (bz - az) * t];
    const bar = (t0, y0, t1, y1, w, d) => { const a = p(t0, y0), b = p(t1, y1); this.beam(a[0], a[1], a[2], b[0], b[1], b[2], w, d, col, { id, caps: false }); };
    const wood = kind === 'wood', n = Math.max(1, Math.round(L / (kind === 'pipe' ? 1.3 : wood ? 0.42 : 0.3)));
    this.beam(...p(0, h), ...p(1, h), wood ? 0.09 : 0.055, wood ? 0.055 : 0.045, o.top || (wood ? col : C.woodD));
    for (let i = 0; i <= n; i++) { const e = i === 0 || i === n, w = wood ? (e ? 0.09 : 0.05) : kind === 'pipe' ? 0.045 : e ? 0.045 : 0.022; bar(i / n, 0, i / n, h - 0.02, w, w); }
    if (kind === 'pipe') bar(0, h * 0.52, 1, h * 0.52, 0.04, 0.04); else bar(0, 0.1, 1, 0.1, 0.03, 0.03);
    if (kind === 'iron') for (let i = 0; i + 2 <= n; i += 2) { bar(i / n, 0.1, (i + 1) / n, h * 0.55, 0.018, 0.018); bar((i + 1) / n, h * 0.55, (i + 2) / n, 0.1, 0.018, 0.018); }
    if (o.solid !== false) {
      const k = Math.abs(by - ay) < 0.01 ? 1 : Math.max(1, Math.round(Math.abs(by - ay) / 0.09)), e = 0.03, X = Math.abs(bx - ax) > Math.abs(bz - az);
      for (let i = 0; i < k; i++) {
        const a = p(i / k, 0), b = p((i + 1) / k, 0);
        this.hull(Math.min(a[0], b[0]) - (X ? 0 : e), Math.min(a[1], b[1]), Math.min(a[2], b[2]) - (X ? e : 0), Math.max(a[0], b[0]) + (X ? 0 : e), Math.max(a[1], b[1]) + h, Math.max(a[2], b[2]) + (X ? e : 0), 'metal');
      }
    }
    return this;
  }

  /** Invisible fence for places nobody should reach (over the top of a perimeter, for example). */
  fence(x0, y0, z0, x1, y1, z1) { this.world.addBox(x0, y0, z0, x1, y1, z1, 'concrete', { walk: true, bullets: false, sight: false }); return this; }

  /**
   * Inside of a pitched roof between the eave (ze, ye) and the ridge (zr, yr), from x0 to x1, with skylights.
   * o: { holes: [[x0, x1, s0, s1]] with s = 0 eave .. 1 ridge, c, rafter colour, gap between rafters }
   * The collider follows the slope in 7 cm steps, never behind the boards by more than that.
   */
  roof(x0, x1, ze, ye, zr, yr, o = {}) {
    const S = (s) => [ze + (zr - ze) * s, ye + (yr - ye) * s], id = this.nid(), c = o.c || C.wood, L = Math.hypot(zr - ze, yr - ye);
    const ny = -Math.abs(zr - ze) / L, nz = ((yr - ye) / L) * Math.sign(zr - ze), n = Math.max(4, Math.round(L / 0.3)), holes = o.holes || [];
    for (let i = 0; i < n; i++) {
      const s0 = i / n, s1 = (i + 1) / n, sp = holes.filter((h) => h[2] < s1 - 1e-6 && h[3] > s0 + 1e-6).sort((p, q) => p[0] - q[0]);
      let a = x0; const runs = [];
      for (const h of sp) { if (h[0] > a) runs.push([a, h[0]]); a = h[1]; }
      if (a < x1) runs.push([a, x1]);
      for (const [p, q] of runs) {
        for (let x = p, k = 0; x < q - 1e-6; k++) {
          const e = Math.min(q, x + 3 + 2.4 * hash2(i, k + id)), A = S(s0), B = S(s1), h = hash2(i * 3 + 1, k);
          this._fan([[x, A[1], A[0]], [e, A[1], A[0]], [e, B[1], B[0]], [x, B[1], B[0]]], [0, ny, nz], dim(c, 0.92 + 0.12 * h), h < 0.4 ? id : this.kin(id, 1 + ((i + k) & 3)));
          x = e;
        }
      }
    }
    const m = Math.ceil((yr - ye) / 0.07), out = Math.sign(ze - zr);
    for (let i = 0; i < m; i++) {
      const s0 = i / m, s1 = (i + 1) / m, y0 = ye + (yr - ye) * s0, y1 = ye + (yr - ye) * s1, z = S(s1)[0], far = S(s0)[0] + out * 0.22;
      let a = x0; const sp = holes.filter((h) => h[2] < s1 - 1e-6 && h[3] > s0 + 1e-6).sort((p, q) => p[0] - q[0]);
      for (const h of sp) { if (h[0] > a) this._solid(a, y0, z, h[0], y1, far, 'wood'); this._solid(h[0], y0, z, h[1], y1, far, 'glass', { walk: true, bullets: true, sight: false }); a = h[1]; }
      if (a < x1) this._solid(a, y0, z, x1, y1, far, 'wood');
      // Nobody stands on the outside: otherwise the steps up there would count as the biggest floor of the map.
      this.fence(x0, y1, z, x1, yr + 3, S(s0)[0]);
    }
    for (const h of holes) {
      const A = S(h[2]), B = S(h[3]), fr = this.nid(), k = 0.05;
      if (o.shafts) this.shaft([[h[0], A[1], A[0]], [h[1], A[1], A[0]], [h[1], B[1], B[0]], [h[0], B[1], B[0]]]);
      this.glass(0, 0, 0, 0, 0, 0, { solid: false, n: [0, ny, nz], quad: [[h[0], A[1] + k, A[0]], [h[1], A[1] + k, A[0]], [h[1], B[1] + k, B[0]], [h[0], B[1] + k, B[0]]] });
      for (const x of [h[0], h[1]]) this.beam(x, A[1], A[0], x, B[1], B[0], 0.07, 0.12, C.woodL, { id: fr });
      this.beam(h[0], A[1], A[0], h[1], A[1], A[0], 0.12, 0.07, C.woodL, { id: fr }); this.beam(h[0], B[1], B[0], h[1], B[1], B[0], 0.12, 0.07, C.woodL, { id: fr });
      this.beam((h[0] + h[1]) / 2, A[1], A[0], (h[0] + h[1]) / 2, B[1], B[0], 0.03, 0.05, C.woodL, { id: fr });
    }
    const gap = o.gap || 1.15;
    for (let x = x0 + gap / 2; x < x1; x += gap) {
      let s0 = 0; const cuts = holes.filter((h) => x > h[0] - 0.06 && x < h[1] + 0.06).sort((p, q) => p[2] - q[2]);
      const piece = (p, q) => { if (q - p < 0.02) return; const A = S(p), B = S(q); this.beam(x, A[1] + ny * 0.07, A[0] + nz * 0.07, x, B[1] + ny * 0.07, B[0] + nz * 0.07, 0.09, 0.14, o.rafter || C.woodD); };
      for (const h of cuts) { piece(s0, h[2]); s0 = h[3]; }
      piece(s0, 1);
    }
    return id;
  }

  // --------------------------------------------------------------------------------- surface drawings

  /** Clusters of bricks on a wall, as if only some had been worth drawing. (u0, v0)-(u1, v1) in face units. */
  bricks(F, u0, v0, u1, v1, count, c = C.brick, avoid = [], W = 0.25, H = 0.085) {
    const r = this.rng, id = F.id || this.nid(), bond = W > H * 1.5 ? 0.5 : 0;            // square ones are wall tiles
    for (let n = 0, tries = count * 5; n < count && tries > 0; tries--) {
      const rows = r.int(2, 5), wide = r.int(2, 4), cu = r.range(u0 + 0.3, Math.max(u0 + 0.31, u1 - 0.3 - wide * W)), cv = Math.round(r.range(v0, Math.max(v0 + 0.01, v1 - rows * H)) / H) * H;
      if (avoid.some((a) => cu < a[2] + 0.1 && cu + wide * W > a[0] - 0.25 && cv < a[3] + 0.1 && cv + rows * H > a[1] - 0.1)) continue;
      if (!this.claim(F, cu, cv, Math.min(u1, cu + (wide + 0.5) * W), Math.min(v1, cv + rows * H), 0.09)) continue;
      n++;
      for (let k = 0; k < rows; k++) {
        const a = r.int(0, 1), e = wide - r.int(0, 1);
        for (let m = a; m < e; m++) {
          const u = cu + m * W + (k & 1) * W * bond, v = cv + k * H;
          if (u + W > u1 || v + H > v1) continue;
          F.rect(u + 0.006, v + 0.006, u + W - 0.006, v + H - 0.006, dim(c, r.range(0.84, 1.06)), { id: this.kin(id, 1 + ((k * 2 + m) & 3)) });
        }
      }
    }
  }

  /** Bare bricks where the plaster has come off. l: drawing layer, for scars in something painted on the wall. */
  scar(F, u, v, ru, rv, c = C.brick, l = 1) {
    if (!this.claim(F, u - ru, v - rv, u + ru, v + rv, 0.05, l > 1)) return;
    const id = this.nid();
    F.poly(this._blot(u, v, ru, rv, 11), dim(C.sand, 0.95), { id, l });
    const H = 0.085, W = 0.25;
    for (let k = Math.ceil((-rv * 0.72) / H); k * H < rv * 0.72; k++) {
      const half = ru * 0.78 * Math.sqrt(Math.max(0, 1 - ((k * H) / (rv * 0.85)) ** 2));
      for (let m = Math.floor(-half / W); m * W < half; m++) {
        const a = Math.max(-half, m * W + (k & 1) * W * 0.5), b = Math.min(half, m * W + (k & 1) * W * 0.5 + W);
        if (b - a < 0.06) continue;
        F.rect(u + a + 0.006, v + k * H + 0.005, u + b - 0.006, v + (k + 1) * H - 0.005, dim(c, this.rng.range(0.84, 1.05)), { l: l + 1, id: this.kin(F.id || id, 1 + ((k + m) & 3)) });
      }
    }
  }

  crack(F, u, v, len, c = C.ash) {
    const r = this.rng, pts = [[u, v]]; let a = r.range(-2.2, -0.9);
    for (let l = 0; l < len;) { const s = r.range(0.08, 0.22); a = clamp(a + r.range(-0.8, 0.8), -2.8, -0.3); u += Math.cos(a) * s; v += Math.sin(a) * s; l += s; pts.push([u, v]); }
    F.line(pts, 0.011, c, { l: 1 });
  }

  /** Closed window drawn on a facade: no way through, nothing behind it. (u, v) = lower left corner. */
  blindWindow(F, u, v, w, h, o = {}) {
    const r = this.rng, fr = o.c || C.white, dark = o.lit ? C.light : mix(C.slate, C.glass, r.range(0.15, 0.55)), id = this.nid();
    F.rect(u - 0.1, v - 0.02, u + w + 0.1, v + h + 0.12, o.trim || C.paper, { id });
    F.rect(u, v, u + w, v + h, fr, { l: 2 });
    const n = w > 1.5 ? 3 : 2, g = 0.05, split = h > 1.1 ? v + h * 0.7 : v + h;
    for (let i = 0; i < n; i++) {
      const a = u + g + (i * (w - g)) / n, b = u + ((i + 1) * (w - g)) / n;
      const p = this.nid();
      F.rect(a, v + g, b, split - (split < v + h ? g / 2 : g), dark, { l: 3, id: p });
      if (split < v + h) F.rect(a, split + g / 2, b, v + h - g, dark, { l: 3 });
      if (o.curtain !== false && (i === 0 || i === n - 1)) { const cc = o.curtain || C.paper, k = (b - a) * r.range(0.35, 0.65); F.poly(i === 0 ? [[a, v + g], [a + k * 0.6, v + g], [a + k, split - g], [a, split - g]] : [[b - k * 0.6, v + g], [b, v + g], [b, split - g], [b - k, split - g]], cc, { l: 4 }); } else if (r.next() < 0.6) F.line([[a + (b - a) * 0.25, v + h * 0.2], [b - (b - a) * 0.2, v + h * 0.45]], 0.014, C.paper, { l: 5, id: p });
    }
    const q = F.at(u - 0.12, v - 0.08, 0), e = F.at(u + w + 0.12, v, 0), nx = F.n[0] * 0.13, nz = F.n[2] * 0.13;
    this.vis(Math.min(q[0], e[0], q[0] + nx, e[0] + nx), q[1], Math.min(q[2], e[2], q[2] + nz, e[2] + nz), Math.max(q[0], e[0], q[0] + nx, e[0] + nx), e[1], Math.max(q[2], e[2], q[2] + nz, e[2] + nz), C.grey, { under: true });
    if (o.flowers) {
      const s = F.at(u + w / 2, v + 0.02, 0);
      for (let i = 0; i < 4; i++) { const k = (i / 3 - 0.5) * w * 0.8, x = s[0] + F.u[0] * k + F.n[0] * 0.1, z = s[2] + F.u[2] * k + F.n[2] * 0.1; this.ball(x, s[1] + 0.1, z, 0.12, i & 1 ? C.green : C.sage, { n: 5, m: 3, bump: 0.4 }); this.ball(x + F.u[0] * 0.05, s[1] + 0.21, z + F.u[2] * 0.05, 0.045, o.flowers, { n: 5, m: 3 }); }
    }
  }

  // --------------------------------------------------------------------------------------- game data

  /** o.flicker 0..1: a dying lamp. kinds: bulb, shade, tube, dish, wall, none. (x, y, z) is the light itself; y above the current floor. */
  lamp(x, y, z, kind = 'bulb', o = {}) {
    const Y = this.y + y, top = this.y + (o.top === undefined ? this.h : o.top), col = o.c || C.iron;
    this.data.lamps.push({ x, y: Y, z, color: o.color || 0xffe3b0, radius: o.r || 6, intensity: o.i || 1, flicker: o.flicker || 0, kind });
    if (kind === 'none') return this;
    if (kind === 'tube') {
      const X = o.dir !== 'z', l = 0.62, w = 0.09;
      this.vis(x - (X ? l : w), Y + 0.06, z - (X ? w : l), x + (X ? l : w), Y + 0.12, z + (X ? w : l), C.white, { under: true });
      this.tube(x - (X ? l * 0.92 : 0), Y + 0.035, z - (X ? 0 : l * 0.92), x + (X ? l * 0.92 : 0), Y + 0.035, z + (X ? 0 : l * 0.92), 0.025, C.light, { n: 6 });
      if (top - Y > 0.2) for (const s of [-0.5, 0.5]) this.tube(x + (X ? s : 0), Y + 0.12, z + (X ? 0 : s), x + (X ? s : 0), top, z + (X ? 0 : s), 0.007, C.iron, { n: 3, caps: false });
      return this;
    }
    if (kind === 'wall') { this.ball(x, Y, z, 0.1, C.light, { n: 8, m: 5 }); return this; }
    this.tube(x, Y + 0.1, z, x, top, z, 0.008, C.black, { n: 3, caps: false });
    this.tube(x, Y + 0.05, z, x, Y + 0.13, z, 0.025, C.black, { n: 6 });
    this.ball(x, Y, z, 0.055, C.light, { n: 7, m: 4 });
    if (kind === 'shade' || kind === 'dish') {
      const R = kind === 'dish' ? 0.32 : 0.23, h = kind === 'dish' ? 0.17 : 0.2, id = this.nid(), n = 11;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU, b = ((i + 1) / n) * TAU, p = (t, q, yy) => [x + Math.cos(t) * q, yy, z + Math.sin(t) * q], m = (a + b) / 2;
        const Q = [p(a, R, Y - 0.02), p(b, R, Y - 0.02), p(b, 0.05, Y - 0.02 + h), p(a, 0.05, Y - 0.02 + h)];
        this._fan(Q, [Math.cos(m) * 0.7, 0.7, Math.sin(m) * 0.7], o.shade || col, id); this._fan(Q, [-Math.cos(m) * 0.7, -0.7, -Math.sin(m) * 0.7], C.light, id);
      }
    }
    return this;
  }
  indoor(x0, y0, z0, x1, y1, z1) { this.data.indoor.push({ min: [x0, y0, z0], max: [x1, y1, z1] }); return this; }
  /** Spawn at (x, y, z) looking at (tx, tz). */
  _spawn(s) { return { x: s[0], y: s[1], z: s[2], yaw: Math.atan2(-(s[3] - s[0]), -(s[4] - s[2])) }; }
  spawns(kind, list) { for (const s of list) this.data.spawns[kind].push(this._spawn(s)); return this; }
  duel(set) { this.data.spawns.duel.push(set.map((s) => this._spawn(s))); return this; }
  pois(list) { for (const p of list) this.data.pois.push({ x: p[0], y: p[1], z: p[2] }); return this; }
  env(o) { Object.assign(this.data, o); return this; }

  /** Beam of sunlight (strength k) through an opening given by its four corners. finish() measures how far it falls. */
  shaft(quad, k = 1) { quad.k = k; this.shafts.push(quad); return this; }
  _shaftMesh() {
    const s = this.data.sun.dir, l = Math.hypot(s[0], s[1], s[2]), D = [-s[0] / l, -s[1] / l, -s[2] / l], pos = [], nor = [], col = [], uv = [], idx = [], hit = {};
    for (const q of this.shafts) {
      const m = [0, 1, 2].map((k) => (q[0][k] + q[1][k] + q[2][k] + q[3][k]) / 4);
      // The longest of five rays: a post in the way does not cut the whole beam short.
      let t = 0;
      for (let i = 0; i < 5; i++) { const p = i < 4 ? [0, 1, 2].map((k) => m[k] * 0.3 + q[i][k] * 0.7) : m; t = Math.max(t, this.world.raycast(p[0] + D[0] * 0.4, p[1] + D[1] * 0.4, p[2] + D[2] * 0.4, D[0], D[1], D[2], 12, hit, 'sight') ? hit.t + 0.4 : 9); }
      for (let i = 0; i < 4; i += q.thin ? 2 : 1) {             // a blade between two boards needs no narrow sides
        const a = q[i], b = q[(i + 1) & 3], e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(e[0], e[1], e[2]);
        let n = [e[1] * D[2] - e[2] * D[1], e[2] * D[0] - e[0] * D[2], e[0] * D[1] - e[1] * D[0]]; const k = Math.hypot(n[0], n[1], n[2]) || 1; n = [n[0] / k, n[1] / k, n[2] / k];
        const o = pos.length / 3, U = m[0] * 1.7 + m[2] + i * 3.1;
        for (const [p, u, v] of [[a, 0, 0], [b, L, 0], [b, L, 1], [a, 0, 1]]) { pos.push(p[0] + D[0] * t * v, p[1] + D[1] * t * v, p[2] + D[2] * t * v); nor.push(...n); col.push(q.k, 0, 0); uv.push(U + u, v); }
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, shaftMaterial(this.materials));
    m.name = 'shafts'; m.renderOrder = 2; m.userData.noShadow = true;
    return m;
  }

  // ------------------------------------------------------------------------------------------ result

  finish(id, name) {
    this._closeEnds();
    const group = new THREE.Group();
    group.name = 'map-' + id;
    const mat = this.materials.sketchMaterial('static');
    for (const [key, c] of this.chunks) {
      const n = c.id.length, g = new THREE.BufferGeometry();
      const nor = new Int8Array(n * 4), col = new Uint8Array(n * 4);
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 3; k++) { nor[i * 4 + k] = Math.round(clamp(c.nor[i * 3 + k], -1, 1) * 127); col[i * 4 + k] = Math.round(c.col[i * 3 + k] * 255); }
        col[i * 4 + 3] = 255;
      }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(c.pos), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
      g.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
      g.setAttribute('aId', new THREE.BufferAttribute(new Float32Array(c.id), 1));
      g.setIndex(new THREE.BufferAttribute(n > 65535 ? new Uint32Array(c.idx) : new Uint16Array(c.idx), 1));
      g.computeBoundingSphere(); g.computeBoundingBox();
      const m = new THREE.Mesh(g, mat);
      m.name = 'chunk';
      if (key === 'far') m.userData.noShadow = true;
      if (typeof key === 'string' && key[0] === 'f' && key !== 'far') {
        const s = g.boundingSphere, lod = new THREE.LOD();
        lod.position.copy(s.center); m.position.copy(s.center).negate();
        lod.addLevel(m, 0); lod.addLevel(new THREE.Object3D(), s.radius + 9, 0.06);
        group.add(lod);
      } else group.add(m);
    }
    if (this.panes.idx.length) {
      const p = this.panes, g = new THREE.BufferGeometry(), n = p.pos.length / 3;
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(p.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(p.col, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
      g.setIndex(p.idx);
      const m = new THREE.Mesh(g, glassMaterial(this.materials));
      m.name = 'glass'; m.renderOrder = 1;
      group.add(m);
    }
    if (this.shafts.length) group.add(this._shaftMesh());
    this.chunks.clear(); this.taken.clear();
    const d = this.data;
    d.id = id; d.name = name; d.group = group;
    d.stats = { closed: this.closed || 0, tris: this.tris, chunks: group.children.length, boxes: this.world.count };
    return d;
  }
}

let pane = null, shaft = null;
export function glassMaterial(materials) { return pane || (pane = materials.inkMaterial({ mode: 'mesh', shape: 'glass' })); }
/** Sunlight in dusty air, the way one leaves it out with an eraser: pale strokes along the beam, fading downwards. */
function shaftMaterial(materials) {
  return shaft || (shaft = materials.inkMaterial({ mode: 'mesh', shape: `uniform vec3 uCamPos;
  vec4 ink(vec2 uv, vec4 color, vec4 data) {
    float s = smoothstep(0.34, 0.72, noiseTex(vec2(uv.x * 0.31, 0.21)).x);
    float h = hatchTex(vec2(uv.x * 0.9, uv.y * 0.16)).r;
    float near = smoothstep(0.35, 1.8, distance(vW, uCamPos));
    float side = smoothstep(0.04, 0.4, abs(dot(vN, normalize(vW - uCamPos))));
    return vec4(1.0, 0.97, 0.87, color.r * (0.16 + 0.34 * s) * (1.0 - 0.72 * uv.y) * (0.6 + 0.6 * h) * near * side);
  }` }));
}

// --------------------------------------------------------------------------------------------- props
//
// Each prop is drawn in its own frame: standing at the origin, front towards +z. Anything that can hide a
// player is solid with the same outline; loose bits on top are decoration.

const NW = { walk: false };                                        // part of a hull: stops bullets and sight only
const part = (b, x0, y0, z0, x1, y1, z1, s, o = {}) => b.box(x0, y0, z0, x1, y1, z1, s, Object.assign(o, NW));
const BOOKS = [C.red, C.navy, C.green, C.ochre, C.wine, C.teal, C.cream, C.slate, C.orange];

/** Row of books along x, spines towards +z. */
function bookRow(b, x0, x1, y, z0, z1, h) {
  const r = b.rng;
  for (let x = x0; x < x1 - 0.05;) {
    const w = r.range(0.035, 0.075), k = h * r.range(0.7, 0.98);
    if (r.next() < 0.1) { x += 0.08; continue; }
    b.vis(x, y, z0, Math.min(x1, x + w), y + k, z1 - r.range(0, 0.03), r.pick(BOOKS), { under: false, skip: 'N' });
    x += w + 0.002;
  }
}
/** Jars, tins and boxes along x. */
function clutterRow(b, x0, x1, y, z, h, kind) {
  const r = b.rng;
  for (let x = x0 + 0.09; x < x1 - 0.07;) {
    const t = kind === 'jars' ? 0 : kind === 'boxes' ? 1 : r.next() < 0.5 ? 0 : 1;
    if (t === 0) {
      const q = r.range(0.045, 0.065), k = Math.min(h * 0.85, r.range(0.12, 0.2)), c = r.pick([C.rose, C.ochre, C.green, C.wine, C.glass, C.orange]);
      b.tube(x, y, z, x, y + k, z, q, c, { n: 6, caps: 1, c2: C.straw });
      x += q * 2 + r.range(0.02, 0.07);
    } else {
      const w = r.range(0.12, 0.26), k = Math.min(h * 0.9, r.range(0.1, 0.24)), id = b.vis(x - 0.06, y, z - 0.11, x - 0.06 + w, y + k, z + 0.1, r.pick([C.woodL, C.sand, C.ash, C.sage, C.blue]), { under: false, j: 0.004 });
      b.face('S', x - 0.06, y, z + 0.106, id).rect(w * 0.2, k * 0.3, w * 0.8, k * 0.7, C.paper);
      x += w + r.range(0.02, 0.08);
    }
  }
}
const legs = (b, x, z, h, w, c, id) => { for (const i of [-1, 1]) for (const k of [-1, 1]) b.vis(i * x - w, 0, k * z - w, i * x + w, h, k * z + w, c, { id, under: false }); };

export const PROPS = {
  crate(b, { w = 1, h = 1, d = 1, c = C.wood, mark }) {
    const x = w / 2, z = d / 2, id = b.box(-x, 0, -z, x, h, z, 'wood', { c, j: 0.006 }), e = Math.min(0.11, w * 0.14), l = dim(c, 1.1), k = b.kin(id, 1), n = b.rng.int(0, 1);
    for (const [dir, ox, oz, W] of [['S', -x, z + 0.007, w], ['N', x, -z - 0.007, w], ['E', x + 0.007, z, d], ['W', -x - 0.007, -z, d]]) {
      const F = b.face(dir, ox, 0, oz, id);
      F.rect(0, 0, W, e, l, { id: k }).rect(0, h - e, W, h, l, { id: k }).rect(0, e, e, h - e, l, { id: b.kin(id, 2) }).rect(W - e, e, W, h - e, l, { id: b.kin(id, 2) });
      const q = e * 0.75, a = n ? [[e, e], [e + q, e], [W - e, h - e], [W - e - q, h - e]] : [[W - e, e], [W - e - q, e], [e, h - e], [e + q, h - e]];
      F.poly(a, l, { id: b.kin(id, 3) });
    }
    const T = b.face('U', -x, h + 0.007, z, id);
    for (let i = 1; i < 5; i++) T.line([[(w * i) / 5, 0.02], [(w * i) / 5, d - 0.02]], 0.012, C.woodD);
    if (mark) b.face('S', -x, 0, z + 0.012, id).text(mark, w / 2, h * 0.42, Math.min(0.16, w * 0.11), C.lead, { mid: true, l: 3 });
  },
  carton(b, { w = 0.6, h = 0.45, d = 0.45, c = C.sand, open }) {
    const x = w / 2, z = d / 2, id = b.box(-x, 0, -z, x, h, z, 'carpet', { c, j: 0.008 });
    b.face('S', -x, 0, z + 0.008, id).rect(w * 0.44, h * 0.6, w * 0.56, h, C.straw).rect(w * 0.1, h * 0.12, w * 0.32, h * 0.32, C.paper);
    b.face('U', -x, h + 0.008, z, id).rect(w * 0.44, 0, w * 0.56, d, C.straw).line([[0, d / 2], [w, d / 2]], 0.01, C.woodD);
    if (open) for (const s of [-1, 1]) b.beam(-x, h, s * z, x, h, s * z, 0.01, 0.01, c), b._fan([[-x, h, s * z], [x, h, s * z], [x, h + 0.13, s * (z + 0.12)], [-x, h + 0.13, s * (z + 0.12)]], [0, 0.6, -s * 0.8], c, id), b._fan([[-x, h, s * z], [x, h, s * z], [x, h + 0.13, s * (z + 0.12)], [-x, h + 0.13, s * (z + 0.12)]], [0, -0.6, s * 0.8], c, id);
  },
  /** Shelf with a closed back. kind: books | jars | boxes | mix */
  shelf(b, { w = 1.2, h = 1.9, d = 0.36, kind = 'mix', c = C.wood, n = 4, back = true }) {
    const x = w / 2, z = d / 2, id = b.nid(), t = 0.035;
    b.hull(-x, 0, -z, x, h, z);
    if (back) part(b, -x, 0, -z, x, h, -z + 0.03, 'wood', { c: dim(c, 0.86), id: b.kin(id, 1) });
    part(b, -x, 0, -z + 0.03, -x + t, h, z, 'wood', { c, id }); part(b, x - t, 0, -z + 0.03, x, h, z, 'wood', { c, id });
    const s = (h - 0.12) / n;
    for (let i = 0; i <= n; i++) {
      const y = 0.08 + i * s;
      part(b, -x + t, y, -z + 0.03, x - t, y + t, z, 'wood', { c, id, under: true });
      if (i === n) break;
      const k = kind === 'mix' ? b.rng.pick(['books', 'jars', 'boxes']) : kind;
      b.tiny = true;
      if (k === 'books') { bookRow(b, -x + 0.06, x - 0.06, y + t, -z + 0.05, z - 0.06, s - 0.09); b.col(-x + 0.06, y + t, -z + 0.03, x - 0.06, y + s * 0.8, z - 0.08, 'wood', NW); } else { clutterRow(b, -x + 0.06, x - 0.06, y + t, 0.02, s - 0.05, k); b.col(-x + 0.06, y + t, -z + 0.03, x - 0.06, y + s * 0.55, 0.06, 'wood', NW); }
      b.tiny = false;
    }
  },
  desk(b, { w = 1.5, d = 0.7, c = C.wood, stuff = 'paper' }) {
    const x = w / 2, z = d / 2, h = 0.76, id = b.nid();
    b.hull(-x, 0, -z, x, h, z);
    part(b, -x, h - 0.045, -z, x, h, z, 'wood', { c, id, under: true });
    part(b, -x + 0.03, 0.04, -z + 0.03, x - 0.03, h - 0.045, -z + 0.06, 'wood', { c: dim(c, 0.93) });
    part(b, x - 0.48, 0.03, -z + 0.06, x - 0.04, h - 0.045, z - 0.05, 'wood', { c }); part(b, -x + 0.04, 0, -z + 0.06, -x + 0.09, h - 0.045, z - 0.05, 'wood', { c });
    const F = b.face('S', x - 0.48, 0.03, z - 0.05);
    for (let i = 0; i < 3; i++) F.rect(0.03, 0.03 + i * 0.22, 0.41, 0.22 + i * 0.22, dim(c, 1.06)).rect(0.17, 0.11 + i * 0.22, 0.27, 0.135 + i * 0.22, C.iron, { l: 2 });
    const T = b.face('U', -x, h, z);
    if (stuff) { T.poly([[0.3, 0.12], [0.55, 0.2], [0.47, 0.52], [0.22, 0.44]], C.paper).line([[0.32, 0.22], [0.5, 0.28]], 0.008).line([[0.3, 0.29], [0.47, 0.35]], 0.008).line([[0.28, 0.36], [0.4, 0.4]], 0.008); b.put('desklamp', x - 0.25, -z + 0.2, 200, { y: h }); }
    if (stuff === 'type') b.put('typewriter', 0.05, 0.02, 0, { y: h }); else if (stuff) b.vis(0.05, h, -0.12, 0.33, h + 0.07, 0.1, C.navy, { j: 0.004 }), b.vis(0.07, h + 0.07, -0.1, 0.31, h + 0.12, 0.08, C.wine, { j: 0.004 });
  },
  desklamp(b) { b.tube(0, 0, 0, 0, 0.03, 0, 0.09, C.green, { n: 10 }); b.beam(0, 0.03, 0, 0, 0.26, -0.08, 0.02, 0.02, C.iron); b.beam(0, 0.26, -0.08, 0, 0.4, 0.1, 0.02, 0.02, C.iron); b.tube(0, 0.42, 0.08, 0, 0.32, 0.17, 0.035, C.green, { n: 8, r1: 0.1, c2: C.light }); },
  typewriter(b) { b.prism([[-0.16, 0], [0.18, 0], [0.18, 0.05], [0.02, 0.13], [-0.16, 0.15]], -0.17, 0.17, C.slate); b.tube(-0.22, 0.17, -0.1, 0.22, 0.17, -0.1, 0.03, C.black, { n: 8 }); b._fan([[-0.12, 0.17, -0.12], [0.12, 0.17, -0.12], [0.12, 0.4, -0.17], [-0.12, 0.4, -0.17]], [0, 0.2, 0.97], C.paper, b.nid()); },
  table(b, { w = 1.2, d = 0.8, h = 0.76, c = C.wood, cloth, set }) {
    const x = w / 2, z = d / 2, id = b.nid();
    b.hull(-x, 0, -z, x, h, z);
    part(b, -x, h - 0.05, -z, x, h, z, 'wood', { c, id, under: true });
    for (const i of [-1, 1]) for (const k of [-1, 1]) part(b, i * (x - 0.06) - 0.03, 0, k * (z - 0.06) - 0.03, i * (x - 0.06) + 0.03, h - 0.05, k * (z - 0.06) + 0.03, 'wood', { c, id });
    if (cloth) { b.vis(-x - 0.02, h, -z - 0.02, x + 0.02, h + 0.008, z + 0.02, cloth); for (const [dir, ox, oz, W] of [['S', -x - 0.02, z + 0.022, w + 0.04], ['N', x + 0.02, -z - 0.022, w + 0.04], ['E', x + 0.022, z + 0.02, d + 0.04], ['W', -x - 0.022, -z - 0.02, d + 0.04]]) b.face(dir, ox, h, oz).poly([[0, 0], [0, -0.2], [W * 0.5, -0.15], [W, -0.2], [W, 0]], cloth); }
    if (set) b.fine(() => { const y = h + 0.01; b.tube(-0.22, y, 0.1, -0.22, y + 0.015, 0.1, 0.11, C.white, { n: 12 }); b.tube(0.2, y, -0.08, 0.2, y + 0.09, -0.08, 0.04, C.blue, { n: 8, c2: C.woodD }); b.tube(0.02, y, -0.2, 0.02, y + 0.2, -0.2, 0.045, C.green, { n: 8, r1: 0.02 }); });
  },
  chair(b, { c = C.woodD }) {
    const id = b.nid(); b.hull(-0.2, 0, -0.2, 0.2, 0.46, 0.2); b.hull(-0.2, 0.46, -0.2, 0.2, 0.92, -0.16);
    part(b, -0.21, 0.42, -0.2, 0.21, 0.46, 0.21, 'wood', { c, id, under: true }); legs(b, 0.17, 0.17, 0.42, 0.018, c, id);
    for (const s of [-1, 1]) b.vis(s * 0.17 - 0.018, 0.46, -0.2, s * 0.17 + 0.018, 0.92, -0.165, c, { id }); part(b, -0.16, 0.72, -0.195, 0.16, 0.9, -0.17, 'wood', { c, id }); b.vis(-0.16, 0.55, -0.195, 0.16, 0.6, -0.17, c, { id });
  },
  stool(b, { c = C.woodL, h = 0.45 }) { b.hull(-0.16, 0, -0.16, 0.16, h, 0.16); b.tube(0, h - 0.04, 0, 0, h, 0, 0.18, c, { n: 12 }); for (let i = 0; i < 3; i++) { const a = i * 2.1; b.beam(Math.cos(a) * 0.17, 0, Math.sin(a) * 0.17, Math.cos(a) * 0.09, h - 0.04, Math.sin(a) * 0.09, 0.03, 0.03, C.woodD); } },
  bed(b, { w = 1.4, d = 2.0, c = C.blue }) {
    const x = w / 2, z = d / 2; b.box(-x, 0.1, -z + 0.06, x, 0.5, z - 0.06, 'carpet', { c: C.paper, j: 0.008, under: true }); b.col(-x, 0, -z, x, 0.1, z, 'wood');
    b.box(-x - 0.03, 0, -z, x + 0.03, 1.0, -z + 0.06, 'wood', { c: C.woodD }); b.box(-x - 0.03, 0, z - 0.06, x + 0.03, 0.6, z, 'wood', { c: C.woodD });
    b.vis(-x - 0.025, 0.28, -z * 0.35, x + 0.025, 0.56, z - 0.07, c, { j: 0.015, under: true }); b.vis(-x - 0.03, 0.5, -z * 0.35 - 0.02, x + 0.03, 0.585, -z * 0.35 + 0.22, C.paper, { j: 0.012 });
    for (const s of w > 1.1 ? [-0.33, 0.33] : [0]) b.ball(s, 0.56, -z + 0.34, 0.27, C.white, { n: 10, m: 4, sy: 0.35, sz: 0.7 });
    const F = b.face('U', -x, 0.578, z); for (let i = 1; i < 4; i++) F.line([[(w * i) / 4, 0.1], [(w * i) / 4 + 0.02, d * 0.62]], 0.014, dim(c, 0.7));
  },
  sofa(b, { w = 1.9, c = C.sage }) {
    const x = w / 2, l = dim(c, 1.06), id = b.nid();
    b.box(-x, 0.06, -0.42, x, 0.42, 0.42, 'carpet', { c, id, j: 0.008, under: true }); b.col(-x, 0, -0.42, x, 0.06, 0.42, 'carpet'); b.box(-x, 0.42, -0.42, x, 0.92, -0.16, 'carpet', { c, id, j: 0.01 });
    for (const s of [-1, 1]) b.box(s * x, 0.42, -0.16, s * (x - 0.2), 0.64, 0.42, 'carpet', { c: dim(c, 0.95), j: 0.008 });
    const n = w > 1.3 ? 3 : 1, q = (w - 0.4) / n; for (let i = 0; i < n; i++) b.vis(-x + 0.2 + i * q + 0.01, 0.42, -0.16, -x + 0.2 + (i + 1) * q - 0.01, 0.5, 0.41, l, { j: 0.01 });
    if (w > 1.3) b.at(-x + 0.42, 0.68, -0.05, 12, () => b.ball(0, 0, 0, 0.2, C.ochre, { n: 8, m: 4, sz: 0.4 }));
  },
  wardrobe(b, { w = 1.2, h = 2.05, d = 0.6, c = C.woodD }) {
    const x = w / 2, z = d / 2, id = b.box(-x, 0, -z, x, h, z, 'wood', { c }); b.vis(-x - 0.04, h, -z, x + 0.04, h + 0.07, z + 0.05, dim(c, 1.1), { under: true }); b.vis(-x - 0.02, 0, -z + 0.01, x + 0.02, 0.1, z + 0.03, dim(c, 0.9));
    const F = b.face('S', -x, 0, z, id), n = Math.max(2, Math.round(w / 0.6)), q = w / n;
    for (let i = 0; i < n; i++) { const p = b.nid(); F.rect(i * q + 0.02, 0.12, (i + 1) * q - 0.02, h - 0.04, dim(c, 1.08), { id: p }).rect(i * q + 0.1, 0.22, (i + 1) * q - 0.1, h * 0.46, c, { l: 2 }).rect(i * q + 0.1, h * 0.52, (i + 1) * q - 0.1, h - 0.14, c, { l: 2 }).ell(i & 1 ? i * q + 0.055 : (i + 1) * q - 0.055, h * 0.49, 0.018, 0.03, C.straw, { n: 6, l: 3 }); }
  },
  dresser(b, { w = 1.1, h = 0.95, d = 0.45, c = C.wood, top = true }) {
    const x = w / 2, z = d / 2, id = b.box(-x, 0, -z, x, h, z, 'wood', { c }), F = b.face('S', -x, 0, z, id); b.vis(-x - 0.03, h - 0.03, -z + 0.01, x + 0.03, h + 0.006, z + 0.03, dim(c, 0.9), { under: true });
    for (let i = 0; i < 4; i++) { const v = 0.07 + i * ((h - 0.14) / 4), g = (h - 0.14) / 4 - 0.02; F.rect(0.04, v, w - 0.04, v + g, dim(c, 1.07)).ell(w * 0.28, v + g / 2, 0.022, 0.022, C.iron, { n: 6, l: 2 }).ell(w * 0.72, v + g / 2, 0.022, 0.022, C.iron, { n: 6, l: 2 }); }
    if (top) { b.tube(-x + 0.2, h, 0, -x + 0.2, h + 0.2, 0, 0.05, C.teal, { n: 8, r1: 0.075 }); for (let i = 0; i < 4; i++) { const a = i * 1.7, k = 0.1; b.beam(-x + 0.2, h + 0.18, 0, -x + 0.2 + Math.cos(a) * k, h + 0.42, Math.sin(a) * k, 0.01, 0.01, C.green); b.ball(-x + 0.2 + Math.cos(a) * k, h + 0.44, Math.sin(a) * k, 0.045, i & 1 ? C.red : C.straw, { n: 6, m: 4 }); } b.vis(0.1, h, -0.1, 0.42, h + 0.26, 0.0, C.woodL, { j: 0.004 }); b.face('S', 0.1, h, 0.0).ell(0.16, 0.13, 0.085, 0.085, C.paper, { n: 14 }).line([[0.16, 0.13], [0.16, 0.19]], 0.008, C.lead, { l: 3 }).line([[0.16, 0.13], [0.2, 0.12]], 0.008, C.lead, { l: 3 }); }
  },
  radiator(b, { w = 0.9, h = 0.62 }) { const n = Math.round(w / 0.085), id = b.nid(); b.col(-w / 2, 0.1, -0.06, w / 2, h, 0.06, 'metal'); for (let i = 0; i < n; i++) { const x = -w / 2 + (i + 0.5) * (w / n); b.vis(x - 0.034, 0.1, -0.055, x + 0.034, h, 0.06, C.white, { id: b.kin(id, i & 1), skip: 'N', under: true }); } b.tube(-w / 2 - 0.1, 0.16, 0, w / 2 + 0.06, 0.16, 0, 0.018, C.white, { n: 5 }); b.tube(-w / 2 - 0.1, 0.16, 0, -w / 2 - 0.1, 0, 0, 0.018, C.white, { n: 5 }); },
  fridge(b, { h = 1.55, c = C.white }) { const id = b.box(-0.3, 0, -0.3, 0.3, h, 0.3, 'metal', { c, j: 0.004 }), F = b.face('S', -0.3, 0, 0.304, id); F.rect(0.02, 0.06, 0.58, h * 0.66, dim(c, 1.04)).rect(0.02, h * 0.68, 0.58, h - 0.03, dim(c, 1.04)).rect(0.06, h * 0.4, 0.09, h * 0.6, C.iron, { l: 2 }).rect(0.06, h * 0.72, 0.09, h * 0.84, C.iron, { l: 2 }).ell(0.4, h * 0.55, 0.04, 0.04, C.red, { l: 2, n: 8 }).rect(0.28, h * 0.46, 0.4, h * 0.53, C.straw, { l: 2 }); b.put('carton', 0, 0, 5, { y: h, w: 0.4, h: 0.22, d: 0.3, c: C.woodL, deco: true }); },
  stove(b, { c = C.white }) { const id = b.box(-0.28, 0, -0.29, 0.28, 0.85, 0.29, 'metal', { c }), F = b.face('S', -0.28, 0, 0.29, id), T = b.face('U', -0.28, 0.85, 0.29, id); F.rect(0.04, 0.1, 0.52, 0.6, C.slate).rect(0.09, 0.25, 0.47, 0.5, C.black, { l: 2 }); for (let i = 0; i < 5; i++) F.ell(0.08 + i * 0.1, 0.72, 0.028, 0.028, C.black, { n: 7 }); for (const u of [0.15, 0.41]) for (const v of [0.16, 0.42]) T.ell(u, v, 0.1, 0.1, C.black, { n: 10 }).ell(u, v, 0.045, 0.045, C.slate, { n: 8, l: 2 }); b.tube(-0.13, 0.86, -0.13, -0.13, 1.02, -0.13, 0.1, C.red, { n: 12 }); b.beam(-0.03, 0.98, -0.13, 0.14, 0.98, -0.13, 0.025, 0.02, C.black); },
  sink(b, { w = 1.2, c = C.mint }) { const x = w / 2, id = b.box(-x, 0, -0.29, x, 0.86, 0.29, 'wood', { c }), F = b.face('S', -x, 0, 0.29, id), n = Math.round(w / 0.5); b.vis(-x - 0.02, 0.86, -0.3, x + 0.02, 0.9, 0.32, C.white, { under: true }); for (let i = 0; i < n; i++) F.rect((i * w) / n + 0.03, 0.1, ((i + 1) * w) / n - 0.03, 0.8, dim(c, 1.06)).rect((i * w) / n + 0.08, 0.7, (i * w) / n + 0.18, 0.72, C.iron, { l: 2 }); b.face('U', -x, 0.905, 0.29).rect(0.12, 0.1, 0.55, 0.46, C.ash).rect(0.16, 0.14, 0.51, 0.42, C.slate, { l: 2 }); b.tube(-x + 0.33, 0.9, -0.22, -x + 0.33, 1.12, -0.22, 0.014, C.iron, { n: 5 }); b.tube(-x + 0.33, 1.12, -0.22, -x + 0.33, 1.1, -0.04, 0.014, C.iron, { n: 5 }); for (let i = 0; i < 3; i++) b.tube(x - 0.3, 0.9 + i * 0.02, 0, x - 0.3, 0.915 + i * 0.02, 0, 0.12 - i * 0.012, C.white, { n: 10 }); },
  bathtub(b) { const id = b.nid(); b.hull(-0.36, 0, -0.8, 0.36, 0.56, 0.8, 'tile'); part(b, -0.36, 0.08, -0.8, -0.29, 0.56, 0.8, 'tile', { id }); part(b, 0.29, 0.08, -0.8, 0.36, 0.56, 0.8, 'tile', { id }); part(b, -0.29, 0.08, -0.8, 0.29, 0.56, -0.73, 'tile', { id }); part(b, -0.29, 0.08, 0.73, 0.29, 0.56, 0.8, 'tile', { id }); b.vis(-0.29, 0.3, -0.73, 0.29, 0.42, 0.73, C.sky); legs(b, 0.28, 0.7, 0.08, 0.03, C.iron, b.nid()); b.tube(0, 0.56, -0.76, 0, 0.75, -0.76, 0.015, C.iron, { n: 5 }); b.tube(0, 0.75, -0.76, 0, 0.72, -0.6, 0.015, C.iron, { n: 5 }); },
  toilet(b) { b.col(-0.18, 0, -0.32, 0.18, 0.42, 0.3, 'tile'); b.tube(0, 0, 0, 0, 0.38, 0.05, 0.13, C.white, { n: 10, r1: 0.2 }); b.tube(0, 0.38, 0.05, 0, 0.42, 0.05, 0.21, C.woodL, { n: 12, c2: C.wood }); b.box(-0.2, 0.42, -0.34, 0.2, 0.78, -0.17, 'tile', { c: C.white, under: true }); },
  basin(b) { b.col(-0.25, 0.68, -0.2, 0.25, 0.86, 0.2, 'tile'); b.tube(0, 0.66, 0, 0, 0.86, 0, 0.12, C.white, { n: 12, r1: 0.25, c2: C.sky }); b.tube(0, 0, -0.08, 0, 0.7, -0.08, 0.05, C.white, { n: 8 }); b.tube(0, 0.86, -0.17, 0, 0.98, -0.12, 0.014, C.iron, { n: 5 }); b.face('S', -0.25, 0, -0.2).rect(0, 1.15, 0.5, 1.8, C.woodL).rect(0.04, 1.19, 0.46, 1.76, C.sky, { l: 2 }).line([[0.12, 1.35], [0.3, 1.62]], 0.012, C.paper, { l: 3 }); },
  washer(b) { const id = b.box(-0.3, 0, -0.28, 0.3, 0.85, 0.28, 'metal', { c: C.white, j: 0.004 }), F = b.face('S', -0.3, 0, 0.284, id); F.ell(0.3, 0.4, 0.2, 0.2, C.ash, { n: 16 }).ell(0.3, 0.4, 0.15, 0.15, C.glass, { n: 16, l: 2 }).line([[0.22, 0.36], [0.32, 0.48]], 0.012, C.paper, { l: 3 }).rect(0.04, 0.7, 0.26, 0.8, C.grey).ell(0.42, 0.75, 0.03, 0.03, C.black, { n: 8 }); b.tube(0.1, 0.85, 0, 0.1, 1.05, 0, 0.08, C.blue, { n: 8, r1: 0.05 }); },
  /** Tall tiled stove, the heart of an old flat. */
  tilestove(b, { c = C.green, h = 2.2 }) {
    const id = b.nid(); b.box(-0.45, 0, -0.35, 0.45, 0.16, 0.35, 'concrete', { c: C.ash }); b.box(-0.4, 0.16, -0.3, 0.4, h - 0.14, 0.3, 'tile', { c, id }); b.box(-0.46, h - 0.14, -0.36, 0.46, h, 0.36, 'tile', { c: dim(c, 0.92), under: true });
    for (const [dir, ox, oz, W] of [['S', -0.4, 0.3, 0.8], ['E', 0.4, 0.3, 0.6], ['W', -0.4, -0.3, 0.6]]) { const F = b.face(dir, ox, 0.16, oz, id), n = Math.round(W / 0.2), m = Math.floor((h - 0.3) / 0.2); for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) if (b.rng.next() < 0.75) F.rect((i * W) / n + 0.008, k * 0.2 + 0.008, ((i + 1) * W) / n - 0.008, (k + 1) * 0.2 - 0.008, dim(c, b.rng.range(0.93, 1.12)), { id: b.kin(id, 1 + ((i + k) & 3)) }); }
    b.face('S', -0.17, 0.3, 0.3).rect(0, 0, 0.34, 0.3, C.black, { l: 2 }).rect(0.04, 0.04, 0.3, 0.26, C.iron, { l: 3 }).rect(0.24, 0.12, 0.28, 0.18, C.straw, { l: 4 });
  },
  tv(b) { b.box(-0.35, 0, -0.22, 0.35, 0.5, 0.22, 'wood', { c: C.woodD }); b.box(-0.3, 0.5, -0.2, 0.3, 0.96, 0.18, 'wood', { c: C.wood, j: 0.004 }); b.face('S', -0.3, 0.5, 0.184).rect(0.04, 0.05, 0.44, 0.41, C.black).poly([[0.07, 0.09], [0.41, 0.08], [0.42, 0.38], [0.06, 0.37]], C.teal, { l: 2 }).line([[0.12, 0.2], [0.24, 0.32]], 0.012, C.paper, { l: 3 }).ell(0.52, 0.34, 0.03, 0.03, C.black, { n: 8 }).ell(0.52, 0.25, 0.03, 0.03, C.black, { n: 8 }); b.beam(0, 0.96, 0, -0.22, 1.35, 0, 0.012, 0.012, C.iron); b.beam(0, 0.96, 0, 0.25, 1.3, 0, 0.012, 0.012, C.iron); },
  piano(b) { const c = C.woodD, id = b.box(-0.72, 0, -0.3, 0.72, 1.18, 0.05, 'wood', { c }); b.box(-0.72, 0.6, 0.05, 0.72, 0.74, 0.32, 'wood', { c, under: true }); b.hull(-0.72, 0, 0.05, 0.72, 0.6, 0.32); for (const s of [-1, 1]) b.vis(s * 0.72, 0, 0.24, s * 0.64, 0.6, 0.32, c); const T = b.face('U', -0.66, 0.744, 0.31); T.rect(0, 0, 1.32, 0.16, C.paper); for (let i = 1; i < 22; i++) { T.line([[i * 0.06, 0], [i * 0.06, 0.16]], 0.006, C.lead); if (![2, 6].includes(i % 7)) T.rect(i * 0.06 - 0.015, 0.06, i * 0.06 + 0.015, 0.16, C.black, { l: 3 }); } b.face('S', -0.72, 0, 0.05, id).rect(0.12, 0.8, 0.62, 1.1, dim(c, 1.1)).rect(0.82, 0.8, 1.32, 1.1, dim(c, 1.1)).rect(0.5, 0.78, 0.94, 1.06, C.paper, { l: 2 }); b.put('stool', 0, 0.78, 0, { h: 0.48 }); },
  mannequin(b, { c = C.rose }) { b.hull(-0.18, 0, -0.18, 0.18, 1.5, 0.18); for (let i = 0; i < 3; i++) b.beam(Math.cos(i * 2.1) * 0.24, 0, Math.sin(i * 2.1) * 0.24, 0, 0.2, 0, 0.03, 0.03, C.woodD); b.tube(0, 0.15, 0, 0, 0.85, 0, 0.02, C.woodD, { n: 5 }); b.tube(0, 0.82, 0, 0, 1.08, 0, 0.17, c, { n: 10, r1: 0.12 }); b.tube(0, 1.08, 0, 0, 1.36, 0, 0.12, c, { n: 10, r1: 0.18 }); b.tube(0, 1.36, 0, 0, 1.45, 0, 0.18, c, { n: 10, r1: 0.06 }); b.ball(0, 1.5, 0, 0.05, C.woodD, { n: 6, m: 4 }); },
  plant(b, { h = 1.1, c = C.green, pot = C.tile, big }) {
    const r = big ? 0.22 : 0.15; b.cyl(0, 0, 0, r * 1.7, r * 0.75, ['tile', pot], { r1: r, n: 10, top: C.earth });
    for (let i = 0; i < (big ? 11 : 8); i++) { const a = i * 2.4 + b.rng.range(-0.3, 0.3), k = h * b.rng.range(0.55, 1), o = b.rng.range(0.16, 0.34) * (big ? 1.4 : 1), id = b.nid(), nx = -Math.sin(a), nz = Math.cos(a), w = big ? 0.085 : 0.055, y0 = r * 1.6; const m = [Math.cos(a) * o * 0.5, y0 + (k - y0) * 0.72, Math.sin(a) * o * 0.5], e = [Math.cos(a) * o * 1.3, y0 + (k - y0) * 0.86, Math.sin(a) * o * 1.3], n = [Math.cos(a) * -0.45, 0.9, Math.sin(a) * -0.45]; b.beam(0, y0, 0, m[0] * 0.8, m[1] * 0.96, m[2] * 0.8, 0.012, 0.012, C.moss, { caps: false }); const q = [[m[0] * 0.5, m[1] * 0.9, m[2] * 0.5], [m[0] + nx * w, m[1], m[2] + nz * w], e, [m[0] - nx * w, m[1], m[2] - nz * w]]; b._fan(q, n, c, id); b._fan(q, [-n[0], -n[1], -n[2]], dim(c, 0.85), id); }
  },
  barrel(b, { c = C.blue, h = 0.9, r = 0.3 }) { const id = b.cyl(0, 0, 0, h, r, ['metal', c], { n: 14, top: dim(c, 0.9) }); for (const y of [0.32, 0.64]) b.tube(0, h * y, 0, 0, h * y + 0.03, 0, r + 0.012, dim(c, 0.86), { n: 14, id: b.kin(id, 1) }); b.face('U', 0, h, 0).ell(r * 0.45, 0, 0.04, 0.04, C.iron, { n: 7 }); },
  bin(b, { c = C.slate }) { const id = b.cyl(0, 0, 0.02, 0.82, 0.24, ['metal', c], { r1: 0.28, n: 12, caps: false }); b.tube(0, 0.82, 0, 0, 0.87, 0, 0.31, dim(c, 1.1), { n: 12 }); b.tube(0, 0.87, 0, 0, 0.95, 0, 0.29, dim(c, 1.1), { n: 12, r1: 0.06 }); b.tube(0, 0.42, 0, 0, 0.45, 0, 0.27, dim(c, 0.9), { n: 12, id: b.kin(id, 1), caps: false }); b.tube(-0.07, 0.97, 0, 0.07, 0.97, 0, 0.014, C.iron, { n: 5 }); },
  dumpster(b, { c = C.green }) { const id = b.box(-0.68, 0.14, -0.5, 0.68, 1.1, 0.5, 'metal', { c, j: 0.006, under: true }); b.hull(-0.68, 0, -0.5, 0.68, 0.14, 0.5); b.prism([[-0.55, 1.1], [0.55, 1.1], [0.5, 1.18], [-0.45, 1.3]], -0.7, 0.7, dim(c, 0.9)); b.col(-0.68, 1.1, -0.5, 0.68, 1.2, 0.45, 'metal'); for (const x of [-0.55, 0.55]) for (const z of [-0.38, 0.38]) b.tube(x - 0.03, 0.07, z, x + 0.03, 0.07, z, 0.07, C.black, { n: 8 }); const F = b.face('S', -0.68, 0.14, 0.507, id); for (let i = 1; i < 5; i++) F.rect(i * 0.27 - 0.03, 0.06, i * 0.27 + 0.03, 0.84, dim(c, 0.92)); F.text('SZKŁO', 0.68, 0.5, 0.15, C.paper, { mid: true, l: 3, id: b.nid() }); },
  /** Small hatchback, length along z. */
  car(b, { c = C.orange, flat }) {
    const id = b.nid(), g = dim(c, 0.9);
    b.hull(-0.72, 0, -1.72, 0.72, 0.8, 1.74, 'metal'); b.col(-0.72, 0.26, -1.72, 0.72, 0.78, 1.74, 'metal', NW); for (const [p, q, h] of [[-1.5, -1.3, 1.1], [-1.3, 0.1, 1.34], [0.1, 0.36, 1.16], [0.36, 0.6, 0.96]]) b.col(-0.62, 0.78, p, 0.62, h, q, 'metal');
    b.prism([[-1.74, 0.3], [-1.8, 0.55], [-1.7, 0.82], [0.95, 0.84], [1.66, 0.74], [1.8, 0.56], [1.76, 0.3]], -0.73, 0.73, c, { id });
    b.prism([[-1.62, 0.82], [-1.26, 1.34], [0.05, 1.38], [0.72, 0.83]], -0.64, 0.64, c, { id: b.kin(id, 1), faces: [C.glass, c, C.glass, c] });
    for (const s of [-1, 1]) {
      const F = b.face(s > 0 ? 'E' : 'W', s * 0.645, 0, 0), k = -s;                      // u runs towards -z on the right side
      F.poly([[k * 0.52, 0.9], [k * 0.02, 1.3], [k * -0.42, 1.29], [k * -0.42, 0.9]], C.glass); F.poly([[k * -0.5, 0.9], [k * -0.5, 1.28], [k * -1.2, 1.27], [k * -1.44, 0.9]], C.glass);
      const D = b.face(s > 0 ? 'E' : 'W', s * 0.732, 0, 0, id); D.line([[k * 0.6, 0.8], [k * 0.55, 0.36], [k * -0.4, 0.36], [k * -0.46, 0.8]], 0.012).rect(k * -0.36 - 0.06, 0.66, k * -0.36 + 0.06, 0.69, C.iron).line([[k * 1.5, 0.6], [k * -1.6, 0.6]], 0.012, g);
      for (const z of [-1.12, 1.14]) { D.ell(k * z, 0.3, 0.33, 0.3, C.black, { n: 14, l: 2 }); b.tube(s * 0.58, 0.27, z, s * 0.745, 0.27, z, 0.27, C.black, { n: 14, c2: C.black }); b.face(s > 0 ? 'E' : 'W', s * 0.748, 0.27, z).ell(0, 0, 0.15, 0.15, C.ash, { n: 12 }).ell(0, 0, 0.05, 0.05, C.iron, { n: 8, l: 2 }); }
      b.vis(s * 0.64, 0.86, 0.62, s * 0.8, 0.95, 0.68, C.black, { under: true });
    }
    for (const [z, k] of [[1.76, 1], [-1.78, -1]]) { b.vis(-0.74, 0.32, z, 0.74, 0.44, z + k * 0.09, C.ash, { under: true }); const F = b.face(k > 0 ? 'S' : 'N', 0, 0, z + k * 0.045); for (const u of [-0.5, 0.5]) if (k > 0) F.ell(u, 0.6, 0.11, 0.1, C.iron, { n: 12 }).ell(u, 0.6, 0.085, 0.078, C.light, { n: 12, l: 2 }); else F.rect(u - 0.12, 0.52, u + 0.12, 0.68, C.red); F.rect(-0.22, 0.46, 0.22, 0.56, C.paper).text(k > 0 ? 'GRF 2B' : 'GRF 2B', 0, 0.485, 0.05, C.lead, { mid: true, l: 2 }); }
    b.beam(-0.3, 0.85, 0.75, 0.1, 1.02, 0.52, 0.015, 0.015, C.black); b.beam(0.15, 0.85, 0.75, 0.5, 1.02, 0.52, 0.015, 0.015, C.black);
    if (flat) b.put('carton', 0, -0.6, 8, { y: 1.35, w: 0.8, h: 0.24, d: 0.6, c: C.woodD, deco: true });
  },
  /** Box lorry, length along z, cab at +z; the cargo box is open at the back (-z) and can be entered. */
  truck(b, { c = C.teal, word = 'GAZETA' }) {
    const id = b.nid(), k = C.paper;
    b.hull(-1.05, 0, -2.9, 1.05, 0.85, 3.0, 'metal'); b.col(-0.5, 0.45, -2.9, 0.5, 0.85, 3.0, 'metal', NW); b.vis(-0.5, 0.45, -2.9, 0.5, 0.8, 1.4, C.iron, { under: true });
    b.box(-1.15, 0.85, -2.9, 1.15, 1.0, 1.35, 'wood', { c: C.woodD, under: true }); b.box(-1.15, 1.0, -2.9, -1.09, 3.05, 1.35, 'metal', { c: k, id }); b.box(1.09, 1.0, -2.9, 1.15, 3.05, 1.35, 'metal', { c: k, id }); b.box(-1.09, 1.0, 1.29, 1.09, 3.05, 1.35, 'metal', { c: k, id }); b.box(-1.15, 3.05, -2.9, 1.15, 3.12, 1.35, 'metal', { c: k, id, under: true });
    for (const s of [-1, 1]) { const F = b.face(s > 0 ? 'E' : 'W', s * 1.15, 1.0, s > 0 ? 1.35 : -2.9, id); F.rect(0, 0, 4.25, 0.22, c).rect(0, 1.83, 4.25, 2.05, c).text(word, 2.12, 0.72, 0.5, c, { mid: true, w: 0.075 }); for (const z of [-1.9, 2.1]) { b.tube(s * 0.78, 0.45, z, s * 1.08, 0.45, z, 0.45, C.black, { n: 16 }); b.face(s > 0 ? 'E' : 'W', s * 1.083, 0.45, z).ell(0, 0, 0.24, 0.24, C.ash, { n: 12 }).ell(0, 0, 0.08, 0.08, C.iron, { n: 8, l: 2 }); } }
    for (const [q, h] of [[2.78, 2.3], [2.92, 1.85], [3.06, 1.35]]) b.col(-1.05, 0.5, 1.5, 1.05, h, q, 'metal'); b.prism([[1.5, 0.5], [3.05, 0.5], [3.08, 1.25], [2.75, 2.25], [1.5, 2.35]], -1.06, 1.06, c, { faces: [c, c, C.glass, c, c] });
    for (const s of [-1, 1]) { const F = b.face(s > 0 ? 'E' : 'W', s * 1.063, 0, 0), q = -s; F.poly([[q * 1.85, 1.35], [q * 1.85, 2.15], [q * 2.6, 2.1], [q * 2.85, 1.35]], C.glass).line([[q * 1.75, 0.7], [q * 1.75, 2.2]], 0.014).rect(q * 1.95 - 0.07, 1.15, q * 1.95 + 0.07, 1.19, C.iron); }
    const F = b.face('S', -1.06, 0, 3.075); for (const u of [0.25, 1.87]) F.ell(u, 0.85, 0.15, 0.15, C.iron, { n: 12 }).ell(u, 0.85, 0.12, 0.12, C.light, { n: 12, l: 2 }); for (let i = 0; i < 4; i++) F.rect(0.6, 0.7 + i * 0.1, 1.52, 0.75 + i * 0.1, C.black); b.vis(-1.1, 0.42, 3.0, 1.1, 0.6, 3.16, C.ash, { under: true });
  },
  paperroll(b, { r = 0.55, h = 1.25, c = C.paper }) { const id = b.cyl(0, 0, 0, h, r, ['wood', c], { n: 18, top: dim(c, 0.97) }), T = b.face('U', 0, h, 0, id); for (const k of [0.8, 0.55, 0.33]) T.loop(0, 0, r * k, r * k, 0.01, C.ash, { n: 14 }); T.ell(0, 0, 0.08, 0.08, C.woodD, { n: 10 }).ell(0, 0, 0.05, 0.05, C.black, { n: 8, l: 2 }); b.tube(0, h * 0.42, 0, 0, h * 0.5, 0, r + 0.004, C.blue, { n: 18, caps: false }); },
  /** Roll lying along x. */
  paperlog(b, { r = 0.5, w = 1.3, c = C.paper }) {
    const x = w / 2; b.hull(-x, 0, -r, x, r * 2, r); for (const [a, k] of [[1, 0.4], [0.4, 1], [0.73, 0.73]]) b.col(-x, r - r * k, -r * a, x, r + r * k, r * a, 'wood', NW);
    const id = b.tube(-x, r, 0, x, r, 0, r, c, { n: 18 }); for (const s of [-1, 1]) { const F = b.face(s > 0 ? 'E' : 'W', s * x, r, 0, id); for (const k of [0.78, 0.5]) F.loop(0, 0, r * k, r * k, 0.01, C.ash, { n: 14 }); F.ell(0, 0, 0.08, 0.08, C.black, { n: 10 }); b.vis(s * (x - 0.2) - 0.05, 0, -r * 0.75, s * (x - 0.2) + 0.05, 0.1, -r * 0.45, C.woodD); b.vis(s * (x - 0.2) - 0.05, 0, r * 0.45, s * (x - 0.2) + 0.05, 0.1, r * 0.75, C.woodD); }
  },
  pallet(b, { w = 1.2, d = 0.9, h = 0.95, c = C.paper, kind = 'paper' }) {
    const x = w / 2, z = d / 2; for (let i = 0; i < 3; i++) b.vis(-x, 0, -z + (i * (d - 0.1)) / 2, x, 0.09, -z + 0.1 + (i * (d - 0.1)) / 2, C.woodD); b.vis(-x, 0.09, -z, x, 0.12, z, C.wood, { under: true }); b.col(-x, 0, -z, x, 0.12, z, 'wood');
    if (kind === 'paper') { const n = Math.max(1, Math.round((h - 0.12) / 0.27)), s = (h - 0.12) / n; for (let i = 0; i < n; i++) for (const k of [-1, 1]) { const j = b.rng.range(-0.015, 0.015); b.box(k < 0 ? -x + 0.03 : 0.012, 0.12 + i * s, -z + 0.03 + j, k < 0 ? -0.012 : x - 0.03, 0.12 + (i + 1) * s - 0.012, z - 0.03 + j, 'wood', { c: b.tint(c, 0.03), j: 0.005 }); b.face('S', k < 0 ? -x + 0.03 : 0.012, 0.12 + i * s, z - 0.024 + j).rect(0.2, 0.05, 0.34, s - 0.06, i & 1 ? C.blue : C.straw); } } else if (kind === 'bricks') { const id = b.box(-x + 0.05, 0.12, -z + 0.05, x - 0.05, h, z - 0.05, 'brick', { c: C.brick }); for (const [dir, ox, oz, W] of [['S', -x + 0.05, z - 0.05, w - 0.1], ['N', x - 0.05, -z + 0.05, w - 0.1], ['E', x - 0.05, z - 0.05, d - 0.1], ['W', -x + 0.05, -z + 0.05, d - 0.1]]) { const F = b.face(dir, ox, 0.12, oz, id), q = 0.09; for (let v = 0; v < h - 0.2; v += q) for (let u = ((v / q) & 1) * 0.12; u < W - 0.05; u += 0.245) if (b.rng.next() < 0.62) F.rect(u + 0.006, v + 0.005, Math.min(W, u + 0.24), v + q - 0.006, dim(C.brick, b.rng.range(0.85, 1.07)), { id: b.kin(id, 1 + b.rng.int(0, 3)) }); } } else b.put('crate', 0, 0, 0, { y: 0.12, w: w - 0.1, d: d - 0.1, h: h - 0.12 });
  },
  sacks(b, { c = C.sand, n = 2 }) { b.col(-0.55, 0, -0.32, 0.55, 0.26 * n, 0.32, 'dirt'); for (let k = 0; k < n; k++) for (const s of k & 1 ? [-0.22, 0.24] : [-0.3, 0.3]) b.ball(s, 0.13 + k * 0.25, 0, 0.31, b.tint(c, 0.05), { n: 9, m: 4, sy: 0.46, sz: 1.02, bump: 0.12 }); },
  /** Sheet-fed printing press, about 5.6 x 1.9 x 1.9 m along x, feeder at -x. */
  press(b, { c = C.sage }) {
    const g = C.slate, l = dim(c, 1.08);
    b.box(-2.8, 0, -0.75, 2.8, 0.3, 0.75, 'metal', { c: g });
    for (const x of [-1.15, 0.45]) {
      b.box(x - 0.55, 0.3, -0.95, x + 0.55, 1.95, -0.65, 'metal', { c }); b.box(x - 0.55, 0.3, 0.65, x + 0.55, 1.95, 0.95, 'metal', { c }); b.box(x - 0.6, 1.95, -1.0, x + 0.6, 2.08, 1.0, 'metal', { c: l, under: true });
      b.col(x - 0.45, 0.3, -0.65, x + 0.45, 1.8, 0.65, 'metal');
      for (const [y, dx, r, q] of [[1.62, -0.18, 0.2, C.wine], [1.25, 0.12, 0.26, C.ash], [0.72, -0.1, 0.3, C.slate], [1.72, 0.26, 0.12, C.black]]) b.tube(x + dx, y, -0.65, x + dx, y, 0.65, r, q, { n: 14, caps: false });
      for (const s of [-1, 1]) { const F = b.face(s > 0 ? 'S' : 'N', x, 0.3, s * 0.95); F.rect(-0.42, 0.12, 0.42, 1.5, l).ell(0.1, 1.0, 0.25, 0.25, C.iron, { l: 2, n: 16 }).ell(0.1, 1.0, 0.1, 0.1, C.ash, { l: 3, n: 10 }).ell(-0.2, 0.55, 0.17, 0.17, C.iron, { l: 2, n: 14 }).ell(-0.2, 0.55, 0.06, 0.06, C.ash, { l: 3, n: 8 }); }
    }
    b.box(-0.6, 0.3, -0.5, -0.1, 1.05, 0.5, 'metal', { c: g });
    // Feeder table with a stack of sheets, delivery at the other end.
    b.box(-2.75, 0.3, -0.55, -1.7, 1.0, 0.55, 'wood', { c: C.paper, j: 0.004 }); b.vis(-2.8, 1.0, -0.6, -1.65, 1.03, 0.6, C.white, { under: true }); for (const z of [-0.62, 0.62]) b.vis(-2.78, 0.3, z - 0.03, -2.7, 1.55, z + 0.03, C.iron); b.vis(-2.78, 1.5, -0.65, -2.68, 1.56, 0.65, C.iron, { under: true });
    b.box(1.1, 0.3, -0.6, 2.75, 0.85, 0.6, 'metal', { c }); b.vis(1.2, 0.85, -0.5, 2.5, 0.99, 0.5, C.paper, { j: 0.006 }); b.face('U', 1.2, 0.998, 0.5).rect(0.1, 0.1, 0.6, 0.9, C.white).text('GRAFIT', 0.35, 0.72, 0.075, C.black, { mid: true, l: 3 }).rect(0.15, 0.4, 0.33, 0.66, C.ash, { l: 2 }).line([[0.37, 0.62], [0.55, 0.62]], 0.01).line([[0.37, 0.56], [0.55, 0.56]], 0.01).line([[0.37, 0.5], [0.52, 0.5]], 0.01).line([[0.15, 0.3], [0.55, 0.3]], 0.01).line([[0.15, 0.24], [0.5, 0.24]], 0.01);
    b.box(2.0, 0.85, 0.62, 2.5, 1.35, 0.78, 'metal', { c: g, under: true }); b.face('S', 2.0, 0.85, 0.78).ell(0.12, 0.35, 0.045, 0.045, C.green, { n: 9 }).ell(0.25, 0.35, 0.045, 0.045, C.red, { n: 9 }).ell(0.38, 0.35, 0.045, 0.045, C.straw, { n: 9 }).rect(0.08, 0.08, 0.42, 0.22, C.paper).line([[0.12, 0.12], [0.24, 0.19], [0.38, 0.13]], 0.01, C.red, { l: 3 });
  },
  /** Compositor's cabinet: a sloped type case on shallow drawers. */
  typecase(b, { c = C.wood }) { const id = b.box(-0.5, 0, -0.35, 0.5, 0.95, 0.35, 'wood', { c }), F = b.face('S', -0.5, 0, 0.35, id); for (let i = 0; i < 8; i++) F.rect(0.04, 0.06 + i * 0.108, 0.96, 0.155 + i * 0.108, dim(c, 1.05)).rect(0.42, 0.09 + i * 0.108, 0.58, 0.125 + i * 0.108, C.straw, { l: 2 }); b.prism([[-0.34, 0.95], [0.34, 0.95], [0.34, 1.0], [-0.34, 1.22]], -0.5, 0.5, C.woodL); for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) { const z0 = -0.28 + k * 0.2, y = (z) => 1.0 + ((0.34 - z) / 0.68) * 0.22 + 0.004, x0 = -0.45 + i * 0.152; b._fan([[x0, y(z0), z0], [x0 + 0.135, y(z0), z0], [x0 + 0.135, y(z0 + 0.17), z0 + 0.17], [x0, y(z0 + 0.17), z0 + 0.17]], [0, 0.95, 0.31], (i + k) % 3 ? C.slate : C.woodD, b.nid()); } },
  workbench(b, { w = 1.8, c = C.woodD }) { const x = w / 2, id = b.nid(); b.hull(-x, 0, -0.33, x, 0.88, 0.33); part(b, -x, 0.8, -0.33, x, 0.88, 0.33, 'wood', { c, id, under: true }); part(b, -x + 0.05, 0.3, -0.28, x - 0.05, 0.34, 0.28, 'wood', { c, id, under: true }); part(b, -x + 0.03, 0, -0.3, -x + 0.12, 0.8, 0.3, 'wood', { c, id }); part(b, x - 0.12, 0, -0.3, x - 0.03, 0.8, 0.3, 'wood', { c, id }); part(b, -x + 0.12, 0.34, -0.25, -0.05, 0.62, 0.2, 'wood', { c: C.red }); b.vis(x - 0.4, 0.88, 0.05, x - 0.2, 1.05, 0.3, C.iron); b.tube(x - 0.3, 0.97, 0.3, x - 0.3, 0.97, 0.44, 0.02, C.ash, { n: 6 }); b.vis(-0.35, 0.88, -0.1, -0.05, 0.98, 0.08, C.blue); b.beam(-0.7, 0.9, 0.1, -0.42, 0.9, 0.2, 0.03, 0.02, C.woodL); b.vis(-0.75, 0.88, 0.04, -0.66, 0.93, 0.14, C.iron); },
  toolwall(b, { w = 1.4 }) { const F = b.face('S', -w / 2, 0, 0); F.rect(0, 0, w, 0.8, C.woodL); for (let i = 0; i < 5; i++) { const u = 0.15 + i * (w - 0.3) / 4; F.rect(u - 0.015, 0.2, u + 0.015, 0.55, i & 1 ? C.woodD : C.red, { l: 2 }).rect(u - 0.06 + (i % 3) * 0.02, 0.55, u + 0.06, 0.63, C.iron, { l: 2 }); } },
  tyres(b, { n = 3 }) { b.cyl(0, 0, 0, n * 0.19, 0.31, ['carpet', C.black], { n: 14, caps: false }); for (let i = 0; i < n; i++) b.tube(b.rng.range(-0.02, 0.02), i * 0.19 + 0.01, 0, 0, i * 0.19 + 0.18, 0, 0.315, C.lead, { n: 14, c2: C.black }); b.face('U', 0, n * 0.19 - 0.008, 0).ell(0, 0, 0.18, 0.18, C.black, { n: 12, l: 2 }); },
  bicycle(b, { c = C.red }) { b.hull(-0.07, 0, -0.8, 0.07, 0.95, 0.82, 'metal'); const t = (a, d, e, f, r = 0.014, k = c) => b.tube(0, a, d, 0, e, f, r, k, { n: 5 }); for (const z of [-0.5, 0.52]) { for (let i = 0; i < 14; i++) { const p = (i / 14) * TAU, q = ((i + 1) / 14) * TAU; b.beam(0, 0.33 + Math.sin(p) * 0.31, z + Math.cos(p) * 0.31, 0, 0.33 + Math.sin(q) * 0.31, z + Math.cos(q) * 0.31, 0.03, 0.03, C.black, { caps: false }); } for (let i = 0; i < 5; i++) { const p = (i / 5) * Math.PI; b.beam(0, 0.33 + Math.sin(p) * 0.3, z + Math.cos(p) * 0.3, 0, 0.33 - Math.sin(p) * 0.3, z - Math.cos(p) * 0.3, 0.006, 0.006, C.ash, { caps: false }); } } t(0.33, -0.5, 0.35, 0); t(0.33, -0.5, 0.82, -0.18); t(0.35, 0, 0.8, -0.17); t(0.35, 0, 0.78, 0.36); t(0.8, -0.17, 0.82, 0.36); t(0.33, 0.52, 0.95, 0.34); b.vis(-0.05, 0.9, -0.32, 0.05, 0.96, -0.06, C.woodD, { under: true }); t(0.8, -0.17, 0.92, -0.19, 0.012, C.iron); b.tube(-0.24, 1.0, 0.3, 0.24, 1.0, 0.3, 0.013, C.iron, { n: 5 }); },
  ladder(b, { h = 2.6, lean = 0.7, w = 0.42 }) { const id = b.nid(); { const n = Math.ceil(Math.abs(lean) / 0.08); for (let i = 0; i < n; i++) { const a = lean * (1 - i / n), c = lean * (1 - (i + 1) / n); b.hull(-w / 2, (h * i) / n, Math.min(a, c), w / 2, (h * (i + 1)) / n, Math.max(a, c)); } } for (const s of [-1, 1]) b.beam(s * w / 2, 0, lean, s * w / 2, h, 0, 0.045, 0.07, C.woodL, { id }); for (let i = 1; i < h / 0.3; i++) { const k = (i * 0.3) / h; b.beam(-w / 2, i * 0.3, lean * (1 - k), w / 2, i * 0.3, lean * (1 - k), 0.03, 0.03, C.wood, { caps: false }); } },
  trunk(b, { w = 0.95, h = 0.5, d = 0.5, c = C.wine }) { const id = b.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, 'wood', { c, j: 0.005 }), F = b.face('S', -w / 2, 0, d / 2 + 0.006, id); F.rect(0, h * 0.62, w, h * 0.68, C.black).rect(w * 0.18, 0, w * 0.24, h, C.straw, { l: 2 }).rect(w * 0.76, 0, w * 0.82, h, C.straw, { l: 2 }).rect(w * 0.45, h * 0.52, w * 0.55, h * 0.74, C.iron, { l: 3 }); },
  suitcases(b) { b.col(-0.35, 0, -0.12, 0.38, 0.5, 0.18, 'wood'); b.vis(-0.35, 0, -0.1, 0.36, 0.48, 0.05, C.earth, { j: 0.008 }); b.tube(-0.08, 0.5, -0.02, 0.1, 0.5, -0.02, 0.015, C.black, { n: 5 }); b.vis(-0.22, 0, 0.07, 0.38, 0.38, 0.2, C.teal, { j: 0.008 }); b.face('S', -0.22, 0, 0.209).rect(0.08, 0, 0.11, 0.38, C.straw).rect(0.49, 0, 0.52, 0.38, C.straw).ell(0.3, 0.2, 0.07, 0.05, C.paper, { n: 9 }); },
  pram(b) { b.hull(-0.3, 0, -0.45, 0.3, 0.8, 0.45); b.prism([[-0.4, 0.75], [-0.3, 0.42], [0.3, 0.42], [0.42, 0.75]], -0.24, 0.24, C.navy); b.prism([[-0.4, 0.75], [-0.42, 1.0], [-0.25, 1.12], [-0.02, 1.08], [0, 0.75]], -0.25, 0.25, dim(C.navy, 1.15)); for (const s of [-1, 1]) for (const z of [-0.32, 0.32]) b.face(s > 0 ? 'E' : 'W', s * 0.26, 0.2, z).ell(0, 0, 0.2, 0.2, C.black, { n: 14 }).ell(0, 0, 0.16, 0.16, C.paper, { n: 14, l: 2 }).line([[-0.16, 0], [0.16, 0]], 0.01, C.black, { l: 3 }).line([[0, -0.16], [0, 0.16]], 0.01, C.black, { l: 3 }); b.beam(-0.22, 0.75, -0.4, -0.22, 0.98, -0.7, 0.02, 0.02, C.iron); b.beam(0.22, 0.75, -0.4, 0.22, 0.98, -0.7, 0.02, 0.02, C.iron); b.beam(-0.24, 0.98, -0.7, 0.24, 0.98, -0.7, 0.03, 0.03, C.woodD); },
  gramophone(b) { b.vis(-0.2, 0, -0.2, 0.2, 0.18, 0.2, C.woodD, { j: 0.004 }); b.tube(0, 0.18, 0, 0, 0.2, 0, 0.17, C.black, { n: 14 }); b.tube(0, 0.2, -0.17, 0, 0.45, -0.2, 0.02, C.straw, { n: 6 }); b.tube(0, 0.45, -0.2, 0, 0.62, 0.12, 0.03, C.straw, { n: 10, r1: 0.24, c2: C.woodD }); },
  /** Heap of coal with a shovel stuck in it; low cover. */
  coal(b, { w = 1.8, d = 1.2 }) {
    b.col(-w * 0.52, 0, -d * 0.52, w * 0.52, 0.17, d * 0.52, 'dirt'); b.col(-w * 0.42, 0, -d * 0.42, w * 0.42, 0.34, d * 0.42, 'dirt'); b.col(-w * 0.25, 0.34, -d * 0.25, w * 0.25, 0.62, d * 0.25, 'dirt');
    b.ball(0, 0.02, 0, 0.62, C.black, { n: 11, m: 6, sx: w * 0.86, sz: d * 0.86, bump: 0.22, low: 0 });
    for (let i = 0; i < 16; i++) { const a = b.rng.range(0, TAU), q = b.rng.range(0.75, 1.1), s = b.rng.range(0.05, 0.1), x = Math.cos(a) * w * 0.5 * q, z = Math.sin(a) * d * 0.5 * q; b.vis(x - s, 0, z - s, x + s, s * 1.4, z + s, b.rng.next() < 0.5 ? C.lead : C.black, { j: 0.02 }); }
    b.beam(0.25, 0.45, 0.1, 0.62, 1.3, 0.32, 0.035, 0.035, C.wood); b.beam(0.5, 1.33, 0.32, 0.74, 1.27, 0.32, 0.035, 0.035, C.wood);
  },
  /**
   * Garden arbour overgrown with vine: open towards +z and -z, boarded to waist height at the sides, leaves above.
   * w along x, d along z. Table and benches stand inside.
   */
  arbor(b, { w = 3.4, d = 3.6 }) {
    const x = w / 2, z = d / 2, r = b.rng, wd = C.woodL, dk = C.woodD;
    b.vis(-x + 0.05, 0, -z + 0.05, x - 0.05, 0.012, z - 0.05, C.sand); const G = b.face('U', 0, 0.012, 0); for (let i = 1; i < 8; i++) G.line([[-x + 0.1, -z + (i * d) / 8], [x - 0.1, -z + (i * d) / 8]], 0.012, C.earth);
    for (const i of [-1, 1]) for (const k of [-1, 0, 1]) b.box(i * x - 0.05, 0, k * z - 0.05, i * x + 0.05, 2.45, k * z + 0.05, 'wood', { c: dk });
    for (const i of [-1, 1]) {
      const id = b.box(i * x - 0.03, 0.06, -z + 0.05, i * x + 0.03, 0.98, z - 0.05, 'wood', { c: wd, under: true }); b.box(i * x - 0.06, 0.98, -z, i * x + 0.06, 1.04, z, 'wood', { c: dk, under: true });
      for (const s of [-1, 1]) { const F = b.face(s > 0 ? 'E' : 'W', i * x + s * 0.03, 0, 0, id); for (let q = 1; q < 17; q++) F.line([[-z + (q * d) / 17, 0.08], [-z + (q * d) / 17, 0.96]], 0.014, dim(wd, 0.6)); }
      // Trellis: laths both ways, then the vine on its rear half.
      for (let q = 0; q < 8; q++) for (const s of [-1, 1]) { const a = -z + 0.1 + (q * (d - 0.2)) / 7, e = Math.min(z - 0.05, Math.max(-z + 0.05, a + s * 1.25)), k = Math.abs(e - a) / 1.25; if (k > 0.1) b.beam(i * x + s * 0.012, 1.05, a, i * x + s * 0.012, 1.05 + 1.25 * k, e, 0.012, 0.03, wd, { caps: false }); }
      const f = i > 0 ? -1 : 1; b.col(i * x - 0.05, 1.04, f > 0 ? 0.1 : -z + 0.05, i * x + 0.05, 2.35, f > 0 ? z - 0.05 : -0.1, 'dirt', { walk: false, bullets: false, sight: true });
      for (let q = 0; q < 11; q++) { const zz = f * r.range(0.15, z - 0.05), yy = r.range(1.12, 2.35); b.ball(i * x, yy, zz, r.range(0.24, 0.36), b.tint(C.green, 0.09), { n: 7, m: 4, sx: 0.42, bump: 0.5 }); }
      for (let q = 0; q < 5; q++) b.ball(i * x, r.range(1.9, 2.4), -f * r.range(0.3, z), r.range(0.14, 0.24), b.tint(C.sage, 0.09), { n: 6, m: 4, sx: 0.5, bump: 0.5 });
    }
    for (const k of [-1, 1]) b.vis(-x - 0.15, 2.32, k * z - 0.05, x + 0.15, 2.45, k * z + 0.05, dk, { under: true });
    for (let i = 0; i < 7; i++) b.vis(-x - 0.1 + (i * w) / 6.2, 2.45, -z - 0.25, -x - 0.02 + (i * w) / 6.2, 2.53, z + 0.25, wd, { under: true });
    b.col(-x, 2.4, -z, x, 2.7, z, 'wood');
    for (let i = 0; i < 22; i++) b.ball(r.range(-x - 0.1, x + 0.1), 2.62, r.range(-z - 0.15, z + 0.15), r.range(0.36, 0.58), b.tint(i % 3 ? C.green : C.sage, 0.09), { n: 8, m: 4, sy: 0.42, bump: 0.45 });
    for (let i = 0; i < 9; i++) { const gx = r.range(-x + 0.25, x - 0.25), gz = (i & 1 ? 1 : -1) * r.range(z * 0.55, z + 0.12); b.tube(gx, 2.42, gz, gx, 2.12, gz, 0.085, C.violet, { n: 6, r1: 0.02 }); }
    // Dominoes on the table.
    b.put('table', 0, 0, 0, { w: 0.8, d: 1.5, c: wd }); for (let i = 0; i < 6; i++) b.vis(-0.25 + i * 0.075, 0.76, -0.2 + (i % 3) * 0.05, -0.215 + i * 0.075, 0.78, -0.12 + (i % 3) * 0.05, C.paper, { j: 0.003 });
    b.tube(0.2, 0.76, 0.35, 0.2, 0.86, 0.35, 0.04, C.white, { n: 8, c2: C.woodD });
    for (const s of [-1, 1]) { b.box(s * 0.86 - 0.15, 0.4, -0.75, s * 0.86 + 0.15, 0.45, 0.75, 'wood', { c: wd, under: true, walk: false }); b.hull(s * 0.86 - 0.15, 0, -0.75, s * 0.86 + 0.15, 0.45, 0.75); for (const k of [-0.6, 0.6]) b.vis(s * 0.86 - 0.12, 0, k - 0.04, s * 0.86 + 0.12, 0.4, k + 0.04, dk); }
  },
  /** Glazed lantern over a studio: brick kerb to waist height, pitched glass above. w along x. */
  lantern(b, { w = 3.6, d = 1.7, h = 0.85, c = C.ochre }) {
    const x = w / 2, z = d / 2, t = h + 0.62, n = Math.round(w / 0.6); b.box(-x, 0, -z, x, h, z, 'brick', { c }); b.vis(-x - 0.06, h, -z - 0.06, x + 0.06, h + 0.07, z + 0.06, C.ash, { under: true });
    const s = Math.hypot(z, t - h), N = [0, z / s, (t - h) / s];
    for (const k of [1, -1]) { b.glass(0, 0, 0, 0, 0, 0, { solid: false, n: [0, N[1], k * N[2]], quad: [[-x, h + 0.07, k * z], [x, h + 0.07, k * z], [x, t, 0], [-x, t, 0]] }); for (let i = 0; i <= n; i++) b.beam(-x + (i * w) / n, h + 0.07, k * z, -x + (i * w) / n, t, 0, 0.045, 0.05, C.white, { caps: false }); }
    for (const k of [1, -1]) b.glass(0, 0, 0, 0, 0, 0, { solid: false, n: [k, 0, 0], quad: [[k * x, h + 0.07, -z], [k * x, h + 0.07, z], [k * x, t, 0], [k * x, t, 0]] });
    b.beam(-x, t, 0, x, t, 0, 0.08, 0.06, C.white);
    for (let i = 0; i < 3; i++) b.col(-x, h + i * 0.21, -z * (1 - i * 0.33), x, h + (i + 1) * 0.21, z * (1 - i * 0.33), 'glass', { walk: true, bullets: true, sight: false });
  },
  /** Deckchair. */
  deckchair(b, { c = C.red }) {
    b.hull(-0.28, 0, -0.5, 0.28, 0.42, 0.5); for (const s of [-1, 1]) { b.beam(s * 0.27, 0, 0.5, s * 0.27, 0.95, -0.52, 0.035, 0.045, C.wood); b.beam(s * 0.23, 0, -0.42, s * 0.23, 0.42, 0.42, 0.035, 0.045, C.wood); }
    const id = b.nid(), P = [[0.36, 0.42], [0.3, 0.12], [0.24, -0.14], [0.52, -0.33], [0.88, -0.48]]; for (let i = 0; i < 4; i++) { const [y0, z0] = P[i], [y1, z1] = P[i + 1], l = Math.hypot(y1 - y0, z1 - z0), n = [0, Math.abs(z1 - z0) / l, (y1 - y0) / l]; for (let q = 0; q < 4; q++) { const Q = [[-0.24 + q * 0.12, y0, z0], [-0.12 + q * 0.12, y0, z0], [-0.12 + q * 0.12, y1, z1], [-0.24 + q * 0.12, y1, z1]]; b._fan(Q, n, q & 1 ? C.paper : c, id); b._fan(Q, [0, -n[1], -n[2]], dim(c, 0.85), id); } }
  },
  /** Striped parasol. */
  parasol(b, { c = C.red }) {
    b.box(-0.2, 0, -0.2, 0.2, 0.12, 0.2, 'concrete', { c: C.ash }); b.tube(0, 0.1, 0, 0, 2.32, 0, 0.022, C.woodL, { n: 6 }); const n = 10;
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU, e = ((i + 1) / n) * TAU, m = (a + e) / 2, Q = [[Math.cos(a) * 1.15, 1.92, Math.sin(a) * 1.15], [Math.cos(e) * 1.15, 1.92, Math.sin(e) * 1.15], [0, 2.36, 0]], N = [Math.cos(m) * 0.36, 0.93, Math.sin(m) * 0.36], id = b.kin(77, i & 1); b._fan(Q, N, i & 1 ? C.paper : c, id); b._fan(Q, [-N[0], -N[1], -N[2]], i & 1 ? C.cream : dim(c, 0.9), id); }
  },
  /** Frame for beating carpets, the meeting point of every Polish yard. Bar along x. */
  trzepak(b, { w = 2.4, rug = C.wine }) {
    const x = w / 2, id = b.nid(); for (const s of [-1, 0, 1]) { b.tube(s * x, 0, 0, s * x, s ? 1.95 : 1.95, 0, 0.032, C.iron, { n: 8, id }); b.col(s * x - 0.04, 0, -0.04, s * x + 0.04, 1.95, 0.04, 'metal'); b.tube(s * x, 0, 0, s * x, 0.05, 0, 0.1, C.ash, { n: 8 }); }
    b.tube(-x, 1.95, 0, x, 1.95, 0, 0.032, C.iron, { n: 8, id }); b.tube(-x, 1.25, 0, 0, 1.25, 0, 0.026, C.iron, { n: 8, id }); b.hull(-x, 1.2, -0.03, 0, 1.28, 0.03, 'metal');
    if (rug) { b.col(0.12, 0.55, -0.05, x - 0.12, 2.0, 0.05, 'carpet'); b.cloth(0.12, 0.05, x - 0.12, 0.05, 0.55, 1.99, rug, { wave: 0.02 }); b.cloth(0.12, -0.05, x - 0.12, -0.05, 0.8, 1.99, rug, { wave: 0.02, solid: false }); b.beam(0.12, 1.99, 0, x - 0.12, 1.99, 0, 0.11, 0.02, rug); for (const [dir, z] of [['S', 0.085], ['N', -0.085]]) { const F = b.face(dir, dir === 'S' ? 0.12 : x - 0.12, 0, z), q = x - 0.24, l = dir === 'S' ? 0.62 : 0.87; F.rect(0.08, l, q - 0.08, 1.9, C.straw).rect(0.13, l + 0.05, q - 0.13, 1.85, rug, { l: 2 }).poly([[q / 2, l + 0.25], [q / 2 + 0.22, (l + 1.9) / 2], [q / 2, 1.68], [q / 2 - 0.22, (l + 1.9) / 2]], C.straw, { l: 3 }).poly([[q / 2, l + 0.4], [q / 2 + 0.12, (l + 1.9) / 2], [q / 2, 1.5], [q / 2 - 0.12, (l + 1.9) / 2]], C.navy, { l: 4 }); } }
  },
  bench(b, { w = 1.6, c = C.green }) { const x = w / 2, id = b.nid(); b.hull(-x, 0, -0.18, x, 0.45, 0.2); b.hull(-x, 0.45, -0.25, x, 0.88, -0.19); for (let i = 0; i < 3; i++) part(b, -x, 0.41, -0.2 + i * 0.145, x, 0.45, -0.08 + i * 0.145, 'wood', { c, id, under: true }); for (let i = 0; i < 2; i++) part(b, -x, 0.58 + i * 0.17, -0.25, x, 0.7 + i * 0.17, -0.21, 'wood', { c, id, under: true }); for (const s of [-1, 1]) { part(b, s * (x - 0.2) - 0.05, 0, -0.18, s * (x - 0.2) + 0.05, 0.41, 0.2, 'concrete', { c: C.ash }); b.vis(s * (x - 0.2) - 0.03, 0.41, -0.22, s * (x - 0.2) + 0.03, 0.9, -0.18, C.iron); } },
  tree(b, { h = 4.2, r = 0.19, c = C.sage, spread = 1.5 }) {
    const id = b.nid(), rg = b.rng; b.col(-r, 0, -r * 0.5, r, h, r * 0.5, 'wood'); b.col(-r * 0.5, 0, -r, r * 0.5, h, r, 'wood');
    b.tube(0, 0, 0, 0.03, h * 0.45, 0.02, r * 1.25, C.bark, { n: 9, r1: r * 0.95, id, caps: false }); b.tube(0.03, h * 0.45, 0.02, 0, h, 0, r * 0.95, C.bark, { n: 9, r1: r * 0.6, id, caps: false });
    for (let i = 0; i < 5; i++) { const a = i * 1.26 + rg.range(-0.2, 0.2), k = spread * rg.range(0.55, 0.75), y = h * rg.range(0.78, 0.95); b.tube(0, y - 0.35, 0, Math.cos(a) * k, y + 0.75, Math.sin(a) * k, 0.07, C.bark, { n: 5, r1: 0.03, caps: false }); b.ball(Math.cos(a) * k * 1.25, y + 1.1, Math.sin(a) * k * 1.25, spread * rg.range(0.5, 0.62), b.tint(c, 0.06), { n: 9, m: 5, sy: 0.8, bump: 0.3 }); }
    b.ball(0, h + 1.35, 0, spread * 0.8, b.tint(c, 0.05), { n: 10, m: 6, bump: 0.3, sy: 0.85 });
    for (let i = 0; i < 26; i++) { const a = rg.range(0, TAU), q = spread * rg.range(1.05, 1.35), y = h + rg.range(0.35, 1.5), s = 0.1, n = b.nid(), x = Math.cos(a) * q, z = Math.sin(a) * q, N = [Math.cos(a), 0, Math.sin(a)], P = [[x - N[2] * s, y, z + N[0] * s], [x, y - 0.05, z], [x + N[2] * s, y + 0.02, z - N[0] * s], [x, y + 0.07, z]]; b._fan(P, N, dim(c, rg.range(0.85, 1.12)), n); }
  },
  bush(b, { r = 0.6, c = C.green }) { b.ball(0, r * 0.62, 0, r, c, { n: 10, m: 6, bump: 0.32, sy: 0.75, low: 0 }); b.ball(r * 0.6, r * 0.4, r * 0.2, r * 0.6, dim(c, 1.08), { n: 8, m: 5, bump: 0.35, sy: 0.75 }); b.ball(-r * 0.55, r * 0.42, 0.1, r * 0.62, dim(c, 0.95), { n: 8, m: 5, bump: 0.35, sy: 0.75 }); },
  planter(b, { w = 1.4, d = 0.5, h = 0.42 }) { const x = w / 2, z = d / 2; b.box(-x, 0, -z, x, h, z, 'concrete', { c: C.grey, top: C.earth, j: 0.006 }); b.tiny = true; for (let i = 0; i < Math.round(w * 3.2); i++) { const px = b.rng.range(-x + 0.12, x - 0.12), pz = b.rng.range(-z + 0.12, z - 0.12), k = b.rng.range(0.18, 0.34); b.tuft(px, h, pz, k, C.green); b.ball(px, h + k, pz, 0.045, b.rng.pick([C.red, C.straw, C.violet, C.rose]), { n: 6, m: 4 }); } b.tiny = false; },
  pigeon(b, { c = C.ash }) { b.ball(0, 0.13, 0, 0.09, c, { n: 7, m: 5, sz: 1.5, sy: 0.85 }); b.ball(0, 0.235, 0.12, 0.045, dim(c, 0.85), { n: 6, m: 4 }); b.beam(0, 0.235, 0.16, 0, 0.225, 0.2, 0.014, 0.012, C.ochre); b.beam(0, 0.13, -0.1, 0, 0.12, -0.24, 0.07, 0.012, C.slate); for (const s of [-0.03, 0.03]) b.beam(s, 0, 0.02, s, 0.07, 0.01, 0.01, 0.01, C.red); },
  cat(b, { c = C.black }) { b.ball(0, 0.15, 0, 0.13, c, { n: 8, m: 5, sy: 1.15 }); b.ball(0, 0.35, 0.05, 0.08, c, { n: 8, m: 5 }); for (const s of [-1, 1]) b.tube(s * 0.045, 0.4, 0.04, s * 0.055, 0.47, 0.04, 0.025, c, { n: 4, r1: 0.003 }); b.tube(0, 0.03, -0.1, 0.16, 0.05, -0.18, 0.02, c, { n: 5 }); b.tube(0.16, 0.05, -0.18, 0.2, 0.2, -0.14, 0.018, c, { n: 5 }); },
  /** Brick chimney stack through a floor; h up to the roof. */
  chimney(b, { w = 1.2, d = 0.7, h = 3, c = C.brick, door = true }) { const id = b.box(-w / 2, 0, -d / 2, w / 2, h, d / 2, 'brick', { c }); for (const [dir, ox, oz, W] of [['S', -w / 2, d / 2, w], ['N', w / 2, -d / 2, w], ['E', w / 2, d / 2, d], ['W', -w / 2, -d / 2, d]]) b.bricks(b.face(dir, ox, 0, oz, id), 0.02, 0.05, W - 0.02, Math.min(h, 3.4) - 0.05, Math.round(W * Math.min(h, 3.4) * 1.5), c); if (door) b.face('S', -0.16, 0.35, d / 2, id).rect(0, 0, 0.32, 0.4, C.iron, { l: 3 }).rect(0.03, 0.03, 0.29, 0.37, C.slate, { l: 4 }).rect(0.24, 0.17, 0.27, 0.23, C.straw, { l: 5 }); },
  aerial(b, { h = 2.2 }) { b.tube(0, 0, 0, 0, h, 0, 0.02, C.iron, { n: 5 }); b.beam(-0.7, h - 0.15, 0, 0.7, h - 0.15, 0, 0.02, 0.02, C.iron); for (let i = 0; i < 6; i++) { const k = 0.16 + i * 0.035; b.beam(-0.6 + i * 0.24, h - 0.15, -k, -0.6 + i * 0.24, h - 0.15, k, 0.014, 0.014, C.iron); } },
  counter(b, { w = 2.4, d = 0.6, h = 1.05, c = C.wood, glass }) { const x = w / 2, z = d / 2, id = b.box(-x, 0, -z, x, h - 0.05, z, 'wood', { c }), F = b.face('S', -x, 0, z, id), n = Math.round(w / 0.6); b.box(-x - 0.04, h - 0.05, -z - 0.03, x + 0.04, h, z + 0.05, 'wood', { c: C.woodL, under: true }); for (let i = 0; i < n; i++) F.rect((i * w) / n + 0.06, 0.12, ((i + 1) * w) / n - 0.06, h - 0.16, dim(c, 1.08)); if (glass) { b.vis(-x + 0.1, h, -z + 0.05, 0.3, h + 0.02, z - 0.1, C.white); for (let i = 0; i < 4; i++) b.ball(-x + 0.35 + i * 0.3, h + 0.07, 0, 0.1, [C.ochre, C.woodL, C.orange, C.straw][i], { n: 7, m: 4, sy: 0.6 }); b.glass(-x + 0.08, h, z - 0.08, 0.32, h + 0.34, z - 0.08, { solid: false }); b.glass(-x + 0.08, h + 0.34, -z + 0.1, 0.32, h + 0.34, z - 0.08, { solid: false }); } b.vis(x - 0.55, h, -0.16, x - 0.15, h + 0.24, 0.12, C.ash, { j: 0.004 }); b.face('S', x - 0.55, h, 0.124).rect(0.05, 0.14, 0.35, 0.21, C.sage).text('2 ZŁ', 0.1, 0.155, 0.04, C.black, { l: 2 }); },
  easel(b, { word = 'ZUPA', c = C.lead }) { b.hull(-0.3, 0, -0.25, 0.3, 0.95, 0.25); for (let i = 0; i < 5; i++) b.col(-0.3, i * 0.196, -0.25 + i * 0.05, 0.3, (i + 1) * 0.196, 0.25 - i * 0.05, 'wood', NW); b.at(0, 0, 0, 0, () => { for (const s of [-1, 1]) { b._fan([[-0.3, 0, s * 0.25], [0.3, 0, s * 0.25], [0.3, 0.98, s * 0.02], [-0.3, 0.98, s * 0.02]], [0, 0.23, s * 0.97], C.woodD, b.nid()); b._fan([[-0.25, 0.14, s * 0.226], [0.25, 0.14, s * 0.226], [0.25, 0.92, s * 0.042], [-0.25, 0.92, s * 0.042]], [0, 0.23, s * 0.97], c, b.nid()); } }); const id = b.nid(); const T = b.face('S', 0, 0, 0.2, id); T.at = (u, v, l) => [u, v, 0.262 - v * 0.235 + l * LIFT]; T.text(word, 0, 0.6, 0.12, C.paper, { mid: true }).line([[-0.18, 0.48], [0.18, 0.49]], 0.012, C.paper).line([[-0.18, 0.38], [0.1, 0.39]], 0.012, C.paper).line([[-0.18, 0.28], [0.15, 0.29]], 0.012, C.paper); },
  produce(b, { w = 1.6 }) { const n = Math.round(w / 0.5), z = [C.red, C.orange, C.green, C.straw, C.wine]; b.hull(-w / 2, 0, -0.3, w / 2, 0.7, 0.35); b.col(-w / 2, 0.1, -0.3, w / 2, 0.62, 0.3, 'wood', NW); b.prism([[-0.3, 0], [0.3, 0], [0.3, 0.45], [-0.3, 0.72]], -w / 2, w / 2, C.woodD); for (let i = 0; i < n; i++) { const x = -w / 2 + (i + 0.5) * (w / n), c = z[i % 5]; b.vis(x - 0.22, 0.46, 0.26, x + 0.22, 0.6, 0.32, C.woodL, { under: true }); b.fine(() => { for (let k = 0; k < 7; k++) b.ball(x - 0.14 + (k % 3) * 0.14, 0.62 + (k > 2 ? 0.09 : 0) + (k > 5 ? 0.06 : 0), 0.16 - Math.floor(k / 3) * 0.17, 0.075, c, { n: 6, m: 4 }); }); } },
};

// ------------------------------------------------------------------------- things that hang on surfaces

/** Drawn pictures for walls. F = face, (u, v) = lower left corner. */
export const DRAW = {
  frame(b, F, u, v, w, h, kind = 0) {
    F.rect(u, v, u + w, v + h, C.woodD, { l: 2 }).rect(u + 0.045, v + 0.045, u + w - 0.045, v + h - 0.045, C.paper, { l: 3 });
    const a = u + 0.07, e = u + w - 0.07, d = v + 0.07, t = v + h - 0.07, m = (a + e) / 2, o = { l: 5 };
    if (kind === 0) { F.rect(a, d, e, d + (t - d) * 0.45, C.sage, { l: 4 }).poly([[a, d + (t - d) * 0.45], [m, t - 0.04], [e, d + (t - d) * 0.45]], C.ash, o).ell(e - 0.07, t - 0.05, 0.035, 0.035, C.straw, { l: 5, n: 8 }); } else if (kind === 1) { F.ell(m, d + (t - d) * 0.62, w * 0.16, h * 0.18, C.sand, { l: 4 }).poly([[m - w * 0.27, d], [m + w * 0.27, d], [m + w * 0.12, d + (t - d) * 0.42], [m - w * 0.12, d + (t - d) * 0.42]], C.navy, { l: 4 }); } else { F.poly([[m - 0.08, d + 0.03], [m + 0.08, d + 0.03], [m + 0.05, d + 0.18], [m - 0.05, d + 0.18]], C.teal, { l: 4 }); for (let i = 0; i < 4; i++) F.ell(m - 0.1 + i * 0.065, d + 0.26 + (i & 1) * 0.06, 0.04, 0.04, [C.red, C.straw, C.violet, C.orange][i], { l: 5, n: 7 }); }
  },
  poster(b, F, u, v, w, h, lines, c = C.red) {
    F.poly([[u, v + 0.01], [u + w, v], [u + w - 0.01, v + h], [u + 0.012, v + h - 0.01]], C.paper, { l: 2 });
    F.rect(u + 0.04, v + h * 0.42, u + w - 0.04, v + h - 0.05, c, { l: 3 });
    F.ell(u + w / 2, v + h * 0.68, w * 0.2, w * 0.2, C.straw, { l: 4, n: 10 });
    const s = Math.min(0.12, (w - 0.1) / Math.max(...lines.map((q) => q.length)) * 1.0); lines.forEach((q, i) => F.text(q, u + w / 2, v + h * 0.3 - i * s * 1.45, s, C.lead, { mid: true, l: 5 }));
  },
  sign(b, F, u, v, w, h, text, c = C.blue, tc = C.paper) { const n = b.nid(), k = Math.min(h * 0.5, ((w - 0.12) / (text.length * 5.7 - 1.7)) * 6); F.rect(u, v, u + w, v + h, c, { l: 2, id: n }).text(text, u + w / 2, v + (h - k) / 2, k, tc, { mid: true, l: 4, id: n }); },
  /** Chalk and pencil doodles: figure, sun, cat, heart, house, flower, arrow */
  doodle(b, F, u, v, s, kind, c = C.lead) {
    const w = 0.014 * Math.max(1, s), L = (p) => F.line(p.map((q) => [u + q[0] * s, v + q[1] * s]), w, c);
    const O = (x, y, r) => F.loop(u + x * s, v + y * s, r * s, r * s, w, c, { n: 10 });
    if (kind === 'figure') { O(0.3, 0.86, 0.12); L([[0.3, 0.74], [0.3, 0.38], [0.14, 0]]); L([[0.3, 0.38], [0.48, 0]]); L([[0.05, 0.7], [0.3, 0.62], [0.58, 0.76]]); } else if (kind === 'sun') { O(0.4, 0.4, 0.2); for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; L([[0.4 + Math.cos(a) * 0.26, 0.4 + Math.sin(a) * 0.26], [0.4 + Math.cos(a) * 0.4, 0.4 + Math.sin(a) * 0.4]]); } } else if (kind === 'cat') { O(0.35, 0.35, 0.25); L([[0.15, 0.5], [0.13, 0.75], [0.3, 0.6]]); L([[0.42, 0.6], [0.57, 0.75], [0.56, 0.5]]); L([[0.25, 0.4], [0.27, 0.36]]); L([[0.43, 0.4], [0.45, 0.36]]); L([[0.3, 0.26], [0.35, 0.22], [0.4, 0.26]]); L([[0.05, 0.32], [0.22, 0.3]]); L([[0.48, 0.3], [0.66, 0.32]]); } else if (kind === 'heart') L([[0.3, 0], [0.02, 0.32], [0.04, 0.5], [0.18, 0.56], [0.3, 0.42], [0.42, 0.56], [0.56, 0.5], [0.58, 0.32], [0.3, 0]]); else if (kind === 'house') { L([[0, 0], [0, 0.5], [0.35, 0.85], [0.7, 0.5], [0.7, 0], [0, 0]]); L([[0.25, 0], [0.25, 0.3], [0.45, 0.3], [0.45, 0]]); L([[0, 0.5], [0.7, 0.5]]); } else if (kind === 'flower') { L([[0.25, 0], [0.27, 0.5]]); O(0.27, 0.6, 0.09); for (let i = 0; i < 6; i++) O(0.27 + Math.cos(i * 1.05) * 0.16, 0.6 + Math.sin(i * 1.05) * 0.16, 0.07); } else if (kind === 'arrow') { L([[0, 0.2], [0.8, 0.2]]); L([[0.6, 0.36], [0.8, 0.2], [0.6, 0.04]]); }
  },
  /** Creeper on a wall: clumps of leaves climbing from (u, v), wide at the foot, w x h overall. avoid: [[u0, v0, u1, v1]] */
  ivy(b, F, u, v, w, h, c = C.green, avoid = []) {
    const r = b.rng, id = b.nid(), free = (x, y, k) => !avoid.some((a) => x + k > a[0] && x - k < a[2] && y + k * 0.8 > a[1] && y - k * 0.8 < a[3]);
    for (let i = 0; i < 3; i++) { const p = [[u + (i - 1) * w * 0.12, v]]; for (let y = 0.5; y < h * 0.85; y += 0.6) p.push([u + (i - 1) * w * (0.12 + 0.26 * (y / h)) + r.range(-0.14, 0.14), v + y]); F.line(p, 0.035, C.bark, { id, l: 1 }); }
    const n = Math.round(w * h * 2.6), P = [];
    for (let i = 0; i < n * 3 && P.length < n; i++) { const y = r.next() ** 1.4, x = r.range(-0.5, 0.5) * w * (0.62 + 0.5 * Math.sin(y * 3.1)), k = r.range(0.22, 0.46) * (1.12 - 0.5 * y); if (free(u + x, v + y * h, k)) P.push([u + x, v + y * h, k]); }
    P.sort((p, q) => q[2] - p[2]);
    P.forEach((p, i) => { const m = 9, ph = r.range(0, 6), pts = []; for (let k = 0; k < m; k++) { const a = (k / m) * TAU, q = p[2] * (1 + 0.16 * Math.sin(a * 4 + ph)); pts.push([p[0] + Math.cos(a) * q, Math.max(v, p[1] + Math.sin(a) * q * 0.82)]); } F.poly(pts, dim(c, r.range(0.86, 1.16)), { id: b.kin(id, i % 5), l: 2 + i * 0.25 }); });
    for (let i = 0; i < n * 3; i++) { const p = P[r.int(0, P.length - 1)], a = r.range(0, TAU), q = p[2] * r.range(0.3, 1.1), x = p[0] + Math.cos(a) * q, y = Math.max(v + 0.08, p[1] + Math.sin(a) * q * 0.8), s = r.range(0.055, 0.095); if (free(x, y, s)) F.poly([[x - s, y + s * 0.2], [x - s * 0.3, y - s * 0.4], [x, y - s * 1.2], [x + s * 0.35, y - s * 0.4], [x + s, y + s * 0.25], [x, y + s * 0.75]], dim(c, r.range(0.8, 1.3)), { l: 3 + n * 0.25 + (i % 9) * 0.3 }); }
  },
  /** Letters of iron and glass on a frame, standing on a roof edge and read from the street. (x, y, z) = middle of the foot; faces +z. */
  roofSign(b, x, y, z, text, h, c = C.red) {
    const k = h / 6, w = (text.length * 5.7 - 1.7) * k, id = b.nid(), x0 = x - w / 2;
    for (const st of LETTERS(text, k)) for (let i = 0; i + 1 < st.length; i++) b.beam(x0 + st[i][0], y + 0.35 + st[i][1], z, x0 + st[i + 1][0], y + 0.35 + st[i + 1][1], z, 0.1, h * 0.11, c, { id });
    for (const v of [0.35 + h * 0.08, 0.35 + h * 0.92]) b.vis(x0 - 0.2, y + v - 0.025, z - 0.14, x0 + w + 0.2, y + v + 0.025, z - 0.09, C.iron, { under: true });
    const n = Math.max(2, Math.round(w / 1.7)); for (let i = 0; i <= n; i++) { const u = x0 + (i * w) / n; b.vis(u - 0.025, y, z - 0.16, u + 0.025, y + 0.35 + h, z - 0.11, C.iron); b.beam(u, y + 0.3 + h * 0.8, z - 0.14, u, y - 0.95, z - 0.85, 0.035, 0.035, C.iron); }
  },
  /** Electricity meters, n in a row, wired up to the ceiling. */
  meters(b, F, u, v, n = 4) {
    F.rect(u - 0.08, v - 0.1, u + n * 0.34 + 0.02, v + 0.5, C.woodL, { l: 1 });
    for (let i = 0; i < n; i++) { const x = u + i * 0.34; F.line([[x + 0.12, v + 0.4], [x + 0.12, 2.85]], 0.012, C.black, { l: 1, id: b.nid() }); F.rect(x, v, x + 0.25, v + 0.4, C.slate, { l: 3 }).ell(x + 0.125, v + 0.26, 0.09, 0.09, C.paper, { l: 4, n: 12 }).line([[x + 0.125, v + 0.26], [x + 0.125 + 0.06 * Math.cos(i * 1.9 + 0.7), v + 0.26 + 0.06 * Math.sin(i * 1.9 + 0.7)]], 0.012, C.red, { l: 5 }).rect(x + 0.05, v + 0.05, x + 0.2, v + 0.12, C.black, { l: 4 }); }
  },
  /** Cork board with slips of paper. */
  board(b, F, u, v, w = 1.2, h = 0.8) {
    F.rect(u, v, u + w, v + h, C.woodD, { l: 1 }).rect(u + 0.04, v + 0.04, u + w - 0.04, v + h - 0.04, C.earth, { l: 2 });
    for (let i = 0; i < Math.round(w * 4); i++) { const x = u + 0.1 + ((i * 0.27) % (w - 0.38)), y = v + 0.1 + (i & 1) * (h * 0.46), k = b.rng.range(-0.02, 0.02); F.poly([[x, y + k], [x + 0.2, y], [x + 0.2 - k, y + 0.26], [x - k, y + 0.26 + k]], b.rng.pick([C.paper, C.cream, C.sky, C.straw]), { l: 3 + i * 0.4 }); for (let q = 0; q < 3; q++) F.line([[x + 0.03, y + 0.2 - q * 0.055], [x + b.rng.range(0.1, 0.17), y + 0.2 - q * 0.055]], 0.007, C.lead, { l: 4 + i * 0.4 }); }
  },
  /** Wet patch: a dark body inside a paler tide mark. */
  damp(b, F, u, v, ru, rv, c = [0.63, 0.59, 0.48]) {
    const o = { id: 0 }, w = b.rng.range(-0.15, 0.15);
    F.poly(b._blot(u, v, ru, rv, 11), mix(c, C.sand, 0.28), o).poly(b._blot(u + ru * w, v - rv * 0.12, ru * 0.78, rv * 0.74, 9), c, { id: 0, l: 1.5 });
  },
  /** Runs of rust or dirty water, hanging down from v over a width w. */
  runs(b, F, u, v, w, len, c = [0.55, 0.42, 0.30], n = Math.max(2, Math.round(w * 9))) {
    for (let i = 0; i < n; i++) { const x = u + (w * (i + b.rng.range(0.1, 0.9))) / n, k = b.rng.range(0.008, 0.024), l = len * b.rng.range(0.35, 1); F.poly([[x - k, v], [x + k, v], [x + k * 0.5, v - l * 0.7], [x, v - l], [x - k * 0.5, v - l * 0.6]], dim(c, b.rng.range(0.9, 1.25)), { id: 0, l: 1.8 }); }
  },
  /** Oil paint coming off: jagged bare patches, a curled edge hanging from the lower rim. (u, v) = middle. */
  peel(b, F, u, v, w, h, c = [0.80, 0.76, 0.66], n = 3) {
    const r = b.rng;
    for (let i = 0; i < n; i++) {
      const x = u + r.range(-0.5, 0.5) * w, y = v + r.range(-0.5, 0.5) * h, a = w * r.range(0.1, 0.24), e = h * r.range(0.12, 0.26), id = b.nid();
      F.poly([[x - a, y - e * 0.2], [x - a * 0.5, y - e], [x + a * 0.2, y - e * 0.75], [x + a, y - e * 0.5], [x + a * 0.8, y + e * 0.4], [x + a * 0.2, y + e], [x - a * 0.6, y + e * 0.6]], dim(c, r.range(0.9, 1.06)), { id, l: 1.4 + i * 0.3 });
      F.poly([[x - a * 0.5, y - e], [x + a * 0.2, y - e * 0.75], [x + a * 0.1, y - e * 1.25], [x - a * 0.25, y - e * 1.4]], C.paper, { l: 3 });
    }
  },
  mould(b, F, u, v, r, n = 14, c = [0.33, 0.36, 0.31]) {
    for (let i = 0; i < n; i++) { const a = b.rng.range(0, TAU), q = r * Math.sqrt(b.rng.next()), s = b.rng.range(0.012, 0.045), x = u + Math.cos(a) * q, y = v + Math.sin(a) * q; F.poly([[x - s, y], [x, y - s * 0.8], [x + s * 0.9, y + s * 0.1], [x + s * 0.1, y + s]], c, { id: 0, l: 1.7 }); }
  },
  /** Crack running down from (u, v), with a few side branches. */
  cracks(b, F, u, v, len, c = [0.45, 0.43, 0.40]) {
    const r = b.rng, walk = (x, y, a, l, w) => { const p = [[x, y]]; for (let q = 0; q < l;) { const s = r.range(0.09, 0.24); a = clamp(a + r.range(-0.75, 0.75), -2.9, -0.2); x += Math.cos(a) * s; y += Math.sin(a) * s; q += s; p.push([x, y]); } F.line(p, w, c, { l: 1.6 }); return p; };
    const m = walk(u, v, r.range(-2, -1.1), len, 0.013);
    for (let i = 2; i < m.length - 1; i += 4) walk(m[i][0], m[i][1], r.next() < 0.5 ? -0.5 : -2.6, len * r.range(0.15, 0.35), 0.008);
  },
  /** Cable clipped to the wall along points; loose: the last end hangs out with two bare wires. */
  cable(b, F, pts, c = C.black, loose = false, w = 0.014) {
    const id = b.nid(); F.line(pts, w, c, { l: 2.4, id });
    for (let i = 0; i + 1 < pts.length; i++) { const [ax, ay] = pts[i], [bx, by] = pts[i + 1], L = Math.hypot(bx - ax, by - ay), X = Math.abs(bx - ax) > Math.abs(by - ay); for (let q = 0.35; q < L; q += 0.7) { const x = ax + ((bx - ax) * q) / L, y = ay + ((by - ay) * q) / L; F.rect(x - (X ? 0.012 : 0.022), y - (X ? 0.022 : 0.012), x + (X ? 0.012 : 0.022), y + (X ? 0.022 : 0.012), C.paper, { l: 3 }); } }
    if (loose) { const [x, y] = pts[pts.length - 1]; F.line([[x, y], [x - 0.04, y - 0.09]], 0.007, C.red, { l: 3 }).line([[x, y], [x + 0.05, y - 0.07]], 0.007, C.ochre, { l: 3 }); }
  },
  /** Small fittings. (u, v) = middle. */
  fitting(b, F, u, v, kind) {
    const box = (w, h, c) => F.rect(u - w / 2, v - h / 2, u + w / 2, v + h / 2, c, { l: 2 });
    if (kind === 'fuse') { box(0.42, 0.56, C.ash).rect(u - 0.17, v - 0.24, u + 0.17, v + 0.24, C.iron, { l: 3 }); for (let i = 0; i < 6; i++) F.rect(u - 0.13 + (i % 3) * 0.095, v + (i > 2 ? -0.16 : 0.04), u - 0.06 + (i % 3) * 0.095, v + (i > 2 ? -0.04 : 0.16), i === 4 ? C.red : C.paper, { l: 4 }); F.line([[u - 0.1, v + 0.28], [u - 0.1, v + 0.75]], 0.016, C.black, { l: 2 }).line([[u + 0.08, v + 0.28], [u + 0.08, v + 0.75]], 0.016, C.black, { l: 2 }); } else if (kind === 'switch') box(0.085, 0.085, C.white).rect(u - 0.014, v - 0.024, u + 0.014, v + 0.024, C.black, { l: 3 }); else if (kind === 'socket') box(0.09, 0.09, C.white).ell(u, v, 0.032, 0.032, C.ash, { l: 3, n: 8 }).ell(u - 0.013, v, 0.005, 0.005, C.black, { l: 4, n: 4 }).ell(u + 0.013, v, 0.005, 0.005, C.black, { l: 4, n: 4 }); else if (kind === 'alarm') box(0.16, 0.16, C.red).rect(u - 0.055, v - 0.055, u + 0.055, v + 0.055, C.glass, { l: 3 }).ell(u, v, 0.02, 0.02, C.black, { l: 4, n: 7 }); else if (kind === 'gas') { box(0.34, 0.26, C.straw).ell(u, v + 0.02, 0.075, 0.075, C.paper, { l: 3, n: 11 }).line([[u, v + 0.02], [u + 0.045, v + 0.05]], 0.008, C.red, { l: 4 }); F.line([[u - 0.11, v - 0.13], [u - 0.11, v - 0.7]], 0.026, C.straw, { l: 2 }).line([[u + 0.11, v - 0.13], [u + 0.11, v - 0.5]], 0.026, C.straw, { l: 2 }); } else if (kind === 'bell') F.ell(u, v, 0.085, 0.085, C.iron, { l: 2, n: 12 }).ell(u, v, 0.03, 0.03, C.ash, { l: 3, n: 8 }); else if (kind === 'vent') { box(0.3, 0.2, C.ash); for (let i = 0; i < 4; i++) F.rect(u - 0.12, v - 0.075 + i * 0.043, u + 0.12, v - 0.055 + i * 0.043, C.black, { l: 3 }); DRAW.runs(b, F, u - 0.14, v - 0.1, 0.28, 0.35, [0.45, 0.42, 0.38], 4); }
  },
  /** Things on paper. (u, v) = lower left corner. */
  notice(b, F, u, v, w, h, kind = 'memo') {
    const r = b.rng, k = r.range(-0.025, 0.025) * w, P = (x, y) => [u + x * w - k * y, v + y * h + k * x], p = [[0, 0], [1, 0], [1, 1], [0, 1]], id = b.nid(), old = [0.90, 0.85, 0.72], n = Math.min(w, h);
    if (kind === 'torn') { F.poly([P(0, 0.45), P(0.3, 0.3), P(0.55, 0.42), P(1, 0.2), P(1, 1), P(0, 1)], old, { l: 2, id }).rect(u + w * 0.15, v + h * 0.72, u + w * 0.8, v + h * 0.84, C.wine, { l: 3 }); return; }
    F.poly(p.map((q) => P(...q)), old, { l: 2, id });
    const L = (a, y, e, t = 0.008) => F.line([P(a, y), P(e, y)], t, C.lead, { l: 3, id });
    if (kind === 'memo') { L(0.2, 0.86, 0.8, 0.014); for (let i = 0; i < 6; i++) L(0.12, 0.72 - i * 0.11, r.range(0.6, 0.9)); } else if (kind === 'eyes') { ['E', 'KZ', 'NOH', 'TSLA', 'RDPOF'].forEach((t, i) => F.text(t, u + w / 2, v + h * (0.74 - i * 0.165 + i * i * 0.006), h * (0.17 - i * 0.03), C.black, { mid: true, l: 3, id })); } else if (kind === 'plan') { F.line([P(0.08, 0.2), P(0.08, 0.85), P(0.92, 0.85), P(0.92, 0.2), P(0.08, 0.2)], 0.012, C.navy, { l: 3, id }).line([P(0.08, 0.5), P(0.92, 0.5)], 0.008, C.navy, { l: 3, id }).line([P(0.35, 0.5), P(0.35, 0.85)], 0.008, C.navy, { l: 3, id }).line([P(0.62, 0.2), P(0.62, 0.5)], 0.008, C.navy, { l: 3, id }).line([P(0.2, 0.35), P(0.5, 0.35), P(0.5, 0.62), P(0.8, 0.62)], 0.014, C.red, { l: 3.6, id }); L(0.1, 0.1, 0.6); } else if (kind === 'body') { const q = { l: 3, id }, c = C.rose; F.ell(u + w / 2, v + h * 0.86, n * 0.08, n * 0.1, c, q).rect(u + w * 0.38, v + h * 0.48, u + w * 0.62, v + h * 0.74, c, q).line([P(0.4, 0.72), P(0.22, 0.42)], n * 0.07, c, q).line([P(0.6, 0.72), P(0.78, 0.42)], n * 0.07, c, q).line([P(0.44, 0.48), P(0.4, 0.08)], n * 0.09, c, q).line([P(0.56, 0.48), P(0.6, 0.08)], n * 0.09, c, q).ell(u + w * 0.54, v + h * 0.65, n * 0.05, n * 0.045, C.wine, { l: 4, id, n: 8 }); for (let i = 0; i < 4; i++) L(0.8, 0.8 - i * 0.12, 0.95, 0.006); } else if (kind === 'calendar') { F.rect(u + w * 0.1, v + h * 0.62, u + w * 0.9, v + h * 0.92, C.ash, { l: 3 }).text('XI', u + w / 2, v + h * 0.38, h * 0.14, C.red, { mid: true, l: 3, id }); for (let i = 0; i < 4; i++) L(0.12, 0.3 - i * 0.07, 0.88, 0.006); }
  },
  clock(b, F, u, v, r = 0.17) { F.ell(u, v, r, r, C.iron, { l: 2, n: 14 }).ell(u, v, r * 0.86, r * 0.86, C.paper, { l: 3, n: 14 }).line([[u, v], [u - r * 0.1, v + r * 0.5]], 0.014, C.black, { l: 4 }).line([[u, v], [u + r * 0.66, v + r * 0.18]], 0.01, C.black, { l: 4 }); for (let i = 0; i < 4; i++) F.ell(u + Math.cos(i * 1.571) * r * 0.72, v + Math.sin(i * 1.571) * r * 0.72, 0.01, 0.01, C.black, { l: 4, n: 4 }); },
  /** Sprayed letters, wide and running. */
  scrawl(b, F, text, u, v, h, c = C.black) { const id = b.nid(), w = (text.length * 5.7 - 1.7) * (h / 6); F.text(text, u, v, h, c, { w: h * 0.16, l: 3, id }); for (let i = 0; i < Math.ceil(text.length / 2); i++) { const x = u + b.rng.range(0.05, 0.95) * w, l = h * b.rng.range(0.3, 0.9); F.poly([[x - 0.008, v + 0.02], [x + 0.008, v + 0.02], [x + 0.004, v - l], [x - 0.004, v - l]], c, { l: 3, id }); } },
  /** Hopscotch on the ground. */
  hopscotch(b, F, u, v, s = 0.42, c = C.paper) { const q = (x, y, t) => { F.line([[u + x * s, v + y * s], [u + (x + 1) * s, v + y * s], [u + (x + 1) * s, v + (y + 1) * s], [u + x * s, v + (y + 1) * s], [u + x * s, v + y * s]], 0.03, c, { l: 3 }).text(t, u + (x + 0.5) * s, v + (y + 0.3) * s, s * 0.42, c, { mid: true, w: 0.026, l: 3 }); }; q(0, 0, '1'); q(0, 1, '2'); q(-0.5, 2, '3'); q(0.5, 2, '4'); q(0, 3, '5'); q(-0.5, 4, '6'); q(0.5, 4, '7'); q(0, 5, '8'); },
};

/** Rug lying on the floor (3 mm: no step, no collider). */
MapBuilder.prototype.rug = function rug(x0, z0, x1, z1, c = C.wine, c2 = C.straw, y = this.y) {
  const F = this.face('U', x0, y + 0.002, z1), w = x1 - x0, d = z1 - z0, e = Math.min(0.14, w * 0.1), id = this.nid();
  F.rect(0, 0, w, d, c, { id }).rect(e, e, w - e, d - e, c2, { l: 2 }).rect(e * 1.5, e * 1.5, w - e * 1.5, d - e * 1.5, c, { l: 3 });
  F.poly([[w / 2, d * 0.2], [w * 0.8, d / 2], [w / 2, d * 0.8], [w * 0.2, d / 2]], c2, { l: 4 }).poly([[w / 2, d * 0.32], [w * 0.68, d / 2], [w / 2, d * 0.68], [w * 0.32, d / 2]], c, { l: 5 });
  const X = w > d, n = Math.round((X ? d : w) / 0.09);
  for (let i = 0; i < n; i++) { const k = (i + 0.5) / n; for (const s of [0, 1]) { if (X) F.line([[s * w, k * d], [s * w + (s ? 0.07 : -0.07), k * d]], 0.012, c2, { l: 1 }); else F.line([[k * w, s * d], [k * w, s * d + (s ? 0.07 : -0.07)]], 0.012, c2, { l: 1 }); } }
  return this;
};

/** Loose flat bits on the floor. kinds: paper | leaves | plaster | glass | tiles */
MapBuilder.prototype.litter = function litter(x0, z0, x1, z1, n, kind = 'paper', y = this.y) {
  const r = this.rng, F = this.face('U', 0, y, 0), PAL = { paper: [C.paper, C.cream, C.white], leaves: [C.ochre, C.bark, C.tile], plaster: [C.grey, C.sand, C.white], glass: [C.glass, C.sky], tiles: [C.white, C.grey, C.ash] }[kind];
  for (let i = 0; i < n; i++) {
    const u = r.range(x0, x1), v = -r.range(z0, z1), a = r.range(0, TAU), k = { paper: [0.105, 0.148], leaves: [0.03, 0.055], plaster: [r.range(0.03, 0.13), r.range(0.03, 0.1)], glass: [r.range(0.02, 0.07), r.range(0.02, 0.05)], tiles: [0.3, 0.3] }[kind], ca = Math.cos(a), sa = Math.sin(a);
    const q = kind === 'paper' || kind === 'tiles' ? [[-1, -1], [1, -1], [1, r.next() < 0.3 ? 0.5 : 1], [-1, 1]] : [[-1, -0.3], [0.1, -1], [1, 0.1], [-0.1, 0.9]];
    F.poly(q.map(([p, e]) => [u + p * k[0] * ca - e * k[1] * sa, v + p * k[0] * sa + e * k[1] * ca]), dim(r.pick(PAL), r.range(0.8, 1.02)), { l: 1.3 + r.next() * 2.4 });
    if (kind === 'paper' && i % 3 === 0) F.line([[u - 0.05 * ca, v - 0.05 * sa], [u + 0.06 * ca, v + 0.06 * sa]], 0.008, C.ash, { l: 4 });
  }
  if (kind === 'glass') this.data.shards.push({ min: [x0, y - 0.1, z0], max: [x1, y + 0.4, z1] });
  return this;
};
/** Standing water: the dark mirror and a pale rim of light on it. */
MapBuilder.prototype.puddle = function puddle(x, z, rx, rz, y = this.y) {
  const F = this.face('U', x, y, z), id = this.nid(); F.poly(this._blot(0, 0, rx, rz, 12), [0.40, 0.44, 0.46], { l: 0.6, id }).line([[-rx * 0.5, rz * 0.35], [-rx * 0.1, rz * 0.48], [rx * 0.3, rz * 0.4]], 0.014, C.sky, { l: 2, id }).line([[-rx * 0.2, -rz * 0.3], [rx * 0.35, -rz * 0.22]], 0.01, C.sky, { l: 2, id });
  this.data.wet.push({ min: [x - rx, y - 0.1, z - rz], max: [x + rx, y + 0.4, z + rz] });
  return this;
};
/** Low heap of plaster, laths and broken brick; one walks over it. */
MapBuilder.prototype.rubble = function rubble(x, z, r, c = C.sand, y = this.y) {
  const g = this.rng, ring = [], id = this.nid(), n = 9, top = [x + g.range(-0.2, 0.2) * r, y + 0.1 + r * 0.14, z + g.range(-0.2, 0.2) * r];
  for (let i = 0; i < n; i++) { const a = (i / n) * TAU, q = r * g.range(0.75, 1.2); ring.push([x + Math.cos(a) * q, y + 0.004, z + Math.sin(a) * q], [x + Math.cos(a + 0.2) * q * 0.55, y + 0.05 + r * g.range(0.02, 0.12), z + Math.sin(a + 0.2) * q * 0.55]); }
  const slab = (p, q, s) => { const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [s[0] - p[0], s[1] - p[1], s[2] - p[2]], m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = (Math.hypot(...m) || 1) * (m[1] < 0 ? -1 : 1); this._fan([p, q, s], [m[0] / l, m[1] / l, m[2] / l], dim(c, g.range(0.72, 0.95)), this.kin(id, g.int(0, 3))); };
  for (let i = 0; i < n; i++) { const a = ring[i * 2], b = ring[((i + 1) % n) * 2], p = ring[i * 2 + 1], q = ring[((i + 1) % n) * 2 + 1]; slab(a, b, p); slab(b, q, p); slab(p, q, top); }
  for (let i = 0; i < 5; i++) { const a = g.range(0, TAU), q = r * g.range(0.35, 1.25), s = g.range(0.04, 0.11), px = x + Math.cos(a) * q, pz = z + Math.sin(a) * q; this.at(px, y - this.T.y, pz, g.range(0, 90), () => this.vis(-s, 0, -s * 0.7, s, s * g.range(0.6, 1.2) + (q < r * 0.7 ? 0.07 : 0), s * 0.7, g.next() < 0.4 ? dim(C.brick, 0.85) : dim(c, g.range(0.8, 1.05)), { j: 0.02, under: false })); }
  this.beam(x - r * 0.7, y + 0.05, z - r * 0.3, x + r * 0.55, y + 0.2, z + r * 0.35, 0.05, 0.02, C.woodD);
  return this;
};
MapBuilder.prototype.tufts = function tufts(x0, z0, x1, z1, n, c = C.moss, lo = 0.08, hi = 0.24, y = this.y) { for (let i = 0; i < n; i++) this.tuft(this.rng.range(x0, x1), y, this.rng.range(z0, z1), this.rng.range(lo, hi), dim(c, this.rng.range(0.85, 1.15))); return this; };
/** Torn wires hanging out of the ceiling. top: height above the floor, default the wall height. */
MapBuilder.prototype.wires = function wires(x, z, len = 0.8, n = 3, top = this.h) {
  const r = this.rng, Y = this.y + top;
  for (let i = 0; i < n; i++) { const a = r.range(0, TAU), k = len * r.range(0.5, 1), q = r.range(0.05, 0.2), c = r.pick([C.black, C.red, C.lead]), m = [x + Math.cos(a) * q * 0.4, Y - k * 0.6, z + Math.sin(a) * q * 0.4]; this.beam(x, Y, z, m[0], m[1], m[2], 0.012, 0.012, c, { caps: false }); this.beam(m[0], m[1], m[2], x + Math.cos(a) * q, Y - k, z + Math.sin(a) * q, 0.012, 0.012, c, { caps: false }); }
  return this;
};
/**
 * Boards nailed over an opening whose lower left corner is (u, v) on face F. They stop bullets and eyes, the gaps do
 * not; bodies meet the whole opening. o: { gap, miss: [indices left out], c, tilt, walk: false = leave the way open,
 * shaft: 0..1 light falling in through every gap (only where the sun can reach the opening), blind: true = the front is never seen }
 */
MapBuilder.prototype.planks = function planks(F, u, v, w, h, o = {}) {
  const r = this.rng, c = o.c || C.woodD, B = 0.17, gap = o.gap === undefined ? 0.05 : o.gap, n = Math.max(1, Math.floor((h + gap) / (B + gap))), e = (h - n * (B + gap) + gap) / 2, t = 0.03, X = Math.abs(F.u[0]) > 0.5;
  const at = (a, y, d) => { const p = F.at(a, y, 0); return [p[0] + F.n[0] * d, p[1], p[2] + F.n[2] * d]; };
  for (let i = 0; i < n; i++) {
    if (o.shaft && i < n - 1) { const lo = v + e + i * (B + gap) + (o.miss && o.miss.includes(i) ? 0 : B), hi = v + e + (i + 1) * (B + gap); this.shaft([at(u, lo, 0), at(u + w, lo, 0), at(u + w, hi, 0), at(u, hi, 0)], o.shaft).shafts[this.shafts.length - 1].thin = true; }
    if (o.miss && o.miss.includes(i)) continue;
    const y = v + e + i * (B + gap), k = (o.tilt === undefined ? 0.035 : o.tilt) * r.range(-1, 1), a0 = u - r.range(0.06, 0.16), a1 = u + w + r.range(0.06, 0.16), id = this.nid(), cc = this.tint(dim(c, r.range(0.9, 1.15)), 0.03);
    const P = (a, q, d) => at(a, q + (a > u + w / 2 ? k : -k), d), front = [P(a0, y, t), P(a1, y, t), P(a1, y + B, t), P(a0, y + B, t)], back = [P(a0, y, 0), P(a1, y, 0), P(a1, y + B, 0), P(a0, y + B, 0)];
    if (!o.blind) this._fan(front, F.n, cc, id); this._fan(back, [-F.n[0], 0, -F.n[2]], cc, id); this._fan([front[0], front[1], back[1], back[0]], [0, -1, 0], cc, id); this._fan([front[3], front[2], back[2], back[3]], [0, 1, 0], cc, id);
    const p = at(u, y, 0), q = at(u + w, y + B, t); this._solid(Math.min(p[0], q[0]), p[1], Math.min(p[2], q[2]), Math.max(p[0], q[0]), q[1], Math.max(p[2], q[2]), 'wood', { walk: false });
    if (!o.blind) for (const s of [a0 + 0.05, a1 - 0.05]) { const m = P(s, y + B / 2, t + 0.004); this._fan([[m[0] - F.u[0] * 0.01, m[1], m[2] - F.u[2] * 0.01], [m[0], m[1] - 0.01, m[2]], [m[0] + F.u[0] * 0.01, m[1], m[2] + F.u[2] * 0.01], [m[0], m[1] + 0.01, m[2]]], F.n, C.iron, id); }
  }
  if (o.walk !== false) { const p = at(u, v, 0), q = at(u + w, v + h, t); this.hull(Math.min(p[0], q[0]) - (X ? 0 : 0.02), p[1], Math.min(p[2], q[2]) - (X ? 0.02 : 0), Math.max(p[0], q[0]) + (X ? 0 : 0.02), q[1], Math.max(p[2], q[2]) + (X ? 0.02 : 0)); }
  return this;
};

/** Keeps loose texture (setts, cracks) away from a piece of ground that will be drawn properly later. */
MapBuilder.prototype.keep = function keep(x0, z0, x1, z1, y = this.y) { this._claim(1, 1, y, z0, x0, z1, x1, true); return this; };

/** Concrete slabs laid on the ground: w along x, d along z. A few have moved, a few are cracked. */
MapBuilder.prototype.slabs = function slabs(x0, z0, x1, z1, w = 1.5, d = 1, c = C.sand, y = this.y) {
  const r = this.rng, id = this.nid(), F = this.face('U', 0, y, 0, id), nx = Math.max(1, Math.round((x1 - x0) / w)), nz = Math.max(1, Math.round((z1 - z0) / d)); w = (x1 - x0) / nx; d = (z1 - z0) / nz;
  for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
    const g = 0.022, q = () => r.range(-0.014, 0.014), a = x0 + i * w + g, b = x0 + (i + 1) * w - g, e = -(z0 + k * d) - g, f = -(z0 + (k + 1) * d) + g, own = this.kin(id, 1 + ((i * 3 + k * 2) % 5));
    F.poly([[a + q(), f + q()], [b + q(), f + q()], [b + q(), e + q()], [a + q(), e + q()]], dim(c, r.range(0.93, 1.03)), { id: own });
    if (r.next() < 0.16) { const m = r.range(0.25, 0.75), t = [[a + (b - a) * m, f], [a + (b - a) * (m + r.range(-0.12, 0.12)), (e + f) / 2 + q() * 5], [a + (b - a) * (m + r.range(-0.2, 0.2)), e]]; F.line(t, 0.016, dim(c, 0.5), { id: own }); }
    if (r.next() < 0.22) this.tuft(a, y, -f, r.range(0.05, 0.13));
  }
  return this;
};

/**
 * The town behind the roofs: a ring of pale houses, a church tower, a mill chimney. o: { cx, cz, r radius, n, y ground,
 * lo, hi wall heights, tower: [x, z, height], stack: [x, z, height] }
 */
MapBuilder.prototype.town = function town(o) {
  const r = this.rng, Y = o.y || 0, wash = (c, k = 0.5) => mix(c, [0.86, 0.9, 0.93], k);
  return this.far(() => {
    const n = o.n || 26;
    for (let i = 0; i < n; i++) {
      const a = ((i + r.range(-0.2, 0.2)) / n) * TAU, R = o.r + r.range(0, 14), w = r.range(7, 13), h = r.range(o.lo, o.hi), rf = r.range(2, 3.6), c = wash(r.pick([C.straw, C.pink, C.sage, C.cream, C.grey, C.ochre])), t = wash(r.pick([C.tile, C.brick, C.slate]), 0.42);
      this.at(o.cx + Math.sin(a) * R, Y, o.cz + Math.cos(a) * R, (a * 180) / Math.PI + 180, () => {
        const id = this.nid(), e = this.kin(id, 1), gable = r.next() < 0.35;
        this._visBox(-w / 2, 0, -5, w / 2, h, 4, c, id, { skip: 'NDU' });
        if (gable) { this._fan([[-w / 2, h, 4], [w / 2, h, 4], [0, h + rf + 1, 4]], [0, 0, 1], c, id); for (const s of [-1, 1]) this._fan([[s * w / 2, h, 4], [0, h + rf + 1, 4], [0, h + rf + 1, -5], [s * w / 2, h, -5]], [s * 0.6, 0.8, 0], t, e); } else { this._fan([[-w / 2 - 0.3, h, 4.3], [w / 2 + 0.3, h, 4.3], [w / 2 - 0.4, h + rf, 0], [-w / 2 + 0.4, h + rf, 0]], [0, 0.8, 0.6], t, e); for (const s of [-1, 1]) this._fan([[s * (w / 2 + 0.3), h, 4.3], [s * (w / 2 - 0.4), h + rf, 0], [s * (w / 2 + 0.3), h, -4]], [s * 0.8, 0.6, 0], t, e); }
        const F = this.face('S', 0, 0, 4, id), k = Math.floor(w / 2.4); for (let v = h - 2.2; v > h - 7; v -= 3) for (let q = 0; q < k; q++) F.rect((q - (k - 1) / 2) * 2.2 - 0.45, v, (q - (k - 1) / 2) * 2.2 + 0.45, v + 1.3, wash(C.slate, 0.35), { l: 8 });
        if (r.next() < 0.6) { const x = r.range(-w / 3, w / 3); this._visBox(x - 0.5, h + rf * 0.4, -0.6, x + 0.5, h + rf + 1.1, 0.4, wash(C.brick), this.nid(), { skip: 'D' }); }
      });
    }
    if (o.tower) {
      const [x, z, h] = o.tower, c = wash(C.cream, 0.3), g = wash(C.teal, 0.3), id = this.nid();
      this.at(x, Y, z, (Math.atan2(o.cx - x, o.cz - z) * 180) / Math.PI, () => {
        this._visBox(-2.6, 0, -2.6, 2.6, h * 0.62, 2.6, c, id, {}); this._visBox(-2.9, h * 0.62, -2.9, 2.9, h * 0.62 + 0.5, 2.9, wash(C.white, 0.2), this.nid(), { under: true });
        const F = this.face('S', 0, 0, 2.6, id); F.ell(0, h * 0.52, 1.25, 1.25, C.paper, { l: 10, n: 16 }).line([[0, h * 0.52], [0.1, h * 0.52 + 0.9]], 0.16, C.slate, { l: 16 }).line([[0, h * 0.52], [0.6, h * 0.52 - 0.2]], 0.16, C.slate, { l: 16 }).rect(-0.7, h * 0.32, 0.7, h * 0.41, wash(C.slate, 0.3), { l: 10 });
        this.tube(0, h * 0.62 + 0.5, 0, 0, h * 0.7, 0, 2.1, c, { n: 8 }); this.ball(0, h * 0.75, 0, 2.6, g, { n: 10, m: 6, sy: 0.95 }); this.tube(0, h * 0.79, 0, 0, h * 0.86, 0, 0.7, c, { n: 7 }); this.ball(0, h * 0.875, 0, 0.95, g, { n: 8, m: 5 }); this.tube(0, h * 0.89, 0, 0, h, 0, 0.16, C.slate, { n: 4, r1: 0.05 });
      });
    }
    if (o.stack) { const [x, z, h] = o.stack; this.tube(x, Y, z, x, Y + h, z, 1.6, wash(C.brick, 0.35), { n: 10, r1: 1.05 }); for (const k of [0.8, 0.9]) this.tube(x, Y + h * k, z, x, Y + h * (k + 0.045), z, 1.34, C.paper, { n: 10, r1: 1.28, caps: false }); for (let i = 0; i < 5; i++) this.ball(x + 1 + i * i * 0.55, Y + h + 1.6 + i * 1.5, z + i * 0.6, 1.1 + i * 0.5, C.paper, { n: 8, m: 5, bump: 0.3, sy: 0.75 }); }
  });
};

/** Washing line with things on it, from a to b at height y. Sheets hide people but stop nothing (high: just for show). */
MapBuilder.prototype.washing = function washing(ax, az, bx, bz, y, items, high = false) {
  const L = Math.hypot(bx - ax, bz - az), Y = this.y + y, p = (t) => [ax + (bx - ax) * t, az + (bz - az) * t], sag = (t) => Math.sin(t * Math.PI) * L * 0.012;
  for (let i = 0; i < 6; i++) { const a = p(i / 6), b = p((i + 1) / 6); this.beam(a[0], Y - sag(i / 6), a[1], b[0], Y - sag((i + 1) / 6), b[1], 0.012, 0.012, C.lead, { caps: false }); }
  const nx = -(bz - az) / L, nz = (bx - ax) / L, flat = (pts, c) => { const q = pts.map(([u, v]) => { const m = p(u / L); return [m[0], v, m[1]]; }), id = this.nid(); this._fan(q, [nx, 0, nz], c, id); this._fan(q, [-nx, 0, -nz], c, id); };
  for (const [kind, u, w, h, c, c2] of items) {
    const top = Y - sag((u + w / 2) / L), a = p(u / L), e = p((u + w) / L);
    if (kind === 'sheet') this.cloth(a[0], a[1], e[0], e[1], top - h, top, c, { stripe: c2, wave: high ? 0.09 : 0.045, solid: !high });
    else if (kind === 'shirt') { flat([[u + w * 0.24, top - h], [u + w * 0.76, top - h], [u + w * 0.74, top], [u + w * 0.26, top]], c); flat([[u + w * 0.74, top], [u + w, top - h * 0.45], [u + w * 0.88, top - h * 0.52], [u + w * 0.74, top - h * 0.28]], c); flat([[u + w * 0.26, top], [u, top - h * 0.45], [u + w * 0.12, top - h * 0.52], [u + w * 0.26, top - h * 0.28]], c); } else if (kind === 'trousers') { flat([[u, top - h * 0.3], [u + w, top - h * 0.3], [u + w * 0.95, top], [u + w * 0.05, top]], c); flat([[u, top - h], [u + w * 0.42, top - h], [u + w * 0.5, top - h * 0.3], [u, top - h * 0.3]], c); flat([[u + w * 0.58, top - h], [u + w, top - h], [u + w, top - h * 0.3], [u + w * 0.5, top - h * 0.3]], c); } else if (kind === 'sock') { flat([[u, top - h * 0.75], [u + w * 0.5, top - h * 0.75], [u + w * 0.5, top], [u, top]], c); flat([[u, top - h], [u + w, top - h], [u + w * 0.9, top - h * 0.72], [u, top - h * 0.7]], c2 || c); }
    for (const t of [u + w * 0.12, u + w * 0.88]) { const m = p(t / L); this.vis(m[0] - 0.012, top - 0.035, m[1] - 0.012, m[0] + 0.012, top + 0.045, m[1] + 0.012, C.straw, { under: true }); }
  }
  return this;
};

/** Pipe along a list of points, with flanges at the corners; decoration. */
MapBuilder.prototype.pipe = function pipe(pts, r = 0.05, c = C.ash) {
  const id = this.nid();
  for (let i = 0; i + 1 < pts.length; i++) { this.tube(...pts[i], ...pts[i + 1], r, c, { n: r > 0.12 ? 10 : 7, id, caps: r > 0.08 && (i === 0 || i + 2 === pts.length) }); if (i) this.ball(...pts[i], r * 1.3, c, { n: 7, m: 4, id }); }
  return this;
};

/** Rain pipe on an outside wall: (x, z) at the wall, facing dir. */
MapBuilder.prototype.drain = function drain(x, z, y0, y1, dir, c = C.slate) {
  const [dx, dz] = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] }[dir], px = x + dx * 0.09, pz = z + dz * 0.09, id = this.tube(px, y0 + 0.18, pz, px, y1, pz, 0.055, c, { n: 7, caps: false });
  this.tube(px, y0 + 0.2, pz, px + dx * 0.16, y0 + 0.05, pz + dz * 0.16, 0.055, c, { n: 7, id });
  for (let y = y0 + 1; y < y1; y += 1.9) this.tube(px, y, pz, px, y + 0.05, pz, 0.075, dim(c, 0.85), { n: 7 });
  return this;
};
