// GRAFIT weapon models. Everything is modelled in code: original shapes, no textures, no markings.
//
//   getWeaponModel(id)                       -> cached { id, parts, anchors, dims }
//   buildWeapon(id, attachments, material)   -> { id, root, parts, anchors, dims, attachments }
//   thirdPersonGeometry(id, attachments)     -> cached merged BufferGeometry (< 900 triangles); userData.parts[name] =
//                                               { start, count } vertex run of every part (mag, slide, pump ...)
//   weaponHold(id, attachments)              -> cached { gripL, support, muzzle, light, laser, magGrip } without building meshes
//   movePart(part, t, t2)                    -> poses one moving part from its userData
//   setBeltRounds(part, n)                   -> how many rounds of a belt are drawn
//   preloadWeapons(ids)                      -> builds and caches models up front (call while loading)
//
// Weapon space (what the callers see): origin at the web of the right hand on the grip, barrel along -Z,
// +Y up, +X right, metres. Throwables: origin at the centre of the body. The pencil: origin in the fist.
//
// dims (metres): length, height, width, boreY, gripRake (radians the grip leans back), gripWidth, foreWidth,
//   eyeRelief (comfortable eye distance behind anchors.sight) and support, which says what gripL means:
//   'under' palm contact point on the bottom of the handguard | 'foregrip' centre of a vertical foregrip |
//   'wrap' left palm closing over the right-hand fingers (pistols) | fitted grips: 'foregrip' (vertical), 'stubby'
//   (centre of the short knob), 'angled' (middle of the slope the palm lies on). gripR and magGrip are centre-line points.
//
// attachments: { sight, muzzle: none|suppressor|brake|comp, grip: none|vertical|angled|stubby, mag: std|ext|fast, laser, light }.
// The old flag `suppressor` still works when `muzzle` is missing.
//
// Every moving part is an Object3D whose own origin is its real pivot, so `part.position` at rest is the
// pivot in the parent's space. userData:
//   type    'slide' | 'rotate' | 'fixed'
//   axis    Vector3, unit: slide direction, or rotation axis (right-hand rule)
//   travel  full stroke, always positive: metres for 'slide', radians for 'rotate'
//   rest    Vector3 copy of the rest position
//   lift    (bolt-action bolt) radians about +Z before it may slide back
//   rock    (hook-in magazines) radians about +X around the front lug: the bottom swings forward and the rear drops
//           out of the catch. Out: rock 0 -> 1, then travel. In: come up tipped, hook the lug, rock 1 -> 0
//   reciprocates  (bolt) true when the handle flies back with every shot, false when it stays put
//   hidden  true for loose props (shell, speedloader): created with visible = false
//
// Parts beyond the obvious ones:
//   carrier     bolt body seen through the ejection port; moves with every shot (and with the pump)
//   magRounds   top rounds in the magazine lips (child of mag; hide it for an empty magazine)
//   hammer      rest = forward, travel = cocked
//   cylinder    swing-out crane assembly, hinge at its own origin; children: drum (travel = one chamber),
//               rounds (child of drum, slides out backwards), ejector (rod + star, pushes backwards)
//   speedloader six rounds in a holder, origin = centre of the drum's rear face, bullets along -Z
//   rounds      (break-action) the two shells sitting in the chambers, child of barrels
//   shell       the loose shell / pair of shells / single round held in the fingers, rim at the origin
//   irons / dot / holo / scope housing is always parts.sight; the glass with the reticle is parts.lens
//   pin, lever  grenades
//   device      the muzzle device the weapon is born with, foregrip: a built-in front grip; both give way to fitted parts
//   mag.userData.base = bottom of the floor plate below the pivot (m), .loop = pull loop below it, .kind = std|ext|fast

import * as THREE from 'three';
import { WEAPONS, WEAPON_IDS, MELEE, THROWABLES, modChoices } from './defs.js';

const MM = 0.001;           // all shapes below are authored in millimetres
const PI = Math.PI;
const TAU = PI * 2;
const CREASE = 0.74;        // faces closer than ~42 degrees share a smooth normal

// Muted coloured-pencil palette (display-space).
const C = {
  ink: 0x2f3137, g1: 0x4c4f57, g2: 0x686c75, g3: 0x868a93, g4: 0xafb3ba,
  rubber: 0x3d3f45, brass: 0xc8a353, copper: 0xb77a4e, hull: 0xb4503f,
  pistol: 0xb0573f, smg: 0x3f8784, rifle: 0x71824a, shotgun: 0xbb7c3b, marksman: 0x52729e, sniper: 0x52729e, lmg: 0xb39a42,
  glass: 0x9fc0cf, red: 0xc8463a, wood: 0xd9b27c, moss: 0x66794a, violet: 0x7f6aa0, yellow: 0xd8b13c,
};
const rgbCache = new Map();
function rgb(hex) {
  let v = rgbCache.get(hex);
  if (!v) { v = [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]; rgbCache.set(hex, v); }
  return v;
}

// ------------------------------------------------------------------------------------------ 2D helpers

/**
 * Rounds the corners of a polyline / polygon. Points: [u, v, radius?]; `seg` caps the segments per corner, sharp turns
 * and large radii get more than slight bends. `plan` (optional) receives how many points
 * each corner became; `follow` forces the same counts, so that an inset outline matches its parent point by point.
 */
function fillet(pts, closed, seg, plan, follow) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const b = pts[i];
    const r = b[2] || 0;
    if (plan) plan.push(-out.length);
    if (follow ? follow[i] === 1 : r <= 0 || seg < 1 || (!closed && (i === 0 || i === n - 1))) { out.push([b[0], b[1]]); continue; }
    if (follow && r <= 0) { for (let k = 0; k < follow[i]; k++) out.push([b[0], b[1]]); continue; }
    const a = pts[(i + n - 1) % n], c = pts[(i + 1) % n];
    let ax = a[0] - b[0], ay = a[1] - b[1], cx = c[0] - b[0], cy = c[1] - b[1];
    const la = Math.hypot(ax, ay), lc = Math.hypot(cx, cy);
    ax /= la; ay /= la; cx /= lc; cy /= lc;
    const half = Math.acos(Math.max(-1, Math.min(1, ax * cx + ay * cy))) / 2;
    if (!follow && half > 1.5) { out.push([b[0], b[1]]); continue; }
    const t = Math.min(r / Math.tan(half), la * 0.48, lc * 0.48);
    const steps = follow ? follow[i] - 1 : Math.max(1, Math.min(seg, Math.ceil((PI - 2 * half) / (r > 18 ? 0.4 : 0.8))));
    for (let k = 0; k <= steps; k++) {
      const s = k / steps, q = 1 - s;
      out.push([
        b[0] + ax * t * q * q + cx * t * s * s,
        b[1] + ay * t * q * q + cy * t * s * s,
      ]);
    }
  }
  if (plan) for (let i = 0; i < n; i++) plan[i] += i + 1 < n ? -plan[i + 1] : out.length;
  return out;
}

function area2(p) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i++) { const q = p[(i + 1) % n]; a += p[i][0] * q[1] - q[0] * p[i][1]; }
  return a / 2;
}

/** Mitred inset of a counter-clockwise polygon; corner radii shrink on convex corners and grow on concave ones. */
function inset(p, d) {
  const n = p.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
    let x1 = b[0] - a[0], y1 = b[1] - a[1], x2 = c[0] - b[0], y2 = c[1] - b[1];
    const l1 = Math.hypot(x1, y1) || 1, l2 = Math.hypot(x2, y2) || 1;
    x1 /= l1; y1 /= l1; x2 /= l2; y2 /= l2;
    let nx = -y1 - y2, ny = x1 + x2;           // sum of the inward normals
    const l = Math.hypot(nx, ny) || 1;
    nx /= l; ny /= l;
    const m = Math.min(2.2, 1 / Math.max(0.2, nx * -y1 + ny * x1));
    const r = b[2] || 0;
    out[i] = [b[0] + nx * d * m, b[1] + ny * d * m, x1 * y2 - y1 * x2 > 0 ? Math.max(0, r - d) : r + d];
  }
  return out;
}

/** Chamfered rectangle, counter-clockwise. bt / bb = chamfer at the top / bottom. */
function rectRing(cx, y0, y1, w, bt, bb, eight) {
  const h = w / 2;
  if (!eight) return [[cx - h, y0], [cx + h, y0], [cx + h, y1], [cx - h, y1]];
  const lim = Math.min(h, (y1 - y0) / 2) * 0.98;
  bt = Math.min(bt, lim); bb = Math.min(bb, lim);
  return [
    [cx - h + bb, y0], [cx + h - bb, y0], [cx + h, y0 + bb], [cx + h, y1 - bt],
    [cx + h - bt, y1], [cx - h + bt, y1], [cx - h, y1 - bt], [cx - h, y0 + bb],
  ];
}

// ------------------------------------------------------------------------------------------ mesher

/** Accumulates the merged geometry of one moving part. Coordinates: [x right, y up, f forward], mm. */
class Part {
  constructor(ctx, name, pivot, parent, data) {
    this.ctx = ctx; this.lod = ctx.lod; this.name = name; this.parent = parent; this.data = data; this.pivot = pivot;
    this.ox = pivot[0] * MM; this.oy = pivot[1] * MM; this.oz = -pivot[2] * MM;
    this.p = []; this.n = []; this.c = []; this.a = []; this.i = [];
    this.m = null; this.col = C.g2; this.held = -1; this.baseId = ctx.nextId();
    this._k = null; this._id = 0; this._i0 = 0; this._v0 = 0;
  }

  get tris() { return this.i.length / 3; }

  // ---- state
  /** Everything emitted inside shares one outline id (no pencil line between flush pieces). */
  group(fn) { const h = this.held; this.held = this.ctx.nextId(); fn(); this.held = h; return this; }
  /** Local transform: translate (mm) then rotate (radians, weapon-space axes). */
  at(o, fn) {
    const prev = this.m;
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(o.rx || 0, o.ry || 0, o.rz || 0, 'YXZ'));
    if (o.s) m.scale(new THREE.Vector3(o.s, o.s, o.s));
    m.setPosition((o.x || 0) * MM, (o.y || 0) * MM, -(o.f || 0) * MM);
    this.m = prev ? prev.clone().multiply(m) : m;
    fn();
    this.m = prev;
    return this;
  }
  /** Small surface detail that the low-poly version skips. */
  detail(fn) { if (!this.lod) fn(); return this; }

  _pt(q) {
    let x = q[0] * MM, y = q[1] * MM, z = -q[2] * MM;
    if (this.m) {
      const e = this.m.elements, a = x, b = y, c = z;
      x = e[0] * a + e[4] * b + e[8] * c + e[12];
      y = e[1] * a + e[5] * b + e[9] * c + e[13];
      z = e[2] * a + e[6] * b + e[10] * c + e[14];
    }
    return [x - this.ox, y - this.oy, z - this.oz];
  }
  _open(o) {
    this._k = rgb(o.col === undefined ? this.col : o.col);
    this._id = this.lod ? this.baseId : this.held >= 0 ? this.held : this.ctx.nextId();
    this._i0 = this.i.length; this._v0 = this.p.length / 3;
  }
  _v(q, nx, ny, nz, k) {
    this.p.push(q[0], q[1], q[2]); this.n.push(nx, ny, nz); this.c.push(k[0], k[1], k[2]); this.a.push(this._id);
    return this.p.length / 3 - 1;
  }
  /** Side surface over closed rings that already are in part space. */
  _side(P, loop, crease, cols) {
    const R = P.length, N = P[0].length, S = loop ? R : R - 1;
    const F = new Float64Array(S * N * 3);
    for (let i = 0; i < S; i++) {
      const A = P[i], B = P[(i + 1) % R];
      for (let j = 0; j < N; j++) {
        const j2 = (j + 1) % N, a = A[j], b = A[j2], c = B[j2], d = B[j];
        const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2];
        const vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
        let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
        const l = Math.hypot(x, y, z);
        if (l > 1e-12) { x /= l; y /= l; z /= l; } else { x = y = z = 0; }
        const o = (i * N + j) * 3;
        F[o] = x; F[o + 1] = y; F[o + 2] = z;
      }
    }
    const weld = new Map();
    const corner = (i, j, fi, fj) => {         // ring vertex (i, j) as a corner of face (fi, fj)
      const o = (fi * N + fj) * 3, fx = F[o], fy = F[o + 1], fz = F[o + 2];
      let x = 0, y = 0, z = 0;
      for (let di = -1; di <= 0; di++) {
        let ii = i + di;
        if (loop) ii = (ii + S) % S; else if (ii < 0 || ii >= S) continue;
        for (let dj = -1; dj <= 0; dj++) {
          const q = (ii * N + ((j + dj + N) % N)) * 3;
          if (F[q] * fx + F[q + 1] * fy + F[q + 2] * fz > crease) { x += F[q]; y += F[q + 1]; z += F[q + 2]; }
        }
      }
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      const k = cols && cols[fi] ? rgb(cols[fi]) : this._k;
      const key = i + '_' + j + '_' + Math.round(x * 50) + '_' + Math.round(y * 50) + '_' + Math.round(z * 50) + '_' + k[0] + k[1];
      let v = weld.get(key);
      if (v === undefined) { v = this._v(P[i][j], x, y, z, k); weld.set(key, v); }
      return v;
    };
    for (let i = 0; i < S; i++) {
      const i2 = (i + 1) % R;
      for (let j = 0; j < N; j++) {
        const o = (i * N + j) * 3;
        if (F[o] === 0 && F[o + 1] === 0 && F[o + 2] === 0) continue;
        const j2 = (j + 1) % N;
        const same = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) < 1e-7;
        const ab = same(P[i][j], P[i][j2]), cd = same(P[i2][j], P[i2][j2]);
        const a = corner(i, j, i, j), c = corner(i2, j2, i, j);
        if (!ab) this.i.push(a, corner(i, j2, i, j), c);
        if (!cd) this.i.push(a, c, corner(i2, j, i, j));
      }
    }
  }
  /** Flat cap over one ring; `tris` for non-convex outlines (indices into `ring`). */
  _cap(ring, reverse, tris, k) {
    let x = 0, y = 0, z = 0;
    const N = ring.length;
    if (tris) {
      for (const t of tris) {
        const a = ring[t[0]], b = ring[t[1]], c = ring[t[2]];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        x += uy * vz - uz * vy; y += uz * vx - ux * vz; z += ux * vy - uy * vx;
      }
    } else {
      for (let i = 0; i < N; i++) {
        const a = ring[i], b = ring[(i + 1) % N];
        x += (a[1] - b[1]) * (a[2] + b[2]); y += (a[2] - b[2]) * (a[0] + b[0]); z += (a[0] - b[0]) * (a[1] + b[1]);
      }
    }
    const l = Math.hypot(x, y, z);
    if (l < 1e-11) return;
    const s = reverse ? -1 / l : 1 / l;
    x *= s; y *= s; z *= s;
    const v = this.p.length / 3;
    for (let i = 0; i < N; i++) this._v(ring[i], x, y, z, k || this._k);
    if (tris) {
      for (const t of tris) reverse ? this.i.push(v + t[0], v + t[2], v + t[1]) : this.i.push(v + t[0], v + t[1], v + t[2]);
    } else {
      for (let i = 1; i < N - 1; i++) reverse ? this.i.push(v, v + i + 1, v + i) : this.i.push(v, v + i, v + i + 1);
    }
  }
  /** Turns the finished solid inside out if its signed volume says it is. */
  _close() {
    const p = this.p, ix = this.i;
    const b = this._v0 * 3, bx = p[b], by = p[b + 1], bz = p[b + 2];
    let vol = 0;
    for (let t = this._i0; t < ix.length; t += 3) {
      const a = ix[t] * 3, c = ix[t + 1] * 3, d = ix[t + 2] * 3;
      const ax = p[a] - bx, ay = p[a + 1] - by, az = p[a + 2] - bz;
      const cx = p[c] - bx, cy = p[c + 1] - by, cz = p[c + 2] - bz;
      const dx = p[d] - bx, dy = p[d + 1] - by, dz = p[d + 2] - bz;
      vol += ax * (cy * dz - cz * dy) + ay * (cz * dx - cx * dz) + az * (cx * dy - cy * dx);
    }
    if (vol < 0) {
      for (let t = this._i0; t < ix.length; t += 3) { const q = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = q; }
      for (let v = b; v < this.n.length; v++) this.n[v] = -this.n[v];
    }
    return this;
  }

  // ---- solids
  /** Generic skin over rings of [x, y, f] points. */
  skin(rings, o = {}) {
    this._open(o);
    const P = rings.map((r) => r.map((q) => this._pt(q)));
    this._side(P, !!o.loop, o.crease === undefined ? CREASE : o.crease, o.cols);
    if (!o.loop) {
      this._cap(P[0], true, null, null);
      this._cap(P[P.length - 1], false, null, null);
    }
    return this._close();
  }

  /** Loft along the bore. Sections: [f, width, y0, y1, chamfer | [top, bottom], x]. */
  loft(secs, o = {}) {
    let big = 0;
    const list = secs.map((s) => {
      const b = s[4] === undefined ? o.bev || 0 : s[4];
      const bt = Array.isArray(b) ? b[0] : b, bb = Array.isArray(b) ? b[1] : b;
      big = Math.max(big, bt, bb);
      return [s[0], s[1], s[2], s[3], bt, bb, (s[5] || 0) + (o.x || 0)];
    });
    if (o.end && !this.lod) {                  // chamfered ends
      const e = o.end, a = list[0], z = list[list.length - 1], d = Math.sign(z[0] - a[0]);
      const a2 = a.slice(), z2 = z.slice();
      a2[0] += e * d; z2[0] -= e * d;
      a[1] -= 2 * e; a[2] += e; a[3] -= e; z[1] -= 2 * e; z[2] += e; z[3] -= e;
      list.splice(1, 0, a2); list.splice(list.length - 1, 0, z2);
    }
    const eight = big > (this.lod ? 7.5 : 0);
    return this.skin(list.map((s) => rectRing(s[6], s[2], s[3], s[1], s[4], s[5], eight).map((q) => [q[0], q[1], s[0]])), o);
  }
  /** Box centred on o.x: width, y range, f range. */
  box(w, y0, y1, f0, f1, o = {}) { return this.loft([[f0, w, y0, y1], [f1, w, y0, y1]], o); }

  /** Solid of revolution about an axis parallel to the bore. Profile: [f, r, colour of the band that starts here]. */
  lathe(prof, o = {}) {
    const seg = this.lod ? Math.min(o.seg || 12, o.lodSeg || 6) : o.seg || 12;
    const x0 = o.x || 0, y0 = o.y || 0, ph = o.phase === undefined ? PI / seg : o.phase;
    const mod = this.lod ? null : o.rmod;
    const rings = prof.map((q) => {
      const r = new Array(seg);
      for (let j = 0; j < seg; j++) {
        const t = ph + (j / seg) * TAU;
        const rr = mod ? mod(t, q[1], q[0]) : q[1];
        r[j] = [x0 + Math.cos(t) * rr, y0 + Math.sin(t) * rr, q[0]];
      }
      return r;
    });
    return this.skin(rings, { ...o, cols: prof.map((q) => q[2]) });
  }
  /** Hollow tube (open at both ends). */
  pipe(y, f0, f1, r, ri, o = {}) {
    const c = o.lip === undefined ? 0 : o.lip;
    const p = c && !this.lod
      ? [[f0, ri], [f0, r - c], [f0 + c, r], [f1 - c, r], [f1, r - c], [f1, ri, o.inner]]
      : [[f0, ri], [f0, r], [f1, r], [f1, ri, o.inner]];
    return this.lathe(p, { ...o, y, loop: true });
  }
  /** Barrel with a real bore at the muzzle. */
  barrel(y, f0, f1, r, rb, o = {}) {
    const c = Math.min(1.6, (r - rb) * 0.45);
    return this.lathe(this.lod
      ? [[f0, r], [f1, r, C.ink], [f1, 0]]
      : [[f0, r], [f1 - c, r], [f1, r - c], [f1, rb, C.ink], [f1 - 26, rb, C.ink], [f1 - 26, 0]], { seg: 12, ...o, y });
  }
  /** Fluted barrel section. */
  fluted(y, f0, f1, r, depth, n, o = {}) {
    const mod = (t, rr) => (Math.cos(t * n) > 0.1 ? rr : rr - depth);
    return this.lathe([[f0, r], [f1, r]], { ...o, y, seg: n * 4, phase: PI / (n * 4), rmod: (t, rr, f) => (f > f0 && f < f1 ? mod(t, rr) : mod(t, rr)), crease: 0.9 });
  }

  /** Tube along a 3D polyline of [x, y, f, cornerRadius?]. */
  wire(pts, r, o = {}) {
    const seg = this.lod ? o.lodSeg || 4 : o.seg || 7;
    const V = THREE.Vector3;
    let path = pts.map((q) => new V(q[0], q[1], q[2]));
    if (!this.lod || o.round) {                 // round the corners
      const out = [], n = path.length, k = o.rs || 3;
      for (let i = 0; i < n; i++) {
        const rad = pts[i][3] || 0;
        if (!rad || (!o.closed && (i === 0 || i === n - 1))) { out.push(path[i]); continue; }
        const a = path[(i + n - 1) % n].clone().sub(path[i]), c = path[(i + 1) % n].clone().sub(path[i]);
        const t = Math.min(rad, a.length() * 0.48, c.length() * 0.48);
        a.setLength(t); c.setLength(t);
        for (let s = 0; s <= k; s++) {
          const u = s / k, q = 1 - u;
          out.push(path[i].clone().addScaledVector(a, q * q).addScaledVector(c, u * u));
        }
      }
      path = out;
    }
    const n = path.length;
    const tan = path.map((p, i) => {
      const a = o.closed ? path[(i + n - 1) % n] : path[Math.max(0, i - 1)];
      const b = o.closed ? path[(i + 1) % n] : path[Math.min(n - 1, i + 1)];
      return b.clone().sub(a).normalize();
    });
    const u = Math.abs(tan[0].y) < 0.9 ? new V(0, 1, 0) : new V(1, 0, 0);
    u.addScaledVector(tan[0], -u.dot(tan[0])).normalize();
    const w = new V();
    const rings = path.map((p, i) => {
      u.addScaledVector(tan[i], -u.dot(tan[i])).normalize();
      w.crossVectors(tan[i], u);
      const rr = Array.isArray(r) ? r[Math.min(i, r.length - 1)] : r;
      const ring = new Array(seg);
      for (let j = 0; j < seg; j++) {
        const t = (j / seg) * TAU + PI / seg, a = Math.cos(t) * rr, b = Math.sin(t) * rr;
        ring[j] = [p.x + u.x * a + w.x * b, p.y + u.y * a + w.y * b, p.z + u.z * a + w.z * b];
      }
      return ring;
    });
    return this.skin(rings, { ...o, loop: !!o.closed });
  }
  rod(a, b, r, o = {}) { return this.wire([a, b], r, o); }
  /** Cross pin / screw heads through the weapon. */
  pin(y, f, w, r = 3, o = {}) { return this.rod([-w / 2, y, f], [w / 2, y, f], r, { seg: 8, col: C.g3, ...o }); }

  /** Polygon extrusion with bevelled rims and holes. map(u, v, d) -> [x, y, f]. */
  _extrude(pts, d0, d1, map, o) {
    const seg = this.lod ? 0 : o.rs || 4;
    const sharp = area2(pts) < 0 ? pts.slice().reverse() : pts, plan = [];
    const P = fillet(sharp, true, seg, plan);
    const holes = (this.lod && !o.keepHoles ? [] : o.holes || []).map((h) => {
      const q = fillet(h, true, seg);
      if (area2(q) > 0) q.reverse();
      return q;
    });
    const bev = this.lod ? 0 : Math.min(o.bev || 0, Math.abs(d1 - d0) * 0.49);
    const I = bev ? fillet(inset(sharp, bev), true, seg, null, plan) : P;
    const wf = o.wf || null;                    // half width along the profile, for tapered plates
    const mid = (d0 + d1) / 2;
    const place = (q, side, cut) => {           // side -1 / +1
      const h = wf ? wf(q[0], q[1]) : (d1 - d0) / 2;
      return this._pt(map(q[0], q[1], mid + side * (h - cut)));
    };
    this._open(o);
    const rings = bev
      ? [I.map((q) => place(q, -1, 0)), P.map((q) => place(q, -1, bev)), P.map((q) => place(q, 1, bev)), I.map((q) => place(q, 1, 0))]
      : [P.map((q) => place(q, -1, 0)), P.map((q) => place(q, 1, 0))];
    this._side(rings, false, o.crease === undefined ? CREASE : o.crease, null);
    const flat = I.slice();
    for (const h of holes) {
      this._side([h.map((q) => place(q, -1, 0)), h.map((q) => place(q, 1, 0))], false, CREASE, o.holeCol ? [o.holeCol] : null);
      for (const q of h) flat.push(q);
    }
    const V2 = (q) => new THREE.Vector2(q[0], q[1]);
    const tris = THREE.ShapeUtils.triangulateShape(I.map(V2), holes.map((h) => h.map(V2))).map((t) => {
      const a = flat[t[0]], b = flat[t[1]], c = flat[t[2]];
      return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0 ? [t[0], t[2], t[1]] : t;
    });
    this._cap(flat.map((q) => place(q, -1, 0)), true, tris, null);
    this._cap(flat.map((q) => place(q, 1, 0)), false, tris, null);
    return this._close();
  }
  /** Side profile of [f, y, radius?] extruded across the weapon. */
  prism(pts, w, o = {}) {
    const x = o.x || 0;
    return this._extrude(pts, -w / 2, w / 2, (u, v, d) => [d + x, v, u], o);
  }
  /** Front profile of [x, y, radius?] extruded along the bore. */
  plate(pts, f0, f1, o = {}) { return this._extrude(pts, f0, f1, (u, v, d) => [u, v, d], o); }
  /** Top profile of [x, f, radius?] extruded upwards. */
  slab(pts, y0, y1, o = {}) { return this._extrude(pts, y0, y1, (u, v, d) => [u, d, v], o); }

  /** Rectangular section swept along a side-view path of [f, y, radius?]. sec(t) -> [width, depth, chamfer]. */
  sweep(path, sec, o = {}) {
    const p = fillet(path, false, this.lod ? 1 : o.rs || 4);
    const n = p.length, rings = new Array(n);
    let any = false;
    const S = p.map((q, i) => { const s = typeof sec === 'function' ? sec(i / (n - 1)) : sec; if ((s[2] || 0) > (this.lod ? 5.5 : 0)) any = true; return s; });
    for (let i = 0; i < n; i++) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[Math.min(n - 1, i + 1)];
      let x1 = b[0] - a[0], y1 = b[1] - a[1], x2 = c[0] - b[0], y2 = c[1] - b[1];
      const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2);
      if (l1 > 0) { x1 /= l1; y1 /= l1; } if (l2 > 0) { x2 /= l2; y2 /= l2; }
      if (l1 === 0) { x1 = x2; y1 = y2; } if (l2 === 0) { x2 = x1; y2 = y1; }
      let nx = -(y1 + y2), ny = x1 + x2;
      const l = Math.hypot(nx, ny) || 1;
      nx /= l; ny /= l;
      const m = Math.min(1.8, 1 / Math.max(0.3, nx * -y1 + ny * x1));
      const s = S[i];
      rings[i] = rectRing(o.x || 0, -s[1] / 2, s[1] / 2, s[0], s[2] || 0, s[2] || 0, any)
        .map((q) => [q[0], b[1] + ny * q[1] * m, b[0] + nx * q[1] * m]);
    }
    return this.skin(rings, o);
  }

  // ---- recurring details
  /** Accessory rail: base strip with chunky teeth. */
  rail(f0, f1, y, o = {}) {
    const w = o.w || 21, col = o.col === undefined ? C.g1 : o.col;
    if (this.lod) return this.box(w, y - 2, y + 7, f0, f1, { col });
    this.group(() => {
      this.loft([[f0, w - 6, y - 2, y + 3.4], [f1, w - 6, y - 2, y + 3.4]], { col });
      const pitch = 16, n = Math.max(1, Math.floor((f1 - f0 + 6) / pitch));
      const pad = (f1 - f0 - (n * pitch - 6)) / 2;
      for (let i = 0; i < n; i++) {
        const a = f0 + pad + i * pitch;
        this.box(w, y + 2.4, y + 7, a, a + 10, { col });
      }
    });
    return this;
  }
  /** Trigger guard bow. */
  guard(f0, f1, yTop, yBot, o = {}) {
    return this.sweep([[f1, yTop], [f1 - 1, yBot + 2, 11], [f0 + 6, yBot, 10], [f0 - 4, yTop - 4]], [o.w || 11, o.t || 4.5, 0], { col: C.g1, ...o });
  }
  /** Rifle-style pistol grip hanging from the origin. */
  grip(o = {}) {
    const rake = o.rake === undefined ? 0.36 : o.rake, len = o.len || 100, d = o.depth || 44, w = o.w || 30, k = Math.tan(rake);
    const P = (u, v, r) => [u - v * k, -v, r];
    this.prism([
      P(-1, -16), P(0, 6, 10), P(-5, 36, 18), P(1, len - 16, 12), P(-4, len, 4), P(d - 3, len, 5), P(d - 3, len - 24, 8),
      P(d - 7, len - 38, 7), P(d, len - 56, 8), P(d + 5, 4, 8), P(d + 7, -16),
    ], w, { bev: 5.6, ...o });
    this.detail(() => {
      for (let i = 0; i < 4; i++) {
        const v = 30 + i * 13;
        this.prism([P(6, v), P(d - 12, v), P(d - 12, v + 4), P(6, v + 4)], w + 1.6, { col: o.ribCol === undefined ? C.ink : o.ribCol });
      }
    });
    this.ctx.gripRake = rake; this.ctx.gripWidth = w;
    const c = P(d / 2, 42);
    this.ctx.anchor('gripR', 0, c[1], c[0]);
    return this;
  }
  /** Receiver slab with a real ejection port cut into its right side. port: [f0, f1, y0, y1]. */
  receiver(pts, w, port, o = {}) {
    const [a, b, y0, y1] = port;
    if (this.lod) {
      this.prism(pts, w, o);
      return this.box(1.2, y0, y1, a, b, { x: w / 2 + 0.2, col: C.ink });
    }
    const h = w / 2, holes = (o.holes || []).concat([[[a, y0], [b, y0], [b, y1], [a, y1]]]);
    this.group(() => {
      this.prism(pts, w, { ...o, holes });
      this.box(h + 1, y0 - 0.05, y1 + 0.05, a - 0.05, b + 0.05, { col: o.col, x: -h / 2 + 0.5 });
    });
    return this.box(1.5, y0 + 0.01, y1 - 0.01, a + 0.01, b - 0.01, { col: C.ink, x: 1.4 });
  }
  /** Muzzle devices. */
  muzzleDevice(kind, y, f0, f1, r, rb, o = {}) {
    if (this.name !== 'device' && this.ctx.part) return (this.ctx.byName.device || this.ctx.part('device')).muzzleDevice(kind, y, f0, f1, r, rb, o);
    const col = o.col === undefined ? C.g1 : o.col;
    if (kind === 'cage') {
      this.barrel(y, f0, f1, r, rb, { col, seg: 12 });
      this.detail(() => { for (let i = 0; i < 5; i++) this.at({ y, rz: (i - 2) * 1.05 }, () => this.box(2.6, r - 1.2, r + 0.5, f0 + (f1 - f0) * 0.3, f1 - 5, { col: C.ink })); });
    } else if (kind === 'ported') {
      this.barrel(y, f0, f1, r, rb, { col, seg: 12 });
      const n = o.n || 3, L = (f1 - f0 - 12) / n;
      this.detail(() => { for (let i = 0; i < n; i++) this.box(2 * r + 1, y - r * 0.42, y + r * 0.42, f0 + 8 + i * L, f0 + 8 + i * L + L * 0.5, { col: C.ink }); });
    } else if (kind === 'block') {
      const w = o.w || r * 2.6, h = o.h || r * 2;
      this.loft([[f0, r * 1.7, y - r * 0.85, y + r * 0.85, 3], [f0 + 9, w, y - h / 2, y + h / 2, 4], [f1, w, y - h / 2, y + h / 2, 4]], { col });
      this.detail(() => this.lathe([[f1 - 2, rb + 3], [f1 + 0.6, rb + 2.4], [f1 + 0.6, rb, C.ink], [f1 - 1, 0, C.ink]], { y, col: C.g3 }));
      const n = o.n || 2, L = (f1 - f0 - 12) / n;
      this.detail(() => { for (let i = 0; i < n; i++) this.prism([[f0 + 14 + i * L, y - h * 0.32], [f0 + 14 + i * L + L * 0.45, y - h * 0.32], [f0 + 8 + i * L + L * 0.45, y + h * 0.32], [f0 + 8 + i * L, y + h * 0.32]], w + 1, { col: C.ink }); });
    } else if (kind === 'cone') {
      this.lathe(this.lod ? [[f0, r * 0.8], [f1, r * 1.12, C.ink], [f1, 0]]
        : [[f0, r * 0.8], [f0 + 6, r * 0.86], [f1 - 5, r * 1.12], [f1, r * 1.12], [f1, rb * 1.5, C.ink], [f1 - 22, rb, C.ink], [f1 - 22, 0]], { y, col, crease: 0.9 });
      this.detail(() => { for (let i = 0; i < 4; i++) this.at({ y, rz: i * PI / 2 + PI / 4 }, () => this.box(3, r * 0.75, r * 1.13, f0 + 12, f1 - 9, { col: C.ink })); });
    } else if (kind === 'slant') {
      const c = Math.min(1.5, (r - rb) * 0.4);
      const cut = (q) => (q[1] - y) / r;
      const seg = this.lod ? 6 : 12, ring = (f, rr, s) => { const a = []; for (let j = 0; j < seg; j++) { const t = PI / seg + j / seg * TAU; const q = [Math.cos(t) * rr, y + Math.sin(t) * rr, 0]; q[2] = f - (s ? (cut(q) + 1) * s : 0); a.push(q); } return a; };
      this.skin([ring(f0, r), ring(f1 - c, r, 8), ring(f1, r - c, 8), ring(f1, rb, 8), ring(f1 - 20, rb)], { col, cols: [0, 0, 0, C.ink], crease: 0.8 });
    }
    return this;
  }
  /** Folded bipod: clamp block at f, legs lying forward (dir 1) or back (dir -1). */
  bipod(f, y, len, dir, spread, o = {}) {
    const col = o.col === undefined ? C.g1 : o.col;
    this.box(spread * 2 - 2, y - 6, y + 9, f - 9, f + 9, { col, bev: 3 });
    for (const s of [-1, 1]) {
      this.rod([s * spread, y, f], [s * (spread + 3), y - 5, f + dir * len * 0.52], 4.6, { col: C.g2, seg: 7 });
      this.rod([s * (spread + 3), y - 5, f + dir * len * 0.46], [s * (spread + 5), y - 9, f + dir * len], 3.2, { col: C.g3, seg: 6 });
      this.loft([[f + dir * (len - 3), 9, y - 15, y - 5, 2], [f + dir * (len + 9), 11, y - 17, y - 5, 3]], { x: s * (spread + 5), col: C.rubber });
    }
    return this;
  }
}

// ------------------------------------------------------------------------------------------ ammunition

// [rim radius, case length, neck radius, overall length] in mm; pistol cases are straight.
const ROUND = {
  p9: [5, 19, 5, 29], p45: [6, 22, 6, 32], magnum: [6, 33, 6, 42], pdw: [4.2, 27, 3.1, 40],
  r5: [5, 40, 3.3, 57], r7s: [5.8, 36, 4.3, 56], r7: [6.1, 48, 4.4, 70], r8: [6.9, 60, 5, 90], shell: [10.6, 62, 10.4, 62],
};
/** One cartridge along +f with its rim at [x, y, f]. */
function cartridge(p, kind, x, y, f, o = {}) {
  const [r, cl, nr, tl] = ROUND[kind];
  const seg = o.seg || 8;
  if (kind === 'shell') {
    p.lathe([[f, r + 1.1, C.brass], [f + 1.8, r + 1.1, C.brass], [f + 1.8, r, C.brass], [f + 15, r, C.brass], [f + 15, r - 0.5], [f + cl - 2, r - 0.5], [f + cl, r - 2.4]], { x, y, seg: o.seg || 10, col: o.hull || C.hull, phase: 0 });
    return;
  }
  const nose = tl - cl;
  if (nr === r) {
    p.lathe([[f, r], [f + cl, r, C.copper], [f + cl + nose * 0.45, r * 0.86, C.copper], [f + cl + nose * 0.85, r * 0.5, C.copper], [f + tl, 0]], { x, y, seg, col: C.brass, crease: 0.8 });
  } else {
    p.lathe([[f, r], [f + cl * 0.76, r * 0.95], [f + cl * 0.9, nr], [f + cl, nr, C.copper], [f + cl + nose * 0.5, nr * 0.78, C.copper], [f + tl, 0]], { x, y, seg, col: C.brass, crease: 0.93 });
  }
}

// ------------------------------------------------------------------------------------------ model context

class Model {
  constructor(id, lod) {
    this.id = id; this.lod = lod; this.def = WEAPONS[id] || null;
    this.parts = []; this.byName = {}; this.anchors = {};
    this.mount = null; this.tip = null;
    this.gripRake = 0.3; this.gripWidth = 30; this.foreWidth = 40;
    this.support = !this.def || this.def.cls === 'pistol' ? 'wrap' : 'under';
    this._id = 0;
    this.accent = this.def ? C[this.def.cls] : C.yellow;
  }
  nextId() { this._id++; return 24 + ((this._id * 67) % 227); }
  part(name, pivot = [0, 0, 0], data = { type: 'fixed' }, parent = 'root') {
    const p = new Part(this, name, pivot, parent, data);
    this.parts.push(p); this.byName[name] = p;
    return p;
  }
  /** axis: [x, y, f]; travel in mm. */
  slider(name, pivot, axis, travel, extra = {}, parent = 'root') {
    const l = Math.hypot(axis[0], axis[1], axis[2]);
    return this.part(name, pivot, { type: 'slide', axis: new THREE.Vector3(axis[0] / l, axis[1] / l, -axis[2] / l), travel: travel * MM, ...extra }, parent);
  }
  /** axis: real weapon-space [x, y, z], right-hand rule; travel in radians. */
  hinge(name, pivot, axis, travel, extra = {}, parent = 'root') {
    return this.part(name, pivot, { type: 'rotate', axis: new THREE.Vector3(...axis).normalize(), travel, ...extra }, parent);
  }
  anchor(name, x, y, f) { this.anchors[name] = new THREE.Vector3(x * MM, y * MM, -f * MM); }

  trigger(f, y, o = {}) {
    const t = this.hinge('trigger', [0, y, f], [-1, 0, 0], 0.3);
    const blade = (g) => t.sweep([[g - 1, y + 5], [g + 1, y - 6, 8], [g - 2, y - 16, 10], [g + 5, y - 25]], (s) => [o.w || 7, 4.6 - s * 1.6, 0], { col: C.g3, rs: 2 });
    if (o.double) { blade(f - 8); blade(f + 9); } else blade(f);
    this.anchor('trigger', 0, y - 14, f + 2);
    return t;
  }
  carrier(port, w, travel, col = C.g4) {
    const [a, b, y0, y1] = port, h = w / 2;
    const c = this.slider('carrier', [0, (y0 + y1) / 2, b], [0, 0, -1], travel);
    if (!this.lod) {
      c.box(h - 6, y0 + 1.5, y1 - 1.5, a + 1, b - 1, { x: h / 2 + 0.5, col, bev: 2 });
      c.box(2, y0 + 5, y1 - 5, a + 7, b - 12, { x: h - 2.4, col: C.g2 });
    }
    this.anchor('eject', h + 2, (y0 + y1) / 2, (a + b) / 2);
    return c;
  }

  /**
   * Box magazine as a swept section. o: f, y (top centre), rake (0 = straight down, + = bottom forward),
   * curve (extra forward bend over the length), len, depth (front-back), w, ribs, base height, round kind, rock.
   */
  magazine(o) {
    if (!o.kind) this.magSpec = o;
    const rake = o.rake || 0, curve = o.curve || 0, L = o.len, n = curve ? (this.lod ? 3 : Math.max(5, Math.ceil(curve * 11))) : 1;
    const ds = 1;
    const at = (s) => {                          // point and heading at arc length s (mm)
      let f = o.f, y = o.y;
      const N = Math.max(1, Math.round(Math.abs(s) / ds)), h = s / N;
      for (let i = 0; i < N; i++) { const a = rake + curve * ((i + 0.5) * h) / L; f += Math.sin(a) * h; y -= Math.cos(a) * h; }
      return [f, y, rake + curve * s / L];
    };
    const seg = (s0, s1, sec, k, oo) => {
      const path = [];
      for (let i = 0; i <= k; i++) { const q = at(s0 + (s1 - s0) * i / k); path.push([q[0], q[1]]); }
      return m.sweep(path, sec, oo);
    };
    const d = o.depth, w = o.w, col = o.col === undefined ? C.g2 : o.col;
    const pivot = o.rock ? [0, o.y - 4, o.f + d / 2 - 2] : [0, o.y, o.f];
    const m = this.slider('mag', pivot, [0, -Math.cos(rake), Math.sin(rake)], o.travel || 90, o.rock ? { rock: 0.42 } : {});
    m.data.kind = o.kind || 'std'; m.data.loop = !!o.loop;
    if (o.step && this.lod) { seg(0, o.step, [w, d, 0], Math.max(1, n - 1), { col }); seg(o.step, L, [w + (o.fat || 3), d + 2.5, 0], 1, { col: o.addCol }); } else if (o.step) {
      // Lengthened: the plain body ends in a collar, the added length is a sleeve in the weapon's colour.
      const s0 = o.step, W = w + (o.fat || 3), k = Math.max(1, Math.round(n * (1 - s0 / L)));
      seg(0, s0, [w, d, 3.5], Math.max(1, n - k), { col });
      if (o.fat > 6) seg(s0 - 16, s0 + 2, (t) => [w + (W - w) * t, d + 2 * t, 3.5], 1, { col });
      seg(s0, L, [W, d + 2.5, 4], k, { col: o.addCol });
      m.detail(() => {
        seg(s0 - 1, s0 + 6, [W + 2.4, d + 5, 3.5], 1, { col: C.g1 });
        for (const x of [0.34, 0.6, 0.86]) { const q = s0 + 6 + (L - s0 - 12) * x; seg(q, q + 3.2, [W + 1.2, d + 3.6, 3.5], 1, { col: C.g1 }); }
      });
    } else seg(0, L, [w, d, 3.5], n, { col });
    m.detail(() => {
      const nr = o.step ? 0 : o.ribs === undefined ? 4 : o.ribs;
      const from = o.ribFrom || 0.34;
      for (let i = 0; i < nr; i++) { const s = L * (from + (0.94 - from) * (i / Math.max(1, nr))); seg(s, s + (o.ribW || 5), [w + 2, d + 1.6, 3.5], 1, { col: o.ribCol || col }); }
      if (o.spine && !o.step) seg(L * 0.2, L * 0.97, [w + 1.6, d * 0.24, 0], n, { col: o.ribCol || col });
      const q = at(3);
      m.at({ f: q[0], y: q[1], rx: -q[2] }, () => m.box(w - 6, -1, 4, -d / 2 + 3, d / 2 - 5, { col: C.g3 }));
    });
    const bh = o.base || 9;
    seg(L - 2, L + bh, (t) => [w + (o.step ? o.fat || 3 : 0) + 5 - t * 1.5, d + (o.lip || 7), 3], 1, { col: o.baseCol === undefined ? C.g1 : o.baseCol });
    { const e = at(L + bh); m.data.base = (e[1] - d / 2 * Math.abs(Math.sin(e[2])) - pivot[1]) * MM; }
    if (o.loop) {
      // Webbing loop under the floor plate: two fingers go in and pull.
      const e = at(L + bh - 1), a = Math.min(d * 0.36, 20);
      m.at({ f: e[0], y: e[1], rx: -e[2] }, () => {
        m.sweep([[-a, 3], [-a - 3, -17, 8], [-a * 0.4, -27, 10], [a * 0.4, -27, 10], [a + 3, -17, 8], [a, 3]], [Math.min(15, w - 4), 3.4, 0], { col: this.accent, rs: 3 });
        m.detail(() => m.box(Math.min(17, w - 2), -2.5, 1.5, -a - 4, a + 4, { col: C.ink }));
      });
    }
    if (!this.lod && o.round) {
      const r = this.part('magRounds', pivot, { type: 'fixed' }, 'mag');
      const R = ROUND[o.round][0], tl = ROUND[o.round][3];
      const q = at(0);
      r.at({ f: q[0], y: q[1], rx: -q[2] }, () => {
        cartridge(r, o.round, 0, R * 0.75 + 1, -tl / 2);
        cartridge(r, o.round, -Math.max(0, w / 2 - R - 4), -R * 0.75, -tl / 2);
      });
    }
    const g = at(o.gripAt === undefined ? L * 0.68 : o.gripAt);
    this.anchor('magWell', 0, o.wellY === undefined ? o.y - 12 : o.wellY, o.f);
    this.anchor('magGrip', 0, g[1], g[0]);
    this.magAt = at;
    return m;
  }

  /** Charging handle: a stud on one side of the weapon. */
  handle(x0, y, f, travel, o = {}) {
    const s = Math.sign(x0), L = o.len || 24;
    const h = this.slider('bolt', [x0, y, f], [0, 0, -1], travel, { reciprocates: !!o.reciprocates });
    h.box(5, y - 5.5, y + 5.5, f - 14, f + 9, { x: x0 + s * 1, col: C.g3, bev: 1.6 });
    h.rod([x0 + s * 1, y, f], [x0 + s * L, y + (o.rise || 0), f - (o.sweep || 0)], [o.r || 4, (o.r || 4) * 0.9], { col: C.g3, seg: 8 });
    const e = [x0 + s * L, y + (o.rise || 0), f - (o.sweep || 0)];
    if (o.hook) h.box(9, e[1] - 8, e[1] + 8, e[2] - 6, e[2] + 7, { x: e[0], col: o.col || this.accent, bev: 3, end: 1.5 });
    else h.rod([e[0] - s * 5, e[1], e[2]], [e[0] + s * 8, e[1], e[2]], o.knob || 6.6, { col: o.col || this.accent, seg: 9 });
    this.anchor('bolt', e[0], e[1], e[2]);
    return h;
  }
  /** Slot the handle runs in. */
  slot(b, x, y, f0, f1, h = 5) { b.box(1.4, y - h / 2, y + h / 2, f0, f1, { x, col: C.ink }); }

  /** Pistol slide with an open ejection port (upper right). */
  slideShell(s, o) {
    const { w, y0, y1, f0, f1, port, bt = 6, col } = o, h = w / 2;
    if (this.lod) { s.loft([[f0, w, y0, y1, [bt, 0]], [o.nose ? f1 - o.nose : f1, w, y0, y1, [bt, 0]], [f1, o.nose ? w - 4 : w, y0 + (o.nose ? 2 : 0), y1 - (o.nose ? 4 : 0), [bt, 0]]], { col }); return; }
    const [a, b] = port;
    s.group(() => {
      s.loft([[f0, w - 2, y0, y1 - 2, [bt, 1]], [f0 + 5, w, y0, y1, [bt, 1]], [a, w, y0, y1, [bt, 1]]], { col });
      s.loft([[b, w, y0, y1, [bt, 1]], [f1 - (o.nose || 6), w, y0, y1, [bt, 1]], [f1, w - (o.nose ? 4 : 2), y0 + (o.nose ? 2.5 : 0.5), y1 - (o.nose ? 4 : 1.5), [bt, 2]]], { col });
      s.plate([[-h, y0 + 1], [-h + 1, y0], [-h + 6, y0], [-h + 6, y1], [-h + bt, y1], [-h, y1 - bt]], a, b, { col });
      const yr = o.portY === undefined ? (y0 + y1) / 2 : o.portY;
      s.plate([[h, y0 + 1], [h, yr], [h - 5, yr], [h - 5, y0], [h - 1, y0]], a, b, { col });
    });
  }
}

// ------------------------------------------------------------------------------------------ iron sights

function rearSight(p, kind, f, yb, yc, col = C.g1) {
  if (kind === 'ring') {
    p.box(17, yb, yb + 5, f - 8, f + 8, { col, bev: 1.5 });
    p.box(7, yb + 4, yc - 7, f - 3, f + 3, { col });
    p.pipe(yc, f - 2.2, f + 2.2, 9.4, 6.4, { seg: 14, lodSeg: 6, col, inner: C.ink, lip: 1 });
    p.detail(() => { for (const s of [-1, 1]) p.prism([[f - 6, yb + 3], [f + 6, yb + 3], [f + 3, yc + 5, 2], [f - 3, yc + 5, 2]], 2.6, { x: s * 12.6, col }); });
  } else if (kind === 'peep') {
    p.box(20, yb, yb + 6, f - 9, f + 9, { col, bev: 1.5 });
    const o = []; for (let i = 0; i < 10; i++) { const t = i / 10 * TAU; o.push([Math.cos(t) * 5.6, yc + Math.sin(t) * 5.6]); }
    p.plate([[-10, yb + 5], [10, yb + 5], [10, yc + 5, 5], [6, yc + 10, 4], [-6, yc + 10, 4], [-10, yc + 5, 5]], f - 2, f + 2, { col, holes: [o], keepHoles: true, holeCol: C.ink, rs: 2 });
    p.detail(() => p.rod([10, yb + 9, f], [15, yb + 9, f], 4.4, { col: C.g3, seg: 8 }));
  } else {                                       // 'notch'
    const w = kind === 'notchS' ? 8.5 : 11, n = kind === 'notchS' ? 2.9 : 3.4;
    p.plate([[-w, yb], [w, yb], [w, yc + 1.2, 1.5], [n, yc + 1.2], [n, yc - 4.6], [-n, yc - 4.6], [-n, yc + 1.2], [-w, yc + 1.2, 1.5]], f - 3, f + 3, { col, rs: 1 });
    p.detail(() => { for (const s of [-1, 1]) p.box(2.2, yc - 2.6, yc - 0.4, f - 3.4, f - 2.8, { x: s * (n + 2.4), col: C.g4 }); });
  }
}
function frontSight(p, kind, f, yb, yc, col = C.g1, tip = C.red) {
  const top = yc - 0.5;
  if (kind === 'wings' || kind === 'hood') {
    p.box(kind === 'hood' ? 12 : 20, yb, yb + 5, f - 8, f + 8, { col, bev: 1.5 });
    p.loft([[f - 5, 7, yb + 4, yc - 11], [f + 5, 7, yb + 4, yc - 11]], { col });
    p.box(3, yb + 4, top, f - 1.6, f + 1.6, { col: C.ink });
    p.box(3.1, top - 4, top + 0.02, f - 2, f + 1.7, { col: tip });
    if (kind === 'hood') p.pipe(yc, f - 5, f + 5, 12, 9.8, { seg: 14, lodSeg: 6, col, inner: C.ink });
    else for (const s of [-1, 1]) p.prism([[f - 7, yb + 3], [f + 7, yb + 3], [f + 4, yc + 6, 3], [f - 1, yc + 6, 3]], 2.8, { x: s * 9.6, col });
  } else if (kind === 'bead') {
    p.box(4, yb - 1, yb + 2, f - 5, f + 4, { col });
    p.rod([0, yb, f], [0, top - 2.5, f], 1.5, { col, seg: 6 });
    p.lathe([[f - 2.6, 0], [f - 1.9, 1.9], [f, 2.6], [f + 1.9, 1.9], [f + 2.6, 0]], { y: top - 2.6, seg: 8, col: tip, crease: 0.2 });
  } else {                                       // 'blade'
    p.prism([[f - 15, yb], [f + 5, yb], [f + 5, top - 1.5], [f + 3, top], [f, top]], kind === 'bladeS' ? 3.4 : 3.8, { col });
    p.prism([[f - 7.5, top - 5.5], [f - 0.4, top - 5.5], [f - 0.4, top + 0.05], [f - 1.6, top + 0.05]], kind === 'bladeS' ? 3.7 : 4.1, { col: tip });
  }
}

// ------------------------------------------------------------------------------------------ optics

// Each returns { eye: [x, y, f], lenses: [...], relief } for the rail surface y at position f.
const LENS = { none: 0, dot: 1, holo: 2, scope: 3 };

function optic(p, kind, y, f, o, accent) {
  if (kind === 'dot') return o.mini ? dotMini(p, y, f, accent) : dotTube(p, y, f, accent);
  if (kind === 'holo') return holo(p, y, f, o.mini ? 0.78 : 1, accent);
  return scope(p, y, o.scopeF === undefined ? f - 90 : o.scopeF, o.scopeLen || 225, o.scopeObj || 20, accent);
}
function dotMini(p, y, f, accent) {               // small open reflex: a rounded window on a flat base
  const c = y + 18;
  p.loft([[f - 24, 23, y - 1, y + 5, [2, 0]], [f + 20, 24, y - 1, y + 6, [2, 0]]], { col: C.g1 });
  p.plate([[-15, y + 3], [15, y + 3], [15.4, c + 7, 7], [10, c + 13.6, 6], [-10, c + 13.6, 6], [-15.4, c + 7, 7]], f + 4, f + 13,
    { col: C.g1, holes: [[[-12, c - 9.5, 3], [12, c - 9.5, 3], [12, c + 6, 6], [8, c + 10.6, 5], [-8, c + 10.6, 5], [-12, c + 6, 6]]], keepHoles: true, holeCol: C.ink, bev: 1, rs: 2 });
  p.detail(() => {
    p.box(12, y + 4, y + 8, f - 20, f - 6, { col: C.g2, bev: 1 });
    p.rod([12, y + 8, f - 4], [17, y + 8, f - 4], 3.4, { col: accent, seg: 8 });
  });
  return { eye: [0, c + 0.4, f + 8], relief: 0.2, lenses: [{ y: c + 0.4, f: f + 8, w: 11.9, h: 9.9, kind: LENS.dot }] };
}
function dotTube(p, y, f, accent) {               // short tube on a riser with a hooded front
  const c = y + 31;
  p.loft([[f - 20, 24, y - 1, y + 9, [2, 1]], [f + 20, 24, y - 1, y + 9, [2, 1]]], { col: C.g1 });
  p.loft([[f - 14, 14, y + 8, c - 13], [f + 14, 14, y + 8, c - 13]], { col: C.g1 });
  p.lathe(p.lod ? [[f - 30, 14.4], [f - 30, 18], [f + 34, 18.6], [f + 34, 15.4, C.ink]]
    : [[f - 30, 14.4], [f - 30, 17], [f - 27, 18], [f - 16, 18], [f - 14, 17], [f + 12, 17], [f + 14, 18.6], [f + 34, 18.6], [f + 34, 16], [f + 14, 15.4, C.ink], [f - 28, 14.4, C.ink]], { y: c, seg: 18, lodSeg: 8, loop: true, col: C.g2 });
  p.detail(() => {
    p.lathe([[f - 5, 19.6], [f + 6, 19.6], [f + 6, 16], [f - 5, 16]], { y: c, seg: 18, loop: true, col: accent });
    p.at({ y: c, f: f + 0.5 }, () => p.rod([0, 15, 0], [0, 25, 0], 6, { col: C.g1, seg: 10 }));
    p.rod([15, c, f + 0.5], [26, c, f + 0.5], 7.4, { col: C.g1, seg: 10 });
    p.rod([11, y + 4, f - 10], [17, y + 4, f - 10], 4, { col: C.g3, seg: 8 });
    p.rod([11, y + 4, f + 10], [17, y + 4, f + 10], 4, { col: C.g3, seg: 8 });
  });
  return { eye: [0, c, f - 26], relief: 0.13, lenses: [{ y: c, f: f + 13, r: 15, kind: LENS.dot }, { y: c, f: f - 27, r: 14.2, kind: LENS.none }] };
}
function holo(p, y, f, s, accent) {               // boxy hood with a wide window
  const c = y + 15 * s + 17 * s, W = 23 * s, w = 18.6 * s, t = c + 19 * s, b = c - 13.4 * s;
  const X = (v) => v * s;
  p.loft([[f - X(42), X(30), y - 1, y + X(13), [3, 1]], [f + X(38), X(34), y - 1, y + X(15), [3, 1]]], { col: C.g1 });
  p.plate([[-W, y + X(8)], [W, y + X(8)], [W, t - X(8), 5], [W - X(7), t, 5], [-W + X(7), t, 5], [-W, t - X(8), 5]], f - X(4), f + X(32),
    { col: C.g2, holes: [[[-w, b, 3], [w, b, 3], [w, t - X(9), 4], [w - X(5), t - X(4), 4], [-w + X(5), t - X(4), 4], [-w, t - X(9), 4]]], keepHoles: true, holeCol: C.ink, bev: 1.4, rs: 2 });
  p.box(X(47), y + X(3), y + X(11), f + X(6), f + X(26), { col: accent, bev: 1.5 });
  p.detail(() => {
    p.lathe([[f - X(40), 0], [f - X(40), X(8)], [f - X(8), X(8)], [f - X(8), 0]], { y: y + X(12), x: -X(6), seg: 10, col: C.g1 });
    for (let i = 0; i < 2; i++) p.box(X(6), y + X(12), y + X(15), f - X(34) + i * X(12), f - X(26) + i * X(12), { x: X(9), col: C.g3 });
  });
  return { eye: [0, c + X(1), f + X(4)], relief: 0.16, lenses: [{ y: (b + t - X(4)) / 2, f: f + X(16), w: w, h: (t - X(4) - b) / 2, kind: LENS.holo }] };
}
function scope(p, y, f0, len, obj, accent) {
  const c = y + Math.max(33, obj + 13), f1 = f0 + len, m = f0 + len * 0.47;
  if (p.lod) {
    p.lathe([[f0, 0, C.ink], [f0, 19.6], [f0 + 34, 19.6], [f0 + 48, 15.4], [f1 - 66, 15.4], [f1 - 40, obj + 3.4], [f1, obj + 3.4, C.ink], [f1, 0]], { y: c, lodSeg: 6, col: C.g1 });
    p.box(22, c - 14, c + 30, m - 10, m + 10, { col: C.g1 });
    for (const q of [m - 42, m + 34]) p.box(20, y - 1, c - 10, q - 8, q + 8, { col: C.g2 });
    return { eye: [0, c, f0 + 3], relief: 0.075, lenses: null };
  }
  p.lathe([
    [f0, 16], [f0, 18.6], [f0 + 6, 19.6], [f0 + 34, 19.6], [f0 + 48, 15.4], [f1 - 66, 15.4], [f1 - 40, obj + 3.4], [f1, obj + 3.4],
    [f1, obj + 0.6, C.ink], [f1 - 42, obj - 1, C.ink], [f1 - 66, 12.8, C.ink], [f0 + 46, 12.8, C.ink], [f0 + 34, 16, C.ink],
  ], { y: c, seg: 18, lodSeg: 8, loop: true, col: C.g1, crease: 0.86 });
  p.lathe([[f0 + 36, 15], [f0 + 36, 17.8], [f0 + 47, 17.8], [f0 + 47, 15]], { y: c, seg: 16, loop: true, col: accent });
  p.lathe([[f1 - 9, obj + 2], [f1 - 9, obj + 4.4], [f1 - 4, obj + 4.4], [f1 - 4, obj + 2]], { y: c, seg: 18, lodSeg: 8, loop: true, col: accent });
  const eye = [];                                 // the turret saddle is a frame: the light path stays open
  for (let i = 0; i < 12; i++) { const t = i / 12 * TAU; eye.push([Math.cos(t) * 13.6, c + Math.sin(t) * 13.6]); }
  p.plate([[-16.5, c - 17, 7], [16.5, c - 17, 7], [16.5, c + 17, 7], [-16.5, c + 17, 7]], m - 15, m + 15, { col: C.g1, holes: [eye], keepHoles: true, bev: 1.5 });
  p.detail(() => {
    p.rod([0, c + 14, m], [0, c + 21, m], 9, { col: C.g2, seg: 10 });
    p.rod([0, c + 20.5, m], [0, c + 31, m], 10.4, { col: C.g1, seg: 12 });
    p.rod([12, c, m], [20, c, m], 9, { col: C.g2, seg: 10 });
    p.rod([19.5, c, m], [29, c, m], 10.4, { col: C.g1, seg: 12 });
  });
  for (const q of [m - 42, m + 34]) {
    p.lathe([[q - 7, 15], [q - 7, 19], [q + 7, 19], [q + 7, 15]], { y: c, seg: 14, lodSeg: 6, loop: true, col: C.g2 });
    p.loft([[q - 8, 24, y - 1, y + 8, [2, 0]], [q + 8, 24, y - 1, y + 8, [2, 0]]], { col: C.g2 });
    p.box(12, y + 7, c - 16, q - 6, q + 6, { col: C.g2 });
    p.detail(() => p.rod([11, y + 4, q], [17, y + 4, q], 3.6, { col: C.g3, seg: 7 }));
  }
  return { eye: [0, c, f0 + 3], relief: 0.075, lenses: [{ y: c, f: f0 + 4, r: 16, kind: LENS.scope }, { y: c, f: f1 - 5, r: obj + 0.6, kind: LENS.none }] };
}

// ------------------------------------------------------------------------------------------ add-ons

const SIDE = { L: [-1, 0], R: [1, 0], B: [0, -1], T: [0, 1] };
function laserBox(p, at, accent) {
  const [x, y, f, side] = at, d = SIDE[side], cx = x + d[0] * 13, cy = y + d[1] * 13;
  if (p.lod) { p.box(17, cy - 9, cy + 10, f - 22, f + 23, { x: cx, col: C.g1 }); return [cx, cy + 2.6, f + 26]; }
  p.box(d[0] ? 6 : 14, cy - (d[0] ? 7 : 13), cy + (d[0] ? 7 : 13), f - 15, f + 13, { x: x + d[0] * 2, col: C.g3 });
  p.loft([[f - 22, 19, cy - 10, cy + 10, 3], [f + 22, 19, cy - 10, cy + 10, 3]], { x: cx, col: C.g1, end: 1.5 });
  p.lathe([[f + 21, 5.2], [f + 26, 5.2], [f + 26, 3.4, C.red], [f + 24, 3.4, C.red], [f + 24, 0]], { x: cx, y: cy + 2.6, seg: 10, col: C.g3 });
  p.detail(() => p.box(7, cy + 9, cy + 12, f - 12, f + 2, { x: cx, col: accent, bev: 1 }));
  return [cx, cy + 2.6, f + 26];
}
function torch(p, at, accent) {
  const [x, y, f, side] = at, d = SIDE[side], cx = x + d[0] * 15, cy = y + d[1] * 15;
  if (p.lod) { p.lathe([[f - 38, 9], [f + 42, 13.6, C.yellow], [f + 42, 0]], { x: cx, y: cy, lodSeg: 5, col: C.g1 }); return [cx, cy, f + 42]; }
  p.box(d[0] ? 8 : 14, cy - (d[0] ? 7 : 14), cy + (d[0] ? 7 : 14), f - 12, f + 12, { x: x + d[0] * 3, col: C.g3 });
  p.lathe([[f - 38, 0], [f - 38, 8], [f - 35, 10], [f + 20, 10], [f + 28, 13.6], [f + 42, 13.6], [f + 42, 11.4, C.g4], [f + 36, 9, C.yellow], [f + 34, 0]], { x: cx, y: cy, seg: 12, col: C.g1, crease: 0.86 });
  p.detail(() => {
    // Notched bezel, so that the head reads as a lamp from the side as well.
    for (let i = 0; i < 6; i++) p.at({ x: cx, y: cy, rz: i * PI / 3 }, () => p.box(4.6, 11.6, 14.6, f + 37, f + 44.4, { col: C.g3 }));
    p.lathe([[f - 8, 9], [f - 8, 11.6], [f + 8, 11.6], [f + 8, 9]], { x: cx, y: cy, seg: 12, loop: true, col: C.g2 });
    p.lathe([[f - 43, 0], [f - 43, 5.5], [f - 37, 5.5], [f - 37, 0]], { x: cx, y: cy, seg: 8, col: accent });
  });
  return [cx, cy, f + 42];
}

/** Side-venting brake: a slim collar and three swept chevrons between two rails, open to both sides. */
function brake(p, tip) {
  const { y, f, r, back = 14, rb } = tip, w = r * 1.42, h = r * 0.84, a = f - Math.min(back, 40), b = f + 50, s0 = Math.max(a + 8, f - 14);
  if (p.lod) {
    p.lathe([[a, r * 0.6], [b, r * 0.5, C.ink], [b, 0]], { y, lodSeg: 5, col: C.g2 });
    for (const c of [s0 + 6, b - 8]) p.box(w * 1.9, y - h, y + h, c - 9, c + 4, { col: C.g1 });
    return [0, y, b];
  }
  p.lathe([[a, r * 0.5], [a + 3, r * 0.68], [s0 + 6, r * 0.68], [s0 + 6, 0]], { y, seg: 12, lodSeg: 6, col: C.g2 });
  p.lathe([[s0, r * 0.46], [b - 1, r * 0.46], [b, r * 0.42], [b, rb, C.ink], [b - 18, rb, C.ink], [b - 18, 0]], { y, seg: 12, lodSeg: 5, col: C.g3 });
  const n = 3, st = (b - s0 - 12) / (n - 1);
  for (let i = 0; i < n; i++) {
    const c = s0 + 6 + i * st, k = i === n - 1 ? 1 : 0.92;       // chevrons: the wings point back at the shooter
    p.slab([[0, c + 6], [w * k, c - 6, 2], [w * k, c - 11, 2], [0, c], [-w * k, c - 11, 2], [-w * k, c - 6, 2]], y - h, y + h, { col: i === n - 1 ? C.g1 : C.g2, bev: 1 });
  }
  for (const q of [-1, 1]) p.box(r * 0.62, y + q * h - 2.4, y + q * h + 2.4, s0, b - 4, { col: C.g1, bev: 1 });
  p.detail(() => p.box(r * 0.3, y + h + 2, y + h + 4.4, s0 + 4, b - 14, { col: p.ctx.accent }));
  return [0, y, b];
}
/** Compensator: a round body with a flat keel on top, three slanted ports in it and a crown of prongs. */
function comp(p, tip) {
  const { y, f, r, back = 14, rb } = tip, R = r * 0.76, a = f - Math.min(back, 30), b = f + 40, s0 = Math.max(a + 6, f - 12);
  if (p.lod) { p.lathe([[a, R * 0.8], [b - 12, R], [b, R * 1.16, C.ink], [b, 0]], { y, lodSeg: 6, col: C.g2 }); p.box(r * 0.78, y + R * 0.5, y + R * 1.42, s0, b - 13, { col: C.g1 }); return [0, y, b]; }
  p.lathe( [[a, R * 0.66], [a + 4, R * 0.86], [s0, R], [b - 16, R], [b - 13, R * 0.86], [b - 10, R * 0.86], [b - 7, R * 1.1], [b, R * 1.18], [b, rb + 3, C.ink], [b - 12, rb, C.ink], [b - 12, 0]], { y, seg: 14, lodSeg: 6, col: C.g2, crease: 0.82 });
  p.loft([[s0 - 2, r * 0.5, y + R * 0.5, y + R * 0.95, 2], [s0 + 6, r * 0.78, y + R * 0.5, y + R * 1.42, 2.5], [b - 13, r * 0.78, y + R * 0.5, y + R * 1.42, 2.5]], { col: C.g1 });
  p.detail(() => {
    for (let i = 0; i < 3; i++) { const c = s0 + 11 + i * (b - s0 - 30) / 2; p.box(r * 0.52, y + R * 1.3, y + R * 1.42 + 0.7, c - 2.6, c + 2.6, { col: C.ink }); for (const q of [-1, 1]) p.box(0.9, y + R * 0.95, y + R * 1.3, c - 2.6, c + 2.6, { x: q * r * 0.39, col: C.ink }); }
    for (let i = 0; i < 4; i++) p.at({ y, rz: i * PI / 2 + PI / 4 }, () => p.box(r * 0.3, R * 0.6, R * 1.24, b - 9, b + 0.6, { col: C.ink }));
    p.lathe([[s0 + 1, R - 1], [s0 + 1, R + 0.9], [s0 + 4.5, R + 0.9], [s0 + 4.5, R - 1]], { y, seg: 14, loop: true, col: p.ctx.accent });
  });
  return [0, y, b];
}
/** Grips under the handguard. at = [underside y, f]. Returns the anchor the support hand uses. */
function foreGrip(p, kind, at, accent) {
  const [y, f] = at, t = y - 7;
  if (p.lod) {                                       // from afar: the silhouette in one solid
    if (kind === 'angled') p.prism([[f + 50, y], [f + 16, t - 13], [f - 24, t - 40], [f - 40, t - 37], [f - 34, y]], 25, { col: C.g1 });
    else if (kind === 'vertical') p.loft([[f - 14, 25, t - 76, y + 2], [f + 17, 25, t - 76, y + 2]], { col: C.g1 });
    else p.at({ y, f, rx: -PI / 2 }, () => p.lathe([[-2, 15], [17, 11], [51, 18.5], [51, 0]], { lodSeg: 5, col: C.g1 }));
    return { at: [0, kind === 'vertical' ? t - 36 : kind === 'stubby' ? t - 18 : t - 17, kind === 'vertical' ? f + 2 : kind === 'stubby' ? f : f + 6], support: kind === 'vertical' ? 'foregrip' : kind };
  }
  p.box(19, y - 4, y + 5, f - 21, f + 21, { col: C.g1, bev: 1 });
  if (kind === 'vertical') {                         // waisted post, a little forward, with a coloured heel cap
    p.box(23, t - 3, y - 2, f - 17, f + 17, { col: C.g2, bev: 2 });
    p.prism([[f - 13, t], [f + 14, t], [f + 13, t - 12, 6], [f + 16, t - 40, 24], [f + 21, t - 70, 4], [f - 7, t - 74, 4], [f - 9, t - 40, 24], [f - 14, t - 12, 6]], 25, { col: C.g1, bev: 6.5 });
    p.detail(() => { for (let i = 0; i < 4; i++) { const q = t - 18 - i * 11, d = i * 1.6; p.prism([[f - 6 + d, q], [f + 11 + d, q + 1], [f + 11 + d, q - 3], [f - 6 + d, q - 4]], 26.2, { col: C.ink }); } });
    p.prism([[f - 8, t - 70, 3], [f + 22, t - 66, 3], [f + 23, t - 75, 4], [f - 8, t - 80, 4]], 28, { col: accent, bev: 3 });
    return { at: [0, t - 36, f + 2], support: 'foregrip' };
  }
  if (kind === 'stubby') {                           // short bell: narrow neck, wide foot
    p.at({ y: t, f, rx: -PI / 2 }, () => p.lathe(p.lod ? [[-2, 15], [10, 11], [38, 18], [44, 0]] : [[-3, 16.5], [2, 16.5], [5, 12.4], [16, 11.6], [27, 14], [33, 18.4], [38, 19], [43, 15.5], [44, 0]], { seg: 14, lodSeg: 6, col: C.g1, crease: 0.7 }));
    p.detail(() => { p.at({ y: t, f, rx: -PI / 2 }, () => { p.lathe([[33.4, 18], [33.4, 19.9], [37.6, 19.9], [37.6, 18]], { seg: 14, loop: true, col: accent }); for (const q of [10, 15, 20]) p.lathe([[q, 11], [q, 13.2 + (q - 10) * 0.08], [q + 2, 13.4 + (q - 10) * 0.08], [q + 2, 11]], { seg: 14, loop: true, col: C.ink }); }); });
    return { at: [0, t - 18, f], support: 'stubby' };
  }
  // Angled: an open sail, thin in front and deep behind, whose slope pushes into the palm.
  p.prism([[f + 52, y - 1, 4], [f + 50, t - 4, 5], [f + 16, t - 13, 30], [f - 24, t - 40, 9], [f - 40, t - 37, 6], [f - 36, t - 8, 10], [f - 34, y - 1, 3]], 25, {
    col: C.g1, bev: 5, holes: [[[f + 8, t - 2, 4], [f - 20, t - 23, 5], [f - 27, t - 21, 4], [f - 25, t - 2, 4]]],
  });
  p.prism([[f + 42, t - 5.5], [f + 15, t - 12.8, 28], [f - 20, t - 37], [f - 22, t - 34], [f + 14, t - 9, 28], [f + 41, t - 2]], 20, { col: accent });
  return { at: [0, t - 17, f + 6], support: 'angled' };
}
/** The magazine of a weapon with other proportions. Curvature per millimetre stays that of the original. */
function magSpec(m, kind) {
  const o = m.magSpec, pistol = m.def.cls === 'pistol', L = o.len, c = o.curve || 0;
  if (kind === 'ext') {
    // Magazines that are long already grow sideways instead: four columns under a two-column neck.
    if (L > 240) return { ...o, kind, len: L * 1.05, curve: c * 1.05, step: L * 0.42, fat: 23, addCol: m.accent, baseCol: C.g1, gripAt: L * 0.6 };
    const add = pistol ? (L > 140 ? 50 : 42) : Math.min(92, Math.max(38, L * 0.42)), len = L + add;
    return { ...o, kind, len, curve: c * len / L, step: pistol ? L - 1 : L * 0.86, fat: pistol ? 4 : 3, addCol: m.accent, baseCol: C.g1, travel: (o.travel || 90) + (pistol ? add : add * 0.35), gripAt: pistol ? L + add * 0.6 : o.gripAt ? o.gripAt + add * 0.6 : len * 0.66 };
  }
  const len = pistol ? L : L * (L > 120 ? 0.84 : 0.92);
  return { ...o, kind, len, curve: c * len / L, loop: true, ribs: Math.max(0, (o.ribs === undefined ? 4 : o.ribs) - 1), col: C.g3, ribCol: C.g2, baseCol: C.g1, base: Math.max(6, (o.base || 9) - 2), gripAt: pistol ? o.gripAt : Math.min(o.gripAt || 1e3, len * 0.8) };
}
function silencer(p, tip) {
  const { y, f, r, len, back = 14 } = tip, a = f - back, b = f + len;
  const prof = p.lod ? [[a, r * 0.7], [a + 9, r], [b, r, C.ink], [b, 0]]
    : [[a, r * 0.62], [a + 7, r * 0.72], [a + 9, r], [b - 4, r], [b, r - 3], [b, tip.rb + 1.4, C.ink], [b - 14, tip.rb + 0.6, C.ink], [b - 14, 0]];
  p.lathe(prof, { y, seg: 16, lodSeg: 8, col: C.g1 });
  p.detail(() => {
    for (let i = 0; i < 3; i++) p.lathe([[a + 18 + i * 8, r - 1], [a + 18 + i * 8, r + 0.9], [a + 22 + i * 8, r + 0.9], [a + 22 + i * 8, r - 1]], { y, seg: 16, loop: true, col: C.g2 });
    p.lathe([[b - 20, r - 1], [b - 20, r + 0.7], [b - 13, r + 0.7], [b - 13, r - 1]], { y, seg: 16, loop: true, col: C.g3 });
  });
  return [0, y, b];
}

// ------------------------------------------------------------------------------------------ the arsenal

const BUILD = {};

// ---- pistols -----------------------------------------------------------------------------------------

BUILD.szpak = (M) => {                             // light polymer pistol, sloped nose, slanted serrations
  const A = M.accent, B = 25;
  const b = M.part('body');
  b.prism([[-22, 11, 2], [166, 11], [163, -5, 5], [62, -5, 2], [52, -12, 5], [47, -44, 7], [48, -60, 7], [28, -104, 4], [-28, -104, 4], [-16, -68, 16], [-4, -28, 16], [-1, -4, 6], [-24, 3, 3]], 27, { col: C.g1, bev: 4 });
  b.prism([[5, -14, 7], [43, -15, 7], [40, -50, 9], [23, -94, 5], [-19, -94, 6], [-8, -56, 14]], 30, { col: A, bev: 1.8 });
  b.detail(() => { for (let i = 0; i < 5; i++) { const y = -30 - i * 12, k = -(y + 30) * 0.27; b.prism([[7 - k, y], [32 - k, y - 5], [31 - k, y - 8], [6 - k, y - 3]], 31, { col: 0x8c4534 }); } });
  b.guard(52, 101, -4, -35, { w: 11 });
  b.detail(() => { for (let i = 0; i < 3; i++) b.box(21, -8.5, -3, 112 + i * 17, 121 + i * 17, { col: C.g1, bev: 1 }); });
  b.barrel(B, 60, 182, 7, 4.6, { col: C.g3 });
  b.box(16, 24, 37, 66, 92, { x: 3, col: C.g4, bev: 2 });
  b.lathe([[110, 3.4], [176, 3.4]], { y: 15.5, seg: 8, col: C.g3 });
  b.detail(() => { b.box(3, 4, 9, 52, 88, { x: -14.4, col: C.g3, bev: 1 }); b.pin(-17, 46, 31, 3.4, { col: C.g3 }); b.pin(4, 100, 29, 2.4); });
  const s = M.slider('slide', [0, B, -18], [0, 0, -1], 42);
  M.slideShell(s, { w: 26, y0: 11.6, y1: 38, f0: -18, f1: 180, port: [64, 96], nose: 34, bt: 6, col: C.g2 });
  s.detail(() => {
    for (let i = 0; i < 6; i++) { const f = -12 + i * 6; s.prism([[f, 14], [f + 2.8, 14], [f + 7.8, 32], [f + 5, 32]], 27.4, { col: C.g1 }); }
    for (let i = 0; i < 4; i++) { const f = 108 + i * 6; s.prism([[f, 16], [f + 2.8, 16], [f + 6.8, 31], [f + 4, 31]], 27.4, { col: C.g1 }); }
    s.box(18, 15, 33, -19.6, -17, { col: C.ink, bev: 3 });
  });
  M.trigger(66, -4);
  M.magazine({ f: 24, y: 4, rake: -0.27, len: 107, depth: 32, w: 19, ribs: 0, base: 9, lip: 14, travel: 118, round: 'p9', gripAt: 114, wellY: -104, baseCol: A });
  M.gripRake = 0.27; M.gripWidth = 30; M.foreWidth = 27;
  M.anchor('gripR', 0, -46, 14); M.anchor('gripL', -17, -50, 34);
  M.anchor('eject', 14, 34, 80); M.anchor('bolt', 0, 30, -12); M.anchor('boltRelease', -16, 7, 74); M.anchor('stock', 0, -10, -26);
  M.tip = { y: B, f: 182, r: 15, len: 128, rb: 5, back: 3 };
  M.mount = { parent: 'slide', y: 38, f: 8, mini: true, laser: [-13.5, 2, 132, 'L'], light: [0, -8, 128, 'B'],
    irons: (p) => { rearSight(p, 'notchS', -9, 36, 45); frontSight(p, 'bladeS', 158, 36.5, 45); return [0, 45, -9]; } };
};

BUILD.dzieciol = (M) => {                          // heavy .45: slab slide, exposed barrel with a blocky weight, wooden scales
  const A = M.accent, B = 27;
  const b = M.part('body');
  b.prism([[-26, 13, 3], [142, 13], [142, -3, 4], [66, -3], [56, -10, 5], [49, -30, 7], [33, -106, 3], [-19, -106, 3], [-11, -62, 12], [-3, -26, 14], [0, -4, 6], [-28, 6, 4]], 23, { col: C.g3, bev: 3 });
  b.prism([[3, -11, 6], [44, -13, 6], [27, -97, 5], [-12, -97, 5], [-3, -50, 14]], 30, { col: A, bev: 4 });
  b.detail(() => {
    for (const y of [-22, -86]) b.pin(y, 22 + (y + 22) * 0.24, 31.5, 3.4, { col: C.g4 });
    for (let i = 0; i < 6; i++) { const y = -34 - i * 8, k = -(y + 34) * 0.2; b.prism([[4 - k, y], [32 - k, y], [32 - k, y - 2.6], [4 - k, y - 2.6]], 30.8, { col: 0x8c4534 }); }
    b.prism([[78, 9], [134, 9], [134, 1], [88, 1]], 24, { col: C.g2 });
  });
  b.guard(54, 104, -2, -36, { w: 12, col: C.g3 });
  b.barrel(B, 60, 192.6, 8.4, 6, { col: C.g4 });
  b.box(15, 27, 41, 64, 92, { x: 3, col: C.g4, bev: 2 });
  b.loft([[150, 24, 14, 41, 5], [190, 24, 14, 41, 5]], { col: C.g1, end: 2 });
  b.detail(() => { for (let i = 0; i < 2; i++) b.box(25, 30, 41.6, 160 + i * 13, 166 + i * 13, { col: C.ink }); b.box(3.4, 3, 9, 46, 82, { x: -12.6, col: C.g2, bev: 1 }); b.pin(-16, 48, 27, 3.2, { col: C.g2 }); });
  const s = M.slider('slide', [0, B, -16], [0, 0, -1], 44);
  M.slideShell(s, { w: 25, y0: 13.6, y1: 41, f0: -16, f1: 142, port: [62, 96], bt: 2.4, col: C.g1 });
  s.loft([[-10, 9, 40, 43], [138, 9, 40, 43]], { col: C.g2 });
  s.detail(() => { for (let i = 0; i < 7; i++) s.box(26.2, 16, 36, -11 + i * 5.4, -8.4 + i * 5.4, { col: C.g2 }); for (let i = 0; i < 3; i++) s.prism([[104 + i * 11, 18], [109 + i * 11, 18], [114 + i * 11, 34], [109 + i * 11, 34]], 25.8, { col: C.ink }); });
  const h = M.hinge('hammer', [0, 16, -14], [1, 0, 0], 0.85);
  h.prism([[-19, 12, 3], [-10, 14, 3], [-14, 28, 4], [-20, 34, 3], [-30, 39, 3], [-32, 35, 2], [-24, 26, 6]], 7, { col: C.g3, bev: 1.4 });
  M.trigger(70, -2, { w: 6 });
  M.magazine({ f: 24, y: 6, rake: -0.21, len: 112, depth: 30, w: 14, ribs: 0, base: 7, lip: 15, travel: 122, round: 'p45', gripAt: 117, wellY: -106, baseCol: C.g2 });
  M.gripRake = 0.21; M.gripWidth = 30; M.foreWidth = 23;
  M.anchor('gripR', 0, -46, 16); M.anchor('gripL', -17, -50, 36);
  M.anchor('eject', 13, 37, 80); M.anchor('bolt', 0, 32, -8); M.anchor('boltRelease', -15, 7, 72); M.anchor('stock', 0, -10, -28);
  M.tip = { y: B, f: 192.6, r: 16.5, len: 132, rb: 6.4, back: 2 };
  M.mount = { parent: 'slide', y: 43, f: 10, mini: true, laser: [-11.5, 5, 122, 'L'], light: [0, -2, 122, 'B'],
    irons: (p) => { rearSight(p, 'notchS', -7, 41, 50); frontSight(p, 'bladeS', 130, 42, 50); return [0, 50, -7]; } };
};

BUILD.kruk = (M) => {                              // six-shot magnum with a slotted rib and a full underlug
  const A = M.accent, B = 34, CY = 21.5, a0 = PI / 2;
  const b = M.part('body');
  b.prism([[18, 31, 8], [30, 45, 9], [46, 52, 4], [106, 52], [106, 6, 4], [97, -4, 5], [52, -5, 4], [44, -20, 8], [28, -32, 8], [0, -20, 8], [-3, 2, 10], [4, 18, 9]], 18, { col: C.g3, bev: 3, holes: [[[50, 0.5, 3], [99, 0.5, 3], [99, 43.5, 3], [50, 43.5, 3]]], keepHoles: true });
  b.lathe([[40, 14], [45, 19], [49, 19.6]], { y: CY, seg: 18, col: C.g3 });
  b.prism([[8, 8, 6], [-3, 4, 7], [-5, -20, 14], [-15, -62, 26], [-28, -96, 8], [-23, -106, 7], [12, -106, 7], [20, -90, 12], [18, -58, 16], [32, -30, 12], [38, -12, 6], [26, 2, 5]], 30, { col: A, bev: 8 });
  b.detail(() => { b.pin(-52, 4, 31.6, 4, { col: C.g4 }); b.pin(-6, 26, 20, 3); b.pin(4, 40, 20, 2.6); b.box(5, 13, 23, 30, 43, { x: -11, col: C.g1, bev: 1.5 }); });
  b.guard(44, 100, -3, -36, { w: 10, col: C.g3 });
  b.barrel(B, 103, 262, 10, 5.6, { col: C.g2, seg: 14 });
  b.loft([[104, 16, 11, 30, [0, 5]], [236, 16, 11, 30, [0, 5]], [256, 14, 20, 30, [0, 4]]], { col: C.g2 });
  b.prism([[104, 42], [104, 52], [258, 52, 2], [258, 47], [252, 42]], 9, { col: C.g2, holes: [0, 1, 2, 3].map((i) => [[116 + i * 34, 45, 1.5], [140 + i * 34, 45, 1.5], [140 + i * 34, 49.4, 1.5], [116 + i * 34, 49.4, 1.5]]) });

  const c = M.hinge('cylinder', [-9, 2, 95], [0, 0, 1], 1.65);
  c.plate([[-14, -2, 3], [-5, -3, 3], [8, 18, 5], [5, 28, 5], [-5, 28, 5], [-9, 18, 5]], 93, 98.4, { col: C.g2 });
  const e = M.slider('ejector', [0, CY, 92], [0, 0, -1], 30, {}, 'cylinder');
  e.lathe([[92, 2.8], [142, 2.8], [142, 4], [150, 4]], { y: CY, seg: 8, col: C.g4 });
  e.detail(() => e.lathe([[49.9, 6.5], [52, 6.5]], { y: CY, seg: 12, col: C.g4 }));
  const d = M.hinge('drum', [0, CY, 71], [0, 0, 1], PI / 3, {}, 'cylinder');
  const flute = (t, r, f) => (f > 60 ? r - 3.6 * Math.max(0, Math.cos((t - a0 + PI / 6) * 6)) ** 0.7 : r);
  d.lathe([[50.4, 19.4], [51.8, 20.6], [58, 20.6], [64, 20.6], [89, 20.6], [92, 19]], { y: CY, seg: 48, lodSeg: 8, col: C.g4, rmod: flute, crease: 0.8 });
  for (let i = 0; i < 6; i++) {
    const t = a0 + i * PI / 3, x = Math.cos(t) * 12.5, y = CY + Math.sin(t) * 12.5;
    d.detail(() => { d.lathe([[91.4, 5.4], [92.3, 5.4]], { x, y, seg: 9, col: C.ink }); d.lathe([[50.1, 6], [50.9, 6]], { x, y, seg: 9, col: C.ink }); });
  }
  if (!M.lod) {
    const ro = M.slider('rounds', [0, CY, 50], [0, 0, -1], 44, {}, 'drum');
    const sp = M.part('speedloader', [0, 0, 0], { type: 'fixed', hidden: true });
    for (let i = 0; i < 6; i++) {
      const t = a0 + i * PI / 3, x = Math.cos(t) * 12.5, y = Math.sin(t) * 12.5;
      ro.lathe([[49.1, 6.9], [50.4, 6.9]], { x, y: CY + y, seg: 9, col: C.brass });
      cartridge(ro, 'magnum', x, CY + y, 50, { seg: 7 });
      cartridge(sp, 'magnum', x, y, 0, { seg: 7 });
    }
    sp.lathe([[-15, 15], [-12, 19.5], [2.5, 19.5], [2.5, 0]], { y: 0, seg: 18, col: A });
    sp.lathe([[-36, 0], [-36, 6.4], [-33, 8], [-20, 8], [-17, 5], [-14, 5]], { y: 0, seg: 10, col: C.g1 });
    const sh = M.part('shell', [0, 0, 0], { type: 'fixed', hidden: true });
    cartridge(sh, 'magnum', 0, 0, 0);
  }
  const h = M.hinge('hammer', [0, 12, 28], [1, 0, 0], 0.7);
  h.prism([[24, 8, 3], [33, 10, 3], [36, 30, 3], [30, 38, 4], [18, 45, 4], [4, 46, 3], [4, 42, 2], [16, 38, 6], [22, 28, 6]], 8, { col: C.g2, bev: 1.6 });
  M.trigger(70, 0, { w: 7 });
  M.gripRake = 0.3; M.gripWidth = 30; M.foreWidth = 18;
  M.anchor('gripR', 0, -48, 12); M.anchor('gripL', -17, -50, 32);
  M.anchor('eject', -30, 12, 50); M.anchor('bolt', 0, 44, 8); M.anchor('boltRelease', -14, 18, 36); M.anchor('stock', 0, -10, -10);
  M.anchor('cylinder', -20, CY, 71); M.anchor('magWell', 0, CY, 50); M.anchor('magGrip', -20, CY, 71);
  M.tip = { y: B, f: 262, r: 17, len: 0, rb: 6 };
  M.mount = { parent: 'root', y: 52, f: 76, mini: true, laser: [-8, 20, 205, 'L'], light: [0, 11, 190, 'B'],
    irons: (p) => { rearSight(p, 'notchS', 52, 50, 61); frontSight(p, 'bladeS', 248, 51, 61); return [0, 61, 52]; } };
};

BUILD.kos = (M) => {                               // machine pistol: boxy shroud, drop-down foregrip, long magazine
  const A = M.accent, B = 32;
  const b = M.part('body');
  b.prism([[-30, 15, 2], [104, 15], [104, 0, 5], [64, -3], [54, -10, 5], [47, -42, 8], [33, -98, 4], [-20, -98, 4], [-12, -56, 14], [-3, -24, 14], [0, -3, 6], [-30, 5, 4]], 31, { col: C.g1, bev: 4.5 });
  b.detail(() => { for (let i = 0; i < 6; i++) { const y = -28 - i * 10, k = -(y + 28) * 0.22; b.prism([[4 - k, y], [38 - k, y], [38 - k, y - 4], [4 - k, y - 4]], 32.4, { col: C.g2 }); } });
  b.prism([[76, 14], [76, 53, 2], [176, 53, 5], [190, 42, 5], [190, 18, 5], [156, 4, 8], [100, 4]], 34, { col: C.g2, bev: 5, holes: [0, 1, 2].map((i) => [[104 + i * 22, 27, 2], [111 + i * 22, 27, 2], [119 + i * 22, 45, 2], [112 + i * 22, 45, 2]]) });
  b.barrel(B, 60, 210, 8, 4.6, { col: C.g3 });
  b.muzzleDevice('ported', B, 192, 210, 12, 4.6, { n: 1 });
  b.box(16, 30, 49, 44, 70, { x: 4, col: C.g4, bev: 2 });
  b.prism([[121, 8], [152, 8], [147, -20, 8], [143, -58, 6], [118, -58, 6], [125, -20, 10]], 24, { col: A, bev: 6 });
  b.detail(() => { for (let i = 0; i < 4; i++) b.prism([[126, -16 - i * 10], [139, -16 - i * 10], [139, -20 - i * 10], [126, -20 - i * 10]], 25, { col: 0x8c4534 }); b.pin(4, 137, 36, 4); b.pin(-14, 47, 34, 3.4); b.box(3, 5, 12, 20, 34, { x: -17, col: C.g3 }); });
  b.guard(54, 104, 0, -34, { w: 12 });
  b.rail(80, 172, 53);
  const s = M.slider('slide', [0, B, -30], [0, 0, -1], 38);
  M.slideShell(s, { w: 32, y0: 15.6, y1: 53, f0: -30, f1: 74, port: [42, 70], bt: 5, col: C.g2, portY: 32 });
  for (const q of [-1, 1]) s.loft([[-30, 9, 33, 48, 2], [-12, 7, 33, 48, 2]], { x: q * 19.5, col: C.g1 });
  s.detail(() => { for (let i = 0; i < 4; i++) s.box(33, 20, 46, -4 + i * 8, 0 + i * 8, { col: C.g1 }); });
  M.trigger(70, 0);
  M.magazine({ f: 25, y: 6, rake: -0.235, len: 158, depth: 33, w: 21, ribs: 3, ribFrom: 0.72, base: 8, lip: 8, travel: 165, round: 'p9', gripAt: 142, wellY: -98 });
  M.gripRake = 0.24; M.gripWidth = 31; M.foreWidth = 24; M.support = 'foregrip';
  M.anchor('gripR', 0, -46, 14); M.anchor('gripL', 0, -26, 136);
  M.anchor('eject', 17, 44, 58); M.anchor('bolt', 0, 40, -22); M.anchor('boltRelease', -18, 8, 28); M.anchor('stock', 0, 20, -30);
  M.tip = { y: B, f: 210, r: 16.5, len: 128, rb: 5, back: 16 };
  M.mount = { parent: 'root', y: 60, f: 122, laser: [-17, 26, 166, 'L'], light: [17, 26, 158, 'R'],
    irons: (p) => { rearSight(p, 'notch', 88, 60, 77); frontSight(p, 'wings', 164, 60, 77); return [0, 77, 88]; } };
};

// ---- submachine guns ---------------------------------------------------------------------------------

BUILD.jaskolka = (M) => {                          // slim and swept, forked tail stock
  const A = M.accent, B = 48, port = [92, 130, 44, 59];
  const b = M.part('body');
  b.receiver([[-62, 34, 8], [-62, 56, 10], [-44, 68, 8], [150, 68], [152, 30, 4], [132, 22], [40, 18], [6, 12, 4], [-30, 18, 14]], 34, port, { col: C.g2, bev: 5.6 });
  b.prism([[82, 24], [134, 24], [139, 2, 4], [87, -1, 4]], 30, { col: C.g1, bev: 3 });
  b.prism([[152, 27], [152, 66, 3], [300, 60, 5], [300, 38, 5], [220, 29, 30]], 36, { col: A, bev: 6, wf: (f) => 18.5 - (f - 152) * 0.034, holes: [0, 1, 2, 3].map((i) => [[172 + i * 30, 39, 2.5], [184 + i * 30, 39, 2.5], [195 + i * 29, 56 - i, 2.5], [183 + i * 29, 56 - i, 2.5]]) });
  b.barrel(B, 150, 365, 7.4, 4.7, { col: C.g3 });
  b.muzzleDevice('cage', B, 332, 365, 10.5, 4.7);
  b.grip({ rake: 0.34, len: 98, depth: 42, col: C.g1 });
  b.guard(46, 88, 18, -15);
  b.prism([[-54, 64, 4], [-222, 57, 8], [-250, 66, 4], [-232, 12, 26], [-250, -50, 4], [-218, -38, 10], [-140, -4, 20], [-54, 30, 4]], 18, { col: C.g2, bev: 4, holes: [[[-78, 53, 5], [-210, 46, 8], [-206, -16, 10], [-136, 12, 14], [-78, 38, 5]]], keepHoles: true });
  b.sweep([[-248, 68], [-231, 12, 34], [-248, -52]], [27, 7, 2.5], { col: A, rs: 5 });
  b.rail(-44, 146, 68);
  M.slot(b, -17.2, 58, 74, 146);
  b.detail(() => { b.pin(24, 58, 36, 3); b.pin(24, 20, 36, 3); b.pin(40, -46, 36, 3.4); b.box(3, 26, 33, 18, 38, { x: -17.6, col: C.g4, bev: 1 }); b.box(3, 22, 40, 70, 80, { x: -17.6, col: C.g3, bev: 1 }); });
  M.handle(-16, 58, 134, 56, { len: 22 });
  M.carrier(port, 34, 55);
  M.trigger(64, 16);
  M.magazine({ f: 109, y: 24, rake: 0.09, curve: 0.2, len: 186, depth: 35, w: 21, ribs: 5, travel: 96, round: 'p9', wellY: -1 });
  M.foreWidth = 34;
  M.anchor('gripL', 0, 29, 226); M.anchor('boltRelease', -19, 31, 75); M.anchor('stock', 0, 10, -244);
  M.tip = { y: B, f: 365, r: 17, len: 140, rb: 5, back: 34 };
  M.mount = { parent: 'root', y: 75, f: 60, scopeF: -40, laser: [-14, 49, 292, 'L'], light: [14, 49, 298, 'R'],
    irons: (p) => { rearSight(p, 'ring', -26, 75, 95); frontSight(p, 'wings', 284, 59, 95); return [0, 95, -26]; } };
};

BUILD.wrobel = (M) => {                            // round little body, perforated shroud, wire stock, long raked magazine
  const A = M.accent, B = 52, port = [88, 122, 52, 66];
  const b = M.part('body');
  b.receiver([[-48, 14, 12], [-52, 62, 18], [-26, 80, 16], [146, 80, 12], [190, 68, 14], [190, 36, 12], [172, 15, 12], [120, 12, 6], [60, 13, 6], [0, 8, 10]], 40, port, { col: A, bev: 9 });
  b.loft([[-34, 26, 74, 86, [6, 0]], [150, 26, 74, 86, [6, 0]]], { col: C.g1 });
  const fg = M.part('foregrip');
  fg.prism([[146, 18], [188, 18], [193, -12, 12], [186, -56, 8], [161, -57, 8], [160, -18, 14], [150, 4, 8]], 27, { col: C.g1, bev: 6.5 });
  fg.detail(() => { for (let i = 0; i < 3; i++) fg.prism([[167, -18 - i * 11], [182, -18 - i * 11], [182, -22 - i * 11], [167, -22 - i * 11]], 28, { col: C.ink }); });
  b.prism([[80, 16], [124, 16], [130, -9, 4], [84, -13, 4]], 28, { col: C.g1, bev: 3 });
  b.pipe(B, 186, 286, 16.5, 11, { seg: 14, col: C.g2, inner: C.ink, lip: 1.5 });
  b.detail(() => { for (let i = 0; i < 4; i++) for (const q of [-1.57, 0, 1.57]) b.at({ y: B, rz: q + (i % 2) * 0.35, f: 206 + i * 20 }, () => b.rod([0, 15, 0], [0, 17, 0], 5, { col: C.ink, seg: 8 })); });
  b.barrel(B, 188, 320, 7.4, 3, { col: C.g3 });
  b.muzzleDevice('ported', B, 290, 320, 13.5, 3.4, { n: 2 });
  b.grip({ rake: 0.3, len: 94, depth: 42, w: 32, col: C.g1 });
  b.guard(46, 86, 14, -18);
  for (const s of [-1, 1]) b.rod([s * 15, 62, -30], [s * 15, 62, -62], 5.6, { col: C.g1, seg: 8 });
  b.wire([[15, 62, -50], [15, 62, -168, 14], [13, -30, -170, 12], [-13, -30, -170, 12], [-15, 62, -168, 14], [-15, 62, -50]], 3.6, { col: C.g3, round: true, rs: 3 });
  b.loft([[-180, 26, -38, 60, 6], [-168, 24, -34, 60, 6]], { col: C.rubber });
  b.rail(-26, 142, 86);
  M.slot(b, -19.8, 66, 92, 146);
  b.detail(() => { b.pin(26, 60, 42, 3.4); b.pin(30, -30, 42, 3.4); b.box(4, 30, 37, 14, 34, { x: -20, col: C.g4, bev: 1 }); b.box(4, 20, 34, 72, 82, { x: -20, col: C.g3, bev: 1 }); });
  M.handle(-19, 66, 138, 46, { len: 20, col: C.g3 });
  M.carrier(port, 40, 50);
  M.trigger(66, 12);
  M.magazine({ f: 101, y: 22, rake: 0.19, len: 208, depth: 30, w: 19, ribs: 6, base: 8, travel: 104, round: 'pdw', wellY: -12, col: C.g3, baseCol: A });
  M.foreWidth = 27; M.support = 'foregrip';
  M.gripAt = [15, 158];
  M.anchor('gripL', 0, -20, 174); M.anchor('boltRelease', -22, 27, 77); M.anchor('stock', 0, 14, -180);
  M.tip = { y: B, f: 320, r: 17.5, len: 125, rb: 4, back: 30 };
  M.mount = { parent: 'root', y: 93, f: 62, laser: [-19.5, 52, 168, 'L'], light: [19.5, 48, 160, 'R'],
    irons: (p) => { rearSight(p, 'peep', -12, 93, 110); frontSight(p, 'hood', 130, 93, 110); return [0, 110, -12]; } };
};

BUILD.kawka = (M) => {                             // welded tube receiver, drilled jacket, fat straight magazine
  const A = M.accent, B = 50;
  const b = M.part('body');
  b.lathe([[-84, 15], [-80, 22], [190, 22]], { y: B, seg: 16, lodSeg: 8, col: C.g2 });
  b.lathe([[-92, 11], [-84, 18.5]], { y: B, seg: 12, col: C.g1 });
  b.prism([[-60, 34], [168, 34], [168, 20, 4], [92, 14], [50, 13], [4, 10, 6], [-60, 24, 6]], 34, { col: C.g1, bev: 4 });
  b.prism([[96, 24], [158, 24], [158, -26, 4], [98, -26, 4]], 38, { col: C.g1, bev: 4 });
  b.detail(() => { for (let i = 0; i < 3; i++) b.box(40, -20, 14, 106 + i * 17, 113 + i * 17, { col: C.g2 }); });
  b.pipe(B, 188, 332, 20, 13, { seg: 16, lodSeg: 8, col: C.g3, inner: C.ink, lip: 2 });
  b.detail(() => { for (let i = 0; i < 5; i++) for (const q of [-1.57, 1.57, 0]) b.at({ y: B, rz: q, f: 208 + i * 25 }, () => b.rod([0, 18, 0], [0, 20.6, 0], 6, { col: C.ink, seg: 8 })); });
  b.barrel(B, 188, 400, 10, 6, { col: C.g2 });
  b.lathe([[380, 10], [386, 14.5], [396, 14.5], [396, 8]], { y: B, seg: 12, col: C.g1, loop: true });
  b.detail(() => b.at({ y: B, rz: -0.75 }, () => b.box(15, 19, 22.5, 58, 100, { col: C.ink })));
  b.grip({ rake: 0.24, len: 100, depth: 42, w: 32, col: A, ribCol: 0x2f6563 });
  b.guard(46, 96, 14, -20, { w: 13 });
  b.wire([[0, 52, -86], [0, 46, -236]], 8, { col: C.g3, seg: 9 });
  b.wire([[0, 22, -56], [0, 10, -90, 30], [0, -38, -238]], 5.2, { col: C.g3, seg: 7 });
  b.prism([[-234, 62, 7], [-256, 66, 5], [-256, -58, 7], [-236, -52, 7], [-230, 4, 40]], 36, { col: A, bev: 7 });
  b.box(37, -58, 64, -261, -255, { col: C.rubber, bev: 5 });
  b.rail(16, 116, 72);
  M.slot(b, 21.6, 54, 40, 150, 7);
  b.detail(() => { b.pin(24, 60, 36, 3); b.pin(24, -30, 36, 3.4); b.pin(22, 24, 36, 3); });
  M.handle(20, 54, 138, 86, { len: 28, r: 5, knob: 7.6, reciprocates: true, col: C.g4 });
  M.trigger(68, 12, { w: 9 });
  M.magazine({ f: 128, y: 18, rake: 0, len: 196, depth: 46, w: 28, ribs: 0, spine: true, base: 10, travel: 100, round: 'p45', wellY: -26, col: C.g3 });
  M.foreWidth = 40;
  M.anchor('gripL', 0, 30, 252); M.anchor('eject', 18, 66, 78); M.anchor('boltRelease', -21, 0, 100); M.anchor('stock', 0, 6, -261);
  M.tip = { y: B, f: 400, r: 21, len: 150, rb: 6.4, back: 22 };
  M.mount = { parent: 'root', y: 79, f: 66, laser: [-19, 50, 318, 'L'], light: [19, 50, 324, 'R'],
    irons: (p) => { rearSight(p, 'peep', -40, 71, 92); frontSight(p, 'wings', 314, 69, 92); return [0, 92, -40]; } };
};

// ---- rifles ------------------------------------------------------------------------------------------

BUILD.sokol = (M) => {                             // modern carbine: hex-vented octagonal handguard, wedge stock
  const A = M.accent, B = 55, port = [84, 132, 48, 66];
  const b = M.part('body');
  b.receiver([[-58, 42], [-58, 74, 5], [-44, 80, 3], [152, 80], [152, 42]], 36, port, { col: C.g1, bev: 4 });
  b.prism([[-54, 43], [150, 43], [146, 6, 4], [76, 0, 4], [70, 17, 5], [44, 19], [8, 14, 4], [-14, 9, 8], [-54, 26, 8]], 31, { col: C.g2, bev: 3 });
  b.loft([[74, 37, -4, 8, [3, 2]], [150, 37, 1, 13, [3, 2]]], { col: C.g2 });
  const hex = (f, y, r) => [0, 1, 2, 3, 4, 5].map((k) => [f + Math.cos(k * PI / 3) * r, y + Math.sin(k * PI / 3) * r * 0.86]);
  b.prism([[152, 28], [152, 78, 4], [392, 78, 4], [392, 40, 6], [374, 31, 6]], 45, { col: A, bev: 10, holes: [0, 1, 2, 3, 4, 5].map((i) => hex(178 + i * 37, 55, 12)) });
  b.barrel(B, 150, 545, 8.6, 3.2, { col: C.g3 });
  b.box(22, 44, 74, 398, 422, { col: C.g1, bev: 4 });
  b.muzzleDevice('cage', B, 500, 545, 11.6, 3.6);
  b.grip({ rake: 0.38, len: 100, col: C.g1 });
  b.guard(46, 84, 18, -14);
  b.lathe([[-168, 14], [-56, 14]], { y: 58, seg: 12, col: C.g3 });
  b.lathe([[-66, 17], [-56, 17]], { y: 58, seg: 12, col: C.g1 });
  b.prism([[-104, 74, 6], [-120, 80, 6], [-262, 80, 5], [-268, 74, 4], [-268, -54, 6], [-250, -60, 7], [-226, -28, 14], [-150, 24, 14], [-104, 34, 6]], 36, { col: C.g2, bev: 7, holes: [[[-160, 42, 6], [-250, 44, 7], [-250, -18, 9], [-226, -6, 8]]], keepHoles: true });
  b.loft([[-250, 30, 78, 88, [8, 0]], [-128, 30, 78, 88, [8, 0]]], { col: A });
  b.box(38, -56, 80, -275, -267, { col: C.rubber, bev: 5 });
  b.rail(-48, 388, 80);
  M.slot(b, -18.2, 68, 62, 142);
  b.detail(() => { b.pin(26, 64, 33, 3); b.pin(24, 4, 33, 3); b.pin(33, 148, 34, 3.4); b.box(4, 26, 34, 16, 38, { x: -16.6, col: C.g4, bev: 1 }); b.box(4, 26, 40, 58, 72, { x: -17, col: C.g3, bev: 1.4 }); b.pin(26, 88, 36, 3.6); });
  M.handle(-17, 68, 130, 62, { len: 24, hook: true });
  M.carrier(port, 36, 60);
  M.trigger(64, 16);
  M.magazine({ f: 112, y: 26, rake: 0.1, curve: 0.36, len: 196, depth: 62, w: 24, ribs: 5, spine: true, travel: 92, round: 'r5', wellY: -2 });
  M.foreWidth = 45;
  M.anchor('gripL', 0, 28, 296); M.anchor('boltRelease', -20, 33, 65); M.anchor('stock', 0, 12, -275);
  M.tip = { y: B, f: 545, r: 19, len: 145, rb: 4, back: 46 };
  M.mount = { parent: 'root', y: 87, f: 66, scopeF: -42, laser: [-22, 55, 378, 'L'], light: [22, 55, 374, 'R'],
    irons: (p) => { rearSight(p, 'ring', -30, 87, 110); frontSight(p, 'wings', 372, 87, 110); return [0, 110, -30]; } };
};

BUILD.jastrzab = (M) => {                          // 7.62: stepped receiver, hooked prow handguard, feathered stock, curved magazine
  const A = M.accent, B = 50, port = [92, 150, 44, 61];
  const b = M.part('body');
  b.receiver([[-68, 26, 8], [-68, 50, 14], [-30, 70, 10], [40, 76, 6], [202, 76], [202, 24, 4], [168, 16], [60, 16], [4, 12, 4], [-30, 14, 10]], 35, port, { col: C.g2, bev: 5 });
  b.prism([[-46, 58, 5], [80, 66, 5], [80, 36, 5], [-46, 30, 5]], 36.4, { col: C.g1 });
  const slat = (i) => [[222 + i * 37, 34, 3], [236 + i * 37, 34, 3], [252 + i * 37, 62, 3], [238 + i * 37, 62, 3]];
  b.prism([[202, 20, 5], [202, 78, 3], [392, 78, 5], [432, 62, 8], [434, 40, 8], [416, 10, 8], [402, 2, 6], [390, 8, 8], [372, 25, 14], [250, 22, 20]], 46, { col: A, bev: 9, holes: [0, 1, 2, 3].map(slat) });
  b.barrel(B, 200, 590, 9, 4.2, { col: C.g3 });
  b.lathe([[430, 14], [440, 14], [443, 10.5], [448, 10.5], [450, 13], [456, 13], [458, 10.5], [463, 10.5], [465, 12], [471, 12], [473, 9]], { y: B, seg: 12, lodSeg: 4, col: C.g1 });
  // Muzzle brake: three swept fins on a sleeve.
  const dv = M.part('device');
  dv.barrel(B, 532, 590, 10.6, 5, { col: C.g1 });
  for (let i = 0; i < 3; i++) dv.prism([[540 + i * 16, B - 17, 3], [547 + i * 16, B - 17, 3], [555 + i * 16, B + 17, 3], [548 + i * 16, B + 17, 3]], 25, { col: C.g2, bev: 2 });
  b.grip({ rake: 0.4, len: 98, depth: 42, w: 31, col: C.g1 });
  b.guard(46, 86, 16, -18);
  b.prism([
    [-62, 62, 6], [-120, 56, 14], [-272, 64, 6], [-284, 58, 4], [-284, -66, 6], [-262, -72, 6], [-246, -40, 8], [-228, -46, 6], [-212, -16, 8], [-194, -22, 6], [-176, 6, 8], [-158, 0, 6], [-138, 20, 10], [-62, 24, 4],
  ], 35, { col: A, bev: 7 });
  b.detail(() => { for (let i = 0; i < 3; i++) b.prism([[-262 + i * 40, 40, 3], [-240 + i * 40, 40, 3], [-226 + i * 40, 26 + i * 2, 3], [-262 + i * 38, -18 + i * 16, 3]], 36, { col: 0x59683a }); });
  b.box(37, -68, 62, -290, -283, { col: C.rubber, bev: 6 });
  b.rail(-24, 388, 77);
  M.slot(b, 17.8, 68, 70, 178, 4.4);
  b.detail(() => { b.pin(24, 60, 37, 3); b.pin(24, 14, 37, 3); b.pin(32, 190, 37, 3.8); b.box(4, 22, 30, 16, 40, { x: -18.4, col: C.g4, bev: 1 }); b.box(16, -1, 14, 78, 88, { col: C.g3, bev: 2 }); });
  M.handle(17, 68, 168, 90, { len: 27, rise: 3, sweep: 4, hook: true, reciprocates: true, col: C.g4, r: 4.6 });
  M.carrier(port, 35, 90);
  M.trigger(64, 14);
  M.magazine({ f: 126, y: 28, rake: 0.06, curve: 0.66, len: 222, depth: 60, w: 27, ribs: 5, ribW: 11, ribFrom: 0.3, base: 10, rock: true, travel: 86, round: 'r7s', wellY: 16, col: C.g2, ribCol: C.g3, baseCol: A });
  M.foreWidth = 46;
  M.anchor('gripL', 0, 23, 312); M.anchor('boltRelease', 0, 0, 83); M.anchor('stock', 0, -4, -290);
  M.tip = { y: B, f: 590, r: 20, len: 145, rb: 5, back: 60 };
  M.mount = { parent: 'root', y: 84, f: 62, scopeF: -52, laser: [-22.5, 50, 396, 'L'], light: [22.5, 50, 390, 'R'],
    irons: (p) => { rearSight(p, 'peep', -8, 84, 102); frontSight(p, 'hood', 374, 84, 102); return [0, 102, -8]; } };
};

BUILD.orlik = (M) => {                             // bullpup: wedge shell, magazine behind the grip, bridge rail
  const A = M.accent, B = 56, port = [-130, -84, 48, 66];
  const b = M.part('body');
  b.receiver([[-322, -38, 10], [-322, 72, 12], [-290, 82, 14], [118, 82, 3], [118, 22, 5], [62, 14, 6], [6, 11, 6], [-24, 4, 12], [-88, 6, 8], [-94, 20], [-188, 20], [-196, 0, 8], [-226, -12, 16], [-270, -40, 24]], 44, port, { col: A, bev: 8 });
  b.prism([[-196, 26], [-86, 26], [-88, 4, 5], [-186, -6, 5]], 36, { col: C.g1, bev: 3 });
  b.prism([[116, 82, 2], [116, 18, 5], [148, 6, 14], [206, 10, 16], [250, 36, 12], [250, 74, 8], [236, 82, 6]], 42, { col: C.g2, bev: 8, holes: [0, 1, 2].map((i) => [[142 + i * 32, 34, 4], [160 + i * 32, 34, 4], [166 + i * 32, 62, 4], [148 + i * 32, 62, 4]]) });
  b.prism([[-92, 80], [-74, 100, 6], [186, 100, 6], [214, 80]], 19, { col: C.g1, bev: 2, holes: [[[-62, 83], [-52, 93, 3], [166, 93, 3], [180, 83]]], keepHoles: true });
  b.rail(-72, 184, 100);
  b.barrel(B, 236, 370, 9, 3.2, { col: C.g3 });
  b.lathe([[244, 13], [262, 13], [268, 9]], { y: B, seg: 12, col: C.g1 });
  b.muzzleDevice('cage', B, 326, 370, 11.8, 3.6);
  b.grip({ rake: 0.3, len: 98, w: 32, col: C.g1 });
  b.sweep([[118, 24], [116, -34, 16], [40, -44, 14], [28, -30]], [13, 5, 0], { col: C.g1 });
  b.box(38, -40, 74, -330, -321, { col: C.rubber, bev: 6 });
  b.loft([[-292, 34, 78, 88, [9, 0]], [-150, 34, 78, 88, [9, 0]]], { col: C.g1 });
  b.detail(() => {
    b.pin(42, -210, 46, 4); b.pin(42, 60, 46, 4); b.pin(34, 100, 46, 3); b.box(4, 28, 36, 12, 34, { x: -22, col: C.g4, bev: 1 });
    b.prism([[-300, 40, 5], [-226, 40, 5], [-206, 12, 5], [-240, -4, 8], [-300, -14, 8]], 45.4, { col: 0x59683a });
    b.prism([[-70, 34, 4], [40, 34, 4], [34, 26, 4], [-60, 26, 4]], 45.4, { col: 0x59683a });
  });
  const h = M.slider('bolt', [0, 88, 150], [0, 0, -1], 78, { reciprocates: false });
  h.box(9, 83.5, 92.4, 140, 160, { col: C.g3, bev: 2 });
  h.rod([-24, 88, 150], [24, 88, 150], 4.6, { col: C.g3, seg: 8 });
  for (const s of [-1, 1]) h.rod([s * 17, 88, 150], [s * 28, 88, 150], 6.8, { col: A, seg: 9 });
  M.anchor('bolt', -23, 88, 150);
  M.carrier(port, 44, 60);
  M.trigger(66, 13);
  M.magazine({ f: -138, y: 28, rake: 0.08, curve: 0.34, len: 190, depth: 62, w: 24, ribs: 5, travel: 92, round: 'r5', wellY: -2, col: C.g3 });
  M.foreWidth = 42;
  M.anchor('gripL', 0, 8, 184); M.anchor('boltRelease', 0, -2, -204); M.anchor('stock', 0, 16, -330);
  M.tip = { y: B, f: 370, r: 19, len: 145, rb: 4, back: 45 };
  M.mount = { parent: 'root', y: 107, f: 58, scopeF: -48, laser: [-20, 62, 250, 'L'], light: [20, 62, 250, 'R'],
    irons: (p) => { rearSight(p, 'peep', -54, 107, 124); frontSight(p, 'hood', 170, 107, 124); return [0, 124, -54]; } };
};

BUILD.myszolow = (M) => {                          // full-power battle rifle: square vents, solid stock, short thick magazine
  const A = M.accent, B = 56, port = [110, 166, 50, 68];
  const b = M.part('body');
  b.receiver([[-74, 28, 8], [-74, 70, 8], [-58, 82, 5], [198, 82], [198, 30, 4], [178, 24], [60, 19], [6, 12, 4], [-40, 14, 12]], 39, port, { col: C.g1, bev: 4.5 });
  b.prism([[90, 28], [178, 28], [180, 2, 4], [92, -2, 4]], 37, { col: C.g1, bev: 3.4 });
  b.prism([[-30, 60, 4], [70, 60, 4], [86, 40, 4], [-24, 34, 4]], 40, { col: C.g2 });
  b.prism([[198, 28, 4], [198, 79], [438, 76, 3], [438, 42, 6], [418, 30, 8]], 48, { col: A, bev: 7, holes: [0, 1, 2, 3, 4].map((i) => [[216 + i * 42, 44, 4], [242 + i * 42, 44, 4], [242 + i * 42, 66, 4], [216 + i * 42, 66, 4]]) });
  b.barrel(B, 196, 660, 9.8, 4.2, { col: C.g3 });
  b.lathe([[430, 6.6], [474, 6.6]], { y: 76, seg: 9, col: C.g2 });
  b.prism([[452, 44], [452, 84, 4], [476, 84, 4], [484, 60, 5], [484, 44]], 24, { col: C.g1, bev: 3 });
  b.muzzleDevice('ported', B, 600, 660, 14, 5, { n: 3 });
  b.grip({ rake: 0.36, len: 102, depth: 46, w: 32, col: C.g1 });
  b.guard(48, 94, 19, -16, { w: 12 });
  b.prism([[-70, 74, 4], [-110, 70, 8], [-304, 68, 6], [-312, 62, 4], [-312, -74, 6], [-288, -82, 10], [-190, -28, 40], [-108, 12, 20], [-70, 24, 4]], 41, { col: A, bev: 9 });
  b.loft([[-236, 33, 64, 84, [9, 0]], [-118, 33, 64, 84, [9, 0]]], { col: C.g2 });
  b.box(42, -78, 69, -320, -311, { col: C.rubber, bev: 7 });
  b.detail(() => {
    b.pin(74, -150, 34.6, 4.4, { col: C.g4 }); b.pin(74, -205, 34.6, 4.4, { col: C.g4 });
    b.prism([[-290, 20, 5], [-210, 26, 5], [-200, 14, 5], [-290, 2, 5]], 41.8, { col: 0x59683a });
    b.pin(28, 60, 41, 3.4); b.pin(26, -6, 41, 3.4); b.pin(38, 186, 41, 4); b.box(4, 26, 34, 14, 38, { x: -20.4, col: C.g4, bev: 1 }); b.box(4, 26, 44, 74, 88, { x: -20.6, col: C.g3, bev: 1.4 });
  });
  b.rail(-60, 192, 82);
  b.rail(392, 434, 76);
  M.slot(b, -19.6, 70, 82, 190);
  M.handle(-18.6, 70, 178, 84, { len: 27, r: 5, knob: 7.4 });
  M.carrier(port, 39, 70);
  M.trigger(68, 17, { w: 8 });
  M.magazine({ f: 135, y: 26, rake: 0.04, curve: 0.1, len: 152, depth: 74, w: 28, ribs: 3, base: 10, travel: 94, round: 'r7', wellY: -2, spine: true });
  M.foreWidth = 48;
  M.anchor('gripL', 0, 28, 336); M.anchor('boltRelease', -23, 35, 81); M.anchor('stock', 0, -4, -320);
  M.tip = { y: B, f: 660, r: 21.5, len: 150, rb: 5.4, back: 62 };
  M.mount = { parent: 'root', y: 89, f: 64, scopeF: -54, scopeLen: 240, laser: [-23, 55, 418, 'L'], light: [23, 55, 414, 'R'],
    irons: (p) => { rearSight(p, 'ring', -40, 89, 111); frontSight(p, 'wings', 465, 83, 111); return [0, 111, -40]; } };
};

// ---- shotguns ----------------------------------------------------------------------------------------

BUILD.puchacz = (M) => {                           // pump gun: corn-cob forend, sporting stock, side saddle
  const A = M.accent, B = 42, T = 15, port = [98, 164, 32, 53];
  const b = M.part('body');
  b.receiver([[22, -10, 5], [18, 8, 8], [34, 58, 16], [56, 62, 10], [196, 62, 3], [196, 0, 5], [180, -8, 4], [60, -11, 4]], 38, port, { col: C.g2, bev: 7 });
  b.prism([[40, 26, 14], [24, 6, 14], [0, 1, 20], [-46, -6, 26], [-92, 12, 26], [-322, -8, 8], [-332, -16, 5], [-322, -126, 6], [-304, -130, 10], [-190, -84, 60], [-96, -62, 30], [-62, -86, 14], [-34, -76, 14], [-2, -40, 26], [40, -11, 8]], 38, { col: A, bev: 11 });
  b.sweep([[-333, -14], [-323, -128]], [40, 9, 3], { col: C.rubber });
  b.barrel(B, 190, 620, 11.8, 9.4, { col: C.g3, seg: 14 });
  b.lathe([[190, 12.6], [506, 12.6], [506, 13.6], [522, 13.6], [526, 9]], { y: T, seg: 14, lodSeg: 6, col: C.g1 });
  b.prism([[490, 4, 5], [490, 52, 5], [504, 52, 5], [504, 4, 5]], 15, { col: C.g1, bev: 2 });
  b.guard(36, 98, -9, -46, { w: 13 });
  b.loft([[70, 25, -12.4, -9], [138, 25, -12.4, -9]], { col: C.ink });
  b.box(17, -13, -10, 74, 128, { col: C.g4, bev: 1 });
  b.detail(() => {
    b.pin(4, 48, 40, 3.2); b.pin(4, 172, 40, 3.2); b.pin(0, 100, 20, 3.4, { x: 0 });
    b.box(4, 14, 50, 66, 182, { x: -21, col: C.g1, bev: 1.4 });
    for (let i = 0; i < 4; i++) b.at({ x: -31, y: 0, f: 84 + i * 27, rx: PI / 2 }, () => cartridge(b, 'shell', 0, 0, -2, { seg: 9 }));
    b.box(3, 20, 27, 66, 184, { x: -42, col: C.g1 });
    for (let i = 0; i < 5; i++) b.box(24, 20, 27, 69.5 + i * 27, 72.5 + i * 27, { x: -31, col: C.g1 });
    b.prism([[-300, -30, 8], [-240, -26, 8], [-240, -70, 14], [-300, -92, 10]], 38.8, { col: 0x9a6430 });
  });
  const p = M.slider('pump', [0, T, 346], [0, 0, -1], 78);
  if (M.lod) p.loft([[284, 42, -6, 31, 10], [414, 42, -6, 31, 10]], { col: A });
  else {
    const secs = [[282, 34, -1, 29, 9]];
    for (let i = 0; i < 8; i++) { const f = 288 + i * 15; secs.push([f, 45, -8, 32, 12], [f + 9, 45, -8, 32, 12], [f + 11, 39, -4.5, 30, 10], [f + 14, 39, -4.5, 30, 10]); }
    secs.push([410, 45, -8, 32, 12], [418, 36, -2, 29, 9]);
    p.loft(secs, { col: A, crease: 0.9 });
  }
  for (const s of [-1, 1]) p.box(2.6, 14, 22, 176, 286, { x: s * 14.6, col: C.g4 });
  const c = M.carrier(port, 38, 74);
  c.detail(() => c.box(5, 40, 46, 112, 120, { x: 17.5, col: C.g3 }));
  M.trigger(64, -8, { w: 8 });
  if (!M.lod) { const s = M.part('shell', [0, 0, 0], { type: 'fixed', hidden: true }); cartridge(s, 'shell', 0, 0, 0, { seg: 12 }); }
  M.gripRake = 0.95; M.gripWidth = 38; M.foreWidth = 45;
  M.anchor('gripR', 0, -32, 2); M.anchor('gripL', 0, -8, 350); M.anchor('port', 0, -14, 100);
  M.anchor('magWell', 0, -14, 100); M.anchor('magGrip', 0, -14, 100); M.anchor('bolt', 22, 43, 116); M.anchor('boltRelease', 0, -14, 60); M.anchor('stock', 0, -70, -337);
  M.tip = { y: B, f: 620, r: 20, len: 0, rb: 10 };
  M.mount = { parent: 'root', y: 70, f: 108, stub: [56, 176, 61.5], laser: [-12.5, 28, 470, 'L'], light: [12.5, 28, 462, 'R'],
    irons: (p2) => { rearSight(p2, 'ring', 72, 61, 80); frontSight(p2, 'blade', 604, 53, 80); return [0, 80, 72]; } };
};

BUILD.bocian = (M) => {                            // magazine-fed shotgun: thumbhole stock, long beaked muzzle
  const A = M.accent, B = 50, port = [104, 176, 42, 64];
  const b = M.part('body');
  b.receiver([[-70, 30, 8], [-70, 58, 12], [-44, 74, 8], [206, 74, 3], [206, 20, 5], [188, 10, 4], [94, 8, 4], [6, 12, 4]], 42, port, { col: C.g1, bev: 5.6 });
  b.prism([[-22, 62, 4], [92, 62, 4], [92, 30, 4], [-22, 34, 4]], 43, { col: C.g2 });
  b.prism([[206, 20, 4], [206, 70], [366, 68, 6], [396, 56, 8], [396, 38, 8], [356, 14, 16]], 47, { col: A, bev: 9, holes: [0, 1, 2, 3].map((i) => [[222 + i * 34, 34, 3], [246 + i * 34, 34, 3], [234 + i * 34, 58, 3]]) });
  b.lathe([[392, 9], [448, 9], [456, 5]], { y: 32, seg: 10, col: C.g2 });
  b.box(20, 26, 62, 438, 456, { col: C.g1, bev: 4 });
  b.barrel(B, 204, 600, 12, 9.4, { col: C.g3, seg: 14 });
  b.lathe([[528, 13], [536, 18.5], [552, 18.5], [600, 14.5], [600, 10, C.ink], [580, 10, C.ink], [580, 0]], { y: B, seg: 14, lodSeg: 6, col: C.g1, crease: 0.9 });
  b.detail(() => { for (let i = 0; i < 4; i++) b.at({ y: B, rz: i * PI / 2 }, () => b.loft([[556, 5, 14, 18.7], [588, 5, 11, 16]], { col: C.ink })); });
  b.prism([
    [-64, 66, 4], [-120, 62, 10], [-300, 60, 6], [-312, 54, 4], [-312, -66, 6], [-290, -76, 8], [-190, -58, 40], [-60, -104, 20], [-26, -110, 8], [14, -108, 6], [22, -80, 10], [36, -44, 14], [50, 14, 6], [50, 22],
    [-64, 30, 4],
  ], 36, { col: A, bev: 8, holes: [[[-6, 4, 12], [-28, -66, 16], [-64, -72, 14], [-150, -30, 26], [-116, 22, 14], [-40, 26, 12]]], keepHoles: true });
  b.detail(() => { b.loft([[-280, 30, 58, 72, [9, 0]], [-150, 30, 58, 72, [9, 0]]], { col: C.g2 }); for (let i = 0; i < 4; i++) b.prism([[8 - i * 5, -30 - i * 15], [30 - i * 5, -34 - i * 15], [29 - i * 5, -39 - i * 15], [7 - i * 5, -35 - i * 15]], 37, { col: 0x9a6430 }); });
  b.box(38, -70, 61, -320, -311, { col: C.rubber, bev: 6 });
  b.guard(50, 94, 12, -24, { w: 13 });
  b.rail(-40, 200, 74);
  M.slot(b, 21.2, 68, 92, 188, 5);
  b.detail(() => { b.pin(24, 58, 44, 3.4); b.pin(24, 200, 44, 3.4); b.box(4, 26, 34, 10, 36, { x: -22, col: C.g4, bev: 1 }); });
  M.handle(20, 68, 182, 84, { len: 28, r: 5, hook: true, reciprocates: true, col: C.g4 });
  M.carrier(port, 42, 84, C.g3);
  M.trigger(70, 12, { w: 9 });
  M.magazine({ f: 142, y: 22, rake: 0.03, curve: 0.26, len: 176, depth: 80, w: 36, ribs: 4, ribW: 9, base: 9, rock: true, travel: 96, round: 'shell', wellY: 8, col: C.g2 });
  M.gripRake = 0.3; M.gripWidth = 36; M.foreWidth = 47;
  M.anchor('gripR', 0, -44, 12); M.anchor('gripL', 0, 16, 314); M.anchor('boltRelease', 0, 2, 94); M.anchor('stock', 0, -4, -320);
  M.tip = { y: B, f: 600, r: 21, len: 0, rb: 10 };
  M.mount = { parent: 'root', y: 81, f: 70, laser: [-22.5, 48, 382, 'L'], light: [22.5, 48, 382, 'R'],
    irons: (p) => { rearSight(p, 'ring', -22, 81, 103); frontSight(p, 'wings', 500, 60, 103); return [0, 103, -22]; } };
};

BUILD.dudek = (M) => {                             // sawn-off side by side with exposed crest hammers
  const A = M.accent, B = 40, X = 12.4;
  const b = M.part('body');
  b.prism([[-6, 8, 8], [6, 34, 10], [30, 52, 8], [53, 53, 2], [53, 9], [92, 9, 3], [92, -5, 7], [20, -14, 8], [0, -8, 6]], 46, { col: C.g3, bev: 7 });
  b.detail(() => {
    b.pin(1, 80, 47.6, 5, { col: C.g4 }); b.pin(0, 34, 47.6, 3, { col: C.g2 });
    b.prism([[14, 28, 6], [44, 44, 5], [44, 14, 5], [16, 4, 8]], 47, { col: C.g2 });
    b.prism([[22, 27, 4], [39, 36, 4], [39, 19, 4], [22, 12, 4]], 47.8, { col: C.g4 });
    b.sweep([[40, 54], [20, 55, 10], [-6, 44]], [9, 4, 1.5], { col: C.g2 });
  });
  b.prism([[18, 30, 4], [4, 6, 14], [-34, -6, 26], [-86, 6, 26], [-236, -10, 8], [-245, -18, 5], [-238, -94, 8], [-222, -98, 8], [-128, -66, 40], [-80, -58, 14], [-62, -80, 12], [-38, -74, 14], [-6, -38, 24], [28, -13, 6], [34, 4, 4]], 36, { col: A, bev: 11 });
  b.sweep([[-245, -14], [-238, -95]], [34, 10, 3], { col: C.g1 });
  b.detail(() => { for (let i = 0; i < 6; i++) b.prism([[-10 - i * 9, -12 - i * 2], [-6 - i * 9, -12 - i * 2], [-30 - i * 7, -56 - i * 2], [-34 - i * 7, -56 - i * 2]], 37, { col: 0x9a6430 }); });
  b.guard(24, 90, -4, -42, { w: 12, col: C.g2, t: 4 });
  const r = M.hinge('barrels', [0, 1, 80], [-1, 0, 0], 0.62);
  for (const s of [-1, 1]) {
    r.lathe([[53.6, 10.9], [53.6, 12.4], [430, 12.4], [430, 10, C.ink], [126, 10, C.ink], [118, 10.9, C.ink]], { x: s * X, y: B, seg: 14, lodSeg: 6, loop: true, col: C.g2 });
  }
  r.box(9, 47, 54, 54, 426, { col: C.g1, bev: 1.4 });
  r.box(7, 27, 34, 70, 420, { col: C.g1 });
  r.loft([[54, 20, 11, 30], [92, 20, 11, 30]], { col: C.g3, bev: 2 });
  r.loft([[94, 48, 9, 40, [6, 12]], [180, 46, 10, 38, [6, 13]], [222, 34, 20, 36, [5, 7]]], { col: A, end: 2 });
  r.detail(() => { for (let i = 0; i < 6; i++) r.loft([[108 + i * 11, 49, 14, 33, [5, 9]], [112 + i * 11, 49, 14, 33, [5, 9]]], { col: 0x9a6430 }); r.loft([[414, 51, 30, 50, 9], [421, 51, 30, 50, 9]], { col: C.g1 }); });
  if (M.lod) r.box(40, 32, 48, 400, 429, { col: C.g2, bev: 6 });
  else {
    const q = M.slider('rounds', [0, B, 53], [0, 0, -1], 66, {}, 'barrels');
    const sh = M.part('shell', [0, 0, 0], { type: 'fixed', hidden: true });
    for (const s of [-1, 1]) { cartridge(q, 'shell', s * X, B, 53.3, { seg: 12 }); cartridge(sh, 'shell', s * X, 0, 0, { seg: 12 }); }
  }
  const h = M.hinge('hammer', [0, 22, 14], [1, 0, 0], 0.75);
  for (const s of [-1, 1]) {
    h.prism([[8, 18, 4], [22, 18, 4], [24, 36, 5], [32, 46, 3], [28, 50, 2], [18, 44, 5], [6, 50, 4], [-6, 60, 2], [-8, 56, 2], [0, 44, 6], [6, 34, 6]], 7, { x: s * 17, col: C.g4, bev: 1.4 });
  }
  M.trigger(56, -6, { double: true, w: 6 });
  M.gripRake = 0.95; M.gripWidth = 36; M.foreWidth = 48;
  M.anchor('gripR', 0, -32, -6); M.anchor('gripL', 0, 9, 158); M.anchor('port', 0, B, 53);
  M.anchor('eject', 0, B, 53); M.anchor('magWell', 0, B, 53); M.anchor('magGrip', 0, B, 53); M.anchor('bolt', 0, 52, 2); M.anchor('boltRelease', 0, 52, 2); M.anchor('stock', 0, -56, -248);
  M.tip = { y: B, f: 430, r: 20, len: 0, rb: 10 };
  M.mount = { parent: 'barrels', y: 54, f: 90, laser: [-16, 30, 260, 'L'], light: [16, 30, 254, 'R'],
    irons: (p) => { rearSight(p, 'notch', 64, 52, 64); frontSight(p, 'bead', 420, 54, 64); return [0, 64, 64]; } };
};

// ---- marksman and sniper -----------------------------------------------------------------------------

BUILD.krogulec = (M) => {                          // long and light: slim handguard, fluted barrel, skeleton stock
  const A = M.accent, B = 56, port = [104, 160, 50, 68];
  const b = M.part('body');
  b.receiver([[-72, 30, 8], [-72, 72, 8], [-56, 82, 5], [190, 82], [190, 32, 4], [60, 21], [6, 12, 4], [-36, 16, 12]], 35, port, { col: C.g2, bev: 4 });
  b.prism([[96, 26], [178, 26], [178, 4, 4], [98, 0, 4]], 33, { col: C.g2, bev: 3 });
  b.prism([[190, 32, 3], [190, 80, 3], [478, 78, 5], [478, 46, 7], [456, 35, 8]], 41, { col: A, bev: 9.5, holes: [0, 1, 2, 3, 4, 5, 6].map((i) => [[208 + i * 36, 50, 5], [230 + i * 36, 50, 5], [230 + i * 36, 62, 5], [208 + i * 36, 62, 5]]) });
  b.lathe([[186, 10], [482, 10]], { y: B, seg: 10, col: C.g3 });
  b.fluted(B, 480, 662, 10, 2.4, 6, { col: C.g3, lodSeg: 6 });
  b.barrel(B, 660, 700, 9.4, 4.2, { col: C.g3 });
  b.muzzleDevice('block', B, 690, 750, 11, 4.4, { w: 30, h: 24, n: 3 });
  b.grip({ rake: 0.3, len: 102, depth: 46, w: 32, col: C.g1 });
  b.guard(48, 92, 20, -15, { w: 12 });
  b.prism([[-68, 70, 4], [-296, 70, 6], [-316, 64, 5], [-316, -72, 6], [-292, -80, 8], [-262, -44, 14], [-196, 12, 24], [-68, 32, 4]], 30, { col: C.g2, bev: 6, holes: [[[-138, 50, 6], [-290, 48, 8], [-290, -26, 12], [-206, 30, 20], [-138, 40, 5]]], keepHoles: true });
  for (const f of [-130, -226]) b.rod([0, 66, f], [0, 86, f], 5, { col: C.g4, seg: 8 });
  b.loft([[-262, 26, 82, 96, [8, 1]], [-250, 34, 78, 98, [11, 1]], [-116, 34, 78, 98, [11, 1]], [-104, 26, 82, 96, [8, 1]]], { col: A });
  b.prism([[-315, 72, 6], [-330, 68, 5], [-326, 4, 40], [-330, -72, 5], [-315, -78, 6]], 40, { col: C.rubber, bev: 6 });
  b.rail(-60, 470, 82);
  b.bipod(500, 34, 175, 1, 14);
  M.slot(b, -17.6, 70, 78, 178);
  b.detail(() => { b.pin(28, 60, 37, 3.2); b.pin(28, -8, 37, 3.2); b.pin(40, 182, 37, 3.6); b.box(4, 28, 36, 14, 38, { x: -18.4, col: C.g4, bev: 1 }); b.box(4, 26, 42, 78, 92, { x: -18.6, col: C.g3, bev: 1.4 }); b.pin(-40, -300, 32, 6, { col: C.g4 }); });
  M.handle(-16.6, 70, 168, 78, { len: 25, r: 4.6 });
  M.carrier(port, 35, 66);
  M.trigger(68, 18);
  M.magazine({ f: 138, y: 26, rake: 0.02, len: 104, depth: 72, w: 27, ribs: 2, base: 9, travel: 92, round: 'r7', wellY: 0, col: C.g3, baseCol: A, gripAt: 88 });
  M.foreWidth = 41;
  M.anchor('gripL', 0, 34, 346); M.anchor('boltRelease', -21, 34, 85); M.anchor('stock', 0, -4, -328);
  M.tip = { y: B, f: 750, r: 21, len: 150, rb: 5.4, back: 62 };
  M.mount = { parent: 'root', y: 89, f: 70, scopeF: -48, scopeLen: 275, scopeObj: 23, laser: [-19.5, 56, 456, 'L'], light: [19.5, 56, 448, 'R'],
    irons: (p) => { rearSight(p, 'ring', -40, 89, 111); frontSight(p, 'hood', 455, 89, 111); return [0, 111, -40]; } };
};

BUILD.orzel = (M) => {                             // bolt action: heavy fluted barrel, chassis with thumbhole stock
  const A = M.accent, B = 52;
  const b = M.part('body');
  b.prism([[-88, 38, 3], [336, 38, 5], [336, 22, 8], [306, 8, 12], [196, 4, 4], [92, 2, 4], [40, 4], [6, 10, 6], [-88, 14, 6]], 46, { col: A, bev: 8 });
  b.prism([
    [48, 10], [36, -40, 14], [20, -104, 6], [-22, -110, 8], [-50, -92, 14], [-130, -58, 40], [-316, -86, 14], [-344, -80, 6], [-344, 54, 6], [-196, 52, 8], [-180, 36, 10], [-80, 34, 6], [-60, 16],
  ], 37, { col: A, bev: 8, holes: [[[-8, 2, 12], [-30, -64, 16], [-74, -66, 14], [-134, -28, 22], [-104, 12, 14]]], keepHoles: true });
  b.loft([[-326, 30, 50, 72, [10, 0]], [-316, 36, 48, 78, [12, 0]], [-228, 36, 48, 78, [12, 0]], [-218, 30, 50, 72, [10, 0]]], { col: C.g1 });
  b.prism([[-343, 56, 6], [-360, 52, 6], [-355, -14, 50], [-360, -82, 6], [-343, -84, 6]], 42, { col: C.rubber, bev: 6 });
  if (M.lod) b.lathe([[-88, 17.5], [168, 17.5]], { y: B, col: C.g2, lodSeg: 8 });
  else {
    const arc = [];
    for (let i = 0; i <= 10; i++) { const t = PI * 0.86 + (i / 10) * PI * 1.12; arc.push([Math.cos(t) * 17.5, B + Math.sin(t) * 17.5]); }
    b.group(() => {
      b.pipe(B, -88, 34, 17.5, 10.4, { seg: 18, col: C.g2, inner: C.ink });
      b.lathe([[128, 17.5], [168, 17.5]], { y: B, seg: 18, col: C.g2 });
      b.plate(arc.concat([[10, B - 4], [-10, B - 4]]), 34, 128, { col: C.g2 });
    });
    b.box(18, B - 6, B - 3.4, 34, 128, { col: C.ink });
  }
  b.loft([[-86, 18, 62, 75], [164, 18, 62, 75]], { col: C.g1 });
  b.rail(-86, 164, 75);
  b.lathe([[166, 17], [186, 15.5], [200, 13.5]], { y: B, seg: 14, col: C.g3 });
  b.fluted(B, 198, 730, 13.5, 3, 6, { col: C.g3, lodSeg: 6 });
  b.lathe([[728, 12.6], [764, 12.6]], { y: B, seg: 12, col: C.g3 });
  b.muzzleDevice('block', B, 752, 819.4, 15, 5.6, { w: 46, h: 30, n: 2 });
  b.guard(46, 92, 6, -28, { w: 13 });
  b.detail(() => {
    for (let i = 0; i < 4; i++) b.prism([[216 + i * 26, 30, 3], [232 + i * 26, 30, 3], [226 + i * 26, 16, 3], [210 + i * 26, 16, 3]], 47, { col: C.ink });
    for (let i = 0; i < 4; i++) b.prism([[4 - i * 5, -34 - i * 14], [24 - i * 5, -37 - i * 14], [23 - i * 5, -42 - i * 14], [3 - i * 5, -39 - i * 14]], 38, { col: 0x3f5a80 });
    b.pin(22, 60, 47.4, 4, { col: C.g4 }); b.pin(22, 200, 47.4, 4, { col: C.g4 }); b.pin(62, -272, 37.4, 6, { col: C.g4 });
    b.rod([0, -76, -300], [0, -104, -300], 6, { col: C.g3, seg: 8 }); b.rod([0, -102, -300], [0, -110, -300], 9, { col: C.rubber, seg: 10 });
  });
  b.bipod(322, 16, 205, 1, 17);
  const t = M.slider('bolt', [0, B, 10], [0, 0, -1], 100, { lift: 1.05, reciprocates: false });
  t.lathe([[-104, 0], [-104, 7], [-100, 11.5], [-90, 11.5], [-88.4, 9.8], [120, 9.8]], { y: B, seg: 12, col: C.g4 });
  t.box(8, B + 7, B + 10.4, 60, 118, { col: C.g3 });
  t.wire([[8, B - 3, 10], [26, B - 9, 8, 10], [50, B - 29, -2]], [5.4, 5, 4.4], { col: C.g3, seg: 8 });
  t.at({ x: 52, y: B - 31, f: -3, rz: -0.72 }, () => t.wire([[-6, 0, 0], [-3, 0, 0], [6, 0, 0], [11, 0, 0]], [6, 9.4, 9.4, 5], { col: A, seg: 10, crease: 0.2 }));
  M.trigger(68, 3);
  M.magazine({ f: 143, y: 14, rake: 0, len: 74, depth: 92, w: 31, ribs: 1, ribFrom: 0.5, base: 9, lip: 6, travel: 76, round: 'r8', wellY: 2, col: C.g2, gripAt: 60 });
  M.gripRake = 0.3; M.gripWidth = 37; M.foreWidth = 46;
  M.anchor('gripR', 0, -44, 14); M.anchor('gripL', 0, 6, 262); M.anchor('eject', 20, 60, 82); M.anchor('bolt', 58, B - 35, -3); M.anchor('boltRelease', -16, 60, -60); M.anchor('stock', 0, -14, -357);
  M.tip = { y: B, f: 820, r: 24, len: 165, rb: 6.6, back: 70 };
  M.mount = { parent: 'root', y: 82, f: 60, scopeF: -92, scopeLen: 320, scopeObj: 28, laser: [-23, 24, 326, 'L'], light: [23, 24, 322, 'R'],
    irons: (p) => { rearSight(p, 'ring', -66, 82, 103); frontSight(p, 'hood', 712, 64, 103); return [0, 103, -66]; } };
};

// ---- machine guns ------------------------------------------------------------------------------------

BUILD.zuraw = (M) => {                             // belt fed: long top cover, box on the left, bipod
  const A = M.accent, B = 52;
  const b = M.part('body');
  b.prism([[-86, 24, 6], [-86, 70, 5], [-76, 75, 2], [236, 75], [236, 18, 4], [180, 14, 4], [60, 14], [6, 11, 5], [-50, 12, 12]], 44, { col: C.g2, bev: 4 });
  b.box(72, 72, 78, 82, 172, { x: -12, col: C.g3, bev: 1 });
  b.box(20, 77.5, 79, 88, 166, { x: 4, col: C.ink });
  b.detail(() => { for (const f of [92, 158]) b.box(70, 77.5, 81, f, f + 4, { x: -11, col: C.g2 }); });
  b.prism([[236, 20, 5], [236, 62], [404, 60, 4], [404, 32, 8], [380, 20, 8]], 50, { col: A, bev: 9 });
  b.detail(() => { for (let i = 0; i < 5; i++) b.prism([[254 + i * 28, 28, 3], [264 + i * 28, 28, 3], [264 + i * 28, 52, 3], [254 + i * 28, 52, 3]], 51, { col: 0x8c7830 }); });
  b.loft([[238, 32, 56, 76, [9, 0]], [430, 30, 56, 74, [9, 0]]], { col: C.g1 });
  b.detail(() => { for (let i = 0; i < 6; i++) b.box(33, 64, 69, 252 + i * 28, 270 + i * 28, { col: C.ink }); });
  b.lathe(M.lod ? [[230, 11], [668, 10]] : [[230, 11], [436, 11], [440, 14], [444, 11], [450, 11], [454, 14], [458, 11], [464, 11], [468, 14], [472, 11], [668, 10]], { y: B, seg: 12, col: C.g3 });
  b.muzzleDevice('cone', B, 664, 720, 14, 3.6);
  b.lathe([[400, 8], [512, 8], [518, 5]], { y: 30, seg: 10, col: C.g2 });
  b.box(24, 22, 66, 486, 510, { col: C.g1, bev: 5 });
  // Carrying handle, folded to the right of the sight line.
  b.wire([[8, 62, 474], [30, 86, 472, 10], [34, 90, 440, 10], [34, 90, 392]], 4, { col: C.g3, seg: 7 });
  b.rod([34, 90, 440], [34, 90, 372], 8.4, { col: A, seg: 9 });
  b.grip({ rake: 0.34, len: 100, w: 33, col: C.g1 });
  b.guard(48, 88, 14, -20, { w: 13 });
  b.prism([[-82, 68, 4], [-150, 64, 12], [-292, 66, 6], [-300, 60, 4], [-300, -68, 6], [-276, -76, 8], [-236, -30, 18], [-160, 6, 20], [-82, 24, 4]], 38, { col: A, bev: 8, holes: [[[-176, 44, 6], [-280, 44, 6], [-280, 24, 6], [-176, 24, 6]]], keepHoles: true });
  b.box(40, -72, 67, -310, -299, { col: C.rubber, bev: 7 });
  b.bipod(498, 14, 180, 1, 17);
  M.slot(b, 22.2, 46, 64, 208, 6);
  b.detail(() => {
    b.pin(28, 62, 46, 3.4); b.pin(28, -20, 46, 3.4); b.pin(34, 222, 46, 4); b.box(4, 24, 32, 14, 36, { x: -23, col: C.g4, bev: 1 });
    b.box(2, 26, 40, 96, 168, { x: 22.6, col: C.ink });
    b.prism([[-70, 58, 4], [66, 58, 4], [66, 50, 4], [-70, 44, 4]], 45, { col: C.g1 });
  });
  M.handle(21, 46, 196, 118, { len: 30, r: 5.4, hook: true, col: C.g4 });
  const c = M.hinge('cover', [0, 82, 212], [-1, 0, 0], 1.72);
  c.loft([[-60, 40, 78, 86, [6, 0]], [-44, 46, 76, 95, [8, 0]], [200, 46, 79.6, 95, [8, 0]], [214, 40, 79.6, 90, [7, 0]]], { col: C.g1 });
  c.box(30, 90, 97, -40, 176, { col: C.g1, bev: 1.5 });
  c.rod([-25, 83, 212], [25, 83, 212], 5, { col: C.g3, seg: 8 });
  c.box(26, 78, 90, -70, -56, { col: A, bev: 3 });
  c.detail(() => { for (const f of [96, 126, 150]) c.box(34, 78.6, 81, f, f + 8, { col: C.g4 }); for (const s of [-1, 1]) c.box(2, 82, 89, -30, 74, { x: s * 23, col: C.g2 }); });
  c.rail(-40, 178, 97);
  // Belt: identical rounds, ordered from the feed tray outwards so that a draw range shortens it from the box end.
  const path = [[6, 84.5, 0], [-8, 84.5, 0], [-22, 84.5, 0], [-35.5, 83, -0.25], [-46.5, 76, -0.85], [-52, 64, -1.35], [-54, 50.5, -1.5], [-54.5, 37, -1.57], [-54.5, 23.5, -1.57], [-54.5, 10, -1.57]];
  const n = M.lod ? 0 : path.length;
  const belt = M.slider('belt', [-22, 84.5, 124], [1, 0, 0], 14);
  if (M.lod) { belt.box(40, 79, 89, 96, 150, { x: -22, col: C.brass }); belt.box(11, 12, 84, 96, 150, { x: -48, col: C.brass }); }
  for (let i = 0; i < n; i++) {
    const [x, y, rz] = path[i];
    belt.at({ x, y, rz }, () => {
      cartridge(belt, 'r5', 0, 0, 95, { seg: 6 });
      belt.box(12.4, -5.7, 5.7, 108, 119, { col: C.g2 });
      belt.box(5, -2, 2, 111, 116, { x: 7, col: C.g1 });
    });
  }
  belt.data.rounds = n; belt.data.indicesPerRound = n ? belt.i.length / n : 0;
  const m = M.slider('mag', [-37, 12, 126], [0, -1, 0], 112);
  m.loft([[82, 62, -84, 11, 5], [172, 62, -84, 11, 5]], { x: -37, col: A, end: 3 });
  m.box(64, 0, 7, 80, 174, { x: -37, col: C.g1, bev: 2 });
  m.detail(() => {
    for (let i = 0; i < 4; i++) m.box(64, -74, -8, 92 + i * 20, 100 + i * 20, { x: -37, col: 0x8c7830 });
    m.wire([[-37, -62, 172], [-37, -62, 180, 4], [-37, -30, 180, 4], [-37, -30, 172]], 2.6, { col: C.g3, seg: 6 });
    m.box(20, 11, 17, 88, 166, { x: -54.5, col: C.g2 });
  });
  M.trigger(66, 13, { w: 9 });
  M.foreWidth = 50;
  M.anchor('gripL', 0, 20, 318); M.anchor('eject', 24, 33, 132); M.anchor('boltRelease', 0, 92, -63); M.anchor('coverGrip', 0, 88, -60);
  M.anchor('magWell', -37, 12, 126); M.anchor('magGrip', -37, -58, 126); M.anchor('stock', 0, -4, -310); M.anchor('port', -22, 84, 124);
  M.tip = { y: B, f: 720, r: 20.5, len: 150, rb: 5, back: 58 };
  M.mount = { parent: 'cover', y: 104, f: 40, laser: [-24.5, 44, 392, 'L'], light: [24.5, 44, 392, 'R'],
    irons: (p) => { rearSight(p, 'peep', -20, 104, 121); return [0, 121, -20]; },
    fixed: (p) => frontSight(p, 'wings', 498, 65, 121) };
};

BUILD.bielik = (M) => {                            // magazine-fed gun: finned barrel, fan-tail stock, very long slab magazine
  const A = M.accent, B = 50, port = [100, 158, 44, 60];
  const b = M.part('body');
  b.receiver([[-70, 22, 8], [-70, 50, 12], [-44, 72, 8], [214, 72, 3], [214, 20, 4], [160, 15], [60, 15], [6, 12, 4], [-30, 14, 10]], 40, port, { col: C.g1, bev: 8 });
  b.prism([[-34, 58, 5], [84, 58, 5], [84, 30, 5], [-34, 34, 5]], 41.2, { col: C.g2 });
  // Deep box handguard with a slanted nose and three tall windows.
  b.prism([[214, 12, 6], [214, 70, 3], [384, 70, 4], [420, 48, 8], [420, 36, 6], [396, 12, 10]], 56, { col: A, bev: 8, holes: [0, 1, 2].map((i) => [[232 + i * 50, 28, 5], [268 + i * 50, 28, 5], [262 + i * 50, 56, 5], [226 + i * 50, 56, 5]]) });
  b.lathe([[416, 8.6], [500, 8.6], [506, 5]], { y: 26, seg: 10, lodSeg: 5, col: C.g2 });
  b.prism([[468, 18, 5], [468, 64, 5], [492, 64, 5], [492, 18, 5]], 25, { col: C.g1, bev: 3 });
  const prof = [[208, 12], [430, 12]];
  if (!M.lod) for (let i = 0; i < 9; i++) { const f = 498 + i * 11; prof.push([f, 12], [f + 1, 17 - i * 0.3], [f + 6, 17 - i * 0.3], [f + 7, 12]); }
  prof.push([600, 12], [606, 10.5], [672, 10.5]);
  b.lathe(prof, { y: B, seg: 12, col: C.g3 });
  b.muzzleDevice('cone', B, 660, 720, 15.5, 5);
  b.box(21, 40, 64, 612, 634, { col: C.g1, bev: 4 });
  b.grip({ rake: 0.34, len: 98, w: 33, col: C.g1 });
  b.guard(46, 92, 15, -19, { w: 12 });
  // Stock: narrow neck that fans out into a wedge tail.
  b.prism([[-66, 60, 6], [-150, 42, 40], [-296, 72, 8], [-310, 66, 4], [-310, -86, 5], [-296, -92, 8], [-210, -34, 30], [-150, 12, 30], [-66, 18, 6]], 40, {
    col: A, bev: 9, keepHoles: true, holes: [[[-200, 26, 5], [-288, 42, 6], [-288, 22, 6], [-204, 14, 5]], [[-206, 2, 5], [-288, 4, 6], [-288, -16, 6], [-214, -8, 5]], [[-220, -20, 5], [-288, -32, 6], [-288, -56, 6], [-234, -30, 5]]],
  });
  b.box(42, -88, 68, -320, -309, { col: C.rubber, bev: 7 });
  b.bipod(480, 14, 190, 1, 16);
  b.rail(-34, 206, 73);
  M.slot(b, 20.2, 66, 74, 186, 4.6);
  b.detail(() => { b.pin(24, 60, 42, 3.2); b.pin(24, 14, 42, 3.2); b.pin(30, 202, 42, 4); b.box(4, 25, 33, 14, 38, { x: -21, col: C.g4, bev: 1 }); b.box(16, -2, 13, 80, 90, { col: C.g3, bev: 2 }); });
  M.handle(19.4, 66, 174, 96, { len: 28, r: 4.8, hook: true, reciprocates: true, col: C.g4 });
  M.carrier(port, 40, 94);
  M.trigger(66, 14, { w: 8 });
  M.magazine({ f: 130, y: 24, rake: 0.04, curve: 0.52, len: 286, depth: 62, w: 29, ribs: 6, ribW: 13, ribFrom: 0.24, base: 11, rock: true, travel: 88, round: 'r7s', wellY: 15, col: C.g2, ribCol: C.g3, baseCol: A, gripAt: 150 });
  M.foreWidth = 56;
  M.anchor('gripL', 0, 11, 318); M.anchor('boltRelease', 0, -1, 85); M.anchor('stock', 0, -10, -320);
  M.tip = { y: B, f: 720, r: 21.5, len: 150, rb: 5.6, back: 62 };
  M.mount = { parent: 'root', y: 80, f: 64, laser: [-27.5, 46, 400, 'L'], light: [27.5, 46, 396, 'R'],
    irons: (p) => { rearSight(p, 'ring', -16, 80, 102); frontSight(p, 'wings', 623, 63, 102); return [0, 102, -16]; } };
};

// ---- pencil and throwables ---------------------------------------------------------------------------

BUILD.olowek = (M) => {                            // an oversized hexagonal pencil, sharpened
  const b = M.part('body');
  const hex = (r0, r1, f0, f1, cols, id) => {
    b.group(() => {
      for (let k = 0; k < 6; k++) {
        const a = k * PI / 3, c = a + PI / 3, P = (r, t, f) => [Math.cos(t) * r, Math.sin(t) * r, f];
        b.skin([[P(0, 0, f0), P(r0, a, f0), P(r0, c, f0)], [P(0, 0, f1), P(r1, a, f1), P(r1, c, f1)]], { col: cols[k % cols.length], id });
      }
    });
  };
  hex(8.5, 8.5, -66, 122, [0xd9a63a, 0xc98f2c]);
  hex(8.7, 8.7, 34, 38, [0x9c4636]); hex(8.7, 8.7, 44, 46, [0x9c4636]);
  b.lathe([[122, 8.3], [160, 2.8]], { seg: 12, col: C.wood });
  // Paint runs further along the corners than along the flats, as on a real sharpened pencil.
  b.group(() => b.detail(() => { for (let k = 0; k < 6; k++) b.at({ rz: k * PI / 3 }, () => b.loft([[120, 5, 5.5, 7.55], [128, 0.4, 5, 7.2]], { col: k % 2 ? 0xc98f2c : 0xd9a63a })); }));
  b.lathe([[160, 2.9], [176, 0.5], [177, 0]], { seg: 10, col: C.ink, crease: 0.5 });
  b.lathe([[-86, 8.9], [-84, 9.5], [-82, 8.7], [-78, 8.7], [-76, 9.5], [-73, 9.5], [-71, 8.7], [-67, 8.7], [-65, 9.2], [-64, 9.2]], { seg: 12, col: C.g4 });
  b.lathe([[-104, 0], [-103, 5], [-99, 8], [-86, 8.2]], { seg: 12, col: 0xc9756c, crease: 0.4 });
  M.gripRake = 0; M.gripWidth = 17;
  M.anchor('gripR', 0, 0, 0); M.anchor('gripL', 0, 0, -50); M.anchor('tip', 0, 0, 177); M.anchor('stock', 0, 0, -104);
  M.tip = { y: 0, f: 177, r: 3, len: 0, rb: 1 }; M.sightAt = [0, 30, 0];
};

function fuze(M, y0, bodyR, col) {                 // striker head, spoon and ring shared by all three grenades
  const b = M.byName.body;
  b.at({ y: y0, rx: PI / 2 }, () => {
    b.lathe([[0, 12], [6, 12], [8, 9.5], [16, 9.5], [18, 11.5], [27, 11.5], [29, 9]], { seg: 12, col: C.g2 });
  });
  b.box(9, y0 + 24, y0 + 31, -8, 8, { x: 2, col: C.g3, bev: 1.5 });
  const l = M.hinge('lever', [-5, y0 + 29, 0], [0, 0, 1], 2.1);
  const R = bodyR + 5;
  const pts = [[-7, y0 + 31.5], [12, y0 + 32.5], [R - 3, y0 + 20], [R, y0 - 4], [R, y0 - 40], [R - 3, y0 - 54]];
  const p = fillet(pts.map((q, i) => [q[0], q[1], i > 0 && i < 5 ? 9 : 0]), false, M.lod ? 1 : 3);
  const w = 7.5, rings = p.map((q, i) => {
    const a = p[Math.max(0, i - 1)], c = p[Math.min(p.length - 1, i + 1)];
    const dx = c[0] - a[0], dy = c[1] - a[1], k = Math.hypot(dx, dy) || 1, nx = dy / k * 1.3, ny = -dx / k * 1.3;
    return [[q[0] - nx, q[1] - ny, -w], [q[0] + nx, q[1] + ny, -w], [q[0] + nx, q[1] + ny, w], [q[0] - nx, q[1] - ny, w]];
  });
  l.skin(rings, { col });
  const n = M.slider('pin', [0, y0 + 22, 0], [-1, 0, 0], 48);
  n.rod([14, y0 + 22, 0], [-14, y0 + 22, 0], 1.7, { col: C.g4, seg: 6 });
  const ring = [];
  const seg = M.lod ? 6 : 14;
  for (let i = 0; i < seg; i++) { const t = i / seg * TAU; ring.push([-15 - Math.abs(Math.sin(t)) * 1.5, y0 + 9 + Math.cos(t) * 13.5, Math.sin(t) * 13.5]); }
  n.wire(ring, 1.9, { closed: true, col: C.g4, seg: 6 });
  M.anchor('pin', -17, y0 + 4, 0); M.anchor('gripL', -17, y0 + 4, 0);
}
function throwable(M, r, h) {
  M.gripRake = 0; M.gripWidth = r * 2; M.foreWidth = r * 2;
  M.anchor('gripR', r, 0, 0); M.anchor('stock', 0, 0, -r); M.sightAt = [0, h + 40, 0];
  M.tip = { y: 0, f: r, r, len: 0, rb: 1 };
}
BUILD.frag = (M) => {                              // chestnut-shaped body with vertical ribs
  const b = M.part('body');
  const prof = [];
  for (let i = 0; i <= 10; i++) { const t = -PI / 2 + i / 10 * PI; prof.push([Math.sin(t) * 34, Math.max(0, Math.cos(t)) ** 0.8 * 29]); }
  b.at({ rx: PI / 2 }, () => b.lathe(prof, { seg: 32, lodSeg: 8, col: C.moss, phase: 0, crease: 0.55, rmod: (t, r) => r * (1 - 0.13 * Math.max(0, Math.cos(t * 8)) ** 3) }));
  b.at({ rx: PI / 2 }, () => b.lathe([[-3.5, 28.6], [-3.5, 30.4], [3.5, 30.4], [3.5, 28.6]], { seg: 20, lodSeg: 8, loop: true, col: 0x52633a }));
  fuze(M, 31, 29, C.g3); throwable(M, 29, 34);
};
BUILD.flash = (M) => {                             // slotted lantern: waisted hexagon with tall windows
  const b = M.part('body');
  b.at({ rx: PI / 2 }, () => {
    b.lathe([[-46, 19], [-42, 25], [-30, 25], [-26, 20.5], [0, 18.5], [24, 20.5], [28, 24], [38, 24], [44, 16]], { seg: 6, lodSeg: 6, col: C.g4, crease: 0.97 });
    b.lathe([[-41, 25.6], [-41, 26.2], [-32, 26.2], [-32, 25.6]], { seg: 6, lodSeg: 6, loop: true, col: C.yellow, crease: 0.97 });
  });
  b.detail(() => { for (let k = 0; k < 6; k++) b.at({ ry: k * PI / 3 + PI / 6 }, () => { b.box(7, -21, -3, 14.6, 17.9, { col: C.ink }); b.box(7, 3, 19, 14.6, 17.9, { col: C.ink }); }); });
  fuze(M, 42, 24, C.g3); throwable(M, 23, 44);
};

BUILD.smoke = (M) => {                             // plain tin with rolled seams and a coloured band
  const b = M.part('body');
  b.at({ rx: PI / 2 }, () => {
    b.lathe([[-52, 25], [-51, 28], [-47, 28], [-46, 26.5], [-20, 26.5], [-19, 27.6, C.violet], [6, 27.6, C.violet], [7, 26.5], [44, 26.5], [45, 28], [49, 28], [52, 22], [55, 14]], { seg: 20, lodSeg: 8, col: C.g4, crease: 0.8 });
  });
  b.detail(() => { for (let k = 0; k < 4; k++) { const t = k * PI / 2 + PI / 4; b.at({ y: 53, ry: t, x: 0 }, () => b.rod([18, -3, 0], [18.2, 1, 0], 2.6, { seg: 7, col: C.ink })); } });
  fuze(M, 52, 27, C.g3); throwable(M, 27, 52);
};

// ------------------------------------------------------------------------------------------ assembly

export const PART_IDS = Object.freeze([...WEAPON_IDS, MELEE.id, ...Object.keys(THROWABLES)]);

function toGeometry(p) {
  const g = new THREE.BufferGeometry();
  const nv = p.p.length / 3;
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p.p), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(p.n), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.c), 3));
  g.setAttribute('aId', new THREE.BufferAttribute(new Float32Array(p.a), 1));
  g.setIndex(new THREE.BufferAttribute(nv > 65535 ? new Uint32Array(p.i) : new Uint16Array(p.i), 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

function lensGeometry(list) {
  const pos = [], nor = [], col = [], ids = [], uvk = [], idx = [];
  const k = rgb(C.glass);
  for (const l of list) {
    const base = pos.length / 3, n = l.r ? 22 : 4, sq = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < n; i++) {
      const t = i / n * TAU, u = l.r ? Math.cos(t) : sq[i][0], v = l.r ? Math.sin(t) : sq[i][1];
      pos.push(u * (l.r || l.w) * MM, (l.y + v * (l.r || l.h)) * MM, -l.f * MM); nor.push(0, 0, 1); col.push(k[0], k[1], k[2]); ids.push(20); uvk.push(u, v, l.kind + (l.r ? 0.25 : 0));
    }
    for (let i = 1; i < n - 1; i++) idx.push(base, base + i, base + i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.setAttribute('aId', new THREE.BufferAttribute(new Float32Array(ids), 1));
  g.setAttribute('aLens', new THREE.BufferAttribute(new Float32Array(uvk), 3));
  g.setIndex(idx);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

const rawCache = new Map();
function raw(id, lod) {
  const key = id + (lod ? '#' : '');
  let m = rawCache.get(key);
  if (!m) {
    if (!BUILD[id]) throw new Error('Unknown weapon model: ' + id);
    m = new Model(id, lod);
    BUILD[id](m);
    rawCache.set(key, m);
  }
  return m;
}
const choices = {};
/** Which options are really possible for this weapon. */
function normalise(id, o) {
  const def = WEAPONS[id];
  if (!def) return { sight: 'none', suppressor: false, muzzle: 'none', grip: 'none', mag: 'std', laser: false, light: false };
  const want = (o && o.sight) || def.sights[0], c = choices[id] || (choices[id] = modChoices(id));
  const wantM = o && o.muzzle !== undefined ? o.muzzle : o && o.suppressor ? 'suppressor' : 'none', muzzle = c.muzzle.includes(wantM) ? wantM : 'none';
  return {
    muzzle, grip: o && c.grip.includes(o.grip) ? o.grip : 'none', mag: o && c.mag.includes(o.mag) ? o.mag : 'std',
    sight: def.sights.includes(want) ? want : def.sights.includes('iron') ? 'iron' : def.sights[0],
    suppressor: muzzle === 'suppressor', laser: !!(o && o.laser), light: !!(o && o.light),
  };
}

/** Sight housing for one option. Result: { part, eye, lenses, relief }. */
function makeSight(m, sight) {
  const mt = m.mount, parent = m.byName[mt.parent];
  const p = new Part(m, 'sight', parent ? parent.pivot : [0, 0, 0], mt.parent, { type: 'fixed', kind: sight });
  if (sight === 'iron') return { part: p, eye: mt.irons(p), lenses: null, relief: 0.1 };
  if (mt.stub) { p.loft([[mt.stub[0], 17, mt.stub[2] - 4, mt.y - 6, [2, 0]], [mt.stub[1], 17, mt.stub[2] - 4, mt.y - 6, [2, 0]]], { col: C.g1 }); p.rail(mt.stub[0], mt.stub[1], mt.y - 7); }
  const r = optic(p, sight, mt.y, mt.f, mt, m.accent);
  return { part: p, eye: r.eye, lenses: r.lenses, relief: r.relief };
}

const variantCache = new Map();
function variant(id, what, make) {
  const key = id + '|' + what;
  let v = variantCache.get(key);
  if (!v) { v = make(); variantCache.set(key, v); }
  return v;
}

/** Every fixed add-on of a set: [part name, cache key, maker]. Makers return the anchor [x, y, f], grips { at, support }. */
function addOns(m, at) {
  const mt = m.mount, list = [];
  if (!mt) return list;
  if (at.muzzle === 'suppressor') list.push(['suppressor', 'suppressor', (p) => silencer(p, m.tip)]);
  else if (at.muzzle !== 'none') list.push(['muzzle', at.muzzle, at.muzzle === 'brake' ? (p) => brake(p, m.tip) : (p) => comp(p, m.tip)]);
  if (at.grip !== 'none') list.push(['grip', 'grip:' + at.grip, (p) => { const g = m.anchors.gripL; return foreGrip(p, at.grip, m.gripAt || [g.y / MM, -g.z / MM - 8], m.accent); }]);
  if (at.laser) list.push(['laser', 'laser', (p) => laserBox(p, mt.laser, m.accent)]);
  if (at.light) list.push(['light', 'light', (p) => torch(p, mt.light, m.accent)]);
  return list;
}
const V3mm = (a) => new THREE.Vector3(a[0] * MM, a[1] * MM, -a[2] * MM);
function addOn(id, m, lod, e) {
  return variant(id, e[1] + (lod ? '#' : ''), () => {
    const p = new Part(m, e[0], [0, 0, 0], 'root', { type: 'fixed' }), a = e[2](p);
    return { part: p, geometry: lod ? null : toGeometry(p), anchor: V3mm(Array.isArray(a) ? a : a.at), support: a.support || null, triangles: p.tris };
  });
}
/** Factory parts that a fitted one replaces. */
const replaced = (name, at) => (name === 'device' && at.muzzle !== 'none') || (name === 'foregrip' && at.grip !== 'none');
/** Magazine of another size: its own parts, same pivot, same rails. */
function magParts(id, kind, lod) {
  return variant(id, 'mag:' + kind + (lod ? '#' : ''), () => {
    const m = raw(id, lod), v = Object.create(m);
    v.parts = []; v.byName = {}; v.anchors = {}; v._id = m._id + 60;
    v.magazine(magSpec(m, kind));
    const e = { grip: v.anchors.magGrip, mag: v.byName.mag, magRounds: v.byName.magRounds || null, geo: null };
    if (!lod) { e.geo = { mag: toGeometry(e.mag) }; if (e.magRounds) e.geo.magRounds = toGeometry(e.magRounds); }
    return e;
  });
}
/** Where the hands, the muzzle and the lamps of a modified weapon are (weapon space, metres). Cached: never write to it. */
export function weaponHold(id, attachments) {
  const at = normalise(id, attachments);
  return variant(id, 'hold:' + at.muzzle + '|' + at.grip + '|' + at.mag, () => {
    const model = getWeaponModel(id), m = raw(id, false), A = model.anchors;
    const h = { gripR: A.gripR, gripL: A.gripL, support: model.dims.support, muzzle: A.muzzle, magGrip: A.magGrip || null, laser: null, light: null };
    for (const e of addOns(m, { ...at, laser: true, light: true })) {
      const v = addOn(id, m, false, e);
      if (e[0] === 'grip') { h.gripL = v.anchor; h.support = v.support; } else h[e[0] === 'suppressor' ? 'muzzle' : e[0]] = v.anchor;
    }
    if (at.mag !== 'std') h.magGrip = magParts(id, at.mag, false).grip;
    return h;
  });
}

const modelCache = new Map();
/** Bare weapon: geometries of all parts, anchors (iron sights, no add-ons) and overall dimensions in metres. */
export function getWeaponModel(id) {
  let e = modelCache.get(id);
  if (e) return e;
  const m = raw(id, false);
  if (m.mount && m.mount.fixed) { m.mount.fixed(m.byName.body); }
  const parts = {};
  const box = new THREE.Box3(), tmp = new THREE.Box3(), off = new THREE.Vector3();
  for (const p of m.parts) {
    if (!p.i.length) continue;
    const geometry = toGeometry(p);
    const pp = p.parent !== 'root' ? m.byName[p.parent] : null;
    const pivot = new THREE.Vector3(p.ox, p.oy, p.oz);
    const position = pp ? pivot.clone().sub(off.set(pp.ox, pp.oy, pp.oz)) : pivot.clone();
    parts[p.name] = { name: p.name, geometry, position, pivot, parent: pp ? p.parent : 'root', data: p.data, triangles: p.tris };
    if (!p.data.hidden) box.union(tmp.copy(geometry.boundingBox).translate(pivot));
  }
  const anchors = { ...m.anchors };
  anchors.muzzle = new THREE.Vector3(0, m.tip.y * MM, -m.tip.f * MM);
  if (m.mount) {
    const s = variant(id, 'sight:iron', () => finishSight(m, 'iron'));
    anchors.sight = s.anchor.clone();
  } else anchors.sight = new THREE.Vector3(m.sightAt[0] * MM, m.sightAt[1] * MM, -m.sightAt[2] * MM);
  const size = box.getSize(new THREE.Vector3());
  e = {
    id, parts, anchors,
    dims: {
      length: size.z, height: size.y, width: size.x, box, boreY: m.tip.y * MM, gripRake: m.gripRake, gripWidth: m.gripWidth * MM,
      foreWidth: m.foreWidth * MM, support: m.support, eyeRelief: 0.1,
    },
  };
  modelCache.set(id, e);
  return e;
}
function finishSight(m, sight) {
  const s = makeSight(m, sight);
  return {
    geometry: toGeometry(s.part), pivot: new THREE.Vector3(s.part.ox, s.part.oy, s.part.oz), parent: s.part.parent, data: s.part.data, triangles: s.part.tris,
    anchor: new THREE.Vector3(s.eye[0] * MM, s.eye[1] * MM, -s.eye[2] * MM), lens: s.lenses ? lensGeometry(s.lenses) : null, relief: s.relief,
  };
}

/** Plain vertex-coloured material used when the caller passes none (tools and tests). */
let fallback = null;
function fallbackMaterial() {
  if (!fallback) fallback = new THREE.MeshLambertMaterial({ vertexColors: true });
  return fallback;
}

let lensMat = null;
/**
 * Transparent glass with a collimated reticle: the mark sits on the bore direction at infinity, so it stays on
 * the target when the eye is off-centre. Writes the second render target as zero, which leaves normals untouched.
 */
export function lensMaterial() {
  if (lensMat) return lensMat;
  lensMat = new THREE.ShaderMaterial({
    name: 'grafit-lens', glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    uniforms: { uReticle: { value: 1 }, uTint: { value: new THREE.Color().setRGB(0.55, 0.72, 0.80, THREE.LinearSRGBColorSpace) } },
    vertexShader: /* glsl */`
      in vec3 aLens;
      out vec3 vDir;
      out vec3 vLens;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDir = transpose(mat3(modelViewMatrix)) * mv.xyz;   // eye ray in weapon space
        vLens = aLens;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      precision highp float;
      layout(location = 0) out vec4 oColor;
      layout(location = 1) out vec4 oNormal;
      in vec3 vDir;
      in vec3 vLens;
      uniform float uReticle;
      uniform vec3 uTint;
      float line(float d, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, abs(d)); }
      void main() {
        float kind = floor(vLens.z + 0.01);
        bool disc = fract(vLens.z + 0.01) > 0.1;
        float edge = disc ? length(vLens.xy) : max(abs(vLens.x), abs(vLens.y));
        // Glass: a hint of tint, darker toward the rim, two pencil glints across the corner.
        float a = 0.07 + 0.22 * smoothstep(0.78, 1.0, edge);
        vec3 c = uTint * mix(1.0, 0.55, smoothstep(0.8, 1.0, edge));
        float g = vLens.x * 0.72 + vLens.y - 0.92;
        float gl = max(line(g, 0.030, 0.02), line(g + 0.16, 0.016, 0.015)) * step(edge, 0.94);
        c = mix(c, vec3(0.97, 0.98, 0.98), gl * 0.8);
        a = max(a, gl * 0.42);
        if (kind > 0.5 && vDir.z < 0.0) {
          vec2 p = vDir.xy / -vDir.z;                       // tangent of the angle off the bore
          float aa = max(length(fwidth(p)) * 0.6, 1e-5);
          float m = 0.0;
          vec3 ink = vec3(0.86, 0.16, 0.12);
          float d = length(p);
          if (kind < 1.5) {
            float r0 = max(0.0038, aa * 2.4);
            m = 1.0 - smoothstep(r0 - aa, r0 + aa, d);
            m = max(m, 0.25 * (1.0 - smoothstep(0.0, max(0.010, aa * 5.0), d)));
          } else if (kind < 2.5) {
            float w = max(0.0012, aa * 1.05);
            m = line(d - 0.0165, w, aa);
            m = max(m, 1.0 - smoothstep(w * 1.9 - aa, w * 1.9 + aa, d));
            vec2 q = abs(p);
            float tick = step(0.0165, max(q.x, q.y)) * step(max(q.x, q.y), 0.0225);
            m = max(m, line(min(q.x, q.y), w, aa) * tick);
          } else {
            ink = vec3(0.13, 0.14, 0.17);
            vec2 q = abs(p);
            float thin = max(0.00022, aa * 0.75), thick = max(0.0012, aa * 1.8);
            float hx = line(p.y, q.x > 0.022 ? thick : thin, aa);
            float hy = (p.y < 0.0 ? line(p.x, q.y > 0.022 ? thick : thin, aa) : line(p.x, thin, aa));
            m = max(hx, hy);
            float n = floor(p.y / 0.004 + 0.5);             // drop marks below the centre
            if (p.y < -0.002 && n > -5.5) m = max(m, line(p.y - n * 0.004, thin, aa) * step(q.x, 0.0016 - n * 0.0003));
            float gap = smoothstep(0.0007, 0.0011, d);
            m = max(m * gap, 1.0 - smoothstep(thin * 1.4 - aa, thin * 1.4 + aa, d));
          }
          m *= uReticle;
          c = mix(c, ink, m);
          a = max(a, m);
        }
        oColor = vec4(c, a);
        oNormal = vec4(0.0);
      }`,
  });
  return lensMat;
}

function makeMesh(name, geometry, material, position, data) {
  const o = new THREE.Mesh(geometry, material);
  o.name = name;
  o.position.copy(position);
  o.userData = { ...data, rest: position.clone() };
  if (data.axis) o.userData.axis = data.axis.clone();
  if (o.userData.travel === undefined) o.userData.travel = 0;
  if (data.hidden) o.visible = false;
  return o;
}

/**
 * Builds a rig. `material` is any THREE.Material, or { main, lens } to override the glass as well.
 * Geometry is shared between rigs; only the scene nodes are new.
 */
export function buildWeapon(id, attachments, material) {
  const at = normalise(id, attachments);
  const model = getWeaponModel(id), m = raw(id, false);
  const main = material && material.isMaterial ? material : (material && material.main) || fallbackMaterial();
  const glass = (material && !material.isMaterial && material.lens) || lensMaterial();
  const root = new THREE.Group();
  root.name = 'weapon:' + id;
  const parts = {}, anchors = {};
  for (const k in model.anchors) anchors[k] = model.anchors[k].clone();
  const dims = { ...model.dims };
  const mv = at.mag !== 'std' && model.parts.mag ? magParts(id, at.mag, false) : null;
  if (mv) anchors.magGrip.copy(mv.grip);
  for (const k in model.parts) {
    if (replaced(k, at)) continue;
    const p = model.parts[k];
    let g = p.geometry, data = p.data;
    if (mv && mv.geo[k]) { g = mv.geo[k]; data = mv[k].data; }
    if (k === 'belt') {                             // own draw range, shared buffers
      const o = new THREE.BufferGeometry();
      for (const a in g.attributes) o.setAttribute(a, g.attributes[a]);
      o.setIndex(g.index); o.boundingBox = g.boundingBox; o.boundingSphere = g.boundingSphere;
      g = o;
    }
    parts[k] = makeMesh(k, g, main, p.position, data);
  }
  for (const k in parts) (parts[model.parts[k].parent] || root).add(parts[k]);
  if (m.mount) {
    const s = variant(id, 'sight:' + at.sight, () => finishSight(m, at.sight));
    const host = parts[s.parent] || root;
    parts.sight = makeMesh('sight', s.geometry, main, new THREE.Vector3(), s.data);
    host.add(parts.sight);
    if (s.lens) {
      parts.lens = makeMesh('lens', s.lens, glass, s.pivot.clone().negate(), { type: 'fixed', kind: at.sight });
      parts.lens.renderOrder = 5;
      host.add(parts.lens);
    }
    anchors.sight.copy(s.anchor);
    dims.eyeRelief = s.relief;
    // Add-ons clamped to a moving barrel assembly must move with it.
    const on = parts.barrels || null;
    for (const e of addOns(m, at)) {
      const v = addOn(id, m, false, e), name = e[0];
      parts[name] = makeMesh(name, v.geometry, main, on ? on.position.clone().negate() : new THREE.Vector3(), { type: 'fixed' });
      (on || root).add(parts[name]);
      if (name === 'grip') { anchors.gripL.copy(v.anchor); dims.support = v.support; } else anchors[name === 'suppressor' ? 'muzzle' : name] = v.anchor.clone();
    }
  }
  return { id, root, parts, anchors, dims, attachments: at };
}

/** Poses one moving part: t = 0 rest .. 1 full travel; t2 = second movement (bolt lift, magazine rock), 0..1. */
export function movePart(part, t, t2 = 0) {
  const u = part.userData;
  if (u.type === 'slide') part.position.copy(u.rest).addScaledVector(u.axis, u.travel * t);
  else if (u.type === 'rotate') part.quaternion.setFromAxisAngle(u.axis, u.travel * t);
  if (u.lift) part.rotation.set(0, 0, u.lift * t2);
  else if (u.rock) part.rotation.set(u.rock * t2, 0, 0);
}

/** Shows only the first `n` rounds of the belt (counted from the feed tray). */
export function setBeltRounds(part, n) {
  const u = part.userData;
  if (!u.indicesPerRound) return;
  part.geometry.setDrawRange(0, Math.max(0, Math.min(u.rounds, Math.round(n))) * u.indicesPerRound);
}

export function preloadWeapons(ids = PART_IDS) {
  for (const id of ids) {
    getWeaponModel(id);
    const m = raw(id, false);
    if (m.mount) for (const s of WEAPONS[id].sights) variant(id, 'sight:' + s, () => finishSight(m, s));
  }
}

const farCache = new Map();
/** One merged low-poly geometry in weapon space for characters, drops and pickups. */
export function thirdPersonGeometry(id, attachments) {
  const at = normalise(id, attachments);
  const key = id + '|' + at.sight + '|' + at.muzzle + '|' + at.grip + '|' + at.mag + (at.laser ? '|l' : '') + (at.light ? '|t' : '');
  let g = farCache.get(key);
  if (g) return g;
  const m = raw(id, true);
  const mv = at.mag !== 'std' && m.byName.mag ? magParts(id, at.mag, true) : null;
  const list = m.parts.filter((p) => !p.data.hidden && p.name !== 'trigger' && !replaced(p.name, at)).map((p) => (mv && mv[p.name]) || p);
  if (m.mount) {
    if (m.mount.fixed) { const p = new Part(m, 'fixed', [0, 0, 0], 'root', { type: 'fixed' }); m.mount.fixed(p); list.push(p); }
    list.push(makeSight(m, at.sight).part);
    for (const e of addOns(m, at)) list.push(addOn(id, m, true, e).part);
  }
  const runs = {};
  const out = { p: [], n: [], c: [], a: [], i: [] };
  for (const p of list) {
    const base = out.p.length / 3;
    runs[p.name] = { start: base, count: p.p.length / 3 };
    for (let i = 0; i < p.p.length; i += 3) out.p.push(p.p[i] + p.ox, p.p[i + 1] + p.oy, p.p[i + 2] + p.oz);
    for (let i = 0; i < p.n.length; i++) out.n.push(p.n[i]);
    for (let i = 0; i < p.c.length; i++) out.c.push(p.c[i]);
    for (let i = 0; i < p.a.length; i++) out.a.push(p.a[i]);
    for (let i = 0; i < p.i.length; i++) out.i.push(p.i[i] + base);
  }
  g = toGeometry(out);
  g.name = 'far:' + key; g.userData.parts = runs;
  farCache.set(key, g);
  return g;
}
