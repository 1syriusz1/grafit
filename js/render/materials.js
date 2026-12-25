// GRAFIT ink materials: smooth light on real surfaces, broken up by the fine grain of a print.
// Everything that is drawn into the G-buffer is made here.
//
// G-BUFFER (two RGBA8 targets + depth)
//   location 0  oColor   rgb = the lit colour of the surface, display space
//                        a   = how much of the outline underneath survives (opaque surfaces 1, smoke lowers it)
//   location 1  oNormal  rgb = world normal * k * 0.5 + 0.5, a = object id / 255
//                        k = 1 world, 0.75 view model, 0.5 figures ('instanced'): the final pass uses it to give
//                        figures a bolder contour.
//
// sketchMaterial(kind, side = 'front' | 'double')      cached, never dispose or clone it
//   Attributes common to all kinds (missing ones fall back to the value in brackets):
//     position vec3, normal vec3, color vec3 [1,1,1] display-space 0..1 (white = bare paper), aId float [1] 0..255
//     color may be an RGBA8 attribute: for 'static' its fourth byte names the material (255 = unknown, 240 = glass,
//     else 2 * index in SURFACES + 1 if the grain of the wood stands upright). SketchRenderer.setEnvironment() fills
//     it in from the colliders, so map code only has to leave it at 255.
//   'static'     map geometry. The grain sticks to world space. Casts the baked sun shadow
//                (mesh.castShadow is ignored; set mesh.userData.noShadow = true to opt out).
//   'object'     a moving Mesh (props, grenades, dropped weapons). The grain sticks to the object.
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
//            vec4 noiseTex(vec2 uv) smooth tiling noise 0..1, vec4 hatchTex(vec2 uv) print grain, 0.1..0.7, float hash1(float).
//     map: THREE.Texture (its red channel multiplies the coverage), cols: 1, rows: 1 (atlas cell = floor(iData.w)),
//     opacity: 1 (uniform uOpacity), depthTest: true, side: 'double',
//     minPx: 0 (billboard/streak never thinner than this many pixels),
//     uniforms: { name: { value } } extra uniforms (declare them in your shape source)
//     glow: 0..1 how much of the mark shines by itself in the dark (default: 1 for streaks and the shape 'burst',
//           0 for decals, glass and puffs; a custom billboard shines where its pigment is fiery, a custom mesh where
//           it is saturated). A shape may also decide per pixel: write the global float gGlow (0..1) in ink().
//     wet: false turns off the sheen that saturated decals (paint) get by themselves
//   }
//   Every mark that does not shine is lit like the surfaces around it.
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

/** Soft round tip dragged along a wrapped path; combines like ink on ink. */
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
 * R8 512x512, tiling: the grain of the print. A slightly shaken honeycomb of dots, stored as a height whose values are
 * spread evenly over 0..1: whoever cuts it at h gets dots that cover exactly 1 - h of the surface.
 */
function makeHatch() {
  const S = 512, NX = 140, NY = 160, r = new Rng(4711), px = S / NX, py = S / NY;
  const X = new Float32Array(NX * NY), Y = new Float32Array(NX * NY), W = new Float32Array(NX * NY);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i;
    X[k] = (i + 0.25 + (j & 1) * 0.5 + r.range(-0.18, 0.18)) * px; Y[k] = (j + 0.5 + r.range(-0.18, 0.18)) * py; W[k] = r.range(-0.07, 0.07);
  }
  const h = new Float32Array(S * S), bins = new Uint32Array(4097);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const j0 = Math.floor(y / py), i0 = Math.floor(x / px);
    let best = 9;
    for (let j = j0 - 2; j <= j0 + 2; j++) for (let i = i0 - 2; i <= i0 + 2; i++) {
      const k = ((j + NY) % NY) * NX + ((i + NX) % NX);
      let dx = Math.abs(X[k] - x), dy = Math.abs(Y[k] - y);
      if (dx > S / 2) dx = S - dx; if (dy > S / 2) dy = S - dy;
      const d = Math.sqrt(dx * dx + dy * dy) / px + W[k];
      if (d < best) best = d;
    }
    const v = Math.min(1, Math.max(0, 1 - (best + 0.07) / 1.05));
    h[y * S + x] = v; bins[Math.floor(v * 4095) + 1]++;
  }
  for (let i = 1; i < 4097; i++) bins[i] += bins[i - 1];
  const out = new Uint8Array(S * S);
  for (let i = 0; i < S * S; i++) { const b = Math.floor(h[i] * 4095); out[i] = 255 * (bins[b] + bins[b + 1]) / (2 * S * S); }
  const t = new THREE.DataTexture(out, S, S, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

// Surfaces, in the order of the layers of grainTexture. World collision materials map onto them by name.
export const SURFACES = ['concrete', 'brick', 'plaster', 'wood', 'metal', 'dirt', 'carpet', 'tile'];
/** Metres covered by one tile of each layer (u, v). u runs along the ground on walls and along the grain on wood. */
const SURFACE_SPAN = [[1.7, 1.7], [1.0, 1.02], [2.3, 2.3], [1.3, 0.42], [0.8, 0.8], [1.5, 1.5], [0.34, 0.34], [1.2, 1.2]];

/**
 * What each material looks like close by: RG8 512x512x8. R = darker marks (joints, grain, cracks), G = paler ones.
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

  layer(0, () => {                                   // concrete: form-board seams, a few pores, a crack or two
    addNoise(F, S, 11, 0.10, r); addNoise(F, S, 5, 0.10, r);
    dots(D, 170, 0.5, 1.5, 0.25, 0.6);
    for (let i = 0; i < 3; i++) { const y = S * (i + 0.5) / 3; for (let x = 0; x < S; x += 0.7) stamp(D, S, x, y, 0.8, 0.5); }
    for (let i = 0; i < 4; i++) crack(D, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(60, 190), 0.65, 0.8, 0.16);
    dots(L, 60, 0.7, 1.6, 0.2, 0.5);
  });
  layer(1, () => {                                   // brick: even joints, some bricks burnt darker, a chipped corner here and there
    addNoise(F, S, 24, 0.08, r);
    const H = S / 12, W = S / 4;
    for (let j = 0; j < 12; j++) {
      const y = j * H;
      for (let i = 0; i < 4; i++) {
        const x = (i + (j & 1) * 0.5) * W, q = r.next(), p = q < 0.2 ? 0.34 : q < 0.5 ? 0.14 : 0.02;
        for (let b = 2; b < H - 1; b++) for (let a = 2; a < W - 1; a++) F[((y + b) & 511) * S + ((x + a) & 511)] += p;
        for (let k = 0; k < H; k += 0.7) stamp(D, S, x, y + k, 1.25, 0.9);
        if (r.next() < 0.2) for (let k = 0; k < 4; k++) stamp(L, S, x + r.range(3, 12), y + r.range(3, 9), r.range(1.5, 3.5), 0.6);
      }
      for (let x = 0; x < S; x += 0.7) stamp(D, S, x, y, 1.25, 0.9);
    }
    dots(D, 160, 0.4, 1.1, 0.3, 0.6);
  });
  layer(2, () => {                                   // plaster: smooth, faint clouds, hairline cracks that branch
    addNoise(F, S, 5, 0.13, r); addNoise(F, S, 13, 0.07, r);
    for (let i = 0; i < 4; i++) {
      const x = r.range(0, S), y = r.range(0, S), a = r.range(0, TAU), len = r.range(90, 230);
      crack(D, x, y, a, len, 0.7, 0.9, 0.16);
      for (let k = 0; k < 3; k++) crack(D, x + Math.cos(a) * len * 0.22 * k, y + Math.sin(a) * len * 0.22 * k, a + r.range(-1.3, 1.3), r.range(20, 60), 0.6, 0.6, 0.2);
    }
    dots(D, 40, 0.5, 1.2, 0.2, 0.5); dots(L, 26, 1.2, 3.0, 0.15, 0.35);
  });
  layer(3, () => {                                   // wood: fine grain along u that swims round the knots
    addNoise(F, S, 5, 0.12, r);
    const knots = []; for (let i = 0; i < 2; i++) knots.push([r.range(0, S), (i + r.range(0.25, 0.75)) * S / 2, r.range(9, 18)]);
    for (let i = 0; i < 40; i++) {
      const y0 = (i + r.range(-0.35, 0.35)) * S / 40, ph = r.range(0, TAU), amp = r.range(1, 3.5), w = r.range(0.6, 1.2), p = r.range(0.2, 0.7), cp = r.range(0, TAU);
      for (let x = 0; x < S; x += 0.8) {
        let y = y0 + Math.sin(x / S * TAU + ph) * amp + Math.sin(x / S * TAU * 3 + ph * 2) * amp * 0.4;
        for (const k of knots) { let dx = x - k[0]; dx -= Math.round(dx / S) * S; let dy = y - k[1]; dy -= Math.round(dy / S) * S; const g = Math.exp(-(dx * dx) / (k[2] * k[2] * 5) - (dy * dy) / (k[2] * k[2] * 2.2)); y += (dy < 0 ? -1 : 1) * g * k[2] * 0.95; }
        const lift = Math.sin(x / S * TAU * 2 + cp) * 0.5 + 0.5;
        stamp(D, S, x, y, w * (0.7 + 0.3 * lift), p * (0.35 + 0.65 * lift));
      }
    }
    for (const k of knots) for (let q = 0; q < 2; q++) for (let t = 0; t < TAU; t += 0.06) stamp(D, S, k[0] + Math.cos(t) * k[2] * (0.2 + q * 0.3) * 1.5, k[1] + Math.sin(t) * k[2] * (0.2 + q * 0.3) * 0.7, 0.8, 0.7);
  });
  layer(4, () => {                                   // metal: smooth, a few long scratches, rust creeping in
    addNoise(F, S, 6, 0.10, r);
    for (let i = 0; i < 7; i++) { const x = r.range(0, S), y = r.range(0, S), R = r.range(8, 24); for (let k = 0; k < 60; k++) { const a = r.range(0, TAU), d = R * Math.sqrt(r.next()); stamp(D, S, x + Math.cos(a) * d, y + Math.sin(a) * d * 1.5, r.range(0.8, 2.4), r.range(0.2, 0.5)); } }
    for (let i = 0; i < 16; i++) crack(L, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(20, 90), 0.55, r.range(0.35, 0.8), 0.01);
  });
  layer(5, () => {                                   // ground: grit, a few leaves, blades of dead grass
    addNoise(F, S, 26, 0.10, r); addNoise(F, S, 8, 0.16, r);
    dots(D, 420, 0.6, 1.8, 0.25, 0.65);
    for (let i = 0; i < 90; i++) crack(D, r.range(0, S), r.range(0, S), r.range(0, TAU), r.range(6, 18), 0.8, r.range(0.35, 0.8), 0.10);
    for (let i = 0; i < 34; i++) { const x = r.range(0, S), y = r.range(0, S), R = r.range(3, 7), e = r.range(0.5, 1), t0 = r.range(0, TAU); for (let t = 0; t < 4.6; t += 0.14) stamp(D, S, x + Math.cos(t + t0) * R, y + Math.sin(t + t0) * R * e, 0.7, 0.7); }
    dots(L, 90, 0.8, 2.2, 0.25, 0.5);
  });
  layer(6, () => {                                   // cloth: a faint even weave
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = x >> 4, j = y >> 4, a = (i + j) & 1 ? (y & 15) : (x & 15); F[y * S + x] += 0.10 + 0.34 * Math.pow(Math.abs(a - 7.5) / 7.5, 3); }
    addNoise(F, S, 8, 0.12, r);
  });
  layer(7, () => {                                   // tiles: 15 cm grid with clean joints, a few crazed or darker, a gleam
    const n = 8, W = S / n;
    addNoise(F, S, 7, 0.06, r);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i * W, y = j * W, q = r.next(), p = r.range(0, 0.10) + (q > 0.9 ? 0.14 : 0);
      for (let b = 0; b < W; b++) for (let a = 0; a < W; a++) F[(y + b) * S + x + a] += p;
      for (let k = 0; k < W; k += 0.7) { stamp(D, S, x + k, y, 1.15, 0.95); stamp(D, S, x, y + k, 1.15, 0.95); }
      if (q < 0.10) for (let k = 0; k < 3; k++) crack(D, x + r.range(8, W - 8), y + r.range(8, W - 8), r.range(0, TAU), r.range(12, 34), 0.55, 0.6, 0.2);
      if (r.next() < 0.10) for (let k = 0; k < 8; k++) stamp(D, S, x + r.range(-2, 4), y + r.range(-2, 4), r.range(0.8, 2.1), 0.6);
    }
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
export const MAX_KEYS = 64;           // lamps with shadow maps of their own
export const KEY_DYN = 3;             // of these, how many also show the shadows of moving figures at a time
const KEY_POWER = '7.0';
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
  uTorchMap: { value: null },                        // depth atlas of torches and flashes
  uTorchTexel: { value: new THREE.Vector2(1, 1) },   // one texel of it in uv
  uPointRow: { value: new Float32Array(POINT_SHADOWS * 4) },           // first tile xy, size of a tile xy (six in a row)
  uPointZ: { value: new Float32Array(POINT_SHADOWS * 2) },             // near and far plane of each
  uDark: { value: 0 },                               // MapData.dark: 1 = no light but what the lamps and torches give
  uFloor: { value: 0.02 },                           // what an eye used to the dark still makes out
  uDetail: { value: 2 },                             // 0 low, 1 medium, 2 high
  uGrain: { value: grainTexture },
  // ---- surfaces only: indirect light and key lamps, see SketchRenderer._bakeLight()
  uBase: { value: voidVolume }, uBaseF: { value: voidVolume }, uAux: { value: voidVolume },
  uFlickS: { value: new Float32Array(MAX_FLICKER * 4) },
  uSunColor: { value: new THREE.Vector3(1.06, 1.0, 0.86) },
  uSunRaw: { value: null }, uSunN: { value: new THREE.Matrix3() }, uSunCfg: { value: new THREE.Vector2(0, 1 / 2048) },
  uGridN: { value: new THREE.Vector3(1, 1, 1) },
  uKeyTex: { value: null }, uKeyMap: { value: null }, uKeyCfg: { value: new THREE.Vector2(1, 1) },
  uKeyDyn: { value: new Float32Array(KEY_DYN * 4).fill(-1) }, uKeyDynMat: { value: new Float32Array(KEY_DYN * 16) },
  uSpotLens: { value: new THREE.Vector3(1, 1, 24) },
  uPrev: { value: null }, uPrevMat: { value: new THREE.Matrix4() }, uPrevCfg: { value: new THREE.Vector3() },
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
uniform vec4 uFlickS[${MAX_FLICKER}];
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
#if defined(K_STATIC) || defined(K_OBJECT)
invariant gl_Position;
#endif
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
    vS = vec4(4.0, 0.0, 0.0, -(lamp < ${MAX_FLICKER} ? uFlickS[min(lamp, ${MAX_FLICKER - 1})].w : 1.0) - 0.001);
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
  // Every object gets its own piece of the material.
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
uniform sampler3D uFlickId;
uniform float uDark;
uniform float uFloor;
uniform vec3 uSunDir;
uniform float uSunStrength;
uniform vec3 uSunColor;
uniform float uAmbient;
uniform vec3 uVolMin;
uniform vec3 uVolInv;
#ifdef SIMPLE
uniform sampler3D uVol;
uniform sampler3D uFlickVol;
uniform vec4 uFlick[${MAX_FLICKER}];
#define VOL uVol
#define FVOL uFlickVol
#define FTAB uFlick
#else
// Surfaces: on 'low' the same volumes, above that volumes without the light that lamps throw directly.
uniform sampler3D uBase;
uniform sampler3D uBaseF;
uniform sampler3D uAux;      // low: where the light comes from; otherwise which key lamps reach a cell
uniform vec4 uFlickS[${MAX_FLICKER}];
#define VOL uBase
#define FVOL uBaseF
#define FTAB uFlickS
uniform sampler2DShadow uDynMap;
uniform mat4 uDynMat;
uniform vec2 uDynCfg;
uniform mat4 uShadowMat;
uniform vec4 uShadowCfg;
#endif
float gBeam = 0.0;             // how much of the own torch, and of the sun, arrives here: for highlights
float gSun = 0.0;
vec3 gView = vec3(0.0, 1.0, 0.0);
vec3 gFlat = vec3(0.0, 1.0, 0.0);      // the true plane of the surface, whatever its grain does to the light
vec2 gGloss = vec2(0.0, 20.0);
float gPolish = 0.0;           // the part of the gloss that a floor only has under a roof
vec3 gSpec = vec3(0.0);        // highlights of the key lamps
#ifdef NO_SHADOW
vec3 gTorch = vec3(0.0);     // light of the own torch, left for the fragment shader to shadow
#endif

#ifndef SIMPLE
#if TIER == 0
uniform sampler2DShadow uShadowMap;
#else
uniform sampler2D uSunRaw;     // the same map as plain depth, finer
uniform mat3 uSunN;            // normals into its space
uniform vec2 uSunCfg;          // width of the penumbra per unit of depth (uv), texel
uniform vec3 uGridN;
uniform highp sampler2D uKeyTex;
uniform sampler2D uKeyMap;
uniform vec2 uKeyCfg;          // size of one tile in uv
uniform vec4 uKeyDyn[${KEY_DYN}];        // lamp, weight, first tile x, near plane
uniform mat4 uKeyDynMat[${KEY_DYN}];
float gNoise = 0.0;
#if defined(K_INSTANCED) || defined(K_VIEW)
const int LOOK = 3, TAPS = 4;
#elif TIER == 1
const int LOOK = 3, TAPS = 5;
#else
const int LOOK = 5, TAPS = 9;
#endif
vec2 disc(int i, int n, float turn) {
  float a = (float(i) + 0.5) / float(n), t = float(i) * 2.39996 + turn;
  return sqrt(a) * vec2(cos(t), sin(t));
}
/**
 * How much of a lamp of some size is seen, from a map of plain depth: sharp where things touch, softer the further the
 * thing that stands in the way. t: place in the view of the lamp in tangents, uv = at + t * per; m: depth of the surface;
 * nf: its normal in that view. The plane of the surface itself is followed exactly, so it never shades itself.
 */
float soft(sampler2D map, vec2 at, vec2 per, vec4 rect, vec2 t, float m, vec3 nf, float near, float far, float size) {
  float nv = dot(nf, vec3(t, 1.0)) * m, turn = gNoise * 6.2832, bias = 0.008 + 0.004 * m;
  float r = min(size / m, 0.16) * 0.75, sum = 0.0, cnt = 0.0;
  for (int i = 0; i < LOOK; i++) {
    vec2 q = t + disc(i, LOOK, turn) * r;
    float d = textureLod(map, clamp(at + q * per, rect.xy, rect.zw), 0.0).r, z = near * far / (far - d * (far - near));
    float p = nv / min(dot(nf, vec3(q, 1.0)), -1e-3);
    if (z < min(p, m * 1.5) - bias) { sum += z; cnt += 1.0; }
  }
  if (cnt < 0.5) return 1.0;
  float zb = sum / cnt, wide = clamp(size * (m - zb) / (zb * m), 0.0035, 0.20), lit = 0.0;
  for (int i = 0; i < TAPS; i++) {
    vec2 q = t + disc(i, TAPS, turn) * wide;
    float d = textureLod(map, clamp(at + q * per, rect.xy, rect.zw), 0.0).r, z = near * far / (far - d * (far - near));
    float p = nv / min(dot(nf, vec3(q, 1.0)), -1e-3);
    lit += step(min(p, m * 1.5) - bias, z);
  }
  return lit / float(TAPS);
}
#endif

float sunlight(vec3 w, vec3 n) {
  float ndl = dot(n, uSunDir);
  if (ndl <= 0.0 || uSunStrength <= 0.0) return 0.0;
  float lit = 1.0;
  if (uShadowCfg.x > 0.5) {
#if TIER == 0
    vec3 s = (uShadowMat * vec4(w + n * uShadowCfg.z * (1.0 + 1.6 * (1.0 - ndl)), 1.0)).xyz;
#else
    vec3 s = (uShadowMat * vec4(w + gFlat * uSunCfg.y * 60.0, 1.0)).xyz;
#endif
    if (all(greaterThan(s, vec3(0.001))) && all(lessThan(s, vec3(0.999)))) {
#if TIER == 0
      s.z += 0.00055;                                                    // or light creeps in under the foot of every wall
      lit = textureLod(uShadowMap, s, 0.0);
#else
      vec3 nl = uSunN * gFlat;
      vec2 slope = clamp(-nl.xy / min(nl.z, -1e-4), vec2(-4.0), vec2(4.0));
      float turn = gNoise * 6.2832, sum = 0.0, cnt = 0.0, r = uSunCfg.y * 6.0;
      for (int i = 0; i < LOOK; i++) {
        vec2 o = disc(i, LOOK, turn) * r;
        float d = textureLod(uSunRaw, s.xy + o, 0.0).r;
        if (d < s.z + dot(o, slope) - 0.00005) { sum += d; cnt += 1.0; }
      }
      if (cnt > 0.5) {
        float wide = clamp((s.z - sum / cnt) * uSunCfg.x, uSunCfg.y * 0.8, uSunCfg.y * 7.0);
        lit = 0.0;
        for (int i = 0; i < TAPS; i++) {
          vec2 o = disc(i, TAPS, turn) * wide;
          lit += step(s.z + dot(o, slope) - 0.00005, textureLod(uSunRaw, s.xy + o, 0.0).r);
        }
        lit /= float(TAPS);
      }
#endif
    }
  }
#if defined(K_STATIC) && TIER == 2
  if (uDynCfg.x > 0.5) {
    vec3 s = (uDynMat * vec4(w + n * uDynCfg.y, 1.0)).xyz;
    if (all(greaterThan(s, vec3(0.004))) && all(lessThan(s, vec3(0.996)))) {
      float o = 0.0;
      for (int i = 0; i < 4; i++) o += textureLod(uDynMap, vec3(s.xy + disc(i, 4, gNoise * 6.2832) * 0.0019, s.z), 0.0);
      lit *= o * 0.25;
    }
  }
#endif
  return lit * smoothstep(0.0, 0.35, ndl) * (0.55 + 0.45 * ndl) * uSunStrength;
}

#if TIER > 0
/** The lamps that light this place directly, each with its true position, falloff, size and shadows. */
vec3 keyLight(vec3 w, vec3 n) {
  vec4 ids = texelFetch(uAux, ivec3(clamp((w + n * 0.06 - uVolMin) * uVolInv, 0.0, 0.9999) * uGridN), 0) * 255.0;
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    int id = int(ids[k] + 0.5);
    if (id >= ${MAX_KEYS}) break;
    vec4 a = texelFetch(uKeyTex, ivec2(id, 0), 0), b = texelFetch(uKeyTex, ivec2(id, 1), 0), c = texelFetch(uKeyTex, ivec2(id, 2), 0);
    float level = b.w < 0.0 ? 1.0 : uFlickS[int(b.w)].w;
    vec3 v = w - a.xyz, ax = vec3(c.x, 0.0, c.y);                        // half the tube
    float al = dot(ax, ax);
    vec3 d = (al > 0.0 ? ax * clamp(dot(v, ax) / al, -0.8, 0.8) : vec3(0.0)) - v;
    float q = dot(d, d), win = 1.0 - q / (a.w * a.w);
    if (win <= 0.0 || level < 0.02) continue;
    float inv = inversesqrt(q + 1e-4), ndl = dot(n, d) * inv;
#ifdef K_INSTANCED
    ndl = (ndl + 0.42) / 1.42;                                           // fur and cloth let some light round the edge
#else
    ndl = (ndl + 0.05) / 1.05;
#endif
    if (ndl <= 0.0) continue;
    float e = win * win * level / (q + 1.6);
    if (e * ndl * ${KEY_POWER} < 0.006) continue;
    // ---- which of the six views of the lamp shows this place
    float open = 1.0;
#ifndef K_VIEW
    vec3 at = v + gFlat * (0.012 + 0.008 / inv), h = abs(at), n = gFlat;
    float m = max(h.x, max(h.y, h.z)), g;
    vec3 s, nf;
    if (h.x >= m) { g = sign(at.x); s = vec3(g > 0.0 ? 0.0 : 1.0, at.z * g, at.y); nf = vec3(n.z * g, n.y, n.x * g); }
    else if (h.y >= m) { g = sign(at.y); s = vec3(g > 0.0 ? 2.0 : 3.0, at.x * g, at.z); nf = vec3(n.x * g, n.z, n.y * g); }
    else { g = sign(at.z); s = vec3(g > 0.0 ? 4.0 : 5.0, -at.x * g, at.y); nf = vec3(-n.x * g, n.y, n.z * g); }
    float near = s.x == 2.0 ? c.w : c.z;
    if (m > near) {
      vec2 o = vec2(float((id & 1) * 6) + s.x, float(id >> 1)), rim = uKeyCfg * 0.006;
      open = soft(uKeyMap, (o + 0.5) * uKeyCfg, 0.5 * uKeyCfg, vec4(o * uKeyCfg + rim, (o + 1.0) * uKeyCfg - rim), s.yz / m, m, nf, near, a.w, al > 0.0 ? 0.16 : 0.09);
    }
  #ifndef K_INSTANCED
    for (int j = 0; j < ${KEY_DYN}; j++) if (int(uKeyDyn[j].x) == id && open > 0.0 && uKeyDyn[j].y > 0.0) {
      // Figures under the lamp: one wide view straight down.
      float down = -at.y;
      if (down > 0.3) {
        vec2 tn = vec2(at.x, -at.z) / down, tile = vec2(${(2 / 6).toFixed(5)}, ${(2 / 6).toFixed(5)}), mid = vec2((uKeyDyn[j].z + 0.5) * tile.x, ${(5 / 6).toFixed(5)});
        if (max(abs(tn.x), abs(tn.y)) < 2.6) {
          float o = soft(uTorchMap, mid, 0.5 * tile / 2.7475, vec4(mid - tile * 0.497, mid + tile * 0.497), tn, down, vec3(n.x, -n.z, -n.y), uKeyDyn[j].w, a.w + 1.0, 0.06);
          open *= mix(1.0, o, uKeyDyn[j].y);
        }
      }
    }
  #endif
#endif
    sum += b.rgb * (e * ndl * open);
    if (gGloss.x > 0.02 && open > 0.0) {
      // The highlight sees the whole length of the tube.
      vec3 r = reflect(-gView, n);
      float tl = al > 0.0 ? clamp(dot(ax, r * dot(-v, r) + v) / al, -1.0, 1.0) : 0.0;
      vec3 l = normalize(ax * tl - v);
      gSpec += b.rgb * (win * level * open * pow(max(dot(n, normalize(l + gView)), 0.0), gGloss.y));
    }
  }
  sum *= ${KEY_POWER};
  return sum / (1.0 + 0.45 * max(sum.r, sum.g));
}
#endif
#endif

/** Light 0..1 -> brightness of a white surface on the page: soft shoulder, and the deepest shadow really closes. */
float tone(float t) { t = clamp(t, 0.0, 1.0); return t * (2.0 - t) * t / (t + 0.012); }
/** What marks in the air and on walls keep of their colour under light t. */
float night(float t, float stroke) { return tone(t); }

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
  vec3 seat = (w + n * 0.42 - uVolMin) * uVolInv;                        // a whole cell: what lies behind the wall stays there
  vec4 vol = textureLod(VOL, seat, 0.0);
  vol.rgb *= vol.rgb;                                                    // stored as square roots, or the dark would show steps
  if (uFlickOn > 0.5) {
    // Dying lamps: the volume knows how far each one reaches, the table how bright it is at this moment.
    vec4 f = textureLod(FVOL, seat, 0.0);
    if (max(max(f.x, f.y), max(f.z, f.w)) > 0.012) {
      f *= f;
      ivec4 q = ivec4(textureLod(uFlickId, seat, 0.0) * 255.0 + 0.5) & ${MAX_FLICKER - 1};
      vol.rgb += FTAB[q.x].rgb * f.x + FTAB[q.y].rgb * f.y + FTAB[q.z].rgb * f.z + FTAB[q.w].rgb * f.w;
    }
  }
#if !defined(SIMPLE) && TIER > 0
  gGloss.x -= gPolish * smoothstep(0.25, 0.60, vol.a);
#endif
  // Flat faces of a box must never share a tone, or the drawing loses its volume.
  float face = 0.80 + 0.20 * n.y + 0.10 * n.x + 0.05 * n.z;
  float sky = mix(0.15 + 0.85 * vol.a, uFloor + 0.62 * vol.a * vol.a, uDark);
  // What comes from the sky is a little colder than what comes from lamps.
  vec3 L = uAmbient * face * sky * mix(vec3(0.97, 1.0, 1.04), vec3(0.88, 1.0, 1.13), uDark);
#ifdef SIMPLE
  // No shadow map here: under the open sky a mark takes the sun for granted, or paint would be darker than its wall.
  L += (1.0 - uDark) * 0.5 * uSunStrength * smoothstep(0.55, 1.0, vol.a) * max(dot(n, uSunDir), 0.0) + vol.rgb * 2.0 * (0.72 + 0.28 * face);
#else
  gSun = sunlight(w, n);
  L += gSun * uSunColor;
  #if TIER == 0
    if (vol.g > 0.003) {
      vec3 from = textureLod(uAux, seat, 0.0).xyz * 2.0 - 1.0;
      L += vol.rgb * 2.0 * max(0.16, 1.06 - 0.55 * length(from) + 0.80 * dot(n, from));
    }
  #else
    L += vol.rgb * 2.0 * (0.62 + 0.38 * face) + keyLight(w, n);
  #endif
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
  #if !defined(SIMPLE) && TIER > 0
        vec3 n = gFlat, D = uSpotDir[0].xyz, side = normalize(cross(D, abs(D.y) > 0.97 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0))), up = cross(side, D);
        vec3 p = w + n * 0.012 - uSpotPos[0].xyz;
        float m = dot(p, D);
        vec4 r = uSpotRect[0];
        open = soft(uTorchMap, 0.5 * (r.xy + r.zw), uSpotLens.xy, r, vec2(dot(p, side), dot(p, up)) / m, m, vec3(dot(n, side), dot(n, up), dot(n, D)), 0.06, uSpotLens.z, 0.035);
  #else
          open = seen(at);
  #endif
      }
      gBeam = k * open;
      hot += uSpotCol[0].rgb * gBeam;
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
  // A lamp held close makes a wall bright, not blank.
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
uniform vec3 uCamPos;
uniform vec3 uSpotLens;       // own torch: half a tile per tangent (uv), far plane
#if TIER > 0 && defined(K_STATIC)
uniform sampler2D uPrev;      // the last picture, a quarter of the size: rgb, distance along the view
uniform mat4 uPrevMat;
uniform vec3 uPrevCfg;        // on, -, -
#endif
const vec2 SPAN[8] = vec2[8](${SURFACE_SPAN.map((v) => `vec2(${(1 / v[0]).toFixed(4)}, ${(1 / v[1]).toFixed(4)})`).join(', ')});
// How dark each material's own marks are, how pale its scratches, how much it shines, how tight the highlight is.
const vec4 PRESS[8] = vec4[8](vec4(0.42, 0.25, 0.10, 16.0), vec4(0.55, 0.30, 0.05, 12.0), vec4(0.40, 0.18, 0.14, 26.0), vec4(0.46, 0.0, 0.26, 40.0),
  vec4(0.42, 0.40, 0.55, 60.0), vec4(0.50, 0.25, 0.04, 10.0), vec4(0.40, 0.0, 0.02, 8.0), vec4(0.55, 0.0, 0.60, 110.0));
${LIGHT_GLSL}
#if TIER > 0 && defined(K_STATIC)
/** What a polished floor shows of the room: a few steps through the last picture. a = how sure. */
vec4 mirror(vec3 w, vec3 r, float rough) {
  float t = 0.10 + 0.10 * gNoise, was = 0.0;
  for (int i = 0; i < MIRROR; i++) {
    vec3 p = w + r * t;
    vec4 c = uPrevMat * vec4(p, 1.0);
    if (c.w < 0.05) break;
    vec2 uv = c.xy / c.w * 0.5 + 0.5, e = min(uv, 1.0 - uv);
    float rim = min(e.x, e.y);
    if (rim <= 0.0) break;
    float z = textureLod(uPrev, uv, 0.0).a, gap = c.w - z;
    if (z > 0.6 && gap > 0.0 && gap < 0.25 + (t - was) * 1.3) {
      vec2 o = disc(i & 3, 4, gNoise * 6.2832) * rough * t / max(c.w, 0.3);
      vec3 s = textureLod(uPrev, uv + o, 0.0).rgb + textureLod(uPrev, uv - o, 0.0).rgb;
      return vec4(s * 0.5, smoothstep(0.0, 0.10, rim) * (1.0 - smoothstep(5.0, 14.0, t)));
    }
    was = t; t *= STRIDE;
  }
  return vec4(0.0);
}
#endif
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
  vec3 V = uCamPos - vW;
  float dist = length(V);
  V /= max(dist, 1e-4);
  float ndv = clamp(abs(dot(n, V)), 0.0, 1.0);

  // ---- what the thing is made of, in true size: courses of brick, grain, joints
  // Everything lies in the plane the surface faces most.
  bool flat_ = H.y > H.x && H.y > H.z;
  vec2 lay = flat_ ? P.xz : (H.x > H.z ? P.zy : P.xy), p = lay;
  vec2 dx = dFdx(p), dy = dFdy(p);
  int kind = int(vS.x + 0.5);
  if (vS.y > 0.5) lay = lay.yx;
#ifdef K_STATIC
  if (kind == 3 || kind == 6) lay += vI.yz * 7.31;                       // every board is cut from another tree
  vec2 cell = lay * SPAN[kind];
#else
  vec2 cell = (flat_ ? P.zx : H.x > H.z ? P.zy : P.yx) * (kind == 6 ? 5.0 : 2.2) * vec2(1.0, kind == 3 ? 2.0 : 1.0) + vI.yz * 3.7;
#endif
  vec2 mark = texture(uGrain, vec3(cell, vS.x)).rg * vS.z;
  vec4 press = PRESS[kind];
  vec3 pig = vC * (1.0 - mark.r * press.x);
  pig = mix(pig, vec3(0.92), mark.g * press.y);
  float gloss = press.z * vS.z * (1.0 - 0.8 * mark.r), wet = 0.0;
#ifdef K_STATIC
  // Oil paint on walls has a sheen that bare plaster lacks.
  float chroma = max(vC.r, max(vC.g, vC.b)) - min(vC.r, min(vC.g, vC.b));
  if (kind == 2 || kind == 0) gloss += (flat_ ? 0.10 : 0.22) * smoothstep(0.05, 0.13, chroma) * vS.z;
  // Terrazzo, lino and screed under a roof have been polished by a thousand feet.
  if (TIER > 0 && (kind == 0 || kind == 2) && flat_ && n.y > 0.0) { gPolish = 0.42 * vS.z * (1.0 - 0.8 * mark.r); gloss += gPolish; }
  #if TIER > 0
  {
    // Years of damp: broad soft blotches, and on walls the runs below sills and gutters.
    vec4 b = texture(uNoise, lay * 0.043 + vI.x * 0.7);
    vec4 r = flat_ ? texture(uNoise, lay.yx * 0.19) : texture(uNoise, vec2(lay.x * 0.62, lay.y * 0.028) + 0.31);
    float soil = (smoothstep(0.40, 0.80, b.x) * 0.55 + smoothstep(0.55, 0.82, r.y) * smoothstep(0.48, 0.74, b.z) * 0.48) * clamp(vS.w, 0.0, 1.0) * vS.z;
    if (kind == 7 || kind == 3) soil *= 0.5;
    pig *= 1.0 - soil * vec3(0.36, 0.41, 0.48);
    gloss *= 1.0 - 0.6 * soil;
    // Floors are worn where people walked: the polish lives on in patches.
    if (flat_ && n.y > 0.0) { float worn = 0.55 + 0.75 * smoothstep(0.35, 0.65, r.x * 0.6 + b.y * 0.4); gloss *= worn; gPolish *= worn * (1.0 - 0.6 * soil); }
  }
  #endif
#endif
#if TIER > 0
  gNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
#endif
  vec3 N = n;
  gFlat = n;
#if TIER == 2 && !defined(K_INSTANCED)
  {
    // Joints and grain catch the light on their edges.
    float k = 0.0042 * (1.0 - smoothstep(2.0, 9.0, dist)) * vS.z;
    if (k > 0.0) {
      vec3 px = dFdx(vW), py = dFdy(vW), r1 = cross(py, n), r2 = cross(n, px);
      float det = dot(px, r1);
      vec3 g = sign(det) * (dFdx(mark.r) * r1 + dFdy(mark.r) * r2);
      vec3 tilt = k * g / max(abs(det), 1e-9);
      N = normalize(n + tilt * (0.45 / max(0.45, length(tilt))));
    }
  }
#endif
#ifdef K_VIEW
  gGloss = vec2(0.45, 40.0);
#elif defined(K_INSTANCED)
  gGloss = vec2(0.0);
#else
  gGloss = vec2(gloss, press.w);
#endif
  gView = V;

  // ---- light: smooth, from real sources; everything else on the page only breaks it up
  vec3 L = lightAt(vW, N, vec2(0.0), 0.0);
#ifdef K_STATIC
  gloss = gGloss.x;
#endif
  // Eyes used to the dark still make out what is within a few steps, by its shape and not by a haze.
  float side = 0.55 + 0.30 * n.y + 0.20 * n.x - 0.12 * n.z;
  L += uDark * uFloor * 2.5 * side * (0.22 + 0.78 * exp(-0.16 * dist)) * vec3(0.90, 0.99, 1.08);
#ifdef K_VIEW
  // The weapon and the hands always catch a little light from behind the shoulder.
  L += (0.050 + 0.10 * max(0.0, dot(n, normalize(vec3(0.0, 0.8, 0.0) + V * 0.55)))) * vec3(1.0, 0.97, 0.90);
#endif
  // Daylight is that of a heavy sky: only what is really lit comes near to white.
  L *= mix(0.84, 1.0, uDark);
#ifdef K_INSTANCED
  L *= 0.88;                                                             // white fur right under a lamp keeps its folds
#endif
  float t = dot(L, vec3(0.35, 0.45, 0.2));
  vec3 warm = mix(vec3(1.0), clamp(L / max(t, 0.015), 0.35, 1.75), mix(0.52, 0.72, uDark));
  t = clamp(t, 0.0, 1.0);
  float shine = tone(t);
  vec3 c = pig * shine * warm;

  // ---- the grain of the print: dots that lie on the surface. Their size on the page stays the same at any distance:
  // two neighbouring sizes are cross-faded, and each sample changes size only while it is invisible.
  float major = max(dot(dx, dx), dot(dy, dy)), area = abs(dx.x * dy.y - dx.y * dy.x);
  float l = 0.5 * log2(max(area, 1e-14)) + 0.2 * log2(clamp(major / max(area, 1e-14), 1.0, 16.0)) + log2(512.0 * uHatchK);
  l *= 2.0;                                                              // sizes half an octave apart: dots hardly differ
  float oe = 2.0 * floor(l * 0.5 + 0.5), oo = 2.0 * floor(l * 0.5) + 1.0, k = smoothstep(0.25, 0.75, 1.0 - abs(l - oe));
  float s = k < 0.999 ? textureLod(uHatch, p * exp2(-0.5 * oo) + 0.37, 0.0).r : 0.0;
  if (k > 0.001) s = mix(s, textureLod(uHatch, p * exp2(-0.5 * oe), 0.0).r, k);
  s = 0.5 + (s - 0.5) * inversesqrt(k * k + (1.0 - k) * (1.0 - k));
  // The darker it gets the smaller the specks of light. Full light and full black stay clean, and so does what is seen
  // so flatly that the dots would run into lines.
  float body = dot(c, vec3(0.30, 0.55, 0.15));
  float cut = mix(0.66, 0.24, smoothstep(0.02, 0.55, body));
  float on = smoothstep(cut - 0.26, cut + 0.26, s), low = 0.83;
  float grain = smoothstep(0.012, 0.07, body) * (1.0 - 0.94 * smoothstep(0.24, 0.62, body)) * (1.0 - smoothstep(2.5, 6.5, major / max(area, 1e-14)));
#ifdef K_INSTANCED
  grain *= 0.45;
#endif
#ifdef K_VIEW
  grain *= 0.42;
#endif
  c *= mix(1.0, mix(low, (1.0 - low * cut) / (1.0 - cut), on), grain);

  // ---- highlights
  float edge = 1.0 - ndv;
#if defined(K_VIEW)
  gloss = 0.40;
  edge *= edge * edge;
  c += vec3(1.0, 0.95, 0.85) * (0.10 + 0.5 * shine) * edge * 0.55;
#elif defined(K_INSTANCED)
  // A thin rim keeps figures apart from what is behind them; stronger from above, where the light is.
  c += mix(vec3(0.86, 0.95, 1.06), warm, 0.5) * edge * edge * edge * (0.03 + 0.05 * uDark + 0.42 * shine) * (0.75 + 0.45 * n.y);
#else
  edge *= edge; edge *= edge;
  c += L * edge * gloss * 0.45;
#endif
#if TIER > 0 && defined(K_STATIC)
  if (uPrevCfg.x > 0.5 && n.y > 0.96 && gloss > 0.05 && dist < 26.0) {
    // The joints and the unevenness of the floor pull the reflection apart, more so along the line of sight.
    float f = gloss * (0.17 + 1.20 * edge) * (1.0 - smoothstep(16.0, 26.0, dist));
    if (f > 0.012) {
      vec4 m = mirror(vW + n * 0.02, reflect(-V, normalize(n + vec3(mark.r - 0.1, 0.0, mark.g) * 0.012)), 0.055);
      c += m.rgb * m.a * f * (1.0 - 0.6 * mark.r);
    }
  }
#endif
#ifndef SIMPLE
  if (gBeam > 0.002) {
    vec3 h = normalize(normalize(uSpotPos[0].xyz - vW) + V);
    c += uSpotCol[0].rgb * (min(gBeam, 1.5) * gloss * 0.55 * pow(max(dot(n, h), 0.0), press.w));
  }
  if (gSun > 0.002) c += uSunColor * (gSun * gloss * 1.4 * pow(max(dot(n, normalize(uSunDir + V)), 0.0), press.w));
  #if TIER > 0
  c += gSpec * gGloss.x * (0.35 + 0.65 * edge);
  #endif
#endif

#ifdef K_STATIC
  // The glass of a lamp shines by itself; when it is out it is grey glass.
  if (vS.w < 0.0) c = mix(c, vec3(1.0, 0.985, 0.92), smoothstep(0.0, 0.5, -vS.w));
#endif
  oColor = vec4(c, 1.0);
#if defined(K_INSTANCED)
  oNormal = vec4(n * 0.25 + 0.5, vI.x);
#elif defined(K_VIEW)
  oNormal = vec4(n * 0.375 + 0.5, vI.x);
#else
  oNormal = vec4(n * 0.5 + 0.5, vI.x);
#endif
}
`;

const pick = (names) => { const o = {}; for (const n of names) o[n] = sketch[n]; return o; };
/** Uniforms read by LAMP_GLSL. */
export const LAMP_UNIFORMS = ['uPointCount', 'uPointPos', 'uPointCol', 'uPointRow', 'uPointZ', 'uSpotCount', 'uSpotPos', 'uSpotDir', 'uSpotCol',
  'uSpotMat', 'uSpotRect', 'uTorchMap', 'uTorchTexel'];
const LIGHT_UNIFORMS = ['uSunDir', 'uSunStrength', 'uSunColor', 'uAmbient', 'uVol', 'uFlickOn', 'uFlickVol', 'uFlickId', 'uFlick', 'uVolMin', 'uVolInv', 'uDark', 'uFloor', ...LAMP_UNIFORMS];
const SURFACE_UNIFORMS = ['uShadowMap', 'uShadowMat', 'uShadowCfg', 'uDynMap', 'uDynMat', 'uDynCfg', 'uBase', 'uBaseF', 'uAux', 'uFlickS', 'uSunRaw', 'uSunN', 'uSunCfg',
  'uGridN', 'uKeyTex', 'uKeyMap', 'uKeyCfg', 'uKeyDyn', 'uKeyDynMat', 'uSpotLens', 'uPrev', 'uPrevMat', 'uPrevCfg', ...LIGHT_UNIFORMS, 'uHatch', 'uNoise', 'uGrain', 'uDetail', 'uHatchK', 'uPixel', 'uMinPx', 'uCamPos', 'uViewToWorld'];

const KINDS = { static: 'K_STATIC', instanced: 'K_INSTANCED', object: 'K_OBJECT', view: 'K_VIEW' };
const cache = new Map();
let tier = 2;

/** Chooses the shaders of a quality level (0 low, 1 medium, 2 high) for every surface. Free once each has been compiled. */
export function sketchTier(t) {
  if (t === tier) return;
  tier = t;
  for (const m of cache.values()) { m.defines.TIER = t; m.defines.MIRROR = t === 1 ? 7 : 11; m.defines.STRIDE = t === 1 ? '1.9' : '1.55'; m.needsUpdate = true; }
}

export function sketchMaterial(kind = 'static', side = 'front') {
  const key = kind + '/' + side;
  let m = cache.get(key);
  if (m) return m;
  const define = KINDS[kind];
  if (!define) throw new Error('sketchMaterial: unknown kind ' + kind);
  const defines = { [define]: 1, TIER: tier, MIRROR: 11, STRIDE: '1.55' };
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
  // Cloud: soft rounded lobes, darker towards the ground, a thin contour. data.x = life.
  puff: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float a = atan(q.y, q.x);
    vec4 n = noiseTex(vec2(cos(a), sin(a)) * 0.045 + data.y * 7.3 + data.x * 0.05);
    vec4 m = noiseTex(q * 0.09 + data.y * 3.1);
    // Rounded lobes that meet in sharp notches, like a cloud drawn in one go.
    float lobes = abs(sin(a * 3.0 + data.y * 20.0 + 3.0 * n.y)) * 0.65 + abs(sin(a * 5.0 - data.y * 31.0 + 4.0 * n.x)) * 0.35;
    float edge = 0.60 + 0.24 * lobes + 0.24 * (n.x - 0.5) + 0.05 * (m.x - 0.5);
    float r = length(q);
    float body = 1.0 - smoothstep(edge - 0.10, edge, r);
    float line = 1.0 - smoothstep(0.012, 0.034, abs(r - edge + 0.04));
    float s = smoothstep(-0.7, 0.8, dot(q, vec2(0.5, -0.75)) + 0.6 * (m.y - 0.5));
    s *= 0.75 + 0.5 * smoothstep(0.35, 0.65, hatchTex(q * 0.42 + data.y * 5.0).r);
    return vec4(mix(color.rgb, color.rgb * 0.30, max(line * 0.7, s * 0.55)), color.a * body);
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
  // Soft contact shadow.
  blob: `vec4 ink(vec2 uv, vec4 color, vec4 data) {
    vec2 q = uv * 2.0 - 1.0;
    float k = 1.0 - smoothstep(0.35, 1.0, length(q) + 0.3 * (noiseTex(q * 0.1 + data.y).x - 0.5));
    return vec4(color.rgb * 0.5, color.a * k * k * 0.85);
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
    return vec4(mix(color.rgb * 0.8, vec3(1.0), band * 0.6), color.a * (0.14 + 0.22 * band));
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
  { vLit = lightAt(w, normalize(vEye), vec2(0.0), 1.0); vTorch = gTorch; }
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
vec4 hatchTex(vec2 p) { return vec4(0.12 + 0.6 * texture(uHatch, p).r); }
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
  if (glow < 1.0) {
    vec3 L = vLit + vTorch * spotOpen(0, vW);
    float t = dot(L, vec3(0.35, 0.45, 0.2));
    c.rgb *= mix(mix(vec3(1.0), clamp(L / max(t, 0.05), 0.42, 1.45), 0.6) * night(t, 0.5), vec3(1.0), glow);
  }
#else
  {
    if (glow < 0.0) glow = smoothstep(0.30, 0.45, sat);
    vec3 n = normalize(vN);
  #ifdef I_PALE
    // Sunbeams and the like: pale marks in the air have nothing to live on here.
    c.a *= mix(1.0, 0.30, uDark * (1.0 - glow));
  #else
    vec3 L = lightAt(vW, dot(n, vEye) < 0.0 ? -n : n, vec2(0.0), 0.0);
    float t = dot(L, vec3(0.35, 0.45, 0.2));
    vec3 tint = mix(vec3(1.0), clamp(L / max(t, 0.05), 0.42, 1.45), 0.6);
    c.rgb *= mix(tint * night(t, 0.5), vec3(1.0), glow);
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
