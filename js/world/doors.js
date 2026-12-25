// Door leaves: real ones, that swing, stop bodies, sight, sound and bullets, and get stuck when somebody stands in the way.
//
// A door is one opening with one or two leaves. Its whole state is one angle in degrees: 0 shut, + and - open to either side
// (doors swing both ways, away from whoever pushes them). `goal` is where it is going; that number is all the network needs.
//
// Colliders: at rest (shut, or square to the wall) one box per leaf; anywhere in between a chain of small ones that follows the
// slant. Every box is registered in World once, for the whole sweep, and only moved afterwards: nothing is rebuilt or allocated.
//
// Drawn as one Mesh per storey for all leaves together ('object' material, userData.staticShadow, see setDoor() in the renderer):
// eighty leaves would be eighty draw calls in every pass. The few that move have their corners worked out anew each frame.

import * as THREE from 'three';
import { clamp } from '../core/math.js';

const THICK = 0.045, CHAIN = 6, GLASS_LO = 1.08, GLASS_HI = 0.28;      // pane: from GLASS_LO to GLASS_HI below the top
const FAST = 11, SOFT = 4.4;               // stiffness of the swing, 1/s: about 0.45 s, or a second and a half on tiptoe
export const REACH = 1.6;
const HINGE = 0.03;                        // from the jamb to the axis; the leaf reaches back over it, so that nothing shines through when it is shut
const RAD = Math.PI / 180;

const hash = (a, b) => { let h = Math.imul(a + 1, 374761393) + Math.imul(b + 7, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

export class Doors {
  /**
   * list: what MapBuilder noted: { x, y, z (start of the opening, middle of the wall, floor), ux, uz (along the wall), w, h,
   * style 'wood' | 'glass' | 'metal' | 'planks', c colour, hinge 0 | 1, pair, start: undefined (varies) | 'shut' | 'open' }.
   * Openings where no leaf could swing far enough to let a body through stay without one (`skipped`).
   */
  constructor(world, list, group, materials, paneMaterial) {
    this.world = world; this.list = []; this.skipped = []; this.meshes = []; this.lastHit = -1;
    /** (i, kind 'start' | 'end', quiet) */
    this.onMove = null;
    const fixed = world.count, geo = new Map(), floors = new Map();
    for (const q of list) {
      const d = this._fit(q, fixed);
      if (!d) { this.skipped.push(q); continue; }
      this.list.push(d);
    }
    const n = this.n = this.list.length;
    this.ang = new Float32Array(n); this.goal = new Float32Array(n); this.vel = new Float32Array(n); this.stuck = new Float32Array(n);
    this.quiet = new Uint8Array(n); this.moving = new Uint8Array(n);
    this.wood = world.matNames.indexOf('wood'); this.glass = world.matNames.indexOf('glass'); this.metal = world.matNames.indexOf('metal');
    this.list.forEach((d, i) => {
      const r = d.leaves.reduce((a, l) => [Math.min(a[0], l.x - l.w - 0.1), Math.min(a[1], l.z - l.w - 0.1), Math.max(a[2], l.x + l.w + 0.1), Math.max(a[3], l.z + l.w + 0.1)], [1e9, 1e9, -1e9, -1e9]);
      d.box = { min: [Math.min(d.x, d.x + d.ux * d.w) - 0.05, d.y, Math.min(d.z, d.z + d.uz * d.w) - 0.05], max: [Math.max(d.x, d.x + d.ux * d.w) + 0.05, d.y + d.h, Math.max(d.z, d.z + d.uz * d.w) + 0.05] };
      for (const l of d.leaves) {
        l.first = world.count; l.boxes = d.style === 'glass' ? CHAIN * 2 : CHAIN;
        for (let k = 0; k < l.boxes; k++) world.addBox(l.x, d.y, l.z, l.x + 0.01, d.y + 0.01, l.z + 0.01, d.style === 'metal' ? 'metal' : 'wood', { door: i, reach: r });
        if (!materials) continue;
        const key = `${d.style}|${d.c}|${l.w.toFixed(2)}|${d.h.toFixed(2)}`; let g = geo.get(key); if (!g) geo.set(key, (g = leafGeometry(d, l.w)));
        const put = (kind, src) => { const k = kind + Math.round(d.y); let f = floors.get(k); if (!f) floors.set(k, (f = { kind, src: [], leaves: [] })); f.src.push(src); f.leaves.push(l); };
        put('leaf', g); if (d.style === 'glass' && paneMaterial) put('pane', paneGeometry(d, l.w));
      }
    });
    for (const f of floors.values()) {
      const g = merge(f.src), m = new THREE.Mesh(g, f.kind === 'leaf' ? materials.sketchMaterial('object') : paneMaterial); m.name = 'doors';
      if (f.kind === 'leaf') m.userData.staticShadow = true; else { m.renderOrder = 1; m.userData.noShadow = true; }
      let at = 0; const c = new THREE.Vector3(), P = f.leaves.map((l) => new THREE.Vector3(l.x, this.world.box[l.first * 6 + 1] + 1, l.z));
      f.leaves.forEach((l, i) => { (l.parts || (l.parts = [])).push({ g, at, src: f.src[i] }); at += f.src[i].attributes.position.count; });
      for (const p of P) c.addScaledVector(p, 1 / P.length); g.boundingSphere = new THREE.Sphere(c, Math.max(...P.map((p) => p.distanceTo(c))) + 2.2);
      this.meshes.push(m); group.add(m);
    }
    this.reset(0);
  }

  /** Writes the corners of a leaf, hinge at (l.x, y, l.z), its length along (dx, dz), into the mesh of its storey. */
  _draw(l, y, dx, dz) {
    for (let e = 0; e < l.parts.length; e++) {
      const q = l.parts[e], P = q.g.attributes.position, N = q.g.attributes.normal, p = q.src.attributes.position.array, n = q.src.attributes.normal.array, o = q.at * 3;
      for (let k = 0; k < p.length; k += 3) {
        P.array[o + k] = l.x + dx * p[k] - dz * p[k + 2]; P.array[o + k + 1] = y + p[k + 1]; P.array[o + k + 2] = l.z + dz * p[k] + dx * p[k + 2];
        N.array[o + k] = dx * n[k] - dz * n[k + 2]; N.array[o + k + 1] = n[k + 1]; N.array[o + k + 2] = dz * n[k] + dx * n[k + 2];
      }
      if (P.updateRanges.length > 40) { P.clearUpdateRanges(); N.clearUpdateRanges(); P.addUpdateRange(0, P.array.length); N.addUpdateRange(0, N.array.length); } else { P.addUpdateRange(o, p.length); N.addUpdateRange(o, p.length); }
      P.needsUpdate = N.needsUpdate = true;
    }
  }

  /** Leaves of an opening and how far they can swing to either side; null when it is no use. */
  _fit(q, fixed) {
    const near = [], B = this.world.box, F = this.world.flags, w = q.w - 0.008 - HINGE, R = q.w + 0.2, h = q.h - 0.02;
    for (let i = 0; i < fixed; i++) {
      const o = i * 6; if (!(F[i] & 3) || B[o] > q.x + R + q.w || B[o + 3] < q.x - R - q.w || B[o + 2] > q.z + R + q.w || B[o + 5] < q.z - R - q.w || B[o + 1] > q.y + h - 0.05 || B[o + 4] < q.y + 0.06) continue;
      near.push(o);
    }
    const free = (l, a, s) => {
      const c = Math.cos(a), k = Math.sin(a) * s, dx = l.dx * c - q.uz * k, dz = l.dz * c + q.ux * k;
      for (let r = 0.14; r <= l.w + 0.001; r += 0.06) for (const t of [-0.024, 0.024]) {
        const e = Math.min(r, l.w), x = l.x + dx * e - dz * t, z = l.z + dz * e + dx * t;
        for (const o of near) if (x > B[o] && x < B[o + 3] && z > B[o + 2] && z < B[o + 5]) return false;
      }
      return true;
    };
    const build = (hinge) => {
      const leaf = (at, s, lw) => ({ x: q.x + q.ux * at, z: q.z + q.uz * at, dx: q.ux * s, dz: q.uz * s, w: lw });
      const L = q.pair ? [leaf(HINGE, 1, q.w / 2 - HINGE), leaf(q.w - HINGE, -1, q.w / 2 - HINGE)] : [hinge ? leaf(q.w - HINGE, -1, w) : leaf(HINGE, 1, w)];
      const lim = [0, 0];
      for (const s of [0, 1]) { let a = 0; while (a < 90 && L.every((l) => free(l, Math.min(90, a + 5) * RAD, s ? 1 : -1))) a += 5; lim[s] = a >= 88 ? 90 : Math.max(0, a - 3); }
      return { ...q, h, leaves: L, lim };
    };
    let best = null;
    for (const e of q.pair ? [0] : [q.hinge || 0, 1 - (q.hinge || 0)]) { const d = build(e); if (!best || Math.max(...d.lim) > Math.max(...best.lim) || (Math.max(...d.lim) >= 84 && Math.min(...d.lim) > Math.min(...best.lim) + 40)) best = d; if (Math.min(...best.lim) === 90) break; }
    return Math.max(...best.lim) >= 72 ? best : null;
  }

  // ------------------------------------------------------------------------------------------- state

  /** Angle a door has at the start of a round: some shut, some open, some ajar; the same for everybody who knows the seed. */
  startOf(i, seed) {
    const d = this.list[i], p = hash(i, seed), side = this._side(d, hash(i, seed + 91) < 0.5 ? 1 : -1, 60), m = d.lim[side > 0 ? 1 : 0];
    if (d.start === 'shut') return 0;
    if (d.start === 'open' || p > 0.7) return side * m;
    return p < 0.52 ? 0 : side * Math.min(m, 24 + Math.round(p * 60) % 24);
  }
  _side(d, want, need) { return d.lim[want > 0 ? 1 : 0] >= need ? want : d.lim[want > 0 ? 0 : 1] >= need ? -want : d.lim[1] >= d.lim[0] ? 1 : -1; }
  states() { const r = new Array(this.n); for (let i = 0; i < this.n; i++) r[i] = Math.round(this.goal[i]); return r; }
  startStates(seed) { const r = new Array(this.n); for (let i = 0; i < this.n; i++) r[i] = this.startOf(i, seed); return r; }
  /** Puts every door where the list says, at once. */
  apply(list) { for (let i = 0; i < this.n; i++) this.put(i, Array.isArray(list) && Number.isFinite(list[i]) ? list[i] : this.goal[i]); }
  reset(seed) { for (let i = 0; i < this.n; i++) this.put(i, this.startOf(i, seed), true); }
  all(open) { for (let i = 0; i < this.n; i++) { const d = this.list[i], s = this._side(d, 1, 84); this.put(i, open ? s * d.lim[s > 0 ? 1 : 0] : 0); } }
  put(i, deg, force = false) {
    const d = this.list[i]; deg = clamp(deg, -d.lim[0], d.lim[1]);
    if (!force && !this.moving[i] && this.ang[i] === deg) return;
    this.ang[i] = this.goal[i] = deg; this.vel[i] = this.stuck[i] = 0; this.moving[i] = 0; this.quiet[i] = 1;
    this._place(i);
    if (this.onMove) this.onMove(i, 'end', true);
  }
  /** Sends a door on its way. */
  go(i, deg, quiet = false) {
    const d = this.list[i]; deg = clamp(deg, -d.lim[0], d.lim[1]);
    if (Math.abs(deg - this.goal[i]) < 0.5 && !this.moving[i] && Math.abs(this.ang[i] - deg) < 0.5) return false;
    this.goal[i] = deg; this.quiet[i] = quiet ? 1 : 0; this.stuck[i] = 0;
    if (!this.moving[i]) { this.moving[i] = 1; if (this.onMove) this.onMove(i, 'start', quiet); }
    return true;
  }
  /** Where a press of the key by somebody at (x, z) sends it: shut doors open away from him, all others close. */
  answer(i, x, z) {
    return Math.abs(this.moving[i] ? this.goal[i] : this.ang[i]) > 14 ? 0 : this.away(i, x, z);
  }
  /** Fully open, to the side away from (x, z) if there is room there. */
  away(i, x, z) {
    const d = this.list[i], side = this._side(d, (x - d.x) * -d.uz + (z - d.z) * d.ux > 0 ? -1 : 1, 60);
    return side * d.lim[side > 0 ? 1 : 0];
  }
  isShut(i) { return this.ang[i] === 0; }
  /** How far it swings to the side of the sign of deg. */
  lim(i, deg) { return this.list[i].lim[deg > 0 ? 1 : 0]; }
  /** Doors that could swing over one of these places are shut when a round begins. */
  keepClear(spots) {
    for (const d of this.list) if (d.leaves.some((l) => spots.some((s) => Math.abs(s.y - d.y) < 1.5 && Math.hypot(s.x - l.x, s.z - l.z) < l.w + 0.35))) d.start = 'shut';
    this.reset(0);
  }

  /**
   * The door somebody is dealing with: within reach, on his storey, roughly in front of him (fx, fz = where he looks, flat)
   * and not behind a wall. -1 when there is none.
   */
  find(x, y, z, fx, fz, eyeY, reach = REACH) {
    let best = -1, bs = 0.62;
    for (let i = 0; i < this.n; i++) {
      const d = this.list[i];
      if (Math.abs(d.x - x) > 4 || Math.abs(d.z - z) > 4 || y < d.y - 0.7 || y > d.y + 1.2) continue;
      const mx = d.x + d.ux * d.w / 2, mz = d.z + d.uz * d.w / 2;
      const c = Math.cos(this.ang[i] * RAD), s = Math.sin(this.ang[i] * RAD);
      for (let e = 0; e <= d.leaves.length; e++) {
        // The leaf where it hangs now, or the middle of the opening it belongs to.
        let ax = d.x, az = d.z, bx = d.x + d.ux * d.w, bz = d.z + d.uz * d.w;
        if (e > 0) { const l = d.leaves[e - 1]; ax = l.x; az = l.z; bx = ax + (l.dx * c - d.uz * s) * l.w; bz = az + (l.dz * c + d.ux * s) * l.w; }
        const L = (bx - ax) * (bx - ax) + (bz - az) * (bz - az), t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / L, 0, 1), nx = ax + (bx - ax) * t - x, nz = az + (bz - az) * t - z, near = Math.hypot(nx, nz);
        if (near > reach) continue;
        const cx = (ax + bx) / 2 - x, cz = (az + bz) / 2 - z, l = Math.hypot(cx, cz) || 1;
        const look = Math.max((cx * fx + cz * fz) / l, near > 0.05 ? (nx * fx + nz * fz) / near : 0), v = look - near * 0.08 - (e ? 0 : 0.03);
        if (v <= bs) continue;
        const g = this.world.ghost; this.world.ghosts(true);
        const seen = this.world.losClear(x, eyeY, z, x + cx * 0.9, d.y + 1.2, z + cz * 0.9) || this.world.losClear(x, eyeY, z, mx + (x - mx) * 0.1, d.y + 1.2, mz + (z - mz) * 0.1);
        this.world.ghosts(g);
        if (seen) { bs = v; best = i; }
      }
    }
    return best;
  }

  /** Free end of a leaf, for somebody who wants to walk round it. */
  tip(i, box, out) {
    const d = this.list[i], c = Math.cos(this.ang[i] * RAD), s = Math.sin(this.ang[i] * RAD); let l = d.leaves[0];
    if (d.leaves.length > 1 && box >= d.leaves[1].first) l = d.leaves[1];
    out.dx = l.dx * c - d.uz * s; out.dz = l.dz * c + d.ux * s; out.x = l.x + out.dx * l.w; out.z = l.z + out.dz * l.w;
    return out;
  }

  // ------------------------------------------------------------------------------------------ motion

  /** actors: bodies that get in the way. auth: decides what becomes of a door that is blocked (otherwise it just waits). */
  update(dt, actors, auth, decide) {
    for (let i = 0; i < this.n; i++) {
      if (!this.moving[i]) continue;
      const w = this.quiet[i] ? SOFT : FAST, n = Math.max(1, Math.ceil(dt / 0.009)), h = dt / n;
      let hit = false;
      for (let k = 0; k < n; k++) {
        this.vel[i] += ((this.goal[i] - this.ang[i]) * w * w - 2 * w * this.vel[i]) * h;
        const a = this.ang[i] + this.vel[i] * h;
        if (actors && this._meets(i, a, actors)) { this.vel[i] = 0; hit = true; break; }
        this.ang[i] = a;
      }
      if (hit) {
        this.stuck[i] += dt;
        if (auth && decide && this.stuck[i] > (this.goal[i] === 0 ? 0.55 : 1.1)) {
          // Shutting on somebody: it swings open again. Opening against somebody: it stays where it stopped.
          const d = this.list[i], a = this.ang[i], s = a > 0 ? 1 : -1;
          this.stuck[i] = 0; decide(i, this.goal[i] === 0 && Math.abs(a) > 6 ? s * d.lim[s > 0 ? 1 : 0] : Math.abs(a) < 8 ? 0 : Math.round(a));
        }
      } else this.stuck[i] = 0;
      if (Math.abs(this.goal[i] - this.ang[i]) < 0.6 && Math.abs(this.vel[i]) < 8) {
        this.ang[i] = this.goal[i]; this.vel[i] = 0; this.moving[i] = 0; this._place(i);
        if (this.onMove) this.onMove(i, 'end', !!this.quiet[i]);
      } else this._place(i);
    }
  }

  /** Would the leaf run into somebody at this angle, closer than it is now? Whoever this machine moves is pushed along gently. */
  _meets(i, deg, actors) {
    const d = this.list[i], a0 = this.ang[i] * RAD, a1 = deg * RAD, dir = deg > this.ang[i] ? 1 : -1; let any = false;
    for (let k = 0; k < actors.length; k++) {
      const q = actors[k]; if (!q.alive || q.gone) continue;
      const b = q.body; if (b.y > d.y + d.h || b.y + b.height < d.y + 0.02) continue;
      for (let e = 0; e < d.leaves.length; e++) {
        const l = d.leaves[e]; if (Math.abs(b.x - l.x) > l.w + 0.4 || Math.abs(b.z - l.z) > l.w + 0.4) continue;
        const now = this._gap(d, l, a1, b), was = this._gap(d, l, a0, b);
        if (now >= b.radius + THICK / 2 || now >= was) continue;
        any = true;
        if (q.kind === 'remote') continue;
        // The way the leaf moves at that place. The walls still have the last word: it is only a speed.
        const s = (l.dx * d.ux + l.dz * d.uz > 0 ? 1 : -1) * dir, dx = l.dx * Math.cos(a1) - d.uz * Math.sin(a1), dz = l.dz * Math.cos(a1) + d.ux * Math.sin(a1);
        let px = -dz * s, pz = dx * s;
        // Pulled open against somebody in front of it: he steps back from the doorway instead of being swept behind the leaf.
        const n = (b.x - d.x) * -d.uz + (b.z - d.z) * d.ux > 0 ? 1 : -1;
        if (this.goal[i] * n > 0) { px = -d.uz * n; pz = d.ux * n; }
        const v = b.vx * px + b.vz * pz; if (v < 2.2) { b.vx += (2.2 - v) * px; b.vz += (2.2 - v) * pz; }
      }
    }
    return any;
  }
  _gap(d, l, a, b) {
    const c = Math.cos(a), s = Math.sin(a), dx = l.dx * c - d.uz * s, dz = l.dz * c + d.ux * s, t = clamp((b.x - l.x) * dx + (b.z - l.z) * dz, 0, l.w);
    return Math.hypot(l.x + dx * t - b.x, l.z + dz * t - b.z);
  }

  /** Colliders and picture at the present angle. */
  _place(i) {
    const d = this.list[i], W = this.world, a = this.ang[i] * RAD, c = Math.cos(a), s = Math.sin(a), back = Math.abs(this.ang[i]) < 0.01 ? 0.024 : 0, square = back > 0 || Math.abs(Math.abs(this.ang[i]) - 90) < 0.01;
    const solid = d.style === 'metal' ? this.metal : this.wood, pane = d.style === 'glass', y0 = d.y + 0.01, y1 = d.y + d.h, g0 = pane ? d.y + GLASS_LO : y1, g1 = y1 - GLASS_HI;
    for (let e = 0; e < d.leaves.length; e++) {
      const l = d.leaves[e], dx = l.dx * c - d.uz * s, dz = l.dz * c + d.ux * s, n = square ? 1 : CHAIN, g = (l.w + back) / n, half = g / 2 + 0.002;      // a hair longer, so that no ray slips between two leaves
      const ex = Math.abs(dx) * half + Math.abs(dz) * THICK / 2, ez = Math.abs(dz) * half + Math.abs(dx) * THICK / 2;
      for (let k = 0; k < CHAIN; k++) {
        const on = k < n, r = (k + 0.5) * g - back, x = l.x + dx * r, z = l.z + dz * r;
        if (on) W.setBox(l.first + k, x - ex, y0, z - ez, x + ex, g0, z + ez, 7, solid); else W.setBox(l.first + k, l.x, y0, l.z, l.x, y0, l.z, 0);
        if (!pane) continue;
        const f = l.first + CHAIN + k;
        if (on) W.setBox(f, x - ex, g0, z - ez, x + ex, g1, z + ez, 3, this.glass);
        else if (square && k === 1) { const m = (l.w - back) / 2, X = l.x + dx * m, Z = l.z + dz * m; W.setBox(f, X - ex, g1, Z - ez, X + ex, y1, Z + ez, 7, solid); } else W.setBox(f, l.x, y0, l.z, l.x, y0, l.z, 0);
      }
      if (l.parts) this._draw(l, y0, dx, dz);
    }
  }
}

// ------------------------------------------------------------------------------------------- picture

function leafGeometry(d, w) {
  const pos = [], nor = [], col = [], id = [], idx = [], h = d.h - 0.01, t = THICK / 2, c = d.c, k = (q, f) => q.map((v) => clamp(v * f, 0, 1));
  const box = (x0, y0, z0, x1, y1, z1, q, i) => {
    const F = [[1, 0, 0, x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1], [-1, 0, 0, x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0], [0, 1, 0, x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0], [0, -1, 0, x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1], [0, 0, 1, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1], [0, 0, -1, x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0]];
    for (const f of F) { const o = pos.length / 3; for (let e = 0; e < 4; e++) { pos.push(f[3 + e * 3], f[4 + e * 3], f[5 + e * 3]); nor.push(f[0], f[1], f[2]); col.push(q[0], q[1], q[2]); id.push(i); } idx.push(o, o + 1, o + 2, o, o + 2, o + 3); }
  };
  /** The same patch on both faces. */
  const both = (x0, y0, x1, y1, q, i, l = 1) => { for (const s of [1, -1]) { const z = s * (t + 0.0022 * l), o = pos.length / 3, a = s > 0 ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] : [[x1, y0], [x0, y0], [x0, y1], [x1, y1]]; for (const p of a) { pos.push(p[0], p[1], z); nor.push(0, 0, s); col.push(q[0], q[1], q[2]); id.push(i); } idx.push(o, o + 1, o + 2, o, o + 2, o + 3); } };
  const IRON = [0.36, 0.37, 0.38], WORN = k(c, 0.84), EDGE = k(c, 0.66);
  const e0 = -0.024;                                    // towards the hinge
  if (d.style === 'glass') {
    const g0 = GLASS_LO - 0.01, g1 = h - GLASS_HI, f = 0.1;
    box(e0, 0, -t, w, g0, t, c, 30); box(e0, g1, -t, w, h, t, c, 30); box(e0, g0, -t, f, g1, t, c, 30); box(w - f, g0, -t, w, g1, t, c, 30);
    box(w / 2 - 0.012, g0, -0.012, w / 2 + 0.012, g1, 0.012, c, 64); both(0.12, 0.3, w - 0.12, g0 - 0.12, WORN, 90);
  } else if (d.style === 'planks') {
    const n = Math.max(4, Math.round(w / 0.17)); for (let i = 0; i < n; i++) box(i ? (w * i) / n + 0.003 : e0, i % 3 === 1 ? 0.03 : 0, -t * 0.6, (w * (i + 1)) / n - 0.003, h - (i % 2) * 0.012, t * 0.6, k(c, 0.9 + ((i * 7) % 5) * 0.045), 20 + ((i * 37) % 200));
    for (const y of [0.3, h - 0.42]) box(0.03, y, -t, w - 0.03, y + 0.12, t, k(c, 0.8), 120);
  } else {
    box(e0, 0, -t, w, h, t, c, 30);
    if (d.style === 'metal') { both(0.07, 0.07, w - 0.07, h - 0.07, k(c, 1.08), 60); for (const y of [0.62, 1.5]) both(0.07, y, w - 0.07, y + 0.035, EDGE, 95, 2); } else { both(0.15, 0.24, w - 0.15, h * 0.42, WORN, 60); both(0.15, h * 0.52, w - 0.15, h - 0.2, WORN, 90); both(0.18, 0.28, w - 0.18, h * 0.42 - 0.04, k(c, 0.95), 130, 2); both(0.18, h * 0.52 + 0.04, w - 0.18, h - 0.24, k(c, 0.95), 160, 2); }
  }
  if (d.style !== 'planks') both(0.02, 0.02, w - 0.02, 0.17, k(c, 0.7), 200, 1.4);                             // kicked and mopped
  // Handle at the free edge: plate, neck and lever on both sides; hinges at the other one.
  const x = w - 0.075, y = 1.02; both(x - 0.022, y - 0.1, x + 0.022, y + 0.09, IRON, 210, 3); both(x - 0.006, y - 0.075, x + 0.006, y - 0.05, [0.12, 0.12, 0.13], 40, 4);
  for (const s of [1, -1]) { const q = (a, b) => (s > 0 ? [a, b] : [-b, -a]), [n0, n1] = q(t, t + 0.05), [l0, l1] = q(t + 0.036, t + 0.054); box(x - 0.009, y + 0.012, n0, x + 0.009, y + 0.03, n1, IRON, 215); box(x - 0.125, y + 0.01, l0, x + 0.011, y + 0.032, l1, IRON, 215); }
  for (const v of [0.26, h - 0.3]) box(-0.006, v, -t - 0.008, 0.016, v + 0.1, t + 0.008, IRON, 220);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aId', new THREE.Float32BufferAttribute(id, 1)); g.setIndex(idx);
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}

/** Several geometries in one, with room to move. */
function merge(list) {
  const g = new THREE.BufferGeometry(), idx = []; let n = 0;
  for (const s of list) { for (const i of s.index.array) idx.push(i + n); n += s.attributes.position.count; }
  for (const k in list[0].attributes) {
    const size = list[0].attributes[k].itemSize, a = new Float32Array(n * size); let o = 0; for (const s of list) { a.set(s.attributes[k].array, o); o += s.attributes[k].array.length; }
    const at = new THREE.BufferAttribute(a, size); if (k === 'position' || k === 'normal') at.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, at);
  }
  g.setIndex(idx);
  return g;
}

function paneGeometry(d, w) {
  const g0 = GLASS_LO - 0.01, g1 = d.h - 0.01 - GLASS_HI, f = 0.1, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([f, g0, 0, w - f, g0, 0, w - f, g1, 0, f, g1, 0], 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute([0.6, 0.68, 0.7, 0.6, 0.68, 0.7, 0.6, 0.68, 0.7, 0.6, 0.68, 0.7], 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(8), 2)); g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeBoundingSphere();
  return g;
}
