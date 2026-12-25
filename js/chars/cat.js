// What a GRAFIT cat is made of: coats, fur, scarf and the shapes that stickman.js hangs on its skeleton.
//
// Head, chest, belly, front paw and hind foot were sculpted (assets/parts/cat.bin, our own design); limbs, tail, eyes and
// scarf are built here. Without the file a plainer cat is built from the same tufts, so nothing ever waits or breaks.
// All pieces of one cat are rigid and overlap: every end is a round tuft of fur, so a bent knee or elbow shows no seam.
//
// Vertex data besides the usual ones: aMark vec4 = how much of the light fur, of the dark markings, of pink skin and of the
// calico patch a spot has. The colours themselves come per instance: instanceColor is the coat, aPal packs the other three.
//
// cat.bin, little endian: 'CAT1', uint32 number of parts; per part: 8 bytes name, uint32 V, uint32 I, float32 extent, then
// V * 3 int16 position, V * 3 int8 normal, V uint8 tone (/128), V * 4 uint8 marks, V uint8 outline id, padding to 4 bytes,
// I * uint16 indices, padding to 4 bytes.

import * as THREE from 'three';

const TAU = Math.PI * 2;
const mixN = (a, b, t) => a + (b - a) * t;
const step01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------------------------------ coats
// base, light (muzzle, bib, toes), dark (stripes), patch (calico), iris; which limbs wear another colour.
export const COATS = [
  { id: 'tabby', base: [0.47, 0.45, 0.42], light: [0.80, 0.77, 0.70], dark: [0.20, 0.19, 0.18], patch: [0.47, 0.45, 0.42], iris: [0.62, 0.68, 0.30], socks: 0 },
  { id: 'tuxedo', base: [0.15, 0.145, 0.15], light: [0.90, 0.88, 0.82], dark: [0.10, 0.10, 0.105], patch: [0.15, 0.145, 0.15], iris: [0.85, 0.66, 0.20], socks: 1 },
  { id: 'ginger', base: [0.72, 0.46, 0.25], light: [0.90, 0.82, 0.68], dark: [0.50, 0.27, 0.13], patch: [0.72, 0.46, 0.25], iris: [0.78, 0.62, 0.24], socks: 0 },
  { id: 'cream', base: [0.84, 0.76, 0.62], light: [0.94, 0.90, 0.82], dark: [0.70, 0.58, 0.43], patch: [0.84, 0.76, 0.62], iris: [0.45, 0.60, 0.68], socks: 0 },
  { id: 'calico', base: [0.88, 0.85, 0.78], light: [0.94, 0.91, 0.85], dark: [0.74, 0.72, 0.67], patch: [0.70, 0.43, 0.22], iris: [0.58, 0.66, 0.32], socks: 0, mixed: true },
  { id: 'smoke', base: [0.36, 0.40, 0.47], light: [0.62, 0.65, 0.69], dark: [0.24, 0.27, 0.33], patch: [0.36, 0.40, 0.47], iris: [0.84, 0.58, 0.22], socks: 0 },
];
const SOOT = [0.17, 0.16, 0.16];
/** Everything personal follows from name and colour alone, so everybody in a match sees the same cat. */
export function coatFor(name, color) {
  let h = 2166136261;
  for (const c of name + String(color).toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  const coat = COATS[(h >>> 4) % COATS.length], k = 0.93 + 0.14 * (((h >>> 20) & 255) / 255);
  const tint = (c) => c.map((v) => Math.min(1, v * k));
  const c = { id: coat.id, base: tint(coat.base), light: coat.light, dark: tint(coat.dark), patch: tint(coat.patch), iris: coat.iris, socks: coat.socks };
  // Colour of each limb: upper arms, forearms, thighs, shins (left, right), tail root and tip.
  const L = c.limbs = Array(8).fill(c.base); c.tail = c.base; c.tip = coat.id === 'tuxedo' ? c.light : coat.id === 'tabby' || coat.id === 'ginger' ? c.dark : c.base;
  if (coat.mixed) { c.limbs = L.slice(); c.limbs[0] = c.limbs[2] = c.patch; c.limbs[5] = SOOT; c.tail = SOOT; c.tip = c.patch; c.limbs[6] = c.patch; }
  return { coat: c, trait: ((h >>> 16) & 1023) / 1023, ready: (h >>> 12) % 3 === 0 ? 1 : 0, ear: ((h >>> 8) & 15) / 15 };
}
/** Three 0..1 components in one float, unpacked by the vertex shader. */
export const pack = (c) => Math.round(Math.min(1, c[0]) * 255) * 65536 + Math.round(Math.min(1, c[1]) * 255) * 256 + Math.round(Math.min(1, c[2]) * 255);

// ------------------------------------------------------------------------------------------ material
let mat = null;
/** The shared 'instanced' pencil with markings. If its source ever changes shape, cats are simply of one colour. */
export function furMaterial(materials) {
  if (mat) return mat;
  const base = materials.sketchMaterial('instanced'), a = 'in vec2 aCap;', b = 'vC *= instanceColor;';
  let vs = base.vertexShader;
  if (!vs || !vs.includes(a) || !vs.includes(b)) return base;
  vs = vs.replace(a, a + '\nin vec4 aMark;\nin vec3 aPal;\nvec3 unpack3(float v) { return vec3(floor(v / 65536.0), floor(mod(v, 65536.0) / 256.0), mod(v, 256.0)) / 255.0; }')
    .replace(b, `{
    vec3 fur = mix(instanceColor, unpack3(aPal.z), aMark.w);
    fur = mix(fur, unpack3(aPal.y), aMark.y);
    fur = mix(fur, unpack3(aPal.x), aMark.x);
    vC *= mix(fur, vec3(0.56, 0.33, 0.31), aMark.z);
  }`);
  mat = new THREE.RawShaderMaterial({ name: 'sketch-fur', glslVersion: THREE.GLSL3, defines: base.defines, vertexShader: vs, fragmentShader: base.fragmentShader, uniforms: base.uniforms, side: base.side });
  mat.defaultAttributeValues = { ...base.defaultAttributeValues, aMark: [0, 0, 0, 0], aPal: [0, 0, 0] };
  return mat;
}

// ------------------------------------------------------------------------------------------ building fur
/** Collects vertices: position, normal, tone, four marks, outline id, cap (offset in radii, 1 = true normals). */
export class Fur {
  constructor() { this.p = []; this.n = []; this.t = []; this.m = []; this.id = []; this.k = []; this.i = []; }
  get size() { return this.t.length; }
  vert(p, n, tone = 1, mark = null, id = 0, cap = 0, round = 0) {
    this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.t.push(tone); this.m.push(...(mark || [0, 0, 0, 0])); this.id.push(id); this.k.push(cap, round);
    return this.t.length - 1;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  /**
   * One pointed lock of fur at p: n = outwards, d = the way it lies, l long, w wide, rising by `lift` * l. Dark at the root,
   * pale at the tip, so that each one reads as a stroke. `flat` keeps y from the root and puts the rest into the cap offset.
   */
  tuft(p, n, d, l, w, lift, tone, mark, id, limb = 0) {
    const s = [n[1] * d[2] - n[2] * d[1], n[2] * d[0] - n[0] * d[2], n[0] * d[1] - n[1] * d[0]], at = (a, b, c) => [0, 1, 2].map((k) => p[k] + s[k] * a + d[k] * b + n[k] * c), put = (q, m, t) => {
      if (!limb) return this.vert(q, m, t, mark, id);
      return this.vert([q[0], p[1], q[2]], m, t, mark, id, q[1] - p[1], 1);
    };
    const side = (k) => { const v = [0, 1, 2].map((q) => n[q] * 0.8 + s[q] * k - d[q] * 0.15), e = Math.hypot(...v); return v.map((x) => x / e); };
    const a = put(at(-w / 2, 0, -w * 0.12), side(-0.6), tone * 0.80), b = put(at(w / 2, 0, -w * 0.12), side(0.6), tone * 0.80), c = put(at(0, l * 0.25, w * 0.26 + l * lift * 0.3), n, tone * 1.02), e = put(at(0, l, l * lift), n, tone * 1.16);
    // s = n x d: left, right and the ridge between them, wound to face outwards.
    this.i.push(a, e, c, c, e, b, a, b, e);
    return this;
  }
  /** Rings [y, x half, z0, z1, tone, mark] closed at both ends. */
  loft(rows, seg, id, { power = 1 } = {}) {
    const base = this.size, pw = (v) => Math.sign(v) * Math.abs(v) ** power, first = this.i.length;
    rows.forEach(([y, w, z0, z1, tone = 1, mark]) => { for (let j = 0; j < seg; j++) { const a = (j / seg) * TAU; this.vert([pw(Math.sin(a)) * w, y, (z0 + z1) / 2 + pw(Math.cos(a)) * (z1 - z0) / 2], [0, 0, 0], tone, mark, id); } });
    for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < seg; j++) { const a = base + i * seg + j, b = base + i * seg + (j + 1) % seg; this.i.push(a, b, b + seg, a, b + seg, a + seg); }
    for (const top of [0, 1]) { const r = rows[top ? rows.length - 1 : 0], o = base + (top ? (rows.length - 1) * seg : 0), c = this.vert([0, r[0], (r[2] + r[3]) / 2], [0, 0, 0], r[4], r[5], id); for (let j = 0; j < seg; j++) { const a = o + j, b = o + (j + 1) % seg; if (top) this.i.push(a, b, c); else this.i.push(b, a, c); } }
    return this.smooth(base, first);
  }
  smooth(base, first) {
    const p = this.p, n = this.n, t = this.i;
    for (let k = first; k < t.length; k += 3) {
      const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const o of [a, b, c]) { n[o] += x; n[o + 1] += y; n[o + 2] += z; }
    }
    for (let o = base * 3; o < n.length; o += 3) { const l = Math.hypot(n[o], n[o + 1], n[o + 2]) || 1; n[o] /= l; n[o + 1] /= l; n[o + 2] /= l; }
    return this;
  }
  done() {
    const g = new THREE.BufferGeometry(), F = THREE.Float32BufferAttribute, c = new Float32Array(this.t.length * 3);
    this.t.forEach((v, i) => { c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = v; });
    g.setAttribute('position', new F(this.p, 3)); g.setAttribute('normal', new F(this.n, 3)); g.setAttribute('color', new F(c, 3));
    g.setAttribute('aId', new F(this.id, 1)); g.setAttribute('aCap', new F(this.k, 2)); g.setAttribute('aMark', new F(this.m, 4)); g.setIndex(this.i);
    return g;
  }
}
/** Small repeatable randomness for tufts. */
export function dice(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

/** Furry limb along Y with radius 1 (see limbGeometry): fluff in rings that point to its far end. One shape for arms, legs, tail. */
function limb(far) {
  const f = new Fur(), seg = far ? 6 : 8, R = (y) => 1 - 0.14 * (y + 0.5), rows = far
    ? [[-0.5, -90, 1], [-0.5, -40, 1], [-0.35, 0, 1], [0.5, 0, 0.88], [0.5, 50, 0.88], [0.5, 90, 0.88]]
    : [[-0.5, -90, 1], [-0.5, -52, 1], [-0.5, -14, 1], [0.05, 0, 0.96], [0.5, 0, 0.88], [0.5, 48, 0.88], [0.5, 90, 0.88]];
  const band = (y) => [0, y > -0.32 && y < -0.12 ? 0.8 : y > 0.12 && y < 0.32 ? 0.8 : 0, 0, 0];
  rows.forEach(([y, lat, r]) => { for (let j = 0; j < seg; j++) { const a = (j / seg) * TAU, c = Math.cos(lat * TAU / 360), s = Math.sin(lat * TAU / 360), x = Math.sin(a) * c, z = Math.cos(a) * c; f.vert([x * r, y, z * r], [x, s, z], far ? 0.95 : 0.84, band(y), 0, s * r * 0.9, 1); } });
  for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < seg; j++) { const a = i * seg + j, b = i * seg + (j + 1) % seg; if (i) f.tri(a, b, b + seg); if (i < rows.length - 2) f.tri(a, b + seg, a + seg); }
  const rnd = dice(11), ring = far ? [[-0.2, 4], [0.25, 4]] : [[-0.42, 7], [-0.16, 8], [0.1, 8], [0.36, 8]];
  ring.forEach(([y, n], q) => { for (let j = 0; j < n; j++) {
    const a = ((j + (q & 1) * 0.5 + (rnd() - 0.5) * 0.5) / n) * TAU, x = Math.sin(a), z = Math.cos(a), r = R(y) * 0.97, yy = y + (rnd() - 0.5) * 0.08;
    f.tuft([x * r, yy, z * r], [x, 0, z], [0, 1, 0], (far ? 1.5 : 1.0) + rnd() * 0.36, (far ? 1.1 : 0.88) + rnd() * 0.24, 0.10 + rnd() * 0.10, 0.92 + rnd() * 0.12, band(yy), 0, 1);
  } });
  return f.done();
}

/** One eye, facing -Z, about 1 wide: heavy upper lid, dark rim, iris, tall pupil, a spark of light. */
function eye() {
  const f = new Fur(), n = [0, 0, -1];
  const lid = (a, k) => { const y = Math.sin(a) * 0.40; return [Math.cos(a) * 0.5 * k, Math.min(y, 0.245 + 0.05 * Math.cos(a)) * k]; };
  const disc = (m, z, tone, at) => { const c = f.vert([0, at ? at(0, 0)[1] : -0.03, z], n, tone, null, 0), b = f.size; for (let j = 0; j < m; j++) { const q = at((j / m) * TAU, 1); f.vert([q[0], q[1], z + 0.10 * (q[0] * q[0])], n, tone, null, 0); } for (let j = 0; j < m; j++) f.tri(c, b + (j + 1) % m, b + j); };
  disc(12, 0, 0.05, (a, k) => lid(a, k)); disc(12, -0.03, 1.05, (a, k) => { const q = lid(a, k * 0.84); return [q[0], q[1] - 0.012]; });
  disc(8, -0.055, 0.03, (a, k) => [Math.cos(a) * 0.135 * k, Math.min(Math.sin(a) * 0.32, 0.215) * k - 0.005]); disc(5, -0.08, 2.6, (a, k) => [Math.cos(a) * 0.062 * k + 0.09, Math.sin(a) * 0.062 * k + 0.115]);
  return f.done();
}

/** Loose knitted ring round the neck, origin at the neck base. Thick folds, lower in front, turned over at the top. */
function wrap() {
  const f = new Fur(), n = 16, m = 6;
  for (const [k, y, R, r, id] of [[0, -0.030, 0.185, 0.050, 0], [1, 0.026, 0.166, 0.044, 1]]) {
    const base = f.size, first = f.i.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
      const a = (i / n) * TAU, b = (j / m) * TAU, wob = 1 + 0.09 * Math.sin(a * 5 + k * 2) + 0.05 * Math.sin(a * 9 + b), rr = R + Math.cos(b) * r * 0.92 * wob, front = -Math.cos(a);
      f.vert([Math.sin(a) * rr * 1.06, y + Math.sin(b) * r * 1.12 * wob - 0.016 * front + 0.006 * Math.sin(a * 3 + k), Math.cos(a) * rr * 0.98 - 0.012], [0, 0, 0], Math.sin(b) > 0.3 ? 1.06 : Math.sin(b) < -0.4 ? 0.72 : 0.92, null, id);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = base + i * m + j, b = base + i * m + (j + 1) % m, c = base + ((i + 1) % n) * m + j, d = base + ((i + 1) % n) * m + (j + 1) % m; f.i.push(a, c, d, a, d, b); }
    f.smooth(base, first);
  }
  return f.done();
}
/** A length of scarf: Y from -0.5 to 0.5, 1 wide, 1 thick; ribs along it, `fringe` ends in threads. */
function cloth(fringe) {
  const f = new Fur(), xs = [-0.5, -0.17, 0.17, 0.5], hump = [0, 0.35, 0.2, -0.1];
  const top = fringe ? 0.22 : 0.54;
  for (const s of [1, -1]) {
    const b = f.size;
    for (const y of [-0.54, top]) xs.forEach((x, i) => f.vert([x, y, hump[i] + s * 0.5], [x * 0.5, 0, s], i & 1 ? 1.05 : 0.9, null, 0));
    for (let i = 0; i < 3; i++) if (s > 0) f.i.push(b + i, b + i + 1, b + i + 5, b + i, b + i + 5, b + i + 4); else f.i.push(b + i, b + i + 5, b + i + 1, b + i, b + i + 4, b + i + 5);
    if (fringe) for (let i = 0; i < 4; i++) { const x = -0.375 + i * 0.25, a = f.vert([x - 0.10, top, 0.1 + s * 0.3], [0, 0, s], 0.8), c = f.vert([x + 0.10, top, 0.1 + s * 0.3], [0, 0, s], 0.8), e = f.vert([x + 0.03, 0.56 + 0.05 * (i & 1), 0.1 + s * 0.1], [0, 0, s], 1.1); if (s > 0) f.tri(a, c, e); else f.tri(a, e, c); }
  }
  for (const k of [0, 3]) { const s = k ? 1 : -1, z = hump[k], b = f.size; for (const [y, d] of [[-0.54, 0.5], [-0.54, -0.5], [top, 0.5], [top, -0.5]]) f.vert([xs[k], y, z + d], [s, 0, 0], 0.8); if (k) f.i.push(b, b + 1, b + 3, b, b + 3, b + 2); else f.i.push(b, b + 3, b + 1, b, b + 2, b + 3); }
  return f.done();
}

// ------------------------------------------------------------------------------------------ the plain cat
const LIGHT = [1, 0, 0, 0], DARK = [0, 0.8, 0, 0], PINK = [0, 0, 1, 0];
/** Fur on an ellipsoid: rows of tufts that lie downwards. */
function shag(f, c, r, rows, l, w, mark, seed, skip) {
  const rnd = dice(seed);
  rows.forEach(([lat, n], q) => { for (let j = 0; j < n; j++) {
    const a = ((j + (q & 1) * 0.5 + (rnd() - 0.5) * 0.4) / n) * TAU, cl = Math.cos(lat), d = [Math.sin(a) * cl, Math.sin(lat), Math.cos(a) * cl], p = d.map((v, k) => c[k] + v * r[k] * 0.98), m = d.map((v, k) => v / r[k]), e = Math.hypot(...m), n0 = m.map((v) => v / e);
    if (skip && skip(p)) continue;
    const dn = [0 - n0[0] * -n0[1], -1 - n0[1] * -n0[1], 0 - n0[2] * -n0[1]], dl = Math.hypot(...dn) || 1;
    f.tuft(p, n0, dn.map((v) => v / dl), l * (0.8 + rnd() * 0.5), w * (0.8 + rnd() * 0.4), 0.3, 0.94 + rnd() * 0.12, mark ? mark(p) : null, 0);
  } });
}

function plainHead(far) {
  const f = new Fur(), seg = far ? 9 : 16, light = (p) => (p[2] < -0.10 && p[1] < 0.0 && Math.abs(p[0]) < 0.10 ? LIGHT : p[1] > 0.06 && Math.abs(p[0]) < 0.09 && Math.abs(((p[0] + 0.3) % 0.045) - 0.022) < 0.009 ? DARK : null);
  const ball = (cx, cy, cz, rx, ry, rz, id, mark, sg = seg) => f.loft([-0.98, -0.8, -0.45, 0, 0.45, 0.8, 0.98].map((s) => { const c = Math.sqrt(1 - s * s); return [cy + s * ry, rx * c, cz - rz * c, cz + rz * c, 0.92, mark]; }), sg, id);
  ball(0, 0, 0, 0.19, 0.145, 0.165, 0, null); ball(0, -0.05, -0.155, 0.075, 0.05, 0.06, 0, LIGHT, 8); ball(0, -0.022, -0.212, 0.02, 0.014, 0.012, 2, PINK, 5);
  for (const s of [-1, 1]) for (const [k, mark, z] of [[1, null, 0], [0.68, PINK, -0.012]]) { const b = f.size, P = [[0.05, 0.10, -0.02], [0.17, 0.05, -0.02], [0.15, 0.225, -0.03], [0.12, 0.07, 0.05]], c = [0.123, 0.11, -0.02]; for (const p of P) f.vert([s * (c[0] + (p[0] - c[0]) * k), c[1] + (p[1] - c[1]) * k, z + c[2] + (p[2] - c[2]) * k], [0, 0.2, p[2] > 0 ? 1 : -1], 0.95, mark); const t = [[0, 2, 1], [0, 3, 2], [1, 2, 3]]; for (const [x, y, w] of t) if (s > 0) f.tri(b + x, b + y, b + w); else f.tri(b + x, b + w, b + y); }
  if (!far) shag(f, [0, 0, 0], [0.19, 0.145, 0.165], [[0.5, 14], [0.15, 18], [-0.2, 18], [-0.55, 14]], 0.075, 0.05, light, 5, (p) => p[2] < -0.09 && Math.abs(p[0]) < 0.12);
  return f.done();
}
function plainTrunk(rows, tufts, far, seed) {
  const f = new Fur(), bib = (p) => (p[2] < -0.05 && Math.abs(p[0]) < 0.12 ? LIGHT : null);
  f.loft(rows, far ? 9 : 14, 0);
  if (!far) { const lo = rows[0][0], hi = rows[rows.length - 1][0], w = Math.max(...rows.map((r) => r[1])), d = Math.max(...rows.map((r) => (r[3] - r[2]) / 2)), z = rows.reduce((s, r) => s + (r[2] + r[3]) / 2, 0) / rows.length; shag(f, [0, (lo + hi) / 2, z], [w, (hi - lo) / 2, d], tufts, 0.11, 0.075, bib, seed); }
  return f.done();
}
function plainPaw() {
  const f = new Fur();
  f.loft([[-0.075, 0.034, -0.034, 0.034], [-0.03, 0.048, -0.030, 0.040], [0.02, 0.056, -0.022, 0.036], [0.055, 0.046, -0.026, 0.024]], 9, 0);
  for (let i = 0; i < 4; i++) { const x = (i - 1.5) * 0.027; f.loft([[0.026, 0.010, -0.052, -0.024], [0.042, 0.0165, -0.060, 0.008], [0.062, 0.0165, -0.052, 0.012], [0.076, 0.008, -0.036, -0.006]].map((r) => [...r, 1, LIGHT]), 6, 1 + (i & 1)); for (let v = f.size - 26; v < f.size; v++) f.p[v * 3] += x; }
  return f.done();
}
function plainFoot() {
  const f = new Fur();
  f.loft([[-0.085, 0.030, -0.028, 0.05], [-0.04, 0.056, -0.029, 0.11], [0.03, 0.066, -0.029, 0.095], [0.10, 0.072, -0.029, 0.05], [0.15, 0.064, -0.029, 0.03]], 10, 0);
  for (let i = 0; i < 4; i++) { const x = (i - 1.5) * 0.036; f.loft([[0.10, 0.012, -0.029, 0.03], [0.13, 0.021, -0.029, 0.044], [0.165, 0.021, -0.029, 0.034], [0.19, 0.010, -0.026, 0.01]].map((r) => [...r, 1, LIGHT]), 6, 1 + (i & 1)); for (let v = f.size - 26; v < f.size; v++) f.p[v * 3] += x; }
  return f.done();
}
const CHEST_ROWS = [[-0.42, 0.13, -0.14, 0.09], [-0.32, 0.215, -0.19, 0.14], [-0.18, 0.225, -0.175, 0.145], [-0.06, 0.20, -0.14, 0.12], [0.03, 0.11, -0.10, 0.09]];
const BELLY_ROWS = [[-0.16, 0.12, -0.17, 0.12], [-0.08, 0.215, -0.25, 0.19], [0.06, 0.25, -0.275, 0.21], [0.20, 0.245, -0.25, 0.19], [0.32, 0.21, -0.20, 0.15], [0.40, 0.12, -0.12, 0.09]];
/** The cat that needs no file. */
function plain(name) {
  switch (name) {
    case 'head': return plainHead(false); case 'headF': return plainHead(true);
    case 'chest': return plainTrunk(CHEST_ROWS, [[0.6, 14], [0.2, 16], [-0.2, 16], [-0.55, 12]], false, 3); case 'chestF': return plainTrunk(CHEST_ROWS, null, true, 0);
    case 'belly': return plainTrunk(BELLY_ROWS, [[0.5, 14], [0.12, 16], [-0.25, 16], [-0.6, 12]], false, 7); case 'bellyF': return plainTrunk(BELLY_ROWS, null, true, 0);
    case 'paw': return plainPaw(); default: return plainFoot();
  }
}

// ------------------------------------------------------------------------------------------ loading
const sculpted = new Map();
let loading = null;
function decode(buf) {
  const h = new DataView(buf);
  if (h.getUint32(0, true) !== 0x31544143) throw new Error('not a cat');
  let o = 8;
  for (let q = h.getUint32(4, true); q > 0; q--) {
    let name = ''; for (let i = 0; i < 8; i++) { const c = h.getUint8(o + i); if (c) name += String.fromCharCode(c); }
    const V = h.getUint32(o + 8, true), I = h.getUint32(o + 12, true), k = h.getFloat32(o + 16, true) / 32767; o += 20;
    if (!V || !I || V > 65535 || o + V * 15 + I * 2 > buf.byteLength + 3) throw new Error('broken file');
    const f = new Float32Array(V * 3), n = new Float32Array(V * 3), c = new Float32Array(V * 3), m = new Float32Array(V * 4), d = new Float32Array(V), x = new Uint16Array(I);
    for (let i = 0; i < V * 3; i++) { f[i] = h.getInt16(o + i * 2, true) * k; n[i] = h.getInt8(o + V * 6 + i) / 127; c[i] = h.getUint8(o + V * 9 + ((i / 3) | 0)) / 128; }
    for (let i = 0; i < V * 4; i++) m[i] = h.getUint8(o + V * 10 + i) / 255;
    for (let i = 0; i < V; i++) d[i] = h.getUint8(o + V * 14 + i);
    o = Math.ceil((o + V * 15) / 4) * 4;
    for (let i = 0; i < I; i++) { x[i] = h.getUint16(o + i * 2, true); if (x[i] >= V) throw new Error('broken index'); }
    o = Math.ceil((o + I * 2) / 4) * 4;
    const g = new THREE.BufferGeometry(), B = THREE.BufferAttribute;
    g.setAttribute('position', new B(f, 3)); g.setAttribute('normal', new B(n, 3)); g.setAttribute('color', new B(c, 3)); g.setAttribute('aId', new B(d, 1)); g.setAttribute('aCap', new B(new Float32Array(V * 2), 2)); g.setAttribute('aMark', new B(m, 4));
    sculpted.set(name, g.setIndex(new B(x, 1)));
  }
}
/** Fetches the sculpted cat once. A missing, slow or broken file only means the plain cat; it never stops the game. */
export function loadCat(patience = 5000) {
  return loading || (loading = (async () => {
    try {
      const r = await fetch(new URL('../../assets/parts/cat.bin', import.meta.url), { signal: AbortSignal.timeout(patience) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      decode(await r.arrayBuffer());
    } catch (err) { sculpted.clear(); console.warn('Wyrzeźbiony kot niedostępny, zostaje prostszy:', String(err)); }
  })());
}
/** The same shape for the other side of the body. */
function mirror(g) {
  const c = g.clone(), p = c.attributes.position, n = c.attributes.normal, x = c.index.array;
  for (let i = 0; i < p.count; i++) { p.setX(i, -p.getX(i)); n.setX(i, -n.getX(i)); }
  for (let i = 0; i < x.length; i += 3) { const t = x[i + 1]; x[i + 1] = x[i + 2]; x[i + 2] = t; }
  return c;
}
export const SCULPTED = ['head', 'headF', 'chest', 'chestF', 'belly', 'bellyF', 'pawL', 'pawR', 'footL', 'footR'];
/** A fresh geometry for one piece: sculpted when it was loaded, otherwise the plain one. */
export function catShape(name) {
  if (name === 'limb' || name === 'limbF') return limb(name === 'limbF');
  if (name === 'eye') return eye();
  if (name === 'wrap') return wrap();
  if (name === 'cloth' || name === 'fringe') return cloth(name === 'fringe');
  const side = /^(paw|foot)([LR])$/.exec(name), key = side ? side[1] : name, g = sculpted.get(key), s = g ? g.clone() : plain(key);
  return side && side[2] === 'L' ? mirror(s) : s;
}
export { mixN, step01 };
