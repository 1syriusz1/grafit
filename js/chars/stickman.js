// GRAFIT pencil people. A fully procedural third-person rig: nothing is a clip, everything is solved per frame.
//
// Order of one update: body motion -> gait phase -> feet (world-locked while they carry weight) -> pelvis ->
// spine and head -> weapon pose -> hands on the weapon (IK) -> knees (IK) -> instance matrices.
//
// Conventions as in docs/ARCHITECTURE.md. Frames are 9 numbers, columns X (right), Y (up), Z (back).
// Foot space: u forward, w up, origin = point on the floor under the ankle of a flat foot.

import * as THREE from 'three';
import { clamp, clamp01, lerp, damp, dampAngle, wrapAngle, smooth01, smoothstep, minJerk, noise1, solveTwoBone, rayCapsule, rng, PI, TAU, DEG } from '../core/math.js';
import { WEAPONS, tunedDef } from '../weapons/defs.js';
import { buildWeapon, getWeaponModel, thirdPersonGeometry } from '../weapons/models.js';
import { loadParts, partGeometry } from '../weapons/sculpt.js';
import * as MATERIALS from '../render/materials.js';
import {
  Ragdoll, DropBody, JOINTS, PEL, SP1, SP2, NEK, HED, SHL, SHR, ELL, ELR, HAL, HAR, HIL, HIR, KNL, KNR, ANL, ANR, HEL, HER, TOL, TOR,
} from './ragdoll.js';

// ------------------------------------------------------------------------------------------ proportions
const SEG1 = 0.17, SEG2 = 0.18, SEG3 = 0.17, NECK = 0.2;      // spine from the pelvis up, neck base to head centre
const CLAV_X = 0.176, CLAV_Y = -0.05;
const CLAV = Math.hypot(CLAV_X, CLAV_Y);
const UPPER = 0.3, FORE = 0.3, ARM = UPPER + FORE;             // the forearm is counted to the middle of the palm
const WRIST = 0.043;                                           // palm centre to the wrist
const HIP_X = 0.088, HIP_Y = -0.02;
const THIGH = 0.44, SHIN = 0.43, LEG = THIGH + SHIN, LMAX = LEG * 0.985;
const ANK_H = 0.078, SOLE = 0.03, HEEL_U = -0.05, TOE_U = 0.15;
const ANK_W = ANK_H - SOLE;                                   // ankle above the centre line of the foot
const TOE_R = Math.hypot(TOE_U, ANK_W), TOE_A = Math.atan2(ANK_W, -TOE_U);
const HEEL_R = Math.hypot(HEEL_U, ANK_W), HEEL_A = Math.atan2(ANK_W, -HEEL_U);
const PELVIS_STAND = 0.914, PELVIS_CROUCH = 0.44;
const FAR = 35;                                               // metres; beyond it figures update at half rate

// ------------------------------------------------------------------------------------------ springs
// Exact closed-form steps; the coefficients depend only on dt, so all figures share one table per frame.
const SWX = 0, SWZ = 1, TLF = 2, TLS = 3, LAND = 4, RB = 5, RP = 6, RY = 7, CHP = 8, CHR = 9, CHY = 10, HDP = 11, HDR = 12,
  STX = 13, STZ = 14, BKL = 15, BKR = 16, ARL = 17, ARR = 18, CRO = 19, LAGY = 20, LAGP = 21, PEEK = 22, WDY = 23,
  SHB = 24, INX = 25, INY = 26, CLG = 27, NS = 28;            // shoulder pushed back, inertia of the gun, chest behind the eyes
const TUNE = [
  1.8, 0.8, 1.8, 0.8, 2.5, 0.9, 2.5, 0.9, 1.6, 0.8, 8, 0.55, 5.5, 0.6, 6, 0.6, 3.5, 0.5, 3.5, 0.5, 3.5, 0.5, 4, 0.45, 4, 0.45,
  1.7, 0.8, 1.7, 0.8, 3, 0.7, 3, 0.7, 3.5, 0.5, 3.5, 0.5, 5, 0.95, 4.5, 0.7, 4.5, 0.7, 3.4, 0.86, 4.5, 0.5,
  6.5, 0.5, 2.9, 0.55, 3.3, 0.5, 2.4, 0.8,
];
class SpringTable {
  constructor() { this.dt = -1; this.k = new Float64Array(NS * 4); }
  prepare(dt) {
    if (dt === this.dt) return this;
    this.dt = dt;
    for (let i = 0; i < NS; i++) {
      const w = TAU * TUNE[i * 2], z = TUNE[i * 2 + 1], wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt), c = Math.cos(wd * dt), s = Math.sin(wd * dt) / wd, o = i * 4;
      this.k[o] = e * (c + z * w * s); this.k[o + 1] = e * s; this.k[o + 2] = -e * w * w * s; this.k[o + 3] = e * (c - z * w * s);
    }
    return this;
  }
}

// ------------------------------------------------------------------------------------------ small maths
/** Rotation columns for yaw, pitch, roll in the order YXZ. */
function euler(m, yaw, pitch, roll) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch), cz = Math.cos(roll), sz = Math.sin(roll);
  const ax = sy * sx, az = cy * sx;
  m[0] = cz * cy + sz * ax; m[1] = sz * cx; m[2] = -cz * sy + sz * az;
  m[3] = -sz * cy + cz * ax; m[4] = cz * cx; m[5] = sz * sy + cz * az;
  m[6] = sy * cx; m[7] = -sx; m[8] = cy * cx;
}
const frac = (x) => x - Math.floor(x);
/** Bump on 0..1 with flat ends, highest (1) at 0.4. */
const bump = (s) => (s <= 0 || s >= 1 ? 0 : (s * s * (1 - s) * (1 - s) * (1 - s)) / 0.03456);
const swell = (t, a, b, c, d) => smoothstep(a, b, t) * (1 - smoothstep(c, d, t));

// ------------------------------------------------------------------------------------------ gait curves
/** Strides per second at a ground speed; run and crouch are 0..1 weights. Steps per second = 2 x this. */
export function strideHz(v, run = v > 2.35 ? 1 : 0, crouch = 0) {
  const walk = Math.max(0.68, Math.sqrt((60 * v) / 0.0064) / 120);
  let f = walk + (1.2 + 0.06 * v - walk) * run;
  f += (Math.max(0.7, v / (0.6 + 0.34 * v)) - f) * crouch;
  return f;
}
const dutyOf = (v, run, crouch) => {
  const w = Math.max(0.55, 0.66 - 0.03 * v), r = clamp(0.35 - 0.0286 * (v - 3), 0.24, 0.37);
  const d = w + (r - w) * run;
  return d + (0.64 - d) * crouch;
};

// ------------------------------------------------------------------------------------------ weapon data
// Keyframed hand paths. Frames: 0 weapon, 1 chest (origin: neck base), 2 pelvis.
const WPN = 0, CHE = 1, PLV = 2;
function track(...keys) {
  const n = keys.length, o = { n, t: new Float64Array(n), f: new Uint8Array(n), p: new Float64Array(n * 3) };
  keys.forEach((k, i) => { o.t[i] = k[0]; o.f[i] = k[1]; o.p[i * 3] = k[2][0]; o.p[i * 3 + 1] = k[2][1]; o.p[i * 3 + 2] = k[2][2]; });
  return o;
}
// Moving part: time, travel 0..1, second motion 0..1 (rock, lift), where it is from this key on.
const ON = 0, HAND = 1, GONE = 2;
function motion(...keys) {
  const n = keys.length, o = { n, t: new Float64Array(n), a: new Float64Array(n), b: new Float64Array(n), m: new Uint8Array(n) };
  keys.forEach((k, i) => { o.t[i] = k[0]; o.a[i] = k[1]; o.b[i] = k[2]; o.m[i] = k[3]; });
  return o;
}
const add = (a, x, y, z) => [a[0] + x, a[1] + y, a[2] + z];
const along = (a, part, t) => (part ? add(a, part.axis[0] * part.travel * t, part.axis[1] * part.travel * t, part.axis[2] * part.travel * t) : a);
const POUCH = [-0.17, 0.03, -0.1];            // belt pouch over the left hip, pelvis frame

const GROUPS = {
  mag: [['mag', 'magRounds'], ['bolt']], bullpup: [['mag', 'magRounds'], ['bolt']], boltmag: [['mag', 'magRounds'], ['bolt']],
  pistol: [['mag', 'magRounds'], ['slide']], tube: [[], ['pump', 'carrier']], break: [['barrels', 'rounds'], []],
  cylinder: [['cylinder', 'drum', 'rounds', 'ejector'], []], belt: [['mag', 'belt'], ['cover']],
};
// How the gun is presented while the hands work: [shift x y z, yaw, pitch, roll], fades in a..b and out c..d.
const PRESENT = {
  mag: [[0, 0.015, -0.03, 0.12, 0.3, -0.42, 0, 0.13, 0.8, 0.98]],
  bullpup: [[-0.03, 0.0, -0.13, 0.05, 0.42, -0.4, 0, 0.13, 0.82, 0.98]],
  pistol: [[0.0, 0.035, 0.08, 0.12, 0.45, -0.36, 0, 0.13, 0.82, 0.99]],
  tube: [[0, -0.06, -0.05, 0.14, 0.14, -0.8, 0, 0.12, 0.88, 1]],
  break: [[-0.02, -0.07, -0.07, 0.16, -0.42, -0.14, 0, 0.12, 0.78, 0.94]],
  cylinder: [[-0.01, 0.0, 0.1, 0.14, 0.1, -0.3, 0, 0.1, 0.88, 1], [0, 0.03, 0, 0, 0.95, 0, 0.13, 0.2, 0.29, 0.42], [0, 0.02, 0, 0, -0.5, 0, 0.42, 0.55, 0.8, 0.92]],
  belt: [[0, -0.05, -0.05, 0.1, 0.14, -0.22, 0, 0.08, 0.9, 1]],
  boltmag: [[0, 0.0, -0.03, 0.1, 0.24, -0.36, 0, 0.1, 0.56, 0.68]],
  pump: [[0, 0.0, 0, 0.02, 0.05, -0.05, 0, 0.2, 0.7, 1]],
  bolt: [[0, 0.0, 0, 0.03, 0.05, -0.12, 0, 0.2, 0.75, 1]],
};
// How each class is held, from the way people are taught to stand behind it. Angles in radians, lengths in metres.
//   blade   how far the chest is turned to the right of the target, ready / aiming (0 = square on)
//   lean    trunk forward; knee: how much the hips sink; wide, lead, trail: the feet around the body
//   pocket  where the butt sits in the chest frame when aiming: between the collarbone and the shoulder muscle
//   eR, eL  where the elbows point (chest frame) when aiming; back: how far the support hand comes back along the gun
const HOLDS = {
  pistol: { blade: [0.05, 0.0], lean: [0.09, 0.15], knee: [0.01, 0.03], wide: 0.15, lead: 0.06, trail: 0.1, pocket: [0, 0, 0], eR: [0.5, -1, 0.05], eL: [-0.5, -1, 0.05], back: 0 },
  smg: { blade: [0.12, 0.14], lean: [0.1, 0.17], knee: [0.015, 0.035], wide: 0.15, lead: 0.12, trail: 0.15, pocket: [0.08, -0.012, -0.06], eR: [0.42, -1, 0.1], eL: [-0.32, -1, 0.05], back: 0 },
  rifle: { blade: [0.17, 0.2], lean: [0.1, 0.18], knee: [0.015, 0.035], wide: 0.15, lead: 0.14, trail: 0.17, pocket: [0.08, -0.014, -0.06], eR: [0.42, -1, 0.1], eL: [-0.32, -1, 0.05], back: 0 },
  shotgun: { blade: [0.26, 0.32], lean: [0.13, 0.24], knee: [0.02, 0.045], wide: 0.155, lead: 0.17, trail: 0.19, pocket: [0.082, -0.016, -0.06], eR: [0.75, -0.8, 0.15], eL: [-0.4, -1, 0.0], back: 0 },
  marksman: { blade: [0.26, 0.36], lean: [0.08, 0.12], knee: [0.01, 0.02], wide: 0.145, lead: 0.15, trail: 0.16, pocket: [0.084, -0.016, -0.058], eR: [0.55, -0.9, 0.15], eL: [-0.1, -1, 0.1], back: 0.05 },
  sniper: { blade: [0.34, 0.6], lean: [0.07, 0.05], knee: [0.01, 0.008], wide: 0.14, lead: 0.17, trail: 0.15, pocket: [0.092, -0.03, -0.058], eR: [0.85, -0.65, 0.15], eL: [0.22, -1, 0.2], back: 0.085 },
  lmg: { blade: [0.22, 0.24], lean: [0.16, 0.28], knee: [0.03, 0.06], wide: 0.17, lead: 0.19, trail: 0.21, pocket: [0.082, -0.02, -0.06], eR: [0.5, -1, 0.1], eL: [-0.3, -1, 0.05], back: 0.03 },
};
// Hands on the gun. y: from the wrist to the knuckles, n: where the palm looks, both in the weapon frame; the thumb
// runs between two points given as [along y, toward the index finger, along n] from the middle of the palm.
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function grasp(left, y, n, thumb, thick) {
  y = unit(y); const k = y[0] * n[0] + y[1] * n[1] + y[2] * n[2];
  n = unit([n[0] - y[0] * k, n[1] - y[1] * k, n[2] - y[2] * k]);
  return { y, n, g: left ? cross(n, y) : cross(y, n), thumb, thick };
}

const SEAT = { mag: 0.73, bullpup: 0.75, pistol: 0.7, break: 0.86, cylinder: 0.9, belt: 0.84, boltmag: 0.52, tube: 2, pump: 0.8, bolt: 0.8 };

const WD = new Map();
const keyOf = (id, at) => id + '|' + (at.sight || '') + '|' + (at.muzzle || (at.suppressor ? 'suppressor' : 'none')) + '|' + (at.grip || 'none') + '|' + (at.mag || 'std');
/** Everything the rig has to know about one weapon with its fitted parts, derived from its model once. */
function weaponData(id, at) {
  const key = keyOf(id, at);
  let d = WD.get(key);
  if (d) return d;
  const def = WEAPONS[id], m = getWeaponModel(id), fitted = buildWeapon(id, at), A = { ...m.anchors, ...fitted.anchors }, style = def.reload.style;
  const v = (a) => [a.x, a.y, a.z];
  const partOf = (names) => {
    for (const n of names) {
      const p = m.parts[n];
      if (!p || (p.data.type !== 'slide' && p.data.type !== 'rotate')) continue;
      return { axis: v(p.data.axis), travel: p.data.travel, rot: p.data.type === 'rotate', lift: p.data.lift || 0, rock: p.data.rock || 0, pivot: v(p.pivot) };
    }
    return null;
  };
  const partA = partOf(GROUPS[style][0]), partB = partOf(GROUPS[style][1]);
  const long = def.cls !== 'pistol', dims = fitted.dims || m.dims, half = (dims.gripWidth || 0.03) * 0.5, rk = Math.min(dims.gripRake || 0.3, 0.6), sr = Math.sin(rk), cr = Math.cos(rk);
  // A fore-grip that is really there has moved the anchor; the hand then closes round it like round a second grip.
  const moved = A.gripL.distanceToSquared(m.anchors.gripL) > 1e-6, post = dims.support === 'foregrip' || (moved && (at.grip === 'vertical' || at.grip === 'stubby')), slant = moved && at.grip === 'angled';
  const kind = dims.support === 'wrap' ? 'wrap' : post ? 'post' : 'under';
  const lh = kind === 'under' ? add(v(A.gripL), 0, slant ? -0.016 : -0.013, 0) : kind === 'post' ? add(v(A.gripL), -(dims.foreWidth || 0.027) * 0.5 - 0.012, 0, 0) : add(v(A.gripL), -0.012, 0, 0);
  const grip = add(v(A.gripR), half + 0.012, 0.004, 0.004), stock = v(A.stock), bolt = v(A.bolt);
  const mg = add(v(A.magGrip), -0.024, -0.012, 0), out = along(mg, partA, 1), port = A.port ? v(A.port) : mg;
  const reach = long ? stock[2] - lh[2] : 0.4, hold = HOLDS[def.cls] || HOLDS.rifle;
  const RG = grasp(false, [-0.16, -sr, -cr], [-1, 0, 0.1], [0.0, 0.043, 0.004, 0.036, 0.036, half * 2 + 0.022], 1);
  const LG = kind === 'wrap'
    ? grasp(true, [0.24, -0.44, -0.86], [1, 0, 0.2], style === 'cylinder' ? [-0.012, 0.04, 0.006, 0.022, 0.05, 0.026] : [-0.012, 0.036, 0.004, 0.05, 0.056, 0.006], 1.35)
    : kind === 'post' ? grasp(true, [0.12, -0.1, -1], [1, 0, 0], [0, 0.04, 0.004, 0.03, 0.036, 0.045], 0.95)
      : grasp(true, slant ? [0.62, 0.22, -0.76] : [0.84, 0.0, -0.54], [0, 1, 0], [-0.032, 0.026, 0.0, -0.038, 0.046, 0.052], clamp((dims.foreWidth || 0.044) / 0.034, 1, 1.6));
  d = {
    id, def, style, long, partA, partB, lh, grip, stock, bolt, mg, reach, sightY: A.sight.y, lowY: Math.min(A.gripR.y - 0.05, m.dims.box.min.y * 0.7),
    muzzle: v(A.muzzle), rear: m.dims.box.max.z, hold, LG, RG, back: kind === 'under' ? hold.back : 0,
    // Which way this weapon likes to wander on full auto: always the same for one model.
    pull: (id.charCodeAt(0) * 7 + id.length * 3 + id.charCodeAt(2)) % 2 ? 1 : -1,
    reload: { L: null, R: null, A: null, B: null }, cycle: { L: null, R: null, A: null, B: null }, scene: PRESENT[style], shell: null,
  };
  const R = d.reload, C = d.cycle;
  const knob = add(bolt, bolt[0] > 0.01 ? 0.012 : -0.014, 0.012, 0.01);
  if (style === 'mag' || style === 'bullpup') {
    const back = style === 'bullpup' ? 0.02 : 0;
    const rock = partA.rock ? 1 : 0;
    R.L = track([0, WPN, lh], [0.05, WPN, lh], [0.18 + back, WPN, mg], [0.22 + back, WPN, mg], [0.31 + back, WPN, out], [0.44 + back, PLV, POUCH], [0.5 + back, PLV, POUCH],
      [0.64, WPN, out], [0.73, WPN, mg], [0.76, WPN, mg], [0.86, WPN, knob], [0.89, WPN, add(knob, 0, 0, 0.035)], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.22 + back, 0, 0, ON], [0.25 + back, 0.05, rock, ON], [0.31 + back, 1, rock, HAND], [0.46 + back, 1, 0, GONE], [0.49 + back, 1, rock, HAND],
      [0.64, 1, rock, ON], [0.7, rock ? 0.1 : 0.35, rock, ON], [0.73, 0, 0, ON], [1, 0, 0, ON]);
    R.B = motion([0, 0, 0, ON], [0.86, 0, 0, ON], [0.895, 0.9, 0, ON], [0.92, 0, 0, ON], [1, 0, 0, ON]);
  } else if (style === 'pistol') {
    const top = add(bolt, 0, 0.022, -0.012);
    R.L = track([0, WPN, lh], [0.07, WPN, lh], [0.24, PLV, POUCH], [0.34, PLV, POUCH], [0.55, WPN, out], [0.7, WPN, mg], [0.74, WPN, mg], [0.84, WPN, top], [0.89, WPN, add(top, 0, 0, 0.032)], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.08, 0, 0, ON], [0.17, 1, 0, ON], [0.175, 1, 0, GONE], [0.34, 1, 0, HAND], [0.55, 1, 0, ON], [0.7, 0, 0, ON], [1, 0, 0, ON]);
    R.B = motion([0, 0, 0, ON], [0.84, 0, 0, ON], [0.89, 1, 0, ON], [0.905, 0, 0, ON], [1, 0, 0, ON]);
  } else if (style === 'boltmag') {
    R.L = track([0, WPN, lh], [0.04, WPN, lh], [0.13, WPN, mg], [0.16, WPN, mg], [0.22, WPN, out], [0.31, PLV, POUCH], [0.36, PLV, POUCH], [0.46, WPN, out], [0.52, WPN, mg], [0.55, WPN, mg], [0.66, WPN, lh], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.16, 0, 0, ON], [0.22, 1, 0, HAND], [0.33, 1, 0, GONE], [0.355, 1, 0, HAND], [0.46, 1, 0, ON], [0.52, 0, 0, ON], [1, 0, 0, ON]);
    boltHand(R, 0.62, 0.36);
  } else if (style === 'break') {
    // The left hand rides the barrels down, clears both chambers, fetches two shells and snaps the gun shut.
    const s = Math.sin(partA.travel), c = Math.cos(partA.travel), pv = partA.pivot, sx = Math.sign(partA.axis[0]) || 1;
    const swing = (q) => { const y = q[1] - pv[1], z = q[2] - pv[2]; return [q[0], pv[1] + y * c - z * s * sx, pv[2] + y * s * sx + z * c]; };
    const down = swing(lh), breech = add(swing(port), -0.01, 0.02, 0.02), clear = add(breech, -0.03, 0.06, 0.09);
    R.L = track([0, WPN, lh], [0.05, WPN, lh], [0.16, WPN, down], [0.25, WPN, breech], [0.31, WPN, clear], [0.43, PLV, POUCH], [0.5, PLV, POUCH], [0.65, WPN, clear], [0.73, WPN, breech], [0.79, WPN, down], [0.86, WPN, lh], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.06, 0, 0, ON], [0.16, 1, 0, ON], [0.79, 1, 0, ON], [0.86, 0, 0, ON], [1, 0, 0, ON]);
    d.shell = { from: 0.5, to: 0.73, len: 0.055, r: 0.02 };
  } else if (style === 'cylinder') {
    const cy = v(A.cylinder), side = add(cy, -0.05, -0.01, 0), front = add(cy, -0.045, 0.0, -0.09), rear = add(cy, -0.045, 0.0, 0.07);
    R.L = track([0, WPN, lh], [0.06, WPN, side], [0.14, WPN, side], [0.22, WPN, front], [0.27, WPN, add(front, 0, 0, 0.05)], [0.42, PLV, POUCH], [0.5, PLV, POUCH], [0.65, WPN, rear], [0.73, WPN, add(rear, 0, 0, -0.03)], [0.82, WPN, side], [0.9, WPN, add(side, 0.03, 0, 0)], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.06, 0, 0, ON], [0.13, 1, 0, ON], [0.83, 1, 0, ON], [0.9, 0, 0, ON], [1, 0, 0, ON]);
    d.shell = { from: 0.5, to: 0.74, len: 0.03, r: 0.024 };
  } else if (style === 'belt') {
    const cg = v(A.coverGrip), pv = partB.pivot, s = Math.sin(partB.travel), c = Math.cos(partB.travel), sx = Math.sign(partB.axis[0]) || 1;
    const y = cg[1] - pv[1], z = cg[2] - pv[2], cu = [cg[0] - 0.01, pv[1] + y * c - z * s * sx, pv[2] + y * s * sx + z * c];
    R.L = track([0, WPN, lh], [0.05, WPN, cg], [0.13, WPN, cu], [0.2, WPN, mg], [0.23, WPN, mg], [0.29, WPN, out], [0.39, PLV, POUCH], [0.45, PLV, POUCH], [0.57, WPN, out], [0.62, WPN, mg], [0.68, WPN, add(port, -0.05, 0.02, 0)],
      [0.73, WPN, add(port, 0.0, 0.03, 0)], [0.78, WPN, cu], [0.84, WPN, add(cg, 0, 0.02, 0)], [0.87, WPN, add(cg, 0, 0.012, 0)], [0.95, WPN, lh], [1, WPN, lh]);
    R.A = motion([0, 0, 0, ON], [0.23, 0, 0, ON], [0.29, 1, 0, HAND], [0.41, 1, 0, GONE], [0.44, 1, 0, HAND], [0.57, 1, 0, ON], [0.62, 0, 0, ON], [1, 0, 0, ON]);
    R.B = motion([0, 0, 0, ON], [0.06, 0, 0, ON], [0.13, 1, 0, ON], [0.78, 1, 0, ON], [0.84, 0, 0, ON], [1, 0, 0, ON]);
    R.R = track([0, WPN, grip], [0.86, WPN, grip], [0.9, WPN, bolt], [0.935, WPN, add(bolt, 0, 0, 0.07)], [0.955, WPN, bolt], [1, WPN, grip]);
  } else if (style === 'tube') {
    d.shell = { from: 0, to: 1, len: 0.05, r: 0.012 };
  }
  if (def.cycle === 'pump') {
    C.L = track([0, WPN, lh], [0.12, WPN, lh], [0.42, WPN, along(lh, partB, 1)], [0.5, WPN, along(lh, partB, 1)], [0.8, WPN, lh], [1, WPN, lh]);
    C.B = motion([0, 0, 0, ON], [0.12, 0, 0, ON], [0.42, 1, 0, ON], [0.5, 1, 0, ON], [0.8, 0, 0, ON], [1, 0, 0, ON]);
  } else if (def.cycle === 'bolt') boltHand(C, 0, 1);

  /** The right hand leaves the grip, lifts the knob, draws it back and closes it. */
  function boltHand(set, at, span) {
    const t = (x) => at + x * span, kn = add(bolt, 0.012, -0.002, 0), l = partB.lift, px = partB.pivot;
    const rx = kn[0] - px[0], ry = kn[1] - px[1], up = [px[0] + rx * Math.cos(l) - ry * Math.sin(l), px[1] + rx * Math.sin(l) + ry * Math.cos(l), kn[2]];
    const rear = along(up, partB, 1);
    set.R = track([0, WPN, grip], [t(0) + 1e-4, WPN, grip], [t(0.14), WPN, kn], [t(0.25), WPN, up], [t(0.47), WPN, rear], [t(0.53), WPN, rear], [t(0.73), WPN, up], [t(0.82), WPN, kn], [Math.max(t(1), t(0.83)) + 1e-3, WPN, grip]);
    set.B = motion([0, 0, 0, ON], [t(0.14), 0, 0, ON], [t(0.25), 0, 1, ON], [t(0.47), 1, 1, ON], [t(0.53), 1, 1, ON], [t(0.73), 0, 1, ON], [t(0.82), 0, 0, ON], [1.01, 0, 0, ON]);
  }
  WD.set(key, d);
  return d;
}

// Right hand with the pencil and with a grenade, chest frame.
const GRIP0 = [0, 0, 0];
const STAB = track([0, WPN, GRIP0], [0.16, CHE, [0.17, -0.36, -0.03]], [0.36, CHE, [0.35, -0.24, 0.04]], [0.58, CHE, [0.03, 0.0, -0.57]], [0.66, CHE, [-0.02, -0.02, -0.55]], [0.82, CHE, [0.12, -0.28, -0.22]], [1, WPN, GRIP0]);
const HURL = track([0, WPN, GRIP0], [0.1, CHE, [0.15, -0.36, -0.06]], [0.22, CHE, [0.05, -0.14, -0.27]], [0.31, CHE, [0.06, -0.13, -0.27]], [0.47, CHE, [0.33, 0.12, 0.19]], [0.55, CHE, [0.24, 0.34, -0.05]], [0.62, CHE, [0.09, 0.27, -0.42]], [0.74, CHE, [-0.08, -0.16, -0.4]], [0.84, CHE, [0.04, -0.3, -0.26]], [1, WPN, GRIP0]);
const PULL = track([0, WPN, GRIP0], [0.08, WPN, GRIP0], [0.21, CHE, [0.0, -0.12, -0.3]], [0.25, CHE, [0.0, -0.12, -0.3]], [0.31, CHE, [-0.11, -0.1, -0.28]], [0.45, CHE, [-0.17, 0.02, -0.46]], [0.6, CHE, [-0.24, -0.2, -0.2]], [0.8, CHE, [-0.18, -0.3, -0.24]], [1, WPN, GRIP0]);

// ------------------------------------------------------------------------------------------ weapon meshes
const GEO = new Map();
/** Third-person geometry split into body, moving group A and moving group B, sharing one vertex buffer. */
function weaponGeometry(id, at) {
  const key = keyOf(id, at);
  let e = GEO.get(key);
  if (e) return e;
  const g = thirdPersonGeometry(id, at);
  const ids = g.attributes.aId.array, pos = g.attributes.position.array, src = g.index.array, def = WEAPONS[id];
  // Each part is one run of equal ids; parts are recognised by their extent.
  const runs = [], runOf = new Uint8Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    let r = runs[runs.length - 1];
    if (!r || r.id !== ids[i]) { r = { id: ids[i], b: [9, 9, 9, -9, -9, -9], g: 0, name: '' }; runs.push(r); }
    runOf[i] = runs.length - 1;
    for (let k = 0; k < 3; k++) { const c = pos[i * 3 + k]; if (c < r.b[k]) r.b[k] = c; if (c > r.b[k + 3]) r.b[k + 3] = c; }
  }
  const [ga, gb] = def ? GROUPS[def.reload.style] : [[], []];
  if (def) {
    const m = getWeaponModel(id), rig = buildWeapon(id, at).parts, q = new THREE.Vector3();
    for (const n in rig) {
      const p = rig[n], gr = ga.includes(n) ? 1 : gb.includes(n) ? 2 : 0;
      if (p.userData.hidden || n === 'trigger' || !p.geometry) continue;
      if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
      const b = p.geometry.boundingBox;
      q.set(0, 0, 0); for (let o = p; o && o.parent; o = o.parent) q.add(o.position);
      let best = null, bd = 0.09;
      for (const r of runs) {
        if (r.name) continue;
        const dd = Math.abs(r.b[0] - b.min.x - q.x) + Math.abs(r.b[1] - b.min.y - q.y) + Math.abs(r.b[2] - b.min.z - q.z) + Math.abs(r.b[3] - b.max.x - q.x) + Math.abs(r.b[4] - b.max.y - q.y) + Math.abs(r.b[5] - b.max.z - q.z);
        if (dd < bd) { bd = dd; best = r; }
      }
      if (best) { best.name = n; best.g = gr; }
    }
    // Sights that ride on a moving part.
    const host = id === 'szpak' || id === 'dzieciol' || id === 'zuraw' ? 2 : id === 'dudek' ? 1 : 0;
    if (host) for (const r of runs) if (!r.name && r.b[2] > m.anchors.muzzle.z - 0.03 && r.b[4] > m.dims.boreY) r.g = host;
  }
  const idx = new (src.constructor)(src.length), n = [0, 0, 0];
  let o = 0;
  for (let k = 0; k < 3; k++) for (let i = 0; i < src.length; i += 3) {
    if (runs[runOf[src[i]]].g !== k) continue;
    idx[o++] = src[i]; idx[o++] = src[i + 1]; idx[o++] = src[i + 2]; n[k] += 3;
  }
  const index = new THREE.BufferAttribute(idx, 1);
  const cut = (from, count) => {
    const c = new THREE.BufferGeometry();
    for (const a in g.attributes) c.setAttribute(a, g.attributes[a]);
    c.setIndex(index); c.setDrawRange(from, count);
    c.boundingBox = g.boundingBox; c.boundingSphere = g.boundingSphere;
    return c;
  };
  e = { full: cut(0, src.length), body: cut(0, n[0]), a: n[1] ? cut(n[0], n[1]) : null, b: n[2] ? cut(n[0] + n[1], n[2]) : null, muzzleZ: g.boundingBox.min.z, tris: src.length / 3 };
  GEO.set(key, e);
  return e;
}

// ------------------------------------------------------------------------------------------ body shapes
/** Collects vertices for one instanced shape. `tone` multiplies the colour of the instance, `id` separates outlines. */
class Mold {
  constructor() { this.p = []; this.n = []; this.c = []; this.a = []; this.k = []; this.i = []; }
  get size() { return this.p.length / 3; }
  vert(x, y, z, nx, ny, nz, tone, id, cap = 0, round = 0) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(tone, tone, tone); this.a.push(id); this.k.push(cap, round); return this.size - 1; }
  /** Skin over rings [y, half width, z min, z max] with rising y; `sq` below 1 squares the rings off. */
  loft(rows, seg, tone, id, { sq = 1, ends = true } = {}) {
    const base = this.size, R = rows.length, at = (i, j) => base + i * seg + (j % seg), pw = (v) => Math.sign(v) * Math.abs(v) ** sq;
    for (const [y, w, z0, z1] of rows) for (let j = 0; j < seg; j++) {
      const a = (j / seg) * TAU;
      this.vert(pw(Math.sin(a)) * w, y, (z0 + z1) / 2 + pw(Math.cos(a)) * (z1 - z0) / 2, 0, 0, 0, tone, id);
    }
    const first = this.i.length;
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < seg; j++) this.i.push(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i + 1, j));
    this._smooth(base, first);
    if (ends) for (const top of [0, 1]) {
      const i = top ? R - 1 : 0, y = rows[i][0], c = this.vert(0, y, (rows[i][2] + rows[i][3]) / 2, 0, top ? 1 : -1, 0, tone, id), b = this.size;
      for (let j = 0; j < seg; j++) { const o = at(i, j) * 3; this.vert(this.p[o], this.p[o + 1], this.p[o + 2], 0, top ? 1 : -1, 0, tone, id); }
      for (let j = 0; j < seg; j++) if (top) this.i.push(c, b + j, b + ((j + 1) % seg)); else this.i.push(c, b + ((j + 1) % seg), b + j);
    }
    return this;
  }
  _smooth(base, first) {
    const p = this.p, n = this.n, t = this.i;
    for (let k = first; k < t.length; k += 3) {
      const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const o of [a, b, c]) { n[o] += x; n[o + 1] += y; n[o + 2] += z; }
    }
    for (let o = base * 3; o < n.length; o += 3) { const l = Math.hypot(n[o], n[o + 1], n[o + 2]) || 1; n[o] /= l; n[o + 1] /= l; n[o + 2] /= l; }
  }
  /** Box with its centre at (x,y,z), turned about X by `tilt`. */
  box(x, y, z, sx, sy, sz, tone, id, tilt = 0) {
    const c = Math.cos(tilt), s = Math.sin(tilt);
    for (let f = 0; f < 6; f++) {
      const ax = f >> 1, sg = f & 1 ? -1 : 1, u = (ax + 1) % 3, w = (ax + 2) % 3, b = this.size, N = [0, 0, 0];
      N[ax] = sg;
      for (const [p, q] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const P = [0, 0, 0]; P[ax] = sg; P[u] = p * sg; P[w] = q;
        const px = P[0] * sx / 2, py = P[1] * sy / 2, pz = P[2] * sz / 2;
        this.vert(x + px, y + py * c - pz * s, z + py * s + pz * c, N[0], N[1] * c - N[2] * s, N[1] * s + N[2] * c, tone, id);
      }
      this.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    return this;
  }
  done() {
    const g = new THREE.BufferGeometry(), F = THREE.Float32BufferAttribute;
    g.setAttribute('position', new F(this.p, 3)); g.setAttribute('normal', new F(this.n, 3)); g.setAttribute('color', new F(this.c, 3)); g.setAttribute('aId', new F(this.a, 1)); g.setAttribute('aCap', new F(this.k, 2));
    g.setIndex(this.i);
    return g;
  }
}

/** Limb that gets thinner toward its far end, with the swell of a muscle under the cloth; round caps like limbGeometry. */
function taperGeometry() {
  const m = new Mold(), seg = 9, rows = [], end = 0.7;
  for (const lat of [-90, -58, -28, 0]) rows.push([-0.5, lat * DEG, 1]);
  rows.push([-0.28, 0, 1.07], [0.06, 0, 0.93]);
  for (const lat of [0, 30, 60, 90]) rows.push([0.5, lat * DEG, end]);
  for (const [y, lat, r] of rows) for (let j = 0; j < seg; j++) {
    const a = (j / seg) * TAU, x = Math.sin(a) * Math.cos(lat), z = Math.cos(a) * Math.cos(lat), s = Math.sin(lat);
    m.vert(x * r, y, z * r, x, s, z, 1, 0, s * r, 1);
  }
  for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < seg; j++) {
    const a = i * seg + j, b = i * seg + ((j + 1) % seg);
    if (i !== 0) m.i.push(a, b, b + seg);
    if (i !== rows.length - 2) m.i.push(a, b + seg, a + seg);
  }
  return m.done();
}

/** Every garment and body part that is not a plain limb, in metres, front toward -Z. */
function bodyShapes() {
  // Upper half of a jacket; origin at the neck base, Y along the spine.
  const chest = new Mold()
    .loft([[-0.235, 0.1, -0.064, 0.062], [-0.17, 0.11, -0.071, 0.066], [-0.115, 0.126, -0.074, 0.069], [-0.066, 0.134, -0.065, 0.064], [-0.03, 0.108, -0.05, 0.055], [-0.004, 0.066, -0.04, 0.048], [0.012, 0.052, -0.037, 0.045]], 14, 1, 0)
    .loft([[0.002, 0.057, -0.045, 0.05], [0.04, 0.052, -0.045, 0.049]], 12, 0.82, 1)
    .box(0, -0.13, -0.071, 0.011, 0.19, 0.008, 0.6, 1);
  // Lower half; origin at the pelvis, 0.35 long up to the lower ribs, with a gathered hem.
  const belly = new Mold()
    .loft([[-0.06, 0.107, -0.075, 0.078], [0.0, 0.103, -0.071, 0.073], [0.08, 0.094, -0.064, 0.064], [0.18, 0.094, -0.062, 0.061], [0.28, 0.1, -0.065, 0.063], [0.36, 0.099, -0.063, 0.061]], 14, 1, 0)
    .loft([[-0.092, 0.101, -0.071, 0.074], [-0.078, 0.11, -0.078, 0.081], [-0.052, 0.11, -0.078, 0.081], [-0.042, 0.106, -0.074, 0.077]], 14, 0.78, 1)
    .box(0, 0.15, -0.0655, 0.011, 0.36, 0.008, 0.6, 1);
  // Cap with a turned-up edge; origin at the middle of the head. Knitted hats have a sculpted shape, this one stands in for it.
  const cap = () => new Mold()
    .loft([[0.036, 0.107, -0.115, 0.113], [0.07, 0.104, -0.11, 0.112], [0.1, 0.09, -0.092, 0.1], [0.125, 0.064, -0.06, 0.076], [0.14, 0.03, -0.022, 0.044], [0.143, 0.01, 0, 0.022]], 14, 1, 0)
    .loft([[0.022, 0.108, -0.116, 0.113], [0.03, 0.112, -0.12, 0.118], [0.056, 0.111, -0.119, 0.117], [0.062, 0.106, -0.114, 0.113]], 14, 0.8, 1);
  // Hood pulled up: a bag around the back of the head with a thick edge in front of the ears; the face looks out.
  const hood = new Mold(), rows = [[-0.15, 0.092, -0.02, 0.1], [-0.11, 0.104, -0.045, 0.112], [-0.05, 0.119, -0.052, 0.13], [0.01, 0.124, -0.066, 0.137], [0.06, 0.119, -0.092, 0.134], [0.1, 0.1, -0.098, 0.12], [0.128, 0.066, -0.074, 0.094], [0.145, 0.026, -0.024, 0.055]];
  hood.loft(rows, 16, 1, 0);
  // Closed hand around a bar along X: Y from the wrist to the knuckles, Z the back of the hand, origin at the palm.
  const hand = new Mold().loft([[-0.046, 0.024, -0.002, 0.026], [-0.02, 0.034, -0.004, 0.028], [0.02, 0.041, -0.004, 0.027], [0.042, 0.04, -0.004, 0.024]], 8, 1, 0, { sq: 0.7 });
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.0205, l = i === 0 || i === 3 ? 0.9 : 1, t = i & 1 ? 0.92 : 1.06, k = i & 1;
    hand.box(x, 0.052 * l, -0.004, 0.0185, 0.022, 0.044, t, k + 1).box(x, 0.034 * l, -0.03, 0.0185, 0.044, 0.02, t, k + 1);
  }
  // Boot: Y forward from under the ankle, Z up, origin on the line heel - toe.
  const shoe = new Mold()
    .loft([[-0.078, 0.024, -0.02, 0.022], [-0.062, 0.034, -0.02, 0.05], [-0.024, 0.0365, -0.02, 0.066], [0.018, 0.036, -0.02, 0.056], [0.05, 0.038, -0.02, 0.034], [0.1, 0.043, -0.02, 0.02], [0.148, 0.039, -0.02, 0.008], [0.176, 0.022, -0.02, -0.004]], 10, 1, 0, { sq: 0.75 })
    .loft([[-0.084, 0.026, -0.031, -0.014], [-0.066, 0.038, -0.031, -0.014], [0.03, 0.038, -0.031, -0.014], [0.1, 0.0465, -0.031, -0.014], [0.152, 0.042, -0.031, -0.014], [0.183, 0.022, -0.029, -0.014]], 10, 1.75, 1, { sq: 0.6 });
  const box = new Mold().box(0, 0, 0, 1, 1, 1, 1, 0);
  return { chest: chest.done(), vest: chest.done(), belly: belly.done(), cap: cap().done(), hat: cap().done(), hood: hood.done(), hand: hand.done(), shoe: shoe.done(), box: box.done() };
}

// ------------------------------------------------------------------------------------------ outfits
// Worn, washed-out clothes: [jacket, trousers, cap, shoes]. The player's colour is only on the scarf and the armbands.
const CLOTH = [
  [[0.36, 0.38, 0.31], [0.25, 0.25, 0.28], [0.24, 0.24, 0.25], [0.24, 0.23, 0.22]],
  [[0.42, 0.42, 0.44], [0.28, 0.31, 0.37], [0.3, 0.31, 0.33], [0.3, 0.29, 0.28]],
  [[0.41, 0.36, 0.31], [0.31, 0.31, 0.27], [0.27, 0.25, 0.23], [0.23, 0.21, 0.2]],
  [[0.29, 0.32, 0.38], [0.36, 0.34, 0.3], [0.33, 0.31, 0.28], [0.22, 0.22, 0.24]],
  [[0.47, 0.44, 0.38], [0.26, 0.27, 0.27], [0.35, 0.33, 0.28], [0.26, 0.24, 0.22]],
];
const VEST = [0.235, 0.24, 0.22];
// Things sewn or strapped on: frame (0 chest, 1 lower jacket, 2 head), centre, size, tone against the jacket or the vest.
const JACKET = [[0, -0.062, -0.125, -0.071, 0.052, 0.058, 0.012, 0.86], [0, 0.062, -0.125, -0.071, 0.052, 0.058, 0.012, 0.86], [1, -0.064, 0.045, -0.063, 0.056, 0.062, 0.014, 0.86], [1, 0.064, 0.045, -0.063, 0.056, 0.062, 0.014, 0.86]];
const HOODIE = [[1, 0, 0.075, -0.063, 0.135, 0.085, 0.014, 0.88], [0, -0.024, -0.075, -0.07, 0.005, 0.075, 0.007, 1.6], [0, 0.024, -0.082, -0.071, 0.005, 0.088, 0.007, 1.6]];
const VESTED = [[1, -0.068, 0.17, -0.078, 0.056, 0.095, 0.036, 1.12], [1, 0, 0.17, -0.083, 0.056, 0.095, 0.036, 1.12], [1, 0.068, 0.17, -0.078, 0.056, 0.095, 0.036, 1.12], [0, -0.078, -0.075, -0.068, 0.034, 0.07, 0.028, 0.8]];
const STRAP = VESTED[3];                                       // the sculpted vest has its own pockets instead
const VISOR = [2, 0, 0.04, -0.142, 0.13, 0.012, 0.07, 0.85];
const HAT_CAP = 0, HAT_HOOD = 1, HAT_PEAK = 2;
/** What somebody wears follows from the name alone, so everybody in a match sees the same person. */
function outfitFor(name, color) {
  let h = 2166136261;
  for (const c of name + color) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  const kind = h % 3, cloth = CLOTH[(h >>> 4) % CLOTH.length], hat = kind === 1 ? ((h >>> 9) % 3 ? HAT_HOOD : HAT_CAP) : (h >>> 9) & 1 ? HAT_CAP : HAT_PEAK;
  const kit = [...(kind === 0 ? JACKET : kind === 1 ? HOODIE : VESTED)];
  if (hat === HAT_PEAK) kit.push(VISOR);
  return { kind, cloth, hat, vest: kind === 2, slack: kind === 1 && hat !== HAT_HOOD, kit, trait: ((h >>> 16) & 1023) / 1023, ready: (h >>> 12) % 3 === 0 ? 1 : 0 };
}

// ------------------------------------------------------------------------------------------ drawing slots
// Plain round limbs, tapered limbs, and how many of every other shape one figure has.
const L_BACK = 0, L_NECK = 2, L_CLAV = 3, L_HIP = 5, L_KNEE = 7, L_ELBOW = 9, L_THUMB = 11, L_SCARF = 13, L_BAND = 14, L_EYE = 16, L_LAMP = 18, L_PROP = 19, LIMBS = 20;
const T_UPPER = 0, T_FORE = 2, T_THIGH = 4, T_SHIN = 6, TAPERS = 8, K_CLOTH = 5, KITS = 9, IDS = 14;
const GRAPHITE = [0.17, 0.17, 0.195];

/** Capsule instance from a to b. */
function bone(m, o, ax, ay, az, bx, by, bz, r, rx, ry, rz) {
  let dx = bx - ax, dy = by - ay, dz = bz - az;
  let l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l < 1e-4) { dx = 0; dy = 1; dz = 0; l = 1e-4; } else { dx /= l; dy /= l; dz /= l; }
  // X axis: the reference made perpendicular (steady hatching), or any perpendicular when they line up.
  let k = rx * dx + ry * dy + rz * dz, x = rx - dx * k, y = ry - dy * k, z = rz - dz * k, q = x * x + y * y + z * z;
  if (q < 0.02) { x = dy; y = -dx; z = 0; q = x * x + y * y; if (q < 1e-6) { x = 1; y = 0; q = 1; } }
  q = r / Math.sqrt(q); x *= q; y *= q; z *= q;
  m[o] = x; m[o + 1] = y; m[o + 2] = z; m[o + 3] = 0;
  m[o + 4] = dx * l; m[o + 5] = dy * l; m[o + 6] = dz * l; m[o + 7] = 0;
  m[o + 8] = y * dz - z * dy; m[o + 9] = z * dx - x * dz; m[o + 10] = x * dy - y * dx; m[o + 11] = 0;
  m[o + 12] = (ax + bx) * 0.5; m[o + 13] = (ay + by) * 0.5; m[o + 14] = (az + bz) * 0.5; m[o + 15] = 1;
}

/** Flat strip of cloth from a to b, its width along the reference (rx,ry,rz). */
function ribbon(m, o, ax, ay, az, bx, by, bz, w, t, rx, ry, rz) {
  let dx = bx - ax, dy = by - ay, dz = bz - az;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6; dx /= l; dy /= l; dz /= l;
  let k = rx * dx + ry * dy + rz * dz, x = rx - dx * k, y = ry - dy * k, z = rz - dz * k;
  k = Math.sqrt(x * x + y * y + z * z); if (k < 0.05) { x = dy; y = -dx; z = 0; k = Math.sqrt(x * x + y * y) + 1e-6; }
  x /= k; y /= k; z /= k;
  const s = l * 1.08;
  m[o] = x * w; m[o + 1] = y * w; m[o + 2] = z * w; m[o + 3] = 0; m[o + 4] = dx * s; m[o + 5] = dy * s; m[o + 6] = dz * s; m[o + 7] = 0;
  m[o + 8] = (y * dz - z * dy) * t; m[o + 9] = (z * dx - x * dz) * t; m[o + 10] = (x * dy - y * dx) * t; m[o + 11] = 0;
  m[o + 12] = (ax + bx) * 0.5; m[o + 13] = (ay + by) * 0.5; m[o + 14] = (az + bz) * 0.5; m[o + 15] = 1;
}

/** Instance from a frame (columns X, Y, Z), a scale for each axis and an origin. */
function place(m, o, f, k, sx, sy, sz, x, y, z) {
  m[o] = f[k] * sx; m[o + 1] = f[k + 1] * sx; m[o + 2] = f[k + 2] * sx; m[o + 3] = 0;
  m[o + 4] = f[k + 3] * sy; m[o + 5] = f[k + 4] * sy; m[o + 6] = f[k + 5] * sy; m[o + 7] = 0;
  m[o + 8] = f[k + 6] * sz; m[o + 9] = f[k + 7] * sz; m[o + 10] = f[k + 8] * sz; m[o + 11] = 0;
  m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
}

// Shared scratch.
const T = new Float64Array(3), U = new Float64Array(3), IK = new Float64Array(6), F1 = new Float64Array(9), F2 = new Float64Array(9);
const VEL = new Float64Array(JOINTS * 3);
const PM = { a: 0, b: 0, m: ON };

const PLANTED = 0, SWING = 1, AIR = 2;
class Foot {
  constructor(side) {
    this.i = side; this.side = side ? 1 : -1;
    this.mode = PLANTED; this.s = 0; this.quick = 0;
    this.bx = this.by = this.bz = 0; this.yaw = 0; this.pitch = 0;           // planted contact
    this.ax = this.ay = this.az = 0;                                         // ankle
    this.fx = this.fy = this.fz = 0; this.fyaw = 0; this.fpitch = 0; this.floor = 0;   // where the swing began
    this.tx = this.ty = this.tz = 0; this.tyaw = 0; this.tpitch = 0;         // where it goes
    this.track = false; this.rx = this.ry = this.rz = this.ux = this.uy = this.uz = this.ox = this.oy = this.oz = 0;     // see the end of _swing
    this.from = 0; this.stand = 1; this.bulge = 0; this.lead = false; this.shift = 0; this.want = 0; this.th = 0;
  }
}

// =========================================================================================== one figure
export class Stickman {
  constructor(sys, slot, opts) {
    this.sys = sys; this.slot = slot; this.name = opts.name || ''; this.alive = true;
    this.state = {
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, crouch: 0, lean: 0, grounded: true, ads: 0, sprint: 0, weapon: 'sokol', sight: 'iron',
      suppressor: false, mods: null, action: 'none', actionT: 0, throwable: 'frag', light: false, visible: true, brace: -1,
    };
    this.outfit = opts.outfit; this.B = new Float64Array(9); this.hf = new Float64Array(18); this.hg = new Float64Array(6); this.hn = new Float64Array(2); this.waist = 0.35; this.pace = 0;      // lower jacket; hands: X, Y knuckles, Z back; index side
    this.P = new Float64Array(JOINTS * 3);
    this.Q = new Float64Array(JOINTS * 3); this.qdt = 1 / 60;
    this.sx = new Float64Array(NS); this.sv = new Float64Array(NS);
    this.feet = [new Foot(0), new Foot(1)];
    this.C = new Float64Array(9); this.V = new Float64Array(9); this.H = new Float64Array(9); this.W = new Float64Array(9); this.O = new Float64Array(3);
    this.HR = new Float64Array(9);                                           // head orientation relative to the body when dead
    this.wp = new Float64Array(6); this.wo = new Float64Array(6); this.wl = new Float64Array(6);      // weapon pose, settling offset, last pose
    this.hl = new Float64Array(3); this.hr = new Float64Array(3);            // settling offsets of the hands, chest frame
    this.joint = new Float64Array(36);                                       // knees and elbows, see _calm
    this.scarf = new Float64Array(12); this.scarfV = new Float64Array(12);
    this.ragdoll = new Ragdoll(); this.drop = new DropBody();
    this.wd = null; this.geo = null; this.def = null; this.lastAct = 'none'; this.lastActT = 0; this.actRate = 0;
    this.side = 1; this.lastHit = -1; this.lastHitT = 0; this.seed = slot * 7.31 + 1.7;
    this.ink = 1; this.far01 = 0; this.plain = false; this.near = false; this.settled = false; this.fresh = true; this.stale = true; this.drawn = false; this.skip = 0; this.pend = 0; this.steps = 0; this.handErrL = 0; this.handErrR = 0;
    const g = opts.group, mat = sys.weaponMaterial;
    this.mesh = new THREE.Mesh(undefined, mat); this.meshA = new THREE.Mesh(undefined, mat); this.meshB = new THREE.Mesh(undefined, mat); this.prop = new THREE.Mesh(undefined, mat);
    for (const m of [this.mesh, this.meshA, this.meshB, this.prop]) { m.matrixAutoUpdate = false; m.visible = false; m.frustumCulled = false; m.layers.enable(2); g.add(m); }
    this._reset();
  }

  // ------------------------------------------------------------------ public actions
  /**
   * One shot. The blow goes into the butt, the shoulder gives, the chest rocks back and turns, the hips and knees take
   * the rest and the head follows last. A body that is badly braced lets everything travel further.
   */
  fire() {
    if (!this.wd || !this.alive) return;
    const r = this.def.recoil, v = this.sv, y = this.state.yaw, L = (1.5 - 0.8 * this.braceW) * (this.state.suppressor ? 0.9 : 1), k = r.back * L;
    v[RB] = Math.min(v[RB] + k * 140, 5.6); v[RP] = Math.min(v[RP] + r.pitch * DEG * 74 * L, 9);
    this.side = -this.side;
    v[RY] -= r.yaw * DEG * 46 * L * (this.wd.pull * 0.55 + this.side * 0.4 + noise1(this.time * 9, 2) * 0.5);
    v[SHB] = Math.min(v[SHB] + k * 72, 2.6);
    v[CHP] += k * 84; v[CHY] -= k * (this.wd.long ? 62 : 14); v[CHR] -= k * 16; v[HDP] += k * 46; v[HDR] -= k * (this.wd.long ? 16 : 0);
    v[STX] += Math.sin(y) * k * 11; v[STZ] += Math.cos(y) * k * 11; v[LAND] += k * 3.4;
    this.heat = Math.min(1, this.heat + 0.13 + r.pitch * 0.03);
    this.alert = 1.1; this.shotT = 0;
  }

  land(speed) { this.pend = Math.max(this.pend, speed || 0); }

  /** A hit that does not kill. (dx,dy,dz) is the flight direction of the bullet. */
  hit(dx, dy, dz, part, force = 1) {
    if (!this.alive) return;
    const v = this.sv, f = clamp(force, 0.3, 2.5), y = this.state.yaw;
    const back = dx * Math.sin(y) + dz * Math.cos(y), right = dx * Math.cos(y) - dz * Math.sin(y);     // push in body terms
    const recent = this.time - this.lastHitT < 0.35 ? this.lastHit : -1;
    const k = 2.4 + 1.9 * f;
    this.side = -this.side;
    v[STX] += dx * 1.15 * f; v[STZ] += dz * 1.15 * f;
    if (part === 'head') {
      v[HDP] += back * k * 1.9 + dy * k; v[HDR] -= right * k * 1.8; v[CHP] += back * k * 0.7; v[CHR] -= right * k * 0.5;
    } else if (part === 'arm') {
      const left = recent === ELL || recent === HAL || recent === SHL || (recent < 0 && this.side < 0);
      v[left ? ARL : ARR] += k * 1.5; v[CHY] += (left ? -back : back) * -k * 0.9; v[CHP] += back * k * 0.35; v[HDP] += back * k * 0.3; v[RP] -= k * 0.5;
    } else if (part === 'leg') {
      const left = recent === KNL || recent === ANL || recent === HIL || (recent < 0 && this.side < 0);
      v[left ? BKL : BKR] += 1.1 + 0.9 * f; v[CHP] -= k * 0.45; v[CHR] += (left ? 1 : -1) * k * 0.45; v[HDP] -= k * 0.4;
    } else {
      // Struck off the centre line the chest also turns.
      v[CHP] += back * k; v[CHR] -= right * k * 0.9; v[CHY] += this.side * k * 0.55; v[HDP] -= back * k * 0.9; v[HDR] += right * k * 0.7; v[BKL] += 0.25 * f; v[BKR] += 0.25 * f; v[RP] -= k * 0.25;
    }
  }

  /** Death: the ragdoll takes over in exactly this pose and at this speed. */
  die(dx, dy, dz, force = 1, part = 'torso') {
    if (!this.alive) return;
    if (this.stale) { this.fresh = true; this._animate(1 / 60, this.sys.springs(1 / 60), false); this._animate(1 / 60, this.sys.springs(1 / 60), false); }
    this.alive = false;
    const s = this.state, P = this.P, Q = this.Q, k = 1 / Math.max(this.qdt, 1e-4);
    const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    for (let i = 0; i < JOINTS * 3; i++) VEL[i] = clamp((P[i] - Q[i]) * k, -8, 8);
    let at = SP2;
    if (this.time - this.lastHitT < 0.35 && this.lastHit >= 0) at = this.lastHit;
    if (part === 'head') at = HED; else if (part === 'torso') { if (at !== PEL && at !== NEK && at !== SP1) at = SP2; }
    else if (part === 'arm') { if (at < SHL || at > HAR) at = this.side > 0 ? ELR : ELL; } else if (part === 'leg' && (at < HIL || at > TOR)) at = this.side > 0 ? KNR : KNL;
    // How the body gives up: the legs go first, the trunk goes first, or it topples stiffly; a head shot lets go at once.
    const r = this.ragdoll, u = rng.next(), blast = force > 4.4 ? 1 : 0;
    if (part === 'head') { r.legs = 0.05 + 0.3 * u * u; r.trunk = 0.06; } else if (part === 'leg') { r.legs = 0.05; r.trunk = 0.5; } else if (u < 0.45) { r.legs = 0.08; r.trunk = 0.45; } else if (u < 0.75) { r.legs = 0.5; r.trunk = 0.3; } else { r.legs = 0.3; r.trunk = 0.15; }
    r.posture(roll);
    const twist = part === 'head' ? 1 : at === SP2 || at === PEL || at === SP1 ? 2.2 : 3.6, side = at === SHL || at === ELL || at === HAL ? -1 : at === SHR || at === ELR || at === HAR ? 1 : rng.sign();
    r.start(P, VEL, dx, dy + 0.08 + 0.25 * blast, dz, clamp(1.3 + 0.75 * force, 1.5, 5.2), at, side * twist * (0.3 + 0.7 * rng.next()));
    // Orientation of the head relative to a frame that the particles can rebuild.
    this._headBase(F1);
    const A = F1, B = this.H, R = this.HR;
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) R[c * 3 + r] = A[r * 3] * B[c * 3] + A[r * 3 + 1] * B[c * 3 + 1] + A[r * 3 + 2] * B[c * 3 + 2];
    const d = this.wd;
    if (d) {
      const hx = VEL[HAR * 3], hy = VEL[HAR * 3 + 1], hz = VEL[HAR * 3 + 2], n = noise1(this.time * 3.1, 7) * 2.5;
      this.drop.start(this.W, this.O, this.geo.muzzleZ + 0.02, d.rear - 0.02, d.muzzle[1], d.lowY, d.grip[2] - 0.03,
        clamp(hx * 0.8 + dx * 0.5, -5, 5), clamp(hy * 0.6 + 0.5, -4, 4), clamp(hz * 0.8 + dz * 0.5, -5, 5), dz * 1.5 + n, n * 0.8, -dx * 1.5 + n * 0.5);
    }
    s.action = 'none'; s.actionT = 0;
  }

  respawn() {
    this.alive = true; this.fresh = true; this.stale = true; this.pend = 0;
    this.ragdoll.active = false; this.drop.active = false;
    this._reset();
  }

  /** Tip of the drawn barrel and the direction of the bore. */
  muzzle(outPos, outDir) {
    const s = this.state, W = this.W, O = this.O, d = this.wd;
    if (this.stale || !d) {
      const c = Math.cos(s.pitch);
      outDir.x = -Math.sin(s.yaw) * c; outDir.y = Math.sin(s.pitch); outDir.z = -Math.cos(s.yaw) * c;
      outPos.x = s.x + outDir.x * 0.6; outPos.y = s.y + lerp(1.4, 0.9, s.crouch) + outDir.y * 0.6; outPos.z = s.z + outDir.z * 0.6;
      return;
    }
    const y = d.muzzle[1], z = this.geo.muzzleZ;
    outPos.x = O[0] + W[3] * y + W[6] * z; outPos.y = O[1] + W[4] * y + W[7] * z; outPos.z = O[2] + W[5] * y + W[8] * z;
    outDir.x = -W[6]; outDir.y = -W[7]; outDir.z = -W[8];
  }

  head(out) {
    const s = this.state, P = this.P;
    if (this.stale) { out.x = s.x; out.y = s.y + lerp(1.6, 1.02, s.crouch); out.z = s.z; } else { out.x = P[HED * 3]; out.y = P[HED * 3 + 1]; out.z = P[HED * 3 + 2]; }
    return out;
  }

  /** Nearest hit of a unit ray on the drawn pose. */
  raycast(ox, oy, oz, dx, dy, dz, maxDist, out) {
    if (!this.alive || this.stale || !this.state.visible) return false;
    const P = this.P;
    // Bounding sphere first.
    const mx = P[SP1 * 3] - ox, my = P[SP1 * 3 + 1] - oy, mz = P[SP1 * 3 + 2] - oz, al = mx * dx + my * dy + mz * dz;
    if (al < -1.2 || al > maxDist + 1.2 || mx * mx + my * my + mz * mz - al * al > 1.5) return false;
    let best = maxDist, part = -1, joint = -1;
    for (let i = 0; i < RAY.length; i += 5) {
      const a = RAY[i] * 3, b = RAY[i + 1] * 3;
      const t = rayCapsule(ox, oy, oz, dx, dy, dz, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], RAY[i + 2] * 0.001);
      if (t < 0) continue;
      // The head wins over a hand or a weapon arm raised right in front of it.
      const seen = RAY[i + 3] === 0 ? t - 0.22 : t;
      if (seen < best && t <= maxDist) { best = seen; part = RAY[i + 3]; joint = RAY[i + 4]; out.t = t; }
    }
    if (part < 0) return false;
    out.part = PARTS[part];
    this.lastHit = joint; this.lastHitT = this.time;
    return true;
  }

  // ------------------------------------------------------------------ internals
  _reset() {
    const s = this.state;
    this.sx.fill(0); this.sv.fill(0); this.wo.fill(0); this.hl.fill(0); this.hr.fill(0);
    this.sx[CRO] = s.crouch; this.sx[PEEK] = s.lean;
    this.time = this.seed; this.lx = s.x; this.ly = s.y; this.lz = s.z; this.lyaw = s.yaw; this.lpitch = s.pitch; this.yawRate = 0;
    this.vx = s.vx; this.vz = s.vz; this.ax = this.az = 0; this.yOff = 0; this.slope = 0; this.climb = 0; this.edge = false; this.ex = this.ey = this.ez = 0; this.es = 0; this.ec = 1;
    this.pYaw = s.yaw; this.restYaw = s.yaw; this.turnT = 0; this.idleT = 1; this.back = false; this.running = false; this.runW = 0; this.moveW = 0; this.boost = 0;
    this.moving = false; this.phase = 0; this.air = false; this.airT = 0; this.drop0 = 0; this.dropV = 0; this.calmed = false; this.alert = 0; this.hotW = 0; this.shotT = 9;
    this.braceW = 0.5; this.heat = 0; this.looseY = this.looseP = 0; this.exert = 0; this.br = this.seed; this.bob0 = 0; this.snk = 0; this.busyW = 0; this.unev = 0;
    this.adsW = s.ads; this.lowW = 0; this.carryW = s.sprint; this.wall = 0; this.wallT = 0; this.wallProbe = this.slot; this.tubeDur = 0; this.bal = 0;
    const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], u = i ? -0.15 : 0.14, r = i ? 0.135 : -0.125;
      f.mode = PLANTED; f.quick = 0; f.pitch = 0; f.yaw = s.yaw + (i ? -0.5 : 0.1);
      f.bx = s.x + cy * r - sy * u; f.bz = s.z - sy * r - cy * u; f.by = this._floor(f.bx, f.bz, s.y);
      this._ankle(f, f.pitch);
    }
  }

  _floor(x, z, y) {
    const w = this.sys.world;
    if (!w || this.far) return y;
    const h = w.floorBelow(x, y + 0.3, z, 0.95);
    return h > y - 0.62 && h < y + 0.4 ? h : y;
  }

  /**
   * Height of the ground as the hips feel it: the floor averaged over two stair treads along the way of travel, so
   * a flight of stairs is a ramp and not a row of jolts. Writes T[0] height, T[1] slope along (ux, uz).
   */
  _ramp(ux, uz) {
    const s = this.state, m = this._floor(s.x, s.z, s.y);
    if (this.far || !this.sys.world) { T[0] = m; T[1] = 0; return; }
    const a1 = this._next(s.x + ux * 0.145, s.z + uz * 0.145, m), a2 = this._next(s.x + ux * 0.29, s.z + uz * 0.29, a1);
    const b1 = this._next(s.x - ux * 0.145, s.z - uz * 0.145, m), b2 = this._next(s.x - ux * 0.29, s.z - uz * 0.29, b1);
    T[0] = (m + a1 + b1 + (a2 + b2) * 0.5) * 0.25; T[1] = (a1 + a2 - b1 - b2) / 0.87;
  }
  /** The ledge in front of a climbing body: where the left hand rests and where the foot goes. */
  _findEdge(sa, ca) {
    const s = this.state, w = this.sys.world;
    this.edge = false;
    if (this.far || !w) return;
    for (let d = 0.28; d < 1.0; d += 0.06) {
      const h = w.floorBelow(s.x - sa * d, s.y + 1.45, s.z - ca * d, 1.2);
      if (h < s.y + 0.35) continue;
      this.edge = true; this.ex = s.x - sa * (d + 0.03); this.ey = h; this.ez = s.z - ca * (d + 0.03); this.es = sa; this.ec = ca;
      return;
    }
  }

  /** Floor one sample further on; ledges and crates do not count as stairs. */
  _next(x, z, h) { const n = this._floor(x, z, h); return Math.abs(n - h) < 0.26 ? n : h; }

  /** Ankle of a foot standing on its contact with a given pitch (heel up positive, about the ball; toe up about the heel). */
  _ankle(f, th) {
    const c = Math.cos(th), s = Math.sin(th), pu = th >= 0 ? TOE_U : HEEL_U, u = -pu;
    const fu = pu + u * c + ANK_W * s, w = SOLE - u * s + ANK_W * c;
    f.ax = f.bx - Math.sin(f.yaw) * fu; f.az = f.bz - Math.cos(f.yaw) * fu; f.ay = f.by + w;
  }

  /** Pitch of a planted foot once the leg has had its pull on it; `th` when the hip is within reach. */
  _pull(f, hx, hy, hz, th) {
    const fx = -Math.sin(f.yaw), fz = -Math.cos(f.yaw), dx = hx - f.bx, dz = hz - f.bz, dy = hy - f.by - SOLE;
    const u = dx * fx + dz * fz, side = dz * fx - dx * fz, L2 = LMAX * LMAX - side * side;
    this._ankle(f, th);
    const ex = hx - f.ax, ey = hy - f.ay, ez = hz - f.az;
    if (ex * ex + ey * ey + ez * ez <= LMAX * LMAX || L2 <= 0) return th;
    if (u > 0) {
      // The body has moved on: the leg peels the heel off the floor, about the ball of the foot.
      const pu = u - TOE_U, D2 = pu * pu + dy * dy, D = Math.sqrt(D2), cb = (TOE_R * TOE_R + D2 - L2) / (2 * TOE_R * D);
      const beta = cb >= 1 ? 0 : cb <= -1 ? PI : Math.acos(cb);
      return Math.max(Math.max(th, 0), Math.min(TOE_A - (Math.atan2(dy, pu) + beta), 1.12 * clamp01(u / 0.06)));
    }
    const pu = u - HEEL_U, D2 = pu * pu + dy * dy, D = Math.sqrt(D2), cb = (HEEL_R * HEEL_R + D2 - L2) / (2 * HEEL_R * D);
    const beta = cb >= 1 ? 0 : cb <= -1 ? PI : Math.acos(cb);
    return Math.min(Math.min(th, 0), Math.max(-(Math.atan2(dy, pu) - beta - HEEL_A), -0.6 * clamp01(-u / 0.16)));
  }

  _lift(f, quick) {
    f.mode = SWING; f.s = 0; f.quick = quick; f.track = false;
    f.fx = f.ax; f.fy = f.ay; f.fz = f.az; f.fyaw = f.yaw; f.fpitch = f.pitch; f.floor = f.by;
    f.tx = f.bx; f.ty = f.by; f.tz = f.bz; f.tyaw = f.yaw; f.bulge = 0; f.shift = 0; f.want = 0; f.th = f.by;
  }

  /** A swinging foot changes its mind: the rest of the way starts here. */
  _rebase(f, quick) { const h = Math.min(f.by, f.ty); f.by = h; this._lift(f, quick); }

  /** Sets the landing place of a swinging foot, on whatever floor is there. */
  _aimFoot(f, x, z, yaw, pitch, dt) {
    const s = this.state, y = s.y, sx = -Math.sin(yaw), sz = -Math.cos(yaw);
    // Which step to use is decided in the first half of the swing and then kept.
    let h = f.th, shift = f.want;
    if (f.s < 0.5 && (this.far || !this.sys.world)) { h = y; shift = 0; } else if (f.s < 0.5) {
      // On a flight of stairs the landing place is a good deal higher or lower than the body is now: feel the way there.
      const wx = x - s.x, wz = z - s.z, n = Math.min(8, Math.ceil(Math.sqrt(wx * wx + wz * wz) / 0.2));
      h = y; shift = 0;
      for (let i = 1; i <= n; i++) h = this._floor(s.x + (wx * i) / n, s.z + (wz * i) / n, h);
      const toe = this._floor(x + sx * 0.14, z + sz * 0.14, h);
      if (toe > h + 0.045) {
        // A riser in front of the toes: put the whole foot on the step, or stop short of it.
        const up = this._floor(x + sx * 0.1, z + sz * 0.1, h);
        if (up > h + 0.045) { shift = 0.13; h = toe; } else shift = -0.09;
      } else {
        const heel = this._floor(x - sx * 0.05, z - sz * 0.05, h);
        if (heel > h + 0.045) shift = 0.07;                              // going down: clear the edge with the heel
      }
    }
    f.th = h; f.want = shift;
    f.shift = f.s < 0.04 ? shift : damp(f.shift, shift, 20, dt);
    x += sx * f.shift; z += sz * f.shift;
    // Swinging past the standing leg: go around it, never through it.
    const o = this.feet[1 - f.i];
    if (o.mode === PLANTED) {
      const ax = x - f.fx, az = z - f.fz, l2 = ax * ax + az * az;
      if (l2 > 0.02) {
        const t = clamp01(((o.bx - f.fx) * ax + (o.bz - f.fz) * az) / l2), l = Math.sqrt(l2);
        const side = ((f.fx + ax * t - o.bx) * -az + (f.fz + az * t - o.bz) * ax) / l;
        if (t > 0.08 && t < 0.92 && Math.abs(side) < 0.15) {
          const sg = Math.abs(side) > 0.012 ? Math.sign(side) : 1;
          f.bulge = damp(f.bulge, sg * (0.15 - Math.abs(side)), 20, dt);
        } else f.bulge = damp(f.bulge, 0, 20, dt);
      }
    }
    f.tx = x; f.tz = z; f.ty = f.s < 0.04 ? h : damp(f.ty, h, 20, dt); f.tyaw = yaw; f.tpitch = pitch;
  }

  // =================================================================================== the solver
  _animate(dt, table, far) {
    const s = this.state, P = this.P, X = this.sx, V = this.sv, K = table.k, feet = this.feet;
    this.Q.set(P); this.qdt = dt; this.far = far;
    if (!(Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z) + Math.abs(s.yaw) + Math.abs(s.pitch) < 1e6)) return;
    let mx = s.x - this.lx, mz = s.z - this.lz;
    const my = s.y - this.ly;
    const first = this.fresh || mx * mx + mz * mz > 1.44 + dt * dt * 144 || Math.abs(my) > 2.5;
    if (first) { this._reset(); this.fresh = false; mx = mz = 0; }
    this.time += dt;

    // ---- motion of the body, from where it really went
    const pvx = this.vx, pvz = this.vz;
    if (!first) {
      const k = 1 - Math.exp(-30 * dt);
      this.vx += (mx / dt - this.vx) * k; this.vz += (mz / dt - this.vz) * k;
      const j = 1 - Math.exp(-14 * dt);
      this.ax += ((this.vx - pvx) / dt - this.ax) * j; this.az += ((this.vz - pvz) / dt - this.az) * j;
      this.yawRate = damp(this.yawRate, clamp(wrapAngle(s.yaw - this.lyaw) / dt, -14, 14), 22, dt);
    }
    const pitchRate = first ? 0 : clamp((s.pitch - this.lpitch) / dt, -10, 10);
    const vx = this.vx, vz = this.vz, v = Math.sqrt(vx * vx + vz * vz);
    const yaw = s.yaw, sa = Math.sin(yaw), ca = Math.cos(yaw);
    const accF = -this.ax * sa - this.az * ca, accR = this.ax * ca - this.az * sa;
    this.alert = Math.max(0, this.alert - dt); this.shotT += dt;
    // How firmly the body holds the gun; on full auto whatever is not held starts to climb and swing.
    const trait = this.outfit.trait - 0.5, HO = this.wd.hold, tn = this.time;
    this.braceW = damp(this.braceW, this._braceOf(v), 12, dt);
    if (this.shotT > 0.09) this.heat *= Math.exp(-3 * dt);
    const loose = this.heat * (1 - this.braceW), long = this.wd.long;
    this.looseY = loose * (0.13 * noise1(tn * 3.1, this.seed + 41) + 0.05 * noise1(tn * 8.3, this.seed + 43) + 0.05 * this.wd.pull);
    this.looseP = loose * (0.085 + 0.08 * noise1(tn * 4.1, this.seed + 47)) * (long ? 1 : 1.3);
    // Out of breath after a run, for a while.
    this.exert = damp(this.exert, s.sprint > 0.5 && v > 3 ? 1 : 0, s.sprint > 0.5 ? 0.3 : 0.16, dt);
    this.br += dt * (1.55 + 2.7 * this.exert);

    // ---- floor height: the hips follow the feet, not the collider that already stands on the next step
    if (s.grounded && !this.air) {
      const go = v > 0.25;
      this._ramp(go ? vx / v : -Math.sin(this.pYaw), go ? vz / v : -Math.cos(this.pYaw));
      const mid = T[0], a = feet[0], b = feet[1];
      this.slope = damp(this.slope, clamp(T[1], -0.8, 0.8), 10, dt);
      // Standing on two steps the hips settle toward the lower foot.
      const lo = a.mode === PLANTED && b.mode === PLANTED ? Math.min(a.by, b.by) : mid;
      const want = clamp(mid + clamp(lo - mid, -0.25, 0) * 0.6 * (1 - this.moveW) - s.y, -0.42, 0.42);
      if (first) this.yOff = want; else this.yOff = damp(clamp(this.yOff - my, -0.5, 0.5), want, lerp(11, 20, this.moveW), dt);
    } else { this.yOff = damp(this.yOff, 0, 11, dt); this.slope = damp(this.slope, 0, 8, dt); }
    const gy = s.y + this.yOff;
    this.lx = s.x; this.ly = s.y; this.lz = s.z; this.lyaw = yaw; this.lpitch = s.pitch;

    // ---- modes
    if (!s.grounded) this.airT += dt;
    const flying = !s.grounded && (this.airT > 0.05 || s.vy > 1.2);
    if (flying && !this.air) {
      this.air = true;
      const lf = -(feet[0].ax * sa + feet[0].az * ca), rf = -(feet[1].ax * sa + feet[1].az * ca);
      feet[0].lead = lf >= rf; feet[1].lead = !feet[0].lead;
      for (let i = 0; i < 2; i++) { const f = feet[i]; f.mode = AIR; f.fx = f.ax - s.x; f.fy = f.ay - s.y; f.fz = f.az - s.z; }
    }
    // Climbing: the body rises although it is not falling or jumping. The free hand goes to the edge.
    const climbing = !s.grounded && Math.abs(s.vy) < 0.02 && !first && (this.climb > 0.02 ? my >= -1e-4 : my > dt * 0.4);
    if (climbing && this.climb <= 0.02) this._findEdge(sa, ca);
    this.climb = damp(this.climb, climbing ? 1 : 0, climbing ? 16 : 9, dt);
    if (this.climb < 0.01) this.climb = 0;
    const climb = this.climb;
    if (s.grounded) {
      if (this.air) {
        const impact = this.pend > 0 ? this.pend : clamp(this.airT * 5, 0, 4);
        V[LAND] += Math.min(impact, 8); V[WDY] -= impact * 0.22; V[TLF] += impact * 0.28;
        this.air = false;
        const run = v > 1;
        for (let i = 0; i < 2; i++) { const f = feet[i]; f.by = gy; this._lift(f, f.lead ? 0.045 : run ? 0 : 0.1); }
        if (run) { this.moving = true; this.phase = feet[0].lead ? 0 : 0.5; }
      } else if (this.pend > 0.8) V[LAND] += Math.min(this.pend, 8);
      this.airT = 0; this.pend = 0;
    }

    const crouch = this._spring(K, CRO, smooth01(s.crouch)), peek = this._spring(K, PEEK, clamp(s.lean, -1, 1));
    const cr = clamp01(crouch), leanAbs = Math.abs(peek);
    const wasMoving = this.moving;
    if (this.moving) { if (v < 0.2) this.moving = false; } else if (v > 0.32) this.moving = true;
    if (v > 2.45 && cr < 0.6) this.running = true; else if (v < 2.2 || cr > 0.75) this.running = false;
    this.runW = damp(this.runW, this.running && this.moving ? 1 : 0, 11, dt);
    this.moveW = damp(this.moveW, this.moving ? 1 : 0, 9, dt);
    this.adsW = damp(this.adsW, s.ads, 24, dt); this.carryW = damp(this.carryW, s.sprint, 16, dt);
    const run = this.runW, move = this.moveW, ads = this.adsW, carry = smooth01(this.carryW);
    // Slow without aiming is careful on purpose: soft knees, feet lifted over what may lie there and set down flat.
    this.snk = damp(this.snk, this.moving && run < 0.4 ? (1 - ads) * smoothstep(0.4, 0.9, v) * (1 - smoothstep(1.85, 2.4, v)) * (1 - clamp01(Math.abs(this.slope) * 4)) : 0, 7, dt);
    const snk = this.snk * (1 - cr), tac = ads * move * (1 - run) * (1 - cr);

    // ---- which way the hips point
    const travel = v > 0.05 ? Math.atan2(-vx, -vz) : yaw;
    const delta = wrapAngle(travel - yaw), ad = Math.abs(delta);
    if (this.moving) { if (ad > 1.92 && s.sprint < 0.3) this.back = true; else if (ad < 1.66) this.back = false; } else this.back = false;
    if (this.moving) {
      const d2 = this.back ? wrapAngle(delta - PI) : delta;
      this.pYaw = dampAngle(this.pYaw, yaw + clamp(d2 * (s.sprint > 0.4 ? 0.95 : 0.58), -0.78, 0.78), 9, dt);
      this.restYaw = yaw; this.idleT = 0; this.turnT = 0;
    } else {
      this.idleT += dt;
      const tw = wrapAngle(yaw - this.restYaw), at = Math.abs(tw);
      this.turnT = at > 0.3 && Math.abs(this.yawRate) < 0.4 ? this.turnT + dt : 0;
      // The trunk follows the eyes alone up to about 50 degrees, then the feet come along.
      if (at > 0.86 || this.turnT > 0.55 || (this.idleT < 0.1 && at > 0.12)) { this.restYaw = wrapAngle(yaw + clamp(this.yawRate * 0.12, -0.35, 0.35)); this.turnT = 0; }
      const mean = feet[0].yaw + wrapAngle(feet[1].yaw - feet[0].yaw) * 0.5 + 0.16;
      this.pYaw = dampAngle(this.pYaw, mean + wrapAngle(yaw - mean) * 0.3, 9, dt);
    }
    const over = wrapAngle(yaw - this.pYaw);
    if (Math.abs(over) > 1.15) this.pYaw = wrapAngle(yaw - Math.sign(over) * 1.15);
    const pYaw = this.pYaw, sp = Math.sin(pYaw), cp = Math.cos(pYaw);

    // ---- gait
    const cf = v > 0.05 ? (-vx * sp - vz * cp) / v : 1;                       // how much of the travel is along the feet
    const duty = dutyOf(v, run, cr) + 0.035 * snk;
    // Nobody walks like a clock: the beat drifts, and one leg is always a little quicker than the other.
    this.unev = noise1(tn * 0.6, this.seed + 3);
    let hz = strideHz(v, run, cr) * (cf >= 0 ? 1 + 0.4 * (1 - cf) : 1.28 + 0.12 * (1 + cf)) * (1 + (0.05 * this.unev + 0.07 * trait) * (1 - clamp01(Math.abs(this.slope) * 4)) + (this.phase < 0.5 ? 0.022 : -0.022) * Math.sign(trait) + 0.05 * tac + 0.11 * snk);
    this.boost = Math.max(0, this.boost - dt * 3.6);
    // Stairs are taken in short quick steps, two treads at most when walking.
    const up = Math.max(0, this.slope), down = Math.max(0, -this.slope), stairs = clamp01((up + down) / 0.55) * move;
    hz = Math.min(hz * (1 + 0.5 * stairs), 1.72 + 0.7 * stairs) * (1 + this.boost);
    if (this.moving && !wasMoving && !this.air) {
      this._startGait(vx, vz, duty);
      // The weight goes over the standing leg, the knees give and the trunk tips into the first step.
      const on = feet[0].mode === SWING ? 1 : -1;
      V[SWX] += cp * on * 0.17; V[SWZ] -= sp * on * 0.17; V[LAND] += 0.24; V[TLF] += 0.45 * cf; V[WDY] -= 0.1; V[CHP] -= 0.16 * cf;
    }
    if (!this.moving && wasMoving && !this.air) {
      for (let i = 0; i < 2; i++) if (feet[i].mode === SWING) this._rebase(feet[i], 0.19);
      // Stopping: the last step takes the weight in the knees, chest and gun carry on for a moment, then settle.
      const p = clamp01(this.pace / 4);
      V[LAND] += 0.2 + 0.55 * p; V[CHP] -= 0.35 + 0.75 * p; V[WDY] -= 0.12 + 0.2 * p; V[HDP] += 0.2 * p;
    }
    this.pace = v > this.pace ? v : damp(this.pace, v, 5, dt);
    const dph = this.moving && !this.air ? hz * dt : 0;
    this.phase = frac(this.phase + dph);

    // ---- pelvis height and drift, before the legs have their say
    const u2 = frac(this.phase * 2), slow = clamp01(v / 1.2);
    const aw = 0.5 * clamp(0.03 + 0.027 * (v - 0.7), 0.02, 0.062) * (1 - 0.3 * ads), ar = 0.5 * lerp(0.082, 0.062, clamp01((v - 3) / 3));
    let bob = lerp(-aw * Math.cos(TAU * (u2 - duty + 0.5)), -ar * Math.cos(TAU * (u2 - duty)), run) * move * slow;
    // Behind the sights and on tiptoe the legs swallow the bob, so that the head and the gun travel level.
    bob *= (1 - 0.68 * cr) * (1 - 0.42 * ads) * (1 - 0.35 * snk) * (1 + 0.3 * trait);
    const trunkF = this._spring(K, TLF, clamp(Math.atan(accF / 9.81) * 0.42, -0.17, 0.26)), trunkS = this._spring(K, TLS, clamp(Math.atan(accR / 9.81) * 0.34 + Math.atan(v * -this.yawRate / 9.81) * 0.45, -0.2, 0.2));
    const land = clamp(this._spring(K, LAND, 0), -0.05, 0.32 - 0.16 * cr);
    const offX = this._spring(K, SWX, clamp(-this.ax * 0.0032, -0.06, 0.06)), offZ = this._spring(K, SWZ, clamp(-this.az * 0.0032, -0.06, 0.06));
    const stX = this._spring(K, STX, 0), stZ = this._spring(K, STZ, 0);
    const buckL = clamp(this._spring(K, BKL, 0), -0.02, 0.12), buckR = clamp(this._spring(K, BKR, 0), -0.02, 0.12);
    const idle = 1 - move, tm = this.time;
    const breath = Math.sin(this.br) * (0.6 + 0.4 * idle) * (1 + 2.2 * this.exert), shift = noise1(tm * 0.31, 11) * idle * (1 - ads * 0.6) * (1 - 0.6 * cr);

    let ph = lerp(PELVIS_STAND, PELVIS_CROUCH, cr) - 0.03 * run - (lerp(HO.knee[0], HO.knee[1], Math.max(ads, this.hotW * 0.6)) + 0.012 * this.heat) * (1 - cr) * (1 - run) - 0.02 * move * (1 - run) * (1 - cr) - 0.034 * snk - 0.022 * tac - 0.045 * leanAbs * (1 - cr) - land - (buckL + buckR) * 0.45 + bob + breath * 0.0018 - Math.abs(shift) * 0.006 - (down * 0.15 + up * 0.05) * move * (1 - 0.6 * cr);
    if (this.air) {
      const push = smoothstep(0, 0.05, this.airT) * (1 - smoothstep(0.09, 0.22, this.airT));
      ph += (s.vy > 0.5 || this.airT < 0.12 ? 0.035 * push : 0);
    }
    const sway = lerp(lerp(0.036, 0.02, clamp01((v - 0.7) / 1)), 0.009, run) * (1 + 0.5 * cr) * -Math.cos(TAU * (this.phase - duty * 0.5)) * move * slow;
    const lat = sway * (1 - 0.35 * tac) + shift * 0.03;
    // Leaning the trunk forward sends the hips back, so the weight stays over the feet.
    const set = Math.max(ads, this.hotW * 0.7);
    const leanF = lerp(lerp(HO.lean[0], HO.lean[1], set) + 0.05 * this.heat * (long ? 1 : 0.4) + 0.05 * snk, 0.56, cr) + (lerp(0.02, lerp(0.09, 0.2, clamp01((v - 3) / 2.6)), run) * Math.max(0, cf) - 0.05 * Math.max(0, -cf)) * move * (1 - cr) + trunkF + land * 0.55 + (up * 0.22 - down * 0.08) * move * (1 - cr) + climb * 0.22;
    this.bal = damp(this.bal, Math.sin(leanF - trunkF) * 0.52 * lerp(0.42, 0.12, run * (1 - cr)), 14, dt);
    // Looking round a corner: the hips go out over the near foot, that knee bends, and only then does the trunk tip.
    const out = peek * 0.12;
    const px = s.x + offX + stX + cp * lat + ca * out + sa * this.bal, pz = s.z + offZ + stZ - sp * lat - sa * out + ca * this.bal;

    // ---- pelvis orientation
    const fw = Math.max(-1, Math.min(1, cf * 1.2));
    const pr = -lerp(0.075, 0.13, clamp01((v - 2) / 4)) * Math.cos(TAU * this.phase) * fw * move * slow;
    const list = -lerp(0.06, 0.045, run) * Math.cos(TAU * (this.phase - duty * 0.5)) * move * slow * (1 - 0.5 * cr) + (buckL - buckR) * 0.9;
    const VF = this.V;
    euler(VF, pYaw + pr, -leanF * 0.36, list - peek * 0.07 - trunkS * 0.4 + shift * 0.03);

    // ---- feet
    let py = gy + ph;
    const hxl = -HIP_X * VF[0] + HIP_Y * VF[3], hyl = -HIP_X * VF[1] + HIP_Y * VF[4], hzl = -HIP_X * VF[2] + HIP_Y * VF[5];
    const hxr = HIP_X * VF[0] + HIP_Y * VF[3], hyr = HIP_X * VF[1] + HIP_Y * VF[4], hzr = HIP_X * VF[2] + HIP_Y * VF[5];
    if (this.air) this._airFeet(dt, gy, ph, v, vx, vz, sp, cp);
    else this._feet(dt, dph, hz, duty, v, vx, vz, cf, px, py, pz, cr, peek, stX, stZ, ph - bob - lerp(aw, ar * 0.4, run) * move, down);
    // What the planted legs cannot reach, the pelvis gives.
    let need = 0;
    for (let i = 0; i < 2; i++) {
      const f = feet[i];
      const hx = px + (i ? hxr : hxl), hy = py + (i ? hyr : hyl), hz2 = pz + (i ? hzr : hzl);
      if (f.mode === SWING) {
        // Going down, the hips sink so that the foot in the air can reach the lower step.
        if (f.s > 0.4 && f.ty < f.floor - 0.06) {
          const dx = hx - f.tx, dz = hz2 - f.tz, n = (hy - f.ty - ANK_H - 0.03 - Math.sqrt(Math.max(0.3, LMAX * LMAX - dx * dx - dz * dz))) * smoothstep(0.4, 0.95, f.s);
          if (n > need) need = n;
        }
        continue;
      }
      if (f.mode !== PLANTED) continue;
      f.stand += dt;
      f.pitch = clamp(this._pull(f, hx, hy, hz2, f.pitch), f.pitch - 40 * dt, f.pitch + 40 * dt);
      this._ankle(f, f.pitch);
      const dx = hx - f.ax, dz = hz2 - f.az, flat = dx * dx + dz * dz;
      const top = f.ay + Math.sqrt(Math.max(0, LMAX * LMAX - flat)), o = feet[1 - i];
      // Out of reach while moving: that foot lets go. Standing: the hips come down.
      if (this.moving && hy - top > 0.012 && f.stand > 0.09 && (run > 0.3 || o.mode === PLANTED || o.s > 0.45)) {
        const k = 1 - LMAX / Math.sqrt(flat + (hy - f.ay) * (hy - f.ay));
        f.ax += dx * k; f.ay += (hy - f.ay) * k; f.az += dz * k;
        this._lift(f, 0); continue;
      }
      if (hy - top > need) need = hy - top;
    }
    // Critically damped: quick on the way down, unhurried on the way up, never a jolt.
    if (first) { this.drop0 = Math.min(need, 0.2); this.dropV = 0; } else {
      const to = Math.min(need, 0.26), w = to > this.drop0 ? 38 : 15, d = this.drop0 - to, b = this.dropV + w * d, e = Math.exp(-w * dt);
      this.drop0 = Math.max(0, to + (d + b * dt) * e); this.dropV = (this.dropV - w * b * dt) * e;
    }
    py -= this.drop0;
    P[0] = px; P[1] = py; P[2] = pz;
    P[HIL * 3] = px + hxl; P[HIL * 3 + 1] = py + hyl; P[HIL * 3 + 2] = pz + hzl;
    P[HIR * 3] = px + hxr; P[HIR * 3 + 1] = py + hyr; P[HIR * 3 + 2] = pz + hzr;
    this._legs(cr, peek, buckL, buckR);
    this._calm(dt, HIL, KNL, 0); this._calm(dt, HIR, KNR, 1);

    // ---- action
    const d = this.wd, act = this._actionState(dt), at = this.lastActT;
    let headDown = 0, turn = 0, hunch = 0;
    if (act === 'reload') { const w = swell(at, 0, 0.12, 0.72, 0.95); headDown = 0.3 * w; hunch = 0.05 * w; }
    else if (act === 'cycle') headDown = d.def.cycle === 'pump' ? 0.06 * swell(at, 0, 0.3, 0.6, 1) : 0.05 * swell(at, 0, 0.3, 0.6, 1);
    else if (act === 'melee') { turn = -0.42 * swell(at, 0.05, 0.34, 0.38, 0.52) + 0.62 * swell(at, 0.4, 0.58, 0.68, 0.95); hunch = 0.2 * swell(at, 0.4, 0.58, 0.66, 0.95); }
    else if (act === 'throw') { turn = -0.55 * swell(at, 0.28, 0.46, 0.48, 0.58) + 0.5 * swell(at, 0.5, 0.64, 0.74, 0.96); hunch = -0.1 * swell(at, 0.28, 0.46, 0.5, 0.58) + 0.18 * swell(at, 0.52, 0.66, 0.74, 0.96); }

    // ---- spine: three segments share twist, bend and the pitch of the aim
    const chestP = this._spring(K, CHP, 0), chestR = this._spring(K, CHR, 0), chestY = this._spring(K, CHY, 0);
    const hP = clamp(chestP, -0.42, 0.42), hR = clamp(chestR, -0.42, 0.42), hY = clamp(chestY, -0.42, 0.42);
    const swing = lerp(0.07, 0.17, clamp01((v - 1.5) / 4)) * Math.cos(TAU * this.phase) * fw * move * clamp01((v - 0.5) / 0.6) * (1 - 0.65 * ads) * (d.long ? 0.8 : 1);
    const blade = -lerp(HO.blade[0], HO.blade[1], ads) * (1 - carry);
    // Eyes first, then the gun, then the chest, and the hips with the feet last.
    const lag = this._spring(K, CLG, clamp(-this.yawRate * 0.045, -0.24, 0.24));
    const cYaw = yaw + blade + swing + hY + turn + lag - this.looseY * 0.45 - (peek > 0 ? peek * 0.1 : 0);
    const aimP = s.pitch, tw = wrapAngle(cYaw - (pYaw + pr)), rollS = hR - trunkS;
    const base = pYaw + pr, bw = breath * 0.007;
    euler(F1, base + tw * 0.22, -leanF * 0.62 + aimP * 0.08 + hP * 0.3 - hunch * 0.4, -peek * 0.24 + rollS * 0.35 - list * 0.3);
    P[SP1 * 3] = px + F1[3] * SEG1; P[SP1 * 3 + 1] = py + F1[4] * SEG1; P[SP1 * 3 + 2] = pz + F1[5] * SEG1;
    euler(F1, base + tw * 0.6, -leanF * 1.02 + aimP * 0.2 + hP * 0.7 - hunch + bw, -peek * 0.44 + rollS * 0.75 - list * 0.4);
    P[SP2 * 3] = P[SP1 * 3] + F1[3] * SEG2; P[SP2 * 3 + 1] = P[SP1 * 3 + 1] + F1[4] * SEG2; P[SP2 * 3 + 2] = P[SP1 * 3 + 2] + F1[5] * SEG2;
    const C = this.C;
    const cPitch = -leanF * 1.22 - 0.06 + aimP * (aimP < 0 ? 0.3 : 0.42) + hP - hunch * 1.3 + bw * 2, cRoll = -peek * 0.58 + rollS - list * 0.3;
    euler(C, cYaw, cPitch, cRoll);
    const nx = P[SP2 * 3] + C[3] * SEG3, ny = P[SP2 * 3 + 1] + C[4] * SEG3, nz = P[SP2 * 3 + 2] + C[5] * SEG3;
    P[NEK * 3] = nx; P[NEK * 3 + 1] = ny; P[NEK * 3 + 2] = nz;

    // ---- head: looks where the player aims and stays level
    const hdP = clamp(this._spring(K, HDP, 0), -0.5, 0.5), hdR = clamp(this._spring(K, HDR, 0), -0.5, 0.5), H = this.H;
    // Behind a stock the neck stretches forward and down until the cheek is on it; _weapon finds the last centimetres.
    const weld = ads * (long ? 1 : 0.12), wary = 0.1 * snk + 0.05 * set * (long ? 1 : 0);
    const hYaw = pYaw + clamp(wrapAngle(yaw - pYaw), -1.35, 1.35) + turn * 0.15 + noise1(tm * 0.4, this.seed + 9) * 0.05 * idle * (1 - set);
    euler(F1, cYaw + wrapAngle(yaw - cYaw) * 0.7, cPitch * 0.5 - 0.1 - wary - 0.36 * weld + aimP * 0.16 + hdP * 0.6 - headDown * 0.35, cRoll * 0.42 - 0.12 * weld + hdR * 0.6);
    P[HED * 3] = nx + F1[3] * NECK; P[HED * 3 + 1] = ny + F1[4] * NECK; P[HED * 3 + 2] = nz + F1[5] * NECK;
    euler(H, hYaw, aimP * 0.92 + hdP - headDown - 0.02 - 0.05 * weld, -peek * 0.14 - 0.1 * weld + hdR);

    // ---- weapon, then the hands that hold it
    const bv = clamp((bob - this.bob0) / dt, -1.5, 1.5); this.bob0 = bob;
    const inX = this._spring(K, INX, clamp(-accR * 0.0022, -0.035, 0.035)), inY = this._spring(K, INY, clamp(-bv * 0.03, -0.022, 0.022));
    const push = clamp(this._spring(K, SHB, 0), -0.02, 0.055);
    this.shB = push - 0.012 * set * (long ? 1 : 1.6); this.shU = long ? 0.032 * ads + push * 0.1 : -0.006 * ads;
    this._weapon(dt, K, act, at, v, ads, carry, cr, peek, inX, inY, pitchRate, first);
    this._arms(dt, act, at, carry, ads, first);
    // Lower jacket: between the pelvis and the ribs, turned half way.
    this._middle();
    this._scarfStep(dt, first);
    this.stale = false;
  }

  /** Same law as Actor.brace(), for figures whose owner does not tell. */
  _braceOf(v) {
    const s = this.state;
    if (s.brace >= 0) return Math.min(1, s.brace);
    return clamp01(0.34 + 0.36 * s.ads + 0.2 * s.crouch - 0.3 * clamp01(v / 3.5) - 0.35 * s.sprint + (s.ads > 0.5 && v < 0.3 ? 0.1 : 0) - (s.grounded ? 0 : 0.4) - 0.08 * Math.abs(s.lean));
  }

  /** Frame of the lower jacket from the hips, the ribs and the way both are turned. */
  _middle() {
    const P = this.P, B = this.B, V = this.V, C = this.C, o = SP2 * 3;
    let yx = P[o] - P[0], yy = P[o + 1] - P[1], yz = P[o + 2] - P[2], k = Math.sqrt(yx * yx + yy * yy + yz * yz) + 1e-9;
    this.waist = k; yx /= k; yy /= k; yz /= k;
    let xx = V[0] + C[0], xy = V[1] + C[1], xz = V[2] + C[2]; k = xx * yx + xy * yy + xz * yz; xx -= yx * k; xy -= yy * k; xz -= yz * k;
    k = Math.sqrt(xx * xx + xy * xy + xz * xz);
    if (k < 1e-3) return;
    xx /= k; xy /= k; xz /= k;
    B[0] = xx; B[1] = xy; B[2] = xz; B[3] = yx; B[4] = yy; B[5] = yz; B[6] = xy * yz - xz * yy; B[7] = xz * yx - xx * yz; B[8] = xx * yy - xy * yx;
  }

  _spring(K, i, target) {
    const o = i * 4, d = this.sx[i] - target, v = this.sv[i];
    this.sv[i] = d * K[o + 2] + v * K[o + 3];
    return (this.sx[i] = target + d * K[o] + v * K[o + 1]);
  }

  /** From standing to moving: the foot that trails goes first. */
  _startGait(vx, vz, duty) {
    const a = this.feet[0], b = this.feet[1];
    let f;
    if (a.mode === SWING && b.mode === PLANTED) f = a;
    else if (b.mode === SWING && a.mode === PLANTED) f = b;
    else f = a.bx * vx + a.bz * vz <= b.bx * vx + b.bz * vz ? a : b;
    const at = Math.max(duty, 0.5);
    const ph = at;
    if (f.mode === SWING) this._rebase(f, 0); else this._lift(f, 0);
    this.phase = frac(ph - (f.i ? 0.5 : 0));
    this.boost = 0.75;
  }

  _feet(dt, dph, hz, duty, v, vx, vz, cf, px, py, pz, cr, peek, stX, stZ, ph, down) {
    const s = this.state, feet = this.feet, run = this.runW, sp = Math.sin(this.pYaw), cp = Math.cos(this.pYaw);
    const inv = v > 1e-3 ? 1 / v : 0, ux = vx * inv, uz = vz * inv;
    // Touch down so that the leg works through equal angles in front of and behind the hip.
    const D = v * (duty / hz), room = Math.sqrt(Math.max(0.01, LMAX * LMAX - (ph - 0.02 - ANK_H) * (ph - 0.02 - ANK_H)));
    let lead = lerp((D - 0.13 * Math.max(0, cf)) * 0.5, Math.min(0.31, D * 0.4), run);
    lead = Math.min(Math.max(0, lead), room * 0.93);
    if (down > 0.05) {
      // Below the hip there is one more step to reach down to.
      const h = ph - 0.03 - ANK_H + down * lead;
      lead = Math.min(lead, Math.sqrt(Math.max(0.0025, LMAX * LMAX - h * h)) * 0.93);
    }
    const snk = this.snk * (1 - cr), width = lerp(lerp(0.062, 0.03, run), 0.115, cr) + (1 - Math.abs(cf)) * 0.05 + 0.022 * this.adsW * (1 - run) + 0.012 * this.unev * (1 - run);
    for (let i = 0; i < 2; i++) {
      const f = feet[i], o = feet[1 - i], side = f.side, phi = frac(this.phase + i * 0.5);
      if (f.mode === PLANTED) {
        if (this.moving) {
          // Forced release: the leg cannot follow any longer.
          const hx = px + cp * HIP_X * side, hz2 = pz - sp * HIP_X * side, ex = hx - f.bx, ez = hz2 - f.bz;
          const far = ex * ex + ez * ez > 0.72, twisted = Math.abs(wrapAngle(this.pYaw - f.yaw)) > 1.0;
          const other = o.mode === PLANTED || (o.mode === SWING && o.s > 0.75);
          if ((phi >= duty && phi < 0.97 && (other || run > 0.45)) || (far && (other || run > 0.3)) || (twisted && o.mode === PLANTED && phi > 0.15)) this._lift(f, 0);
          else this._stancePitch(f, phi / duty, cf, v, run, dt);
        } else this._idleFoot(f, o, dt, cr, peek, stX, stZ);
      }
      if (f.mode === SWING) {
        // Progress: by phase while walking, by time for single corrective steps and landings.
        let ds;
        if (f.s === 0) f.from = phi;
        // Phase left until touchdown; none once the cycle has gone past it.
        const left = phi >= f.from && f.from > duty * 0.5 ? 1 - phi : 0;
        if (f.quick > 0) ds = dt / f.quick;
        else if (this.moving) ds = left > 0 ? ((1 - f.s) * dph) / (left + dph) : dt / (f.s > 0.6 ? 0.07 : 0.16);
        else ds = dt / 0.2;
        f.s = Math.min(1, f.s + ds);
        if (f.s < 0.8) {
          if (this.moving) {
            const tau = Math.min(0.5, left > 0 ? left / hz : (1 - f.s) * 0.12);
            const x = s.x + vx * tau + ux * lead + cp * side * width + stX, z = s.z + vz * tau + uz * lead - sp * side * width + stZ;
            const land = cf >= 0 ? -lerp(0.3 * clamp01(v / 1.3), lerp(0.1, -0.06, clamp01((v - 3.5) / 2)), run) * cf : 0.24 * -cf;
            this._aimFoot(f, x, z, this.pYaw - side * lerp(0.12, 0.05, run) - side * 0.16 * cr, lerp(land * (1 - 0.7 * cr) * (1 - 0.8 * snk) + 0.05 * snk, cf > 0 ? 0.26 : 0.1, clamp01(down * 2.2)), dt);
          } else {
            this._stance(f, cr, stX, stZ);
            this._aimFoot(f, T[0], T[1], T[2], 0, dt);
          }
        }
        this._swing(dt, f, v, run, cr, px, py, pz, sp, cp);
        if (f.s >= 1) this._plant(f);
      }
    }
  }

  /** Relaxed fighting stance around the body: writes x, z, yaw into T. */
  _stance(f, cr, stX, stZ) {
    const s = this.state, y = this.restYaw, sy = Math.sin(y), cy = Math.cos(y), h = this.wd ? this.wd.hold : HOLDS.rifle;
    const r = f.i ? lerp(h.wide, 0.155, cr) : -lerp(h.wide - 0.01, 0.145, cr), u = f.i ? -lerp(h.trail, 0.21, cr) : lerp(h.lead, 0.25, cr);
    T[0] = s.x + stX * 1.5 + cy * r - sy * u; T[1] = s.z + stZ * 1.5 - sy * r - cy * u; T[2] = y + (f.i ? -0.5 : 0.1);
  }

  _idleFoot(f, o, dt, cr, peek, stX, stZ) {
    this._stance(f, cr, stX, stZ);
    const dx = T[0] - f.bx, dz = T[1] - f.bz, e = Math.sqrt(dx * dx + dz * dz), ty = Math.abs(wrapAngle(T[2] - f.yaw));
    // On stairs the foot was moved to where the tread is: that is no reason to step again.
    const tol = (this.idleT > 0.45 ? 0.085 : 0.12) + Math.abs(f.shift) * 1.1;
    // One foot at a time, the worse one first.
    if ((e > tol || ty > 0.45) && o.mode === PLANTED && Math.abs(peek) < 0.4) {
      const score = e + ty * 0.25, yo = this.restYaw + (o.i ? -0.5 : 0.1);
      const dox = o.bx - this.state.x, doz = o.bz - this.state.z;
      const oScore = Math.max(0, Math.hypot(dox, doz) - 0.18) + Math.abs(wrapAngle(yo - o.yaw)) * 0.25;
      if (score >= oScore - 0.02 || this.idleT > 0.3) {
        const spin = clamp01((Math.abs(this.yawRate) - 2) / 4);
        this._lift(f, lerp(this.idleT < 0.3 ? 0.19 : 0.25, 0.14, spin));
        return;
      }
    }
    // Weight goes to the near leg when peeking; the far heel comes up. Rear heel is up in a crouch.
    const up = (f.i ? 0.62 * cr : 0) + (peek * f.side < 0 ? Math.abs(peek) * 0.34 * (1 - cr) : 0);
    f.pitch = damp(f.pitch, up, 16, dt);
  }

  /** Heel strike, flat, heel off, toe off (mirrored when going backwards). */
  _stancePitch(f, q, cf, v, run, dt) {
    let want = 0;
    if (cf > 0) {
      const off = lerp(0.62, 0.42, run), top = lerp(0.62 * clamp01(v / 1.1), lerp(0.78, 0.95, clamp01((v - 3) / 3)), run) * cf * (1 - 0.4 * this.snk), w = smooth01((q - off) / (1 - off));
      want = top * w * w;
    } else want = 0.1 * -cf * (1 - smoothstep(0, 0.2, q)) - 0.16 * -cf * smoothstep(0.72, 1, q);
    f.pitch = damp(f.pitch, want, q < 0.3 ? 34 : 60, dt);
  }

  _swing(dt, f, v, run, cr, px, py, pz, sp, cp) {
    const t = f.s, e = smooth01(t), k = e, gait = this.moving && f.quick <= 0;
    // Running on a flight of stairs the whole body sinks or climbs under the swinging foot: the foot goes with it.
    const rise = f.ty - f.floor, dive = clamp01(-rise * 3) * run, ride = clamp01(Math.abs(rise) * 3) * run;
    const lift = f.quick > 0 && f.quick < 0.12 ? 0.012 : gait ? lerp(lerp(0.045, 0.075, clamp01(v / 1.4)) + 0.06 * this.snk, lerp(0.17, 0.34, clamp01((v - 2.8) / 3)) * (1 - 0.7 * dive) * (1 - 0.4 * ride), run) * (1 - 0.35 * cr) : 0.05;
    // The foot may be told to land in another direction half way; it turns there at the speed of an ankle.
    f.yaw += clamp(wrapAngle(f.fyaw + wrapAngle(f.tyaw - f.fyaw) * smooth01(t * 1.1) - f.yaw), -15 * dt, 15 * dt);
    // Pitch: the heel leads up and out of the push-off, then the toes come up for the landing.
    const peak = gait ? Math.max(f.fpitch, lerp(0.5 * clamp01(v / 1.2), lerp(1.0, 1.45, clamp01((v - 3) / 3)), run) * Math.max(0.15, -Math.sin(this.pYaw) * this.vx / Math.max(v, 0.2) - Math.cos(this.pYaw) * this.vz / Math.max(v, 0.2))) : Math.max(f.fpitch, 0.3);
    const tip = t < 0.27 ? lerp(f.fpitch, peak, smooth01(t / 0.27)) : lerp(peak, f.tpitch, smooth01((t - 0.27) / 0.6));
    f.pitch = clamp(tip, f.pitch - 20 * dt, f.pitch + 20 * dt);
    // Ankle of the landing pose is where the path ends.
    const sx = -Math.sin(f.tyaw), sz = -Math.cos(f.tyaw), c = Math.cos(f.tpitch), sn = Math.sin(f.tpitch), pu = f.tpitch >= 0 ? TOE_U : HEEL_U;
    const fu = pu - pu * c + ANK_W * sn, fw = SOLE + pu * sn + ANK_W * c;
    let x = f.fx + (f.tx + sx * fu - f.fx) * k, z = f.fz + (f.tz + sz * fu - f.fz) * k;
    const ty = f.ty + fw, up = lerp(ty > f.fy ? smooth01(t / 0.62) : smooth01((t - 0.3) / 0.7), ty > f.fy ? e : t, ride);
    let y = f.fy + (ty - f.fy) * lerp(e, up, smoothstep(0, 0.12, Math.abs(f.ty - f.floor))) + (lift + Math.max(0, f.ty - f.floor) * 0.25) * bump(t);
    if (f.bulge !== 0) {
      const ax = f.tx - f.fx, az = f.tz - f.fz, l = Math.sqrt(ax * ax + az * az) + 1e-6, b = f.bulge * Math.sin(PI * e);
      x += (-az / l) * b; z += (ax / l) * b;
    }
    // Toes and heel stay clear of the floor on the way.
    const th = f.pitch, floor = f.floor + (f.ty - f.floor) * (f.ty > f.floor ? lerp(smooth01(t / 0.45), e, ride) : lerp(smooth01((t - 0.35) / 0.6), clamp01(t * 1.5), ride));
    const low = th > 0 ? TOE_U * Math.sin(th) + ANK_W * Math.cos(th) : HEEL_U * Math.sin(th) + ANK_W * Math.cos(th);
    const min = floor + SOLE + low + 0.014 * bump(t);
    if (y < min) y = min;
    // Never further from the hip than the leg is long: shorten the step instead of stretching the leg.
    const hx = px + cp * HIP_X * f.side, hz = pz - sp * HIP_X * f.side, dy = py + HIP_Y - y, ex = x - hx, ez = z - hz;
    const l2 = ex * ex + ez * ez, d = Math.sqrt(l2 + dy * dy);
    // In the air the knee never locks: the last stretch of the leg is used up softly.
    const give = LMAX * 0.09 * smoothstep(0, 0.3, t) * (1 - smoothstep(0.72, 1, t)) + 1e-4, near = LMAX - give;
    if (d > near) {
      // Just off the ground the foot is drawn in along the leg, before touchdown along the floor.
      const r = LMAX - give * Math.exp((near - d) / give), w = smoothstep(0.35, 0.7, t), a = r / d, b = Math.sqrt(Math.max(r * r - dy * dy, 0.0025) / l2), q = a + (b - a) * w;
      x = hx + ex * q; z = hz + ez * q; y = py + HIP_Y - dy * (a + (1 - a) * w);
    } else if (cr < 0.5 && d < 0.38) {
      // Nor does the heel go through the seat: the foot is held off below the hip, but never pushed into the floor.
      const k = 0.38 / Math.max(d, 0.05);
      x = hx + ex * k; z = hz + ez * k; y = Math.max(min, py + HIP_Y - Math.max(dy * k, 0.12));
    }
    // A change of plan in mid-step (a new landing place, another stair) may not throw the foot: whatever goes beyond
    // a plausible acceleration is taken as an offset and worked off on the way down.
    const rx = x - hx, ry = y - py, rz = z - hz, id = 1 / dt;
    if (f.track) {
      const jx = rx - f.rx - f.ux * dt, jy = ry - f.ry - f.uy * dt, jz = rz - f.rz - f.uz * dt, j = Math.sqrt(jx * jx + jy * jy + jz * jz), most = 7.5 * Math.min(dt, 0.02);
      if (j > most) { const k = 1 - most / j; f.ox -= jx * k; f.oy -= jy * k; f.oz -= jz * k; } else { f.ux = (rx - f.rx) * id; f.uy = (ry - f.ry) * id; f.uz = (rz - f.rz) * id; }
      const fade = Math.exp(-16 * dt) * (t > 0.8 ? 1 - smoothstep(0.8, 1, t) * 0.4 : 1);
      f.ox *= fade; f.oy *= fade; f.oz *= fade;
    } else { f.track = true; f.ux = f.uy = f.uz = f.ox = f.oy = f.oz = 0; }
    f.rx = rx; f.ry = ry; f.rz = rz;
    f.ax = x + f.ox; f.ay = Math.max(y + f.oy, Math.min(y, min)); f.az = z + f.oz;
  }

  /** The ankle is down: from now on the contact point does not move. */
  _plant(f) {
    const th = f.pitch, c = Math.cos(th), s = Math.sin(th), pu = th >= 0 ? TOE_U : HEEL_U, fu = pu - pu * c + ANK_W * s;
    f.bx = f.ax + Math.sin(f.yaw) * fu; f.bz = f.az + Math.cos(f.yaw) * fu; f.by = f.ty;
    f.mode = PLANTED; f.quick = 0; f.s = 0; f.stand = 0;
    this.steps++;
    if (this.sys.onFootstep) this.sys.onFootstep(this, f.i, f.bx, f.by, f.bz);
  }

  _airFeet(dt, gy, ph, v, vx, vz, sp, cp) {
    const s = this.state, inv = v > 0.8 ? 1 / v : 0, k = 1 - Math.exp(-17 * dt);
    const down = clamp01((-s.vy - 0.3) / 2.6), tuck = smoothstep(0.08, 0.26, this.airT) * (1 - 0.8 * down);
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], a = inv > 0 ? (f.lead ? lerp(0.24, 0.2, down) : lerp(-0.34, -0.12, down)) : f.lead ? 0.1 : -0.07;
      const ux = inv > 0 ? vx * inv : -sp, uz = inv > 0 ? vz * inv : -cp, r = f.side * 0.11;
      const reach = lerp(0.8, inv > 0 && !f.lead ? 0.56 : 0.6, tuck);
      let tx = ux * a + cp * r, tz = uz * a - sp * r, ty = gy - s.y + ph + HIP_Y - reach;
      if (this.climb > 0.1 && this.edge) {
        // One foot steps onto the ledge as soon as the hips are high enough, the other pushes off and trails.
        const hip = s.y + ph, on = f.lead ? smoothstep(0.38, 0.62, hip - this.ey) : 0, side = f.side * 0.1;
        tx = lerp(-sp * (f.lead ? 0.2 : -0.14) + cp * side, this.ex - this.es * 0.14 + this.ec * side - s.x, on); tz = lerp(-cp * (f.lead ? 0.2 : -0.14) - sp * side, this.ez - this.ec * 0.14 - this.es * side - s.z, on);
        ty = lerp(ph - (f.lead ? 0.42 : 0.78), this.ey + ANK_H - s.y, on);
        if (!f.lead) { const over = clamp01(1 - ((this.ex - s.x) * -this.es + (this.ez - s.z) * -this.ec) / 0.4); ty = lerp(ty, Math.max(ty, this.ey + 0.2 - s.y), over); }
      }
      f.fx += (tx - f.fx) * k; f.fy += (ty - f.fy) * k; f.fz += (tz - f.fz) * k;
      f.ax = s.x + f.fx; f.ay = s.y + f.fy; f.az = s.z + f.fz;
      f.yaw = dampAngle(f.yaw, this.pYaw - f.side * 0.1, 12, dt);
      f.pitch = damp(f.pitch, lerp(f.lead ? 0.35 : 0.85, f.lead ? -0.08 : 0.2, down), 13, dt);
      f.bx = f.ax; f.bz = f.az;
    }
  }

  _legs(cr, peek, buckL, buckR) {
    const P = this.P, sp = Math.sin(this.pYaw), cp = Math.cos(this.pYaw);
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], h = (HIL + i) * 3, k = (KNL + i) * 3, a = (ANL + i) * 3, sg = f.side;
      const splay = lerp(0.1, 0.42, cr) * sg + (i ? buckR : buckL) * -2 * sg;
      const fx = -Math.sin(f.yaw), fz = -Math.cos(f.yaw);
      solveTwoBone(P[h], P[h + 1], P[h + 2], f.ax, f.ay, f.az, THIGH, SHIN, fx * 0.62 - sp * 0.38 + cp * splay, 0.12, fz * 0.62 - cp * 0.38 - sp * splay, IK, 0);
      P[k] = IK[0]; P[k + 1] = IK[1]; P[k + 2] = IK[2]; P[a] = IK[3]; P[a + 1] = IK[4]; P[a + 2] = IK[5];
      // Heel and toe hang on the ankle, turned by the pitch of the foot.
      const c = Math.cos(f.pitch), s = Math.sin(f.pitch), he = (HEL + i) * 3, to = (TOL + i) * 3;
      const hu = HEEL_U * c - ANK_W * s, hw = -HEEL_U * s - ANK_W * c, tu = TOE_U * c - ANK_W * s, tw = -TOE_U * s - ANK_W * c;
      P[he] = IK[3] + fx * hu; P[he + 1] = IK[4] + hw; P[he + 2] = IK[5] + fz * hu;
      P[to] = IK[3] + fx * tu; P[to + 1] = IK[4] + tw; P[to + 2] = IK[5] + fz * tu;
    }
  }

  /**
   * Knees and elbows swing round when a hand or a foot passes close to its shoulder or hip. The part of that motion
   * no joint could make is held back and let go over a few frames; the bone keeps its length.
   */
  _calm(dt, root, j, i) {
    const P = this.P, M = this.joint, o = i * 9, a = root * 3, b = j * 3, x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = P[b + 2] - P[a + 2];
    if (!this.calmed) { M[o] = x; M[o + 1] = y; M[o + 2] = z; for (let k = 3; k < 9; k++) M[o + k] = 0; return; }
    const jx = x - M[o] - M[o + 3] * dt, jy = y - M[o + 1] - M[o + 4] * dt, jz = z - M[o + 2] - M[o + 5] * dt, l = Math.sqrt(jx * jx + jy * jy + jz * jz), most = 7 * Math.min(dt, 0.02);
    if (l > most) { const k = 1 - most / l; M[o + 6] -= jx * k; M[o + 7] -= jy * k; M[o + 8] -= jz * k; } else { M[o + 3] = (x - M[o]) / dt; M[o + 4] = (y - M[o + 1]) / dt; M[o + 5] = (z - M[o + 2]) / dt; }
    M[o] = x; M[o + 1] = y; M[o + 2] = z;
    const fade = Math.exp(-15 * dt);
    M[o + 6] *= fade; M[o + 7] *= fade; M[o + 8] *= fade;
    if (Math.abs(M[o + 6]) + Math.abs(M[o + 7]) + Math.abs(M[o + 8]) < 1e-4) return;
    const nx = x + M[o + 6], ny = y + M[o + 7], nz = z + M[o + 8], len = Math.sqrt(x * x + y * y + z * z), n = Math.sqrt(nx * nx + ny * ny + nz * nz), k = len / Math.max(n, len * 0.3);
    P[b] = P[a] + nx * k; P[b + 1] = P[a + 1] + ny * k; P[b + 2] = P[a + 2] + nz * k;
  }

  // ------------------------------------------------------------------ weapon
  _actionState(dt) {
    const s = this.state, d = this.wd;
    let act = s.action, t = clamp01(s.actionT || 0);
    if (act !== 'reload' && act !== 'cycle' && act !== 'draw' && act !== 'melee' && act !== 'throw') { act = 'none'; t = 0; }
    if (act === 'cycle' && !d.cycle.L && !d.cycle.R) act = 'none';
    this.changed = act !== this.lastAct || (t < this.lastActT - 0.4);
    if (this.changed) { this.actRate = 0; this.lastAct = act; this.lastActT = t; this.tubeDur = 0; } else if (act !== 'none') {
      const r = (t - this.lastActT) / dt;
      if (r > 0.02) this.actRate = this.actRate > 0 ? damp(this.actRate, r, 6, dt) : r;
      const seat = act === 'reload' ? SEAT[d.style] : act === 'cycle' ? SEAT[d.def.cycle] : 2;
      if (this.lastActT < seat && t >= seat) { this.sv[WDY] += 0.42; this.sv[RP] += 0.9; this.sv[CHP] += 0.3; }
      this.lastActT = t;
    }
    return act;
  }

  _weapon(dt, K, act, at, v, ads, carry, cr, peek, inX, inY, pitchRate, first) {
    const s = this.state, d = this.wd, P = this.P, C = this.C, W = this.W, O = this.O, wp = this.wp, H = this.H, long = d.long, pk = d.hold.pocket;
    this.hotW = damp(this.hotW, clamp01(this.alert * 2.2), this.alert > 0.5 ? 32 : 9, dt);
    const busy = act !== 'none';
    this.busyW = damp(this.busyW, act === 'reload' || act === 'cycle' ? 1 : 0, 12, dt);
    const hot = Math.max(this.hotW, this.busyW);
    // Low ready on the move, half raised when standing, level as soon as a shot has been fired.
    this.lowW = damp(this.lowW, smoothstep(0.5, 2.6, v) * (busy ? 0.3 : 1), 9, dt);
    const low = this.lowW * (1 - hot) * (1 - ads);
    const swayY = Math.sin(TAU * this.phase * 2) * this.moveW, swayX = Math.sin(TAU * this.phase) * this.moveW;
    const c = Math.cos(TAU * this.phase) * this.moveW;
    if (long) {
      // Low ready: the butt stays in the pocket and the muzzle hangs, so that raising it is one short movement.
      wp[0] = lerp(0.1, 0.11, low); wp[1] = lerp(-0.055, -0.085, low); wp[2] = lerp(-0.064, -0.058, low); wp[3] = lerp(0.12, 0.26, low); wp[4] = lerp(-0.4, -0.62, low); wp[5] = lerp(-0.04, -0.12, low);
      // Some people prefer high ready: butt low at the ribs, muzzle at the height of the eyes.
      if (this.outfit.ready) mix(wp, (1 - hot) * (1 - ads), 0.125, -0.25, -0.08, lerp(0.2, 0.26, low), lerp(0.27, 0.34, low), -0.1);
      mix(wp, hot, pk[0] + 0.012, pk[1] - 0.016, pk[2], 0, 0, 0);
      mix(wp, carry, 0.15 + swayX * 0.02, -0.33 + swayY * 0.016, -0.17 + c * 0.024, 0.98 + c * 0.09, 0.62 + swayY * 0.06, -0.32);
      mix(wp, ads, pk[0], pk[1], pk[2], 0, 0, 0);
    } else {
      wp[0] = lerp(0.02, 0.04, low); wp[1] = lerp(-0.23, -0.27, low); wp[2] = lerp(-0.36, -0.31, low); wp[3] = lerp(0.03, 0.12, low); wp[4] = lerp(-0.5, -0.68, low); wp[5] = 0;
      mix(wp, Math.max(hot, ads), 0.012, -0.01, -0.45, 0, 0, 0);
      // One-handed run: the pistol arm pumps against the legs.
      const f = c > 0 ? c : 0;
      mix(wp, carry, 0.18 - f * 0.08, -0.3 + f * 0.14 + Math.abs(c) * 0.02, -0.12 - c * 0.2, 0.12 + f * 0.25, -0.35 + c * 0.55, -0.1);
    }
    // Climbing: the gun goes up in the right hand, out of the way.
    if (this.climb > 0) { if (long) mix(wp, this.climb, 0.17, -0.3, -0.1, 0.12, 0.85, -0.25); else mix(wp, this.climb, 0.21, -0.27, -0.2, 0, 0.7, -0.1); }
    // Reloads and bolt work: the gun is brought into the working space in front of the face.
    let slung = 0, drawn = 0;
    const scene = act === 'reload' ? d.scene : act === 'cycle' ? PRESENT[d.def.cycle] : null;
    if (scene) for (let i = 0; i < scene.length; i++) {
      const k = scene[i], w = swell(at, k[6], k[7], k[8], k[9]);
      wp[0] += k[0] * w; wp[1] += k[1] * w; wp[2] += k[2] * w; wp[3] += k[3] * w; wp[4] += k[4] * w; wp[5] += k[5] * w;
    } else if (act === 'throw' || act === 'melee') slung = swell(at, 0, 0.13, 0.84, 1);
    else if (act === 'draw') drawn = 1 - minJerk(at / 0.82);
    if (slung > 0) { if (long) mix(wp, slung, -0.02, -0.26, -0.1, 0.55, -0.95, 0.2); else if (act === 'throw') mix(wp, slung, 0.165, -0.5, 0.0, 0, -1.5, 0.05); else mix(wp, slung, -0.14, -0.3, -0.24, 0.35, -0.8, 0.3); }
    if (drawn > 0) { if (long) mix(wp, drawn, 0.12, -0.34, 0.1, -0.4, -1.15, 0.35); else mix(wp, drawn, 0.2, -0.5, 0.02, 0, -1.35, 0); }
    // Gun against a wall: tip it up instead of poking through.
    const world = this.sys.world;
    if (!this.far && world && --this.wallProbe < 0) {
      this.wallProbe = 3;
      const cp = Math.cos(s.pitch), fx = -Math.sin(s.yaw) * cp, fy = Math.sin(s.pitch), fz = -Math.cos(s.yaw) * cp, len = (long ? 0.1 - this.geo.muzzleZ : 0.62) + 0.06;
      this.wallT = world.raycast(P[NEK * 3], P[NEK * 3 + 1] - 0.06, P[NEK * 3 + 2], fx, fy, fz, len + 0.12, RH, 'walk') ? clamp01((len + 0.05 - RH.t) / 0.3) : 0;
    }
    this.wall = damp(this.wall, this.wallT * (1 - carry) * (1 - this.climb), 11, dt);
    if (this.wall > 0.01) { const w = this.wall; wp[4] += w * (long ? 0.95 : 0.6); wp[2] += w * 0.05; wp[1] -= w * 0.09; wp[3] += w * 0.15; }

    // Changing what the hands do never jumps: the difference fades out.
    const wo = this.wo;
    if (first) wo.fill(0); else if (this.changed) for (let i = 0; i < 6; i++) wo[i] = this.wl[i] - wp[i];
    const fade = Math.exp(-15 * dt);
    for (let i = 0; i < 6; i++) { wo[i] *= fade; wp[i] += wo[i]; this.wl[i] = wp[i]; }

    // Recoil, lag behind fast turns, breathing.
    const rb = this._spring(K, RB, 0), rp = this._spring(K, RP, 0), ry = this._spring(K, RY, 0), wy = this._spring(K, WDY, 0);
    const ly = this._spring(K, LAGY, clamp(-this.yawRate * 0.022, -0.16, 0.16)), lp = this._spring(K, LAGP, clamp(-pitchRate * 0.016, -0.1, 0.1));
    const armL = this._spring(K, ARL, 0), armR = this._spring(K, ARR, 0), hurt = clamp(armL * 0.5 + armR, -0.3, 0.6);
    this.armL = clamp(armL, -0.3, 0.6); this.armR = clamp(armR, -0.3, 0.6);
    const calm = 1 - 0.6 * ads, t = this.time;
    const yaw = s.yaw + wp[3] + ly + noise1(t * 0.7, 21) * 0.012 * calm, pitch = clamp(s.pitch * (1 - carry * 0.8 - slung * 0.7) + wp[4], -1.5, 1.5) + lp + noise1(t * 0.8, 22) * 0.012 * calm + Math.sin(this.br + 0.6) * 0.006 * calm * (1 + 2 * this.exert) - hurt * 0.35;
    const cant = wp[5] - peek * 0.17 + swayX * 0.02 * calm, kick = this.shotT < 1.5 || this.heat > 0.01;
    // Position: long guns hang on the shoulder, everything else is placed by the grip.
    const N = NEK * 3, sx = wp[0] + inX, sy = wp[1] + wy + inY - hurt * 0.1, sz = wp[2] + rb * (long ? 0.7 : 1), st = d.stock;
    const bx = P[N] + C[0] * sx + C[3] * sy + C[6] * sz, by = P[N + 1] + C[1] * sx + C[4] * sy + C[7] * sz, bz = P[N + 2] + C[2] * sx + C[5] * sy + C[8] * sz;
    const k = long ? (1 - carry) * (1 - slung * 0.6) * (1 - this.climb) : 0, aim = ads * (1 - drawn) * (scene ? 0 : 1) * (1 - slung);
    euler(W, yaw, pitch, cant);
    let up = 0, rt = 0;
    const h = HED * 3;
    if (long && aim > 0.002) {
      // The butt is in the pocket. The gun comes up a little, the eye comes down to the sight line: neck, not gun, does most.
      const zz = sz - rb * 0.7 - wp[2], ox = bx - C[6] * zz - (W[3] * st[1] + W[6] * st[2]) * k, oy = by - C[7] * zz - (W[4] * st[1] + W[7] * st[2]) * k, oz = bz - C[8] * zz - (W[5] * st[1] + W[8] * st[2]) * k;
      const dx = P[h] - H[6] * 0.088 + H[0] * 0.03 + H[3] * 0.01 - ox - W[3] * d.sightY, dy = P[h + 1] - H[7] * 0.088 + H[1] * 0.03 + H[4] * 0.01 - oy - W[4] * d.sightY, dz = P[h + 2] - H[8] * 0.088 + H[2] * 0.03 + H[5] * 0.01 - oz - W[5] * d.sightY;
      const gu = dx * W[3] + dy * W[4] + dz * W[5], gr = dx * W[0] + dy * W[1] + dz * W[2];
      up = clamp(gu, -0.02, 0.062) * aim; rt = clamp(gr * 0.45, -0.045, 0.02) * aim;
      const du = clamp(gu - up, -0.09, 0.11) * aim, dr = clamp(gr - rt, -0.08, 0.06) * aim;
      let hx = P[h] - W[3] * du - W[0] * dr - P[N], hy = P[h + 1] - W[4] * du - W[1] * dr - P[N + 1], hz = P[h + 2] - W[5] * du - W[2] * dr - P[N + 2];
      const l = NECK / Math.sqrt(hx * hx + hy * hy + hz * hz); hx *= l; hy *= l; hz *= l;
      P[h] = P[N] + hx; P[h + 1] = P[N + 1] + hy; P[h + 2] = P[N + 2] + hz;
    }
    // The muzzle climbs about the shoulder; the arms fight what the body does not hold.
    if (kick || Math.abs(ry) + Math.abs(rp) > 1e-4) euler(W, yaw + ry + this.looseY, pitch + rp + this.looseP, cant + ry * 0.5 - this.looseY * 0.4);
    let ox = bx - (W[3] * st[1] + W[6] * st[2]) * k + W[3] * up + W[0] * rt, oy = by - (W[4] * st[1] + W[7] * st[2]) * k + W[4] * up + W[1] * rt, oz = bz - (W[5] * st[1] + W[8] * st[2]) * k + W[5] * up + W[2] * rt;
    if (long) { ox += W[6] * rb * 0.3 * k; oy += W[7] * rb * 0.3 * k; oz += W[8] * rb * 0.3 * k; } else if (aim > 0.002) {
      // Pistol: both arms push it out in front of the right eye, and it jumps in the wrists.
      const ext = 0.565 - rb * 1.6, ex = P[h] - H[6] * 0.088 + H[0] * 0.012 + H[3] * 0.008, ey = P[h + 1] - H[7] * 0.088 + H[1] * 0.012 + H[4] * 0.008, ez = P[h + 2] - H[8] * 0.088 + H[2] * 0.012 + H[5] * 0.008;
      euler(F2, yaw, pitch, cant);
      const tx = ex - F2[3] * (d.sightY + 0.004) - F2[6] * ext, ty = ey - F2[4] * (d.sightY + 0.004) - F2[7] * ext, tz = ez - F2[5] * (d.sightY + 0.004) - F2[8] * ext, lift = rp * 0.16;
      ox += (tx - ox) * aim; oy += (ty + wy + inY + lift - oy) * aim; oz += (tz - oz) * aim;
      // Never further out than the firing arm reaches with a trace of bend left in the elbow.
      const gr = d.grip, qx = P[N] + C[0] * CLAV_X + C[3] * CLAV_Y, qy = P[N + 1] + C[1] * CLAV_X + C[4] * CLAV_Y, qz = P[N + 2] + C[2] * CLAV_X + C[5] * CLAV_Y;
      for (let i = 0; i < 2; i++) {
        const ax = ox + W[0] * gr[0] + W[3] * gr[1] + W[6] * gr[2] - qx, ay = oy + W[1] * gr[0] + W[4] * gr[1] + W[7] * gr[2] - qy, az = oz + W[2] * gr[0] + W[5] * gr[1] + W[8] * gr[2] - qz;
        const far = Math.sqrt(ax * ax + ay * ay + az * az) - ARM * 0.985;
        if (far <= 0) break;
        ox += W[6] * far * 1.08; oy += W[7] * far * 1.08; oz += W[8] * far * 1.08;
      }
    }
    O[0] = ox; O[1] = oy; O[2] = oz;
    this.busyScene = scene ? 1 : 0;
  }

  /** Point given in the weapon, chest or pelvis frame -> world, into T. */
  _point(f, x, y, z) {
    const m = f === WPN ? this.W : f === CHE ? this.C : this.V, P = this.P, O = this.O;
    let ox, oy, oz;
    if (f === WPN) { ox = O[0]; oy = O[1]; oz = O[2]; } else { const o = f === CHE ? NEK * 3 : 0; ox = P[o]; oy = P[o + 1]; oz = P[o + 2]; }
    T[0] = ox + m[0] * x + m[3] * y + m[6] * z; T[1] = oy + m[1] * x + m[4] * y + m[7] * z; T[2] = oz + m[2] * x + m[5] * y + m[8] * z;
  }

  /** Hand on a keyed path; (gx,gy,gz) replaces the zero keys, i.e. where the hand normally holds the weapon. */
  _track(tr, t, gx, gy, gz) {
    let k = 0;
    while (k < tr.n - 2 && t >= tr.t[k + 1]) k++;
    const u = minJerk((t - tr.t[k]) / Math.max(1e-5, tr.t[k + 1] - tr.t[k])), p = tr.p, a = k * 3, b = a + 3, g = tr === STAB || tr === HURL || tr === PULL;
    if (g && tr.f[k] === WPN) this._point(WPN, gx, gy, gz); else this._point(tr.f[k], p[a], p[a + 1], p[a + 2]);
    const x = T[0], y = T[1], z = T[2];
    if (g && tr.f[k + 1] === WPN) this._point(WPN, gx, gy, gz); else this._point(tr.f[k + 1], p[b], p[b + 1], p[b + 2]);
    const dx = T[0] - x, dy = T[1] - y, dz = T[2] - z, C = this.C;
    // Hands travel on arcs that bow away from the chest.
    const arc = 4 * u * (1 - u) * Math.min(0.055, Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.16);
    T[0] = x + dx * u - C[6] * arc; T[1] = y + dy * u - C[7] * arc; T[2] = z + dz * u - C[8] * arc;
  }

  _partMotion(mo, t) {
    let k = 0;
    while (k < mo.n - 2 && t >= mo.t[k + 1]) k++;
    const u = smooth01((t - mo.t[k]) / Math.max(1e-5, mo.t[k + 1] - mo.t[k]));
    PM.a = mo.a[k] + (mo.a[k + 1] - mo.a[k]) * u; PM.b = mo.b[k] + (mo.b[k + 1] - mo.b[k]) * u; PM.m = mo.m[k];
  }

  _arms(dt, act, at, carry, ads, first) {
    const P = this.P, C = this.C, d = this.wd, long = d.long, lh = d.lh, gr = d.grip, HO = d.hold, back = d.back * ads;
    this.pa = this.pb = 0; this.pa2 = this.pb2 = 0; this.pam = this.pbm = ON; this.partsOn = false; this.propKind = 0; this.shellOn = false;
    let trL = null, trR = null, loose = false;
    if (act === 'reload' || act === 'cycle') {
      const set = act === 'reload' ? d.reload : d.cycle;
      trL = set.L; trR = set.R;
      if (set.A) { this._partMotion(set.A, at); this.pa = PM.a; this.pa2 = PM.b; this.pam = PM.m; }
      if (set.B) { this._partMotion(set.B, at); this.pb = PM.a; this.pb2 = PM.b; this.pbm = PM.m; }
      this.partsOn = this.pa !== 0 || this.pb !== 0 || this.pa2 !== 0 || this.pb2 !== 0 || this.pam !== ON;
      if (act === 'reload' && d.shell && d.style !== 'tube') this.shellOn = at > d.shell.from && at < d.shell.to;
    } else if (act === 'melee') { trR = STAB; this.propKind = at > 0.13 && at < 0.86 ? 1 : 0; } else if (act === 'throw') { trR = HURL; trL = PULL; this.propKind = at > 0.09 && at < 0.62 ? 2 : 0; }
    if (!this.partsOn && this.shotT < 0.075 && !this.far && d.partB && d.def.cycle === null && (d.partB.travel > 0) && d.style !== 'belt' && !d.partB.rot && this.near) {
      // The action flies back with the shot.
      this.pb = Math.sin(clamp01(this.shotT / 0.075) * PI) * 0.9; this.partsOn = true;
    }

    // Right hand
    if (trR) this._track(trR, at, gr[0], gr[1], gr[2]); else this._point(WPN, gr[0], gr[1], gr[2]);
    let rx = T[0], ry = T[1], rz = T[2];
    // Left hand
    if (act === 'reload' && d.style === 'tube') this._tube(at, lh);
    else if (trL) this._track(trL, at, long ? lh[0] : gr[0] - 0.03, long ? lh[1] : gr[1], long ? lh[2] : gr[2]);
    else if (act === 'draw') {
      this._point(WPN, lh[0], lh[1], lh[2]);
      const k = minJerk((at - 0.12) / 0.6), x = T[0], y = T[1], z = T[2];
      this._point(CHE, long ? -0.2 : -0.1, long ? -0.38 : -0.27, long ? -0.16 : -0.2);
      T[0] += (x - T[0]) * k; T[1] += (y - T[1]) * k; T[2] += (z - T[2]) * k; loose = true;
    } else {
      this._point(WPN, lh[0], lh[1], lh[2] + back);
      if (!long && carry > 0.01) {
        const x = T[0], y = T[1], z = T[2], c = -Math.cos(TAU * this.phase) * this.moveW, f = c > 0 ? c : 0;
        this._point(CHE, -0.19 + f * 0.1, -0.3 + f * 0.17 + Math.abs(c) * 0.02, -0.1 - c * 0.23);
        T[0] = x + (T[0] - x) * carry; T[1] = y + (T[1] - y) * carry; T[2] = z + (T[2] - z) * carry;
      }
    }
    let lx = T[0], ly = T[1], lz = T[2];
    if (this.climb > 0 && this.edge) {
      const w = smooth01(this.climb * 1.15), hx = this.ex - this.ec * 0.17, hz = this.ez + this.es * 0.17, hy = this.ey + 0.045;
      lx += (hx - lx) * w; ly += (hy - ly) * w; lz += (hz - lz) * w;
    }
    // Settle after a change of plan.
    const hl = this.hl, hr = this.hr;
    if (first) { hl.fill(0); hr.fill(0); } else if (this.changed) { this._rel(P, HAL, lx, ly, lz, hl); this._rel(P, HAR, rx, ry, rz, hr); }
    const fade = Math.exp(-15 * dt);
    for (let i = 0; i < 3; i++) { hl[i] *= fade; hr[i] *= fade; }
    lx += C[0] * hl[0] + C[3] * hl[1] + C[6] * hl[2]; ly += C[1] * hl[0] + C[4] * hl[1] + C[7] * hl[2]; lz += C[2] * hl[0] + C[5] * hl[1] + C[8] * hl[2];
    rx += C[0] * hr[0] + C[3] * hr[1] + C[6] * hr[2]; ry += C[1] * hr[0] + C[4] * hr[1] + C[7] * hr[2]; rz += C[2] * hr[0] + C[5] * hr[1] + C[8] * hr[2];

    const pump = long ? 0 : carry, set = Math.max(ads, this.hotW), eR = HO.eR, eL = HO.eL, fight = this.looseY * 1.6;
    this._arm(0, lx, ly, lz, lerp(lerp(-0.42, eL[0], set) + fight, -0.3, pump), lerp(lerp(-1, eL[1], set), -0.35, pump), lerp(lerp(0.12, eL[2], set), 0.95, pump), (act === 'none' || (act === 'cycle' && d.def.cycle === 'pump')) && (long || carry < 0.01) && this.climb === 0 ? lh : null);
    // How far the hand is from the place on the gun it settled for (sliding along the fore-end is no error).
    this.handErrL = loose || this.climb > 0 ? 0 : Math.hypot(P[HAL * 3] - T[0], P[HAL * 3 + 1] - T[1], P[HAL * 3 + 2] - T[2]);
    this._arm(1, rx, ry, rz, lerp(lerp(0.4, eR[0], set) + fight, 0.3, pump), lerp(lerp(-1, eR[1], set), -0.35, pump), lerp(lerp(0.3, eR[2], set), 0.95, pump), null);
    this._calm(dt, SHL, ELL, 2); this._calm(dt, SHR, ELR, 3); this.calmed = true;
    const g = HAR * 3;
    this.handErrR = Math.hypot(P[g] - rx, P[g + 1] - ry, P[g + 2] - rz);
    this._grips();
  }

  /** Where a hand is in the weapon frame, into U. */
  _inGun(j) {
    const P = this.P, W = this.W, O = this.O, x = P[j] - O[0], y = P[j + 1] - O[1], z = P[j + 2] - O[2];
    U[0] = x * W[0] + y * W[1] + z * W[2]; U[1] = x * W[3] + y * W[4] + z * W[5]; U[2] = x * W[6] + y * W[7] + z * W[8];
  }
  _grips() {
    const d = this.wd, lh = d.lh, mg = d.mg, gr = d.grip;
    this._inGun(HAL * 3);
    // Along a handguard the hand may sit anywhere; round a grip it has one place.
    const dz = d.LG.g[2] < -0.5 ? Math.max(0, Math.abs(U[2] - lh[2] - 0.1) - 0.16) : U[2] - lh[2];
    const near = 1 - smoothstep(0.02, 0.1, Math.hypot(U[0] - lh[0], U[1] - lh[1], dz)), mag = 1 - smoothstep(0.05, 0.17, Math.hypot(U[0] - mg[0], U[1] - mg[1], U[2] - mg[2]));
    this._hand(0, d.LG, near, mag);
    this._inGun(HAR * 3);
    this._hand(1, d.RG, 1 - smoothstep(0.02, 0.1, Math.hypot(U[0] - gr[0], U[1] - gr[1], U[2] - gr[2])), 0);
  }

  /** Turns a hand: as the grip wants it close to the gun, along the forearm with the thumb forward away from it. */
  _hand(i, hold, near, mag) {
    const P = this.P, W = this.W, C = this.C, F = this.hf, G = this.hg, e = (ELL + i) * 3, h = (HAL + i) * 3, o = i * 9, sg = i ? -1 : 1;
    let fx = P[h] - P[e], fy = P[h + 1] - P[e + 1], fz = P[h + 2] - P[e + 2], l = 1 / (Math.sqrt(fx * fx + fy * fy + fz * fz) + 1e-9);
    fx *= l; fy *= l; fz *= l;
    let yx = fx, yy = fy, yz = fz, nx = C[0] * sg - C[3] * 0.3, ny = C[1] * sg - C[4] * 0.3, nz = C[2] * sg - C[5] * 0.3;
    if (mag > 0.001) {
      // Magazine, bolt handle: knuckles forward, palm against the gun.
      yx += (W[0] * 0.2 - W[6] - yx) * mag; yy += (W[1] * 0.2 - W[7] - yy) * mag; yz += (W[2] * 0.2 - W[8] - yz) * mag;
      nx += (W[0] * sg - nx) * mag; ny += (W[1] * sg - ny) * mag; nz += (W[2] * sg - nz) * mag;
    }
    if (near > 0.001) {
      const y = hold.y, n = hold.n;
      yx += (W[0] * y[0] + W[3] * y[1] + W[6] * y[2] - yx) * near; yy += (W[1] * y[0] + W[4] * y[1] + W[7] * y[2] - yy) * near; yz += (W[2] * y[0] + W[5] * y[1] + W[8] * y[2] - yz) * near;
      nx += (W[0] * n[0] + W[3] * n[1] + W[6] * n[2] - nx) * near; ny += (W[1] * n[0] + W[4] * n[1] + W[7] * n[2] - ny) * near; nz += (W[2] * n[0] + W[5] * n[1] + W[8] * n[2] - nz) * near;
    }
    l = 1 / (Math.sqrt(yx * yx + yy * yy + yz * yz) + 1e-9); yx *= l; yy *= l; yz *= l;
    // A wrist bends only so far.
    const bend = 0.42 - (yx * fx + yy * fy + yz * fz);
    if (bend > 0) { const k = bend * 1.3; yx += fx * k; yy += fy * k; yz += fz * k; l = 1 / (Math.sqrt(yx * yx + yy * yy + yz * yz) + 1e-9); yx *= l; yy *= l; yz *= l; }
    let k = nx * yx + ny * yy + nz * yz; nx -= yx * k; ny -= yy * k; nz -= yz * k;
    l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 0.05) { nx = -F[o + 6]; ny = -F[o + 7]; nz = -F[o + 8]; k = nx * yx + ny * yy + nz * yz; nx -= yx * k; ny -= yy * k; nz -= yz * k; l = Math.sqrt(nx * nx + ny * ny + nz * nz) + 1e-9; }
    nx /= l; ny /= l; nz /= l;
    F[o + 3] = yx; F[o + 4] = yy; F[o + 5] = yz; F[o + 6] = -nx; F[o + 7] = -ny; F[o + 8] = -nz;
    F[o] = ny * yz - nz * yy; F[o + 1] = nz * yx - nx * yz; F[o + 2] = nx * yy - ny * yx;
    // Side of the index finger: X or -X, depending on the hand.
    const q = i * 3, m = i ? -1 : 1; G[q] = F[o] * m; G[q + 1] = F[o + 1] * m; G[q + 2] = F[o + 2] * m;
    this.hn[i] = near;
  }

  /** Offset from a target to where the hand still is, in the chest frame. */
  _rel(P, j, x, y, z, out) {
    const o = j * 3, C = this.C, s = this.state, q = this.Q;
    // The body moved during this frame; the hand is carried along with it.
    const dx = P[o] - x + (P[NEK * 3] - q[NEK * 3]), dy = P[o + 1] - y + (P[NEK * 3 + 1] - q[NEK * 3 + 1]), dz = P[o + 2] - z + (P[NEK * 3 + 2] - q[NEK * 3 + 2]);
    out[0] = dx * C[0] + dy * C[1] + dz * C[2]; out[1] = dx * C[3] + dy * C[4] + dz * C[5]; out[2] = dx * C[6] + dy * C[7] + dz * C[8];
    if (Math.abs(out[0]) + Math.abs(out[1]) + Math.abs(out[2]) > 2.5 || !s.visible) out.fill(0);
  }

  /** Tube loading: one round after the other from the pouch into the port. */
  _tube(at, lh) {
    const d = this.wd, r = d.def.reload;
    if (this.actRate > 0) {
      const n = Math.max(1, Math.round((1 / this.actRate - r.start - r.end) / r.shell)), dur = r.start + n * r.shell + r.end;
      this.tubeDur = this.tubeDur || dur;
      if (Math.abs(dur - this.tubeDur) > 0.2 && at < 0.3) this.tubeDur = dur;
    }
    const dur = this.tubeDur || r.start + 3 * r.shell + r.end, t = at * dur, n = Math.round((dur - r.start - r.end) / r.shell);
    const port = d.mg, x = (t - r.start) / r.shell, end = dur - r.end;
    let k;
    if (t >= end) {
      // Back to the pump.
      this._point(WPN, port[0], port[1] - 0.02, port[2] - 0.05); U.set(T); this._point(WPN, lh[0], lh[1], lh[2]); k = minJerk((t - end) / (r.end * 0.8));
      T[0] = U[0] + (T[0] - U[0]) * k; T[1] = U[1] + (T[1] - U[1]) * k; T[2] = U[2] + (T[2] - U[2]) * k;
      return;
    }
    const i = Math.max(0, Math.min(n - 1, Math.floor(x))), u = x - i;
    if (u < 0) {
      this._point(WPN, lh[0], lh[1], lh[2]); U.set(T); this._point(PLV, POUCH[0], POUCH[1], POUCH[2]); k = minJerk(t / Math.max(0.05, r.start - 0.03));
    } else if (u < 0.52) {
      this._point(PLV, POUCH[0], POUCH[1], POUCH[2]); U.set(T); this._point(WPN, port[0] - 0.01, port[1] - 0.05, port[2] + 0.07); k = minJerk((u - 0.06) / 0.44); this.shellOn = true;
    } else if (u < 0.74) {
      this._point(WPN, port[0] - 0.01, port[1] - 0.05, port[2] + 0.07); U.set(T); this._point(WPN, port[0], port[1] - 0.02, port[2] - 0.05); k = minJerk((u - 0.52) / 0.2); this.shellOn = u < 0.68;
    } else {
      this._point(WPN, port[0], port[1] - 0.02, port[2] - 0.05); U.set(T); k = minJerk((u - 0.74) / 0.26);
      if (i < n - 1) this._point(PLV, POUCH[0], POUCH[1], POUCH[2]); else this._point(WPN, port[0], port[1] - 0.02, port[2] - 0.05);
    }
    const C = this.C, arc = 4 * k * (1 - k) * 0.05;
    T[0] = U[0] + (T[0] - U[0]) * k - C[6] * arc; T[1] = U[1] + (T[1] - U[1]) * k - C[7] * arc; T[2] = U[2] + (T[2] - U[2]) * k - C[8] * arc;
  }

  /** Shoulder and elbow for a hand target. `slide`: hold point that may move back along the gun when out of reach. */
  _arm(i, x, y, z, px, py, pz, slide) {
    const P = this.P, C = this.C, sg = i ? 1 : -1, n = NEK * 3, sh = (SHL + i) * 3, el = (ELL + i) * 3, ha = (HAL + i) * 3;
    // The right shoulder comes up under the stock and gives with every shot; for a pistol both roll forward.
    const both = this.wd.long ? 0.25 : 1, su = CLAV_Y + (i ? this.shU : this.shU * both), sb = i ? this.shB : this.shB * both, sq = CLAV / Math.sqrt(CLAV_X * CLAV_X + su * su + sb * sb), sx = CLAV_X * sg * sq, sy = su * sq, sz = sb * sq;
    let cx = C[0] * sx + C[3] * sy + C[6] * sz, cy = C[1] * sx + C[4] * sy + C[7] * sz, cz = C[2] * sx + C[5] * sy + C[8] * sz;
    // The shoulder blade follows a reaching hand.
    let dx = x - P[n] - cx, dy = y - P[n + 1] - cy, dz = z - P[n + 2] - cz, l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const ex = clamp((l - ARM * 0.84) * 0.85, 0, 0.1);
    if (ex > 0) {
      cx += (dx / l) * ex; cy += (dy / l) * ex; cz += (dz / l) * ex;
      const k = CLAV / Math.sqrt(cx * cx + cy * cy + cz * cz); cx *= k; cy *= k; cz *= k;
      dx = x - P[n] - cx; dy = y - P[n + 1] - cy; dz = z - P[n + 2] - cz; l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    if (slide && l > ARM * 0.985) {
      const W = this.W, m = Math.min(0.24, (l - ARM * 0.985) * 1.35);
      x += W[6] * m; y += W[7] * m; z += W[8] * m;
    }
    T[0] = x; T[1] = y; T[2] = z;
    P[sh] = P[n] + cx; P[sh + 1] = P[n + 1] + cy; P[sh + 2] = P[n + 2] + cz;
    solveTwoBone(P[sh], P[sh + 1], P[sh + 2], x, y, z, UPPER, FORE, C[0] * px + C[3] * py + C[6] * pz, C[1] * px + C[4] * py + C[7] * pz, C[2] * px + C[5] * py + C[8] * pz, IK, 0);
    P[el] = IK[0]; P[el + 1] = IK[1]; P[el + 2] = IK[2]; P[ha] = IK[3]; P[ha + 1] = IK[4]; P[ha + 2] = IK[5];
  }

  // ------------------------------------------------------------------ scarf
  _scarfStep(dt, first) {
    const S = this.scarf, V = this.scarfV, P = this.P, C = this.C, n = NEK * 3, seg = 0.105;
    S[0] = P[n] + C[6] * 0.05 - C[0] * 0.03 + C[3] * 0.025; S[1] = P[n + 1] + C[7] * 0.05 - C[1] * 0.03 + C[4] * 0.025; S[2] = P[n + 2] + C[8] * 0.05 - C[2] * 0.03 + C[5] * 0.025;
    if (first) { for (let i = 1; i < 4; i++) { S[i * 3] = S[0] + C[6] * 0.03 * i; S[i * 3 + 1] = S[1] - seg * i; S[i * 3 + 2] = S[2] + C[8] * 0.03 * i; } V.fill(0); return; }
    const h = Math.min(dt, 0.04), drag = Math.exp(-5.5 * h), t = this.time;
    for (let i = 1; i < 4; i++) {
      const o = i * 3, q = o - 3, ox = S[o], oy = S[o + 1], oz = S[o + 2], gust = noise1(t * 1.7 + i * 0.4, 31) * 1.2;
      V[o] = V[o] * drag + C[0] * gust * h; V[o + 1] = (V[o + 1] - 7.5 * h) * drag; V[o + 2] = V[o + 2] * drag + C[2] * gust * h;
      let x = ox + V[o] * h, y = oy + V[o + 1] * h, z = oz + V[o + 2] * h;
      for (let r = 0; r < 2; r++) {
        // Keep it behind the back, then restore the length.
        const b = (x - P[n]) * C[6] + (y - P[n + 1]) * C[7] + (z - P[n + 2]) * C[8], w = 0.055 + 0.008 * i - b;
        if (w > 0) { x += C[6] * w; y += C[7] * w; z += C[8] * w; }
        const dx = x - S[q], dy = y - S[q + 1], dz = z - S[q + 2], l = seg / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9);
        x = S[q] + dx * l; y = S[q + 1] + dy * l; z = S[q + 2] + dz * l;
      }
      V[o] = clamp((x - ox) / h, -9, 9); V[o + 1] = clamp((y - oy) / h, -9, 9); V[o + 2] = clamp((z - oz) / h, -9, 9);
      S[o] = x; S[o + 1] = y; S[o + 2] = z;
    }
  }

  // ------------------------------------------------------------------ dead
  /** Frame spanned by the shoulders and the neck; always available from the particles. */
  _headBase(m) {
    const P = this.P, a = NEK * 3, b = HED * 3, l = SHL * 3, r = SHR * 3;
    let yx = P[b] - P[a], yy = P[b + 1] - P[a + 1], yz = P[b + 2] - P[a + 2], k = 1 / (Math.hypot(yx, yy, yz) + 1e-9); yx *= k; yy *= k; yz *= k;
    let xx = P[r] - P[l], xy = P[r + 1] - P[l + 1], xz = P[r + 2] - P[l + 2]; k = xx * yx + xy * yy + xz * yz; xx -= yx * k; xy -= yy * k; xz -= yz * k;
    k = Math.hypot(xx, xy, xz);
    if (k < 1e-4) { xx = 1; xy = xz = 0; } else { xx /= k; xy /= k; xz /= k; }
    m[0] = xx; m[1] = xy; m[2] = xz; m[3] = yx; m[4] = yy; m[5] = yz; m[6] = xy * yz - xz * yy; m[7] = xz * yx - xx * yz; m[8] = xx * yy - xy * yx;
  }

  _fallen(dt) {
    const world = this.sys.world, P = this.P, C = this.C;
    if (this.ragdoll.asleep && this.drop.asleep && this.settled) return false;
    this.time += dt;
    this.ragdoll.update(dt, world); this.ragdoll.sample(P);
    this._headBase(F1);
    const R = this.HR, H = this.H;
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) H[c * 3 + r] = F1[r] * R[c * 3] + F1[3 + r] * R[c * 3 + 1] + F1[6 + r] * R[c * 3 + 2];
    // Chest frame for the scarf.
    const l = SHL * 3, r = SHR * 3, n = NEK * 3, q = SP2 * 3;
    let yx = P[n] - P[q], yy = P[n + 1] - P[q + 1], yz = P[n + 2] - P[q + 2], k = 1 / (Math.hypot(yx, yy, yz) + 1e-9); yx *= k; yy *= k; yz *= k;
    let xx = P[r] - P[l], xy = P[r + 1] - P[l + 1], xz = P[r + 2] - P[l + 2]; k = xx * yx + xy * yy + xz * yz; xx -= yx * k; xy -= yy * k; xz -= yz * k;
    k = 1 / (Math.hypot(xx, xy, xz) + 1e-9); xx *= k; xy *= k; xz *= k;
    C[0] = xx; C[1] = xy; C[2] = xz; C[3] = yx; C[4] = yy; C[5] = yz; C[6] = xy * yz - xz * yy; C[7] = xz * yx - xx * yz; C[8] = xx * yy - xy * yx;
    if (this.drop.active) { this.drop.update(dt, world); this.drop.frame(this.W, this.O); }
    // Pelvis from the hips and the lumbar spine; the hands go limp along the forearms.
    const V = this.V, a = HIL * 3, b = HIR * 3;
    V[0] = P[b] - P[a]; V[1] = P[b + 1] - P[a + 1]; V[2] = P[b + 2] - P[a + 2];
    k = 1 / (Math.hypot(V[0], V[1], V[2]) + 1e-9); V[0] *= k; V[1] *= k; V[2] *= k;
    this._middle();
    this._hand(0, this.wd.LG, 0, 0); this._hand(1, this.wd.RG, 0, 0);
    this._scarfStep(dt, false);
    // The cloth may not sink into the floor the body lies on.
    if (world) {
      const y = this._deadFloor(world);
      for (let i = 1; i < 4; i++) if (this.scarf[i * 3 + 1] < y + 0.02) { this.scarf[i * 3 + 1] = y + 0.02; this.scarfV[i * 3] *= 0.8; this.scarfV[i * 3 + 1] = 0; this.scarfV[i * 3 + 2] *= 0.8; }
    }
    this.settled = this.ragdoll.asleep && (this.drop.asleep || !this.drop.active) && this.ragdoll.age > 1;
    return true;
  }
  _deadFloor(world) {
    const P = this.P, n = NEK * 3, h = world.floorBelow(P[n], P[n + 1], P[n + 2], 3);
    return h > -1e6 ? h : this.state.y;
  }

  // ------------------------------------------------------------------ output
  _equip() {
    const s = this.state;
    if (s.weapon === this.eqW && s.mods === this.eqM && s.sight === this.eqS && s.suppressor === this.eqQ) return;
    if (!WEAPONS[s.weapon]) { if (this.wd) return; s.weapon = 'szpak'; }
    this.eqW = s.weapon; this.eqM = s.mods; this.eqS = s.sight; this.eqQ = s.suppressor;
    const m = s.mods, at = fittings(m, s.sight, s.suppressor);
    this.wd = weaponData(s.weapon, at); this.geo = weaponGeometry(s.weapon, at);
    this.def = m && m.muzzle && m.grip && m.mag ? tunedDef(s.weapon, m) : WEAPONS[s.weapon];
    this.mesh.geometry = this.geo.full;
    if (this.geo.a) this.meshA.geometry = this.geo.a;
    if (this.geo.b) this.meshB.geometry = this.geo.b;
  }

  /** Writes a moving part of the gun: rotation about its pivot, then travel; or carried in the left hand. */
  _writePart(mesh, part, a, b, mode) {
    const W = this.W, O = this.O, e = mesh.matrix.elements, P = this.P;
    let x = 0, y = 0, z = 0, m = W;
    if (part.rot && a !== 0 || (b !== 0 && (part.rock || part.lift))) {
      let ax, ay, az, an;
      if (part.rot) { ax = part.axis[0]; ay = part.axis[1]; az = part.axis[2]; an = part.travel * a; } else if (part.rock) { ax = 1; ay = az = 0; an = part.rock * b; } else { ax = ay = 0; az = 1; an = part.lift * b; }
      const c = Math.cos(an), s = Math.sin(an), t = 1 - c, r = F1, q = part.pivot;
      r[0] = t * ax * ax + c; r[1] = t * ax * ay + s * az; r[2] = t * ax * az - s * ay; r[3] = t * ax * ay - s * az; r[4] = t * ay * ay + c; r[5] = t * ay * az + s * ax; r[6] = t * ax * az + s * ay; r[7] = t * ay * az - s * ax; r[8] = t * az * az + c;
      x = q[0] - r[0] * q[0] - r[3] * q[1] - r[6] * q[2]; y = q[1] - r[1] * q[0] - r[4] * q[1] - r[7] * q[2]; z = q[2] - r[2] * q[0] - r[5] * q[1] - r[8] * q[2];
      m = F2;
      for (let i = 0; i < 9; i += 3) for (let j = 0; j < 3; j++) m[i + j] = W[j] * r[i] + W[3 + j] * r[i + 1] + W[6 + j] * r[i + 2];
    }
    if (!part.rot) { x += part.axis[0] * part.travel * a; y += part.axis[1] * part.travel * a; z += part.axis[2] * part.travel * a; }
    e[0] = m[0]; e[1] = m[1]; e[2] = m[2]; e[4] = m[3]; e[5] = m[4]; e[6] = m[5]; e[8] = m[6]; e[9] = m[7]; e[10] = m[8];
    if (mode === HAND) {
      const g = this.wd.mg, h = HAL * 3;
      x = g[0]; y = g[1]; z = g[2];
      e[12] = P[h] - W[0] * x - W[3] * y - W[6] * z; e[13] = P[h + 1] - W[1] * x - W[4] * y - W[7] * z; e[14] = P[h + 2] - W[2] * x - W[5] * y - W[8] * z;
    } else { e[12] = O[0] + W[0] * x + W[3] * y + W[6] * z; e[13] = O[1] + W[1] * x + W[4] * y + W[7] * z; e[14] = O[2] + W[2] * x + W[5] * y + W[8] * z; }
    mesh.matrixWorldNeedsUpdate = true;
  }

  _write() {
    const sys = this.sys, I = sys.shapes, m = I.limb.arr, base = this.slot * LIMBS * 16, tm = I.taper.arr, tb = this.slot * TAPERS * 16, P = this.P, C = this.C, V = this.V, W = this.W, O = this.O, H = this.H, B = this.B, F = this.hf, G = this.hg, fit = this.outfit;
    const X0 = C[0], X1 = C[1], X2 = C[2], thick = this.ink, ink = thick * 0.0001;
    for (let i = 0; i < DRAW.length; i += 4) {
      const a = DRAW[i + 1] * 3, b = DRAW[i + 2] * 3;
      bone(m, base + DRAW[i] * 16, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], DRAW[i + 3] * ink, X0, X1, X2);
    }
    const a = NEK * 3, b = HED * 3, nx = P[b] - P[a], ny = P[b + 1] - P[a + 1], nz = P[b + 2] - P[a + 2], S = this.scarf;
    bone(m, base + L_NECK * 16, P[a], P[a + 1], P[a + 2], P[a] + nx * 0.6, P[a + 1] + ny * 0.6, P[a + 2] + nz * 0.6, 0.043, X0, X1, X2);
    // Clothes: both halves of the jacket, the vest over it.
    const one = this.slot * 16, two = this.slot * 32, fat = 1 + (thick - 1) * 0.25, slim = 0.92 * fat;
    place(I.chest.arr, one, C, 0, slim, 1, slim, P[a], P[a + 1], P[a + 2]);
    if (fit.vest && sys.tailored) place(I.vest.arr, one, C, 0, fat, 1, fat, P[a], P[a + 1], P[a + 2]);
    else if (fit.vest) place(I.vest.arr, one, C, 0, 1.06 * slim, 0.94, 1.13 * slim, P[a] - C[3] * 0.012, P[a + 1] - C[4] * 0.012, P[a + 2] - C[5] * 0.012);
    place(I.belly.arr, one, B, 0, slim, this.waist / 0.35, slim, P[0], P[1], P[2]);
    // Scarf in the player's colour: a wrap, a short end on the chest and a long one on the back.
    bone(m, base + L_SCARF * 16, P[a] + nx * 0.02, P[a + 1] + ny * 0.02, P[a + 2] + nz * 0.02, P[a] + nx * 0.24, P[a + 1] + ny * 0.24, P[a + 2] + nz * 0.24, 0.059 * (1 + 0.95 * this.far01), X0, X1, X2);
    // Far away the cloth is drawn broader: it is what tells people apart.
    const km = I.box.arr, kb = this.slot * KITS * 16, wide = 0.066 * (1 + 1.9 * this.far01), kx = P[a] - C[0] * 0.022 - C[6] * 0.052, ky = P[a + 1] - C[1] * 0.022 - C[7] * 0.052, kz = P[a + 2] - C[2] * 0.022 - C[8] * 0.052;
    ribbon(km, kb + K_CLOTH * 16, kx, ky, kz, kx - C[0] * 0.014 - C[3] * 0.15 - C[6] * 0.036, ky - C[1] * 0.014 - C[4] * 0.15 - C[7] * 0.036, kz - C[2] * 0.014 - C[5] * 0.15 - C[8] * 0.036, wide * 0.95, 0.02, X0, X1, X2);
    // Cloth never hangs flat: every length is turned a little further, so there is colour to see from any side.
    for (let i = 0; i < 3; i++) {
      const o = i * 3, u = CLOTH_TURN[i * 2], w = CLOTH_TURN[i * 2 + 1];
      ribbon(km, kb + (K_CLOTH + 1 + i) * 16, S[o], S[o + 1], S[o + 2], S[o + 3], S[o + 4], S[o + 5], wide * (1 + 0.06 * i), 0.018 * (1 + 1.8 * this.far01), C[0] * u + C[6] * w, C[1] * u + C[7] * w, C[2] * u + C[8] * w);
    }
    for (let i = 0; i < 2; i++) {
      const s = (SHL + i) * 3, e = (ELL + i) * 3, h = (HAL + i) * 3, o = i * 9, g = i * 3;
      // Sleeves; the forearm ends at the wrist, the hand has its own direction.
      const wx = P[h] - F[o + 3] * WRIST, wy = P[h + 1] - F[o + 4] * WRIST, wz = P[h + 2] - F[o + 5] * WRIST;
      bone(tm, tb + (T_UPPER + i) * 16, P[s], P[s + 1], P[s + 2], P[e], P[e + 1], P[e + 2], 0.0365 * thick, X0, X1, X2);
      bone(tm, tb + (T_FORE + i) * 16, P[e], P[e + 1], P[e + 2], wx, wy, wz, 0.031 * thick, X0, X1, X2);
      this._joint(m, base + (L_ELBOW + i) * 16, s, e, h, 0.006, 0.0325 * thick);
      // Armband.
      bone(m, base + (L_BAND + i) * 16, lerp(P[s], P[e], 0.38), lerp(P[s + 1], P[e + 1], 0.38), lerp(P[s + 2], P[e + 2], 0.38), lerp(P[s], P[e], 0.5), lerp(P[s + 1], P[e + 1], 0.5), lerp(P[s + 2], P[e + 2], 0.5), 0.0425 * thick * (1 + 0.45 * this.far01), X0, X1, X2);
      const hold = i ? this.wd.RG : this.wd.LG, w = this.hn[i], q = hold.thumb, zs = 1 + (hold.thick - 1) * w;
      place(I.hand.arr, two + i * 16, F, o, fat, fat, zs * fat, P[h] - F[o + 6] * 0.012, P[h + 1] - F[o + 7] * 0.012, P[h + 2] - F[o + 8] * 0.012);
      const y0 = lerp(0.0, q[0], w), g0 = lerp(0.036, q[1], w), n0 = lerp(0.002, q[2], w), y1 = lerp(0.036, q[3], w), g1 = lerp(0.044, q[4], w), n1 = lerp(0.022, q[5], w);
      bone(m, base + (L_THUMB + i) * 16, P[h] + F[o + 3] * y0 + G[g] * g0 - F[o + 6] * n0, P[h + 1] + F[o + 4] * y0 + G[g + 1] * g0 - F[o + 7] * n0, P[h + 2] + F[o + 5] * y0 + G[g + 2] * g0 - F[o + 8] * n0,
        P[h] + F[o + 3] * y1 + G[g] * g1 - F[o + 6] * n1, P[h + 1] + F[o + 4] * y1 + G[g + 1] * g1 - F[o + 7] * n1, P[h + 2] + F[o + 5] * y1 + G[g + 2] * g1 - F[o + 8] * n1, 0.0125 * thick, X0, X1, X2);
      // Legs: trouser, knee, shin, boot.
      const hi = (HIL + i) * 3, kn = (KNL + i) * 3, an = (ANL + i) * 3, he = (HEL + i) * 3, to = (TOL + i) * 3;
      bone(tm, tb + (T_THIGH + i) * 16, P[hi], P[hi + 1], P[hi + 2], P[kn], P[kn + 1], P[kn + 2], 0.046 * thick, X0, X1, X2);
      bone(tm, tb + (T_SHIN + i) * 16, P[kn], P[kn + 1], P[kn + 2], P[an], P[an + 1], P[an + 2], 0.0375 * thick, X0, X1, X2);
      this._joint(m, base + (L_KNEE + i) * 16, hi, kn, an, 0.008, 0.0385 * thick);
      this._boot(I.shoe.arr, two + i * 16, he, to, an, fat);
      // Two paper-white strokes for eyes.
      const ex = (i ? 0.035 : -0.035), ey = this.alive ? 0.006 : 0.0, ez = -0.0955, r = 0.016;
      const cx = P[b] + H[0] * ex + H[3] * ey + H[6] * ez, cy = P[b + 1] + H[1] * ex + H[4] * ey + H[7] * ez, cz = P[b + 2] + H[2] * ex + H[5] * ey + H[8] * ez;
      const bl = this.alive ? (frac(this.time * 0.23 + this.seed) > 0.985 ? 0.15 : 1) : 0.0, ux = H[3] * r * bl + H[0] * r * (1 - bl) * 0.8, uy = H[4] * r * bl + H[1] * r * (1 - bl) * 0.8, uz = H[5] * r * bl + H[2] * r * (1 - bl) * 0.8;
      bone(m, base + (L_EYE + i) * 16, cx - ux, cy - uy, cz - uz, cx + ux, cy + uy, cz + uz, 0.0115, H[0], H[1], H[2]);
    }
    // Head and what is worn on it.
    place(I.head.arr, one, H, 0, 0.098 * fat, 0.119 * fat, 0.105 * fat, P[b], P[b + 1], P[b + 2]);
    if (fit.hat === HAT_CAP) place(I.hat.arr, one, H, 0, fat, 1, fat, P[b], P[b + 1], P[b + 2]);
    else if (fit.hat === HAT_PEAK) place(I.cap.arr, one, H, 0, fat, 0.84, fat, P[b], P[b + 1], P[b + 2]);
    if (fit.hat === HAT_HOOD) place(I.hood.arr, one, H, 0, fat, 1, fat, P[b], P[b + 1], P[b + 2]);
    else if (fit.slack) place(I.hood.arr, one, C, 0, 0.86, 0.42, 0.72, P[a] + C[3] * 0.012 + C[6] * 0.058, P[a + 1] + C[4] * 0.012 + C[7] * 0.058, P[a + 2] + C[5] * 0.012 + C[8] * 0.058);
    // Pockets, pouches, cords, the peak of a cap.
    const kit = fit.kit;
    for (let i = 0; i < kit.length; i++) {
      if (sys.tailored && kit[i] === STRAP) continue;
      const t = kit[i], f = t[0] === 0 ? C : t[0] === 1 ? B : H, o = t[0] === 0 ? a : t[0] === 1 ? 0 : b, y = t[0] === 1 ? t[2] * this.waist / 0.35 : t[2];
      place(km, kb + i * 16, f, 0, t[4], t[5], t[6], P[o] + f[0] * t[1] + f[3] * y + f[6] * t[3], P[o + 1] + f[1] * t[1] + f[4] * y + f[7] * t[3], P[o + 2] + f[2] * t[1] + f[5] * y + f[8] * t[3]);
    }

    // Weapon
    const d = this.wd, moving = this.alive && this.partsOn, mesh = this.mesh, e = mesh.matrix.elements;
    mesh.geometry = moving ? this.geo.body : this.geo.full;
    e[0] = W[0]; e[1] = W[1]; e[2] = W[2]; e[4] = W[3]; e[5] = W[4]; e[6] = W[5]; e[8] = W[6]; e[9] = W[7]; e[10] = W[8]; e[12] = O[0]; e[13] = O[1]; e[14] = O[2];
    mesh.matrixWorldNeedsUpdate = true; mesh.visible = true;
    const va = moving && !!this.geo.a && this.pam !== GONE, vb = moving && !!this.geo.b;
    if (va) this._writePart(this.meshA, d.partA || STILL, this.pa, this.pa2, this.pam);
    if (vb) this._writePart(this.meshB, d.partB || STILL, this.pb, this.pb2, ON);
    this.meshA.visible = va; this.meshB.visible = vb;
    // Lamp glow at the muzzle, loose round in the hand.
    const z = this.geo.muzzleZ + 0.05, y = d.muzzle[1] - 0.045, lamp = this.state.light && this.alive;
    if (lamp) bone(m, base + L_LAMP * 16, O[0] + W[3] * y + W[6] * z, O[1] + W[4] * y + W[7] * z, O[2] + W[5] * y + W[8] * z, O[0] + W[3] * y + W[6] * (z - 0.03), O[1] + W[4] * y + W[7] * (z - 0.03), O[2] + W[5] * y + W[8] * (z - 0.03), 0.018, X0, X1, X2);
    else m.fill(0, base + L_LAMP * 16, base + L_LAMP * 16 + 16);
    if (this.alive && this.shellOn && d.shell) {
      const h = HAL * 3, l = d.shell.len, ox = P[h] + W[3] * 0.03, oy = P[h + 1] + W[4] * 0.03, oz = P[h + 2] + W[5] * 0.03;
      bone(m, base + L_PROP * 16, ox + W[6] * l * 0.5, oy + W[7] * l * 0.5, oz + W[8] * l * 0.5, ox - W[6] * l * 0.5, oy - W[7] * l * 0.5, oz - W[8] * l * 0.5, d.shell.r, X0, X1, X2);
    } else m.fill(0, base + L_PROP * 16, base + L_PROP * 16 + 16);
    // Pencil or grenade in the right hand.
    const kind = this.alive ? this.propKind : 0, prop = this.prop;
    if (kind) {
      const id = kind === 1 ? 'olowek' : (this.state.throwable in THROW ? this.state.throwable : 'frag');
      if (this.propId !== id) { this.propId = id; prop.geometry = weaponGeometry(id, BARE).full; }
      const p = prop.matrix.elements, h = HAR * 3;
      if (kind === 1) { const t = this.lastActT; euler(F1, this.state.yaw + 0.1, lerp(1.1, -0.06, smoothstep(0.18, 0.5, t)) - smoothstep(0.68, 0.86, t), 0); } else F1.set(C);
      p[0] = F1[0]; p[1] = F1[1]; p[2] = F1[2]; p[4] = F1[3]; p[5] = F1[4]; p[6] = F1[5]; p[8] = F1[6]; p[9] = F1[7]; p[10] = F1[8];
      p[12] = P[h] - (kind === 2 ? F1[6] * 0.035 : 0); p[13] = P[h + 1] + (kind === 2 ? 0.015 : 0); p[14] = P[h + 2] - (kind === 2 ? F1[8] * 0.035 : 0);
      prop.matrixWorldNeedsUpdate = true;
    }
    prop.visible = kind > 0;
    this._blob(V);
  }

  /** Cap of a knee or an elbow: a short stroke on the outside of the bend. */
  _joint(m, o, a, b, c, out, r) {
    const P = this.P;
    let x = P[b] - (P[a] + P[c]) * 0.5, y = P[b + 1] - (P[a + 1] + P[c + 1]) * 0.5, z = P[b + 2] - (P[a + 2] + P[c + 2]) * 0.5;
    const l = Math.sqrt(x * x + y * y + z * z), k = l > 1e-4 ? out * Math.min(1, l / 0.03) / l : 0;
    x = P[b] + x * k; y = P[b + 1] + y * k; z = P[b + 2] + z * k;
    const dx = (P[c] - P[a]) * 0.018, dy = (P[c + 1] - P[a + 1]) * 0.018, dz = (P[c + 2] - P[a + 2]) * 0.018;
    bone(m, o, x - dx, y - dy, z - dz, x + dx, y + dy, z + dz, r, this.C[0], this.C[1], this.C[2]);
  }

  /** Boot on the line from the heel to the toe, upright toward the ankle. */
  _boot(m, o, he, to, an, k) {
    const P = this.P;
    let fx = P[to] - P[he], fy = P[to + 1] - P[he + 1], fz = P[to + 2] - P[he + 2], l = 1 / (Math.sqrt(fx * fx + fy * fy + fz * fz) + 1e-9);
    fx *= l; fy *= l; fz *= l;
    let ux = P[an] - P[he], uy = P[an + 1] - P[he + 1], uz = P[an + 2] - P[he + 2];
    l = ux * fx + uy * fy + uz * fz; ux -= fx * l; uy -= fy * l; uz -= fz * l;
    l = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) + 1e-9); ux *= l; uy *= l; uz *= l;
    F1[0] = fy * uz - fz * uy; F1[1] = fz * ux - fx * uz; F1[2] = fx * uy - fy * ux; F1[3] = fx; F1[4] = fy; F1[5] = fz; F1[6] = ux; F1[7] = uy; F1[8] = uz;
    place(m, o, F1, 0, k, 1, k, P[he] - fx * HEEL_U, P[he + 1] - fy * HEEL_U, P[he + 2] - fz * HEEL_U);
  }

  _blob() {
    const g = this.sys.blobs.geometry.attributes, i = this.slot, s = this.state, P = this.P, world = this.sys.world;
    let x, z, y, size, op;
    if (this.alive) {
      x = (P[0] + P[NEK * 3]) * 0.5; z = (P[2] + P[NEK * 3 + 2]) * 0.5; y = s.y; size = lerp(0.86, 1.0, s.crouch); op = 0.5;
      if (this.air && world && !this.far) { const h = world.floorBelow(s.x, s.y, s.z, 4); if (h > -1e6) { y = h; const k = clamp01((s.y - h) / 2.5); op *= 1 - 0.7 * k; size *= 1 + 0.5 * k; } }
    } else { x = (P[0] + P[NEK * 3]) * 0.5; z = (P[2] + P[NEK * 3 + 2]) * 0.5; y = world ? this._deadFloor(world) : s.y; size = 1.35; op = 0.45; }
    const o = i * 4;
    g.iPos.array[o] = x; g.iPos.array[o + 1] = y + 0.008; g.iPos.array[o + 2] = z; g.iPos.array[o + 3] = size; g.iColor.array[o + 3] = op;
  }

  _hide() {
    if (!this.drawn) return;
    const sys = this.sys;
    for (let i = 0; i < sys.shapeList.length; i++) { const q = sys.shapeList[i], a = this.slot * q.per * 16; q.arr.fill(0, a, a + q.per * 16); }
    sys.blobs.geometry.attributes.iColor.array[this.slot * 4 + 3] = 0; sys.blobs.geometry.attributes.iPos.array[this.slot * 4 + 3] = 0;
    this.mesh.visible = this.meshA.visible = this.meshB.visible = this.prop.visible = false;
    this.drawn = false;
  }
}

const roll = () => rng.next();

/** Blends a weapon pose toward another one. */
function mix(p, w, a, b, c, d, e, f) {
  if (w <= 0) return;
  p[0] += (a - p[0]) * w; p[1] += (b - p[1]) * w; p[2] += (c - p[2]) * w; p[3] += (d - p[3]) * w; p[4] += (e - p[4]) * w; p[5] += (f - p[5]) * w;
}
const BARE = { sight: '', suppressor: false };
const CLOTH_TURN = [0.35, 0.62, 0.94].flatMap((a) => [Math.cos(a), Math.sin(a)]);
const STILL = { axis: [0, 0, 1], travel: 0, rot: false, lift: 0, rock: 0, pivot: [0, 0, 0] };
const THROW = { frag: 1, flash: 1, smoke: 1 };
const RH = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
const PARTS = ['head', 'torso', 'arm', 'leg'];
// Hit capsules: joints a, b, radius in mm, part, joint reported.
const RAY = [
  HED, HED, 145, 0, HED, NEK, HED, 70, 0, HED,
  PEL, SP1, 125, 1, PEL, SP1, SP2, 125, 1, SP1, SP2, NEK, 130, 1, SP2, SHL, SHR, 72, 1, NEK,
  SHL, ELL, 58, 2, ELL, SHR, ELR, 58, 2, ELR, ELL, HAL, 54, 2, HAL, ELR, HAR, 54, 2, HAR,
  HIL, KNL, 74, 3, KNL, HIR, KNR, 74, 3, KNR, KNL, ANL, 62, 3, ANL, KNR, ANR, 62, 3, ANR, HEL, TOL, 50, 3, ANL, HER, TOR, 50, 3, ANR,
];
// Plain capsules between two joints: slot, joints a, b, radius in 0.1 mm. The rest is drawn by _write.
const DRAW = [L_BACK, SP1, SP2, 560, L_BACK + 1, SP2, NEK, 480, L_CLAV, NEK, SHL, 390, L_CLAV + 1, NEK, SHR, 390, L_HIP, PEL, HIL, 470, L_HIP + 1, PEL, HIR, 470];

// =========================================================================================== the crowd
export class StickmanSystem {
  /** onFootstep(stickman, foot 0|1, x, y, z) is optional: called when a foot is planted. */
  constructor(scene, { max = 16, world = null, materials = MATERIALS } = {}) {
    this.scene = scene; this.max = max; this.world = world; this.onFootstep = null;
    this.group = new THREE.Group(); this.group.name = 'stickmen'; this.group.matrixAutoUpdate = false;
    scene.add(this.group);
    const mat = materials.sketchMaterial('instanced');
    this.weaponMaterial = materials.sketchMaterial('object');
    // One draw call per shape for the whole crowd. Small things do not cast their own shadow.
    const make = (name, geo, per, shadow = true) => {
      const n = max * per, mesh = new THREE.InstancedMesh(geo, mat, n);
      mesh.name = 'stickmen:' + name;
      mesh.instanceMatrix.array.fill(0); mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(0.2), 3);
      geo.setAttribute('aInstId', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
      mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; if (shadow) mesh.layers.enable(2); mesh.count = 0;
      this.group.add(mesh);
      return { mesh, per, arr: mesh.instanceMatrix.array };
    };
    const g = bodyShapes();
    this.shapes = {
      limb: make('limb', materials.limbGeometry(8, 3), LIMBS), taper: make('taper', taperGeometry(), TAPERS), chest: make('chest', g.chest, 1), vest: make('vest', g.vest, 1, false), belly: make('belly', g.belly, 1),
      head: make('head', new THREE.SphereGeometry(1, 18, 12), 1), cap: make('cap', g.cap, 1, false), hat: make('hat', g.hat, 1, false), hood: make('hood', g.hood, 1), hand: make('hand', g.hand, 2, false), shoe: make('shoe', g.shoe, 2, false), box: make('box', g.box, KITS, false),
    };
    this.shapeList = Object.values(this.shapes);
    this.blobs = new THREE.Mesh(materials.inkQuads(max), materials.inkMaterial({ mode: 'decal', shape: 'blob' }));
    this.blobs.frustumCulled = false; this.blobs.matrixAutoUpdate = false; this.blobs.renderOrder = -1;
    const q = this.blobs.geometry.attributes;
    for (let i = 0; i < max; i++) { q.iDir.setXYZW(i, 0, 1, 0, i * 1.7); q.iColor.setXYZW(i, 0.15, 0.15, 0.18, 0); q.iData.setXYZW(i, 0, frac(i * 0.37), 0, 0); }
    this.group.add(this.blobs);
    this.slots = new Array(max).fill(null); this.list = [];
    this.tables = [new SpringTable(), new SpringTable(), new SpringTable()]; this.frame = 0; this.dirtyId = true; this.tailored = false;
  }

  springs(dt) {
    const t = this.tables;
    if (t[0].dt === dt) return t[0];
    if (t[1].dt === dt) return t[1];
    const x = t[2]; t[2] = t[1]; t[1] = t[0]; t[0] = x;
    return x.prepare(dt);
  }

  /** Swaps in the sculpted boots, hats and vests once they are fetched. Whatever is missing keeps its plain shape. */
  async loadSculpted() {
    await loadParts();
    for (const [shape, part] of [['shoe', 'boot'], ['hat', 'hat'], ['vest', 'vest']]) {
      const g = partGeometry(part), mesh = this.shapes[shape].mesh, old = mesh.geometry;
      if (!g) continue;
      g.setAttribute('aInstId', old.attributes.aInstId); mesh.geometry = g; old.dispose(); if (part === 'vest') this.tailored = true;
    }
  }

  create({ color = '#c8402f', name = '' } = {}) {
    let slot = this.slots.indexOf(null);
    if (slot < 0) throw new Error('StickmanSystem: no free slot (max ' + this.max + ')');
    const s = new Stickman(this, slot, { name, group: this.group, outfit: outfitFor(name, color) });
    this.slots[slot] = s; this.list.push(s);
    this._paint(s, color);
    s._equip();
    this._count();
    return s;
  }
  _count() {
    const top = this._top();
    for (const q of this.shapeList) q.mesh.count = top * q.per;
    this.blobs.geometry.instanceCount = top;
  }
  _top() { let t = 0; for (let i = 0; i < this.max; i++) if (this.slots[i]) t = i + 1; return t; }

  /** Outlines between the pieces of one figure: all of them near by, only its contour far away. */
  _lines(s) {
    const base = 2 + s.slot * IDS;
    for (const [q, n, id, own] of s.pieces) q.mesh.geometry.attributes.aInstId.setX(n, base + (s.plain ? 0 : id) - own);
    for (const q of this.shapeList) q.mesh.geometry.attributes.aInstId.needsUpdate = true;
  }

  /** Graphite head and hands in worn, muted clothes; the player's colour only on the scarf and the armbands. */
  _paint(s, color) {
    const hex = new THREE.Color().set(color).getHex(THREE.SRGBColorSpace), c = [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255].map((v) => v + (1 - v) * 0.1);
    // Pencil and shade take a good part of the light away again.
    const f = s.outfit, [coat, legs, hat, boots] = f.cloth.map((k) => k.map((v) => v * 1.2)), sleeve = f.vest ? coat : coat.map((v) => v * 1.03);
    s.pieces = []; s.plain = false;
    // `id` keeps neighbouring pieces apart, so that each gets its own outline and its own direction of hatching.
    const dab = (shape, i, col, id, k = 1) => {
      const q = this.shapes[shape], n = s.slot * q.per + i, own = shape === 'limb' || shape === 'head' ? 1 : 0;
      q.mesh.instanceColor.setXYZ(n, col[0] * k, col[1] * k, col[2] * k); s.pieces.push([q, n, id, own]);
    };
    for (let i = 0; i < 2; i++) {
      dab('limb', L_BACK + i, coat, 0); dab('limb', L_CLAV + i, coat, 0); dab('limb', L_HIP + i, legs, 5); dab('limb', L_KNEE + i, legs, 6, 0.8); dab('limb', L_ELBOW + i, coat, 3, 0.86);
      dab('limb', L_THUMB + i, GRAPHITE, 11); dab('limb', L_BAND + i, c, 9, 0.94); dab('limb', L_EYE + i, [1, 1, 1], 12);
      dab('taper', T_UPPER + i, sleeve, 2); dab('taper', T_FORE + i, sleeve, 3, 0.96); dab('taper', T_THIGH + i, legs, 5); dab('taper', T_SHIN + i, legs, 6, 0.95);
      dab('hand', i, GRAPHITE, 11, 1.12); dab('shoe', i, boots, 7);
    }
    dab('limb', L_NECK, GRAPHITE, 9);
    dab('limb', L_SCARF, c, 8, 0.92);
    for (let i = 0; i < 4; i++) dab('box', K_CLOTH + i, c, i & 1 ? 8 : 9, i === 0 ? 1 : 0.94 - i * 0.03);
    dab('limb', L_LAMP, [1, 0.95, 0.7], 12); dab('limb', L_PROP, [0.74, 0.42, 0.26], 12);
    dab('chest', 0, coat, 0); dab('vest', 0, VEST, 6); dab('belly', 0, f.vest ? coat : coat, 0);
    dab('head', 0, GRAPHITE, 9); dab('cap', 0, hat, 10); dab('hat', 0, hat, 10); dab('hood', 0, coat, 10, 0.94);
    f.kit.forEach((t, i) => dab('box', i, t[0] === 2 ? hat : f.vest ? VEST : coat, t[0] === 2 ? 11 : 4 + (i & 1), t[7]));
    for (const q of this.shapeList) q.mesh.instanceColor.needsUpdate = true;
    this._lines(s);
  }

  remove(s) {
    if (!s || this.slots[s.slot] !== s) return;
    s._hide(); s.stale = true; s.alive = false;
    this.group.remove(s.mesh, s.meshA, s.meshB, s.prop);
    this.slots[s.slot] = null; this.list.splice(this.list.indexOf(s), 1);
    this._count();
    this._flush();
  }

  _flush() {
    for (let i = 0; i < this.shapeList.length; i++) this.shapeList[i].mesh.instanceMatrix.needsUpdate = true;
    this.blobs.geometry.attributes.iPos.needsUpdate = true; this.blobs.geometry.attributes.iColor.needsUpdate = true;
  }

  update(dt, camX = 0, camY = 0, camZ = 0) {
    dt = clamp(dt, 1e-4, 0.1);
    this.frame++;
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const s = list[i], st = s.state;
      if (!st.visible) { s._hide(); s.stale = true; s.fresh = true; s.skip = 0; continue; }
      const dx = st.x - camX, dy = st.y + 1 - camY, dz = st.z - camZ, d2 = dx * dx + dy * dy + dz * dz, far = d2 > FAR * FAR;
      if (far && !s.fresh && ((this.frame + s.slot) & 1)) { s.skip += dt; continue; }
      const h = Math.min(dt + s.skip, 0.1);
      s.skip = 0; s.near = d2 < 196;
      // Far away the pencil presses harder: strokes thinner than the outline would lose their colour.
      s.far01 = d2 < 100 ? 0 : clamp01((Math.sqrt(d2) - 10) / 22); s.ink = 1 + 0.5 * s.far01;
      // Beyond some 11 m the lines between the pieces of one person would only add up to a black blot.
      if (s.plain ? d2 < 100 : d2 > 132) { s.plain = !s.plain; this._lines(s); }
      s._equip();
      if (s.alive) { s._animate(h, this.springs(h), far); s.settled = false; } else if (!s._fallen(h) && s.drawn) continue;
      s._write(); s.drawn = true;
    }
    this._flush();
  }

  dispose() {
    while (this.list.length) this.remove(this.list[0]);
    this.scene.remove(this.group);
    for (const q of this.shapeList) { q.mesh.geometry.dispose(); q.mesh.dispose(); }
    this.blobs.geometry.dispose(); this.blobs.material.dispose();
  }
}

/** What is fitted to a gun, as the model builder wants it. Torch and laser are too small to be seen on others. */
function fittings(mods, sight, suppressor) {
  const at = { ...(mods || {}), sight, suppressor: !!suppressor, laser: false, light: false };
  if (!at.muzzle) at.muzzle = at.suppressor ? 'suppressor' : 'none';
  return at;
}
/** Prepares one weapon with its modifications (modsOf()), so that nobody has to wait for it in the middle of a match. */
export function preloadVariant(id, mods) {
  if (!WEAPONS[id]) return;
  const at = fittings(mods, mods.sight, mods.suppressor);
  weaponData(id, at); weaponGeometry(id, at);
}

/** Builds hand tracks and split meshes up front (loading screen). */
export function preloadStickmen(sights = ['iron', 'dot', 'holo', 'scope']) {
  for (const id in WEAPONS) {
    for (const s of WEAPONS[id].sights) if (sights.includes(s)) { const at = { sight: s, suppressor: false, muzzle: 'none', grip: 'none', mag: 'std' }; weaponData(id, at); weaponGeometry(id, at); }
  }
  weaponGeometry('olowek', BARE); weaponGeometry('frag', BARE); weaponGeometry('flash', BARE); weaponGeometry('smoke', BARE);
}
