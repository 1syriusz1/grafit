// GRAFIT pencil materials. Everything that is drawn into the G-buffer is made here.
//
// G-BUFFER (two RGBA8 targets + depth)
//   location 0  oColor   rgb = what the pencils did to the paper, as transmittance (1 = bare paper, 0 = solid graphite)
//                        a   = how much of the outline underneath survives (opaque surfaces 1, smoke lowers it; on
//                              dark maps also how much light falls there: dark lines do not show on black)
//   location 1  oNormal  rgb = world normal * k * 0.5 + 0.5, a = object id / 255
//                        k = 1 world, 0.75 view model, 0.5 figures ('instanced'): the final pass uses it to give
//                        figures a bolder contour and a halo of bare paper.
//
// sketchMaterial(kind, side = 'front' | 'double')      cached, never dispose or clone it
//   Attributes common to all kinds (missing ones fall back to the value in brackets):
//     position vec3, normal vec3, color vec3 [1,1,1] display-space 0..1 (white = bare paper), aId float [1] 0..255
//     color may be an RGBA8 attribute: for 'static' its fourth byte names the material (255 = unknown, 240 = glass,
//     else 2 * index in SURFACES + 1 if the grain of the wood stands upright). SketchRenderer.setEnvironment() fills
//     it in from the colliders, so map code only has to leave it at 255.
//   'static'     map geometry. Hatching sticks to world space. Casts the baked sun shadow
//                (mesh.castShadow is ignored; set mesh.userData.noShadow = true to opt out).
//   'object'     a moving Mesh (props, grenades, dropped weapons). Hatching sticks to the object.
//   'instanced'  InstancedMesh. Uses instanceMatrix, instanceColor vec3 [1,1,1] (multiplied with color) and
//                aInstId float [0] (InstancedBufferAttribute, added to aId). Normals are right under any
//                non-uniform scale. The shape is never thinner than about 3 px around its local Y axis.
//                Set mesh.frustumCulled = false for moving crowds. Meant for figures: solid, dark, bold.
//                Optional attribute aCap vec2 [0,0], see limbGeometry(): round caps that do not stretch.
//   'view'       children of renderer.viewRoot (weapon and own hands), coordinates in view space.
//   No uniforms need to be set by users: everything comes from the shared `sketch` object, which
//   SketchRenderer refreshes every frame.
//
// limbGeometry(radialSegments, capSegments)   unit capsule along Y for 'instanced': the axis runs from y = -0.5 to
//   +0.5 with radius 1. Instance scale = (radius, distance between the joints, radius); the hemispherical caps
//   keep the limb radius whatever the length, so one InstancedMesh draws every bone of every figure.
//
// inkMaterial(opts)   transparent marks: smoke, flashes, tracers, decals, glass. Depth-tested, never writes depth,
//   fades the outlines behind it by its own opacity. One material per call: keep and reuse it.
//   opts = {
//     mode: 'billboard'  instanced quad turned to the camera
//           'decal'      instanced quad lying on a surface (iDir.xyz = surface normal)
//           'streak'     instanced ribbon from iPos.xyz along iDir.xyz for iData.z metres, turned to the camera
//           'mesh'       an ordinary Mesh with position/normal/color/uv (missing uv = 0,0); glass, laser dots
//     shape: 'puff' | 'burst' | 'splat' | 'hole' | 'blob' | 'dash' | 'ring' | 'glass' | 'solid'
//            or GLSL: 'vec4 ink(vec2 uv, vec4 color, vec4 data) { ... }' -> rgb pigment (1 = paper white), a coverage.
//            uv is 0..1, data = iData. Helpers in scope: uTime, uBoil (seed that changes 8x per second),
//            vec4 noiseTex(vec2 uv) smooth tiling noise 0..1, vec4 hatchTex(vec2 uv) strokes, float hash1(float).
//     map: THREE.Texture (its red channel multiplies the coverage), cols: 1, rows: 1 (atlas cell = floor(iData.w)),
//     opacity: 1 (uniform uOpacity), depthTest: true, side: 'double',
//     minPx: 0 (billboard/streak never thinner than this many pixels),
//     uniforms: { name: { value } } extra uniforms (declare them in your shape source)
//     glow: 0..1 how much of the mark shines by itself in the dark (default: 1 for streaks and the shape 'burst',
//           0 for decals, glass and puffs; a custom billboard shines where its pigment is fiery, a custom mesh where
//           it is saturated). A shape may also decide per pixel: write the global float gGlow (0..1) in ink().
//     wet: false turns off the sheen that saturated decals (paint) get by themselves
//   }
//   On maps with MapData.dark every mark that does not shine is lit like the surfaces around it.
// inkQuads(max) -> InstancedBufferGeometry with the per-instance attributes of the three instanced modes
//   (all DynamicDrawUsage; set geometry.instanceCount and attribute.needsUpdate = true yourself):
//     iPos   vec4  centre xyz, size in metres (width of a streak)
//     iDir   vec4  direction or surface normal xyz, rotation in radians
//     iColor vec4  pigment rgb (display space), opacity
//     iData  vec4  x = life 0..1, y = seed 0..1, z = height/width ratio (0 means 1; streak: length in m), w = atlas cell/user
//   Put it in a THREE.Mesh with frustumCulled = false.
//
// A custom opaque material may be used too if it is a GLSL3 RawShaderMaterial that writes both outputs.
// MultiplyBlending and AdditiveBlending must not be used in this pass: they would destroy the normals.

import * as THREE from 'three';
import { Rng, TAU } from '../core/math.js';

// ------------------------------------------------------------------------------------------ textures

const smoothT = (t) => t * t * (3 - 2 * t);

/** Tiling value noise, `cells` lattice cells across the tile. Writes -1..1 into out (added with weight w). */
function addNoise(out, size, cells, w, r) {
  const lat = new Float32Array(cells * cells);
  for (let i = 0; i < lat.length; i++) lat[i] = r.next() * 2 - 1;
  const k = cells / size;
  for (let y = 0; y < size; y++) {
    const fy = y * k, y0 = Math.floor(fy), ty = smoothT(fy - y0);
    const r0 = (y0 % cells) * cells, r1 = ((y0 + 1) % cells) * cells;
    for (let x = 0; x < size; x++) {
      const fx = x * k, x0 = Math.floor(fx), tx = smoothT(fx - x0);
      const c0 = x0 % cells, c1 = (x0 + 1) % cells;
      const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * tx;
      const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * tx;
      out[y * size + x] += (a + (b - a) * ty) * w;
    }
  }
}

/** Soft round pencil tip dragged along a wrapped path; combines like ink on ink. */
function stamp(buf, size, x, y, radius, alpha) {
  const m = size - 1;
  const x0 = Math.floor(x - radius - 0.5), x1 = Math.ceil(x + radius + 0.5);
  const y0 = Math.floor(y - radius - 0.5), y1 = Math.ceil(y + radius + 0.5);
  for (let j = y0; j <= y1; j++) {
    for (let i = x0; i <= x1; i++) {
      const dx = i - x, dy = j - y;
      let a = radius + 0.5 - Math.sqrt(dx * dx + dy * dy);
      if (a <= 0) continue;
      a = (a > 1 ? 1 : a) * alpha;
      const o = (j & m) * size + (i & m);
      if (a > buf[o]) buf[o] = a;
    }
  }
}

/**
 * One family of parallel strokes that closes on the torus: lines along direction (dx, dy) with small integer
 * components, `count` lines, each broken into strokes with tapered ends and uneven pressure.
 */
function strokeFamily(buf, size, dx, dy, count, o, r) {
  const len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  const total = size * len;
  const pitch = size / (count * len);
  for (let i = 0; i < count; i++) {
    // Start points stepped along the axis that crosses every line once.
    const c = ((i + 0.5 + r.range(-o.jitter, o.jitter)) / count) * size;
    const sx = Math.abs(dy) >= Math.abs(dx) ? c / Math.abs(dy) : 0;
    const sy = Math.abs(dy) >= Math.abs(dx) ? 0 : c / Math.abs(dx);
    let s = r.range(0, total);
    const end = s + total;
    const ph = r.range(0, TAU), ph2 = r.range(0, TAU);
    const wob = r.range(0.4, 1) * o.wobble;
    while (s < end) {
      const L = Math.min(r.range(o.len[0], o.len[1]), end - s + 20);
      const press = r.range(o.press[0], o.press[1]);
      const off = r.range(-0.5, 0.5) * pitch * o.drift;
      const slope = r.range(-1, 1) * o.tilt;
      const w = r.range(o.width[0], o.width[1]) * 0.5;
      const step = Math.max(0.5, w * 0.6);
      for (let t = 0; t <= L; t += step) {
        const u = t / L;
        // Fast in, slow out: a flicked pencil lands hard and leaves light.
        const taper = Math.min(1, u / 0.06) * Math.min(1, (1 - u) / 0.28);
        const p = press * (0.35 + 0.65 * taper) * Math.min(1, taper * 3 + 0.05);
        const k = off + (u - 0.5) * slope * L + Math.sin((s + t) * TAU / total * 3 + ph) * wob + Math.sin((s + t) * TAU / total * 11 + ph2) * wob * 0.35;
        stamp(buf, size, sx + ux * (s + t) - uy * k, sy + uy * (s + t) + ux * k, w * (0.72 + 0.28 * taper), p);
      }
      s += L * r.range(o.gap[0], o.gap[1]);
    }
  }
}

/** RGBA8 512x512. R, G, B = three crossing hatch layers, A = streaky coloured-pencil fill. */
function makeHatch() {
  const S = 512, r = new Rng(4711);
  const a = new Float32Array(S * S), b = new Float32Array(S * S), c = new Float32Array(S * S), d = new Float32Array(S * S);
  const pencil = { jitter: 0.2, wobble: 0.9, len: [110, 300], press: [0.55, 1], drift: 0.25, tilt: 0.006, width: [1.25, 2.0], gap: [0.9, 1.04] };
  strokeFamily(a, S, 1, 1, 46, pencil, r);
  strokeFamily(b, S, 1, -2, 28, { ...pencil, press: [0.5, 0.95] }, r);
  strokeFamily(c, S, 1, 4, 18, { ...pencil, press: [0.55, 1], width: [1.3, 2.2] }, r);
  strokeFamily(d, S, 2, 1, 86, { jitter: 0.3, wobble: 1.1, len: [60, 240], press: [0.45, 1], drift: 0.6, tilt: 0.01, width: [2.0, 3.8], gap: [0.8, 1.0] }, r);
  const n = new Float32Array(S * S);
  addNoise(n, S, 128, 0.5, r); addNoise(n, S, 256, 0.5, r);
  const big = new Float32Array(S * S);
  addNoise(big, S, 6, 0.7, r); addNoise(big, S, 17, 0.3, r);
  const out = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    const g = 0.9 + 0.22 * n[i];
    out[i * 4] = Math.min(255, Math.max(0, a[i] * g * 255));
    out[i * 4 + 1] = Math.min(255, Math.max(0, b[i] * g * 255));
    out[i * 4 + 2] = Math.min(255, Math.max(0, c[i] * g * 255));
    out[i * 4 + 3] = Math.min(255, Math.max(0, (0.12 + d[i] * (0.8 + 0.22 * big[i])) * (0.93 + 0.12 * n[i]) * 255));
  }
  const t = new THREE.DataTexture(out, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

// Surfaces, in the order of the layers of grainTexture. World collision materials map onto them by name.
export const SURFACES = ['concrete', 'brick', 'plaster', 'wood', 'metal', 'dirt', 'carpet', 'tile'];
/** Metres covered by one tile of each layer (u, v). u runs along the ground on walls and along the grain on wood. */
const SURFACE_SPAN = [[1.7, 1.7], [1.0, 1.02], [2.3, 2.3], [1.3, 0.42], [0.8, 0.8], [1.5, 1.5], [0.34, 0.34], [1.2, 1.2]];

/**
 * What a pencil makes of each material: RG8 512x512x8. R = marks pressed into the paper, G = marks lifted with an eraser.
 * Drawn once at start; one fetch per pixel whatever the material.
 */
function makeGrain() {
  const S = 512, N = SURFACES.length, r = new Rng(60606);
  const out = new Uint8Array(S * S * 2 * N);
  let D, L, F;
  const layer = (i, draw) => {
    D = new Float32Array(S * S); L = new Float32Array(S * S); F = new Float32Array(S * S);
    draw();
    const o = i * S * S * 2;
    for (let k = 0; k < S * S; k++) {
      out[o + k * 2] = Math.min(255, Math.max(0, (D[k] + F[k]) * 255));
      out[o + k * 2 + 1] = Math.min(255, Math.max(0, L[k] * 255));
    }
  };
  /** A shaky line: from (x, y) towards angle a for len pixels, turning at random. */
  const crack = (buf, x, y, a, len, w, p, bend) => {
    const n = len / 0.7;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      stamp(buf, S, x, y, w * (1 - 0.6 * u), p * (1 - 0.55 * u));
      a += r.range(-bend, bend);
      x += Math.cos(a) * 0.7; y += Math.sin(a) * 0.7;
    }
    return a;
  };
  const dots = (buf, n, r0, r1, p0, p1) => { for (let i = 0; i < n; i++) stamp(buf, S, r.range(0, S), r.range(0, S), r.range(r0, r1), r.range(p0, p1)); };

  layer(0, () => {                                   // concrete: pores, form-board seams, a crack or two
    addNoise(F, S, 90, 0.10, r); addNoise(F, S, 11, 0.12, r);
    dots(D, 1500, 0.35, 0.8, 0.2, 0.6); dots(D, 130, 0.9, 2.1, 0.35, 0.75);
    for (let i = 0; i < 3; i++) for (let k = 0; k < 7; k++) crack(D, r.range(0, S), S * (i + 0.5) / 3 + r.range(-1.5, 1.5), r.range(-0.012, 0.012), r.range(40, 170), 0.7, r.range(0.2, 0.55), 0.01);
    for (let i = 0; i < 5; i++) crack(D, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(60, 210), 0.65, 0.75, 0.22);
    dots(L, 420, 0.5, 1.5, 0.2, 0.55);
  });
  layer(1, () => {                                   // brick: courses pressed unevenly, pitted faces
    addNoise(F, S, 60, 0.12, r); addNoise(F, S, 170, 0.12, r);
    const H = S / 12, W = S / 4;
    for (let j = 0; j < 12; j++) {
      const y = j * H;
      for (let x = r.range(0, 60), end = x + S; x < end;) { const len = r.range(50, 150); crack(D, x, y + r.range(-1, 1), r.range(-0.012, 0.012), len, r.range(0.8, 1.5), r.range(0.45, 0.95), 0.012); x += len * r.range(0.9, 1.15); }
      for (let i = 0; i < 4; i++) {
        const x = (i + (j & 1) * 0.5) * W + r.range(-2, 2);
        if (r.next() < 0.93) crack(D, x, y, Math.PI / 2 + r.range(-0.04, 0.04), H, r.range(0.8, 1.4), r.range(0.45, 0.95), 0.03);
        // Every few bricks one is burnt darker, or has a chipped corner.
        const q = r.next(), n = q < 0.22 ? 15 : q < 0.6 ? 6 : 2;
        for (let k = 0; k < n; k++) crack(D, x + r.range(4, W * 0.45), y + 4 + (k + r.range(0, 1)) * (H - 8) / n, r.range(-0.10, 0.02), r.range(W * 0.25, W * 0.52), r.range(0.6, 1.1), r.range(0.22, 0.5), 0.03);
        if (r.next() < 0.28) for (let k = 0; k < 5; k++) stamp(L, S, x + r.range(2, 13), y + r.range(1, 9), r.range(1.5, 4), 0.7);
      }
    }
    dots(D, 700, 0.4, 1.2, 0.3, 0.7); dots(L, 260, 0.5, 1.6, 0.2, 0.55);
  });
  layer(2, () => {                                   // plaster: trowel arcs, hairline cracks that branch, blisters
    addNoise(F, S, 7, 0.10, r); addNoise(F, S, 120, 0.08, r);
    for (let i = 0; i < 90; i++) { const a = r.range(0, TAU), n = 90, R = r.range(26, 70), x = r.range(0, S), y = r.range(0, S), da = r.range(0.5, 1.3), p = r.range(0.07, 0.2); for (let k = 0; k < n; k++) { const t = a + da * k / n; stamp(D, S, x + Math.cos(t) * R, y + Math.sin(t) * R, 0.8, p * Math.sin(Math.PI * k / n)); } }
    for (let i = 0; i < 6; i++) {
      const x = r.range(0, S), y = r.range(0, S), a = r.range(0, TAU), len = r.range(90, 240);
      crack(D, x, y, a, len, 0.75, 0.85, 0.20);
      for (let k = 0; k < 3; k++) crack(D, x + Math.cos(a) * len * 0.22 * k, y + Math.sin(a) * len * 0.22 * k, a + r.range(-1.3, 1.3), r.range(20, 70), 0.6, 0.6, 0.25);
    }
    dots(D, 420, 0.4, 0.9, 0.15, 0.5); dots(L, 90, 1.2, 3.4, 0.15, 0.4);
  });
  layer(3, () => {                                   // wood: grain along u that swims round the knots
    addNoise(F, S, 5, 0.08, r);
    const knots = []; for (let i = 0; i < 3; i++) knots.push([r.range(0, S), (i + r.range(0.25, 0.75)) * S / 3, r.range(9, 20)]);
    for (let i = 0; i < 64; i++) {
      const y0 = (i + r.range(-0.35, 0.35)) * S / 64, ph = r.range(0, TAU), amp = r.range(1, 3.5), w = r.range(0.7, 1.7), p = r.range(0.25, 0.8), cut = r.range(0.2, 0.5), cp = r.range(0, TAU);
      for (let x = 0; x < S; x += 0.8) {
        let y = y0 + Math.sin(x / S * TAU + ph) * amp + Math.sin(x / S * TAU * 3 + ph * 2) * amp * 0.4;
        for (const k of knots) { let dx = x - k[0]; dx -= Math.round(dx / S) * S; let dy = y - k[1]; dy -= Math.round(dy / S) * S; const g = Math.exp(-(dx * dx) / (k[2] * k[2] * 5) - (dy * dy) / (k[2] * k[2] * 2.2)); y += (dy < 0 ? -1 : 1) * g * k[2] * 0.95; }
        const lift = Math.sin(x / S * TAU * 2 + cp) * 0.5 + 0.5;
        stamp(D, S, x, y, w * (0.6 + 0.4 * lift), p * (lift < cut ? 0.25 : 1));
      }
    }
    for (const k of knots) for (let q = 0; q < 3; q++) for (let t = 0; t < TAU; t += 0.06) stamp(D, S, k[0] + Math.cos(t) * k[2] * (0.2 + q * 0.22) * 1.5, k[1] + Math.sin(t) * k[2] * (0.2 + q * 0.22) * 0.7, 0.8, 0.75);
    for (let i = 0; i < 26; i++) crack(L, r.range(0, S), r.range(0, S), r.range(-0.02, 0.02), r.range(20, 90), 0.8, 0.5, 0.01);
  });
  layer(4, () => {                                   // metal: brushed, scratched, rust creeping in from the seams
    for (let i = 0; i < 330; i++) crack(D, r.range(0, S), r.range(0, S), Math.PI / 2 + r.range(-0.03, 0.03), r.range(40, 240), r.range(0.5, 0.9), r.range(0.06, 0.28), 0.004);
    for (let i = 0; i < 9; i++) { const x = r.range(0, S), y = r.range(0, S), R = r.range(8, 26); for (let k = 0; k < 90; k++) { const a = r.range(0, TAU), d = R * Math.sqrt(r.next()); stamp(D, S, x + Math.cos(a) * d, y + Math.sin(a) * d * 1.5, r.range(0.5, 1.6), r.range(0.25, 0.7)); } }
    for (let i = 0; i < 46; i++) crack(L, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(14, 90), 0.6, r.range(0.35, 0.9), 0.015);
  });
  layer(5, () => {                                   // ground: grit, wet leaves, blades of dead grass
    addNoise(F, S, 40, 0.14, r); addNoise(F, S, 9, 0.14, r);
    dots(D, 1700, 0.5, 1.7, 0.25, 0.75);
    for (let i = 0; i < 260; i++) crack(D, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(5, 18), 0.8, r.range(0.35, 0.85), 0.12);
    for (let i = 0; i < 90; i++) { const x = r.range(0, S), y = r.range(0, S), R = r.range(3, 7), e = r.range(0.5, 1), t0 = r.range(0, TAU); for (let t = 0; t < 4.6; t += 0.14) stamp(D, S, x + Math.cos(t + t0) * R, y + Math.sin(t + t0) * R * e, 0.7, 0.7); }
    dots(L, 380, 0.7, 2.2, 0.25, 0.6);
  });
  layer(6, () => {                                   // cloth: over one, under one
    for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) {
      const x = (i + 0.5) * 16, y = (j + 0.5) * 16, a = (i + j) & 1 ? 0 : Math.PI / 2;
      for (let k = -1; k <= 1; k++) crack(D, x - Math.cos(a) * 7 - Math.sin(a) * k * 4 + r.range(-1, 1), y - Math.sin(a) * 7 + Math.cos(a) * k * 4 + r.range(-1, 1), a + r.range(-0.12, 0.12), r.range(9, 15), 0.9, r.range(0.25, 0.75), 0.02);
    }
    addNoise(F, S, 8, 0.12, r);
  });
  layer(7, () => {                                   // tiles: 15 cm grid, dirty joints, crazed glaze, a gleam
    const n = 8, W = S / n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i * W, y = j * W;
      crack(D, x, y + r.range(-0.6, 0.6), 0, W, r.range(0.9, 1.6), r.range(0.45, 0.95), 0.008); crack(D, x + r.range(-0.6, 0.6), y, Math.PI / 2, W, r.range(0.9, 1.6), r.range(0.45, 0.95), 0.008);
      const q = r.next();
      if (q < 0.24) for (let k = 0; k < 4; k++) crack(D, x + r.range(6, W - 6), y + r.range(6, W - 6), r.range(0, TAU), r.range(12, 34), 0.55, 0.55, 0.3);
      else if (q < 0.34) for (let k = 0; k < 9; k++) crack(D, x + 5, y + 5 + k * (W - 10) / 9, r.range(-0.05, 0.05), W - 10, 0.9, r.range(0.2, 0.42), 0.02);
      else if (q < 0.75) for (let k = 0; k < 3; k++) crack(L, x + W * 0.25 + k * 6, y + W * 0.3 + k * 2, 0.8, r.range(12, 26), 1.0, 0.8, 0.02);
      if (r.next() < 0.3) for (let k = 0; k < 12; k++) stamp(D, S, x + r.range(-3, 5), y + r.range(-3, 5), r.range(0.7, 2.1), 0.6);
    }
    addNoise(F, S, 9, 0.10, r);
  });

  const t = new THREE.DataArrayTexture(out, S, S, N);
  t.format = THREE.RGFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.unpackAlignment = 2; t.needsUpdate = true;
  return t;
}

/** RGBA8 256x256 tiling noise: R, G smooth (16 cells per tile), B smooth and slower (7 cells), A white noise. */
function makeNoise() {
  const S = 256, r = new Rng(90210);
  const ch = [0, 1, 2].map(() => new Float32Array(S * S));
  for (let k = 0; k < 2; k++) { addNoise(ch[k], S, 16, 0.62, r); addNoise(ch[k], S, 32, 0.28, r); addNoise(ch[k], S, 64, 0.1, r); }
  addNoise(ch[2], S, 7, 0.66, r); addNoise(ch[2], S, 16, 0.34, r);
  const out = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.min(255, Math.max(0, 127.5 + ch[k][i] * 160));
    out[i * 4 + 3] = r.next() * 255.99;
  }
  const t = new THREE.DataTexture(out, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

/** RG8 512x512 paper: R = tooth that the pencil catches on, G = fibres and faint blotches. */
function makePaper() {
  const S = 512, r = new Rng(1789);
  const tooth = new Float32Array(S * S), tone = new Float32Array(S * S), fibre = new Float32Array(S * S);
  addNoise(tooth, S, 256, 0.62, r); addNoise(tooth, S, 128, 0.5, r); addNoise(tooth, S, 40, 0.18, r);
  addNoise(tone, S, 5, 0.4, r); addNoise(tone, S, 13, 0.3, r); addNoise(tone, S, 60, 0.3, r);
  for (let i = 0; i < 420; i++) {
    let x = r.range(0, S), y = r.range(0, S), a = r.range(0, TAU);
    const L = r.range(12, 46), v = r.range(0.25, 0.8), bend = r.range(-0.05, 0.05);
    for (let t = 0; t < L; t += 0.6) {
      stamp(fibre, S, x, y, 0.45, v * Math.sin(Math.PI * Math.min(1, t / L + 0.04)));
      x += Math.cos(a) * 0.6; y += Math.sin(a) * 0.6; a += bend + r.range(-0.04, 0.04);
    }
  }
  const out = new Uint8Array(S * S * 2);
  for (let i = 0; i < S * S; i++) {
    out[i * 2] = Math.min(255, Math.max(0, 127.5 + (tooth[i] + fibre[i] * 0.45) * 150));
    out[i * 2 + 1] = Math.min(255, Math.max(0, 127.5 + tone[i] * 95 - fibre[i] * 85));
  }
  const t = new THREE.DataTexture(out, S, S, THREE.RGFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false; t.unpackAlignment = 2; t.needsUpdate = true;
  return t;
}

function makeVoidVolume() {
  // No lamps (rgb 0), open sky (a 1).
  const t = new THREE.Data3DTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, 1);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

export const hatchTexture = makeHatch();
export const noiseTexture = makeNoise();
export const paperTexture = makePaper();
export const voidVolume = makeVoidVolume();
export const grainTexture = makeGrain();

// ------------------------------------------------------------------------------------ shared uniforms

export const MAX_POINTS = 6;          // the last one is kept for the glow of the player's own torch on the wall it hits
export const MAX_SPOTS = 4;
export const MAX_FLICKER = 32;        // lamps of a map whose brightness may change
export const GLOW = 200;              // vertex colour code: glowing part of dying lamp code - GLOW, or of a steady one (+ MAX_FLICKER)
export const POINT_SHADOWS = 2;       // flashes that may cast shadows at the same time

/** Shared uniforms: every material holds references to these very objects. SketchRenderer writes them. */
export const sketch = {
  uTime: { value: 0 },
  uBoil: { value: 0 },                               // changes 8 times per second
  uCamPos: { value: new THREE.Vector3() },
  uCamRight: { value: new THREE.Vector3(1, 0, 0) },
  uCamUp: { value: new THREE.Vector3(0, 1, 0) },
  uViewToWorld: { value: new THREE.Matrix4() },
  uPixel: { value: 0.0015 },                         // metres per internal pixel at 1 m
  uMinPx: { value: 1.5 },                            // smallest limb radius in internal pixels
  uHatchK: { value: 1 },                             // internal height / 1080 * stroke size
  uSunDir: { value: new THREE.Vector3(0.45, 0.8, 0.4).normalize() },   // towards the sun
  uSunStrength: { value: 0.55 },
  uAmbient: { value: 0.62 },
  uShadowMap: { value: null },
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowCfg: { value: new THREE.Vector4(0, 1 / 2048, 0.05, 1) },      // on, texel in uv, normal offset in m, taps
  uDynMap: { value: null },
  uDynMat: { value: new THREE.Matrix4() },
  uDynCfg: { value: new THREE.Vector2(0, 0.04) },                      // on, normal offset in m
  uVol: { value: voidVolume },                       // rgb lamps / 2, a open sky
  uFlickOn: { value: 0 },                            // 1 = the map has dying lamps
  uFlickVol: { value: voidVolume },                  // how strongly up to four of them reach a place, / 2
  uFlickId: { value: voidVolume },                   // which ones: rows of uFlick
  uFlick: { value: new Float32Array(MAX_FLICKER * 4) },                // rgb and level of each right now
  uVolMin: { value: new THREE.Vector3() },
  uVolInv: { value: new THREE.Vector3(0, 0, 0) },
  uPointCount: { value: 0 },
  uPointPos: { value: new Float32Array(MAX_POINTS * 4) },              // xyz, radius
  uPointCol: { value: new Float32Array(MAX_POINTS * 4) },              // rgb, row of the shadow atlas or -1
  uSpotCount: { value: 0 },
  uSpotPos: { value: new Float32Array(MAX_SPOTS * 4) },                // xyz, range
  uSpotDir: { value: new Float32Array(MAX_SPOTS * 4) },                // xyz, cos of the outer half angle
  uSpotCol: { value: new Float32Array(MAX_SPOTS * 4) },                // rgb, 1 = has a shadow map
  uSpotMat: { value: new Float32Array(MAX_SPOTS * 16) },               // world -> its tile of the shadow atlas
  uSpotRect: { value: new Float32Array(MAX_SPOTS * 4) },               // that tile in uv: min xy, max xy
  uSpotSoft: { value: 0 },                           // 1 = four shadow taps for the player's own torch
  uTorchMap: { value: null },                        // depth atlas of torches and flashes
  uTorchTexel: { value: new THREE.Vector2(1, 1) },   // one texel of it in uv
  uPointRow: { value: new Float32Array(POINT_SHADOWS * 4) },           // first tile xy, size of a tile xy (six in a row)
  uPointZ: { value: new Float32Array(POINT_SHADOWS * 2) },             // near and far plane of each
  uDark: { value: 0 },                               // MapData.dark: 1 = no light but what the lamps and torches give
  uFloor: { value: 0.02 },                           // what an eye used to the dark still makes out
  uDetail: { value: 2 },                             // 0 low, 1 medium, 2 high
  uGrain: { value: grainTexture },
  uHatch: { value: hatchTexture },
  uNoise: { value: noiseTexture },
};

// --------------------------------------------------------------------------------------------- shaders

const PRECISION = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp sampler2DShadow;
`;

/** Local vertex -> world position and normal for an instance, with round caps and a minimum thickness. */
export const LIMB_GLSL = /* glsl */`
void limb(in mat4 im, in vec3 p, in vec3 n, in vec2 cap, in float minRadiusAt1m, in vec3 eye, out vec3 wp, out vec3 wn, out vec3 lp) {
  mat3 m = mat3(im);
  vec3 s2 = vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2]));
  vec3 s = sqrt(s2);
  vec3 axis = m[1] / max(s.y, 1e-6);
  vec3 radial = m[0] * p.x + m[2] * p.z;
  vec3 onAxis = (im * vec4(0.0, p.y, 0.0, 1.0)).xyz;
  float rl = length(radial);
  float need = minRadiusAt1m * distance(onAxis, eye);
  radial *= rl > 1e-5 ? max(1.0, need / rl) : 1.0;
  wp = onAxis + axis * (cap.x * s.x) + radial;
  // Capsules from limbGeometry carry true sphere normals on the caps, everything else needs the inverse scale.
  vec3 q = cap.y > 0.5 ? n / max(s, 1e-6) : n / max(s2, 1e-9);
  wn = normalize(m * q);
  lp = vec3(p.x * s.x, p.y * s.y + cap.x * s.x, p.z * s.z);
}
`;

const VERT = /* glsl */`${PRECISION}
in vec3 position;
in vec3 normal;
in vec4 color;               // a: 1 = unknown material, otherwise the code written by SketchRenderer.setEnvironment()
in float aId;
#ifdef K_INSTANCED
in mat4 instanceMatrix;
in vec3 instanceColor;
in float aInstId;
in vec2 aCap;
${LIMB_GLSL}
#endif
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 uViewToWorld;
uniform vec3 uCamPos;
uniform float uPixel;
uniform float uMinPx;
#ifdef K_STATIC
uniform vec4 uFlick[${MAX_FLICKER}];
#endif
out vec3 vW;
out vec3 vN;
out vec3 vC;
#ifndef K_STATIC
out vec3 vP;
out vec3 vPN;
#endif
flat out vec3 vI;
flat out vec4 vS;            // layer of the material texture, 1 = its u axis stands upright, strength, how much is dirt
vec3 scaledNormal(mat3 m, vec3 n) {
  return normalize(m * (n / max(vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])), vec3(1e-9))));
}
void main() {
  float id = aId;
  vC = color.rgb;
  float hi = max(vC.r, max(vC.g, vC.b)), sat = hi - min(vC.r, min(vC.g, vC.b)), lum = dot(vC, vec3(0.3, 0.55, 0.15));
  float woody = step(0.16, vC.r - vC.b) * step(vC.b, vC.g) * step(vC.g, vC.r - 0.06);
#ifdef K_STATIC
  float code = floor(color.a * 255.0 + 0.5);
  vS = code > 250.0 ? vec4(2.0, 0.0, 0.5, 0.6) : vec4(floor(code * 0.5), mod(code, 2.0), 1.0, 1.0);
  if (code == 240.0) vS = vec4(0.0);
  else if (code >= ${GLOW}.0 && code <= ${GLOW + MAX_FLICKER}.0) {
    int lamp = int(code) - ${GLOW};
    vS = vec4(4.0, 0.0, 0.0, -(lamp < ${MAX_FLICKER} ? uFlick[min(lamp, ${MAX_FLICKER - 1})].w : 1.0) - 0.001);
  }
  // A tired estate in November: the colours have washed out, only the strongest pencils still speak.
  float keep = mix(0.74, 0.94, smoothstep(0.30, 0.48, sat));
  vC = mix(vec3(lum), vC, keep) * vec3(0.975, 0.985, 1.0);
#elif defined(K_INSTANCED)
  vS = vec4(6.0, 0.0, 0.45, 0.0);
#else
  vS = woody > 0.5 ? vec4(3.0, 0.0, 0.8, 0.0) : vec4(4.0, 0.0, sat < 0.16 ? 0.8 : 0.45, 0.0);
  vC = mix(vec3(lum), vC, 0.86);
#endif
#if defined(K_INSTANCED)
  id += aInstId;
  vC *= instanceColor;
  vec3 wp, wn, lp;
  limb(modelMatrix * instanceMatrix, position, normal, aCap, uPixel * uMinPx, uCamPos, wp, wn, lp);
  vW = wp; vN = wn; vP = lp; vPN = normal;
  gl_Position = projectionMatrix * (viewMatrix * vec4(wp, 1.0));
#elif defined(K_VIEW)
  vec4 v = modelViewMatrix * vec4(position, 1.0);
  vec4 r = modelMatrix * vec4(position, 1.0);
  vW = (uViewToWorld * r).xyz;
  vN = mat3(uViewToWorld) * scaledNormal(mat3(modelMatrix), normal);
  vP = position; vPN = normal;
  gl_Position = projectionMatrix * v;
#else
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = scaledNormal(mat3(modelMatrix), normal);
  #ifdef K_OBJECT
  vP = position; vPN = normal;
  #endif
  gl_Position = projectionMatrix * (viewMatrix * w);
#endif
  // Every object is hatched in its own direction, as if the page had been turned a little.
  float a = (fract(id * 0.61803) - 0.5) * 0.9;
  vI = vec3(mod(id, 256.0) / 255.0, cos(a), sin(a));
}
`;

/**
 * Torches and flashes: the parts that surfaces, dust motes and the beam pass share.
 * The atlas is read as plain depth on purpose. Through ANGLE a comparing sampler (sampler2DShadow) counts as a gradient
 * instruction: Direct3D then runs every branch of every loop, and in a vertex shader it takes the GPU process down.
 */
export const LAMP_GLSL = /* glsl */`
uniform int uPointCount;
uniform vec4 uPointPos[${MAX_POINTS}];
uniform vec4 uPointCol[${MAX_POINTS}];
uniform vec4 uPointRow[${POINT_SHADOWS}];
uniform vec2 uPointZ[${POINT_SHADOWS}];
uniform int uSpotCount;
uniform vec4 uSpotPos[${MAX_SPOTS}];
uniform vec4 uSpotDir[${MAX_SPOTS}];
uniform vec4 uSpotCol[${MAX_SPOTS}];
uniform mat4 uSpotMat[${MAX_SPOTS}];
uniform vec4 uSpotRect[${MAX_SPOTS}];
uniform float uSpotSoft;
uniform vec2 uTorchTexel;
#ifndef NO_SHADOW
uniform sampler2D uTorchMap;
float seen(vec3 c) { return step(c.z, textureLod(uTorchMap, c.xy, 0.0).r); }
#endif

/** Where torch i sees the point w in its own depth map; z < 0 = outside of it, nothing in the way. */
vec3 spotSeat(int i, vec3 w) {
  vec4 s = uSpotMat[i] * vec4(w, 1.0), r = uSpotRect[i];
  vec3 c = s.xyz / max(s.w, 0.05);
  float in_ = step(0.5, uSpotCol[i].w) * step(0.05, s.w) * step(r.x, c.x) * step(r.y, c.y) * step(c.x, r.z) * step(c.y, r.w);
  return in_ > 0.5 ? c : vec3(0.5, 0.5, -1.0);
}
/** 1 where torch i sees the point w, 0 behind something. */
#ifndef NO_SHADOW
float spotOpen(int i, vec3 w) { vec3 c = spotSeat(i, w); return c.z < 0.0 ? 1.0 : seen(c); }
#endif

/** Shape of the beam across: a hot spot, an even field with a rim, a little spill. x = 0 on the axis, 1 on the rim. */
float beamShape(float x) {
  return 0.36 * (1.0 - smoothstep(0.46, 1.02, x)) + 1.45 * exp(-x * 8.5) + 0.08 * (1.0 - smoothstep(0.6, 2.2, x));
}
float beamAcross(int i, vec3 d, float inv) {
  return (1.0 + dot(uSpotDir[i].xyz, d) * inv) / (1.0 - uSpotDir[i].w);
}

/** Flash i towards the point w; d runs from w to the light. Six tiles in a row: +x -x +y -y +z -z. */
#ifdef NO_SHADOW
float pointOpen(int i, vec3 d) { return 1.0; }
#else
float pointOpen(int i, vec3 d) {
  float row = uPointCol[i].w;
  if (row < -0.5) return 1.0;
  int k = row > 0.5 ? 1 : 0;
  vec3 v = -d, a = abs(v);
  float m = max(a.x, max(a.y, a.z));
  // x: side, y: across, z: up in the tile of that side
  vec3 s = a.x >= m ? vec3(v.x > 0.0 ? 0.0 : 1.0, v.z * sign(v.x), v.y)
         : a.y >= m ? vec3(v.y > 0.0 ? 2.0 : 3.0, v.x * sign(v.y), v.z)
                    : vec3(v.z > 0.0 ? 4.0 : 5.0, -v.x * sign(v.z), v.y);
  vec2 z = uPointZ[k], size = uPointRow[k].zw, rim = uTorchTexel / size;
  vec2 q = clamp(s.yz / m * 0.5 + 0.5, rim, 1.0 - rim);
  return seen(vec3(uPointRow[k].xy + (vec2(s.x, 0.0) + q) * size, (z.y - z.x * z.y / m) / (z.y - z.x)));
}
#endif
`;

const LIGHT_GLSL = /* glsl */`${LAMP_GLSL}
uniform float uFlickOn;
uniform sampler3D uFlickVol;
uniform sampler3D uFlickId;
uniform vec4 uFlick[${MAX_FLICKER}];
uniform float uDark;
uniform float uFloor;
uniform vec3 uSunDir;
uniform float uSunStrength;
uniform float uAmbient;
uniform sampler3D uVol;
uniform vec3 uVolMin;
uniform vec3 uVolInv;
#ifndef SIMPLE
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMat;
uniform vec4 uShadowCfg;
uniform sampler2DShadow uDynMap;
uniform mat4 uDynMat;
uniform vec2 uDynCfg;

float sunlight(vec3 w, vec3 n, vec2 jitter) {
  float ndl = dot(n, uSunDir);
  if (ndl <= 0.0 || uSunStrength <= 0.0) return 0.0;
  float lit = 1.0;
  if (uShadowCfg.x > 0.5) {
    vec3 s = (uShadowMat * vec4(w + n * uShadowCfg.z * (1.0 + 1.6 * (1.0 - ndl)), 1.0)).xyz;
    if (all(greaterThan(s, vec3(0.001))) && all(lessThan(s, vec3(0.999)))) {
      float e = uShadowCfg.y;
      s.xy += jitter * e;
      if (uShadowCfg.w > 1.5) {
        lit = 0.25 * (textureLod(uShadowMap, vec3(s.xy + vec2(0.9, 0.35) * e, s.z), 0.0)
                    + textureLod(uShadowMap, vec3(s.xy + vec2(-0.35, 0.9) * e, s.z), 0.0)
                    + textureLod(uShadowMap, vec3(s.xy + vec2(-0.9, -0.35) * e, s.z), 0.0)
                    + textureLod(uShadowMap, vec3(s.xy + vec2(0.35, -0.9) * e, s.z), 0.0));
      } else {
        lit = textureLod(uShadowMap, s, 0.0);
      }
    }
  }
#ifdef K_STATIC
  if (uDynCfg.x > 0.5) {
    vec3 s = (uDynMat * vec4(w + n * uDynCfg.y, 1.0)).xyz;
    if (all(greaterThan(s, vec3(0.002))) && all(lessThan(s, vec3(0.998)))) lit *= textureLod(uDynMap, s, 0.0);
  }
#endif
  return lit * smoothstep(0.0, 0.35, ndl) * (0.55 + 0.45 * ndl) * uSunStrength;
}
#endif
#ifdef NO_SHADOW
vec3 gTorch = vec3(0.0);     // light of the own torch, left for the fragment shader to shadow
#endif

/** Tone of the graphite where hardly any light falls: layer over layer, never quite an even black. */
float night(float t, float stroke) { return mix(1.0, mix(0.10 + 0.11 * stroke, 1.0, smoothstep(0.0, 0.40, t)), uDark); }

/** Light of torch i on a surface before shadows; at = where to look that up. The rim is drawn by hand, it bulges a little. */
float torchOn(int i, vec3 w, vec3 n, float shake, float wrap, out vec3 at) {
  vec3 d = uSpotPos[i].xyz - w;
  float q = dot(d, d), inv = inversesqrt(q + 1e-4), a = 1.0 - q / (uSpotPos[i].w * uSpotPos[i].w);
  at = vec3(0.5, 0.5, -1.0);
  if (a <= 0.0) return 0.0;
  float x = beamAcross(i, d, inv) * (1.0 + 0.10 * shake);
  float ndl = mix(0.10 + 0.90 * dot(n, d) * inv, 0.7, wrap);
  if (x > 2.2 || ndl <= 0.0) return 0.0;
  at = spotSeat(i, w + n * (0.012 + 0.006 * sqrt(q)));
  return beamShape(x) * a * ndl / (1.0 + 0.014 * q);
}

/** rgb light arriving at a surface, about 0..1 in ordinary scenes. wrap 1 = lit from every side, like smoke. */
vec3 lightAt(vec3 w, vec3 n, vec2 jitter, float wrap) {
  vec3 seat = (w + n * 0.28 - uVolMin) * uVolInv;
  vec4 vol = textureLod(uVol, seat, 0.0);
  if (uFlickOn > 0.5) {
    // Dying lamps: the volume knows how far each one reaches, the table how bright it is at this moment.
    vec4 f = textureLod(uFlickVol, seat, 0.0);
    if (max(max(f.x, f.y), max(f.z, f.w)) > 0.003) {
      ivec4 q = ivec4(textureLod(uFlickId, seat, 0.0) * 255.0 + 0.5) & ${MAX_FLICKER - 1};
      vol.rgb += uFlick[q.x].rgb * f.x + uFlick[q.y].rgb * f.y + uFlick[q.z].rgb * f.z + uFlick[q.w].rgb * f.w;
    }
  }
  // Flat faces of a box must never share a tone, or the drawing loses its volume.
  float face = 0.80 + 0.20 * n.y + 0.10 * n.x + 0.05 * n.z;
  float sky = mix(0.62 + 0.38 * vol.a, uFloor + 0.42 * vol.a * vol.a, uDark);
#ifdef SIMPLE
  vec3 L = vec3(uAmbient * face * sky) + vol.rgb * 2.0 * (0.72 + 0.28 * face);
#else
  vec3 L = vec3(uAmbient * face * sky + sunlight(w, n, jitter)) + vol.rgb * 2.0 * (0.72 + 0.28 * face);
#endif
  vec3 hot = vec3(0.0);
  for (int i = 0; i < ${MAX_POINTS}; i++) {
    if (i >= uPointCount) break;
    vec3 d = uPointPos[i].xyz - w;
    float q = dot(d, d);
    float a = 1.0 - q / (uPointPos[i].w * uPointPos[i].w);
    if (a <= 0.0) continue;
    float ndl = dot(n, d) * inversesqrt(q + 1e-4);
    hot += uPointCol[i].rgb * (a * a / (1.0 + 0.16 * q) * mix(max(0.0, 0.16 + 0.84 * ndl), 0.75, wrap) * pointOpen(i, d - n * (0.02 + 0.008 * sqrt(q))));
  }
#ifndef K_VIEW
  // The own torch; the weapon itself is left out, because the torch sits on it and shines away from it.
  if (uSpotCount > 0) {
    vec3 at;
    float k = torchOn(0, w, n, jitter.x, wrap, at);
  #ifdef NO_SHADOW
    gTorch = uSpotCol[0].rgb * k;
  #else
    if (k > 0.0) {
      float open = 1.0;
      if (at.z > 0.0) {
  #if !defined(SIMPLE)
        // The strokes themselves fray the edge of the shadow.
        at.xy += jitter * uTorchTexel * 0.8;
        if (uSpotSoft > 0.5) {
          vec2 a = uTorchTexel * vec2(1.4, 0.55), b = vec2(-a.y, a.x);
          open = 0.2 * (seen(at) + seen(vec3(at.xy + a, at.z)) + seen(vec3(at.xy - a, at.z)) + seen(vec3(at.xy + b, at.z)) + seen(vec3(at.xy - b, at.z)));
        } else
  #endif
          open = seen(at);
      }
      hot += uSpotCol[0].rgb * (k * open);
    }
  #endif
  }
#endif
  for (int i = 1; i < ${MAX_SPOTS}; i++) {
    if (i >= uSpotCount) break;
    vec3 at;
    float k = torchOn(i, w, n, jitter.x, wrap, at);
  #ifdef NO_SHADOW
    hot += uSpotCol[i].rgb * (k * 0.6);
  #else
    if (k > 0.0) hot += uSpotCol[i].rgb * (at.z < 0.0 ? k : k * seen(at));
  #endif
  }
  // A lamp held close makes the paper bright, not blank.
  return L + hot / (1.0 + 0.42 * max(hot.r, hot.g));
}
`;

const FRAG = /* glsl */`${PRECISION}
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
in vec3 vW;
in vec3 vN;
in vec3 vC;
#ifndef K_STATIC
in vec3 vP;
in vec3 vPN;
#endif
flat in vec3 vI;
flat in vec4 vS;
uniform sampler2D uHatch;
uniform sampler2D uNoise;
uniform highp sampler2DArray uGrain;
uniform float uHatchK;
uniform float uDetail;
const vec2 SPAN[8] = vec2[8](${SURFACE_SPAN.map((v) => `vec2(${(1 / v[0]).toFixed(4)}, ${(1 / v[1]).toFixed(4)})`).join(', ')});
// How hard each material's own marks are pressed, how much the eraser took back, and how rough its shading is.
const vec3 PRESS[8] = vec3[8](vec3(0.50, 0.34, 0.0), vec3(0.62, 0.40, 0.0), vec3(0.46, 0.24, 0.0), vec3(0.52, 0.30, 0.0), vec3(0.50, 0.50, 0.0), vec3(0.58, 0.34, 0.0), vec3(0.42, 0.0, 0.0), vec3(0.46, 0.62, 0.0));
${LIGHT_GLSL}
void main() {
  vec3 n = normalize(vN);
#ifdef K_DOUBLE
  if (!gl_FrontFacing) n = -n;
#endif
#ifdef K_STATIC
  vec3 P = vW, H = abs(n);
#else
  vec3 P = vP, H = abs(vPN);
#endif
  // Strokes lie in the plane the surface faces most.
  bool flat_ = H.y > H.x && H.y > H.z;
  vec2 p = flat_ ? P.xz : (H.x > H.z ? P.zy : P.xy);
  vec2 lay = p;
  p = mat2(vI.y, vI.z, -vI.z, vI.y) * p;

  // Metres per pixel pick the stroke size, so the spacing on the page stays the same at any distance.
  // Neighbouring sizes are cross-faded; each sample changes size only while it is invisible.
  vec2 dx = dFdx(p), dy = dFdy(p);
  float major = max(dot(dx, dx), dot(dy, dy));
  float l = 0.5 * log2(max(max(abs(dx.x * dy.y - dx.y * dy.x), major * 0.07), 1e-14)) + log2(512.0 * uHatchK);
  float oe = 2.0 * floor(l * 0.5 + 0.5);
  float oo = 2.0 * floor(l * 0.5) + 1.0;
  vec4 h = mix(texture(uHatch, p * exp2(-oo) + 0.37), texture(uHatch, p * exp2(-oe)), smoothstep(0.2, 0.8, 1.0 - abs(l - oe)));

  vec3 L = lightAt(vW, n, (h.ga - 0.4) * 2.2, 0.0);
  float t = dot(L, vec3(0.35, 0.45, 0.2));
  vec3 warm = clamp(L / max(t, 0.05), 0.42, 1.45);
  t = clamp(t, 0.0, 1.0);

  // ---- what the thing is made of, in true size: courses of brick, grain, pores, joints
  int kind = int(vS.x + 0.5);
  if (vS.y > 0.5) lay = lay.yx;
#ifdef K_STATIC
  if (kind == 3 || kind == 6) lay += vI.yz * 7.31;                       // every board is cut from another tree
  vec2 cell = lay * SPAN[kind];
#else
  vec2 cell = (H.y > H.x && H.y > H.z ? P.zx : H.x > H.z ? P.zy : P.yx) * (kind == 6 ? 9.0 : 3.2) * vec2(1.0, kind == 3 ? 2.0 : 1.0) + vI.yz * 3.7;
#endif
  vec2 mark = texture(uGrain, vec3(cell, vS.x)).rg * vS.z;
  float soil = 0.0;
#ifdef K_STATIC
  if (uDetail > 0.5) {
    // Years of damp: broad blotches, and on walls the runs below sills and gutters.
    vec4 b = texture(uNoise, lay * 0.043 + vI.x * 0.7);
    vec4 r = flat_ ? texture(uNoise, lay.yx * 0.19) : texture(uNoise, vec2(lay.x * 0.62, lay.y * 0.028) + 0.31);
    float damp_ = smoothstep(0.44, 0.78, b.x);
    soil = (damp_ * 0.45 + smoothstep(0.58, 0.80, r.y) * smoothstep(0.50, 0.72, b.z) * 0.62) * vS.w * vS.z;
    if (kind == 7 || kind == 3) soil *= 0.55;
  }
#endif
  float own = mark.r * PRESS[kind].x * (0.75 + 0.5 * h.a);

#ifdef K_INSTANCED
  // Figures: pressed hard, only the lit side lets a little paper through.
  float cover = 0.90 + 0.10 * h.a;
  vec3 pig = mix(vec3(1.0), vC, cover);
  float g = (h.r * 0.5 + h.b * 0.35) * (1.0 - 0.55 * t) + 0.18 * (1.0 - t) + 0.20 * own;
  vec3 c = pig * (1.0 - 0.75 * min(g, 1.0)) * mix(vec3(1.0), warm, 0.5 * t);
  // In the dark a figure is a hole in the drawing until light finds it.
  oColor = vec4(c * night(t, h.r * 0.6), mix(1.0, smoothstep(0.02, 0.22, t), uDark));
  oNormal = vec4(n * 0.25 + 0.5, vI.x);
#else
  // Coloured pencil: streaky, light where the light is strong, with bare paper between the strokes.
  float cover = clamp((0.34 + 0.62 * h.a) * (1.06 - 0.34 * t), 0.0, 1.0);
  vec3 pig = mix(vec3(1.0), vC, cover);
  pig *= 1.0 - own * vec3(0.80, 0.80, 0.76);
  pig = mix(pig, vec3(0.97), mark.g * PRESS[kind].y * (0.35 + 0.65 * t));
  // Graphite: more layers of crossing strokes the darker it gets, over a faint smudge.
  float g1 = h.r * (1.0 - smoothstep(0.54, 0.86, t));
  float g2 = h.g * (1.0 - smoothstep(0.34, 0.64, t));
  float g3 = h.b * (1.0 - smoothstep(0.10, 0.34, t));
  float dirt = soil * (0.30 + 0.70 * h.g);
  float g = 1.0 - (1.0 - 0.56 * g1) * (1.0 - 0.47 * g2) * (1.0 - 0.66 * g3) * (1.0 - 0.40 * dirt);
  if (uDetail > 0.5) {
    // A sharper pencil between the broad strokes: half as wide, laid across them, denser in the shade.
    float even = smoothstep(0.2, 0.8, 1.0 - abs(l - oe));
    vec2 s = vec2(p.y, -p.x) * 2.17 + 0.19;
    float fine = uDetail > 1.5 ? mix(texture(uHatch, s * exp2(-oo)).r, texture(uHatch, s * exp2(-oe)).r, even) : mix(0.26, texture(uHatch, s * exp2(-oe)).r, even);
    g = 1.0 - (1.0 - g) * (1.0 - fine * mix(0.30, 0.13, t));
  }
  g = 1.0 - (1.0 - g) * (1.0 - 0.34 * (1.0 - t) * (1.0 - t));
  vec3 lead = mix(vec3(1.0), vec3(0.20, 0.20, 0.235), g);
  // A blue pencil laid over the shadows, so sunlit paper looks warm next to them. Strong colours keep their hue.
  float grey = 1.0 - min(1.0, 1.6 * (max(vC.r, max(vC.g, vC.b)) - min(vC.r, min(vC.g, vC.b))));
  lead *= mix(vec3(1.0), vec3(0.880, 0.915, 0.970), (1.0 - smoothstep(0.38, 0.90, t)) * grey);
  vec3 c = pig * lead * mix(vec3(1.0), warm, mix(0.55, 0.46, uDark) * t) * night(t, max(h.r, h.b));
  oColor = vec4(c, mix(1.0, smoothstep(0.02, 0.22, t), uDark));
  #ifdef K_STATIC
  // The glass of a lamp shines by itself: bare paper while it burns, grey glass when it is out.
  if (vS.w < 0.0) oColor = vec4(mix(c, vec3(1.0, 0.995, 0.955), smoothstep(0.0, 0.5, -vS.w)), max(oColor.a, min(1.0, -vS.w * 2.0)));
  #endif
  #ifdef K_VIEW
  oNormal = vec4(n * 0.375 + 0.5, vI.x);
  #else
  oNormal = vec4(n * 0.5 + 0.5, vI.x);
  #endif
#endif
}
`;

const pick = (names) => { const o = {}; for (const n of names) o[n] = sketch[n]; return o; };
/** Uniforms read by LAMP_GLSL. */
export const LAMP_UNIFORMS = ['uPointCount', 'uPointPos', 'uPointCol', 'uPointRow', 'uPointZ', 'uSpotCount', 'uSpotPos', 'uSpotDir', 'uSpotCol',
  'uSpotMat', 'uSpotRect', 'uSpotSoft', 'uTorchMap', 'uTorchTexel'];
const LIGHT_UNIFORMS = ['uSunDir', 'uSunStrength', 'uAmbient', 'uShadowMap', 'uShadowMat', 'uShadowCfg', 'uDynMap', 'uDynMat',
  'uDynCfg', 'uVol', 'uFlickOn', 'uFlickVol', 'uFlickId', 'uFlick', 'uVolMin', 'uVolInv', 'uDark', 'uFloor', ...LAMP_UNIFORMS];
const SURFACE_UNIFORMS = [...LIGHT_UNIFORMS, 'uHatch', 'uNoise', 'uGrain', 'uDetail', 'uHatchK', 'uPixel', 'uMinPx', 'uCamPos', 'uViewToWorld'];

const KINDS = { static: 'K_STATIC', instanced: 'K_INSTANCED', object: 'K_OBJECT', view: 'K_VIEW' };
const cache = new Map();

export function sketchMaterial(kind = 'static', side = 'front') {
  const key = kind + '/' + side;
  let m = cache.get(key);
  if (m) return m;
  const define = KINDS[kind];
  if (!define) throw new Error('sketchMaterial: unknown kind ' + kind);
  const defines = { [define]: 1 };
  if (side === 'double') defines.K_DOUBLE = 1;
  m = new THREE.RawShaderMaterial({
    name: 'sketch-' + key, glslVersion: THREE.GLSL3, defines,
    vertexShader: VERT, fragmentShader: FRAG, uniforms: pick(SURFACE_UNIFORMS),
    side: side === 'double' ? THREE.DoubleSide : THREE.FrontSide,
  });
  m.defaultAttributeValues = { color: [1, 1, 1], normal: [0, 1, 0], aId: [1], instanceColor: [1, 1, 1], aInstId: [0], aCap: [0, 0] };
  m.userData.sketchKind = kind;
  cache.set(key, m);
  return m;
}
/** Every sketch material created so far (for warm-up). */
export const sketchMaterials = () => [...cache.values()];

// ------------------------------------------------------------------------------------------------ ink

const SHAPES = {
  solid: 'vec4 ink(vec2 uv, vec4 color, vec4 data) { return color; }',
  // Pencil-dust cloud: scribbled loops, a loose contour and paper-coloured body. data.x = life.
  puff: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float a = atan(q.y, q.x);
    vec4 n = noiseTex(vec2(cos(a), sin(a)) * 0.045 + data.y * 7.3 + data.x * 0.05);
    vec4 m = noiseTex(q * 0.09 + data.y * 3.1 + vec2(0.0, uBoil * 0.013));
    // Rounded lobes that meet in sharp notches, like a cloud drawn in one go.
    float lobes = abs(sin(a * 3.0 + data.y * 20.0 + 3.0 * n.y)) * 0.65 + abs(sin(a * 5.0 - data.y * 31.0 + 4.0 * n.x)) * 0.35;
    float edge = 0.60 + 0.24 * lobes + 0.24 * (n.x - 0.5) + 0.05 * (m.x - 0.5);
    float r = length(q);
    float body = 1.0 - smoothstep(edge - 0.10, edge, r);
    float line = 1.0 - smoothstep(0.02, 0.06, abs(r - edge + 0.05));
    float s = hatchTex(q * 0.42 + data.y * 5.0).r * smoothstep(-0.5, 0.7, dot(q, vec2(0.5, -0.75)) + 0.5 * (m.y - 0.5));
    return vec4(mix(color.rgb, color.rgb * 0.28, max(line * 0.75, s * 0.6)), color.a * body);
  }`,
  // Star-shaped scribble flash, redrawn at the boil rate.
  burst: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float a = atan(q.y, q.x), r = length(q);
    float seed = data.y * 13.0 + floor(data.w);
    float n = noiseTex(vec2(a * 0.6366 + seed, seed * 3.7)).x;
    float ray = pow(abs(sin(a * 3.5 + seed * 6.0 + n * 2.0)), 5.0);
    float edge = 0.24 + 0.62 * ray * (0.45 + n);
    float body = 1.0 - smoothstep(edge - 0.06, edge, r);
    float core = 1.0 - smoothstep(edge * 0.30, edge * 0.62, r);
    float line = smoothstep(edge - 0.13, edge - 0.05, r) * body;
    vec3 c = mix(color.rgb, vec3(1.0, 0.99, 0.94), core);
    return vec4(mix(c, color.rgb * 0.35, line * 0.85), body * color.a);
  }`,
  splat: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float a = atan(q.y, q.x), r = length(q);
    float n = noiseTex(vec2(a * 0.95493 + data.y * 9.0, data.y * 4.1)).x, m = noiseTex(q * 0.16 + data.y * 2.3).y;
    float edge = 0.30 + 0.75 * pow(n, 2.4) + 0.25 * (m - 0.5);
    float drops = smoothstep(0.74, 0.80, noiseTex(q * 0.42 + data.y * 5.1).z) * (1.0 - smoothstep(0.55, 0.98, r));
    float k = max(1.0 - smoothstep(edge - 0.05, edge, r), drops);
    return vec4(color.rgb * (0.86 + 0.3 * m), k * color.a);
  }`,
  hole: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float a = atan(q.y, q.x), r = length(q);
    float n = noiseTex(vec2(a * 0.63662 + data.y * 9.0, data.y * 4.1)).x;
    float hole = 1.0 - smoothstep(0.17 + 0.10 * n, 0.24 + 0.12 * n, r);
    float ray = pow(abs(sin(a * 2.5 + data.y * 40.0 + 1.6 * n)), 60.0) * (1.0 - smoothstep(0.35, 0.55 + 0.5 * n, r));
    float ring = (1.0 - smoothstep(0.015, 0.05, abs(r - 0.42 - 0.16 * (n - 0.5)))) * step(0.42, noiseTex(vec2(a * 0.31831, data.y)).y);
    return vec4(color.rgb, max(hole, max(ray, ring * 0.7)) * color.a);
  }`,
  // Scribbled contact shadow.
  blob: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float k = 1.0 - smoothstep(0.35, 1.0, length(q) + 0.3 * (noiseTex(q * 0.1 + data.y).x - 0.5));
    float s = hatchTex(q * 0.16 + data.y * 3.0).r;
    return vec4(color.rgb, color.a * k * (0.35 + 0.65 * s));
  }`,
  // Broken speed line, brightest at the head (uv.x = 1).
  dash: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    float w = 1.0 - smoothstep(0.55, 1.0, abs(uv.y * 2.0 - 1.0));
    float d = smoothstep(0.42, 0.5, noiseTex(vec2(uv.x * max(data.z, 1.0) * 0.045 + data.y * 7.0, data.y)).x + uv.x * 0.45 - 0.12);
    return vec4(color.rgb, color.a * w * d * smoothstep(0.0, 0.35, uv.x));
  }`,
  ring: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float r = length(q) + 0.07 * (noiseTex(q * 0.12 + data.y).x - 0.5);
    float k = 1.0 - smoothstep(0.02, 0.07, abs(r - 0.86));
    k = max(k, 0.55 * (1.0 - smoothstep(0.01, 0.04, abs(r - 0.70))));
    return vec4(color.rgb, k * color.a);
  }`,
  // Window pane: a faint tint and a few diagonal gleams, in world space.
  glass: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = abs(vN.x) > abs(vN.z) ? vW.zy : vW.xy;
    float d = (q.x + q.y) * 0.9;
    float band = smoothstep(0.60, 0.64, noiseTex(vec2(d * 0.11, 0.3)).x);
    float s = hatchTex(q * 0.7).r;
    return vec4(mix(color.rgb, vec3(1.0), band * 0.7), color.a * (0.16 + 0.34 * band + 0.42 * s * (1.0 - band)));
  }`,
};

const INK_VERT = /* glsl */`${PRECISION}
#define SIMPLE
#define NO_SHADOW
in vec3 position;
in vec2 uv;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uPixel;
uniform float uMinWidth;
out vec2 vUv;
out vec3 vW;
out vec3 vN;
out vec3 vEye;
#if defined(I_BILLBOARD) || defined(I_STREAK)
${LIGHT_GLSL}
out vec3 vLit;               // light on this corner, and what the own torch adds unless something is in its way
out vec3 vTorch;
#endif
flat out vec4 vColor;
flat out vec4 vData;
#ifdef I_MESH
in vec3 normal;
in vec3 color;
#else
in vec4 iPos;
in vec4 iDir;
in vec4 iColor;
in vec4 iData;
#endif
void main() {
  vUv = uv;
#ifdef I_MESH
  vec3 w = (modelMatrix * vec4(position, 1.0)).xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  vColor = vec4(color, 1.0);
  vData = vec4(0.0);
#else
  vColor = iColor;
  vData = iData;
  vec3 c = (modelMatrix * vec4(iPos.xyz, 1.0)).xyz;
  vec2 q = position.xy;
  float cs = cos(iDir.w), sn = sin(iDir.w);
  vec3 w;
  #if defined(I_STREAK)
    vec3 d = iDir.xyz;
    vec3 e = c + d * (iData.z * (q.x + 0.5));
    vec3 side = cross(d, e - uCamPos);
    float sl = length(side);
    side = sl > 1e-5 ? side / sl : uCamUp;
    w = e + side * (q.y * max(iPos.w, uMinWidth * uPixel * distance(e, uCamPos)));
    vN = side;
  #else
    float size = iPos.w;
    q.y *= iData.z > 0.0 ? iData.z : 1.0;
    q = vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs);
    #ifdef I_DECAL
      vec3 nn = normalize(iDir.xyz);
      vec3 tx = normalize(abs(nn.y) > 0.9 ? cross(nn, vec3(0.0, 0.0, 1.0)) : cross(vec3(0.0, 1.0, 0.0), nn));
      vec3 ty = cross(nn, tx);
      w = c + nn * 0.004 + (tx * q.x + ty * q.y) * size;
      vN = nn;
    #else
      size = max(size, uMinWidth * uPixel * distance(c, uCamPos));
      w = c + (uCamRight * q.x + uCamUp * q.y) * size;
      vN = normalize(uCamPos - c);
    #endif
  #endif
#endif
  vW = w;
  vEye = uCamPos - w;
#if defined(I_BILLBOARD) || defined(I_STREAK)
  vLit = vTorch = vec3(0.0);
  if (uDark > 0.001) { vLit = lightAt(w, normalize(vEye), vec2(0.0), 1.0); vTorch = gTorch; }
#endif
  gl_Position = projectionMatrix * (viewMatrix * vec4(w, 1.0));
#ifdef I_DECAL
  gl_Position.z -= 0.00015 * gl_Position.w;
#endif
}
`;

const inkFrag = (shape) => /* glsl */`${PRECISION}
#define SIMPLE
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
in vec2 vUv;
in vec3 vW;
in vec3 vN;
in vec3 vEye;
flat in vec4 vColor;
flat in vec4 vData;
uniform float uTime;
uniform float uBoil;
uniform float uOpacity;
uniform float uGlow;
uniform sampler2D uHatch;
uniform sampler2D uNoise;
#if defined(I_BILLBOARD) || defined(I_STREAK)
in vec3 vLit;
in vec3 vTorch;
#endif
${LIGHT_GLSL}
float gGlow = -1.0;
#ifdef I_MAP
uniform sampler2D uMap;
uniform vec2 uCells;
#endif
vec4 noiseTex(vec2 p) { return textureLod(uNoise, p, 0.0); }
vec4 hatchTex(vec2 p) { return texture(uHatch, p); }
float hash1(float x) { return fract(sin(x * 91.345) * 47453.545); }
${shape}
void main() {
  vec4 c = ink(vUv, vColor, vData);
#ifdef I_MAP
  float cell = floor(vData.w);
  c.a *= texture(uMap, (vUv + vec2(mod(cell, uCells.x), floor(cell / uCells.x))) / uCells).r;
#endif
  c.a *= uOpacity;
  if (c.a < 0.004) discard;
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
#if defined(I_DECAL) && !defined(I_DRY)
  // Paint is wet: deep where it lies thick, a dark bead along its rim, and gleams that slide as you walk past.
  float wet = smoothstep(0.20, 0.38, sat) * smoothstep(0.55, 0.85, c.a);
  if (wet > 0.01) {
    vec2 e = normalize(vEye).xz * 0.10 + normalize(vEye).y * 0.07;
    vec4 b = textureLod(uNoise, vUv * 0.33 + vData.y * 5.7 + e, 0.0);
    float slope = dot(vec2(dFdx(c.a), dFdy(c.a)), vec2(0.7, -0.7));
    c.rgb = pow(c.rgb, vec3(1.0 + 0.55 * wet)) * (1.0 - 0.30 * wet * (1.0 - smoothstep(0.70, 0.98, c.a)));
    float gleam = smoothstep(0.66, 0.72, b.x) * smoothstep(0.42, 0.60, b.y) + clamp(slope * 2.2, 0.0, 0.8);
    c.rgb = mix(c.rgb, vec3(1.0), min(1.0, gleam) * 0.72 * wet);
  }
#endif
  float glow = gGlow >= 0.0 ? gGlow : uGlow;
#if defined(I_BILLBOARD) || defined(I_STREAK)
  // Fire shines, dust and smoke only show what falls on them.
  if (glow < 0.0) glow = smoothstep(0.30, 0.55, c.r - c.b);
  if (uDark > 0.001 && glow < 1.0) {
    vec3 L = vLit + vTorch * spotOpen(0, vW);
    float t = dot(L, vec3(0.35, 0.45, 0.2));
    c.rgb *= mix(mix(vec3(1.0), clamp(L / max(t, 0.05), 0.42, 1.45), 0.7 * uDark) * night(t, 0.5), vec3(1.0), glow);
  }
#else
  if (uDark > 0.001) {
    if (glow < 0.0) glow = smoothstep(0.30, 0.45, sat);
    vec3 n = normalize(vN);
  #ifdef I_PALE
    // Sunbeams and the like: pale marks in the air have nothing to live on here.
    c.a *= mix(1.0, 0.30, uDark * (1.0 - glow));
  #else
    vec3 L = lightAt(vW, dot(n, vEye) < 0.0 ? -n : n, vec2(0.0), 0.0);
    float t = dot(L, vec3(0.35, 0.45, 0.2));
    vec3 tint = mix(vec3(1.0), clamp(L / max(t, 0.05), 0.42, 1.45), 0.7 * uDark);
    c.rgb *= mix(tint * night(t, 0.5) * mix(1.0, 0.45 + 0.55 * min(t * 1.6, 1.0), uDark), vec3(1.0), glow);
  #endif
  }
#endif
  oColor = clamp(c, 0.0, 1.0);
  oNormal = vec4(0.0);
}
`;

const MODES = { billboard: 'I_BILLBOARD', decal: 'I_DECAL', streak: 'I_STREAK', mesh: 'I_MESH' };

export function inkMaterial(opts = {}) {
  const mode = opts.mode || 'billboard';
  if (!MODES[mode]) throw new Error('inkMaterial: unknown mode ' + mode);
  const shape = opts.shape || (opts.map ? 'solid' : mode === 'streak' ? 'dash' : mode === 'mesh' ? 'solid' : 'puff');
  const src = SHAPES[shape] || shape;
  if (src.indexOf('vec4 ink(') < 0) throw new Error('inkMaterial: unknown shape ' + shape);
  const defines = { [MODES[mode]]: 1 };
  if (opts.wet === false) defines.I_DRY = 1;
  if (mode === 'mesh' && !SHAPES[shape]) defines.I_PALE = 1;
  const glow = opts.glow ?? (mode === 'streak' || shape === 'burst' ? 1 : mode === 'decal' || shape === 'puff' || shape === 'glass' ? 0 : -1);
  const uniforms = Object.assign(pick([...LIGHT_UNIFORMS, 'uTime', 'uBoil', 'uCamPos', 'uCamRight', 'uCamUp', 'uPixel', 'uHatch', 'uNoise']), {
    uOpacity: { value: opts.opacity ?? 1 }, uMinWidth: { value: opts.minPx ?? 0 }, uGlow: { value: glow },
  }, opts.uniforms);
  if (opts.map) {
    defines.I_MAP = 1;
    uniforms.uMap = { value: opts.map };
    uniforms.uCells = { value: new THREE.Vector2(opts.cols || 1, opts.rows || 1) };
  }
  const m = new THREE.RawShaderMaterial({
    name: 'ink-' + mode, glslVersion: THREE.GLSL3, defines, uniforms,
    vertexShader: INK_VERT, fragmentShader: inkFrag(src),
    transparent: true, depthWrite: false, depthTest: opts.depthTest !== false,
    side: opts.side === 'front' ? THREE.FrontSide : THREE.DoubleSide,
    // Colour blends normally, alpha of target 0 keeps the share of the outlines that still shows through.
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  m.defaultAttributeValues = { color: [1, 1, 1], normal: [0, 1, 0], uv: [0, 0] };
  m.forceSinglePass = true;
  m.userData.sketchKind = 'ink';
  return m;
}

/** Quad geometry for the instanced ink modes. See the header for the attribute layout. */
export function inkQuads(max) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  for (const name of ['iPos', 'iDir', 'iColor', 'iData']) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute(name, a);
  }
  g.instanceCount = 0;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

/** Unit capsule whose caps stay round however long the instance is stretched. See the header. */
export function limbGeometry(radialSegments = 8, capSegments = 3) {
  const pos = [], nor = [], cap = [], idx = [];
  const rows = [];
  for (let i = 0; i <= capSegments; i++) rows.push([-0.5, -Math.PI / 2 + (Math.PI / 2) * (i / capSegments)]);
  for (let i = 0; i <= capSegments; i++) rows.push([0.5, (Math.PI / 2) * (i / capSegments)]);
  const n = radialSegments;
  for (const [y, lat] of rows) {
    const c = Math.cos(lat), s = Math.sin(lat);
    for (let j = 0; j < n; j++) {
      const a = (j / n) * TAU, x = Math.sin(a), z = Math.cos(a);
      pos.push(x * c, y, z * c);
      nor.push(x * c, s, z * c);
      cap.push(s, 1);
    }
  }
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + ((j + 1) % n), c = a + n, d = b + n;
      if (i !== 0) idx.push(a, b, d);
      if (i !== rows.length - 2) idx.push(a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aCap', new THREE.Float32BufferAttribute(cap, 2));
  g.setIndex(idx);
  return g;
}
