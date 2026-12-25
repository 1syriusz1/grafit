// GRAFIT renderer: one G-buffer pass at a dynamic resolution, then one fullscreen pass that inks the outlines,
// lays everything on paper and looks at it through the chest camera.
//
// Beyond the contract (docs/ARCHITECTURE.md):
//   setEnvironment(map, world)   sun strength, ambient, lamps and a baked light volume from MapData. Call after
//                                buildMap() and bakeShadows(); `world` (optional) lets walls block the lamps.
//   setSpot(i, on, pos, dir, range, cosOuter, intensity)   torches; slot 0 is the local player's flashlight.
//   project(x, y, z, out)        world point -> CSS pixels through the lens; out = {x, y, visible}.
//   tier                         the quality in force: 0 low, 1 medium, 2 high ('auto' picks and lowers it).
//   fixedScale                   > 0 pins the internal resolution (screenshots, tests); 0 = automatic.
//   lost                         true while the WebGL context is lost (render() does nothing then).
// Layers: 0 normal; enable layer 2 on moving meshes that should drop a sun shadow on 'high'.
// The caller owns camera.position/quaternion/fov; aspect and projection are refreshed here.

import * as THREE from 'three';
import { clamp, clamp01, damp } from '../core/math.js';
import {
  sketch, sketchMaterial, sketchMaterials, hatchTexture, noiseTexture, paperTexture, voidVolume,
  LIMB_GLSL, MAX_POINTS, MAX_SPOTS,
} from './materials.js';

const SPLIT = 0.08;              // share of the depth range reserved for the view model
const VIEW_NEAR = 0.012;
const VIEW_FAR = 6;
const LAYER_DYNAMIC = 2;
const LAYER_BAKE = 30;
const SHADOW_SIZE = 2048;
const DYN_SIZE = 1024;
const DYN_SPAN = 26;             // metres covered by the moving shadow map

// dpr: cap of the output pixel ratio; pixels: cap of the canvas size; hatch: stroke size; taps: static shadow taps.
const TIERS = [
  { dpr: 1, hatch: 1.7, taps: 1, dyn: false, minPx: 1.35, aniso: 1, pixels: 1.05e6 },
  { dpr: 1.25, hatch: 1.12, taps: 1, dyn: false, minPx: 1.5, aniso: 2, pixels: 2.6e6 },
  { dpr: 1.5, hatch: 1.0, taps: 4, dyn: true, minPx: 1.5, aniso: 4, pixels: 4.2e6 },
];
const TIER_NAMES = { low: 0, medium: 1, high: 2 };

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
uniform sampler2D tNormal;
uniform sampler2D tDepth;
uniform sampler2D tAfter;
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

const vec3 LEAD = vec3(0.115, 0.115, 0.145);

vec2 inside(vec2 p) { return clamp(p, uTexel * 0.5, uSub - uTexel * 0.5); }

float hash(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}

/** x: 1 where the surface at p is not the surface at the centre; y: the part of it that is only a crease. */
vec2 differs(vec2 p, vec4 c, vec3 cn, float cl) {
  vec4 a = textureLod(tNormal, inside(p), 0.0);
  vec3 n = a.xyz * 2.0 - 1.0;
  float l = dot(n, n);
  float crease = smoothstep(0.13, 0.42, 1.0 - dot(n, cn) * inversesqrt(l + 1e-5)) * 0.85;
  float other = step(0.002, abs(a.w - c.w) + step(0.13, abs(l - cl)));
  return vec2(max(crease, other), crease * (1.0 - other));
}

/** Counts neighbours further out that belong to another object (gap) or to a figure (halo). */
void ring(vec2 p, float id, float cl, inout float gap, inout float halo) {
  vec4 a = textureLod(tNormal, inside(p), 0.0);
  a.xyz = a.xyz * 2.0 - 1.0;
  float l = dot(a.xyz, a.xyz);
  halo += step(0.12, l) * step(l, 0.40);
  gap += step(0.002, abs(a.w - id) + step(0.13, abs(l - cl)));
}

void main() {
  float px = uScale.x;
  vec2 q = vUv * 2.0 - 1.0;
  vec2 aq = vec2(q.x * uScale.w, q.y);
  float r2 = dot(aq, aq) / (uScale.w * uScale.w + 1.0);
  vec2 src = 0.5 + 0.5 * q * (1.0 + r2 * (uLens.x + uLens.y * r2)) * uLens.z;

  // ---- the hand: a slow wobble that rides on the world, and a redraw 8 times per second that is not in step
  // across the page. The weapon keeps its own steady wobble, and nothing trembles around the sights.
  float near = step(textureLod(tDepth, inside(src * uSub), 0.0).r, ${SPLIT.toFixed(3)});
  vec2 pagePx = src * uOut / px;
  vec4 nz = textureLod(uNoise, pagePx / 760.0 + uScroll * (1.0 - near), 0.0);
  float beat = floor(uBeat + nz.z * 1.6) * 2.399;
  vec2 bn = nz.yx - 0.5;
  float calm = 1.0 - uFx2.y * (1.0 - smoothstep(0.02, 0.22, r2)) * (0.45 + 0.55 * near);
  calm *= 1.0 - uFx2.z;
  vec2 warp = (nz.xy - 0.5) * mix(5.2, 2.2, near);
  vec2 redraw = mat2(cos(beat), sin(beat), -sin(beat), cos(beat)) * bn * 2.4 * uGrain.w;
  vec2 unit = px * uSub / uOut;           // one 1080p pixel in target uv
  vec2 uvFill = src * uSub + warp * calm * unit;                 // fills and hatching never redraw
  vec2 uv = inside(uvFill + redraw * calm * unit);

  // ---- outlines
  vec4 c = textureLod(tNormal, uv, 0.0);
  vec3 cn = c.xyz * 2.0 - 1.0;
  float cl = dot(cn, cn);
  cn *= inversesqrt(cl + 1e-5);
  float figure = step(0.12, cl) * step(cl, 0.40);
  ivec2 ip = ivec2(uv / uTexel);
  float d0 = texelFetch(tDepth, ip, 0).r;
  float isView = step(d0, ${SPLIT.toFixed(3)});
  float isSky = step(1.0, d0);
  float iz = max(uInvZ.x - uInvZ.y * d0, 1e-4);
  float dist = mix(1.0 / iz, 0.5, isView);

  float press = nz.z;                     // how hard the pencil is pushed here
  // Line radius in target texels: never under one texel, or the taps would miss the edge.
  float rad = max(uScale.y * px * 1.18, 0.95);
  vec2 e = uTexel * rad;
  vec2 f = vec2(0.0);
  vec2 fr = vec2(0.0);                    // ink leaning towards / away from the centre of the lens: colour fringes
#if Q == 0
  f += differs(uv + e * vec2(0.9, 0.9), c, cn, cl);
  f += differs(uv + e * vec2(-0.9, 0.9), c, cn, cl);
  f += differs(uv + e * vec2(-0.9, -0.9), c, cn, cl);
  f += differs(uv + e * vec2(0.9, -0.9), c, cn, cl);
  f *= 0.25;
#else
  vec2 out2 = normalize(q + 1e-5);
  vec2 k;
  k = differs(uv + e * vec2(1.0, 0.0), c, cn, cl); f += k; fr += k.x * vec2(1.0, 0.0);
  k = differs(uv + e * vec2(-1.0, 0.0), c, cn, cl); f += k; fr -= k.x * vec2(1.0, 0.0);
  k = differs(uv + e * vec2(0.0, 1.0), c, cn, cl); f += k; fr += k.x * vec2(0.0, 1.0);
  k = differs(uv + e * vec2(0.0, -1.0), c, cn, cl); f += k; fr -= k.x * vec2(0.0, 1.0);
  k = differs(uv + e * vec2(0.71, 0.71), c, cn, cl); f += k; fr += k.x * vec2(0.71, 0.71);
  k = differs(uv + e * vec2(-0.71, 0.71), c, cn, cl); f += k; fr += k.x * vec2(-0.71, 0.71);
  k = differs(uv + e * vec2(-0.71, -0.71), c, cn, cl); f += k; fr -= k.x * vec2(0.71, 0.71);
  k = differs(uv + e * vec2(0.71, -0.71), c, cn, cl); f += k; fr += k.x * vec2(0.71, -0.71);
  #if Q == 2
  f += 0.8 * (differs(uv + e * vec2(1.75, 0.6), c, cn, cl) + differs(uv + e * vec2(-0.6, 1.75), c, cn, cl)
            + differs(uv + e * vec2(-1.75, -0.6), c, cn, cl) + differs(uv + e * vec2(0.6, -1.75), c, cn, cl));
  f *= 0.0893;
  #else
  f *= 0.125;
  #endif
#endif
#if Q > 0
  // Same id, same normal, different depth. 1/z is linear across a plane, so floors at a grazing angle stay clean.
  ivec2 hi = ivec2(uSub / uTexel) - 1;
#define IZ(o) (uInvZ.x - uInvZ.y * texelFetch(tDepth, clamp(ip + o, ivec2(0), hi), 0).r)
  float dd = max(abs(IZ(ivec2(1, 1)) + IZ(ivec2(-1, -1)) - 2.0 * iz), abs(IZ(ivec2(-1, 1)) + IZ(ivec2(1, -1)) - 2.0 * iz));
  float deep = smoothstep(0.035, 0.10, dd / iz) * (1.0 - isView) * (1.0 - isSky);
#else
  float deep = 0.0;
#endif

  float far = smoothstep(18.0, 90.0, dist) * (1.0 - figure);
  // One odd neighbour is never a line: it would turn every sub-pixel ledge into a row of dots.
#if Q == 0
  float lo = 0.19 + 0.04 * far;
#elif Q == 1
  float lo = mix(0.20, 0.126, press) + 0.10 * far;
#else
  float lo = mix(0.20, 0.092, press) + 0.10 * far;
#endif
  float ink = smoothstep(lo, lo + 0.26, f.x);
  // For the same reason a pixel that differs from everything round it is a crack between abutting walls, and a
  // crease with the same surface on both sides is a sliver too thin to draw.
  ink *= 1.0 - max(step(0.9, f.x), smoothstep(0.50, 0.62, f.y)) * (1.0 - figure) * (1.0 - isView);
  ink = max(ink, deep * 0.7);
  ink *= mix(0.70, 1.0, smoothstep(0.25, 0.65, press)) * (1.0 - 0.45 * far);


  // ---- fills: slightly out of register, and shy of the lines
  vec2 fillUv = inside(uvFill + ((nz.zx - 0.5) * 4.0 + vec2(0.6, -0.5)) * unit);
  vec4 col = textureLod(tColor, fillUv, 0.0);
#if Q > 0
  float gap = 0.0, halo = 0.0;
  vec2 g = unit * mix(3.6, 5.0, press);
  ring(uv + vec2(1.0, 0.25) * g, c.w, cl, gap, halo);
  ring(uv + vec2(-0.25, 1.0) * g, c.w, cl, gap, halo);
  ring(uv + vec2(-1.0, -0.25) * g, c.w, cl, gap, halo);
  ring(uv + vec2(0.25, -1.0) * g, c.w, cl, gap, halo);
  halo *= 1.0 - figure;
#if Q == 2
  // A second, lighter pass of the hand that wanders off the first one: outlines cross and part again.
  vec2 uv2 = inside(src * uSub + (vec2(0.5 - nz.y, nz.x - 0.5) * mix(9.0, 3.0, near) + vec2(0.7, 0.5)) * calm * unit);
  vec4 c2 = textureLod(tNormal, uv2, 0.0);
  vec3 cn2 = c2.xyz * 2.0 - 1.0;
  float cl2 = dot(cn2, cn2);
  cn2 *= inversesqrt(cl2 + 1e-5);
  vec2 f2 = 0.25 * (differs(uv2 + e * vec2(0.7, 0.7), c2, cn2, cl2) + differs(uv2 + e * vec2(-0.7, 0.7), c2, cn2, cl2)
                   + differs(uv2 + e * vec2(-0.7, -0.7), c2, cn2, cl2) + differs(uv2 + e * vec2(0.7, -0.7), c2, cn2, cl2));
  ink = max(ink, smoothstep(0.26, 0.75, f2.x) * (1.0 - step(0.9, f2.x)) * mix(0.75, 0.25, press) * (1.0 - 0.8 * far) * (1.0 - figure) * (1.0 - min(1.0, halo * 2.0)) * calm);
#endif  // Lens fringes: red and blue see the drawing at a slightly different size.
  float fringe = uLens.w * r2;
  vec2 fo = q * fringe * 0.0011 * uSub;
  if (fringe > 0.02) {
    col.r = mix(col.r, textureLod(tColor, inside(fillUv - fo), 0.0).r, 0.8);
    col.b = mix(col.b, textureLod(tColor, inside(fillUv + fo), 0.0).b, 0.8);
  }
  float bare = clamp(max(gap * 0.13, halo * 0.30), 0.0, 0.85) * (1.0 - figure) * (1.0 - 0.5 * isView);
  col.rgb = mix(col.rgb, vec3(1.0), bare);
  vec3 inkRgb = clamp(ink + vec3(-1.0, 0.0, 1.0) * dot(fr, out2) * 0.16 * fringe * ink, 0.0, 1.0);
#else
  vec3 inkRgb = vec3(ink);
#endif

  // Suppression: the rim of the picture smears outwards, the centre stays usable.
  if (uFx2.x > 0.01) {
    float s = uFx2.x * smoothstep(0.08, 0.75, r2);
    vec2 so = q * uSub * 0.020 * s;
    vec3 sm = textureLod(tColor, inside(fillUv - so), 0.0).rgb + textureLod(tColor, inside(fillUv + so), 0.0).rgb
            + textureLod(tColor, inside(fillUv - so * 2.2), 0.0).rgb + textureLod(tColor, inside(fillUv + so * 2.2), 0.0).rgb;
    col.rgb = mix(col.rgb, sm * 0.25, min(1.0, s * 1.6)) * (1.0 - 0.22 * s);
    inkRgb *= 1.0 - 0.65 * s;
  }

  // ---- sky: bare paper, a few loose strokes for the clouds
  vec3 T = col.rgb;
  if (isSky > 0.5) {
    vec3 ray = normalize(uRayZ + uRayX * (src.x * 2.0 - 1.0) + uRayY * (src.y * 2.0 - 1.0));
    float up = max(ray.y, 0.0);
    vec2 sp = ray.xz / (up + 0.32);
    float cl1 = textureLod(uNoise, sp * 0.075 + 0.2, 0.0).x * 0.7 + textureLod(uNoise, sp * 0.21, 0.0).y * 0.3;
    float cloud = smoothstep(0.50, 0.54, cl1);
    float rim = 1.0 - smoothstep(0.0, 0.018, abs(cl1 - 0.525));
    float belly = smoothstep(0.53, 0.58, cl1) * (1.0 - smoothstep(0.60, 0.70, cl1));
    vec4 hs = textureLod(uHatch, sp * 1.15, 0.0);
    float fade = smoothstep(0.02, 0.30, ray.y);
    vec3 blue = mix(vec3(1.0), vec3(0.66, 0.80, 0.92), fade * (1.0 - cloud) * (0.25 + 0.65 * hs.a));
    T *= blue * (1.0 - fade * (0.42 * rim * (0.35 + 0.65 * hs.g) + 0.20 * belly * hs.r));
  } else {
    // Air between the eye and far walls: drawn with less pressure, so figures stand out in front of them.
    T = mix(T, vec3(1.0), smoothstep(14.0, 85.0, dist) * 0.42 * (1.0 - figure));
  }

  // ---- paper: fixed to the screen, its tooth breaks up both fills and lines
  vec2 paper = textureLod(uPaper, gl_FragCoord.xy * uScale.z / 512.0, 0.0).rg;
  float tooth = paper.r - 0.5;
  float density = uTone.x;
  T = pow(max(T, vec3(0.004)), vec3(density * (1.0 + 0.95 * tooth)));
  vec3 bite = clamp(inkRgb * col.a * (1.0 - 0.9 * tooth * (1.35 - inkRgb)) * min(1.0, 0.45 + 0.55 * density), 0.0, 1.0);
  T *= mix(vec3(1.0), LEAD, bite);
  vec3 page = vec3(0.970, 0.950, 0.908) * (1.0 + 0.085 * (paper.g - 0.5) + 0.03 * tooth);
  vec3 o = page * T * uTone.y;
  o = min(o, 1.0 - 0.06 * exp(-max(o - 0.94, 0.0) * 12.0) * step(0.94, o));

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
  float amp = uFx2.w * (0.030 + 0.045 * (1.0 - lumo)) * (1.0 + uFx1.w) + 0.004;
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

function depthTarget(size) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: true, stencilBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
  });
  const d = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  d.format = THREE.DepthFormat;
  d.minFilter = d.magFilter = THREE.LinearFilter;
  d.compareFunction = THREE.LessEqualCompare;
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

    this._w = 0; this._h = 0; this._iw = 0; this._ih = 0;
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
    this._m = new THREE.Matrix4();

    // Lights: struct of arrays, compacted into the uniforms every frame.
    this._pt = new Float32Array(MAX_POINTS * 9);       // x y z r g b radius life age
    this._sp = new Float32Array(MAX_SPOTS * 9);        // on x y z range dx dy dz cos
    this._spI = new Float32Array(MAX_SPOTS);

    // Resolution governor.
    this._gov = { ema: 0, n: 0, skip: 0, t: 0, okFor: 0, wait: 4, probing: false, over: 0, refresh: 0, top: 0, iv: new Float32Array(90), ivn: 0 };
    this._queries = [];
    this._pending = [];
    this._frame = 0;

    this._buildTargets();
    this._buildPost();
    this._acquire();

    const auto = this._guessTier();
    this._autoStart = auto;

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
    sketch.uShadowMap.value = this.shadow.depthTexture;
  }

  _buildPost() {
    const u = this.u = {
      tColor: { value: this.rt.textures[0] }, tNormal: { value: this.rt.textures[1] }, tDepth: { value: this.rt.depthTexture },
      tAfter: { value: this.after.texture }, uPaper: { value: paperTexture }, uNoise: { value: noiseTexture }, uHatch: { value: hatchTexture },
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
    this.post = [0, 1, 2].map((q) => make('page-' + q, POST_FRAG, u, { Q: q }));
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
    if (T.dyn && !this.dyn) { this.dyn = depthTarget(DYN_SIZE); sketch.uDynMap.value = this.dyn.depthTexture; }
    sketch.uDynCfg.value.x = 0;
    if (hatchTexture.anisotropy !== T.aniso) { hatchTexture.anisotropy = T.aniso; hatchTexture.needsUpdate = true; }
    if (changed) { this._dirty = true; this._resetGovernor(); }
  }

  applySettings(s = this.settings) {
    this.settings = s;
    this.targetFps = clamp(num(s.targetFps, 120), 30, 360);
    // settings.fov is the horizontal field of view at 16:9.
    this.baseFov = 2 * Math.atan(Math.tan((clamp(num(s.fov, 82), 50, 120) * Math.PI) / 360) * 9 / 16) * 180 / Math.PI;
    this.camera.fov = this.baseFov;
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
    if (pw === this._w && ph === this._h) return;
    this._w = pw; this._h = ph;
    this.gl.setPixelRatio(1);
    this.gl.setSize(pw, ph, false);
    this.rt.setSize(pw, ph);
    this._iw = 0;
    this._applyScale(this.scale);
    this._resetGovernor();
  }

  _applyScale(s) {
    this.scale = this.stats.scale = s;
    // Even sizes keep the texel grid from shimmering between steps.
    const iw = Math.max(2, Math.min(this._w, Math.round(this._w * s / 2) * 2));
    const ih = Math.max(2, Math.min(this._h, Math.round(this._h * s / 2) * 2));
    if (iw === this._iw && ih === this._ih) return;
    this._iw = iw; this._ih = ih;
    this.rt.viewport.set(0, 0, iw, ih);
    this.rt.scissor.set(0, 0, iw, ih);
    const u = this.u;
    u.uSub.value.set(iw / this._w, ih / this._h);
    u.uTexel.value.set(1 / this._w, 1 / this._h);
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
    const sun = map.sun || {};
    sketch.uSunStrength.value = 0.62 * clamp(num(sun.strength, 1), 0, 2);
    sketch.uAmbient.value = clamp(num(map.ambient, 0.6), 0.05, 1.2);
    const old = sketch.uVol.value;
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
    for (let q = 0; q < lamps.length; q++) {
      const L = lamps[q], R = num(L.radius, 6), I = num(L.intensity, 1);
      if (Array.isArray(L.color)) c.setRGB(L.color[0], L.color[1], L.color[2]);
      else { c.set(L.color === undefined ? 0xfff0d0 : L.color); c.convertLinearToSRGB(); }
      const i0 = Math.max(0, Math.floor((L.x - R - lo[0]) / sx)), i1 = Math.min(nx - 1, Math.floor((L.x + R - lo[0]) / sx));
      const j0 = Math.max(0, Math.floor((L.y - R - lo[1]) / sy)), j1 = Math.min(ny - 1, Math.floor((L.y + R - lo[1]) / sy));
      const k0 = Math.max(0, Math.floor((L.z - R - lo[2]) / sz)), k1 = Math.min(nz - 1, Math.floor((L.z + R - lo[2]) / sz));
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
        const o = cell(i, j, k) * 3;
        rgb[o] += c.r * a; rgb[o + 1] += c.g * a; rgb[o + 2] += c.b * a;
      }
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
    const t = new THREE.Data3DTexture(data, nx, ny, nz);
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    sketch.uVol.value = t;
    sketch.uVolMin.value.set(lo[0], lo[1], lo[2]);
    sketch.uVolInv.value.set(1 / (hi[0] - lo[0]), 1 / (hi[1] - lo[1]), 1 / (hi[2] - lo[2]));
    if (old && old !== voidVolume) old.dispose();
  }

  // ---------------------------------------------------------------- moving lights

  addLight(x, y, z, r, g, b, radius = 6, life = 0.06) {
    const p = this._pt;
    let best = 0, least = Infinity;
    for (let i = 0; i < MAX_POINTS; i++) {
      const o = i * 9, left = p[o + 7] > 0 ? 1 - p[o + 8] / p[o + 7] : -1;
      if (left < least) { least = left; best = o; }
    }
    p[best] = x; p[best + 1] = y; p[best + 2] = z; p[best + 3] = r; p[best + 4] = g; p[best + 5] = b;
    p[best + 6] = Math.max(0.1, radius); p[best + 7] = Math.max(0.001, life); p[best + 8] = 0;
  }

  setFlashlight(on, pos, dir) { this.setSpot(0, on, pos, dir, 22, 0.885, 1.0); }

  setSpot(i, on, pos, dir, range = 20, cosOuter = 0.9, intensity = 1) {
    if (i < 0 || i >= MAX_SPOTS) return;
    const s = this._sp, o = i * 9;
    s[o] = on && pos && dir ? 1 : 0;
    if (!s[o]) return;
    const l = Math.hypot(dir.x, dir.y, dir.z) || 1;
    s[o + 1] = pos.x; s[o + 2] = pos.y; s[o + 3] = pos.z; s[o + 4] = range;
    s[o + 5] = dir.x / l; s[o + 6] = dir.y / l; s[o + 7] = dir.z / l; s[o + 8] = cosOuter;
    this._spI[i] = intensity;
  }

  _uploadLights(dt) {
    const p = this._pt, pp = sketch.uPointPos.value, pc = sketch.uPointCol.value;
    let n = 0;
    for (let i = 0; i < MAX_POINTS; i++) {
      const o = i * 9;
      if (p[o + 7] <= 0) continue;
      const k = 1 - p[o + 8] / p[o + 7];
      p[o + 8] += dt;                              // a light always survives the frame it was added in
      if (k <= 0) { p[o + 7] = 0; continue; }
      const q = n * 4, a = k * k * (3 - 2 * k);
      pp[q] = p[o]; pp[q + 1] = p[o + 1]; pp[q + 2] = p[o + 2]; pp[q + 3] = p[o + 6];
      pc[q] = p[o + 3] * a; pc[q + 1] = p[o + 4] * a; pc[q + 2] = p[o + 5] * a;
      n++;
    }
    sketch.uPointCount.value = n;
    const s = this._sp, sp = sketch.uSpotPos.value, sd = sketch.uSpotDir.value, sc = sketch.uSpotCol.value;
    n = 0;
    for (let i = 0; i < MAX_SPOTS; i++) {
      const o = i * 9;
      if (!s[o]) continue;
      const q = n * 4, a = this._spI[i];
      sp[q] = s[o + 1]; sp[q + 1] = s[o + 2]; sp[q + 2] = s[o + 3]; sp[q + 3] = s[o + 4];
      sd[q] = s[o + 5]; sd[q + 1] = s[o + 6]; sd[q + 2] = s[o + 7]; sd[q + 3] = s[o + 8];
      sc[q] = 0.95 * a; sc[q + 1] = 0.90 * a; sc[q + 2] = 0.72 * a;
      n++;
    }
    sketch.uSpotCount.value = n;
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
    this._uploadLights(dt);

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
    s = clamp(Math.round(s * 20) / 20, clamp(Math.ceil(560 / this._h * 20) / 20, 0.5, 1), 1);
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
        const next = Math.min(1, this.scale + 0.05), k = next / this.scale;
        if (this.scale < 1 && g.okFor >= 1500 && miss < 0.05 && ms * k * k < want * 0.92) { g.okFor = 0; this._step(next); }
      }
      return;
    }

    // No GPU timer: judge by late frames, find out whether fewer pixels help at all, and probe upwards carefully.
    if (n < 60) return;
    if (miss > 0.05 || mean > budget * 1.25) {
      g.over += span;
      g.okFor = 0;
      if (g.probing) { g.wait = Math.min(60, g.wait * 2); g.probing = false; }
      if (this.scale >= 0.999) g.top = mean;
      if (!this._step(this.scale - 0.1)) {
        if (g.top > 0 && mean > g.top * 0.9) { g.refresh = mean; g.top = 0; this._step(1); }   // the pixels were not the problem
        else this._maybeLowerTier();
      }
    } else {
      g.over = 0;
      g.okFor += span;
      if (g.probing && g.okFor > 2000) { g.probing = false; g.wait = 4; }
      if (this.scale < 1 && g.okFor > g.wait * 1000) { g.okFor = 0; g.probing = true; this._step(this.scale + 0.05); }
    }
  }
  _maybeLowerTier() {
    if (!this.autoTier || this.tier === 0 || this._gov.over < 1500) return;
    this._autoStart = this.tier - 1;
    this._setTier(this.tier - 1);
    this._dirty = true;
  }

  // ---------------------------------------------------------------- warm-up

  /**
   * Compiles every program and draws everything once: all sketch kinds, all quality levels, whatever is already
   * in the scene and in viewRoot (hidden or not). Call it behind the loading screen, after the map and the pools exist.
   */
  async warmup() {
    if (this.lost) return;
    const gl = this.gl;
    for (const t of [hatchTexture, noiseTexture, paperTexture]) gl.initTexture(t);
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
    for (const m of [...this.post, this.copy]) { this.quad.material = m; waits.push(gl.compileAsync(this.quadScene, this.quadCam)); }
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
    for (let t = 2; t >= 0; t--) {
      this.tier = t;
      if (t === 2 && !this.dyn) { this.dyn = depthTarget(DYN_SIZE); sketch.uDynMap.value = this.dyn.depthTexture; }
      this._flash = 0;
      this.render(1 / 60, fx);
      this.ctx.flush();
    }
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
    this.rt.dispose(); this.after.dispose(); this.shadow.dispose();
    if (this.dyn) this.dyn.dispose();
    this.gl.dispose();
  }
}
