// GRAFIT interface: a page torn out of a sketchbook, plus the HUD pencilled over the picture.
// All drawings are generated here as SVG strokes. Text that comes from players is only ever
// written through text nodes.
import { DEFAULTS, saveSettings } from '../core/settings.js';
import { CLASS_NAMES, SIGHT_NAMES, SIGHT_TEXT, THROWABLES, MELEE, MODS, EXTRAS, defaultMods, modChoices, modsOf, tunedDef } from '../weapons/defs.js';
import { Rng, clamp, clamp01 } from '../core/math.js';
import { weaponThumb } from './preview.js';

// ============================================================================ sketch toolkit

const N2 = (n) => Math.round(n * 100) / 100;

/** Turns ideal geometry into hand-drawn SVG path data. Same seed, same drawing. */
class Pen {
  constructor(seed) { this.r = new Rng((seed * 7919 + 17) >>> 0); }
  j(a) { return (this.r.next() * 2 - 1) * a; }

  line(x1, y1, x2, y2, a = 1, step = 110) {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    const n = Math.max(1, Math.round(len / step));
    const nx = -dy / len, ny = dx / len;
    let d = `M${N2(x1 + this.j(a * 0.6))} ${N2(y1 + this.j(a * 0.6))}`;
    for (let i = 1; i <= n; i++) {
      const m = (i - 0.5) / n, e = i / n, om = this.j(a), oe = this.j(a * 0.6);
      d += `Q${N2(x1 + dx * m + nx * om)} ${N2(y1 + dy * m + ny * om)} ${N2(x1 + dx * e + nx * oe)} ${N2(y1 + dy * e + ny * oe)}`;
    }
    return d;
  }

  poly(pts, a = 1, closed = true, step = 110) {
    let d = '';
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      d += this.line(p[0], p[1], q[0], q[1], a, step);
    }
    return d;
  }

  /** Four separate strokes that miss each other at the corners, like a quick sketch. */
  rect(x, y, w, h, a = 1, over = 4) {
    const o = () => this.r.next() * over;
    return this.line(x - o(), y, x + w + o(), y, a) + this.line(x + w, y - o(), x + w, y + h + o(), a)
      + this.line(x + w + o(), y + h, x - o(), y + h, a) + this.line(x, y + h + o(), x, y - o(), a);
  }

  /** Closed wobbly outline for fills. */
  blob(pts, a = 1) {
    let d = '';
    for (let i = 0; i < pts.length; i++) d += `${i ? 'L' : 'M'}${N2(pts[i][0] + this.j(a))} ${N2(pts[i][1] + this.j(a))}`;
    return d + 'Z';
  }

  /** Ellipse drawn with a bit more than one turn of the hand. */
  loop(cx, cy, rx, ry, a = 1, turns = 1.12) {
    const n = Math.round(11 * turns), t0 = this.r.next() * 6.28, drift = this.j(a * 0.8);
    const xs = [], ys = [];
    for (let i = 0; i <= n; i++) {
      const t = t0 + (i / n) * turns * 6.283, k = drift * (i / n - 0.5) * 2;
      xs.push(cx + Math.cos(t) * (rx + k + this.j(a * 0.45)));
      ys.push(cy + Math.sin(t) * (ry + k + this.j(a * 0.45)));
    }
    let d = `M${N2((xs[0] + xs[1]) / 2)} ${N2((ys[0] + ys[1]) / 2)}`;
    for (let i = 1; i < n; i++) d += `Q${N2(xs[i])} ${N2(ys[i])} ${N2((xs[i] + xs[i + 1]) / 2)} ${N2((ys[i] + ys[i + 1]) / 2)}`;
    return d;
  }

  /** Pencil shading inside one or more rings (even-odd). scribble = one continuous zigzag. */
  hatch(rings, ang, gap, a = 0.6, scribble = false) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const rot = rings.map((r) => r.map((p) => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c]));
    let lo = Infinity, hi = -Infinity;
    for (const r of rot) for (const p of r) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    let d = '', flip = false, joined = false;
    for (let y = lo + gap * 0.5; y < hi; y += gap * (0.8 + this.r.next() * 0.4)) {
      const xs = [];
      for (const r of rot) {
        for (let i = 0; i < r.length; i++) {
          const p = r[i], q = r[(i + 1) % r.length];
          if ((p[1] <= y) !== (q[1] <= y)) xs.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
        }
      }
      xs.sort((m, n) => m - n);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        let xa = xs[k] + this.j(a), xb = xs[k + 1] + this.j(a);
        if (flip) { const t = xa; xa = xb; xb = t; }
        const ya = y + this.j(a * 0.5), yb = y + this.j(a * 0.5);
        d += `${scribble && joined && xs.length === 2 ? 'L' : 'M'}${N2(xa * c - ya * s)} ${N2(xa * s + ya * c)}L${N2(xb * c - yb * s)} ${N2(xb * s + yb * c)}`;
      }
      joined = xs.length === 2; flip = !flip;
    }
    return d;
  }
}

const boxPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ============================================================================ DOM helpers

/** h('div', { class, frame, on: { click }, aria-... }, ...children). Strings become text nodes. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'on') for (const ev in v) el.addEventListener(ev, v[ev]);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

const TPL = document.createElement('template');
/** Markup made only of our own geometry; never call it with outside text. */
function svg(viewBox, inner, cls = '', extra = '') {
  TPL.innerHTML = `<svg class="${cls}" viewBox="${viewBox}" aria-hidden="true" focusable="false" ${extra}>${inner}</svg>`;
  return TPL.content.firstChild;
}

const plural = (n, one, few, many) => {
  if (n === 1) return one;
  const d = n % 10, t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
};
const cssColor = (c, fallback) => {
  if (typeof c === 'number' && Number.isFinite(c)) return '#' + (c & 0xffffff).toString(16).padStart(6, '0');
  return typeof c === 'string' && c && CSS.supports('color', c) ? c : fallback;
};
const nameOf = (p) => (p === null || p === undefined ? '' : typeof p === 'object' ? String(p.name ?? '') : String(p));
const setText = (el, s) => { if (el.textContent !== s) el.textContent = s; };
/** Works on SVG elements too, which have no `hidden` property of their own. */
const show = (el, on) => { if (el.hasAttribute('hidden') === !!on) el.toggleAttribute('hidden', !on); };

// ============================================================================ textures

/** Pencil grain: an alpha tile with paper tooth, used as the paint of every thick stroke. */
function grainTile(r, g, b, seed) {
  const n = 96, cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const cx = cv.getContext('2d'), im = cx.createImageData(n, n), rnd = new Rng(seed);
  const low = new Float32Array(24 * 24);
  for (let i = 0; i < low.length; i++) low[i] = rnd.next();
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = low[(y >> 2) * 24 + (x >> 2)] * 0.45 + rnd.next() * 0.55;
      const o = (y * n + x) * 4;
      im.data[o] = r; im.data[o + 1] = g; im.data[o + 2] = b;
      im.data[o + 3] = k < 0.17 ? 70 : k < 0.32 ? 165 : 236;
    }
  }
  cx.putImageData(im, 0, 0);
  return cv.toDataURL();
}

function paperTile() {
  const n = 200, cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const cx = cv.getContext('2d'), im = cx.createImageData(n, n), rnd = new Rng(77);
  for (let i = 0; i < n * n; i++) {
    const v = rnd.next();
    const o = i * 4;
    im.data[o] = 92; im.data[o + 1] = 84; im.data[o + 2] = 70;
    im.data[o + 3] = v > 0.985 ? 26 : v > 0.6 ? 7 : 0;
  }
  cx.putImageData(im, 0, 0);
  // A few long fibres.
  cx.lineWidth = 0.6;
  for (let i = 0; i < 16; i++) {
    const x = rnd.next() * n, y = rnd.next() * n, t = rnd.next() * 6.28;
    cx.strokeStyle = `rgba(104,92,72,${0.07 + rnd.next() * 0.08})`;
    cx.beginPath(); cx.moveTo(x, y);
    cx.quadraticCurveTo(x + Math.cos(t) * 6 + 3, y + Math.sin(t) * 6, x + Math.cos(t) * 14, y + Math.sin(t) * 14);
    cx.stroke();
  }
  return cv.toDataURL();
}

// ============================================================================ doodles

// Weapon side views in centimetres: origin at the web of the right hand, muzzle to +x, y down.
// ['s', points] shaded part, ['o', points] plain part, ['l', points] line, ['c', x, y, r] circle.
const bx = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const GRIP = ['s', [[-3, 0], [2.4, 0], [0, 10.5], [-5.6, 9.8]]];
const GUARD = ['l', [[2.2, 1], [3, 4.6], [7.4, 4.4], [7.8, 1]]];
const SHAPES = {
  szpak: [['s', [[-3.4, 0], [2.6, 0.2], [0.6, 11], [-5.4, 10.4]]], ['o', [[-3.2, -1.6], [15, -1.6], [15, 0.6], [6, 0.8], [2.6, 0.4], [-3.2, 0.2]]], ['s', bx(-3.4, -5, 16, -1.6)], ['l', [[-1.6, -4.6], [-1.6, -2]]], ['l', [[-0.6, -4.6], [-0.6, -2]]], ['l', [[0.4, -4.6], [0.4, -2]]], GUARD],
  dzieciol: [['s', [[-3.6, 0], [2.6, 0.2], [1.2, 11], [-5, 10.6]]], ['o', [[-4, -1.8], [17, -1.8], [17, 0.8], [6, 0.8], [2.6, 0.4], [-4, 0.2]]], ['o', [[-3.6, -5.8], [17.6, -5.8], [17.6, -1.8], [-3.6, -1.8]]], ['l', [[-3.6, -5.2], [-6, -6.8], [-6, -5]]], ['l', [[-1.8, -5.2], [-2.4, -2.4]]], ['l', [[-0.6, -5.2], [-1.2, -2.4]]], ['l', [[0.6, -5.2], [0, -2.4]]], GUARD],
  kruk: [['s', [[-2, -3], [-5.6, -1], [-9.4, 9], [-3.8, 11], [-1, 4.5], [1.6, 1.4]]], ['o', [[-2.4, -6], [9, -6], [9, 1], [-1, 1.4]]], ['o', bx(8.6, -6, 25, -2.6)], ['s', bx(9, -2.6, 21, -0.8)], ['s', bx(0.6, -5.2, 8, 0.6)], ['l', [[1.6, -3.4], [7, -3.4]]], ['l', [[1.6, -1.2], [7, -1.2]]], ['l', [[-2.4, -5.6], [-5, -7.6], [-4.4, -5.4]]], ['l', [[23.6, -6], [24, -7.4], [25, -6]]], ['l', [[1.4, 1.4], [2.4, 5], [7, 4.6], [7.6, 1]]]],
  kos: [['s', [[-3, 0], [2.6, 0], [2, 9], [-3.6, 9]]], ['o', [[-3.2, 9], [1.8, 9], [1.5, 17], [-3.5, 17]]], ['s', bx(-5, -6, 17, -1)], ['o', bx(-5, -1, 15, 0.8)], ['o', bx(17, -4.6, 20.5, -2.6)], ['s', [[11, 0.8], [14, 0.8], [13.4, 7.6], [10.6, 7.6]]], ['l', [[-5, -4.5], [-8, -4.5], [-8, 2]]], GUARD],
  jaskolka: [GRIP, GUARD, ['o', [[-6, -4.6], [-28, -5.4], [-28, 5], [-25.6, 5], [-24.4, -2.4], [-6, -1.6]]], ['s', [[11.6, 0], [15.8, 0], [19.6, 16], [15.4, 17.2], [12.6, 9]]], ['o', bx(-6, -6, 13, 0.6)], ['s', [[13, -5.2], [29, -4.8], [29, 0], [13, 0.4]]], ['o', bx(29, -4, 34.5, -2.2)], ['c', 27.4, -7, 1.7], ['l', [[-3, -6], [-3, -8], [0, -8], [0, -6]]], ['l', [[16, -4], [16, -0.6]]], ['l', [[19, -4], [19, -0.6]]], ['l', [[22, -4], [22, -0.6]]]],
  wrobel: [['s', [[-3, 1], [2, 1], [1.6, 10], [-3.4, 10]]], ['o', [[-22, -6], [17, -6.4], [20, -3], [18, 0.6], [12, 1.4], [10, 5.4], [6.4, 5.4], [5.6, 1.4], [-10, 1.4], [-14, 5], [-22, 5]]], ['s', bx(-16, -9.6, 15, -6.4)], ['c', -7.6, -1.2, 2.2], ['o', bx(20, -4.4, 25, -2.6)], ['l', [[-20, -2], [-12, -2]]], ['l', [[-4, -11.4], [8, -11.4]]], ['l', [[-4, -11.4], [-4, -9.6]]], ['l', [[8, -11.4], [8, -9.6]]]],
  kawka: [GRIP, GUARD, ['l', [[-7, -5.4], [-31, -5.4], [-31, 4.6], [-28.6, 4.6]]], ['l', [[-7, -3.6], [-28.6, -3.6], [-28.6, 4.6]]], ['s', bx(10.4, 1, 15.6, 19)], ['s', bx(-7, -7, 21, 1)], ['o', bx(21, -6, 35, -0.4)], ['c', 24.6, -3.2, 0.9], ['c', 28.2, -3.2, 0.9], ['c', 31.8, -3.2, 0.9], ['l', [[4, -5], [16, -5]]], ['l', [[32, -6], [32.6, -9], [34, -6]]], ['l', [[-5, -7], [-5, -9], [-2, -9], [-2, -7]]]],
  sokol: [GRIP, GUARD, ['o', [[-4, -5], [-13, -4.8], [-14, -6], [-31, -6], [-31, 5], [-27.4, 5], [-20, -0.6], [-4, -1.4]]], ['s', [[6.6, 1], [13, 1], [15, 13.4], [8.8, 14.4]]], ['o', bx(-5, -6, 16.4, 1)], ['s', bx(16.4, -5.4, 38, -0.4)], ['o', bx(38, -4, 49, -2.4)], ['o', bx(47, -4.8, 51, -1.6)], ['l', [[-4, -7.2], [36, -7.2]]], ['l', [[34, -7.2], [35, -10], [37, -7.2]]], ['c', 9.4, -3, 1.3], ['l', [[20, -3], [34, -3]]]],
  jastrzab: [['s', [[-3, 0], [2, 0], [-0.6, 9.6], [-5.6, 8.8]]], GUARD, ['s', [[-5, -4.6], [-34, -0.6], [-34, 10], [-30, 10], [-14, 2.6], [-5, 1]]], ['s', [[7, 1], [13, 1], [15.4, 8], [21.4, 14.6], [17, 18.4], [10.4, 11.4]]], ['o', [[-5, -5.6], [12, -7], [17, -5], [17, 1], [-5, 1]]], ['s', [[17, -4], [35, -3.4], [35, 0.4], [17, 1]]], ['o', bx(17, -6.4, 37, -4.4)], ['o', bx(35, -3, 53, -1.4)], ['l', [[46, -3], [47.4, -9.4], [49.4, -3]]], ['l', [[17, -6.4], [17.6, -8.6], [20, -6.4]]]],
  orlik: [['s', [[-3, 1], [2, 1], [0, 10.6], [-5, 10]]], ['s', [[-20, 3], [-12, 2.4], [-10.4, 14.4], [-17.6, 15.4]]], ['o', [[-37, -6], [18, -7], [28, -5], [28, -0.4], [12, 1.4], [-9, 1.4], [-20, 3], [-31, 7], [-37, 7]]], ['o', bx(28, -4, 34, -2.4)], ['l', [[-6, -6.6], [-1, -12], [15, -12], [20, -6.8]]], ['l', [[-1.6, -10.6], [14, -10.6]]], ['s', bx(15, -5.4, 27, -1)], ['l', [[-34, -3], [-14, -3]]], GUARD],
  myszolow: [GRIP, GUARD, ['o', [[-5, -6], [-36, -5.6], [-36, 7], [-31, 7], [-13, 0.4], [-5, 0]]], ['s', [[6.6, 1.4], [16, 1.4], [17.4, 11.6], [8, 12.6]]], ['o', bx(-5, -7, 19, 1.4)], ['s', bx(19, -6.2, 46, -0.2)], ['o', bx(46, -4.4, 59, -2.4)], ['o', bx(57, -5.4, 62, -1.4)], ['c', 24, -3.2, 0.8], ['c', 29, -3.2, 0.8], ['c', 34, -3.2, 0.8], ['c', 39, -3.2, 0.8], ['l', [[-4, -8.4], [44, -8.4]]]],
  puchacz: [['s', [[-6, -4.4], [-16, -1.6], [-35, 0], [-35, 10.4], [-31, 10.4], [-13, 5], [-6, 1.6]]], ['l', [[1.4, 1.4], [2.6, 5], [7.4, 4.8], [8, 1.4]]], ['o', bx(-6, -5.6, 15, 1.4)], ['o', bx(15, -5.4, 60, -3)], ['o', bx(15, -2.6, 52, -0.2)], ['s', [[23, -3.2], [39, -3.2], [39, 1.6], [23, 1.6]]], ['l', [[27, -3], [27, 1.4]]], ['l', [[31, -3], [31, 1.4]]], ['l', [[35, -3], [35, 1.4]]], ['l', [[58.6, -5.4], [58.6, -6.8]]], ['l', [[4, -4], [12, -4]]]],
  bocian: [GRIP, GUARD, ['o', [[-6, -5], [-33, -3.4], [-33, 8], [-29, 8], [-14, 1.4], [-6, 0.6]]], ['s', [[7, 1.4], [16, 1.4], [18.4, 13.6], [9.6, 15.4]]], ['s', bx(-6, -6.4, 18, 1.4)], ['s', bx(18, -5.6, 35, 0.8)], ['o', bx(35, -5, 53, -2.4)], ['o', bx(53, -5.8, 58, -1.6)], ['l', [[22, -1.6], [32, -1.6]]], ['l', [[49, -5], [49.6, -7.6], [51, -5]]]],
  dudek: [['s', [[-4, -5], [-13, -1.6], [-21, 8], [-15, 10.4], [-8, 3.6], [-2, 1]]], ['l', [[1, 0.8], [2, 5], [7, 4.6], [7.6, 0.6]]], ['o', bx(8, -5.8, 47, -3)], ['o', bx(8, -3, 47, -0.4)], ['o', bx(-4, -6, 8, 0.8)], ['s', [[11, -0.4], [27, -0.4], [25, 2.2], [11, 2.2]]], ['l', [[-1, -6], [-3.4, -8.4], [-3.4, -6]]], ['l', [[1.4, -6], [-0.6, -8.4]]], ['l', [[45.6, -5.8], [45.6, -7]]]],
  krogulec: [GRIP, GUARD, ['o', [[-5, -5.6], [-37, -6.6], [-37, 6.4], [-32, 6.4], [-20, 0.4], [-5, 0]]], ['s', [[7, 1.4], [15.4, 1.4], [16.4, 10], [8, 10.8]]], ['o', bx(-5, -7, 20, 1.4)], ['s', bx(20, -6, 52, -0.4)], ['o', bx(52, -4.4, 68, -2.4)], ['o', bx(66, -5.4, 72, -1.4)], ['s', bx(-3, -13.6, 17, -10.4)], ['o', [[17, -13.6], [24, -14.8], [24, -9.2], [17, -10.4]]], ['l', [[1, -10.4], [1, -7]]], ['l', [[13, -10.4], [13, -7]]], ['l', [[44, -0.4], [30, 1.8]]]],
  orzel: [['s', [[-38, -4], [-14, -4.6], [-6, -3.6], [22, -3.6], [42, -2.6], [42, 1], [8, 1.8], [2, 2], [-1, 9.4], [-6, 9], [-6, 2.4], [-22, 3], [-38, 9.4]]], ['l', [[2.6, 1.8], [3.6, 5], [7.6, 4.6], [8, 1.8]]], ['o', bx(-7, -7, 22, -3.6)], ['o', bx(22, -6.6, 74, -4.4)], ['o', bx(73, -7.6, 80, -3.4)], ['s', bx(10, 1.8, 17, 6)], ['s', bx(-4, -13.4, 18, -10.6)], ['o', [[18, -13.4], [26, -15], [26, -9], [18, -10.6]]], ['l', [[2, -10.6], [2, -7]]], ['l', [[14, -10.6], [14, -7]]], ['l', [[-3, -5.4], [-6.4, -0.6]]], ['c', -6.8, 0.2, 1.2]],
  zuraw: [GRIP, GUARD, ['o', [[-9, -7], [-37, -6], [-37, 7], [-31, 7], [-16, 1], [-9, 0]]], ['l', [[53, -4], [45, 17]]], ['l', [[53, -4], [60, 17]]], ['s', bx(5, 1, 19, 14.4)], ['c', 8, -0.6, 1], ['c', 10.6, -0.4, 1], ['c', 13.2, -0.4, 1], ['c', 15.8, -0.4, 1], ['o', bx(-9, -8, 22, 1)], ['s', bx(22, -4, 40, 0.6)], ['o', bx(22, -6.4, 62, -4)], ['o', bx(61, -7.2, 66, -3.2)], ['l', [[18, -8], [22, -13], [33, -13]]], ['l', [[-6, -9.4], [16, -9.4]]], ['l', [[56, -6.4], [57, -10], [59, -6.4]]]],
  bielik: [['s', [[-3, 0], [2, 0], [-0.6, 9.6], [-5.6, 8.8]]], GUARD, ['s', [[-5, -4.6], [-35, -2], [-35, 9.6], [-30.6, 9.6], [-14, 2.6], [-5, 1]]], ['l', [[60, -2], [52, 17]]], ['l', [[60, -2], [66, 17]]], ['s', [[7, 1], [13, 1], [15.4, 10], [23.6, 20], [18.6, 23.4], [10, 13]]], ['o', [[-5, -5.8], [12, -7], [17, -5], [17, 1], [-5, 1]]], ['s', [[17, -4.2], [38, -3.4], [38, 0.4], [17, 1]]], ['o', bx(17, -6.6, 42, -4.4)], ['o', bx(38, -3.2, 66, -1.2)], ['l', [[56, -3], [57.4, -9.4], [59.4, -3]]]],
};
// Centimetre windows: one for long guns, one for handguns, so relative sizes stay honest.
const LONG_VIEW = [-41, -17, 124, 42];
const HAND_VIEW = [-14, -12, 46, 30];

function shapeMarkup(shapes, seed, a = 0.22) {
  const pen = new Pen(seed);
  let out = '';
  for (const s of shapes) {
    if (s[0] === 'c') { out += `<path class="wl" d="${pen.loop(s[1], s[2], s[3], s[3], a, 1.1)}"/>`; continue; }
    if (s[0] === 'l') { out += `<path class="wl" d="${pen.poly(s[1], a, false, 30)}"/>`; continue; }
    out += `<path class="wf" d="${pen.blob(s[1], a * 0.4)}"/>`;
    if (s[0] === 's') out += `<path class="wh" d="${pen.hatch([s[1]], -0.95, 1.05, 0.15)}"/>`;
    out += `<path class="wl" d="${pen.poly(s[1], a, true, 30)}"/>`;
  }
  return out;
}

/** <use> of a weapon drawing. Falls back to a class silhouette for ids we have no sketch of. */
function gunDoodle(def, cls) {
  const id = SHAPES[def.id] ? def.id : def.slot === 2 ? 'szpak' : 'sokol';
  const v = def.slot === 2 ? HAND_VIEW : LONG_VIEW;
  return svg(v.join(' '), `<use href="#w-${id}"/>`, 'gun ' + cls);
}

/** The same drawing cropped to the weapon itself, for the big frame in the armoury. */
function gunPortrait(def) {
  const id = SHAPES[def.id] ? def.id : def.slot === 2 ? 'szpak' : 'sokol';
  let x0 = 99, x1 = -99, y0 = 99, y1 = -99;
  const see = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const s of SHAPES[id]) { if (s[0] === 'c') { see(s[1] - s[3], s[2] - s[3]); see(s[1] + s[3], s[2] + s[3]); } else for (const p of s[1]) see(p[0], p[1]); }
  // Never zoom a small gun up to the size of a big one.
  const w = Math.max((x1 - x0) * 1.03, def.slot === 2 ? 44 : 86), hh = Math.max(w * 0.42, (y1 - y0) * 1.05);
  return svg(`${N2((x0 + x1 - w) / 2)} ${N2((y0 + y1 - hh) / 2)} ${N2(w)} ${N2(hh)}`, `<use href="#w-${id}"/>`, 'gun');
}

/** Portrait: a stick head shaded in the player's colour (currentColor). */
const HEADS = [];
function headDoodle(seed, cls = '') {
  const k = seed % 6;
  if (!HEADS[k]) {
    const pen = new Pen(400 + k);
    const ring = [];
    for (let i = 0; i < 16; i++) ring.push([20 + Math.cos(i / 16 * 6.283) * 11.4, 16 + Math.sin(i / 16 * 6.283) * 11.4]);
    const face = pen.loop(20, 16, 12.6, 12.6, 1.3, 1.16);
    const bust = `M20 29L${N2(20 + pen.j(0.5))} 32.500M${N2(5 + pen.j(1))} 41Q${N2(7 + pen.j(1))} 32.500 20 32.500Q${N2(33 + pen.j(1))} 32.500 ${N2(35 + pen.j(1))} 41`;
    HEADS[k] = `<path class="ho" d="${face}${bust}"/><path class="hd-fill" d="${pen.hatch([ring], -0.9 + pen.j(0.25), 2.5, 0.8, true)}"/>`
      + `<path class="hd-line" d="${face}${bust}"/>`
      + `<path class="hd-x" d="${pen.line(7, 4, 33, 30, 1.4)}${pen.line(33, 3, 8, 31, 1.4)}"/>`;
  }
  return svg('0 0 40 41', HEADS[k], 'head ' + cls);
}

const TALLY = [''];
{
  const pen = new Pen(12);
  let d = '';
  for (let i = 0; i < 15; i++) {
    const g = Math.floor(i / 5), x = 3 + g * 25 + (i % 5) * 5;
    d += i % 5 < 4 ? pen.line(x, 2.5, x + pen.j(1), 17.5, 0.9) : pen.line(g * 25 + 0.5, 14, g * 25 + 21.5, 6, 0.9);
    TALLY.push(d);
  }
}

const THROW_ART = (() => {
  const p = new Pen(31);
  return {
    frag: `<path class="ln" d="${p.loop(16, 20, 8.4, 9.4, 1)}${p.line(12.6, 10.6, 19.6, 10.4, 0.5)}${p.line(12.6, 6.6, 19.6, 6.4, 0.5)}${p.line(12.6, 6.6, 12.6, 10.6, 0.4)}${p.line(19.6, 6.4, 19.6, 10.4, 0.4)}${p.poly([[19.6, 7], [25, 9], [26, 17]], 0.5, false)}${p.loop(10, 6, 2.6, 2.6, 0.4)}"/><path class="lt" d="${p.line(9, 16.6, 23, 16.6, 0.8)}${p.line(8, 21.6, 24, 21.6, 0.8)}${p.line(13.4, 12, 13.4, 28, 0.8)}${p.line(18.8, 12, 18.8, 28, 0.8)}"/>`,
    flash: `<path class="ln" d="${p.rect(11, 8, 10, 20, 0.7, 1.4)}${p.line(11.4, 5, 20.6, 5, 0.5)}${p.line(13, 5, 13, 8, 0.4)}${p.line(19, 5, 19, 8, 0.4)}${p.poly([[20.6, 5], [25, 8], [25, 16]], 0.5, false)}"/><path class="lt" d="${p.loop(16, 14, 1.7, 1.7, 0.3)}${p.loop(16, 22, 1.7, 1.7, 0.3)}${p.line(5, 14, 2, 12, 0.4)}${p.line(5, 21, 2, 22, 0.4)}${p.line(27, 22, 30, 24, 0.4)}"/>`,
    smoke: `<path class="ln" d="${p.rect(11, 10, 10, 18, 0.7, 1.4)}${p.line(13, 7, 19, 7, 0.5)}${p.line(13, 7, 13, 10, 0.4)}${p.line(19, 7, 19, 10, 0.4)}"/><path class="lt" d="${p.line(11, 15, 21, 15, 0.4)}${p.line(11, 18, 21, 18, 0.4)}${p.loop(24, 5, 3.4, 2.6, 0.7)}${p.loop(28, 9, 2.6, 2, 0.6)}${p.loop(19, 3, 2.6, 1.8, 0.6)}"/>`,
  };
})();

const throwArt = (type) => { const a = THROW_ART[type] || THROW_ART.frag; return svg('0 0 32 32', a.slice(0, a.indexOf('/>') + 2).replace('"ln"', '"ho"') + a, 'nade'); };

// Block capitals of the title, 100 units tall. Each entry: advance width and rings (outer, hole).
const LETTERS = [
  [92, [[[78, 24], [60, 4], [25, 3], [4, 25], [5, 77], [25, 98], [62, 97], [82, 79], [81, 47], [45, 48], [46, 64], [61, 64], [61, 73], [53, 81], [33, 81], [24, 72], [24, 30], [33, 20], [51, 20], [62, 32]]]],
  [82, [[[2, 2], [50, 3], [69, 19], [68, 45], [55, 58], [74, 98], [51, 98], [37, 62], [21, 62], [21, 98], [1, 98]], [[21, 18], [42, 19], [49, 26], [48, 40], [42, 46], [21, 46]]]],
  [86, [[[27, 2], [49, 2], [79, 98], [57, 98], [52, 79], [25, 79], [20, 98], [-2, 98]], [[38, 27], [47, 62], [29, 62]]]],
  [72, [[[2, 2], [62, 3], [62, 20], [22, 20], [22, 42], [54, 42], [53, 59], [22, 59], [22, 98], [1, 98]]]],
  [34, [[[2, 2], [23, 2], [22, 98], [2, 98]]]],
  [80, [[[0, 3], [72, 2], [72, 20], [46, 20], [46, 98], [25, 98], [26, 20], [0, 20]]]],
];

/** The title is caught mid-drawing: fully shaded on the left, still a blue layout on the right. */
function logoMarkup() {
  const pen = new Pen(5);
  let x = 26, out = '', guide = '';
  guide += pen.line(-14, 20, 552, 19, 1.4) + pen.line(-14, 120, 560, 121, 1.4) + pen.line(4, 66, 470, 65, 1.2);
  const seen = [1, 1, 0.92, 0.7, 0.34, 0];
  LETTERS.forEach(([adv, rings], i) => {
    const at = rings.map((r) => r.map((p) => [p[0] + x + (112 - p[1] - 12) * 0.05, p[1] + 20]));
    const drop = at[0].map((p) => [p[0] + 7, p[1] + 6]);
    guide += pen.line(at[0][0][0] - 3, 6, at[0][0][0] - 8, 132, 1);
    const k = seen[i];
    if (k >= 0.7) out += `<path class="lg-drop" d="${pen.hatch([drop], 0.78, 3.4, 0.9)}"/>`;
    out += `<path class="lg-paper" fill-rule="evenodd" d="${at.map((r) => pen.blob(r, 0.3)).join('')}"/>`;
    if (k > 0) {
      out += `<path class="lg-tone" style="opacity:${N2(0.35 + k * 0.65)}" d="${pen.hatch(at, -0.98, 3 / Math.max(0.5, k), 1.5)}"/>`;
      if (k > 0.8) out += `<path class="lg-tone" d="${pen.hatch(at, -0.8, 3.2, 1.2)}"/>`;
      for (const r of at) out += `<path class="lg-line" d="${pen.poly(r, 0.9)}"/><path class="lg-line lg-soft" d="${pen.poly(r, 1.6)}"/>`;
    } else {
      for (const r of at) out += `<path class="lg-blue" d="${pen.poly(r, 1.1)}"/><path class="lg-blue lg-soft" d="${pen.poly(r, 1.8)}"/>`;
    }
    x += adv;
  });
  // The pencil, resting where the drawing stops.
  const px = x - 44, py = 112;
  const body = (u, v) => [px + u * 0.77 + v * 0.64, py - u * 0.64 + v * 0.77];
  const wood = [body(0, 0), body(17, -6.5), body(17, 6.5)];
  const lead = [body(0, 0), body(6, -2.3), body(6, 2.3)];
  const shaft = [body(17, -6.5), body(104, -6.5), body(104, 6.5), body(17, 6.5)];
  const cap = [body(104, -6.5), body(119, -6.5), body(119, 6.5), body(104, 6.5)];
  out += `<path class="lg-paper" d="${pen.blob(wood, 0.2)}${pen.blob(shaft, 0.2)}${pen.blob(cap, 0.2)}"/>`
    + `<path class="lg-red" d="${pen.hatch([shaft], 0.4, 2.2, 0.5)}"/><path class="lg-tone" d="${pen.hatch([cap], -1.2, 2.6, 0.4)}${pen.hatch([lead], 0.2, 1, 0.1)}"/>`
    + `<path class="lg-line" d="${pen.poly(wood, 0.5)}${pen.poly(shaft, 0.6)}${pen.poly(cap, 0.6)}${pen.line(...body(17, 2), ...body(104, 2), 0.6)}"/>`;
  return `<path class="lg-guide" d="${guide}"/>${out}`;
}

/** A limb: one confident stroke per bone, drawn with the wide side of the pencil. */
const limb = (pen, pts) => pen.poly(pts, 1.6, false, 70);

/** Four friends on a ground line, one per pencil colour. */
function crewMarkup() {
  const p = new Pen(83), ink = ['r', 'b', 'n', 'o'];
  let s = `<path class="sc-guide" d="${p.line(-20, 44, 770, 42, 1.6)}${p.line(-20, 180, 770, 182, 1.6)}"/><path class="sc-line" d="${p.line(0, 302, 760, 299, 1.6)}"/><path class="sc-tone lt" d="${p.hatch([[[40, 304], [740, 302], [690, 316], [90, 317]]], 0.03, 4.4, 9)}"/>`;
  const gun = (id, x, y, turn, k) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})" class="sc-gun"><use href="#w-${id}"/></g>`;
  const fig = (i, x, hx, hy, bones, art) => {
    const at = (l) => l.map((b) => [b[0] + x, b[1]]);
    const body = bones.map((b) => limb(p, at(b)));
    s += `<path class="cr" style="stroke:var(--px-${ink[i]})" d="${body.slice(0, -1).join('')}"/>${art}<path class="cr" style="stroke:var(--px-${ink[i]})" d="${body[body.length - 1]}"/>`
      + `<path class="sc-paper" d="${p.loop(x + hx, hy, 25, 25, 0.4, 1)}"/><path class="cr" style="stroke:var(--px-${ink[i]})" d="${p.loop(x + hx, hy, 25.5, 26, 1.6, 1.16)}"/>`;
  };
  fig(0, 100, 0, 46, [[[0, 74], [-2, 180], [-20, 240], [-22, 299], [-40, 300]], [[-2, 180], [18, 238], [24, 298], [42, 299]], [[0, 86], [-30, 122], [-6, 160]], [[0, 86], [22, 128], [36, 164]]], gun('szpak', 134, 166, 62, 2));
  fig(1, 280, 3, 46, [[[2, 74], [0, 180], [-14, 240], [-16, 299], [-34, 301]], [[0, 180], [16, 240], [18, 298], [36, 299]], [[2, 86], [-18, 130], [-10, 174]], [[2, 86], [34, 78], [44, 34]]], `<path class="sc-thin" d="${p.line(334, 26, 344, 18, 0.6)}${p.line(338, 38, 351, 35, 0.6)}${p.line(326, 16, 331, 5, 0.6)}"/>`);
  fig(2, 470, 0, 46, [[[0, 74], [2, 180], [-16, 238], [-22, 299], [-40, 301]], [[2, 180], [22, 238], [22, 298], [40, 298]], [[0, 86], [-28, 122], [-4, 146]], [[0, 86], [26, 122], [44, 112]]], gun('jastrzab', 468, 144, -22, 1.62));
  fig(3, 650, -14, 116, [[[-10, 144], [16, 232], [-20, 236], [-22, 299], [-42, 300]], [[16, 232], [32, 294], [72, 298]], [[-10, 156], [22, 190], [30, 224]], [[-10, 156], [-28, 196], [-16, 232]]], '');
  return s;
}

// ---------------------------------------------------------------------------- map plans

const CELL = 0.2, PLAN_W = 172, PLAN_H = 112;       // metres per raster cell; drawing size

/** Outlines of everything in `grid` that has the value `v`, as closed rings of grid corners. Specks are left out. */
function outlines(grid, nx, nz, v, speck) {
  const at = (x, z) => x >= 0 && z >= 0 && x < nx && z < nz && grid[z * nx + x] === v;
  const next = new Map(), W = nx + 1;
  const edge = (x0, z0, x1, z1) => { const k = z0 * W + x0; if (next.has(k)) next.get(k).push(z1 * W + x1); else next.set(k, [z1 * W + x1]); };
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      if (!at(x, z)) continue;
      if (!at(x, z - 1)) edge(x, z, x + 1, z);
      if (!at(x + 1, z)) edge(x + 1, z, x + 1, z + 1);
      if (!at(x, z + 1)) edge(x + 1, z + 1, x, z + 1);
      if (!at(x - 1, z)) edge(x, z + 1, x, z);
    }
  }
  const rings = [];
  for (const start of next.keys()) {
    while (next.get(start).length) {
      const pts = [];
      let k = start, dir = '';
      do {
        const n = next.get(k).pop(), d = n - k === 1 ? 'e' : n - k === -1 ? 'w' : n > k ? 's' : 'n';
        if (d !== dir) { pts.push([k % W, Math.floor(k / W)]); dir = d; }
        k = n;
      } while (k !== start && next.get(k).length);
      let area = 0;
      for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
      if (Math.abs(area) / 2 >= speck) rings.push(pts);
    }
  }
  return rings;
}

/**
 * Top-down sketch of the storey where a map is played, taken from the very solids the game collides with,
 * so the card can never disagree with the place. kit: { World, buildMap, materials }.
 */
function mapPlan(id, kit) {
  const world = new kit.World(), data = kit.buildMap(id, world, kit.materials);
  const { min, max } = data.bounds, B = world.box, n = world.count, x0 = min[0], z0 = min[2];
  const nx = Math.ceil((max[0] - x0) / CELL), nz = Math.ceil((max[2] - z0) / CELL), grid = new Uint8Array(nx * nz);
  // The storey most players start on.
  const votes = new Map();
  let Y = 0, most = 0;
  for (const set of [...data.spawns.duel, data.spawns.ffa]) for (const s of set) { const c = (votes.get(s.y) || 0) + 1; votes.set(s.y, c); if (c > most) { most = c; Y = s.y; } }
  // 1 something to hide behind, 2 wall, 3 stair
  const steps = [];
  const thin = (k) => { const w = B[k + 3] - B[k], d = B[k + 5] - B[k + 2]; return Math.min(w, d) > 0.2 && Math.min(w, d) < 0.36 && Math.max(w, d) > 0.85 && Math.max(w, d) < 3.4; };
  for (let i = 0; i + 1 < n; i++) {
    const a = i * 6, b = a + 6, rise = Math.abs(B[b + 4] - B[a + 4]);
    if (!thin(a) || !thin(b) || rise < 0.14 || rise > 0.23) continue;
    for (const k of [a, b]) if (B[k + 4] - Y > 0.1 && B[k + 4] - Y < 2.9 && !steps.includes(k)) steps.push(k);
  }
  const fill = (k, v) => {
    const cx0 = clamp(Math.round((B[k] - x0) / CELL), 0, nx - 1), cx1 = clamp(Math.max(cx0 + 1, Math.round((B[k + 3] - x0) / CELL)), 1, nx);
    const cz0 = clamp(Math.round((B[k + 2] - z0) / CELL), 0, nz - 1), cz1 = clamp(Math.max(cz0 + 1, Math.round((B[k + 5] - z0) / CELL)), 1, nz);
    for (let z = cz0; z < cz1; z++) for (let x = cx0; x < cx1; x++) if (grid[z * nx + x] < v) grid[z * nx + x] = v;
  };
  const isStep = new Set(steps);
  for (let i = 0; i < n; i++) {
    const k = i * 6, lo = B[k + 1] - Y, hi = B[k + 4] - Y;
    if (!(world.flags[i] & 1) || isStep.has(k) || B[k + 3] < x0 || B[k] > max[0] || B[k + 5] < z0 || B[k + 2] > max[2]) continue;
    if (hi > 1.75 && lo < 1.15) fill(k, 2); else if (hi > 0.32 && hi <= 1.75 && lo < 0.6) fill(k, 1);
  }
  const s = Math.min((PLAN_W - 6) / (nx * CELL), (PLAN_H - 6) / (nz * CELL)), ox = (PLAN_W - nx * CELL * s) / 2, oz = (PLAN_H - nz * CELL * s) / 2;
  const px = (r) => r.map((p) => [ox + p[0] * CELL * s, oz + p[1] * CELL * s]);
  const pen = new Pen(id.length * 131 + id.charCodeAt(0)), rect = (a, b, c, d) => [[ox + (a - x0) * s, oz + (b - z0) * s], [ox + (c - x0) * s, oz + (b - z0) * s], [ox + (c - x0) * s, oz + (d - z0) * s], [ox + (a - x0) * s, oz + (d - z0) * s]];
  let rooms = '', out = '';
  for (const v of data.indoor) {
    if (v.min[1] > Y + 1 || v.max[1] < Y + 1) continue;
    rooms += pen.hatch([rect(Math.max(x0, v.min[0]), Math.max(z0, v.min[2]), Math.min(max[0], v.max[0]), Math.min(max[2], v.max[2]))], 0.8, 3.4, 0.5);
  }
  out += `<path class="mp-guide" d="${pen.line(0, oz, PLAN_W, oz, 0.5)}${pen.line(ox, 0, ox, PLAN_H, 0.5)}"/><path class="mp-room" d="${rooms}"/>`;
  const cover = outlines(grid, nx, nz, 1, 12).map(px), walls = outlines(grid, nx, nz, 2, 4).map(px);
  const lines = (list, a) => { let d = ''; for (const r of list) d += pen.poly(r, a, true, 26); return d; };
  const solid = (list) => { let d = ''; for (const r of list) d += pen.blob(r, 0); return d; };
  let tread = '';
  for (const k of steps) tread += pen.poly(rect(B[k], B[k + 2], B[k + 3], B[k + 5]), 0.16);
  if (cover.length) out += `<path class="mp-paper" fill-rule="evenodd" d="${solid(cover)}"/><path class="mp-tone lt" d="${pen.hatch(cover, 0.7, 2.6, 0.2)}"/><path class="mp-line lt" d="${lines(cover, 0.3)}"/>`;
  out += `<path class="mp-stair" d="${tread}"/>`;
  if (walls.length) out += `<path class="mp-paper" fill-rule="evenodd" d="${solid(walls)}"/><path class="mp-wall" fill-rule="evenodd" d="${solid(walls)}"/><path class="mp-line" d="${lines(walls, 0.32)}"/>`;
  return out;
}

/** What a map card shows until its plan is drawn. */
const PLAN_BLANK = (() => { const p = new Pen(66); return `<path class="mp-guide" d="${p.line(4, 14, 168, 13, 0.8)}${p.line(4, 99, 168, 100, 0.8)}${p.line(22, 3, 21, 109, 0.8)}${p.line(150, 3, 151, 109, 0.8)}"/>`; })();

const PENCIL_TIP = (() => {
  const p = new Pen(44);
  const at = (u, v) => [4 + u * 0.82 + v * 0.57, 40 - u * 0.57 + v * 0.82];
  const wood = [at(0, 0), at(11, -4.4), at(11, 4.4)], lead = [at(0, 0), at(4.4, -1.7), at(4.4, 1.7)];
  const shaft = [at(11, -4.4), at(44, -4.4), at(44, 4.4), at(11, 4.4)];
  return `<path class="pt-paper" d="${p.blob(wood, 0)}${p.blob(shaft, 0)}"/><path class="pt-tone" d="${p.hatch([shaft], 0.5, 1.9, 0.3)}"/><path class="pt-lead" d="${p.blob(lead, 0)}"/><path class="pt-line" d="${p.poly(wood, 0.3)}${p.poly(shaft, 0.4)}"/>`;
})();

function injectDefs(root) {
  let sym = '';
  let i = 0;
  for (const id in SHAPES) sym += `<symbol id="w-${id}" overflow="visible">${shapeMarkup(SHAPES[id], 200 + i++)}</symbol>`;
  const pat = (id, src) => `<pattern id="${id}" width="96" height="96" patternUnits="userSpaceOnUse"><image href="${src}" width="96" height="96"/></pattern>`;
  root.append(svg('0 0 1 1', `<defs>${pat('px-g', grainTile(43, 42, 40, 4))}${pat('px-r', grainTile(181, 44, 30, 5))}${pat('px-b', grainTile(38, 86, 143, 6))}${pat('px-n', grainTile(63, 122, 72, 7))}${pat('px-o', grainTile(184, 121, 26, 8))}${sym}</defs>`, 'defs'));
  const st = root.style;
  st.setProperty('--px-g', 'url(#px-g)');
  st.setProperty('--px-r', 'url(#px-r)');
  st.setProperty('--px-b', 'url(#px-b)');
  st.setProperty('--px-n', 'url(#px-n)');
  st.setProperty('--px-o', 'url(#px-o)');
  st.setProperty('--tex-paper', `url("${paperTile()}")`);
  const pen = new Pen(9);
  const uri = (vb, inner) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" preserveAspectRatio="none">${inner}</svg>`)}")`;
  st.setProperty('--img-track', uri('0 0 400 24', `<path d="${pen.line(2, 12, 398, 12, 1.4)}${pen.line(4, 13, 396, 12.4, 1.6)}" fill="none" stroke="#8c877d" stroke-width="1.6" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`));
  st.setProperty('--img-fill', uri('0 0 400 24', `<path d="${pen.hatch([boxPts(2, 7, 396, 10)], -1, 3.2, 0.7, true)}" fill="none" stroke="#2d2c2a" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`));
  const cur = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><path d="M2 28l3-9L22 2l6 6L11 25z" fill="#f1ede3" stroke="#2d2c2a" stroke-width="1.6" stroke-linejoin="round"/><path d="M8.500 19.500L23 5M11 22L26 7" stroke="#b52c1e" stroke-width="1.500"/><path d="M2 28l1.500-4.500 3 3z" fill="#2d2c2a"/></svg>`;
  st.setProperty('--cursor', `url("data:image/svg+xml,${encodeURIComponent(cur)}") 2 28, auto`);
}

// ============================================================================ hand-drawn frames

/** Redraws the sketched border of an element whenever its size changes. */
class Frames {
  constructor() {
    this.spec = new WeakMap();
    this.seed = 1;
    this.ro = new ResizeObserver((list) => { for (const e of list) this.paint(e.target); });
  }

  add(el, kind) {
    const box = svg('0 0 1 1', '', 'fr fr-' + kind);
    el.prepend(box);
    el.classList.add('framed');
    this.spec.set(el, { kind, box, seed: this.seed++, w: 0, h: 0 });
    this.ro.observe(el);
    return el;
  }

  paint(el) {
    const s = this.spec.get(el), w = el.offsetWidth, hh = el.offsetHeight;
    if (!s || !w || !hh || (Math.abs(w - s.w) < 1 && Math.abs(hh - s.h) < 1)) return;
    s.w = w; s.h = hh;
    const u = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
    s.box.setAttribute('viewBox', `0 0 ${w} ${hh}`);
    s.box.innerHTML = this[s.kind](new Pen(s.seed), w, hh, u);
  }

  /** Plain outlined box. */
  box(p, w, hh, u) {
    return `<path class="bg" d="${p.blob(boxPts(0, 0, w, hh), u)}"/><path class="ln" d="${p.rect(0, 0, w, hh, 1.3 * u, 5 * u)}"/><path class="ln ln2" d="${p.rect(1 * u, 1 * u, w - 2 * u, hh - 2 * u, 2 * u, 3 * u)}"/>`;
  }

  /** Selectable card: shading and a red loop wait for aria-pressed. */
  card(p, w, hh, u) {
    const r = Math.min(9 * u, hh * 0.16);
    return `<path class="bg" d="${p.blob(boxPts(0, 0, w, hh), u)}"/><path class="ht" d="${p.hatch([boxPts(3 * u, 3 * u, w - 6 * u, hh - 6 * u)], -0.92, 6.5 * u, 2.4 * u)}"/>`
      + `<path class="ln" d="${p.rect(0, 0, w, hh, 1.3 * u, 5 * u)}"/><path class="ln ln2" d="${p.rect(1 * u, 1 * u, w - 2 * u, hh - 2 * u, 2 * u, 3 * u)}"/>`
      + `<path class="sel" d="${p.rect(-r * 0.55, -r * 0.55, w + r * 1.1, hh + r * 1.1, 2.4 * u, 8 * u)}${p.rect(-r * 0.3, -r * 0.6, w + r * 0.7, hh + r, 2.8 * u, 6 * u)}"/>`;
  }

  /** Small choice: circled in red when picked. */
  chip(p, w, hh, u) {
    return `<path class="ln" d="${p.rect(0, 0, w, hh, 1 * u, 3 * u)}"/><path class="sel" d="${p.loop(w / 2, hh / 2, w / 2 + 5 * u, hh / 2 + 4 * u, 3 * u, 1.2)}"/>`;
  }

  /** Main action: shaded solid with the pencil. */
  solid(p, w, hh, u) {
    return `<path class="fill" d="${p.blob(boxPts(1.5 * u, 1.5 * u, w - 3 * u, hh - 3 * u), 1.4 * u)}"/><path class="scr" d="${p.hatch([boxPts(0, 0, w, hh)], -0.86, 4.2 * u, 3.2 * u, true)}"/>`
      + `<path class="ln" d="${p.rect(0, 0, w, hh, 1.4 * u, 6 * u)}"/>`;
  }

  /** Underline that is drawn on hover and focus. */
  under(p, w, hh, u) {
    const y = hh - 3 * u;
    return `<path class="ul" pathLength="1" d="${p.line(-2 * u, y, w + 8 * u, y - 2 * u, 2.4 * u)}"/><path class="ul ul2" pathLength="1" d="${p.line(w * 0.98, y + 3 * u, w * 0.12, y + 4 * u, 2.2 * u)}"/>`;
  }

  /** Loose scrap of paper with ragged sides. */
  note(p, w, hh, u) {
    const pts = [], step = 15 * u;
    for (let x = 0; x < w; x += step) pts.push([x, p.j(1.1 * u)]);
    for (let y = 0; y < hh; y += step) pts.push([w + p.j(1 * u), y]);
    for (let x = w; x > 0; x -= step) pts.push([x, hh + p.j(2.6 * u)]);
    for (let y = hh; y > 0; y -= step) pts.push([p.j(1 * u), y]);
    const d = p.blob(pts, 0.4 * u);
    return `<path class="shade" transform="translate(${N2(3 * u)} ${N2(5 * u)})" d="${d}"/><path class="bg" d="${d}"/>`;
  }

  /** Keycap. */
  key(p, w, hh, u) {
    return `<path class="bg" d="${p.blob(boxPts(0, 0, w, hh), 0.6 * u)}"/><path class="ht" d="${p.hatch([boxPts(2 * u, hh - 5 * u, w - 4 * u, 4 * u)], -0.9, 3 * u, 0.6 * u)}"/><path class="ln" d="${p.rect(0, 0, w, hh, 0.9 * u, 2 * u)}${p.line(2 * u, hh - 5 * u, w - 2 * u, hh - 5 * u, 0.8 * u)}"/>`;
  }

  /** Right side of a narrow page: a sheet torn by hand. */
  rip(p, w, hh, u) {
    const pts = [];
    let slow = 0;
    for (let y = -4; y < hh + 8; y += 6 * u) { slow = slow * 0.9 + p.j(1.5 * u); pts.push([w * 0.5 + slow + Math.sin(y / (83 * u)) * 3 * u + p.j(1.1 * u), y]); }
    const ring = (list) => `M-1 -4${list.map((e) => `L${N2(e[0])} ${N2(e[1])}`).join('')}L-1 ${hh + 8}Z`;
    return `<path class="shade" transform="translate(${N2(4 * u)} ${N2(3 * u)})" d="${ring(pts)}"/><path class="fibre" d="${ring(pts)}"/><path class="bg" d="${ring(pts.map((e) => [e[0] - 3.4 * u + p.j(1.6 * u), e[1]]))}"/>`;
  }

  /** Header rule: a blue layout line that runs past the text, graphite over the first part. */
  rule(p, w, hh, u) {
    const y = hh - 1;
    return `<path class="guide" d="${p.line(-26 * u, y, w + 10 * u, y + 1 * u, 1.6 * u)}${p.line(0, -10 * u, 0, hh + 14 * u, 1 * u)}"/><path class="ln" d="${p.line(-6 * u, y - 1 * u, Math.min(w, 330 * u), y, 1.6 * u)}"/>`;
  }

  /** Left side of the sheet: ripped along the wire holes. */
  tear(p, w, hh, u) {
    const pitch = 34 * u, x = w * 0.6;
    const edge = [];
    let holes = '';
    for (let y = -4; y < hh + 8; y += 5 * u) edge.push([w * 0.24 + p.j(2.2 * u) + Math.sin(y / (47 * u)) * 2.6 * u, y]);
    const soft = edge.map((e) => [e[0] + 3 * u + p.j(1.7 * u), e[1]]);
    const ring = (pts) => pts.map((e, i) => `${i ? 'L' : 'M'}${N2(e[0])} ${N2(e[1])}`).join('') + `L${w + 1} ${hh + 8}L${w + 1} -4Z`;
    for (let y = pitch * 0.6, i = 0; y < hh; y += pitch, i++) {
      const r = 5.6 * u, open = p.r.next() < 0.34;
      if (open) holes += `<path class="hole" d="${p.blob([[0, y - 2.4 * u], [x - r * 0.6, y - r * 0.8], [x + r * 0.7, y - r * 0.7], [x + r, y], [x + r * 0.7, y + r * 0.7], [x - r * 0.6, y + r * 0.8], [0, y + 3 * u]], 0.7 * u)}"/>`;
      else holes += `<path class="hole" d="${p.loop(x, y, r, r, 0.4 * u, 1)}Z"/>`;
      holes += `<path class="rim" d="${p.loop(x, y, r + 0.8 * u, r + 0.8 * u, 0.8 * u, 0.7)}"/>`;
    }
    return `<path class="shade" transform="translate(${N2(-3 * u)} ${N2(4 * u)})" d="${ring(edge)}"/><path class="fibre" d="${ring(edge)}"/><path class="bg" d="${ring(soft)}"/>${holes}`;
  }
}

// ============================================================================ copy and tables

const MODES = {
  duel: { name: 'Pojedynek', text: 'Każdy za siebie i jedno życie na rundę.' },
  ffa: { name: 'Każdy na każdego', text: 'Wracasz po 3 sekundach. Liczą się eliminacje.' },
  teams: { name: 'Drużyny', text: 'Dwa składy, rundy bez odradzania.' },
  waves: { name: 'Fale', text: 'Boty przychodzą falami, za każdym razem jest ich więcej.' },
};
const DUEL_LABEL = { 2: '1 na 1', 3: '1 na 1 na 1', 4: '1 na 1 na 1 na 1' };
const SKILLS = [[0.15, 'Świeżak'], [0.35, 'Amator'], [0.55, 'Wyjadacz'], [0.75, 'Zawodowiec'], [0.95, 'Bez litości']];
const PENCILS = ['#b52c1e', '#26568f', '#3f7a48', '#b8791a'];

const ACTIONS = [
  ['Ruch', [['forward', 'Do przodu'], ['back', 'Do tyłu'], ['left', 'W lewo'], ['right', 'W prawo'], ['jump', 'Skok'], ['crouch', 'Kucanie'], ['walk', 'Skradanie'], ['use', 'Drzwi']]],
  ['Walka', [['leanL', 'Wychylenie w lewo'], ['leanR', 'Wychylenie w prawo'], ['reload', 'Przeładowanie'], ['mode', 'Tryb ognia'], ['check', 'Sprawdzenie magazynka'], ['inspect', 'Oględziny broni'], ['melee', 'Cios ołówkiem'], ['grenade', 'Rzut']]],
  ['Sprzęt', [['slot1', 'Broń główna'], ['slot2', 'Broń boczna'], ['light', 'Latarka'], ['laser', 'Laser'], ['score', 'Tabela wyników']]],
];
const ACTION_NAME = {};
for (const g of ACTIONS) for (const a of g[1]) ACTION_NAME[a[0]] = a[1];

const KEY_NAMES = {
  Space: 'Spacja', ShiftLeft: 'Lewy Shift', ShiftRight: 'Prawy Shift', AltLeft: 'Lewy Alt', AltRight: 'Prawy Alt',
  ControlLeft: 'Lewy Ctrl', ControlRight: 'Prawy Ctrl', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', CapsLock: 'Caps Lock',
  ArrowUp: 'Strzałka w górę', ArrowDown: 'Strzałka w dół', ArrowLeft: 'Strzałka w lewo', ArrowRight: 'Strzałka w prawo',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: '\'',
  Comma: ',', Period: '.', Slash: '/', IntlBackslash: '<', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  PageUp: 'Page Up', PageDown: 'Page Down', NumpadEnter: 'Num Enter', NumpadAdd: 'Num +', NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num ,', Mouse1: 'Kółko myszy', Mouse3: 'Boczny myszy 1', Mouse4: 'Boczny myszy 2',
};
export function keyName(code) {
  if (!code) return 'brak';
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code.replace(/^Mouse/, 'Mysz ');
}

const NET_ERRORS = {
  'not-found': 'Nie ma pokoju o tym kodzie. Sprawdź litery albo poproś o nowy link.',
  full: 'Ten pokój jest pełny.',
  timeout: 'Pokój nie odpowiada. Sieć jednego z graczy może blokować połączenie.',
  network: 'Nie mamy połączenia z serwerem pokojów. Sprawdź internet i spróbuj ponownie.',
  closed: 'Gospodarz zamknął pokój.',
  lost: 'Połączenie z gospodarzem się urwało.',
  version: 'Gospodarz ma inną wersję gry. Odświeżcie stronę po obu stronach.',
  started: 'Mecz już trwa. Dołączysz, gdy się skończy.',
  kicked: 'Gospodarz usunął cię z pokoju.',
};
NET_ERRORS['peer-unavailable'] = NET_ERRORS['not-found'];
NET_ERRORS['server-error'] = NET_ERRORS['socket-error'] = NET_ERRORS.network;

const COMFORT = { shake: 0.3, lens: 0.25, freeAim: 0.4, grain: 0.2 };
const FULL = { shake: DEFAULTS.shake, lens: DEFAULTS.lens, freeAim: DEFAULTS.freeAim, grain: DEFAULTS.grain };
const same = (s, p) => { for (const k in p) if (Math.abs(s[k] - p[k]) > 0.001) return false; return true; };
const pct = (v) => Math.round(v * 100) + '%';
const comma = (v, n) => v.toFixed(n).replace('.', ',');

// ---------------------------------------------------------------------------- hints of the first match

const HINTS_KEY = 'grafit.hints.v1';
/** Two alternating drawings per hint, 120 x 84. */
const HINT_ART = (() => {
  const p = new Pen(207);
  const head = (x, y) => p.loop(x, y, 7.5, 7.5, 0.8, 1.12), run = (...pts) => p.poly(pts, 0.8, false, 40);
  const two = (a, b, under = '', over = '') => `${under}<g class="hf">${a}</g><g class="hf f2">${b}</g>${over}`;
  const ink = (d) => `<path class="ln" d="${d}"/>`, thin = (d) => `<path class="lt" d="${d}"/>`, red = (d) => `<path class="rd" d="${d}"/>`;
  const gun = (x, y, turn, k) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})" class="sc-gun"><use href="#w-sokol"/></g>`;
  const body = [[30, 15], [68, 15], [68, 32], [30, 32]], fore = [[68, 17], [98, 17], [98, 28], [68, 29]];
  const ground = ink(p.line(8, 78, 112, 77, 0.7)), wall = [[8, 8], [52, 8], [52, 78], [8, 78]];
  const mouse = (hot) => ink(p.loop(26, 46, 15, 21, 0.9, 1.1) + p.line(26, 25, 26, 41, 0.4) + p.line(12, 41, 40, 41, 0.5)) + (hot ? red(p.hatch([[[28, 26], [38, 33], [40, 40], [28, 40]]], -0.9, 2.4, 0.3)) : '');
  const mag = (x, y) => [[x, y], [x + 13, y], [x + 17, y + 27], [x + 4, y + 29]];
  const magazine = (x, y) => `<path class="pp" d="${p.blob(mag(x, y), 0)}"/>` + thin(p.hatch([mag(x, y)], -0.9, 2.6, 0.3)) + ink(p.poly(mag(x, y), 0.6));
  const slug = (x, y) => p.line(x, y, x + 9, y, 0.3) + p.line(x + 9, y, x + 13, y + 1.8, 0.2) + p.line(x + 13, y + 1.8, x + 9, y + 3.6, 0.2) + p.line(x + 9, y + 3.6, x, y + 3.6, 0.3) + p.line(x, y + 3.6, x, y, 0.2);
  return {
    move: two(ink(head(58, 14) + run([57, 22], [55, 46]) + run([55, 46], [70, 58], [72, 76], [78, 76]) + run([55, 46], [48, 62], [34, 70], [31, 66]) + run([57, 27], [68, 36], [76, 30]) + run([57, 27], [46, 36], [42, 44])),
      ink(head(61, 13) + run([60, 21], [58, 45]) + run([58, 45], [63, 60], [58, 76], [64, 76]) + run([58, 45], [64, 56], [52, 66], [48, 62]) + run([60, 26], [64, 38], [72, 38]) + run([60, 26], [54, 38], [55, 47])),
      ground + thin(p.line(20, 34, 36, 34, 0.6) + p.line(14, 44, 32, 44, 0.6) + p.line(20, 54, 34, 54, 0.6))),
    lean: two(ink(head(40, 24) + run([40, 32], [40, 56], [38, 77])), ink(head(66, 26) + run([61, 33], [44, 57], [42, 77]) + run([58, 37], [70, 43], [80, 38]) + p.line(78, 38, 95, 36, 0.5)),
      ground, `<path class="pp" d="${p.blob(wall, 0)}"/>` + thin(p.hatch([wall], -0.95, 4, 1)) + ink(p.rect(8, 8, 44, 70, 0.8, 3))),
    aim: two(mouse(false) + gun(75, 56, 26, 0.78), mouse(true) + gun(73, 45, 0, 0.78) + red(p.line(115, 42.5, 127, 42.5, 0.3)), ''),
    reload: two(magazine(50, 50), magazine(46, 31), '', `<path class="pp" d="${p.blob(body, 0)}"/>` + thin(p.hatch([fore], -0.95, 2.6, 0.3))
      + ink(p.poly(body, 0.6) + p.poly(fore, 0.5) + p.line(98, 20, 116, 20, 0.4) + p.line(98, 23.5, 116, 23.5, 0.4) + p.poly([[33, 32], [28, 46], [36, 47], [42, 32]], 0.5, false) + p.poly([[30, 18], [6, 19], [7, 38], [14, 37], [30, 28]], 0.6, false))),
    check: two(magazine(22, 24), magazine(22, 44) + ink(slug(21, 38.6) + slug(21, 33.4)) + thin(p.line(10, 32, 16, 35, 0.4) + p.line(13, 23, 18, 28, 0.4)),
      '', ink(p.poly([[66, 42], [78, 32], [92, 32], [104, 42], [92, 51], [78, 51], [66, 42]], 0.8, false, 40) + p.loop(85, 41.5, 6, 6, 0.6)) + `<path class="dot" d="${p.loop(85, 41.5, 2.2, 2.2, 0.2, 1)}"/>`),
  };
})();
const short = (code) => keyName(code).replace(/^Lewy |^Prawy /, '');
const HINTS = [
  { id: 'move', keys: (b) => [b.forward, b.left, b.back, b.right], text: (b) => `Tak się chodzi. ${short(b.walk)} to bezgłośne skradanie, ${short(b.crouch)} to kucanie.` },
  { id: 'lean', keys: (b) => [b.leanL, b.leanR], text: () => 'Wyjrzyj zza rogu. Zza ściany wystają ci tylko głowa i bark.' },
  { id: 'aim', keys: () => ['Mouse2'], text: () => 'Celujesz. Kulka leci tam, gdzie patrzy lufa, więc na środku ekranu nic nie ma.' },
  { id: 'reload', keys: (b) => [b.reload], text: () => 'Oddaj parę strzałów i przeładuj, zanim magazynek będzie pusty.' },
  { id: 'check', keys: (b) => [b.check], text: () => 'Zerknij, ile kulek zostało w magazynku. Potem licznik znika.' },
];

const SETUP_KEY = 'grafit.setup.v2', DOORS_KEY = 'grafit.doors.v1';
const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),a[href],[tabindex="0"]';
const FIRE_MODES = { auto: 'Ogień ciągły', burst: 'Seria', semi: 'Pojedynczy' };
const FIRE_MARKS = { semi: 1, burst: 3, auto: 6 };

// ============================================================================ workbench

/** What the bars of the armoury show. get: the number the match uses; bar: 0..1, longer is always better; low: less is better. */
const WEAPON_STATS = [
  { name: 'Siła trafienia', get: (d) => d.dmg * d.pellets, bar: (v) => Math.sqrt(v / 190), text: (v, d) => (d.pellets > 1 ? `${d.pellets} × ${d.dmg}` : String(d.dmg)) },
  { name: 'Szybkostrzelność', get: (d) => d.rpm, bar: (v) => v / 1050, text: (v) => v + '/min' },
  { name: 'Zasięg', get: (d) => d.range[1], bar: (v) => Math.sqrt(v / 220), text: (v) => Math.round(v) + ' m' },
  { name: 'Podrzut lufy', low: true, get: (d) => d.recoil.pitch * (0.6 + 0.4 * d.recoil.climb / 0.4), bar: (v) => 1.04 - Math.sqrt(v / 10.5), text: (v) => comma(v, 1) + '°' },
  { name: 'Szarpanie na boki', low: true, get: (d) => d.recoil.yaw, bar: (v) => 1.04 - Math.sqrt(v / 2.6), text: (v) => comma(v, 2) + '°' },
  { name: 'Składanie się', low: true, get: (d) => d.ads, bar: (v) => 1.1 - v * 1.9, text: (v) => comma(v, 2) + ' s' },
  { name: 'Rozrzut z biodra', low: true, get: (d) => d.hip, bar: (v) => 1.05 - Math.sqrt(v / 3.2), text: (v) => comma(v, 1) + '°' },
  { name: 'Magazynek', abs: '', get: (d) => d.mag, bar: (v) => Math.sqrt(v / 150), text: (v) => `${v} ${plural(v, 'kulka', 'kulki', 'kulek')}` },
  { name: 'Wymiana', low: true, get: (d) => (d.reload.style === 'tube' ? d.reload.start + d.reload.shell * d.mag + d.reload.end : d.reload.tactical), bar: (v) => 1.08 - v / 6.4, text: (v) => comma(v, 1) + ' s' },
  { name: 'Masa', low: true, abs: ' kg', get: (d) => d.mass, bar: (v) => 1.05 - v / 8.4, text: (v) => comma(v, 1) + ' kg' },
];
const signed = (v, unit) => (v > 0 ? '+' : '−') + (unit ? comma(Math.abs(v), 1) : String(Math.abs(Math.round(v)))) + unit;
const PART_SLOTS = [['sight', 'Celownik'], ['muzzle', 'Wylot lufy'], ['grip', 'Chwyt'], ['mag', 'Magazynek']];
const PART_SHORT = {
  iron: 'Muszka', dot: 'Kolimator', holo: 'Holograf', scope: 'Luneta', none: 'Nic', suppressor: 'Tłumik', brake: 'Hamulec', comp: 'Kompensator',
  vertical: 'Pionowy', angled: 'Skośny', stubby: 'Krótki', std: 'Zwykły', ext: 'Duży', fast: 'Szybki',
};
const BARE = { muzzle: 'Goła lufa: krótka, lekka, bez dodatków.', grip: 'Dłoń trzyma samo łoże. Nic nie waży.', mag: 'Taki, z jakim broń wyszła z warsztatu.' };
const NO_PART = { sight: 'Tylko muszka i szczerbinka.', muzzle: 'Na tę lufę nic nie wejdzie.', grip: 'Nie ma gdzie go przykręcić.', mag: 'Ładowanie bez wymiennego magazynka.' };

/** A small pencil drawing of every part, all on a 60 x 34 sheet. */
function partArt(k, v) {
  const p = new Pen(k.length * 37 + String(v).length * 11 + String(v).charCodeAt(0));
  const ln = (d) => `<path class="pi" d="${d}"/>`, thin = (d) => `<path class="pi th" d="${d}"/>`, red = (d) => `<path class="pi rd" d="${d}"/>`;
  const body = (pts, gap = 2.6) => `<path class="pi-bg" d="${p.blob(pts, 0)}"/>` + thin(p.hatch([pts], 0.8, gap, 0.25)) + ln(p.poly(pts, 0.35));
  const box = (x, y, w, q, gap) => body([[x, y], [x + w, y], [x + w, y + q], [x, y + q]], gap);
  if (k === 'muzzle') {
    const barrel = box(3, 14, v === 'none' ? 36 : 17, 7, 3.4);
    if (v === 'suppressor') return barrel + box(18, 10, 38, 15) + thin(p.line(26, 10, 26, 25, 0.3) + p.line(49, 10, 49, 25, 0.3));
    if (v === 'brake') return barrel + box(18, 10, 25, 15, 3.4) + ln(p.line(25, 13, 25, 22, 0.2) + p.line(31, 13, 31, 22, 0.2) + p.line(37, 13, 37, 22, 0.2)) + thin(p.line(26, 8, 22, 2, 0.4) + p.line(35, 8, 31, 2, 0.4) + p.line(26, 27, 22, 32, 0.4) + p.line(35, 27, 31, 32, 0.4));
    if (v === 'comp') return barrel + box(18, 11, 20, 13, 3.4) + ln(p.line(23, 11, 25, 16, 0.2) + p.line(29, 11, 31, 16, 0.2)) + thin(p.line(24, 8, 24, 2, 0.4) + p.line(29, 8, 29, 1, 0.4) + p.line(34, 8, 34, 2, 0.4));
    return barrel + thin(p.line(35, 13, 35, 22, 0.2));
  }
  if (k === 'grip') {
    const rail = box(4, 5, 52, 7, 3.4);
    if (v === 'vertical') return body([[25, 12], [35, 12], [34, 31], [26, 31]]) + rail;
    if (v === 'angled') return body([[14, 12], [45, 12], [42, 16], [23, 26], [17, 25]]) + rail;
    if (v === 'stubby') return body([[24, 12], [36, 12], [35, 20], [32, 23], [28, 23], [25, 20]]) + rail;
    return rail + thin(p.line(14, 5, 14, 12, 0.2) + p.line(30, 5, 30, 12, 0.2) + p.line(46, 5, 46, 12, 0.2));
  }
  if (k === 'mag') {
    if (v === 'ext') return body([[24, 2], [36, 2], [35, 15], [30, 32], [17, 30], [22, 15]]) + thin(p.line(22, 15, 35, 16, 0.2));
    if (v === 'fast') return body([[24, 4], [36, 4], [34, 21], [22, 20]]) + ln(p.loop(27, 25.5, 5.5, 5, 0.4, 1.05));
    return body([[24, 4], [36, 4], [33, 27], [20, 25]]) + thin(p.line(23, 9, 35, 10, 0.2));
  }
  if (k === 'sight') {
    if (v === 'dot') return box(16, 24, 28, 5, 3) + ln(p.loop(30, 14, 10.5, 10, 0.5, 1.05)) + `<path class="pi-dot" d="${p.loop(30, 14, 1.8, 1.8, 0.2, 1)}"/>`;
    if (v === 'holo') return box(10, 24, 40, 6, 3) + ln(p.rect(13, 4, 34, 20, 0.4, 2)) + red(p.loop(30, 14, 6, 6, 0.3, 1)) + `<path class="pi-dot" d="${p.loop(30, 14, 1.3, 1.3, 0.2, 1)}"/>`;
    if (v === 'scope') return body([[4, 8], [16, 8], [21, 12], [40, 12], [45, 6], [57, 6], [57, 26], [45, 26], [40, 20], [21, 20], [16, 24], [4, 24]], 3) + box(27, 7, 7, 5) + box(24, 20, 14, 7, 3);
    return ln(p.poly([[12, 28], [12, 12], [20, 12], [20, 20], [40, 20], [40, 12], [48, 12], [48, 28]], 0.4, false)) + ln(p.line(4, 29, 56, 29, 0.4)) + body([[28.4, 28], [28.4, 9], [31.6, 9], [31.6, 28]], 2);
  }
  if (k === 'laser') return box(4, 11, 20, 12, 3) + red(p.line(25, 17, 52, 17, 0.4)) + `<path class="pi-dot" d="${p.loop(54, 17, 2.2, 2.2, 0.2, 1)}"/>`;
  return body([[3, 12], [18, 12], [24, 8], [29, 8], [29, 26], [24, 26], [18, 22], [3, 22]], 3) + thin(p.line(32, 9, 55, 2, 0.6) + p.line(32, 14, 56, 11, 0.6) + p.line(32, 20, 56, 23, 0.6) + p.line(32, 25, 55, 32, 0.6));
}

// ============================================================================ UI

export class UI {
  constructor({ bus, settings, maps, weapons }) {
    this.bus = bus;
    this.settings = settings;
    this.maps = maps && maps.length ? maps : [{ id: 'none', name: 'Brak map', desc: '', size: 'duel', maxPlayers: 4 }];
    this.weapons = weapons;
    this.menuOpen = false;        // a full page (menu or pause) is on screen
    this.paused = false;
    this.stack = [];
    this.screens = {};
    this.lobbyState = null;
    this.busy = false;
    this._linkRead = false;
    this._openedAt = 0;

    this.root = document.getElementById('ui') || document.body.appendChild(h('div', { id: 'ui' }));
    this.root.textContent = '';
    injectDefs(this.root);
    this.frames = new Frames();
    this.setup = this._loadSetup();
    this.plans = {}; this.thumbs = {}; this.jobs = null; this.idling = false;

    this._buildHud();
    this._buildOverlays();
    this._buildPage();
    addEventListener('keydown', (e) => this._key(e));
    this.root.addEventListener('dragstart', (e) => e.preventDefault());
  }

  // -------------------------------------------------------------------------- small builders

  _f(el, kind) { return this.frames.add(el, kind); }
  _emit(name, a, b) { this.bus.emit(name, a, b); }
  _snd(name) { this.bus.emit('ui:sound', name); }

  _btn(label, kind, onClick, attrs) {
    const b = h('button', { type: 'button', class: 'btn btn-' + kind, ...attrs, on: { click: () => { this._snd('click'); onClick(b); } } }, h('span', { class: 'btn-t', text: label }));
    if (kind === 'solid') this._f(b, 'solid'); else if (kind === 'plain') this._f(b, 'box'); else this._f(b, 'under');
    return b;
  }

  _back(label = 'Wróć') { return this._btn(label, 'text', () => this.back(), { class: 'btn btn-text back' }); }

  _head(title, extra) {
    return this._f(h('header', { class: 'hdr' }, this._back(), h('h1', { text: title }), extra || null), 'rule');
  }

  /** Choice chips. opts: [value, label]. */
  _chips(label, opts, get, set) {
    const btns = [];
    const row = h('div', { class: 'chips', role: 'group', 'aria-label': label });
    const el = h('div', { class: 'field' }, h('span', { class: 'lab', text: label }), row);
    const fill = (list) => {
      row.textContent = ''; btns.length = 0;
      for (const [v, text] of list) {
        const b = this._f(h('button', { type: 'button', class: 'chip', on: { click: () => { this._snd('toggle'); set(v); el.refresh(); } } }, h('span', { text })), 'chip');
        btns.push([v, b]); row.append(b);
      }
    };
    fill(opts);
    el.fill = fill;
    el.refresh = () => { const cur = get(); for (const [v, b] of btns) b.setAttribute('aria-pressed', String(v === cur)); };
    el.lock = (on) => { for (const x of btns) x[1].disabled = on; };
    el.btns = btns;
    return el;
  }

  _slider(label, min, max, step, get, set, fmt, hint) {
    const id = 'f' + (this._ids = (this._ids || 0) + 1);
    const out = h('output', { class: 'val', for: id });
    const input = h('input', { type: 'range', id, min, max, step, class: 'range', 'aria-describedby': hint ? id + 'h' : null });
    const el = h('div', { class: 'field slide' }, h('label', { class: 'lab', for: id, text: label }), out, input, hint ? h('p', { class: 'hint', id: id + 'h', text: hint }) : null);
    const paint = (v) => {
      input.style.setProperty('--v', String(clamp01((v - min) / (max - min))));
      const t = fmt(v); setText(out, t); input.setAttribute('aria-valuetext', t);
    };
    input.addEventListener('input', () => { const v = parseFloat(input.value); paint(v); set(v); });
    input.addEventListener('change', () => this._snd('toggle'));
    el.refresh = () => { const v = get(); input.value = String(v); paint(v); };
    el.lock = (on) => { input.disabled = on; };
    el.input = input;
    return el;
  }

  _check(label, get, set, hint) {
    const p = new Pen((this._ids = (this._ids || 0) + 1) + 700);
    const input = h('input', { type: 'checkbox' });
    const text = h('span', { class: 'chk-t' }, h('span', { text: label }), hint ? h('small', { text: hint }) : null);
    const el = h('label', { class: 'chk' }, input,
      svg('0 0 24 24', `<path class="ln" d="${p.rect(3, 4, 17, 17, 0.8, 2)}"/><path class="tick" pathLength="1" d="M5 12.500Q8 15 10.500 19Q14 9 23 1.500"/>`, 'chk-b'), text);
    input.addEventListener('change', () => { this._snd('toggle'); set(input.checked); });
    el.refresh = () => { input.checked = !!get(); };
    el.lock = (on, why) => { input.disabled = on; el.classList.toggle('off', on); if (hint || why) setText(text.lastChild, on && why ? why : hint || ''); };
    el.input = input;
    return el;
  }

  _stepper(label, get, set, range, fmt) {
    const out = h('output', { class: 'val step-v' });
    const mk = (d, sign, name) => {
      const b = this._f(h('button', { type: 'button', class: 'step', 'aria-label': `${label}: ${name}`, on: { click: () => { this._snd('toggle'); const [a, z, s = 1] = range(); set(clamp(get() + d * s, a, z)); el.refresh(); } } }, h('span', { text: sign })), 'box');
      return b;
    };
    const dec = mk(-1, '−', 'mniej'), inc = mk(1, '+', 'więcej');
    const lab = h('span', { class: 'lab', text: label });
    const el = h('div', { class: 'field stepper' }, lab, dec, out, inc);
    let locked = false;
    el.refresh = () => { const v = get(), [a, z] = range(); setText(out, fmt ? fmt(v) : String(v)); dec.disabled = locked || v <= a; inc.disabled = locked || v >= z; };
    el.lock = (on) => { locked = on; el.refresh(); };
    el.label = (t) => setText(lab, t);
    return el;
  }

  // -------------------------------------------------------------------------- drawings made in the background

  /** Map card picture; blank guides until the plan is ready. */
  _plan(id) { const el = svg(`0 0 ${PLAN_W} ${PLAN_H}`, this.plans[id] || PLAN_BLANK, 'mapart'); el.setAttribute('data-plan', id); return el; }

  /** Weapon picture made from the real model; the hand-drawn outline stands in until it is ready. */
  _gun(d) {
    const hand = d.slot === 2, el = h('span', { class: 'gunpic ' + (hand ? 'hand' : 'long'), 'data-gun': d.id });
    if (this.thumbs[d.id]) el.append(h('img', { src: this.thumbs[d.id], alt: '', draggable: 'false' })); else el.append(gunDoodle(d, hand ? 'hand' : 'long'));
    return el;
  }

  /** One small job per idle moment, and only while a menu is open. */
  _work() {
    if (!this.jobs) {
      this.jobs = [];
      const l = this.settings.loadout, ids = [l.primary, l.secondary];
      for (const id in this.weapons) if (!ids.includes(id)) ids.push(id);
      const pic = (id) => () => {
        const d = this.weapons[id];
        if (!d || !(this.thumbs[id] = weaponThumb(d, d.slot === 2 ? 240 : 480, 160))) return;
        for (const el of this.root.querySelectorAll(`[data-gun="${id}"]`)) el.replaceChildren(h('img', { src: this.thumbs[id], alt: '', draggable: 'false' }));
      };
      this.jobs.push(...ids.slice(0, 2).map(pic), ...this.maps.map((m) => () => this._drawPlan(m.id)), ...ids.slice(2).map(pic));
    }
    if (this.idling || !this.jobs.length) return;
    this.idling = true;
    const later = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 900 }) : (f) => setTimeout(f, 60);
    later(async () => {
      if (this.menuOpen) {
        try { await this.jobs.shift()(); } catch (err) { console.warn('GRAFIT: drawing skipped', err); }
      }
      this.idling = false;
      if (this.menuOpen) setTimeout(() => this._work(), 40);
    });
  }

  async _drawPlan(id) {
    if (!this.kit) {
      const [w, m, materials] = await Promise.all([import('../world/world.js'), import('../world/maps.js'), import('../render/materials.js')]);
      this.kit = { World: w.World, buildMap: m.buildMap, materials };
    }
    const art = (this.plans[id] = mapPlan(id, this.kit));
    for (const el of this.root.querySelectorAll(`[data-plan="${id}"]`)) el.replaceWith(this._plan(id));
    return art;
  }

  // -------------------------------------------------------------------------- navigation

  _buildPage() {
    this.page = h('main', { class: 'page', hidden: true });
    this.sheet = h('div', { class: 'sheet' });
    this.page.append(h('div', { class: 'mat' }), this._f(h('div', { class: 'tear' }), 'tear'), this.sheet, this._f(h('div', { class: 'rip' }), 'rip'));
    this.root.append(this.page);
  }

  _screen(name) {
    if (!this.screens[name]) {
      const el = this['_s_' + name]();
      el.classList.add('screen', 's-' + name);
      el.hidden = true;
      this.sheet.append(el);
      this.screens[name] = el;
    }
    return this.screens[name];
  }

  _open(name) {
    const prev = this.current;
    if (prev && prev !== name) {
      const p = this.screens[prev];
      p.lastFocus = p.contains(document.activeElement) ? document.activeElement : null;
      p.hidden = true;
      if (p.leave) p.leave();
    }
    const el = this._screen(name);
    this.current = name;
    this.page.className = 'page page-' + name + (this.paused ? ' in-game' : '');
    this.page.hidden = false;
    this.menuOpen = true;
    el.hidden = false;
    if (el.enter) el.enter();
    this._work();
    if (prev !== name) {
      const f = el.lastFocus && el.contains(el.lastFocus) && !el.lastFocus.disabled ? el.lastFocus : el.querySelector('[data-first]') || el.querySelector(FOCUSABLE);
      if (f) f.focus({ preventScroll: true });
    }
  }

  go(name) { this.stack.push(name); this._open(name); }

  back() {
    if (this._bind) { this._endBind(); return; }
    this._snd('back');
    if (this.current === 'lobby') { this._emit('ui:leave'); this.lobbyState = null; }
    if (this.current === 'online' && this.busy) this._abandon();
    if (this.stack.length > 1) { this.stack.pop(); this._open(this.stack[this.stack.length - 1]); }
    else if (this.paused) this._emit('ui:resume');
  }

  _closePage() {
    const p = this.current && this.screens[this.current];
    if (p) { p.hidden = true; if (p.leave) p.leave(); }
    if (this._bind) this._endBind();
    this.current = null; this.stack.length = 0; this.menuOpen = false; this.paused = false;
    this.page.hidden = true;
    if (this.root.contains(document.activeElement)) document.activeElement.blur();
  }

  showMenu() {
    this._hideOverlays();
    this._hudOff();
    this.paused = false; this.lobbyState = null;
    this._setBusy(null);
    this.stack = ['main'];
    this._open('main');
    if (!this._linkRead) {
      this._linkRead = true;
      const code = this._codeFrom(location.search);
      if (code) this.openJoin(code);
    }
  }

  /** Opens "Dołącz" with the code already filled in. */
  openJoin(code) { this.stack = ['main', 'online']; this._open('online'); this.screens.online.fill(code); }

  showPause(on) {
    if (on) {
      if (this.paused && this.menuOpen) return;
      this.scoreboard(false);
      this.paused = true;
      this._openedAt = performance.now();
      this.stack = ['pause'];
      this._open('pause');
    } else if (this.paused) this._closePage();
  }

  hideAll() {
    const loading = !this.o.load.hidden, m = this._late;
    if (this.menuOpen) this._closePage();
    this._hideOverlays();
    this._late = null;
    if (loading && m) this.message(m[0], m[1], m[2]);     // announced while the map was still being drawn
  }

  _layer() {
    if (!this.o.end.hidden) return this.o.end;
    return this.menuOpen ? this.screens[this.current] : null;
  }

  _key(e) {
    if (this._bind) return;       // the rebinding listener owns the keyboard
    const layer = this._layer();
    if (!layer) return;
    const t = e.target, tag = t && t.tagName, isText = tag === 'INPUT' && t.type === 'text', isRange = tag === 'INPUT' && t.type === 'range';
    if (e.code === 'Escape') {
      // The very press that released the pointer must not close the pause page again.
      if (layer === this.o.end || (this.paused && performance.now() - this._openedAt < 350)) return;
      if (!(this.current === 'main')) { e.preventDefault(); this.back(); }
      return;
    }
    const dx = e.code === 'ArrowLeft' ? -1 : e.code === 'ArrowRight' ? 1 : 0;
    const dy = e.code === 'ArrowUp' ? -1 : e.code === 'ArrowDown' ? 1 : 0;
    if (!dx && !dy) return;
    if (dx && (isText || isRange)) return;
    e.preventDefault();
    this._move(layer, dx, dy);
  }

  /** Arrow keys walk to the nearest control in that direction. */
  _move(layer, dx, dy) {
    const all = layer.querySelectorAll(FOCUSABLE);
    const cur = layer.contains(document.activeElement) ? document.activeElement : null;
    if (!cur) { if (all[0]) all[0].focus(); return; }
    const a = cur.getBoundingClientRect();
    let best = null, score = Infinity;
    for (const el of all) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      if (!b.width) continue;
      const along = dx ? (dx > 0 ? b.left - a.left : a.right - b.right) : dy > 0 ? b.top - a.top : a.bottom - b.bottom;
      if (along < 4) continue;
      const side = dx ? Math.max(0, b.top - a.bottom, a.top - b.bottom) : Math.max(0, b.left - a.right, a.left - b.right);
      const off = dx ? Math.abs(b.top + b.bottom - a.top - a.bottom) / 2 : Math.abs(b.left - a.left);
      const v = along + side * 3 + off * 0.25;
      if (v < score) { score = v; best = el; }
    }
    if (best) { best.focus(); best.scrollIntoView({ block: 'nearest' }); }
  }

  // -------------------------------------------------------------------------- match setup shared by solo and lobby

  _loadSetup() {
    // The first opponent is an easy one: somebody new should get to see more than the death card.
    const d = { mode: 'duel', players: 2, map: '', rounds: 5, target: 20, side: 2, foes: 5, wave: 4, skill: 0.35, fill: true };
    let s = null;
    try { s = JSON.parse(localStorage.getItem(SETUP_KEY) || 'null'); } catch { /* corrupted or blocked storage */ }
    if (s && typeof s === 'object') for (const k in d) if (typeof s[k] === typeof d[k]) d[k] = s[k];
    if (!MODES[d.mode]) d.mode = 'duel';
    d.players = clamp(Math.round(d.players), 2, 4) || 2;
    if (!this.maps.some((m) => m.id === d.map)) d.map = '';
    this._fitMap(d);
    return d;
  }

  _saveSetup() { try { localStorage.setItem(SETUP_KEY, JSON.stringify(this.setup)); } catch { /* private mode */ } }

  _capacity(s) { const m = this.maps.find((x) => x.id === s.map); return m ? m.maxPlayers : 4; }
  _biggest() { let n = 2; for (const m of this.maps) n = Math.max(n, m.maxPlayers); return n; }

  _seats(s) {
    if (s.mode === 'duel') return s.players;
    if (s.mode === 'ffa') return s.foes + 1;
    if (s.mode === 'teams') return s.side * 2;
    return 1;
  }

  /** Picks a map of the right size when the current one does not suit the mode. */
  _fitMap(s, force = false) {
    const cur = this.maps.find((m) => m.id === s.map);
    if (cur && !force && cur.maxPlayers >= Math.min(this._seats(s), cur.maxPlayers)) return;
    s.map = this.maps[0].id;               // the list opens with the map we want people to see first
  }

  /** What the game receives in 'ui:play', 'ui:host', 'ui:config' and 'ui:start'. */
  _config(s, humans = 1, online = false) {
    const seats = online && s.mode === 'waves' ? 8 : this._seats(s);
    const cfg = { mode: s.mode, map: s.map, players: seats, bots: 0, skill: s.skill, rounds: 0, fill: s.fill };
    if (s.mode === 'waves') cfg.bots = s.wave;
    else cfg.bots = online && !s.fill ? 0 : Math.max(0, seats - humans);
    if (s.mode === 'duel' || s.mode === 'teams') cfg.rounds = s.rounds;
    else if (s.mode === 'ffa') cfg.rounds = s.target;
    return cfg;
  }

  /** Mode cards. `s` is the live setup object. */
  _modePicker(s, changed, compact) {
    const cards = [];
    const pick = (mode, players) => {
      const other = s.mode !== mode && (s.mode === 'duel' || mode === 'duel');
      s.mode = mode; if (players) s.players = players;
      this._fitMap(s, other);
      this._snd('toggle'); changed();
    };
    const duel = h('div', { class: 'duels' });
    for (let n = 2; n <= 4; n++) {
      const art = h('span', { class: 'faces faces' + n, 'aria-hidden': 'true' });
      for (let i = 0; i < n; i++) {
        if (i) art.append(h('i', { text: 'vs' }));
        const f = headDoodle(i + n, ''); f.style.color = PENCILS[i]; art.append(f);
      }
      const b = this._f(h('button', { type: 'button', class: 'card duel', 'data-first': n === 2 ? true : null, on: { click: () => pick('duel', n) } },
        art, h('strong', { text: DUEL_LABEL[n] }), compact ? null : h('small', { text: n === 2 ? 'Ty i jeden przeciwnik' : n === 3 ? 'Trzech, każdy sam' : 'Czterech, każdy sam' })), 'card');
      cards.push([b, () => s.mode === 'duel' && s.players === n]); duel.append(b);
    }
    const rest = h('div', { class: 'others' });
    for (const id of ['ffa', 'teams', 'waves']) {
      const b = this._f(h('button', { type: 'button', class: 'card other', on: { click: () => pick(id) } }, h('strong', { text: MODES[id].name }), compact ? null : h('small', { text: MODES[id].text })), 'card');
      cards.push([b, () => s.mode === id]); rest.append(b);
    }
    const el = h('div', { class: 'modes' + (compact ? ' compact' : '') },
      h('div', { class: 'cap' }, h('h2', { text: MODES.duel.name }), compact ? null : h('p', { text: MODES.duel.text })), duel, rest);
    el.refresh = () => { for (const [b, on] of cards) b.setAttribute('aria-pressed', String(on())); };
    el.lock = (on) => { for (const c of cards) c[0].disabled = on; };
    return el;
  }

  _mapPicker(s, changed) {
    const cards = [];
    const grid = h('div', { class: 'maps' });
    this.maps.forEach((m) => {
      const b = this._f(h('button', { type: 'button', class: 'card map' + (m.dark ? ' dark' : ''), title: m.desc || null, on: { click: () => { s.map = m.id; this._snd('toggle'); changed(); } } },
        this._plan(m.id), h('strong', { text: m.name }), h('small', null, h('span', { text: m.size === 'duel' ? 'mała, ' : 'średnia, ' }), 'do ' + m.maxPlayers + ' osób'),
        m.dark ? h('small', { class: 'lampnote' }, svg('0 0 60 34', partArt('light'), 'part-a'), 'potrzebna latarka') : null), 'card');
      cards.push([b, m]); grid.append(b);
    });
    const desc = h('p', { class: 'mapdesc' }), warn = h('p', { class: 'mapwarn', hidden: true });
    const el = h('div', { class: 'mapbox' + (this.maps.length > 4 ? ' many' : '') }, h('h2', { text: 'Mapa' }), grid, desc, warn);
    let locked = false;
    el.refresh = () => {
      for (const [b, m] of cards) { b.setAttribute('aria-pressed', String(m.id === s.map)); b.disabled = locked; }
      const m = this.maps.find((x) => x.id === s.map);
      const o = this.settings.loadout, id = o.primary, bare = m && m.dark && this.weapons[id] && !modsOf(o, id).light;
      setText(desc, !m ? '' : (m.desc || '') + (m.dark ? ` Latarkę zapala i gasi ${keyName(this.settings.binds.light)}, jej snop widzą wszyscy.` : ''));
      setText(warn, bare ? `${this.weapons[id].name} nie ma latarki. Zamontujesz ją w arsenale.` : '');
      show(warn, !!bare);
    };
    el.lock = (on) => { locked = on; el.refresh(); };
    return el;
  }

  _rules(s, changed, online) {
    const max = () => this._capacity(s);
    const side = this._stepper('Skład drużyny', () => s.side, (v) => { s.side = v; changed(); }, () => [1, Math.max(1, Math.floor(max() / 2))], (v) => `${v} na ${v}`);
    const foes = this._stepper(online ? 'Miejsc w grze' : 'Przeciwnicy', () => s.foes, (v) => { s.foes = v; changed(); }, () => [1, max() - 1], online ? (v) => String(v + 1) : (v) => `${v} ${plural(v, 'bot', 'boty', 'botów')}`);
    const wave = this._stepper('Pierwsza fala', () => s.wave, (v) => { s.wave = v; changed(); }, () => [2, 9], (v) => `${v} ${plural(v, 'bot', 'boty', 'botów')}`);
    const rounds = this._chips('Do ilu wygranych rund', [[3, '3'], [5, '5'], [7, '7'], [10, '10']], () => s.rounds, (v) => { s.rounds = v; changed(); });
    const target = this._chips('Do ilu eliminacji', [[10, '10'], [20, '20'], [30, '30'], [50, '50']], () => s.target, (v) => { s.target = v; changed(); });
    const fill = online ? this._check('Wolne miejsca zajmą boty', () => s.fill, (v) => { s.fill = v; changed(); }) : null;
    const at = () => { let k = 0; SKILLS.forEach((x, i) => { if (Math.abs(x[0] - s.skill) < Math.abs(SKILLS[k][0] - s.skill)) k = i; }); return k; };
    const skill = this._slider('Poziom botów', 0, SKILLS.length - 1, 1, at, (i) => { s.skill = SKILLS[i][0]; changed(); }, (i) => SKILLS[i][1]);
    const all = [side, foes, wave, rounds, target, fill, skill].filter(Boolean);
    const el = h('div', { class: 'rules' }, ...all);
    el.refresh = () => {
      const cap = max();
      s.side = clamp(s.side, 1, Math.max(1, Math.floor(cap / 2))); s.foes = clamp(s.foes, 1, cap - 1);
      show(side, s.mode === 'teams'); show(foes, s.mode === 'ffa'); show(wave, s.mode === 'waves');
      show(rounds, s.mode === 'duel' || s.mode === 'teams'); show(target, s.mode === 'ffa');
      // Waves set their own difficulty: every next one shoots better.
      if (fill) show(fill, s.mode !== 'waves');
      show(skill, s.mode !== 'waves' && (!fill || s.fill));
      for (const c of all) c.refresh();
    };
    el.lock = (on) => { for (const c of all) c.lock(on); };
    return el;
  }

  // -------------------------------------------------------------------------- screens

  _s_main() {
    const item = (label, sub, to, big) => {
      const b = h('button', { type: 'button', class: 'nav' + (big ? ' big' : ''), 'data-first': to === 'solo' ? true : null, on: { click: () => { this._snd('click'); this.go(to); } } },
        this._f(h('span', { class: 'nav-t', text: label }), 'under'), sub ? h('small', { text: sub }) : null);
      return b;
    };
    const who = h('strong', { class: 'who' });
    const guns = h('div', { class: 'who-guns' });
    const note = this._f(h('button', { type: 'button', class: 'note', on: { click: () => { this._snd('click'); this.go('arsenal'); } } },
      h('span', { class: 'tape t1' }), h('small', { text: 'Wychodzisz jako' }), who, guns), 'note');
    const full = this._btn('Pełny ekran', 'text', () => {
      if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => this.toast('Przeglądarka nie pozwoliła na pełny ekran.'));
    });
    show(full, !!document.fullscreenEnabled);
    document.addEventListener('fullscreenchange', () => setText(full.querySelector('.btn-t'), document.fullscreenElement ? 'Zwiń pełny ekran' : 'Pełny ekran'));
    const el = h('section', { 'aria-label': 'Menu główne' },
      h('div', { class: 'main-l' },
        h('h1', { class: 'logo', 'aria-label': 'GRAFIT' }, svg('-20 0 620 138', logoMarkup(), 'logo-art')),
        h('p', { class: 'tag', text: 'Strzelanka narysowana ołówkiem' }),
        h('nav', { 'aria-label': 'Menu' },
          item('Graj solo', 'Pojedynek z botami, drużyny albo fale', 'solo', true),
          item('Zagraj z kolegami', 'Zakładasz pokój i wysyłasz link', 'online', true),
          h('div', { class: 'nav-small' }, item('Arsenał', null, 'arsenal'), item('Ustawienia', null, 'settings'), item('Sterowanie', null, 'controls'))),
        h('div', { class: 'main-foot' }, full)),
      note);
    el.enter = () => {
      const l = this.settings.loadout, a = this.weapons[l.primary], b = this.weapons[l.secondary];
      setText(who, this.settings.name);
      guns.textContent = '';
      for (const d of [a, b]) if (d) guns.append(h('span', null, this._gun(d), h('b', { text: d.name })));
    };
    return el;
  }

  _s_solo() {
    const s = this.setup;
    const changed = () => { this._saveSetup(); refresh(); };
    const modes = this._modePicker(s, changed), maps = this._mapPicker(s, changed), rules = this._rules(s, changed, false);
    const sum = h('p', { class: 'sum' });
    const start = this._btn('Zaczynamy', 'solid', () => this._emit('ui:play', this._config(s)));
    const refresh = () => {
      modes.refresh(); maps.refresh(); rules.refresh();
      const c = this._config(s), who = s.mode === 'duel' ? DUEL_LABEL[s.players] : s.mode === 'teams' ? `${s.side} na ${s.side}` : MODES[s.mode].name;
      const m = this.maps.find((x) => x.id === s.map);
      setText(sum, `${who}, ${m ? m.name : ''}` + (s.mode === 'waves' ? ', dziesięć fal' : `, do ${c.rounds} ${s.mode === 'ffa' ? 'eliminacji' : 'wygranych'}`));
    };
    const el = h('section', { 'aria-label': 'Graj solo' }, this._head('Graj solo'),
      h('div', { class: 'cols' }, h('div', { class: 'col-a' }, modes, h('div', { class: 'solo-rules' }, rules)), h('div', { class: 'col-b' }, maps, h('div', { class: 'go' }, sum, start))));
    el.enter = refresh;
    return el;
  }

  _codeFrom(text) {
    const s = String(text || '');
    const m = /[?&#]pokoj=([A-Za-z0-9]{5})(?![A-Za-z0-9])/.exec(s);
    if (m) return m[1].toUpperCase();
    const c = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return c.length === 5 ? c : '';
  }

  _nameField() {
    const input = h('input', { type: 'text', id: 'nick' + (this._ids = (this._ids || 0) + 1), class: 'txt', maxlength: 16, autocomplete: 'off', spellcheck: 'false' });
    const el = this._f(h('div', { class: 'field name' }, h('label', { class: 'lab', for: input.id, text: 'Twój nick' }), input), 'rule');
    input.addEventListener('keydown', (e) => e.stopPropagation());
    input.addEventListener('change', () => {
      const v = input.value.replace(/\s+/g, ' ').trim().slice(0, 16) || DEFAULTS.name;
      input.value = v; this.settings.name = v; this._changed('name');
    });
    el.refresh = () => { input.value = this.settings.name; };
    return el;
  }

  _s_online() {
    const name = this._nameField();
    const cells = [], row = h('div', { class: 'code-cells', 'aria-hidden': 'true' });
    for (let i = 0; i < 5; i++) { const c = this._f(h('span', { class: 'cell' }, h('b')), 'box'); cells.push(c.lastChild); row.append(c); }
    const input = h('input', { type: 'text', class: 'code-in', maxlength: 80, inputmode: 'text', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Kod pokoju, pięć znaków' });
    const paint = () => {
      const v = this._codeFrom(input.value) || input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
      if (input.value !== v) input.value = v;
      for (let i = 0; i < 5; i++) { setText(cells[i], v[i] || ''); cells[i].parentNode.classList.toggle('next', i === Math.min(4, v.length)); }
      join.disabled = v.length !== 5 || this.busy;
    };
    input.addEventListener('input', paint);
    input.addEventListener('keydown', (e) => { if (e.code === 'Enter' && !join.disabled) join.click(); if (e.code !== 'Escape' && !e.code.startsWith('Arrow')) e.stopPropagation(); });
    const host = this._btn('Stwórz pokój', 'solid', () => {
      this._setBusy('Zakładamy pokój…');
      this._emit('ui:host', { name: this.settings.name, ...this._config(this.setup, 1, true) });
    }, { 'data-first': true });
    const join = this._btn('Dołącz', 'solid', () => {
      this._setBusy('Szukamy pokoju ' + input.value + '…');
      this._emit('ui:join', { code: input.value, name: this.settings.name });
    });
    const status = h('p', { class: 'net', role: 'status' });
    const cancel = this._btn('Przerwij', 'text', () => this._abandon());
    const el = h('section', { 'aria-label': 'Zagraj z kolegami' }, this._head('Zagraj z kolegami'),
      h('div', { class: 'on-top' }, name),
      h('div', { class: 'on-cols' },
        h('div', { class: 'on-a' }, h('h2', { text: 'Zakładasz grę' }), h('p', { text: 'Dostaniesz kod i link do wysłania. Tryb i mapę wybierzesz już w pokoju, gdy inni będą dochodzić.' }), host),
        h('div', { class: 'on-b' }, h('h2', { text: 'Masz kod' }), h('div', { class: 'code' }, row, input), join)),
      h('div', { class: 'on-net' }, status, cancel), svg('-20 0 800 318', crewMarkup(), 'crew'));
    el.sync = () => {
      const t = this.busy || this.netError || '';
      setText(status, t); status.classList.toggle('bad', !this.busy && !!this.netError);
      show(cancel, !!this.busy); host.disabled = !!this.busy; paint();
    };
    el.enter = () => { name.refresh(); el.sync(); };
    el.fill = (code) => { input.value = code; paint(); (join.disabled ? input : join).focus(); };
    return el;
  }

  /** The player gave up on connecting: whatever the network still says about it is ignored. */
  _abandon() { this._dropped = true; this._setBusy(null); this._emit('ui:leave'); }

  _setBusy(text, error = '') {
    if (text) this._dropped = false;
    this.busy = text || false; this.netError = error;
    if (this.screens.online) this.screens.online.sync();
  }

  _s_lobby() {
    const s = (this.lobbySetup = { ...this.setup });
    const changed = () => {
      Object.assign(this.setup, s); this._saveSetup(); this._fresh = true;
      this._emit('ui:config', this._config(s, this._humans(), true));
      el.sync();
    };
    const modes = this._modePicker(s, changed, true), maps = this._mapPicker(s, changed), rules = this._rules(s, changed, true);
    const code = h('strong', { class: 'bigcode' });
    const copied = h('span', { class: 'copied', role: 'status' });
    const link = this._btn('Kopiuj link do pokoju', 'plain', async () => {
      const url = this._link();
      try { await navigator.clipboard.writeText(url); setText(copied, 'Skopiowane. Wklej go kolegom.'); }
      catch { linkBox.hidden = false; linkBox.value = url; linkBox.focus(); linkBox.select(); setText(copied, 'Przeglądarka blokuje schowek. Skopiuj link ręcznie.'); }
    });
    const linkBox = h('input', { type: 'text', class: 'txt linkbox', readonly: true, hidden: true, 'aria-label': 'Link do pokoju' });
    const list = h('ul', { class: 'folk' });
    const rows = [];
    const waitTxt = h('p', { class: 'sum' });
    const start = this._btn('Zaczynamy', 'solid', () => this._emit('ui:start', this._config(s, this._humans(), true)), { 'data-first': true });
    const ready = this._btn('Jestem gotowy', 'solid', () => {
      const st = this.lobbyState, me = st && st.players.find((p) => p.id === st.meId);
      this._emit('ui:ready', !(me && me.ready));
    });
    const who = h('p', { class: 'hostnote', text: 'Tryb i mapę ustawia gospodarz.' });
    const el = h('section', { 'aria-label': 'Pokój' }, this._head('Pokój'),
      h('div', { class: 'cols' },
        h('div', { class: 'col-a' },
          this._f(h('div', { class: 'ticket' }, h('span', { class: 'tape t1' }), h('small', { text: 'Kod pokoju' }), code, h('div', { class: 'ticket-r' }, link, linkBox, copied)), 'note'),
          list, h('div', { class: 'go' }, waitTxt, start, ready)),
        h('div', { class: 'col-b' }, who, modes, maps, rules)));
    el.enter = () => { setText(copied, ''); linkBox.hidden = true; el.sync(); };
    el.sync = () => {
      const st = this.lobbyState;
      if (!st) return;
      if (st.config && !(st.isHost && this._fresh)) this._adopt(s, st.config);
      const players = st.players || [], host = !!st.isHost;
      setText(code, st.code || '');
      modes.refresh(); maps.refresh(); rules.refresh();
      modes.lock(!host); maps.lock(!host); rules.lock(!host);
      el.classList.toggle('guest', !host); show(who, !host); show(start, host); show(ready, !host);
      const seats = Math.max(s.mode === 'waves' ? Math.min(8, Math.max(4, players.length + 1)) : this._seats(s), players.length);
      while (rows.length < seats) {
        const face = headDoodle(rows.length), nm = h('b'), info = h('small'), tick = svg('0 0 24 24', '<path class="tick" pathLength="1" d="M4 12.500Q8 15 10.500 20Q14 9 22 3"/>', 'rdy');
        const at = rows.length, out = h('button', { type: 'button', class: 'kick', on: { click: () => { const p = this.lobbyState && this.lobbyState.players[at]; if (p) { this._snd('back'); this._emit('ui:kick', p.id); } } } }, h('span', { text: 'Usuń' }));
        const li = h('li', null, face, nm, info, out, tick);
        rows.push({ li, face, nm, info, out, tick }); list.append(li);
      }
      let waiting = '', left = 0;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i], p = players[i];
        show(r.li, i < seats);
        if (i >= seats) continue;
        r.li.className = p ? 'taken' : 'empty';
        setText(r.nm, p ? nameOf(p) || 'Bez nazwy' : s.mode === 'waves' || !s.fill ? 'Wolne miejsce' : 'Wolne, na razie bot');
        r.face.style.color = p ? cssColor(p.color, PENCILS[i % 4]) : '';
        const isMe = p && p.id === st.meId, ok = p && (p.host || p.ready || p.bot);
        setText(r.info, !p ? '' : [isMe ? 'ty' : '', p.host ? 'gospodarz' : ok ? 'gotowy' : 'jeszcze nie', p.ping > 0 && !isMe ? Math.round(p.ping) + ' ms' : ''].filter(Boolean).join(', '));
        r.tick.classList.toggle('on', !!ok);
        show(r.out, host && !!p && !isMe && !p.bot && !st.starting);
        if (p) r.out.setAttribute('aria-label', 'Usuń gracza ' + nameOf(p));
        if (p && !ok) { left++; waiting += (waiting ? ', ' : '') + (isMe ? 'ciebie' : nameOf(p)); }
        if (isMe) { setText(ready.querySelector('.btn-t'), p.ready ? 'Jednak nie jestem gotowy' : 'Jestem gotowy'); ready.setAttribute('aria-pressed', String(!!p.ready)); }
      }
      const alone = players.length < 2 && !s.fill && s.mode !== 'waves';
      const tooMany = s.mode !== 'waves' && players.length > this._seats(s);
      start.disabled = alone || tooMany || left > 0 || !!st.starting;
      setText(waitTxt, st.starting ? 'Zaraz startujemy…' : st.running ? 'Pozostali grają. Wejdziesz do następnego meczu.' : tooMany ? `W pokoju jest ${players.length} osób, a tryb ma ${this._seats(s)} miejsca. Wybierz większy.`
        : alone ? 'Czekamy, aż ktoś dołączy.' : left ? 'Czekamy na: ' + waiting : host ? 'Wszyscy gotowi.' : 'Gospodarz zaraz wystartuje.');
    };
    return el;
  }

  _humans() { const st = this.lobbyState; let n = 0; if (st && st.players) for (const p of st.players) if (!p.bot) n++; return Math.max(1, n); }

  _adopt(s, c) {
    if (MODES[c.mode]) s.mode = c.mode;
    if (this.maps.some((m) => m.id === c.map)) s.map = c.map;
    if (s.mode === 'duel' && c.players >= 2) s.players = clamp(c.players, 2, 4);
    if (s.mode === 'ffa') { if (c.players >= 2) s.foes = c.players - 1; if (c.rounds) s.target = c.rounds; }
    if (s.mode === 'teams' && c.players >= 2) s.side = c.players >> 1;
    if (s.mode === 'waves' && c.bots) s.wave = c.bots;
    if ((s.mode === 'duel' || s.mode === 'teams') && c.rounds) s.rounds = c.rounds;
    if (typeof c.skill === 'number') s.skill = c.skill;
    if (typeof c.fill === 'boolean') s.fill = c.fill;
  }

  _link() {
    const st = this.lobbyState;
    if (st && st.url) return String(st.url);
    return location.origin + location.pathname + '?pokoj=' + encodeURIComponent((st && st.code) || '');
  }

  _changedLoadout() { this._changed('loadout'); this._emit('ui:loadout', this.settings.loadout); }

  _s_arsenal() {
    const l = () => this.settings.loadout, W = this.weapons, rows = [];
    let seen = '', ghost = null;
    const list = h('div', { class: 'guns' });
    const groups = {};
    for (const id in W) (groups[W[id].cls] = groups[W[id].cls] || []).push(id);
    for (const cls in CLASS_NAMES) {
      if (!groups[cls]) continue;
      list.append(h('h2', { text: CLASS_NAMES[cls] }));
      for (const id of groups[cls]) {
        const d = W[id];
        const b = this._f(h('button', { type: 'button', class: 'gunrow', on: { click: () => pick(id) } }, this._gun(d), h('span', { class: 'gun-t', text: d.name }), h('small', { text: d.slot === 1 ? 'główna' : 'boczna' })), 'chip');
        rows.push([id, b]); list.append(b);
      }
    }
    const title = h('h2', { class: 'gun-n' }), text = h('p', { class: 'gun-d' });
    const hook = h('div', { id: 'weapon-preview' }), still = h('div', { class: 'still' });

    // What the weapon can do, straight from the numbers the match uses. The tick on each bar is the bare weapon.
    const stats = h('dl', { class: 'stats' });
    const bars = WEAPON_STATS.map((s, i) => {
      const p = new Pen(320 + i), v = h('span', { class: 'st-v' }), diff = h('span', { class: 'st-d' });
      const bar = svg('0 0 200 12', `<path class="st-g" d="${p.rect(1, 1.5, 198, 9, 0.7, 2)}"/><path class="st-f" pathLength="1" d="${p.hatch([boxPts(2, 2, 196, 8)], -1, 2.7, 0.6, true)}"/><path class="st-m" d="M0 -2V14"/>`, 'st-b', 'preserveAspectRatio="none"');
      stats.append(h('dt', { text: s.name }), h('dd', null, bar, v, diff));
      return { s, fill: bar.querySelector('.st-f'), mark: bar.querySelector('.st-m'), v, diff };
    });

    const slotCard = (label) => {
      const art = h('span', { class: 'slot-a' }), nm = h('strong');
      const b = this._f(h('button', { type: 'button', class: 'slot', on: { click: () => { this._snd('click'); view(b.gun); } } }, h('small', { text: label }), art, nm), 'box');
      b.set = (id) => { if (b.gun === id) return; b.gun = id; art.textContent = ''; const d = W[id]; if (d) { art.append(this._gun(d)); setText(nm, d.name); } };
      return b;
    };
    const s1 = slotCard('Broń główna'), s2 = slotCard('Broń boczna');
    s1.setAttribute('data-first', '');

    // The workbench: a row of parts per slot, each with its own little drawing.
    const mods = () => modsOf(l(), seen);
    let last = 'muzzle';                                 // the slot the note talks about when nothing is pointed at
    const setMod = (k, v) => {
      const m = mods(), o = l();
      m[k] = v; delete m.suppressor;
      o.mods = o.mods || {}; o.mods[seen] = m;
      if (k !== 'laser' && k !== 'light') last = k;
      this._snd('toggle'); this._changedLoadout(); ghost = null; refresh(); peek();
    };
    const hover = (k, v) => { ghost = k ? [k, v] : null; paint(); };
    const tile = (k, v, name) => {
      const b = this._f(h('button', { type: 'button', class: 'part', on: {
        click: () => setMod(k, v === undefined ? !mods()[k] : v), pointerenter: () => hover(k, v), pointerleave: () => hover(null), focus: () => { if (b.matches(':focus-visible')) hover(k, v); }, blur: () => hover(null),
      } }, svg('0 0 60 34', partArt(k, v), 'part-a'), h('span', { text: name })), 'chip');
      b.v = v;
      return b;
    };
    const slots = PART_SLOTS.map(([k, label]) => {
      const box = h('div', { class: 'parts', role: 'group', 'aria-label': label }), none = h('p', { class: 'hint' });
      return { k, box, none, tiles: [], el: h('div', { class: 'bench-r' }, h('span', { class: 'lab', text: label }), box, none) };
    });
    const extra = [tile('laser', undefined, EXTRAS.laser.name), tile('light', undefined, EXTRAS.light.name)];
    const extras = h('div', { class: 'bench-r' }, h('span', { class: 'lab', text: 'Pod lufą' }), h('div', { class: 'parts', role: 'group', 'aria-label': 'Laser i latarka' }, ...extra));
    const reset = this._btn('Od nowa', 'text', () => { const o = l(); o.mods = o.mods || {}; o.mods[seen] = defaultMods(seen); this._changedLoadout(); ghost = null; refresh(); peek(); }, { class: 'btn btn-text undo', title: 'Zdejmij wszystkie dodatki z tej broni' });
    const tell = h('p', { class: 'tell', 'aria-live': 'polite' });

    const nade = h('div', { class: 'chips nades', role: 'group', 'aria-label': 'Do rzucania' }), nades = [];
    for (const id in THROWABLES) {
      const b = this._f(h('button', { type: 'button', class: 'chip nadechip', on: { click: () => { l().throwable = id; this._snd('toggle'); this._changedLoadout(); refresh(); } } }, throwArt(id), h('span', { text: THROWABLES[id].name })), 'chip');
      nades.push([id, b]); nade.append(b);
    }
    const later = h('p', { class: 'hint later', text: 'Zmiany zobaczysz, gdy następnym razem wejdziesz do gry.' });
    const peek = () => this._emit('ui:preview', seen);

    /** Bars, numbers and the line about the part: for the fitted set, or for the one under the pointer. */
    const paint = () => {
      const m = mods(), show1 = { ...m };
      if (ghost) show1[ghost[0]] = ghost[1] === undefined ? m[ghost[0]] : ghost[1];
      const base = W[seen], d = tunedDef(seen, show1);
      for (const b of bars) {
        const v = b.s.get(d), v0 = b.s.get(base), better = b.s.low ? v < v0 : v > v0, same = Math.abs(v - v0) < 1e-6;
        b.fill.style.strokeDashoffset = String(N2(1 - clamp(b.s.bar(v), 0.03, 1)));
        b.mark.setAttribute('transform', `translate(${N2(2 + 196 * clamp(b.s.bar(v0), 0.03, 1))} 0)`);
        b.mark.style.opacity = same ? '0' : '1';
        setText(b.v, b.s.text(v, d));
        const pc = Math.round((v / v0 - 1) * 100);
        setText(b.diff, same ? '' : b.s.abs ? signed(v - v0, b.s.abs) : (pc > 0 ? '+' : '−') + Math.abs(pc) + '%');
        b.diff.className = 'st-d ' + (same ? '' : better ? 'up' : 'down');
      }
      const k = ghost ? ghost[0] : last, v = k ? show1[k] : '';
      const part = k === 'sight' ? { name: SIGHT_NAMES[v], text: SIGHT_TEXT[v] } : k === 'laser' || k === 'light' ? EXTRAS[k] : k ? MODS[k][v] : null;
      tell.textContent = '';
      if (part) tell.append(h('b', { text: part.name + '. ' }), part.text || BARE[k] || '');
      if (ghost && ghost[0] !== 'laser' && ghost[0] !== 'light') last = ghost[0];
    };
    const view = (id) => {
      const d = W[id];
      if (!d) return;
      seen = id; ghost = null;
      setText(title, d.name); setText(text, d.desc);
      still.textContent = ''; still.append(gunPortrait(d));
      const c = modChoices(id);
      for (const s of slots) {
        const some = c[s.k].length > 1;
        s.box.textContent = '';
        s.tiles = some ? c[s.k].map((v) => tile(s.k, v, PART_SHORT[v] || v)) : [];
        s.box.append(...s.tiles);
        show(s.box, some); show(s.none, !some);
        if (!some) setText(s.none, NO_PART[s.k]);
      }
      extra[0].disabled = !c.laser;
      last = c.muzzle.length > 1 ? 'muzzle' : 'sight';
      refresh(); peek();
    };
    const pick = (id) => {
      const o = l();
      this._snd('toggle');
      if (W[id].slot === 2) o.secondary = id; else o.primary = id;
      this._changedLoadout(); view(id);
    };
    const refresh = () => {
      const o = l(), m = mods();
      for (const [id, b] of rows) { b.setAttribute('aria-pressed', String(id === o.primary || id === o.secondary)); b.classList.toggle('seen', id === seen); }
      s1.set(o.primary); s2.set(o.secondary);
      for (const s of [s1, s2]) s.classList.toggle('on', s.gun === seen);
      for (const s of slots) for (const b of s.tiles) b.setAttribute('aria-pressed', String(m[s.k] === b.v));
      extra[0].setAttribute('aria-pressed', String(m.laser)); extra[1].setAttribute('aria-pressed', String(m.light));
      const def = defaultMods(seen);
      reset.disabled = PART_SLOTS.every(([k]) => m[k] === def[k]) && m.laser === def.laser && m.light === def.light;
      for (const [id, b] of nades) b.setAttribute('aria-pressed', String(id === o.throwable));
      show(later, this.paused);
      paint();
    };
    const el = h('section', { 'aria-label': 'Arsenał' }, this._head('Arsenał'),
      h('div', { class: 'ars' }, list,
        h('div', { class: 'ars-m' }, this._f(h('div', { class: 'stage' }, hook, still, h('small', { class: 'spin', text: 'Przeciągnij, żeby obrócić' })), 'box'), title, text, stats),
        h('div', { class: 'ars-r' }, h('div', { class: 'slots' }, s1, s2), h('div', { class: 'bench-h' }, h('h2', { text: 'Warsztat' }), reset),
          ...slots.map((s) => s.el), extras, this._f(h('div', { class: 'tellbox' }, tell), 'note'), h('div', { class: 'bench-r' }, h('span', { class: 'lab', text: 'Do rzucania' }), nade), later)));
    el.enter = () => view(W[seen] ? seen : l().primary);
    el.leave = () => { ghost = null; this._emit('ui:preview', null); };
    return el;
  }

  _changed(key) {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => saveSettings(this.settings), 200);
    this._emit('ui:settings', key);
  }

  _s_settings() {
    const S = this.settings;
    const set = (k) => (v) => { S[k] = v; this._changed(k); if (k in COMFORT) comfort(); };
    const get = (k) => () => S[k];
    const slide = (label, k, min, max, step, fmt, hint) => this._slider(label, min, max, step, get(k), set(k), fmt, hint);
    const check = (label, k, hint) => this._check(label, get(k), set(k), hint);
    const presets = [['Pełne wrażenia', 'Kamera żyje razem z ciałem.', FULL], ['Mniej bujania', 'Spokojniejsza kamera i broń. Gdy od ruchu robi się niedobrze.', COMFORT]].map(([name, text, vals]) => {
      const b = this._f(h('button', { type: 'button', class: 'card preset', on: { click: () => { this._snd('toggle'); Object.assign(S, vals); for (const k in vals) this._changed(k); refresh(); } } }, h('strong', { text: name }), h('small', { text })), 'card');
      b.vals = vals; return b;
    });
    const comfort = () => { for (const b of presets) b.setAttribute('aria-pressed', String(same(S, b.vals))); };
    const name = this._nameField();
    const quality = this._chips('Jakość obrazu', [['auto', 'Sama się dobiera'], ['low', 'Niska'], ['medium', 'Średnia'], ['high', 'Wysoka']], get('quality'), set('quality'));
    const fps = this._chips('Płynność, do której dążymy', [[60, '60'], [90, '90'], [120, '120'], [144, '144'], [165, '165'], [240, '240']], get('targetFps'), set('targetFps'));
    const tabs = [
      ['Mysz i ruch', [name,
        slide('Czułość myszy', 'sens', 0.1, 4, 0.05, (v) => comma(v, 2)), slide('Czułość przy celowaniu', 'adsSens', 0.2, 1.5, 0.05, (v) => comma(v, 2)),
        slide('Swoboda broni', 'freeAim', 0, 1.5, 0.05, pct, 'Jak daleko lufa wyprzedza wzrok. Przy zerze patrzy zawsze na wprost.')],
      [check('Odwróć oś Y', 'invertY'), check('Celowanie na przełącznik', 'toggleAds', 'Klikasz raz, zamiast trzymać prawy przycisk'),
        check('Kucanie na przełącznik', 'toggleCrouch'), check('Wychylanie na przełącznik', 'toggleLean'), check('Pełny ekran w meczu', 'fullscreen', 'Dzięki temu Ctrl+W nie zamknie karty z grą')]],
      ['Kamera', [h('div', { class: 'presets' }, ...presets), slide('Bujanie i wstrząsy', 'shake', 0, 1.2, 0.05, pct), slide('Wypukłość obiektywu', 'lens', 0, 1, 0.05, pct)],
        [slide('Pole widzenia', 'fov', 80, 120, 1, (v) => Math.round(v) + '°', 'Szerzej widzisz więcej, ale dalsze postacie są mniejsze.'), slide('Ziarno', 'grain', 0, 1, 0.05, pct)]],
      ['Obraz i dźwięk', [quality, fps, h('p', { class: 'hint', text: 'Gdy klatek brakuje, gra sama obniża rozdzielczość.' })],
        [slide('Głośność', 'volume', 0, 1, 0.05, pct), check('Podpowiadaj o amunicji', 'ammoHud', 'Naboje pokazują się same, gdy magazynek się kończy'), check('Licznik klatek', 'showFps')]],
      ['Klawisze', null, null],
    ];
    const controls = [], panels = [], heads = [];
    const bar = h('div', { class: 'tabs', role: 'tablist' });
    let at = 0;
    const open = (i) => { at = i; heads.forEach((b, k) => { b.setAttribute('aria-selected', String(k === i)); b.tabIndex = 0; }); panels.forEach((p, k) => show(p, k === i)); if (this._bind) this._endBind(); };
    tabs.forEach(([label, a, b], i) => {
      const t = this._f(h('button', { type: 'button', class: 'tab', role: 'tab', id: 'tab' + i, 'aria-controls': 'pan' + i, on: { click: () => { this._snd('toggle'); open(i); } } }, h('span', { text: label })), 'under');
      heads.push(t); bar.append(t);
      const p = h('div', { class: 'panel', role: 'tabpanel', id: 'pan' + i, 'aria-labelledby': 'tab' + i });
      if (a) { p.append(h('div', { class: 'set-a' }, ...a), h('div', { class: 'set-b' }, ...b)); for (const c of [...a, ...b]) if (c.refresh) controls.push(c); }
      else { p.classList.add('keys'); this._bindPanel(p); }
      panels.push(p);
    });
    const reset = this._btn('Przywróć domyślne', 'text', () => {
      const keep = { name: S.name, loadout: S.loadout };
      if (at === 3) Object.assign(S.binds, DEFAULTS.binds);
      else for (const k in DEFAULTS) if (k !== 'binds' && !(k in keep)) S[k] = DEFAULTS[k];
      this._changed(at === 3 ? 'binds' : 'all'); refresh();
      this.toast(at === 3 ? 'Klawisze są znów domyślne.' : 'Ustawienia są znów domyślne. Nick i broń zostają.');
    });
    const refresh = () => { for (const c of controls) c.refresh(); comfort(); this._paintBinds(); };
    const el = h('section', { 'aria-label': 'Ustawienia' }, this._head('Ustawienia', bar), ...panels, h('div', { class: 'set-foot' }, reset));
    el.enter = () => { open(at); refresh(); };
    el.tab = (i) => open(i);
    return el;
  }

  _bindPanel(p) {
    this.binds = {};
    this.bindNote = h('p', { class: 'bind-note', role: 'status' });
    const cols = h('div', { class: 'bind-cols' });
    for (const [title, acts] of ACTIONS) {
      const col = h('div', { class: 'bind-col' }, h('h2', { text: title }));
      for (const [id, name] of acts) {
        const cap = h('span');
        const b = this._f(h('button', { type: 'button', class: 'keycap', 'aria-label': name, on: { click: () => this._startBind(id) } }, cap), 'key');
        this.binds[id] = { b, cap, name };
        col.append(h('div', { class: 'bind' }, h('span', { text: name }), b));
      }
      cols.append(col);
    }
    p.append(this.bindNote, cols);
  }

  _paintBinds() {
    if (!this.binds) return;
    for (const id in this.binds) {
      const r = this.binds[id], on = this._bind === id, t = on ? 'Naciśnij…' : keyName(this.settings.binds[id]);
      setText(r.cap, t); r.b.classList.toggle('wait', on); r.b.setAttribute('aria-label', on ? `${r.name}: naciśnij klawisz` : `${r.name}: ${t}. Zmień`);
    }
    if (!this._bind && !this._bindMsg) setText(this.bindNote, 'Kliknij klawisz, a potem naciśnij nowy. Esc przerywa. Strzał to lewy przycisk myszy, celowanie prawy.');
  }

  _startBind(id) {
    if (this._bind) this._endBind();
    this._snd('click');
    this._bind = id; this._bindMsg = '';
    setText(this.bindNote, `Naciśnij klawisz dla: ${this.binds[id].name}. Esc przerywa.`);
    this._bindKey = (e) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.code === 'Escape') { this._endBind(); return; }
      this._applyBind(id, e.code);
    };
    this._bindMouse = (e) => {
      if (e.button === 0 || e.button === 2) { if (!this.binds[id].b.contains(e.target)) this._endBind(); return; }
      e.preventDefault(); e.stopPropagation(); this._applyBind(id, 'Mouse' + e.button);
    };
    addEventListener('keydown', this._bindKey, true);
    addEventListener('mousedown', this._bindMouse, true);
    this._paintBinds();
  }

  _applyBind(id, code) {
    const B = this.settings.binds;
    let msg = '';
    if (code === 'ControlLeft' || code === 'ControlRight') msg = 'Ctrl odpada: razem z W zamknąłby kartę z grą. Naciśnij inny klawisz.';
    else if (/^(F\d+|Meta|OS|ContextMenu|PrintScreen)/.test(code) || !code) msg = 'Tego klawisza używa przeglądarka. Naciśnij inny.';
    if (msg) { setText(this.bindNote, msg); this._snd('error'); return; }
    const old = B[id];
    let other = '';
    // Doors and leaning may live on one key: a door in reach takes the press.
    const twins = (a, b) => (a === 'use' && /^lean/.test(b)) || (b === 'use' && /^lean/.test(a));
    if (old !== code) for (const k in B) if (k !== id && B[k] === code && ACTION_NAME[k] && !twins(id, k)) { B[k] = old; if (!other || k !== 'use') other = k; }
    B[id] = code;
    this._endBind(other ? `Zamienione: ${ACTION_NAME[other]} ma teraz ${keyName(old)}.` : `${ACTION_NAME[id]}: ${keyName(code)}.`);
    if (other) { const x = this.binds[other]; if (x) x.b.animate([{ transform: 'translateX(-.35rem)' }, { transform: 'translateX(.35rem)' }, { transform: 'none' }], { duration: 260 }); }
    this._snd('toggle'); this._changed('binds');
  }

  _endBind(msg = '') {
    removeEventListener('keydown', this._bindKey, true);
    removeEventListener('mousedown', this._bindMouse, true);
    this._bind = null; this._bindMsg = msg;
    if (msg) setText(this.bindNote, msg);
    this._paintBinds();
  }

  _s_controls() {
    const caps = [];
    const line = (keys, text) => {
      const row = h('span', { class: 'caps' });
      for (const k of keys) {
        const t = h('span'); row.append(this._f(h('kbd', { class: 'keycap' }, t), 'key'));
        caps.push([t, k]);
      }
      return h('div', { class: 'ctl' }, row, h('span', { text }));
    };
    const col = (title, ...rows) => h('div', { class: 'ctl-col' }, h('h2', { text: title }), ...rows);
    const again = this._btn('Pokaż podpowiedzi od nowa', 'plain', () => { this._hintStep(0); this.toast('Podpowiedzi wrócą w grze.'); }, { class: 'btn btn-plain hints-on' });
    const p = new Pen(91);
    const mouse = svg('0 0 120 150', `<path class="ln" d="${p.loop(60, 80, 40, 58, 2.4, 1.1)}${p.line(60, 23, 60, 66, 1)}${p.line(21, 66, 99, 66, 1.4)}${p.loop(60, 46, 4, 9, 0.8)}${p.line(60, 22, 66, 2, 2)}"/><path class="mo-l" d="${p.hatch([[[57, 26], [57, 63], [24, 63], [30, 42], [42, 29]]], -0.9, 4.2, 1.2)}"/>`, 'mouse');
    const el = h('section', { 'aria-label': 'Sterowanie' }, this._head('Sterowanie', this._btn('Zmień klawisze', 'text', () => { this.go('settings'); this.screens.settings.tab(3); }, { class: 'btn btn-text rebind' })),
      h('div', { class: 'ctls' },
        col('Ruch', line(['forward', 'left', 'back', 'right'], 'Chodzenie'), line(['walk'], 'Skradanie bez dźwięku, a przy lunecie wstrzymanie oddechu'), line(['crouch'], 'Kucanie'), line(['jump'], 'Skok, a przy murku wspinanie'), line(['use'], 'Drzwi. Ze skradaniem otwierają się bez skrzypnięcia'), line(['forward', 'back'], 'Na drabinie: w górę i w dół, skok puszcza'), line(['leanL', 'leanR'], 'Wychylenie zza rogu')),
        col('Broń', line(['reload'], 'Przeładowanie'), line(['check'], 'Ile zostało w magazynku'), line(['mode'], 'Tryb ognia'), line(['slot1', 'slot2'], 'Broń główna i boczna'), line(['melee'], 'Cios ołówkiem'), line(['grenade'], 'Rzut granatem'), line(['light', 'laser'], 'Latarka i laser'), line(['inspect'], 'Oględziny broni')),
        h('div', { class: 'ctl-side' }, h('div', { class: 'mo' }, mouse, h('ul', null, h('li', { class: 'red', text: 'Lewy: strzał' }), h('li', { text: 'Prawy: celowanie' }), h('li', { text: 'Kółko: zmiana broni' }))),
          this._f(h('div', { class: 'tips' }, h('span', { class: 'tape t1' }), h('h2', { text: 'Dobrze wiedzieć' }), h('ul', null,
            h('li', { text: 'Nie ma celownika na środku ekranu. Pocisk leci tam, gdzie patrzy lufa.' }),
            h('li', { text: 'Przy ścianie broń się cofa. Odsuń się pół kroku, zanim strzelisz.' }),
            h('li', { text: 'Wychylony pokazujesz głowę i bark, a nie całą sylwetkę.' }))), 'note'),
          again, h('div', { class: 'ctl-more' }, line(['score'], 'Tabela wyników'), h('div', { class: 'ctl' }, h('span', { class: 'caps' }, this._f(h('kbd', { class: 'keycap' }, h('span', { text: 'Esc' })), 'key')), h('span', { text: 'Pauza' }))))));
    el.enter = () => { for (const [t, k] of caps) setText(t, keyName(this.settings.binds[k]).replace(/^Lewy |^Prawy /, '')); };
    return el;
  }

  _s_pause() {
    const note = h('p', { class: 'hint pause-n' });
    const el = h('section', { 'aria-label': 'Pauza' }, h('h1', { text: 'Pauza' }), note,
      h('nav', { 'aria-label': 'Pauza' },
        this._btn('Wróć do gry', 'solid', () => this._emit('ui:resume'), { 'data-first': true }),
        ...[['Arsenał', 'arsenal'], ['Ustawienia', 'settings'], ['Sterowanie', 'controls']].map(([t, to]) => h('button', { type: 'button', class: 'nav', on: { click: () => { this._snd('click'); this.go(to); } } }, this._f(h('span', { class: 'nav-t', text: t }), 'under'))),
        h('button', { type: 'button', class: 'nav leave', on: { click: () => { this._snd('back'); this._emit('ui:leave'); } } }, this._f(h('span', { class: 'nav-t', text: 'Wyjdź do menu' }), 'under'))));
    el.enter = () => setText(note, this.lobbyState ? 'Koledzy grają dalej, a ty stoisz w miejscu.' : 'Mecz czeka na ciebie.');
    return el;
  }

  // -------------------------------------------------------------------------- lobby from the game

  /**
   * lobby({ code, isHost, meId, players:[{ id, name, color, ready, host, ping, bot }], config, starting, running, url })
   * lobby({ connecting: 'text' }) | lobby({ error: 'code or Polish sentence' }) | lobby(null)
   */
  lobby(state) {
    if (!state || state.error) {
      if (this._dropped && !this.busy) return;
      this.lobbyState = null; this._fresh = false;
      const e = state && state.error, text = e ? NET_ERRORS[e] || String(e) : '';
      this._setBusy(null, text);
      if (this.menuOpen && !this.paused && (this.current === 'lobby' || (text && this.current !== 'online'))) { this.stack = ['main', 'online']; this._open('online'); }
      else if (text && !(this.menuOpen && !this.paused)) this.toast(text);
      if (text) this._snd('error');
      return;
    }
    if (state.connecting) { this._setBusy(typeof state.connecting === 'string' ? state.connecting : 'Łączymy…'); return; }
    this.lobbyState = state;
    this._setBusy(null);
    if (!this.menuOpen || this.paused) return;
    if (this.current !== 'lobby') { this.stack = ['main', 'online', 'lobby']; this._open('lobby'); } else this.screens.lobby.sync();
    this._fresh = false;
  }

  // -------------------------------------------------------------------------- overlays

  _buildOverlays() {
    const o = (this.o = {});
    // Loading: a figure that gets drawn as things load.
    const p = new Pen(21);
    const parts = [p.loop(60, 26, 16, 16, 1.6, 1.1), p.line(60, 43, 60, 92, 1.4), p.poly([[60, 52], [40, 70], [62, 80]], 1.2, false), p.poly([[60, 52], [82, 68], [92, 58]], 1.2, false), p.poly([[60, 92], [46, 118], [42, 146], [32, 147]], 1.2, false), p.poly([[60, 92], [76, 116], [82, 146], [94, 146]], 1.2, false)];
    o.loadT = h('p', { class: 'load-t', role: 'status' });
    o.load = h('div', { class: 'load', hidden: true }, svg('0 0 120 156', `<path class="ghost" d="${parts.join('')}"/>` + parts.map((d) => `<path class="draw" pathLength="1" d="${d}"/>`).join(''), 'load-a'), o.loadT);
    o.loadP = o.load.querySelectorAll('.draw');

    // Death.
    o.deadFace = headDoodle(1); o.deadName = h('strong'); o.deadHow = h('p'); o.deadGun = h('span', { class: 'dead-gun' }); o.deadNext = h('p', { class: 'dead-next' });
    o.dead = h('div', { class: 'dead', hidden: true, role: 'status' }, this._f(h('div', { class: 'dead-c' }, h('span', { class: 'tape t1' }), h('small', { text: 'Trafił cię' }), h('div', { class: 'dead-w' }, o.deadFace, o.deadName), h('div', { class: 'dead-k' }, o.deadGun, o.deadHow), o.deadNext), 'note'));

    // End of a round (passes clicks through) and of the match (real buttons).
    o.roundT = h('strong'); o.roundS = h('p'); o.roundL = h('div', { class: 'round-l' });
    o.round = h('div', { class: 'round', hidden: true, role: 'status' }, this._f(h('div', { class: 'round-c' }, o.roundT, o.roundL, o.roundS), 'note'));
    o.endT = h('h1'); o.endS = h('p', { class: 'end-s' }); o.endB = h('div', { class: 'tbl' });
    o.again = this._btn('Rewanż', 'solid', (b) => { b.disabled = true; this._emit('ui:rematch'); });
    o.quit = this._btn('Wyjdź do menu', 'text', () => this._emit('ui:leave'));
    o.end = h('div', { class: 'end', hidden: true }, this._f(h('div', { class: 'end-c', role: 'dialog', 'aria-label': 'Koniec meczu' }, h('span', { class: 'tape t1' }), h('span', { class: 'tape t2' }), o.endT, o.endS, o.endB, h('div', { class: 'end-b' }, o.again, o.quit)), 'note'));

    // Scoreboard.
    o.boardB = h('div', { class: 'tbl' });
    o.board = h('div', { class: 'board', hidden: true }, this._f(h('div', { class: 'board-c' }, h('h2', { text: 'Wyniki' }), o.boardB), 'note'));

    o.toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    this.root.append(o.round, o.dead, o.board, o.end, o.load, o.toasts);
    this._endTable = this._table(o.endB);
    this._boardTable = this._table(o.boardB);
  }

  /** Reusable score table; rows are recycled between calls. */
  _table(box) {
    const pool = [];
    const head = h('div', { class: 'tr th' }, h('span'), h('span', { text: 'Gracz' }), h('span', { text: 'Rundy' }), h('span', { text: 'Eliminacje' }), h('span', { text: 'Zgony' }), h('span', { text: 'Trafienia' }), h('span', { text: 'Ping' }));
    box.append(head);
    // `final`: the match is over, so nobody is crossed out any more. Rounds make no sense without rounds.
    return (rows, final) => {
      box.classList.toggle('no-rounds', this.c.round === '' || this.waves);
      box.classList.toggle('no-ping', !rows || !rows.some((r) => r.ping > 0));
      const n = rows ? rows.length : 0;
      while (pool.length < n) {
        const r = { el: h('div', { class: 'tr' }), face: headDoodle(pool.length), c: [h('b'), h('span'), h('span'), h('span'), h('span'), h('span')] };
        r.el.append(r.face, ...r.c); box.append(r.el); pool.push(r);
      }
      for (let i = 0; i < pool.length; i++) {
        const r = pool[i], v = rows && rows[i];
        show(r.el, i < n);
        if (!v) continue;
        r.el.className = 'tr' + (v.me ? ' me' : '') + (v.alive === false && !final ? ' out' : '');
        r.face.style.color = cssColor(v.color, PENCILS[i % 4]);
        setText(r.c[0], nameOf(v)); setText(r.c[1], String(v.score ?? 0)); setText(r.c[2], String(v.kills ?? 0)); setText(r.c[3], String(v.deaths ?? 0));
        setText(r.c[4], String(v.dmg ?? 0)); setText(r.c[5], v.bot ? 'bot' : v.ping > 0 ? Math.round(v.ping) + ' ms' : '');
      }
    };
  }

  /** Stops every transient HUD animation at once. */
  _calm() {
    for (const k of ['_msgA', '_markA']) if (this[k]) { this[k].cancel(); this[k] = null; }
    for (const a of this.e.arcs) if (a.anim) { a.anim.cancel(); a.anim = null; }
  }

  _hideOverlays() {
    this._calm();
    const o = this.o;
    show(o.load, false); show(o.dead, false); show(o.round, false); show(o.end, false); show(o.board, false);
    this._deadSeen = false;
  }

  showLoading(text, progress = 0) {
    const o = this.o, p = clamp01(progress || 0), n = o.loadP.length;
    show(o.load, true);
    setText(o.loadT, String(text || 'Rysujemy…'));
    for (let i = 0; i < n; i++) o.loadP[i].style.strokeDashoffset = String(N2(1 - clamp01(p * n - i)));
  }

  /** On a map without light the display is written in chalk, not in graphite. */
  night(on) { this.e.hud.classList.toggle('night', !!on); }
  /** First seconds on a dark map: which key it is, or that there is nothing to switch on. */
  torchHint(fitted) {
    this.toast(fitted ? `Ciemno tu. Latarka: ${keyName(this.settings.binds.light)}. Jej światło widzą też inni.` : 'Ciemno tu, a twoja broń nie ma latarki. Zamontujesz ją w arsenale.');
  }
  toast(text) {
    const box = this.o.toasts;
    while (box.children.length > 2) box.firstChild.remove();
    const t = this._f(h('div', { class: 'toast' }, h('span', { text: String(text) })), 'note');
    box.append(t);
    setTimeout(() => t.remove(), 4200);
  }

  /** death({ killer, weapon, head, dist, next }) shows the card, death(null) removes it. */
  death(info) {
    const o = this.o;
    if (!info) { show(o.dead, false); return; }
    const who = nameOf(info.killer);
    setText(o.dead.querySelector('small'), who ? 'Trafił cię' : 'Koniec rundy dla ciebie');
    setText(o.deadName, who || 'Sam się załatwiłeś');
    show(o.deadFace, !!who);
    if (info.killer && typeof info.killer === 'object') o.deadFace.style.color = cssColor(info.killer.color, PENCILS[0]);
    const d = this.weapons[info.weapon];
    o.deadGun.textContent = '';
    if (d) o.deadGun.append(this._gun(d));
    setText(o.deadHow, [this._weaponName(info.weapon), info.head ? 'w głowę' : '', info.dist > 0 ? 'z ' + Math.round(info.dist) + ' m' : ''].filter(Boolean).join(', '));
    setText(o.deadNext, info.next ? String(info.next) : '');
    this._deadSeen = this.c.hp === 0;     // hud() hides the card once health comes back
    show(o.dead, true);
  }

  _weaponName(id) {
    const d = this.weapons[id] || THROWABLES[id] || (id === MELEE.id || id === 'melee' ? MELEE : null);
    return d ? d.name : id ? String(id) : '';
  }

  /**
   * roundEnd({ winner:{ id, name, color }|null, me, scores, title, sub, next, final, rows, online }) or roundEnd(null).
   * final: true opens the match summary with working buttons, so the caller must release the pointer.
   */
  roundEnd(info) {
    const o = this.o;
    if (!info) { show(o.round, false); show(o.end, false); return; }
    if (this.menuOpen && !this.paused) return;      // a demo match behind the menu
    this._calm();
    const w = nameOf(info.winner), many = !!w && info.winner.id === undefined;     // a team, not a person
    if (info.final) {
      if (this.menuOpen) this._closePage();
      show(o.round, false); show(o.dead, false); show(o.board, false);
      setText(o.endT, info.title || (many ? w + ' wygrywają mecz' : info.me ? 'Wygrywasz mecz' : w ? w + ' wygrywa mecz' : 'Remis'));
      setText(o.endS, info.sub || '');
      // Online only the host can bring everyone back to the room.
      const guest = !!info.online && !!this.lobbyState && !this.lobbyState.isHost;
      o.again.disabled = false; show(o.again, !guest);
      setText(o.again.querySelector('.btn-t'), info.online ? 'Wróćcie do pokoju' : 'Rewanż');
      this._endTable(info.rows || info.scores, true);
      show(o.end, true);
      (guest ? o.quit : o.again).focus({ preventScroll: true });
      return;
    }
    setText(o.roundT, info.title || (many ? 'Rundę biorą ' + w : info.me ? 'Runda dla ciebie' : w ? 'Rundę bierze ' + w : 'Remis'));
    o.roundL.textContent = '';
    if (info.scores) {
      const n = Math.min(4, info.scores.length);
      for (let i = 0; i < n; i++) {
        const s = info.scores[i], f = headDoodle(i);
        f.style.color = cssColor(s.color, PENCILS[i]);
        o.roundL.append(h('span', null, f, h('b', { text: String(s.score ?? 0) }), h('small', { text: nameOf(s) })));
      }
    }
    setText(o.roundS, info.sub || (info.next > 0 ? `Następna za ${Math.ceil(info.next)} s` : ''));
    show(o.round, true);
  }

  scoreboard(on, rows) {
    const o = this.o;
    if (!on) { if (!o.board.hidden) show(o.board, false); return; }
    const t = performance.now();
    if (!o.board.hidden && t - this._boardT < 200) return;
    this._boardT = t;
    this._boardTable(rows);
    show(o.board, true);
  }

  // -------------------------------------------------------------------------- HUD

  _buildHud() {
    this.places = false;
    const e = (this.e = {}), p = new Pen(150);
    // Everything hud() compares against lives here; -1 / null means "never written".
    this.c = {
      on: false, sec: -1, hp: -1, low: false, weapon: null, mag: -1, ammo: -1, reserve: -1, ammoA: -1, hint: -1, mode: null, nade: null, nadeN: -1,
      time: -2, late: false, round: null, alive: -1, objective: null, spec: null, fpsOn: null, fpsT: 0, ping: -1, rec: null, flash: -1, slots: 0, cells: 0, magA: 0,
      reload: null, slot2: null, respawn: 0, list: null, seats: [], down: null, count: 0, last: 0, swap: true,
    };
    // Status line.
    e.clock = h('span', { class: 'st-clock' });
    e.rec = svg('0 0 14 14', `<path d="${p.hatch([[[3, 2], [11, 2], [13, 7], [11, 12], [3, 12], [1, 7]]], -0.8, 1.7, 0.6, true)}${p.loop(7, 7, 5.4, 5.4, 0.8)}"/>`, 'st-rec');
    const shell = p.rect(1.5, 2, 23, 12, 0.7, 1.5) + p.line(27, 5.5, 27, 10.5, 0.4);
    e.batt = svg('0 0 30 16', `<path class="ho" d="${shell}"/><path class="ln" d="${shell}"/>` + [5, 10, 15, 20].map((x) => `<path class="cell" d="${p.line(x, 4.6, x + p.j(0.6), 11.6, 0.4)}"/>`).join(''), 'st-batt');
    e.cells = e.batt.querySelectorAll('.cell');
    e.fps = h('span', { class: 'st-fps' });
    e.objective = h('p', { class: 'st-obj' });
    e.status = h('div', { class: 'status' }, h('div', { class: 'st-row' }, h('b', { text: 'GRAFIT' }), e.rec, e.clock, e.batt), e.fps, e.objective);

    // Score: up to four portraits under the timer.
    e.timer = h('span', { class: 'tm' }); e.round = h('span', { class: 'rd' }); e.alive = h('span', { class: 'al' });
    e.slots = [];
    const row = h('div', { class: 'faces-row' });
    for (let i = 0; i < 4; i++) {
      const face = headDoodle(i), tally = svg('0 0 74 20', '<path class="ho"/><path/>', 'tally'), num = h('b', { class: 'tnum' }), name = h('small');
      const el = h('div', { class: 'who-s', hidden: true }, face, h('div', null, name, tally, num));
      row.append(el);
      e.slots.push({ el, face, tally, halo: tally.firstChild, path: tally.lastChild, num, name, who: '', cName: null, cColor: null, cScore: -1, cAlive: null, cMe: null });
    }
    e.score = h('div', { class: 'score' }, h('div', { class: 'tm-row' }, e.round, e.timer, e.alive), row);

    // Health: a drawn line, rubbed out from the right, with the pencil at its end.
    const lineA = p.line(4, 12, 296, 11, 2.2, 60), lineB = p.line(4, 13, 296, 12.4, 2.6, 45), lineC = p.line(4, 11, 296, 12, 2, 75);
    const stroke = `<path class="a" d="${lineA}"/><path class="b" d="${lineB}"/><path class="c" d="${lineC}"/>`;
    e.hpIn = h('div', { class: 'hp-in' }, svg('0 0 300 24', stroke, 'hp-l', 'preserveAspectRatio="none"'), svg('0 0 300 24', stroke, 'hp-l hp-red', 'preserveAspectRatio="none"'));
    e.hpClip = h('div', { class: 'hp-clip' }, e.hpIn);
    e.hpTip = h('div', { class: 'hp-tip' }, svg('0 0 48 44', PENCIL_TIP, 'tip'));
    e.hpNum = h('b', { class: 'hp-n' });
    e.hp = h('div', { class: 'hp' }, svg('0 0 300 24', `<path class="ho" d="${lineA}"/><path d="${lineA}"/>`, 'hp-l hp-ghost', 'preserveAspectRatio="none"'), e.hpClip, e.hpTip, e.hpNum);

    // Ammunition.
    e.rounds = h('div', { class: 'rounds' }); e.ammoN = h('b'); e.ammoR = h('span');
    e.ammo = h('div', { class: 'ammo' }, e.rounds, h('div', { class: 'ammo-n' }, e.ammoN, e.ammoR));
    e.gun = h('span', { class: 'gunname' });
    e.mode = h('span', { class: 'fm-t' }); e.marks = svg('0 0 34 14', Array.from({ length: 6 }, (_, i) => { const d = p.line(3 + i * 5.4, 2, 3 + i * 5.4 + p.j(0.8), 12, 0.6); return `<g><path class="ho" d="${d}"/><path d="${d}"/></g>`; }).join(''), 'fm-m');
    e.nadeA = h('span', { class: 'nd-a' }); e.nadeN = h('span', { class: 'nd-n' });
    e.kit = h('div', { class: 'kit' }, e.gun, e.ammo, h('div', { class: 'kit-r' }, h('span', { class: 'nd' }, e.nadeA, e.nadeN), h('span', { class: 'fm' }, e.marks, e.mode)));

    e.feed = h('div', { class: 'feed' });
    e.feedRows = [];
    for (let i = 0; i < 5; i++) {
      const f = { a: h('b'), g: h('span', { class: 'fd-g' }), x: h('i', { text: 'w głowę' }), v: h('b'), el: null, t: 0 };
      f.el = h('div', { class: 'fd', hidden: true }, f.a, f.g, f.x, f.v);
      e.feedRows.push(f); e.feed.append(f.el);
    }

    // Centre: hit direction, hitmark, messages, hints.
    e.arcs = []; this._arc = 0;
    const arcBox = h('div', { class: 'arcs' });
    for (let i = 0; i < 4; i++) {
      const a = (k, r) => { const pts = []; for (let j = 0; j <= 8; j++) { const t = -1.571 + (j / 8 - 0.5) * k; pts.push([200 + Math.cos(t) * r, 200 + Math.sin(t) * r]); } return p.poly(pts, 1.6, false); };
      const el = svg('0 0 400 400', `<path d="${a(0.72, 170)}"/><path class="s2" d="${a(0.6, 176)}"/><path class="s3" d="${a(0.36, 181)}"/>`, 'arc'), turn = h('div', { class: 'arc-r' }, el);
      e.arcs.push({ el, turn, anim: null, until: 0, angle: 0, yaw: NaN, shown: NaN }); arcBox.append(turn);
    }
    const ticks = p.line(12, 12, 23, 23, 0.8) + p.line(48, 12, 37, 23, 0.8) + p.line(12, 48, 23, 37, 0.8) + p.line(48, 48, 37, 37, 0.8);
    e.mark = svg('0 0 60 60', `<path class="ho" d="${ticks}"/><path d="${ticks}"/>`, 'mark');
    e.msgT = h('strong'); e.msgS = h('span');
    e.msg = h('div', { class: 'msg', role: 'status' }, e.msgT, e.msgS);
    e.hintT = h('span'); e.hintK = h('kbd');
    e.hint = h('div', { class: 'low' }, e.hintT, e.hintK);
    e.count = h('b', { class: 'count' });
    e.spec = h('div', { class: 'spec', hidden: true }, h('span', { text: 'Oglądasz: ' }), h('b'), h('small', { text: 'Kliknięcie zmienia gracza' }));
    this._buildHints();
    e.flash = h('div', { class: 'flash' });
    e.hud = h('div', { class: 'hud', 'aria-hidden': 'true' }, e.flash, arcBox, e.mark, e.status, e.score, e.hp, e.kit, e.feed, e.msg, e.count, e.hint, e.spec, e.tip.box);
    this.root.append(e.hud);
    this._battery();
  }

  _battery() {
    const paint = (b) => { const n = Math.ceil(b.level * 4 - 0.02); this.e.cells.forEach((c, i) => { c.style.opacity = i < n ? '1' : '0'; }); this.e.batt.classList.toggle('weak', b.level < 0.2 && !b.charging); };
    if (!navigator.getBattery) return;
    navigator.getBattery().then((b) => { paint(b); b.addEventListener('levelchange', () => paint(b)); b.addEventListener('chargingchange', () => paint(b)); }).catch(() => {});
  }

  _hudOff() { if (this.c.on) { this.c.on = false; this.e.hud.classList.remove('on'); } for (const f of this.e.feedRows) show(f.el, false); this._calm(); this.tip.live = false; this.tip.painted = -1; show(this.e.tip.box, false); }

  // -------------------------------------------------------------------------- hints of the first match

  _buildHints() {
    const t = (this.e.tip = { art: h('div', { class: 'howto-a' }), keys: h('div', { class: 'caps' }), text: h('p'), step: h('small'), box: null });
    const p = new Pen(222);
    t.tick = svg('0 0 60 50', `<path class="tick" pathLength="1" d="${p.line(6, 26, 22, 42, 1.5)}L55 5"/>`, 'howto-ok');
    t.box = h('div', { class: 'howto', hidden: true }, this._f(h('div', { class: 'howto-c' }, t.art, t.keys, t.text, t.step, t.tick), 'note'));
    // at: current hint, held: seconds the player has been doing it, done: seconds left to admire the tick.
    const s = (this.tip = { at: 0, painted: -1, held: 0, done: 0, live: false, down: new Set() });
    try { s.at = clamp(parseInt(localStorage.getItem(HINTS_KEY) || '0', 10) || 0, 0, HINTS.length); } catch { /* private mode */ }
    const press = (code) => {
      if (!s.live || s.at >= HINTS.length || this.menuOpen) return;
      if (code === 'Enter' || code === 'NumpadEnter') { this._hintStep(HINTS.length); return; }
      s.down.add(code);
    };
    addEventListener('keydown', (e) => { if (!e.repeat) press(e.code); });
    addEventListener('mousedown', (e) => press('Mouse' + e.button));
    addEventListener('keyup', (e) => s.down.delete(e.code));
    addEventListener('mouseup', (e) => s.down.delete('Mouse' + e.button));
    addEventListener('blur', () => s.down.clear());
  }

  _hintStep(i) {
    const s = this.tip;
    s.at = i; s.held = 0; s.done = 0; s.painted = -1;
    try { localStorage.setItem(HINTS_KEY, String(i)); } catch { /* private mode */ }
  }

  _hintPaint() {
    const s = this.tip, t = this.e.tip, k = HINTS[s.at], B = this.settings.binds;
    s.painted = s.at;
    show(t.box, !!k);
    if (!k) return;
    t.art.replaceChildren(svg('0 0 120 84', HINT_ART[k.id], 'hint-art'));
    t.keys.textContent = '';
    for (const code of k.keys(B)) t.keys.append(this._f(h('kbd', { class: 'keycap' }, h('span', { text: code === 'Mouse2' ? 'Prawy przycisk' : short(code) })), 'key'));
    setText(t.text, k.text(B)); setText(t.step, `${s.at + 1} z ${HINTS.length}. Enter chowa podpowiedzi.`);
    t.tick.classList.remove('on');
    t.box.animate([{ opacity: 0, transform: 'translateX(-1.2rem)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
  }

  /** Watches whether the player really does what the note says. */
  _hints(s, dt) {
    const t = this.tip, k = HINTS[t.at];
    const live = !!k && s.hp > 0 && !s.spectating && !this.waiting && this.o.end.hidden && this.o.round.hidden;
    if (live !== t.live) { t.live = live; t.down.clear(); if (!live) { show(this.e.tip.box, false); t.painted = -1; } }
    if (!live) return;
    if (t.painted !== t.at) this._hintPaint();
    if (t.done > 0) { t.done -= dt; if (t.done <= 0) this._hintStep(t.at + 1); return; }
    const B = this.settings.binds, d = t.down;
    let need = 0.05, on = false;
    switch (k.id) {
      case 'move': need = 1.2; on = d.has(B.forward) || d.has(B.left) || d.has(B.back) || d.has(B.right); break;
      case 'lean': need = 0.5; on = d.has(B.leanL) || d.has(B.leanR); break;
      case 'aim': need = 0.5; on = d.has('Mouse2') || (this.settings.toggleAds && t.held > 0); break;
      case 'reload': on = !!s.reloading; break;
      default: on = d.has(B.check);
    }
    if (on) t.held += dt;
    if (t.held >= need) { t.done = 1.1; this.e.tip.tick.classList.add('on'); this._snd('toggle'); }
  }

  /** Called every frame. Compares with the cached values and touches the DOM only on a change. */
  hud(s) {
    if (this.menuOpen && !this.paused) return;
    const c = this.c, e = this.e, S = this.settings;
    if (!c.on) { c.on = true; e.hud.classList.add('on'); }
    const now = performance.now(), dt = c.last ? Math.min(0.1, (now - c.last) * 0.001) : 0;
    c.last = now;
    const sec = (now * 0.001) | 0;
    if (sec !== c.sec) { c.sec = sec; this._clock(); }

    const hp = s.hp > 0 ? Math.ceil(s.hp) : 0;
    if (hp !== c.hp) {
      c.hp = hp;
      const q = Math.min(1, hp / 100), off = N2((1 - q) * 100);
      e.hpClip.style.transform = `translateX(-${off}%)`;
      e.hpIn.style.transform = `translateX(${off}%)`;
      e.hpTip.style.transform = `translateX(-${off}%)`;
      e.hpNum.textContent = hp;
      const bad = hp <= 35;
      if (bad !== c.low) { c.low = bad; e.hp.classList.toggle('bad', bad); }
      if ((hp === 0) !== c.down) { c.down = hp === 0; e.hud.classList.toggle('down', c.down); }
      if (hp === 0) this._deadSeen = true; else if (this._deadSeen && !s.spectating) { this._deadSeen = false; show(this.o.dead, false); }
    }

    const mag = s.mag | 0, ammo = s.ammo | 0, reserve = s.reserve | 0;
    if (s.weapon !== c.weapon || mag !== c.mag) this._hudWeapon(s.weapon, mag);
    if (ammo !== c.ammo) { c.ammo = ammo; this._hudAmmo(ammo); }
    if (reserve !== c.reserve) { c.reserve = reserve; e.ammoR.textContent = '/ ' + reserve; }
    const low = mag > 0 && hp > 0 && ammo <= Math.max(1, Math.ceil(mag * 0.25));
    let a = s.showAmmo > 0 ? Math.min(1, s.showAmmo) : 0;
    if (low && S.ammoHud) a = 1;
    a = ((a * 16 + 0.5) | 0) / 16;
    if (a !== c.ammoA) { c.ammoA = a; e.ammo.style.opacity = a; }
    // 0 nothing, 1 running low, 2 empty magazine, 3 nothing left at all, 4 last rounds
    let hint = 0;
    if (low && !s.reloading && !s.spectating) hint = ammo > 0 ? (reserve > 0 ? 1 : 4) : reserve > 0 ? 2 : 3;
    if (hint === 0 && s.door && !s.spectating && hp > 0 && this._doorNews(s.door)) hint = 5;
    if (hint !== c.hint || S.binds.reload !== c.reload || S.binds.slot2 !== c.slot2 || S.binds.use !== c.use) this._hudHint(hint);

    if (s.mode !== c.mode) { c.mode = s.mode; this._hudMode(s.mode); }
    if (s.throwable !== c.nade) { c.nade = s.throwable; e.nadeA.textContent = ''; if (s.throwable) e.nadeA.append(throwArt(s.throwable)); }
    const nn = s.throwCount | 0;
    if (nn !== c.nadeN) { c.nadeN = nn; e.nadeN.textContent = nn; e.nadeA.parentNode.style.opacity = nn > 0 ? 1 : 0.35; }

    const time = s.timer >= 0 ? Math.ceil(s.timer) : -1;
    // The game announces a round with message() and then counts down before anybody may move.
    if (this.waiting && (s.phase !== undefined ? s.phase !== 'countdown' : time < 0 || time > 3)) { this.waiting = false; this._count(0); }
    if (this.waiting) { if (time !== c.count) this._count(time); }
    if (time !== c.time) {
      c.time = time;
      e.timer.textContent = time < 0 || this.waiting ? '' : ((time / 60) | 0) + ':' + (time % 60 < 10 ? '0' : '') + (time % 60);
      const late = time >= 0 && time <= 10;
      if (late !== c.late) { c.late = late; e.timer.classList.toggle('late', late); }
    }
    if (s.round !== c.round) { c.round = s.round; e.round.textContent = typeof s.round === 'number' ? (s.round > 0 ? 'Runda ' + s.round : '') : s.round || ''; }
    const alive = s.round === '' ? 0 : s.alive | 0;     // with respawns the number says nothing
    if (alive !== c.alive) { c.alive = alive; e.alive.textContent = alive > 0 ? 'W grze: ' + alive : ''; }
    const back = s.respawn > 0 ? s.respawn | 0 : 0;
    if (back !== c.respawn) { c.respawn = back; if (back) this.o.deadNext.textContent = 'Wracasz za ' + back + ' s'; }
    if (s.objective !== c.objective) { c.objective = s.objective; e.objective.textContent = s.objective || ''; }
    if (s.spectating !== c.spec) {
      c.spec = s.spectating;
      show(e.spec, !!s.spectating);
      e.spec.children[1].textContent = typeof s.spectating === 'string' ? s.spectating : '';
      // The card has said its piece; from here on the picture belongs to whoever is still playing.
      if (s.spectating && !back) show(this.o.dead, false);
    }
    const swap = !!s.spectating && s.alive > 1;
    if (swap !== c.swap) { c.swap = swap; show(e.spec.lastChild, swap); }
    this._hints(s, dt);
    for (let i = 0; i < e.arcs.length; i++) if (e.arcs[i].until > now) this._turnArc(e.arcs[i], s.yaw);

    const list = s.scores;
    if (list !== c.list) { c.list = list; this._seat(list, s.round); }
    const n = c.seats.length;
    if (n !== c.slots) { c.slots = n; for (let i = 0; i < 4; i++) e.slots[i].el.hidden = i >= n; e.score.classList.toggle('many', n > 2); }
    for (let i = 0; i < n; i++) {
      const v = list[c.seats[i]], k = e.slots[i], points = this.waves ? v.kills : v.score;
      if (v.name !== k.cName) { k.cName = v.name; if (k.who !== v.name) { k.who = v.name; k.cScore = -1; } k.name.textContent = this.places ? c.seats[i] + 1 + '. ' + v.name : v.name; }
      if (points !== k.cScore) this._hudScore(k, points);
      if (v.color !== k.cColor) { k.cColor = v.color; k.face.style.color = cssColor(v.color, PENCILS[i]); }
      if (v.alive !== k.cAlive || v.me !== k.cMe) { k.cAlive = v.alive; k.cMe = v.me; k.el.className = 'who-s' + (v.alive === false ? ' out' : '') + (v.me ? ' me' : ''); }
    }

    if (S.showFps !== c.fpsOn) { c.fpsOn = S.showFps; show(e.fps, S.showFps); }
    if (S.showFps && now - c.fpsT > 400) {
      c.fpsT = now;
      const ms = s.ms > 0 ? s.ms : 0;
      e.fps.textContent = Math.round(s.fps || 0) + ' kl./s' + (ms ? '  ' + comma(ms, 1) + ' ms' : '') + (s.ping > 0 ? '  ping ' + Math.round(s.ping) : '');
    }
    const rec = s.rec !== false;
    if (rec !== c.rec) { c.rec = rec; e.rec.classList.toggle('off', !rec); }
    const fl = s.flashAlpha > 0.004 ? ((s.flashAlpha * 64 + 0.5) | 0) / 64 : 0;
    if (fl !== c.flash) { c.flash = fl; e.flash.style.opacity = fl; }
  }

  /** Picks up to four portraits: yourself first, then the others in an order that does not jump about. */
  _seat(list, round) {
    const out = this.c.seats, had = this.places;
    out.length = 0;
    this.waves = typeof round === 'string' && round !== '';
    this.places = !this.waves && !!list && list.length > 4;
    // The place in front of a name may have changed.
    if (this.places || had) for (const k of this.e.slots) { k.cName = null; if (this.places !== had) k.cScore = -1; }
    if (!list) return;
    let me = -1;
    for (let i = 0; i < list.length; i++) { if (list[i].me) me = i; else if (!this.waves || !list[i].bot) out.push(i); }
    if (!this.places) out.sort((a, b) => (list[a].id | 0) - (list[b].id | 0));
    if (me >= 0) out.unshift(me);
    if (out.length > 4) out.length = 4;
  }

  /** Big digits before the round, then one word when the hands are free. */
  _count(n) {
    const c = this.c, el = this.e.count, go = n <= 0 && c.count > 0;
    c.count = n;
    if (this._countA) { this._countA.cancel(); this._countA = null; }
    if (n <= 0 && !go) return;
    el.textContent = go ? 'Już!' : n;
    this._countA = el.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(1.5)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.16 }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.7 }, { opacity: 0, transform: 'translate(-50%, -50%) scale(.94)' }], { duration: go ? 650 : 980, easing: 'ease-out' });
  }

  _clock() {
    const d = new Date(), z = (n) => (n < 10 ? '0' : '') + n;
    this.e.clock.textContent = z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds());
  }

  /** Rebuilds the row of drawn rounds; happens only when the weapon or its magazine changes. */
  _hudWeapon(id, mag) {
    const c = this.c, e = this.e, d = this.weapons[id], swapped = id !== c.weapon;
    c.weapon = id; c.mag = mag; c.ammo = -1;
    if (swapped) {
      e.gun.textContent = this._weaponName(id);
      if (this._gunA) this._gunA.cancel();
      this._gunA = e.gun.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 2600, fill: 'both' });
    }
    e.rounds.textContent = '';
    e.rows = [];
    if (mag <= 0) return;
    const perRow = mag > 50 ? 50 : mag, shell = d && d.cls === 'shotgun', stubby = d && (d.slot === 2 || d.cls === 'smg');
    const w = mag <= 10 ? 13 : mag <= 20 ? 11 : mag <= 32 ? 8.4 : 6, hh = shell ? 27 : stubby ? 21 : 27;
    const pen = new Pen(mag + 900);
    for (let from = 0; from < mag; from += perRow) {
      const n = Math.min(perRow, mag - from);
      let line = '', tone = '';
      for (let i = 0; i < n; i++) {
        const x = i * w + 1.4, r = Math.min(w - 2.6, shell ? 9 : stubby ? 7 : 6), top = shell ? 3 : stubby ? 7 : 9;
        const body = [[x, top], [x + r, top], [x + r, hh - 2], [x, hh - 2]];
        tone += pen.hatch([body], -0.9, 2.3, 0.3);
        line += shell ? pen.poly(body, 0.4) + pen.line(x, hh - 7, x + r, hh - 7, 0.3)
          : pen.poly([[x, top], [x, hh - 2], [x + r, hh - 2], [x + r, top]], 0.3, false) + `M${N2(x)} ${top}Q${N2(x + r * 0.1)} 2 ${N2(x + r / 2)} 1.200Q${N2(x + r * 0.9)} 2 ${N2(x + r)} ${top}`;
      }
      const vb = `0 0 ${N2(n * w)} ${hh}`, wide = `width:${N2(n * w / 16)}rem;height:${N2(hh / 16)}rem`;
      const ghost = svg(vb, `<path class="ho" d="${line}"/><path d="${line}"/>`, 'rn-g'), full = svg(vb, `<path class="t" d="${tone}"/><path d="${line}"/>`, 'rn-f');
      ghost.style.cssText = wide; full.style.cssText = wide;
      const inner = h('div', { class: 'rn-in' }, full), clip = h('div', { class: 'rn-clip' }, inner), r = h('div', { class: 'rn' }, ghost, clip);
      r.style.cssText = wide;
      e.rounds.append(r);
      e.rows.push({ clip, inner, from, n, at: -1 });
    }
  }

  _hudAmmo(ammo) {
    const e = this.e;
    e.ammoN.textContent = ammo;
    if (!e.rows) return;
    for (let i = 0; i < e.rows.length; i++) {
      const r = e.rows[i], left = clamp(ammo - r.from, 0, r.n);
      if (left === r.at) continue;
      r.at = left;
      const off = N2((1 - left / r.n) * 100);
      r.clip.style.transform = `translateX(${off}%)`;
      r.inner.style.transform = `translateX(-${off}%)`;
    }
  }

  /** The word about doors is for the first few of them. s.door: 1 = one is in reach, 2 = it has just been used. */
  _doorNews(state) {
    if (this._doorsUsed === undefined) { try { this._doorsUsed = +localStorage.getItem(DOORS_KEY) || 0; } catch { this._doorsUsed = 0; } }
    if (state === 2 && this._doorWas !== 2) { this._doorsUsed++; try { localStorage.setItem(DOORS_KEY, String(this._doorsUsed)); } catch { /* private mode */ } }
    this._doorWas = state;
    return this._doorsUsed < 5;
  }

  _hudHint(k) {
    const c = this.c, e = this.e, B = this.settings.binds;
    c.use = B.use; c.hint = k; c.reload = B.reload; c.slot2 = B.slot2;
    if (k) {
      e.hintT.textContent = k === 1 ? 'Kończą się kulki' : k === 2 ? 'Pusty magazynek' : k === 3 ? 'Nie ma już kulek' : k === 5 ? 'Drzwi' : 'Ostatnie kulki';
      e.hintK.textContent = k === 4 ? '' : keyName(k === 5 ? B.use : k === 3 ? B.slot2 : B.reload);
      e.hintK.hidden = k === 4;
    }
    e.hint.classList.toggle('on', k > 0); e.hint.classList.toggle('bad', k === 2 || k === 3);
  }

  _hudMode(m) {
    const e = this.e, n = FIRE_MARKS[m] || 0;
    e.mode.textContent = FIRE_MODES[m] || '';
    const marks = e.marks.children;
    for (let i = 0; i < marks.length; i++) marks[i].style.opacity = i < n ? 1 : 0;
    if (this._modeA) this._modeA.cancel();
    this._modeA = e.mode.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 2400, fill: 'both' });
  }

  _hudScore(k, score) {
    const old = k.cScore;
    k.cScore = score;
    const v = score | 0, drawn = v < TALLY.length && !this.places;
    const d = drawn ? TALLY[Math.max(0, v)] : '';
    k.halo.setAttribute('d', d); k.path.setAttribute('d', d); show(k.tally, drawn && v > 0);
    k.num.textContent = drawn ? '' : v;
    if (old >= 0 && v > old) k.el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
  }

  /** me: 'killer' | 'victim' | falsy. Names may be strings or { name, color }. */
  kill({ killer, victim, weapon, head, me }) {
    const e = this.e, f = e.feedRows.shift();
    e.feedRows.push(f);
    clearTimeout(f.t);
    const a = nameOf(killer), v = nameOf(victim), d = this.weapons[weapon];
    f.a.textContent = a === v ? '' : a;
    f.v.textContent = v;
    f.a.style.setProperty('--c', cssColor(killer && killer.color, 'currentColor'));
    f.v.style.setProperty('--c', cssColor(victim && victim.color, 'currentColor'));
    f.g.textContent = '';
    if (d) f.g.append(gunDoodle(d, d.slot === 2 ? 'hand' : 'long')); else f.g.textContent = this._weaponName(weapon);
    f.x.hidden = !head;
    f.el.className = 'fd' + (me ? ' mine' : '');
    f.el.hidden = false;
    e.feed.append(f.el);
    f.el.animate([{ opacity: 0, transform: 'translateX(1.5rem)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' });
    f.t = setTimeout(() => { f.el.hidden = true; }, me ? 7000 : 5000);
    if (me === 'victim') this.death({ killer: a === v ? null : killer, weapon, head });
  }

  hitmark(kill, head) {
    const m = this.e.mark;
    m.classList.toggle('kill', !!kill); m.classList.toggle('hs', !!head);
    if (this._markA) this._markA.cancel();
    this._markA = m.animate(kill
      ? [{ opacity: 0.95, transform: 'scale(.8)' }, { opacity: 0.95, transform: 'scale(1.25)', offset: 0.25 }, { opacity: 0, transform: 'scale(1.35)' }]
      : [{ opacity: 0.75, transform: 'scale(.72)' }, { opacity: 0.6, transform: 'scale(.86)', offset: 0.4 }, { opacity: 0, transform: 'scale(.9)' }], { duration: kill ? 520 : 240, easing: 'ease-out' });
  }

  /** angle in radians relative to the view, same sign as yaw: 0 = ahead, positive = from the left. */
  damageFrom(angle) {
    const a = this.e.arcs[this._arc];
    this._arc = (this._arc + 1) % this.e.arcs.length;
    a.angle = angle; a.yaw = NaN; a.shown = NaN; a.until = performance.now() + 1500;
    this._turnArc(a);
    if (a.anim) a.anim.cancel();
    a.anim = a.el.animate([{ opacity: 0.95, transform: 'scale(1.06)' }, { opacity: 0.9, transform: 'scale(1)', offset: 0.12 }, { opacity: 0.7, transform: 'scale(1)', offset: 0.5 }, { opacity: 0, transform: 'scale(1)' }], { duration: 1500, easing: 'linear' });
  }

  /** Keeps an arc pointing at the place the shot came from while the player turns round. */
  _turnArc(a, yaw) {
    if (yaw !== undefined && a.yaw !== a.yaw) a.yaw = yaw;
    const deg = Math.round(-(a.angle - (yaw === undefined || a.yaw !== a.yaw ? 0 : yaw - a.yaw)) * 57.2958);
    if (deg === a.shown) return;
    a.shown = deg; a.turn.style.transform = `rotate(${deg}deg)`;
  }

  /** Announces a round. The countdown digits follow for as long as the timer shows its last three seconds. */
  message(text, sub = '', ms = 2200) {
    const e = this.e;
    this.waiting = true; this.c.count = 0; this.c.time = -2;
    if (!this.o.load.hidden) { this._late = [text, sub, ms]; return; }
    setText(e.msgT, String(text ?? '')); setText(e.msgS, String(sub ?? ''));
    if (this._msgA) this._msgA.cancel();
    const t = Math.max(500, ms), k = Math.min(0.3, 160 / t);
    this._msgA = e.msg.animate([{ opacity: 0, transform: 'translateX(-50%) scale(1.12)' }, { opacity: 1, transform: 'translateX(-50%) scale(1)', offset: k }, { opacity: 1, transform: 'translateX(-50%) scale(1)', offset: 1 - k }, { opacity: 0, transform: 'translateX(-50%) scale(.98)' }], { duration: t, easing: 'ease-out' });
  }
}
