// GRAFIT's places, all invented for this game: a tenement yard, an attic, a tenement house and a printing works here,
// the housing estate and the hospital in files of their own. It is always November: see drab() at the end.
//
// Axes: x east, z south, y up. North is -z. Every map is drawn with MapBuilder, which makes picture and
// collider in one go. Heights: door 2.15, sill 0.9-1.0, cover 0.9-1.15, risers 0.185-0.2.

import * as defaults from '../render/materials.js';
import { MapBuilder, C, DRAW, LETTERS, dim, mix, glassMaterial } from './mapbuilder.js';
import { Doors } from './doors.js';
import { blokowisko, WEAR } from './map-blokowisko.js';
import { szpital } from './map-szpital.js';
import { Rng } from '../core/math.js';

// -------------------------------------------------------------------------------------------- helpers

const COLD = 0xe4eef5;

/** Lime wash of the houses around, decades old: dirty ochre, bruised pink, a green one has to guess. */
const WASH = { ochre: [0.72, 0.62, 0.46], straw: [0.74, 0.67, 0.52], rose: [0.68, 0.59, 0.53], brown: [0.63, 0.54, 0.47], green: [0.61, 0.66, 0.57], grey: [0.67, 0.67, 0.62] };

/** Position along a facade -> horizontal coordinate of a Face with its origin at 0. */
const across = (dir, a) => (dir === 'S' || dir === 'W' ? a : -a);

/**
 * Tall outside wall of a house, facing dir, its surface at `at`, running from a0 to a1.
 * o: { y0, y1, c, base, open, floors: [window sills], cols: [window centres], skip: [[a, sill]], w, h, scars, id }
 */
function tenement(b, dir, at, a0, a1, o) {
  const X = dir === 'N' || dir === 'S', s = dir === 'S' || dir === 'E' ? 1 : -1, t = 0.4, y1 = o.y1, y0 = o.y0 || 0;
  const side = { c: o.c, bands: [{ to: 0.5, c: o.base || C.ash }] };
  const id = b[X ? 'wallX' : 'wallZ'](at - (s * t) / 2, a0, a1, { y0, y1, t, s: ['brick', o.c], id: o.id, worn: false, [s > 0 ? 'pos' : 'neg']: side, open: o.open, ends: '' });
  const F = X ? b.face(dir, 0, 0, at, id) : b.face(dir, at, 0, 0, id), U = (a) => across(dir, a), r = b.rng;
  const strip = (lo, hi, d, c) => (X ? b.vis(a0, lo, at, a1, hi, at + s * d, c, { under: true }) : b.vis(at, lo, a0, at + s * d, hi, a1, c, { under: true }));
  strip(y1 - 0.45, y1 - 0.15, 0.18, dim(o.c, 1.04)); strip(y1 - 0.15, y1, 0.36, C.white);
  for (const y of o.strips || []) strip(y, y + 0.16, 0.09, dim(o.c, 1.05));
  const w = o.w || 1.05, h = o.h || 1.5, taken = [];
  for (const y of o.floors || []) for (const a of o.cols || []) {
    if ((o.skip || []).some((k) => Math.abs(k[0] - a) < 0.6 && (k[1] === undefined || Math.abs(k[1] - y) < 0.6))) continue;
    b.blindWindow(F, U(a) - w / 2, y, w, h, { lit: r.next() < 0.09, trim: dim(o.c, 0.93), c: r.next() < 0.4 ? C.woodD : C.white, curtain: r.next() < 0.3 ? r.pick([C.cream, C.ash, C.sand]) : undefined });
    if (r.next() < 0.6) WEAR.streak(b, F, U(a) + r.range(-0.4, 0.4), y - 0.08, r.range(0.5, 1.4), r.range(0.15, 0.4), o.c);
    taken.push([U(a) - w / 2 - 0.3, y - 0.3, U(a) + w / 2 + 0.3, y + h + 0.3]);
  }
  for (const q of o.open || []) taken.push([Math.min(U(q[1]), U(q[1] + q[2])) - 0.4, 0, Math.max(U(q[1]), U(q[1] + q[2])) + 0.4, 3.4]);
  for (let n = 0, k = 0; n < Math.round((o.scars === undefined ? 4 : o.scars) * 1.5) && k < 90; k++) {
    const u = U(r.range(a0 + 0.8, a1 - 0.8)), v = r.next() < 0.6 ? r.range(1.0, 2.6) : r.range(2.6, y1 - 1.4), big = r.next() < 0.3, ru = big ? r.range(0.7, 1.05) : r.range(0.3, 0.65), rv = big ? r.range(0.4, 0.7) : r.range(0.22, 0.45);
    if (taken.some((q) => u + ru > q[0] && u - ru < q[2] && v + rv > q[1] && v - rv < q[3])) continue;
    b.scar(F, u, v, ru, rv); taken.push([u - ru - 0.2, v - rv - 0.2, u + ru + 0.2, v + rv + 0.2]); n++;
  }
  for (let k = 0; k < 5; k++) b.crack(F, U(r.range(a0 + 0.6, a1 - 0.6)), r.range(3, y1 - 1), r.range(0.8, 2), dim(o.c, 0.62));
  const foot = X ? b.face(dir, 0, 0, at, b.kin(id, 1)) : b.face(dir, at, 0, 0, b.kin(id, 1)), wall = (e) => r.range(a0 + e, a1 - e);
  for (let k = Math.round((a1 - a0) / 5); k > 0; k--) { const w = r.range(1.0, 2.4); WEAR.damp(b, foot, U(wall(w / 2)), y0, w, r.range(0.2, 0.44), o.base || C.ash); if (k & 1) WEAR.damp(b, F, U(wall(w / 2)), y0 + 0.5, w * 1.2, r.range(0.4, 1.1), o.c); }
  for (let k = Math.round((a1 - a0) / 6); k > 0; k--) WEAR.streak(b, F, U(wall(0.5)), y1 - 0.45, r.range(1.2, 3.6), r.range(0.3, 0.8), o.c, 0.8);
  for (let k = 0; k < 3; k++) WEAR.peel(b, F, U(wall(0.6)), r.range(y0 + 0.9, y0 + 2.4), r.range(0.2, 0.42), r.range(0.16, 0.36), mix(o.c, C.ash, 0.6));
  return { F, U, id };
}

/** Row of chimneys and aerials that shows over a roof line. */
function skyline(b, list) {
  for (const [x, z, y, w, h, aerial] of list) {
    b.vis(x - w / 2, y, z - 0.35, x + w / 2, y + h, z + 0.35, C.brick, { under: true }); b.vis(x - w / 2 - 0.08, y + h, z - 0.43, x + w / 2 + 0.08, y + h + 0.12, z + 0.43, C.ash, { under: true });
    for (let i = 0; i < Math.round(w / 0.45); i++) b.tube(x - w / 2 + 0.24 + i * 0.45, y + h + 0.12, z, x - w / 2 + 0.24 + i * 0.45, y + h + 0.42, z, 0.09, C.tile, { n: 7 });
    if (aerial) b.at(x + aerial, y - 0.6, z, 25, () => b.put('aerial', 0, 0, 0, { h: 3, deco: true }));
  }
}

/**
 * The painted gable over the yard: a pencil as long as a tram draws a line that turns into a running figure.
 * (u, v) = lower left corner on face F, about 8 x 9.4 m.
 */
function mural(b, F, u, v, w, h) {
  const r = b.rng, P = (x, y) => [u + x * w, v + y * h], id = b.nid(), poly = (p, c, l, i) => F.poly(p.map((q) => P(q[0], q[1])), c, { l, id: i });
  b.claim(F, u, v, u + w, v + h, 0.3, true);
  poly([[0, 0.012], [0.3, 0], [0.7, 0.008], [1, 0], [1, 0.99], [0.62, 1], [0.3, 0.992], [0.004, 1]], C.paper, 2, id);
  const field = b.nid(); poly([[0.03, 0.035], [0.97, 0.03], [0.968, 0.968], [0.032, 0.965]], C.teal, 3, field);
  // Sun with painted rays, a strip of roofs along the bottom.
  const s = b.nid(); F.ell(...P(0.2, 0.62), 0.78, 0.78, C.straw, { l: 5, n: 20, id: s });
  for (let i = 0; i < 14; i++) { const a = (i / 14) * 6.2832 + 0.1, q = P(0.2, 0.62), k = i & 1 ? 1.35 : 1.6; F.poly([[q[0] + Math.cos(a - 0.09) * 0.92, q[1] + Math.sin(a - 0.09) * 0.92], [q[0] + Math.cos(a + 0.09) * 0.92, q[1] + Math.sin(a + 0.09) * 0.92], [q[0] + Math.cos(a) * k, q[1] + Math.sin(a) * k]], C.straw, { l: 4, id: s }); }
  const town = b.nid(); let x = 0.032;
  for (const [k, q, g] of [[0.12, 0.1, 1], [0.1, 0.075, 0], [0.09, 0.13, 1], [0.13, 0.085, 0], [0.1, 0.115, 1], [0.12, 0.07, 0], [0.09, 0.12, 1], [0.1, 0.09, 0], [0.086, 0.11, 1]]) { const e = Math.min(0.968, x + k), t = 0.033 + q; poly(g ? [[x, 0.033], [e, 0.033], [e, t], [(x + e) / 2, t + 0.04], [x, t]] : [[x, 0.033], [e, 0.033], [e, t], [x, t]], C.navy, 4, town); x = e; }
  // The pencil: hexagonal, so three faces show; sharpened end down to the left.
  const A = P(0.36, 0.3), Z = P(0.9, 0.74), dx = Z[0] - A[0], dy = Z[1] - A[1], L = Math.hypot(dx, dy), ex = dx / L, ey = dy / L, T = 0.62;
  const at = (a, c) => [A[0] + ex * a - ey * c, A[1] + ey * a + ex * c], quad = (a0, a1, c0, c1, c, l, i) => F.poly([at(a0, c0), at(a1, c0), at(a1, c1), at(a0, c1)], c, { l, id: i });
  const p1 = b.nid(), p2 = b.kin(p1, 1), p3 = b.kin(p1, 2), cone = b.nid(), n0 = 1.5;
  quad(n0, L - 0.9, -T, -T * 0.36, dim(C.red, 0.86), 6, p1); quad(n0, L - 0.9, -T * 0.36, T * 0.36, C.red, 6, p2); quad(n0, L - 0.9, T * 0.36, T, dim(C.red, 1.18), 6, p3);
  F.poly([at(0, 0), at(n0 + 0.1, -T), at(n0 + 0.1, T)], C.woodL, { l: 5, id: cone }); F.poly([at(0, 0), at(0.52, -T * 0.33), at(0.6, 0), at(0.52, T * 0.33)], C.black, { l: 7, id: b.nid() });
  for (const [c0, c1, q] of [[-T, -T * 0.36, p1], [-T * 0.36, T * 0.36, p2], [T * 0.36, T, p3]]) F.poly([at(n0 + 0.02, c0), at(n0 + 0.02, c1), at(n0 - 0.26, (c0 + c1) / 2)], q === p2 ? C.red : dim(C.red, q === p1 ? 0.86 : 1.18), { l: 7, id: q });
  quad(L - 0.9, L - 0.42, -T, T, C.straw, 6, b.nid()); for (const k of [0.8, 0.66, 0.52]) F.line([at(L - k, -T), at(L - k, T)], 0.03, C.earth, { l: 7 });
  F.poly([at(L - 0.42, -T * 0.96), at(L - 0.08, -T * 0.9), at(L + 0.08, -T * 0.4), at(L + 0.08, T * 0.4), at(L - 0.08, T * 0.9), at(L - 0.42, T * 0.96)], C.pink, { l: 6, id: b.nid() });
  for (const st of LETTERS('GRAFIT', 0.087)) F.line(st.map(([m, n]) => at(2.15 + m, n - 0.26)), 0.085, C.paper, { l: 8 });
  // The line it draws: loops, then a running figure with a ball for a head.
  const wl = 0.13, line = (p, c = C.paper, k = wl, l = 7) => F.line(p.map((q) => P(q[0], q[1])), k, c, { l, id }), loops = [];
  for (let i = 0; i <= 40; i++) { const t = i / 40, a = t * 12.57 + 0.7; loops.push([0.36 - t * 0.16 + Math.sin(a) * 0.045 * (1 - t * 0.6), 0.3 - t * 0.075 + (Math.cos(a) - 0.76) * 0.03 * (1 - t * 0.7)]); }
  line(loops);
  const q = loops[40], f = (p) => p.map(([a, c]) => [q[0] - 0.02 + a * 0.115, q[1] - 0.045 + c * 0.1]);
  line(f([[0.15, 0.45], [-0.25, 0.25], [-0.5, 0.62], [-0.72, 0.5]])); line(f([[0.15, 0.45], [0.3, 0.02], [0.02, -0.3]])); line(f([[0.15, 0.45], [-0.02, 1.15]])); line(f([[-0.02, 1.08], [-0.42, 0.95], [-0.62, 1.22]])); line(f([[-0.02, 1.08], [0.3, 0.86], [0.5, 1.08]]));
  const hd = P(...f([[-0.08, 1.42]])[0]); F.ell(hd[0], hd[1], 0.27, 0.27, C.paper, { l: 7, id, n: 14 });
  F.text('NARYSUJ', ...P(0.075, 0.855), 0.8, C.paper, { l: 6, w: 0.15 }); F.text('SIĘ JESZCZE RAZ', ...P(0.077, 0.775), 0.42, C.paper, { l: 6, w: 0.075, id: field });
  // Forty winters of rain.
  for (const [a, c, ru, rv] of [[0.9, 0.3, 0.62, 0.5], [0.07, 0.4, 0.42, 0.55], [0.93, 0.93, 0.42, 0.3], [0.55, 0.17, 0.4, 0.26]]) b.scar(F, ...P(a, c), ru, rv, C.brick, 9);
  for (let i = 0; i < 6; i++) b.crack(F, ...P(r.range(0.1, 0.9), r.range(0.4, 0.95)), r.range(1, 2.4), dim(C.teal, 0.6));
}

// ----------------------------------------------------------------------------------------- 1. Podwórko

function podworko(b) {
  const D = b.data;
  D.bounds = { min: [-13.4, -2.8, -12.4], max: [13.4, 14.6, 17.2] };
  b.env({ sun: { dir: [-0.42, 0.78, 0.46], strength: 0.75 }, ambient: 0.62 });

  // Ground. Two holes lead down to the cellar. Slabs run from the gateway to the garages.
  const lanes = [[-1.5, 5, 1.5, 12, 1.5, 1], [-1.5, 3, 4.8, 5, 1.05, 1], [2.95, -5.4, 4.8, 3, 0.92, 1.05], [2.95, -6.4, 13, -5.4, 1.44, 1]];
  for (const [x0, z0, x1, z1] of [...lanes, [2.4, 5.4, 5.2, 8], [5, -2, 8.8, 2], [7.8, 3.6, 9.6, 7.4], [-3.4, -3.8, 3, 2.2], [-8.8, -2.8, -6.3, -0.3]]) b.keep(x0, z0, x1, z1);
  b.floor(-13, -12, 13, 12, 'cobbles', { t: 0.25, holes: [[-12.8, -4.2, -11.5, 0.2], [-7.2, -9.6, -2.8, -8.3], [-3, -3.4, 2.6, 1.8]], ceil: C.ash, edge: C.ash, dens: 1.25 });
  b.floor(-3, -3.4, 2.6, 1.8, 'boards', { t: 0.25, c: C.woodD, ceil: false, dir: 'z' });
  b.floor(-1.7, 12, 1.7, 16.9, 'concrete', { t: 0.25, c: C.ash, ceil: false });
  b.floor(-7.2, 12, -1.7, 16.9, 'checker', { t: 0.25, w: 0.42, c: C.cream, c2: C.wine, ceil: false });

  // Houses around the yard.
  for (const q of lanes) b.slabs(...q);
  b.face('U', -0.05, 0, 7.4).rect(-0.42, -0.3, 0.42, 0.3, C.iron, { l: 2 }).rect(-0.36, -0.24, 0.36, 0.24, C.black, { l: 3 }); for (let i = 0; i < 5; i++) b.face('U', -0.05, 0, 7.4).rect(-0.3 + i * 0.13, -0.22, -0.23 + i * 0.13, 0.22, C.ash, { l: 4 });
  const n = tenement(b, 'S', -12, -4.2, 13, { y1: 10, c: WASH.straw, floors: [3.6, 6.7], cols: [-2.6, 0.2, 3.4, 6.2, 9, 11.6], strips: [3.05, 6.2], scars: 3 });
  // The gable of the taller house next door, windowless, painted all over.
  const gab = tenement(b, 'S', -12, -13, -4.2, { y1: 13.6, c: C.cream, scars: 0 }); b.vis(-13, 9.4, -17, -4.2, 13.6, -12.4, C.cream, { under: true }); b.vis(-13.2, 13.6, -17.2, -4.0, 13.85, -11.6, C.ash, { under: true });
  mural(b, gab.F, -12.75, 2.95, 8.3, 9.6);
  const w = tenement(b, 'E', -13, -12, 12, { y1: 9.4, c: WASH.rose, floors: [1.0, 3.7, 6.6], cols: [-9.6, -6.6, -2, 1.6, 4.4, 9.8], skip: [[-2, 1], [1.6, 1]], strips: [3.1], scars: 4 });
  const e = tenement(b, 'W', 13, -12, 12, { y1: 10, c: WASH.green, floors: [3.6, 6.7], cols: [-10, -5.2, -1.4, 1.4, 5.2, 9.2], skip: [[-5.2, 3.6], [-1.4, 3.6]], strips: [6.2], scars: 3 });
  const s = tenement(b, 'N', 12, -13, 13, { y1: 9.4, c: WASH.ochre, open: [['win', -6.85, 1.0, 2.6, 3.85, { flung: -1 }], ['door', -4.7, 1.25, 2.2, 0, { leaf: [1, 1, C.green] }], ['arch', -1.6, 3.2, 3.1]], floors: [1.0, 3.7, 6.6], cols: [-11.2, -8.6, -4.05, -0.2, 3, 6.4, 9.2, 11.6], skip: [[-4.05, 1], [-0.2, 1], [-0.2, 3.7], [6.4, 1], [3, 1]], strips: [6.15], scars: 4 });
  DRAW.ivy(b, w.F, 4.55, 0.35, 3.5, 7.4, C.green, [[6.0, 0.8, 7.2, 8.4], [1.3, 3.5, 2.7, 8.4], [-9, 0, 3.4, 2.6]]);
  b.town({ cx: 0, cz: 0, r: 36, n: 24, lo: 10, hi: 15, tower: [15, -36, 36], stack: [-36, 6, 31] });
  skyline(b, [[-10.8, -13.4, 13.85, 1.4, 1.3, 1.6], [2, -12.6, 10, 1.9, 1.5, -1.8], [9.5, -12.6, 10, 1.0, 1.1], [-7, 12.6, 9.4, 1.5, 1.4, 1.9], [6, 12.6, 9.4, 1.9, 1.3, -1.9]]);
  for (const [x, z, dir, y] of [[-4.35, -12, 'S', 9.6], [2.2, -12, 'S', 9.6], [-13, 7, 'E', 9], [13, 7.9, 'W', 9.6], [2.2, 12, 'N', 9]]) b.drain(x, z, 0, y, dir);
  DRAW.sign(b, s.F, s.U(2.9) - 0.65, 1.75, 1.3, 0.42, 'NIE GRAĆ W PIŁKĘ', C.white, C.red);
  DRAW.sign(b, s.F, s.U(0) - 0.3, 3.3, 0.6, 0.36, '14', C.navy);
  DRAW.doodle(b, n.F, n.U(-0.6), 0.7, 0.9, 'sun', C.red); DRAW.doodle(b, n.F, n.U(-2.0), 0.55, 0.8, 'figure', C.navy);
  n.F.text('ANIA + TOMEK', n.U(-9.3), 1.35, 0.2, C.wine, { w: 0.022 }); DRAW.doodle(b, n.F, n.U(-6.0), 0.8, 0.6, 'heart', C.red);
  // Washing across the whole yard, high over everybody's head. The stretch in front of the mural stays free,
  // seen from the gateway: that is the first picture of the game.
  b.washing(-13, 3.6, 11.5, 3.6, 6.1, [['sheet', 2.0, 1.7, 1.5, C.paper, C.sky], ['shirt', 4.3, 0.75, 0.8, C.red], ['shirt', 5.4, 0.75, 0.75, C.straw], ['trousers', 6.7, 0.55, 1.15, C.navy], ['sock', 12.3, 0.16, 0.4, C.green], ['sock', 12.6, 0.16, 0.4, C.green], ['shirt', 13.1, 0.7, 0.8, C.teal], ['sheet', 14.1, 1.8, 1.35, C.pink], ['sheet', 16.2, 1.7, 1.5, C.straw, C.paper], ['trousers', 18.6, 0.55, 1.1, C.wine], ['shirt', 19.8, 0.7, 0.75, C.paper], ['sheet', 21.2, 1.5, 1.2, C.mint]], true);
  b.washing(-1.9, -12, -1.9, 12, 7.0, [['shirt', 2.6, 0.75, 0.8, C.orange], ['sheet', 4.2, 1.8, 1.4, C.mint, C.paper], ['trousers', 7.0, 0.5, 1.1, C.slate], ['sheet', 9.6, 1.6, 1.5, C.paper], ['sock', 12.2, 0.16, 0.4, C.red], ['sock', 12.5, 0.16, 0.4, C.red], ['shirt', 17.5, 0.7, 0.8, C.violet], ['sheet', 19.0, 1.7, 1.3, C.sky]], true);
  DRAW.doodle(b, w.F, w.U(6.2), 1.0, 0.9, 'cat', C.lead); DRAW.poster(b, w.F, w.U(1.0), 1.1, 0.8, 1.15, ['ZAGINĄŁ', 'KOT'], C.ochre);
  DRAW.poster(b, s.F, s.U(10.8), 1.0, 0.75, 1.1, ['SKUP', 'MAKULATURY'], C.teal); DRAW.scrawl(b, w.F, 'NIC TU NIE MA', w.U(-7.6), 0.72, 0.3, C.lead); DRAW.cable(b, n.F, [[n.U(-4.0), 3.45], [n.U(3.0), 3.4], [n.U(7.4), 3.5], [n.U(7.4), 5.4]], C.black, true); DRAW.cable(b, w.F, [[w.U(11), 3.45], [w.U(4.2), 3.4], [w.U(-3), 3.48]], C.black);
  for (const [x, z, u, v] of [[-10.2, 10.3, 0.9, 0.5], [-5.4, 9.5, 0.8, 0.4], [6.5, -4.3, 0.8, 0.4], [0.5, 9.6, 0.6, 0.4], [-8.3, 1.4, 0.7, 0.4]]) WEAR.puddle(b, x, z, u, v, 0, C.grey); WEAR.leaves(b, -12.4, 2.4, -3.8, 11.6, 46); WEAR.leaves(b, 5.4, -5.2, 11.2, 7.8, 40); WEAR.litter(b, -10.6, 7.4, 3); WEAR.litter(b, -0.7, 16.0, 2); WEAR.litter(b, 3.6, -9.2, 2); b.rubble(12.3, 9.4, 0.5); b.rubble(-12.4, -10.2, 0.45); b.litter(-6.4, 12.8, -2.2, 16.6, 9, 'paper');

  // ---- cellar: a store room under the north-west corner, two flights lead into it
  b.y = -2.4;
  b.floor(-12.8, -9.6, -6.5, -3.5, 'concrete', { c: C.ash, ceil: false });
  const cw = { y0: -2.4, y1: -0.25, s: ['brick', C.brick] };
  b.wallX(-9.7, -12.9, -2.7, cw); b.wallZ(-12.9, -9.6, 0.3, cw); b.wallX(-3.4, -11.5, -6.4, cw); b.wallZ(-6.4, -8.3, -3.5, cw);
  b.wallZ(-11.4, -3.3, 0.3, cw); b.wallX(0.3, -13, -11.3, cw); b.wallX(-8.2, -6.3, -2.7, cw); b.wallZ(-2.7, -9.7, -8.2, cw);
  b.stairs(-12.8, -3.5, -11.5, 0.2, -2.4, 0, 'z+'); b.stairs(-6.5, -9.6, -2.8, -8.3, -2.4, 0, 'x+');
  b.claim(b.face('E', -12.8, 0, 0), 6.5, -1.2, 8.2, -0.7, 0.05, true); b.bricks(b.face('S', 0, 0, -9.6), -12.6, -2.3, -6.6, -0.4, 16); b.bricks(b.face('W', -6.5, 0, 0), -8.1, -2.3, -3.6, -0.4, 10); b.bricks(b.face('N', 0, 0, -3.5), 6.6, -2.3, 11.4, -0.4, 10); b.bricks(b.face('E', -12.8, 0, 0), 3.6, -2.3, 9.4, -0.4, 14);
  b.box(-9.85, -2.4, -6.9, -9.55, -0.25, -6.6, 'brick');
  b.hull(-9.75, -2.4, -9.6, -9.65, -0.5, -8.0); for (let i = 0; i < 10; i++) b.box(-9.73, -2.4, -9.6 + i * 0.16, -9.68, -0.5, -9.5 + i * 0.16, 'wood', { c: C.wood, walk: false }); b.box(-9.68, -0.9, -9.6, -9.64, -0.78, -8.0, 'wood', { c: C.woodD, walk: false, under: true }); b.box(-9.68, -2.1, -9.6, -9.64, -1.98, -8.0, 'wood', { c: C.woodD, walk: false, under: true });
  b.put('coal', -11.95, -7.3, 90, { w: 1.7, d: 1.3 }); b.face('E', -12.8, 0, 0).text('WĘGIEL', 6.6, -1.1, 0.24, C.paper, { w: 0.034 });
  b.put('shelf', -11.4, -9.38, 0, { w: 1.6, h: 1.75, kind: 'jars' }); b.put('sacks', -7.4, -4.0, 180, { n: 3 }); b.put('crate', -8.7, -4.1, 0, { w: 0.9, h: 0.9, d: 0.9 }); b.put('barrel', -12.3, -5.2, 0, { c: C.teal }); b.put('sacks', -9.0, -9.2, 0, { n: 2, c: C.earth });
  b.put('ladder', -6.75, -6.1, 90, { h: 1.9, lean: -0.45 }); b.put('carton', -10.9, -4.1, 0, { w: 0.7, h: 0.5, d: 0.6 }); b.put('carton', -10.95, -4.1, 0, { y: 0.5, w: 0.5, h: 0.36, d: 0.45 });
  b.pipe([[-12.7, -0.45, -9.3], [-6.7, -0.45, -9.3], [-6.7, -0.45, -3.7]], 0.06);
  b.lamp(-9.2, 1.75, -5.2, 'bulb', { top: 2.15, r: 6.5, i: 1.1 }); b.lamp(-11.4, 1.75, -7.4, 'bulb', { top: 2.15, r: 5, i: 0.75 });
  b.indoor(-12.8, -2.4, -9.6, -6.5, -0.2, -3.5);
  WEAR.puddle(b, -9.9, -5.6, 0.9, 0.5, -2.4, C.ash); WEAR.puddle(b, -7.6, -7.4, 0.5, 0.35, -2.4, C.ash); DRAW.mould(b, b.face('S', 0, 0, -9.6), -7.2, -0.6, 0.5, 18); WEAR.soot(b, b.face('E', -12.8, 0, 0), 7.3, -1.8, 1.1, 1.3, C.brick);
  b.y = 0;
  b.rail(-11.4, 0, -4.3, -11.4, 0, 0.2); b.rail(-12.95, 0, -4.3, -11.4, 0, -4.3); b.rail(-7.3, 0, -8.2, -2.8, 0, -8.2); b.rail(-7.3, 0, -9.7, -2.8, 0, -9.7); b.rail(-7.3, 0, -9.7, -7.3, 0, -8.2);
  DRAW.sign(b, b.face('E', -13, 0, 0), 0.75, 1.5, 0.9, 0.3, 'PIWNICA', C.slate);

  // ---- workshop in the middle of the yard
  const mw = { y1: 2.75, t: 0.25, s: ['brick', C.sage], pos: {}, neg: {} };
  const out = { c: C.sage, bands: [{ to: 0.4, c: C.moss }] }, ins = { c: C.paper, bands: [{ to: 1.2, c: C.cream }] };
  b.wallX(-3.28, -3, 2.6, { ...mw, neg: out, pos: ins, open: [['door', 0.7, 1.2, 2.15, 0, { leaf: [-1, 0, C.woodD] }]] });
  b.wallX(1.68, -3, 2.6, { ...mw, neg: ins, pos: out, open: [['door', -2.2, 1.2, 2.15, 0, { leaf: [1, 0, C.woodD] }]] });
  b.wallZ(-2.88, -3.155, 1.555, { ...mw, neg: out, pos: ins, open: [['win', -2.2, 1.5, 1.0, 2.0, { c: C.woodD }]] });
  b.wallZ(2.48, -3.155, 1.555, { ...mw, neg: ins, pos: out, open: [['win', -0.7, 1.5, 1.0, 2.0, { c: C.woodD }]] });
  b.box(-3.3, 2.75, -3.7, 2.9, 2.95, 2.1, 'wood', { c: C.slate, top: C.lead, under: true });
  b.put('workbench', -1.9, -2.8, 0, { w: 1.7 }); b.at(-1.9, 1.15, -3.13, 0, () => b.put('toolwall', 0, 0, 0)); b.put('shelf', 2.1, -2.35, 270, { w: 1.2, h: 1.8, kind: 'boxes' }); b.put('barrel', 1.95, 1.15, 0, { c: C.red }); b.put('crate', -0.05, 0.95, 0, { w: 0.9, h: 0.95, d: 0.8, mark: 'GWOŹDZIE' });
  b.put('stool', -1.4, -1.9, 0); b.lamp(-0.2, 2.2, -0.8, 'shade', { top: 2.75, r: 5, i: 1.1, shade: C.green }); b.indoor(-2.75, 0, -3.15, 2.35, 2.75, 1.55);
  const wf = b.face('S', 0, 0, 1.805); DRAW.sign(b, wf, 0.2, 2.2, 1.6, 0.36, 'WARSZTAT', C.straw, C.lead); DRAW.doodle(b, wf, 0.1, 0.7, 0.75, 'house', C.paper); wf.text('TU BYŁEM', 1.0, 1.2, 0.13, C.lead);
  b.bricks(b.face('N', 0, 0, -3.405), -2.4, 0.5, 2.8, 2.6, 8, C.brick, [[-2.1, 0, -0.6, 2.4]]); b.bricks(b.face('E', 2.605, 0, 0), -1.4, 0.5, 3.1, 2.6, 7, C.brick, [[-0.9, 0.9, 0.9, 2.2]]);
  for (const [x, z] of [[-1.2, -2], [0.3, 0.6], [1.6, -1.2]]) b.at(x, 2.95, z, x * 90, () => b.put('pigeon', 0, 0, 0, { deco: true }));
  b.at(1.9, 2.95, 0.9, 0, () => { b.tube(0, 0, 0, 0, 0.9, 0, 0.11, C.iron, { n: 8 }); b.tube(0, 0.95, 0, 0, 1.05, 0, 0.17, C.iron, { n: 8, r1: 0.02 }); });

  // ---- garages, a roof to stand on, and the wooden gallery along the east house
  const gw = { y1: 2.35, s: ['concrete', C.white] }, gd = { bands: [{ to: 0.35, c: C.ash }] };
  b.wallX(-6.7, 4, 13, { ...gw, ...gd, open: [['hole', 4.4, 2.2, 0, 2.15], ['hole', 7.4, 2.2, 0, 1.32], ['hole', 10.4, 2.2, 0, 2.15]] });
  b.wallZ(4.1, -12, -6.8, { ...gw, ...gd }); b.wallZ(7, -12, -6.8, { ...gw, open: [['door', -11.3, 1.2, 2.1, 0, { trim: false }]] }); b.wallZ(10, -12, -6.8, { ...gw, open: [['door', -9.3, 1.2, 2.1, 0, { trim: false }]] });
  b.box(4, 2.35, -12, 13, 2.6, -6.4, 'concrete', { c: C.ash, top: C.slate, under: true });
  const roof = b.face('U', 0, 2.6, 0); for (const z of [-10.6, -9.2, -7.8]) roof.line([[4.1, -z], [12.9, -z + 0.03]], 0.02, C.lead);
  const gf = b.face('S', 0, 0, -6.6);
  for (const [x, i, c] of [[4.4, 1, C.blue], [7.4, 2, C.red], [10.4, 3, C.green]]) {
    gf.text(String(i), x + 1.1, 2.2, 0.12, C.lead, { mid: true });
    if (i === 2) { b.vis(x, 1.32, -6.8, x + 2.2, 2.15, -6.585, c, { under: true }); for (let k = 0; k < 4; k++) gf.rect(x, 1.34 + k * 0.2, x + 2.2, 1.5 + k * 0.2, dim(c, 1.05), { l: 5 }); } else for (const [hx, k] of [[x, -1], [x + 2.2, 1]]) { b.box(hx, 0.03, -6.6, hx + k * 0.05, 2.12, -5.55, 'metal', { c }); }
  }
  b.put('workbench', 5.4, -11.6, 0, { w: 1.9, c: C.wood }); b.at(5.4, 1.2, -11.98, 0, () => b.put('toolwall', 0, 0, 0, { w: 1.6 })); b.put('tyres', 4.6, -7.4, 0, { n: 5 }); b.put('shelf', 9.72, -11.0, 270, { w: 1.6, h: 1.8, kind: 'boxes' }); b.put('barrel', 7.5, -7.4, 0, { c: C.teal }); b.put('barrel', 8.15, -7.35, 0, { c: C.ochre }); b.put('crate', 7.7, -9.0, 0, { w: 1, h: 1, d: 1 });
  b.ladder(7.0, 0, -6.36, 2.6, 0, { c: C.iron, back: 0.22 });            // up to the roof from the yard
  // What hangs and lies in garages: a sledge, skis, a calendar, tyre marks and oil.
  const g3 = b.face('E', 10.1, 0, 0), g1 = b.face('W', 4.0 + 2.9, 0, 0), gs = b.face('U', 0, 0, 0);
  for (const k of [0, 0.34]) g3.line([[7.6, 1.15 + k], [8.75, 1.15 + k], [8.98, 1.28 + k], [9.0, 1.42 + k]], 0.035, C.wood, { l: 2, id: b.nid() }); for (let i = 0; i < 4; i++) g3.rect(7.72 + i * 0.27, 1.12, 7.86 + i * 0.27, 1.52, C.red, { l: 3 });
  for (const k of [0, 0.16]) g1.line([[-8.9 + k, 0.25], [-8.86 + k, 1.95], [-8.8 + k, 2.1]], 0.06, k ? C.blue : C.teal, { l: 2, id: b.nid() }); DRAW.poster(b, g1, -9.85, 1.1, 0.62, 0.85, ['MAJ'], C.green); DRAW.doodle(b, b.face('W', 9.9, 0, 0), -7.85, 0.9, 0.8, 'house', C.lead);
  for (const [x, z0, z1] of [[4.95, 5.2, 9.6], [6.15, 5.2, 9.7], [10.85, 5.2, 10.2], [12.05, 5.2, 10.3]]) gs.line([[x, z0], [x + 0.05, (z0 + z1) / 2], [x - 0.02, z1]], 0.17, C.ash, { l: 2, id: b.nid() }); gs.poly(b._blot(11.5, 9.0, 0.55, 0.4, 11), C.slate, { l: 3 }).poly(b._blot(8.9, 8.3, 0.4, 0.3, 11), C.slate, { l: 3 });
  b.put('tyres', 12.5, -8.1, 0, { n: 3 }); b.put('shelf', 10.32, -11.2, 90, { w: 1.3, h: 1.8, kind: 'mix' }); b.at(4.42, 0, -9.3, 0, () => b.put('bicycle', 0, 0, 0, { c: C.teal, deco: true }));
  b.lamp(5.6, 2.05, -9.2, 'tube', { top: 2.35, r: 5, i: 0.9, dir: 'z' }); b.lamp(8.5, 2.1, -9.4, 'bulb', { top: 2.35, r: 4.5, i: 0.8 }); b.lamp(11.5, 2.05, -9.2, 'tube', { top: 2.35, r: 5, i: 0.9, dir: 'z' }); b.indoor(4.2, 0, -12, 13, 2.35, -6.8);
  b.stairs(2.75, -10.9, 3.95, -7.0, 0, 2.6, 'z-', { s: ['metal', C.slate], t: 0.24, riser: 0.186 }); b.box(2.75, 2.4, -12, 4, 2.6, -10.9, 'metal', { c: C.slate, under: true });
  b.box(2.75, 0, -11.0, 2.85, 2.4, -10.9, 'metal'); b.rail(2.8, 0.19, -7.1, 2.8, 2.6, -10.9, 'pipe'); b.rail(2.8, 2.6, -10.9, 2.8, 2.6, -11.95, 'pipe'); b.rail(3.95, 2.6, -10.85, 3.95, 2.6, -6.45, 'pipe', { c: C.slate }); b.rail(4.0, 2.6, -6.45, 6.4, 2.6, -6.45, 'pipe', { c: C.slate });
  b.put('crate', 8.6, -7.3, 0, { y: 2.6, w: 1.4, h: 1.0, d: 0.8 }); b.box(6.7, 2.6, -11.6, 7.7, 3.7, -10.9, 'brick', { c: C.brick }); b.vis(6.6, 3.7, -11.7, 7.8, 3.8, -10.8, C.ash, { under: true });
  // Gallery (ganek): boards on posts, doors of the flats open onto it.
  b.floor(11.5, -6.4, 13, 3.4, 'boards', { y: 2.6, t: 0.18, dir: 'z', c: C.wood, ceil: C.woodL, edges: 'WS' });
  b.stairs(11.6, 3.4, 12.95, 7.4, 0, 2.6, 'z-', { s: ['wood', C.woodD], riser: 0.186 }); b.rail(11.57, 0.19, 7.3, 11.57, 2.6, 3.4, 'wood'); b.rail(11.55, 2.6, 3.4, 11.55, 2.6, -3.6, 'wood'); b.rail(11.55, 2.6, -4.9, 11.55, 2.6, -6.4, 'wood');
  for (const z of [-6.0, -2.4, 0.4, 3.2]) { b.box(11.5, 0, z - 0.08, 11.66, 2.42, z + 0.08, 'wood', { c: C.woodD }); b.beam(11.58, 1.95, z + 0.05, 11.58, 2.42, z + 0.5, 0.08, 0.08, C.woodD); }
  b.box(11.4, 4.9, -6.4, 13, 5.0, 3.6, 'wood', { c: C.slate, under: true }); for (const z of [-6.0, -2.4, 0.4, 3.2]) b.box(11.5, 2.6, z - 0.06, 11.62, 4.9, z + 0.06, 'wood', { c: C.woodD });
  const ef = b.face('W', 13, 2.6, 0, e.id); for (const [z, c, no] of [[-5.2, C.green, '5'], [-1.4, C.red, '6'], [2.5, C.blue, '7']]) { ef.rect(z - 0.55, 0, z + 0.55, 2.15, C.woodL).rect(z - 0.45, 0, z + 0.45, 2.05, c, { l: 2 }).rect(z - 0.33, 0.2, z + 0.33, 0.9, dim(c, 0.92), { l: 3 }).rect(z - 0.33, 1.05, z + 0.33, 1.6, dim(c, 0.92), { l: 3 }).text(no, z, 1.72, 0.16, C.paper, { mid: true, l: 3 }).ell(z + 0.36, 0.98, 0.03, 0.03, C.straw, { l: 3, n: 6 }); }
  b.put('plant', 12.7, -3.2, 0, { y: 2.6, h: 0.8 }); b.at(12.5, 2.6, 0.6, 270, () => b.put('chair', 0, 0, 0)); b.put('crate', 12.55, -0.35, 0, { y: 2.6, w: 0.7, h: 0.9, d: 0.7 });
  b.box(11.66, 0, -4.2, 12.96, 1.05, -3.4, 'wood', { c: C.woodD, j: 0.006 }); for (let i = 0; i < 26; i++) { const y = 0.1 + Math.floor(i / 9) * 0.32 + (i % 2) * 0.1, x = 11.75 + (i % 9) * 0.135; b.face('S', x, y, -3.39).ell(0.05, 0.05, 0.062, 0.062, C.woodL, { n: 7 }).ell(0.05, 0.05, 0.02, 0.02, C.woodD, { n: 5, l: 2 }); }
  b.put('bin', 12.5, -1.0, 0, { c: C.teal });

  // ---- gateway and stair hall on the south side
  const hall = { bands: [{ to: 1.35, c: C.sage }, { to: 1.42, c: C.moss }], c: C.cream };
  b.h = 4.05;
  b.wallZ(1.7, 12.4, 17, { t: 0.2, y1: 3.4, c: C.ochre, bands: [{ to: 0.6, c: C.ash }] }); b.wallZ(-1.7, 12.4, 17, { t: 0.2, pos: { c: C.ochre, bands: [{ to: 0.6, c: C.ash }] }, neg: hall, open: [['door', 14.2, 1.2, 2.15, 0, { c: C.woodD }]] });
  b.wallX(17, -7.4, 1.8, { t: 0.2, neg: hall }); b.wallZ(-7.1, 12.4, 16.9, { t: 0.2, pos: hall });
  b.box(-1.6, 3.4, 12.4, 1.6, 3.6, 17, 'concrete', { c: C.cream, under: true }); b.box(-7.2, 4.05, 12.4, -1.6, 4.25, 17, 'concrete', { c: C.paper, under: true });
  const gate = b.face('N', 0, 0, 16.9); gate.rect(-1.55, 0, 1.55, 3.0, C.woodD); for (let i = 0; i < 8; i++) gate.rect(-1.5 + i * 0.375, 0.08, -1.14 + i * 0.375, 2.9, dim(C.wood, 0.9 + (i % 3) * 0.05), { l: 2 }); for (const v of [0.5, 2.2]) gate.rect(-1.5, v, 1.5, v + 0.16, C.woodD, { l: 3 }); gate.rect(-0.5, 0.08, 0.42, 1.95, C.wood, { l: 4 }).ell(0.3, 1.0, 0.035, 0.035, C.iron, { l: 5, n: 7 }).text('ZAMYKAĆ BRAMĘ!', 0, 2.5, 0.13, C.paper, { mid: true, l: 5 });
  b.vis(-1.6, 0, 16.75, 1.6, 0.12, 16.9, C.ash);
  b.put('dumpster', 0.95, 15.9, 180, { c: C.blue }); b.lamp(0, 2.75, 14.4, 'shade', { top: 3.4, r: 6, i: 1.0 }); b.indoor(-1.6, 0, 12.3, 1.6, 3.4, 16.9); b.indoor(-7, 0, 12.3, -1.8, 4.05, 16.9);
  b.stairs(-7.0, 13.4, -5.75, 15.9, 0, 1.71, 'z-', { s: ['concrete', C.grey] }); b.box(-7.0, 0, 12.4, -5.75, 1.71, 13.4, 'concrete', { c: C.sage, top: C.grey }); b.rail(-5.8, 0.19, 15.8, -5.8, 1.71, 13.4); b.rail(-5.8, 1.71, 13.4, -5.8, 1.71, 12.45);
  const mail = b.face('N', 0, 0, 16.9); for (let i = 0; i < 6; i++) mail.rect(2.6 + (i % 3) * 0.42, 1.2 + Math.floor(i / 3) * 0.32, 2.98 + (i % 3) * 0.42, 1.48 + Math.floor(i / 3) * 0.32, i === 4 ? C.red : C.slate, { l: 2 }).line([[2.68 + (i % 3) * 0.42, 1.38 + Math.floor(i / 3) * 0.32], [2.9 + (i % 3) * 0.42, 1.38 + Math.floor(i / 3) * 0.32]], 0.014, C.black, { l: 3 });
  b.at(-4.3, 0, 16.55, 90, () => b.put('bicycle', 0, 0, 0, { deco: true })); b.put('pram', -2.4, 16.1, 90); b.put('crate', -4.9, 14.7, 0, { w: 0.8, h: 0.95, d: 0.8 }); b.lamp(-4.2, 3.2, 14.6, 'shade', { r: 7, i: 1.15, shade: C.white }); DRAW.poster(b, b.face('E', -7, 0, 0), -15.4, 2.3, 0.7, 1.0, ['CISZA', 'NOCNA'], C.navy);
  b.h = 3;

  // ---- the yard itself
  b.put('trzepak', -6.6, 4.4, 0, { w: 2.6 });
  // Bin shelter.
  const bw = { t: 0.2, s: ['brick', C.brick], cap: C.ash }; b.wallX(6.2, -12.98, -9.5, { ...bw, y1: 2.35 }); b.wallZ(-9.6, 6.3, 7.4, { ...bw, y1: 1.1 }); b.wallZ(-9.6, 8.6, 9.5, { ...bw, y1: 1.1 }); b.wallX(9.4, -12.98, -9.7, { ...bw, y1: 1.1 });
  b.bricks(b.face('N', 0, 0, 6.1), 9.6, 0.05, 12.9, 2.25, 12); b.bricks(b.face('E', -9.5, 0, 0), -9.4, 0.05, -8.7, 1.0, 3); b.bricks(b.face('S', 0, 0, 9.5), -12.9, 0.05, -9.8, 1.0, 6); b.bricks(b.face('E', -9.5, 0, 0), -7.3, 0.05, -6.3, 1.0, 3);
  for (const z of [6.4, 9.35]) b.box(-9.68, z === 6.4 ? 1.1 : 1.1, z - 0.06, -9.56, 2.35, z + 0.06, 'metal'); b.box(-13, 2.35, 6.0, -9.3, 2.45, 9.7, 'metal', { c: C.teal, under: true });
  b.put('dumpster', -12.2, 7.05, 90); b.put('dumpster', -12.2, 8.52, 90, { c: C.ochre }); b.put('bin', -10.1, 9.0, 0); b.put('cat', -12.2, 7.3, 60, { y: 1.23 });
  // Pigeon loft on brick legs.
  b.box(-8.6, 0, -2.6, -6.5, 1.15, -0.5, 'brick', { c: C.brick }); for (const [dir, x, z] of [['S', -8.6, -0.5], ['E', -6.5, -0.5], ['N', -6.5, -2.6], ['W', -8.6, -2.6]]) b.bricks(b.face(dir, x, 0, z), 0.05, 0.05, 2.05, 1.1, 6);
  b.box(-8.7, 1.15, -2.7, -6.4, 2.6, -0.4, 'wood', { c: C.blue, under: true }); b.prism([[-2.95, 2.6], [-0.15, 2.6], [-1.55, 3.45]], -8.9, -6.2, C.tile); for (let i = 0; i < 4; i++) b.col(-8.9, 2.6 + i * 0.2125, -2.95 + i * 0.35, -6.2, 2.8125 + i * 0.2125, -0.15 - i * 0.35, 'concrete');
  for (const [dir, x, z] of [['S', -8.7, -0.4], ['E', -6.4, -0.4], ['N', -6.4, -2.7], ['W', -8.7, -2.7]]) { const F = b.face(dir, x, 1.15, z); for (let i = 1; i < 8; i++) F.line([[i * 0.2875, 0], [i * 0.2875, 1.45]], 0.012, C.navy); if (dir === 'S' || dir === 'E') for (let i = 0; i < 6; i++) F.rect(0.45 + (i % 3) * 0.55, 0.45 + Math.floor(i / 3) * 0.45, 0.7 + (i % 3) * 0.55, 0.72 + Math.floor(i / 3) * 0.45, C.black, { l: 3 }); }
  b.vis(-8.5, 1.5, -0.4, -6.6, 1.54, -0.15, C.woodL, { under: true }); for (const [x, z, y, r] of [[-8, -0.28, 1.54, 20], [-7.2, -0.25, 1.54, 200], [-7.4, -1.55, 3.45, 90], [-7.9, -1.55, 3.45, 70]]) b.at(x, y, z, r, () => b.put('pigeon', 0, 0, 0, { deco: true, c: r > 80 ? C.white : C.ash }));
  // Transformer hut.
  b.box(4.6, 0, 8.7, 6.9, 2.6, 12, 'concrete', { c: C.grey }); b.box(4.45, 2.6, 8.5, 7.05, 2.75, 12, 'concrete', { c: C.ash, under: true });
  const tr = b.face('N', 6.9, 0, 8.7); tr.rect(0.5, 0, 1.8, 2.1, C.slate).rect(0.58, 0.08, 1.12, 2.02, C.iron, { l: 2 }).rect(1.18, 0.08, 1.72, 2.02, C.iron, { l: 2 }); for (let i = 0; i < 5; i++) tr.rect(0.66, 0.3 + i * 0.09, 1.04, 0.35 + i * 0.09, C.black, { l: 3 }).rect(1.26, 0.3 + i * 0.09, 1.64, 0.35 + i * 0.09, C.black, { l: 3 });
  tr.poly([[0.85, 1.25], [1.45, 1.25], [1.15, 1.8]], C.straw, { l: 4 }).line([[1.18, 1.68], [1.1, 1.5], [1.2, 1.5], [1.13, 1.33]], 0.02, C.black, { l: 5 }); b.face('W', 4.6, 0, 8.7).text('TRAFO', 0.7, 1.5, 0.26, C.lead, { w: 0.03 }); DRAW.doodle(b, b.face('E', 6.9, 0, 12), 0.8, 0.7, 1.0, 'flower', C.red); DRAW.doodle(b, b.face('W', 4.6, 0, 8.7), 1.7, 0.4, 0.8, 'cat', C.navy);
  // Car, tree, sandpit, piles.
  b.put('car', 8.7, 5.5, 175, { c: C.orange, flat: true }); b.put('tree', 9.5, -3.7, 0, { h: 4.0, spread: 1.3 }); for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283; b.at(9.5 + Math.cos(a) * 0.75, 0, -3.7 + Math.sin(a) * 0.75, -a * 57.3 + b.rng.range(-9, 9), () => b.vis(-0.11, 0, -0.17, 0.11, 0.17, 0.17, C.white, { j: 0.02 })); }
  b.put('arbor', 6.9, 0.05, 0); b.lamp(6.9, 2.1, 0.05, 'none', { r: 3.4, i: 0.5 });
  b.put('bench', -12.55, 4.5, 90); b.at(-9.0, 0, 11.7, 90, () => b.put('bicycle', 0, 0, 0, { c: C.blue, deco: true })); b.put('coal', -10.2, -6.2, 0); b.put('pallet', 5.9, 4.0, 0, { w: 1.3, d: 1.0, h: 1.1, kind: 'bricks' }); b.put('crate', -3.9, -6.3, 0, { w: 1.1, h: 1.1, d: 1.1 }); b.put('crate', -4.9, -6.2, 0, { w: 0.8, h: 0.75, d: 0.8 }); b.put('barrel', 0.9, -7.2, 0, { c: C.blue }); b.put('barrel', 1.5, -6.8, 0, { c: C.blue });
  b.put('planter', -4.6, -11.5, 0, { w: 2.2, d: 0.7, h: 0.5 }); b.put('bush', 0.4, -11.4, 0, { r: 0.55 }); b.put('planter', 9.6, 8.3, 0, { w: 2.6, d: 0.6, h: 1.0 }); b.put('planter', -12.5, 2.6, 90, { w: 2.0, d: 0.7, h: 0.9 });
  b.at(3.2, 0, -1.7, 0, () => { b.box(-0.6, 0, 7.2, 2.0, 0.24, 7.36, 'wood', { c: C.woodL }); b.box(-0.6, 0, 9.24, 2.0, 0.24, 9.4, 'wood', { c: C.woodL }); b.box(-0.6, 0, 7.36, -0.44, 0.24, 9.24, 'wood', { c: C.woodL }); b.box(1.84, 0, 7.36, 2.0, 0.24, 9.24, 'wood', { c: C.woodL }); b.box(-0.44, 0, 7.36, 1.84, 0.12, 9.24, 'dirt', { c: C.sand }); b.ball(0.5, 0.05, 8.3, 0.45, C.sand, { sy: 0.7, n: 10 }); b.tube(1.2, 0.12, 8.8, 1.2, 0.32, 8.8, 0.09, C.red, { r1: 0.12, n: 9 }); b.beam(1.0, 0.14, 8.0, 1.3, 0.16, 8.1, 0.05, 0.02, C.blue); });
  // Somebody is moving house.
  b.put('wardrobe', 10.35, 2.55, 275, { w: 1.3 }); b.put('sofa', 10.3, 1.1, 262, { w: 1.0, c: C.wine }); b.put('carton', 10.2, 3.55, 14, { w: 0.6, h: 0.5, d: 0.5 }); b.at(10.0, 0, 0.3, 30, () => b.put('plant', 0, 0, 0, { h: 1.0, deco: true }));
  // Washing lines between iron posts.
  for (const x of [-8.6, -3.4]) { b.box(x - 0.045, 0, 7.75, x + 0.045, 2.15, 7.85, 'metal'); b.vis(x - 0.04, 2.08, 7.4, x + 0.04, 2.15, 8.2, C.iron, { under: true }); }
  b.washing(-8.6, 7.5, -3.4, 7.5, 2.1, [['sheet', 0.35, 1.5, 1.45, C.paper, C.sky], ['shirt', 2.1, 0.6, 0.65, C.red], ['sheet', 3.0, 1.5, 1.4, C.pink], ['sock', 4.65, 0.12, 0.3, C.green]]); b.washing(-8.6, 8.1, -3.4, 8.1, 2.1, [['trousers', 0.5, 0.42, 0.95, C.navy], ['shirt', 1.2, 0.6, 0.62, C.straw], ['sock', 2.0, 0.12, 0.3, C.wine], ['sock', 2.2, 0.12, 0.3, C.wine], ['trousers', 4.2, 0.42, 0.95, C.slate]]);
  DRAW.hopscotch(b, b.face('U', 0, 0, 0), 3.62, -1.5, 0.46, C.navy); for (const [x, z, r] of [[-1.6, 4.2, 40], [-0.9, 4.7, 130], [-2.2, 4.9, 250], [3.2, -4.6, 10]]) b.at(x, 0, z, r, () => b.put('pigeon', 0, 0, 0, { deco: true, c: r > 200 ? C.white : C.ash }));
  for (const [x, z] of [[-12.8, -11.6], [-9.2, 11.8], [3.6, 11.7], [12.7, 11.6], [-12.8, 5.6], [2.4, -11.8], [7.2, 11.7], [-4.2, 11.8]]) for (let i = 0; i < 5; i++) b.tuft(x + b.rng.range(-0.35, 0.35), 0, z + b.rng.range(-0.15, 0.15), b.rng.range(0.12, 0.28));
  for (const [x, z, u, v] of [[-4.4, 1.8, 0.9, 0.5], [4.6, -4.2, 0.8, 0.45], [9.8, 10.6, 0.7, 0.4]]) { const F = b.face('U', x, 0, z); F.poly(b._blot(0, 0, u, v, 11), C.sky, { l: 2 }).line([[-u * 0.4, 0.05], [u * 0.3, 0.12]], 0.014, C.paper, { l: 3 }); }

  b.duel([[-11.8, 0, -10.9, -8, -8.6], [12.3, 0, -10.2, 11.5, -6], [-11.6, 0, 10.7, -6, 10.8], [11.9, 0, 10.7, 8, 10.4]]);
  b.duel([[-11.6, 0, -7.2, -7.6, -8.2], [12.4, 2.6, 1.9, 12.3, -2], [-7.7, -2.4, -6.2, -11, -5], [-0.6, 0, 14.9, 0, 12]]);
  b.duel([[12.4, 0, -10.1, 10.4, -6.6], [-9.1, -2.4, -5.2, -8.1, -9.1], [5.8, 2.6, -7.4, 8.6, -4.6], [-4.2, 0, 10.9, -0.7, 8.9]]);
  b.spawns('a', [[-11.8, 0, -10.9, -8, -8.6], [-9.6, 0, -10.8, -5, -10.8], [-11.6, 0, 1.4, -8, 1.6], [-9.0, 0, -5.4, -5, -5.4], [-11.3, 0, 4.9, -8, 5], [-8, 0, 2.2, -4, 2.2]]);
  b.spawns('b', [[12.3, 0, -10.2, 11.5, -6], [5.6, 0, -10.2, 5.6, -6], [11.9, 0, 10.7, 8, 10.4], [9.4, 0, 1.0, 5, 1.4], [8.8, 0, 11.0, 10.5, 9], [12.3, 0, -2, 12.3, 2]]);
  b.spawns('ffa', [[-11.8, 0, -10.9, -8, -8.6], [12.3, 0, -10.2, 11.5, -6], [-11.6, 0, 10.7, -6, 10.8], [11.9, 0, 10.7, 8, 10.4], [-3.4, 0, 15.4, -3.8, 12], [0, 0, -0.9, -1.6, 2], [11.9, 2.6, -8.0, 9, -8], [-8.6, -2.4, -7.6, -10.6, -7.2], [1.4, 0, -10.6, 1.4, -6], [9.4, 0, 1.0, 5, 1.4], [-5.2, 0, 1.6, -5.2, 6], [2.6, 0, 11.0, 0, 8]]);
  b.pois([[0, 0, -0.9], [-6.6, 0, 6.0], [0, 0, 5.6], [8.5, 0, -10.2], [5.6, 2.6, -9], [12.3, 2.6, 1.8], [-8.6, -2.4, -7.6], [0, 0, 14], [-6.35, 1.71, 12.95], [-4.6, 0, -4.4], [9.6, 0, 6.6], [2.9, 0, 2.8], [-10.6, 0, 1.6], [3.2, 0, -5.4]]);
}

/** Wall of upright boards with gaps drawn between them. o as in wallX/wallZ, plus gap (board width). */
function boards(b, X, at, a0, a1, o) {
  const c = o.c || C.wood, t = o.t || 0.08, y0 = o.y0 === undefined ? b.y : o.y0, y1 = o.y1 === undefined ? b.y + 2.25 : o.y1, w = o.gap || 0.21;
  const id = b[X ? 'wallX' : 'wallZ'](at, a0, a1, { ...o, t, y0, y1, s: ['wood', c], cap: dim(c, 1.1) });
  for (const s of [-1, 1]) {
    const dir = X ? (s > 0 ? 'S' : 'N') : s > 0 ? 'E' : 'W', F = X ? b.face(dir, 0, 0, at + (s * t) / 2, id) : b.face(dir, at + (s * t) / 2, 0, 0, id);
    for (let a = a0 + w, i = 0; a < a1 - 0.05; a += w, i++) {
      let lo = y0, hi = y1; const q = (o.open || []).find((p) => a > p[1] - 0.02 && a < p[1] + p[2] + 0.02);
      if (q) { if (q[0] === 'door') lo = y0 + q[3]; else hi = y0 + q[3]; }
      if (hi - lo > 0.05) F.line([[across(dir, a), lo + 0.01], [across(dir, a + b.rng.range(-0.008, 0.008)), hi - 0.01]], 0.016, dim(c, 0.52));
      if (i % 3 === 0 && !q) F.ell(across(dir, a + w * 0.5), y0 + b.rng.range(0.3, y1 - y0 - 0.3), 0.022, 0.03, dim(c, 0.6), { id: 0, n: 7 });
    }
    for (const v of [0.35, (y1 - y0) - 0.35]) { let from = a0; const cuts = (o.open || []).filter((p) => p[0] === 'door' ? v < p[3] : v > p[3] && v < p[4]).sort((p, q) => p[1] - q[1]); for (const q of [...cuts, [0, a1, 0]]) { if (q[1] - from > 0.1) { const u0 = across(dir, from), u1 = across(dir, q[1]); F.rect(Math.min(u0, u1), y0 + v - 0.05, Math.max(u0, u1), y0 + v + 0.05, dim(c, 1.08), { l: 3 }); } from = q[1] + q[2]; } }
  }
  return id;
}

/** Closed door painted on a wall. (u, v) = lower left corner. */
function shutDoor(F, u, v, c, no, w = 1.0, h = 2.1) {
  F.rect(u - 0.1, v, u + w + 0.1, v + h + 0.1, C.woodL).rect(u, v, u + w, v + h, c, { l: 2 }).rect(u + 0.13, v + 0.2, u + w - 0.13, v + 0.9, dim(c, 0.92), { l: 3 }).rect(u + 0.13, v + 1.05, u + w - 0.13, v + h - 0.35, dim(c, 0.92), { l: 3 }).ell(u + w - 0.08, v + 0.98, 0.03, 0.03, C.straw, { l: 3, n: 6 });
  if (no) F.text(no, u + w / 2, v + h - 0.27, 0.15, C.paper, { mid: true, l: 3 });
}

const post = (b, x, z, y0, y1, w = 0.2, c = C.woodD) => b.box(x - w / 2, y0, z - w / 2, x + w / 2, y1, z + w / 2, 'wood', { c });

// ------------------------------------------------------------------------------------------- 2. Strych

function strych(b) {
  const D = b.data;
  D.bounds = { min: [-13.3, -2.5, -9.4], max: [13.3, 6.6, 9.4] };
  b.env({ sun: { dir: [-0.28, 0.72, 0.64], strength: 0.95 }, ambient: 0.56 });
  const E = 1.9, T = 6.1, roofAt = (z) => T - (Math.abs(z) * (T - E)) / 9;
  b.h = 4.5;

  // Shell: knee walls, gables, two slopes with skylights, the fire wall across the middle.
  b.floor(-13, -9, 13, 9, 'boards', { c: C.woodL, t: 0.25, w: 0.26, holes: [[-10.2, 4.4, -1.4, 5.9]], ceil: C.woodD, edge: C.woodD });
  const knee = { t: 0.3, y1: E + 0.12, s: ['brick', C.brick] };
  // The drying room, west of the fire wall, has been whitewashed; the east half is bare brick.
  const lime = { c: dim(C.white, 0.97), bands: [{ to: 0.28, c: C.ash }] };
  b.wallX(-9.15, -13.3, 0, { ...knee, pos: lime }); b.wallX(-9.15, 0, 13.3, knee); b.wallX(9.15, -13.3, 0, { ...knee, neg: lime }); b.wallX(9.15, 0, 13.3, knee);
  const gable = { t: 0.3, y1: T + 0.1, s: ['brick', C.brick] }, gw = { glass: true, c: C.woodL };
  b.wallZ(-13.15, -9, 9, { ...gable, pos: lime, open: [['win', -3.9, 0.9, 1.3, 2.4, gw], ['win', -0.6, 1.2, 2.5, 4.1, gw], ['win', 2.3, 0.9, 1.3, 2.4, gw]] }); b.wallZ(13.15, -9, 9, { ...gable, open: [['win', -6.3, 0.9, 1.2, 2.2, gw], ['win', -0.6, 1.2, 3.1, 4.7, gw], ['win', 1.4, 0.8, 1.1, 2.0, gw]] });
  b.roof(-13, 13, 9, E, 0, T, { c: C.wood, shafts: true, holes: [[-9.6, -8.5, 0.2, 0.46], [-4.4, -3.3, 0.24, 0.5], [2.6, 3.7, 0.22, 0.48], [8.4, 9.5, 0.2, 0.46], [-12.2, -11.2, 0.5, 0.72]] });
  b.roof(-13, 13, -9, E, 0, T, { c: C.wood, holes: [[-7.0, -5.9, 0.22, 0.46], [-1.9, -0.9, 0.22, 0.46], [5.6, 6.7, 0.24, 0.5], [10.6, 11.6, 0.2, 0.42]] });
  b.beam(-13, T - 0.16, 0, 13, T - 0.16, 0, 0.14, 0.24, C.woodD);
  const fire = b.wallZ(0, -9, 9, { t: 0.3, y1: T, s: ['brick', C.brick], neg: lime, open: [['door', -7.0, 1.2, 2.15, 0, { leaf: [1, 0, C.iron], c: C.slate }], ['arch', 0.4, 2.0, 2.5], ['door', 4.5, 1.3, 2.15, 0, { c: C.slate }]] });
  for (const [dir, x] of [['E', 0.15], ['W', -0.15]]) {
    const F = b.face(dir, x, 0, 0, fire), s = dir === 'E' ? -1 : 1;
    b.claim(F, s * 1.4 - 1.4, 2.6, s * 1.4 + 1.4, 3.1, 0.05, true); b.claim(F, 5.8, 1.5, 6.9, 1.9, 0.05, true); b.bricks(F, -8.6, 0.1, 8.6, 2.2, 26, C.brick, [[-7.3, 0, -5.5, 2.5], [5.5, 0, 7.3, 2.5], [-2.6, 0, -0.2, 2.7], [0.2, 0, 2.6, 2.7], [4.2, 0, 6.1, 2.5], [-6.1, 0, -4.2, 2.5]]); b.bricks(F, -3.4, 2.7, 3.4, 4.2, 9); F.text(s > 0 ? 'NA DACH' : 'SUSZARNIA', s * 1.4, 2.72, 0.26, s > 0 ? C.navy : C.paper, { mid: true, w: 0.036 });
  }
  for (const [dir, x, z] of [['E', -13, 0], ['W', 13, 0]]) b.bricks(b.face(dir, x, 0, z), -8.6, 0.1, 8.6, 2.0, 16, C.brick, [[-6.5, 1, -5.2, 2.6], [-4.1, 1, -2.1, 2.6], [1.2, 0.9, 4.1, 2.6], [5.2, 1, 6.5, 2.4]]);
  b.bricks(b.face('S', 0, 0, -9), -12.6, 0.1, 12.6, 1.8, 22); b.bricks(b.face('N', 0, 0, 9), -12.6, 0.1, 12.6, 1.8, 22);
  // Timber frame: posts, purlins, collar ties, braces.
  for (const z of [-4.3, 4.2]) b.beam(-13, roofAt(z) - 0.24, z, 13, roofAt(z) - 0.24, z, 0.18, 0.22, C.woodD);
  for (const x of [-12.85, -8.3, -3.5, 4.6, 9.0, 12.85]) {
    for (const z of [-4.3, 4.2]) {
      const y = roofAt(z) - 0.35, s = Math.sign(z);
      post(b, x, z, 0, y, 0.2);
      for (const k of [-1, 1]) if (Math.abs(x + k * 0.9) < 13) b.beam(x, y - 0.85, z, x + k * 0.85, y, z, 0.1, 0.1, C.woodD);
      b.beam(x, y - 0.75, z, x, roofAt(z - s * 0.8) - 0.2, z - s * 0.8, 0.1, 0.1, C.woodD);
    }
    b.beam(x, 4.95, -2.3, x, 4.95, 2.3, 0.12, 0.18, C.woodD);
  }

  // The old stairwell: a trench you can duck through, with a footbridge over it.
  b.y = -2.09;
  b.floor(-7.12, 4.4, -4.48, 5.9, 'checker', { c: C.cream, c2: C.slate, w: 0.33, ceil: false, t: 0.2 });
  b.stairs(-10.2, 4.4, -7.12, 5.9, -2.09, 0, 'x-', { s: ['wood', C.woodD] }); b.stairs(-4.48, 4.4, -1.4, 5.9, -2.09, 0, 'x+', { s: ['wood', C.woodD] });
  const well = { y0: -2.09, y1: -0.25, bands: [{ to: 1.2, c: C.sage }, { to: 1.26, c: C.moss }], c: C.cream };
  b.wallX(4.3, -10.4, -1.2, well); b.wallX(6.0, -10.4, -1.2, well); b.wallZ(-10.3, 4.4, 5.9, well); b.wallZ(-1.3, 4.4, 5.9, well);
  shutDoor(b.face('N', 0, 0, 5.9), 5.25, -2.09, C.wine, '12', 0.95, 1.8); DRAW.doodle(b, b.face('S', 0, 0, 4.4), -6.9, -1.1, 0.6, 'cat', C.lead);
  b.lamp(-6.85, 1.62, 5.6, 'wall', { r: 4.5, i: 0.95 });
  b.y = 0;
  b.floor(-6.45, 4.38, -5.15, 5.92, 'boards', { y: 0, t: 0.12, c: C.wood, ceil: C.woodD, dir: 'z', w: 0.22, edges: 'EW' });
  for (const z of [4.33, 5.97]) { b.rail(-10.2, 0, z, -6.5, 0, z, 'wood'); b.rail(-5.1, 0, z, -1.4, 0, z, 'wood'); }
  b.rail(-6.48, 0, 4.4, -6.48, 0, 5.9, 'wood'); b.rail(-5.12, 0, 4.4, -5.12, 0, 5.9, 'wood');

  // Store cells of the tenants, north-west.
  const cell = { c: C.wood };
  boards(b, true, -4.3, -13, -3.46, { ...cell, open: [['door', -10.7, 1.2, 2.12, 0, { trim: false }], ['door', -6.1, 1.2, 2.12, 0, { trim: false }]] });
  boards(b, false, -8.3, -9, -4.34, { ...cell, open: [['door', -6.5, 1.2, 2.12, 0, { trim: false }]] }); boards(b, false, -3.5, -9, -4.34, { ...cell, open: [['door', -8.5, 1.2, 2.12, 0, { trim: false }]] });
  const cf = b.face('S', 0, 0, -4.24); for (const [x, t] of [[-11.6, '7'], [-7.1, '8'], [-4.2, '9']]) DRAW.sign(b, cf, x - 0.16, 1.55, 0.32, 0.32, t, C.paper, C.lead);
  b.put('shelf', -12.75, -6.6, 90, { w: 1.6, h: 1.8, kind: 'jars' }); b.at(-9.4, 0, -8.72, 0, () => b.put('suitcases', 0, 0, 0)); b.put('crate', -8.95, -7.5, 0, { w: 0.9, h: 0.95, d: 0.9, mark: 'BOMBKI' }); b.at(-11.9, 0, -4.6, 90, () => b.put('bicycle', 0, 0, 0, { deco: true, c: C.blue }));
  b.put('wardrobe', -4.0, -5.4, 270, { w: 1.0, h: 1.95 }); b.put('dresser', -5.8, -8.72, 0, { h: 0.95 }); b.put('carton', -7.8, -8.6, 0, { w: 0.7, h: 0.55, d: 0.55 }); b.put('carton', -7.75, -8.6, 8, { y: 0.55, w: 0.55, h: 0.4, d: 0.45, deco: true, open: true }); b.put('trunk', -7.75, -4.72, 0, { c: C.navy });
  b.lamp(-10.6, 2.35, -6.7, 'bulb', { top: 3.0, r: 5.5, i: 0.9 }); b.lamp(-6.0, 2.35, -6.5, 'bulb', { top: 3.05, r: 5.5, i: 0.9 });
  // Corridor by the fire wall.
  b.put('carton', -0.55, -8.55, 0, { w: 0.65, h: 0.6, d: 0.6 }); b.put('ladder', -3.2, -5.0, 90, { h: 2.6, lean: 0.55 }); b.put('crate', -2.9, -3.6, 0, { w: 1.0, h: 1.05, d: 1.0 });

  // Middle west: chimney, washing, forgotten furniture.
  b.at(-4.7, 0, 0.6, 0, () => b.put('chimney', 0, 0, 0, { w: 1.0, d: 1.7, h: 5.8 }));
  b.washing(-12.9, 1.9, -5.3, 1.9, 2.15, [['sheet', 1.0, 1.7, 1.5, C.paper, C.pink], ['shirt', 3.1, 0.6, 0.65, C.blue], ['sheet', 4.1, 1.5, 1.45, C.mint], ['sock', 6.0, 0.12, 0.3, C.red], ['sock', 6.2, 0.12, 0.3, C.red]]); b.washing(-8.3, -4.2, -8.3, 4.1, 2.2, [['trousers', 0.8, 0.42, 0.95, C.slate], ['sheet', 1.6, 1.5, 1.5, C.sky, C.paper], ['shirt', 6.7, 0.6, 0.65, C.ochre]]);
  b.model('sofaOld', -12.4, -1.6, 270, { core: 'sofa', w: 1.6, c: C.wine }); b.rug(-12.0, -2.8, -9.6, -0.6, C.teal, C.cream); b.model('tvOld', -10.2, 3.75, 0, { core: 'tv' }); b.put('crate', -9.4, 0.2, 0, { w: 1.0, h: 1.1, d: 1.0, mark: 'KSIĄŻKI' }); b.put('trunk', -6.2, -3.8, 0, { c: C.green }); b.put('mannequin', -3.4, 3.4, 0); b.put('crate', -1.6, 3.4, 0, { w: 0.95, h: 1.0, d: 0.9 }); b.put('carton', -1.55, 3.4, 10, { y: 1.0, w: 0.5, h: 0.35, d: 0.4, deco: true });
  b.lamp(-9.6, 3.1, -1.2, 'shade', { top: 5.0, r: 7, i: 0.95, shade: C.teal }); b.lamp(-2.2, 2.9, 0.6, 'bulb', { top: 5.2, r: 6, i: 0.85 });
  // South aisle, west.
  boards(b, false, -10.75, 6.3, 9, { ...cell, open: [['door', 7.1, 1.2, 2.12, 0, { trim: false }]], y1: 2.2 });
  b.put('piano', -7.6, 8.65, 180); b.put('shelf', -4.3, 8.76, 180, { w: 1.6, h: 1.6, kind: 'books' }); b.put('sofa', -2.2, 8.45, 180, { w: 1.0, c: C.ochre }); b.put('carton', -12.5, 6.3, 0, { w: 0.8, h: 0.6, d: 0.6 }); b.put('crate', -12.5, 4.9, 0, { w: 0.9, h: 1.0, d: 0.9 }); b.put('plant', -5.6, 8.5, 0, { h: 1.0, pot: C.blue });

  // East: the loft on posts, reached from both ends.
  const L = 2.5;
  b.floor(4.75, -3.4, 13, 3.4, 'boards', { y: L, t: 0.2, c: C.wood, ceil: C.woodL, dir: 'z', edges: 'NSW', edge: C.woodD });
  b.stairs(1.25, -3.4, 4.75, -2.15, 0, L, 'x+', { s: ['wood', C.woodD], t: 0.2 }); b.rail(1.35, 0.19, -2.18, 4.75, L, -2.18, 'wood'); b.rail(1.35, 0.19, -3.37, 4.75, L, -3.37, 'wood');
  b.stairs(11.7, 3.4, 12.98, 6.9, 0, L, 'z-', { s: ['wood', C.woodD] }); b.rail(11.73, 0.19, 6.8, 11.73, L, 3.4, 'wood');
  b.rail(4.78, L, -2.1, 4.78, L, 3.37, 'wood'); b.rail(4.78, L, 3.37, 11.7, L, 3.37, 'wood'); b.rail(4.78, L, -3.37, 12.95, L, -3.37, 'wood');
  for (const x of [4.86, 8.0, 12.88]) for (const z of [-3.28, 3.28]) { post(b, x, z, 0, L - 0.2, 0.16); b.beam(x, L - 0.75, z, x + (x > 10 ? -0.5 : 0.5), L - 0.2, z, 0.08, 0.08, C.woodD); }
  boards(b, true, -3.36, 5.6, 11.6, { ...cell, y1: L - 0.2, open: [['door', 7.5, 1.2, 2.12, 0, { trim: false }]] }); boards(b, true, 3.36, 8.1, 11.66, { ...cell, y1: L - 0.2 });
  b.at(8.9, 0, 0.3, 0, () => b.put('chimney', 0, 0, 0, { w: 1.4, d: 0.9, h: 5.85 })); b.bricks(b.face('S', 8.2, L, 0.75), 0.05, 0.1, 1.35, 2.6, 5); b.bricks(b.face('W', 8.2, L, -0.15), 0.05, 0.1, 0.85, 2.6, 4);
  // Under the loft.
  b.put('table', 6.4, 1.5, 0, { c: C.woodD, set: true, w: 1.1 }); b.put('chair', 6.4, 2.35, 180); b.put('shelf', 12.7, -1.2, 270, { w: 1.6, h: 1.8, kind: 'mix' }); b.put('barrel', 12.5, 0.6, 0, { c: C.ochre }); b.put('crate', 10.9, -2.6, 0, { w: 1.0, h: 1.0, d: 1.0 }); b.rug(5.3, 0.4, 7.6, 2.7, C.wine, C.straw);
  b.lamp(6.4, 1.95, 1.4, 'dish', { top: 2.3, r: 5.5, i: 1.0, shade: C.red }); b.lamp(11.2, 2.0, -0.3, 'bulb', { top: 2.3, r: 5, i: 0.85 });
  // On the loft.
  b.y = L; b.put('bed', 6.0, 2.3, 90, { w: 1.1, d: 1.9, c: C.orange }); b.put('trunk', 11.0, -2.9, 0, { c: C.teal }); b.at(11.0, 0.5 + L, -2.9, 0, () => b.put('gramophone', 0, 0, 0)); b.put('crate', 6.6, -2.7, 0, { w: 1.1, h: 0.95, d: 0.9 }); b.put('crate', 11.6, 2.6, 0, { w: 0.9, h: 1.0, d: 0.9, mark: 'LISTY' }); b.put('carton', 12.5, -1.6, 0, { w: 0.6, h: 0.7, d: 0.7 });
  b.lamp(10.6, 2.0, 0, 'shade', { top: 2.55, r: 6, i: 0.9, shade: C.green }); b.y = 0;
  // North-east and south-east.
  b.put('wardrobe', 3.9, -8.3, 0, { w: 1.5, h: 1.95 }); b.put('wardrobe', 9.6, -5.6, 270, { w: 1.4, c: C.wood }); b.put('crate', 6.0, -5.2, 0, { w: 1.1, h: 1.1, d: 1.0, mark: 'OSTROŻNIE' }); b.put('crate', 6.95, -5.1, 0, { w: 0.7, h: 0.6, d: 0.7 }); b.put('barrel', 1.0, -8.3, 0, { c: C.teal }); b.model('pram', 12.1, -5.35, 20, { core: 'pram' }); b.put('trunk', 7.6, -8.6, 0, { c: C.wine }); b.put('carton', 12.4, -8.5, 0, { w: 0.8, h: 0.55, d: 0.6 }); b.put('ladder', 1.0, -4.2, 90, { h: 2.8, lean: 0.6 });
  b.lamp(3.0, 2.9, -6.0, 'bulb', { top: 3.3, r: 6, i: 0.85 }); b.lamp(10.8, 2.6, -6.4, 'bulb', { top: 3.1, r: 5.5, i: 0.85 });
  b.put('workbench', 3.2, 8.6, 180, { w: 1.9 }); b.at(3.2, 1.0, 8.98, 180, () => b.put('toolwall', 0, 0, 0)); b.put('crate', 6.3, 5.7, 0, { w: 1.2, h: 1.05, d: 1.0, mark: 'SZKŁO' }); b.put('crate', 2.6, 5.4, 0, { w: 0.9, h: 0.9, d: 0.9 }); b.put('dresser', 6.9, 8.72, 180, { c: C.blue }); b.put('sacks', 10.7, 8.6, 180, { n: 2 }); b.put('mannequin', 1.0, 3.3, 0, { c: C.teal }); b.put('crate', 2.4, 2.9, 0, { w: 1.0, h: 1.1, d: 1.0 }); b.put('stool', 4.6, 7.6, 0); b.put('carton', 9.72, 4.0, 6, { w: 0.8, h: 0.95, d: 0.6 });
  b.lamp(4.2, 2.7, 6.2, 'bulb', { top: 3.1, r: 6, i: 0.9 }); b.lamp(9.4, 2.5, 6.6, 'bulb', { top: 2.95, r: 5.5, i: 0.85 });
  // Tall furniture on both sides of the arch: whoever stands in it does not get to watch the whole attic.
  b.put('wardrobe', -2.75, 1.55, 94, { w: 1.5, h: 2.0 }); b.put('carton', -2.8, 0.45, 12, { w: 0.6, h: 0.5, d: 0.5 }); b.put('shelf', 2.7, 0.75, 270, { w: 1.7, h: 1.85, kind: 'books' }); b.put('trunk', 2.75, -0.55, 82, { c: C.navy });
  const nf = b.face('N', 0, 0, 9), sf = b.face('S', 0, 0, -9);
  DRAW.poster(b, nf, 0.6, 0.6, 0.75, 1.05, ['CYRK', 'JUTRO'], C.red); nf.text('HENIO 1961', 11.9, 1.2, 0.17, C.paper); DRAW.doodle(b, sf, 1.5, 0.5, 0.9, 'house', C.paper); DRAW.doodle(b, sf, 9.6, 0.5, 0.9, 'figure', C.paper); DRAW.doodle(b, b.face('E', -13, 0, 0), 5.6, 0.4, 0.9, 'sun', C.straw);
  DRAW.sign(b, b.face('W', -0.15, 0, 0, fire), 5.9, 1.55, 0.9, 0.3, 'NIE PALIĆ', C.red);
  // The roof leaks: a bucket under each skylight, wet boards around it.
  for (const [x, z, c] of [[-9.0, 6.5, C.slate], [3.1, 6.3, C.teal], [-3.9, -1.9, C.ash], [9.0, 5.0, C.slate]]) { WEAR.puddle(b, x + 0.1, z + 0.1, 0.55, 0.4, 0, C.wood); b.tube(x, 0, z, x, 0.27, z, 0.12, c, { n: 10, r1: 0.15, caps: false }); b.face('U', x, 0.2, z).ell(0, 0, 0.14, 0.14, [0.45, 0.50, 0.52], { n: 10 }); b.tube(x, 0.27, z, x, 0.29, z, 0.16, C.iron, { n: 10, caps: false }); }
  b.litter(-12.6, -8.6, -3.8, 8.6, 34, 'paper'); b.litter(0.6, -8.6, 12.6, 8.6, 30, 'paper'); b.litter(-12, -4, 12, 4, 40, 'plaster'); b.rubble(5.0, -8.2, 0.5); b.rubble(-1.2, 7.9, 0.45);
  DRAW.mould(b, nf, 6.6, 1.55, 0.5, 20); DRAW.mould(b, sf, -11.4, 1.5, 0.5, 20); DRAW.mould(b, b.face('E', -13, 0, 0), -7.6, 1.6, 0.6, 22); DRAW.runs(b, b.face('W', 13, 0, 0), -6.2, 1.15, 0.7, 0.9); DRAW.runs(b, b.face('W', 13, 0, 0), 1.5, 1.05, 0.6, 0.8); DRAW.scrawl(b, b.face('S', 0, 0, -9), 'ZIMNO', 6.6, 0.8, 0.3, C.lead); WEAR.soot(b, b.face('S', 0, 0, 1.45), -4.7, 0.75, 0.7, 1.5, C.brick);
  // Cobwebs in two corners.
  for (const [x, z, s, r] of [[-12.95, -8.95, 1, 1], [12.95, 8.95, -1, -1]]) for (let i = 1; i < 4; i++) { const k = i * 0.22; b.beam(x, 1.85 - k * 0.2, z + r * k, x + s * k, 1.85 - k * 0.2, z, 0.006, 0.006, C.paper, { caps: false }); b.beam(x, 1.85, z, x + s * 0.7 * (i / 3), 1.5, z + r * 0.7 * (1 - i / 4), 0.006, 0.006, C.paper, { caps: false }); }
  b.indoor(-13, -2.1, -9, 13, 6.2, 9);

  b.duel([[-12.2, 0, -8.1, -9, -6], [11.4, 0, -7.6, 8, -6.8], [-12.1, 0, 7.9, -11, 7.6], [8.9, 0, 7.9, 5, 7]]);
  b.duel([[-6.6, 0, 6.8, -2.6, 6.8], [11.4, 2.5, 0.9, 9.4, -2.6], [-11.6, 0, -7.2, -8.8, -4.4], [3.5, 0, -5.2, 2.5, -1.3]]);
  b.duel([[7.9, 2.5, 2.3, 5.1, -0.5], [5.9, 0, -0.6, 3.9, 2.9], [-9.6, 0, -6.2, -5.6, -6.2], [-6.6, 0, 6.8, -2.6, 6.8]]);
  b.spawns('a', [[-12.2, 0, -8.1, -9, -6], [-12.1, 0, 7.9, -11, 7.6], [-12.3, 0, 0.5, -9, 0.4], [-5.0, 0, -5.4, -5.5, -4], [-6.6, 0, -1.8, -6, 2]]);
  b.spawns('b', [[11.4, 0, -7.6, 8, -6.8], [8.9, 0, 7.9, 5, 7], [10.6, 0, 1.9, 7, 1.6], [7.4, 2.5, -1.2, 5, 0], [4.6, 0, -6.6, 2, -6]]);
  b.spawns('ffa', [[-12.2, 0, -8.1, -9, -6], [11.4, 0, -7.6, 8, -6.8], [-12.1, 0, 7.9, -11, 7.6], [8.9, 0, 7.9, 5, 7], [-12.3, 0, 0.5, -9, 0.4], [-2.0, 0, -7.8, -2, -4], [10.6, 0, 1.9, 7, 1.6], [2.6, 0, 7.4, 5, 6], [11.9, 2.5, -0.4, 9, -2], [-5.8, -2.09, 5.1, -9, 5.15]]);
  b.pois([[-10.6, 0, -6.2], [-6.0, 0, -6.6], [-1.9, 0, -6.4], [-7.2, 0, -0.6], [-1.4, 0, 1.4], [-5.8, -2.09, 5.1], [-5.8, 0, 7.0], [2.6, 0, -6.4], [1.4, 0, 0.6], [6.4, 0, -0.6], [10.4, 0, -4.6], [9.4, 2.5, 2.2], [6.4, 2.5, 0.2], [8.0, 0, 5.4], [3.8, 0, 4.2]]);
}

// ---------------------------------------------------------------------------------------- 3. Kamienica

function kamienica(b) {
  const D = b.data;
  D.bounds = { min: [-21.4, -0.5, -17.4], max: [21.4, 14.6, 18.6] };
  b.env({ sun: { dir: [0.5, 0.72, 0.48], strength: 0.75 }, ambient: 0.62 });
  const H = 3.2, S = 0.25, wx = 13.65, wz = 7.65;

  // ---- town around the house
  b.keep(-5.2, 10.6, -1.5, 17.8, 0);
  b.floor(-21, 8, 21, 10.4, 'tiles', { t: S, c: C.grey, w: 0.6, ceil: false }); b.floor(-21, 10.4, 21, 18.2, 'cobbles', { t: S, c: C.ash, ceil: false, dens: 0.6 }); b.floor(-21, -17, 21, -8, 'cobbles', { t: S, c: C.sand, ceil: false, dens: 0.42 });
  b.floor(-21, -8, -14, 8, 'grass', { t: S, c: [0.60, 0.57, 0.44], ceil: false, dens: 0.5 }); b.floor(14, -8, 21, 8, 'concrete', { t: S, c: C.grey, ceil: false });
  const sh = tenement(b, 'N', 18.2, -21, 21, { y1: 9.8, c: WASH.grey, floors: [4.1, 7.0], cols: [-19, -16.2, -13.4, -9.6, -6.8, -4, 0, 2.8, 5.6, 9.4, 12.2, 15, 18.6], strips: [3.35, 6.5], scars: 3 });
  const nh = tenement(b, 'S', -17, -21, 21, { y1: 9.2, c: WASH.brown, floors: [1.1, 4.0, 6.8], cols: [-19, -15.8, -12.6, -9.4, -3, 0.2, 3.4, 9.8, 13, 16.2, 19.2], skip: [[-12.6, 1.1], [3.4, 1.1], [16.2, 1.1]], strips: [3.4], scars: 6 });
  const we = tenement(b, 'E', -21, -17, 18.2, { y1: 9.2, c: WASH.straw, floors: [4.0, 6.8], cols: [-14, -10.6, -7.2, -3.8, -0.4, 3, 6.4, 12.6, 16], strips: [3.4], scars: 5 });
  const ea = tenement(b, 'W', 21, -17, 18.2, { y1: 9.8, c: WASH.green, floors: [1.1, 4.1, 7.0], cols: [-14.4, -11, -7.6, -4.2, 0.6, 4, 12.4, 15.8], strips: [3.4], scars: 5 });
  b.town({ cx: 0, cz: 0, r: 40, n: 27, lo: 7, hi: 12.5, tower: [-34, -40, 33], stack: [47, -18, 29] });
  skyline(b, [[-14, 18.9, 9.8, 1.8, 1.4, 2], [6, 18.9, 9.8, 1.4, 1.2, -1.8], [-10, -17.7, 9.2, 1.4, 1.4, 2], [13, -17.7, 9.2, 1.9, 1.2, -2]]);
  for (const [x, z, d, y] of [[-11.4, 18.2, 'N', 9.4], [7.5, 18.2, 'N', 9.4], [-6.2, -17, 'S', 8.8], [6.6, -17, 'S', 8.8], [-21, 9.6, 'E', 8.8], [21, 8.2, 'W', 9.4]]) b.drain(x, z, 0, y, d);
  // Shop fronts across the street: painted on, nobody is in.
  for (const [x, w, name, c, door] of [[-16.2, 5.4, 'PIEKARNIA', C.orange, 1], [-5.4, 5.6, 'RADIO TV', C.blue, 0], [4.2, 5.6, 'APTEKA', C.green, 1], [14.4, 5.4, 'KSIĘGARNIA', C.wine, 0]]) {
    const u = -x - w / 2; sh.F.rect(u, 0, u + w, 3.1, dim(c, 1.05)).rect(u + 0.1, 2.45, u + w - 0.1, 3.0, C.paper, { l: 2 }).text(name, u + w / 2, 2.56, 0.32, c, { mid: true, l: 3, w: 0.05 }); const d0 = door ? u + 0.25 : u + w - 1.35;
    sh.F.rect(d0, 0, d0 + 1.1, 2.25, C.woodD, { l: 2 }).rect(d0 + 0.14, 0.75, d0 + 0.96, 2.1, C.glass, { l: 3 }).line([[d0 + 0.3, 1.1], [d0 + 0.7, 1.7]], 0.014, C.paper, { l: 4 }); const g0 = door ? u + 1.65 : u + 0.25; sh.F.rect(g0, 0.6, g0 + w - 1.95, 2.25, C.glass, { l: 2 }).line([[g0 + 0.4, 0.9], [g0 + 1.3, 2.0]], 0.02, C.paper, { l: 3 }).line([[g0 + 0.7, 0.9], [g0 + 1.5, 1.9]], 0.014, C.paper, { l: 3 });
    b.vis(x - w / 2 + 0.1, 2.28, 17.55, x + w / 2 - 0.1, 2.36, 18.2, c, { under: true });
  }
  shutDoor(nh.F, -13.1, 0, C.green, '3'); shutDoor(nh.F, 2.9, 0, C.wine, '5'); shutDoor(nh.F, 15.7, 0, C.navy, '7'); shutDoor(we.F, 9.0, 0, C.woodD, '21', 1.4, 2.4); shutDoor(ea.F, 7.6, 0, C.teal, '9', 1.3, 2.3);
  DRAW.poster(b, we.F, -1.0, 0.9, 1.0, 1.4, ['ZEBRANIE', 'LOKATORÓW'], C.slate); DRAW.poster(b, we.F, 0.2, 0.95, 0.9, 1.3, ['KINO', 'REMONT'], C.wine); DRAW.doodle(b, ea.F, -2.4, 0.7, 1.1, 'sun', C.red); DRAW.doodle(b, ea.F, -1.0, 0.6, 1.0, 'figure', C.navy); DRAW.doodle(b, nh.F, -7.6, 0.7, 1.0, 'house', C.lead); DRAW.scrawl(b, nh.F, 'KIEDY REMONT', 5.4, 1.2, 0.32, C.lead); DRAW.cable(b, we.F, [[we.U(-12), 3.6], [we.U(-3), 3.66], [we.U(8.4), 3.6]], C.black, true);

  // ---- the house: outer walls storey by storey
  const idF = b.nid(), face = WASH.ochre, inner = { c: C.cream }, wood = { c: C.woodL };
  const O = (k, neg) => ({ t: 0.35, y0: k * H, y1: (k + 1) * H, s: ['brick', face], id: idF, ends: '', [neg ? 'neg' : 'pos']: k ? { c: face } : { c: dim(face, 0.93), bands: [{ to: 0.6, c: C.ash }] }, [neg ? 'pos' : 'neg']: { c: k === 2 ? C.white : C.cream } });
  const gl = { glass: true }, op = {}, fl = { flung: 1 };
  const so = [
    [['win', -12.8, 2.0, 0.6, 2.3, { ...gl, c: C.woodD }], ['win', -10.4, 1.7, 0.6, 2.3, { bars: false, c: C.woodD }], ['door', -8.2, 1.25, 2.2, 0, { leaf: [-1, 0, C.green] }], ['arch', -5.0, 3.0, 2.7], ['win', -1.3, 2.1, 0.6, 2.3, { bars: false, c: C.woodD }], ['win', 1.4, 2.3, 0.6, 2.3, { ...gl, c: C.woodD }], ['door', 4.6, 1.25, 2.2, 0, { leaf: [-1, 1, C.wine] }], ['win', 7.2, 1.9, 0.6, 2.3, { ...gl, c: C.woodD }], ['win', 9.4, 1.5, 0.8, 2.3, { bars: false, c: C.woodD }], ['door', 11.5, 1.25, 2.2, 0, { leaf: [-1, 1, C.navy] }]],
    [['win', -12.4, 1.2, 0.95, 2.4, fl], ['win', -9.8, 1.2, 0.95, 2.4, gl], ['win', -6.4, 1.3, 0.95, 2.4, op], ['win', -3.8, 1.2, 0.95, 2.4, gl], ['win', -1.0, 1.1, 0.95, 2.4, gl], ['door', 1.4, 1.3, 2.25, 0, { leaf: [1, 1, C.white], c: C.white }], ['win', 3.6, 1.1, 0.95, 2.4, op], ['win', 6.4, 1.2, 0.95, 2.4, gl], ['win', 8.9, 1.2, 0.95, 2.4, fl], ['win', 11.6, 1.2, 0.95, 2.4, gl]],
    [['win', -12.4, 1.2, 0.95, 2.4, op], ['win', -9.8, 1.2, 0.95, 2.4, fl], ['win', -6.4, 1.3, 0.95, 2.4, gl], ['win', -3.8, 1.2, 0.95, 2.4, op], ['win', -1.0, 1.1, 0.95, 2.4, fl], ['win', 1.4, 1.2, 0.95, 2.4, gl], ['win', 3.7, 1.1, 0.95, 2.4, op], ['win', 6.4, 1.2, 0.95, 2.4, fl], ['win', 8.9, 1.2, 0.95, 2.4, gl], ['win', 11.6, 1.2, 0.95, 2.4, op]]];
  const no = [
    [['win', -12.6, 1.2, 1.0, 2.2, op], ['win', -8.4, 1.4, 1.0, 2.2, gl], ['arch', -5.0, 3.0, 2.7], ['door', 1.6, 1.25, 2.15, 0, { leaf: [-1, 1, C.green] }], ['win', 5.0, 1.4, 1.0, 2.2, op], ['win', 10.4, 1.3, 1.0, 2.2, gl]],
    [['win', -12.2, 1.2, 0.95, 2.4, gl], ['win', -9.0, 1.2, 0.95, 2.4, op], ['win', -4.8, 1.3, 0.95, 2.4, fl], ['win', -1.0, 1.1, -0.9, 0.9, gl], ['win', 4.2, 1.1, 0.95, 2.4, gl], ['door', 6.3, 1.2, 2.15, 0, { leaf: [1, 0, C.slate], c: C.white }], ['win', 10.4, 1.3, 1.2, 2.4, gl]],
    [['win', -12.2, 1.2, 0.95, 2.4, op], ['win', -9.0, 1.2, 0.95, 2.4, gl], ['win', -4.8, 1.3, 0.95, 2.4, gl], ['win', -1.0, 1.1, -0.9, 0.9, gl], ['win', 4.6, 1.2, 0.95, 2.4, op], ['win', 9.6, 1.2, 0.95, 2.4, fl], ['door', 12.35, 1.2, 2.15, 0, { leaf: [1, 0, C.slate], c: C.white }]]];
  const we3 = [[['door', -3.4, 1.2, 2.15, 0, { leaf: [1, 0, C.woodD] }], ['win', 3.2, 1.4, 1.0, 2.2, gl]], [['win', -4.6, 1.2, 0.95, 2.4, gl], ['win', 3.4, 1.2, 0.95, 2.4, op]], [['win', -4.6, 1.2, 0.95, 2.4, fl], ['win', 3.4, 1.2, 0.95, 2.4, gl]]];
  const ea3 = [[['door', -6.4, 1.2, 2.15, 0, { leaf: [-1, 1, C.woodD] }], ['win', 3.4, 1.4, 1.0, 2.2, op]], [['win', -4.4, 1.0, 1.2, 2.4, gl], ['win', 3.4, 1.3, 0.95, 2.4, fl]], [['win', -4.0, 1.2, 0.95, 2.4, op], ['win', 3.4, 1.3, 0.95, 2.4, gl]]];
  for (let k = 0; k < 3; k++) {
    // The half-landing window spans two storeys: its lower part belongs to the wall below.
    const lift = (l) => l.map((q) => (q[3] === -0.9 ? ['win', q[1], q[2], 0, 0.9, gl] : q)), low = k < 2 ? [['hole', -1.0, 1.1, 2.3, 3.2]] : [];
    b.wallX(7.825, -14, 14, { ...O(k, false), open: so[k] }); b.wallX(-7.825, -14, 14, { ...O(k, true), open: lift(no[k]).concat(low) });
    b.wallZ(-13.825, -wz, wz, { ...O(k, true), open: we3[k] }); b.wallZ(13.825, -wz, wz, { ...O(k, false), open: ea3[k] });
    if (low.length) b.glass(-1.0, k * H + 2.3, -7.84, 0.1, k * H + 3.2, -7.81);
  }
  for (const y of [3.2, 6.4]) { const d = 0.1, c = dim(face, 1.05); b.vis(-14 - d, y - 0.12, 8, 14 + d, y + 0.08, 8 + d, c, { under: true }); b.vis(-14 - d, y - 0.12, -8 - d, 14 + d, y + 0.08, -8, c, { under: true }); b.vis(-14 - d, y - 0.12, -8, -14, y + 0.08, 8, c, { under: true }); b.vis(14, y - 0.12, -8, 14 + d, y + 0.08, 8, c, { under: true }); }
  const FS = b.face('S', 0, 0, 8, idF), FN = b.face('N', 0, 0, -8, idF), FW = b.face('W', -14, 0, 0, idF), FE = b.face('E', 14, 0, 0, idF);
  for (const [x0, x1, t, c] of [[-13.2, -6.6, 'KWIATY', C.moss], [-1.6, 6.2, 'BAR MLECZNY', C.wine], [6.9, 13.2, 'KRAWIEC', C.navy]]) { FS.rect(x0, 2.42, x1, 3.0, c, { l: 2 }).rect(x0 + 0.05, 2.47, x1 - 0.05, 2.95, dim(c, 1.15), { l: 3 }).text(t, (x0 + x1) / 2, 2.56, 0.3, C.paper, { mid: true, l: 4, w: 0.045 }); }
  for (const [F, u, v, a, e] of [[FS, -7.6, 5.0, 0.4, 0.35], [FS, 13.4, 8.3, 0.36, 0.4], [FN, 9.6, 5.2, 0.55, 0.4], [FN, -8.2, 8.2, 0.5, 0.35], [FW, 0.6, 1.6, 0.7, 0.5], [FW, -0.4, 5.4, 0.6, 0.4], [FE, 0.8, 1.7, 0.7, 0.45], [FE, -0.6, 7.9, 0.6, 0.4], [FN, 1.2, 1.7, 0.4, 0.45]]) b.scar(F, u, v, a, e);
  for (let i = 0; i < 6; i++) { b.crack(FS, [-10.8, -2.1, 5.8, 10.6, -7.3, 2.9][i], [5.9, 6.1, 5.7, 9.0, 8.9, 9.2][i], 1.2, dim(face, 0.6)); b.crack(FN, [-12, -7, 3.4, 8.8, 11.6, 0.9][i], [2.9, 6.0, 9.0, 3.0, 6.0, 6.2][i], 1.3, dim(face, 0.6)); }
  // The flower shop has given up: boards over its windows. Rain, soot and forty years on the rest.
  b.planks(FS, -12.8, 0.6, 2.0, 1.7, { miss: [3], c: C.woodD }); b.planks(FS, -10.4, 0.6, 1.7, 1.7, { miss: [1, 5], c: C.woodD }); DRAW.notice(b, FS, -8.75, 1.3, 0.34, 0.46, 'memo');
  { const r = b.rng, band = b.kin(idF, 1), SF = b.face('S', 0, 0, 8, band), NF = b.face('N', 0, 0, -8, band); for (const x of [-11.8, -9.2, -5.8, -3.2, -0.4, 4.2, 7.0, 9.6, 12.2]) for (const y of [H + 0.9, H * 2 + 0.9]) if (r.next() < 0.7) { WEAR.streak(b, FS, x + r.range(-0.4, 0.4), y, r.range(0.4, 0.75), 0.3, face); WEAR.streak(b, FN, x + r.range(-0.4, 0.4), y, r.range(0.4, 0.75), 0.3, face); }
    for (const x of [-13.2, -6.0, 6.4, 13.0]) WEAR.damp(b, SF, x, 0, r.range(0.8, 1.4), 0.5, C.ash); for (const x of [-12.4, -9.4, -1.2, 4.0, 8.2, 12.6]) WEAR.damp(b, NF, x, 0, r.range(1.0, 1.8), 0.55, C.ash); for (const [x, y] of [[-13.4, 9.5], [-7.8, 9.5], [2.6, 9.5], [7.9, 9.5], [13.4, 9.5]]) { WEAR.streak(b, FS, x, y, r.range(1.4, 2.8), 0.5, face); WEAR.streak(b, FN, x, y, r.range(1.4, 2.8), 0.5, face); }
    for (const u of [-6.4, 0.6, 6.6]) { WEAR.damp(b, FW, u, 0.6, 1.8, 0.9, dim(face, 0.93)); WEAR.damp(b, FE, -u, 0.6, 1.6, 0.8, dim(face, 0.93)); } DRAW.scrawl(b, FW, 'TU BYŁ OGRÓD', -1.6, 1.0, 0.3, C.wine); DRAW.cable(b, FN, [[-5.6, 3.0], [1.4, 3.05], [6.8, 2.98], [6.8, 5.6]], C.black, true); }
  b.drain(-13.8, 8, 0, 9.6, 'S'); b.drain(13.8, 8, 0, 9.6, 'S'); b.drain(-1.5, -8, 0, 9.6, 'N');
  DRAW.sign(b, FS, -5.6, 1.9, 0.42, 0.42, '7', C.navy); DRAW.sign(b, FN, 5.4, 1.7, 0.9, 0.3, 'PODWÓRZE', C.slate);

  // ---- slabs
  const well = [-1.8, -wz, 0.9, -3.7], f = (x0, z0, x1, z1, kind, o) => b.floor(x0, z0, x1, z1, kind, { t: S, ceil: C.paper, ...o });
  b.y = 0; f(-14, 0, -5, 8, 'checker', { c: C.paper, c2: C.sage, w: 0.54, ceil: false }); f(-14, -8, -5, 0, 'concrete', { ceil: false }); f(-5, -8, -2, 8, 'cobbles', { c: C.grey, ceil: false, dens: 1.4 }); f(-2, -8, 3.5, 0, 'checker', { c: C.cream, c2: C.wine, w: 0.54, ceil: false }); f(-2, 0, 6.5, 8, 'checker', { c: C.paper, c2: C.sky, w: 0.5, ceil: false }); f(3.5, -8, 8.7, 0, 'tiles', { c: C.white, w: 0.5, ceil: false }); f(6.5, 0, 14, 8, 'boards', { c: C.wood, ceil: false }); f(8.7, -8, 14, 0, 'boards', { c: C.woodD, ceil: false });
  b.y = H; f(-wx, 0, -1.9, wz, 'boards', { c: C.wood }); f(-wx, -wz, -6.5, 0, 'boards', { c: C.woodL, dir: 'z' }); f(-6.5, -wz, -1.9, 0, 'checker', { c: C.paper, c2: C.teal, w: 0.54 }); f(-1.9, -wz, 3.5, 0, 'checker', { c: C.cream, c2: C.wine, w: 0.54, holes: [well], edge: C.cream }); f(-1.9, 0, 5.3, wz, 'boards', { c: C.woodL }); f(5.3, 0, wx, wz, 'boards', { c: C.wood, dir: 'z' }); f(3.5, -wz, 8.9, 0, 'checker', { c: C.paper, c2: C.ochre, w: 0.54 }); f(8.9, -wz, wx, 0, 'tiles', { c: C.sky, w: 0.5 });
  b.y = H * 2; f(-wx, -wz, -1.9, wz, 'boards', { c: C.woodL }); f(-1.9, -wz, 3.5, 0, 'checker', { c: C.cream, c2: C.wine, w: 0.54, holes: [well], edge: C.cream }); f(-1.9, 0, 5.3, wz, 'boards', { c: C.wood, dir: 'z' }); f(3.5, -wz, wx, 0, 'boards', { c: C.woodL }); f(5.3, 0, wx, wz, 'boards', { c: C.woodD });
  b.y = H * 3; f(-14, -8, 14, 8, 'concrete', { c: C.slate, holes: [well], edge: C.cream, dens: 0.8 });

  // ---- main stairs, ground to roof
  const st = { s: ['concrete', C.grey], t: 0.25 };
  for (let k = 0; k < 3; k++) {
    const y = k * H; b.y = y;
    b.stairs(-1.8, -5.94, -0.55, -3.7, y, y + 1.6, 'z-', st); b.box(-1.8, y + 1.4, -wz, 0.9, y + 1.6, -5.94, 'concrete', { c: C.grey, under: true }); b.stairs(-0.35, -5.94, 0.9, -3.7, y + 1.6, y + H, 'z+', st);
    b.rail(-0.45, y + 0.19, -3.8, -0.45, y + 1.6, -5.94); b.rail(-0.45, y + 1.6, -5.94, -0.45, y + H, -3.8);
    b.lamp(-0.4, 2.85, -6.6, 'wall', { r: 5.5, i: 0.95 }); b.lamp(1.4, 2.55, -1.9, 'shade', { top: 2.95, r: 6, i: 1.0, shade: C.white });
  }
  b.y = H * 3; b.rail(-1.8, H * 3, -3.73, -0.45, H * 3, -3.73);

  // ---- inner walls. st1/st2 = stair hall paint, w = plain
  const hall = { c: C.cream, bands: [{ to: 1.35, c: C.sage }, { to: 1.42, c: C.moss }] }, W = (neg, pos, open, o = {}) => ({ neg, pos, open, y1: b.y + H - S, ...o }), d = (a, w = 1.2, e) => ['door', a, w, 2.15, 0, e || {}];
  // ground floor
  b.y = 0;
  const pass = { c: C.ochre, bands: [{ to: 0.7, c: C.ash }] }, green = { c: C.mint }, kit = { c: C.paper, bands: [{ to: 1.5, c: C.sky }] }, tail = { c: C.pink }, bar = { c: C.paper, bands: [{ to: 1.2, c: C.straw }, { to: 1.26, c: C.wine }] }, back = { c: C.grey };
  b.wallZ(-5.1, -wz, wz, W(green, pass, [d(-5.4, 1.2, { leaf: [-1, 0, C.woodD] }), d(2.0, 1.2, { leaf: [-1, 0, C.green] })])); b.wallZ(-1.9, -wz, wz, W(pass, hall, [d(-1.7, 1.3, { leaf: [1, 0, C.woodD] })]));
  b.wallX(0, -wx, -5.2, W(back, green, [d(-12.4, 1.2)])); b.wallZ(-9.4, -wz, -0.1, W(back, back, [d(-2.6, 1.2)]));
  b.wallX(0, -1.8, wx, W(hall, bar, [d(1.6, 1.2, { leaf: [-1, 1, C.woodD] }), d(4.4, 1.2, {}), d(10.6, 1.2, {})])); b.wallZ(1.0, -wz, -3.7, W(hall, hall, [])); b.wallZ(3.5, -wz, -0.1, W(hall, kit, [d(-2.7, 1.2)])); b.wallZ(8.7, -wz, -0.1, W(kit, back, [d(-5.0, 1.2)])); b.wallZ(6.5, 0.1, wz, W(bar, tail, [d(1.0, 1.2, {})]));
  // first floor
  b.y = H;
  const liv = { c: C.straw, bands: [{ to: 0.12, c: C.woodD }] }, bed = { c: C.pink, bands: [{ to: 0.12, c: C.woodD }] }, stu = { c: C.sage, bands: [{ to: 0.12, c: C.woodD }] }, blu = { c: C.sky, bands: [{ to: 0.12, c: C.woodD }] }, bath = { c: C.paper, bands: [{ to: 1.6, c: C.teal }] };
  b.wallZ(-1.9, -wz, wz, W(liv, hall, [d(-1.9, 1.2, { leaf: [-1, 0, C.green] }), ['hole', 3.0, 1.35, 0, 2.2]])); b.wallX(0, -wx, -2.0, W(kit, liv, [d(-12.4, 1.2), d(-4.7, 1.2, {})])); b.wallZ(-6.5, -wz, -0.1, W(stu, kit, [d(-3.0, 1.2)])); b.wallZ(-7.9, 0.1, wz, W(bed, liv, [d(5.2, 1.2)]));
  b.wallX(0, -1.8, wx, W(hall, blu, [d(0.2, 1.2, { leaf: [1, 1, C.wine] }), d(10.0, 1.2)])); b.wallZ(1.0, -wz, -3.7, W(hall, bath, [])); b.wallX(-3.7, 1.1, 3.4, W(bath, hall, [d(1.6, 1.1, {})])); b.wallZ(3.5, -wz, -0.1, W(hall, kit, [d(-2.2, 1.2, { leaf: [1, 0, C.navy] })])); b.wallZ(8.9, -wz, -0.1, W(kit, bath, [d(-3.0, 1.2)])); b.wallZ(5.3, 0.1, wz, W(blu, bed, [d(1.2, 1.2)]));
  // second floor: the west side is one big studio, the east side is being renovated
  b.y = H * 2;
  const art = { c: C.white }, raw = { c: C.grey, bands: [{ to: 0.9, c: C.brick }] };
  b.wallZ(-1.9, -wz, wz, W(art, hall, [d(-1.9, 1.2, { leaf: [-1, 0, C.teal] }), d(4.6, 1.2)])); b.wallX(0, -1.8, wx, W(hall, blu, [d(1.2, 1.2, { leaf: [1, 1, C.ochre] }), ['hole', 7.4, 1.6, 0, 2.3]])); b.wallZ(1.0, -wz, -3.7, W(hall, hall, [])); b.wallX(-3.7, 1.1, 3.4, W(hall, hall, [])); b.wallZ(3.5, -wz, -0.1, W(hall, raw, [d(-2.2, 1.2)])); b.wallZ(5.3, 0.1, wz, W(blu, raw, [['hole', 4.4, 1.5, 0, 2.2]])); b.wallZ(9.4, -wz, -0.1, W(raw, raw, [['hole', -3.6, 1.4, 0, 2.3]]));
  b.wallX(1.4, -9.6, -6.4, { s: ['plaster', C.white], y1: b.y + H - S });
  for (const [dir, z] of [['S', 0.1], ['N', -0.1]]) { const F = b.face(dir, 0, H * 2, z); b.bricks(F, dir === 'S' ? 6 : -13, 0.1, dir === 'S' ? 13 : -6, 2.6, 9, C.brick, [[dir === 'S' ? 7.1 : -9.3, 0, dir === 'S' ? 9.3 : -7.1, 2.6]]); }

  // ---- what a hundred years leave on the walls
  {
    const at = (k, dir, x, z) => b.face(dir, x, k * H, z), pw = at(0, 'E', -5.0, 0), pe = at(0, 'W', -2.0, 0);
    DRAW.meters(b, pe, 4.4, 1.25, 5); b.pipe([[-4.86, 2.78, -7.6], [-4.86, 2.78, 7.6]], 0.055, C.ash); b.pipe([[-2.14, 2.62, -7.6], [-2.14, 2.62, -2.4], [-2.14, 1.1, -2.4]], 0.04, C.slate);
    b.scar(pw, 0.5, 1.5, 0.55, 0.36); b.scar(pw, -6.1, 1.2, 0.45, 0.3); b.scar(pe, -6.4, 1.45, 0.5, 0.35); b.scar(pe, 6.9, 1.0, 0.4, 0.3);
    pe.text('KOCHAM ZOSIĘ', -5.5, 1.5, 0.17, C.wine, { w: 0.02 }); DRAW.doodle(b, pw, 1.9, 0.75, 0.8, 'cat', C.navy); DRAW.doodle(b, pw, -1.1, 0.8, 0.55, 'heart', C.red); DRAW.poster(b, pw, -5.1, 1.0, 0.8, 1.1, ['ZBIÓRKA', 'ZŁOMU'], C.teal);
    DRAW.fitting(b, pe, 6.6, 1.7, 'fuse'); DRAW.fitting(b, pw, 3.6, 1.8, 'gas'); DRAW.cable(b, pe, [[-7.4, 2.4], [-1.4, 2.36], [4.2, 2.42]], C.black); DRAW.runs(b, pw, -4.0, 2.7, 1.0, 1.3); WEAR.soot(b, pw, 5.6, 0.7, 0.8, 1.6, C.ochre); DRAW.scrawl(b, pw, 'CIEMNO', 6.0, 1.9, 0.24, C.lead); b.wires(-3.9, 4.9, 0.7, 3, 2.95);
    for (let k = 0; k < 3; k++) { const F = at(k, 'E', -1.8, 0), E = at(k, 'W', 0.9, 0); DRAW.cable(b, F, [[4.2, 2.5], [7.4, 2.44]], C.black); DRAW.mould(b, E, -6.9, 2.6, 0.4, 14); DRAW.runs(b, F, 5.0, 2.9, 0.7, 1.1); } DRAW.fitting(b, at(0, 'N', 0, -0.1), 1.4, 1.75, 'fuse'); DRAW.fitting(b, at(1, 'N', 0, -0.1), -1.65, 1.4, 'bell'); DRAW.fitting(b, at(2, 'N', 0, -0.1), -2.65, 1.4, 'bell');
    // Stair hall: which floor is it, notices, damp.
    ['0', 'I', 'II'].forEach((t, k) => { const F = at(k, 'N', 0, -0.1); F.ell(-3.0, 1.95, 0.27, 0.27, C.moss, { l: 2, n: 16 }).text(t, -3.0, 1.82, 0.26, C.paper, { mid: true, l: 4, w: 0.036 }); if (!k) b.scar(at(k, 'E', 1.1, 0), 5.3, 1.8, 0.5, 0.34); b.scar(at(k, 'W', 0.9, 0), -6.6, 2.0, 0.42, 0.3); });
    DRAW.board(b, at(0, 'N', 0, -0.1), -1.35, 1.3, 1.25, 0.8); b.crack(at(1, 'E', -1.8, 0), 0.9, 2.7, 1.1, C.ash); b.crack(at(2, 'E', -1.8, 0), 6.4, 2.6, 1.2, C.ash);
    // Tiles over the sinks and round the baths.
    const tl = (k, dir, x, z, u0, u1, v1, n, c) => b.bricks(at(k, dir, x, z), u0, 0.1, u1, v1, n, c, [], 0.2, 0.2);
    tl(0, 'S', 0, -wz, 3.8, 8.5, 1.5, 7, C.sky); tl(0, 'E', 3.6, 0, 0.3, 7.4, 1.5, 6, C.sky); tl(1, 'S', 0, -wz, 1.2, 3.3, 1.6, 4, C.teal); tl(1, 'W', 3.4, 0, -7.4, -3.9, 1.6, 4, C.teal); tl(1, 'S', 0, -wz, 9.2, 13.5, 1.6, 6, C.teal); tl(1, 'W', wx, 0, -7.4, -0.3, 1.6, 8, C.teal); tl(1, 'E', 9.0, 0, 0.3, 7.4, 1.6, 6, C.teal); tl(1, 'S', 0, -wz, -6.3, -2.1, 1.5, 5, C.sky);
  }

  // ---- ground floor furniture
  b.y = 0;
  // Flower shop and its store.
  b.put('counter', -7.0, 3.9, 270, { w: 2.2, c: C.green }); for (const [x, z, h, q] of [[-12.9, 6.6, 1.3, 1], [-12.2, 7.1, 1.0], [-10.6, 7.1, 0.9], [-13.0, 1.0, 1.5, 1], [-9.6, 0.7, 1.1], [-5.8, 7.1, 1.2, 1]]) b.put('plant', x, z, 0, { h, big: q, pot: q ? C.tile : C.teal, c: q ? C.green : C.sage }); b.put('planter', -11.4, 4.0, 0, { w: 2.4, d: 1.0, h: 0.95 }); b.put('shelf', -8.2, 0.35, 0, { w: 1.6, h: 1.8, kind: 'jars', c: C.woodL }); b.put('planter', -10.0, 2.2, 90, { w: 1.1, d: 0.5, h: 0.6 });
  b.put('shelf', -11.6, -7.4, 0, { w: 1.7, h: 1.9, kind: 'boxes' }); b.put('sacks', -10.2, -7.2, 0, { n: 3, c: C.earth }); b.put('crate', -10.3, -5.2, 0, { w: 1.0, h: 1.05, d: 1.0 }); b.put('barrel', -13.2, -5.4, 0, { c: C.green }); b.put('crate', -8.6, -0.8, 0, { w: 1.0, h: 0.95, d: 0.9, mark: 'CEBULKI' }); b.put('workbench', -7.2, -7.2, 0, { w: 1.7 }); b.put('carton', -5.8, -6.6, 0, { w: 0.7, h: 0.6, d: 0.8 }); b.put('ladder', -9.24, -4.6, 90, { h: 2.4, lean: 0.55 });
  b.lamp(-9.4, 2.4, 4.0, 'dish', { top: 2.95, r: 7, i: 1.05, shade: C.green }); b.lamp(-11.6, 2.45, -4.0, 'bulb', { top: 2.95, r: 6, i: 0.9 }); b.lamp(-7.2, 2.45, -4.0, 'bulb', { top: 2.95, r: 6, i: 0.9 }); b.lamp(-3.5, 2.5, 0, 'shade', { top: 2.95, r: 8, i: 0.9 });
  b.put('bin', -4.6, -1.2, 0, { c: C.slate }); b.put('bin', -4.6, -0.55, 0, { c: C.teal }); b.at(-2.35, 0, 5.6, 0, () => b.put('bicycle', 0, 0, 0, { deco: true, c: C.red })); b.put('crate', -2.5, 3.0, 0, { w: 0.9, h: 1.0, d: 0.9 }); DRAW.sign(b, b.face('W', -2.0, 0, 0), 2.2, 1.7, 1.2, 0.3, 'NIE STAWIAĆ', C.red);
  // Milk bar: tables, counter, tiles.
  b.put('counter', 3.4, 1.5, 0, { w: 3.0, c: C.wine, glass: true }); for (const [x, z] of [[-0.6, 2.3], [-0.6, 5.7], [2.4, 5.9]]) { b.put('table', x, z, 0, { w: 0.9, d: 0.9, cloth: C.paper, set: true }); b.put('chair', x, z - 0.75, 0); b.put('chair', x, z + 0.75, 180); } b.put('fridge', 6.1, 0.45, 0); b.at(3.9, 0, 6.9, 20, () => b.put('plant', 0, 0, 0, { deco: true, h: 0.9 }));
  const menu = b.face('S', 0, 0, 0.1); menu.rect(2.9, 1.45, 4.2, 2.35, C.woodD, { l: 2 }).rect(2.95, 1.5, 4.15, 2.3, C.moss, { l: 3 }); ['ZUPA 3', 'PIEROGI 7', 'KOMPOT 1'].forEach((t, i) => menu.text(t, 3.08, 2.08 - i * 0.24, 0.13, C.paper, { l: 4 }));
  b.lamp(0.6, 2.4, 4.2, 'dish', { top: 2.95, r: 6.5, i: 1.05, shade: C.wine }); b.lamp(4.4, 2.4, 3.4, 'dish', { top: 2.95, r: 6, i: 1.0, shade: C.wine });
  // Kitchen behind it.
  b.put('stove', 4.2, -7.3, 0); b.put('sink', 6.9, -7.3, 0, { w: 1.6 }); b.put('table', 6.1, -4.0, 0, { w: 1.6, d: 0.9, c: C.white, set: true }); b.put('shelf', 8.4, -2.6, 270, { w: 1.6, h: 1.9, kind: 'jars' }); b.put('fridge', 3.95, -0.5, 90, { c: C.sky }); b.put('sacks', 8.0, -6.0, 90, { n: 2 }); b.lamp(6.1, 2.5, -3.8, 'tube', { top: 2.95, r: 6.5, i: 1.05 });
  // Tailor and his store.
  b.put('mannequin', 7.4, 6.9, 20); b.put('mannequin', 10.0, 6.8, 0, { c: C.teal }); b.put('desk', 9.0, 2.6, 0, { stuff: 'type', w: 1.6 }); b.put('chair', 9.0, 1.8, 0); b.put('counter', 11.6, 3.6, 0, { w: 1.9, c: C.navy }); b.put('shelf', 13.4, 1.9, 270, { w: 1.8, h: 2.0, kind: 'boxes', c: C.woodD }); b.rug(8.0, 4.2, 10.4, 6.1, C.navy, C.straw); b.put('wardrobe', 7.0, 4.7, 90, { w: 1.3, c: C.woodD });
  b.put('shelf', 12.2, -7.4, 0, { w: 1.8, h: 1.9, kind: 'mix' }); b.put('crate', 9.5, -7.1, 0, { w: 1.0, h: 1.0, d: 1.0 }); b.put('crate', 11.4, -3.6, 0, { w: 1.1, h: 1.1, d: 1.0, mark: 'GUZIKI' }); b.put('carton', 12.5, -3.5, 0, { w: 0.8, h: 0.6, d: 0.7 }); b.put('barrel', 13.2, -0.6, 0, { c: C.ochre }); b.put('trunk', 9.3, -0.6, 0);
  b.lamp(9.2, 2.35, 2.9, 'dish', { top: 2.95, r: 6.5, i: 1.05, shade: C.navy }); b.lamp(11.8, 2.4, 5.6, 'shade', { top: 2.95, r: 5.5, i: 0.8 }); b.lamp(11.2, 2.45, -4.6, 'bulb', { top: 2.95, r: 6, i: 0.95 });
  // Stair hall.
  const hf = b.face('W', 3.4, 0, 0); for (let i = 0; i < 8; i++) hf.rect(-1.2 + (i % 4) * 0.27 - 0.1, 1.2 + Math.floor(i / 4) * 0.3, -0.96 + (i % 4) * 0.27 - 0.1, 1.46 + Math.floor(i / 4) * 0.3, C.slate, { l: 2 }).line([[-1.24 + (i % 4) * 0.27, 1.38 + Math.floor(i / 4) * 0.3], [-1.12 + (i % 4) * 0.27, 1.38 + Math.floor(i / 4) * 0.3]], 0.012, C.black, { l: 3 }); b.put('pram', 2.9, -7.0, 180); b.put('crate', 0.4, -0.7, 0, { w: 0.9, h: 0.95, d: 0.8 });

  // ---- first floor furniture
  b.y = H;
  b.put('stove', -6.0, -5.0, 90); b.put('sink', -3.2, -7.3, 0, { w: 1.4 }); b.put('table', -4.2, -4.6, 0, { cloth: C.red, set: true }); b.put('chair', -5.1, -4.6, 90); b.put('fridge', -2.4, -4.2, 270); b.lamp(-4.2, 2.1, -4.4, 'dish', { top: 2.95, r: 6, i: 1.0, shade: C.red });
  b.put('shelf', -13.3, -5.8, 90, { w: 1.9, h: 2.1, kind: 'books' }); b.put('shelf', -10.2, -7.45, 0, { w: 1.5, h: 2.1, kind: 'books' }); b.put('desk', -8.6, -4.4, 180, { stuff: 'type' }); b.put('chair', -8.6, -5.1, 0); b.put('piano', -9.2, -0.5, 180); b.rug(-12.2, -5.0, -9.8, -2.0, C.wine, C.straw); b.put('sofa', -13.0, -2.5, 90, { w: 1.1, c: C.ochre }); b.lamp(-9.9, 2.2, -3.8, 'dish', { top: 2.95, r: 6.5, i: 1.0, shade: C.green });
  b.put('bed', -12.6, 3.6, 90, { c: C.violet }); b.put('wardrobe', -8.4, 1.6, 270, { w: 1.5 }); b.put('dresser', -10.4, 0.42, 0, { c: C.white }); b.put('plant', -13.2, 7.1, 0, { h: 1.0 }); b.rug(-11.2, 3.0, -9.2, 6.0, C.navy, C.pink); b.put('trunk', -10.9, 7.1, 180); b.lamp(-10.6, 2.2, 3.8, 'dish', { top: 2.95, r: 6.5, i: 0.95, shade: C.violet });
  b.put('sofa', -4.8, 4.2, 180, { c: C.sage }); b.model('tvOld', -5.2, 0.5, 180, { core: 'tv' }); b.put('tilestove', -2.4, 7.2, 180); b.rug(-6.8, 1.4, -3.4, 3.6, C.red, C.cream); b.put('shelf', -7.55, 2.6, 90, { w: 1.6, h: 1.9, kind: 'mix' }); b.put('table', -5.9, 6.3, 0, { w: 1.3, cloth: C.paper, set: true }); b.lamp(-4.9, 2.15, 3.8, 'dish', { top: 2.95, r: 7, i: 1.05, shade: C.ochre });
  b.put('bathtub', 2.9, -6.6, 0); b.put('basin', 1.4, -7.3, 0); b.put('toilet', 1.5, -5.6, 90); b.lamp(2.2, 2.4, -5.6, 'bulb', { top: 2.95, r: 4.5, i: 0.9 });
  b.put('sofa', 3.7, 2.2, 270, { w: 1.9, c: C.blue }); b.put('table', 0.4, 2.6, 0, { w: 0.9, set: true }); b.put('dresser', -1.5, 1.6, 90, { c: C.woodD }); b.put('crate', -0.9, 5.7, 0, { w: 1.0, h: 0.95, d: 0.9 }); b.rug(0.2, 4.2, 3.0, 6.4, C.teal, C.cream); b.put('shelf', 4.95, 6.0, 270, { w: 1.6, h: 1.9, kind: 'books' }); b.lamp(1.8, 2.15, 4.0, 'dish', { top: 2.95, r: 7, i: 1.05, shade: C.teal });
  b.put('stove', 4.0, -5.6, 90); b.put('sink', 4.5, -3.8, 90, { w: 1.2, c: C.ochre }); b.put('table', 7.4, -3.6, 0, { cloth: C.straw, set: true }); b.put('chair', 7.4, -2.9, 180); b.put('fridge', 8.5, -7.2, 270); b.lamp(6.4, 2.2, -4.0, 'dish', { top: 2.95, r: 6.5, i: 1.0, shade: C.orange });
  b.put('bathtub', 13.2, -6.6, 0); b.put('washer', 9.4, -7.2, 0); b.put('basin', 11.6, -7.35, 0); b.put('toilet', 13.2, -4.4, 270); { const id = b.box(10.0, H, -4.7, 12.0, H + 1.4, -4.55, 'tile', { c: C.sky }); b.vis(9.97, H + 1.4, -4.73, 12.03, H + 1.44, -4.52, C.white, { under: true }); b.bricks(b.face('S', 0, H, -4.55, id), 10.05, 0.02, 11.95, 1.38, 7, C.teal, [], 0.2, 0.2); b.bricks(b.face('N', 0, H, -4.7, id), -11.95, 0.02, -10.05, 1.38, 7, C.teal, [], 0.2, 0.2); } b.lamp(11.2, 2.4, -3.4, 'bulb', { top: 2.95, r: 5.5, i: 1.0 });
  b.put('bed', 12.5, 4.2, 270, { c: C.red }); b.put('wardrobe', 7.6, 0.45, 0, { w: 1.8, c: C.wood }); b.put('tilestove', 12.9, 0.6, 0, { c: C.navy }); b.put('desk', 6.0, 6.0, 90); b.put('crate', 9.2, 4.4, 0, { w: 1.0, h: 1.0, d: 1.0 }); b.rug(9.8, 2.6, 11.4, 5.8, C.green, C.straw); b.lamp(9.4, 2.15, 3.4, 'dish', { top: 2.95, r: 7, i: 1.05, shade: C.wine });
  const pics = [[b.face('S', 0, H, 0.1), -9.0, 1.35, 0.55, 0.7, 1], [b.face('S', 0, H, 0.1), 3.2, 1.3, 0.9, 0.65, 0], [b.face('E', -1.8, H, 0), -5.6, 1.3, 0.6, 0.8, 2], [b.face('N', 0, H, -0.1), 7.3, 1.3, 0.8, 0.6, 0], [b.face('W', -2.0, H, 0), 1.2, 1.35, 0.6, 0.75, 1], [b.face('S', 0, H, 0.1), 6.0, 1.3, 0.5, 0.65, 2], [b.face('E', 5.4, H, 0), -4.4, 1.35, 0.7, 0.55, 0], [b.face('W', 8.8, H, 0), -5.4, 1.35, 0.5, 0.6, 2]]; for (const [F, u, v, w, h, k] of pics) DRAW.frame(b, F, u, v, w, h, k);

  // ---- second floor furniture
  b.litter(3.8, 0.4, 13.2, 7.2, 10, 'paper', H * 2); b.litter(3.8, -7.4, 13.2, -0.4, 26, 'plaster', H * 2); b.rubble(9.0, -6.2, 0.6, C.sand, H * 2); b.rubble(12.4, 6.6, 0.55, C.sand, H * 2);
  b.y = H * 2;
  const easel = (x, z, r, c) => b.at(x, b.y, z, r, () => { b.hull(-0.43, 0.7, 0, 0.43, 1.58, 0.09); b.bar(0, 0, -0.45, 0, 1.8, -0.05, 0.05); for (const s of [-1, 1]) b.bar(s * 0.38, 0, 0.25, s * 0.08, 1.85, -0.05, 0.05); for (const s of [-1, 1]) b.beam(s * 0.38, 0, 0.25, s * 0.08, 1.85, -0.05, 0.04, 0.04, C.woodD); b.beam(0, 0, -0.45, 0, 1.8, -0.05, 0.04, 0.04, C.woodD); b.box(-0.45, 0.75, 0.02, 0.45, 1.55, 0.07, 'wood', { c: C.paper, walk: false, under: true }); b.at(0, 0, 0, 0, () => DRAW.doodle(b, b.face('S', -0.35, 0.8, 0.072), 0, 0, 0.7, c, C.navy)); });
  easel(-10.4, -4.6, 30 - 30, 'flower'); easel(-5.6, 3.4, 90, 'cat'); easel(-11.6, 4.6, 0, 'house'); b.put('mannequin', -7.6, -5.0, 0); b.put('table', -7.0, -2.4, 0, { w: 1.8, d: 0.9, c: C.woodL, set: true }); b.put('sofa', -12.9, 0.2, 90, { c: C.rose }); b.put('shelf', -13.3, -6.2, 90, { w: 1.7, h: 2.0, kind: 'jars' }); b.put('crate', -4.0, -6.6, 0, { w: 1.1, h: 1.0, d: 1.0 }); b.put('crate', -2.9, -4.4, 0, { w: 0.9, h: 1.0, d: 0.9 }); b.put('plant', -13.1, 7.0, 0, { h: 1.6, big: true }); b.put('piano', -8.0, 1.85, 0); b.put('crate', -3.0, 1.2, 0, { w: 1, h: 1.05, d: 1 }); b.put('trunk', -6.0, 7.1, 180, { c: C.teal }); b.rug(-12.6, 1.8, -9.9, 4.2, C.violet, C.straw);
  for (const [x, z] of [[-9.7, -2.6], [-5.4, -4.6]]) post(b, x, z, b.y, b.y + H - S, 0.24, C.wood);
  const af = b.face('S', 0, H * 2, -wz); DRAW.poster(b, af, -7.4, 1.0, 0.9, 1.25, ['WYSTAWA'], C.orange); DRAW.doodle(b, b.face('S', 0, H * 2, 1.5), -9.3, 0.6, 1.3, 'sun', C.red); DRAW.doodle(b, b.face('N', 0, H * 2, 1.3), 6.7, 0.5, 1.4, 'figure', C.navy); DRAW.doodle(b, b.face('N', 0, H * 2, 1.3), 8.0, 0.5, 1.3, 'flower', C.green);
  b.lamp(-10.6, 2.35, -3.4, 'shade', { top: 2.95, r: 7, i: 0.95, shade: C.teal }); b.lamp(-5.2, 2.35, -2.0, 'shade', { top: 2.95, r: 7, i: 0.95, shade: C.teal }); b.lamp(-8.0, 2.35, 4.8, 'shade', { top: 2.95, r: 7.5, i: 0.95, shade: C.teal });
  b.put('bed', -0.9, 6.6, 90, { w: 1.0, d: 1.8, c: C.green }); b.put('desk', 4.6, 3.6, 270); b.put('wardrobe', 3.4, 0.45, 0, { w: 1.3 }); b.put('crate', 2.0, 4.2, 0, { w: 0.9, h: 0.95, d: 0.9 }); b.rug(0.0, 1.0, 2.6, 3.2, C.wine, C.cream); b.lamp(1.8, 2.15, 3.6, 'dish', { top: 2.95, r: 7, i: 1.0, shade: C.green });
  b.put('pallet', 6.0, -6.6, 0, { w: 1.2, d: 0.9, h: 1.0, kind: 'bricks' }); b.put('sacks', 4.4, -4.4, 90, { n: 2, c: C.grey }); b.put('workbench', 7.2, -3.6, 90, { w: 1.6 }); b.put('barrel', 8.7, -0.7, 0, { c: C.red }); b.put('ladder', 11.0, -7.3, 180, { h: 2.6, lean: -0.7 }); b.put('crate', 11.0, -2.0, 0, { w: 1.0, h: 1.05, d: 1.0 }); b.put('sacks', 13.0, -3.0, 90, { n: 2, c: C.grey }); b.put('pallet', 7.0, 3.0, 90, { w: 1.2, d: 0.9, h: 1.05, kind: 'bricks' }); b.put('barrel', 6.1, 7.0, 0, { c: C.teal }); b.put('crate', 10.6, 4.9, 0, { w: 1.1, h: 1.0, d: 1.0, mark: 'CEMENT' }); b.put('sacks', 12.8, 1.2, 0, { n: 3 }); b.put('ladder', 9.4, 7.35, 180, { h: 2.5, lean: 0.6 });
  b.lamp(6.4, 2.3, -4.6, 'bulb', { top: 2.95, r: 6, i: 0.95 }); b.lamp(11.6, 2.3, -4.6, 'bulb', { top: 2.95, r: 6, i: 0.95 }); b.lamp(9.2, 2.3, 3.6, 'bulb', { top: 2.95, r: 7.5, i: 1.0 });

  // ---- balcony, fire escape, roof
  b.floor(-0.6, 8, 4.4, 9.5, 'tiles', { y: H, t: 0.18, c: C.grey, w: 0.5, ceil: C.grey, edges: 'EWS' }); b.rail(-0.57, H, 9.46, 4.37, H, 9.46); b.rail(-0.57, H, 8.02, -0.57, H, 9.46); b.rail(4.37, H, 8.02, 4.37, H, 9.46); b.y = H; b.put('planter', 0.4, 9.15, 0, { w: 1.2, d: 0.4, h: 0.45 }); b.put('stool', 3.7, 8.6, 0);
  for (const x of [-0.4, 4.2]) b.beam(x, H - 0.8, 8.02, x, H - 0.18, 9.1, 0.12, 0.12, C.iron);
  const fe = { s: ['metal', C.slate], t: 0.12 }, plat = (x0, x1, z0, z1, y) => b.box(x0, y - 0.1, z0, x1, y, z1, 'metal', { c: C.slate, under: true });
  b.stairs(7.7, -10.5, 12.2, -9.3, 0, H, 'x-', fe); plat(6.1, 7.7, -10.5, -8, H); b.stairs(7.7, -9.2, 12.2, -8.02, H, H * 2, 'x+', fe); plat(12.2, 13.8, -10.5, -8, H * 2); b.stairs(7.7, -10.5, 12.2, -9.3, H * 2, H * 3, 'x-', fe); plat(6.1, 7.7, -10.5, -8, H * 3);
  const rl = (...q) => b.rail(...q, 'pipe', { c: C.wine, top: C.wine }); rl(12.1, 0.19, -10.47, 7.7, H, -10.47); rl(12.1, 0.19, -9.33, 7.7, H, -9.33); rl(7.7, H, -10.47, 6.13, H, -10.47); rl(6.13, H, -10.47, 6.13, H, -8.02); rl(7.75, H + 0.19, -9.17, 12.2, H * 2, -9.17); rl(12.2, H * 2, -10.47, 13.77, H * 2, -10.47); rl(13.77, H * 2, -10.47, 13.77, H * 2, -8.02); rl(12.1, H * 2 + 0.19, -10.47, 7.7, H * 3, -10.47); rl(12.1, H * 2 + 0.19, -9.33, 7.7, H * 3, -9.33); rl(7.7, H * 3, -10.47, 6.13, H * 3, -10.47); rl(6.13, H * 3, -10.47, 6.13, H * 3, -8.02); rl(7.67, H * 3, -9.3, 7.67, H * 3, -8.02);
  for (const [x, z] of [[6.2, -10.4], [13.7, -10.4]]) b.box(x - 0.05, 0, z - 0.05, x + 0.05, x < 10 ? H * 3 - 0.1 : H * 2 - 0.1, z + 0.05, 'metal');
  b.y = H * 3; const R = H * 3, par = { t: 0.3, y0: R, y1: R + 1.0, s: ['brick', face], cap: C.ash, id: idF };
  b.wallX(7.85, -14, 14, par); b.wallZ(-13.85, -8, 7.7, par); b.wallZ(13.85, -8, 7.7, par); b.wallX(-7.85, -13.7, 6.2, par); b.wallX(-7.85, 7.6, 13.7, par);
  for (const [x0, x1, z0, z1] of [[-14.35, 14.35, 8, 8.35], [-14.35, 14.35, -8.35, -8]]) b.vis(x0, R - 0.25, z0, x1, R - 0.02, z1, C.white, { under: true });
  DRAW.roofSign(b, 0, R + 1.0, 7.86, 'BAR MLECZNY', 1.3, C.red);
  b.put('lantern', -1.6, 2.1, 0); b.put('lantern', 4.4, -2.0, 90, { w: 2.6 });
  b.put('tyres', 10.6, -5.8, 0, { n: 3 }); b.model('tvOld', 11.7, -5.7, 160, { core: 'tv' }); b.rubble(11.2, -6.7, 0.5); WEAR.litter(b, 9.6, -6.6, 2, R); WEAR.leaves(b, -13, 5.6, 13, 7.5, 40, R); WEAR.leaves(b, -13, -7.4, -6, -5.8, 20, R); { const F = b.face('U', 0, R, 0); for (const [x, z, u, v] of [[-8.2, -3.6, 0.9, 0.5], [2.4, 4.4, 0.7, 0.4], [8.8, 1.0, 0.8, 0.45]]) F.poly(b._blot(x, -z, u, v, 11), C.sky, { l: 2 }).line([[x - u * 0.4, -z], [x + u * 0.3, -z + 0.08]], 0.014, C.paper, { l: 3 }); }
  // Stair head on the roof.
  const hut = { y1: R + 2.45, s: ['plaster', C.sand], neg: { c: C.sand }, pos: { c: C.sand } }; b.wallZ(-1.9, -7.7, -2.2, { ...hut, pos: hall }); b.wallZ(1.0, -7.7, -2.2, { ...hut, neg: hall }); b.wallX(-2.3, -1.8, 0.9, { ...hut, neg: hall, open: [d(-0.5, 1.2, { leaf: [1, 1, C.slate] })] }); b.box(-2.2, R + 2.45, -8.05, 1.3, R + 2.6, -1.9, 'concrete', { c: C.slate, under: true }); b.lamp(-0.4, 2.15, -4.8, 'bulb', { top: 2.45, r: 5, i: 0.95 });
  for (const [x, z, w, q, h] of [[-9.0, 1.2, 1.9, 0.9, 1.9], [5.2, 1.0, 1.7, 0.9, 1.8], [10.8, 3.4, 0.9, 1.7, 1.9], [-5.6, -5.0, 0.9, 1.5, 1.8]]) { b.put('chimney', x, z, 0, { w, d: q, h, door: false }); b.vis(x - w / 2 - 0.08, R + h, z - q / 2 - 0.08, x + w / 2 + 0.08, R + h + 0.1, z + q / 2 + 0.08, C.ash, { under: true }); for (let i = 0; i < 3; i++) { const k = (i - 1) * 0.5; b.tube(x + (w > q ? k : 0), R + h + 0.1, z + (w > q ? 0 : k), x + (w > q ? k : 0), R + h + 0.4, z + (w > q ? 0 : k), 0.1, C.tile, { n: 8 }); } }
  b.box(-12.8, R, -5.6, -10.4, R + 1.05, -4.2, 'metal', { c: C.white }); b.glass(-12.7, R + 1.08, -5.5, -10.5, R + 1.08, -4.3, { solid: false }); b.box(2.6, R, -6.6, 4.2, R + 1.1, -5.6, 'metal', { c: C.ash }); for (let i = 0; i < 4; i++) b.face('S', 2.6, R, -5.6).rect(0.15, 0.2 + i * 0.2, 1.45, 0.3 + i * 0.2, C.slate); b.box(-4.2, R, 4.4, -2.4, R + 1.0, 5.2, 'wood', { c: C.wood }); b.put('crate', 1.8, 5.6, 0, { w: 1.1, h: 1.05, d: 1.1 }); b.put('barrel', 8.0, 6.4, 0, { c: C.blue }); b.put('crate', 9.2, -3.6, 0, { w: 1.4, h: 1.0, d: 0.9 }); b.put('sofa', -7.4, 6.6, 180, { w: 1.0, c: C.earth });
  for (const [x, z, r] of [[-12.6, 6.0, 20], [3.0, 6.6, 60], [13.0, -3.0, 100]]) b.at(x, R, z, r, () => { b.put('aerial', 0, 0, 0, { h: 3, deco: true }); }); b.washing(-12.6, 5.9, -6.0, 3.2, 2.2, [['sheet', 1.4, 1.6, 1.4, C.paper, C.straw], ['shirt', 3.6, 0.6, 0.65, C.red], ['trousers', 4.6, 0.42, 0.95, C.navy], ['sock', 5.4, 0.12, 0.3, C.green]].filter((q) => q[0] !== 'sheet')); b.box(-12.65, R, 5.85, -12.55, R + 2.3, 5.95, 'metal'); b.box(-6.05, R, 3.15, -5.95, R + 2.3, 3.25, 'metal');
  for (const [x, z, r] of [[-3.4, 4.8, 10], [-3.0, 4.7, 190], [2.9, -6.1, 60]]) b.at(x, R + (z > 0 ? 1.0 : 1.1), z, r, () => b.put('pigeon', 0, 0, 0, { deco: true }));

  // ---- street
  b.y = 0;
  b.put('car', -10.8, 13.4, 90, { c: C.red }); b.put('car', 9.4, 12.2, 270, { c: C.teal, flat: true }); b.put('truck', -1.4, 15.0, 90, { c: C.navy, word: 'MEBLE' });
  // Advertising pillar, kiosk, bus stop.
  b.cyl(5.6, 13.6, 0, 2.7, 0.62, ['concrete', C.paper], { n: 18 }); b.tube(5.6, 2.7, 13.6, 5.6, 2.85, 13.6, 0.75, C.slate, { n: 18 }); b.tube(5.6, 2.85, 13.6, 5.6, 3.35, 13.6, 0.7, C.green, { n: 18, r1: 0.06 }); b.tube(5.6, 0, 13.6, 5.6, 0.35, 13.6, 0.68, C.ash, { n: 18 }); for (const [dir, x, z, t, c] of [['N', 5.6, 12.96, 'TEATR', C.red], ['S', 5.6, 14.24, 'CYRK', C.violet], ['W', 4.96, 13.6, 'BOKS', C.navy], ['E', 6.24, 13.6, 'JAZZ', C.orange]]) DRAW.poster(b, b.face(dir, x, 0, z), -0.26, 0.9, 0.52, 1.2, [t], c);
  b.box(14.6, 0, 13.2, 17.4, 2.5, 15.4, 'metal', { c: C.green }); b.box(14.3, 2.5, 12.7, 17.7, 2.65, 15.7, 'metal', { c: C.moss, under: true }); const kf = b.face('N', 17.4, 0, 13.2); kf.rect(0.3, 1.0, 2.5, 2.1, C.glass).rect(1.1, 1.0, 1.7, 1.5, C.black, { l: 2 }).text('KIOSK', 1.4, 2.18, 0.22, C.paper, { mid: true, w: 0.035 }); for (let i = 0; i < 5; i++) kf.rect(0.36 + i * 0.42, 1.62, 0.7 + i * 0.42, 2.02, [C.red, C.straw, C.sky, C.pink, C.paper][i], { l: 2 }); b.vis(15.0, 0.92, 12.95, 17.0, 1.0, 13.2, C.woodL, { under: true }); const kw = b.face('W', 14.6, 0, 13.2); kw.rect(0.4, 1.0, 1.8, 2.1, C.glass); DRAW.poster(b, kw, 0.5, 1.05, 0.55, 0.8, ['PRASA'], C.slate); b.planks(kf, 0.34, 1.02, 0.72, 1.06, { c: C.woodD });
  b.box(-17.9, 0, 9.9, -17.8, 2.4, 10.0, 'metal'); b.box(-15.1, 0, 9.9, -15.0, 2.4, 10.0, 'metal'); b.box(-18.1, 2.4, 8.7, -14.8, 2.5, 10.3, 'metal', { c: C.slate, under: true }); b.box(-17.9, 0.25, 8.75, -15.0, 2.2, 8.8, 'glass', { solid: false, c: C.sky, under: true }); b.col(-17.9, 0, 8.72, -15.0, 2.3, 8.82, 'glass'); b.model('bench', -16.4, 9.2, 180, { core: 'bench', w: 1.7 }); DRAW.sign(b, b.face('S', 0, 0, 8.805), -17.5, 1.5, 1.4, 0.4, 'LINIA 4', C.straw, C.lead);
  for (const [x, z] of [[-13.2, 10.8], [-0.9, 10.8], [12.6, 10.6], [19.2, 11.4]]) b.put('tree', x, z, 0, { h: 3.7, r: 0.15, spread: 1.15 }); b.put('bench', 10.2, 9.3, 180); b.put('planter', -9.0, 10.6, 0, { w: 2.2, d: 0.6, h: 0.95 }); b.put('planter', 4.0, 10.7, 0, { w: 2.0, d: 0.6, h: 0.95 }); b.put('easel', 6.9, 8.9, 0, { word: 'ZUPA 3' }); b.put('crate', -12.2, 8.6, 0, { w: 0.8, h: 0.55, d: 0.7 }); b.put('crate', -11.2, 8.65, 0, { w: 0.9, h: 0.7, d: 0.7 }); b.put('carton', -11.25, 8.65, 12, { y: 0.7, w: 0.5, h: 0.3, d: 0.4, open: true, deco: true }); b.put('pallet', -6.4, 15.8, 0, { w: 1.3, d: 1.0, h: 1.1, kind: 'box' }); b.put('pallet', 11.4, 16.4, 0, { w: 1.3, d: 1.0, h: 1.05, kind: 'bricks' }); b.put('bin', 7.6, 10.3, 0); b.put('barrel', -19.6, 16.6, 0, { c: C.red }); b.put('barrel', -19.0, 17.2, 0, { c: C.blue }); b.put('crate', -19.6, 12.6, 0, { w: 1.2, h: 1.1, d: 1.2 }); b.put('crate', 19.6, 16.8, 0, { w: 1.1, h: 1.1, d: 1.1 });
  const road = b.face('U', 0, 0, 0); for (let i = 0; i < 9; i++) road.rect(-18.6 + i * 4.4, -14.35, -16.8 + i * 4.4, -14.2, C.paper, { l: 2 }); for (let i = 0; i < 5; i++) road.rect(-4.9 + i * 0.68, -17.6, -4.5 + i * 0.68, -10.8, C.paper, { l: 2 });
  // Street lamps.
  for (const [x, z] of [[-6.4, 10.2], [7.2, 11.0]]) { b.cyl(x, z, 0, 3.9, 0.06, 'metal', { n: 8 }); b.tube(x, 3.9, z, x, 4.3, z, 0.16, C.light, { n: 8, r1: 0.22 }); b.tube(x, 4.3, z, x, 4.5, z, 0.27, C.iron, { n: 8, r1: 0.04 }); b.tube(x, 0, z, x, 0.5, z, 0.12, C.iron, { n: 8, r1: 0.07 }); }

  // ---- yard at the back, garden to the west, car park to the east
  b.box(-12.4, 0, -14.6, -8.2, 2.3, -14.45, 'wood', { c: C.wood }); b.box(-12.4, 0, -11.75, -10.9, 2.3, -11.6, 'wood', { c: C.wood }); b.box(-9.6, 0, -11.75, -8.2, 2.3, -11.6, 'wood', { c: C.wood }); b.box(-12.4, 0, -14.45, -12.25, 2.3, -11.75, 'wood', { c: C.wood }); b.box(-8.35, 0, -14.45, -8.2, 2.3, -13.6, 'wood', { c: C.wood }); b.box(-8.35, 0, -12.4, -8.2, 2.3, -11.75, 'wood', { c: C.wood }); b.box(-12.7, 2.3, -14.9, -7.9, 2.45, -11.3, 'wood', { c: C.slate, under: true });
  for (const [dir, x, z, w] of [['S', -12.4, -11.6, 1.5], ['S', -9.6, -11.6, 1.4], ['W', -12.4, -14.6, 3.0], ['E', -8.2, -11.6, 0.8], ['N', -8.2, -14.6, 4.2]]) { const F = b.face(dir, x, 0, z); for (let u = 0.2; u < w; u += 0.2) F.line([[u, 0.02], [u, 2.28]], 0.014, C.woodD); }
  b.put('shelf', -10.4, -14.2, 0, { w: 1.8, h: 1.7, kind: 'boxes' }); b.put('crate', -11.7, -12.4, 0, { w: 0.9, h: 0.95, d: 0.9 }); b.at(-9.1, 0, -13.5, 20, () => b.put('bicycle', 0, 0, 0, { deco: true, c: C.green })); b.lamp(-10.3, 1.95, -13.0, 'bulb', { top: 2.3, r: 4.5, i: 0.9 }); DRAW.sign(b, b.face('S', -9.6, 0, -11.6), 0.2, 1.6, 1.0, 0.3, 'SZOPA', C.straw, C.lead);
  b.put('trzepak', -3.4, -12.6, 0, { rug: C.navy }); b.put('tree', 1.6, -12.4, 0, { h: 4.2, r: 0.24, spread: 1.9, c: C.moss }); b.model('bench', 1.6, -13.4, 0, { core: 'bench', w: 1.7 }); b.put('dumpster', 4.2, -16.2, 0); b.put('dumpster', 5.8, -16.2, 0, { c: C.blue }); b.put('bin', 7.0, -16.4, 0); b.put('car', 16.6, -12.6, 0, { c: C.violet }); b.put('pallet', 10.4, -14.2, 0, { w: 1.4, d: 1.0, h: 1.1, kind: 'bricks' }); b.put('sacks', -5.6, -16.2, 0, { n: 3 }); b.put('crate', -6.4, -9.2, 0, { w: 1.1, h: 1.1, d: 1.1 }); b.put('barrel', 4.8, -8.9, 0, { c: C.teal }); b.put('crate', 13.2, -16.0, 0, { w: 1.2, h: 1.1, d: 1.1 }); b.put('crate', 19.8, -16.0, 0, { w: 1.2, h: 1.2, d: 1.2 });
  for (const [x, z, u, v] of [[-8.6, 14.9, 1.3, 0.6], [4.6, 16.6, 1.0, 0.5], [16.2, 11.6, 0.9, 0.5], [-1.0, -14.6, 1.1, 0.6], [9.0, -12.4, 0.9, 0.5], [-13.4, -10.6, 0.9, 0.5], [17.4, 2.8, 1.0, 0.6]]) WEAR.puddle(b, x, z, u, v, 0, C.ash); WEAR.leaves(b, -20.6, 8.6, 20.6, 17.8, 90); WEAR.leaves(b, -7.8, -16.6, 8.8, -10.8, 50); WEAR.leaves(b, -20.6, -5.8, -14.4, 5.2, 40);
  WEAR.litter(b, 5.0, -15.2, 4); WEAR.litter(b, 8.0, 16.9, 3); WEAR.litter(b, 19.4, 4.4, 3); b.rubble(-15.4, 6.6, 0.6); b.rubble(20.0, -9.4, 0.6); b.rubble(-19.8, -16.0, 0.5); b.litter(-4.6, -7.2, -2.4, 7.2, 12, 'paper');
  // Water pump.
  b.cyl(-0.9, -10.8, 0, 1.15, 0.11, 'metal', { c: C.green, n: 8 }); b.tube(-0.9, 1.15, -10.8, -0.9, 1.3, -10.8, 0.14, C.moss, { n: 8, r1: 0.03 }); b.beam(-0.9, 0.95, -10.8, -0.5, 1.35, -10.8, 0.035, 0.035, C.iron); b.beam(-0.9, 0.8, -10.8, -0.9, 0.72, -10.45, 0.06, 0.06, C.iron); b.tube(-0.9, 0, -10.35, -0.9, 0.28, -10.35, 0.13, C.ash, { n: 10, r1: 0.16, c2: C.sky });
  // Garden: beds, cabbages, a frame of glass, low walls to slide behind.
  const gwall = { t: 0.25, y1: 1.05, s: ['brick', C.brick], cap: C.ash }; b.wallX(-6.4, -18.6, -14, gwall); b.wallX(5.6, -21, -16.4, gwall); b.bricks(b.face('S', 0, 0, -6.275), -18.4, 0.05, -14.1, 0.98, 6); b.bricks(b.face('N', 0, 0, -6.525), 14.1, 0.05, 18.4, 0.98, 6); b.bricks(b.face('N', 0, 0, 5.475), 16.5, 0.05, 20.9, 0.98, 6); b.bricks(b.face('S', 0, 0, 5.725), -20.9, 0.05, -16.5, 0.98, 6);
  for (const [x, z] of [[-17.4, -2.6], [-17.4, 0.0]]) { b.box(x - 1.3, 0, z - 0.6, x + 1.3, 0.22, z + 0.6, 'dirt', { c: C.woodD, top: C.earth }); for (let i = 0; i < 5; i++) { b.ball(x - 1.0 + i * 0.5, 0.3, z + (i & 1 ? 0.2 : -0.2), 0.15, i & 1 ? C.sage : C.green, { n: 7, m: 4, bump: 0.3 }); } }
  b.box(-20.4, 0, 1.6, -18.0, 1.0, 3.0, 'wood', { c: C.white }); b.glass(-20.35, 1.06, 1.65, -18.05, 1.06, 2.95, { solid: false }); b.put('tree', -18.4, -10.2, 0, { h: 3.4, r: 0.18, spread: 1.5, c: C.green }); b.put('bush', -14.6, 3.2, 0, { r: 0.45 }); b.put('bush', -20.4, -4.6, 0, { r: 0.6 }); b.put('crate', -15.0, -1.0, 0, { w: 1.0, h: 1.0, d: 1.0 }); b.put('barrel', -14.5, -7.4, 0, { c: C.blue }); b.put('bench', -20.6, -0.8, 90); b.put('crate', -19.8, -13.6, 0, { w: 1.2, h: 1.1, d: 1.2 });
  // East side: garages with a passage, a wall with an arch.
  b.wallX(-6.8, 14, 21, { t: 0.3, y1: 3.1, s: ['brick', C.brick], cap: C.ash, open: [['arch', 16.8, 1.9, 2.5]] }); b.bricks(b.face('S', 0, 0, -6.65), 14.2, 0.1, 20.8, 2.9, 12, C.brick, [[16.4, 0, 19, 3.1]]); b.bricks(b.face('N', 0, 0, -6.95), -20.8, 0.1, -14.2, 2.9, 12, C.brick, [[-19, 0, -16.4, 3.1]]);
  b.put('car', 18.8, 0.4, 180, { c: C.ochre }); b.put('tyres', 15.0, 1.2, 0, { n: 5 }); b.put('tyres', 15.6, 1.7, 0, { n: 3 }); b.put('dumpster', 20.2, 5.8, 270, { c: C.red }); b.put('pallet', 16.2, 5.8, 0, { w: 1.4, d: 1.0, h: 1.1, kind: 'box' }); b.put('barrel', 20.4, -5.9, 0, { c: C.straw }); b.put('crate', 15.0, -3.6, 0, { w: 1.1, h: 1.1, d: 1.1 });
  for (const [x, z] of [[-3.0, -9.4], [3.2, 9.6], [-8.4, 12.2]]) b.at(x, 0, z, x * 50, () => b.put('pigeon', 0, 0, 0, { deco: true })); b.put('cat', 3.6, -9.0, 160);
  for (const q of [[-wx, 0, -wz, wx, 2.95, wz], [-wx, 3.2, -wz, wx, 6.15, wz], [-wx, 6.4, -wz, wx, 9.35, wz], [-1.8, 9.6, -wz, 0.9, 12.0, -2.4], [-12.2, 0, -14.4, -8.4, 2.3, -11.8]]) b.indoor(...q);

  b.duel([[11.4, 0, 6.8, 10.4, 2.9], [-8.6, 0, 8.9, -4.7, 9.9], [1.9, 3.2, 5.3, -1.6, 3.3], [-4.2, 6.4, -2.2, -7, -5]]);
  b.duel([[-3.7, 0, 5.8, -3.7, 9.8], [5.3, 3.2, -3.7, 6.3, -7.6], [-4.7, 6.4, 0.3, -8.6, -0.7], [12.4, 0, -5.7, 8.5, -4.7]]);
  b.duel([[-6.7, 9.6, -5.2, -10.2, -3.2], [-4.2, 6.4, -0.6, -5.2, 3.3], [7.8, 0, 4.3, 8.8, 8.2], [8.9, 0, -8.6, 8.9, -12.6]]);
  b.spawns('a', [[-19.6, 0, -15.8, -17, -14], [-15.6, 0, -15.6, -12, -16], [-19.4, 0, -8.0, -16, -8], [-14.8, 0, -10.0, -12, -9.6], [-19.8, 0, -11.6, -16, -10], [-6.8, 0, -15.0, -4, -14]]);
  b.spawns('b', [[19.6, 0, 7.6, 17, 8], [18.6, 0, 12.0, 14, 11.6], [12.4, 0, 14.4, 9, 15], [15.6, 0, 8.4, 12, 9.4], [19.6, 0, 3.6, 17, 3], [16.0, 0, 16.6, 13, 16]]);
  b.spawns('ffa', [[-19.8, 0, 7.2, -17, 7.2], [19.6, 0, 7.6, 17, 8], [-19.6, 0, -15.8, -17, -14], [18.4, 0, -15.6, 16, -15], [-12.6, 3.2, 6.4, -9, 5.8], [12.6, 6.4, 6.2, 9, 5], [-7.6, 0, -3.0, -6, -5], [6.2, 0, -15.0, 8, -13], [-3.2, 6.4, 6.2, -4, 3], [6.6, 3.2, -6.2, 6, -3], [11.0, 0, 1.8, 10, 4], [-12.4, 9.6, -2.6, -10, 0], [12.4, 9.6, 0.4, 9, 0], [-18.4, 0, 14.8, -15, 14.6]]);
  b.pois([[-3.5, 0, 0], [0.6, 0, -2.4], [2.6, 0, 3.4], [-9.6, 0, 5.8], [9.2, 0, 5.2], [-10.6, 0, -3.4], [11.0, 0, -5.6], [1.6, 3.2, -2.2], [-4.6, 3.2, 5.2], [1.9, 3.2, 8.7], [10.4, 3.2, 6.4], [6.4, 3.2, -2.0], [-8.4, 6.4, -4.0], [-4.2, 6.4, 4.2], [8.4, 6.4, 5.0], [0.8, 6.4, 5.6], [2.4, 9.6, 2.6], [-7.0, 9.6, 0.4], [9.0, 9.6, 0.6], [2.0, 0, 12.6], [-14.6, 0, 14.8], [11.8, 0, 9.6], [-1.8, 0, -14.6], [12.6, 0, -12.2], [-16.0, 0, 2.6], [17.6, 0, -3.6]]);
}

// ---------------------------------------------------------------------------------------- 4. Drukarnia

function drukarnia(b) {
  const D = b.data;
  D.bounds = { min: [-22.4, -1.5, -16.4], max: [22.4, 8.4, 19.6] };
  b.env({ sun: { dir: [-0.36, 0.74, 0.56], strength: 0.85 }, ambient: 0.58 });
  const U = 3.4, T = 6.8;

  // ---- floors
  b.floor(-22, -16, 4, 7.2, 'concrete', { c: C.grey, ceil: false, t: 0.3, dens: 1.2 }); b.floor(4, -16, 22, 7.2, 'tiles', { c: C.cream, c2: C.sage, w: 0.6, ceil: false, t: 0.3 }); b.floor(8, 7.2, 22, 19, 'concrete', { c: C.ash, ceil: false, t: 0.3 });
  b.floor(-22, 7.2, 8, 10, 'concrete', { c: C.sand, ceil: false, t: 0.3, edges: 'S', edge: C.ash }); b.box(-22, -1.2, 9.6, 8, -0.3, 10, 'concrete', { c: C.ash, skip: 'N' });
  b.y = -1; b.floor(-22, 10, 8, 19, 'cobbles', { c: C.ash, ceil: false, t: 0.3 }); b.y = 0;
  for (let x = -21.6; x < 7.6; x += 0.8) b.vis(x, -0.12, 10.0, x + 0.4, -0.02, 10.025, C.straw, { under: true });

  // ---- shell
  const brick = C.brick, idO = b.nid(), out = { c: brick }, inn = { c: C.white, bands: [{ to: 1.4, c: C.teal }, { to: 1.48, c: C.navy }] }, off = { c: C.cream, bands: [{ to: 1.1, c: C.sage }, { to: 1.16, c: C.moss }] }, dep = { c: C.white, bands: [{ to: 0.35, c: C.slate }] };
  const big = { glass: true, c: C.slate }, wN = [-20.4, -16.4, -12.4, -8.4, -4.4, -0.4].map((x) => ['win', x, 2.8, 3.6, 5.8, big]);
  b.wallX(-16.2, -22.4, 4, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, pos: inn, neg: out, open: wN }); b.wallZ(-22.2, -16, 7.2, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, pos: inn, neg: out, open: [-13.6, -9.6, -5.6, -1.6, 2.4].map((z) => ['win', z, 2.8, 3.6, 5.8, big]) });
  b.wallX(7.0, -22, 8, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, neg: inn, pos: out, open: [['hole', -18.6, 2.6, 0, 2.8], ['win', -14.6, 2.2, 1.0, 2.3, { c: C.slate, bars: false }], ['hole', -11.0, 2.6, 0, 2.8], ['win', -6.8, 2.2, 1.0, 2.3, big], ['hole', -2.8, 2.6, 0, 2.8], ['door', 5.6, 1.3, 2.15, 0, { leaf: [1, 0, C.iron], c: C.slate }]] });
  b.wallX(-16.2, 4, 22.4, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, pos: off, neg: out, open: [['win', 5.4, 1.6, 1.1, 2.4, big], ['win', 8.6, 1.6, 1.1, 2.4, big], ['win', 18.6, 1.6, 1.1, 2.4, big]] }); b.wallZ(22.2, -16, 19, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, neg: off, pos: out, open: [['win', -13.6, 1.6, 4.5, 5.8, big], ['win', -8.2, 1.6, 1.1, 2.4, big], ['win', 4.6, 1.6, 1.1, 2.4, big], ['win', 11.6, 2.0, 3.0, 4.2, big], ['win', 15.4, 2.0, 3.0, 4.2, big]] });
  b.wallX(7.0, 8, 22, { t: 0.4, y1: T + 0.6, s: ['brick', brick], id: idO, neg: off, pos: dep, open: [['door', 11.0, 1.4, 2.2, 0, { c: C.slate }], ['door', 17.6, 1.4, 2.2, 0, { c: C.slate }]] });
  // Yard walls: the depot, the street wall with a closed gate, a house next door.
  b.wallZ(8.1, 7.2, 19, { t: 0.3, y0: -1.2, y1: 5.2, s: ['brick', brick], neg: out, pos: { c: C.white, bands: [{ to: 1.5, c: C.slate }] }, open: [['hole', 7.9, 1.6, 1.2, 3.5], ['win', 11.4, 2.0, 2.2, 3.4, { bars: false, c: C.slate }], ['win', 15.2, 2.0, 2.2, 3.4, { ...big }]] });
  b.wallX(19.2, 8, 22.4, { t: 0.4, y1: 5.2, s: ['brick', brick], neg: dep, pos: out, open: [['win', 10.4, 2.2, 2.6, 4.2, big], ['win', 17.4, 2.2, 2.6, 4.2, big]] });
  const nb = tenement(b, 'N', 19, -22, 8, { y0: -1.2, y1: 8.4, c: WASH.rose, floors: [3.2, 5.9], cols: [-20, -17, -14, -11, -8, -5, -2, 1, 4, 6.6], strips: [2.5], scars: 5 }), wb = tenement(b, 'E', -22, 7.2, 19, { y0: -1.2, y1: 8.4, c: WASH.straw, floors: [3.2, 5.9], cols: [9, 12, 15, 17.8], scars: 2 });
  nb.F.rect(8.0, -1, 12.6, 2.3, C.iron).rect(8.1, -0.95, 10.25, 2.2, C.teal, { l: 2 }).rect(10.35, -0.95, 12.5, 2.2, C.teal, { l: 2 }); for (let i = 0; i < 10; i++) nb.F.line([[8.3 + i * 0.44, -0.9], [8.3 + i * 0.44, 2.15]], 0.016, C.navy, { l: 3 }); nb.F.text('WJAZD', 10.3, 1.4, 0.36, C.paper, { mid: true, l: 4, w: 0.05 });
  DRAW.poster(b, nb.F, 1.2, -0.2, 1.1, 1.5, ['ŚWIEŻE', 'GAZETY'], C.red); DRAW.poster(b, nb.F, 2.5, -0.1, 0.9, 1.3, ['PRACA'], C.navy); DRAW.doodle(b, nb.F, -3.4, -0.6, 1.2, 'cat', C.lead); DRAW.doodle(b, wb.F, wb.U(14.4), -0.6, 1.2, 'house', C.lead);
  const FO = b.face('S', 0, 0, 7.2, idO), FD = b.face('W', 7.95, 0, 0); FO.rect(-15.0, 4.3, -2.2, 5.9, C.paper, { l: 2 }).text('DRUKARNIA', -8.6, 4.62, 0.95, C.navy, { mid: true, l: 3, w: 0.13 }); b.bricks(FO, -21.6, 0.1, 7.6, 3.6, 30, brick, [[-19, 0, -15.6, 3.1], [-15, 0.8, -12.1, 2.6], [-11.4, 0, -8, 3.1], [-7.2, 0.8, -4.3, 2.6], [-3.2, 0, 0.2, 3.1], [5.2, 0, 7.4, 2.6]]); b.bricks(FD, 7.6, -0.9, 18.6, 4.8, 22, brick, [[7.6, -1, 9.9, 2.6], [11, 0.8, 13.8, 2.6], [14.9, 0.8, 17.6, 2.6]]); DRAW.sign(b, FD, 9.95, 1.6, 1.2, 0.36, 'MAGAZYN', C.slate);
  for (const [x, n] of [[-17.3, 1], [-9.7, 2], [-1.5, 3]]) { FO.text('RAMPA ' + n, x, 2.98, 0.24, C.paper, { mid: true, w: 0.034 }); b.vis(x - 1.4, 2.8, 7.18, x + 1.4, 2.98, 7.36, C.slate, { under: true }); }
  // Roof over the yard edge of the ramp.
  b.box(-22, 3.75, 7.2, 8, 3.87, 9.9, 'metal', { c: C.slate, under: true }); for (const x of [-21, -13.4, -5.6, 2.6]) { b.box(x - 0.08, 0, 9.66, x + 0.08, 3.75, 9.82, 'metal'); b.beam(x, 3.1, 9.74, x, 3.75, 8.9, 0.07, 0.07, C.iron); }

  // ---- saw-tooth light over the hall: slab with long strips of glass
  const strips = [[-20.6, -13.4, -3.0, -11.6], [-20.6, -7.4, -3.0, -5.6], [-20.6, -1.4, -3.0, 0.4], [-20.6, 4.0, -3.0, 5.4]];
  b.floor(-22.4, -16.4, 4, 7.2, 'plain', { y: T + 0.6, t: 0.25, c: C.slate, ceil: C.white, holes: strips, dens: 0 }); b.floor(4, -16.4, 22.4, 7.2, 'plain', { y: T + 0.6, t: 0.25, c: C.slate, ceil: C.paper, dens: 0 }); b.floor(8, 7.2, 22.4, 19.4, 'plain', { y: 5.4, t: 0.2, c: C.slate, ceil: C.white, dens: 0, holes: [[10, 11, 20, 12.2], [10, 14.6, 20, 15.8]] });
  for (const h of strips) { for (let i = 0; i < 5; i++) { const x = h[0] + 0.9 + i * 3.52; b.shaft([[x, T + 0.4, h[3]], [x + 1.65, T + 0.4, h[3]], [x + 1.65, T + 0.4, h[1]], [x, T + 0.4, h[1]]], 0.55); } b.glass(h[0], T + 0.45, h[1], h[2], T + 0.45, h[3], { solid: false }); b.fence(h[0], T + 0.35, h[1], h[2], T + 0.6, h[3]); for (let x = h[0] + 1.76; x < h[2] - 0.2; x += 1.76) b.vis(x - 0.03, T + 0.38, h[1], x + 0.03, T + 0.5, h[3], C.white, { under: true }); }
  for (const z of [11, 14.6]) { b.glass(10, 5.3, z, 20, 5.3, z + 1.2, { solid: false }); b.fence(10, 5.2, z, 20, 5.4, z + 1.2); }
  // Steel trusses on columns.
  for (const x of [-16.6, -10.4, -4.2]) {
    for (const z of [-9.4, 0.8]) { b.box(x - 0.14, 0, z - 0.14, x + 0.14, T + 0.35, z + 0.14, 'metal', { c: C.sage }); b.vis(x - 0.24, 0, z - 0.24, x + 0.24, 0.14, z + 0.24, C.ash); for (let i = 0; i < 4; i++) b.vis(x - 0.146, 0.5 + i * 0.28, z - 0.146, x + 0.146, 0.64 + i * 0.28, z + 0.146, i & 1 ? C.black : C.straw); }
    b.beam(x, 5.5, -16, x, 5.5, 6.8, 0.1, 0.12, C.sage); b.beam(x, 6.45, -16, x, 6.45, 6.8, 0.1, 0.12, C.sage); for (let z = -15.4, i = 0; z < 6; z += 1.45, i++) b.beam(x, i & 1 ? 6.4 : 5.55, z, x, i & 1 ? 5.55 : 6.4, z + 1.45, 0.05, 0.05, C.sage);
  }

  // ---- machine hall
  b.put('press', -14.2, -5.2, 0); b.put('press', -8.6, -12.6, 0, { c: C.blue }); b.put('press', -12.2, 3.6, 180, { c: C.ochre });
  const mark = b.face('U', 0, 0, 0); for (const z of [-7.35, -2.7]) mark.rect(-20.6, -z, 1.0, -z + 0.09, C.straw); for (const x of [-19.4, -1.4]) mark.rect(x, -4.6, x + 0.09, 14.8, C.straw); for (const [x, z] of [[-4.6, -5.0], [-17.8, -0.6]]) { mark.poly(b._blot(x, -z, 0.8, 0.5, 11), C.slate).line([[x - 0.3, -z], [x + 0.2, -z + 0.08]], 0.014, C.paper, { l: 3 }); }
  b.put('paperroll', -18.95, -15.25, 0); b.put('paperroll', -17.75, -15.3, 0); b.put('paperroll', -18.4, -14.2, 0); b.put('paperlog', -16.4, -14.2, 90); b.put('paperlog', -15.2, -14.2, 90, { c: C.cream }); b.put('pallet', -18.9, -9.6, 0, { w: 1.4, d: 1.0, h: 1.1 }); b.put('pallet', -7.4, -5.0, 90, { w: 1.4, d: 1.0, h: 1.1 }); b.put('pallet', -5.6, -7.0, 0, { w: 1.3, d: 1.0, h: 0.8, c: C.cream }); b.put('pallet', -18.4, 1.6, 0, { w: 1.4, d: 1.0, h: 1.1, c: C.pink }); b.put('pallet', -6.2, 1.6, 90, { w: 1.3, d: 1.0, h: 1.1 }); b.put('pallet', -3.0, -13.4, 0, { w: 1.4, d: 1.0, h: 1.15 }); b.put('paperroll', -2.0, -1.6, 0); b.put('paperroll', -0.8, -1.9, 0); b.put('paperroll', -5.2, 4.8, 0);
  b.put('barrel', -21.4, -6.4, 0, { c: C.black }); b.put('barrel', -21.4, -5.7, 0, { c: C.wine }); b.put('barrel', -20.8, -6.05, 0, { c: C.navy }); b.put('workbench', -21.5, -2.4, 90, { w: 2.0 }); b.at(-21.97, 1.15, -2.4, 90, () => b.put('toolwall', 0, 0, 0)); b.put('shelf', -21.6, 4.8, 90, { w: 2.0, h: 2.0, kind: 'jars' }); b.put('crate', -8.2, 5.9, 0, { w: 1.1, h: 1.1, d: 1.1, mark: 'FARBA' }); b.put('crate', -0.4, 5.9, 0, { w: 1.1, h: 1.1, d: 1.0 }); b.put('workbench', -13.0, -15.55, 0, { w: 2.0 }); b.put('crate', 0.4, -5.6, 0, { w: 1.0, h: 1.05, d: 1.1 });
  const hw = b.face('S', 0, 0, -16); hw.text('CISZA I PORZĄDEK', -12.0, 2.4, 0.42, C.navy, { mid: true, w: 0.055 }); DRAW.poster(b, hw, -5.6, 1.6, 0.9, 1.25, ['UWAGA', 'WAŁKI!'], C.red); DRAW.poster(b, hw, -19.0, 1.6, 0.9, 1.25, ['MYJ RĘCE'], C.teal); const wf = b.face('E', -22, 0, 0); DRAW.poster(b, wf, 8.2, 1.6, 0.9, 1.3, ['NORMA', '120%'], C.orange); wf.text('HALA A', 11.6, 2.5, 0.5, C.navy, { w: 0.06 });
  b.pipe([[-21.7, 3.1, -15.7], [3.6, 3.1, -15.7], [3.6, 3.1, -14]], 0.09, C.ash); b.pipe([[-21.7, 6.0, -15.6], [-21.7, 6.0, 6.6], [3.0, 6.0, 6.6]], 0.16, C.sky); for (const x of [-18, -12, -6, 0]) b.vis(x - 0.2, 5.72, 6.44, x + 0.2, 5.86, 6.76, C.ash, { under: true });
  // What dripped, leaked and blew in since the last shift.
  for (const x of [-20.4, -16.4, -12.4, -8.4, -4.4, -0.4]) { DRAW.runs(b, hw, x + 0.3, 3.55, 2.2, 1.6); WEAR.soot(b, hw, x + 1.4, 5.85, 2.4, 0.9, C.white); } for (const z of [-13.6, -9.6, -5.6, -1.6, 2.4]) DRAW.runs(b, wf, -z - 2.5, 3.55, 2.2, 1.4); DRAW.mould(b, hw, 2.6, 5.4, 0.9, 30); DRAW.mould(b, wf, -5.8, 6.4, 0.9, 30);
  for (const [x, z, u, v] of [[-9.6, -10.6, 0.8, 0.5], [-16.6, 5.4, 0.7, 0.5], [-3.2, 2.8, 0.9, 0.5], [-1.4, -8.6, 0.6, 0.4], [-19.6, -8.0, 0.6, 0.4]]) mark.poly(b._blot(x, -z, u, v, 11), [0.36, 0.36, 0.38], { l: 1.4 }).poly(b._blot(x + 0.1, -z, u * 0.6, v * 0.6, 9), [0.28, 0.28, 0.31], { l: 2.2 }); WEAR.puddle(b, -4.8, -10.9, 0.9, 0.6, 0, C.grey); WEAR.puddle(b, -13.0, 0.6, 0.8, 0.5, 0, C.grey);
  b.litter(-21, -15, 3, 6, 60, 'paper'); b.litter(4.6, -15, 21, 6, 40, 'paper'); b.rubble(2.4, -14.6, 0.55); b.rubble(-20.8, 2.6, 0.5); DRAW.scrawl(b, FO, 'ZAMKNIĘTE NA ZAWSZE', -13.2, 3.3, 0.42, C.wine); DRAW.runs(b, FO, -14.6, 4.3, 12, 0.8);
  // A clock everyone can see from the floor.
  hw.ell(-0.6, 4.6, 0, 0, C.paper); b.at(-2.0, 0, -15.98, 0, () => { b.tube(0, 3.05, 0, 0, 3.05, 0.1, 0.42, C.iron, { n: 20 }); const c = b.face('S', 0, 3.05, 0.1); c.ell(0, 0, 0.37, 0.37, C.paper, { n: 20 }).line([[0, 0], [0.13, 0.19]], 0.03, C.black, { l: 3 }).line([[0, 0], [-0.05, 0.3]], 0.02, C.black, { l: 3 }); for (let i = 0; i < 12; i++) c.line([[Math.cos(i * 0.5236) * 0.3, Math.sin(i * 0.5236) * 0.3], [Math.cos(i * 0.5236) * 0.35, Math.sin(i * 0.5236) * 0.35]], 0.016, C.black, { l: 2 }); });
  b.h = 5; for (const [x, z] of [[-17.6, -10.6], [-7.6, -9.6], [-14.2, -2.0], [-6.6, -2.8], [-17.2, 5.4], [-7.4, 4.4], [-0.8, -11.4], [-0.8, 3.4]]) b.lamp(x, 4.1, z, 'dish', { top: 5.45, r: 8.5, i: 0.85, color: COLD, shade: C.navy }); b.h = 3;

  // ---- gallery and catwalk at 3.4 m
  const grid = { s: ['metal', C.slate] };
  b.floor(1.2, -16, 4, 1.8, 'boards', { y: U, t: 0.2, c: C.wood, dir: 'z', ceil: C.woodL, edges: 'WS', edge: C.iron }); b.stairs(2.55, 1.8, 3.87, 6.6, 0, U, 'z-', { ...grid, t: 0.2, riser: 0.2 }); b.rail(2.58, 0.2, 6.5, 2.58, U, 1.8, 'pipe'); b.rail(3.85, 0.2, 6.5, 3.85, U, 1.8, 'pipe'); b.rail(1.23, U, -8.4, 1.23, U, -16, 'pipe'); b.rail(1.23, U, 1.77, 1.23, U, -6.9, 'pipe'); b.rail(1.23, U, 1.77, 2.5, U, 1.77, 'pipe');
  for (const z of [-15.6, -10.8, -3.6, 1.4]) { b.box(1.24, 0, z - 0.09, 1.42, U - 0.2, z + 0.09, 'metal', { c: C.sage }); b.beam(1.33, U - 0.85, z, 1.95, U - 0.2, z, 0.08, 0.08, C.sage); }
  b.box(-20.4, U - 0.1, -8.4, 1.2, U, -6.95, 'metal', { c: C.slate, top: C.ash, under: true }); const cw = b.face('U', 0, U, 0); for (let x = -20; x < 1; x += 0.9) cw.line([[x, 7.0], [x, 8.35]], 0.016, C.iron); b.rail(-20.4, U, -8.37, 1.2, U, -8.37, 'pipe', { c: C.straw, top: C.straw }); b.rail(-20.4, U, -6.98, 1.2, U, -6.98, 'pipe', { c: C.straw, top: C.straw }); for (const x of [-16.6, -10.4, -4.2]) { b.beam(x, 5.5, -8.35, x, U, -8.35, 0.05, 0.05, C.sage); b.beam(x, 5.5, -7.0, x, U, -7.0, 0.05, 0.05, C.sage); }
  b.box(-22, U - 0.1, -8.4, -20.4, U, -6.95, 'metal', { c: C.slate, top: C.ash, under: true }); b.stairs(-21.95, -13.16, -20.6, -8.4, 0, U, 'z+', { ...grid, t: 0.2, riser: 0.2 }); b.rail(-20.63, 0.2, -13.06, -20.63, U, -8.4, 'pipe'); b.rail(-22, U, -6.98, -20.4, U, -6.98, 'pipe', { c: C.straw, top: C.straw });

  // ---- ground floor rooms, east
  const W = (neg, pos, open, o = {}) => ({ neg, pos, open, y1: b.y + 3.2, ...o }), d = (a, w = 1.3, e) => ['door', a, w, 2.15, 0, e || {}], room = { c: C.paper, bands: [{ to: 1.1, c: C.sky }, { to: 1.16, c: C.blue }] }, dark = { c: C.rose }, cant = { c: C.paper, bands: [{ to: 1.3, c: C.straw }, { to: 1.36, c: C.ochre }] };
  b.wallZ(4.0, -16, 6.8, { ...W(inn, off, [d(-13.6, 1.5), d(-5.8, 1.4), d(-1.6, 1.4, { leaf: [1, 0, C.teal] }), ['win', 1.6, 1.8, 1.05, 2.2, { bars: false, c: C.slate }]]), t: 0.25, y1: 3.2 });
  b.wallX(-6.1, 4.125, 22, W(room, off, [d(9.6, 1.3, { leaf: [-1, 0, C.wood] }), d(15.2, 1.2, { leaf: [-1, 0, C.black] }), d(19.0, 1.2, { leaf: [-1, 0, C.wood] })])); b.wallX(-3.9, 4.125, 20.2, W(off, cant, [d(6.0, 1.3), d(13.4, 1.3, { leaf: [1, 1, C.wood] })])); b.wallZ(13.3, -16, -6.2, W(room, dark, [d(-9.4, 1.2, { leaf: [1, 0, C.black] })])); b.wallZ(17.7, -16, -6.2, W(dark, room, [d(-14.4, 1.2, { leaf: [-1, 0, C.black] })])); b.wallZ(11.3, -3.8, 6.8, W(cant, off, [d(3.8, 1.3)])); b.wallZ(20.2, -3.8, 2.6, W(off, off, []));
  // Upper slab (stairs in the south-east corner).
  b.floor(4, -16, 22, 6.8, 'boards', { y: U, t: 0.2, c: C.woodL, ceil: C.paper, holes: [[20.3, -2.3, 22, 2.6]], edge: C.cream });
  b.stairs(20.4, -2.3, 21.95, 2.5, 0, U, 'z-', { s: ['concrete', C.grey], riser: 0.2 }); b.rail(20.35, U, -2.2, 20.35, U, 2.6); b.rail(20.35, U, 2.6, 22, U, 2.6);
  // Composing room: rows of type cases.
  for (const [x, z] of [[6.2, -9.0], [8.2, -9.0], [6.2, -12.2], [8.2, -12.2], [10.6, -12.2], [11.7, -12.2]]) b.put('typecase', x, z, 0); b.put('workbench', 11.6, -15.5, 0, { w: 2.4, c: C.woodL }); b.put('shelf', 13.0, -7.6, 270, { w: 1.9, h: 1.9, kind: 'boxes' }); b.put('table', 6.6, -15.3, 0, { w: 1.8, d: 0.9 }); b.at(6.6, 0.77, -15.3, 0, () => { for (let i = 0; i < 3; i++) b.vis(-0.75 + i * 0.52, 0, -0.3, -0.32 + i * 0.52, 0.05, 0.3, i & 1 ? C.slate : C.iron); }); b.lamp(7.2, 2.3, -10.6, 'tube', { top: 3.2, r: 7, i: 0.95, color: COLD }); b.lamp(11.0, 2.3, -10.4, 'tube', { top: 3.2, r: 7, i: 0.95, color: COLD }); b.face('E', 4.125, 0, 0).text('ZECERNIA', 9.6, 2.4, 0.3, C.navy, { w: 0.04 });
  // Darkroom under a red bulb.
  b.put('sink', 15.4, -15.6, 0, { w: 2.0, c: C.slate }); b.put('table', 15.4, -11.4, 0, { w: 1.6, d: 0.8, c: C.woodD }); b.put('shelf', 13.62, -13.4, 90, { w: 1.6, h: 1.9, kind: 'jars' }); b.put('crate', 17.1, -7.0, 0, { w: 0.9, h: 1.0, d: 0.9 }); b.washing(13.5, -12.6, 17.5, -12.6, 2.1, [['sock', 0.6, 0.22, 0.3, C.paper, C.paper], ['sock', 1.2, 0.22, 0.3, C.ash, C.ash], ['sock', 1.8, 0.22, 0.3, C.paper, C.paper], ['sock', 2.6, 0.22, 0.3, C.ash, C.ash], ['sock', 3.2, 0.22, 0.3, C.paper, C.paper]]); b.lamp(15.5, 2.35, -10.6, 'shade', { top: 3.2, r: 7, i: 1.15, color: 0xff7a5c, shade: C.red }); DRAW.sign(b, b.face('S', 0, 0, -6.0), 14.0, 1.6, 0.95, 0.3, 'CIEMNIA', C.red);
  // Archive: a small maze of shelves.
  for (const z of [-12.6, -10.2, -8.0]) b.put('shelf', 20.6, z, 180, { w: 2.4, h: 2.0, kind: 'books' }); b.put('shelf', 21.75, -15.0, 270, { w: 1.6, h: 2.0, kind: 'boxes' }); b.put('desk', 18.6, -11.2, 90, { stuff: 'type', w: 1.3 }); b.lamp(19.2, 2.4, -10.6, 'tube', { top: 3.2, r: 6.5, i: 1.0, dir: 'z' }); b.lamp(20.6, 2.4, -14.6, 'bulb', { top: 3.2, r: 5, i: 0.9 }); DRAW.sign(b, b.face('S', 0, 0, -6.0), 20.4, 1.6, 0.95, 0.3, 'ARCHIWUM', C.slate);
  // Corridor.
  b.put('crate', 12.0, -5.55, 0, { w: 1.0, h: 1.0, d: 0.85 }); b.put('plant', 21.35, -5.35, 0, { h: 1.3, big: true }); b.put('radiator', 17.4, -4.1, 180); b.lamp(7.6, 2.5, -5.0, 'shade', { top: 3.2, r: 6, i: 0.95 }); b.lamp(15.8, 2.5, -5.0, 'shade', { top: 3.2, r: 6.5, i: 0.95 }); b.lamp(21.2, 2.7, 0.2, 'wall', { r: 6, i: 0.9 });
  { // Both corridors: pipes, notices, a fire point.
    const s = b.face('N', 0, 0, -4.0), n = b.face('S', 0, 0, -6.0), us = b.face('N', 0, U, -4.0), un = b.face('S', 0, U, -6.0);
    b.pipe([[4.2, 2.92, -5.84], [21.8, 2.92, -5.84]], 0.06, C.ash); b.pipe([[4.2, 2.78, -5.9], [15.0, 2.78, -5.9], [15.0, 1.0, -5.9]], 0.03, C.wine);
    s.text('DO HALI', -5.4, 1.62, 0.22, C.navy, { w: 0.03 }); DRAW.doodle(b, s, -5.3, 1.98, 0.7, 'arrow', C.navy); DRAW.board(b, s, -12.6, 1.2, 1.5, 0.85); DRAW.poster(b, s, -18.6, 1.25, 0.75, 1.05, ['MASZYNA', 'NIE CZEKA'], C.red); DRAW.poster(b, n, 6.4, 1.3, 0.75, 1.05, ['BHP'], C.orange); b.scar(n, 12.6, 1.7, 0.45, 0.3); b.scar(s, -8.6, 0.75, 0.4, 0.28);
    s.rect(-17.0, 0.9, -16.45, 1.6, C.red, { l: 2 }).rect(-16.94, 0.96, -16.51, 1.54, C.wine, { l: 3 }).loop(-16.72, 1.25, 0.15, 0.15, 0.03, C.sand, { l: 4 }).loop(-16.72, 1.25, 0.08, 0.08, 0.03, C.sand, { l: 4 });
    DRAW.frame(b, us, -7.6, 1.3, 0.8, 0.6, 0); DRAW.frame(b, us, -12.0, 1.25, 0.6, 0.75, 1); DRAW.frame(b, us, -13.1, 1.3, 0.7, 0.55, 2); DRAW.board(b, un, 13.2, 1.2, 1.4, 0.85); DRAW.poster(b, un, 6.2, 1.25, 0.75, 1.05, ['PIERWSZA', 'STRONA'], C.teal); b.scar(un, 20.2, 1.7, 0.45, 0.3);
    // Dark room: prints pinned up to dry. Archive and store room: numbers of the shelves.
    const dk = b.face('W', 17.6, 0, 0); for (let i = 0; i < 6; i++) DRAW.frame(b, dk, -12.6 + i * 0.78, 1.25 + (i & 1) * 0.12, 0.55, 0.42 + (i & 1) * 0.1, i % 3); const ar = b.face('E', 17.8, 0, 0); ['A-F', 'G-M', 'N-Z'].forEach((t, i) => ar.text(t, 8.2 + i * 2.0, 1.75, 0.24, C.navy, { w: 0.034 }));
    b.scar(b.face('S', 0, 0, -16), 16.6, 2.3, 0.45, 0.3); b.scar(b.face('W', 13.2, 0, 0), -12.0, 2.2, 0.45, 0.3); DRAW.board(b, b.face('W', 13.2, 0, 0), -15.6, 1.35, 1.5, 0.85);
  }
  // Canteen.
  for (const [x, z] of [[6.4, 0.2], [6.4, 3.6], [9.2, 1.9]]) { b.put('table', x, z, 0, { w: 1.5, d: 0.8, cloth: C.mint, set: true }); b.put('chair', x - 0.35, z + 0.72, 180); b.put('chair', x + 0.35, z - 0.72, 0); } b.put('counter', 9.0, 5.9, 180, { w: 2.8, c: C.ochre, glass: true }); b.put('fridge', 10.8, 6.45, 180); b.put('plant', 10.6, -3.2, 0, { h: 1.2, big: true }); b.lamp(7.6, 2.3, 1.4, 'dish', { top: 3.2, r: 7, i: 1.0, shade: C.ochre }); const cf = b.face('N', 0, 0, 6.8); cf.rect(-7.2, 2.28, -5.6, 3.04, C.woodD, { l: 2 }).rect(-7.14, 2.34, -5.66, 2.98, C.moss, { l: 3 }).text('ŻUREK', -7.0, 2.72, 0.15, C.paper, { l: 4 }).text('KAWA', -7.0, 2.44, 0.15, C.paper, { l: 4 }); b.face('S', 0, 0, -3.8).text('SMACZNEGO!', 9.4, 2.4, 0.26, C.red, { mid: true, w: 0.035 });
  // Bindery.
  b.put('table', 14.6, 0.6, 0, { w: 2.4, d: 1.1, c: C.woodL }); b.put('table', 14.6, 3.6, 0, { w: 2.4, d: 1.1, c: C.woodL }); b.at(14.6, 0.77, 0.6, 0, () => { for (let i = 0; i < 4; i++) for (let k = 0; k < 2 + (i % 3); k++) b.vis(-1.0 + i * 0.52, k * 0.06, -0.25, -0.68 + i * 0.52, k * 0.06 + 0.055, 0.2, b.rng.pick(BOOKC), { j: 0.008, under: false }); }); b.put('pallet', 18.0, 1.8, 90, { w: 1.3, d: 1.0, h: 1.1, c: C.cream }); b.put('shelf', 19.9, -1.6, 270, { w: 2.0, h: 1.9, kind: 'books' }); b.put('pallet', 21.0, 5.6, 90, { w: 1.2, d: 1.0, h: 1.0 }); b.put('crate', 12.2, -2.9, 0, { w: 1.0, h: 1.0, d: 1.0 }); b.put('crate', 16.4, -2.7, 0, { w: 0.9, h: 0.95, d: 0.9 });
  // Guillotine for paper.
  b.box(12.0, 0, 5.5, 13.6, 0.85, 6.5, 'metal', { c: C.teal }); b.box(12.0, 0.85, 6.2, 13.6, 1.6, 6.5, 'metal', { c: C.teal }); b.vis(12.1, 1.05, 6.1, 13.5, 1.2, 6.2, C.ash, { under: true }); b.tube(12.8, 1.4, 6.2, 12.8, 1.4, 6.05, 0.22, C.iron, { n: 14 }); b.vis(12.2, 0.85, 5.6, 13.2, 0.93, 6.05, C.paper);
  b.lamp(14.6, 2.3, 0.6, 'tube', { top: 3.2, r: 7, i: 1.0 }); b.lamp(14.6, 2.3, 4.4, 'tube', { top: 3.2, r: 6.5, i: 0.95 }); b.lamp(18.6, 2.3, 4.4, 'bulb', { top: 3.2, r: 6, i: 0.9 }); b.face('S', 0, 0, -3.8).text('INTROLIGATORNIA', 17.0, 2.45, 0.22, C.navy, { mid: true, w: 0.03 });

  // ---- offices upstairs
  b.y = U;
  const V = (neg, pos, open, o = {}) => ({ neg, pos, open, y1: U + 3.75, ...o }), pan = { bars: false, c: C.woodD };
  b.wallZ(4.0, -16, 6.8, { ...V(inn, off, [d(-13.4, 1.3, { leaf: [1, 0, C.wood] }), ['win', -10.8, 2.0, 1.0, 2.2, pan], d(-5.7, 1.4, { leaf: [1, 0, C.wood] }), ['win', -2.6, 2.4, 1.0, 2.2, pan], ['win', 1.4, 2.2, 1.0, 2.2, { glass: true, c: C.woodD }]]), t: 0.25 });
  b.wallX(-6.1, 4.125, 22, V(room, off, [d(10.2, 1.3), d(16.4, 1.3, { leaf: [-1, 1, C.wine] })])); b.wallX(-3.9, 4.125, 20.3, V(off, cant, [d(8.4, 1.3), d(17.0, 1.3)])); b.wallZ(13.3, -16, -6.2, V(room, room, [d(-9.8, 1.3)])); b.wallZ(14.1, -3.8, 6.8, V(cant, off, [d(3.6, 1.3)])); b.wallX(2.75, 20.25, 22, V(off, off, [])); b.wallZ(20.25, -3.8, -2.6, V(off, off, [])); b.wallZ(20.25, 2.85, 6.8, V(off, off, []));
  // Newsroom.
  for (const [x, z, r] of [[6.4, -8.6, 0], [9.2, -9.4, 0], [6.4, -12.6, 180], [9.6, -13.2, 90]]) { b.put('desk', x, z, r, { stuff: r === 90 ? 'paper' : 'type', w: 1.5 }); } b.put('chair', 6.4, -9.3, 0); b.put('chair', 9.2, -10.1, 0); b.put('chair', 6.4, -11.9, 180); b.put('shelf', 13.0, -14.2, 270, { w: 2.0, h: 2.0, kind: 'books' }); b.put('plant', 12.6, -6.8, 0, { h: 1.4, big: true }); b.put('dresser', 11.6, -15.7, 0, { c: C.ash }); b.lamp(7.8, 2.5, -10.6, 'dish', { top: 3.75, r: 7.5, i: 1.0, shade: C.green }); const rf = b.face('S', 0, U, -16); for (let i = 0; i < 9; i++) rf.rect(5.0 + (i % 5) * 0.62, 1.0 + Math.floor(i / 5) * 0.75, 5.5 + (i % 5) * 0.62, 1.62 + Math.floor(i / 5) * 0.75, i % 3 ? C.paper : C.sand, { l: 2 }).line([[5.06 + (i % 5) * 0.62, 1.5 + Math.floor(i / 5) * 0.75], [5.44 + (i % 5) * 0.62, 1.5 + Math.floor(i / 5) * 0.75]], 0.02, C.lead, { l: 3 }); rf.text('REDAKCJA', 9.2, 1.9, 0.34, C.navy, { w: 0.045 });
  // Director's office.
  b.put('desk', 18.0, -11.6, 0, { w: 2.0, d: 0.9, c: C.woodD }); b.put('sofa', 14.6, -14.6, 45 - 45, { c: C.wine }); b.put('chair', 18.0, -12.5, 0, { c: C.wine }); b.rug(16.0, -11.0, 20.2, -8.0, C.wine, C.straw, U); b.put('shelf', 20.4, -15.72, 0, { w: 2.2, h: 2.1, kind: 'books', c: C.woodD }); b.put('wardrobe', 21.6, -9.4, 270, { w: 1.4 }); b.put('plant', 21.4, -13.6, 0, { h: 1.5, big: true }); b.put('crate', 14.4, -7.0, 0, { w: 0.9, h: 1.0, d: 0.9 }); DRAW.frame(b, rf, 17.2, 1.3, 1.1, 0.8, 1); DRAW.frame(b, rf, 15.6, 1.4, 0.7, 0.55, 0); b.lamp(18.0, 2.3, -10.6, 'dish', { top: 3.75, r: 7.5, i: 1.0, shade: C.wine });
  // Drawing office: tilted boards.
  for (const [x, z] of [[6.4, -1.6], [6.4, 1.4], [6.4, 4.4], [10.2, 0.2], [10.2, 3.4]]) { b.put('table', x, z, 0, { w: 1.5, d: 0.8, h: 0.8, c: C.woodL }); b.at(x, U + 0.8, z, 0, () => { for (let i = 0; i < 4; i++) b.col(-0.7, 0.03 + i * 0.09, 0.36 - (i + 1) * 0.175, 0.7, 0.15 + i * 0.09, 0.36 - i * 0.175, 'wood', { walk: false, sight: false }); b._fan([[-0.7, 0.06, 0.36], [0.7, 0.06, 0.36], [0.7, 0.42, -0.34], [-0.7, 0.42, -0.34]], [0, 0.89, 0.46], C.paper, b.nid()); b._fan([[-0.7, 0.06, 0.36], [0.7, 0.06, 0.36], [0.7, 0.42, -0.34], [-0.7, 0.42, -0.34]], [0, -0.89, -0.46], C.woodD, b.nid()); for (const s of [-0.6, 0.6]) { b.vis(s - 0.02, 0, -0.35, s + 0.02, 0.4, -0.3, C.woodD); b.vis(s - 0.02, 0, 0.3, s + 0.02, 0.08, 0.35, C.woodD); } b.beam(-0.45, 0.2, 0.12, 0.3, 0.28, -0.05, 0.02, 0.01, C.red); }); b.put('stool', x + 0.3, z + 0.75, 0, { h: 0.42 }); } b.put('shelf', 13.8, 0.6, 270, { w: 2.0, h: 1.9, kind: 'mix' }); b.put('plant', 13.4, 6.2, 0, { h: 1.1 }); b.lamp(7.6, 2.4, 1.6, 'tube', { top: 3.75, r: 7.5, i: 1.0, color: COLD, dir: 'z' }); b.lamp(11.6, 2.4, 1.6, 'tube', { top: 3.75, r: 6.5, i: 0.9, color: COLD, dir: 'z' });
  // Proof room and corridor.
  b.put('table', 17.2, 1.2, 0, { w: 2.2, d: 1.2, c: C.woodD }); b.put('chair', 17.2, 2.2, 180); b.put('chair', 16.5, 0.2, 0); b.put('dresser', 19.98, 5.4, 270, { c: C.teal }); b.put('sofa', 16.4, 6.2, 180, { c: C.sage }); b.put('crate', 18.7, -3.0, 0, { w: 0.9, h: 0.95, d: 0.9 }); b.lamp(17.2, 2.3, 1.6, 'dish', { top: 3.75, r: 7, i: 1.0, shade: C.teal }); b.put('radiator', 12.6, -5.88, 0); b.put('trunk', 6.8, -5.6, 0, { c: C.green }); b.lamp(8.4, 2.6, -5.0, 'shade', { top: 3.75, r: 6.5, i: 0.95 }); b.lamp(17.6, 2.6, -5.0, 'shade', { top: 3.75, r: 6.5, i: 0.95 }); b.put('crate', 2.9, -8.9 + 5.6, 0, { w: 0.9, h: 1.0, d: 0.9 }); b.put('crate', 1.85, -13.6, 0, { w: 0.9, h: 1.0, d: 0.9 });
  b.y = 0;

  // ---- paper store, south-east
  for (const [x, z] of [[10.2, 17.8], [11.5, 18.0], [10.4, 16.6], [21.38, 7.85], [21.38, 9.05], [20.2, 7.85], [15.2, 12.6], [16.4, 12.9], [15.4, 13.8]]) b.put('paperroll', x, z, 0, { r: 0.58, h: 1.35 }); for (const [x, z, c] of [[19.2, 14.6, C.paper], [19.2, 15.7, C.cream], [12.0, 10.4, C.paper]]) b.put('paperlog', x, z, 0, { c, w: 1.5 }); b.put('paperlog', 19.2, 15.15, 0, { y: 0.92, w: 1.5 }); b.put('pallet', 11.2, 13.4, 90, { w: 1.4, d: 1.0, h: 1.15 }); b.put('pallet', 15.6, 17.2, 0, { w: 1.4, d: 1.0, h: 1.1, c: C.sky }); b.put('pallet', 17.2, 9.4, 0, { w: 1.3, d: 1.0, h: 0.85, c: C.pink }); b.put('crate', 21.3, 18.2, 0, { w: 1.1, h: 1.1, d: 1.1 }); b.put('shelf', 14.6, 7.42, 0, { w: 2.2, h: 1.9, kind: 'boxes' }); b.put('crate', 9.0, 11.0, 0, { w: 1.0, h: 1.05, d: 1.0 });
  b.h = 5.2; for (const [x, z] of [[12.2, 12.0], [18.2, 12.0], [15.2, 16.0]]) b.lamp(x, 3.8, z, 'dish', { r: 8, i: 0.9, color: COLD, shade: C.teal }); b.h = 3; const mf = b.face('N', 0, 0, 19); mf.text('PAPIER', -15.0, 1.8, 0.6, C.navy, { mid: true, w: 0.075 }); b.bricks(b.face('W', 22, 0, 0), 8, 0.5, 18.6, 2.8, 8); for (const x of [12.6, 17.6]) b.box(x - 0.13, 0, 14.4, x + 0.13, 5.2, 14.66, 'metal', { c: C.sage });

  for (const [x, z, u, v] of [[-13.0, 15.6, 1.2, 0.6], [-4.4, 17.2, 1.0, 0.5], [1.0, 13.4, 1.1, 0.6], [-19.6, 14.8, 0.8, 0.5]]) WEAR.puddle(b, x, z, u, v, -1, C.ash); WEAR.leaves(b, -21.6, 11.6, 7.6, 18.6, 80, -1); WEAR.leaves(b, -21.6, 7.6, 7.6, 9.6, 26, 0); WEAR.litter(b, -13.2, 16.9, 4, -1); WEAR.litter(b, 6.4, 17.2, 3, -1); b.rubble(-21.2, 12.6, 0.5, C.sand, -1);

  // ---- ramp and yard
  b.stairs(-21.9, 10, -20.2, 11.4, -1, 0, 'z-', { s: ['concrete', C.grey] }); b.stairs(6.2, 10, 7.9, 11.4, -1, 0, 'z-', { s: ['concrete', C.grey] }); b.y = -1; b.put('truck', -9.7, 12.93, 0, { c: C.teal }); b.put('truck', -1.5, 12.93, 0, { c: C.red, word: 'KURIER' }); b.put('car', 4.4, 15.4, 90, { c: C.straw }); b.put('car', -17.4, 16.4, 270, { c: C.sage }); b.put('dumpster', -14.0, 18.2, 180); b.put('dumpster', -12.4, 18.2, 180, { c: C.blue }); b.put('pallet', -5.4, 15.4, 0, { w: 1.4, d: 1.0, h: 1.1, kind: 'box' }); b.put('barrel', 7.3, 18.3, 0, { c: C.red }); b.put('crate', -14.4, 12.6, 0, { w: 1.2, h: 1.1, d: 1.2 }); b.put('crate', 3.0, 11.6, 0, { w: 1.2, h: 1.1, d: 1.1 }); b.put('tyres', -5.0, 11.0, 0, { n: 4 }); b.put('tree', -20.2, 17.4, 0, { h: 3.6, r: 0.16, spread: 1.2 }); b.put('bush', 0.8, 18.4, 0, { r: 0.5 }); b.y = 0;
  b.put('pallet', -14.2, 8.3, 0, { w: 1.4, d: 1.0, h: 1.1 }); b.put('paperroll', -6.2, 8.0, 0); b.put('paperroll', -5.0, 8.1, 0); b.put('crate', 1.6, 8.0, 0, { w: 1.1, h: 1.1, d: 1.0 }); b.put('sacks', 4.4, 7.7, 0, { n: 2 }); b.put('barrel', -20.9, 7.8, 0, { c: C.teal }); b.lamp(-17.3, 2.9, 8.4, 'dish', { top: 3.75, r: 6, i: 0.6 }); b.lamp(-1.5, 2.9, 8.4, 'dish', { top: 3.75, r: 6, i: 0.6 });
  for (const q of [[-22, 0, -16, 22, 7.4, 6.8], [8.25, 0, 7.2, 22, 5.3, 19]]) b.indoor(...q);

  b.duel([[20.4, 0, 12.4, 16.5, 11.4], [-15.6, 0, -1.1, -11.6, -1.1], [-14.6, -1, 16.9, -14.6, 12.9], [18.9, 0, -5.2, 15, -4.2]]);
  b.duel([[20.4, 3.4, -10.1, 16.9, -8.1], [-8.1, 0, 1.9, -8.1, -2.1], [18.9, 0, 0.3, 16.1, 3.1], [-15.6, -1, 11.4, -17.6, 14.9]]);
  b.duel([[-2.7, -1, 17.9, 1.2, 16.9], [17.9, 0, 3.3, 15.9, -0.2], [-19.1, 0, 9.4, -17.1, 12.9], [10.9, 3.4, -9.6, 7.4, -11.6]]);
  b.spawns('a', [[-20.4, 0, 3.0, -17, 3], [-20.2, 0, 0.2, -17, 0], [-19.9, 0, -4.2, -17, -3], [-20.6, 0, 6.2, -18, 5], [-17.4, 0, -12.0, -15, -11], [-15.6, 0, -9.6, -12, -9]]);
  b.spawns('b', [[20.2, 0, 17.4, 18, 15], [13.4, 0, 17.6, 14, 15], [9.4, 0, 14.8, 12, 12], [20.4, 0, 12.4, 17, 11], [13.0, 0, 9.0, 15, 10], [18.6, 0, 5.6, 16, 4]]);
  b.spawns('ffa', [[-20.4, 0, 3.0, -17, 3], [20.2, 0, 17.4, 18, 15], [19.0, 0, -8.6, 18.4, -12], [-18.6, -1, 13.8, -15, 14.6], [-14.4, 0, -12.2, -16, -10], [6.0, 3.4, 5.6, 8, 5], [12.6, 0, 1.8, 13, 5], [2.4, -1, 17.4, 0, 16], [16.2, 3.4, -8.0, 18, -9], [5.0, 0, -7.2, 8, -8], [18.8, 3.4, 4.0, 17, 2], [-0.6, 0, -14.6, -3, -12], [2.6, 3.4, -15.0, 2.6, -10], [-21.0, 0, -14.8, -18, -12]]);
  b.pois([[-11.0, 0, -8.6], [-15.0, 0, 0.0], [-7.4, 0, -0.8], [-18.4, 0, -6.0], [-1.6, 0, -10.0], [2.6, 3.4, -5.0], [-10.4, 3.4, -7.7], [-21.0, 3.4, -7.7], [8.0, 0, -5.0], [9.4, 0, -10.6], [15.4, 0, -8.6], [19.2, 0, -7.0], [8.4, 0, 0.4], [16.8, 0, 3.4], [9.0, 3.4, -7.4], [18.2, 3.4, -7.4], [8.6, 3.4, 5.6], [17.6, 3.4, -1.4], [13.4, 0, 11.6], [18.0, 0, 17.4], [-12.4, 0, 8.6], [3.2, 0, 8.6], [-16.0, -1, 14.4], [0.8, -1, 15.6], [-6.4, -1, 17.2]]);
}
const BOOKC = [C.red, C.navy, C.green, C.ochre, C.wine, C.teal, C.slate];

// ------------------------------------------------------------------------------------------- registry

/** raw: the map brings its own faded colours and wear, see DrabBuilder. worn: how much the walls age. dark: 0 daylight .. 1 pitch black. */
export const MAPS = [
  { id: 'szpital', name: 'Szpital', desc: 'Prąd ledwo się tli: mrugające świetlówki, a między nimi ciemność.', size: 'medium', maxPlayers: 10, dark: 0.96, raw: true, seed: 88, chunk: 14, build: szpital },
  { id: 'podworko', name: 'Podwórko', desc: 'Trzepak, garaże, gołębnik i piwnica pod brukiem.', size: 'duel', maxPlayers: 6, dark: 0, worn: 1, seed: 12, chunk: 11, build: podworko },
  { id: 'strych', name: 'Strych', desc: 'Komórki lokatorskie, pranie, stara klatka schodowa i antresola.', size: 'duel', maxPlayers: 6, dark: 0, worn: 0.8, seed: 31, chunk: 9, build: strych },
  { id: 'kamienica', name: 'Kamienica', desc: 'Trzy piętra mieszkań, dach, ulica i ogród.', size: 'medium', maxPlayers: 10, dark: 0, worn: 0.8, seed: 47, chunk: 14, build: kamienica },
  { id: 'blokowisko', name: 'Blokowisko', desc: 'Dwie klatki, mieszkania, piwnice z komórkami, plac zabaw i garaże.', size: 'medium', maxPlayers: 10, dark: 0, worn: 0.25, seed: 74, chunk: 15, build: blokowisko },
  { id: 'drukarnia', name: 'Drukarnia', desc: 'Hala maszyn, kładka, biura na piętrze i rampa.', size: 'medium', maxPlayers: 10, dark: 0, worn: 0.8, seed: 63, chunk: 15, build: drukarnia },
];

/**
 * Late autumn for every pencil. The renderer bleaches the whole world evenly; this decides what each colour turns into
 * first: strong ones are pulled back (the more, the stronger they are), bright ones are a little soiled, leaves turn.
 * Lamps keep their light. Colours that are dull already pass almost unchanged.
 */
function drab(c) {
  if (c[0] >= 0.999 && c[1] < 0.96 && c[2] < 0.8) return c;
  let r = c[0], g = c[1], b = c[2];
  const L = 0.3 * r + 0.59 * g + 0.11 * b, s = Math.max(r, g, b) - Math.min(r, g, b), k = s <= 0.17 ? 1 : (0.17 + (s - 0.17) * 0.42) / s;
  const t = Math.min(1, Math.max(0, (L - 0.42) / 0.55)), M = L - 0.09 * t * (0.6 + 0.4 * t), leaf = Math.min(1, Math.max(0, (g - Math.max(r, b)) / 0.12));
  r = M + (r - L) * k; g = M + (g - L) * k; b = M + (b - L) * k;
  return [r * (1 + 0.09 * leaf), g, b * (1 - 0.09 * leaf)];
}
/** What leaves, vines and flowers have become by November. */
function wither(c) {
  const L = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2], s = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
  return s < 0.12 || (c[0] >= c[1] && c[1] >= c[2] && s < 0.36) ? drab(c) : [L * 0.98, L * 0.84, L * 0.60];
}
const faded = new WeakMap();                 // sculpted props: their colours, graded once
const STALE = { arbor: 1, planter: 1 };

/**
 * The builder most maps are drawn with. Fades every colour and ages every plastered wall by itself: rising damp, patches
 * under the ceiling, flaking paint, cracks. Ageing has a random stream of its own, so nothing else moves because of it.
 */
class DrabBuilder extends MapBuilder {
  constructor(world, materials, opts) { super(world, materials, opts); this.worn = opts.worn || 0; this.dry = false; this.age = new Rng((opts.seed || 1) * 977 + 5);
    // About half of the doorways that name no door have one all the same: planks in board partitions, painted wood elsewhere.
    this.leafFor = (x, z, w, c, t) => { const h = (n) => { const q = Math.sin(x * 127.1 + z * 311.7 + this.y * 74.7 + n * 19.19) * 43758.5453; return q - Math.floor(q); }; if (w > 1.5 || h(1) < 0.45) return null; return { hinge: h(2) < 0.5 ? 1 : 0, style: t <= 0.1 ? 'planks' : h(3) < 0.14 ? 'glass' : 'wood', c: t <= 0.1 ? c : [C.woodD, C.wood, C.cream, C.sage][Math.floor(h(4) * 4)] }; };
  }
  _fan(pts, n, c, id) { return super._fan(pts, n, this.dry ? wither(c) : drab(c), id); }
  _mesh(m, k, tone) {
    let d = faded.get(m);
    if (!d) {
      d = { ...m, color: new Uint8Array(m.color.length) };
      for (let i = 0; i < m.color.length; i += 3) { const c = drab([m.color[i] / 255, m.color[i + 1] / 255, m.color[i + 2] / 255]); for (let e = 0; e < 3; e++) d.color[i + e] = Math.round(Math.min(1, c[e]) * 255); }
      faded.set(m, d);
    }
    return super._mesh(d, k, tone);
  }
  _tone(c) { return drab(c); }
  glass(x0, y0, z0, x1, y1, z1, o = {}) { return super.glass(x0, y0, z0, x1, y1, z1, { ...o, c: drab(o.c || C.glass) }); }
  tuft(x, y, z, h, c = [0.52, 0.48, 0.33]) { return super.tuft(x, y, z, h, c); }
  put(name, x, z, deg = 0, o = {}) {
    if (name === 'tree') { WEAR.bareTree(this, x, z, { h: (o.h || 4.2) * 1.35, r: o.r || 0.17, y: o.y || 0 }); WEAR.leaves(this, x - 1.5, z - 1.5, x + 1.5, z + 1.5, 26, this.y + (o.y || 0)); return this; }
    if (name === 'bush') { WEAR.scrub(this, x, z, (o.r || 0.6) * 1.5); return this; }
    const was = this.dry; this.dry = was || !!STALE[name];
    super.put(name, x, z, deg, o); this.dry = was;
    return this;
  }
  _wall(X, c, a0, a1, o) { const id = super._wall(X, c, a0, a1, o); if (this.worn && o.worn !== false && !this.distant) this._weather(X, c, a0, a1, o, id); return id; }
  _weather(X, c, a0, a1, o, id) {
    const y0 = o.y0 === undefined ? this.y : o.y0, y1 = o.y1 === undefined ? this.y + this.h : o.y1, st = this._style(o.s || 'plaster'), t = (o.t || 0.2) / 2, k = this.worn;
    if (y1 - y0 < 1.9 || !['plaster', 'brick', 'concrete'].includes(st[0])) return;
    const was = this.rng, r = this.rng = this.age, gaps = []; let from = a0;
    for (const q of [...(o.open || [])].sort((p, e) => p[1] - e[1])) { if (q[1] - 0.2 - from > 0.8) gaps.push([from, q[1] - 0.2]); from = Math.max(from, q[1] + q[2] + 0.2); }
    if (a1 - from > 0.8) gaps.push([from, a1]);
    for (let s = 0; s < 2; s++) {
      const S = (s ? o.pos : o.neg) || {}, base = S.c || o.c || st[1], B = S.bands || o.bands || [], dir = X ? (s ? 'S' : 'N') : s ? 'E' : 'W', at = c + (s ? t : -t);
      const F = (i) => (X ? this.face(dir, 0, 0, at, i) : this.face(dir, at, 0, 0, i)), up = F(id), low = B.length ? F(this.kin(id, 1)) : up, lc = B.length ? B[0].c : base, to = B.length ? B[0].to : 9;
      for (const [p, q] of gaps) {
        const L = q - p, spot = (w) => across(dir, r.range(p + Math.min(w, L) / 2, q - Math.min(w, L) / 2));
        if (r.next() < 0.5 * k && to > 0.2) { const w = Math.min(L * 0.9, r.range(0.7, 1.8)); WEAR.damp(this, low, spot(w), y0, w, Math.min(r.range(0.25, 0.8), to * 0.94), lc); }
        if (r.next() < 0.36 * k) { const w = Math.min(L * 0.9, r.range(0.6, 1.5)); WEAR.damp(this, up, spot(w), y1, w, r.range(0.25, 0.6), base, true); }
        if (r.next() < 0.42 * k) { const e = r.range(0.14, 0.32), painted = to > 0.9 && to < 2; WEAR.peel(this, painted ? low : up, spot(e * 2 + 0.1), y0 + (painted ? r.range(0.4, to - 0.32) : r.range(1.5, 2.2)), e, e * r.range(0.7, 1.2), mix(painted ? base : lc, C.ash, 0.5)); }
        if (r.next() < 0.3 * k) this.crack(up, spot(0.6), y1 - 0.04, r.range(0.5, 1.3), dim(base, 0.6));
      }
    }
    this.rng = was;
  }
}

/** Builds a map into `world` and returns its MapData (docs/ARCHITECTURE.md). Call world.build() afterwards. */
export function buildMap(id, world, materials = defaults) {
  const def = MAPS.find((m) => m.id === id) || MAPS[0], Builder = def.raw ? MapBuilder : DrabBuilder;
  const b = new Builder(world, materials && materials.sketchMaterial ? materials : defaults, { seed: def.seed, chunk: def.chunk, worn: def.worn });
  def.build(b);
  const d = b.finish(def.id, def.name);
  if (d.dark === undefined) d.dark = Number(def.dark) || 0;
  // Last of all the doors: they measure how far they can swing against everything that stands around them.
  const M = b.materials; d.doors = new Doors(world, d.doors, d.group, M.sketchMaterial('object') && M, glassMaterial(M));
  d.doors.keepClear([...d.spawns.a, ...d.spawns.b, ...d.spawns.ffa, ...d.spawns.duel.flat()]);
  world.ladders = d.ladders;
  return d;
}
