// Shared allocation-free math helpers. Units: metres, radians, seconds.

export const PI = Math.PI;
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => clamp01((v - a) / (b - a));
export const smooth01 = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
export const smoothstep = (a, b, v) => smooth01((v - a) / (b - a));
export const easeOutCubic = (t) => { t = 1 - clamp01(t); return 1 - t * t * t; };
export const easeInCubic = (t) => { t = clamp01(t); return t * t * t; };
export const easeInOut = (t) => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
export const easeOutBack = (t) => { t = clamp01(t) - 1; return 1 + 2.70158 * t * t * t + 1.70158 * t * t; };
/** Minimum-jerk profile: how real hands travel between two rest points. */
export const minJerk = (t) => { t = clamp01(t); return t * t * t * (10 + t * (-15 + 6 * t)); };
/** Frame-rate independent exponential approach. `rate` in 1/s. */
export const damp = (a, b, rate, dt) => b + (a - b) * Math.exp(-rate * dt);
export const wrapAngle = (a) => { a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; };
export const dampAngle = (a, b, rate, dt) => a + wrapAngle(b - a) * (1 - Math.exp(-rate * dt));
export const approach = (a, b, step) => (a < b ? Math.min(a + step, b) : Math.max(a - step, b));

/** Deterministic RNG (mulberry32). */
export class Rng {
  constructor(seed = 1) { this.s = seed >>> 0; }
  next() {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a, b) { return a + (b - a) * this.next(); }
  int(a, b) { return Math.floor(this.range(a, b + 1)); }
  sign() { return this.next() < 0.5 ? -1 : 1; }
  pick(arr) { return arr[Math.floor(this.next() * arr.length)]; }
  gauss() {
    const u = Math.max(1e-9, this.next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * this.next());
  }
}
export const rng = new Rng((Math.random() * 2 ** 32) >>> 0);

const NOISE = new Float32Array(512);
{ const r = new Rng(9157); for (let i = 0; i < 512; i++) NOISE[i] = r.next() * 2 - 1; }
/** Smooth 1D value noise in -1..1. Use different `lane` integers for independent channels. */
export function noise1(x, lane = 0) {
  const i = Math.floor(x);
  const f = x - i;
  const o = lane * 37;
  const a = NOISE[(i + o) & 511];
  const b = NOISE[(i + 1 + o) & 511];
  return a + (b - a) * f * f * f * (10 + f * (-15 + 6 * f));
}
export const fbm1 = (x, lane = 0) =>
  noise1(x, lane) * 0.6 + noise1(x * 2.13 + 7.7, lane + 3) * 0.28 + noise1(x * 4.41 + 3.1, lane + 5) * 0.12;

/**
 * Damped spring with an exact closed-form step: unconditionally stable at any dt.
 * `freq` in Hz, `zeta` damping ratio (<1 overshoots, 1 critical).
 */
export class Spring {
  constructor(freq = 6, zeta = 0.6, value = 0) {
    this.freq = freq; this.zeta = zeta;
    this.x = value; this.v = 0; this.target = value;
  }
  set(value) { this.x = value; this.v = 0; this.target = value; }
  /** Adds velocity (units per second). */
  kick(dv) { this.v += dv; }
  step(dt, target = this.target) {
    this.target = target;
    const w = TAU * this.freq;
    const z = this.zeta;
    const d = this.x - target;
    if (z < 0.9999) {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt);
      const c = Math.cos(wd * dt);
      const s = Math.sin(wd * dt);
      const b = (this.v + z * w * d) / wd;
      this.x = target + e * (d * c + b * s);
      this.v = e * (this.v * c - ((z * w * this.v + w * w * d) / wd) * s);
    } else {
      const e = Math.exp(-w * dt);
      const b = this.v + w * d;
      this.x = target + (d + b * dt) * e;
      this.v = (this.v - w * b * dt) * e;
    }
    return this.x;
  }
}

export class Spring3 {
  constructor(freq = 6, zeta = 0.6) {
    this.a = new Spring(freq, zeta); this.b = new Spring(freq, zeta); this.c = new Spring(freq, zeta);
  }
  get x() { return this.a.x; }
  get y() { return this.b.x; }
  get z() { return this.c.x; }
  tune(freq, zeta) {
    this.a.freq = this.b.freq = this.c.freq = freq;
    this.a.zeta = this.b.zeta = this.c.zeta = zeta;
  }
  set(x, y, z) { this.a.set(x); this.b.set(y); this.c.set(z); }
  kick(x, y, z) { this.a.v += x; this.b.v += y; this.c.v += z; }
  step(dt, x = 0, y = 0, z = 0) { this.a.step(dt, x); this.b.step(dt, y); this.c.step(dt, z); }
}

/**
 * Two-bone IK. Finds the middle joint for root->target with bone lengths l1, l2,
 * bending toward the pole direction. Writes the joint and the (reach-clamped) end.
 * out: Float32Array/array, writes 6 numbers at `o`: joint xyz, end xyz.
 */
export function solveTwoBone(rx, ry, rz, tx, ty, tz, l1, l2, px, py, pz, out, o = 0) {
  let dx = tx - rx, dy = ty - ry, dz = tz - rz;
  let d = Math.hypot(dx, dy, dz);
  if (d < 1e-5) { dx = 0; dy = -1; dz = 0; d = 1e-5; } else { dx /= d; dy /= d; dz /= d; }
  const reach = clamp(d, Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.9995);
  const a = (l1 * l1 - l2 * l2 + reach * reach) / (2 * reach);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  // Pole made perpendicular to the limb axis.
  let k = px * dx + py * dy + pz * dz;
  let qx = px - dx * k, qy = py - dy * k, qz = pz - dz * k;
  let q = Math.hypot(qx, qy, qz);
  if (q < 1e-4) {
    // Degenerate pole: any perpendicular will do.
    if (Math.abs(dy) < 0.9) { k = dy; qx = -dx * k; qy = 1 - dy * k; qz = -dz * k; }
    else { k = dx; qx = 1 - dx * k; qy = -dy * k; qz = -dz * k; }
    q = Math.hypot(qx, qy, qz);
  }
  qx /= q; qy /= q; qz /= q;
  out[o] = rx + dx * a + qx * h;
  out[o + 1] = ry + dy * a + qy * h;
  out[o + 2] = rz + dz * a + qz * h;
  out[o + 3] = rx + dx * reach;
  out[o + 4] = ry + dy * reach;
  out[o + 5] = rz + dz * reach;
  return out;
}

/** Closest-approach test of a ray against a capsule. Returns t along the ray, or -1. */
export function rayCapsule(ox, oy, oz, dx, dy, dz, ax, ay, az, bx, by, bz, r) {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const oax = ox - ax, oay = oy - ay, oaz = oz - az;
  const baba = bax * bax + bay * bay + baz * baz;
  const bard = bax * dx + bay * dy + baz * dz;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = dx * oax + dy * oay + dz * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  const a = baba - bard * bard;
  let b = baba * rdoa - baoa * bard;
  let c = baba * oaoa - baoa * baoa - r * r * baba;
  if (a > 1e-9) {
    const h = b * b - a * c;
    if (h >= 0) {
      const t = (-b - Math.sqrt(h)) / a;
      const y = baoa + t * bard;
      if (y > 0 && y < baba) return t >= 0 ? t : -1;
    }
  }
  // Caps.
  let best = -1;
  for (let i = 0; i < 2; i++) {
    const cx = i ? ox - bx : oax, cy = i ? oy - by : oay, cz = i ? oz - bz : oaz;
    b = dx * cx + dy * cy + dz * cz;
    c = cx * cx + cy * cy + cz * cz - r * r;
    const h = b * b - c;
    if (h > 0) {
      const t = -b - Math.sqrt(h);
      if (t >= 0 && (best < 0 || t < best)) best = t;
    }
  }
  return best;
}

/** Forward vector for yaw/pitch (yaw 0 = -Z, +yaw turns left, +pitch looks up). */
export function dirFromAngles(yaw, pitch, out) {
  const c = Math.cos(pitch);
  out.x = -Math.sin(yaw) * c; out.y = Math.sin(pitch); out.z = -Math.cos(yaw) * c;
  return out;
}
export const yawFromDir = (x, z) => Math.atan2(-x, -z);
export const pitchFromDir = (x, y, z) => Math.atan2(y, Math.hypot(x, z));
