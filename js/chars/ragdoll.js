// Verlet bodies for GRAFIT: a falling pencil figure and the weapon it lets go of.
//
// - Fixed 60 Hz step with interpolation, so the result does not depend on the frame rate.
// - Every joint of the animated skeleton is a particle: the body starts from the exact drawn pose and speed.
// - Muscle tone (distances of the last living pose) fades within half a second, legs and trunk at their own pace, so
//   people buckle, topple or drop instead of turning into string at once.
// - The solver may never add energy: whatever the constraints do, a body only moves with the speed it had plus
//   what gravity gave it. That is what keeps folded, wedged or wall-bound poses from kicking.
// - Every fall has its own resting posture (a bent knee, spread arms), pulled in weakly on the way down.
// - Knees and elbows bend one way, the spine and the neck are stiff, feet cannot fold through the shins.
// - Nothing is allocated after construction.

import { clamp, clamp01 } from '../core/math.js';

// Joint indices of the skeleton, shared with stickman.js.
export const PEL = 0, SP1 = 1, SP2 = 2, NEK = 3, HED = 4, SHL = 5, SHR = 6, ELL = 7, ELR = 8, HAL = 9, HAR = 10,
  HIL = 11, HIR = 12, KNL = 13, KNR = 14, ANL = 15, ANR = 16, HEL = 17, HER = 18, TOL = 19, TOR = 20;
export const JOINTS = 21;

const H = 1 / 60;
const GRAVITY = 9.81 * H * H;
const ITER = 9;
const VMAX = 9 * H;                 // metres per step
const MAX_BOX = 96;

//               pel  sp1  sp2  nek  hed  sh   sh   el   el   ha   ha   hi   hi   kn   kn   an   an   he   he   to   to
const INV_MASS = [0.45, 0.5, 0.5, 0.6, 0.7, 0.8, 0.8, 1.2, 1.2, 1.7, 1.7, 0.6, 0.6, 1.0, 1.0, 1.5, 1.5, 2.0, 2.0, 2.0, 2.0];
const RADIUS = [0.075, 0.07, 0.075, 0.05, 0.125, 0.045, 0.045, 0.036, 0.036, 0.038, 0.038, 0.05, 0.05, 0.042, 0.042, 0.036, 0.036, 0.03, 0.03, 0.03, 0.03];

// Rigid links: always exactly as long as in the living pose.
const BONES = [
  PEL, SP1, SP1, SP2, SP2, NEK, NEK, HED, NEK, SHL, NEK, SHR, SHL, ELL, SHR, ELR, ELL, HAL, ELR, HAR,
  PEL, HIL, PEL, HIR, HIL, KNL, HIR, KNR, KNL, ANL, KNR, ANR,
  ANL, HEL, ANR, HER, ANL, TOL, ANR, TOR, HEL, TOL, HER, TOR,
  HIL, HIR, SP1, HIL, SP1, HIR, SHL, SHR, SP2, SHL, SP2, SHR,
];
// Pairs that keep their distance while the muscles still work.
const TONE = [HIL, ANL, HIR, ANR, KNL, KNR, NEK, KNL, NEK, KNR, HED, PEL, SHL, HAL, SHR, HAR, HAL, SP1, HAR, SP1];
const TONE_LEGS = 5;                // the first so many belong to the legs
// Resting posture: i, j; the wanted range is drawn anew for each fall.
const REST = [HIL, ANL, HIR, ANR, ANL, ANR, KNL, KNR, HAL, PEL, HAR, PEL, ELL, SP1, ELR, SP1, HAL, SHL, HAR, SHR];
// Limbs that also touch the world with their middle.
const MIDS = [HIL, KNL, HIR, KNR, KNL, ANL, KNR, ANR, SHL, ELL, SHR, ELR, ELL, HAL, ELR, HAR, PEL, SP2];
// Ranges in metres: i, j, min, max.
const LIMITS = [
  PEL, SP2, 0.325, 9, SP1, NEK, 0.325, 9, PEL, NEK, 0.44, 9, SP2, HED, 0.325, 9, SP1, HED, 0.44, 9,
  HED, SHL, 0.17, 0.33, HED, SHR, 0.17, 0.33,
  SHL, HIR, 0.40, 0.60, SHR, HIL, 0.40, 0.60, SHL, HIL, 0.36, 0.58, SHR, HIR, 0.36, 0.58,
  HIL, ANL, 0.30, 9, HIR, ANR, 0.30, 9, SHL, HAL, 0.14, 9, SHR, HAR, 0.14, 9,
  KNL, TOL, 0.446, 0.577, KNR, TOR, 0.446, 0.577,
  KNL, KNR, 0.085, 0.78, ANL, ANR, 0.075, 9, KNL, ANR, 0.075, 9, KNR, ANL, 0.075, 9,
  NEK, KNL, 0.26, 9, NEK, KNR, 0.26, 9, HED, KNL, 0.20, 9, HED, KNR, 0.20, 9,
  HAL, SP1, 0.12, 9, HAR, SP1, 0.12, 9, ELL, SP1, 0.13, 9, ELR, SP1, 0.13, 9, HAL, SP2, 0.12, 9, HAR, SP2, 0.12, 9,
  HAL, HED, 0.17, 9, HAR, HED, 0.17, 9,
];

const NB = BONES.length / 2, NT = TONE.length / 2, NL = LIMITS.length / 4, NR = REST.length / 2;

/** Boxes near a point, copied out of the World so that the solver touches one small flat array. */
class NearBoxes {
  constructor() {
    this.b = new Float64Array(MAX_BOX * 6);
    this.n = 0; this.cx = 1e9; this.cy = 1e9; this.cz = 1e9;
  }
  reset() { this.cx = 1e9; }
  refresh(world, x, y, z) {
    const dx = x - this.cx, dy = y - this.cy, dz = z - this.cz;
    if (dx * dx + dy * dy + dz * dz < 0.8) return;
    this.cx = x; this.cy = y; this.cz = z; this.n = 0;
    if (!world || !world.box) return;
    const src = world.box, flags = world.flags, out = this.b, R = 2.9;
    let n = 0;
    for (let i = 0, k = 0, c = world.count; i < c && n < MAX_BOX; i++, k += 6) {
      if ((flags[i] & 1) === 0) continue;
      if (src[k] > x + R || src[k + 3] < x - R || src[k + 1] > y + R || src[k + 4] < y - R - 3 || src[k + 2] > z + R || src[k + 5] < z - R) continue;
      const o = n * 6;
      out[o] = src[k]; out[o + 1] = src[k + 1]; out[o + 2] = src[k + 2]; out[o + 3] = src[k + 3]; out[o + 4] = src[k + 4]; out[o + 5] = src[k + 5];
      n++;
    }
    this.n = n;
  }
}

/** Particle set with contacts; the figure and the weapon share it. */
class Verlet {
  constructor(n) {
    this.n = n;
    this.p = new Float64Array(n * 3);          // now
    this.q = new Float64Array(n * 3);          // one step ago (velocity)
    this.a = new Float64Array(n * 3);          // drawn: start of the current step
    this.w = new Float64Array(n);              // inverse masses
    this.r = new Float64Array(n);
    this.cn = new Float64Array(n * 3);         // contact normals of the step
    this.hit = new Uint8Array(n);
    this.near = new NearBoxes();
    this.acc = 0; this.age = 0; this.still = 0; this.asleep = true; this.active = false; this.maxSpeed = 0;
  }

  begin() {
    this.acc = 0; this.age = 0; this.still = 0; this.asleep = false; this.active = true;
    this.a.set(this.p);
    this.near.reset();
  }

  integrate(drag) {
    const p = this.p, q = this.q;
    for (let i = 0, e = this.n * 3; i < e; i += 3) {
      let vx = (p[i] - q[i]) * drag, vy = (p[i + 1] - q[i + 1]) * drag, vz = (p[i + 2] - q[i + 2]) * drag;
      const s = vx * vx + vy * vy + vz * vz;
      if (s > VMAX * VMAX) { const k = VMAX / Math.sqrt(s); vx *= k; vy *= k; vz *= k; }
      q[i] = p[i]; q[i + 1] = p[i + 1]; q[i + 2] = p[i + 2];
      p[i] += vx; p[i + 1] += vy - GRAVITY; p[i + 2] += vz;
    }
    this.hit.fill(0);
  }

  /** Keeps the distance of i and j inside min..max. */
  range(i, j, min, max, k) {
    const p = this.p, a = i * 3, b = j * 3;
    let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= min * min && d2 <= max * max) return;
    const d = Math.sqrt(d2) + 1e-9, want = d < min ? min : max;
    const wa = this.w[i], wb = this.w[j], f = ((d - want) / d) * k / (wa + wb);
    dx *= f; dy *= f; dz *= f;
    p[a] += dx * wa; p[a + 1] += dy * wa; p[a + 2] += dz * wa;
    p[b] -= dx * wb; p[b + 1] -= dy * wb; p[b + 2] -= dz * wb;
  }

  /** Spheres against boxes. A centre that got inside leaves through the face it came in by. */
  collide() {
    const p = this.p, q = this.q, b = this.near.b, nb = this.near.n * 6, cn = this.cn;
    for (let i = 0, n = this.n; i < n; i++) {
      const o = i * 3, r = this.r[i];
      for (let k = 0; k < nb; k += 6) {
        const x = p[o], y = p[o + 1], z = p[o + 2];
        if (x + r <= b[k] || x - r >= b[k + 3] || y + r <= b[k + 1] || y - r >= b[k + 4] || z + r <= b[k + 2] || z - r >= b[k + 5]) continue;
        const cx = x < b[k] ? b[k] : x > b[k + 3] ? b[k + 3] : x;
        const cy = y < b[k + 1] ? b[k + 1] : y > b[k + 4] ? b[k + 4] : y;
        const cz = z < b[k + 2] ? b[k + 2] : z > b[k + 5] ? b[k + 5] : z;
        let nx = x - cx, ny = y - cy, nz = z - cz;
        const d2 = nx * nx + ny * ny + nz * nz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-12) {
          const d = Math.sqrt(d2), push = r - d;
          nx /= d; ny /= d; nz /= d;
          p[o] += nx * push; p[o + 1] += ny * push; p[o + 2] += nz * push;
        } else {
          // Inside: how far outside each face the particle was a step ago decides.
          const ox = q[o], oy = q[o + 1], oz = q[o + 2];
          let best = oy - b[k + 4], ax = 0, ay = 1, az = 0, move = b[k + 4] + r - y;
          let g = b[k] - ox; if (g > best) { best = g; ax = -1; ay = 0; az = 0; move = x - b[k] + r; }
          g = ox - b[k + 3]; if (g > best) { best = g; ax = 1; ay = 0; az = 0; move = b[k + 3] + r - x; }
          g = b[k + 2] - oz; if (g > best) { best = g; ax = 0; ay = 0; az = -1; move = z - b[k + 2] + r; }
          g = oz - b[k + 5]; if (g > best) { best = g; ax = 0; ay = 0; az = 1; move = b[k + 5] + r - z; }
          g = b[k + 1] - oy; if (g > best) { best = g; ax = 0; ay = -1; az = 0; move = y - b[k + 1] + r; }
          if (best <= 0) {
            // It has been inside for a while (spawned there): take the shortest way out, preferably up.
            ax = 0; ay = 1; az = 0; move = b[k + 4] + r - y;
            g = x - b[k] + r; if (g < move) { move = g; ax = -1; ay = 0; az = 0; }
            g = b[k + 3] + r - x; if (g < move) { move = g; ax = 1; ay = 0; az = 0; }
            g = z - b[k + 2] + r; if (g < move) { move = g; ax = 0; ay = 0; az = -1; }
            g = b[k + 5] + r - z; if (g < move) { move = g; ax = 0; ay = 0; az = 1; }
          }
          p[o] += ax * move; p[o + 1] += ay * move; p[o + 2] += az * move;
          nx = ax; ny = ay; nz = az;
        }
        cn[o] = nx; cn[o + 1] = ny; cn[o + 2] = nz;
        this.hit[i] = 1;
      }
    }
  }

  /** The middle of a limb against boxes: both ends move, so an edge cannot cut through a thigh. */
  collideMid(i, j, r) {
    const p = this.p, b = this.near.b, nb = this.near.n * 6, a = i * 3, c = j * 3, cn = this.cn;
    for (let k = 0; k < nb; k += 6) {
      const x = (p[a] + p[c]) * 0.5, y = (p[a + 1] + p[c + 1]) * 0.5, z = (p[a + 2] + p[c + 2]) * 0.5;
      if (x + r <= b[k] || x - r >= b[k + 3] || y + r <= b[k + 1] || y - r >= b[k + 4] || z + r <= b[k + 2] || z - r >= b[k + 5]) continue;
      let nx = x - (x < b[k] ? b[k] : x > b[k + 3] ? b[k + 3] : x), ny = y - (y < b[k + 1] ? b[k + 1] : y > b[k + 4] ? b[k + 4] : y), nz = z - (z < b[k + 2] ? b[k + 2] : z > b[k + 5] ? b[k + 5] : z);
      const d2 = nx * nx + ny * ny + nz * nz;
      let push;
      if (d2 >= r * r) continue;
      if (d2 > 1e-12) { const d = Math.sqrt(d2); nx /= d; ny /= d; nz /= d; push = r - d; } else {
        // Inside: out through the nearest face, the top being the favourite.
        nx = 0; ny = 1; nz = 0; push = (b[k + 4] + r - y) * 0.7;
        let g = x - b[k] + r; if (g < push) { push = g; nx = -1; ny = 0; nz = 0; }
        g = b[k + 3] + r - x; if (g < push) { push = g; nx = 1; ny = 0; nz = 0; }
        g = z - b[k + 2] + r; if (g < push) { push = g; nx = 0; ny = 0; nz = -1; }
        g = b[k + 5] + r - z; if (g < push) { push = g; nx = 0; ny = 0; nz = 1; }
        push = Math.min(push, 0.05);
      }
      p[a] += nx * push; p[a + 1] += ny * push; p[a + 2] += nz * push; p[c] += nx * push; p[c + 1] += ny * push; p[c + 2] += nz * push;
      if (!this.hit[i]) { this.hit[i] = 1; cn[a] = nx; cn[a + 1] = ny; cn[a + 2] = nz; }
      if (!this.hit[j]) { this.hit[j] = 1; cn[c] = nx; cn[c + 1] = ny; cn[c + 2] = nz; }
    }
  }

  /** Kinetic energy (mass, metres per step). */
  motion() {
    const p = this.p, q = this.q;
    let e = 0;
    for (let i = 0, o = 0; i < this.n; i++, o += 3) { const x = p[o] - q[o], y = p[o + 1] - q[o + 1], z = p[o + 2] - q[o + 2]; e += (x * x + y * y + z * z) / this.w[i]; }
    return e * 0.5;
  }
  /** Height of all the mass together, mass times metres. */
  lift() { let h = 0; for (let i = 0; i < this.n; i++) h += this.p[i * 3 + 1] / this.w[i]; return h; }
  /** Takes away whatever the solver invented: no more motion than before plus the work of gravity. */
  tame(before, height) {
    const e = this.motion(), most = Math.max(0, before + GRAVITY * (height - this.lift())) + 1e-9;
    if (e <= most) return;
    const k = 1 - Math.sqrt(most / e), p = this.p, q = this.q;
    for (let i = 0, n = this.n * 3; i < n; i++) q[i] += (p[i] - q[i]) * k;
  }

  /** Once per step: contacts lose their normal speed and part of the sliding. */
  friction(mu) {
    const p = this.p, q = this.q, cn = this.cn;
    for (let i = 0, n = this.n; i < n; i++) {
      if (!this.hit[i]) continue;
      const o = i * 3, nx = cn[o], ny = cn[o + 1], nz = cn[o + 2];
      let vx = p[o] - q[o], vy = p[o + 1] - q[o + 1], vz = p[o + 2] - q[o + 2];
      const vn = vx * nx + vy * ny + vz * nz;
      vx -= nx * vn; vy -= ny * vn; vz -= nz * vn;
      // Slow contacts stick, fast ones slide.
      const k = vx * vx + vy * vy + vz * vz < 1.1e-6 ? 0.25 : 1 - mu;
      const keep = vn < 0 ? vn : 0;
      q[o] = p[o] - vx * k - nx * keep * 0.15; q[o + 1] = p[o + 1] - vy * k - ny * keep * 0.15; q[o + 2] = p[o + 2] - vz * k - nz * keep * 0.15;
    }
  }

  /** Sleep test, after a step. */
  rest(limit, forced) {
    const p = this.p, q = this.q;
    let m = 0;
    for (let i = 0, e = this.n * 3; i < e; i += 3) {
      const x = p[i] - q[i], y = p[i + 1] - q[i + 1], z = p[i + 2] - q[i + 2], s = x * x + y * y + z * z;
      if (s > m) m = s;
    }
    this.maxSpeed = Math.sqrt(m) / H;
    this.still = this.maxSpeed < limit ? this.still + H : 0;
    if (this.still > 0.35 || this.age > forced) { this.asleep = true; this.maxSpeed = 0; q.set(p); this.a.set(p); }
  }

  /** Kinetic energy per unit mass, m2/s2 (for tests). */
  energy() {
    if (this.asleep) return 0;
    let e = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3, x = this.p[o] - this.q[o], y = this.p[o + 1] - this.q[o + 1], z = this.p[o + 2] - this.q[o + 2];
      e += (x * x + y * y + z * z) / (H * H) / this.w[i];
    }
    return e * 0.5;
  }

  /** Pose between the two last steps. */
  sample(out) {
    const p = this.p, a = this.a, n = this.n * 3;
    if (this.asleep) { for (let i = 0; i < n; i++) out[i] = p[i]; return; }
    const t = this.acc / H;
    for (let i = 0; i < n; i++) out[i] = a[i] + (p[i] - a[i]) * t;
  }
}

export class Ragdoll extends Verlet {
  constructor() {
    super(JOINTS);
    for (let i = 0; i < JOINTS; i++) { this.w[i] = INV_MASS[i]; this.r[i] = RADIUS[i]; }
    this.bone = new Float64Array(NB);
    this.tone = new Float64Array(NT);
    this.elbow = new Float64Array(6);          // remembered hinge axes, left and right
    this.lo = new Float64Array(NL); this.hi = new Float64Array(NL);     // ranges the living pose already broke
    this.rest0 = new Float64Array(NR); this.rest1 = new Float64Array(NR);
    this.legs = 0.26; this.trunk = 0.26;       // seconds until the muscles have let go
  }

  /** Draws the resting posture; u: function returning 0..1. */
  posture(u) {
    const a = this.rest0, b = this.rest1, k = u() < 0.5 ? 0 : 1;
    a.fill(0); b.fill(9);
    // One knee drawn up, the other leg nearly straight.
    b[k] = 0.5 + 0.22 * u(); b[1 - k] = 0.74 + 0.11 * u();
    a[2] = 0.24 + 0.36 * u(); a[3] = 0.16 + 0.24 * u();
    a[4] = 0.3 + 0.34 * u(); a[5] = 0.3 + 0.34 * u(); a[6] = 0.26 + 0.14 * u(); a[7] = 0.26 + 0.14 * u();
    b[8] = 0.36 + 0.2 * u(); b[9] = 0.36 + 0.2 * u();
  }

  /**
   * pose, vel: JOINTS*3 numbers (metres, metres per second). The blow (dx,dy,dz) arrives at joint `at` with
   * `speed` m/s; the body takes its share of it. `spin` (rad/s) turns the trunk about the vertical.
   */
  start(pose, vel, dx, dy, dz, speed, at, spin = 0) {
    const p = this.p, q = this.q;
    p.set(pose);
    const hx = p[at * 3], hy = p[at * 3 + 1], hz = p[at * 3 + 2];
    for (let i = 0; i < JOINTS; i++) {
      const o = i * 3, ex = p[o] - hx, ey = p[o + 1] - hy, ez = p[o + 2] - hz;
      // The struck spot takes the full blow, the rest follows with the distance.
      const k = 0.24 + 0.76 * Math.exp(-(ex * ex + ey * ey + ez * ez) * 11);
      const f = speed * k;
      const sx = spin * (p[o + 2] - p[2]), sz = -spin * (p[o] - p[0]);
      q[o] = p[o] - clamp(vel[o] + dx * f + sx, -8, 8) * H;
      q[o + 1] = p[o + 1] - clamp(vel[o + 1] + dy * f, -8, 8) * H;
      q[o + 2] = p[o + 2] - clamp(vel[o + 2] + dz * f + sz, -8, 8) * H;
    }
    // A folded or twisted body may break the ranges at first; it is eased into them instead of being thrown.
    for (let i = 0, k = 0; i < NL; i++, k += 4) { const d = this._dist(LIMITS[k], LIMITS[k + 1]); this.lo[i] = Math.min(LIMITS[k + 2], d); this.hi[i] = Math.max(LIMITS[k + 3], d); }
    for (let i = 0; i < NB; i++) this.bone[i] = this._dist(BONES[i * 2], BONES[i * 2 + 1]);
    for (let i = 0; i < NT; i++) this.tone[i] = this._dist(TONE[i * 2], TONE[i * 2 + 1]);
    this.elbow.fill(0);
    this._elbow(SHL, ELL, HAL, 0, false); this._elbow(SHR, ELR, HAR, 3, false);
    this.begin();
  }

  _dist(i, j) {
    const p = this.p, a = i * 3, b = j * 3;
    return Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  }

  /** Knee: the shin may only fold backwards from the thigh, and the thigh may not go far behind the pelvis. */
  _knee(hi, kn, an) {
    const p = this.p, a = hi * 3, b = kn * 3, c = an * 3;
    // Pelvis axes: X from the left hip to the right one, up along the lumbar spine.
    let rx = p[HIR * 3] - p[HIL * 3], ry = p[HIR * 3 + 1] - p[HIL * 3 + 1], rz = p[HIR * 3 + 2] - p[HIL * 3 + 2];
    let k = 1 / (Math.hypot(rx, ry, rz) + 1e-9); rx *= k; ry *= k; rz *= k;
    let tx = p[b] - p[a], ty = p[b + 1] - p[a + 1], tz = p[b + 2] - p[a + 2];
    const tl = Math.hypot(tx, ty, tz) + 1e-9; tx /= tl; ty /= tl; tz /= tl;
    // Front of the thigh: right x thigh (thigh points down, so this is forward when standing).
    let fx = ry * tz - rz * ty, fy = rz * tx - rx * tz, fz = rx * ty - ry * tx;
    k = Math.hypot(fx, fy, fz);
    if (k < 0.2) return;                                       // thigh along the hip axis: no opinion
    fx /= k; fy /= k; fz /= k;
    let sx = p[c] - p[b], sy = p[c + 1] - p[b + 1], sz = p[c + 2] - p[b + 2];
    const sl = Math.hypot(sx, sy, sz) + 1e-9;
    // Forward component of the shin must stay below a slight natural flexion.
    // A joint caught on the wrong side is walked back over several steps, not thrown there in one.
    const over = Math.min((sx * fx + sy * fy + sz * fz) + sl * 0.05, 0.02);
    if (over > 0) {
      const wk = this.w[kn], wa = this.w[an], wh = this.w[hi], f = over * 0.5 / (wk + (wa + wh) * 0.5);
      p[b] += fx * f * wk; p[b + 1] += fy * f * wk; p[b + 2] += fz * f * wk;
      p[c] -= fx * f * wa; p[c + 1] -= fy * f * wa; p[c + 2] -= fz * f * wa;
      p[a] -= fx * f * wh * 0.5; p[a + 1] -= fy * f * wh * 0.5; p[a + 2] -= fz * f * wh * 0.5;
    }
    // Hip extension: thigh direction against the pelvis front.
    let ux = p[SP1 * 3] - p[PEL * 3], uy = p[SP1 * 3 + 1] - p[PEL * 3 + 1], uz = p[SP1 * 3 + 2] - p[PEL * 3 + 2];
    k = 1 / (Math.hypot(ux, uy, uz) + 1e-9); ux *= k; uy *= k; uz *= k;
    const gx = uy * rz - uz * ry, gy = uz * rx - ux * rz, gz = ux * ry - uy * rx;   // up x right = front
    const back = -(tx * gx + ty * gy + tz * gz) - 0.45;
    if (back > 0) {
      const m = Math.min(back * tl * 0.3, 0.008);
      p[b] += gx * m; p[b + 1] += gy * m; p[b + 2] += gz * m;
      const h = m * 0.4;
      p[SP1 * 3] += gx * h; p[SP1 * 3 + 1] += gy * h; p[SP1 * 3 + 2] += gz * h;
    }
  }

  /** Elbow: remembers its hinge axis and never swings through straight to the other side. */
  _elbow(sh, el, ha, o, solve) {
    const p = this.p, E = this.elbow, a = sh * 3, b = el * 3, c = ha * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[b], vy = p[c + 1] - p[b + 1], vz = p[c + 2] - p[b + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 0.012) {
      nx /= l; ny /= l; nz /= l;
      const s = nx * E[o] + ny * E[o + 1] + nz * E[o + 2];
      if (!solve || s > 0) {
        const k = solve ? 0.25 : 1;
        E[o] += (nx - E[o]) * k; E[o + 1] += (ny - E[o + 1]) * k; E[o + 2] += (nz - E[o + 2]) * k;
        return;
      }
    } else if (!solve) { E[o + 1] = 1; return; }
    if (!solve) return;
    // Straight or past it: push the elbow back over the line between shoulder and hand.
    let lx = ux + vx, ly = uy + vy, lz = uz + vz;
    const ll = Math.hypot(lx, ly, lz) + 1e-9; lx /= ll; ly /= ll; lz /= ll;
    let sx = ly * E[o + 2] - lz * E[o + 1], sy = lz * E[o] - lx * E[o + 2], sz = lx * E[o + 1] - ly * E[o];
    const sl = Math.hypot(sx, sy, sz);
    if (sl < 0.2) return;
    sx /= sl; sy /= sl; sz /= sl;
    const d = ux * sx + uy * sy + uz * sz, want = Math.min(0.012 - d, 0.02);
    if (want <= 0) return;
    const m = want * 0.5;
    p[b] += sx * m; p[b + 1] += sy * m; p[b + 2] += sz * m;
    p[c] -= sx * m * 0.7; p[c + 1] -= sy * m * 0.7; p[c + 2] -= sz * m * 0.7;
  }

  _step(world) {
    const p = this.p;
    this.age += H;
    this.a.set(p);
    this.near.refresh(world, p[0], p[1], p[2]);
    // Air costs little; a body that has mostly settled is calmed down so the final rest is invisible.
    const calm = clamp01((this.age - 1.6) / 1.6);
    const before = this.motion(), height = this.lift();
    this.integrate(0.9915 - 0.10 * calm);
    const tl = 0.22 * clamp01(1 - this.age / this.legs), tu = 0.22 * clamp01(1 - this.age / this.trunk);
    const ease = clamp01(this.age / 0.5), rest = 0.035 * clamp01((this.age - 0.15) / 0.4) * (1 - calm);
    for (let it = 0; it < ITER; it++) {
      if (tl > 0.001) for (let i = 0; i < TONE_LEGS; i++) this.range(TONE[i * 2], TONE[i * 2 + 1], this.tone[i], this.tone[i], tl);
      if (tu > 0.001) for (let i = TONE_LEGS; i < NT; i++) this.range(TONE[i * 2], TONE[i * 2 + 1], this.tone[i], this.tone[i], tu);
      if (rest > 0.001) for (let i = 0; i < NR; i++) this.range(REST[i * 2], REST[i * 2 + 1], this.rest0[i], this.rest1[i], rest);
      for (let i = 0, k = 0; i < NL; i++, k += 4) this.range(LIMITS[k], LIMITS[k + 1], this.lo[i] + (LIMITS[k + 2] - this.lo[i]) * ease, this.hi[i] + (LIMITS[k + 3] - this.hi[i]) * ease, 0.5);
      this._knee(HIL, KNL, ANL); this._knee(HIR, KNR, ANR);
      this._elbow(SHL, ELL, HAL, 0, true); this._elbow(SHR, ELR, HAR, 3, true);
      for (let i = 0; i < NB; i++) this.range(BONES[i * 2], BONES[i * 2 + 1], this.bone[i], this.bone[i], 1);
      if (it & 1 || it === ITER - 1) {
        this.collide();
        if (it > 4) for (let i = 0; i < MIDS.length; i += 2) this.collideMid(MIDS[i], MIDS[i + 1], 0.036);
      }
    }
    this.friction(0.34);
    this.tame(before, height);
    this.rest(0.085, 3.8);
  }

  update(dt, world) {
    if (!this.active || this.asleep) return;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= H && !this.asleep) { this.acc -= H; this._step(world); }
    if (this.asleep) this.acc = 0;
  }

  /** Largest relative bone stretch of the current step (for tests). */
  stretch() {
    let m = 0;
    for (let i = 0; i < NB; i++) m = Math.max(m, Math.abs(this._dist(BONES[i * 2], BONES[i * 2 + 1]) / this.bone[i] - 1));
    return m;
  }
}

/** The dropped weapon: a rigid triangle in the plane of the gun, so it comes to rest on its side. */
export class DropBody extends Verlet {
  constructor() {
    super(3);
    for (let i = 0; i < 3; i++) { this.w[i] = 1; this.r[i] = 0.022; }
    this.w[2] = 1.3;
    this.loc = new Float64Array(9);            // the three points in weapon space
    this.len = new Float64Array(3);
    this.t = new Float64Array(9);
  }

  /** m: rotation columns (9), o: origin (3), front/rear z of the gun, y of the bore; v: velocity, s: spin (rad/s). */
  start(m, o, zFront, zRear, yTop, yLow, zLow, vx, vy, vz, sx, sy, sz) {
    const l = this.loc, p = this.p, q = this.q;
    l[0] = 0; l[1] = yTop; l[2] = zFront; l[3] = 0; l[4] = yTop; l[5] = zRear; l[6] = 0; l[7] = yLow; l[8] = zLow;
    for (let i = 0; i < 9; i += 3) {
      const rx = m[0] * l[i] + m[3] * l[i + 1] + m[6] * l[i + 2];
      const ry = m[1] * l[i] + m[4] * l[i + 1] + m[7] * l[i + 2];
      const rz = m[2] * l[i] + m[5] * l[i + 1] + m[8] * l[i + 2];
      p[i] = o[0] + rx; p[i + 1] = o[1] + ry; p[i + 2] = o[2] + rz;
      q[i] = p[i] - (vx + sy * rz - sz * ry) * H;
      q[i + 1] = p[i + 1] - (vy + sz * rx - sx * rz) * H;
      q[i + 2] = p[i + 2] - (vz + sx * ry - sy * rx) * H;
    }
    for (let i = 0; i < 3; i++) {
      const a = i * 3, b = ((i + 1) % 3) * 3;
      this.len[i] = Math.hypot(l[a] - l[b], l[a + 1] - l[b + 1], l[a + 2] - l[b + 2]);
    }
    this.begin();
  }

  update(dt, world) {
    if (!this.active || this.asleep) return;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= H && !this.asleep) {
      this.acc -= H; this.age += H;
      this.a.set(this.p);
      this.near.refresh(world, this.p[0], this.p[1], this.p[2]);
      const before = this.motion(), height = this.lift();
      this.integrate(0.994 - 0.08 * clamp01((this.age - 1.4) / 1.4));
      for (let it = 0; it < 7; it++) {
        const n = this.len;
        this.range(0, 1, n[0], n[0], 1); this.range(1, 2, n[1], n[1], 1); this.range(2, 0, n[2], n[2], 1);
        this.collide();
      }
      this.friction(0.28);
      this.tame(before, height);
      this.rest(0.07, 3.6);
    }
    if (this.asleep) this.acc = 0;
  }

  /** Writes the rotation columns and the origin of the gun. */
  frame(m, o) {
    const t = this.t, l = this.loc;
    this.sample(t);
    let zx = t[3] - t[0], zy = t[4] - t[1], zz = t[5] - t[2];
    let k = 1 / (Math.hypot(zx, zy, zz) + 1e-9); zx *= k; zy *= k; zz *= k;
    let dx = t[0] - t[6], dy = t[1] - t[7], dz = t[2] - t[8];
    k = dx * zx + dy * zy + dz * zz; dx -= zx * k; dy -= zy * k; dz -= zz * k;
    k = 1 / (Math.hypot(dx, dy, dz) + 1e-9); dx *= k; dy *= k; dz *= k;
    m[0] = dy * zz - dz * zy; m[1] = dz * zx - dx * zz; m[2] = dx * zy - dy * zx;
    m[3] = dx; m[4] = dy; m[5] = dz; m[6] = zx; m[7] = zy; m[8] = zz;
    o[0] = t[0] - dx * l[1] - zx * l[2]; o[1] = t[1] - dy * l[1] - zy * l[2]; o[2] = t[2] - dz * l[1] - zz * l[2];
  }
}
