// Static collision world: axis-aligned solids in a uniform XZ grid.
//
// - raycast / losClear walk the grid with a DDA; a per-query stamp keeps every box from being tested twice.
// - moveBody sweeps an upright cylinder in short substeps: circle against rectangles in XZ, an interval in Y.
// - Everything lives in typed arrays and nothing is allocated after build().
//
// Things that move (door leaves) are boxes too: addBox(..., { door: id, reach: [x0, z0, x1, z1] }) registers one for the whole
// area it can ever cover, setBox() moves it or switches it off at any time without rebuilding or allocating. Their flags live
// three bits higher than those of the walls, so that ghosts(true) can look at the house as if every door were gone (paths, light).
//
// Conventions: Y up, metres. body.y is the height of the feet.

import { lampLevel } from './lamps.js';

const WALK = 1;
const BULLETS = 2;
const SIGHT = 4;
const DOOR = 3;            // shift from the bits above to those of moving boxes

const MATS = ['concrete', 'brick', 'plaster', 'wood', 'metal', 'glass', 'dirt', 'carpet', 'tile'];

const CELL = 1.5;          // grid cell in metres
const MAX_CELLS = 256;     // per axis; larger worlds simply get larger cells
const PAR = 1e-12;         // direction components below this count as parallel
const EDGE = 1e-3;         // contacts thinner than this are "touching", not overlapping
const SKIN = 1e-5;         // gap left between a body and the wall it was pushed out of
const FLOOR_TOL = 0.02;    // feet this deep in a floor still belong on top of it
const AIR_STEP = 0.1;      // ledge forgiveness while falling
const MAX_SUBSTEPS = 48;

const maskOf = (filter) =>
  (filter === undefined || filter === 'bullets' ? BULLETS : filter === 'walk' ? WALK : filter === 'sight' ? SIGHT : 7);

export class World {
  constructor() {
    this.matNames = MATS.slice();
    this._alloc(256);
    this._res = new Float64Array(4);    // trace result: t, exit t, axis
    this._pos = new Float64Array(4);    // moveBody scratch: x, z, vx, vz
    this.clear();
  }

  _alloc(cap) {
    const box = new Float64Array(cap * 6);
    const flags = new Uint8Array(cap);
    const mat = new Uint8Array(cap);
    if (this.count) { box.set(this.box); flags.set(this.flags); mat.set(this.mat); }
    this.cap = cap;
    this.box = box;        // x0 y0 z0 x1 y1 z1
    this.flags = flags;
    this.mat = mat;
  }

  clear() {
    this.count = 0;
    this.reach = new Map(); this.doorOf = new Map();     // box -> area it may cover, box -> number of its door
    this.ladders = [];                                   // see MapBuilder.ladder()
    this.ghosts(false);
    this.dirty = true;
    this.stamp = new Int32Array(0);
    this.cand = new Int32Array(0);
    this.candN = 0;
    this._q = 0;
    this.nx = this.nz = 0;
    this.cell = CELL;
    this.inv = 1 / CELL;
    this.gx0 = this.gz0 = this.gx1 = this.gz1 = 0;
    this.minY = this.maxY = 0;
    this.start = new Int32Array(1);
    this.items = new Int32Array(0);
  }

  /** Adds a solid box and returns its index. Corners may come in any order. */
  addBox(x0, y0, z0, x1, y1, z1, mat = 'concrete', opts = undefined) {
    const v = x0 + y0 + z0 + x1 + y1 + z1;
    if (!Number.isFinite(v)) throw new Error('World.addBox: coordinates must be finite numbers');
    const i = this.count;
    if (i === this.cap) this._alloc(this.cap * 2);
    const k = i * 6;
    const b = this.box;
    b[k] = Math.min(x0, x1); b[k + 1] = Math.min(y0, y1); b[k + 2] = Math.min(z0, z1);
    b[k + 3] = Math.max(x0, x1); b[k + 4] = Math.max(y0, y1); b[k + 5] = Math.max(z0, z1);
    let f = WALK | BULLETS | SIGHT;
    if (opts) {
      if (opts.walk === false) f &= ~WALK;
      if (opts.bullets === false) f &= ~BULLETS;
      if (opts.sight === false) f &= ~SIGHT;
      if (opts.door !== undefined) { f <<= DOOR; this.doorOf.set(i, opts.door); this.reach.set(i, opts.reach); }
    }
    this.flags[i] = f;
    let m = this.matNames.indexOf(mat);
    if (m < 0) { m = this.matNames.length; this.matNames.push(mat); }
    this.mat[i] = m;
    this.count = i + 1;
    this.dirty = true;
    return i;
  }

  /** true: walking, rays and sight pass through everything that moves; false: the world as it is. */
  ghosts(on) { this.ghost = on; this.wm = on ? WALK : WALK | WALK << DOOR; this.sm = on ? SIGHT : SIGHT | SIGHT << DOOR; }

  /** Moves a door box inside its reach. bits: 1 bodies, 2 bullets, 4 sight; 0 = off. mat: index in matNames, or -1 to keep. */
  setBox(i, x0, y0, z0, x1, y1, z1, bits, mat = -1) {
    const k = i * 6, b = this.box;
    b[k] = x0; b[k + 1] = y0; b[k + 2] = z0; b[k + 3] = x1; b[k + 4] = y1; b[k + 5] = z1;
    this.flags[i] = bits << DOOR;
    if (mat >= 0) this.mat[i] = mat;
  }

  /** Builds the acceleration grid. Queries build it on demand when boxes were added since. */
  build() {
    const n = this.count;
    const b = this.box;
    this.dirty = false;
    this.stamp = new Int32Array(n);
    this.cand = new Int32Array(n);
    this.candN = 0;
    this._q = 0;
    if (!n) { this.nx = this.nz = 0; this.start = new Int32Array(1); this.items = new Int32Array(0); return this; }

    // Footprint every box is registered with.
    const e = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) { const r = this.reach.get(i), k = i * 6; if (r) e.set(r, i * 4); else { e[i * 4] = b[k]; e[i * 4 + 1] = b[k + 2]; e[i * 4 + 2] = b[k + 3]; e[i * 4 + 3] = b[k + 5]; } }
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0, k = 0; i < n; i++, k += 6) {
      if (e[i * 4] < x0) x0 = e[i * 4];
      if (b[k + 1] < y0) y0 = b[k + 1];
      if (e[i * 4 + 1] < z0) z0 = e[i * 4 + 1];
      if (e[i * 4 + 2] > x1) x1 = e[i * 4 + 2];
      if (b[k + 4] > y1) y1 = b[k + 4];
      if (e[i * 4 + 3] > z1) z1 = e[i * 4 + 3];
    }
    const cell = Math.max(CELL, (x1 - x0 + 0.1) / MAX_CELLS, (z1 - z0 + 0.1) / MAX_CELLS);
    const inv = 1 / cell;
    const gx0 = x0 - 0.03, gz0 = z0 - 0.03;
    const nx = Math.max(1, Math.ceil((x1 + 0.03 - gx0) * inv));
    const nz = Math.max(1, Math.ceil((z1 + 0.03 - gz0) * inv));
    this.cell = cell; this.inv = inv;
    this.gx0 = gx0; this.gz0 = gz0;
    this.gx1 = gx0 + nx * cell; this.gz1 = gz0 + nz * cell;
    this.nx = nx; this.nz = nz;
    this.minY = y0; this.maxY = y1;

    // Two passes (count, then fill) into one flat list. Boxes are registered a hair wider than they are,
    // so a ray or body exactly on a cell border still meets them.
    const start = new Int32Array(nx * nz + 1);
    const pad = 1e-4;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0, k = 0; i < n; i++, k += 4) {
        const cx0 = Math.max(0, Math.floor((e[k] - pad - gx0) * inv));
        const cx1 = Math.min(nx - 1, Math.floor((e[k + 2] + pad - gx0) * inv));
        const cz0 = Math.max(0, Math.floor((e[k + 1] - pad - gz0) * inv));
        const cz1 = Math.min(nz - 1, Math.floor((e[k + 3] + pad - gz0) * inv));
        for (let cz = cz0; cz <= cz1; cz++) {
          for (let c = cz * nx + cx0, end = cz * nx + cx1; c <= end; c++) {
            if (pass === 0) start[c + 1]++;
            else this.items[start[c]++] = i;
          }
        }
      }
      if (pass === 0) {
        for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
        this.items = new Int32Array(start[nx * nz]);
      } else {
        for (let c = nx * nz; c > 0; c--) start[c] = start[c - 1];
        start[0] = 0;
      }
    }
    this.start = start;
    return this;
  }

  _stamp() {
    if (this._q >= 0x7ffffffe) { this.stamp.fill(0); this._q = 0; }
    return ++this._q;
  }

  // ------------------------------------------------------------------------------------------- rays

  /**
   * Nearest box along a unit ray, or -1. With `any` it returns the first blocker found instead.
   * Boxes that contain the origin are ignored: a bullet restarted inside a wall leaves it cleanly.
   */
  _trace(ox, oy, oz, dx, dy, dz, maxDist, mask, any) {
    if (this.nx === 0) return -1;
    const px = dx < PAR && dx > -PAR, py = dy < PAR && dy > -PAR, pz = dz < PAR && dz > -PAR;
    const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
    const gx0 = this.gx0, gz0 = this.gz0, cell = this.cell, nx = this.nx, nz = this.nz;

    // Clip to the grid rectangle, so rays from outside the map work too.
    let t0 = 0, t1 = maxDist;
    if (px) { if (ox < gx0 || ox > this.gx1) return -1; } else {
      let a = (gx0 - ox) * ix, c = (this.gx1 - ox) * ix;
      if (a > c) { const s = a; a = c; c = s; }
      if (a > t0) t0 = a;
      if (c < t1) t1 = c;
    }
    if (pz) { if (oz < gz0 || oz > this.gz1) return -1; } else {
      let a = (gz0 - oz) * iz, c = (this.gz1 - oz) * iz;
      if (a > c) { const s = a; a = c; c = s; }
      if (a > t0) t0 = a;
      if (c < t1) t1 = c;
    }
    if (t0 > t1) return -1;

    let cx = Math.floor((ox + dx * t0 - gx0) * this.inv);
    let cz = Math.floor((oz + dz * t0 - gz0) * this.inv);
    if (cx < 0) cx = 0; else if (cx >= nx) cx = nx - 1;
    if (cz < 0) cz = 0; else if (cz >= nz) cz = nz - 1;
    const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const ddx = px ? Infinity : cell * Math.abs(ix);
    const ddz = pz ? Infinity : cell * Math.abs(iz);
    let tx = px ? Infinity : (gx0 + (cx + (dx > 0 ? 1 : 0)) * cell - ox) * ix;
    let tz = pz ? Infinity : (gz0 + (cz + (dz > 0 ? 1 : 0)) * cell - oz) * iz;

    const b = this.box, flags = this.flags, start = this.start, items = this.items, stamp = this.stamp;
    const q = this._stamp();
    let best = maxDist, hit = -1, exit = 0, axis = 0;

    for (;;) {
      const c = cz * nx + cx;
      for (let n = start[c], e = start[c + 1]; n < e; n++) {
        const i = items[n];
        if (stamp[i] === q) continue;
        stamp[i] = q;
        if ((flags[i] & mask) === 0) continue;
        const k = i * 6;
        let tn = -Infinity, tf = Infinity, ax = 0;
        if (py) { if (oy <= b[k + 1] || oy >= b[k + 4]) continue; } else {
          tn = (b[k + 1] - oy) * iy; tf = (b[k + 4] - oy) * iy; ax = 1;
          if (tn > tf) { const s = tn; tn = tf; tf = s; }
        }
        if (px) { if (ox <= b[k] || ox >= b[k + 3]) continue; } else {
          let a = (b[k] - ox) * ix, d = (b[k + 3] - ox) * ix;
          if (a > d) { const s = a; a = d; d = s; }
          if (a > tn) { tn = a; ax = 0; }
          if (d < tf) tf = d;
        }
        if (pz) { if (oz <= b[k + 2] || oz >= b[k + 5]) continue; } else {
          let a = (b[k + 2] - oz) * iz, d = (b[k + 5] - oz) * iz;
          if (a > d) { const s = a; a = d; d = s; }
          if (a > tn) { tn = a; ax = 2; }
          if (d < tf) tf = d;
        }
        if (tn >= tf || tn < -1e-9 || tn >= best) continue;
        if (any) return i;
        best = tn; hit = i; exit = tf; axis = ax;
      }
      const te = tx < tz ? tx : tz;
      if (best <= te || te > t1) break;
      if (tx < tz) {
        cx += sx; tx += ddx;
        if (cx < 0 || cx >= nx) break;
      } else {
        cz += sz; tz += ddz;
        if (cz < 0 || cz >= nz) break;
      }
    }
    if (hit >= 0) {
      const r = this._res;
      r[0] = best < 0 ? 0 : best; r[1] = exit; r[2] = axis;
    }
    return hit;
  }

  /**
   * Nearest hit along a UNIT direction. Fills out {t,x,y,z,nx,ny,nz,box,mat,thickness} and returns true.
   * `thickness` is how far the ray travels inside the box it hit. On a miss out.t = maxDist and out.box = -1.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist, out, filter) {
    if (this.dirty) this.build();
    const m = maskOf(filter), i = this._trace(ox, oy, oz, dx, dy, dz, maxDist, this.ghost ? m : m | m << DOOR, false);
    if (i < 0) {
      out.t = maxDist; out.box = -1; out.thickness = 0;
      out.x = ox + dx * maxDist; out.y = oy + dy * maxDist; out.z = oz + dz * maxDist;
      return false;
    }
    const r = this._res;
    const t = r[0], ax = r[2];
    out.t = t;
    out.x = ox + dx * t; out.y = oy + dy * t; out.z = oz + dz * t;
    out.nx = ax === 0 ? (dx > 0 ? -1 : 1) : 0;
    out.ny = ax === 1 ? (dy > 0 ? -1 : 1) : 0;
    out.nz = ax === 2 ? (dz > 0 ? -1 : 1) : 0;
    out.box = i;
    out.mat = this.matNames[this.mat[i]];
    out.thickness = r[1] - t;
    return true;
  }

  /** True when no sight-blocking box stands between the two points. */
  losClear(ax, ay, az, bx, by, bz) {
    if (this.dirty) this.build();
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-6) return true;
    const k = 1 / d;
    return this._trace(ax, ay, az, dx * k, dy * k, dz * k, d - 1e-4, this.sm, true) < 0;
  }

  // ---------------------------------------------------------------------------------- volume queries

  /** Is an upright cylinder with its feet at y free of walkable solids? Touching does not count. */
  canStand(x, y, z, radius, height) {
    if (this.dirty) this.build();
    if (this.nx === 0) return true;
    const b = this.box, flags = this.flags, start = this.start, items = this.items, nx = this.nx, inv = this.inv;
    const r = radius - EDGE, r2 = r * r, lo = y + EDGE, hi = y + height - EDGE;
    let cx0 = Math.floor((x - radius - this.gx0) * inv), cx1 = Math.floor((x + radius - this.gx0) * inv);
    let cz0 = Math.floor((z - radius - this.gz0) * inv), cz1 = Math.floor((z + radius - this.gz0) * inv);
    if (cx0 < 0) cx0 = 0; if (cz0 < 0) cz0 = 0;
    if (cx1 >= nx) cx1 = nx - 1; if (cz1 >= this.nz) cz1 = this.nz - 1;
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cz * nx + cx;
        for (let n = start[c], e = start[c + 1]; n < e; n++) {
          const i = items[n], k = i * 6;
          if ((flags[i] & this.wm) === 0 || b[k + 4] <= lo || b[k + 1] >= hi) continue;
          const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
          const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
          if (dx * dx + dz * dz < r2) return false;
        }
      }
    }
    return true;
  }

  /** Highest walkable top under a disc, within [y - down, y + up], or -Infinity. */
  supportAt(x, y, z, radius, up, down) {
    if (this.dirty) this.build();
    let top = -Infinity;
    if (this.nx === 0) return top;
    const b = this.box, flags = this.flags, start = this.start, items = this.items, nx = this.nx, inv = this.inv;
    const r = radius > EDGE ? radius - EDGE : 0, r2 = r * r + 1e-12, hi = y + up + 1e-6, lo = y - down - 1e-6;
    let cx0 = Math.floor((x - radius - this.gx0) * inv), cx1 = Math.floor((x + radius - this.gx0) * inv);
    let cz0 = Math.floor((z - radius - this.gz0) * inv), cz1 = Math.floor((z + radius - this.gz0) * inv);
    if (cx0 < 0) cx0 = 0; if (cz0 < 0) cz0 = 0;
    if (cx1 >= nx) cx1 = nx - 1; if (cz1 >= this.nz) cz1 = this.nz - 1;
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cz * nx + cx;
        for (let n = start[c], e = start[c + 1]; n < e; n++) {
          const i = items[n], k = i * 6, t = b[k + 4];
          if (t > hi || t < lo || t <= top || (flags[i] & this.wm) === 0) continue;
          const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
          const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
          if (dx * dx + dz * dz < r2) top = t;
        }
      }
    }
    return top;
  }

  /**
   * Height at which a body coming from feet height `y` would stand at (x, z), or -Infinity when it can
   * not: too high a step, too deep a drop, no head room or a wall in the way.
   */
  standAt(x, y, z, radius, height, up = 0.42, down = 0.45) {
    const top = this.supportAt(x, y, z, radius, up, down);
    return top > -Infinity && this.canStand(x, top, z, radius, height) ? top : -Infinity;
  }

  /** Top of the first walkable surface at or below the point, or -Infinity. */
  floorBelow(x, y, z, maxDrop) {
    return this.supportAt(x, y, z, 0, 0.05, maxDrop);
  }

  /** Writes the distinct walkable tops above/below a point into `out` (typed array); returns the count. */
  columnTops(x, z, out) {
    if (this.dirty) this.build();
    const cx = Math.floor((x - this.gx0) * this.inv), cz = Math.floor((z - this.gz0) * this.inv);
    if (cx < 0 || cz < 0 || cx >= this.nx || cz >= this.nz) return 0;
    const b = this.box, c = cz * this.nx + cx;
    let n = 0;
    for (let s = this.start[c], e = this.start[c + 1]; s < e && n < out.length; s++) {
      const i = this.items[s], k = i * 6;
      if ((this.flags[i] & this.wm) === 0) continue;
      if (x < b[k] || x > b[k + 3] || z < b[k + 2] || z > b[k + 5]) continue;
      const t = b[k + 4];
      let dup = false;
      for (let j = 0; j < n; j++) if (Math.abs(out[j] - t) < 1e-6) { dup = true; break; }
      if (!dup) out[n++] = t;
    }
    return n;
  }

  /**
   * Keeps a point (the lens) at least r away from everything that can be seen and hit, corners and edges included.
   * Moves p {x, y, z} the shortest way out, deepest contact first; between two things closer than 2r it ends up in the
   * middle. Returns how far it was moved.
   */
  clearPoint(p, r, rounds = 6) {
    if (this.dirty) this.build();
    if (this.nx === 0) return 0;
    const b = this.box, flags = this.flags, start = this.start, items = this.items, nx = this.nx, inv = this.inv, x0 = p.x, y0 = p.y, z0 = p.z;
    for (let t = 0; t < rounds; t++) {
      let deep = 1e-4, mx = 0, my = 0, mz = 0;
      const ax = Math.max(0, Math.floor((p.x - r - this.gx0) * inv)), bx = Math.min(nx - 1, Math.floor((p.x + r - this.gx0) * inv));
      const az = Math.max(0, Math.floor((p.z - r - this.gz0) * inv)), bz = Math.min(this.nz - 1, Math.floor((p.z + r - this.gz0) * inv));
      for (let cz = az; cz <= bz; cz++) for (let cx = ax; cx <= bx; cx++) {
        const c = cz * nx + cx;
        for (let n = start[c], e = start[c + 1]; n < e; n++) {
          const i = items[n], k = i * 6;
          if ((flags[i] & (BULLETS | BULLETS << DOOR)) === 0) continue;
          const dx = p.x - Math.max(b[k], Math.min(b[k + 3], p.x)), dy = p.y - Math.max(b[k + 1], Math.min(b[k + 4], p.y)), dz = p.z - Math.max(b[k + 2], Math.min(b[k + 5], p.z));
          const q = dx * dx + dy * dy + dz * dz;
          if (q >= r * r) continue;
          if (q > 1e-10) { const d = Math.sqrt(q), w = r - d; if (w > deep) { deep = w; mx = (dx / d) * w; my = (dy / d) * w; mz = (dz / d) * w; } continue; }
          // Inside: out through the nearest side.
          let s = Infinity, k3 = 0; for (let a = 0; a < 6; a++) { const v = a % 3 === 0 ? p.x : a % 3 === 1 ? p.y : p.z, h = a < 3 ? v - b[k + a] : b[k + a] - v; if (h < s) { s = h; k3 = a; } }
          const w = (s + r) * (k3 < 3 ? -1 : 1); if (Math.abs(w) > deep) { deep = Math.abs(w); mx = k3 % 3 === 0 ? w : 0; my = k3 % 3 === 1 ? w : 0; mz = k3 % 3 === 2 ? w : 0; }
        }
      }
      if (deep <= 1e-4) break;
      const f = t < 2 ? 1 : 0.5;                          // squeezed between two things: settle in the middle
      p.x += mx * f; p.y += my * f; p.z += mz * f;
    }
    return Math.hypot(p.x - x0, p.y - y0, p.z - z0);
  }

  // ----------------------------------------------------------------------------------------- bodies

  _gather(x0, z0, x1, z1, y0, y1) {
    this.candN = 0;
    if (this.nx === 0) return;
    const b = this.box, flags = this.flags, start = this.start, items = this.items, stamp = this.stamp;
    const nx = this.nx, inv = this.inv, cand = this.cand;
    let cx0 = Math.floor((x0 - this.gx0) * inv), cx1 = Math.floor((x1 - this.gx0) * inv);
    let cz0 = Math.floor((z0 - this.gz0) * inv), cz1 = Math.floor((z1 - this.gz0) * inv);
    if (cx0 < 0) cx0 = 0; if (cz0 < 0) cz0 = 0;
    if (cx1 >= nx) cx1 = nx - 1; if (cz1 >= this.nz) cz1 = this.nz - 1;
    const q = this._stamp();
    let n = 0;
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cz * nx + cx;
        for (let s = start[c], e = start[c + 1]; s < e; s++) {
          const i = items[s];
          if (stamp[i] === q) continue;
          stamp[i] = q;
          if ((flags[i] & this.wm) === 0) continue;
          const k = i * 6;
          if (b[k] > x1 || b[k + 3] < x0 || b[k + 2] > z1 || b[k + 5] < z0 || b[k + 1] > y1 || b[k + 4] < y0) continue;
          cand[n++] = i;
        }
      }
    }
    this.candN = n;
  }

  /**
   * Pushes the disc in _pos (x, z) out of every candidate whose height interval meets (lo, hi) and removes
   * the velocity that points into the contacts. The deepest contact goes first: seams between boxes of one
   * wall never catch the body and a 90 degree corner settles exactly in two rounds.
   * Boxes that contain the centre and end below `rise` are floors to climb onto, not walls.
   * Returns 0 = free, 1 = contact resolved, 2 = contact at speed, -1 = does not fit here.
   */
  _push(lo, hi, rise, radius) {
    const b = this.box, cand = this.cand, n = this.candN, p = this._pos;
    const roof = lo + (hi - lo) * 0.5;
    let state = 0;
    for (let it = 0; it < 10; it++) {
      const x = p[0], z = p[1];
      let deep = 1e-7, nx = 0, nz = 0;
      for (let j = 0; j < n; j++) {
        const k = cand[j] * 6;
        if (b[k + 4] <= lo || b[k + 1] >= hi) continue;
        const x0 = b[k], x1 = b[k + 3], z0 = b[k + 2], z1 = b[k + 5];
        const dx = x < x0 ? x - x0 : x > x1 ? x - x1 : 0;
        const dz = z < z0 ? z - z0 : z > z1 ? z - z1 : 0;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-14) {
          const d = Math.sqrt(d2);
          if (radius - d > deep) { deep = radius - d; nx = dx / d; nz = dz / d; }
        } else {
          // Centre inside the box: only possible after a teleport. Leave by the nearest side.
          if (b[k + 4] <= rise || b[k + 1] > roof) continue;
          const l = x - x0, r = x1 - x, f = z - z0, g = z1 - z;
          const m = Math.min(l, r, f, g);
          if (m + radius > deep) {
            deep = m + radius;
            nx = m === l ? -1 : m === r ? 1 : 0;
            nz = nx !== 0 ? 0 : m === f ? -1 : 1;
          }
        }
      }
      if (nx === 0 && nz === 0) return state;
      p[0] = x + nx * (deep + SKIN);
      p[1] = z + nz * (deep + SKIN);
      const vn = p[2] * nx + p[3] * nz;
      if (vn < 0) { p[2] -= vn * nx; p[3] -= vn * nz; }
      if (vn < -0.05) state = 2; else if (state === 0) state = 1;
      if (it === 9 && deep > EDGE) return -1;
    }
    return state;
  }

  /** Deepest horizontal overlap of a disc with the candidates between two heights. */
  _depth(x, z, lo, hi, radius) {
    const b = this.box, cand = this.cand;
    let deep = 0;
    for (let j = 0, n = this.candN; j < n; j++) {
      const k = cand[j] * 6;
      if (b[k + 4] <= lo || b[k + 1] >= hi) continue;
      const l = x - b[k], r = b[k + 3] - x, f = z - b[k + 2], g = b[k + 5] - z;
      const dx = l < 0 ? l : r < 0 ? r : 0, dz = f < 0 ? f : g < 0 ? g : 0;
      const d = dx === 0 && dz === 0 ? radius + Math.min(l, r, f, g) : radius - Math.sqrt(dx * dx + dz * dz);
      if (d > deep) deep = d;
    }
    return deep;
  }

  /** Is the candidate set free for a disc at (x, z) between the heights lo and hi? */
  _free(x, z, lo, hi, radius) {
    const b = this.box, cand = this.cand, r = radius - EDGE, r2 = r * r;
    for (let j = 0, n = this.candN; j < n; j++) {
      const k = cand[j] * 6;
      if (b[k + 4] <= lo || b[k + 1] >= hi) continue;
      const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
      const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
      if (dx * dx + dz * dz < r2) return false;
    }
    return true;
  }

  /** Highest step top the disc overlaps in (y, y + lift]; boxes under the centre may be up to `rise`. */
  _stepTop(x, z, y, lift, rise, radius) {
    const b = this.box, cand = this.cand, r = radius - EDGE, r2 = r * r;
    let top = y;
    for (let j = 0, n = this.candN; j < n; j++) {
      const k = cand[j] * 6, t = b[k + 4];
      if (t <= top + 1e-4 || t > y + rise + 1e-6) continue;
      const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
      const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r2 || (d2 > 0 && t > y + lift + 1e-6)) continue;
      top = t;
    }
    return top;
  }

  /** Candidate index of the floor under the disc (highest top <= y + tolerance), or -1. */
  _floor(x, z, y, radius) {
    const b = this.box, cand = this.cand, r = radius - EDGE, r2 = r * r;
    let best = -1, top = -Infinity;
    for (let j = 0, n = this.candN; j < n; j++) {
      const k = cand[j] * 6, t = b[k + 4];
      if (t <= top || t > y + FLOOR_TOL) continue;
      const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
      const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
      if (dx * dx + dz * dz < r2) { top = t; best = cand[j]; }
    }
    return best;
  }

  _ceiling(x, z, head, radius) {
    const b = this.box, cand = this.cand, r = radius - EDGE, r2 = r * r;
    let low = Infinity;
    for (let j = 0, n = this.candN; j < n; j++) {
      const k = cand[j] * 6, t = b[k + 1];
      if (t >= low || t < head - FLOOR_TOL) continue;
      const dx = x < b[k] ? b[k] - x : x > b[k + 3] ? x - b[k + 3] : 0;
      const dz = z < b[k + 2] ? b[k + 2] - z : z > b[k + 5] ? z - b[k + 5] : 0;
      if (dx * dx + dz * dz < r2) low = t;
    }
    return low;
  }

  /**
   * Moves a body by its velocity for dt seconds. The caller applies gravity and input to vx/vy/vz first.
   * Updates x,y,z, clips vx/vy/vz against what was hit and sets
   *   grounded, groundMat (only while grounded), hitWall,
   *   stepDelta  metres the feet jumped by stepping up (+) or snapping down (-) in this call,
   *   landSpeed  downward speed at the moment of landing in this call, otherwise 0.
   */
  moveBody(body, dt) {
    if (this.dirty) this.build();
    const radius = body.radius, height = body.height;
    const step = body.step === undefined ? 0.42 : body.step;
    let x = body.x, y = body.y, z = body.z;
    let vx = body.vx, vy = body.vy, vz = body.vz;
    if (!(Math.abs(vx) < 1e4)) vx = 0;
    if (!(Math.abs(vy) < 1e4)) vy = 0;
    if (!(Math.abs(vz) < 1e4)) vz = 0;
    let grounded = !!body.grounded, hitWall = false, stepDelta = 0, landSpeed = 0, floorBox = -1;

    // Sliding never adds speed, so this square holds everything the body can touch during the call.
    const run = Math.sqrt(vx * vx + vz * vz) * dt, rise = Math.abs(vy) * dt;
    const reach = run + radius + 0.06;
    this._gather(x - reach, z - reach, x + reach, z + reach, y - rise - step - 0.1, y + height + rise + step * 2 + 0.1);

    // A substep is shorter than the radius: the centre can never reach, let alone cross, a wall however thin.
    let n = Math.ceil(Math.max(run / (radius * 0.4), rise / 0.2));
    if (n < 1) n = 1; else if (n > MAX_SUBSTEPS) n = MAX_SUBSTEPS;
    const h = dt / n;
    const p = this._pos;

    for (let s = 0; s < n; s++) {
      const planted = grounded && vy <= 0;

      // --- horizontal
      const lift = planted ? step : vy <= 1 ? AIR_STEP : 0;
      const wantX = x + vx * h, wantZ = z + vz * h;
      p[0] = wantX; p[1] = wantZ; p[2] = vx; p[3] = vz;
      // Walls first; whatever is low enough to climb is looked at afterwards.
      let hit = this._push(y + lift + 1e-4, y + height - EDGE, y + step + 1e-6, radius);
      let climbed = false;
      if (hit >= 0) {
        const top = this._stepTop(p[0], p[1], y, lift, step, radius);
        if (top > y) {
          // The core of the body must be able to follow. Without this, brushing the side of a staircase
          // with the edge of the disc would carry the body all the way up.
          const core = this._floor(p[0], p[1], top, radius * 0.5);
          const carried = core >= 0 && this.box[core * 6 + 4] >= top - step - 1e-6;
          if ((carried || !planted) && this._free(p[0], p[1], top + EDGE, top + height - EDGE, radius)) {
            stepDelta += top - y;
            y = top;
            climbed = true;
            if (vy > 0) vy = 0;
          } else {
            // No head room up there or nothing to stand on: the step is a wall after all.
            p[0] = wantX; p[1] = wantZ; p[2] = vx; p[3] = vz;
            hit = this._push(y + 1e-4, y + height - EDGE, -Infinity, radius);
          }
        }
      }
      if (hit < 0) {
        // Too tight to fit: stay where we were, unless that spot is even worse (spawned inside something).
        const lo = y + 1e-4, hi = y + height - EDGE;
        if (this._depth(x, z, lo, hi, radius) <= this._depth(p[0], p[1], lo, hi, radius)) { p[0] = x; p[1] = z; }
        p[2] = 0; p[3] = 0;
        hitWall = true;
      } else if (hit === 2) hitWall = true;
      x = p[0]; z = p[1]; vx = p[2]; vz = p[3];

      // --- vertical
      const dy = vy * h;
      if (dy > 0) {
        const low = this._ceiling(x, z, y + height, radius) - EDGE;
        if (y + height + dy > low) { y += Math.max(0, low - y - height); vy = 0; } else y += dy;
        grounded = false;
        floorBox = -1;
      } else {
        const f = this._floor(x, z, y, radius);
        const top = f < 0 ? -Infinity : this.box[f * 6 + 4];
        if ((planted || climbed) && top >= y - step - 1e-6) {
          stepDelta += top - y;
          y = top; vy = 0; grounded = true; floorBox = f;
        } else if (y + dy <= top) {
          if (!grounded && -vy > landSpeed) landSpeed = -vy;
          y = top; vy = 0; grounded = true; floorBox = f;
        } else {
          y += dy;
          grounded = false;
          floorBox = -1;
        }
      }
    }

    body.x = x; body.y = y; body.z = z;
    body.vx = vx; body.vy = vy; body.vz = vz;
    body.grounded = grounded;
    if (floorBox >= 0) body.groundMat = this.matNames[this.mat[floorBox]];
    body.stepDelta = Math.abs(stepDelta) < 1e-6 ? 0 : stepDelta;
    body.landSpeed = landSpeed;
    body.hitWall = hitWall;
    return body;
  }
}

/**
 * How light it is at a place, for whoever has to see there: 0 pitch black, 0.6 and more an ordinary room. Knows the
 * lamps and the sky of the map, not the torches (those move). Cells are worked out when somebody first asks for them.
 */
export class LightField {
  /** map: MapData; dark 0..1: how much of the daylight is missing. */
  constructor(world, map, dark = 0) {
    const lo = map.bounds.min, hi = map.bounds.max;
    this.world = world; this.dark = dark; this.lamps = map.lamps || []; this.top = hi[1] + 2;
    this.x0 = lo[0]; this.y0 = lo[1]; this.z0 = lo[2];
    this.nx = Math.max(1, Math.ceil(hi[0] - lo[0])); this.ny = Math.max(1, Math.ceil((hi[1] - lo[1]) / 1.25)); this.nz = Math.max(1, Math.ceil(hi[2] - lo[2]));
    const n = this.nx * this.ny * this.nz;
    this.cells = dark > 0 ? new Uint8Array(n).fill(255) : null;
    // Dying lamps: which of them a cell can see is remembered, how bright they are changes all the time.
    this.weak = [];
    for (let i = 0; i < this.lamps.length && this.weak.length < 32; i++) if (this.lamps[i].flicker > 0) this.weak.push(i);
    this.sees = dark > 0 && this.weak.length ? new Uint32Array(n) : null;
    this.level = new Float32Array(this.weak.length).fill(1);
  }

  /** Match clock of the lamps in seconds. Call once per frame. */
  tick(time) {
    for (let i = 0; i < this.weak.length; i++) this.level[i] = lampLevel(this.weak[i], this.lamps[this.weak[i]].flicker, time);
  }

  _reach(L, x, y, z) {
    const R = L.radius || 6, dx = L.x - x, dy = L.y - y, dz = L.z - z, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= R * R) return 0;
    const f = 1 - d2 / (R * R);
    return f * f * (L.intensity === undefined ? 1 : L.intensity) * 0.8;
  }
  _open(L, x, y, z) {
    // Stop short of the lamp, so that its own housing does not count as an obstacle.
    const dx = L.x - x, dy = L.y - y, dz = L.z - z, d = Math.sqrt(dx * dx + dy * dy + dz * dz), t = d > 0.4 ? (d - 0.3) / d : 0;
    return d <= 0.4 || this.world.losClear(x, y, z, x + dx * t, y + dy * t, z + dz * t);
  }

  at(x, y, z) {
    if (!this.cells) return 1;
    const i = Math.max(0, Math.min(this.nx - 1, Math.floor(x - this.x0))), k = Math.max(0, Math.min(this.nz - 1, Math.floor(z - this.z0)));
    const j = Math.max(0, Math.min(this.ny - 1, Math.floor((y - this.y0) / 1.25))), c = (k * this.ny + j) * this.nx + i;
    let v = this.cells[c];
    if (v === 255) {
      const g = this.world.ghost; this.world.ghosts(true);                // doors come and go, the light of a place is remembered
      v = this.cells[c] = Math.min(250, Math.round(this._measure(x, y, z) * 200));
      if (this.sees) for (let q = 0; q < this.weak.length; q++) {
        const L = this.lamps[this.weak[q]], R = (L.radius || 6) + 1;
        if (Math.abs(L.x - x) < R && Math.abs(L.y - y) < R && Math.abs(L.z - z) < R && this._open(L, x, y, z)) this.sees[c] |= 1 << q;
      }
      this.world.ghosts(g);
    }
    let sum = v / 200;
    if (this.sees && this.sees[c]) for (let q = 0, m = this.sees[c]; m; q++, m >>>= 1) if (m & 1) sum += this._reach(this.lamps[this.weak[q]], x, y, z) * this.level[q];
    return sum < 1.25 ? sum : 1.25;
  }

  _measure(x, y, z) {
    const w = this.world, day = 1 - this.dark, up = this.top - y;
    let v = day * 0.35;
    if (up > 0) {
      // Straight up and slanted: through a window or a doorway some of the night sky comes in as well.
      const s = Math.min(up, 14);
      let sky = w.losClear(x, y, z, x, this.top, z) ? 0.4 : 0;
      for (let q = 0; q < 4; q++) if (w.losClear(x, y, z, x + (q === 0 ? s : q === 1 ? -s : 0), y + s * 0.7, z + (q === 2 ? s : q === 3 ? -s : 0))) sky += 0.15;
      v += sky * (0.22 + 0.7 * day);
    }
    for (let q = 0; q < this.lamps.length; q++) {
      const L = this.lamps[q], a = this._reach(L, x, y, z);
      if (a >= 0.02 && !this.weak.includes(q) && this._open(L, x, y, z)) v += a;
    }
    return Math.min(1.2, v);
  }
}
