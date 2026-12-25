// Thrown items: real arcs, sweeps against the world, spin, friction, a fuse.
//
// The flight runs in fixed steps of 1/120 s with a random generator seeded by the throw itself, so every machine in a
// match that receives the same position and velocity sees the same bounces at any frame rate. What is drawn is
// interpolated between two steps.
//
//   throwItem(type, pos, vel, owner, fuseLeft)   type: 'frag' | 'flash' | 'smoke'
//   onDetonate(type, x, y, z, owner)             called once when the fuse has burnt down
//   update(dt), clear(), count
// A smoke canister stays where it lies for as long as it smokes, a spent flash for a few seconds.

import * as THREE from 'three';
import { Rng, clamp01, lerp, smoothstep } from '../core/math.js';
import { sketchMaterial } from '../render/materials.js';
import { getWeaponModel } from '../weapons/models.js';
import { THROWABLES } from '../weapons/defs.js';
import { Tumbler } from './fx.js';

const STEP = 1 / 120;
const SLOTS = 14;
const GRAVITY = 9.81;
const SPENT = { frag: 0, flash: 5, smoke: 13 };
const TYPES = ['frag', 'flash', 'smoke'];
// Radius and half length of the capsule each item rolls on.
const BODY = {
  frag: { r: 0.030, half: 0.012, bounce: 0.38, roll: 1.5 },
  flash: { r: 0.025, half: 0.026, bounce: 0.42, roll: 1.25 },
  smoke: { r: 0.028, half: 0.030, bounce: 0.34, roll: 1.35 },
};
const TINT = { frag: [0.40, 0.47, 0.29], flash: [0.70, 0.71, 0.74], smoke: [0.62, 0.58, 0.72] };

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _a = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
const seedView = new DataView(new ArrayBuffer(24));

/** Same numbers in, same seed out, on every machine. */
function seedOf(pos, vel) {
  seedView.setFloat32(0, pos.x); seedView.setFloat32(4, pos.y); seedView.setFloat32(8, pos.z);
  seedView.setFloat32(12, vel.x); seedView.setFloat32(16, vel.y); seedView.setFloat32(20, vel.z);
  let h = 2166136261;
  for (let i = 0; i < 24; i++) h = Math.imul(h ^ seedView.getUint8(i), 16777619);
  return h >>> 0;
}

function fallbackGeometry(type) {
  const b = BODY[type], g = new THREE.CapsuleGeometry(b.r, b.half * 2, 4, 12), n = g.attributes.position.count, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set(TINT[type], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

function itemGeometry(type) {
  try {
    const p = getWeaponModel(type).parts.body;
    if (p && p.geometry && p.geometry.attributes.position.count > 0) return p.geometry;
  } catch { /* the model is missing: draw a plain one */ }
  return fallbackGeometry(type);
}

export class Projectiles {
  constructor({ scene, world, fx = null, audio = null }) {
    this.scene = scene; this.world = world; this.fx = fx; this.audio = audio;
    this.onDetonate = () => {};
    this.geometry = { frag: itemGeometry('frag'), flash: itemGeometry('flash'), smoke: itemGeometry('smoke') };
    this.list = [];
    const material = sketchMaterial('object');
    for (let i = 0; i < SLOTS; i++) {
      // The first three slots carry one of each kind, so that warm-up uploads all of them.
      const mesh = new THREE.Mesh(this.geometry[TYPES[i % 3]], material);
      mesh.matrixAutoUpdate = false; mesh.visible = false; mesh.layers.enable(2); mesh.userData.noShadow = true;
      scene.add(mesh);
      const body = new Tumbler();
      body.rng = new Rng(1);
      this.list.push({ on: false, spent: false, type: 'frag', owner: null, fuse: 0, left: 0, acc: 0, trail: 0, sounds: 0, soundT: 0, mesh, body,
        px: 0, py: 0, pz: 0, ax: 0, ay: 0, az: 0, aw: 1 });
    }
    this.count = 0;
  }

  throwItem(type, pos, vel, owner = null, fuseLeft = undefined) {
    const def = THROWABLES[type];
    if (!def) return false;
    let s = null;
    for (let i = 0; i < SLOTS && !s; i++) if (!this.list[i].on) s = this.list[i];
    // Full: give up a spent canister first, otherwise the item closest to its end.
    for (let i = 0; i < SLOTS && !s; i++) if (this.list[i].spent) s = this.list[i];
    if (!s) { s = this.list[0]; for (let i = 1; i < SLOTS; i++) if (this.list[i].fuse < s.fuse) s = this.list[i]; this._detonate(s); }
    const f = fuseLeft === undefined || !Number.isFinite(fuseLeft) ? def.fuse : Math.max(0, fuseLeft);
    s.on = true; s.spent = false; s.type = type; s.owner = owner; s.fuse = f; s.left = 0; s.acc = 0; s.trail = 0.06; s.sounds = 0; s.soundT = 9;
    s.mesh.geometry = this.geometry[type];
    const b = s.body, k = BODY[type], r = b.rng;
    r.s = seedOf(pos, vel);
    b.shape(k.r, k.half, { bounce: k.bounce, roll: k.roll, spin: 26 }).start(pos.x, pos.y, pos.z, vel.x, vel.y, vel.z);
    // It leaves the fingers turning end over end about the axis across the throw, with a little wobble.
    const h = Math.hypot(vel.x, vel.z) || 1, w = 5 + Math.min(9, Math.hypot(vel.x, vel.y, vel.z) * 0.6);
    b.qx = r.range(-0.25, 0.25); b.qy = r.range(-0.5, 0.5); b.qz = r.range(-0.25, 0.25); b.qw = 1;
    const l = 1 / Math.sqrt(b.qx * b.qx + b.qy * b.qy + b.qz * b.qz + 1);
    b.qx *= l; b.qy *= l; b.qz *= l; b.qw = l;
    b.wx = (vel.z / h) * w + r.range(-2, 2); b.wy = r.range(-3, 3); b.wz = (-vel.x / h) * w + r.range(-2, 2);
    this._keep(s);
    this._pose(s, 1);
    s.mesh.visible = true;
    return true;
  }

  _keep(s) {
    const b = s.body;
    s.px = b.x; s.py = b.y; s.pz = b.z; s.ax = b.qx; s.ay = b.qy; s.az = b.qz; s.aw = b.qw;
  }
  _pose(s, k) {
    const b = s.body;
    _a.set(s.ax, s.ay, s.az, s.aw); _q.set(b.qx, b.qy, b.qz, b.qw);
    s.mesh.matrix.compose(_p.set(lerp(s.px, b.x, k), lerp(s.py, b.y, k), lerp(s.pz, b.z, k)), _a.slerp(_q, k), _one);
    s.mesh.matrixWorldNeedsUpdate = true;
  }

  _detonate(s) {
    const b = s.body, x = b.x, y = b.y, z = b.z, keep = SPENT[s.type];
    s.fuse = 0;
    if (keep > 0) { s.spent = true; s.left = keep; } else { s.on = false; s.mesh.visible = false; }
    this.onDetonate(s.type, x, y, z, s.owner);
  }

  update(dt) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.25);
    let n = 0;
    for (let i = 0; i < SLOTS; i++) {
      const s = this.list[i], b = s.body;
      if (!s.on) continue;
      s.acc += dt; s.soundT += dt;
      while (s.on && s.acc >= STEP) {
        s.acc -= STEP;
        this._keep(s);
        const hard = b.step(this.world, STEP, GRAVITY);
        if (hard > 0.7) this._knock(s, hard);
        if (s.spent) { s.left -= STEP; if (s.left <= 0) { s.on = false; s.mesh.visible = false; } } else {
          s.fuse -= STEP;
          if (s.fuse <= 1e-9) this._detonate(s);
        }
      }
      if (b.y < -100) { s.on = false; s.mesh.visible = false; }
      if (!s.on) continue;
      n++;
      const k = clamp01(s.acc / STEP);
      this._pose(s, k);
      this._around(s, dt);
    }
    this.count = n;
  }

  /** Clack on every real bounce, with the ring of the surface on the first ones. */
  _knock(s, v) {
    const b = s.body;
    if (this.audio && s.soundT > 0.05 && s.sounds < 7) {
      s.soundT = 0;
      this.audio.foley('magTap', Math.min(1.7, 0.35 + v * 0.17), b);
      if (s.sounds < 2) this.audio.shell(b.mat, b.x, b.y, b.z, 'shotgun');
      s.sounds++;
    }
    if (this.fx && v > 3) this.fx.puff(b.x, b.floor > b.y - 0.1 ? b.floor + 0.02 : b.y, b.z, 0.1 + 0.02 * Math.min(v, 8), 0.4);
  }

  /** Contact shadow and the thread of smoke from the fuse. */
  _around(s, dt) {
    const fx = this.fx, b = s.body;
    if (!fx) return;
    if (!b.asleep || s.type === 'smoke' || !s.spent) {
      const floor = b.grounded ? b.floor : this.world.floorBelow(b.x, b.y, b.z, 2.2);
      if (floor > -1e8) { const h = b.y - floor; fx.shadow(b.x, floor, b.z, 0.13 + 0.09 * h, 0.75 * (1 - smoothstep(0, 2.2, h))); }
    }
    if (s.spent && s.type !== 'smoke') return;
    s.trail -= dt;
    if (s.trail > 0) return;
    s.trail = s.spent ? 0.11 : 0.055;
    if (s.spent) { if (s.left > 3) fx.wisp(b.x, b.y + 0.05, b.z, 0.4, 0.8); } else fx.wisp(b.x, b.y, b.z, 0.09, 0.42);
  }

  clear() {
    for (let i = 0; i < SLOTS; i++) { const s = this.list[i]; s.on = false; s.spent = false; s.mesh.visible = false; }
    this.count = 0;
  }

  dispose() { for (const s of this.list) this.scene.remove(s.mesh); }
}
