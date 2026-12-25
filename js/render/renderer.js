// GRAFIT renderer: one G-buffer pass at a dynamic resolution, a tracing pass that finds the outlines and the contact
// shade at the same resolution, then one fullscreen pass that inks the lines, lays everything on paper and looks at
// it through the chest camera. On 'high' the drawing is finer than the canvas (scale up to 1.4) when the GPU allows.
//
// Beyond the contract (docs/ARCHITECTURE.md):
//   setEnvironment(map, world)   sun strength, ambient, lamps and a baked light volume from MapData. Call after
//                                buildMap() and bakeShadows(); `world` (optional) lets walls block the lamps, tells the
//                                pencil what each wall is made of and where torches end.
//                                map.dark 0..1: unlit places sink into near-black graphite, only faint pale contours
//                                remain close by, and the eye needs some seconds to get used to it.
//   setSpot(i, on, pos, dir, range, cosOuter, intensity)   torches. Slot 0 is the local player's: real shadows, dust in
//                                the beam, a glow round the spot it hits. Slots 1..3 are other people's: shadows a few
//                                frames old, a glare when they look at you. pos and dir are only read, never kept.
//   addLight(x, y, z, r, g, b, radius, life)   flash of an explosion or a muzzle. Full for one frame, then gone within
//                                `life` seconds. rgb is its strength: about 1 pistol, 2 rifle, 3..4 shotgun or brake,
//                                0.2 suppressed. The most important ones cast hard shadows (2 on 'high', 1 below).
//   project(x, y, z, out)        world point -> CSS pixels through the lens; out = {x, y, visible}.
//   tier                         the quality in force: 0 low, 1 medium, 2 high ('auto' picks and lowers it).
//   fixedScale                   > 0 pins the internal resolution (screenshots, tests); 0 = automatic.
//   scale / stats.scale          internal resolution relative to the canvas, 0.5 .. 1.4.
//   lost                         true while the WebGL context is lost (render() does nothing then).
// Layers: 0 normal; enable layer 2 on moving meshes that should drop a sun shadow on 'high'.
// The caller owns camera.position/quaternion/fov; aspect and projection are refreshed here.

import * as THREE from 'three';
import { Rng, clamp, clamp01, damp } from '../core/math.js';
import { lampLevel } from '../world/lamps.js';
import {
  sketch, sketchMaterial, sketchMaterials, hatchTexture, noiseTexture, paperTexture, voidVolume,
  LIMB_GLSL, LAMP_GLSL, LAMP_UNIFORMS, GLOW, MAX_FLICKER, MAX_POINTS, MAX_SPOTS, POINT_SHADOWS, SURFACES, grainTexture, inkMaterial, inkQuads,
} from './materials.js';

const SPLIT = 0.08;              // share of the depth range reserved for the view model
const VIEW_NEAR = 0.012;
const VIEW_FAR = 6;
const LAYER_DYNAMIC = 2;
const LAYER_BAKE = 30;
const LAYER_TORCH = 29;          // map geometry that stops torches and flashes
const LAYER_SMALL = 28;          // jars and books: only 'high' lets them throw shadows in torchlight
const POOL = MAX_POINTS - 1;     // short-lived lights; the last point light is the glow of the own torch
const LS = 11;                   // floats per light: x y z r g b radius life age shadow row, importance
const SPOT_COLOR = [0.98, 0.96, 0.86];
const INK_ATTR = ['iPos', 'iDir', 'iColor', 'iData'];
const SHADOW_SIZE = 2048;
const DYN_SIZE = 1024;
const DYN_SPAN = 26;             // metres covered by the moving shadow map

// dpr: cap of the output pixel ratio; pixels: cap of the canvas size; hatch: stroke size; taps: static shadow taps.
// ss: the drawing may be rendered this much finer than the canvas, up to 'inner' pixels; ao: samples of contact shade.
// torch: unit of the torch shadow atlas (6 x 4 units); flashes: how many may cast shadows; motes: specks of dust;
// beam: steps of light in the air for the own torch, for the others.
const TIERS = [
  { dpr: 1, hatch: 1.4, taps: 1, dyn: false, minPx: 1.35, aniso: 1, pixels: 0.9216e6, ss: 1, inner: 0.9216e6, ao: 0, torch: 256, flashes: 1, motes: 90, beam: [4, 3] },
  { dpr: 1.25, hatch: 1.12, taps: 1, dyn: false, minPx: 1.5, aniso: 2, pixels: 2.6e6, ss: 1, inner: 2.6e6, ao: 4, torch: 384, flashes: 1, motes: 200, beam: [7, 4] },
  { dpr: 1.5, hatch: 1.0, taps: 4, dyn: true, minPx: 1.5, aniso: 4, pixels: 4.2e6, ss: 1.4, inner: 6.4e6, ao: 8, torch: 512, flashes: 2, motes: 340, beam: [10, 6] },
];
// The six views of a flash: right and up of each tile, matching pointOpen() in materials.js.
const FACES = [[0, 0, 1, 0, 1, 0], [0, 0, -1, 0, 1, 0], [1, 0, 0, 0, 0, 1], [-1, 0, 0, 0, 0, 1], [-1, 0, 0, 0, 1, 0], [1, 0, 0, 0, 1, 0]];
// Rough cost of the next tier up compared with this one at full resolution: what 'auto' expects before it climbs.
const CLIMB_COST = [3.2, 1.7];
const TIER_NAMES = { low: 0, medium: 1, high: 2 };

// ------------------------------------------------------------------------------------------- pencil pass

// Finds the outlines once per internal pixel and leaves a soft field that the final pass can cut anywhere between
// thin and bold, so lines stay smooth however the hand wobbles.
//   r  line field: 1 on a contour, falling to 0 over about a texel; weaker for creases than for silhouettes
//   g  contact shade: how much nearby geometry closes this spot in
//   b  share of the neighbourhood that belongs to a figure      a  share that is open sky
const EDGE_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 oOut;
uniform sampler2D tNormal;
uniform sampler2D tDepth;
uniform ivec2 uSize;      // used part of the targets in texels
uniform vec2 uInvZ;
uniform vec3 uRayX;
uniform vec3 uRayY;
uniform vec3 uRayZ;
uniform vec2 uAo;         // radius in metres, texels per metre at a distance of 1 m

ivec2 ip;
vec4 surface(int x, int y) {
  vec4 a = texelFetch(tNormal, clamp(ip + ivec2(x, y), ivec2(0), uSize - 1), 0);
  a.xyz = a.xyz * 2.0 - 1.0;
  return a;
}
float depthAt(ivec2 p) { return texelFetch(tDepth, clamp(p, ivec2(0), uSize - 1), 0).r; }
float invZ(int x, int y) { return max(uInvZ.x - uInvZ.y * depthAt(ip + ivec2(x, y)), 1e-4); }

/** 1 between two objects, about two thirds across a fold of the same one. */
float parts(vec4 a, vec4 b) {
  float la = dot(a.xyz, a.xyz), lb = dot(b.xyz, b.xyz);
  float fold = smoothstep(0.13, 0.42, 1.0 - dot(a.xyz, b.xyz) * inversesqrt(la * lb + 1e-5)) * 0.68 * step(0.05, min(la, lb));
  return max(fold, step(0.002, abs(a.w - b.w) + step(0.13, abs(la - lb))));
}
float isFigure(vec4 a) { float l = dot(a.xyz, a.xyz); return step(0.12, l) * step(l, 0.40); }
float isVoid(vec4 a) { return 1.0 - step(0.05, dot(a.xyz, a.xyz)); }

/** Cosine between the line of sight and the normal: 1 seen square on, 0 seen edge-on. */
float facing(vec3 n) {
  vec2 q = gl_FragCoord.xy * 2.0 / vec2(uSize) - 1.0;
  vec3 r = uRayZ + uRayX * q.x + uRayY * q.y;
  return abs(dot(n, r)) * inversesqrt(max(dot(n, n) * dot(r, r), 1e-6));
}

void main() {
  ip = ivec2(gl_FragCoord.xy);
#if Q == 0
  // The four texels round a corner of the grid; the final pass shifts its lookups by half a texel to match.
  vec4 a = surface(0, 0), b = surface(1, 0), c = surface(0, 1), d = surface(1, 1);
  vec2 g = 0.5 * vec2(parts(a, b) + parts(c, d), parts(a, c) + parts(b, d));
  float line = min(1.0, length(g));
  float da = depthAt(ip), db = depthAt(ip + ivec2(1, 1));
  float z0 = max(uInvZ.x - uInvZ.y * da, 1e-4), z1 = max(uInvZ.x - uInvZ.y * db, 1e-4);
  float view = step(da, SPLIT);
  float dist = view > 0.5 ? 0.5 : 1.0 / z0;
  float far = smoothstep(16.0, 70.0, dist);
  float figure = 0.25 * (isFigure(a) + isFigure(b) + isFigure(c) + isFigure(d));
  // A ledge of a few millimetres is a big jump in depth when the floor is seen edge-on; its real height is what counts.
  float side = facing(a.xyz), dd = abs(z0 - z1) / max(z0, z1);
  float gapZ = smoothstep(0.04, 0.16, dd) * smoothstep(0.012, 0.05, dd * side * dist);
  line *= mix((0.80 - 0.38 * far) * mix(0.45, 1.0, smoothstep(0.03, 0.34, side)), 1.0, max(max(gapZ, view), min(1.0, figure * 4.0)));
  oOut = vec4(line, 0.0, figure, 0.25 * (isVoid(a) + isVoid(b) + isVoid(c) + isVoid(d)));
#else
  vec4 s00 = surface(-1, -1), s10 = surface(0, -1), s20 = surface(1, -1);
  vec4 s01 = surface(-1, 0), s11 = surface(0, 0), s21 = surface(1, 0);
  vec4 s02 = surface(-1, 1), s12 = surface(0, 1), s22 = surface(1, 1);
  float d0 = depthAt(ip);
  float view = step(d0, SPLIT);
  float iz = max(uInvZ.x - uInvZ.y * d0, 1e-4);
  float zl = invZ(-1, 0), zr = invZ(1, 0), zb = invZ(0, -1), zt = invZ(0, 1);
  float dist = view > 0.5 ? 0.5 : 1.0 / iz;
  float figure = isFigure(s11);
  float far = smoothstep(16.0, 70.0, dist) * (1.0 - figure);

  float line = 0.0;
  // Most of the page is the inside of some surface: nothing to trace there.
  vec4 odd = abs(s00 - s11) + abs(s10 - s11) + abs(s20 - s11) + abs(s01 - s11) + abs(s21 - s11) + abs(s02 - s11) + abs(s12 - s11) + abs(s22 - s11);
  if (dot(odd, vec4(0.2, 0.2, 0.2, 1.0)) > 0.0015) {
  // Steps across the columns (h) and across the rows (v) of the 3x3 block.
  vec3 hl = vec3(parts(s00, s10), parts(s01, s11), parts(s02, s12));
  vec3 hr = vec3(parts(s10, s20), parts(s11, s21), parts(s12, s22));
  vec3 vb = vec3(parts(s00, s01), parts(s10, s11), parts(s20, s21));
  vec3 vt = vec3(parts(s01, s02), parts(s11, s12), parts(s21, s22));

  // A lone texel that lies no nearer than what surrounds it is a crack between abutting faces or a ledge thinner
  // than the pencil: left in, such texels become rows of dots.
  float lone = hl.y * hr.y * vb.y * vt.y * step(iz, max(max(zl, zr), max(zb, zt)) * 1.015) * (1.0 - figure);
  hl.y *= 1.0 - lone; hr.y *= 1.0 - lone; vb.y *= 1.0 - lone; vt.y *= 1.0 - lone;
  float k = hl.y * vb.x * vt.x * step(zl, iz * 1.015); hl.y *= 1.0 - k; vb.x *= 1.0 - k; vt.x *= 1.0 - k;
  k = hr.y * vb.z * vt.z * step(zr, iz * 1.015); hr.y *= 1.0 - k; vb.z *= 1.0 - k; vt.z *= 1.0 - k;
  k = vb.y * hl.x * hr.x * step(zb, iz * 1.015); vb.y *= 1.0 - k; hl.x *= 1.0 - k; hr.x *= 1.0 - k;
  k = vt.y * hl.z * hr.z * step(zt, iz * 1.015); vt.y *= 1.0 - k; hl.z *= 1.0 - k; hr.z *= 1.0 - k;

  const vec3 w = vec3(0.25, 0.5, 0.25);
  vec2 g = vec2(max(dot(hl, w), dot(hr, w)), max(dot(vb, w), dot(vt, w)));
  line = min(1.0, length(g));
  }

  // 1/z is linear across a plane, so its second difference is silent on floors at any angle.
  float dd = max(abs(zl + zr - 2.0 * iz), abs(zb + zt - 2.0 * iz)) / iz * (1.0 - view);
  // A ledge of a few millimetres is a big jump in depth when the floor is seen edge-on; its real height is what counts.
  float side = facing(s11.xyz), rise = smoothstep(0.012, 0.05, dd * side * dist);
  float gapZ = smoothstep(0.03, 0.14, dd) * rise;
  line = max(line, 0.8 * smoothstep(0.05, 0.14, dd) * rise * (1.0 - isVoid(s11)));
  // Silhouettes are pressed hard, marks on a surface are light and give up first in the distance.
  line *= mix((0.72 - 0.36 * far) * mix(0.45, 1.0, smoothstep(0.03, 0.34, side)), 1.0, max(gapZ, max(view, figure * (1.0 - 0.7 * smoothstep(9.0, 28.0, dist)))));

  const float W0 = 0.25, W1 = 0.125, W2 = 0.0625;
  float fig = W0 * figure + W1 * (isFigure(s10) + isFigure(s01) + isFigure(s21) + isFigure(s12)) + W2 * (isFigure(s00) + isFigure(s20) + isFigure(s02) + isFigure(s22));
  float sky = W0 * isVoid(s11) + W1 * (isVoid(s10) + isVoid(s01) + isVoid(s21) + isVoid(s12)) + W2 * (isVoid(s00) + isVoid(s20) + isVoid(s02) + isVoid(s22));

  // ---- contact shade
  float ao = 0.0;
  if (view < 0.5 && figure < 0.5 && dist < 45.0 && isVoid(s11) < 0.5) {
    vec2 toNdc = 2.0 / vec2(uSize);
    vec2 q = gl_FragCoord.xy * toNdc - 1.0;
    vec3 n = normalize(s11.xyz);
    vec3 P = (uRayZ + uRayX * q.x + uRayY * q.y) / iz;
    float reach = clamp(uAo.x * uAo.y * iz, 2.5, 90.0);
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float ang = ign * 6.2832, R2 = uAo.x * uAo.x;
    for (int i = 0; i < AO; i++) {
      float t = (float(i) + 0.3 + 0.7 * ign) / float(AO);
      ivec2 o = ivec2(gl_FragCoord.xy + vec2(cos(ang), sin(ang)) * (1.5 + reach * t));
      ang += 2.39996;
      float e = depthAt(o);
      if (e < SPLIT || e >= 1.0) continue;
      vec2 qo = (vec2(o) + 0.5) * toNdc - 1.0;
      vec3 v = (uRayZ + uRayX * qo.x + uRayY * qo.y) / max(uInvZ.x - uInvZ.y * e, 1e-4) - P;
      float l2 = dot(v, v);
      ao += max(0.0, dot(n, v) * inversesqrt(l2 + 1e-6) - 0.10) * max(0.0, 1.0 - l2 / R2);
    }
    ao = min(1.0, ao * 3.4 / float(AO)) * (1.0 - smoothstep(20.0, 45.0, dist));
  }
  oOut = vec4(line, ao, fig, sky);
#endif
}
`;

// ------------------------------------------------------------------------------------------ light in the air

// A quarter of the resolution in each direction. r own torch, g other torches, b flashes: how much light dust and
// damp send back along the line of sight. The final pass turns it into pencil marks.
const BEAM_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
in vec2 vUv;
out vec4 oOut;
uniform sampler2D tDepth;
uniform sampler2D uNoise;
uniform vec2 uSub;
uniform vec2 uInvZ;
uniform vec3 uRayX;
uniform vec3 uRayY;
uniform vec3 uRayZ;
uniform vec3 uCamPos;
uniform float uTime;
${LAMP_GLSL}
float torch(int i, int steps, vec3 D, float tm, float j) {
  vec3 O = uSpotPos[i].xyz - uCamPos;
  float b = dot(O, D), h = sqrt(max(dot(O, O) - b * b, 0.05));
  float ta = atan((0.05 - b) / h), tb = atan((min(tm, 22.0) - b) / h), s = 0.0;
  for (int k = 0; k < steps; k++) {
    // Equal angles as seen from the lamp: most samples land where the beam is brightest.
    float t = b + h * tan(mix(ta, tb, (float(k) + j) / float(steps)));
    vec3 p = uCamPos + D * t, d = uSpotPos[i].xyz - p;
    float q = dot(d, d), x = beamAcross(i, d, inversesqrt(q + 1e-4));
    if (x > 2.2 || q > uSpotPos[i].w * uSpotPos[i].w) continue;
    float haze = textureLod(uNoise, vec2(p.x + p.z * 0.6, p.y - p.z * 0.4) * 0.16 + uTime * vec2(0.004, -0.002), 0.0).x;
    s += beamShape(x) * (0.25 + 1.5 * haze * haze) * spotOpen(i, p);
  }
  return s * (tb - ta) / (h * float(steps)) * uSpotCol[i].g;
}
void main() {
  vec2 q = vUv * 2.0 - 1.0;
  vec3 r = uRayZ + uRayX * q.x + uRayY * q.y;
  float rl = length(r), d = textureLod(tDepth, vUv * uSub, 0.0).r;
  float tm = (d < SPLIT ? 0.55 : 1.0 / max(uInvZ.x - uInvZ.y * d, 1e-4)) * rl;
  vec3 D = r / rl, o = vec3(0.0);
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (uSpotCount > 0 && uSpotCol[0].g > 0.0) o.r = torch(0, BEAM0, D, tm, j) * 0.13;
  for (int i = 1; i < ${MAX_SPOTS}; i++) if (i < uSpotCount && uSpotCol[i].g > 0.0) o.g += torch(i, BEAM1, D, tm, j) * 0.17;
  for (int i = 0; i < ${MAX_POINTS - 1}; i++) {
    if (i >= uPointCount) break;
    vec3 O = uPointPos[i].xyz - uCamPos;
    float b = dot(O, D), h = sqrt(max(dot(O, O) - b * b, 0.02));
    if (h < uPointPos[i].w) o.b += uPointCol[i].r * (atan((tm - b) / h) + atan(b / h)) / h * 0.016 * (1.0 - h / uPointPos[i].w);
  }
  oOut = vec4(min(o, 1.0), 1.0);
}
`;

// Specks of dust that drift through the room and only exist where a torch finds them.
const MOTE_VERT = /* glsl */`
precision highp float;
precision highp int;
#define NO_SHADOW
in vec3 position;
in vec4 iSeed;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uPixel;
uniform float uTime;
out vec2 vQ;
flat out vec4 vA;            // brightness from each torch
flat out vec3 vP;
${LAMP_GLSL}
void main() {
  // The cloud floats in front of the camera, where the beam is.
  const float BOX = 3.8;
  vec3 mid = uCamPos + cross(uCamUp, uCamRight) * 1.75;
  vec3 p = iSeed.xyz * BOX + vec3(sin(uTime * 0.23 + iSeed.w * 40.0), uTime * -0.035, cos(uTime * 0.19 + iSeed.w * 70.0)) * (0.3 + iSeed.w) ;
  p = mod(p - mid, BOX) - 0.5 * BOX;
  float rim = max(abs(p.x), max(abs(p.y), abs(p.z))) / BOX;
  p += mid;
  float dist = distance(p, uCamPos);
  vec4 lit = vec4(0.0);
  for (int i = 0; i < ${MAX_SPOTS}; i++) {
    if (i >= uSpotCount) break;
    vec3 d = uSpotPos[i].xyz - p;
    float q = dot(d, d);
    if (q > uSpotPos[i].w * uSpotPos[i].w || uSpotCol[i].g <= 0.0) continue;
    float x = beamAcross(i, d, inversesqrt(q + 1e-4));
    if (x < 1.4) lit[i] = beamShape(x) * uSpotCol[i].g / (1.0 + 0.05 * q);
  }
  vP = p;
  vA = min(vec4(1.0), lit * 2.6) * smoothstep(0.25, 0.7, dist) * (1.0 - smoothstep(0.36, 0.49, rim)) * (0.35 + 0.65 * fract(iSeed.w * 7.7));
  float size = max(0.0045 + 0.007 * iSeed.w * iSeed.w, uPixel * 2.2 * dist);
  vQ = position.xy * 2.0;
  vec3 w = p + (uCamRight * position.x + uCamUp * position.y) * size;
  gl_Position = max(max(vA.x, vA.y), max(vA.z, vA.w)) < 0.02 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * (viewMatrix * vec4(w, 1.0));
}
`;
const MOTE_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2DShadow;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
in vec2 vQ;
flat in vec4 vA;
flat in vec3 vP;
${LAMP_GLSL}
void main() {
  float a = 0.0;
  for (int i = 0; i < ${MAX_SPOTS}; i++) a += vA[i] * spotOpen(i, vP);
  a = min(a, 1.0) * (1.0 - smoothstep(0.35, 1.0, length(vQ)));
  if (a < 0.01) discard;
  oColor = vec4(1.0, 0.99, 0.95, a);
  oNormal = vec4(0.0);
}
`;

// A torch that looks at you: a burnt-out core and rays scratched out of the dark. data.x = how squarely it looks.
const GLARE_GLSL = /* glsl */`
vec4 ink(vec2 uv, vec4 color, vec4 data) {
  vec2 q = uv * 2.0 - 1.0;
  float r = length(q), a = atan(q.y, q.x);
  float n = noiseTex(vec2(a * 0.95493 + uBoil * 0.137, data.y + uBoil * 0.071)).x;
  float ray = pow(abs(sin(a * 4.0 + data.y * 9.0 + n * 3.0)), 7.0) * smoothstep(0.35, 0.7, n + 0.1);
  float core = 1.0 - smoothstep(0.05 + 0.10 * data.x, 0.13 + 0.16 * data.x, r);
  float halo = exp(-r * 5.0) * 0.75, burr = hatchTex(q * 0.6 + data.y).r;
  float k = max(core, halo * (0.65 + 0.35 * burr) + ray * exp(-r * 3.2) * 0.8 * data.x) * (1.0 - smoothstep(0.75, 1.0, r));
  return vec4(mix(color.rgb, vec3(1.0), core), color.a * k);
}`;

// ------------------------------------------------------------------------------------------ final pass

const POST_VERT = /* glsl */`
precision highp float;
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const POST_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 oOut;
in vec2 vUv;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tEdge;
uniform sampler2D tAfter;
uniform sampler2D tBeam;
uniform sampler2D uPaper;
uniform sampler2D uNoise;
uniform sampler2D uHatch;
uniform vec2 uSub;        // used share of the targets
uniform vec2 uTexel;      // one texel of the targets
uniform vec2 uOut;        // canvas size in pixels
uniform vec4 uScale;      // canvas height / 1080, internal px per canvas px, paper px scale, aspect
uniform vec4 uLens;       // k1, k2, 1 / (1 + k1 + k2), fringe
uniform vec2 uInvZ;       // 1 / z = x - y * depth
uniform vec2 uScroll;     // how far the drawing has moved under the lens, in noise units
uniform vec3 uRayX;       // camera axes scaled by the half extents of the view
uniform vec3 uRayY;
uniform vec3 uRayZ;
uniform float uBeat;      // time * 8
uniform vec4 uFx1;        // exposure, flash, hurt, dead
uniform vec4 uFx2;        // suppress, aim, scope, grain
uniform vec4 uGrain;      // offset xy, block artefacts, wobble
uniform vec2 uTone;       // pencil density and paper brightness that follow from the exposure
uniform vec2 uBlind;      // the torch that dazzles, on the picture before the lens
uniform vec4 uNight;      // MapData.dark, how used to the dark the eye is, glare over everything, 1 = light in the air

const vec3 LEAD = vec3(0.115, 0.115, 0.145);

vec2 inside(vec2 p) { return clamp(p, uTexel * 0.5, uSub - uTexel * 0.5); }

float hash(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}

/** Outline field, contact shade, figures and sky round p. See EDGE_FRAG. */
vec4 field(vec2 p) {
#if Q == 0
  p -= uTexel * 0.5;
#endif
  return textureLod(tEdge, inside(p), 0.0);
}

/** Cuts a line of the given width (1080p pixels) with a one-pixel soft rim out of the field at p. */
float pencil(vec2 p, float e, float wide) {
  float hw = 0.5 * wide * uScale.x * uScale.y;     // half width in texels
#if Q == 0
  // Two more looks across the diagonal round off the steps of the coarse grid.
  vec2 h = uTexel * vec2(0.62, 0.62);
  e = 0.4 * e + 0.3 * (field(p + h).r + field(p - h).r);
  float lo = clamp(0.80 - 0.52 * hw, 0.14, 0.46), slope = 0.55;
#elif Q == 1
  float lo = clamp(1.5 - hw, 0.14, 0.62), slope = 1.0;
#else
  // Four more looks round the corner smooth the steps of the grid and leave room for a bold line.
  vec2 h = uTexel * 0.85;
  e = 0.36 * e + 0.16 * (field(p + h).r + field(p - h).r + field(p + vec2(h.x, -h.y)).r + field(p + vec2(-h.x, h.y)).r);
  float lo = clamp(0.96 - 0.46 * hw, 0.11, 0.60), slope = 0.46;
#endif
  return clamp((e - lo) / min(slope * max(uScale.y, 0.55), lo * 1.9) + 0.5, 0.0, 1.0);
}

void main() {
  float px = uScale.x;
  vec2 q = vUv * 2.0 - 1.0;
  vec2 aq = vec2(q.x * uScale.w, q.y);
  float r2 = dot(aq, aq) / (uScale.w * uScale.w + 1.0);
  vec2 src = 0.5 + 0.5 * q * (1.0 + r2 * (uLens.x + uLens.y * r2)) * uLens.z;

  // ---- the hand: a slow wobble that rides on the world, and a redraw 8 times per second that is not in step
  // across the page. The weapon keeps its own steady wobble, and nothing trembles around the sights.
  float d0 = textureLod(tDepth, inside(src * uSub), 0.0).r;
  float near = step(d0, SPLIT);
  vec2 pagePx = src * uOut / px;
  vec2 pageUv = pagePx / 760.0 + uScroll * (1.0 - near);
  vec4 nz = textureLod(uNoise, pageUv, 0.0);
  float beat = floor(uBeat + nz.z * 1.6) * 2.399;
  vec2 bn = nz.yx - 0.5;
  float calm = 1.0 - uFx2.y * (1.0 - smoothstep(0.02, 0.22, r2)) * (0.45 + 0.55 * near);
  calm *= 1.0 - uFx2.z;
  vec2 warp = (nz.xy - 0.5) * mix(5.2, 2.2, near);
  vec2 redraw = mat2(cos(beat), sin(beat), -sin(beat), cos(beat)) * bn * 2.4 * uGrain.w;
  vec2 unit = px * uSub / uOut;           // one 1080p pixel in target uv
  vec2 uvFill = src * uSub + warp * calm * unit;                 // fills and hatching never redraw
  vec2 uv = uvFill + redraw * calm * unit;

  // ---- fills: slightly out of register
  vec2 fillUv = inside(uvFill + ((nz.zx - 0.5) * 3.2 + vec2(0.6, -0.5)) * unit * (1.0 - 0.6 * near));
  vec4 col = textureLod(tColor, fillUv, 0.0);
#if Q > 0
  d0 = textureLod(tDepth, fillUv, 0.0).r;
#endif
  float isView = step(d0, SPLIT);
  float dist = isView > 0.5 ? 0.5 : 1.0 / max(uInvZ.x - uInvZ.y * d0, 1e-4);

  // ---- outlines
  float press = smoothstep(0.22, 0.78, nz.z);                    // how hard the pencil is pushed here
  vec4 E = field(uv);
  float figure = smoothstep(0.30, 0.70, E.b);
  float sky = smoothstep(0.30, 0.70, E.a);
  float away = smoothstep(3.0, 45.0, dist) * (1.0 - figure);
  // Four looks around: open paper beside a contour, the light rim of a figure, and how crowded the drawing is.
  vec2 g = unit * mix(3.4, 4.8, press);
#if Q == 0
  vec4 ring = 4.0 * field(uv + vec2(0.6, -0.8) * g);          // one look has to do: figures get their light rim on one side
#else
  vec4 ring = field(uv + vec2(1.0, 0.25) * g) + field(uv + vec2(-0.25, 1.0) * g) + field(uv + vec2(-1.0, -0.25) * g) + field(uv + vec2(0.25, -1.0) * g);
#endif
  float crowd = smoothstep(1.5, 3.4, ring.r) * smoothstep(2.0, 12.0, dist) * (1.0 - figure);
  float shade = max(0.0, 0.34 * E.g + 0.165 * ring.g);

  // Width in 1080p pixels: heavy and light passages, thinner far away and where lines huddle together.
  float wide = mix(1.35, 2.75, press) * (1.0 - 0.34 * away) * (1.0 - 0.38 * crowd) * mix(1.0, 0.86, isView);
  float ink = E.r + ring.r > 0.02 ? pencil(uv, E.r, wide) : 0.0;
  // Light passages are paler as well as thinner; the tip never quite leaves the paper.
  float hard = mix(0.74, 1.0, press) * (1.0 - 0.38 * away) * (1.0 - 0.25 * crowd);
  ink *= max(hard, figure * 0.95);
  vec3 inkRgb = vec3(ink);
  float halo = min(1.0, ring.b * 0.42) * (1.0 - figure);
#if Q > 0
  // A second, lighter pass of the hand that wanders off the first one: outlines cross and part again.
  vec2 uv2 = src * uSub + (vec2(0.5 - nz.y, nz.x - 0.5) * mix(9.5, 3.0, near) + vec2(0.7, 0.5)) * calm * unit;
  float again = smoothstep(0.35, 0.80, field(uv2).r) * mix(0.62, 0.20, press) * (1.0 - 0.75 * away) * (1.0 - crowd) * (1.0 - figure) * (1.0 - halo) * calm;
  inkRgb = max(inkRgb, vec3(again));
#endif
#if Q == 2
  // Lens fringes: red and blue see the drawing at a slightly different size.
  float fringe = uLens.w * r2;
  if (fringe > 0.03) {
    vec2 fo = q * fringe * 0.0011 * uSub;
    col.r = mix(col.r, textureLod(tColor, inside(fillUv - fo), 0.0).r, 0.8);
    col.b = mix(col.b, textureLod(tColor, inside(fillUv + fo), 0.0).b, 0.8);
    float red = smoothstep(0.25, 0.65, field(uv - fo * 1.6).r), blue = smoothstep(0.25, 0.65, field(uv + fo * 1.6).r), mid = smoothstep(0.25, 0.65, E.r);
    inkRgb.r = clamp(inkRgb.r + (red - mid) * 0.35, 0.0, 1.0);
    inkRgb.b = clamp(inkRgb.b + (blue - mid) * 0.35, 0.0, 1.0);
  }
#endif
  // Colour stops a little short of the lines.
  float bare = clamp(max(ring.r * 0.10 * (1.0 - crowd), halo * 0.62), 0.0, 0.7) * (1.0 - figure) * (1.0 - 0.6 * isView);
  col.rgb = mix(col.rgb, vec3(1.0), bare * mix(1.0, col.a, uNight.x));
  // The world has gone grey; paint has not. Pigment that is still strong here is pressed on harder.
  float hi = max(col.r, max(col.g, col.b)), rich = smoothstep(0.26, 0.46, hi - min(col.r, min(col.g, col.b)));
  col.rgb = max(mix(vec3(dot(col.rgb, vec3(0.3, 0.55, 0.15))), col.rgb, 1.0 + 0.32 * rich), 0.0);

  // Suppression: the rim of the picture smears outwards, the centre stays usable.
  if (uFx2.x > 0.01) {
    float s = uFx2.x * smoothstep(0.08, 0.75, r2);
    vec2 so = q * uSub * 0.020 * s;
    vec3 sm = textureLod(tColor, inside(fillUv - so), 0.0).rgb + textureLod(tColor, inside(fillUv + so), 0.0).rgb
            + textureLod(tColor, inside(fillUv - so * 2.2), 0.0).rgb + textureLod(tColor, inside(fillUv + so * 2.2), 0.0).rgb;
    col.rgb = mix(col.rgb, sm * 0.25, min(1.0, s * 1.6)) * (1.0 - 0.22 * s);
    inkRgb *= 1.0 - 0.65 * s;
  }

  // ---- paper: fixed to the screen, its tooth breaks up both fills and lines
  vec2 pp = gl_FragCoord.xy * uScale.z / 512.0;
  vec2 paper = textureLod(uPaper, pp, 0.0).rg;
  float tooth = paper.r - 0.5;

  // ---- sky: bare paper, a few loose strokes for the clouds. Smoke in front of it hides the strokes (col.a).
  vec3 T = col.rgb;
  if (sky > 0.0) {
    vec3 ray = normalize(uRayZ + uRayX * (src.x * 2.0 - 1.0) + uRayY * (src.y * 2.0 - 1.0));
    float up = max(ray.y, 0.0);
    vec2 sp = ray.xz / (up + 0.32);
    // Low November cloud, two banks deep: every bank has a torn, drawn rim, a pale crown and a belly of heavy graphite.
    vec4 n1 = textureLod(uNoise, sp * vec2(0.058, 0.090) + 0.2, 0.0), n2 = textureLod(uNoise, sp * vec2(0.19, 0.27) + 0.6, 0.0);
    float cl1 = n1.x * 0.66 + n2.y * 0.34, cl2 = n1.y * 0.62 + n2.x * 0.38;
    float w = length(uRayY) * 0.0021 / (up + 0.32);
    float o1 = abs(cl1 - 0.50), o2 = abs(cl2 - 0.56);
    float rim = (1.0 - smoothstep(w * (0.35 + 0.8 * press), w * (1.1 + 0.9 * press), o1)) * (0.40 + 0.60 * press) + 0.32 * (1.0 - smoothstep(0.0, 0.018, o1));
    rim += (0.55 * (1.0 - smoothstep(w * 0.5, w * 1.6, o2)) + 0.20 * (1.0 - smoothstep(0.0, 0.016, o2))) * step(cl1, 0.50);
    float b1 = smoothstep(0.50, 0.74, cl1), b2 = smoothstep(0.56, 0.76, cl2) * step(cl1, 0.50);
    vec4 hs = textureLod(uHatch, sp * 1.15, 0.0), hb = textureLod(uHatch, sp * 0.52 + 0.4, 0.0);
    float fade = 0.62 + 0.38 * smoothstep(0.0, 0.30, ray.y);
    float grey = 0.18 + 0.26 * n2.z * hs.a + b1 * (0.26 + 0.38 * hs.r + 0.34 * hb.g * smoothstep(0.2, 0.7, b1)) + b2 * (0.18 + 0.32 * hs.g) + 0.60 * rim * (0.5 + 0.5 * hs.g);
    vec3 cloud = mix(vec3(1.0), vec3(0.34, 0.37, 0.43), min(1.0, grey * fade));
    // At night only the torn edges are left.
    cloud *= mix(1.0, 0.075 + 0.05 * b1, uNight.x);
    T *= mix(vec3(1.0), cloud, sky * mix(col.a, 1.0, uNight.x));
  }
  // Air between the eye and far walls: drawn with less pressure, so figures stand out in front of them.
  T = mix(T, vec3(0.86, 0.88, 0.91), smoothstep(9.0, 65.0, dist) * 0.50 * (1.0 - figure) * (1.0 - sky) * col.a * (1.0 - uNight.x));

#if Q > 0
  // Contact shade: the strokes that are there get heavier, and a soft pencil scribbles over them.
  shade *= (1.0 - figure) * (1.0 - sky) * (1.0 - isView) * col.a;
  if (shade > 0.01) {
    vec4 sh = textureLod(uHatch, pageUv * 1.48, 0.0);
    T = pow(max(T, vec3(0.01)), vec3(1.0 + 1.1 * shade));
    // Corners are where the pencil goes back to: first a smudge, then strokes, then strokes across them, then the soft lead.
    float rub = shade * (0.50 + 0.40 * tooth) + 0.74 * sh.g * smoothstep(0.08, 0.40, shade) * shade + 0.66 * sh.r * smoothstep(0.30, 0.7, shade) * shade + 0.60 * sh.b * smoothstep(0.55, 0.95, shade);
    T *= mix(vec3(1.0), vec3(0.25, 0.25, 0.30), clamp(rub, 0.0, 0.90));
  }
#endif

  float density = uTone.x;
  // Where the graphite lies thick it has filled the tooth of the paper.
  float open = mix(1.0, smoothstep(0.0, 0.30, dot(T, vec3(0.3, 0.55, 0.15))), uNight.x);
  T = pow(max(T, vec3(0.004)), vec3(density * (1.0 + 0.95 * tooth * open)));
  vec3 bite = clamp(inkRgb * col.a * (1.0 - 0.9 * tooth * (1.35 - inkRgb)) * min(1.0, 0.45 + 0.55 * density), 0.0, 1.0);
  T *= mix(vec3(1.0), LEAD, bite);
  vec3 page = vec3(0.948, 0.940, 0.912) * (1.0 + 0.085 * (paper.g - 0.5) + 0.03 * tooth);
#if Q == 2
  // Light falls on the sheet from the top left: the tooth has a lit and a shaded side.
  page *= 1.0 + 0.055 * (paper.r - textureLod(uPaper, pp + vec2(1.0, -1.0) / 512.0, 0.0).r);
#endif
  vec3 o = page * T * uTone.y;
  o = min(o, 1.0 - 0.06 * exp(-max(o - 0.94, 0.0) * 12.0) * step(0.94, o));

  if (uNight.x > 0.001) {
    // Black on black cannot be drawn: in the dark the lines near you are what the eraser left, and soon not even that.
    float reach = mix(1.1, 2.6, uNight.y);
    float black = 1.0 - smoothstep(0.05, 0.20, dot(o, vec3(0.3, 0.55, 0.15)));
    float faint = max(ink, 0.35 * E.r) * (0.45 + 0.55 * press) * exp(-max(dist - 0.5, 0.0) / reach) * (1.0 - sky) * mix(1.0, 0.55, figure);
    o += vec3(0.125, 0.135, 0.155) * uNight.x * black * faint * (1.0 + 0.9 * tooth) * mix(0.45, 1.0, uNight.y);
    // Graphite laid on this thick has a dull shine of its own, stroke by stroke.
  #if Q == 0
    o += vec3(0.012, 0.013, 0.017) * uNight.x * black * (0.25 + 0.9 * paper.r);
  #else
    vec4 gs = textureLod(uHatch, pageUv * 1.31 + 0.11, 0.0);
    o += vec3(0.012, 0.013, 0.017) * uNight.x * black * (0.35 + 1.1 * gs.r * paper.r + 0.5 * gs.b);
  #endif
  }
  if (uNight.w > 0.5) {
  #if Q == 0
    vec3 air = textureLod(tBeam, src, 0.0).rgb * (0.95 + 0.9 * tooth);
  #else
    vec2 bt = 0.75 / vec2(textureSize(tBeam, 0));
    vec3 air = 0.25 * (textureLod(tBeam, src + bt, 0.0).rgb + textureLod(tBeam, src - bt, 0.0).rgb + textureLod(tBeam, src + vec2(bt.x, -bt.y), 0.0).rgb + textureLod(tBeam, src + vec2(-bt.x, bt.y), 0.0).rgb);
    vec4 as = textureLod(uHatch, pageUv * 1.9 + 0.23, 0.0);
    air *= (0.70 + 0.55 * as.a) * (1.0 + 0.9 * tooth);
  #endif
    vec3 beam = (air.r + air.g) * vec3(0.90, 0.90, 0.86) + air.b * vec3(1.0, 0.70, 0.36);
    o = 1.0 - (1.0 - min(o, 1.0)) * (1.0 - min(beam * mix(0.35, 1.0, uNight.x), 0.8));
  }
  // Dazzled: a torch in the face lays a veil over the picture, heaviest round the lamp itself.
  if (uNight.z > 0.004) {
    float near_ = exp(-length((src - uBlind) * vec2(uScale.w, 1.0)) * 4.2);
    vec4 vs = textureLod(uHatch, (gl_FragCoord.xy / px - uBlind) / 420.0, 0.0);
    o = 1.0 - (1.0 - min(o, 1.0)) * (1.0 - uNight.z * (0.07 + 0.93 * near_) * (0.72 + 0.45 * vs.a) * (1.0 + 0.7 * tooth));
  }

  // ---- lens and body
  float vig = smoothstep(0.25, 1.15, r2);
  o *= 1.0 - vec3(0.27, 0.28, 0.27) * vig;

  if (uFx1.z > 0.003) {
    // Pain: red pencil scribbled in from the rim, stroke over stroke.
    float seed = floor(uBeat * 0.75) * 0.37;
    vec2 hp = pagePx / 620.0;
    vec4 hn = textureLod(uNoise, hp * 0.35 + seed * 0.06, 0.0);
    float reach = sqrt(r2) + 0.34 * (hn.x - 0.5) + 0.16 * (hn.y - 0.5);
    float m = smoothstep(1.08 - 0.72 * uFx1.z, 1.36 - 0.62 * uFx1.z, reach);
    vec4 hs = textureLod(uHatch, hp * mat2(0.94, 0.34, -0.34, 0.94) + seed, 0.0);
    float s = max(hs.r, max(hs.g * smoothstep(0.2, 0.6, m), hs.a * 0.85 * smoothstep(0.45, 1.0, m)));
    o = mix(o, o * vec3(0.90, 0.20, 0.17), clamp(m * 3.0, 0.0, 1.0) * s * 0.92 + 0.22 * m);
  }

  if (uFx1.w > 0.003) {
    float lum = dot(o, vec3(0.3, 0.55, 0.15));
    o = mix(o, vec3(0.97, 0.985, 1.0) * pow(lum, 1.18) * 0.82, uFx1.w * 0.92);
    o *= 1.0 - 0.35 * uFx1.w * smoothstep(0.15, 1.0, r2);
  }

  if (uFx2.z > 0.003) {
    // Scope: everything outside the tube is scribbled over, the glass in the middle is left alone.
    float wob = (textureLod(uNoise, vec2(atan(aq.y, aq.x) * 0.63662, 0.7), 0.0).x - 0.5) * 0.016;
    float R = mix(2.6, 0.87, smoothstep(0.0, 1.0, uFx2.z));
    float d = length(aq) + wob - R;
    float pix = 2.0 / uOut.y;
    vec4 hs = textureLod(uHatch, pagePx / 512.0, 0.0);
    vec3 tube = page * mix(0.20, 0.055, clamp(hs.r + hs.g + hs.a * 0.5, 0.0, 1.0));
    o *= 1.0 - 0.55 * smoothstep(-0.20, 0.0, d);
    o = mix(o, tube, smoothstep(-pix, pix, d));
    float ring = max(1.0 - smoothstep(1.4, 3.2, abs(d + 0.010) / (pix * px)), 0.55 * (1.0 - smoothstep(0.5, 1.8, abs(d + 0.030) / (pix * px))));
    o = mix(o, LEAD * 0.7, ring);
    // Reticle: thin cross open in the middle, heavy posts, ticks that get longer downwards.
    vec2 a = abs(aq);
    float w = pix * px;
    float reach = step(max(a.x, a.y), R - 0.02);
    float thin = max((1.0 - smoothstep(0.35, 1.25, a.y / w)) * step(0.022, a.x), (1.0 - smoothstep(0.35, 1.25, a.x / w)) * step(0.022, a.y));
    float post = max((1.0 - smoothstep(2.4, 3.4, a.y / w)) * step(0.46, a.x), (1.0 - smoothstep(2.4, 3.4, a.x / w)) * step(0.46, a.y) * step(aq.y, 0.0));
    vec2 cell = abs(fract(a / 0.08 + 0.5) - 0.5) * 0.08 / w;
    float tick = max((1.0 - smoothstep(0.35, 1.25, cell.x)) * step(a.y, 0.012) * step(0.05, a.x) * step(a.x, 0.45),
                     (1.0 - smoothstep(0.35, 1.25, cell.y)) * step(a.x, 0.012 + 0.03 * a.y * step(aq.y, 0.0)) * step(0.05, a.y) * step(a.y, 0.45));
    float dotc = 1.0 - smoothstep(0.8, 1.8, length(aq) / w);
    o = mix(o, LEAD * 0.5, max(max(thin * 0.85, post), max(tick * 0.8, dotc)) * reach * smoothstep(0.75, 1.0, uFx2.z));
  }

  // ---- sensor: grain at 30 Hz, faint blocks while the camera whips round
  float gr = hash(floor(gl_FragCoord.xy * uScale.z) + uGrain.xy * 977.0) - 0.5;
  float lumo = dot(o, vec3(0.3, 0.6, 0.1));
  float amp = uFx2.w * (0.030 + 0.045 * (1.0 - lumo) * mix(1.0, 0.10 + 0.90 * smoothstep(0.0, 0.25, lumo), uNight.x)) * (1.0 + uFx1.w) + 0.004;
#if Q == 2
  if (uGrain.z > 0.01) {
    vec2 blk = floor(gl_FragCoord.xy / (16.0 * px));
    gr += (hash(blk + uGrain.yx * 613.0) - 0.5) * uGrain.z * 0.8;
  }
#endif
  o += gr * amp * 1.6;

  if (uFx1.y > 0.003) {
    // Flash: the page burns out; what was there a moment ago hangs in the eye as a tinted ghost.
    float fl = uFx1.y;
    vec3 ghost = textureLod(tAfter, vUv * 0.985 + 0.0075, 0.0).rgb;
    float glow = 1.0 - smoothstep(0.0, 0.9, length(aq) * 0.8);
    o = mix(o, vec3(1.0, 0.996, 0.975), clamp(fl * 1.9 + 0.25 * glow * fl, 0.0, 1.0));
    float hold = smoothstep(0.0, 0.35, fl) * (1.0 - 0.94 * smoothstep(0.50, 0.88, fl));
    o *= mix(vec3(1.0), mix(ghost, ghost * vec3(0.80, 0.97, 0.86), 0.7), hold * 0.55);
    o *= 1.0 - vec3(0.07, 0.025, 0.07) * glow * hold;
  }
  oOut = vec4(clamp(o, 0.0, 1.0), 1.0);
}
`;

const COPY_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tColor;
uniform vec2 uSub;
in vec2 vUv;
out vec4 oOut;
void main() { oOut = vec4(textureLod(tColor, vUv * uSub, 0.0).rgb, 1.0); }
`;

const SHADOW_VERT = /* glsl */`
in vec2 aCap;
${LIMB_GLSL}
void main() {
#ifdef USE_INSTANCING
  vec3 wp, wn, lp;
  limb(modelMatrix * instanceMatrix, position, normal, aCap, 0.0, vec3(0.0), wp, wn, lp);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
#else
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(position, 1.0));
#endif
}
`;
const SHADOW_FRAG = /* glsl */`
out vec4 oOut;
void main() { oOut = vec4(1.0); }
`;

// -------------------------------------------------------------------------------------------- renderer

const ONE = new Float32Array([1, 1, 1, 1]);
const VOID_NORMAL = new Float32Array([0.5, 0.5, 0.5, 0]);
const FAR_DEPTH = new Float32Array([1]);
const NO_FX = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.6, indoor: 0 };
const num = (v, d) => (typeof v === 'number' && v === v ? v : d);

function depthTarget(size, high = size, compare = true) {
  const rt = new THREE.WebGLRenderTarget(size, high, {
    format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: true, stencilBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
  });
  const d = new THREE.DepthTexture(size, high, THREE.UnsignedIntType);
  d.format = THREE.DepthFormat;
  d.minFilter = d.magFilter = THREE.LinearFilter;
  if (compare) d.compareFunction = THREE.LessEqualCompare; else d.minFilter = d.magFilter = THREE.NearestFilter;
  rt.depthTexture = d;
  return rt;
}

export class SketchRenderer {
  constructor(canvas, settings = {}) {
    this.canvas = canvas;
    this.settings = settings;
    this.gl = new THREE.WebGLRenderer({
      canvas, alpha: false, antialias: false, stencil: false, depth: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: false,
    });
    const gl = this.gl;
    gl.autoClear = false;
    gl.info.autoReset = false;
    gl.outputColorSpace = THREE.LinearSRGBColorSpace;   // colours are already display values
    gl.toneMapping = THREE.NoToneMapping;
    gl.shadowMap.enabled = false;

    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = true;
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 140);
    this.camera.rotation.order = 'YXZ';
    this.camera.layers.enable(LAYER_DYNAMIC);
    this.viewScene = new THREE.Scene();
    this.viewRoot = new THREE.Group();
    this.viewScene.add(this.viewRoot);
    this.viewCamera = new THREE.PerspectiveCamera(60, 16 / 9, VIEW_NEAR, VIEW_FAR);
    this.viewCamera.layers.enable(LAYER_DYNAMIC);

    this.stats = { fps: 0, frameMs: 0, scale: 1, calls: 0, tris: 0, gpuMs: 0, tier: 'high', gpu: '' };
    this.lost = false;
    this.scale = 1;
    this.tier = 2;
    this.autoTier = false;
    this.fixedScale = 0;       // > 0 pins the internal resolution (tests, screenshots)
    this.quality = 'auto';
    this.targetFps = 120;

    this._w = 0; this._h = 0; this._iw = 0; this._ih = 0;     // canvas and used part of the targets
    this._tw = 0; this._th = 0; this._top = 0;                // allocated targets, largest allowed scale
    this._dirty = true;
    this._fov = 0; this._aspect = 0;
    this._yaw = 0; this._pitch = 0; this._sx = 0; this._sy = 0; this._hasYaw = false;
    this._lens = -1; this._k1 = 0; this._k2 = 0;
    this._flash = 0;
    this._grainT = 0;
    this._lastNow = 0;
    this._bake = null;         // arguments of the last bakes, replayed after a context loss
    this._env = null;
    this._dir = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._m = new THREE.Matrix4();        // only ever holds rotations: Matrix4.lookAt() leaves the last row alone
    this._pm = new THREE.Matrix4();       // projections

    // Lights: struct of arrays, compacted into the uniforms every frame.
    this._pt = new Float32Array(POOL * LS);
    for (let i = 0; i < POOL; i++) this._pt[i * LS + 9] = -1;
    this._sp = new Float32Array(MAX_SPOTS * 9);        // on x y z range dx dy dz cos
    this._spI = new Float32Array(MAX_SPOTS);
    this._spReady = new Uint8Array(MAX_SPOTS);         // has a shadow map that belongs to it
    this._spTurn = 1;                                  // whose map is redrawn next
    this._glare = new Float32Array(MAX_SPOTS);
    this._bounce = new Float32Array(5);                // x y z radius strength of the glow round the spot of light
    this._rows = new Int8Array(POINT_SHADOWS).fill(-1);
    this._frustum = new THREE.Frustum();
    this._world = null;
    this._hit = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
    this._vol = null;          // the light volume once more, for metering
    this._weak = null; this._weakData = null; this._weakIds = null;    // dying lamps, see _dying()
    this._adapt = 0;           // 0 = the eye has just been in the light, 1 = used to the dark
    this._veil = 0;
    this._soft = 1;            // strength of flashes, lowered by the calm presets

    // Resolution governor.
    this._gov = { ema: 0, n: 0, skip: 0, t: 0, okFor: 0, wait: 4, probing: false, over: 0, refresh: 0, top: 0, iv: new Float32Array(90), ivn: 0 };
    this._queries = [];
    this._pending = [];
    this._frame = 0;

    this._buildTargets();
    this._buildPost();
    this._acquire();

    this._autoStart = this._guessTier();
    this._strong = this._autoStart === 2;
    this._climbWait = 12;      // seconds of clear headroom before 'auto' tries the next tier up
    this._climbed = 0;

    this._onLost = (e) => { e.preventDefault(); this.lost = true; };
    this._onRestored = () => { this.lost = false; this._restore(); };
    this._onResize = () => { this._dirty = true; };
    canvas.addEventListener('webglcontextlost', this._onLost, false);
    canvas.addEventListener('webglcontextrestored', this._onRestored, false);
    window.addEventListener('resize', this._onResize);

    this.applySettings(settings);
    this.resize();
  }

  // ---------------------------------------------------------------- set-up

  _buildTargets() {
    const rt = this.rt = new THREE.WebGLRenderTarget(4, 4, {
      count: 2, format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: true, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, samples: 0,
    });
    rt.textures[0].name = 'color';
    rt.textures[1].name = 'normal';
    rt.textures[1].minFilter = rt.textures[1].magFilter = THREE.NearestFilter;
    const d = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    d.format = THREE.DepthFormat;
    d.minFilter = d.magFilter = THREE.NearestFilter;
    rt.depthTexture = d;
    rt.scissorTest = true;

    this.edge = new THREE.WebGLRenderTarget(4, 4, {
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.edge.scissorTest = true;

    this.after = new THREE.WebGLRenderTarget(480, 270, {
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });

    this.shadow = depthTarget(SHADOW_SIZE);
    this.dyn = null;                       // allocated the first time 'high' needs it
    this.shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.shadowCam.matrixAutoUpdate = false;
    this.shadowCam.layers.set(LAYER_BAKE);
    this.dynCam = new THREE.OrthographicCamera(-DYN_SPAN / 2, DYN_SPAN / 2, DYN_SPAN / 2, -DYN_SPAN / 2, 0.1, 70);
    this.dynCam.matrixAutoUpdate = false;
    this.dynCam.layers.set(LAYER_DYNAMIC);
    this.shadowMaterial = new THREE.ShaderMaterial({
      name: 'sun-depth', glslVersion: THREE.GLSL3, vertexShader: SHADOW_VERT, fragmentShader: SHADOW_FRAG,
      side: THREE.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2,
    });
    this.shadowMaterial.defaultAttributeValues = { aCap: [0, 0], normal: [0, 1, 0] };
    sketch.uShadowMap.value = sketch.uDynMap.value = this.shadow.depthTexture;
    this._clearDepth(this.shadow);

    this.torch = null;                     // depth atlas: own torch 2x2 units, others 1x1, below them two rows of six for flashes
    this._unit = 0;
    this.spotCam = new THREE.PerspectiveCamera(60, 1, 0.06, 30);
    this.spotCam.matrixAutoUpdate = false;
    this.faceCam = new THREE.PerspectiveCamera(90, 1, 0.05, 10);
    this.faceCam.matrixAutoUpdate = false;
    for (const c of [this.spotCam, this.faceCam]) { c.layers.set(LAYER_TORCH); c.layers.enable(LAYER_DYNAMIC); }
    this._needTorch(TIERS[0].torch);

    this.beam = new THREE.WebGLRenderTarget(4, 4, {
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });

    // Dust in the beam and the torches that shine into the lens.
    const lamp = {};
    for (const n of [...LAMP_UNIFORMS, 'uCamPos', 'uCamRight', 'uCamUp', 'uPixel', 'uTime']) lamp[n] = sketch[n];
    const g = new THREE.InstancedBufferGeometry(), seeds = new Float32Array(TIERS[2].motes * 4), rnd = new Rng(77);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rnd.next();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mote = new THREE.RawShaderMaterial({
      name: 'motes', glslVersion: THREE.GLSL3, vertexShader: MOTE_VERT, fragmentShader: MOTE_FRAG, uniforms: lamp,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.motes = new THREE.Mesh(g, mote);
    this.glares = new THREE.Mesh(inkQuads(MAX_SPOTS), inkMaterial({ mode: 'billboard', shape: GLARE_GLSL, depthTest: false, glow: 1 }));
    for (const m of [this.motes, this.glares]) {
      m.frustumCulled = false; m.matrixAutoUpdate = false; m.visible = false; m.userData.noShadow = true;
      this.scene.add(m);
    }
    this.motes.name = 'motes'; this.motes.renderOrder = 6;
    this.glares.name = 'glares'; this.glares.renderOrder = 9;
  }

  /** (Re)allocates the shadow atlas of torches and flashes; `unit` is the side of one tile. */
  _needTorch(unit) {
    if (this._unit === unit) return;
    if (this.torch) this.torch.dispose();
    this._unit = unit;
    const t = this.torch = depthTarget(unit * 6, unit * 4, false);
    t.scissorTest = true;
    this._clearDepth(t);
    sketch.uTorchMap.value = t.depthTexture;
    sketch.uTorchTexel.value.set(1 / (unit * 6), 1 / (unit * 4));
    const r = sketch.uSpotRect.value, e = 0.5;
    for (let i = 0; i < MAX_SPOTS; i++) {
      const x = i ? i + 1 : 0, s = i ? 1 : 2;
      r[i * 4] = (x * unit + e) / (unit * 6); r[i * 4 + 1] = e / (unit * 4);
      r[i * 4 + 2] = ((x + s) * unit - e) / (unit * 6); r[i * 4 + 3] = (s * unit - e) / (unit * 4);
    }
    for (let k = 0; k < POINT_SHADOWS; k++) sketch.uPointRow.value.set([0, (2 + k) / 4, 1 / 6, 1 / 4], k * 4);
    if (this._spReady) { this._spReady.fill(0); this._dropFlashShadows(); }
  }
  _dropFlashShadows() {
    this._rows.fill(-1);
    for (let i = 0; i < POOL; i++) this._pt[i * LS + 9] = -1;
  }

  /** A shadow map must exist on the GPU before anything samples it, even while shadows are off. */
  _clearDepth(target) {
    this.gl.setRenderTarget(target);
    this.gl.state.buffers.depth.setMask(true);
    this.gl.getContext().clearBufferfv(this.gl.getContext().DEPTH, 0, FAR_DEPTH);
    this.gl.setRenderTarget(null);
  }
  _needDyn() {
    if (this.dyn) return;
    this.dyn = depthTarget(DYN_SIZE);
    sketch.uDynMap.value = this.dyn.depthTexture;
    this._clearDepth(this.dyn);
  }

  _buildPost() {
    const u = this.u = {
      tColor: { value: this.rt.textures[0] }, tNormal: { value: this.rt.textures[1] }, tDepth: { value: this.rt.depthTexture }, tEdge: { value: this.edge.texture },
      uSize: { value: new THREE.Vector2(1, 1) }, uAo: { value: new THREE.Vector2(0.55, 1000) },
      tAfter: { value: this.after.texture }, tBeam: { value: this.beam.texture }, uBlind: { value: new THREE.Vector2(0.5, 0.5) }, uNight: { value: new THREE.Vector4() }, uPaper: { value: paperTexture }, uNoise: { value: noiseTexture }, uHatch: { value: hatchTexture },
      uSub: { value: new THREE.Vector2(1, 1) }, uTexel: { value: new THREE.Vector2(1, 1) }, uOut: { value: new THREE.Vector2(1, 1) },
      uScale: { value: new THREE.Vector4(1, 1, 1, 1.78) }, uLens: { value: new THREE.Vector4(0, 0, 1, 0) },
      uInvZ: { value: new THREE.Vector2(20, 20) }, uScroll: { value: new THREE.Vector2() },
      uRayX: { value: new THREE.Vector3() }, uRayY: { value: new THREE.Vector3() }, uRayZ: { value: new THREE.Vector3() },
      uBeat: { value: 0 }, uFx1: { value: new THREE.Vector4(1, 0, 0, 0) }, uFx2: { value: new THREE.Vector4() },
      uGrain: { value: new THREE.Vector4(0, 0, 0, 1) }, uTone: { value: new THREE.Vector2(1, 1) },
    };
    const make = (name, frag, uniforms, defines) => new THREE.RawShaderMaterial({
      name, glslVersion: THREE.GLSL3, vertexShader: POST_VERT, fragmentShader: frag, uniforms, defines,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const split = SPLIT.toFixed(3);
    this.post = [0, 1, 2].map((q) => make('page-' + q, POST_FRAG, u, { Q: q, SPLIT: split }));
    this.trace = [0, 1, 2].map((q) => make('trace-' + q, EDGE_FRAG, u, { Q: q, SPLIT: split, AO: TIERS[q].ao }));
    const lamp = { tDepth: u.tDepth, uNoise: u.uNoise, uSub: u.uSub, uInvZ: u.uInvZ, uRayX: u.uRayX, uRayY: u.uRayY, uRayZ: u.uRayZ, uCamPos: sketch.uCamPos, uTime: sketch.uTime };
    for (const n of LAMP_UNIFORMS) lamp[n] = sketch[n];
    this.air = TIERS.map((T, q) => make('air-' + q, BEAM_FRAG, lamp, { SPLIT: split, BEAM0: T.beam[0], BEAM1: T.beam[1] }));
    this.copy = make('copy', COPY_FRAG, { tColor: u.tColor, uSub: u.uSub }, {});
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(g, this.post[2]);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadScene.matrixWorldAutoUpdate = false;
    this.quadCam = new THREE.Camera();
  }

  /** Raw GL objects that die with the context. */
  _acquire() {
    const c = this.ctx = this.gl.getContext();
    this.timer = c.getExtension('EXT_disjoint_timer_query_webgl2');
    this._queries.length = 0;
    this._pending.length = 0;
    this._open = null;
  }

  _restore() {
    this._acquire();
    this._hasYaw = false;
    this._gov.ema = 0; this._gov.skip = 20;
    this._clearDepth(this.shadow);
    if (this.dyn) this._clearDepth(this.dyn);
    this._clearDepth(this.torch); this._spReady.fill(0); this._dropFlashShadows();
    if (this._bake) this.bakeShadows(this._bake.bounds, this._bake.dir);
  }

  _guessTier() {
    let name = '';
    try {
      const c = this.gl.getContext();
      const ext = c.getExtension('WEBGL_debug_renderer_info');
      name = String(c.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : c.RENDERER) || '');
    } catch { /* masked by the browser: start in the middle */ }
    this.stats.gpu = name;
    if (/swiftshader|llvmpipe|basic render|software/i.test(name)) return 0;
    if (/nvidia|geforce|quadro|rtx|gtx|radeon (rx|pro)|arc\(tm\)|arc a\d|apple m\d/i.test(name)) return 2;
    if (/uhd graphics|hd graphics|mali|adreno|powervr/i.test(name)) return 0;
    return 1;
  }

  setQuality(q) {
    this.quality = q in TIER_NAMES ? q : 'auto';
    this.autoTier = this.quality === 'auto';
    this._setTier(this.autoTier ? this._autoStart : TIER_NAMES[this.quality]);
  }

  _setTier(t) {
    const changed = t !== this.tier;
    this.tier = t;
    this.stats.tier = t === 0 ? 'low' : t === 1 ? 'medium' : 'high';
    const T = TIERS[t];
    sketch.uShadowCfg.value.w = T.taps;
    if (T.dyn) this._needDyn();
    this._needTorch(T.torch);
    for (const c of [this.spotCam, this.faceCam]) { if (t === 2) c.layers.enable(LAYER_SMALL); else c.layers.disable(LAYER_SMALL); }
    sketch.uDynCfg.value.x = 0;
    sketch.uDetail.value = t;
    sketch.uSpotSoft.value = t === 2 ? 1 : 0;
    this.motes.geometry.instanceCount = T.motes;
    if (hatchTexture.anisotropy !== T.aniso) { hatchTexture.anisotropy = grainTexture.anisotropy = T.aniso; hatchTexture.needsUpdate = grainTexture.needsUpdate = true; }
    if (changed) { this._dirty = true; this._resetGovernor(); }
  }

  applySettings(s = this.settings) {
    this.settings = s;
    this.targetFps = clamp(num(s.targetFps, 120), 30, 360);
    // settings.fov is the horizontal field of view at 16:9.
    this.baseFov = 2 * Math.atan(Math.tan((clamp(num(s.fov, 82), 50, 120) * Math.PI) / 360) * 9 / 16) * 180 / Math.PI;
    this.camera.fov = this.baseFov;
    // Whoever asked for a calm picture also gets gentler flashes in the dark.
    this._soft = 0.55 + 0.45 * clamp01((num(s.shake, 0.8) - 0.3) / 0.4);
    if ((s.quality || 'auto') !== this.quality || this.quality === 'auto') this.setQuality(s.quality || 'auto');
  }

  resize() {
    this._dirty = false;
    const c = this.canvas;
    const w = Math.max(2, c.clientWidth || window.innerWidth || 2);
    const h = Math.max(2, c.clientHeight || window.innerHeight || 2);
    // The cap keeps 4K laptops playable; very large windows are capped by total pixels as well.
    let dpr = Math.min(window.devicePixelRatio || 1, TIERS[this.tier].dpr);
    dpr = Math.min(dpr, Math.sqrt(TIERS[this.tier].pixels / (w * h)));
    const pw = Math.max(2, Math.round(w * dpr)), ph = Math.max(2, Math.round(h * dpr));
    this._cssW = w; this._cssH = h;
    const T = TIERS[this.tier];
    const top = Math.max(1, Math.floor(Math.min(T.ss, Math.sqrt(T.inner / (pw * ph))) * 20) / 20);
    if (pw === this._w && ph === this._h && top === this._top) return;
    if (pw !== this._w || ph !== this._h) { this.gl.setPixelRatio(1); this.gl.setSize(pw, ph, false); }
    // Only an accelerated GPU starts at the finest drawing; the others have to earn it.
    const finest = this.scale >= (this._top || 1);
    this._w = pw; this._h = ph; this._top = top;
    this._tw = Math.ceil(pw * top); this._th = Math.ceil(ph * top);
    this.rt.setSize(this._tw, this._th);
    this.edge.setSize(this._tw, this._th);
    this.beam.setSize(Math.max(2, Math.ceil(pw / 4)), Math.max(2, Math.ceil(ph / 4)));
    this._iw = 0;
    this._applyScale(this.fixedScale > 0 ? this.fixedScale : finest && this._strong && this.timer ? top : Math.min(this.scale, top));
    this._resetGovernor();
  }

  _applyScale(s) {
    this.scale = this.stats.scale = s;
    // Even sizes keep the texel grid from shimmering between steps.
    const iw = Math.max(2, Math.min(this._tw, Math.round(this._w * s / 2) * 2));
    const ih = Math.max(2, Math.min(this._th, Math.round(this._h * s / 2) * 2));
    if (iw === this._iw && ih === this._ih) return;
    this._iw = iw; this._ih = ih;
    this.rt.viewport.set(0, 0, iw, ih);
    this.rt.scissor.set(0, 0, iw, ih);
    this.edge.viewport.set(0, 0, iw, ih);
    this.edge.scissor.set(0, 0, iw, ih);
    const u = this.u;
    u.uSize.value.set(iw, ih);
    u.uSub.value.set(iw / this._tw, ih / this._th);
    u.uTexel.value.set(1 / this._tw, 1 / this._th);
    u.uOut.value.set(this._w, this._h);
    u.uScale.value.set(this._h / 1080, ih / this._h, 1 / Math.max(1, Math.round(this._h / 1080 * 2) / 2), this._w / this._h);
  }

  // ---------------------------------------------------------------- map lighting

  /** Renders every mesh with sketchMaterial('static') into the sun map, once. */
  bakeShadows(bounds, sunDirArray) {
    const lo = bounds.min, hi = bounds.max;
    const get = (v, i) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[i] : i === 0 ? v.x : i === 1 ? v.y : v.z);
    const s = sketch.uSunDir.value.set(get(sunDirArray, 0), get(sunDirArray, 1), get(sunDirArray, 2));
    if (s.lengthSq() < 1e-8) s.set(0.45, 0.8, 0.4);
    if (s.y < 0) s.negate();                       // given as the way the light travels
    s.normalize();
    this._bake = { bounds, dir: sunDirArray };
    if (this.lost) return;

    const cam = this.shadowCam;
    const cx = (get(lo, 0) + get(hi, 0)) / 2, cy = (get(lo, 1) + get(hi, 1)) / 2, cz = (get(lo, 2) + get(hi, 2)) / 2;
    this._aimLight(cam, cx, cy, cz, 0);
    // Fit the box of the level in light space.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      this._v.set(get(i & 1 ? hi : lo, 0), get(i & 2 ? hi : lo, 1), get(i & 4 ? hi : lo, 2)).applyMatrix4(cam.matrixWorldInverse);
      x0 = Math.min(x0, this._v.x); x1 = Math.max(x1, this._v.x);
      y0 = Math.min(y0, this._v.y); y1 = Math.max(y1, this._v.y);
      z0 = Math.min(z0, this._v.z); z1 = Math.max(z1, this._v.z);
    }
    cam.left = x0 - 0.5; cam.right = x1 + 0.5; cam.bottom = y0 - 0.5; cam.top = y1 + 0.5;
    cam.near = -z1 - 4; cam.far = -z0 + 1;
    cam.updateProjectionMatrix();

    this.scene.updateMatrixWorld(true);
    const marked = [];
    this.scene.traverse((o) => {
      if (!o.isMesh || !o.material || o.userData.noShadow) return;
      if ((o.material.userData && o.material.userData.sketchKind === 'static') || o.userData.staticShadow) {
        marked.push(o, o.frustumCulled); o.layers.enable(LAYER_BAKE); o.frustumCulled = false;
        o.layers.enable(o.parent && o.parent.isLOD ? LAYER_SMALL : LAYER_TORCH);
      }
    });
    this._drawDepth(this.shadow, cam);
    for (let i = 0; i < marked.length; i += 2) { marked[i].layers.disable(LAYER_BAKE); marked[i].frustumCulled = marked[i + 1]; }

    this._shadowMatrix(cam, sketch.uShadowMat.value);
    const texel = Math.max(cam.right - cam.left, cam.top - cam.bottom) / SHADOW_SIZE;
    sketch.uShadowCfg.value.set(1, 1 / SHADOW_SIZE, clamp(texel * 1.8, 0.02, 0.12), TIERS[this.tier].taps);
  }

  _aimLight(cam, x, y, z, back) {
    const s = sketch.uSunDir.value;
    this._v.set(x + s.x * back, y + s.y * back, z + s.z * back);
    this._dir.set(x - s.x, y - s.y, z - s.z);
    cam.up.set(0, Math.abs(s.y) > 0.98 ? 0 : 1, Math.abs(s.y) > 0.98 ? 1 : 0);
    if (back === 0) this._dir.copy(this._v).sub(s);
    this._m.lookAt(this._v, this._dir, cam.up);
    cam.matrix.copy(this._m).setPosition(this._v);
    cam.matrixWorld.copy(cam.matrix);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  }

  _shadowMatrix(cam, out) {
    out.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    out.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  }

  _drawDepth(target, cam) {
    const gl = this.gl, sc = this.scene;
    const over = sc.overrideMaterial, bg = sc.background;
    sc.overrideMaterial = this.shadowMaterial;
    sc.background = null;
    gl.setRenderTarget(target);
    gl.state.buffers.depth.setMask(true);
    this.ctx.clearBufferfv(this.ctx.DEPTH, 0, FAR_DEPTH);
    gl.render(sc, cam);
    sc.overrideMaterial = over;
    sc.background = bg;
    gl.setRenderTarget(null);
  }

  /**
   * Sun strength, ambient, lamps and indoor volumes from MapData, baked into a small 3D texture
   * (lamp light + how much sky a place sees). One fetch per pixel whatever the number of lamps.
   */
  setEnvironment(map, world = null) {
    this._env = map;
    this._world = world && world.raycast ? world : null;
    const sun = map.sun || {};
    const dark = map.dark === true ? 1 : clamp01(num(map.dark, 0));
    // Overcast: the sun only hints at a direction, most of the light comes from the whole sky.
    sketch.uSunStrength.value = 0.40 * clamp(num(sun.strength, 1), 0, 2) * (1 - 0.72 * dark);
    sketch.uAmbient.value = clamp(num(map.ambient, 0.6), 0.05, 1.2) * 1.14;
    sketch.uDark.value = dark;
    this._adapt = 0; this._veil = 0; this._vol = null; this._glare.fill(0);
    this._pt.fill(0); this._dropFlashShadows(); this._spReady.fill(0); this._bounce.fill(0);
    if (map.group && world && world.raycast) this._tagSurfaces(map.group, world, map.lamps || [], dark);
    const old = sketch.uVol.value;
    this._dying(null);
    const lamps = map.lamps || [], indoor = map.indoor || [];
    if (!map.bounds || (!lamps.length && !indoor.length && !world)) {
      sketch.uVol.value = voidVolume; sketch.uVolInv.value.set(0, 0, 0);
      if (old && old !== voidVolume) old.dispose();
      return;
    }
    const lo = map.bounds.min, hi = map.bounds.max;
    // Half-metre cells on the small maps, a little coarser on the large ones to keep loading short.
    const size = clamp(Math.max(hi[0] - lo[0], hi[2] - lo[2]) / 56, 0.5, 0.8);
    const nx = clamp(Math.ceil((hi[0] - lo[0]) / size), 2, 128);
    const ny = clamp(Math.ceil((hi[1] - lo[1]) / size), 2, 48);
    const nz = clamp(Math.ceil((hi[2] - lo[2]) / size), 2, 128);
    const sx = (hi[0] - lo[0]) / nx, sy = (hi[1] - lo[1]) / ny, sz = (hi[2] - lo[2]) / nz;
    const n = nx * ny * nz;
    const rgb = new Float32Array(n * 3);
    const sky = new Float32Array(n).fill(1);
    const cell = (i, j, k) => (k * ny + j) * nx + i;
    const clear = world && world.losClear ? (ax, ay, az, bx, by, bz) => world.losClear(ax, ay, az, bx, by, bz) : () => true;

    const c = new THREE.Color();
    // Dying lamps go into a volume of their own: four strengths per cell and whose they are. Lamps that never reach
    // the same place share one of the four, so any number of them costs two fetches.
    const weak = this._pickDying(lamps);
    const part = weak.length ? new Float32Array(n * 4) : null, whose = weak.length ? new Uint8Array(n * 4) : null;
    for (let q = 0; q < lamps.length; q++) {
      const L = lamps[q], R = num(L.radius, 6), I = num(L.intensity, 1), W = weak.find((w) => w.lamp === q);
      if (Array.isArray(L.color)) c.setRGB(L.color[0], L.color[1], L.color[2]);
      else { c.set(L.color === undefined ? 0xfff0d0 : L.color); c.convertLinearToSRGB(); }
      const i0 = Math.max(0, Math.floor((L.x - R - lo[0]) / sx)), i1 = Math.min(nx - 1, Math.floor((L.x + R - lo[0]) / sx));
      const j0 = Math.max(0, Math.floor((L.y - R - lo[1]) / sy)), j1 = Math.min(ny - 1, Math.floor((L.y + R - lo[1]) / sy));
      const k0 = Math.max(0, Math.floor((L.z - R - lo[2]) / sz)), k1 = Math.min(nz - 1, Math.floor((L.z + R - lo[2]) / sz));
      if (W) { W.r = c.r; W.g = c.g; W.b = c.b; }
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = lo[0] + (i + 0.5) * sx, y = lo[1] + (j + 0.5) * sy, z = lo[2] + (k + 0.5) * sz;
        const d2 = (x - L.x) ** 2 + (y - L.y) ** 2 + (z - L.z) ** 2;
        if (d2 >= R * R) continue;
        const f = 1 - d2 / (R * R);
        const a = f * f * I * 0.8;
        if (a < 0.01) continue;
        // Stop short of the lamp so its own housing does not count as an obstacle.
        const d = Math.sqrt(d2), t = d > 0.4 ? (d - 0.3) / d : 0;
        if (d > 0.4 && !clear(x, y, z, x + (L.x - x) * t, y + (L.y - y) * t, z + (L.z - z) * t)) continue;
        if (W) { W.at.push(i, j, k); W.how.push(a); continue; }
        const o = cell(i, j, k) * 3;
        rgb[o] += c.r * a; rgb[o + 1] += c.g * a; rgb[o + 2] += c.b * a;
      }
    }

    // Who shares a slot is decided by what each lamp really lights, walls and floors included. Every lamp owns its cells
    // and two more all round, which is as far as the blur and the texture filter can carry its light.
    const taken = weak.length ? new Uint8Array(n * 4) : null;
    for (const W of weak) {
      const own = new Set();
      for (let q = 0; q < W.at.length; q += 3) for (let k = Math.max(0, W.at[q + 2] - 2); k <= Math.min(nz - 1, W.at[q + 2] + 2); k++)
        for (let j = Math.max(0, W.at[q + 1] - 2); j <= Math.min(ny - 1, W.at[q + 1] + 2); j++) for (let i = Math.max(0, W.at[q] - 2); i <= Math.min(nx - 1, W.at[q] + 2); i++) own.add(cell(i, j, k));
      let least = Infinity;
      for (let s = 0; s < 4; s++) { let clash = 0; for (const o of own) clash += taken[o * 4 + s]; if (clash < least) { least = clash; W.slot = s; } }
      W.clash = least;
      for (const o of own) if (!taken[o * 4 + W.slot]) { taken[o * 4 + W.slot] = 1; whose[o * 4 + W.slot] = W.row; }
      for (let q = 0; q < W.how.length; q++) {
        const o = cell(W.at[q * 3], W.at[q * 3 + 1], W.at[q * 3 + 2]) * 4 + W.slot;
        if (W.how[q] > part[o]) { part[o] = W.how[q]; whose[o] = W.row; }
      }
      W.at = W.how = null;
    }

    const inRoom = (x, y, z) => {
      for (let q = 0; q < indoor.length; q++) {
        const a = indoor[q].min, b = indoor[q].max;
        if (x >= a[0] && x <= b[0] && y >= a[1] && y <= b[1] && z >= a[2] && z <= b[2]) return true;
      }
      return false;
    };
    const top = hi[1] + 2, span = Math.max(4, hi[1] - lo[1] + 4);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = lo[0] + (i + 0.5) * sx, y = lo[1] + (j + 0.5) * sy, z = lo[2] + (k + 0.5) * sz;
      let v;
      if (world && world.losClear) {
        // Five rays towards the sky: straight up and four slanted ones that find windows and doorways.
        const s = Math.min(span, top - y);
        v = clear(x, y, z, x, top, z) ? 0.4 : 0;
        v += clear(x, y, z, x + s, y + s * 0.7, z) ? 0.15 : 0;
        v += clear(x, y, z, x - s, y + s * 0.7, z) ? 0.15 : 0;
        v += clear(x, y, z, x, y + s * 0.7, z + s) ? 0.15 : 0;
        v += clear(x, y, z, x, y + s * 0.7, z - s) ? 0.15 : 0;
      } else v = inRoom(x, y, z) ? 0.25 : 1;
      sky[cell(i, j, k)] = v;
    }

    const data = new Uint8Array(n * 4);
    const blur = (src, stride, off, i, j, k) => {
      let s = 0, w = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) {
        const x = i + a, y = j + b, z = k + e;
        if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
        const g = (2 - Math.abs(a)) * (2 - Math.abs(b)) * (2 - Math.abs(e));
        s += src[cell(x, y, z) * stride + off] * g; w += g;
      }
      return s / w;
    };
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const o = cell(i, j, k) * 4;
      for (let e = 0; e < 3; e++) data[o + e] = 255 * clamp01(blur(rgb, 3, e, i, j, k) * 0.5);
      data[o + 3] = 255 * clamp01(blur(sky, 1, 0, i, j, k));
    }
    const volume = (d, filter) => {
      const t = new THREE.Data3DTexture(d, nx, ny, nz);
      t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
      t.minFilter = t.magFilter = filter;
      t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
      return t;
    };
    const t = volume(data, THREE.LinearFilter);
    if (weak.length) {
      const reach = new Uint8Array(n * 4);
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const o = cell(i, j, k) * 4;
        for (let e = 0; e < 4; e++) reach[o + e] = 255 * clamp01(blur(part, 4, e, i, j, k) * 0.5);
      }
      this._dying(weak, volume(reach, THREE.LinearFilter), volume(whose, THREE.NearestFilter), reach, whose);
    }
    this._vol = { data, nx, ny, nz };
    sketch.uVol.value = t;
    sketch.uVolMin.value.set(lo[0], lo[1], lo[2]);
    sketch.uVolInv.value.set(1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1]), 1 / (hi[2] - lo[2]));
    if (old && old !== voidVolume) old.dispose();
  }

  /** Dying lamps of a map, each with a row in uFlick. slot: which of the four strengths of a cell it uses. */
  _pickDying(lamps) {
    const out = [];
    for (let q = 0; q < lamps.length && out.length < MAX_FLICKER; q++)
      if (lamps[q].flicker > 0) out.push({ lamp: q, flicker: lamps[q].flicker, slot: 0, row: out.length, r: 1, g: 1, b: 1, at: [], how: [], clash: 0 });
    return out;
  }

  /** Puts the volumes of the dying lamps in place, or takes them away. */
  _dying(list, reach = voidVolume, whose = voidVolume, data = null, ids = null) {
    for (const k of ['uFlickVol', 'uFlickId']) { const t = sketch[k].value; if (t !== voidVolume) t.dispose(); }
    sketch.uFlickVol.value = reach; sketch.uFlickId.value = whose; sketch.uFlickOn.value = list ? 1 : 0;
    this._weak = list; this._weakData = data; this._weakIds = ids;
  }

  /** How bright every dying lamp is at this moment of the match. */
  _flicker(time) {
    const list = this._weak, T = sketch.uFlick.value, calm = clamp01((1 - this._soft) / 0.45);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const w = list[i], k = lampLevel(w.lamp, w.flicker, time, calm), o = i * 4;
      T[o] = w.r * k; T[o + 1] = w.g * k; T[o + 2] = w.b * k; T[o + 3] = k;
    }
  }

  /**
   * Writes into the spare fourth byte of the vertex colours what each drawn patch is made of: the solid right behind
   * it knows. Code = layer of grainTexture * 2 + 1 if the longer side of the patch stands upright in its plane.
   */
  _tagSurfaces(group, world, lamps, dark) {
    const weak = this._pickDying(lamps), glass = [];
    lamps.forEach((L, i) => { const w = weak.find((q) => q.lamp === i); if (w || dark > 0.3) glass.push({ x: L.x, y: L.y, z: L.z, row: w ? w.row : MAX_FLICKER }); });
    const hit = this._hit, code = {};
    SURFACES.forEach((n, i) => { code[n] = i; });
    const WOOD = code.wood, METAL = code.metal, PLASTER = code.plaster, BRICK = code.brick, CLOTH = code.carpet, DIRT = code.dirt, CONCRETE = code.concrete;
    group.traverse((o) => {
      const g = o.isMesh && o.geometry, col = g && g.attributes.color, ix = g && g.index;
      if (!col || col.itemSize !== 4 || !(col.array instanceof Uint8Array) || !ix || !o.material.userData || o.material.userData.sketchKind !== 'static') return;
      const c = col.array, p = g.attributes.position.array, nor = g.attributes.normal.array, id = ix.array, dx = o.matrixWorld.elements;
      const far = o.userData.noShadow === true;
      o.updateWorldMatrix(true, false);
      for (let i = 0; i < id.length;) {
        // One patch is a fan: triangles that share their first corner. Its corners belong to nobody else.
        const a = id[i];
        let lo = a, hi = a, j = i;
        while (j < id.length && id[j] === a) { lo = Math.min(lo, id[j + 1], id[j + 2]); hi = Math.max(hi, id[j + 1], id[j + 2]); j += 3; }
        i = j > i ? j : i + 3;
        const nx = nor[a * 4] / 127, ny = nor[a * 4 + 1] / 127, nz = nor[a * 4 + 2] / 127;
        const flat = Math.abs(ny) > Math.abs(nx) && Math.abs(ny) > Math.abs(nz), sideX = !flat && Math.abs(nx) > Math.abs(nz);
        let x = 0, y = 0, z = 0, u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (let k = lo; k <= hi; k++) {
          const X = p[k * 3], Y = p[k * 3 + 1], Z = p[k * 3 + 2], u = sideX ? Z : X, v = flat ? Z : Y;
          x += X; y += Y; z += Z;
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
        const n = hi - lo + 1, r = c[a * 4], gr = c[a * 4 + 1], b = c[a * 4 + 2], sat = Math.max(r, gr, b) - Math.min(r, gr, b);
        const w = u1 - u0, h = v1 - v0, small = w * h < 0.004;
        x = x / n + dx[12]; y = y / n + dx[13]; z = z / n + dx[14];
        let m = -1;
        if (!far && !small && (world.raycast(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, -nx, -ny, -nz, 0.16, hit) || world.raycast(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, -nx, -ny, -nz, 0.10, hit, 'walk'))) m = hit.mat === 'glass' ? -2 : code[hit.mat] ?? -1;
        const woody = r - b > 38 && r > gr + 12 && gr > b + 8, reddish = r - gr > 45 && gr - b < 45;
        // Paint, paper and plaster cover what lies behind them, and a colour gives away what no collider knows.
        if (m === BRICK && !reddish) m = PLASTER;
        else if (m === WOOD && !woody && sat < 26 && r < 150) m = METAL;
        else if (m === WOOD && !woody && w * h > 2.6) m = PLASTER;     // no panel is that big: a painted wall
        else if (m === METAL && woody) m = WOOD;
        else if (m === CONCRETE && !flat && sat > 34) m = PLASTER;
        else if (m === -1) m = woody ? WOOD : reddish && !small ? BRICK : gr > r + 12 && gr > b + 12 ? DIRT : sat < 26 && r < 150 ? METAL : -1;
        if (m === BRICK && w < 0.4 && h < 0.2) m = CONCRETE;           // a brick that is already drawn as one
        if (m === CLOTH && !flat) m = CLOTH;
        const q = m === -2 ? 240 : m < 0 ? 255 : m * 2 + (h > w ? 1 : 0);
        let up = m === WOOD || m === METAL ? q : q >= 240 ? q : m * 2;  // only grain has a direction
        // The glass of a lamp: bright paint right next to one of the lights of the map.
        if (r > 245 && gr > 235 && b > 150 && b < 215) for (let e = 0; e < glass.length; e++) {
          const L = glass[e], hx = x - L.x, hy = y - L.y, hz = z - L.z;
          if (hx * hx + hy * hy + hz * hz < 0.5) { up = GLOW + L.row; break; }
        }
        for (let k = lo; k <= hi; k++) c[k * 4 + 3] = up;
      }
      col.needsUpdate = true;
    });
  }

  // ---------------------------------------------------------------- moving lights

  addLight(x, y, z, r, g, b, radius = 6, life = 0.06) {
    const p = this._pt, dark = sketch.uDark.value;
    let best = 0, least = Infinity;
    for (let i = 0; i < POOL; i++) {
      const o = i * LS, left = p[o + 7] > 0 ? 1 - p[o + 8] / p[o + 7] : -1;
      if (left < least) { least = left; best = i; }
    }
    this._freeRow(best);
    const c = this.camera.position, d = Math.sqrt((x - c.x) * (x - c.x) + (y - c.y) * (y - c.y) + (z - c.z) * (z - c.z));
    const near = d < 1.3 && radius < 10;
    // The own muzzle lights everything in view at once: held back, so that full auto strobes the room and not the eyes.
    const o = best * LS, k = this._soft * (near ? 1 - 0.38 * dark : 1), R = Math.max(0.1, radius * (1 + 0.5 * dark));
    p[o] = x; p[o + 1] = y; p[o + 2] = z; p[o + 3] = r * k; p[o + 4] = g * k; p[o + 5] = b * k;
    p[o + 6] = R; p[o + 7] = Math.max(0.001, life); p[o + 8] = 0;
    // A flash next to the eye hides its own shadows; everybody else's are what makes the dark come alive.
    const power = Math.max(r, g, b) * R / (1 + 0.12 * d);
    p[o + 10] = power;
    p[o + 9] = !near && d < 40 && power > 0.4 && (dark > 0.05 || this.tier === 2) ? -2 : -1;
    // Nobody keeps his night eyes behind a muzzle flash.
    this._adapt *= 1 - 0.30 * clamp01(power / 12) * (d < 12 ? 1 : 0.3);
  }

  _freeRow(i) {
    const o = i * LS + 9, k = this._pt[o];
    if (k >= 0) this._rows[k] = -1;
    this._pt[o] = -1;
  }

  setFlashlight(on, pos, dir) { this.setSpot(0, on, pos, dir, 28, 0.885, 1.0); }

  setSpot(i, on, pos, dir, range = 26, cosOuter = 0.885, intensity = 1) {
    if (i < 0 || i >= MAX_SPOTS) return;
    const s = this._sp, o = i * 9, was = s[o];
    s[o] = on && pos && dir ? 1 : 0;
    if (!s[o]) { this._spReady[i] = 0; return; }
    const l = Math.hypot(dir.x, dir.y, dir.z) || 1;
    // A slot may be handed from one player to another: a map drawn for somebody else is worthless.
    if (!was || Math.abs(s[o + 1] - pos.x) + Math.abs(s[o + 2] - pos.y) + Math.abs(s[o + 3] - pos.z) > 1.2) this._spReady[i] = 0;
    s[o + 1] = pos.x; s[o + 2] = pos.y; s[o + 3] = pos.z; s[o + 4] = range;
    s[o + 5] = dir.x / l; s[o + 6] = dir.y / l; s[o + 7] = dir.z / l; s[o + 8] = clamp(cosOuter, 0.6, 0.995);
    this._spI[i] = intensity;
  }

  _uploadLights(dt) {
    const p = this._pt, pp = sketch.uPointPos.value, pc = sketch.uPointCol.value;
    let n = 0;
    for (let i = 0; i < POOL; i++) {
      const o = i * LS;
      if (p[o + 7] <= 0) continue;
      const k = 1 - p[o + 8] / p[o + 7];
      p[o + 8] += dt;                              // a light always survives the frame it was added in
      if (k <= 0) { p[o + 7] = 0; this._freeRow(i); continue; }
      const q = n * 4, a = k * k * (0.35 + 0.65 * k);
      pp[q] = p[o]; pp[q + 1] = p[o + 1]; pp[q + 2] = p[o + 2]; pp[q + 3] = p[o + 6];
      pc[q] = p[o + 3] * a; pc[q + 1] = p[o + 4] * a; pc[q + 2] = p[o + 5] * a; pc[q + 3] = Math.max(-1, p[o + 9]);
      n++;
    }
    const s = this._sp, sp = sketch.uSpotPos.value, sd = sketch.uSpotDir.value, sc = sketch.uSpotCol.value;
    let last = 0;
    for (let i = 0; i < MAX_SPOTS; i++) {
      // Slots keep their place, because slot 0 is treated differently; an empty one reaches nowhere.
      const o = i * 9, q = i * 4, a = s[o] ? 1.12 * this._spI[i] : 0;
      sp[q] = s[o + 1]; sp[q + 1] = s[o + 2]; sp[q + 2] = s[o + 3]; sp[q + 3] = s[o] ? s[o + 4] : 0.001;
      sd[q] = s[o + 5]; sd[q + 1] = s[o + 6]; sd[q + 2] = s[o + 7]; sd[q + 3] = s[o + 8];
      sc[q] = SPOT_COLOR[0] * a; sc[q + 1] = SPOT_COLOR[1] * a; sc[q + 2] = SPOT_COLOR[2] * a; sc[q + 3] = this._spReady[i];
      if (s[o]) last = i + 1;
    }
    sketch.uSpotCount.value = last;
    n = this._bounceLight(dt, n);
    sketch.uPointCount.value = n;
    this._flashes = n;
  }

  /** Light thrown back by whatever the own torch hits: one soft lamp in front of that spot. */
  _bounceLight(dt, n) {
    const b = this._bounce, s = this._sp;
    let want = 0, R = 4;
    if (s[0] && this._world) {
      const h = this._hit, hit = this._world.raycast(s[1], s[2], s[3], s[5], s[6], s[7], s[4], h);
      if (hit) {
        const x = h.x + h.nx * 0.45, y = h.y + h.ny * 0.45, z = h.z + h.nz * 0.45;
        const far = Math.abs(x - b[0]) + Math.abs(y - b[1]) + Math.abs(z - b[2]);
        const k = far > 3 ? 1 : 1 - Math.exp(-16 * dt);
        if (far > 3) b[4] *= 0.4;                 // the spot jumped to another wall: its glow has to grow again
        b[0] += (x - b[0]) * k; b[1] += (y - b[1]) * k; b[2] += (z - b[2]) * k;
        want = 0.40 * this._spI[0] / (1 + 0.022 * h.t * h.t) * (0.3 + 0.7 * sketch.uDark.value);
        R = 3.2 + 0.55 * Math.min(h.t, 12);
      }
    }
    b[4] = damp(b[4], want, 14, dt);
    b[3] = damp(b[3] || R, R, 10, dt);
    if (b[4] < 0.004) return n;
    const q = n * 4, pp = sketch.uPointPos.value, pc = sketch.uPointCol.value;
    pp[q] = b[0]; pp[q + 1] = b[1]; pp[q + 2] = b[2]; pp[q + 3] = b[3];
    pc[q] = SPOT_COLOR[0] * b[4]; pc[q + 1] = SPOT_COLOR[1] * b[4]; pc[q + 2] = SPOT_COLOR[2] * b[4]; pc[q + 3] = -1;
    return n + 1;
  }

  /** Draws the depth maps that torches and new flashes need in this frame. Needs an up-to-date camera. */
  _lightShadows() {
    const s = this._sp, ready = this._spReady, p = this._pt;
    let any = false;
    const auto = this.scene.matrixWorldAutoUpdate;
    this.scene.matrixWorldAutoUpdate = false;
    // The own torch every frame ('low': every other), of the rest one per frame.
    if (s[0] && (!ready[0] || this.tier > 0 || (this._frame & 1) === 0)) { this._spotShadow(0); any = true; }
    if (sketch.uSpotCount.value > 1 && (this.tier > 0 || this._frame & 1)) {
      for (let k = 1; k < MAX_SPOTS; k++) {
        this._spTurn = this._spTurn % (MAX_SPOTS - 1) + 1;
        if (s[this._spTurn * 9]) { this._spotShadow(this._spTurn); any = true; break; }
      }
    }
    for (let i = 1; i < MAX_SPOTS; i++) if (s[i * 9] && !ready[i]) { this._spotShadow(i); any = true; }
    const sc = sketch.uSpotCol.value;
    for (let i = 0; i < MAX_SPOTS; i++) sc[i * 4 + 3] = ready[i];

    // At most one flash per frame gets its six views; it keeps them for the few frames it lives.
    let pick = -1, most = 0;
    for (let i = 0; i < POOL; i++) {
      const o = i * LS;
      if (p[o + 9] !== -2) continue;
      p[o + 9] = -1;
      if (p[o + 7] > 0 && p[o + 10] > most) { most = p[o + 10]; pick = i; }
    }
    if (pick >= 0) {
      let row = -1, least = most;
      for (let k = 0; k < TIERS[this.tier].flashes; k++) {
        const w = this._rows[k];
        if (w < 0) { row = k; break; }
        const v = p[w * LS + 10] * (1 - p[w * LS + 8] / p[w * LS + 7]);
        if (v < least) { least = v; row = k; }
      }
      if (row >= 0) {
        if (this._rows[row] >= 0) this._freeRow(this._rows[row]);
        this._rows[row] = pick; p[pick * LS + 9] = row;
        this._flashShadow(row, pick * LS); any = true;
      }
    }
    if (any) {
      // Rows may have changed hands since the upload.
      const pc = sketch.uPointCol.value;
      let n = 0;
      for (let i = 0; i < POOL; i++) if (p[i * LS + 7] > 0) pc[n++ * 4 + 3] = p[i * LS + 9];
      this.gl.setRenderTarget(null);
    }
    this.scene.matrixWorldAutoUpdate = auto;
  }

  _tile(cam, x, y, size, empty) {
    const gl = this.gl, sc = this.scene, rt = this.torch;
    rt.viewport.set(x, y, size, size); rt.scissor.set(x, y, size, size);
    gl.setRenderTarget(rt);
    gl.state.buffers.depth.setMask(true);
    this.ctx.clearBufferfv(this.ctx.DEPTH, 0, FAR_DEPTH);
    if (empty) return;
    const over = sc.overrideMaterial;
    sc.overrideMaterial = this.shadowMaterial;
    gl.render(sc, cam);
    sc.overrideMaterial = over;
  }

  _spotShadow(i) {
    const s = this._sp, o = i * 9, cam = this.spotCam, U = this._unit;
    const fov = 2 * Math.acos(Math.max(0.5736, 1 - 2.3 * (1 - s[o + 8]))) * 180 / Math.PI;    // the spill too, at most 110 degrees
    // Beyond some distance the beam is too weak for its shadows to show; what is not in the map is taken as lit.
    const far = Math.min(s[o + 4] + 1, this.tier === 0 ? 15 : i ? 18 : 24);
    if (cam.fov !== fov || cam.far !== far) { cam.fov = fov; cam.far = far; cam.updateProjectionMatrix(); }
    this._v.set(s[o + 1], s[o + 2], s[o + 3]);
    this._dir.set(s[o + 1] + s[o + 5], s[o + 2] + s[o + 6], s[o + 3] + s[o + 7]);
    const steep = Math.abs(s[o + 6]) > 0.97;
    cam.up.set(0, steep ? 0 : 1, steep ? 1 : 0);
    cam.matrixWorld.lookAt(this._v, this._dir, cam.up).setPosition(this._v);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const x = i ? i + 1 : 0, size = i ? 1 : 2;
    cam.matrixWorldAutoUpdate = false;
    this._tile(cam, x * U, 0, size * U, false);
    const w = size / 6, h = size / 4;
    this._pm.set(w / 2, 0, 0, x / 6 + w / 2, 0, h / 2, 0, h / 2, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this._pm.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse).toArray(sketch.uSpotMat.value, i * 16);
    this._spReady[i] = 1;
  }

  _flashShadow(row, o) {
    const p = this._pt, cam = this.faceCam, U = this._unit, R = p[o + 6], x = p[o], y = p[o + 1], z = p[o + 2];
    cam.near = 0.05; cam.far = R; cam.updateProjectionMatrix();
    cam.matrixWorldAutoUpdate = false;
    sketch.uPointZ.value[row * 2] = 0.05; sketch.uPointZ.value[row * 2 + 1] = R;
    this._pm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm);
    const e = cam.matrixWorld.elements;
    for (let f = 0; f < 6; f++) {
      const F = FACES[f], rx = F[0], ry = F[1], rz = F[2], ux = F[3], uy = F[4], uz = F[5];
      const bx = ry * uz - rz * uy, by = rz * ux - rx * uz, bz = rx * uy - ry * ux;            // backwards = right x up
      e[0] = rx; e[1] = ry; e[2] = rz; e[3] = 0; e[4] = ux; e[5] = uy; e[6] = uz; e[7] = 0;
      e[8] = bx; e[9] = by; e[10] = bz; e[11] = 0; e[12] = x; e[13] = y; e[14] = z; e[15] = 1;
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      // A side nobody can see from here stays empty.
      let seen = true;
      for (let q = 0; q < 6 && seen; q++) {
        const P = this._frustum.planes[q], N = P.normal, at = N.x * x + N.y * y + N.z * z + P.constant;
        const b = -(N.x * bx + N.y * by + N.z * bz) * R, r = Math.abs(N.x * rx + N.y * ry + N.z * rz) * R, u = Math.abs(N.x * ux + N.y * uy + N.z * uz) * R;
        if (at < 0 && at + b + r + u < 0) seen = false;
      }
      this._tile(cam, f * U, (2 + row) * U, U, !seen);
    }
  }

  /** How far the eye is used to the dark, and the glare of torches pointed at it. */
  _eye(dt, cx, cy, cz) {
    const dark = sketch.uDark.value, s = this._sp, m = this.glares, V = this._vol;
    let veil = 0, worst = 0, count = 0;
    const g = m.geometry, P = g.attributes.iPos.array, C = g.attributes.iColor.array, D = g.attributes.iData.array, A = g.attributes.iDir.array;
    for (let i = 1; i < MAX_SPOTS; i++) {
      const o = i * 9;
      let want = 0, d = 1;
      if (s[o]) {
        const x = cx - s[o + 1], y = cy - s[o + 2], z = cz - s[o + 3];
        d = Math.sqrt(x * x + y * y + z * z) || 1;
        const across = (1 - (x * s[o + 5] + y * s[o + 6] + z * s[o + 7]) / d) / (1 - s[o + 8]);
        want = 0.85 * clamp01(1.25 - across) + 0.20 * clamp01(1 - across / 7);
        want *= clamp01(1.2 - d / 60);
        if (want > 0.01 && this._world && !this._world.losClear(s[o + 1] + s[o + 5] * 0.1, s[o + 2] + s[o + 6] * 0.1, s[o + 3] + s[o + 7] * 0.1, cx, cy, cz)) want = 0;
      }
      const k = this._glare[i] = damp(this._glare[i], want, 24, dt);
      if (k < 0.01 || !s[o]) continue;
      const q = count++ * 4;
      P[q] = s[o + 1]; P[q + 1] = s[o + 2]; P[q + 2] = s[o + 3]; P[q + 3] = (0.10 + 0.55 * k) * Math.min(d, 26) * 0.55 + 0.12;
      A[q] = 0; A[q + 1] = 0; A[q + 2] = 1; A[q + 3] = 0;
      C[q] = 1; C[q + 1] = 0.985; C[q + 2] = 0.93; C[q + 3] = Math.min(1, 0.25 + k);
      D[q] = k; D[q + 1] = i * 0.31; D[q + 2] = 0; D[q + 3] = 0;
      const v = Math.max(0, k - 0.35) / (1 + 0.08 * d);
      if (v > worst) {
        worst = v;
        const a = this._v.set(s[o + 1], s[o + 2], s[o + 3]).applyMatrix4(this.camera.matrixWorldInverse);
        if (a.z < -0.05) { a.applyMatrix4(this.camera.projectionMatrix); this.u.uBlind.value.set(a.x * 0.5 + 0.5, a.y * 0.5 + 0.5); }
      }
      veil += v;
    }
    m.visible = count > 0;
    if (count) { g.instanceCount = count; for (let k = 0; k < 4; k++) g.attributes[INK_ATTR[k]].needsUpdate = true; }
    this._veil = Math.min(0.62, veil * (0.35 + 0.75 * dark));
    this.motes.visible = sketch.uSpotCount.value > 0 && dark > 0.02;

    // What the place is like without the torch, plus the torch itself.
    let lum = s[0] ? 0.55 : 0;
    if (V) {
      const lo = sketch.uVolMin.value, inv = sketch.uVolInv.value;
      const i = Math.floor(clamp01((cx - lo.x) * inv.x) * (V.nx - 1) + 0.5), j = Math.floor(clamp01((cy - lo.y) * inv.y) * (V.ny - 1) + 0.5), k = Math.floor(clamp01((cz - lo.z) * inv.z) * (V.nz - 1) + 0.5);
      const o = ((k * V.ny + j) * V.nx + i) * 4, sky = V.data[o + 3] / 255;
      lum += V.data[o + 1] / 127 + 0.42 * sky * sky * sketch.uAmbient.value;
      if (this._weak) for (let q = 0; q < 4; q++) lum += (this._weakData[o + q] / 127) * sketch.uFlick.value[this._weakIds[o + q] * 4 + 1];
    }
    const used = 1 - clamp01((lum + this._veil * 2 - 0.06) / 0.34);
    // Losing it takes a blink, getting it back takes the better part of ten seconds.
    this._adapt = damp(this._adapt, used, used > this._adapt ? 0.30 : 2.6, dt);
    sketch.uFloor.value = 0.006 + 0.030 * this._adapt;
    this.u.uNight.value.set(dark, this._adapt, this._veil, 0);
  }

  // ---------------------------------------------------------------- frame

  render(dt, fx = NO_FX) {
    if (this.lost || this.ctx.isContextLost()) return;
    if (this._dirty) this.resize();
    const gl = this.gl, c = this.ctx, u = this.u, cam = this.camera;
    dt = clamp(num(dt, 1 / 60), 0, 0.1);
    const now = performance.now();
    this._clock(now);
    gl.info.reset();
    this._frame++;
    this._poll();
    this._govern(now);
    const query = this._begin();

    // Camera.
    const aspect = this._w / this._h;
    if (cam.fov !== this._fov || cam.aspect !== aspect || this._aspect !== aspect) {
      cam.aspect = this._aspect = aspect; this._fov = cam.fov;
      cam.updateProjectionMatrix();
      const v = this.viewCamera;
      v.fov = cam.fov; v.aspect = aspect; v.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const th = Math.tan((cam.fov * Math.PI) / 360) / (cam.zoom || 1);
    const time = num(fx.time, now / 1000);
    const beat = (time * 8) % 4096;
    sketch.uTime.value = time;
    sketch.uBoil.value = Math.floor(beat) % 61;
    sketch.uCamPos.value.set(e[12], e[13], e[14]);
    sketch.uCamRight.value.set(e[0], e[1], e[2]);
    sketch.uCamUp.value.set(e[4], e[5], e[6]);
    sketch.uViewToWorld.value.copy(cam.matrixWorld);
    sketch.uPixel.value = (2 * th) / this._ih;
    const T = TIERS[this.tier];
    sketch.uMinPx.value = Math.max(1.2, T.minPx * (this._ih / this._h) * (this._h / 1080));
    sketch.uHatchK.value = (this._ih / 1080) * T.hatch;
    this._flicker(num(fx.lamps, time));
    this._uploadLights(dt);
    this._eye(dt, e[12], e[13], e[14]);
    this._lightShadows();

    // Shadows of moving things.
    const dynOn = T.dyn && sketch.uSunStrength.value > 0.02 && sketch.uShadowCfg.value.x > 0;
    if (dynOn) this._dynamicShadow(e[12], e[13], e[14]);
    sketch.uDynCfg.value.x = dynOn ? 1 : 0;

    // A flash burns the last picture into the eye.
    const flash = clamp01(num(fx.flash, 0));
    if (flash > this._flash + 0.15 && this._frame > 1) this._quad(this.copy, this.after);
    this._flash = flash;

    // World, then the view model in its own slice of the depth range: it can never sink into a wall, and the
    // final pass still has the depth of both.
    gl.setRenderTarget(this.rt);
    gl.state.buffers.color.setMask(true);
    gl.state.buffers.depth.setMask(true);
    c.clearBufferfv(c.COLOR, 0, ONE);
    c.clearBufferfv(c.COLOR, 1, VOID_NORMAL);
    c.clearBufferfv(c.DEPTH, 0, FAR_DEPTH);
    c.depthRange(SPLIT, 1);
    gl.render(this.scene, cam);
    if (this.viewRoot.visible && this.viewRoot.children.length) {
      c.depthRange(0, SPLIT - 0.0005);
      gl.render(this.viewScene, this.viewCamera);
    }
    c.depthRange(0, 1);

    // Page.
    const near = cam.near, far = cam.far;
    u.uInvZ.value.set(1 / near + ((far - near) / (far * near)) * (SPLIT / (1 - SPLIT)), (far - near) / (far * near) / (1 - SPLIT));
    const scope = clamp01(num(fx.scope, 0)), aim = clamp01(num(fx.aim, 0));
    const lens = clamp01(num(fx.lens, num(this.settings.lens, 0.7))) * (1 - 0.85 * scope);
    this._k1 = 0.24 * lens; this._k2 = 0.05 * lens;
    u.uLens.value.set(this._k1, this._k2, 1 / (1 + this._k1 + this._k2), clamp01(num(fx.grain, 0.6) * 1.4) * (1 - scope));
    u.uBeat.value = beat;
    u.uRayX.value.set(e[0], e[1], e[2]).multiplyScalar(th * aspect);
    u.uRayY.value.set(e[4], e[5], e[6]).multiplyScalar(th);
    u.uRayZ.value.set(-e[8], -e[9], -e[10]);
    this._scrollWobble(e, th);
    const yv = num(fx.camYawVel, 0), pv = num(fx.camPitchVel, 0), spin = Math.sqrt(yv * yv + pv * pv);
    const expo = clamp(num(fx.exposure, 1), 0.05, 2);
    u.uTone.value.set(Math.pow(expo, -0.75), Math.pow(expo, 0.55));
    u.uFx1.value.set(expo, flash, clamp01(num(fx.hurt, 0)), clamp01(num(fx.dead, 0)));
    u.uFx2.value.set(clamp01(num(fx.suppress, 0)), aim, scope, clamp01(num(fx.grain, 0.6)) * (1 - 0.4 * scope));
    const tick = Math.floor(time * 30);
    if (tick !== this._grainT) {
      this._grainT = tick;
      u.uGrain.value.x = Math.random(); u.uGrain.value.y = Math.random();
    }
    // Fast turns calm the redraw: jittering lines on top of motion would be noise, not character.
    u.uGrain.value.z = clamp01((spin - 2.6) / 5) * clamp01(num(fx.grain, 0.6));
    u.uGrain.value.w = 1 - 0.7 * clamp01((spin - 0.6) / 3);
    u.uAo.value.y = this._ih / (2 * th);
    // Light in the air matters where there is little of it anywhere else.
    const air = sketch.uDark.value > 0.02 ? sketch.uSpotCount.value > 0 || this._flashes > 0 : sketch.uSpotCount.value > 0;
    u.uNight.value.w = air ? 1 : 0;
    if (air) this._quad(this.air[this.tier], this.beam);
    this._quad(this.trace[this.tier], this.edge);
    this._quad(this.post[this.tier], null);

    this._end(query);
    this.stats.calls = gl.info.render.calls;
    this.stats.tris = gl.info.render.triangles;
  }

  _quad(material, target) {
    this.quad.material = material;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quadScene, this.quadCam);
  }

  /** The hand wobble lives in page space; it is carried along with the picture when the camera turns. */
  _scrollWobble(e, th) {
    const yaw = Math.atan2(e[8], e[10]), pitch = Math.asin(clamp(-e[9], -1, 1));
    if (this._hasYaw) {
      let dy = yaw - this._yaw;
      if (dy > Math.PI) dy -= 2 * Math.PI; else if (dy < -Math.PI) dy += 2 * Math.PI;
      const f = 540 / th / 760;                    // page pixels per radian, in noise units
      this._sx = (this._sx - dy * f * Math.cos(pitch)) % 64;
      this._sy = (this._sy + (pitch - this._pitch) * f) % 64;
    }
    this._yaw = yaw; this._pitch = pitch; this._hasYaw = true;
    this.u.uScroll.value.set(this._sx, this._sy);
  }

  _dynamicShadow(x, y, z) {
    const cam = this.dynCam, s = sketch.uSunDir.value;
    this._aimLight(cam, 0, 0, 0, 0);
    // Snap the window to whole texels, or the shadow edges crawl when the player walks.
    const t = DYN_SPAN / DYN_SIZE;
    this._v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    const lx = Math.round(this._v.x / t) * t, ly = Math.round(this._v.y / t) * t, lz = Math.round(this._v.z) + 35;
    this._v.set(lx, ly, lz).applyMatrix4(cam.matrixWorld);
    cam.matrix.setPosition(this._v);
    cam.matrixWorld.copy(cam.matrix);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    this._drawDepth(this.dyn, cam);
    this._shadowMatrix(cam, sketch.uDynMat.value);
    sketch.uDynCfg.value.y = 0.03 + 0.03 * (1 - s.y);
  }

  /** World point -> CSS pixels as the player sees it (after the lens). */
  project(x, y, z, out) {
    const v = this._v.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    out.visible = v.z < -0.05;
    if (!out.visible) { out.x = out.y = 0; return out; }
    v.applyMatrix4(this.camera.projectionMatrix);
    const a = this._w / this._h, m = a * a + 1;
    const target = Math.sqrt((v.x * a * v.x * a + v.y * v.y) / m);
    // Invert s(r) = r (1 + k1 r^2 + k2 r^4) / (1 + k1 + k2).
    const g = 1 + this._k1 + this._k2;
    let r = target;
    for (let i = 0; i < 5; i++) {
      const r2 = r * r;
      r -= (r * (1 + this._k1 * r2 + this._k2 * r2 * r2) / g - target) / ((1 + 3 * this._k1 * r2 + 5 * this._k2 * r2 * r2) / g);
    }
    const s = target > 1e-6 ? r / target : g;
    out.x = (v.x * s * 0.5 + 0.5) * this._cssW;
    out.y = (0.5 - v.y * s * 0.5) * this._cssH;
    out.visible = Math.abs(v.x * s) <= 1 && Math.abs(v.y * s) <= 1;
    return out;
  }

  // ---------------------------------------------------------------- timing and dynamic resolution

  _clock(now) {
    const g = this._gov;
    const ms = this._lastNow ? now - this._lastNow : 0;
    this._lastNow = now;
    if (ms <= 0 || ms > 250) return;               // first frame or a hidden tab
    const s = this.stats;
    s.frameMs = s.frameMs ? damp(s.frameMs, ms, 4, ms / 1000) : ms;
    s.fps = 1000 / s.frameMs;
    g.iv[g.ivn % 90] = ms; g.ivn++;
  }

  _begin() {
    if (!this.timer || this._frame & 3 || this._pending.length > 3 || this._open) return null;
    const q = this._queries.pop() || this.ctx.createQuery();
    if (!q) return null;
    this.ctx.beginQuery(this.timer.TIME_ELAPSED_EXT, q);
    this._open = q;
    return q;
  }

  _end(q) {
    if (!q) return;
    this.ctx.endQuery(this.timer.TIME_ELAPSED_EXT);
    this._open = null;
    this._pending.push(q);
  }

  _poll() {
    const p = this._pending, c = this.ctx;
    if (!p.length || !c.getQueryParameter(p[0], c.QUERY_RESULT_AVAILABLE)) return;
    const q = p.shift(), g = this._gov;
    const bad = c.getParameter(this.timer.GPU_DISJOINT_EXT);
    const ms = c.getQueryParameter(q, c.QUERY_RESULT) / 1e6;
    this._queries.push(q);
    if (bad || !(ms > 0) || ms > 200) return;
    this.stats.gpuMs = this.stats.gpuMs ? this.stats.gpuMs + (ms - this.stats.gpuMs) * 0.15 : ms;
    if (g.skip > 0) { g.skip--; return; }
    g.ema = g.n ? g.ema + (ms - g.ema) * 0.15 : ms;
    g.n++;
  }

  _resetGovernor() {
    const g = this._gov;
    g.ema = 0; g.n = 0; g.skip = 3; g.okFor = 0; g.over = 0; g.t = this._lastNow; g.ivn = 0; g.probing = false;
  }

  _step(s) {
    const g = this._gov;
    // Below about 560 lines the outlines fall apart, so small canvases keep a higher share.
    s = clamp(Math.round(s * 20) / 20, clamp(Math.ceil(560 / this._h * 20) / 20, 0.5, 1), this._top);
    if (s === this.scale) return false;
    const k = s / this.scale;
    this._applyScale(s);
    g.ema *= k * k; g.skip = 3; g.ivn = 0;         // predicted cost until fresh samples arrive
    return true;
  }

  /** Holds the frame rate by moving the internal resolution; quick to drop, slow to climb. */
  _govern(now) {
    const g = this._gov;
    if (this.fixedScale > 0) { if (this.scale !== this.fixedScale) this._applyScale(this.fixedScale); return; }
    if (now - g.t < 250) return;
    const span = Math.min(1000, now - g.t);
    g.t = now;
    const n = Math.min(g.ivn, 90);
    if (n < 20) return;
    let least = Infinity, sum = 0, miss = 0;
    for (let i = 0; i < n; i++) { const v = g.iv[i]; sum += v; if (v < least) least = v; }
    const mean = sum / n, target = 1000 / this.targetFps, steady = mean < least * 1.2;
    // g.refresh is the shortest interval the display (or the game's own JS) allows, once that is known.
    if (g.refresh > 0 && least < g.refresh * 0.85) g.refresh = least;
    const timed = this.timer && g.n >= 6;
    // A frame that missed one refresh always took more than half of its interval, so 45% proves the GPU was waiting.
    if (timed && steady && least > target * 1.15 && g.ema < least * 0.45) g.refresh = least;
    const budget = Math.max(target, g.refresh);
    for (let i = 0; i < n; i++) if (g.iv[i] > budget * 1.4) miss++;
    miss /= n;

    if (timed) {
      const ms = g.ema, want = budget * 0.75;
      // Laptops slow the GPU clock down when idle, so a longish pass alone is no reason to act:
      // it has to eat nearly the whole budget, or frames must really be late.
      if (ms > budget * 0.9 || (ms > budget * 0.62 && miss > 0.1)) {
        g.okFor = 0;
        g.over += span;
        if (!this._step(Math.max(this.scale * Math.sqrt(want / ms), this.scale - 0.15))) this._maybeLowerTier();
      } else {
        g.over = 0;
        g.okFor += span;
        const next = Math.min(this._top, this.scale + 0.05), k = next / this.scale;
        if (this.scale < this._top) {
          if (g.okFor >= 1500 && miss < 0.05 && ms * k * k < want * 0.92) { g.okFor = 0; this._step(next); }
        } else if (this.autoTier && this.tier < 2 && miss < 0.02 && g.okFor >= this._climbWait * 1000 && ms * CLIMB_COST[this.tier] < want * 0.7) {
          // Clear headroom for a long while: try the better drawing. A failed try doubles the wait.
          this._climbed = now;
          this._autoStart = this.tier + 1;
          this._setTier(this.tier + 1);
        }
      }
      return;
    }

    // No GPU timer: judge by late frames, find out whether fewer pixels help at all, and probe upwards carefully.
    if (n < 60) return;
    if (miss > 0.05 || mean > budget * 1.25) {
      g.over += span;
      g.okFor = 0;
      if (g.probing) { g.wait = Math.min(60, g.wait * 2); g.probing = false; }
      if (!(g.top > 0)) g.top = mean;
      if (!this._step(this.scale - 0.1)) {
        if (g.top > 0 && mean > g.top * 0.9) { g.refresh = mean; g.top = 0; this._step(this._top); }   // the pixels were not the problem
        else this._maybeLowerTier();
      }
    } else {
      g.over = 0;
      g.okFor += span;
      if (g.okFor > 3000) g.top = 0;
      if (g.probing && g.okFor > 2000) { g.probing = false; g.wait = 4; }
      if (this.scale < this._top && g.okFor > g.wait * 1000) { g.okFor = 0; g.probing = true; this._step(this.scale + 0.05); }
    }
  }
  _maybeLowerTier() {
    if (!this.autoTier || this.tier === 0 || this._gov.over < 1500) return;
    if (this._climbed && this._lastNow - this._climbed < 60000) this._climbWait = Math.min(600, this._climbWait * 2);
    this._autoStart = this.tier - 1;
    this._setTier(this.tier - 1);
  }

  // ---------------------------------------------------------------- warm-up

  /**
   * Compiles every program and draws everything once: all sketch kinds, all quality levels, whatever is already
   * in the scene and in viewRoot (hidden or not). Call it behind the loading screen, after the map and the pools exist.
   */
  async warmup() {
    if (this.lost) return;
    const gl = this.gl;
    for (const t of [hatchTexture, noiseTexture, paperTexture, grainTexture]) gl.initTexture(t);
    for (const k of ['static', 'instanced', 'object', 'view']) sketchMaterial(k);

    // One tiny triangle per material that is not in the scene yet.
    const probe = new THREE.Group();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, -2, 0.01, 0, -2, 0, 0.01, -2]), 3));
    for (const m of sketchMaterials()) {
      const kind = m.userData.sketchKind;
      if (kind === 'view') continue;
      const mesh = kind === 'instanced' ? new THREE.InstancedMesh(tri, m, 1) : new THREE.Mesh(tri, m);
      mesh.frustumCulled = false;
      if (kind === 'instanced') mesh.layers.enable(LAYER_DYNAMIC);
      probe.add(mesh);
    }
    const viewProbe = new THREE.Mesh(tri, sketchMaterial('view'));
    viewProbe.frustumCulled = false;
    this.scene.add(probe);
    this.viewRoot.add(viewProbe);

    gl.setRenderTarget(this.rt);
    const waits = [gl.compileAsync(this.scene, this.camera), gl.compileAsync(this.viewScene, this.viewCamera)];
    const over = this.scene.overrideMaterial;
    this.scene.overrideMaterial = null;
    for (const m of [...this.post, ...this.trace, ...this.air, this.copy]) { this.quad.material = m; waits.push(gl.compileAsync(this.quadScene, this.quadCam)); }
    gl.setRenderTarget(null);
    try { await Promise.all(waits); } catch { /* the real draws below report any problem */ }
    this.scene.overrideMaterial = over;
    if (this.lost) { this.scene.remove(probe); this.viewRoot.remove(viewProbe); return; }

    // Real draws upload geometry and textures and make the driver finish its work.
    const saved = [];
    const show = (o) => {
      saved.push(o, o.visible, o.frustumCulled, o.isInstancedMesh ? o.count : o.geometry && o.geometry.isInstancedBufferGeometry ? o.geometry.instanceCount : -1);
      o.visible = true; o.frustumCulled = false;
      if (o.isInstancedMesh) { if (o.count === 0) o.count = 1; } else if (o.geometry && o.geometry.isInstancedBufferGeometry && o.geometry.instanceCount === 0) o.geometry.instanceCount = 1;
    };
    this.scene.traverse(show);
    this.viewScene.traverse(show);
    const tier = this.tier, fixed = this.fixedScale, scale = this.scale;
    this.fixedScale = 0.5;
    const fx = { ...NO_FX, flash: 0.5, hurt: 0.5, dead: 0.5, suppress: 0.5, scope: 0.5, aim: 0.5 };
    // The first torch and the first shot in the dark must not stumble either.
    const lights = [this._sp.slice(), this._pt.slice()], dark = sketch.uDark.value, at = new THREE.Vector3(0, 1, 0), to = new THREE.Vector3(0, 0, -1);
    sketch.uDark.value = 1;
    for (let t = 2; t >= 0; t--) {
      this.tier = t;
      if (t === 2) this._needDyn();
      this._flash = 0;
      this.setSpot(0, true, at, to); this.setSpot(1, true, at, to);
      this.addLight(2, 1, 2, 2, 1.4, 0.7, 6, 0.05);
      this.render(1 / 60, fx);
      this.ctx.flush();
    }
    sketch.uDark.value = dark;
    this._sp.set(lights[0]); this._pt.set(lights[1]); this._spReady.fill(0); this._dropFlashShadows(); this._bounce.fill(0); this._glare.fill(0); this._adapt = 0;
    this.tier = tier;
    for (let i = 0; i < saved.length; i += 4) {
      const o = saved[i];
      o.visible = saved[i + 1]; o.frustumCulled = saved[i + 2];
      if (saved[i + 3] >= 0) { if (o.isInstancedMesh) o.count = saved[i + 3]; else o.geometry.instanceCount = saved[i + 3]; }
    }
    this.scene.remove(probe);
    this.viewRoot.remove(viewProbe);
    probe.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    tri.dispose();
    this.fixedScale = fixed;
    this._applyScale(fixed > 0 ? fixed : scale);      // what the governor learned in the last match still holds
    this._flash = 0; this._hasYaw = false;
    this.render(1 / 60, NO_FX);
    this._resetGovernor();
  }

  dispose() {
    this.canvas.removeEventListener('webglcontextlost', this._onLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onRestored);
    window.removeEventListener('resize', this._onResize);
    this.rt.dispose(); this.edge.dispose(); this.after.dispose(); this.shadow.dispose();
    if (this.dyn) this.dyn.dispose();
    this.torch.dispose(); this.beam.dispose();
    this.gl.dispose();
  }
}
