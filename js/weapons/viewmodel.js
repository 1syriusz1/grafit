// First-person weapon handling: two furry cat arms, the weapon, and everything that moves them.
//
// How a frame is made (view space: camera at the origin, looking to -Z)
//   1. The running action (reload, bolt work, inspection...) is a timeline: hand tracks, part channels, a pose
//      offset for the weapon and events. Hands travel between contact frames on minimum-jerk arcs.
//   2. The weapon pose = hip / aim / sprint / wall blend + the action pose through a mass spring + layered springs
//      (look inertia, body motion, breathing) + recoil that turns around the shoulder or the wrist
//      + the free-aim angle, which is applied last and without any lag.
//      Recoil is described at FEEL below: shove, rise, knock of the closing action, wander of a long burst.
//   3. Moving parts are posed, then the hands are solved onto them, so contact is exact by construction.
//   4. Arms and fingers are swept tubes in ONE dynamic mesh (one draw call).
// Cancelling: the weapon goes through springs anyway; hands and part channels keep their current offset and velocity
// and let it die out (inertialisation), so nothing ever pops.
//
// All timelines, poses and curves are original work for GRAFIT.
//
// Beyond the contract: getLight(outPos, outDir) -> bool (the fitted torch, view space), setLaser(on), switchMode(), setColor(hex), camera (THREE.Camera for casings and dropped
// magazines; taken from fx.renderer when present, otherwise from the shared sketch uniforms), dispose().
// camKick: angles are already multiplied by settings.shake; x, y, z are raw metres (the player camera scales them).

import * as THREE from 'three';
import {
  clamp, clamp01, lerp, damp, approach, smooth01, smoothstep, minJerk, Spring, Spring3, solveTwoBone, fbm1, noise1, rng, DEG, TAU, PI,
} from '../core/math.js';
import { WEAPONS, MELEE, THROWABLES, modsOf, tunedDef, drift } from './defs.js';
import { buildWeapon, getWeaponModel, movePart, setBeltRounds, preloadWeapons } from './models.js';
import { sketchMaterial, inkMaterial, sketch } from '../render/materials.js';
import { coatFor } from '../chars/cat.js';

const V3 = THREE.Vector3, Q4 = THREE.Quaternion;
const CM = 0.01;

// ------------------------------------------------------------------------------------------ anatomy (metres)

const UPPER = 0.285, FORE = 0.265;
const SHOULDER_X = 0.19, SHOULDER_Y = -0.16, SHOULDER_Z = 0.06;
const REACH = (UPPER + FORE) * 0.985;
// Hand space: origin = centre of the palm surface, -Z = along the fingers, +Y = index-finger side,
// the back of the hand is +X on the right hand and -X on the left one.
const WRIST = [0.014, -0.003, 0.056];
const KNUCKLE = [0.012, 0.001, -0.030];
const FINGER = [
  { b: [0.0145, 0.0235, -0.029], l: [0.031, 0.024, 0.016] },
  { b: [0.0145, 0.0005, -0.033], l: [0.033, 0.026, 0.017] },
  { b: [0.0145, -0.0225, -0.028], l: [0.030, 0.023, 0.016] },
];
const THUMB = { b: [0.013, 0.024, 0.022], l: [0.036, 0.027] };
const FR = 0.0118;                                   // toe radius: short, round and soft

// Finger shapes: index a b c, middle a b c, ring a b c, splay, thumb: opposition, abduction, flexion (radians).
const NS = 13;
const S = (...v) => new Float32Array(v);
const SHAPES = {
  grip: S(0.55, 0.75, 0.40, 1.22, 1.32, 0.62, 1.26, 1.34, 0.66, 0.02, 0.95, 0.25, 0.55),
  under: S(0.42, 0.86, 0.52, 0.46, 0.92, 0.55, 0.52, 0.96, 0.58, 0.03, 0.15, 0.55, 0.35),
  post: S(1.10, 1.20, 0.60, 1.18, 1.24, 0.62, 1.22, 1.28, 0.64, 0.02, 0.95, 0.30, 0.70),
  wrap: S(0.62, 0.98, 0.50, 0.68, 1.02, 0.52, 0.74, 1.06, 0.54, 0.02, 0.05, 0.42, 0.18),
  mag: S(0.42, 0.95, 0.60, 0.62, 1.05, 0.62, 0.72, 1.08, 0.62, 0.05, 1.00, 0.20, 0.65),
  flat: S(0.10, 0.12, 0.08, 0.08, 0.12, 0.08, 0.10, 0.14, 0.10, 0.07, 0.10, 0.62, 0.05),
  hook: S(0.55, 1.15, 0.62, 0.62, 1.20, 0.66, 0.95, 1.25, 0.70, 0.01, 0.55, 0.45, 0.60),
  pinch: S(0.62, 0.92, 0.45, 0.80, 0.98, 0.50, 1.15, 1.10, 0.60, 0.02, 0.98, 0.18, 0.62),
  fist: S(1.35, 1.45, 0.80, 1.38, 1.48, 0.82, 1.40, 1.50, 0.84, 0.00, 1.10, 0.12, 0.85),
  open: S(0.22, 0.34, 0.22, 0.28, 0.40, 0.26, 0.36, 0.46, 0.30, 0.08, 0.40, 0.55, 0.25),
  over: S(0.85, 0.85, 0.42, 0.90, 0.90, 0.45, 0.95, 0.92, 0.46, 0.02, 0.95, 0.10, 0.45),
  ball: S(0.72, 0.82, 0.52, 0.78, 0.88, 0.54, 0.82, 0.92, 0.55, 0.10, 0.92, 0.35, 0.60),
  stub: S(0.16, 0.42, 0.34, 1.12, 1.30, 0.66, 1.26, 1.38, 0.70, 0.04, 0.60, 0.40, 0.40),
  pencil: S(0.95, 1.10, 0.60, 1.20, 1.35, 0.72, 1.28, 1.40, 0.75, 0.01, 0.80, 0.20, 0.80),
};

// ------------------------------------------------------------------------------------------ recoil
//
// One shot, in the order in which it is felt (measured on the drawn weapon with T.kicks in test/viewmodel.js):
//   0-35 ms    the weapon is shoved straight back into the shoulder and the muzzle rises, a little later than the shove
//   ~60 ms     the slide or bolt runs home and knocks the muzzle forward and down again
//   50-90 ms   elbows, right shoulder and the support hand follow
//   to 0.3 s   the return, with one swing past the rest position
// The angles of rig.def.recoil are the drawn peak of a well held weapon (brace 0.8). A loose hold multiplies the rise by
// up to 1.55 and the sideways and rolling part by up to 2.3, and slows the return down to 0.7; a braced one takes 0.85,
// 0.7 and 1.06. In a burst the shooter leans in (up to 30 % less per shot when braced) while the whole weapon climbs to
// a plateau and then wanders along defs.drift(id, n): the same way in every burst, so it can be learnt.
//
// hit / push = attack of rise and shove (Hz), zeta = swing past the rest, back = drawn shove / recoil.back, lift = share
// of the shove that goes up, body = how much the upper body and the camera take, arms = reaction of the elbows.
const FEEL = {
  pistol: { hit: 15, push: 18, zeta: 0.50, back: 1.05, lift: 0.50, body: 0.85, arms: 1.0 },
  smg: { hit: 16, push: 19, zeta: 0.50, back: 1.25, lift: 0.08, body: 0.75, arms: 1.0 },
  rifle: { hit: 15, push: 18, zeta: 0.48, back: 1.20, lift: 0.06, body: 0.95, arms: 1.0 },
  shotgun: { hit: 14.5, push: 18, zeta: 0.46, back: 0.86, lift: 0.10, body: 1.6, arms: 0.8 },
  marksman: { hit: 14.5, push: 18, zeta: 0.47, back: 1.08, lift: 0.07, body: 1.25, arms: 0.8 },
  sniper: { hit: 14, push: 18, zeta: 0.45, back: 0.90, lift: 0.08, body: 1.7, arms: 0.8 },
  lmg: { hit: 16, push: 18, zeta: 0.50, back: 1.35, lift: 0.04, body: 1.2, arms: 1.3 },
};
// The handwriting of each weapon: twist (+ rolls the top to the left, share of recoil.roll), snap (speed of the attack),
// knock (how hard the closing action pitches the muzzle down, share of the rise).
const HAND = {
  szpak: [0.45, 1.10, 0.20], dzieciol: [0.75, 0.92, 0.27], kruk: [0.95, 0.95, 0], kos: [-0.55, 1.10, 0.18],
  jaskolka: [0.35, 1.05, 0.18], wrobel: [-0.40, 1.15, 0.14], kawka: [0.70, 0.86, 0.36],
  sokol: [0.45, 1.05, 0.22], jastrzab: [-0.85, 0.92, 0.32], orlik: [0.30, 1.0, 0.18], myszolow: [0.65, 0.95, 0.26],
  puchacz: [0.50, 1.0, 0], bocian: [-0.75, 0.94, 0.30], dudek: [0.95, 1.05, 0],
  krogulec: [0.40, 1.0, 0.20], orzel: [0.55, 1.0, 0], zuraw: [-0.40, 1.05, 0.30], bielik: [0.60, 0.95, 0.30],
};
/** Velocity that makes a resting spring swing out to `peak`. */
function punch(s, peak) { const z = s.zeta, r = Math.sqrt(1 - z * z); s.v += peak * TAU * s.freq * Math.exp(z / r * Math.acos(z)); }
/** Peak of a follower that chases a decaying unit step. */
function peakOf(f0, z0, f1, z1) {
  const T = new Spring(f0, z0), F = new Spring(f1, z1);
  T.x = 1; let pk = 0;
  for (let i = 0; i < 300; i++) { T.step(0.001, 0); F.step(0.001, T.x); pk = Math.max(pk, F.x); }
  return pk;
}

// ------------------------------------------------------------------------------------------ poses
// [x, y, z] metres of the weapon origin (web of the right hand), [pitch, yaw, roll] degrees. +roll = top to the left.

const CLASS = {
  pistol: { hip: [0.050, -0.122, -0.385, 0, 0, 3.5], aim: 0.345, optic: 0.33, sprint: [0.105, -0.165, -0.320, -10, 10, -10], wall: [0.035, -0.138, -0.255, -10, 8, 6] },
  smg: { hip: [0.082, -0.160, -0.285, 0, 0, 4], aim: 0.155, optic: 0.175, sprint: [0.070, -0.168, -0.310, -8, 42, 12], wall: [0.105, -0.225, -0.215, 50, 10, -8] },
  rifle: { hip: [0.088, -0.168, -0.300, 0, 0, 4], aim: 0.160, optic: 0.180, sprint: [0.075, -0.178, -0.310, -8, 45, 13], wall: [0.110, -0.235, -0.215, 56, 8, -8] },
  shotgun: { hip: [0.088, -0.150, -0.300, 0, 0, 4], aim: 0.225, optic: 0.185, sprint: [0.055, -0.245, -0.285, 20, 38, -12], wall: [0.110, -0.225, -0.215, 57, 8, -8] },
  marksman: { hip: [0.092, -0.172, -0.300, 0, 0, 4], aim: 0.160, optic: 0.180, sprint: [0.055, -0.250, -0.285, 20, 38, -12], wall: [0.112, -0.240, -0.215, 58, 8, -8] },
  sniper: { hip: [0.096, -0.172, -0.300, 0, 0, 4], aim: 0.160, optic: 0.180, sprint: [0.055, -0.255, -0.285, 20, 39, -12], wall: [0.114, -0.240, -0.215, 58, 8, -8] },
  lmg: { hip: [0.100, -0.192, -0.290, 0, 0, 5], aim: 0.160, optic: 0.180, sprint: [0.075, -0.208, -0.310, -4, 40, 9], wall: [0.114, -0.255, -0.215, 50, 8, -8] },
};
const HOLSTER = [0.10, -0.42, -0.22, -46, 22, 24];
const STOWED = [0.17, -0.47, -0.20, -38, -12, -20];
/** Guns whose action stays open after the last round. */
const HOLDS_OPEN = { szpak: 1, dzieciol: 1, kos: 1, jaskolka: 1, sokol: 1, orlik: 1, myszolow: 1, krogulec: 1 };

// ------------------------------------------------------------------------------------------ timelines

const CHANNELS = ['mag', 'place', 'tilt', 'rock', 'bolt', 'lift', 'slide', 'pump', 'cover', 'belt', 'barrels', 'rounds', 'cyl', 'eject',
  'drum', 'obj', 'objPlace', 'objTwist', 'thumb', 'stow', 'hammer'];
const CH = {};
CHANNELS.forEach((n, i) => { CH[n] = i; });
const NCH = CHANNELS.length;

// Impulses into the action springs: x y z (m/s), pitch yaw roll (rad/s), camera share.
const HITS = {
  seat: [0, 0.16, 0.03, 0.55, 0, -0.35, 0.5], tap: [0, 0.24, 0.02, 0.95, 0.1, -0.5, 0.9], strip: [0.02, -0.13, 0, -0.5, 0, 0.3, 0.35],
  drop: [0, 0.05, 0, 0.25, 0, 0, 0.1], back: [0, 0.02, 0.17, 0.35, 0, 0.15, 0.4], close: [0, -0.02, -0.20, -0.7, 0, 0.2, 0.6],
  slam: [0, -0.24, 0, -1.1, 0, 0.3, 1.0], grab: [-0.03, -0.03, 0, -0.12, 0.1, -0.1, 0.1], light: [0, 0.05, 0.01, 0.2, 0, -0.1, 0.15],
  settle: [0, -0.07, 0.04, -0.35, 0, 0.15, 0.25], flick: [0.03, 0.16, 0.03, 1.6, 0, 0.8, 0.8], jab: [0, 0.02, -0.12, -0.3, -0.3, 0.2, 1.0],
  toss: [0.05, 0.05, -0.1, -0.7, 0.3, -0.4, 1.2], press: [0.03, 0, 0, 0, -0.2, 0.25, 0.1],
};

function track(rig, side, list) {
  const n = list.length, frames = new Array(n), a = new Float32Array(n), b = new Float32Array(n), arc = new Float32Array(n * 3), open = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = list[i], f = rig.frames[side][k[0]];
    if (!f) throw new Error('viewmodel: ' + rig.id + ' has no ' + side + ' frame ' + k[0]);
    frames[i] = f; a[i] = k[1]; b[i] = k[2];
    if (k[3]) { arc[i * 3] = k[3][0] * CM; arc[i * 3 + 1] = k[3][1] * CM; arc[i * 3 + 2] = k[3][2] * CM; }
    open[i] = k[4] === undefined ? 0.5 : k[4];
  }
  return { n, frames, a, b, arc, open };
}
/** spec: { L, R, pose:[[t, x,y,z cm, pitch,yaw,roll deg]...], ch:{name:[t,v,...]}, ev:[[t, kind, a, b]...] } */
function compile(rig, name, spec) {
  const ch = [];
  for (const k in spec.ch || {}) ch.push({ i: CH[k], k: new Float32Array(spec.ch[k]) });
  let pose = null;
  if (spec.pose) {
    pose = new Float32Array(spec.pose.length * 7);
    spec.pose.forEach((p, i) => { for (let j = 0; j < 7; j++) pose[i * 7 + j] = j === 0 ? p[0] : (p[j] || 0) * (j < 4 ? CM : DEG); });
  }
  const ev = (spec.ev || []).map((e) => ({ t: e[0], k: e[1], a: e[2], b: e[3] })).sort((x, y) => x.t - y.t);
  return {
    name, L: spec.L ? track(rig, 'L', spec.L) : null, R: spec.R ? track(rig, 'R', spec.R) : null, pose, ch, ev, soft: !!spec.soft,
  };
}
function sampleChannel(k, u) {
  const n = k.length;
  if (u <= k[0]) return k[1];
  for (let i = 2; i < n; i += 2) {
    if (u < k[i]) return k[i - 1] + (k[i + 1] - k[i - 1]) * minJerk((u - k[i - 2]) / (k[i] - k[i - 2]));
  }
  return k[n - 1];
}
/** Smooth curve through all keys (non-uniform Hermite, rest at both ends), so the weapon flows instead of stopping at each. */
function samplePose(p, u, out) {
  const n = p.length / 7;
  if (u <= p[0]) { for (let j = 0; j < 6; j++) out[j] = p[1 + j]; return; }
  let i = 0;
  while (i < n - 1 && u >= p[(i + 1) * 7]) i++;
  if (i >= n - 1) { const o = (n - 1) * 7; for (let j = 0; j < 6; j++) out[j] = p[o + 1 + j]; return; }
  const a = i * 7, b = a + 7, h = p[b] - p[a], s = (u - p[a]) / h, s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = 3 * s2 - 2 * s3, h11 = s3 - s2;
  for (let j = 1; j < 7; j++) {
    const m0 = i > 0 ? (p[b + j] - p[a - 7 + j]) / (p[b] - p[a - 7]) : 0;
    const m1 = i < n - 2 ? (p[b + 7 + j] - p[a + j]) / (p[b + 7] - p[a]) : 0;
    out[j - 1] = h00 * p[a + j] + h10 * h * m0 + h01 * p[b + j] + h11 * h * m1;
  }
}

// ------------------------------------------------------------------------------------------ contact frames

const _x = new V3(), _y = new V3(), _z = new V3(), _m = new THREE.Matrix4();
/** Hand orientation from the finger direction f and the index-side direction u. */
function basis(f, u, out = new Q4()) {
  _z.set(-f[0], -f[1], -f[2]).normalize();
  _y.set(u[0], u[1], u[2]).addScaledVector(_z, -(u[0] * _z.x + u[1] * _z.y + u[2] * _z.z)).normalize();
  _x.crossVectors(_y, _z);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
const euler = (p, y, r) => new Q4().setFromEuler(new THREE.Euler(p * DEG, y * DEG, r * DEG, 'YXZ'));

/** node = null: view space. Otherwise p and q are given in weapon space at rest and stored relative to the node. */
function frame(rig, node, p, f, u, shape) {
  const o = { node, p: new V3(p[0], p[1], p[2]), q: basis(f, u), shape: SHAPES[shape], grip: 0 };
  if (node && node !== rig.root) for (let k = node; k !== rig.root; k = k.parent) o.p.sub(k.userData.rest);
  return o;
}

/**
 * Loose grip: the palm stays at the same place relative to the point `c` of a turning part, but the wrist follows only
 * the share `turn` of its rotation (bolt knob, feed cover), the way a real hand lets a handle roll in the fingers.
 */
function looseFrame(rig, node, c, off, f, u, shape, turn) {
  const o = frame(rig, node, c, f, u, shape);
  o.knob = o.p.clone(); o.p.set(off[0], off[1], off[2]); o.turn = turn;
  return o;
}

function buildFrames(rig) {
  const { id, def, root, parts: P, anchors: A, dims: D } = rig;
  const cls = def.cls, style = def.reload.style;
  const L = {}, R = {};
  const F = (node, p, f, u, s) => frame(rig, node || root, p, f, u, s);
  const Vw = (p, f, u, s) => frame(rig, null, p, f, u, s);
  const gw = D.gripWidth / 2, rake = Math.min(D.gripRake, 0.62), straight = D.gripRake > 0.8;

  // Right hand on the grip: the palm covers the back right of it.
  {
    const phi = 0.42, c = Math.cos(phi), s = Math.sin(phi), r = straight ? 0.5 : rake * 0.72;
    const g = A.gripR;
    R.grip = F(root, [gw * c + 0.0035, g.y + (straight ? 0.006 : 0.004), g.z + 0.013 + (straight ? 0.004 : 0)],
      [s, -Math.sin(r) * 0.8, -c], [0, Math.cos(r), -Math.sin(r)], 'grip');
    R.grip.grip = 1;
  }
  // Left hand at rest. T = where its thumb lies: tip, then the direction in which the knuckle bends out (weapon space).
  let T = null;
  const gx = -gw;
  const foreNode = P.pump || (style === 'break' ? P.barrels : root);
  if (D.support === 'under') {
    const w = D.foreWidth / 2, g = A.gripL;
    L.fore = F(foreNode, [g.x - 0.019 - (w - 0.02) * 0.3, g.y + 0.0005, g.z + 0.014], [0.80, 0.02, -0.60], [-0.56, 0.24, -0.79], 'under');
    // Thinner handguards need fingers that close further.
    const tight = 1 + clamp(0.0225 - w, 0, 0.012) * 26;
    L.fore.shape = SHAPES.under.map((v, i) => (i < 9 ? v * tight : v));
    T = [[-w - 0.0085, g.y + 0.024, g.z - 0.042], [-0.8, 0.5, 0]];
  } else if (D.support === 'angled') {
    // The palm lies on the slope and pushes back: the hand of the plain handguard, tipped by the angle of the slope.
    const g = A.gripL, w = D.foreWidth / 2;
    L.fore = F(root, [g.x - 0.0215, g.y - 0.001, g.z + 0.016], [0.80, 0.28, -0.53], [-0.56, 0.56, -0.61], 'under');
    L.fore.shape = SHAPES.under.map((v, i) => (i < 9 ? v * 1.24 : v));
    T = [[-w - 0.0085, g.y + 0.036, g.z - 0.046], [-0.8, 0.5, 0]];
  } else if (D.support === 'stubby') {
    // Two fingers close round the knob, the index finger points along the handguard.
    const g = A.gripL, w = D.foreWidth / 2;
    L.fore = F(root, [g.x - 0.0175, g.y - 0.007, g.z + 0.022], [-0.16, 0.12, -0.98], [-0.06, 0.99, 0.13], 'stub');
    T = [[-w - 0.0085, g.y + 0.032, g.z - 0.040], [-0.8, 0.5, 0]];
  } else if (D.support === 'foregrip') {
    const g = A.gripL;
    L.fore = F(root, [g.x - 0.0175, g.y, g.z + 0.019], [-0.24, 0.17, -0.96], [0, 1, 0.12], 'post');
  } else {
    // High on the frame, heel of the hand in the gap on the left panel, wrist rolled forward.
    const g = A.gripL, wheel = style === 'cylinder';
    L.fore = F(root, [g.x - 0.0150, g.y + (wheel ? 0.004 : 0.008), g.z + 0.012], [0.22, wheel ? -0.44 : -0.54, wheel ? -0.87 : -0.81], [-0.05, wheel ? 0.86 : 0.80, wheel ? -0.42 : -0.52], 'wrap');
    // Pistol: both thumbs point at the target below the slide. Revolver: thumb over thumb, well behind the cylinder.
    T = wheel ? [[gx - 0.0175, -0.013, -0.064], [-0.8, 0.6, 0.1]] : [[gx - 0.0085, -0.007, -0.090], [-0.8, 0.5, 0.2]];
  }
  if (T) L.fore.thumb = { p: new V3(...T[0]), pole: new V3(...T[1]), node: foreNode };
  L.fore.grip = 2;

  // Magazine: the hand rides on the mesh, wherever the magazine goes.
  if (P.mag) {
    const bb = P.mag.geometry.boundingBox, U = P.mag.userData, r = U.rest, ax = U.axis;
    const bot = r.y + (U.base === undefined ? bb.min.y : U.base);
    const cx = r.x + (bb.min.x + bb.max.x) / 2, w = (bb.max.x - bb.min.x) / 2;
    const up = [-ax.x, -ax.y, -ax.z];
    if (style === 'pistol') {
      const base = bot, z = r.z + ((bot - r.y) * (ax.z / ax.y)) + (id === 'kos' ? 0.008 : 0.006);
      L.mag = F(P.mag, [cx - 0.004, base - 0.004, z + 0.016], [0.42, 0.42, -0.80], [-0.88, 0.10, -0.40], 'pinch');
      L.push = F(P.mag, [cx - 0.004, base - 0.001, z + 0.014], [0.50, 0.12, -0.86], [-0.86, 0.02, -0.50], 'flat');
    } else if (style === 'belt') {
      const y = r.y + bb.min.y * 0.62, z = r.z + (bb.min.z + bb.max.z) / 2;
      L.mag = F(P.mag, [cx - w - 0.003, y, z + 0.014], [-0.10, 0.30, -0.94], [0, 1, 0.3], 'mag');
      L.push = F(P.mag, [cx - 0.01, r.y + bb.min.y - 0.002, z + 0.01], [0.50, 0.15, -0.85], [-0.86, 0, -0.5], 'flat');
    } else {
      const g = A.magGrip, low = Math.max(g.y, bot + 0.035);
      const bz = g.z + (bot - g.y) * (ax.z / ax.y) * 0.6;
      // Fast magazines are torn out by the loop: two fingers through it from the left, the thumb on the floor plate.
      L.mag = U.loop ? F(P.mag, [cx - 0.0215, bot - 0.020, bz + 0.016], [0.52, 0.10, -0.85], [-0.42, 0.86, -0.28], 'hook')
        : F(P.mag, [cx - w - 0.0025, low, g.z + 0.014], [-0.16, 0.42, -0.88], up, 'mag');
      L.push = F(P.mag, [cx - 0.003, bot - (U.loop ? 0.014 : 0.002), bz + 0.012], [0.46, 0.20, -0.86], [-0.88, 0.05, -0.46], 'flat');
    }
  }
  // Charging handle: the hand on the side where the handle sticks out.
  if (P.bolt && style !== 'boltmag') {
    const b = A.bolt, back = P.bolt.userData.travel;
    if (b.x < 0) {
      L.bolt = F(P.bolt, [b.x - 0.026, b.y - 0.002, b.z - 0.014], [0.93, -0.08, -0.30], [0.05, 0.94, -0.30], 'hook');
      L.boltBack = F(root, [b.x - 0.040, b.y + 0.004, b.z - 0.014 + back + 0.012], [0.90, -0.05, -0.38], [0.05, 0.94, -0.30], 'open');
    } else {
      R.bolt = F(P.bolt, [b.x + 0.026, b.y - 0.002, b.z - 0.014], [-0.84, 0.30, -0.44], [0.22, 0.92, 0.20], 'hook');
      R.boltBack = F(root, [b.x + 0.042, b.y + 0.004, b.z - 0.014 + back + 0.012], [-0.80, 0.32, -0.50], [0.22, 0.92, 0.20], 'open');
    }
  }
  if (style === 'boltmag') {
    const b = A.bolt;
    R.bolt = looseFrame(rig, P.bolt, [b.x, b.y, b.z], [0.024, -0.002, 0.030], [-0.48, 0.40, -0.78], [-0.10, 0.86, 0.50], 'pinch', 0.22);
    R.boltBack = R.bolt;
  }
  // Bolt catch on the left side of the receiver; slapped with the flat hand.
  if (HOLDS_OPEN[id] && cls !== 'pistol') {
    const b = A.boltRelease;
    L.release = id === 'orlik'
      ? F(root, [b.x - 0.004, b.y - 0.012, b.z + 0.012], [0.45, 0.30, -0.84], [-0.88, 0.05, -0.46], 'flat')
      : F(root, [b.x - 0.008, b.y - 0.006, b.z + 0.022], [0.14, 0.34, -0.93], [0.05, 0.93, 0.34], 'flat');
  }
  // Overhand grip on a pistol slide.
  if (P.slide) {
    const b = A.bolt;
    const s = P.slide.userData;
    L.slide = F(P.slide, [b.x - 0.010, b.y + 0.018, b.z - 0.030], [0.93, 0.12, -0.34], [0.32, 0.08, 0.94], 'over');
    L.slideBack = F(root, [b.x - 0.022, b.y + 0.040, b.z - 0.030 + s.travel + 0.022], [0.90, 0.20, -0.38], [0.36, 0.14, 0.92], 'open');
  }
  if (style === 'tube' || style === 'break') {
    // The shell sits on the fingertips, thumb behind the rim.
    const h = P.shell;
    L.obj = style === 'tube' ? F(h, [-0.004, -0.028, 0.026], [0.24, 0.40, -0.88], [-0.94, 0.06, -0.32], 'pinch')
      : looseFrame(rig, h, [0, 0, 0], [-0.034, 0.022, 0.034], [0.64, 0.06, -0.76], [0.60, 0.42, 0.54], 'pinch', 0.35);
    if (style === 'tube') {
      // Where the hand ends up when the shell is all the way in; the shell itself is already on its next trip.
      L.seat = F(root, [A.port.x - 0.004, A.port.y + 0.012 - 0.028, A.port.z - 0.052 + 0.026], [0.24, 0.40, -0.88], [-0.94, 0.06, -0.32], 'pinch');
      L.port = F(root, [A.port.x - 0.004, A.port.y - 0.032, A.port.z + 0.050], [0.18, 0.34, -0.92], [-0.95, 0.05, -0.28], 'open');
    }
  }
  if (style === 'break') L.under = F(P.barrels, [-0.006, 0.006, -0.215], [0.80, 0.18, -0.56], [-0.56, 0.18, -0.80], 'under');
  if (style === 'cylinder') {
    const c = A.cylinder;
    L.cyl = F(root, [c.x - 0.018, c.y - 0.004, c.z + 0.020], [0.52, 0.16, -0.84], [-0.28, 0.93, 0.06], 'open');
    L.hold = F(root, [-0.060, 0.000, -0.105], [0.62, 0.42, -0.66], [-0.52, 0.80, -0.10], 'open');
    // The palm comes down on the tip of the ejector rod; muzzle up, so the rod points at the ceiling.
    const eb = P.ejector.geometry.boundingBox, tip = [0, 0, eb.min.z];
    for (let k = P.ejector; k !== root; k = k.parent) { tip[0] += k.userData.rest.x; tip[1] += k.userData.rest.y; tip[2] += k.userData.rest.z; }
    L.eject = looseFrame(rig, P.ejector, tip, [-0.004, 0.004, -0.002], [0.94, 0.20, 0.12], [-0.12, 0.96, -0.1], 'flat', 0);
    L.obj = looseFrame(rig, P.speedloader, [0, 0, 0.030], [-0.021, -0.014, 0.030], [0.16, 0.42, -0.89], [-0.30, 0.88, 0.36], 'mag', 0.1);
  }
  if (style === 'belt') {
    const c = A.coverGrip;
    L.cover = looseFrame(rig, P.cover, [c.x, c.y, c.z], [-0.036, 0.004, 0.020], [0.84, 0.10, -0.53], [-0.20, 0.94, -0.10], 'hook', 0.25);
    L.slap = F(P.cover, [c.x - 0.006, c.y + 0.010, c.z - 0.045], [0.72, -0.10, -0.68], [-0.66, 0.02, -0.74], 'flat');
    const b = A.port;
    L.sweepA = F(root, [b.x + 0.030, b.y + 0.022, b.z + 0.028], [0.80, -0.30, -0.52], [-0.40, 0.60, -0.68], 'flat');
    L.sweepB = F(root, [b.x - 0.080, b.y + 0.030, b.z + 0.050], [0.70, -0.20, -0.68], [-0.40, 0.60, -0.68], 'flat');
    L.belt = F(P.belt, [b.x - 0.046, b.y - 0.006, b.z + 0.020], [0.80, 0.22, -0.55], [-0.30, 0.90, -0.10], 'pinch');
  }
  // View-space places outside of the picture.
  L.vest = Vw([-0.115, -0.450, -0.120], [0.52, -0.42, -0.74], [-0.70, 0.50, -0.50], 'open');
  L.low = Vw([-0.150, -0.430, -0.200], [0.30, 0.30, -0.90], [-0.60, 0.75, 0], 'open');
  R.vest = Vw([0.115, -0.450, -0.120], [-0.52, -0.42, -0.74], [0.70, 0.50, -0.50], 'open');
  // Pencil jab.
  L.jabLow = Vw([-0.150, -0.400, -0.140], [0.10, 0.45, -0.88], [0.20, 0.88, 0.40], 'pencil');
  L.jabBack = Vw([-0.165, -0.200, -0.255], [0.30, 0.08, -0.95], [0.40, 0.90, 0.10], 'pencil');
  L.jabHit = Vw([0.004, -0.095, -0.545], [0.16, 0.02, -0.99], [0.62, 0.78, 0.05], 'pencil');
  L.jabOut = Vw([0.030, -0.215, -0.430], [0.35, -0.30, -0.88], [0.55, 0.80, 0], 'pencil');
  // Overhand throw.
  R.nade = Vw([0.085, -0.140, -0.360], [-0.42, 0.36, -0.82], [-0.10, 0.90, 0.36], 'ball');
  R.nadeUp = Vw([0.262, 0.055, -0.185], [-0.05, 0.86, 0.30], [-0.55, -0.20, 0.80], 'ball');
  R.nadeGo = Vw([0.130, 0.040, -0.520], [-0.12, 0.55, -0.82], [-0.92, 0.20, 0.20], 'open');
  R.nadeEnd = Vw([-0.020, -0.260, -0.400], [-0.45, -0.55, -0.70], [-0.75, 0.55, 0.20], 'open');
  L.pull = Vw([-0.150, -0.185, -0.320], [0.55, 0.25, -0.78], [-0.20, 0.95, 0.15], 'hook');
  // Free arm while running with a pistol.
  L.run = Vw([-0.170, -0.285, -0.250], [0.20, 0.32, -0.92], [0.30, 0.90, 0.20], 'fist');
  return { L, R };
}

// ------------------------------------------------------------------------------------------ choreography

const shift = (pose, ...d) => pose.map((v, i) => v + (d[i] || 0));

function magTimeline(rig, empty) {
  const { id, def, parts } = rig, F = rig.frames;
  const rock = !!def.reload.rock, bull = def.reload.style === 'bullpup', holds = !!HOLDS_OPEN[id];
  const rightRack = !!F.R.bolt;
  // Lifted into the work space in front of the face, magazine well turned to the left hand.
  const W = bull ? [-7, 13.5, -15, 27, 30, -30] : def.cls === 'lmg' ? [-3, 8.5, -3, 15, 9, -17] : def.cls === 'smg' ? [-3.5, 7, -4, 15, 10, -20] : [-3.5, 8, -3.5, 16, 10, -21];
  const at = (t, ...d) => [t, ...shift(W, ...d)];
  const s = { L: null, ch: {}, ev: [] };
  if (!empty) {
    s.pose = [[0, 0, 0, 0, 0, 0, 0], at(0.11), at(0.20, 0.3, -0.5, 0, -1.5, 0, 1), at(0.29, 0.8, -1.2, 0.4, -3.5, -2, 4), at(0.44, 0.8, -0.8, 0.2, -2.5, -1.5, 3),
      at(0.60, 0, 0.4, 0, 1.2, 0.6, -1), at(0.71, 0.2, 0.9, 0, 2, 0, -2), at(0.80, 0, -0.4, 0.2, -1, 0, 0), [0.90, W[0] * 0.35, W[1] * 0.35, W[2] * 0.4, W[3] * 0.3, W[4] * 0.3, W[5] * 0.35], [1, 0, 0, 0, 0, 0, 0]];
    if (!rock) {
      s.L = [['fore', 0, 0.035], ['mag', 0.150, 0.672, [-3, -4, 0]], ['push', 0.744, 0.774, [-1, -3.5, 1]], ['mag', 0.832, 0.864, [-2, -1, 0], 0.7], ['fore', 0.965, 1, [-3, -3, 0]]];
      s.ch = {
        thumb: [0.10, 0, 0.15, 1, 0.19, 1, 0.25, 0], mag: [0.165, 0, 0.245, 1, 0.565, 1, 0.608, 0.80, 0.628, 0.80, 0.672, 0.045, 0.754, 0.045, 0.768, 0, 0.836, 0, 0.850, 0.018, 0.864, 0],
        place: [0.232, 0, 0.385, 1, 0.430, 1, 0.573, 0], tilt: [0.23, 0, 0.31, 0.30, 0.44, 0.34, 0.58, 0.13, 0.635, 0.02, 0.66, 0],
      };
      s.ev = [[0.05, 's', 'cloth', 0.35], [0.160, 's', 'magOut', 0.9], [0.170, 'hit', 'strip'], [0.36, 's', 'cloth', 0.6], [0.410, 'swap'], [0.610, 'hit', 'light'], [0.668, 's', 'magIn', 1], [0.670, 'hit', 'seat'],
        [0.766, 's', 'magTap', 0.9], [0.768, 'hit', 'tap'], [0.850, 'hit', 'grab'], [0.95, 's', 'cloth', 0.3]];
    } else {
      s.L = [['fore', 0, 0.03], ['mag', 0.145, 0.835, [-3, -4, 0]], ['fore', 0.960, 1, [-3, -3, 0]]];
      s.ch = {
        thumb: [0.10, 0, 0.145, 1, 0.21, 1, 0.26, 0], rock: [0.158, 0, 0.222, 1, 0.672, 1, 0.728, 0], mag: [0.205, 0, 0.275, 1, 0.585, 1, 0.664, 0.02, 0.728, 0, 0.775, 0, 0.792, 0.016, 0.812, 0],
        place: [0.262, 0, 0.405, 1, 0.450, 1, 0.600, 0], tilt: [0.26, 0, 0.33, 0.22, 0.45, 0.26, 0.605, 0.10, 0.655, 0],
      };
      s.ev = [[0.05, 's', 'cloth', 0.35], [0.165, 's', 'magOut', 0.9], [0.175, 'hit', 'strip'], [0.37, 's', 'cloth', 0.6], [0.428, 'swap'], [0.660, 's', 'magTap', 0.45], [0.662, 'hit', 'light'],
        [0.722, 's', 'magIn', 1], [0.724, 'hit', 'tap'], [0.792, 'hit', 'grab'], [0.95, 's', 'cloth', 0.3]];
    }
    return s;
  }
  // Empty: the magazine leaves first, the action is closed last.
  const end = [1, 0, 0, 0, 0, 0, 0];
  s.pose = [[0, 0, 0, 0, 0, 0, 0], at(0.085, 0, 0, 0, 2, 0, 1), at(0.17, 0.3, -0.4, 0, -1, 0, 1), at(0.31, 0.5, -0.8, 0.2, -2, -1, 3), at(0.44, 0, 0.4, 0, 1, 0, -1), at(0.56, 0.2, 0.7, 0, 1.6, 0, -2)];
  if (rock) {
    // Hooked magazines are pulled and thrown aside; the right hand leaves the grip for the handle.
    s.L = [['fore', 0, 0.02], ['mag', 0.110, 0.232, [-3, -4, 0]], ['vest', 0.318, 0.322, [-4, 1, 0]], ['mag', 0.352, 0.640], ['fore', 0.745, 1, [-3, -3, 0]]];
    s.ch = {
      thumb: [0.07, 0, 0.115, 1, 0.16, 1, 0.20, 0], rock: [0.120, 0, 0.170, 1, 0.525, 1, 0.572, 0], mag: [0.160, 0, 0.212, 1, 0.458, 1, 0.520, 0.02, 0.572, 0, 0.602, 0, 0.616, 0.015, 0.632, 0],
      place: [0.205, 0, 0.234, 0.22, 0.2345, 1, 0.355, 1, 0.470, 0], tilt: [0.20, 0, 0.23, 0.2, 0.36, 0.26, 0.48, 0.10, 0.515, 0],
      bolt: [0.795, 0, 0.848, 1, 0.871, 1, 0.889, 0],
    };
    s.R = [['grip', 0, 0.665], ['bolt', 0.778, 0.849, [4, 3, 0]], ['boltBack', 0.877, 0.887, [0.6, 0.5, 0.3], 0.9], ['grip', 0.965, 1, [3, 1, 0]]];
    const T = [-W[0] * 0.5, -W[1] * 0.35, 0, -W[3] * 0.35, -W[4] - 6, -W[5] + 15];     // turned over so that the handle faces up
    s.pose.push(at(0.70, ...T.map((v) => v * 0.7)), at(0.78, ...T), at(0.855, T[0], T[1] - 0.4, 1.4, T[3] + 1.5, T[4], T[5] + 3), at(0.89, T[0], T[1], -0.6, T[3] - 1, T[4], T[5]), end);
    s.ev = [[0.03, 's', 'cloth', 0.35], [0.126, 's', 'magOut', 0.9], [0.132, 'hit', 'strip'], [0.234, 'drop', 0.9, -0.25], [0.30, 's', 'cloth', 0.6], [0.345, 'swap'], [0.516, 's', 'magTap', 0.45], [0.518, 'hit', 'light'],
      [0.566, 's', 'magIn', 1], [0.568, 'hit', 'tap'], [0.616, 'hit', 'grab'], [0.800, 's', 'boltBack', 1], [0.846, 'hit', 'back'], [0.873, 's', 'boltForward', 1], [0.889, 'hit', 'close'], [0.97, 's', 'cloth', 0.3]];
    return s;
  }
  s.L = [['fore', 0, 0.02], ['vest', 0.190, 0.200, [-5, -2, 0]], ['mag', 0.222, 0.500], ['push', 0.566, 0.594, [-1, -3.5, 1]]];
  s.ch = {
    thumb: [0.02, 0, 0.055, 1, 0.10, 1, 0.15, 0], mag: [0.060, 0, 0.0845, 0.42, 0.085, 1, 0.395, 1, 0.437, 0.80, 0.455, 0.80, 0.498, 0.045, 0.574, 0.045, 0.586, 0],
    place: [0.0845, 0, 0.085, 1, 0.245, 1, 0.404, 0], tilt: [0.085, 0.3, 0.25, 0.34, 0.41, 0.13, 0.46, 0.02, 0.485, 0],
  };
  s.ev = [[0.03, 's', 'cloth', 0.35], [0.058, 's', 'magOut', 0.9], [0.0843, 'drop', 0, 0], [0.086, 'hit', 'drop'], [0.18, 's', 'cloth', 0.6], [0.205, 'swap'], [0.439, 'hit', 'light'],
    [0.494, 's', 'magIn', 1], [0.496, 'hit', 'seat'], [0.584, 's', 'magTap', 0.9], [0.586, 'hit', 'tap']];
  if (holds && F.L.release) {
    s.L.push(['release', 0.690, 0.735, bull ? [-1, -3, 2] : [-4, -1, 0]], ['fore', 0.900, 1, [-4, -3, 0]]);
    s.pose.push(at(0.68, 0.4, -0.6, 0, -2, 1, 3), at(0.74, 0.8, -0.8, 0, -3, 2, 6), [0.87, W[0] * 0.4, W[1] * 0.35, W[2] * 0.4, W[3] * 0.3, W[4] * 0.35, W[5] * 0.35], end);
    s.ev.push([0.694, 'hit', 'press'], [0.698, 'shut'], [0.699, 's', 'boltForward', 1], [0.712, 'hit', 'close'], [0.93, 's', 'cloth', 0.3]);
  } else if (!rightRack) {
    s.L.push(['bolt', 0.700, 0.776, [-4, 2, 0]], ['boltBack', 0.808, 0.818, [-0.6, 0.5, 0.3], 0.9], ['fore', 0.930, 1, [-4, -2, 0]]);
    s.ch.bolt = [0.715, 0, 0.775, 1, 0.801, 1, 0.820, 0];
    const T = [0.5, -2.5, 0, -7, -2, 8];
    s.pose.push(at(0.70, ...T), at(0.78, T[0], T[1], 1.4, T[3] + 1.5, T[4], T[5] + 2), at(0.82, T[0], T[1], -0.5, T[3] - 1, T[4], T[5]), end);
    s.ev.push([0.720, 's', 'boltBack', 1], [0.772, 'hit', 'back'], [0.804, 's', 'boltForward', 1], [0.820, 'hit', 'close'], [0.95, 's', 'cloth', 0.3]);
  } else {
    s.L.push(['fore', 0.715, 1, [-4, -3, 0]]);
    s.R = [['grip', 0, 0.630], ['bolt', 0.745, 0.826, [4, 3, 0]], ['boltBack', 0.858, 0.868, [0.6, 0.5, 0.3], 0.9], ['grip', 0.955, 1, [3, 1, 0]]];
    s.ch.bolt = [0.765, 0, 0.825, 1, 0.851, 1, 0.870, 0];
    const T = [-W[0] * 0.5, -W[1] * 0.35, 0, -W[3] * 0.35, -W[4] - 6, -W[5] + 15];
    s.pose.push(at(0.67, ...T.map((v) => v * 0.7)), at(0.75, ...T), at(0.83, T[0], T[1] - 0.4, 1.4, T[3] + 1.5, T[4], T[5] + 3), at(0.87, T[0], T[1], -0.6, T[3] - 1, T[4], T[5]), end);
    s.ev.push([0.770, 's', 'boltBack', 1], [0.822, 'hit', 'back'], [0.854, 's', 'boltForward', 1], [0.870, 'hit', 'close'], [0.96, 's', 'cloth', 0.3]);
  }
  void parts;
  return s;
}

function pistolTimeline(rig, empty) {
  const W = [-1.5, 6.5, 5.5, 20, 13, -24];
  const at = (t, ...d) => [t, ...shift(W, ...d)];
  const end = [1, 0, 0, 0, 0, 0, 0];
  if (!empty) {
    return {
      L: [['fore', 0, 0.025], ['mag', 0.135, 0.655, [-4, -3, 0]], ['push', 0.746, 0.780, [0, -4, 1]], ['fore', 0.940, 1, [-4, -1.5, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], at(0.12), at(0.24, 0.2, -0.6, 0, -3, -1, 3), at(0.42, 0.2, -0.3, 0, -1.5, -1, 2), at(0.60, 0, 0.3, 0, 1.5, 0, -1), at(0.72, 0, 0.8, 0, 2.5, 0, -1), at(0.80, 0, -0.5, 0, -2, 0, 1), [0.91, -0.4, 1.8, 1.2, 4, 3, -6], end],
      ch: {
        thumb: [0.07, 0, 0.125, 1, 0.165, 1, 0.23, 0], mag: [0.140, 0, 0.235, 1, 0.558, 1, 0.600, 0.80, 0.612, 0.80, 0.655, 0.05, 0.758, 0.05, 0.771, 0],
        place: [0.215, 0, 0.385, 1, 0.415, 1, 0.568, 0], tilt: [0.21, 0, 0.30, 0.25, 0.42, 0.30, 0.57, 0.12, 0.62, 0],
      },
      ev: [[0.04, 's', 'cloth', 0.3], [0.132, 's', 'magOut', 0.8], [0.145, 'hit', 'strip'], [0.36, 's', 'cloth', 0.5], [0.400, 'swap'], [0.602, 'hit', 'light'], [0.651, 's', 'magIn', 0.95], [0.655, 'hit', 'seat'],
        [0.769, 's', 'magTap', 0.85], [0.771, 'hit', 'tap'], [0.93, 's', 'cloth', 0.25]],
    };
  }
  const s = {
    L: [['fore', 0, 0.02], ['vest', 0.188, 0.192, [-5, -1, 0]], ['mag', 0.232, 0.512], ['push', 0.588, 0.616, [0, -4, 1]]],
    pose: [[0, 0, 0, 0, 0, 0, 0], at(0.09, 0, 0, 0, 3, 0, 4), at(0.19, 0.2, -0.4, 0, -1.5, 0, 1), at(0.33, 0.2, -0.3, 0, -1.5, -1, 2), at(0.46, 0, 0.3, 0, 1.5, 0, -1), at(0.57, 0, 0.7, 0, 2.5, 0, -1)],
    ch: {
      thumb: [0.02, 0, 0.055, 1, 0.09, 1, 0.14, 0], mag: [0.060, 0, 0.0845, 0.45, 0.085, 1, 0.415, 1, 0.457, 0.80, 0.470, 0.80, 0.511, 0.05, 0.597, 0.05, 0.609, 0],
      place: [0.0845, 0, 0.085, 1, 0.255, 1, 0.425, 0], tilt: [0.085, 0.25, 0.26, 0.30, 0.43, 0.12, 0.48, 0],
    },
    ev: [[0.03, 's', 'cloth', 0.3], [0.058, 's', 'magOut', 0.8], [0.0843, 'drop', 0, 0], [0.086, 'hit', 'drop'], [0.19, 's', 'cloth', 0.5], [0.215, 'swap'], [0.459, 'hit', 'light'], [0.507, 's', 'magIn', 0.95], [0.511, 'hit', 'seat'],
      [0.607, 's', 'magTap', 0.85], [0.609, 'hit', 'tap'], [0.94, 's', 'cloth', 0.25]],
  };
  if (rig.id === 'dzieciol') {
    // Heavy slide: pulled over the top with the whole hand and let go.
    s.L.push(['slide', 0.732, 0.783, [-3, 5, 0]], ['slideBack', 0.812, 0.822, [0, 0.6, 0.3], 0.9], ['fore', 0.945, 1, [-6, 1, 0]]);
    s.ch.slide = [0.740, 1, 0.782, 1.12, 0.808, 1.12, 0.823, 0];
    s.pose.push(at(0.71, 0.5, -3, -1, -12, -8, 14), at(0.79, 0.5, -3, 0.8, -11, -8, 16), at(0.83, 0.5, -3.2, -1, -14, -8, 14), [0.92, -0.3, 0.8, 0.8, 1, 1, -2], end);
    s.ev.push([0.744, 's', 'slideBack', 0.9], [0.778, 'hit', 'back'], [0.808, 'free'], [0.809, 's', 'slideForward', 1], [0.823, 'hit', 'close']);
  } else {
    // Light slide: the right thumb drops the catch while the left hand is still coming back.
    s.L.push(['fore', 0.835, 1, [-4, -1.5, 0]]);
    s.ch.thumb.push(0.62, 0, 0.675, 2, 0.72, 2, 0.79, 0);
    s.pose.push(at(0.67, 0.3, -1.5, 0, -6, -4, 8), [0.80, -0.6, 2.2, 1.6, 6, 4, -6], end);
    s.ev.push([0.690, 'shut'], [0.691, 's', 'slideForward', 1], [0.704, 'hit', 'close']);
  }
  return s;
}

const TIMELINES = {
  tube(rig, T) {
    const W = [-4, 9.5, -3, 24, 16, -52], at = (t, ...d) => [t, ...shift(W, ...d)];
    T.tubeStart = {
      L: [['fore', 0, 0.06], ['obj', 0.80, 1, [-5, -2, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], at(0.62), at(1)],
      ch: { obj: [0, 1, 1, 1], objPlace: [0, 1, 1, 1], objTwist: [0, 1, 1, 1] },
      ev: [[0.08, 's', 'cloth', 0.5], [0.80, 'show']],
    };
    T.tubeShell = {
      L: [['obj', 0, 0.650], ['seat', 0.651, 0.665], ['obj', 1, 1, [-4, -2, 1]]],
      pose: [at(0), at(0.40, 0, 0.3, 0, 1, 0, 0), at(0.72, 0.2, 0.8, -0.4, 2.2, 0, -1.5), at(1)],
      ch: { objPlace: [0.0, 1, 0.37, 0, 0.655, 0, 0.656, 1], obj: [0.37, 1, 0.46, 0.72, 0.650, 0, 0.655, 0, 0.656, 1], objTwist: [0.04, 1, 0.40, 0.35, 0.51, 0] },
      ev: [[0.42, 'hit', 'light'], [0.624, 's', 'shellIn', 0.95], [0.642, 'hit', 'seat'], [0.652, 'hide'], [0.92, 'show']],
    };
    const last = (rack, t0) => ({
      L: rack ? [['port', 0, 0.02], ['fore', 0.44, 1, [-3, -3, 0]]] : [['port', 0, 0.02], ['fore', 0.70, 1, [-3, -3, 0]]],
      pose: rack ? [at(0), [0.40, -1, 3, -1, 8, 5, -12], [0.62, -0.5, 1.5, 1.4, 5, 2, -4], [0.80, -0.3, 0.6, -1, 1, 1, -2], [1, 0, 0, 0, 0, 0, 0]] : [at(0), [0.6, -1, 2.5, -1, 6, 4, -10], [1, 0, 0, 0, 0, 0, 0]],
      ch: rack ? { pump: [0.46, 0, 0.62, 1, 0.66, 1, 0.82, 0] } : {},
      ev: rack ? [[0.05, 's', 'cloth', 0.4], [0.47, 's', 'pumpBack', 1], [0.61, 'hit', 'back'], [0.67, 's', 'pumpForward', 1], [0.815, 'hit', 'close']] : [[0.05, 's', 'cloth', 0.4]],
      t0,
    });
    T.tubeEnd = last(false); T.tubeEndRack = last(true);
    T.tubeLast = {
      L: [['obj', 0, 0.650], ['port', 0.86, 1, [0, -1, 1]]], pose: T.tubeShell.pose,
      ch: { objPlace: [0.0, 1, 0.37, 0], obj: [0.37, 1, 0.46, 0.72, 0.650, 0], objTwist: [0.04, 1, 0.40, 0.35, 0.51, 0] },
      ev: [[0.42, 'hit', 'light'], [0.624, 's', 'shellIn', 0.95], [0.642, 'hit', 'seat'], [0.670, 'hide']],
    };
    T.cycle = {
      L: [['fore', 0, 1]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.14, 0, -0.3, 0.2, -1, 0, 0.5], [0.42, -0.3, -0.9, 1.2, -4.5, 0.8, 4], [0.52, -0.2, -0.7, 0.9, -4, 0.8, 4], [0.78, 0, 0.2, -1.1, 1.2, -0.2, 0.5], [1, 0, 0, 0, 0, 0, 0]],
      ch: { pump: [0.10, 0, 0.42, 1, 0.50, 1, 0.80, 0] },
      ev: [[0.13, 's', 'pumpBack', 1], [0.40, 'eject'], [0.415, 'hit', 'back'], [0.53, 's', 'pumpForward', 1], [0.79, 'hit', 'close']],
    };
    T.check = {
      L: [['fore', 0, 1]], pose: [[0, 0, 0, 0, 0, 0, 0], [0.24, -3, 4, 0, 6, 10, 24], [0.62, -3, 4.2, 0.4, 7, 12, 27], [1, 0, 0, 0, 0, 0, 0]],
      ch: { pump: [0.24, 0, 0.36, 0.42, 0.62, 0.42, 0.74, 0] }, ev: [[0.25, 's', 'pumpBack', 0.45], [0.72, 's', 'pumpForward', 0.6], [0.74, 'hit', 'light']],
    };
  },
  break(rig, T) {
    const make = (empty) => {
      const e = empty ? 1 : 1.03;
      return {
        L: [['fore', 0, 0.300], ['vest', 0.425, 0.440, [-4, -2, 0]], ['obj', 0.465, 0.690], ['under', 0.790, 0.880, [-4, -2, 0]], ['fore', 0.955, 1]],
        pose: [[0, 0, 0, 0, 0, 0, 0], [0.07, -1, 1.5, 0, -6, 2, 5], [0.17, -4, 7, 1, 12, 9, 8], [0.25, -5, 9.5, 2.5, 38, 10, 10], [0.31, -5, 9, 2.5, 34, 10, 9], [0.42, -4.5, 7, 0, 6, 9, -4], [0.58, -4.5, 7, 0, 3, 9, -7],
          [0.70, -4.5, 7.3, 0.2, 4, 9, -7], [0.80, -4, 6, 0, -2, 7, -15], [0.86, -2.5, 4.5, -0.5, 6, 4, 7], [1, 0, 0, 0, 0, 0, 0]],
        ch: {
          thumb: [0.02, 0, 0.055, 1, 0.09, 1, 0.14, 0], barrels: [0.065, 0, 0.165, 1, 0.835, 1, 0.875, 0], rounds: [0.205, 0, 0.250, 1, 0.2505, 0], hammer: [0.06, 0, 0.16, 1],
          objPlace: [0.445, 1, 0.590, 0], obj: [0, 1, 0.600, 1, 0.665, 0.25, 0.700, 0], objTwist: [0.45, 1, 0.60, 0.2, 0.64, 0],
        },
        ev: [[0.02, 's', 'cloth', 0.35], [0.066, 's', 'breakOpen', 1], [0.160, 'hit', 'slam'], [0.205, 's', 'shellIn', 0.4], [0.249, 'fling'], [0.40, 's', 'cloth', 0.6], [0.445, 'show'],
          [0.630 * e, 's', 'shellIn', 0.9], [0.690, 's', 'shellIn', 0.9], [0.694, 'hit', 'light'], [0.702, 'loaded'], [0.836, 'hit', 'flick'], [0.866, 's', 'breakClose', 1], [0.876, 'hit', 'tap'], [0.96, 's', 'cloth', 0.3]],
      };
    };
    T.reload = make(false); T.reloadEmpty = make(true);
    T.check = {
      L: [['fore', 0, 1]], pose: [[0, 0, 0, 0, 0, 0, 0], [0.22, -3, 5, 0, 10, 8, 8], [0.62, -3, 5.4, 0, 12, 9, 10], [1, 0, 0, 0, 0, 0, 0]],
      ch: { barrels: [0.12, 0, 0.30, 0.55, 0.62, 0.55, 0.76, 0] }, ev: [[0.12, 's', 'breakOpen', 0.7], [0.74, 's', 'breakClose', 0.8], [0.76, 'hit', 'seat']],
    };
  },
  cylinder(rig, T) {
    const s = {
      L: [['fore', 0, 0.030], ['cyl', 0.095, 0.120, [-3, 1, 0]], ['hold', 0.165, 0.205], ['eject', 0.245, 0.318, [-3, -3, -2]], ['vest', 0.420, 0.435, [-5, -2, 0]], ['obj', 0.460, 0.735], ['cyl', 0.815, 0.838, [-4, 0, 0]],
        ['cylShut', 0.862, 0.875], ['fore', 0.960, 1, [-3, -2, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.08, -2, 5, 4, 8, 6, -8], [0.16, -3, 7, 6, 20, 10, -12], [0.235, -4, 5, 5, 60, 8, -4], [0.31, -4, 5, 5, 62, 8, -4], [0.42, -3, 6.5, 1.5, -10, 12, -10], [0.57, -3, 6.5, 0, -15, 14, -10],
        [0.70, -3, 6.6, 0, -14, 14, -10], [0.80, -2.6, 5.5, 1.5, 4, 9, 4], [0.87, -2, 4, 2, 8, 6, 9], [1, 0, 0, 0, 0, 0, 0]],
      ch: {
        thumb: [0.03, 0, 0.075, 2, 0.12, 2, 0.17, 0], cyl: [0.095, 0, 0.165, 1, 0.835, 1, 0.866, 0], eject: [0.268, 0, 0.282, 1, 0.296, 1, 0.318, 0], rounds: [0.268, 0, 0.282, 0.8, 0.2825, 0],
        objPlace: [0.445, 1, 0.600, 0], obj: [0, 1, 0.610, 1, 0.668, 0], objTwist: [0.45, 1, 0.60, 0, 0.676, 0, 0.706, -0.55], drum: [0.815, 0, 0.90, 1],
      },
      ev: [[0.02, 's', 'cloth', 0.35], [0.078, 's', 'cylOpen', 1], [0.130, 'hit', 'press'], [0.268, 's', 'boltForward', 0.55], [0.272, 'hit', 'slam'], [0.283, 'casings'], [0.40, 's', 'cloth', 0.6], [0.440, 'show'], [0.612, 'hit', 'light'],
        [0.664, 's', 'shellIn', 1], [0.668, 'hit', 'seat'], [0.690, 's', 'safety', 0.8], [0.704, 'loaded'], [0.728, 'dropObj'], [0.850, 's', 'cylClose', 1], [0.866, 'hit', 'tap'], [0.95, 's', 'cloth', 0.3]],
    };
    T.reload = s; T.reloadEmpty = s;
    T.check = {
      L: [['fore', 0, 0.05], ['cyl', 0.20, 0.24, [-3, 1, 0]], ['hold', 0.36, 0.60], ['cyl', 0.70, 0.72, [-2, 0, 0]], ['cylShut', 0.77, 0.79], ['fore', 0.95, 1, [-3, -2, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.22, -3, 6, 5, 8, 10, -10], [0.45, -4, 8, 7, -14, 14, -8], [0.62, -4, 8, 7, -14, 14, -8], [0.78, -2, 5, 4, 6, 7, 6], [1, 0, 0, 0, 0, 0, 0]],
      ch: { cyl: [0.20, 0, 0.36, 1, 0.70, 1, 0.775, 0], thumb: [0.08, 0, 0.17, 2, 0.24, 2, 0.32, 0] }, ev: [[0.17, 's', 'cylOpen', 0.8], [0.76, 's', 'cylClose', 0.9], [0.775, 'hit', 'seat']],
    };
  },
  belt(rig, T) {
    const make = (empty) => {
      const k = empty ? 0.90 : 1, o = empty ? 0.0 : 0;
      const t = (x) => x * k + o;
      const W = [-6, 5, -6, 8, 14, -8], at = (x, ...d) => [t(x), ...shift(W, ...d)];
      const s = {
        L: [['fore', 0, 0.02], ['cover', t(0.100), t(0.185), [-4, 5, 0]], ['sweepA', t(0.235), t(0.245), [-3, 1, 0]], ['sweepB', t(0.285), t(0.290)], ['mag', t(0.345), t(0.690), [-5, -3, 0]], ['belt', t(0.752), t(0.815), [-2, 1, 0]],
          ['cover', t(0.862), t(0.892), [-3, 6, 0]], ['slap', t(0.912), t(0.930), [0, 1, 0]], ['fore', empty ? 0.915 : 0.985, 1, [-5, 1, 0]]],
        pose: [[0, 0, 0, 0, 0, 0, 0], at(0.09), at(0.17, 0, -0.8, 0, -3, 0, 2), at(0.28, 0.5, -0.5, 0, -2, 0, -2), at(0.37, 0, 1.6, 0, 4, 2, -8), at(0.50, 0, 1.2, 0, 3, 2, -6), at(0.645, 0, 2.0, 0, 5, 2, -8), at(0.75, 0.4, -0.2, 0, -3, 0, 2),
          at(0.86, 0.2, -0.4, 0, -3, 0, 3), at(0.925, 0, -1.2, 0, -5, 0, 2)],
        ch: {
          cover: [t(0.120), 0, t(0.190), 1, t(0.868), 1, t(0.905), 0.10, t(0.918), 0.10, t(0.927), 0], mag: [t(0.360), 0, t(0.405), 1, t(0.592), 1, t(0.650), 0.05, t(0.664), 0], place: [t(0.395), 0, t(0.480), 1, t(0.520), 1, t(0.600), 0],
          tilt: [0, 0], belt: [t(0.748), -3.2, t(0.758), -3.2, t(0.812), 0], thumb: [0, 0],
        },
        ev: [[0.02, 's', 'cloth', 0.4], [t(0.118), 's', 'coverOpen', 1], [t(0.186), 'hit', 'grab'], [t(0.245), 's', 'belt', 0.6], [t(0.268), 'links'], [t(0.362), 's', 'magOut', 1], [t(0.372), 'hit', 'strip'], [t(0.46), 's', 'cloth', 0.7], [t(0.500), 'swap'],
          [t(0.644), 's', 'magIn', 1], [t(0.652), 'hit', 'seat'], [t(0.755), 's', 'belt', 1], [t(0.757), 'beltOn'], [t(0.812), 'hit', 'light'], [t(0.915), 's', 'coverClose', 1], [t(0.927), 'hit', 'slam'], [0.975, 's', 'cloth', 0.3]],
      };
      if (empty) {
        // The right hand cocks the action while the left one returns to the handguard.
        s.R = [['grip', 0, 0.815], ['bolt', 0.868, 0.913, [4, 3, 0]], ['boltBack', 0.934, 0.940, [0.6, 0.5, 0.3], 0.9], ['grip', 0.985, 1, [3, 1, 0]]];
        s.ch.bolt = [0.874, 0, 0.912, 1, 0.932, 1, 0.948, 0];
        s.pose.push([0.875, -2.5, 2, -3, 2, 0, 12], [0.915, -2.5, 1.8, -1.6, 3, 0, 13], [0.945, -1.5, 1, -2.6, 0, 0, 7]);
        s.ev.push([0.876, 's', 'boltBack', 1], [0.910, 'hit', 'back'], [0.934, 's', 'boltForward', 1], [0.948, 'hit', 'close']);
      }
      s.pose.push([1, 0, 0, 0, 0, 0, 0]);
      return s;
    };
    T.reload = make(false); T.reloadEmpty = make(true);
    T.check = {
      L: [['fore', 0, 0.05], ['cover', 0.24, 0.70, [-4, 5, 0]], ['fore', 0.96, 1, [-5, 0, 0]]], pose: [[0, 0, 0, 0, 0, 0, 0], [0.25, -5, 4, -4, 6, 10, 0], [0.60, -5, 4, -4, 5, 11, 1], [1, 0, 0, 0, 0, 0, 0]],
      ch: { cover: [0.25, 0, 0.42, 0.42, 0.56, 0.42, 0.68, 0] }, ev: [[0.25, 's', 'coverOpen', 0.6], [0.67, 's', 'coverClose', 0.8], [0.68, 'hit', 'seat']],
    };
  },
  boltmag(rig, T) {
    const W = [-3.5, 8, -3, 15, 10, -20], at = (t, ...d) => [t, ...shift(W, ...d)];
    // Tactical: only the magazine is changed. Empty: the bolt is opened first, the spent case thrown out, closed last.
    T.reload = {
      L: [['fore', 0, 0.04], ['mag', 0.175, 0.682, [-3, -4, 0]], ['push', 0.744, 0.780, [-1, -3, 1]], ['fore', 0.945, 1, [-3, -3, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], at(0.13), at(0.24, 0.3, -0.8, 0, -2, 0, 2), at(0.42, 0.4, -0.6, 0, -2, -1, 3), at(0.60, 0, 0.4, 0, 1, 0, -1), at(0.72, 0, 0.8, 0, 2, 0, -1), at(0.80, 0, -0.4, 0, -1, 0, 1), [0.90, -1, 2.6, -1, 5, 3, -6], [1, 0, 0, 0, 0, 0, 0]],
      ch: {
        thumb: [0, 0], mag: [0.190, 0, 0.270, 1, 0.580, 1, 0.628, 0.70, 0.643, 0.70, 0.682, 0.06, 0.756, 0.06, 0.769, 0], place: [0.255, 0, 0.405, 1, 0.445, 1, 0.590, 0], tilt: [0.25, 0, 0.33, 0.22, 0.45, 0.26, 0.595, 0.10, 0.645, 0],
      },
      ev: [[0.04, 's', 'cloth', 0.35], [0.185, 's', 'magOut', 0.9], [0.195, 'hit', 'strip'], [0.38, 's', 'cloth', 0.6], [0.428, 'swap'], [0.630, 'hit', 'light'], [0.678, 's', 'magIn', 1], [0.682, 'hit', 'seat'], [0.767, 's', 'magTap', 0.9], [0.769, 'hit', 'tap'], [0.94, 's', 'cloth', 0.3]],
    };
    T.reloadEmpty = {
      R: [['grip', 0, 0.010], ['bolt', 0.075, 0.195, [3, 3, 0]], ['grip', 0.270, 0.780, [3, 1, 0]], ['bolt', 0.840, 0.930, [3, 3, 0]], ['grip', 0.985, 1, [3, 1, 0]]],
      L: [['fore', 0, 0.170], ['mag', 0.290, 0.650, [-3, -4, 0]], ['push', 0.697, 0.727, [-1, -3, 1]], ['fore', 0.845, 1, [-3, -3, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.09, -1.4, 0.8, -2.4, -3, 1, 9], [0.18, -1.6, 0.8, -1.4, -2, 1, 11], at(0.29), at(0.36, 0.3, -0.7, 0, -2, 0, 2), at(0.48, 0.4, -0.6, 0, -2, -1, 3), at(0.60, 0, 0.4, 0, 1, 0, -1), at(0.68, 0, 0.8, 0, 2, 0, -1),
        at(0.75, 0.5, -1.5, 0, -4, -2, 6), [0.84, -1.6, 1.0, -1.8, -2, 1, 10], [0.90, -1.4, 0.8, -3.0, -3, 1, 10], [1, 0, 0, 0, 0, 0, 0]],
      ch: {
        lift: [0.080, 0, 0.118, 1, 0.895, 1, 0.925, 0], bolt: [0.118, 0, 0.165, 1, 0.848, 1, 0.892, 0], mag: [0.300, 0, 0.360, 1, 0.560, 1, 0.602, 0.70, 0.613, 0.70, 0.649, 0.06, 0.706, 0.06, 0.717, 0],
        place: [0.345, 0, 0.455, 1, 0.480, 1, 0.572, 0], tilt: [0.34, 0, 0.40, 0.22, 0.48, 0.26, 0.58, 0.10, 0.62, 0], thumb: [0, 0],
      },
      ev: [[0.02, 's', 'cloth', 0.35], [0.084, 's', 'boltUp', 1], [0.122, 's', 'boltBack', 1], [0.160, 'eject'], [0.165, 'hit', 'back'], [0.298, 's', 'magOut', 0.9], [0.306, 'hit', 'strip'], [0.44, 's', 'cloth', 0.6], [0.467, 'swap'], [0.646, 's', 'magIn', 1],
        [0.649, 'hit', 'seat'], [0.715, 's', 'magTap', 0.9], [0.717, 'hit', 'tap'], [0.852, 's', 'boltForward', 1], [0.892, 'hit', 'close'], [0.902, 's', 'boltDown', 1], [0.925, 'hit', 'light']],
    };
    T.cycle = {
      R: [['grip', 0, 0.015], ['bolt', 0.165, 0.830, [3, 3, 0]], ['grip', 0.975, 1, [3, 1, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.18, -0.6, -0.2, -0.8, -1.2, 0.3, 3], [0.30, -1.0, 0.2, -1.8, 0.5, 1.0, 7], [0.46, -1.2, 0, -0.9, 1.4, 1.4, 8], [0.56, -1.1, 0, -1.2, 1, 1.2, 7], [0.70, -0.8, -0.2, -2.6, -1.2, 0.6, 5], [0.82, -0.4, -0.5, -1.0, -1.4, 0.2, 2], [1, 0, 0, 0, 0, 0, 0]],
      ch: { lift: [0.170, 0, 0.285, 1, 0.700, 1, 0.815, 0], bolt: [0.285, 0, 0.440, 1, 0.520, 1, 0.690, 0] },
      ev: [[0.185, 's', 'boltUp', 0.9], [0.300, 's', 'boltBack', 1], [0.425, 'eject'], [0.440, 'hit', 'back'], [0.535, 's', 'boltForward', 1], [0.690, 'hit', 'close'], [0.730, 's', 'boltDown', 0.9], [0.812, 'hit', 'light']],
    };
  },
};

function buildTimelines(rig) {
  const style = rig.def.reload.style, F = rig.frames, T = {};
  const pistol = rig.def.cls === 'pistol', bull = style === 'bullpup';
  if (style === 'mag' || style === 'bullpup') { T.reload = magTimeline(rig, false); T.reloadEmpty = magTimeline(rig, true); }
  else if (style === 'pistol') { T.reload = pistolTimeline(rig, false); T.reloadEmpty = pistolTimeline(rig, true); }
  else {
    if (style === 'cylinder') {
      const c = rig.anchors.cylinder;
      F.L.cylShut = frame(rig, rig.root, [c.x - 0.010, c.y - 0.002, c.z + 0.018], [0.42, 0.20, -0.88], [-0.10, 0.97, 0.20], 'flat');
    }
    TIMELINES[style](rig, T);
  }
  // Leaves the hands where they must end up after an interrupted action.
  T.finish = {
    L: F.L.mag ? [['mag', 0, 0.42], ['fore', 1, 1, [-2, -2, 0]]] : [['fore', 0, 1]],
    pose: [[0, -1, 2, 0, 4, 2, -5], [0.45, -0.6, 1.2, 0, 2, 1, -3], [1, 0, 0, 0, 0, 0, 0]], ev: [[0.36, 's', 'magIn', 0.9], [0.37, 'hit', 'seat']],
  };
  T.settle = { L: [['fore', 0, 1]], pose: [[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0]] };
  T.draw = {
    L: pistol ? [['low', 0, 0.30], ['fore', 0.80, 1, [-3, -1, 2]]] : [['low', 0, 0.12], ['fore', 0.62, 1, [-3, -2, 2]]],
    pose: [[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0]],
    ev: [[0.02, 's', 'draw', 0.8], [pistol ? 0.78 : 0.60, 'hit', 'grab'], [0.66, 's', 'raise', 0.55]],
  };
  if (!T.check) {
    const W = bull ? [-6, 12, -14, 22, 28, -28] : pistol ? [-1.5, 5.5, 5, 14, 12, -26] : [-3, 7, -3, 13, 10, -24];
    T.check = {
      L: [['fore', 0, 0.04], ['mag', 0.24, 0.735, [-3, -4, 0]], ['fore', 0.965, 1, [-3, -3, 0]]],
      pose: [[0, 0, 0, 0, 0, 0, 0], [0.20, ...W], [0.42, ...shift(W, 0.4, 0.8, 0, 2, 2, -6)], [0.58, ...shift(W, 0.4, 0.9, 0, 2, 2.4, -7)], [0.72, ...shift(W, 0, 0.5, 0, 1, 0, 0)], [1, 0, 0, 0, 0, 0, 0]],
      ch: rig.parts.mag && rig.parts.mag.userData.rock
        ? { thumb: [0.18, 0, 0.25, 1, 0.31, 1, 0.38, 0], rock: [0.27, 0, 0.37, 0.85, 0.59, 0.85, 0.69, 0] }
        : { thumb: [0.18, 0, 0.25, 1, 0.31, 1, 0.38, 0], mag: [0.27, 0, 0.38, 0.46, 0.59, 0.46, 0.69, 0] },
      ev: [[0.265, 's', 'magOut', 0.55], [0.68, 's', 'magIn', 0.7], [0.69, 'hit', 'seat']],
    };
  }
  // Turned to both sides in the hands: left flank, a look into the chamber, right flank.
  const kb = pistol ? 1 : 0.8;
  T.inspect = {
    L: [['fore', 0, 1]],
    pose: [[0, 0, 0, 0, 0, 0, 0], [0.14, -5 * kb, 5, 1, 12, 26 * kb, -30], [0.30, -5.5 * kb, 5.6, 1, 14, 31 * kb, -36], [0.42, -5 * kb, 5, 0.6, 10, 24 * kb, -24], [0.56, -6 * kb, 5.5, 2, 6, -10 * kb, 34], [0.74, -6.4 * kb, 6, 2.4, 8, -15 * kb, 41], [0.86, -3 * kb, 2.6, 1, 4, -4, 16], [1, 0, 0, 0, 0, 0, 0]],
    ch: rig.parts.slide ? { slide: [0.60, 0, 0.66, 0.34, 0.74, 0.34, 0.785, 0] } : {},
    ev: [[0.02, 's', 'cloth', 0.4], [0.45, 's', 'cloth', 0.4], [0.90, 's', 'cloth', 0.3], [0.93, 'hit', 'settle']], soft: true,
  };
  if (rig.parts.slide) { T.inspect.L = [['fore', 0, 0.48], ['slide', 0.575, 0.785, [-2, 5, 0]], ['fore', 0.92, 1, [-4, 0, 0]]]; T.inspect.ev.push([0.61, 's', 'slideBack', 0.45], [0.775, 's', 'slideForward', 0.55]); }
  T.dry = {
    L: [['fore', 0, 1]],
    pose: [[0, 0, 0, 0, 0, 0, 0], [0.12, 0, -0.2, 0, -0.8, 0, 0], [0.42, -1.5, 1.6, 1, 4, 3, 17], [0.68, -1.6, 1.7, 1, 4.4, 3.4, 18.5], [1, 0, 0, 0, 0, 0, 0]], ev: [[0.30, 's', 'cloth', 0.25]], soft: true,
  };
  T.mode = {
    L: [['fore', 0, 1]], pose: [[0, 0, 0, 0, 0, 0, 0], [0.35, -0.3, 0.5, 0, 0.8, 0.8, -4], [1, 0, 0, 0, 0, 0, 0]],
    ch: { thumb: [0.05, 0, 0.32, 1, 0.48, 1, 0.8, 0] }, ev: [[0.36, 'hit', 'press']], soft: true,
  };
  T.melee = {
    L: [['fore', 0, 0.01], ['jabBack', 0.265, 0.33, [-5, -7, 4]], ['jabHit', 0.585, 0.625], ['jabOut', 0.765, 0.775, [2, -2, 0]], ['fore', 0.985, 1, [-3, -4, 2]]],
    pose: [[0, 0, 0, 0, 0, 0, 0], [0.24, 3.5, -4.5, 4, 10, -13, -12], [0.55, 5.5, -6, 6.5, 6, -21, -17], [0.74, 4, -4.5, 5, 4, -13, -10], [1, 0, 0, 0, 0, 0, 0]],
    ev: [[0.05, 's', 'cloth', 0.6], [0.07, 'knife', 1], [0.44, 'hit', 'jab'], [0.86, 'knife', 0]],
  };
  T.throw = {
    L: [['fore', 0, 0.02], ['pin', 0.245, 0.285, [-4, -3, 0]], ['pull', 0.375, 0.470, [-1, 0, 0], 0], ['low', 0.640, 0.700], ['fore', 0.985, 1, [-3, -2, 0]]],
    R: [['grip', 0, 0.02], ['vest', 0.125, 0.130], ['nade', 0.250, 0.345], ['nadeUp', 0.485, 0.505, [4, 3, 0]], ['nadeGo', 0.618, 0.622, [1.5, 7, 0], 0], ['nadeEnd', 0.745, 0.750, [0, 0, -5]], ['grip', 0.900, 1, [4, -5, 0]]],
    pose: [[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0, 0]],
    ch: { stow: [0, 0, 0.160, 1, 0.700, 1, 0.960, 0] },
    ev: [[0.03, 's', 'cloth', 0.7], [0.128, 'nadeShow'], [0.292, 's', 'pin', 1], [0.55, 'hit', 'toss'], [0.618, 'nadeGo'], [0.74, 's', 'raise', 0.5]],
  };
  const out = {};
  for (const k in T) out[k] = compile(rig, k, T[k]);
  return out;
}

// ------------------------------------------------------------------------------------------ arm and finger mesh

// Colours of the coat, set by setCoat: 0 fur, 1 scarf, 2 pale toes, 3 root of a lock, 4 its tip, 5 fold of the cuff.
const INKS = 6;

/** Ring: [segment, position on it 0..1, offset along it, radius a, radius b, axial part of the normal, colour index, locks: how far every
 *  second vertex reaches out along the arm and away from it]. */
function fingerRings(seg, r) {
  const o = [[0, 0, -r[0], 0, 0, -1, 0], [0, 0, -r[0] * 0.7, r[0] * 0.71, r[0] * 0.71, -0.7, 0], [0, 0, 0, r[0], r[0], 0, 4]];
  for (let i = 0; i < seg; i++) {
    const q = r[i + 1];
    if (i < seg - 1) o.push([i, 1, -q * 0.5, q, q, 0, 2], [i + 1, 0, q * 0.5, q, q, 0, 2]);
    else o.push([i, 1, 0, q, q, 0, 2], [i, 1, q * 0.7, q * 0.71, q * 0.71, 0.7, 2], [i, 1, q, 0, 0, 1, 2]);
  }
  return o;
}
/** Forearm in rows of pointed locks that lie towards the paw, then the knitted cuff in the colour of the player. */
function armRings() {
  const o = [[0, 0, 0, 0.050, 0.050, 0, 0], [0, 0.6, 0, 0.050, 0.050, 0, 0], [0, 1, -0.012, 0.048, 0.048, 0, 3], [1, 0, 0.004, 0.047, 0.047, 0, 3]];
  const rows = 8;
  for (let i = 0; i < rows; i++) { const k = 0.02 + i * 0.095, r = 0.0475 - 0.0105 * k; o.push([1, k, 0, r, r, -0.12, 3], [1, k, 0.010, r + 0.0028, r + 0.0028, 0.08, i % 3 === 1 ? 3 : 0, 0.034, 0.0060]); }
  o.push([1, 0.782, 0, 0.0365, 0.0365, -0.3, 3], [1, 0.790, 0, 0.0400, 0.0400, -0.6, 5], [1, 0.806, 0, 0.0440, 0.0440, 0, 1], [1, 0.838, 0, 0.0445, 0.0445, 0.35, 1], [1, 0.850, 0, 0.0415, 0.0415, 0, 5], [1, 0.862, 0, 0.0440, 0.0440, -0.35, 1], [1, 0.898, 0, 0.0430, 0.0430, 0, 1], [1, 0.916, 0, 0.0390, 0.0390, 0.6, 5],
    [1, 0.918, 0, 0.0330, 0.0330, -0.2, 3], [1, 0.935, 0.004, 0.0350, 0.0330, 0.1, 4, 0.022, 0.004], [1, 1, 0.004, 0.0315, 0.0270, 0, 0], [1, 1, 0.020, 0.022, 0.019, 0.7, 0], [1, 1, 0.026, 0, 0, 1, 0]);
  return o;
}
const ARM_RINGS = armRings();
const PALM_RINGS = [[0, 0, -0.018, 0, 0, -1, 0], [0, 0, -0.012, 0.0215, 0.0170, -0.7, 0], [0, 0, 0.004, 0.0295, 0.0215, -0.1, 0], [0, 0.42, 0, 0.0345, 0.0215, 0, 0], [0, 0.86, 0, 0.0365, 0.0190, 0, 4], [0, 1, 0.003, 0.0345, 0.0165, 0.5, 2], [0, 1, 0.009, 0.0240, 0.0100, 0.9, 2], [0, 1, 0.012, 0, 0, 1, 2]];

class ArmMesh {
  constructor() {
    this.tubes = [];
    const spec = [];
    for (let s = 0; s < 2; s++) {
      const id = 226 + s * 8;
      spec.push([ARM_RINGS, 22, 2, id], [PALM_RINGS, 14, 1, id]);
      for (let i = 0; i < 3; i++) spec.push([fingerRings(3, [FR, FR * 0.98, FR * 0.94, FR * 0.86]), 8, 3, id + 1 + i]);
      spec.push([fingerRings(2, [FR * 1.16, FR * 1.1, FR * 1.0]), 8, 2, id + 4]);
    }
    let nv = 0, ni = 0;
    for (const [r, m] of spec) { nv += r.length * m; ni += (r.length - 1) * m * 6; }
    this.pos = new Float32Array(nv * 3); this.nor = new Float32Array(nv * 3);
    const col = new Float32Array(nv * 3), ids = new Float32Array(nv), loc = new Float32Array(nv * 3), locN = new Float32Array(nv * 3), idx = new Uint16Array(ni);
    this.inks = new Uint8Array(nv); this.shade = new Float32Array(nv);
    let v = 0, q = 0;
    for (const [rings, m, seg, id] of spec) {
      const n = rings.length, t = { v0: v, m, seg, n, ring: new Float32Array(n * 4), px: new Float32Array(n * m), py: new Float32Array(n * m), pz: new Float32Array(n * m), nx: new Float32Array(n * m), ny: new Float32Array(n * m), dir: new Float32Array(seg * 9) };
      for (let i = 0; i < n; i++) {
        const [sg, k, off, a0, b0, ax, c, reach = 0, out = 0] = rings[i];
        t.ring[i * 4] = sg; t.ring[i * 4 + 1] = k; t.ring[i * 4 + 2] = off; t.ring[i * 4 + 3] = ax;
        const rad = Math.sqrt(1 - ax * ax);
        for (let j = 0; j < m; j++) {
          const lock = reach ? ((j * 5 + i * i * 3 + (j * j * i) % 7) % 5 < 2 ? 0.75 + 0.6 * (((i * 7 + j * 13) % 11) / 10) : 0.12 * ((j + i) % 3)) : 0, a = a0 + out * lock, b = b0 + out * lock, w = j / m * TAU, cs = Math.cos(w), sn = Math.sin(w), o = i * m + j;
          t.px[o] = cs * a; t.py[o] = sn * b; t.pz[o] = reach * lock;
          let x = cs / Math.max(a, 1e-3), y = sn / Math.max(b, 1e-3);
          const l = Math.hypot(x, y) || 1; x = x / l * rad; y = y / l * rad;
          t.nx[o] = x; t.ny[o] = y;
          const p = (v + o) * 3;
          loc[p] = cs * a; loc[p + 1] = sg * 0.2 + k * 0.2 + off + reach * lock; loc[p + 2] = sn * b;
          locN[p] = x; locN[p + 1] = ax * 0.5; locN[p + 2] = y;
          ids[v + o] = id;
          this.inks[v + o] = c; this.shade[v + o] = lock > 0 ? 1.12 : 1;
          if (i < n - 1) {
            const e = v + i * m + j, f = v + i * m + (j + 1) % m, g = e + m, h = f + m;
            idx[q++] = e; idx[q++] = f; idx[q++] = h; idx[q++] = e; idx[q++] = h; idx[q++] = g;
          }
        }
      }
      this.tubes.push(t);
      v += n * m;
    }
    const geo = this.geometry = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aNor = new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(col, 3);
    geo.setAttribute('position', this.aPos); geo.setAttribute('normal', this.aNor); geo.setAttribute('color', this.aCol);
    geo.setAttribute('aId', new THREE.BufferAttribute(ids, 1));
    geo.setAttribute('aLocal', new THREE.BufferAttribute(loc, 3)); geo.setAttribute('aLocalN', new THREE.BufferAttribute(locN, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.boundingSphere = new THREE.Sphere(new V3(0, 0, -0.3), 3);
    geo.boundingBox = new THREE.Box3(new V3(-2, -2, -2), new V3(2, 2, 2));
    this.mesh = new THREE.Mesh(geo, ArmMesh.material());
    this.mesh.name = 'arms'; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false;
  }

  /** The shared 'view' pencil, except that the strokes stick to the skin of each tube instead of to the screen. */
  static material() {
    if (ArmMesh._mat) return ArmMesh._mat;
    const base = sketchMaterial('view');
    const from = 'vP = position; vPN = normal;\n  gl_Position = projectionMatrix * v;';
    let vs = base.vertexShader;
    if (!vs.includes(from)) return (ArmMesh._mat = base);
    vs = vs.replace(from, 'vP = aLocal; vPN = aLocalN;\n  gl_Position = projectionMatrix * v;').replace('in float aId;', 'in float aId;\nin vec3 aLocal;\nin vec3 aLocalN;');
    const m = new THREE.RawShaderMaterial({ name: 'sketch-arms', glslVersion: THREE.GLSL3, defines: base.defines, vertexShader: vs, fragmentShader: base.fragmentShader, uniforms: base.uniforms, side: THREE.FrontSide });
    m.defaultAttributeValues = base.defaultAttributeValues;
    ArmMesh._base = base; ArmMesh._seen = base.version;
    return (ArmMesh._mat = m);
  }

  /** Six colours, see INKS: the coat of the player and the colour of the scarf. */
  setCoat(inks) {
    const a = this.aCol.array;
    for (let i = 0; i < this.inks.length; i++) { const c = inks[this.inks[i]], k = this.shade[i]; a[i * 3] = c[0] * k; a[i * 3 + 1] = c[1] * k; a[i * 3 + 2] = c[2] * k; }
    this.aCol.needsUpdate = true;
  }

  /** Sweeps tube `ti` along the joints in `p` (xyz each). (rx, ry, rz) = direction of radius a. */
  sweep(ti, p, rx, ry, rz) {
    const t = this.tubes[ti], D = t.dir, m = t.m, P = this.pos, N = this.nor;
    for (let s = 0; s < t.seg; s++) {
      const a = s * 3, o = s * 9;
      let ax = p[a + 3] - p[a], ay = p[a + 4] - p[a + 1], az = p[a + 5] - p[a + 2];
      let l = Math.sqrt(ax * ax + ay * ay + az * az);
      if (l < 1e-6) { ax = 0; ay = 0; az = -1; } else { l = 1 / l; ax *= l; ay *= l; az *= l; }
      let k = rx * ax + ry * ay + rz * az;
      let ux = rx - ax * k, uy = ry - ay * k, uz = rz - az * k;
      l = Math.sqrt(ux * ux + uy * uy + uz * uz);
      if (l < 1e-3) {                                  // reference along the bone: take any perpendicular
        if (Math.abs(ay) < 0.8) { k = ay; ux = -ax * k; uy = 1 - ay * k; uz = -az * k; } else { k = ax; ux = 1 - ax * k; uy = -ay * k; uz = -az * k; }
        l = Math.sqrt(ux * ux + uy * uy + uz * uz);
      }
      ux /= l; uy /= l; uz /= l;
      D[o] = ax; D[o + 1] = ay; D[o + 2] = az; D[o + 3] = ux; D[o + 4] = uy; D[o + 5] = uz;
      D[o + 6] = ay * uz - az * uy; D[o + 7] = az * ux - ax * uz; D[o + 8] = ax * uy - ay * ux;
    }
    let w = t.v0 * 3, q = 0;
    for (let i = 0; i < t.n; i++) {
      const s = t.ring[i * 4], k = t.ring[i * 4 + 1], off = t.ring[i * 4 + 2], ax = t.ring[i * 4 + 3], a = s * 3, o = s * 9;
      const dx = D[o], dy = D[o + 1], dz = D[o + 2], ux = D[o + 3], uy = D[o + 4], uz = D[o + 5], vx = D[o + 6], vy = D[o + 7], vz = D[o + 8];
      const cx = p[a] + (p[a + 3] - p[a]) * k + dx * off, cy = p[a + 1] + (p[a + 4] - p[a + 1]) * k + dy * off, cz = p[a + 2] + (p[a + 5] - p[a + 2]) * k + dz * off;
      for (let j = 0; j < m; j++, q++, w += 3) {
        const x = t.px[q], y = t.py[q], h = t.pz[q], e = t.nx[q], f = t.ny[q];
        P[w] = cx + ux * x + vx * y + dx * h; P[w + 1] = cy + uy * x + vy * y + dy * h; P[w + 2] = cz + uz * x + vz * y + dz * h;
        N[w] = ux * e + vx * f + dx * ax; N[w + 1] = uy * e + vy * f + dy * ax; N[w + 2] = uz * e + vz * f + dz * ax;
      }
    }
  }
  commit() {
    // The quality levels switch the shaders of the shared pencil; ours follows.
    const b = ArmMesh._base;
    if (b && ArmMesh._seen !== b.version) { ArmMesh._seen = b.version; ArmMesh._mat.needsUpdate = true; }
    this.aPos.needsUpdate = true; this.aNor.needsUpdate = true; }
}

// ------------------------------------------------------------------------------------------ scratch

const _p = new V3(), _p2 = new V3(), _p3 = new V3(), _q = new Q4(), _q2 = new Q4(), _qi = new Q4(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _wv = new V3(), _wq = new Q4();
const _ik = new Float32Array(6), _j = new Float32Array(12), _d = new Float32Array(12);
const ZERO6 = new Float32Array(6);
const hitInfo = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };

/** One hand: contact blending, shape, inertialisation. */
class Hand {
  constructor(side) {
    this.s = side;                                    // +1 right, -1 left
    this.p = new V3(); this.q = new Q4();             // drawn palm frame in view space
    this.lp = new V3(); this.lq = new Q4(); this.vel = new V3();
    this.off = new Spring3(4.6, 1); this.rot = new Spring3(4.6, 1);
    this.shape = new Float32Array(NS); this.want = new Float32Array(NS);
    this.pole = new V3(0.55 * side, -0.8, 0.25);
    this.hold = 1;                                    // 1 while on its own rest contact
    this.fresh = true; this.caught = false;
    this.sh = new Float32Array(3); this.el = new Float32Array(3); this.wr = new Float32Array(3);
  }
}

/** Object carried between the vest and the weapon: magazine, shells, speedloader. */
function carrier(rig, mesh, node, p0, axis, travel, vest, vestQ, arc) {
  return { mesh, node: node || rig.root, p0, axis, travel, vest, vestQ, arc };
}

// ------------------------------------------------------------------------------------------ view model

export class ViewModel {
  constructor({ viewRoot, settings, world = null, audio = null, fx = null, camera = null }) {
    this.settings = settings || {}; this.world = world; this.audio = audio; this.fx = fx;
    this.camera = camera || (fx && fx.renderer && fx.renderer.camera) || null;
    this.group = new THREE.Group(); this.group.name = 'viewmodel';
    viewRoot.add(this.group);
    this.camKick = { pitch: 0, yaw: 0, roll: 0, x: 0, y: 0, z: 0 };
    this.adsAmount = 0;
    this.material = sketchMaterial('view');
    this.arms = new ArmMesh();
    this.group.add(this.arms.mesh);
    this.L = new Hand(-1); this.R = new Hand(1);
    this.rigs = new Map(); this.rig = null; this.next = null;
    this.id = null;
    preloadWeapons();
    this.pencil = this._prop(MELEE.id);
    this.nades = {};
    for (const k in THROWABLES) this.nades[k] = this._prop(k);
    this.nade = null; this.nadeOn = false; this.knifeOn = false; this.pinHeld = false; this.pinP = new V3(); this.pinQ = new Q4();

    // Laser dot: a small red pencil mark on whatever the beam meets.
    const g = new THREE.PlaneGeometry(1, 1);
    const c = new Float32Array(12); for (let i = 0; i < 4; i++) { c[i * 3] = 0.86; c[i * 3 + 1] = 0.12; c[i * 3 + 2] = 0.10; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    this.dot = new THREE.Mesh(g, inkMaterial({
      mode: 'mesh', opacity: 0.95,
      shape: 'vec4 ink(vec2 uv, vec4 color, vec4 data) { float r = length(uv * 2.0 - 1.0); float k = 1.0 - smoothstep(0.34, 0.46, r); float h = 0.28 * (1.0 - smoothstep(0.4, 1.0, r)); return vec4(color.rgb, max(k, h)); }',
    }));
    this.dot.visible = false; this.dot.frustumCulled = false; this.dot.renderOrder = 8;
    this.group.add(this.dot);
    this.laserOn = true;

    // Layers. a = action pose (x y z pitch yaw roll).
    this.act6 = []; for (let i = 0; i < 6; i++) this.act6.push(new Spring(4.8, 0.78));
    this.lookR = new Spring3(4, 0.6); this.lookP = new Spring3(4, 0.6);
    this.moveP = new Spring3(3.4, 0.62); this.moveR = new Spring3(3.4, 0.62);
    this.bodyP = new Spring3(5, 0.42); this.bodyR = new Spring3(5.5, 0.42);
    this.kickT = new Spring3(3.5, 0.5); this.kickF = new Spring3(15, 0.85);        // pitch, yaw, roll: target and follower
    this.backT = new Spring(4, 0.5); this.backF = new Spring(18, 0.85);
    this.roam = new Spring3(2.6, 0.7); this.roamP = 0; this.roamY = 0; this.roamR = 0;   // where a long burst has taken the weapon
    this.run = 0; this.leanIn = 0; this.brace = 0.7;
    this.jolt = new Spring(5.2, 0.42); this.slip = new Spring(8, 0.6);                    // elbows and support hand answer late
    this.camR = new Spring3(3, 0.8); this.camP = new Spring3(3.4, 0.62);
    this.camS = new Spring3(8, 0.5); this.camB = new Spring(2.5, 0.6);                    // the sharp rap and the long push
    this.trig = new Spring(22, 0.9);
    this.pose = new Float32Array(6); this.goal = new Float32Array(6); this.tmp6 = new Float32Array(6);
    this.chan = new Float32Array(NCH); this.chOff = new Float32Array(NCH); this.chPrev = new Float32Array(NCH); this.chT = 1;
    this.p0 = { ads: 0, crouch: 0, vx: 0, vz: 0, ammo: 1, sprint: 0, grounded: true };
    this.wpos = new V3(); this.wquat = new Q4();
    this.yawR = 0; this.pitR = 0; this.ax = 0; this.az = 0; this.pvx = 0; this.pvz = 0;
    this.t = 0; this.phase = 0; this.phaseErr = 0; this.stepAmp = 1; this.gait = 0; this.breathPh = 0; this.exert = 0;
    this.act = null; this.actT = 0; this.actDur = 1; this.evI = 0; this.actName = ''; this.empty = false;
    this.slew = 0; this.shells = 0; this.tubeK = 1; this.hol = 0; this.holFrom = 0; this.holTo = 0; this.holT = 0; this.holDur = 0; this.drawDur = 0.4;
    this.cycT = 9; this.cycDur = 0.08; this.cycN = 0; this.ejectDue = false; this.closeDue = false; this.open = 0; this.openTo = 0;
    this.lastShot = 9; this.shotGap = 0.1; this.drumT = 1; this.beltT = 1; this.beltN = 10; this.hammer = 1; this.hammerTo = 1;
    this.magOn = true; this.roundsOn = true; this.objOn = false; this.fall = { on: false, p: new V3(), v: new V3(), q: new Q4(), w: 0, obj: false };
    this.airT = 0; this.wasGround = true; this.crossed = false; this.fidget = 3; this.fidgetT = 9; this.fidgetA = 0; this.fidgetB = 0; this.loosen = 0;
    this.dt = 0; this.runK = 1; this.safe = 0; this.wallS = new Spring(7, 1);
    this.setColor(0x3d7fa6);

    const l = this.settings.loadout;
    if (l && WEAPONS[l.primary]) this._rig(l.primary, modsOf(l, l.primary));    // so that the warm-up sees every material
  }

  get visible() { return this.group.visible; }
  set visible(v) { this.group.visible = !!v; }

  /** The player's colour. With the name it decides which cat this is, so the paws match the figure everybody else sees. */
  setColor(hex, name = this.settings.name || '') {
    const { coat } = coatFor(name, '#' + (hex & 0xffffff).toString(16).padStart(6, '0')), dye = [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255], mul = (c, k) => c.map((v) => Math.min(0.92, v * k)), fur = mul(coat.limbs[3], 0.88);
    this.arms.setCoat([mul(fur, 1.0), dye, mul(coat.light, 0.88), mul(fur, 0.80), mul(fur, 1.08), mul(dye, 0.62)]);
  }
  setLaser(on) { this.laserOn = !!on; }

  _prop(id) {
    const r = buildWeapon(id, {}, this.material);
    r.root.visible = false;
    this.group.add(r.root);
    return r;
  }

  // ---------------------------------------------------------------------------------------- rigs

  _rig(id, at) {
    if (!WEAPONS[id]) throw new Error('viewmodel: unknown weapon ' + id);
    const a = { grip: 'none', mag: 'std', ...at }, def = a.muzzle ? tunedDef(id, a) : WEAPONS[id];
    const key = id + '|' + (a.sight || '') + '|' + (a.suppressor ? 1 : 0) + (a.laser ? 1 : 0) + (a.light ? 1 : 0) + (a.muzzle ? '|' + a.muzzle + '|' + a.grip + '|' + a.mag : '');
    let rig = this.rigs.get(key);
    if (rig) return rig;
    rig = buildWeapon(id, a, this.material);
    rig.def = def; rig.key = key;
    rig.root.visible = false;
    const P = rig.parts, A = rig.anchors, C = CLASS[def.cls];
    for (const k in P) { P[k].frustumCulled = false; if (P[k].userData.type === 'fixed') { P[k].matrixAutoUpdate = false; P[k].updateMatrix(); } }
    for (const k of ['shell', 'speedloader']) if (P[k]) { P[k].matrixAutoUpdate = true; P[k].visible = false; }
    rig.frames = buildFrames(rig);
    rig.frames.L.pin = { node: 'nade', p: new V3(-0.036, 0.052, 0.010), q: basis([0.86, 0.10, -0.50], [-0.10, 0.98, 0.10]), shape: SHAPES.hook, grip: 0 };
    rig.time = buildTimelines(rig);

    // Poses.
    const d = def.sights && rig.attachments.sight !== 'iron' ? Math.max(C.optic, rig.dims.eyeRelief * 0.9) : Math.max(C.aim, 0.10) + (P.barrels ? 0.055 : 0);       // the short gun kicks the hand towards the lens: held further out
    const eye = A.sight.z;
    rig.aim = new Float32Array([-A.sight.x, -A.sight.y, -d - eye, 0, 0, 0]);
    const h = C.hip;
    // The barrel is toed in so that a shot from the hip lands on the aim point at about 14 m.
    const my = h[1] + A.muzzle.y;
    rig.hip = new Float32Array([h[0], h[1], h[2], (h[3] * DEG) + Math.atan2(-my, 14), Math.atan2(h[0], 14), h[5] * DEG]);
    const six = (a6) => new Float32Array([a6[0], a6[1], a6[2], a6[3] * DEG, a6[4] * DEG, a6[5] * DEG]);
    rig.sprint = six(C.sprint); rig.wall = six(C.wall); rig.holster = six(HOLSTER); rig.stow = six(STOWED);
    rig.long = def.cls !== 'pistol';

    // Mass sets every natural frequency.
    const m = def.mass;
    rig.freq = clamp(6.2 * Math.pow(m, -0.45), 2.4, 6.6);
    rig.heft = clamp((m - 0.8) / 6.6, 0, 1);
    rig.actF = clamp(6.6 * Math.pow(m, -0.26), 3.9, 7);
    rig.pivot = rig.long ? A.stock.clone() : new V3(0, -0.055, 0.075);
    // Scale of the recoil targets so that the drawn peaks equal the figures in defs (times FEEL.back).
    const fe = rig.feel = FEEL[def.cls], hw = HAND[id];
    rig.twist = hw[0]; rig.knock = hw[2]; rig.side = drift(id, 0) > 0 ? 1 : -1;
    rig.hitF = fe.hit * hw[1]; rig.pushF = fe.push * hw[1]; rig.recF = def.recoil.rec * 0.56;
    rig.kick = 1 / peakOf(rig.recF, fe.zeta, rig.hitF, 0.85); rig.shove = fe.back / peakOf(rig.recF * 1.12, fe.zeta, rig.pushF, 0.85);
    rig.shot = 60 / def.rpm;
    rig.auto = !def.cycle && !P.cylinder && !P.barrels;
    rig.holds = !!HOLDS_OPEN[id];
    rig.casing = def.cls === 'pistol' || def.cls === 'smg' ? 'pistol' : def.cls === 'shotgun' ? 'shotgun' : 'rifle';
    rig.beltRounds = P.belt ? P.belt.userData.rounds : 0;

    // Things carried by the left hand.
    if (P.mag) {
      const u = P.mag.userData, pistol = def.reload.style === 'pistol';
      // A longer magazine is carried lower, so that it comes up from below the picture like the plain one.
      const more = Math.max(0, getWeaponModel(id).parts.mag.geometry.boundingBox.min.y - P.mag.geometry.boundingBox.min.y);
      rig.mag = carrier(rig, P.mag, rig.root, u.rest, u.axis, u.travel, new V3(-0.075, -0.360 - more * 0.55, -0.150), euler(pistol ? 18 : 8, 18, -14), new V3(pistol ? -0.030 : -0.050, -0.045, 0.012));
    }
    if (def.reload.style === 'tube') rig.obj = carrier(rig, P.shell, rig.root, new V3(A.port.x, A.port.y + 0.012, A.port.z - 0.052), new V3(0, -0.42, 0.91).normalize(), 0.085, new V3(-0.110, -0.315, -0.200), euler(20, -20, 0), new V3(-0.03, -0.03, 0));
    if (def.reload.style === 'break') { const u = P.rounds.userData; rig.obj = carrier(rig, P.shell, P.barrels, u.rest, u.axis, u.travel + 0.008, new V3(-0.100, -0.400, -0.120), euler(20, -20, 0), new V3(-0.03, 0.05, 0.02)); }
    if (def.reload.style === 'cylinder') {
      const u = P.rounds.userData; rig.obj = carrier(rig, P.speedloader, P.drum, u.rest, u.axis, u.travel + 0.010, new V3(-0.100, -0.400, -0.120), euler(20, -20, 0), new V3(-0.04, 0.03, 0.02));
    }
    if (rig.obj) rig.obj.isObj = true;
    this.rigs.set(key, rig);
    this.group.add(rig.root);
    return rig;
  }

  _use(rig) {
    if (this.rig) this.rig.root.visible = false;
    this.rig = rig; this.id = rig.id;
    rig.root.visible = true;
    const f = rig.freq;
    this.lookR.tune(f, 0.58); this.lookP.tune(f * 0.95, 0.62); this.moveP.tune(f * 0.82, 0.6); this.moveR.tune(f * 0.82, 0.58);
    this.bodyP.tune(clamp(f * 1.25, 3.6, 7), 0.42); this.bodyR.tune(clamp(f * 1.3, 3.8, 7.4), 0.40);
    this.kickT.tune(rig.recF, rig.feel.zeta); this.backT.zeta = rig.feel.zeta;
    this.kickF.tune(rig.hitF, 0.85); this.backF.freq = rig.pushF;
    this.run = 0; this.roamP = this.roamY = this.roamR = 0;
    for (let i = 0; i < 6; i++) this.act6[i].freq = rig.actF;
    this.cycT = 9; this.ejectDue = this.closeDue = false; this.open = this.openTo = 0; this.lastShot = 9; this.drumT = 1; this.beltT = 1;
    this.magOn = true; this.roundsOn = true; this.objOn = false; this.fall.on = false; this.knifeOn = false; this.nadeOn = false;
    this.hammer = this.hammerTo = 1; this.beltN = rig.beltRounds; this.emptySeen = false;
    if (rig.parts.rounds) rig.parts.rounds.visible = true;
    this.kickT.set(0, 0, 0); this.kickF.set(0, 0, 0); this.backT.set(0); this.backF.set(0);
  }

  // ---------------------------------------------------------------------------------------- commands

  equip(id, attachments) {
    const rig = this._rig(id, attachments);
    const total = rig.def.draw;
    const at = attachments || {};
    this.laserOn = at.laser !== undefined ? !!at.laser : true;
    this.shells = 0;
    if (this.rig && this.hol < 0.6 && this.visible) {
      // The old weapon goes down with whatever the hands are doing; the exchange happens below the picture.
      const down = Math.min(0.20, total * 0.34);
      this.next = rig; this.holFrom = this.hol; this.holTo = 1; this.holT = 0; this.holDur = down; this.drawDur = total - down;
      this._sound('cloth', 0.6);
    } else { this.hol = 1; this._raise(rig, total); }
  }
  _raise(rig, dur) {
    const first = !this.rig;
    this._use(rig);
    this.next = null;
    this.holFrom = 1; this.holTo = 0; this.holT = 0; this.holDur = dur * 0.86;
    this._play('draw', dur, true);
    for (let i = 0; i < 6; i++) this.act6[i].set(0);
    this.chOff.fill(0);
    if (first) { this.L.fresh = this.R.fresh = true; }
  }

  fire(shot) {
    const rig = this.rig;
    if (!rig) return;
    const r = rig.def.recoil, p = this.p0, last = !!(shot && shot.last);
    if (this.act && (this.act.soft || this.actName === 'check' || this.actName === 'finish')) this._play('settle', 0.25);
    const F = rig.feel, b = this.brace, loose = 1 - b;
    this.run = this.lastShot < Math.max(0.24, rig.shot * 2.2) ? this.run + 1 : 0;
    const n = this.run, long = rig.shot < 0.2 ? clamp01(n / 5) : 0;
    // The first round surprises the shooter; from the second one on the body leans into the weapon.
    // Machine pistols have so little time between two rounds that the hand never lets go of the first kick.
    const v = DEG * (n === 0 ? 1.12 : (1 - (0.05 + 0.27 * b) * Math.min(1, n / 4)) * (rig.shot < 0.065 && !rig.long ? 0.66 : 1)) * rng.range(0.92, 1.08);
    this.leanIn += (1 - this.leanIn) * (rig.shot < 0.2 ? 0.24 : 0.12);
    const up = r.pitch * v * lerp(1.55, 0.85, b), wide = v * lerp(2.3, 0.7, b);
    this.kickT.a.x = Math.min(this.kickT.a.x + up * rig.kick, r.pitch * DEG * rig.kick * 2.1);
    this.kickT.b.x = clamp(this.kickT.b.x - r.yaw * wide * rig.kick * (rig.side * 0.5 + rng.range(-0.5, 0.5)), -r.yaw * DEG * 3.2, r.yaw * DEG * 3.2);
    this.kickT.c.x = clamp(this.kickT.c.x + r.roll * wide * rig.kick * (rig.twist + rng.range(-0.28, 0.28)), -r.roll * DEG * 3.4, r.roll * DEG * 3.4);
    const shove = r.back * v / DEG * lerp(0.92, 1.08, b);
    this.backT.x = Math.min(this.backT.x + shove * rig.shove, r.back * rig.shove * 2);
    if (long > 0) {
      // Climb to a plateau, then wander: aimed and still about 0.4 degrees, from the hip 1.5, on the run 2.5 and more.
      const q = drift(rig.id, n), far = Math.pow(loose, 1.35), rp = r.pitch < 1.5 ? r.pitch : 1.5 + (r.pitch - 1.5) * 0.35;
      this.roamP = rp * DEG * (0.10 + 2.0 * far) * (1 - Math.exp(-n / 3.2)) * (1 + 0.35 * clamp01((n - 5) / 4) * drift(rig.id, n * 0.7 + 9));
      this.roamY = -(r.yaw * 0.6 + rp * 0.5) * DEG * (0.12 + 3.2 * far) * q * long;
      this.roamR = -Math.min(r.roll, 1.4) * DEG * (0.10 + 1.7 * far) * q * long;
    }
    // The chest takes a softer share: a short rap, then a push that a heavy cartridge makes long.
    const B = F.body, c = v / DEG;
    punch(this.camS.a, soft(r.pitch * 0.13 * B * c, 0.9) * DEG); punch(this.camS.b, -r.yaw * 0.16 * B * DEG * (rig.side * 0.5 + rng.range(-0.5, 0.5)));
    punch(this.camS.c, r.roll * 0.20 * B * DEG * (rig.twist + rng.range(-0.3, 0.3)));
    punch(this.camR.a, soft(r.pitch * 0.20 * B * c, 1.7) * DEG); punch(this.camR.c, r.roll * 0.16 * B * DEG * rig.twist);
    punch(this.camP.c, shove * 0.42 * B); punch(this.camP.b, -shove * 0.10 * B); punch(this.camB, shove * 0.30 * B);
    this.shotGap = this.lastShot; this.lastShot = 0; this.trig.v += 9;
    this.fidget = Math.max(this.fidget, 2.5);
    if (rig.auto) {
      this.cycT = 0; this.cycDur = Math.min(0.105, rig.shot * 0.88); this.ejectDue = true; this.closeDue = true;
      if (last && rig.holds) this.openTo = 1;
      if (last && rig.parts.slide === undefined && !rig.holds) this.openTo = 0;
    }
    if (rig.parts.drum) this.drumT = 0;
    if (rig.parts.belt) { this.beltT = 0; }
    this.hammer = 0; this.hammerTo = last ? 0 : 1; this.hammerD = rig.parts.drum ? 0.10 : 0.03;
    if (rig.parts.barrels) this.hammerTo = last ? 0 : 1;
    if (last) this.roundsGone = true;
  }

  dryFire() {
    if (!this.rig) return;
    this.trig.v += 9; this.lastShot = 0; this.shotGap = 9; this.dryT = 0;
    this.hammer = 0; this.hammerTo = 0;
    this.act6[3].v -= 0.10; this.bodyR.kick(-0.12, rng.range(-0.05, 0.05), 0);
    if (!this.act || this.act.soft) this._play('dry', 0.9);
  }

  /** Optional: a flick of the thumb when the fire mode changes (the game plays the click). */
  switchMode() { if (this.rig && !this.act) this._play('mode', 0.34); }

  startReload(empty, duration, shellsToLoad) {
    const rig = this.rig;
    if (!rig) return;
    if (this.next) { this._use(this.next); this.next = null; this.hol = 0; this.holTo = 0; this.holFrom = 0; this.holT = this.holDur; }
    this.empty = !!empty;
    this.beltN = Math.min(rig.beltRounds, empty ? 0 : this.p0.ammo);
    if (rig.def.reload.style === 'tube') {
      const r = rig.def.reload, n = Math.max(1, shellsToLoad | 0);
      this.tubeK = duration > 0 ? duration / (r.start + n * r.shell + r.end) : 1;
      this.shells = n;
      this._play('tubeStart', r.start * this.tubeK, true);
      return;
    }
    this._play(empty && rig.time.reloadEmpty ? 'reloadEmpty' : 'reload', Math.max(0.3, duration), true);
  }
  /** The game counted a shell; the animation is already timed to it, small drifts are taken out here. */
  shellLoaded() {
    if (this.actName !== 'tubeShell' && this.actName !== 'tubeLast') return;
    const want = 0.72 * this.actDur;
    if (Math.abs(this.actT - want) < 0.12) this.slew = clamp(want - this.actT, -0.012, 0.012);
  }
  cancelReload() {
    const rig = this.rig;
    if (!rig || !this.act) return;
    const n = this.actName;
    if (n === 'tubeStart' || n === 'tubeShell' || n === 'tubeLast') {
      this.shells = 0; this.objOn = false;
      this._play(this.empty ? 'tubeEndRack' : 'tubeEnd', 0.34, true);
    } else if (n === 'reload' || n === 'reloadEmpty') {
      if (this.next) return;                         // going into the holster anyway
      const loose = this.chan[CH.place] > 0.02 || this.chan[CH.mag] > 0.02 || !this.magOn;
      this.magOn = true; this.fall.on = false; this.objOn = false;
      if (rig.parts.rounds) rig.parts.rounds.visible = true;
      if (this.openTo) this._shut();
      this._play(loose && rig.mag ? 'finish' : 'settle', loose ? 0.55 : 0.3, true);
    }
  }
  startCycle(duration) {
    if (this.rig && this.rig.time.cycle) this._play('cycle', Math.max(0.12, duration || this.rig.def.cycleTime), true);
  }
  melee() { if (this.rig) this._play('melee', MELEE.time, true); }
  throwItem(type) {
    if (!this.rig || !this.nades[type]) return;
    if (this.nade) this.nade.root.visible = false;
    this.nade = this.nades[type]; this.nadeOn = false;
    movePart(this.nade.parts.pin, 0); movePart(this.nade.parts.lever, 0); this.nade.parts.pin.visible = true;
    const a = this.nade.anchors.pin;                   // every grenade carries its ring at a different height
    this.rig.frames.L.pin.p.set(a.x - 0.022, a.y + 0.012, a.z + 0.010); this.pinHeld = false;
    this._play('throw', 0.95, true);
  }
  inspect() { if (this.rig && (!this.act || this.act.soft) && !this.next && this.hol < 0.05) this._play('inspect', 3.4, true); }
  checkMag(fillRatio) {
    if (!this.rig || (this.act && !this.act.soft) || this.next || this.hol > 0.05) return;
    this.fill = clamp01(fillRatio === undefined ? 1 : fillRatio);
    this._play('check', 1.55, true);
  }

  land(speed) {
    const v = clamp(speed || 0, 0, 14), m = 0.7 + 0.5 * (this.rig ? this.rig.heft : 0);
    this.bodyP.kick(rng.range(-0.05, 0.05), -(0.16 + v * 0.085) * m, 0.03 * v * 0.3);
    this.bodyR.kick(-(0.5 + v * 0.26) * m, rng.range(-0.3, 0.3), rng.range(-0.5, 0.5) * (0.4 + v * 0.12));
    this.camP.kick(0, -0.02 * v, 0); this.camR.kick(-0.05 * v * 0.35, 0, rng.range(-0.02, 0.02) * v);
    this.loosen = Math.min(1, this.loosen + v * 0.07);
  }
  footstep(strength) {
    const s = clamp01(strength || 0), side = Math.round(this.phase) & 1 ? 1 : -1, ads = 1 - 0.72 * this.adsAmount;
    // The gait phase snaps to the real footfall within a few frames.
    this.phaseErr = Math.round(this.phase) - this.phase;
    this.stepAmp = rng.range(0.88, 1.12);
    this.bodyP.kick(side * (0.012 + 0.035 * s) * ads, -(0.022 + 0.115 * s) * ads, 0.02 * s * ads);
    this.bodyR.kick(-(0.10 + 0.55 * s) * ads, side * 0.12 * s * ads, side * (0.10 + 0.42 * s) * ads);
  }
  hurt(dirX, dirY, force) {
    const f = clamp(force || 0.5, 0, 2);
    this.bodyP.kick(dirX * 0.34 * f, -0.10 * f, dirY * 0.22 * f);
    this.bodyR.kick((-dirY * 1.2 + rng.range(-0.8, 0.8)) * f, (-dirX * 2.2 + rng.range(-0.5, 0.5)) * f, (-dirX * 2.6 + rng.range(-0.7, 0.7)) * f);
    this.camR.kick(rng.range(-0.05, 0.12) * f, -dirX * 0.08 * f, -dirX * 0.12 * f);
    this.loosen = Math.min(1, this.loosen + 0.5 * f);
    if (this.act && this.act.soft) this._play('settle', 0.25);
  }

  /** Muzzle position and bore direction in view space, exactly as drawn in the last update. */
  getShot(outPos, outDir) {
    if (!this.rig) { outPos.set(0, -0.1, -0.5); outDir.set(0, 0, -1); return; }
    outPos.copy(this.rig.anchors.muzzle).applyQuaternion(this.wquat).add(this.wpos);
    outDir.set(0, 0, -1).applyQuaternion(this.wquat);
  }

  /** Lens of the fitted torch and its beam in view space, exactly as drawn in the last update. False without a torch. */
  getLight(outPos, outDir) {
    const rig = this.rig, a = rig ? rig.anchors.light : null;
    if (!a) { this.getShot(outPos, outDir); return false; }
    outPos.copy(a); outDir.set(0, 0, -1);
    const on = rig.parts.barrels;                      // clamped to barrels that break open
    if (on) { outPos.sub(on.userData.rest).applyQuaternion(on.quaternion).add(on.position); outDir.applyQuaternion(on.quaternion); }
    outPos.applyQuaternion(this.wquat).add(this.wpos); outDir.applyQuaternion(this.wquat);
    return true;
  }

  dispose() {
    this.group.removeFromParent();
    this.arms.geometry.dispose(); this.dot.geometry.dispose(); this.dot.material.dispose();
  }

  // ---------------------------------------------------------------------------------------- timeline player

  _sound(n, v) { if (this.audio) this.audio.foley(n, v); }

  /** Starts a timeline. catchHands: keep the present hands and parts and let the difference die out. */
  _play(name, dur, catchHands = true) {
    const tl = this.rig.time[name];
    if (!tl) return;
    this.act = tl; this.actName = name; this.actT = 0; this.actDur = dur; this.evI = 0;
    if (name !== 'melee') this.knifeOn = false;
    if (name !== 'throw') this.nadeOn = false;
    if (catchHands) { this.L.caught = this.R.caught = true; this.chT = 0; this.chPrev.set(this.chan); }
  }
  _finish() {
    const n = this.actName, r = this.rig.def.reload;
    if (n === 'tubeStart' || n === 'tubeShell') {
      const over = this.actT - this.actDur;
      this.shells--;
      const next = this.shells >= 1 ? 'tubeShell' : 'tubeLast';
      if (this.shells >= 0) {
        this._chain(this.shells === 0 && n === 'tubeStart' ? 'tubeLast' : next, r.shell * this.tubeK, over);
        return;
      }
    } else if (n === 'tubeLast') { this._chain(this.empty ? 'tubeEndRack' : 'tubeEnd', r.end * this.tubeK, this.actT - this.actDur); return; }
    if (n === 'reload' || n === 'reloadEmpty' || n === 'finish') { this.magOn = true; this.fall.on = false; this.objOn = false; if (this.rig.parts.rounds) this.rig.parts.rounds.visible = true; if (this.openTo) this._shut(); }
    this.act = null; this.actName = '';
  }
  _chain(name, dur, over) {
    this.act = this.rig.time[name]; this.actName = name; this.actT = over; this.actDur = dur; this.evI = 0;
    this._events();
  }
  _events() {
    const ev = this.act.ev, u = this.actT / this.actDur;
    const act = this.act;
    while (this.act === act && this.evI < ev.length && ev[this.evI].t <= u) { const e = ev[this.evI++]; this._event(e.k, e.a, e.b); }
  }
  _hit(name) {
    const h = HITS[name], m = 1.15 - 0.45 * this.rig.heft, k = 1 - 0.55 * this.adsAmount;
    for (let i = 0; i < 6; i++) this.act6[i].v += h[i] * m * k * rng.range(0.85, 1.15);
    this.camR.kick(h[3] * 0.10 * h[6], h[4] * 0.10 * h[6], h[5] * 0.10 * h[6]);
    this.camP.kick(0, h[1] * 0.12 * h[6], 0);
  }
  _shut() { this.openTo = 0; }
  _event(k, a, b) {
    const rig = this.rig, P = rig.parts;
    switch (k) {
      case 's': this._sound(a, b); break;
      case 'hit': this._hit(a); break;
      case 'drop': this._dropMag(a, b);
        // The next magazine takes the place of the thrown one within the same frame, or the hand would follow it into the vest.
        if (a) this.actT = Math.max(this.actT, 0.2346 * this.actDur); break;
      case 'swap': this.magOn = true; this.fall.on = false; this.roundsGone = false; this.roundsOn = true; if (P.belt) { this.beltN = 0; } break;
      case 'shut': this._shut(); this.hammer = this.hammerTo = 1; break;
      case 'free': this.openTo = 0; this.open = 0; this.hammer = this.hammerTo = 1; break;
      case 'eject': this._casing(1); this.hammer = this.hammerTo = 1; break;
      case 'show': this.objOn = true; break;
      case 'hide': this.objOn = false; break;
      case 'fling': P.rounds.visible = false; this._casing(2); this._casing(2); break;
      case 'casings': P.rounds.visible = false; for (let i = 0; i < 6; i++) this._casing(3); break;
      case 'loaded': P.rounds.visible = true; this.roundsGone = false; this.hammer = this.hammerTo = 1; if (rig.def.reload.style === 'break') this.objOn = false; break;
      case 'dropObj': this._dropObj(); break;
      case 'links': this.beltN = 0; for (let i = 0; i < 3; i++) this._casing(1); break;
      case 'beltOn': this.beltN = rig.beltRounds; break;
      case 'knife': this.knifeOn = !!a; break;
      case 'nadeShow': this.nadeOn = true; break;
      case 'nadeGo': this.nadeOn = false; break;
      default:
    }
  }

  // ---------------------------------------------------------------------------------------- things that leave the hands

  _world(p, q) {
    const m = this.camera ? this.camera.matrixWorld : sketch.uViewToWorld.value;
    if (p) p.applyMatrix4(m);
    if (q) { _wq.setFromRotationMatrix(m); q.premultiply(_wq); }
  }
  /** Rotates a view-space velocity into the world and adds the speed of the body. */
  _worldVel(v) {
    const e = (this.camera ? this.camera.matrixWorld : sketch.uViewToWorld.value).elements, p = this.p0;
    const x = v.x, y = v.y, z = v.z;
    let fx = -e[8], fz = -e[10]; const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l;
    v.set(e[0] * x + e[4] * y + e[8] * z - fz * p.vx + fx * p.vz, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z + fx * p.vx + fz * p.vz);
  }
  /** mode 1: out of the ejection port, 2: out of the open barrels, 3: shaken out of the cylinder. */
  _casing(mode) {
    const f = this.fx;
    if (!f || !f.shell) return;
    const rig = this.rig, A = rig.anchors;
    if (mode === 1) {
      _p.copy(A.eject);
      _wv.set(rng.range(1.5, 2.3), rng.range(0.9, 1.6), rng.range(0.1, 0.8));
      if (rig.def.cycle) _wv.multiplyScalar(0.72);
      if (A.eject.x < 0) _wv.x *= -1;
    } else if (mode === 2) { _p.set(rng.range(-0.02, 0.02), A.eject.y + 0.01, A.eject.z + 0.07); _wv.set(rng.range(-0.3, 0.3), rng.range(0.7, 1.1), rng.range(1.4, 2.0)); } else { _p.copy(A.cylinder); _p.x += rng.range(-0.012, 0.012) - 0.02; _p.y += rng.range(-0.012, 0.012); _p.z += 0.05; _wv.set(rng.range(-0.25, 0.15), rng.range(-0.1, 0.1), rng.range(0.9, 1.5)); }
    _p.applyQuaternion(this.wquat).add(this.wpos);
    _wv.applyQuaternion(this.wquat);
    this._world(_p, null); this._worldVel(_wv);
    f.shell(_p, _wv, rig.casing);
  }
  _dropMag(side, up) {
    const rig = this.rig, M = P0(rig);
    if (side) this.L.caught = true;                  // it held the magazine a moment ago: carry its swing on
    if (!M || !this.magOn) return;
    _p.copy(M.position).applyQuaternion(this.wquat).add(this.wpos);
    _q.copy(this.wquat).multiply(M.quaternion);
    _wv.copy(M.userData.axis).multiplyScalar(0.9);
    _wv.x -= side; _wv.y += up; _wv.applyQuaternion(this.wquat);
    if (this.fx && this.fx.dropMag) {
      this._world(_p, _q); this._worldVel(_wv);
      this.fx.dropMag(_p, _wv, _q, rig.id, M.geometry);   // the geometry says which size it is
      this.magOn = false;
    } else { const f = this.fall; f.on = true; f.obj = false; f.p.copy(_p); f.q.copy(_q); f.v.copy(_wv); f.w = rng.range(-3, 3); }
  }
  _dropObj() {
    const o = this.rig.obj, f = this.fall;
    if (!o) return;
    this._nodeToView(o.mesh, _p, _q);
    f.on = true; f.obj = true; f.p.copy(_p); f.q.copy(_q); f.v.set(-0.25, 0.1, 0.05); f.w = 5;
  }

  // ---------------------------------------------------------------------------------------- per frame

  update(dt, p) {
    const rig0 = this.rig;
    if (!rig0) return;
    dt = clamp(dt || 0, 0, 0.1);
    this.dt = dt; this.t += dt; this.lastShot += dt; this.cycT += dt;
    const P = this.p0;
    P.ads = p.ads || 0; P.crouch = p.crouch || 0; P.vx = p.vx || 0; P.vz = p.vz || 0; P.sprint = p.sprint || 0; P.ammo = p.ammo === undefined ? 1 : p.ammo;
    this.adsAmount = smooth01(P.ads);

    this._advance(dt, p);
    this._weapon(dt, p);
    this._parts(dt, p);
    this._hands(dt, p);
    this._cam(dt, p);
    this._laser();
  }

  _advance(dt, p) {
    // Exchange of weapons below the picture.
    if (this.holT < this.holDur) {
      this.holT += dt;
      const k = clamp01(this.holT / this.holDur);
      this.hol = this.holFrom + (this.holTo - this.holFrom) * (this.holTo > this.holFrom ? k * k * (1.6 - 0.6 * k) : raise(k));
      if (k >= 1) { this.hol = this.holTo; if (this.next) this._raise(this.next, this.drawDur); else if (this.holTo === 0) this._hit('settle'); }
    }
    if (this.act) {
      if (this.act.soft && (P_busy(p) || this.adsAmount > 0.25 && this.actName !== 'mode' || p.sprint > 0.3)) this._play('settle', 0.25);
      const s = this.slew * (1 - Math.exp(-14 * dt));    // spread out: at full speed the hand covers 5 mm in a millisecond
      this.slew -= s; this.actT += dt + s;
      this._events();
      if (this.act && this.actT >= this.actDur) this._finish();
    }
    // Part channels with inertialisation.
    const c = this.chan, act = this.act;
    c.fill(0);
    if (act) { const u = this.actT / this.actDur; for (let i = 0; i < act.ch.length; i++) c[act.ch[i].i] = sampleChannel(act.ch[i].k, u); }
    if (this.chT < 1) {
      if (this.chT === 0) for (let i = 0; i < NCH; i++) this.chOff[i] = this.chPrev[i] - c[i];
      this.chT = Math.min(1, this.chT + dt / 0.22);
      const k = 1 - minJerk(this.chT);
      for (let i = 0; i < NCH; i++) c[i] += this.chOff[i] * k;
    }
  }

  _weapon(dt, p) {
    const rig = this.rig, e = this.adsAmount, hip = 1 - e, G = this.goal, A6 = this.act6, H = rig.heft;
    const speed = p.speed || 0, sprint = smooth01(p.sprint || 0) * hip, crouch = p.crouch || 0, lean = p.lean || 0;

    // --- action pose through the mass spring; sampled a little ahead to make up for the lag of the spring
    if (this.act && this.act.pose) samplePose(this.act.pose, (this.actT + 0.78 / (PI * rig.actF) * 0.8) / this.actDur, G); else G.set(ZERO6);
    for (let i = 0; i < 6; i++) A6[i].step(dt, G[i]);

    // --- base pose
    const B = this.pose;
    const bell = 4 * e * hip;
    for (let i = 0; i < 6; i++) B[i] = rig.hip[i] + (rig.aim[i] - rig.hip[i]) * e;
    B[1] -= bell * 0.010; B[2] += bell * 0.012; B[5] += bell * 2.2 * DEG; B[3] -= bell * 0.8 * DEG;
    B[0] += (lean * 0.012 - crouch * 0.006) * hip; B[1] += crouch * 0.010 * hip; B[2] += crouch * 0.016 * hip;
    B[5] += (crouch * 2.5 * DEG) * hip - lean * (5 * hip + 2.2 * e) * DEG; B[4] += lean * 1.4 * DEG * hip;
    if (sprint > 0) {
      const S6 = rig.sprint;
      for (let i = 0; i < 6; i++) B[i] += (S6[i] - B[i]) * sprint;
    }
    const wall = clamp01(this.wallS.step(dt, p.wall || 0));      // arms fold with weight, they do not snap
    if (wall > 0.001) {
      // First the gun is drawn back, then the muzzle comes up (long) or the gun folds to the chest (short).
      const back = smooth01(wall / 0.5) * 0.055, k = smoothstep(0.28, 0.92, wall), W6 = rig.wall;
      B[2] += back * (1 - k);
      for (let i = 0; i < 6; i++) B[i] += (W6[i] - B[i]) * k;
    }
    const stow = this.chan[CH.stow];
    if (stow > 0) for (let i = 0; i < 6; i++) B[i] += (rig.stow[i] - B[i]) * stow;
    if (this.hol > 0) for (let i = 0; i < 6; i++) B[i] += (rig.holster[i] - B[i]) * this.hol;
    const am = 1 - 0.62 * e;
    for (let i = 0; i < 6; i++) B[i] += A6[i].x * am;

    // --- look inertia: the mass trails the turn, rolls into it and swings past
    this.yawR = damp(this.yawR, clamp(p.yawRate || 0, -14, 14), 22, dt);
    this.pitR = damp(this.pitR, clamp(p.pitchRate || 0, -10, 10), 22, dt);
    const amp = lerp(0.8, 1.7, H), yr = clamp(this.yawR / 5, -1, 1), pr = clamp(this.pitR / 4, -1, 1);
    const rMax = lerp(1.5, 3.4, H) * DEG, aMax = 0.32 * DEG;
    const rl = rMax * hip + aMax * e;
    // Positive yaw rate turns left: the gun is left behind on the right.
    this.lookR.step(dt, -pr * rl, -yr * rl, -yr * (4.5 * hip + 1.0 * e) * amp * DEG);
    this.lookP.step(dt, yr * (0.013 * hip + 0.0012 * e) * amp, -pr * (0.010 * hip + 0.0010 * e) * amp, Math.abs(yr) * 0.006 * hip);
    B[3] += this.lookR.x; B[4] += this.lookR.y; B[5] += this.lookR.z;
    B[0] += this.lookP.x; B[1] += this.lookP.y; B[2] += this.lookP.z;

    // --- movement inertia from acceleration, a little tilt from speed
    const idt = dt > 1e-5 ? 1 / dt : 0;
    this.ax = damp(this.ax, clamp((P_(p.vx) - this.pvx) * idt, -40, 40), 14, dt); this.az = damp(this.az, clamp((P_(p.vz) - this.pvz) * idt, -40, 40), 14, dt);
    this.pvx = P_(p.vx); this.pvz = P_(p.vz);
    const mv = (1 + 0.6 * H) * (hip + 0.12 * e);
    this.moveP.step(dt, clamp(-this.ax * 0.00075, -0.02, 0.02) * mv, 0, clamp(this.az * 0.00085, -0.022, 0.022) * mv);
    this.moveR.step(dt, clamp(-this.az * 0.05, -1.4, 1.4) * DEG * mv, clamp(-this.ax * 0.05, -1.6, 1.6) * DEG * mv * 0.7, clamp(-this.pvx * 0.65 - this.ax * 0.05, -4, 4) * DEG * mv);
    B[0] += this.moveP.x; B[2] += this.moveP.z; B[3] += this.moveR.x; B[4] += this.moveR.y; B[5] += this.moveR.z;

    // --- gait: phase in steps, corrected by the real footfalls
    const ground = p.grounded !== false && !(p.airborne > 0.5);
    this.gait = damp(this.gait, ground ? clamp01(speed / 5.7) : 0, 8, dt);
    if (speed > 0.35 && ground) {
      const fix = this.phaseErr * (1 - Math.exp(-18 * dt));
      this.phaseErr -= fix;
      this.phase += (1.35 + 0.28 * speed) * dt + fix;
    } else { const to = Math.round(this.phase); this.phase = damp(this.phase, to, 6, dt); this.phaseErr = 0; }
    if (this.phase > 4096) this.phase -= 4096;
    const g = this.gait * (hip + 0.16 * e) * (1 - 0.35 * crouch) * this.stepAmp, ph = this.phase;
    const up = Math.cos(ph * TAU), sway = Math.sin(ph * PI), run = this.gait * sprint;
    // The arms are a second spring: they come down after the chest does.
    const lag = Math.cos(ph * TAU - 0.9), sway2 = Math.sin(ph * PI - 0.5);
    B[1] += (-lag * 0.0085 + 0.0022 * Math.cos(ph * TAU * 2 + 0.6)) * g - up * 0.010 * run;
    B[0] += sway2 * 0.0095 * g + sway2 * 0.030 * run;
    B[2] += Math.sin(ph * TAU + 0.4) * 0.0035 * g + sway * sway2 * 0.016 * run;
    B[3] += Math.sin(ph * TAU - 0.3) * 0.75 * DEG * g + Math.sin(ph * TAU) * 2.0 * DEG * run;
    B[4] += -sway2 * 0.85 * DEG * g - sway2 * 6.5 * DEG * run;
    B[5] += sway * 1.25 * DEG * g + sway * 5.0 * DEG * run;

    // --- jump: weightless arms float up, landing() does the rest
    this.airT = ground ? damp(this.airT, 0, 14, dt) : Math.min(1, this.airT + dt * 2.6);
    if (this.wasGround && !ground) { this.bodyP.kick(0, -0.16, 0); this.bodyR.kick(-0.5, 0, 0.2); }
    this.wasGround = ground;
    B[1] += this.airT * 0.012 * (hip + 0.2 * e); B[3] += this.airT * 1.6 * DEG * (hip + 0.1 * e);

    this.bodyP.step(dt); this.bodyR.step(dt);
    const bk = hip + 0.42 * e;
    B[0] += clamp(this.bodyP.x, -0.05, 0.05) * bk; B[1] += clamp(this.bodyP.y, -0.07, 0.05) * bk; B[2] += clamp(this.bodyP.z, -0.05, 0.05) * bk;
    B[3] += clamp(this.bodyR.x, -0.22, 0.22) * bk; B[4] += clamp(this.bodyR.y, -0.2, 0.2) * bk; B[5] += clamp(this.bodyR.z, -0.24, 0.24) * bk;

    // --- breathing: in, slower out, a pause; rate and depth wander and rise with exhaustion. Tremor is noise.
    const st = p.stamina === undefined ? 1 : p.stamina, br = p.breath === undefined ? 1 : p.breath;
    this.exert = damp(this.exert, 1 - st, 1 - st > this.exert ? 1.4 : 0.16, dt);
    this.breathPh += dt * (0.22 + 0.34 * this.exert) * (1 + 0.30 * noise1(this.t * 0.31, 11));
    const u = this.breathPh - Math.floor(this.breathPh);
    const wave = (u < 0.38 ? smooth01(u / 0.38) : 1 - smooth01((u - 0.38) / 0.44)) - 0.42;
    const depth = br * (1 + 0.35 * noise1(this.t * 0.17, 12)) * (1 + 0.9 * this.exert);
    const T = this.t, tr = (0.6 + 0.4 * br) * (1 + 1.1 * this.exert) * (1 - 0.3 * crouch);
    B[1] += wave * depth * (0.0030 * hip + 0.00035 * e);
    B[3] += wave * depth * (0.42 * hip + 0.085 * e) * DEG + fbm1(T * 1.35, 1) * (0.22 * hip + 0.050 * e) * tr * DEG + fbm1(T * 5.7, 5) * (0.05 * hip + 0.020 * e) * tr * DEG;
    B[4] += fbm1(T * 1.1, 2) * (0.30 * hip + 0.060 * e) * tr * DEG + fbm1(T * 5.1, 6) * (0.05 * hip + 0.018 * e) * tr * DEG;
    B[5] += fbm1(T * 0.8, 3) * (0.55 * hip + 0.16 * e) * tr * DEG;
    B[0] += fbm1(T * 0.7, 4) * 0.0016 * hip; B[2] += fbm1(T * 0.6, 7) * 0.0018 * hip;

    // --- now and then the hands resettle on the weapon
    this.fidget -= dt; this.fidgetT += dt;
    if (this.fidget <= 0) {
      this.fidget = rng.range(3.5, 9);
      if (!this.act && e < 0.3 && speed < 2.5) { this.fidgetT = 0; this.fidgetA = rng.range(-1, 1); this.fidgetB = rng.range(-1, 1); this.moveR.kick(rng.range(-0.1, 0.1), rng.range(-0.1, 0.1), rng.range(-0.25, 0.25)); }
    }
    this.loosen = damp(this.loosen, 0, 5, dt);

    // --- recoil: hard follower chasing a slower, springy return; under it the slow wander of a burst
    const want = p.brace === undefined ? clamp01(0.34 + 0.46 * e + 0.2 * crouch - 0.3 * clamp01(speed / 3.5) - (ground ? 0 : 0.4)) : p.brace;
    this.brace = damp(this.brace, want * (1 - 0.6 * this.loosen), 16, dt);
    const back = lerp(0.70, 1.06, this.brace) * rig.recF, hot = this.run > 0 && this.lastShot < rig.shot * 1.5 + 0.05;
    this.kickT.a.freq = this.kickT.b.freq = this.kickT.c.freq = back; this.backT.freq = back * 1.12;
    this.kickT.step(dt); this.backT.step(dt, 0);
    this.kickF.step(dt, this.kickT.x, this.kickT.y, this.kickT.z); this.backF.step(dt, this.backT.x);
    const rf = hot ? 3.2 : 1.5 + 0.9 * this.brace, R3 = this.roam;
    R3.a.freq = R3.b.freq = R3.c.freq = rf;
    R3.step(dt, hot ? this.roamP : 0, hot ? this.roamY : 0, hot ? this.roamR : 0);
    if (this.lastShot > 0.22) this.leanIn = damp(this.leanIn, 0, 3.4, dt);
    // Leaning in: the weapon is driven forward against the kick; held loosely it pushes the arms back instead.
    const li = this.leanIn * this.brace;
    B[2] += -0.011 * li + 0.012 * this.leanIn * (1 - this.brace); B[1] -= 0.004 * li * hip; B[3] -= 0.5 * DEG * li * hip;
    this.jolt.step(dt, this.backF.x * rig.feel.arms); this.slip.step(dt, this.backF.x);
    const S = rig.pivot;
    _q.setFromEuler(_e.set(B[3], B[4], B[5]));
    _q2.setFromEuler(_e.set(this.kickF.x + R3.x, this.kickF.y + R3.y, this.kickF.z + R3.z));
    _p.copy(S).applyQuaternion(_q2); _p2.copy(S).sub(_p); _p2.z += this.backF.x;
    _p2.y += this.backF.x * rig.feel.lift;
    _p2.applyQuaternion(_q);
    this.wpos.set(B[0], B[1], B[2]).add(_p2);
    this.wquat.copy(_q).multiply(_q2);

    // --- free aim: last, rigid, no lag. Around the eye when aiming, around the chest from the hip.
    const calm = 1 - Math.max(this.hol, stow);
    _q.setFromEuler(_e.set((p.aimY || 0) * calm, -(p.aimX || 0) * calm, 0));
    _p.set(0.05 * hip, -0.10 * hip, 0.04 * hip);
    this.wpos.sub(_p).applyQuaternion(_q).add(_p);
    this.wquat.premultiply(_q).normalize();
    rig.root.position.copy(this.wpos); rig.root.quaternion.copy(this.wquat);
  }

  // ---------------------------------------------------------------------------------------- moving parts

  _parts(dt, p) {
    const rig = this.rig, P = rig.parts, c = this.chan, def = rig.def;
    const ammo = this.p0.ammo;
    // Self-loading action: thrown back quickly, returns under the spring.
    let cyc = 0;
    if (this.cycT < this.cycDur) {
      const k = this.cycT / this.cycDur;
      cyc = k < 0.36 ? Math.sin(k / 0.36 * PI * 0.5) : 1 - ((k - 0.36) / 0.64) ** 2;
    }
    if (this.ejectDue && this.cycT >= this.cycDur * 0.30) { this.ejectDue = false; this._casing(1); }
    if (this.closeDue && this.cycT >= this.cycDur) {
      // The mass of the bolt or slide runs into its stop and tips the muzzle down again.
      this.closeDue = false;
      const r = def.recoil, k = rig.knock * rng.range(0.9, 1.1);
      punch(this.kickF.a, -r.pitch * DEG * k); punch(this.kickF.c, -r.roll * DEG * k * 0.7 * rig.twist); punch(this.backF, -r.back * rig.feel.back * k * 1.2);
      punch(this.camS.a, -r.pitch * DEG * k * 0.10 * rig.feel.body);
    }
    if (this.openTo > this.open) { if (this.cycT > this.cycDur * 0.34) this.open = 1; } else if (this.open > this.openTo) this.open = Math.max(this.openTo, this.open - dt / 0.038);
    const act = Math.max(cyc, this.open);
    if (P.slide) movePart(P.slide, this.actName === 'reloadEmpty' && c[CH.slide] > 0 ? c[CH.slide] : Math.max(act, c[CH.slide]));
    if (P.carrier) movePart(P.carrier, Math.max(act, c[CH.pump], c[CH.bolt]));
    if (P.bolt) movePart(P.bolt, P.bolt.userData.reciprocates ? Math.max(act, c[CH.bolt]) : c[CH.bolt], c[CH.lift]);
    if (P.pump) movePart(P.pump, c[CH.pump]);
    if (P.cover) movePart(P.cover, c[CH.cover]);
    if (P.barrels) movePart(P.barrels, c[CH.barrels]);
    if (P.cylinder) {
      movePart(P.cylinder, c[CH.cyl]); movePart(P.ejector, c[CH.eject]);
      if (this.drumT < 1) this.drumT = Math.min(1, this.drumT + dt / 0.17);
      const k = this.drumT < 0.35 ? 0 : smooth01((this.drumT - 0.35) / 0.65);
      movePart(P.drum, (this.drumT < 1 ? k : 0) + c[CH.drum]);
    }
    if (P.rounds) movePart(P.rounds, c[CH.rounds]);
    // Trigger, hammer.
    const held = this.lastShot < Math.min(0.13, Math.max(0.07, rig.shot * 1.15)) ? 1 : 0;
    const press = clamp01(this.trig.step(dt, held));
    this.press = press;
    if (P.trigger) movePart(P.trigger, press);
    if (P.hammer) {
      if (this.lastShot > (this.hammerD || 0.03)) this.hammer = Math.min(this.hammerTo, this.hammer + dt / 0.09);
      if (this.hammerTo === 0) this.hammer = 0;
      movePart(P.hammer, Math.max(this.hammer, c[CH.hammer], P.slide ? Math.min(1, act * 2) : 0));
    }
    // Belt: one round per shot slides into the tray, then the picture repeats itself one round shorter.
    if (P.belt) {
      if (this.beltT < 1) this.beltT = Math.min(1, this.beltT + dt / (rig.shot * 0.8));
      const reload = this.actName === 'reload' || this.actName === 'reloadEmpty';
      const n = reload ? Math.min(this.beltN, rig.beltRounds) : Math.min(rig.beltRounds, ammo);
      const mv = this.beltT < 1 ? smooth01(this.beltT) - 1 : 0;
      movePart(P.belt, mv + (reload ? c[CH.belt] : 0));
      if (n !== this._beltDrawn) { this._beltDrawn = n; setBeltRounds(P.belt, n); P.belt.visible = n > 0; }
    }
    // Loose objects.
    const f = this.fall;
    if (f.on) {
      f.v.y -= 9.8 * dt; f.p.addScaledVector(f.v, dt);
      f.q.multiply(_q.setFromEuler(_e.set(f.w * dt, 0, f.w * 0.4 * dt)));
      if (f.p.y < -1.4) f.on = false;
    }
    if (rig.mag) {
      this._carry(rig.mag, c[CH.mag], c[CH.place], c[CH.rock], c[CH.tilt]);
      if (f.on && !f.obj) this._fallen(rig.mag.mesh);
      const gone = !this.magOn || (!f.on && this.actName === 'reloadEmpty' && c[CH.place] >= 0.999 && this.fallEnded());
      rig.mag.mesh.visible = !gone;
      if (P.magRounds) P.magRounds.visible = this.actName === 'check' ? this.fill > 0 : !(this.roundsGone || ammo <= 0 && !this.act);
    }
    if (rig.obj) {
      this._carry(rig.obj, c[CH.obj], c[CH.objPlace], 0, c[CH.objTwist]);
      if (f.on && f.obj) this._fallen(rig.obj.mesh);
      rig.obj.mesh.visible = this.objOn && (!f.obj || f.on);
      if (!this.objOn) f.obj = false;
    }
    if (ammo > 0 && !this.act) this.roundsGone = false;
    if (this.nade) {
      this.nade.root.visible = this.nadeOn;
      if (this.nadeOn && !this.pinHeld) { this.nade.parts.pin.quaternion.identity(); movePart(this.nade.parts.pin, 0); }
    }
    this.pencil.root.visible = this.knifeOn;
    void p;
  }
  fallEnded() { return false; }
  _fallen(mesh) {
    // View space back into the space of the parent chain.
    _qi.copy(this.wquat).invert();
    _p.copy(this.fall.p).sub(this.wpos).applyQuaternion(_qi); _q.copy(_qi).multiply(this.fall.q);
    this._intoParent(mesh, _p, _q);
    mesh.position.copy(_p); mesh.quaternion.copy(_q);
  }
  /** Weapon-space transform -> transform in the space of the parent of `mesh`. */
  _intoParent(mesh, p, q) {
    const par = mesh.parent;
    if (par === this.rig.root) return;
    const pp = par.parent;
    if (pp !== this.rig.root) { _p3.copy(pp.position); _q2.copy(pp.quaternion).invert(); p.sub(_p3).applyQuaternion(_q2); q.premultiply(_q2); }
    _q2.copy(par.quaternion).invert(); p.sub(par.position).applyQuaternion(_q2); q.premultiply(_q2);
  }
  /** Object between its seat in the weapon (travel t, rock, tilt) and the vest (place = 1). */
  _carry(o, t, place, rock, tilt) {
    const m = o.mesh, u = m.userData;
    m.position.copy(o.p0).addScaledVector(o.axis, o.travel * t);
    if (o.isObj) m.quaternion.setFromEuler(_e.set(o.node === this.rig.root ? tilt * 0.7 : 0, 0, o.node === this.rig.root ? 0 : tilt));
    else m.quaternion.setFromEuler(_e.set((u.rock || 0) * rock + tilt * 0.5, 0, tilt * -0.35));
    // The seat may itself move (barrels, drum): bring it into weapon space.
    let n = o.node;
    while (n !== this.rig.root) { m.position.applyQuaternion(n.quaternion).add(n.position); m.quaternion.premultiply(n.quaternion); n = n.parent; }
    if (place > 0) {
      const w = place > 1 ? 1 : place, b = 16 * w * w * (1 - w) * (1 - w);
      _qi.copy(this.wquat).invert();
      _p.copy(o.vest).sub(this.wpos).applyQuaternion(_qi); _q.copy(_qi).multiply(o.vestQ);
      m.position.lerp(_p, w).addScaledVector(o.arc, b);
      m.quaternion.slerp(_q, w);
    }
    if (m.parent !== this.rig.root) { _p.copy(m.position); _q.copy(m.quaternion); this._intoParent(m, _p, _q); m.position.copy(_p); m.quaternion.copy(_q); }
  }

  // ---------------------------------------------------------------------------------------- hands

  /** View-space transform of a node of the weapon. */
  _nodeToView(node, p, q) {
    p.set(0, 0, 0); q.identity();
    for (let n = node; n && n !== this.rig.root; n = n.parent) { p.applyQuaternion(n.quaternion).add(n.position); q.premultiply(n.quaternion); }
    p.applyQuaternion(this.wquat).add(this.wpos); q.premultiply(this.wquat);
  }
  _frame(f, p, q) {
    p.copy(f.p); q.copy(f.q);
    if (f.node === null) return;
    if (f.knob) {
      p.copy(f.knob); _qi.identity();
      for (let n = f.node; n !== this.rig.root; n = n.parent) { p.applyQuaternion(n.quaternion).add(n.position); _qi.premultiply(n.quaternion); }
      _wq.identity().slerp(_qi, f.turn);
      p.add(_p3.copy(f.p).applyQuaternion(_wq)).applyQuaternion(this.wquat).add(this.wpos);
      q.premultiply(_wq).premultiply(this.wquat);
      return;
    }
    if (f.node === 'nade') { const r = this.nade.root; p.applyQuaternion(r.quaternion).add(r.position); q.premultiply(r.quaternion); return; }
    for (let n = f.node; n !== this.rig.root; n = n.parent) { p.applyQuaternion(n.quaternion).add(n.position); q.premultiply(n.quaternion); }
    p.applyQuaternion(this.wquat).add(this.wpos); q.premultiply(this.wquat);
  }

  _hands(dt, p) {
    const R = this.R, L = this.L, sprint = smooth01(p.sprint || 0) * (1 - this.adsAmount);
    this._target(R, this.act ? this.act.R : null, this.rig.frames.R.grip, dt, 0);
    if (this.nade && (this.nadeOn || this.actName === 'throw')) {    // also before it is drawn: the other hand already reaches for its ring
      const r = this.nade.root, rad = this.nade.dims.gripWidth * 0.5;
      _p.set(-rad - 0.001, 0.004, -0.018).applyQuaternion(R.q).add(R.p);
      r.position.copy(_p); r.quaternion.copy(R.q).multiply(NADE_Q);
    }
    // The free hand joins in only after the work is done, so a finished action never drops it.
    this.runK = approach(this.runK, this.rig.long || this.act ? 0 : 1, dt * (this.act ? 9 : 4.5));
    this._target(L, this.act ? this.act.L : null, this.rig.frames.L.fore, dt, sprint * smooth01(this.runK));
    if (this.nadeOn && this.nade && this.actName === 'throw') this._pin(L);
    if (this.knifeOn) {
      const r = this.pencil.root;
      _p.set(0.013, 0.004, -0.012).applyQuaternion(L.q).add(L.p);
      r.position.copy(_p); r.quaternion.copy(L.q).multiply(PENCIL_Q);
    }
    this._arm(R, 0, dt); this._arm(L, 6, dt);
    this.arms.commit();
  }

  /** Once pulled, the ring leaves with the hand that pulled it. */
  _pin(L) {
    const u = this.actT / this.actDur, pin = this.nade.parts.pin, r = this.nade.root;
    pin.visible = u < 0.66;
    if (u < 0.30) return;
    if (!this.pinHeld) {
      this.pinHeld = true;
      _qi.copy(L.q).invert();
      this.pinP.copy(pin.position).applyQuaternion(r.quaternion).add(r.position).sub(L.p).applyQuaternion(_qi);
      this.pinQ.copy(_qi).multiply(r.quaternion).multiply(pin.quaternion);
    }
    _qi.copy(r.quaternion).invert();
    pin.position.copy(this.pinP).applyQuaternion(L.q).add(L.p).sub(r.position).applyQuaternion(_qi);
    pin.quaternion.copy(_qi).multiply(L.q).multiply(this.pinQ);
  }

  _target(h, tr, rest, dt, run) {
    const want = h.want;
    let open = 0, hold = 1;
    if (!tr) { this._frame(rest, _p, _q); want.set(rest.shape); } else {
      const u = this.actT / this.actDur;
      let i = 0;
      while (i < tr.n - 1 && u >= tr.a[i + 1]) i++;
      const A = tr.frames[i];
      this._frame(A, _p, _q);
      if (i < tr.n - 1 && u > tr.b[i]) {
        const B = tr.frames[i + 1], k = clamp01((u - tr.b[i]) / Math.max(1e-4, tr.a[i + 1] - tr.b[i])), w = minJerk(k), o = (i + 1) * 3;
        this._frame(B, _p2, _q2);
        const bell = 16 * w * w * (1 - w) * (1 - w);
        _p.lerp(_p2, w);
        _p.x += tr.arc[o] * bell; _p.y += tr.arc[o + 1] * bell; _p.z += tr.arc[o + 2] * bell;
        // The wrist turns ahead of the reach, the fingers open wide at two thirds of the way.
        _q.slerp(_q2, minJerk(Math.min(1, k * 1.18)));
        const f = smoothstep(0.25, 1, k);
        for (let j = 0; j < NS; j++) want[j] = A.shape[j] + (B.shape[j] - A.shape[j]) * f;
        open = tr.open[i + 1] * smoothstep(0, 0.45, k) * (1 - smoothstep(0.72, 1, k));
        hold = (A === rest ? 1 - smoothstep(0, 0.3, k) : 0) + (B === rest ? smoothstep(0.7, 1, k) : 0);
      } else { want.set(A.shape); hold = A === rest ? 1 : 0; }
    }
    if (run > 0.001) {
      // The free arm pumps against the legs.
      const f = this.rig.frames.L.run, s = Math.sin(this.phase * PI);
      _p2.copy(f.p); _p2.z += s * 0.105; _p2.y += s * s * 0.045 - s * 0.03; _p2.x += s * -0.035;
      _q2.setFromEuler(_e.set(-s * 0.5, 0, 0)).multiply(f.q);
      _p.lerp(_p2, run); _q.slerp(_q2, run);
      for (let j = 0; j < NS; j++) want[j] += (f.shape[j] - want[j]) * run;
      hold *= 1 - run;
    }
    // Fingers let go for a moment when resettling, landing or being hit.
    if (hold > 0.5) {
      const f = this.fidgetT < 0.9 ? Math.sin(this.fidgetT / 0.9 * PI) : 0;
      const a = f * f * (h.s > 0 ? 0.10 : 0.34) + this.loosen * 0.25;
      open = Math.max(open, a);
      if (h.s < 0) {
        _p.x += f * f * 0.004 * this.fidgetA; _p.z += f * f * 0.010 * this.fidgetB; _p.y -= f * f * 0.004;
        // The support hand has its own mass: the handguard slides a few millimetres through it before it comes along.
        if (this.rig.long) _p.addScaledVector(_p2.set(0, 0, -1).applyQuaternion(this.wquat), clamp((this.backF.x - this.slip.x) * 0.45, -0.007, 0.010) * hold);
      }
    }
    h.hold = hold;

    if (h.fresh) { h.fresh = false; h.caught = false; h.off.set(0, 0, 0); h.rot.set(0, 0, 0); h.shape.set(want); h.p.copy(_p); h.q.copy(_q); h.vel.set(0, 0, 0); }
    if (h.caught) {
      h.caught = false;
      h.off.set(h.p.x - _p.x, h.p.y - _p.y, h.p.z - _p.z);
      h.off.kick(h.vel.x, h.vel.y, h.vel.z);
      // Rotation offset as a rotation vector.
      _q2.copy(_q).invert().premultiply(h.q);
      if (_q2.w < 0) { _q2.x = -_q2.x; _q2.y = -_q2.y; _q2.z = -_q2.z; _q2.w = -_q2.w; }
      const s = Math.sqrt(Math.max(0, 1 - _q2.w * _q2.w)), a = s > 1e-4 ? 2 * Math.acos(clamp(_q2.w, -1, 1)) / s : 2;
      h.rot.set(_q2.x * a, _q2.y * a, _q2.z * a);
    }
    h.off.step(dt); h.rot.step(dt);
    _p.x += h.off.x; _p.y += h.off.y; _p.z += h.off.z;
    const ra = Math.hypot(h.rot.x, h.rot.y, h.rot.z);
    if (ra > 1e-5) { const s = Math.sin(ra / 2) / ra; _q2.set(h.rot.x * s, h.rot.y * s, h.rot.z * s, Math.cos(ra / 2)); _q.premultiply(_q2); }
    if (dt > 1e-5) { h.vel.copy(_p).sub(h.lp).divideScalar(dt); const v = h.vel.length(); if (v > 4) h.vel.multiplyScalar(4 / v); }
    h.p.copy(_p); h.q.copy(_q); h.lp.copy(_p);
    const k = 1 - Math.exp(-30 * dt), sh = h.shape;
    for (let j = 0; j < 9; j++) sh[j] += (want[j] * (1 - 0.72 * open) - sh[j]) * k;
    sh[9] += (want[9] + open * 0.06 - sh[9]) * k;
    sh[10] += (want[10] * (1 - 0.45 * open) - sh[10]) * k; sh[11] += (want[11] + open * 0.30 - sh[11]) * k; sh[12] += (want[12] * (1 - 0.7 * open) - sh[12]) * k;
  }

  /** Hand space -> view space. */
  _h2v(h, x, y, z, out, o) {
    const q = h.q, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    x *= h.s;
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    out[o] = h.p.x + x + qw * tx + qy * tz - qz * ty; out[o + 1] = h.p.y + y + qw * ty + qz * tx - qx * tz; out[o + 2] = h.p.z + z + qw * tz + qx * ty - qy * tx;
  }

  _arm(h, t0, dt) {
    const s = h.s, A = this.arms, sh = h.shape;
    // Shoulder, protracted when the target is far (the shoulder itself is behind the lens).
    this._h2v(h, WRIST[0], WRIST[1], WRIST[2], h.wr, 0);
    const W = h.wr, S = h.sh;
    // Recoil arrives in the arms last: the shoulder behind the stock gives way, the elbows swing down, out and back.
    const jo = this.jolt.x;
    let sx = SHOULDER_X * s, sy = SHOULDER_Y + jo * 0.15, sz = SHOULDER_Z + jo * (s > 0 ? 0.65 : 0.25);
    let dx = W[0] - sx, dy = W[1] - sy, dz = W[2] - sz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const want = REACH * 0.965;
    if (d > want) { const k = (d - want) / d; sx += dx * k; sy += dy * k; sz += dz * k; }
    S[0] = sx; S[1] = sy; S[2] = sz;
    // The elbow hangs down and out, but swivels so that the forearm runs into the hand without breaking the wrist.
    const q = h.q;
    let fx = 2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.y * q.z - q.w * q.x), fz = 1 - 2 * (q.x * q.x + q.y * q.y);   // hand +Z: towards the elbow
    fx = W[0] + fx * FORE - sx; fy = W[1] + fy * FORE - sy; fz = W[2] + fz * FORE - sz;
    d = 1 / (Math.sqrt(fx * fx + fy * fy + fz * fz) + 1e-6);
    // People keep the elbow low: a wrist that asks for a raised elbow only gets a small part of it and bends instead.
    fy *= d;
    const px = 0.62 * s + fx * d * 0.85, py = -0.78 + fy * (fy > 0 ? 0.22 : 0.85), pz = 0.12 + fz * d * 0.85, k = 1 - Math.exp(-16 * dt);
    const P = h.pole; P.x += (px - P.x) * k; P.y += (py - P.y) * k; P.z += (pz - P.z) * k;
    const jk = clamp(jo * 11, -0.45, 0.45);
    solveTwoBone(sx, sy, sz, W[0], W[1], W[2], UPPER, FORE, P.x + s * jk * 0.8, P.y - jk * 0.35, P.z + jk, _ik);
    h.el[0] = _ik[0]; h.el[1] = _ik[1]; h.el[2] = _ik[2];
    _j[0] = sx; _j[1] = sy; _j[2] = sz; _j[3] = _ik[0]; _j[4] = _ik[1]; _j[5] = _ik[2]; _j[6] = W[0]; _j[7] = W[1]; _j[8] = W[2];
    A.sweep(t0, _j, 0, 0.3, 1);
    // Palm.
    const ux = 2 * (q.x * q.y - q.w * q.z), uy = 1 - 2 * (q.x * q.x + q.z * q.z), uz = 2 * (q.y * q.z + q.w * q.x);
    this._h2v(h, WRIST[0] + 0.004, WRIST[1], WRIST[2], _j, 0);
    this._h2v(h, KNUCKLE[0] + 0.008, KNUCKLE[1], KNUCKLE[2], _j, 3);
    A.sweep(t0 + 1, _j, ux, uy, uz);
    // Fingers.
    const rig = this.rig;
    for (let i = 0; i < 3; i++) {
      const F = FINGER[i], b = F.b, l = F.l, sp = (1 - i) * sh[9];
      let a = 0, x = b[0], y = b[1], z = b[2];
      this._h2v(h, x, y, z, _j, 0);
      for (let j = 0; j < 3; j++) {
        a += sh[i * 3 + j];
        x -= Math.sin(a) * l[j]; z -= Math.cos(a) * l[j]; y += sp * l[j];
        this._h2v(h, x, y, z, _j, 3 + j * 3);
      }
      if (i === 0 && s > 0 && h.hold > 0.01) this._indexFinger(h, rig, l);
      A.sweep(t0 + 2 + i, _j, ux, uy, uz);
    }
    // Thumb.
    const op = sh[10], ab = sh[11], fl = sh[12], tb = THUMB.b, tl = THUMB.l;
    let x = tb[0], y = tb[1], z = tb[2], ca = Math.cos(ab);
    this._h2v(h, x, y, z, _j, 0);
    x -= Math.sin(op) * ca * tl[0]; y += Math.sin(ab) * tl[0]; z -= Math.cos(op) * ca * tl[0];
    this._h2v(h, x, y, z, _j, 3);
    ca = Math.cos(ab * 0.35); x -= Math.sin(op + fl) * ca * tl[1]; y += Math.sin(ab * 0.35) * tl[1]; z -= Math.cos(op + fl) * ca * tl[1];
    this._h2v(h, x, y, z, _j, 6);
    if (h.hold > 0.01) { if (s > 0) this._rightThumb(h, rig, tl); else if (rig.frames.L.fore.thumb) this._leftThumb(h, rig.frames.L.fore.thumb, tl); }
    A.sweep(t0 + 5, _j, ux, uy, uz);
  }

  /** Index finger of the shooting hand: straight along the frame when running, on the trigger otherwise. */
  _indexFinger(h, rig, l) {
    const tr = rig.anchors.trigger, w = h.hold;
    // It lies on the trigger only while aiming or shooting; a pull brings it there at once.
    const busy = this.act && !this.act.soft && this.actName !== 'cycle' && this.actName !== 'settle';
    const safe = busy || this.p0.sprint > 0.3 || (this.lastShot > 0.9 && this.p0.ads < 0.35) ? 1 : 0;
    this.safe = damp(this.safe, safe, safe ? 7 : this.lastShot < 0.1 ? 60 : 14, this.dt);
    const k = this.safe, gw = rig.dims.gripWidth / 2, wheel = rig.parts.drum ? 1 : 0;
    // On the trigger the tip crosses to the left side; along the frame it lies above the guard on the right.
    // Beside a revolver it stops short of the gap in front of the cylinder, where hot gas comes out.
    _p.set(lerp(-0.004, gw + 0.004 - wheel * 0.003, k), tr.y + lerp(0.001, 0.021 - wheel * 0.010, k), tr.z + lerp(-0.0085 + this.press * 0.005, -0.030 + wheel * 0.018, k));
    _p.applyQuaternion(this.wquat).add(this.wpos);
    // Bend outwards (to the right of the weapon), then curl in.
    _p2.set(0.75, 0.10, -0.60).applyQuaternion(this.wquat);
    const bx = _j[0], by = _j[1], bz = _j[2];
    solveTwoBone(bx, by, bz, _p.x, _p.y, _p.z, l[0] * 1.12, l[1] + l[2] * 0.9, _p2.x, _p2.y, _p2.z, _ik);
    const mx = _ik[0], my = _ik[1], mz = _ik[2], ex = _ik[3], ey = _ik[4], ez = _ik[5];
    const q = l[1] / (l[1] + l[2] * 0.9), bow = 0.005;
    _d[0] = mx; _d[1] = my; _d[2] = mz; _d[3] = mx + (ex - mx) * q + _p2.x * bow; _d[4] = my + (ey - my) * q + _p2.y * bow; _d[5] = mz + (ez - mz) * q + _p2.z * bow; _d[6] = ex; _d[7] = ey; _d[8] = ez;
    for (let i = 0; i < 9; i++) _j[3 + i] += (_d[i] - _j[3 + i]) * w;
  }
  /** Right thumb: closed over the left side of the grip; reaches for the catch (1) or the slide stop (2) when asked to. */
  _rightThumb(h, rig, l) {
    const w = h.hold, t = this.chan[CH.thumb], gw = rig.dims.gripWidth / 2, B = rig.anchors.boltRelease;
    const wrap = rig.dims.support === 'wrap' ? 1 : 0;
    // Pistols: straight forward along the frame, above the other thumb. Revolver: curled down under it.
    if (rig.parts.drum) _p.set(-gw - 0.0055, -0.017, -0.035); else _p.set(-gw - 0.0065, lerp(-0.006, 0.010, wrap), lerp(-0.030, -0.052, wrap));
    if (t > 0) { const k = Math.min(1, t); _p2.set(-gw - 0.004, lerp(0.004, 0.012, wrap), -0.046); if (t > 1) { _p3.set(Math.min(B.x, -gw) - 0.005, B.y + 0.002, Math.max(B.z, -0.066)); _p2.lerp(_p3, t - 1); } _p.lerp(_p2, k); }
    _p.applyQuaternion(this.wquat).add(this.wpos);
    _p2.set(-0.45, 0.85, 0.30).applyQuaternion(this.wquat);
    solveTwoBone(_j[0], _j[1], _j[2], _p.x, _p.y, _p.z, l[0], l[1], _p2.x, _p2.y, _p2.z, _ik);
    for (let i = 0; i < 6; i++) _j[3 + i] += (_ik[i] - _j[3 + i]) * w;
  }

  /** Left thumb on its place beside the handguard or the frame. */
  _leftThumb(h, th, l) {
    const w = h.hold;
    _p.copy(th.p);
    for (let n = th.node; n !== this.rig.root; n = n.parent) _p.sub(n.userData.rest).applyQuaternion(n.quaternion).add(n.position);
    _p.applyQuaternion(this.wquat).add(this.wpos);
    _p2.copy(th.pole).applyQuaternion(this.wquat);
    solveTwoBone(_j[0], _j[1], _j[2], _p.x, _p.y, _p.z, l[0], l[1], _p2.x, _p2.y, _p2.z, _ik);
    for (let i = 0; i < 6; i++) _j[3 + i] += (_ik[i] - _j[3 + i]) * w;
  }

  // ---------------------------------------------------------------------------------------- camera share

  _cam(dt, p) {
    const k = this.camKick, sh = this.settings.shake === undefined ? 0.8 : this.settings.shake;
    // The chest turns a little towards the work of the hands.
    const A = this.act6, w = this.act && !this.act.soft ? 1 : 0.5;
    this.camR.step(dt, clamp(-Math.abs(A[1].x) * 0.10 - A[3].x * 0.018, -0.02, 0.02) * w, clamp(A[4].x * 0.03, -0.015, 0.015) * w, clamp(A[5].x * 0.028, -0.02, 0.02) * w);
    // In a burst the head goes down to the stock and forward, and stays there until the shooting stops.
    const li = this.leanIn * this.brace;
    this.camP.step(dt, 0, -0.004 * li, -0.014 * li); this.camS.step(dt); this.camB.step(dt, 0);
    k.pitch = soft(this.camR.x + this.camS.x + this.roam.x * 0.16, 3 * DEG) * sh; k.yaw = soft(this.camR.y + this.camS.y + this.roam.y * 0.16, 1.6 * DEG) * sh; k.roll = soft(this.camR.z + this.camS.z + this.roam.z * 0.2, 2.4 * DEG) * sh;
    k.x = soft(this.camP.x, 0.03); k.y = soft(this.camP.y, 0.05); k.z = soft(this.camP.z + this.camB.x, 0.06);
    void p;
  }

  // ---------------------------------------------------------------------------------------- laser

  _laser() {
    const rig = this.rig, m = rig.parts.laser, dot = this.dot;
    dot.visible = false;
    if (!m || !this.laserOn || !this.world || !this.group.visible || this.hol > 0.5) return;
    const a = rig.anchors.laser;
    _p.copy(a).applyQuaternion(this.wquat).add(this.wpos);
    // Converges with the bore at 15 m.
    _p2.set(rig.anchors.muzzle.x - a.x, rig.anchors.muzzle.y - a.y, -15).normalize().applyQuaternion(this.wquat);
    const cam = this.camera ? this.camera.matrixWorld : sketch.uViewToWorld.value, e = cam.elements;
    _p3.copy(_p).applyMatrix4(cam);
    const x = _p2.x, y = _p2.y, z = _p2.z;
    const dx = e[0] * x + e[4] * y + e[8] * z, dy = e[1] * x + e[5] * y + e[9] * z, dz = e[2] * x + e[6] * y + e[10] * z;
    if (!this.world.raycast(_p3.x, _p3.y, _p3.z, dx, dy, dz, 60, hitInfo, 'bullets')) return;
    dot.position.copy(_p).addScaledVector(_p2, Math.max(0.02, hitInfo.t - 0.01));
    let s = Math.max(0.026, hitInfo.t * 0.017) * (1 + 0.12 * noise1(this.t * 9, 21));
    // The view camera ends at 6 m: far dots are pulled towards the eye along the line of sight and shrunk to match.
    if (dot.position.z < -4) { const k = -4 / dot.position.z; dot.position.multiplyScalar(k); s *= k; }
    dot.scale.set(s, s, 1); dot.quaternion.identity();
    dot.visible = dot.position.z < -0.1;
  }
}

const NADE_Q = euler(0, -20, 0);
const PENCIL_Q = basis([0, 0.34, -0.94], [0, 0.94, 0.34]);
/** Coming up: already moving when it enters the picture, then a long soft arrival. */
const raise = (k) => { const q = 1 - k; return 1 - q * q * q * (1 + 1.4 * k); };
const P0 = (rig) => rig.parts.mag || null;
const P_ = (v) => v || 0;
const P_busy = (p) => !!p.dead;
/** Linear for small values, never beyond `max`. */
const soft = (v, max) => max * Math.tanh(v / max);
