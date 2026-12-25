// GRAFIT renderer: one G-buffer pass at a dynamic resolution (the map lays down its depth first, so nothing is shaded
// twice), a tracing pass that finds the outlines and the contact shade at the same resolution, then one fullscreen pass
// that inks thin steady contours, adds sky and light in the air, sets the palette and looks at it all through the chest
// camera. The look: an ink drawing with believable light. Tone comes from the light, a fine print grain that lies on the
// surfaces breaks up the half-shadows, black stays clean. On 'high' the drawing is finer than the canvas (scale up to
// 1.4) when the GPU allows.
//
// Beyond the contract (docs/ARCHITECTURE.md):
//   setEnvironment(map, world)   sun strength, ambient, lamps and a baked light volume from MapData. Call after
//                                buildMap() and bakeShadows(); `world` (optional) lets walls block the lamps, tells
//                                it what each wall is made of and where torches end.
//                                map.dark 0..1: unlit places sink into black, only what is close still shows its shape,
//                                and the eye needs some seconds to get used to it.
//   setSpot(i, on, pos, dir, range, cosOuter, intensity)   torches. Slot 0 is the local player's: real shadows, dust in
//                                the beam, a glow round the spot it hits. Slots 1..3 are other people's: shadows a few
//                                frames old, a glare when they look at you. pos and dir are only read, never kept.
//   addLight(x, y, z, r, g, b, radius, life)   flash of an explosion or a muzzle. Full for one frame, then gone within
//                                `life` seconds. rgb is its strength: about 1 pistol, 2 rifle, 3..4 shotgun or brake,
//                                0.2 suppressed. The most important ones cast hard shadows (2 on 'high', 1 below).
//   project(x, y, z, out)        world point -> CSS pixels through the lens; out = {x, y, visible}.
//   setDoor(index, box, open), invalidateShadows(box)   something static moved: baked light and shadows follow, spread
//                                over frames. See there how a door leaf has to be set up.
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
  sketch, sketchMaterial, sketchMaterials, hatchTexture, noiseTexture, voidVolume,
  LIMB_GLSL, LAMP_GLSL, LAMP_UNIFORMS, GLOW, MAX_FLICKER, MAX_KEYS, KEY_DYN, sketchTier, MAX_POINTS, MAX_SPOTS, POINT_SHADOWS, SURFACES, grainTexture, inkMaterial, inkQuads,
} from './materials.js';

const SPLIT = 0.08;              // share of the depth range reserved for the view model
const VIEW_NEAR = 0.012;
const VIEW_FAR = 6;
const LAYER_DYNAMIC = 2;
const LAYER_BAKE = 30;
const LAYER_TORCH = 29;          // map geometry that stops torches and flashes
const LAYER_PLUG = 27;           // the insides of walls: seen by sun and lamps only
const LAYER_SMALL = 28;          // jars and books: only 'high' lets them throw shadows in torchlight
const POOL = MAX_POINTS - 1;     // short-lived lights; the last point light is the glow of the own torch
const LS = 11;                   // floats per light: x y z r g b radius life age shadow row, importance
const SPOT_COLOR = [0.98, 0.96, 0.86];
const INK_ATTR = ['iPos', 'iDir', 'iColor', 'iData'];
const SHADOW_SIZE = 2048;
const DYN_SIZE = 1024;
const SUN_SIZE = 3072;            // the finer sun map of 'medium' and 'high'
const KEY_POWER = 7;             // the same number as in materials.js
const THROWN = 0.42;             // how much of the light that surfaces throw back is kept
const DYN_SPAN = 26;             // metres covered by the moving shadow map

// dpr: cap of the output pixel ratio; pixels: cap of the canvas size; hatch: size of the print grain; taps: static shadow taps.
// ss: the drawing may be rendered this much finer than the canvas, up to 'inner' pixels; ao: samples of contact shade.
// torch: unit of the torch shadow atlas (6 x 6 units); flashes: how many may cast shadows; motes: specks of dust;
// keys: size of one of the six views of a lamp; figures: lamps that throw the shadows of figures;
// beam: steps of light in the air for the own torch, for the others, for sun and moon through windows.
const TIERS = [
  { dpr: 1, hatch: 1.05, taps: 1, dyn: false, minPx: 1.35, aniso: 1, pixels: 0.9216e6, ss: 1, inner: 0.9216e6, ao: 0, keys: 0, figures: 0, torch: 256, flashes: 1, motes: 90, beam: [4, 3, 3] },
  { dpr: 1.25, hatch: 0.92, taps: 1, dyn: false, minPx: 1.5, aniso: 2, pixels: 2.6e6, ss: 1, inner: 2.6e6, ao: 5, keys: 128, figures: 1, torch: 384, flashes: 1, motes: 200, beam: [7, 4, 9] },
  { dpr: 1.5, hatch: 0.84, taps: 4, dyn: true, minPx: 1.5, aniso: 4, pixels: 4.2e6, ss: 1.4, inner: 6.4e6, ao: 10, keys: 256, figures: 3, torch: 512, flashes: 2, motes: 340, beam: [10, 6, 14] },
];
// The six views of a flash: right and up of each tile, matching pointOpen() in materials.js.
const FACES = [[0, 0, 1, 0, 1, 0], [0, 0, -1, 0, 1, 0], [1, 0, 0, 0, 0, 1], [-1, 0, 0, 0, 0, 1], [-1, 0, 0, 0, 1, 0], [1, 0, 0, 0, 1, 0]];
// Rough cost of the next tier up compared with this one at full resolution: what 'auto' expects before it climbs.
const CLIMB_COST = [3.2, 1.7];
const TIER_NAMES = { low: 0, medium: 1, high: 2 };

// ------------------------------------------------------------------------------------------- pencil pass

// Finds the outlines once per internal pixel and leaves a soft field that the final pass cuts at the width it wants.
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
  // Most of the picture is the inside of some surface: nothing to trace there.
  vec4 odd = abs(b - a) + abs(c - a) + abs(d - a);
  if (dot(odd, vec4(0.2, 0.2, 0.2, 1.0)) < 0.0015) { oOut = vec4(0.0, 0.0, isFigure(a), isVoid(a)); return; }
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

// A quarter of the resolution in each direction: how much light dust and damp send back along the line of sight, from
// torches, flashes, lamps, and from sun or moon that falls in through windows. Square roots of rgb.
const BEAM_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler3D;
precision highp sampler2D;
precision highp sampler2DShadow;
in vec2 vUv;
out vec4 oOut;
uniform highp sampler2D tDepth;
uniform sampler2D uNoise;
uniform sampler2D tGlow;
uniform vec2 uSub;
uniform vec2 uInvZ;
uniform vec3 uRayX;
uniform vec3 uRayY;
uniform vec3 uRayZ;
uniform vec3 uCamPos;
uniform float uTime;
${LAMP_GLSL}
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMat;
uniform vec4 uShadowCfg;
uniform vec3 uSunDir;
uniform float uSunStrength;
uniform vec3 uSunColor;
uniform float uDark;
uniform sampler3D uVol;
uniform sampler3D uFlickVol;
uniform sampler3D uFlickId;
uniform float uFlickOn;
uniform vec4 uFlick[${MAX_FLICKER}];
uniform vec3 uVolMin;
uniform vec3 uVolInv;
/** Sun or moon that falls in through windows and holes: the air indoors shows it, the open air does not. */
vec3 shaft(vec3 D, float tm, float j) {
  float T = min(tm, 16.0), s = 0.0, at = T / float(SHAFT);
  vec3 haze = vec3(0.0);
  for (int k = 0; k < SHAFT; k++) {
    vec3 p = uCamPos + D * (at * (float(k) + j));
    vec3 seat = (p - uVolMin) * uVolInv, rim = abs(seat - 0.5);
    vec4 v = textureLod(uVol, seat, 0.0);
    float house = step(max(rim.x, max(rim.y, rim.z)), 0.485);            // beyond the map there is only open air
    if (uSunStrength > 0.0 && uShadowCfg.x > 0.5) {
      vec3 m = (uShadowMat * vec4(p, 1.0)).xyz;
      s += textureLod(uShadowMap, clamp(m, 0.0, 1.0), 0.0) * (1.0 - smoothstep(0.50, 0.86, v.a)) * house;
    }
    // Damp and dust also hang round every lamp.
    vec3 g = v.rgb * v.rgb;
    if (uFlickOn > 0.5) {
      vec4 f = textureLod(uFlickVol, seat, 0.0); f *= f;
      ivec4 q = ivec4(textureLod(uFlickId, seat, 0.0) * 255.0 + 0.5) & ${MAX_FLICKER - 1};
      g += uFlick[q.x].rgb * f.x + uFlick[q.y].rgb * f.y + uFlick[q.z].rgb * f.z + uFlick[q.w].rgb * f.w;
    }
    haze += g * g * house;
  }
  float face = max(dot(D, uSunDir), 0.0);
  return s * at * uSunStrength * (0.050 + 0.11 * face * face * face) * uSunColor + haze * at * mix(0.030, 0.055, uDark);
}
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
  const vec3 LAMP = vec3(0.94, 0.92, 0.84);
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (uSpotCount > 0 && uSpotCol[0].g > 0.0) o.r = torch(0, BEAM0, D, tm, j) * 0.13;
  for (int i = 1; i < ${MAX_SPOTS}; i++) if (i < uSpotCount && uSpotCol[i].g > 0.0) o.g += torch(i, BEAM1, D, tm, j) * 0.17;
  for (int i = 0; i < ${MAX_POINTS - 1}; i++) {
    if (i >= uPointCount) break;
    vec3 O = uPointPos[i].xyz - uCamPos;
    float b = dot(O, D), h = sqrt(max(dot(O, O) - b * b, 0.02));
    if (h < uPointPos[i].w) o.b += uPointCol[i].r * (atan((tm - b) / h) + atan(b / h)) / h * 0.016 * (1.0 - h / uPointPos[i].w);
  }
  vec3 c = ((o.r + o.g) * LAMP + o.b * vec3(1.0, 0.70, 0.36)) * mix(0.35, 1.0, uDark) + shaft(D, tm, j);
#ifdef GLOW
  c += textureLod(tGlow, vUv, 0.0).rgb * mix(0.20, 0.55, uDark);
#endif
  oOut = vec4(sqrt(min(c, 1.0)), 1.0);                                     // square roots: the dark must not show steps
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
uniform sampler2D tGlow;
uniform sampler2D uNoise;
uniform sampler2D uHatch;
uniform vec2 uSub;        // used share of the targets
uniform vec2 uTexel;      // one texel of the targets
uniform vec2 uOut;        // canvas size in pixels
uniform vec4 uScale;      // canvas height / 1080, internal px per canvas px, dot scale on the canvas, aspect
uniform vec4 uLens;       // k1, k2, 1 / (1 + k1 + k2), fringe
uniform vec2 uInvZ;       // 1 / z = x - y * depth
uniform vec3 uRayX;       // camera axes scaled by the half extents of the view
uniform vec3 uRayY;
uniform vec3 uRayZ;
uniform vec3 uVoid;       // what the colour target holds where nothing was drawn
uniform vec3 uSunDir;
uniform float uBeat;      // time * 8
uniform vec4 uFx1;        // exposure, flash, hurt, dead
uniform vec4 uFx2;        // suppress, aim, scope, grain
uniform vec4 uGrain;      // offset xy, block artefacts, -
uniform vec2 uTone;       // density and brightness that follow from the exposure
uniform vec2 uBlind;      // the torch that dazzles, on the picture before the lens
uniform vec4 uNight;      // MapData.dark, how used to the dark the eye is, glare over everything, 1 = light in the air

const vec3 INK = vec3(0.020, 0.017, 0.016);        // the contour
const vec3 IVORY = vec3(1.0, 0.962, 0.885);        // the brightest light there is
const vec3 LUM = vec3(0.30, 0.55, 0.15);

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

/** The grain of the print for what has no surface of its own: sky, pain, the tube of a scope. */
float dots(vec2 at, float cover) { float s = textureLod(uHatch, at, 0.0).r; return smoothstep(1.0 - cover - 0.16, 1.0 - cover + 0.16, s); }

void main() {
  float px = uScale.x;
  vec2 q = vUv * 2.0 - 1.0;
  vec2 aq = vec2(q.x * uScale.w, q.y);
  float r2 = dot(aq, aq) / (uScale.w * uScale.w + 1.0);
  vec2 src = 0.5 + 0.5 * q * (1.0 + r2 * (uLens.x + uLens.y * r2)) * uLens.z;

  // The hand is steady: lines and tones lie exactly where the things are.
  vec2 unit = px * uSub / uOut;           // one 1080p pixel in target uv
  vec2 uv = inside(src * uSub);
  vec4 col = textureLod(tColor, uv, 0.0);
  float d0 = textureLod(tDepth, uv, 0.0).r;
  float isView = step(d0, SPLIT);
  float dist = isView > 0.5 ? 0.5 : 1.0 / max(uInvZ.x - uInvZ.y * d0, 1e-4);

  // ---- outlines: thin, dark, of even weight; silhouettes and figures a little heavier than folds
  vec4 E = field(uv);
  float figure = smoothstep(0.30, 0.70, E.b), sky = smoothstep(0.30, 0.70, E.a);
  float away = smoothstep(4.0, 40.0, dist) * (1.0 - 0.75 * figure);
#if Q == 0
  float crowd = 0.0;
#else
  // Four looks around: how closed in this spot is, and how crowded the drawing.
  vec2 g = unit * 3.0;
  vec4 ring = field(uv + vec2(1.0, 0.25) * g) + field(uv + vec2(-0.25, 1.0) * g) + field(uv + vec2(-1.0, -0.25) * g) + field(uv + vec2(0.25, -1.0) * g);
  float crowd = smoothstep(1.4, 3.2, ring.r) * smoothstep(3.0, 12.0, dist) * (1.0 - figure);
#endif
  float wide = mix(1.75, 1.15, away) * (1.0 - 0.35 * crowd) * (1.0 + 0.06 * figure);
  #if Q == 0
  float seen = E.r;
#else
  float seen = E.r + ring.r;
#endif
  float ink = (seen > 0.01 ? pencil(uv, E.r, wide) : 0.0) * (1.0 - 0.28 * away) * (1.0 - 0.25 * crowd);

#if Q == 2
  // Lens fringes, a trace of them towards the corners.
  float fringe = uLens.w * r2;
  if (fringe > 0.12) {
    vec2 fo = q * fringe * 0.0007 * uSub;
    col.r = mix(col.r, textureLod(tColor, inside(uv - fo), 0.0).r, 0.7);
    col.b = mix(col.b, textureLod(tColor, inside(uv + fo), 0.0).b, 0.7);
  }
#endif

  // Suppression: the rim of the picture smears outwards, the centre stays usable.
  if (uFx2.x > 0.01) {
    float s = uFx2.x * smoothstep(0.08, 0.75, r2);
    vec2 so = q * uSub * 0.020 * s;
    vec3 sm = textureLod(tColor, inside(uv - so), 0.0).rgb + textureLod(tColor, inside(uv + so), 0.0).rgb
            + textureLod(tColor, inside(uv - so * 2.2), 0.0).rgb + textureLod(tColor, inside(uv + so * 2.2), 0.0).rgb;
    col.rgb = mix(col.rgb, sm * 0.25, min(1.0, s * 1.6)) * (1.0 - 0.22 * s);
    ink *= 1.0 - 0.65 * s;
  }
  vec3 o = col.rgb;

  // ---- sky: heavy cloud in soft greys, a pale break here and there; at night the moon behind it
  if (sky > 0.0) {
    vec3 ray = normalize(uRayZ + uRayX * (src.x * 2.0 - 1.0) + uRayY * (src.y * 2.0 - 1.0));
    vec2 sp = ray.xz / (max(ray.y, 0.0) + 0.32);
    vec4 n1 = textureLod(uNoise, sp * vec2(0.046, 0.072) + 0.2, 0.0), n2 = textureLod(uNoise, sp * vec2(0.15, 0.22) + 0.6, 0.0);
    float heap = n1.x * 0.62 + n2.y * 0.38, thin_ = smoothstep(0.62, 0.34, heap), low = smoothstep(0.02, 0.45, ray.y);
    float belly = smoothstep(0.44, 0.60, heap) * (0.55 + 0.45 * n2.z);
    vec3 day = mix(vec3(0.86, 0.85, 0.81), vec3(0.64, 0.65, 0.655), low);
    day = day * (1.0 - 0.40 * belly) + vec3(0.22, 0.205, 0.17) * thin_;
    float sun = max(dot(ray, uSunDir), 0.0), sun4 = sun * sun; sun4 *= sun4;
    day += vec3(0.16, 0.145, 0.11) * sun4 * sun4;
    float moon = smoothstep(0.99925, 0.99945, sun), halo = 0.0009 / (1.0012 - sun);
    vec3 night = vec3(0.036, 0.040, 0.047) * (0.45 + 1.4 * thin_ + 0.5 * belly) + vec3(1.0, 0.95, 0.84) * (moon * 0.85 + halo * 0.16 * (0.5 + thin_)) * (1.0 - 0.7 * belly);
    vec3 S = mix(day, night, uNight.x);
    float ls = dot(S, LUM);
    S *= mix(1.0, 0.80 + 0.40 * dots(sp * 1.6, 0.5), 0.5 * smoothstep(0.03, 0.12, ls) * (1.0 - smoothstep(0.35, 0.75, ls)));
    // The empty picture is a plain grey (uVoid); smoke in front of the sky has already covered its share of it (col.a).
    o = max(o + (S - uVoid) * sky * col.a, 0.0);
  }
  // Air between the eye and far walls: a pale grey, so that figures stand out in front of them.
  o = mix(o, vec3(0.60, 0.60, 0.585), smoothstep(10.0, 70.0, dist) * 0.46 * (1.0 - figure) * (1.0 - sky) * col.a * (1.0 - uNight.x));

#if Q > 0
  // Contact shade: corners and undersides sink softly.
  float shade = max(0.0, 0.24 * E.g + 0.19 * ring.g) * (1.0 - figure) * (1.0 - sky) * (1.0 - isView) * col.a;
  o *= mix(vec3(1.0), vec3(0.20, 0.185, 0.18), min(0.85, shade * 1.05));
#endif

  // ---- the palette: greys and browns, ivory light; what is strongly coloured keeps its fire
  float lum = dot(o, LUM), hi = max(o.r, max(o.g, o.b)), sat = (hi - min(o.r, min(o.g, o.b))) / max(hi, 0.04);
  float rich = smoothstep(0.30, 0.58, sat);
  o = mix(vec3(lum), o, mix(0.74, 1.12, rich));
  // Shadows lean towards cold, lights towards ivory.
  o *= mix(vec3(0.94, 1.0, 1.07), IVORY, smoothstep(0.1, 0.7, lum) * (1.0 - 0.6 * rich));
  o = max(o, 0.0);
  // Exposure, then a gentle S: blacks close, lights open.
  o = pow(o, vec3(uTone.x)) * uTone.y;
  o = min(o, 1.3);
  o = mix(o, o * o * (3.0 - 2.0 * min(o, 1.0)), 0.30);

  // Black on black cannot be seen: there, and only close by, the contour is what little light an edge catches.
  float under = dot(o, LUM), dark = 1.0 - smoothstep(0.018, 0.050, under);
  float reach = exp(-max(dist - 0.6, 0.0) / mix(2.2, 5.0, uNight.y)) * (1.0 - sky);
  o = mix(o, INK, ink * col.a * (1.0 - dark) * (1.0 - 0.35 * sky * uNight.x));
  o += vec3(0.082, 0.077, 0.070) * ink * dark * reach * mix(0.5, 1.0, uNight.y) * col.a;

  if (uNight.w > 0.5) {
  #if Q == 0
    vec4 air = textureLod(tBeam, src, 0.0);
  #else
    vec2 bt = 0.9 / vec2(textureSize(tBeam, 0));
    vec4 air = 0.25 * (textureLod(tBeam, src + bt, 0.0) + textureLod(tBeam, src - bt, 0.0) + textureLod(tBeam, src + vec2(bt.x, -bt.y), 0.0) + textureLod(tBeam, src + vec2(-bt.x, bt.y), 0.0));
  #endif
    vec3 beam = air.rgb * air.rgb;
    o = 1.0 - (1.0 - min(o, 1.0)) * (1.0 - min(beam * (1.0 - 0.75 * isView), 0.8));
  }
  // Lamps, flashes and sunlit things bloom a little.
  #if Q > 0
  vec3 halo_ = textureLod(tGlow, src, 0.0).rgb;
  o = 1.0 - (1.0 - min(o, 1.0)) * (1.0 - min(halo_ * mix(0.20, 0.55, uNight.x) * (1.0 - 0.6 * isView), 0.7));
  #endif
  // Dazzled: a torch in the face lays a veil over the picture, heaviest round the lamp itself.
  if (uNight.z > 0.004) {
    float near_ = exp(-length((src - uBlind) * vec2(uScale.w, 1.0)) * 4.2);
    o = 1.0 - (1.0 - min(o, 1.0)) * (1.0 - uNight.z * (0.06 + 0.94 * near_) * IVORY);
  }

  // ---- lens and body
  o *= 1.0 - 0.30 * smoothstep(0.22, 1.15, r2);
  vec2 page = gl_FragCoord.xy * uScale.z / 512.0;

  if (uFx1.z > 0.003) {
    // Pain: crimson closes in from the rim, first as single dots, then solid.
    float beat = 0.5 + 0.5 * sin(uBeat * 0.55);
    vec4 hn = textureLod(uNoise, q * 0.21 + 0.3, 0.0);
    float m = smoothstep(1.02 - 0.72 * uFx1.z - 0.05 * beat, 1.42 - 0.62 * uFx1.z, sqrt(r2) + 0.30 * (hn.x - 0.5));
    o = mix(o, vec3(0.42, 0.035, 0.040) * (0.35 + 1.1 * dot(o, LUM)), dots(page, m * 1.1 - 0.12) * 0.88);
    o *= mix(vec3(1.0), vec3(0.95, 0.66, 0.62), m);
  }

  if (uFx1.w > 0.003) {
    float lm = dot(o, LUM);
    o = mix(o, vec3(0.97, 0.985, 1.0) * pow(lm, 1.18) * 0.82, uFx1.w * 0.92);
    o *= 1.0 - 0.35 * uFx1.w * smoothstep(0.15, 1.0, r2);
  }

  if (uFx2.z > 0.003) {
    // Scope: everything outside the tube is black, the glass in the middle is left alone.
    float R = mix(2.6, 0.87, smoothstep(0.0, 1.0, uFx2.z));
    float d = length(aq) - R;
    float pix = 2.0 / uOut.y;
    vec3 tube = vec3(0.018, 0.017, 0.017) + vec3(0.050, 0.047, 0.042) * dots(page, 0.42) * exp(-max(d, 0.0) * 7.0);
    o *= 1.0 - 0.55 * smoothstep(-0.20, 0.0, d);
    o = mix(o, tube, smoothstep(-pix, pix, d));
    float ring_ = max(1.0 - smoothstep(1.4, 3.2, abs(d + 0.010) / (pix * px)), 0.55 * (1.0 - smoothstep(0.5, 1.8, abs(d + 0.030) / (pix * px))));
    o = mix(o, INK, ring_);
    // Reticle: thin cross open in the middle, heavy posts, ticks that get longer downwards.
    vec2 a = abs(aq);
    float w = pix * px;
    float reach_ = step(max(a.x, a.y), R - 0.02);
    float thin = max((1.0 - smoothstep(0.35, 1.25, a.y / w)) * step(0.022, a.x), (1.0 - smoothstep(0.35, 1.25, a.x / w)) * step(0.022, a.y));
    float post = max((1.0 - smoothstep(2.4, 3.4, a.y / w)) * step(0.46, a.x), (1.0 - smoothstep(2.4, 3.4, a.x / w)) * step(0.46, a.y) * step(aq.y, 0.0));
    vec2 cell = abs(fract(a / 0.08 + 0.5) - 0.5) * 0.08 / w;
    float tick = max((1.0 - smoothstep(0.35, 1.25, cell.x)) * step(a.y, 0.012) * step(0.05, a.x) * step(a.x, 0.45),
                     (1.0 - smoothstep(0.35, 1.25, cell.y)) * step(a.x, 0.012 + 0.03 * a.y * step(aq.y, 0.0)) * step(0.05, a.y) * step(a.y, 0.45));
    float dotc = 1.0 - smoothstep(0.8, 1.8, length(aq) / w);
    // On black the cross would be lost: it is etched and catches the light.
    vec3 etched = mix(INK, vec3(0.42, 0.10, 0.08), 1.0 - smoothstep(0.05, 0.16, dot(o, LUM)));
    o = mix(o, etched, max(max(thin * 0.85, post), max(tick * 0.8, dotc)) * reach_ * smoothstep(0.75, 1.0, uFx2.z));
  }

  // ---- sensor: a breath of grain at 30 Hz, faint blocks while the camera whips round
  float gr = hash(floor(gl_FragCoord.xy) + uGrain.xy * 977.0) - 0.5;
  float amp = uFx2.w * (0.008 + 0.020 * smoothstep(0.02, 0.30, dot(o, LUM))) * (1.0 + uFx1.w) + 0.004;
#if Q == 2
  if (uGrain.z > 0.01) {
    vec2 blk = floor(gl_FragCoord.xy / (16.0 * px));
    gr += (hash(blk + uGrain.yx * 613.0) - 0.5) * uGrain.z * 0.6;
  }
#endif
  o += gr * amp;

  if (uFx1.y > 0.003) {
    // Flash: the picture burns out; what was there a moment ago hangs in the eye as a tinted ghost.
    float fl = uFx1.y;
    vec3 ghost = textureLod(tAfter, vUv * 0.985 + 0.0075, 0.0).rgb;
    float glow = 1.0 - smoothstep(0.0, 0.9, length(aq) * 0.8);
    o = mix(o, vec3(1.0, 0.992, 0.96), clamp(fl * 1.9 + 0.25 * glow * fl, 0.0, 1.0));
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
void main() {
  // Four soft looks per pixel, or the print grain would leave rings in the small copy.
  vec2 p = vUv * uSub, h = 0.25 * vec2(dFdx(p.x), dFdy(p.y)), k = vec2(h.x, -h.y);
  oOut = vec4(0.25 * (textureLod(tColor, p + h, 0.0).rgb + textureLod(tColor, p - h, 0.0).rgb + textureLod(tColor, p + k, 0.0).rgb + textureLod(tColor, p - k, 0.0).rgb), 1.0);
}
`;

/** The picture at a quarter of the size with the distance along the view: for reflections in floors and for the glow. */
const SMALL_FRAG = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uSub;
uniform vec2 uInvZ;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 oOut;
void main() {
  vec2 p = vUv * uSub, h = 0.25 * vec2(dFdx(p.x), dFdy(p.y)), k = vec2(h.x, -h.y);
  vec3 c = 0.25 * (textureLod(tColor, p + h, 0.0).rgb + textureLod(tColor, p - h, 0.0).rgb + textureLod(tColor, p + k, 0.0).rgb + textureLod(tColor, p - k, 0.0).rgb);
  float d = textureLod(tDepth, p, 0.0).r;
  oOut = vec4(c, d < SPLIT ? 0.3 : d >= 1.0 ? 400.0 : 1.0 / max(uInvZ.x - uInvZ.y * d, 1e-4));
}
`;
const GLOW_FRAG = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tFrom;
uniform vec2 uStep;
#ifdef WHOLE
uniform vec2 uSub;
#endif
in vec2 vUv;
out vec4 oOut;
vec3 at(vec2 p) {
#ifdef WHOLE
  vec3 c = textureLod(tFrom, p * uSub, 0.0).rgb;
#else
  vec3 c = textureLod(tFrom, p, 0.0).rgb;
#endif
#ifdef FIRST
  float m = max(c.r, max(c.g, c.b));
  c = min(c, 1.0) * smoothstep(0.62, 1.0, m);
#endif
  return c;
}
void main() {
#ifdef WHOLE
  // One round look instead of two passes.
  vec3 s = at(vUv) * 0.16;
  for (int i = 0; i < 9; i++) { float a = float(i) * 2.39996, r = 1.2 + 0.62 * float(i); s += at(vUv + uStep * r * vec2(cos(a), sin(a))) * (0.155 - 0.0135 * float(i)); }
#else
  vec3 s = at(vUv) * 0.20;
  s += (at(vUv + uStep) + at(vUv - uStep)) * 0.165;
  s += (at(vUv + uStep * 2.2) + at(vUv - uStep * 2.2)) * 0.115;
  s += (at(vUv + uStep * 3.7) + at(vUv - uStep * 3.7)) * 0.075;
  s += (at(vUv + uStep * 5.6) + at(vUv - uStep * 5.6)) * 0.045;
#endif
  oOut = vec4(s, 1.0);
}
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
// Same arithmetic as the vertex shader of the materials, or the two depths would not match.
const DEPTH_VERT = /* glsl */`
precision highp float;
precision highp int;
in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
invariant gl_Position;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * (viewMatrix * w);
}
`;
const SHADOW_FRAG = /* glsl */`
out vec4 oOut;
void main() { oOut = vec4(1.0); }
`;

// -------------------------------------------------------------------------------------------- renderer

const VOID_COLOR = new Float32Array([1, 1, 1, 1]);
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
    this._weak = null;         // dying lamps
    this._grid = null; this._lamps = []; this._keys = []; this._keyDirty = []; this._doors = []; this._work = null; this._axes = null;
    this._keyDyn = [0, 1, 2].map(() => ({ key: null, next: null, w: 0, keep: false }));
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
    this.sun = null;                       // the same, finer and as plain depth, above 'low'
    this.keyMap = null; this._keyUnit = 0; this._keyRows = 0;     // six views of every lamp of the map
    this.keyTable = new THREE.DataTexture(new Float32Array(MAX_KEYS * 4 * 4), MAX_KEYS, 4, THREE.RGBAFormat, THREE.FloatType);
    this.keyTable.needsUpdate = true;
    sketch.uKeyTex.value = this.keyTable;
    const none = this._noKeys = new THREE.Data3DTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, 1);
    none.format = THREE.RGBAFormat; none.needsUpdate = true;
    this.dyn = null;                       // allocated the first time 'high' needs it
    this.shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.shadowCam.matrixAutoUpdate = false;
    this.shadowCam.layers.set(LAYER_BAKE); this.shadowCam.layers.enable(LAYER_PLUG);
    this.plugs = null;
    this.dynCam = new THREE.OrthographicCamera(-DYN_SPAN / 2, DYN_SPAN / 2, DYN_SPAN / 2, -DYN_SPAN / 2, 0.1, 70);
    this.dynCam.matrixAutoUpdate = false;
    this.dynCam.layers.set(LAYER_DYNAMIC);
    this.shadowMaterial = new THREE.ShaderMaterial({
      name: 'sun-depth', glslVersion: THREE.GLSL3, vertexShader: SHADOW_VERT, fragmentShader: SHADOW_FRAG,
      side: THREE.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2,
    });
    this.shadowMaterial.defaultAttributeValues = { aCap: [0, 0], normal: [0, 1, 0] };
    this.layDepth = true;
    this.depthMaterial = new THREE.RawShaderMaterial({ name: 'map-depth', glslVersion: THREE.GLSL3, vertexShader: DEPTH_VERT, fragmentShader: 'precision mediump float;\n' + SHADOW_FRAG.replace(/^\s*/, 'layout(location = 0) '), side: THREE.FrontSide, colorWrite: false });
    sketch.uShadowMap.value = sketch.uDynMap.value = this.shadow.depthTexture;
    this._clearDepth(this.shadow);

    this.torch = null;                     // depth atlas: own torch 2x2 units, others 1x1, two rows of six for flashes, 2x2 for figures under lamps
    this._unit = 0;
    this.spotCam = new THREE.PerspectiveCamera(60, 1, 0.06, 30);
    this.spotCam.matrixAutoUpdate = false;
    this.faceCam = new THREE.PerspectiveCamera(90, 1, 0.05, 10);
    this.faceCam.matrixAutoUpdate = false;
    // Straight down, north up: right = +x, up = -z.
    this.downCam = new THREE.PerspectiveCamera(140, 1, 0.12, 8);
    this.downCam.matrixAutoUpdate = false; this.downCam.matrixWorldAutoUpdate = false;
    this.downCam.matrixWorld.set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
    this.downCam.layers.set(LAYER_DYNAMIC);
    for (const c of [this.spotCam, this.faceCam]) { c.layers.set(LAYER_TORCH); c.layers.enable(LAYER_DYNAMIC); }
    this._needTorch(TIERS[0].torch);

    this.beam = new THREE.WebGLRenderTarget(4, 4, {
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });

    this.small = new THREE.WebGLRenderTarget(4, 4, {
      format: THREE.RGBAFormat, type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.glow = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, {
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    }));
    sketch.uPrev.value = this.small.texture;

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
    const t = this.torch = depthTarget(unit * 6, unit * 6, false);
    t.scissorTest = true;
    this._clearDepth(t);
    sketch.uTorchMap.value = t.depthTexture;
    sketch.uTorchTexel.value.set(1 / (unit * 6), 1 / (unit * 6));
    const r = sketch.uSpotRect.value, e = 0.5;
    for (let i = 0; i < MAX_SPOTS; i++) {
      const x = i ? i + 1 : 0, s = i ? 1 : 2;
      r[i * 4] = (x * unit + e) / (unit * 6); r[i * 4 + 1] = e / (unit * 6);
      r[i * 4 + 2] = ((x + s) * unit - e) / (unit * 6); r[i * 4 + 3] = (s * unit - e) / (unit * 6);
    }
    for (let k = 0; k < POINT_SHADOWS; k++) sketch.uPointRow.value.set([0, (2 + k) / 6, 1 / 6, 1 / 6], k * 4);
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
  _needSun() {
    if (this.sun) return;
    this.sun = depthTarget(SUN_SIZE, SUN_SIZE, false);
    sketch.uSunRaw.value = this.sun.depthTexture;
    this._clearDepth(this.sun);
    if (this._bake && this._env) this._sunAgain();
  }
  _sunAgain() { this.bakeShadows(this._bake.bounds, this._bake.dir); }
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
      tAfter: { value: this.after.texture }, tBeam: { value: this.beam.texture }, tGlow: { value: this.glow[1].texture }, uBlind: { value: new THREE.Vector2(0.5, 0.5) }, uNight: { value: new THREE.Vector4() }, uNoise: { value: noiseTexture }, uHatch: { value: hatchTexture },
      uSub: { value: new THREE.Vector2(1, 1) }, uTexel: { value: new THREE.Vector2(1, 1) }, uOut: { value: new THREE.Vector2(1, 1) },
      uScale: { value: new THREE.Vector4(1, 1, 1, 1.78) }, uLens: { value: new THREE.Vector4(0, 0, 1, 0) },
      uInvZ: { value: new THREE.Vector2(20, 20) },
      uRayX: { value: new THREE.Vector3() }, uRayY: { value: new THREE.Vector3() }, uRayZ: { value: new THREE.Vector3() },
      uBeat: { value: 0 }, uFx1: { value: new THREE.Vector4(1, 0, 0, 0) }, uFx2: { value: new THREE.Vector4() },
      uSunDir: sketch.uSunDir, uVoid: { value: new THREE.Vector3(1, 1, 1) }, uGrain: { value: new THREE.Vector4(0, 0, 0, 1) }, uTone: { value: new THREE.Vector2(1, 1) },
    };
    const make = (name, frag, uniforms, defines) => new THREE.RawShaderMaterial({
      name, glslVersion: THREE.GLSL3, vertexShader: POST_VERT, fragmentShader: frag, uniforms, defines,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const split = SPLIT.toFixed(3);
    this.post = [0, 1, 2].map((q) => make('page-' + q, POST_FRAG, u, { Q: q, SPLIT: split }));
    this.trace = [0, 1, 2].map((q) => make('trace-' + q, EDGE_FRAG, u, { Q: q, SPLIT: split, AO: TIERS[q].ao }));
    const lamp = { tGlow: u.tGlow, tDepth: u.tDepth, uNoise: u.uNoise, uSub: u.uSub, uInvZ: u.uInvZ, uRayX: u.uRayX, uRayY: u.uRayY, uRayZ: u.uRayZ, uCamPos: sketch.uCamPos, uTime: sketch.uTime };
    for (const n of [...LAMP_UNIFORMS, 'uShadowMap', 'uShadowMat', 'uShadowCfg', 'uSunDir', 'uSunStrength', 'uSunColor', 'uDark', 'uVol', 'uFlickVol', 'uFlickId', 'uFlick', 'uFlickOn', 'uVolMin', 'uVolInv']) lamp[n] = sketch[n];
    this.air = TIERS.map((T, q) => make('air-' + q, BEAM_FRAG, lamp, { SPLIT: split, BEAM0: T.beam[0], BEAM1: T.beam[1], SHAFT: T.beam[2], ...(q ? {} : { GLOW: 1 }) }));
    this.shrink = make('small', SMALL_FRAG, { tColor: u.tColor, tDepth: u.tDepth, uSub: u.uSub, uInvZ: u.uInvZ, uTexel: u.uTexel }, { SPLIT: split });
    this.bloom = [0, 1].map((i) => make('glow-' + i, GLOW_FRAG, { tFrom: { value: i ? this.glow[0].texture : this.small.texture }, uStep: { value: new THREE.Vector2() } }, i ? {} : { FIRST: 1 }));
    this.bloom.push(make('glow-2', GLOW_FRAG, { tFrom: u.tColor, uStep: { value: new THREE.Vector2() }, uSub: u.uSub }, { FIRST: 1, WHOLE: 1 }));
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
    this._gov.ema = 0; this._gov.skip = 20;
    this._clearDepth(this.shadow);
    if (this.dyn) this._clearDepth(this.dyn);
    this._clearDepth(this.torch); this._spReady.fill(0); this._dropFlashShadows();
    if (this.sun) this._clearDepth(this.sun);
    if (this.keyMap) { this._clearDepth(this.keyMap); this._keyDirty.length = 0; for (const K of this._keys) this._keyDirty.push(K); }
    if (this._bake) this._sunAgain();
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
    this._tierReady(t);
    for (const c of [this.spotCam, this.faceCam]) { if (t === 2) c.layers.enable(LAYER_SMALL); else c.layers.disable(LAYER_SMALL); }
    sketch.uDynCfg.value.x = 0;
    sketch.uDetail.value = t;
    this.motes.geometry.instanceCount = T.motes;
    if (hatchTexture.anisotropy !== T.aniso) { hatchTexture.anisotropy = grainTexture.anisotropy = T.aniso; hatchTexture.needsUpdate = grainTexture.needsUpdate = true; }
    if (changed) { this._dirty = true; this._resetGovernor(); }
  }

  /** Switches every surface to the shaders of a level, those that others derived from sketchMaterial() included. */
  _shaders(t) {
    sketchTier(t);
    const own = sketchMaterials(), one = (m) => {
      if (!m || !m.defines || m.defines.TIER === undefined || own.includes(m) || m.userData.tier === t) return;
      const like = own.length ? own[0].defines : m.defines;
      m.userData.tier = t; m.defines.TIER = t; m.defines.MIRROR = like.MIRROR; m.defines.STRIDE = like.STRIDE; m.needsUpdate = true;
    };
    const see = (o) => { if (Array.isArray(o.material)) o.material.forEach(one); else one(o.material); };
    this.scene.traverse(see); this.viewScene.traverse(see);
  }
  /** Shaders, maps and volumes of a quality level. */
  _tierReady(t) {
    const T = TIERS[t], low = t === 0;
    this._shaders(t);
    if (T.dyn) this._needDyn();
    this._needTorch(T.torch);
    if (!low) { this._needSun(); this._needKeys(T.keys); }
    this._bindLight();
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
    const air = this.tier === 0 ? 8 : 4;
    this.beam.setSize(Math.max(2, Math.ceil(pw / air)), Math.max(2, Math.ceil(ph / air)));
    this.small.setSize(Math.max(2, Math.ceil(pw / 4)), Math.max(2, Math.ceil(ph / 4)));
    const gw = Math.max(2, Math.ceil(pw / 8)), gh = Math.max(2, Math.ceil(ph / 8));
    for (const g of this.glow) g.setSize(gw, gh);
    this.bloom[0].uniforms.uStep.value.set(1.3 / gw, 0); this.bloom[1].uniforms.uStep.value.set(0, 1.3 / gh); this.bloom[2].uniforms.uStep.value.set(1.2 / gw, 1.2 / gh);
    sketch.uPrevCfg.value.x = 0;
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
    // The walls of the map before this one must not throw shadows here.
    if (this.plugs && this._bake && this._bake.bounds !== bounds) { this.scene.remove(this.plugs); this.plugs.geometry.dispose(); this.plugs = null; }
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
    if (this.sun) this._drawDepth(this.sun, cam);
    for (let i = 0; i < marked.length; i += 2) { marked[i].layers.disable(LAYER_BAKE); marked[i].frustumCulled = marked[i + 1]; }

    this._shadowMatrix(cam, sketch.uShadowMat.value);
    const texel = Math.max(cam.right - cam.left, cam.top - cam.bottom) / SHADOW_SIZE;
    // Normals into the space of the map, and the width of its penumbra: the sun behind cloud is a broad lamp.
    sketch.uSunN.value.getNormalMatrix(sketch.uShadowMat.value);
    sketch.uSunCfg.value.set(0.008 * (cam.far - cam.near) / (0.5 * (cam.right - cam.left + cam.top - cam.bottom)), 1 / SUN_SIZE);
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

  /** more: on top of what is there already. */
  _drawDepth(target, cam, more = false) {
    const gl = this.gl, sc = this.scene;
    const over = sc.overrideMaterial, bg = sc.background;
    sc.overrideMaterial = this.shadowMaterial;
    sc.background = null;
    gl.setRenderTarget(target);
    gl.state.buffers.depth.setMask(true);
    if (!more) this.ctx.clearBufferfv(this.ctx.DEPTH, 0, FAR_DEPTH);
    gl.render(sc, cam);
    sc.overrideMaterial = over;
    sc.background = bg;
    gl.setRenderTarget(null);
  }

  /**
   * Sun strength, ambient, lamps and indoor volumes from MapData, baked into small 3D textures: everything a surface needs
   * from many lamps in a few fetches. See _bakeLight() for what is in them.
   */
  setEnvironment(map, world = null) {
    this._env = map;
    this._world = world && world.raycast ? world : null;
    const sun = map.sun || {};
    const dark = map.dark === true ? 1 : clamp01(num(map.dark, 0));
    // Overcast: the sun only hints at a direction, most of the light comes from the whole sky.
    sketch.uSunStrength.value = 0.74 * clamp(num(sun.strength, 1), 0, 2) * (1 - 0.51 * dark);
    // Moonlight is cold, what falls through clouds nearly white.
    sketch.uSunColor.value.set(1.08 - 0.20 * dark, 1.0, 0.86 + 0.26 * dark);
    sketch.uAmbient.value = clamp(num(map.ambient, 0.6), 0.05, 1.2) * 1.14;
    sketch.uDark.value = dark;
    this._adapt = 0; this._veil = 0; this._vol = null; this._glare.fill(0);
    this._pt.fill(0); this._dropFlashShadows(); this._spReady.fill(0); this._bounce.fill(0);
    this._work = null; this._doors.length = 0; this._keys.length = 0; this._keyDirty.length = 0;
    for (const s of this._keyDyn) { s.key = null; s.w = 0; }
    sketch.uKeyDyn.value.fill(-1);
    const lamps = map.lamps || [], indoor = map.indoor || [];
    this._dropVolumes();
    const useful = map.bounds && (lamps.length || indoor.length || world);
    if (useful) this._makeGrid(map.bounds);
    if (map.group && world && world.raycast) this._tagSurfaces(map.group, world, lamps, dark);
    if (!useful) { sketch.uVolInv.value.set(0, 0, 0); return; }
    this._plugWalls(world, indoor);
    this._bakeLight(lamps, indoor, world);
    this._bindLight();
    if (this.tier > 0) this._needKeys(TIERS[this.tier].keys);
    while (this._keyDirty.length && this.keyMap && !this.lost) this._keyShadow(this._keyDirty.pop());
    if (!this.lost) this.gl.setRenderTarget(null);
  }

  /**
   * Drawn walls are shells whose corners do not quite meet, and nobody draws the side that no player can see. Light must
   * not find those gaps (it did: bright threads along the foot of walls), so the solid walls themselves stop it as well.
   */
  _plugWalls(world, indoor) {
    if (this.plugs) { this.scene.remove(this.plugs); this.plugs.geometry.dispose(); this.plugs = null; }
    if (!world || !world.box || this.lost) return;
    const b = world.box, pos = [], idx = [], T = 0.02, E = 0.35, solid = ['plaster', 'brick', 'concrete', 'tile'].map((n) => world.matNames.indexOf(n));
    for (let q = 0, o = 0; q < world.count; q++, o += 6) {
      if (world.flags[q] !== 7 || solid.indexOf(world.mat[q]) < 0) continue;
      const w = b[o + 3] - b[o], h = b[o + 4] - b[o + 1], d = b[o + 5] - b[o + 2], thin = Math.min(w, h, d), mid = w + h + d - thin - Math.max(w, h, d);
      if (thin < 0.07 || mid < 0.35) continue;
      // Only the part round a room: the invisible walls that end a map reach far above everything that is drawn.
      for (const R of indoor) {
        const x0 = Math.max(b[o] + T, R.min[0] - E), y0 = Math.max(b[o + 1] + T, R.min[1] - E), z0 = Math.max(b[o + 2] + T, R.min[2] - E), x1 = Math.min(b[o + 3] - T, R.max[0] + E), y1 = Math.min(b[o + 4] - T, R.max[1] + 0.1), z1 = Math.min(b[o + 5] - T, R.max[2] + E);
        if (x1 - x0 < 0.02 || y1 - y0 < 0.02 || z1 - z0 < 0.02) continue;
        const v = pos.length / 3;
        for (let i = 0; i < 8; i++) pos.push(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0);
        for (const f of [0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5]) idx.push(v + f);
      }
    }
    if (!idx.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const m = this.plugs = new THREE.Mesh(g, this.depthMaterial);
    m.name = 'plugs'; m.layers.set(LAYER_PLUG); m.frustumCulled = false; m.matrixAutoUpdate = false; m.userData.noShadow = true;
    this.scene.add(m);
    this._drawDepth(this.shadow, this.shadowCam, true);
    if (this.sun) this._drawDepth(this.sun, this.shadowCam, true);
  }

  // ---------------------------------------------------------------- baked light
  //
  // The space of the map is a grid of cells of about 40 cm. Between neighbours light either passes or meets a wall, so
  // nothing leaks. Every lamp gets: where it shines directly (rays), what the surfaces it hits throw back (their own
  // colour tints it) and how that spreads from cell to cell round corners. Then all of it is laid together:
  //   A  rgb = direct + thrown back, a = open sky      for marks and smoke, and for every surface on 'low'
  //   B  rgb = thrown back only                        surfaces on 'medium' and 'high', which add the direct light of
  //                                                    each 'key' lamp per pixel, with shadows (keyLight in materials.js)
  //   the same twice for dying lamps: four strengths per cell and whose they are
  //   from: where the light of A comes from (low); keys: which four key lamps reach a cell (medium, high)

  _makeGrid(bounds) {
    const lo = bounds.min, hi = bounds.max, V = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]);
    const size = Math.max(0.42, Math.cbrt(V / 190000));
    const nx = clamp(Math.ceil((hi[0] - lo[0]) / size), 2, 160), ny = clamp(Math.ceil((hi[1] - lo[1]) / size), 2, 80), nz = clamp(Math.ceil((hi[2] - lo[2]) / size), 2, 160), n = nx * ny * nz;
    this._grid = {
      lo, hi, nx, ny, nz, n, sx: (hi[0] - lo[0]) / nx, sy: (hi[1] - lo[1]) / ny, sz: (hi[2] - lo[2]) / nz,
      open: new Uint8Array(n),               // bits -x +x -y +y -z +z: light passes; 64 = the middle lies in something solid
      alb: new Float32Array(n * 3), albW: new Float32Array(n),
      sun: new Float32Array(n * 3), sky: new Float32Array(n),
      sumA: new Float32Array(n * 3), sumB: new Float32Array(n * 3), from: new Float32Array(n * 4),
      keyHow: new Float32Array(n * 4),
      A: new Uint8Array(n * 4), B: new Uint8Array(n * 4), FA: new Uint8Array(n * 4), FB: new Uint8Array(n * 4), id: new Uint8Array(n * 4),
      dir: new Uint8Array(n * 4), keys: new Uint8Array(n * 4).fill(255), taken: new Uint8Array(n * 4), tex: null,
    };
  }

  /** Which neighbours see each other, from the solids of the world, for the cells i0..k1. */
  _gridWalls(world, i0, j0, k0, i1, j1, k1) {
    const G = this._grid, { nx, ny, nz, sx, sy, sz, lo, open } = G;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) open.fill(63, (k * ny + j) * nx + i0, (k * ny + j) * nx + i1 + 1);
    if (!world || !world.box) return;
    const b = world.box, fl = world.flags;
    const cut = (a0, a1, b0, b1, c0, c1, bit, step) => {
      a0 = Math.max(a0, i0); a1 = Math.min(a1, i1); b0 = Math.max(b0, j0); b1 = Math.min(b1, j1); c0 = Math.max(c0, k0); c1 = Math.min(c1, k1);
      for (let k = c0; k <= c1; k++) for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
        const c = (k * ny + j) * nx + i;
        if (bit === 64) open[c] |= 64; else open[c] &= ~bit;
      }
    };
    for (let q = 0, o = 0; q < world.count; q++, o += 6) {
      if (!(fl[q] & 4)) continue;
      const x0 = (b[o] - lo[0]) / sx, y0 = (b[o + 1] - lo[1]) / sy, z0 = (b[o + 2] - lo[2]) / sz, x1 = (b[o + 3] - lo[0]) / sx, y1 = (b[o + 4] - lo[1]) / sy, z1 = (b[o + 5] - lo[2]) / sz;
      if (x1 < i0 - 1 || y1 < j0 - 1 || z1 < k0 - 1 || x0 > i1 + 2 || y0 > j1 + 2 || z0 > k1 + 2) continue;
      // Cells whose middle lies inside the extent of the box, per axis; and links that cross it.
      const a0 = Math.ceil(x0 - 0.5), a1 = Math.floor(x1 - 0.5), b0 = Math.ceil(y0 - 0.5), b1 = Math.floor(y1 - 0.5), c0 = Math.ceil(z0 - 0.5), c1 = Math.floor(z1 - 0.5);
      cut(a0, a1, b0, b1, c0, c1, 64);
      const X = Math.ceil(x0 - 1.5), Y = Math.ceil(y0 - 1.5), Z = Math.ceil(z0 - 1.5);
      cut(X, a1, b0, b1, c0, c1, 2); cut(X + 1, a1 + 1, b0, b1, c0, c1, 1);
      cut(a0, a1, Y, b1, c0, c1, 8); cut(a0, a1, Y + 1, b1 + 1, c0, c1, 4);
      cut(a0, a1, b0, b1, Z, c1, 32); cut(a0, a1, b0, b1, Z + 1, c1 + 1, 16);
    }
  }

  /** Spreads what surfaces throw back (S) through open neighbours of a block of cells; E gets the result. */
  _spread(E, S, w, h, d, off, turns, keep) {
    const G = this._grid, open = G.open, gx = G.nx, gxy = G.nx * G.ny, wh = w * h, k6 = keep / 6, over = 1.45, back = 0.62;
    for (let t = 0; t < turns; t++) {
      const rev = t & 1;
      for (let kk = 0; kk < d; kk++) for (let jj = 0; jj < h; jj++) {
        const k = rev ? d - 1 - kk : kk, j = rev ? h - 1 - jj : jj, row = (k * h + j) * w, g0 = off + k * gxy + j * gx;
        for (let ii = 0; ii < w; ii++) {
          const i = rev ? w - 1 - ii : ii, c = row + i, o = open[g0 + i];
          if (o & 64) continue;
          const e = E[c], m = e * back;
          let s = o & 1 ? (i > 0 ? E[c - 1] : 0) : m;
          s += o & 2 ? (i < w - 1 ? E[c + 1] : 0) : m;
          s += o & 4 ? (j > 0 ? E[c - w] : 0) : m;
          s += o & 8 ? (j < h - 1 ? E[c + w] : 0) : m;
          s += o & 16 ? (k > 0 ? E[c - wh] : 0) : m;
          s += o & 32 ? (k < d - 1 ? E[c + wh] : 0) : m;
          E[c] = Math.max(0, e + (S[c] + s * k6 - e) * over);
        }
      }
    }
  }

  /** Direct and thrown back light of one lamp, in steps. With `near` (boxes) only rays that pass by them are cast again. */
  * _lampLight(K, world, near = null) {
    const G = this._grid, { nx, ny, sx, sy, sz, lo, open, alb } = G, { w, h, d, D, off } = K, R2 = K.R * K.R, S = this._tmpS, E = this._tmpE;
    let tr = 0, tg = 0, tb = 0;
    S.fill(0, 0, w * h * d);
    for (let k = 0, c = 0; k < d; k++) { if (near && k % 5 === 4) yield; for (let j = 0; j < h; j++) for (let i = 0; i < w; i++, c++) {
      const g = off + (k * ny + j) * nx + i, x = lo[0] + (K.i0 + i + 0.5) * sx, y = lo[1] + (K.j0 + j + 0.5) * sy, z = lo[2] + (K.k0 + k + 0.5) * sz;
      const dx = K.x - x, dy = K.y - y, dz = K.z - z, q = dx * dx + dy * dy + dz * dz;
      if (q >= R2) { D[c] = 0; continue; }
      const o = open[g];
      if (!near || near.some((b) => this._crosses(b, x, y, z, dx, dy, dz))) {
        const f = 1 - q / R2, a = f * f * KEY_POWER * K.I / (q + 1.6), dist = Math.sqrt(q);
        let ok = a > 0.004 && !(o & 64);
        // Stop short of the lamp so its own housing does not count as an obstacle.
        if (ok && dist > 0.4 && world && world.losClear) { const t = (dist - 0.3) / dist; ok = world.losClear(x, y, z, x + dx * t, y + dy * t, z + dz * t); }
        D[c] = ok ? a : 0;
      }
      const a = D[c];
      if (a <= 0 || (o & 63) === 63) continue;
      const inv = 1 / Math.sqrt(q + 1e-4);
      let e = 0;
      if (!(o & 1) && dx > 0) e += dx; if (!(o & 2) && dx < 0) e -= dx; if (!(o & 4) && dy > 0) e += dy; if (!(o & 8) && dy < 0) e -= dy; if (!(o & 16) && dz > 0) e += dz; if (!(o & 32) && dz < 0) e -= dz;
      e *= inv * Math.min(a, 1.5);
      const r = alb[g * 3], gr = alb[g * 3 + 1], b = alb[g * 3 + 2];
      S[c] = e * (0.35 * r + 0.5 * gr + 0.15 * b); tr += e * r; tg += e * gr; tb += e * b;
    } }
    const m = Math.max(1e-6, 0.35 * tr + 0.5 * tg + 0.15 * tb);
    K.br = K.r * tr / m; K.bg = K.g * tg / m; K.bb = K.b * tb / m;
    E.fill(0, 0, w * h * d);
    if (near) yield;
    for (let t = 0; t < 6; t++) { this._spread(E, S, w, h, d, off, 2, 0.985); if (near) yield; }
    const B = K.B, fade = 1 / R2;
    for (let c = 0; c < w * h * d; c++) B[c] = E[c] * THROWN;
    // The light must be gone where the block of the lamp ends.
    for (let k = 0, c = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++, c++) {
      const x = (Math.min(i, w - 1 - i) + 0.5) * sx, y = (Math.min(j, h - 1 - j) + 0.5) * sy, z = (Math.min(k, d - 1 - k) + 0.5) * sz;
      B[c] *= Math.min(1, x * 0.8, z * 0.8, K.cutY ? 1 : y * 1.2);
    }
  }
  /** Does the line from (x, y, z) along (dx, dy, dz) touch the box? */
  _crosses(b, x, y, z, dx, dy, dz) {
    let a = 0, e = 1;
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? x : k === 1 ? y : z, v = k === 0 ? dx : k === 1 ? dy : dz, lo = b.min[k] - 0.1, hi = b.max[k] + 0.1;
      if (Math.abs(v) < 1e-9) { if (p < lo || p > hi) return false; continue; }
      let t0 = (lo - p) / v, t1 = (hi - p) / v; if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > a) a = t0; if (t1 < e) e = t1;
      if (a > e) return false;
    }
    return true;
  }

  /** Cells a lamp may colour: what it lights and one more all round, as far as the texture filter carries. */
  _reachOf(K, both) {
    const { w, h, d, D, B } = K, M = this._tmpM;
    M.fill(0, 0, w * h * d);
    for (let k = 0, c = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++, c++) {
      const v = Math.max(D[c], both ? B[c] : 0);
      if (v < 0.004) continue;
      const a0 = i ? -1 : 0, a1 = i < w - 1 ? 1 : 0;
      for (let z = k ? -1 : 0; z <= (k < d - 1 ? 1 : 0); z++) for (let y = j ? -1 : 0; y <= (j < h - 1 ? 1 : 0); y++) for (let a = a0; a <= a1; a++) {
        const q = c + (z * h + y) * w + a; if (v > M[q]) M[q] = v;
      }
    }
    return M;
  }

  /** Writes the row of a dying lamp and its strengths into the shared volumes, and the lists of the key lamps. */
  _enter(K, choose) {
    const G = this._grid, { nx, ny } = G, { w, h, d, D, B, off } = K, enc = (v) => 255 * Math.min(1, Math.sqrt(v * 0.5));
    if (K.row >= 0) {
      const M = this._reachOf(K, true), T = G.taken;
      if (choose) {
        let least = Infinity;
        for (let s = 0; s < 4; s++) {
          let clash = 0;
          for (let k = 0, c = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0, g = off + (k * ny + j) * nx; i < w; i++, c++, g++) if (M[c] > 0 && T[g * 4 + s]) clash += M[c];
          if (clash < least) { least = clash; K.slot = s; }
        }
        K.clash = least;
      }
      const s = K.slot, id = K.row + 1;
      for (let k = 0, c = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0, g = off + (k * ny + j) * nx; i < w; i++, c++, g++) {
        const o = g * 4 + s;
        if (T[o] === id) { T[o] = 0; G.FA[o] = G.FB[o] = 0; }
        if (!(M[c] > 0)) continue;
        // Averaged with its open neighbours, so that the edges of shadows are soft here too.
        const m = this._mean(D, c, i, j, k, w, h, d, G.open[g]), a = enc(Math.min(1.3, m / (1 + 0.45 * m)) + B[c]);
        if (T[o] && G.FA[o] >= a) continue;
        T[o] = id; G.id[o] = K.row; G.FA[o] = a; G.FB[o] = enc(B[c] + (K.key < 0 ? m : 0));
      }
    }
    if (K.key >= 0) {
      const M = this._reachOf(K, false), id = K.key, L = G.keys, Q = G.keyHow;
      for (let k = 0, c = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0, g = (off + (k * ny + j) * nx) * 4; i < w; i++, c++, g += 4) {
        let e = 0;
        for (; e < 4 && L[g + e] !== id; e++);
        if (e < 4) { for (; e < 3; e++) { L[g + e] = L[g + e + 1]; Q[g + e] = Q[g + e + 1]; } L[g + 3] = 255; Q[g + 3] = 0; }
        if (!(M[c] > 0)) continue;
        for (e = 0; e < 4 && L[g + e] !== 255; e++);
        if (e === 4) { this._crowd++; e = 0; for (let q = 1; q < 4; q++) if (Q[g + q] < Q[g + e]) e = q; if (Q[g + e] >= M[c]) continue; this._crowdMax = Math.max(this._crowdMax, Q[g + e]); }
        L[g + e] = id; Q[g + e] = M[c];
      }
    }
  }
  _mean(D, c, i, j, k, w, h, d, o) {
    let s = D[c] * 2, n = 2;
    if (o & 1 && i > 0) { s += D[c - 1]; n++; } if (o & 2 && i < w - 1) { s += D[c + 1]; n++; }
    if (o & 4 && j > 0) { s += D[c - w]; n++; } if (o & 8 && j < h - 1) { s += D[c + w]; n++; }
    if (o & 16 && k > 0) { s += D[c - w * h]; n++; } if (o & 32 && k < d - 1) { s += D[c + w * h]; n++; }
    return s / n;
  }

  /** Lays the light of all lamps together for the cells i0..k1. */
  _compose(i0, j0, k0, i1, j1, k1) {
    const G = this._grid, { nx, ny, nz, sumA, sumB, from, sun, sky, A, B, dir, open } = G, flick = sketch.uFlick.value;
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
      const a = (k * ny + j) * nx + i0, b = a + i1 - i0 + 1;
      sumA.fill(0, a * 3, b * 3); sumB.fill(0, a * 3, b * 3); from.fill(0, a * 4, b * 4);
    }
    for (const K of this._lamps) {
      const a0 = Math.max(i0, K.i0), a1 = Math.min(i1, K.i0 + K.w - 1), b0 = Math.max(j0, K.j0), b1 = Math.min(j1, K.j0 + K.h - 1), c0 = Math.max(k0, K.k0), c1 = Math.min(k1, K.k0 + K.d - 1);
      const steady = K.row < 0, direct = K.key < 0;
      for (let k = c0; k <= c1; k++) for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
        const c = ((k - K.k0) * K.h + j - K.j0) * K.w + i - K.i0, b = K.B[c], raw = K.D[c];
        if (b <= 0 && raw <= 0) continue;
        const g = (k * ny + j) * nx + i, o = g * 3;
        if (steady) {
          const m = this._mean(K.D, c, i - K.i0, j - K.j0, k - K.k0, K.w, K.h, K.d, open[g]), a = Math.min(1.3, m / (1 + 0.45 * m));
          sumA[o] += K.r * a + K.br * b; sumA[o + 1] += K.g * a + K.bg * b; sumA[o + 2] += K.b * a + K.bb * b;
          const e = direct ? a : 0;
          sumB[o] += K.r * e + K.br * b; sumB[o + 1] += K.g * e + K.bg * b; sumB[o + 2] += K.b * e + K.bb * b;
        }
        if (raw > 0) {
          const x = K.x - (G.lo[0] + (i + 0.5) * G.sx), y = K.y - (G.lo[1] + (j + 0.5) * G.sy), z = K.z - (G.lo[2] + (k + 0.5) * G.sz), v = raw / Math.sqrt(x * x + y * y + z * z + 0.01), q = g * 4;
          from[q] += x * v; from[q + 1] += y * v; from[q + 2] += z * v; from[q + 3] += raw;
        }
        from[(g << 2) + 3] += b;
      }
    }
    const enc = (v) => 255 * Math.min(1, Math.sqrt(v * 0.5));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const g = (k * ny + j) * nx + i, o = g * 3, q = g * 4;
      A[q] = enc(sumA[o] + sun[o]); A[q + 1] = enc(sumA[o + 1] + sun[o + 1]); A[q + 2] = enc(sumA[o + 2] + sun[o + 2]);
      B[q] = enc(sumB[o] + sun[o]); B[q + 1] = enc(sumB[o + 1] + sun[o + 1]); B[q + 2] = enc(sumB[o + 2] + sun[o + 2]);
      A[q + 3] = B[q + 3] = 255 * Math.min(1, sky[g]);
      const f = 127.5 / Math.max(0.02, from[q + 3] + 0.5 * (sun[o] + sun[o + 1]));
      dir[q] = 127.5 + from[q] * f; dir[q + 1] = 127.5 + from[q + 1] * f; dir[q + 2] = 127.5 + from[q + 2] * f; dir[q + 3] = 255;
    }
    // Cells inside walls and furniture lend their value from the open ones around them.
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const g = (k * ny + j) * nx + i;
      if (!(open[g] & 64)) continue;
      // Sky is only what every side of them sees, or it would leak in along the ceiling.
      let n = 0, less = 255; const s = this._tmp20.fill(0), low = this._tmp6.fill(255);
      for (let z = k ? -1 : 0; z <= (k < nz - 1 ? 1 : 0); z++) for (let y = j ? -1 : 0; y <= (j < ny - 1 ? 1 : 0); y++) for (let x = i ? -1 : 0; x <= (i < nx - 1 ? 1 : 0); x++) {
        const p = g + (z * ny + y) * nx + x;
        if (open[p] & 64) continue;
        n++; if (A[p * 4 + 3] < less) less = A[p * 4 + 3];
        for (let e = 0; e < 3; e++) { if (A[p * 4 + e] < low[e]) low[e] = A[p * 4 + e]; if (B[p * 4 + e] < low[3 + e]) low[3 + e] = B[p * 4 + e]; }
        for (let e = 0; e < 4; e++) { s[e] += A[p * 4 + e]; s[4 + e] += B[p * 4 + e]; s[8 + e] += dir[p * 4 + e]; }
      }
      if (!n) continue;
      // Of two sides that differ much the darker one counts for more: a dim edge looks like a corner, a bright one like a leak.
      for (let e = 0; e < 3; e++) { A[g * 4 + e] = low[e] * 0.65 + s[e] / n * 0.35; B[g * 4 + e] = low[3 + e] * 0.65 + s[4 + e] / n * 0.35; dir[g * 4 + e] = s[8 + e] / n; }
      A[g * 4 + 3] = B[g * 4 + 3] = less;
    }
  }

  _bakeLight(lamps, indoor, world) {
    const G = this._grid, { nx, ny, nz, n, sx, sy, sz, lo, hi, open, alb, albW, sky, sun } = G, t0 = performance.now();
    this._gridWalls(world, 0, 0, 0, nx - 1, ny - 1, nz - 1);
    // What the surfaces of a cell are painted with: pale grey until something better is known.
    for (let c = 0; c < n; c++) { const w = albW[c], k = w > 0.02 ? 1 / (w * 255) : 0; for (let e = 0; e < 3; e++) alb[c * 3 + e] = k ? alb[c * 3 + e] * k : 0.5; }

    const clear = world && world.losClear ? (ax, ay, az, bx, by, bz) => world.losClear(ax, ay, az, bx, by, bz) : () => true;
    const inRoom = (x, y, z) => {
      for (let q = 0; q < indoor.length; q++) { const a = indoor[q].min, b = indoor[q].max; if (x >= a[0] && x <= b[0] && y >= a[1] && y <= b[1] && z >= a[2] && z <= b[2]) return true; }
      return false;
    };
    const top = hi[1] + 2, span = Math.max(4, hi[1] - lo[1] + 4), sd = sketch.uSunDir.value, ss = sketch.uSunStrength.value, sc = sketch.uSunColor.value, dark = sketch.uDark.value;
    const T = new Float32Array(n), E = new Float32Array(n), S = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) {
      const o = open[c];
      if (o & 64) continue;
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
      T[c] = v;
      // Sun or moon on the surfaces of this cell.
      if (ss > 0 && (o & 63) !== 63) {
        let e = 0;
        if (!(o & 1) && sd.x > 0) e += sd.x; if (!(o & 2) && sd.x < 0) e -= sd.x; if (!(o & 4) && sd.y > 0) e += sd.y; if (!(o & 16) && sd.z > 0) e += sd.z; if (!(o & 32) && sd.z < 0) e -= sd.z;
        if (e > 0.05 && clear(x, y, z, x + sd.x * 60, y + sd.y * 60, z + sd.z * 60)) { e *= ss; S[0][c] = e * alb[c * 3] * sc.x; S[1][c] = e * alb[c * 3 + 1] * sc.y; S[2][c] = e * alb[c * 3 + 2] * sc.z; }
      }
    }
    const t1 = performance.now();
    if (ss > 0) for (let e = 0; e < 3; e++) { E.fill(0); this._spread(E, S[e], nx, ny, nz, 0, 12, 0.985); const k = THROWN * (0.45 + 1.6 * dark); for (let c = 0; c < n; c++) sun[c * 3 + e] = E[c] * k * (1 - 0.88 * Math.min(1, T[c] * 2)); }   // rooms need it, under the open sky it only washes shadows out
    // Daylight creeps in from windows and doorways, less with every step.
    for (let c = 0; c < n; c++) E[c] = T[c];
    for (let t = 0; t < 4; t++) for (let q = 0; q < n; q++) {
      const c = t & 1 ? n - 1 - q : q, o = open[c];
      if (o & 64) continue;
      let s = 0, m = 0;
      if (o & 1 && c >= 1) { s += E[c - 1]; m++; } if (o & 2 && c < n - 1) { s += E[c + 1]; m++; } if (o & 4 && c >= nx) { s += E[c - nx]; m++; } if (o & 8 && c < n - nx) { s += E[c + nx]; m++; }
      if (o & 16 && c >= nx * ny) { s += E[c - nx * ny]; m++; } if (o & 32 && c < n - nx * ny) { s += E[c + nx * ny]; m++; }
      if (m) { s /= m; E[c] = T[c] < s ? T[c] * 0.35 + s * 0.55 : T[c] * 0.6 + s * 0.4; if (E[c] < T[c] * 0.6) E[c] = T[c] * 0.6; }
    }
    sky.set(E);
    const t2 = performance.now();

    // ---- lamps
    const col = new THREE.Color(), axes = this._axes || [];
    this._lamps = [];
    let most = 1, row = 0;
    for (let q = 0; q < lamps.length; q++) {
      const L = lamps[q], R = num(L.radius, 6) * 1.12;
      if (Array.isArray(L.color)) col.setRGB(L.color[0], L.color[1], L.color[2]);
      else { col.set(L.color === undefined ? 0xfff0d0 : L.color); col.convertLinearToSRGB(); }
      const i0 = clamp(Math.floor((L.x - R - lo[0]) / sx), 0, nx - 1), i1 = clamp(Math.floor((L.x + R - lo[0]) / sx), 0, nx - 1);
      const j0 = clamp(Math.floor((L.y - R - lo[1]) / sy), 0, ny - 1), j1 = clamp(Math.floor((L.y + R - lo[1]) / sy), 0, ny - 1);
      const k0 = clamp(Math.floor((L.z - R - lo[2]) / sz), 0, nz - 1), k1 = clamp(Math.floor((L.z + R - lo[2]) / sz), 0, nz - 1);
      const w = i1 - i0 + 1, h = j1 - j0 + 1, d = k1 - k0 + 1, m = w * h * d;
      if (m > most) most = m;
      const K = { lamp: q, x: L.x, y: L.y, z: L.z, R, I: num(L.intensity, 1) * (0.50 + 0.50 * dark), kind: L.kind, r: col.r, g: col.g, b: col.b, br: 0, bg: 0, bb: 0, i0, j0, k0, w, h, d, off: (k0 * ny + j0) * nx + i0, cutY: false,
        D: new Float32Array(m), B: new Float32Array(m), row: -1, flicker: L.flicker || 0, slot: 0, clash: 0, key: -1, axis: axes[q] || null, tall: false };
      if (K.flicker > 0 && row < MAX_FLICKER) K.row = row++;
      if (world && q < MAX_KEYS) K.key = q;
      if (world && world.raycast) K.tall = !world.raycast(L.x, L.y, L.z, 0, -1, 0, 1.1, this._hit, 'walk');
      this._lamps.push(K);
    }
    this._tmpS = new Float32Array(most); this._tmpE = new Float32Array(most); this._tmpM = new Float32Array(most); this._tmp20 = new Float32Array(12); this._tmp6 = new Float32Array(6);
    this._crowd = 0; this._crowdMax = 0;
    for (const K of this._lamps) { this._lampLight(K, world).next(); this._enter(K, true); }
    const t3 = performance.now();
    this._compose(0, 0, 0, nx - 1, ny - 1, nz - 1);

    const volume = (data, filter) => {
      const t = new THREE.Data3DTexture(data, nx, ny, nz);
      t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
      t.minFilter = t.magFilter = filter;
      t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
      return t;
    };
    const lin = THREE.LinearFilter, near = THREE.NearestFilter, weak = row > 0;
    G.tex = { A: volume(G.A, lin), B: volume(G.B, lin), dir: volume(G.dir, lin), keys: volume(G.keys, near), FA: weak ? volume(G.FA, lin) : voidVolume, FB: weak ? volume(G.FB, lin) : voidVolume, id: weak ? volume(G.id, near) : voidVolume };
    this._weak = weak ? this._lamps.filter((K) => K.row >= 0) : null;
    this._vol = { data: G.A, nx, ny, nz };
    sketch.uVolMin.value.set(lo[0], lo[1], lo[2]);
    sketch.uVolInv.value.set(1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1]), 1 / (hi[2] - lo[2]));
    sketch.uGridN.value.set(nx, ny, nz);

    // ---- key lamps: a table for the shaders
    const kt = this.keyTable.image.data; kt.fill(0);
    for (const K of this._lamps) {
      if (K.key < 0) continue;
      const put = (y, a, b, c, d) => { const o = (y * MAX_KEYS + K.key) * 4; kt[o] = a; kt[o + 1] = b; kt[o + 2] = c; kt[o + 3] = d; };
      const tube = K.kind === 'tube', ax = K.axis;
      put(0, K.x, K.y, K.z, K.R); put(1, K.r * K.I, K.g * K.I, K.b * K.I, K.row);
      // Half the tube along x and z; from where on things may stand in its way, sideways and upwards.
      K.near = tube ? 0.62 : K.kind === 'wall' ? 0.13 : 0.08; K.nearUp = tube ? 0.14 : K.kind === 'wall' ? 0.13 : 0.09;
      put(2, tube && ax ? ax[0] : 0, tube && ax ? ax[1] : 0, K.near, K.nearUp);
      this._keys.push(K); this._keyDirty.push(K);
    }
    this.keyTable.needsUpdate = true;
    this.stats.bake = { ms: Math.round(performance.now() - t0), rays: Math.round(t1 - t0), sky: Math.round(t2 - t1), lamps: Math.round(t3 - t2), cells: n, crowd: this._crowd, crowdMax: this._crowdMax, clash: this._lamps.reduce((a, K) => Math.max(a, K.clash), 0) };
  }

  /** Puts the volumes that the present quality needs in front of the shaders. */
  _bindLight() {
    const G = this._grid, t = G && G.tex, low = this.tier === 0;
    sketch.uVol.value = t ? t.A : voidVolume; sketch.uFlickVol.value = t ? t.FA : voidVolume; sketch.uFlickId.value = t ? t.id : voidVolume;
    sketch.uBase.value = t ? (low ? t.A : t.B) : voidVolume; sketch.uBaseF.value = t ? (low ? t.FA : t.FB) : voidVolume;
    sketch.uAux.value = t ? (low ? t.dir : t.keys) : low ? voidVolume : this._noKeys;
    sketch.uFlickOn.value = t && this._weak ? 1 : 0;
  }
  _dropVolumes() {
    const t = this._grid && this._grid.tex;
    if (t) for (const k in t) if (t[k] !== voidVolume) t[k].dispose();
    this._grid = null; this._weak = null; this._lamps = [];
    this._bindLight();
  }

  /** How bright every dying lamp is at this moment of the match. */
  _flicker(time) {
    const list = this._weak, T = sketch.uFlick.value, U = sketch.uFlickS.value, calm = clamp01((1 - this._soft) / 0.45), low = this.tier === 0;
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const K = list[i], k = lampLevel(K.lamp, K.flicker, time, calm), o = K.row * 4;
      T[o] = K.r * k; T[o + 1] = K.g * k; T[o + 2] = K.b * k; T[o + 3] = k;
      U[o] = (low ? K.r : K.br) * k; U[o + 1] = (low ? K.g : K.bg) * k; U[o + 2] = (low ? K.b : K.bb) * k; U[o + 3] = k;
      K.level = k;
    }
  }

  // ---------------------------------------------------------------- shadows of lamps

  _needKeys(unit) {
    if (this._keyUnit >= unit && this._keyRows * 2 >= this._keys.length) return;
    unit = Math.max(unit, this._keyUnit);
    if (this.keyMap) this.keyMap.dispose();
    this._keyUnit = unit;
    const rows = MAX_KEYS / 2;
    // Two lamps side by side with six views each. Maps with few lamps need no more than they use.
    this._keyRows = clamp(Math.ceil(Math.max(this._keys.length, 1) / 2), 1, rows);
    const t = this.keyMap = depthTarget(unit * 12, unit * this._keyRows, false);
    t.scissorTest = true;
    this._clearDepth(t);
    sketch.uKeyMap.value = t.depthTexture;
    sketch.uKeyCfg.value.set(1 / 12, 1 / this._keyRows);
    this._keyDirty.length = 0;
    for (const K of this._keys) this._keyDirty.push(K);
  }
  _keyShadow(K) {
    const cam = this.faceCam, U = this._keyUnit, x0 = (K.key & 1) * 6, y0 = K.key >> 1, auto = this.scene.matrixWorldAutoUpdate;
    this.scene.matrixWorldAutoUpdate = false;
    cam.layers.disable(LAYER_DYNAMIC); cam.layers.enable(LAYER_PLUG);
    for (let f = 0; f < 6; f++) { this._aimFace(cam, f, K.x, K.y, K.z, f === 2 ? K.nearUp : K.near, K.R); this._tile(cam, (x0 + f) * U, y0 * U, U, false, this.keyMap); }
    cam.layers.enable(LAYER_DYNAMIC); cam.layers.disable(LAYER_PLUG);
    this.scene.matrixWorldAutoUpdate = auto;
  }

  /** Lamps near the camera also throw the shadows of figures: a wide view straight down, drawn anew every frame. */
  _figureShadows(dt) {
    const max = TIERS[this.tier].figures, S = this._keyDyn, U = sketch.uKeyDyn.value, c = this.camera.position, e = this.camera.matrixWorld.elements;
    if (!max || !this._keys.length || !this.keyMap) { for (const s of S) s.w = 0; U.fill(-1); return false; }
    for (const s of S) s.next = null;
    for (let q = 0; q < max; q++) {
      let best = null, most = 0;
      for (const K of this._keys) {
        if (!K.tall || (K.row >= 0 && K.level < 0.05) || S[0].next === K || S[1].next === K || S[2].next === K) continue;
        const x = K.x - c.x, y = K.y - c.y, z = K.z - c.z, d = Math.sqrt(x * x + y * y + z * z);
        if (d > 19 || Math.abs(y) > 5.5) continue;
        const ahead = -(x * e[8] + y * e[9] + z * e[10]);
        if (ahead < -K.R * 0.8) continue;
        const now = S[0].key === K || S[1].key === K || S[2].key === K, v = K.I * (now ? 1.35 : 1) / (3 + d) * (ahead < 0 ? 0.6 : 1);
        if (v > most) { most = v; best = K; }
      }
      if (best) S[q].next = best;
    }
    // Whoever keeps its lamp keeps its place; a new one fades in.
    for (const s of S) { let keep = false; for (const t of S) if (t.next && t.next === s.key) { keep = true; t.next = null; } s.keep = keep; if (!keep) s.w = Math.max(0, s.w - dt * 5); }
    let any = false;
    for (let i = 0; i < KEY_DYN; i++) {
      const s = S[i];
      if (!s.keep && s.w <= 0) { s.key = null; for (const t of S) if (t.next) { s.key = t.next; t.next = null; s.keep = true; break; } }
      const o = i * 4;
      if (!s.key) { U[o] = -1; U[o + 1] = 0; continue; }
      if (s.keep) s.w = Math.min(1, s.w + dt * 5);
      const K = s.key, cam = this.downCam;
      if (cam.far !== K.R + 1) { cam.far = K.R + 1; cam.updateProjectionMatrix(); }
      const m = cam.matrixWorld.elements;
      m[12] = K.x; m[13] = K.y; m[14] = K.z; cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      const size = this._unit * 2;
      this._tile(cam, i * size, this._unit * 4, size, false, this.torch);
      U[o] = K.key; U[o + 1] = s.w; U[o + 2] = i; U[o + 3] = cam.near;
      any = true;
    }
    return any;
  }

  // ---------------------------------------------------------------- doors

  /**
   * A door has opened or closed. Call it once when the swing starts and once when it ends, AFTER its collider in
   * `world` has been switched; anything in between is optional. index: any number that names the door; box: {min:[x,y,z],
   * max:[x,y,z]} of the leaf when shut (or the whole sweep); open: true / false. Light and shadows round the door catch
   * up within some frames, about a millisecond of work in each.
   * The leaf itself: a Mesh with sketchMaterial('object') and mesh.userData.staticShadow = true, in the scene (or in
   * map.group) before bakeShadows(); do not enable layer 2 on it. Torches and flashes see it move by themselves.
   */
  setDoor(index, box, open) { this.invalidateShadows(box); }

  /** Something static changed inside the box {min, max}: its shadows and the light around it are renewed bit by bit. */
  invalidateShadows(box) {
    if (!this._grid || !this._grid.tex || !box) return;
    const get = (v, i) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[i] : i === 0 ? v.x : i === 1 ? v.y : v.z), a = box.min, b = box.max;
    // The same door twice before its turn has come: once is enough.
    for (const d of this._doors) if (Math.abs(d.min[0] - get(a, 0)) + Math.abs(d.min[1] - get(a, 1)) + Math.abs(d.min[2] - get(a, 2)) < 0.01) return;
    const door = { min: [get(a, 0), get(a, 1), get(a, 2)], max: [get(b, 0), get(b, 1), get(b, 2)] };
    this._doors.push(door);
    // The sharp shadows come first: they are what one sees while the door moves.
    for (const K of this._keys) {
      let q = 0;
      for (let k = 0; k < 3; k++) { const p = k === 0 ? K.x : k === 1 ? K.y : K.z, v = p < door.min[k] ? door.min[k] - p : p > door.max[k] ? p - door.max[k] : 0; q += v * v; }
      if (q < K.R * K.R && this._keyDirty.indexOf(K) < 0) this._keyDirty.push(K);
    }
  }

  /** The work that doors leave behind, in small steps, for all that wait at the same time. */
  * _renew(doors) {
    const G = this._grid, W = this._world, { nx, ny, nz, sx, sy, sz, lo, open } = G, moved = [];
    const at = (v, k, s, n, r) => clamp(Math.floor((v - lo[k]) / s) + r, 0, n - 1);
    for (const door of doors) {
      const a0 = at(door.min[0], 0, sx, nx, -2), b0 = at(door.min[1], 1, sy, ny, -2), c0 = at(door.min[2], 2, sz, nz, -2), a1 = at(door.max[0], 0, sx, nx, 2), b1 = at(door.max[1], 1, sy, ny, 2), c1 = at(door.max[2], 2, sz, nz, 2);
      const sum = () => { let s = 0; for (let k = c0; k <= c1; k++) for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) s = (Math.imul(s, 31) + open[(k * ny + j) * nx + i]) | 0; return s; };
      const was = sum(); this._gridWalls(W, a0, b0, c0, a1, b1, c1);
      // Nothing opened or shut (a leaf that only swings further): the light in the room stays as it is.
      if (sum() !== was) moved.push(door);
      yield;
    }
    // The sun map knows leaves in every position, so it is drawn again even when no cell changed.
    if (!moved.length) { yield * this._sunDoors(doors); return; }
    const by = (K, b) => K.x > b.min[0] - K.R && K.x < b.max[0] + K.R && K.y > b.min[1] - K.R && K.y < b.max[1] + K.R && K.z > b.min[2] - K.R && K.z < b.max[2] + K.R;
    let i0 = nx, j0 = ny, k0 = nz, i1 = -1, j1 = -1, k1 = -1;
    for (const K of this._lamps) {
      const near = moved.filter((b) => by(K, b));
      if (!near.length) continue;
      yield * this._lampLight(K, W, near);
      yield;
      this._enter(K, false);
      i0 = Math.min(i0, K.i0); j0 = Math.min(j0, K.j0); k0 = Math.min(k0, K.k0); i1 = Math.max(i1, K.i0 + K.w - 1); j1 = Math.max(j1, K.j0 + K.h - 1); k1 = Math.max(k1, K.k0 + K.d - 1);
      yield;
    }
    if (i1 < 0) return;
    for (let k = k0; k <= k1; k += 2) { this._compose(i0, j0, k, i1, j1, Math.min(k1, k + 1)); yield; }
    // One volume per frame goes to the graphics card.
    for (const k of this.tier === 0 ? ['A', 'dir', 'FA', 'id'] : ['keys', 'B', 'FB', 'id', 'A', 'FA']) if (G.tex[k] !== voidVolume) { G.tex[k].needsUpdate = true; yield 1; }
    if (this.tier === 0) for (const k of ['keys', 'B', 'FB']) { if (G.tex[k] !== voidVolume) G.tex[k].needsUpdate = true; } else G.tex.dir.needsUpdate = true;
    yield * this._sunDoors(doors);
  }
  /** Draws the sun maps again if sun or moon falls on one of these doors. */
  * _sunDoors(doors) {
    const s = sketch.uSunDir.value, W = this._world;
    if (!(sketch.uSunStrength.value > 0) || !this._bake) return;
    for (const b of doors) {
      const x = (b.min[0] + b.max[0]) / 2, y = (b.min[1] + b.max[1]) / 2, z = (b.min[2] + b.max[2]) / 2;
      for (let q = 0; q < 4; q++) {
        const X = x + (q === 0 ? 0.6 : q === 1 ? -0.6 : 0), Z = z + (q === 2 ? 0.6 : q === 3 ? -0.6 : 0);
        if (W.losClear(X, y, Z, X + s.x * 60, y + s.y * 60, Z + s.z * 60)) { yield 1; this._sunAgain(); return; }
      }
    }
  }
  _catchUp() {
    // At most one lamp per frame gets its shadows drawn again.
    if (this._keyDirty.length && this.keyMap) { 
      // The nearest lamp first.
      const c = this.camera.position, L = this._keyDirty;
      let best = 0, least = Infinity;
      for (let i = 0; i < L.length; i++) { const K = L[i], d = (K.x - c.x) ** 2 + (K.y - c.y) ** 2 * 4 + (K.z - c.z) ** 2; if (d < least) { least = d; best = i; } }
      const K = L[best]; L[best] = L[L.length - 1]; L.pop();
      this._keyShadow(K); this.gl.setRenderTarget(null);
    }
    if (!this._work) { if (!this._doors.length) return; this._work = this._renew(this._doors.splice(0)); }
    const t = performance.now();
    do {
      const r = this._work.next();
      if (r.done) { this._work = null; break; }
      if (r.value) break;
    } while (performance.now() - t < 1.0);
  }

  /** Dying lamps of a map, each with a row in uFlick. */
  _pickDying(lamps) {
    const out = [];
    for (let q = 0; q < lamps.length && out.length < MAX_FLICKER; q++) if (lamps[q].flicker > 0) out.push({ lamp: q, row: out.length });
    return out;
  }

  /**
   * Writes into the spare fourth byte of the vertex colours what each drawn patch is made of: the solid right behind
   * it knows. Code = layer of grainTexture * 2 + 1 if the longer side of the patch stands upright in its plane.
   */
  _tagSurfaces(group, world, lamps, dark) {
    const weak = this._pickDying(lamps), glass = [], G = this._grid, span = lamps.map(() => null);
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
        if (G && !far && (u1 - u0) * (v1 - v0) > 0.03) {
          // What colour the surfaces round each cell of the light volume have.
          const w = u1 - u0, h = v1 - v0, cr = c[a * 4], cg = c[a * 4 + 1], cb = c[a * 4 + 2], N = Math.min(40, Math.ceil(w / 0.45)), M = Math.min(40, Math.ceil(h / 0.45)), ar = w * h / (N * M), s = 1 / (hi - lo + 1);
          const X = x * s + dx[12] + nx * 0.2, Y = y * s + dx[13] + ny * 0.2, Z = z * s + dx[14] + nz * 0.2, ox = dx[12] + nx * 0.2, oy = dx[13] + ny * 0.2, oz = dx[14] + nz * 0.2;
          for (let q = 0; q < N; q++) for (let e = 0; e < M; e++) {
            const u = u0 + (q + 0.5) * w / N, v = v0 + (e + 0.5) * h / M;
            const i = Math.floor(((sideX ? X : u + ox) - G.lo[0]) / G.sx), j = Math.floor(((flat ? Y : v + oy) - G.lo[1]) / G.sy), k = Math.floor(((flat ? v + oz : sideX ? u + oz : Z) - G.lo[2]) / G.sz);
            if (i < 0 || j < 0 || k < 0 || i >= G.nx || j >= G.ny || k >= G.nz) continue;
            const g = (k * G.ny + j) * G.nx + i;
            G.albW[g] += ar; G.alb[g * 3] += cr * ar; G.alb[g * 3 + 1] += cg * ar; G.alb[g * 3 + 2] += cb * ar;
          }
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
        if (r > 245 && gr > 235 && b > 150 && b < 215) for (let e = 0; e < lamps.length; e++) {
          const L = lamps[e];
          if (L.kind !== 'tube' || Math.abs(y - L.y) > 0.2 || Math.abs(x - L.x) > 0.8 || Math.abs(z - L.z) > 0.8) continue;
          const s = span[e] || (span[e] = [0, 0]);
          for (let k = lo; k <= hi; k++) { s[0] = Math.max(s[0], Math.abs(p[k * 3] + dx[12] - L.x)); s[1] = Math.max(s[1], Math.abs(p[k * 3 + 2] + dx[14] - L.z)); }
        }
        // The glass of a lamp: bright paint right next to one of the lights of the map.
        if (r > 245 && gr > 235 && b > 150 && b < 215) for (let e = 0; e < glass.length; e++) {
          const L = glass[e], hx = x - L.x, hy = y - L.y, hz = z - L.z;
          if (hx * hx + hy * hy + hz * hz < 0.5) { up = GLOW + L.row; break; }
        }
        for (let k = lo; k <= hi; k++) c[k * 4 + 3] = up;
      }
      col.needsUpdate = true;
    });
    // Half of each tube along x and z.
    this._axes = span.map((s) => s && (s[0] > s[1] ? [s[0], 0] : [0, s[1]]));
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

    if (this._figureShadows(this._dt)) any = true;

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

  _tile(cam, x, y, size, empty, rt = this.torch) {
    const gl = this.gl, sc = this.scene;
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
    const w = size / 6, h = size / 6;
    if (!i) { const k = 1 / (6 * Math.tan(fov * Math.PI / 360)); sketch.uSpotLens.value.set(k, k, far); }
    this._pm.set(w / 2, 0, 0, x / 6 + w / 2, 0, h / 2, 0, h / 2, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this._pm.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse).toArray(sketch.uSpotMat.value, i * 16);
    this._spReady[i] = 1;
  }

  /** One of the six views from a point, in the order of FACES. */
  _aimFace(cam, f, x, y, z, near, far) {
    if (cam.near !== near || cam.far !== far) { cam.near = near; cam.far = far; cam.updateProjectionMatrix(); }
    cam.matrixWorldAutoUpdate = false;
    const e = cam.matrixWorld.elements, F = FACES[f], rx = F[0], ry = F[1], rz = F[2], ux = F[3], uy = F[4], uz = F[5];
    e[0] = rx; e[1] = ry; e[2] = rz; e[3] = 0; e[4] = ux; e[5] = uy; e[6] = uz; e[7] = 0;
    e[8] = ry * uz - rz * uy; e[9] = rz * ux - rx * uz; e[10] = rx * uy - ry * ux; e[11] = 0; e[12] = x; e[13] = y; e[14] = z; e[15] = 1;   // backwards = right x up
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  }

  _flashShadow(row, o) {
    const p = this._pt, cam = this.faceCam, U = this._unit, R = p[o + 6], x = p[o], y = p[o + 1], z = p[o + 2];
    sketch.uPointZ.value[row * 2] = 0.05; sketch.uPointZ.value[row * 2 + 1] = R;
    this._pm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm);
    const e = cam.matrixWorld.elements;
    for (let f = 0; f < 6; f++) {
      this._aimFace(cam, f, x, y, z, 0.05, R);
      const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6], bx = e[8], by = e[9], bz = e[10];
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
      lum += 2 * (V.data[o + 1] / 255) ** 2 + 0.42 * sky * sky * sketch.uAmbient.value;
      if (this._weak) for (let q = 0; q < 4; q++) lum += 2 * (this._grid.FA[o + q] / 255) ** 2 * sketch.uFlick.value[this._grid.id[o + q] * 4 + 1];
    }
    const used = 1 - clamp01((lum + this._veil * 2 - 0.06) / 0.34);
    // Losing it takes a blink, getting it back takes the better part of ten seconds.
    this._adapt = damp(this._adapt, used, used > this._adapt ? 0.30 : 2.6, dt);
    sketch.uFloor.value = 0.021 + 0.049 * this._adapt;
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
    this._dt = dt;
    this._catchUp();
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
    const dk = sketch.uDark.value;
    VOID_COLOR[0] = u.uVoid.value.x = 0.64 - 0.61 * dk; VOID_COLOR[1] = u.uVoid.value.y = 0.64 - 0.607 * dk; VOID_COLOR[2] = u.uVoid.value.z = 0.63 - 0.594 * dk;
    c.clearBufferfv(c.COLOR, 0, VOID_COLOR);
    c.clearBufferfv(c.COLOR, 1, VOID_NORMAL);
    c.clearBufferfv(c.DEPTH, 0, FAR_DEPTH);
    c.depthRange(SPLIT, 1);
    this._layDepth(cam);
    gl.render(this.scene, cam);
    this.scene.matrixWorldAutoUpdate = true;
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
    u.uGrain.value.z = clamp01((spin - 2.6) / 5) * clamp01(num(fx.grain, 0.6));
    u.uAo.value.y = this._ih / (2 * th);
    // 'low' has no reflections: it takes the glow straight from the picture, and the pass for the light in the air carries
    // it along, which saves the page a look.
    if (this.tier > 0) { this._quad(this.shrink, this.small); this._quad(this.bloom[0], this.glow[0]); this._quad(this.bloom[1], this.glow[1]); } else this._quad(this.bloom[2], this.glow[1]);
    // Light in the air matters where there is little of it anywhere else.
    const air = this.tier === 0 || sketch.uSpotCount.value > 0 || this._lamps.length > 0 || (sketch.uDark.value > 0.02 && this._flashes > 0) || (sketch.uSunStrength.value > 0 && sketch.uShadowCfg.value.x > 0 && sketch.uVolInv.value.x > 0);
    u.uNight.value.w = air ? 1 : 0;
    if (air) this._quad(this.air[this.tier], this.beam);
    sketch.uPrevMat.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    sketch.uPrevCfg.value.x = 1;
    this._quad(this.trace[this.tier], this.edge);
    this._quad(this.post[this.tier], null);

    this._end(query);
    this.stats.calls = gl.info.render.calls;
    this.stats.tris = gl.info.render.triangles;
  }

  /** Depth of the map first, so that every pixel is shaded once however many rooms lie behind each other. */
  _layDepth(cam) {
    if (!this.layDepth) return;
    const sc = this.scene, over = sc.overrideMaterial, mask = cam.layers.mask;
    sc.overrideMaterial = this.depthMaterial;
    cam.layers.set(LAYER_TORCH);
    this.gl.render(sc, cam);
    cam.layers.mask = mask;
    sc.overrideMaterial = over;
    sc.matrixWorldAutoUpdate = false;
  }

  _quad(material, target) {
    this.quad.material = material;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quadScene, this.quadCam);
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
    for (const t of [hatchTexture, noiseTexture, grainTexture]) gl.initTexture(t);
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
    const over = this.scene.overrideMaterial, waits = [];
    this.scene.overrideMaterial = null;
    // Shaders of the levels that may be needed in this match; a level the player picks by hand later costs a moment.
    const levels = this.autoTier ? [2, 1, 0] : [this.tier];
    for (const t of levels) { this._shaders(t); waits.push(gl.compileAsync(this.scene, this.camera), gl.compileAsync(this.viewScene, this.viewCamera)); }
    for (const m of [...this.post, ...this.trace, ...this.air, this.copy, this.shrink, ...this.bloom]) { this.quad.material = m; waits.push(gl.compileAsync(this.quadScene, this.quadCam)); }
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
    for (const t of levels) {
      this.tier = t;
      this._tierReady(t);
      this._flash = 0;
      this.setSpot(0, true, at, to); this.setSpot(1, true, at, to);
      this.addLight(2, 1, 2, 2, 1.4, 0.7, 6, 0.05);
      this.render(1 / 60, fx);
      this.ctx.flush();
    }
    sketch.uDark.value = dark;
    this._sp.set(lights[0]); this._pt.set(lights[1]); this._spReady.fill(0); this._dropFlashShadows(); this._bounce.fill(0); this._glare.fill(0); this._adapt = 0;
    this.tier = tier; this._tierReady(tier);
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
    this._flash = 0;
    this.render(1 / 60, NO_FX);
    this._resetGovernor();
  }

  dispose() {
    this.canvas.removeEventListener('webglcontextlost', this._onLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onRestored);
    window.removeEventListener('resize', this._onResize);
    this.rt.dispose(); this.edge.dispose(); this.small.dispose(); for (const g of this.glow) g.dispose(); if (this.sun) this.sun.dispose(); if (this.keyMap) this.keyMap.dispose(); this.keyTable.dispose(); this.after.dispose(); this.shadow.dispose();
    if (this.dyn) this.dyn.dispose();
    this.torch.dispose(); this.beam.dispose();
    this.gl.dispose();
  }
}
