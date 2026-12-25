// GRAFIT pencil materials. Everything that is drawn into the G-buffer is made here.
//
// G-BUFFER (two RGBA8 targets + depth)
//   location 0  oColor   rgb = what the pencils did to the paper, as transmittance (1 = bare paper, 0 = solid graphite)
//                        a   = how much of the outline underneath survives (opaque surfaces 1, smoke lowers it)
//   location 1  oNormal  rgb = world normal * k * 0.5 + 0.5, a = object id / 255
//                        k = 1 world, 0.75 view model, 0.5 figures ('instanced'): the final pass uses it to give
//                        figures a bolder contour and a halo of bare paper.
//
// sketchMaterial(kind, side = 'front' | 'double')      cached, never dispose or clone it
//   Attributes common to all kinds (missing ones fall back to the value in brackets):
//     position vec3, normal vec3, color vec3 [1,1,1] display-space 0..1 (white = bare paper), aId float [1] 0..255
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
//   }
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

// ------------------------------------------------------------------------------------ shared uniforms

export const MAX_POINTS = 4;
export const MAX_SPOTS = 2;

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
  uVolMin: { value: new THREE.Vector3() },
  uVolInv: { value: new THREE.Vector3(0, 0, 0) },
  uPointCount: { value: 0 },
  uPointPos: { value: new Float32Array(MAX_POINTS * 4) },              // xyz, radius
  uPointCol: { value: new Float32Array(MAX_POINTS * 4) },              // rgb
  uSpotCount: { value: 0 },
  uSpotPos: { value: new Float32Array(MAX_SPOTS * 4) },                // xyz, range
  uSpotDir: { value: new Float32Array(MAX_SPOTS * 4) },                // xyz, cos of the outer half angle
  uSpotCol: { value: new Float32Array(MAX_SPOTS * 4) },                // rgb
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
in vec3 color;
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
out vec3 vW;
out vec3 vN;
out vec3 vC;
#ifndef K_STATIC
out vec3 vP;
out vec3 vPN;
#endif
flat out vec3 vI;
vec3 scaledNormal(mat3 m, vec3 n) {
  return normalize(m * (n / max(vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])), vec3(1e-9))));
}
void main() {
  float id = aId;
  vC = color;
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

const LIGHT_GLSL = /* glsl */`
uniform vec3 uSunDir;
uniform float uSunStrength;
uniform float uAmbient;
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMat;
uniform vec4 uShadowCfg;
uniform sampler2DShadow uDynMap;
uniform mat4 uDynMat;
uniform vec2 uDynCfg;
uniform sampler3D uVol;
uniform vec3 uVolMin;
uniform vec3 uVolInv;
uniform int uPointCount;
uniform vec4 uPointPos[${MAX_POINTS}];
uniform vec4 uPointCol[${MAX_POINTS}];
uniform int uSpotCount;
uniform vec4 uSpotPos[${MAX_SPOTS}];
uniform vec4 uSpotDir[${MAX_SPOTS}];
uniform vec4 uSpotCol[${MAX_SPOTS}];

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

/** rgb light arriving at a surface, about 0..1 in ordinary scenes. */
vec3 lightAt(vec3 w, vec3 n, vec2 jitter) {
  vec4 vol = textureLod(uVol, (w + n * 0.28 - uVolMin) * uVolInv, 0.0);
  // Flat faces of a box must never share a tone, or the drawing loses its volume.
  float face = 0.80 + 0.20 * n.y + 0.10 * n.x + 0.05 * n.z;
  vec3 L = vec3(uAmbient * face * (0.54 + 0.46 * vol.a) + sunlight(w, n, jitter)) + vol.rgb * 2.0 * (0.72 + 0.28 * face);
  for (int i = 0; i < ${MAX_POINTS}; i++) {
    if (i >= uPointCount) break;
    vec3 d = uPointPos[i].xyz - w;
    float q = dot(d, d);
    float a = max(0.0, 1.0 - q / (uPointPos[i].w * uPointPos[i].w));
    L += uPointCol[i].rgb * (a * a * max(0.0, 0.25 + 0.75 * dot(n, d) * inversesqrt(q + 1e-4)));
  }
  for (int i = 0; i < ${MAX_SPOTS}; i++) {
    if (i >= uSpotCount) break;
    vec3 d = uSpotPos[i].xyz - w;
    float q = dot(d, d);
    float inv = inversesqrt(q + 1e-4);
    float cone = smoothstep(uSpotDir[i].w, mix(uSpotDir[i].w, 1.0, 0.45), -dot(uSpotDir[i].xyz, d) * inv);
    float a = max(0.0, 1.0 - q / (uSpotPos[i].w * uSpotPos[i].w));
    L += uSpotCol[i].rgb * (cone * a * max(0.0, 0.2 + 0.8 * dot(n, d) * inv));
  }
  return L;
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
uniform sampler2D uHatch;
uniform sampler2D uNoise;
uniform float uHatchK;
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
  vec2 p = H.y > H.x && H.y > H.z ? P.xz : (H.x > H.z ? P.zy : P.xy);
  p = mat2(vI.y, vI.z, -vI.z, vI.y) * p;

  // Metres per pixel pick the stroke size, so the spacing on the page stays the same at any distance.
  // Neighbouring sizes are cross-faded; each sample changes size only while it is invisible.
  vec2 dx = dFdx(p), dy = dFdy(p);
  float major = max(dot(dx, dx), dot(dy, dy));
  float l = 0.5 * log2(max(max(abs(dx.x * dy.y - dx.y * dy.x), major * 0.07), 1e-14)) + log2(512.0 * uHatchK);
  float oe = 2.0 * floor(l * 0.5 + 0.5);
  float oo = 2.0 * floor(l * 0.5) + 1.0;
  vec4 h = mix(texture(uHatch, p * exp2(-oo) + 0.37), texture(uHatch, p * exp2(-oe)), smoothstep(0.2, 0.8, 1.0 - abs(l - oe)));

  vec3 L = lightAt(vW, n, (h.ga - 0.4) * 2.2);
  float t = dot(L, vec3(0.35, 0.45, 0.2));
  vec3 warm = clamp(L / max(t, 0.05), 0.55, 1.35);
  t = clamp(t, 0.0, 1.0);

#ifdef K_INSTANCED
  // Figures: pressed hard, only the lit side lets a little paper through.
  float cover = 0.90 + 0.10 * h.a;
  vec3 pig = mix(vec3(1.0), vC, cover);
  float g = (h.r * 0.5 + h.b * 0.35) * (1.0 - 0.55 * t) + 0.18 * (1.0 - t);
  oColor = vec4(pig * (1.0 - 0.75 * g), 1.0);
  oNormal = vec4(n * 0.25 + 0.5, vI.x);
#else
  // Coloured pencil: streaky, light where the light is strong, with bare paper between the strokes.
  float cover = clamp((0.34 + 0.62 * h.a) * (1.06 - 0.34 * t), 0.0, 1.0);
  vec3 pig = mix(vec3(1.0), vC, cover);
  // Graphite: more layers of crossing strokes the darker it gets, over a faint smudge.
  float g1 = h.r * (1.0 - smoothstep(0.54, 0.86, t));
  float g2 = h.g * (1.0 - smoothstep(0.34, 0.64, t));
  float g3 = h.b * (1.0 - smoothstep(0.10, 0.34, t));
  float g = 1.0 - (1.0 - 0.56 * g1) * (1.0 - 0.47 * g2) * (1.0 - 0.66 * g3);
  g = 1.0 - (1.0 - g) * (1.0 - 0.34 * (1.0 - t) * (1.0 - t));
  vec3 lead = mix(vec3(1.0), vec3(0.20, 0.20, 0.235), g);
  // A blue pencil laid over the shadows, so sunlit paper looks warm next to them. Strong colours keep their hue.
  float grey = 1.0 - min(1.0, 1.6 * (max(vC.r, max(vC.g, vC.b)) - min(vC.r, min(vC.g, vC.b))));
  lead *= mix(vec3(1.0), vec3(0.885, 0.915, 0.975), (1.0 - smoothstep(0.38, 0.90, t)) * grey);
  oColor = vec4(pig * lead * mix(vec3(1.0), warm, 0.5 * t), 1.0);
  #ifdef K_VIEW
  oNormal = vec4(n * 0.375 + 0.5, vI.x);
  #else
  oNormal = vec4(n * 0.5 + 0.5, vI.x);
  #endif
#endif
}
`;

const pick = (names) => { const o = {}; for (const n of names) o[n] = sketch[n]; return o; };
const LIGHT_UNIFORMS = ['uSunDir', 'uSunStrength', 'uAmbient', 'uShadowMap', 'uShadowMat', 'uShadowCfg', 'uDynMap', 'uDynMat',
  'uDynCfg', 'uVol', 'uVolMin', 'uVolInv', 'uPointCount', 'uPointPos', 'uPointCol', 'uSpotCount', 'uSpotPos', 'uSpotDir', 'uSpotCol'];
const SURFACE_UNIFORMS = [...LIGHT_UNIFORMS, 'uHatch', 'uNoise', 'uHatchK', 'uPixel', 'uMinPx', 'uCamPos', 'uViewToWorld'];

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
  gl_Position = projectionMatrix * (viewMatrix * vec4(w, 1.0));
#ifdef I_DECAL
  gl_Position.z -= 0.00015 * gl_Position.w;
#endif
}
`;

const inkFrag = (shape) => /* glsl */`${PRECISION}
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
in vec2 vUv;
in vec3 vW;
in vec3 vN;
flat in vec4 vColor;
flat in vec4 vData;
uniform float uTime;
uniform float uBoil;
uniform float uOpacity;
uniform sampler2D uHatch;
uniform sampler2D uNoise;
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
  const uniforms = Object.assign(pick(['uTime', 'uBoil', 'uCamPos', 'uCamRight', 'uCamUp', 'uPixel', 'uHatch', 'uNoise']), {
    uOpacity: { value: opts.opacity ?? 1 }, uMinWidth: { value: opts.minPx ?? 0 },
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
