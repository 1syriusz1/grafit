// GRAFIT sound. Everything you hear is computed in this file, there are no audio assets.
//
// Layout
//   1. DSP kit        plain Float32Array building blocks (noise bursts, modal tones, thumps, friction...)
//   2. Recipes        one function per sound; `renderKey('gun/sokol/near/2', sampleRate)` -> [Float32Array, ...]
//   3. Store          caches rendered AudioBuffers; renders them in a worker running this very module, or in
//                     small main-thread slices when workers are unavailable
//   4. Propagation    walls that dull, openings that lead sound round corners, the kind of space around a point
//   5. AudioEngine    voice pool, positional mixing, one reverb per kind of space, ducking, hearing, limiter
//
// A sound costs one AudioBufferSourceNode per path it takes; everything else is a pooled, permanently wired voice.

import { WEAPONS, WEAPON_IDS } from '../weapons/defs.js';
import { clamp, clamp01, lerp, smoothstep } from '../core/math.js';
import { lampLevel } from '../world/lamps.js';

// =====================================================================================================
// 1. DSP kit
// =====================================================================================================

const TAU = Math.PI * 2;
const LP = 0, BP = 1, HP = 2;
let SR = 48000; // sample rate of the render in progress

/** Small fast RNG (xorshift32): u() 0..1, n() -1..1, r(a,b) range. */
class Rand {
  constructor(seed) { this.s = (seed | 0) || 0x1234567; }
  u() {
    let s = this.s;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.s = s;
    return (s >>> 0) * 2.3283064365386963e-10;
  }
  n() { return this.u() * 2 - 1; }
  r(a, b) { return a + (b - a) * this.u(); }
}

function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  return h | 0;
}

const buf = (seconds) => new Float32Array(Math.max(8, Math.ceil(seconds * SR)));

/**
 * Filtered noise burst with linear attack and exponential decay. The filter may glide from f0 to f1.
 * Loudness is compensated for bandwidth so `amp` is roughly the peak whatever the filter does.
 */
function burst(out, r, t, amp, at, tau, type, f0, q = 0.7, f1 = f0, fTau = tau) {
  const start = Math.max(0, Math.round(t * SR));
  const n = Math.min(out.length - start, Math.ceil((at + tau * 7) * SR));
  if (n <= 0) return;
  const nyq = SR * 0.5;
  const bw = type === LP ? f0 : type === BP ? (1.57 * f0) / q : nyq - f0;
  const comp = 0.6 * clamp(Math.sqrt(nyq / Math.max(40, bw)), 1, 14) * amp;
  const na = Math.round(at * SR);
  const ka = na > 0 ? 1 / na : 0;
  const kd = Math.exp(-1 / (tau * SR));
  const k = 1 / q;
  let e = 1, ic1 = 0, ic2 = 0, a1 = 0, a2 = 0, a3 = 0;
  for (let i = 0; i < n; i++) {
    if ((i & 31) === 0 && (i === 0 || f1 !== f0)) {
      const f = f1 === f0 ? f0 : f1 + (f0 - f1) * Math.exp(-i / (SR * fTau));
      const g = Math.tan(Math.PI * Math.min(f, SR * 0.46) / SR);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    const v0 = r.n();
    const v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    const y = type === LP ? v2 : type === BP ? v1 * k : v0 - k * v1 - v2;
    if (i < na) out[start + i] += y * comp * i * ka;
    else { out[start + i] += y * comp * e; e *= kd; }
  }
}

/** Muzzle/explosion pressure pulse (Friedlander): instant rise, fast fall through zero, shallow suction. */
function pulse(out, t, amp, T) {
  const start = Math.round(t * SR);
  const n = Math.min(out.length - start, Math.ceil(T * 9 * SR));
  const inv = 1 / (T * SR);
  for (let i = 0; i < n; i++) {
    const u = i * inv;
    out[start + i] += amp * (1 - u) * Math.exp(-u * 0.95);
  }
}

/** Ballistic N-wave: the sharp double snap of something supersonic going by. */
function nwave(out, t, amp, T) {
  const start = Math.round(t * SR);
  const n = Math.max(4, Math.round(T * SR));
  for (let i = 0; i <= n && start + i < out.length; i++) out[start + i] += amp * (1 - (2 * i) / n);
}

/** Sine with an exponential pitch drop: the body of an impact. */
function thump(out, t, amp, f0, f1, fTau, at, tau) {
  const start = Math.max(0, Math.round(t * SR));
  const n = Math.min(out.length - start, Math.ceil((at + tau * 7) * SR));
  const na = Math.max(1, Math.round(at * SR));
  const kf = Math.exp(-1 / (fTau * SR));
  const kd = Math.exp(-1 / (tau * SR));
  let ph = 0, df = f0 - f1, e = 1;
  const w = TAU / SR;
  for (let i = 0; i < n; i++) {
    ph += w * (f1 + df); df *= kf;
    let g = e;
    if (i < na) g = i / na; else e *= kd;
    out[start + i] += amp * g * Math.sin(ph);
  }
}

/** One decaying resonance (struck metal, wood, glass). `len`/`rel` let a note be damped early. */
function modal(out, t, amp, f, tau, len = 0, rel = 0.05) {
  if (f > SR * 0.46 || f < 8) return;
  let i = Math.max(0, Math.round(t * SR));
  const w = (TAU * f) / SR;
  let R = Math.exp(-1 / (tau * SR));
  let c1 = 2 * R * Math.cos(w), c2 = -R * R;
  let y0 = 0, y1 = (-amp * Math.sin(w)) / R;
  let stop = Math.min(out.length, i + Math.ceil(tau * SR * 7.5));
  const damp = len > 0 ? i + Math.round(len * SR) : -1;
  for (; i < stop; i++) {
    if (i === damp) {
      R = Math.exp(-1 / (Math.min(rel, tau) * SR));
      c1 = 2 * R * Math.cos(w); c2 = -R * R;
      stop = Math.min(stop, i + Math.ceil(rel * SR * 8));
    }
    out[i] += y0;
    const y = c1 * y0 + c2 * y1;
    y1 = y0; y0 = y;
  }
}

/** Friction noise: a resonant band travelling f0 -> f1 under a hand-shaped envelope with stick-slip grain. */
function slide(out, r, t, dur, amp, f0, f1, q, rough, grain = 170, skew = 0.5) {
  const start = Math.max(0, Math.round(t * SR));
  const n = Math.min(out.length - start, Math.round(dur * SR));
  if (n <= 0) return;
  const k = 1 / q;
  const comp = 0.6 * clamp(Math.sqrt((SR * 0.5 * q) / (1.57 * Math.min(f0, f1))), 1, 14) * amp;
  let ic1 = 0, ic2 = 0, a1 = 0, a2 = 0, a3 = 0, ga = r.u(), gb = r.u(), gp = 0;
  const gs = grain / SR;
  const p = Math.log(0.5) / Math.log(clamp(skew, 0.05, 0.95)); // where the envelope peaks
  let env = 0, envStep = 0;
  for (let i = 0; i < n; i++) {
    if ((i & 31) === 0) {
      const u = i / n;
      const g = Math.tan((Math.PI * Math.min(lerp(f0, f1, u), SR * 0.45)) / SR);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
      const e1 = Math.sin(Math.PI * Math.pow(Math.min(1, (i + 32) / n), p));
      envStep = (e1 - env) / 32;
    }
    env += envStep;
    gp += gs;
    if (gp >= 1) { gp -= 1; ga = gb; gb = r.u(); gb *= gb; }
    const v0 = r.n();
    const v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    out[start + i] += v1 * k * comp * env * (1 - rough + rough * 1.8 * (ga + (gb - ga) * gp));
  }
}

/** Fabric: soft broadband rustle whose level wanders the way sleeves do. */
function cloth(out, r, t, dur, amp, f = 1300) {
  slide(out, r, t, dur, amp * 0.8, f * 0.75, f * 1.15, 0.45, 0.92, 26, 0.4);
  slide(out, r, t, dur * 0.9, amp * 0.28, f * 2.6, f * 2.1, 0.6, 0.95, 48, 0.35);
}

/** Poisson shower of tiny resonant grains: debris, paper crackle, glass shards, grit under a boot. */
function crackle(out, r, t, dur, rate, amp, f0, f1, tau0, tau1, pow = 1.6) {
  const n = Math.round(rate * dur);
  const lf0 = Math.log(f0), lf1 = Math.log(f1);
  for (let i = 0; i < n; i++) {
    const u = Math.pow(r.u(), pow);
    const a = r.u();
    modal(out, t + dur * u, amp * (0.12 + 0.88 * a * a) * (1 - 0.7 * u) * (r.u() < 0.5 ? -1 : 1),
      Math.exp(r.r(lf0, lf1)), r.r(tau0, tau1));
  }
}

/** Metal part striking metal: contact noise + stamped-steel modes. size 0..1, ring scales the sustain. */
const CLACK = [1, 1.58, 2.31, 3.17, 4.46, 5.93];
function clack(out, r, t, amp, f, size, ring = 1) {
  burst(out, r, t, amp * 0.8, 0.0001, 0.0016 + size * 0.0026, BP, clamp(f * 1.9, 1200, 5200), 0.55);
  burst(out, r, t, amp * 0.34, 0.0001, 0.0009, HP, 5200, 0.7);
  thump(out, t, amp * (0.28 + 0.5 * size), f * 0.42, f * 0.2, 0.008, 0.0003, 0.007 + 0.017 * size);
  for (let j = 0; j < 6; j++) {
    modal(out, t + r.r(0, 0.0004), (amp * 0.3 * r.r(0.55, 1.15)) / (1 + j * 0.45),
      f * CLACK[j] * r.r(0.96, 1.04), ((0.012 + 0.026 * size) * ring) / (1 + j * 0.42));
  }
}

/** Plastic or wooden part: shorter, duller, no sustain. */
function knock(out, r, t, amp, f, tau = 0.012) {
  thump(out, t, amp * 0.75, f * 1.35, f * 0.9, 0.006, 0.0004, tau);
  burst(out, r, t, amp * 0.6, 0.0001, 0.0032, BP, f * 3.1, 0.6);
  modal(out, t, amp * 0.24, f * 2.43 * r.r(0.97, 1.03), tau * 0.55);
  modal(out, t, amp * 0.14, f * 4.1 * r.r(0.97, 1.03), tau * 0.35);
}

/** Loose parts chattering for a moment. */
function rattle(out, r, t, dur, amp, f, n) {
  for (let i = 0; i < n; i++) {
    const u = (i + r.r(0, 0.8)) / n;
    clack(out, r, t + dur * u, amp * r.r(0.3, 1) * (1 - 0.6 * u), f * r.r(0.8, 1.35), 0.08, 0.7);
  }
}

/** Coil spring being worked: a faint nasal shimmer. */
function spring(out, r, t, amp, f, tau) {
  for (let j = 0; j < 5; j++) modal(out, t + j * 0.0016, (amp * 0.4) / (1 + j * 0.4), f * (1 + j * 0.337) * r.r(0.985, 1.015), tau / (1 + j * 0.25));
}

/** Second-order filter applied in place. */
function filt(x, type, f, q = 0.707) {
  const g = Math.tan((Math.PI * Math.min(f, SR * 0.46)) / SR);
  const k = 1 / q;
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  let ic1 = 0, ic2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v0 = x[i];
    const v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    x[i] = type === LP ? v2 : type === BP ? v1 * k : v0 - k * v1 - v2;
  }
  return x;
}

function saturate(x, drive) {
  const inv = 1 / Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) * inv;
  return x;
}

const peakOf = (x) => { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; };

/** Removes DC, normalises to `peak`, fades the end so nothing ever clicks. */
function finish(x, peak = 1, fade = 0.03, hp = 24) {
  if (hp > 0) filt(x, HP, hp, 0.707);
  const p = peakOf(x);
  const g = p > 1e-9 ? peak / p : 0;
  const n = x.length, nf = Math.min(n, Math.round(fade * SR));
  for (let i = 0; i < n; i++) x[i] *= g;
  for (let i = 0; i < nf; i++) { const w = i / nf; x[n - 1 - i] *= w * w * (3 - 2 * w); }
  return [x];
}

/** Slow random curve in 0..1 (smoothed value noise). */
class Wander {
  constructor(r, rate) { this.r = r; this.a = r.u(); this.b = r.u(); this.p = 0; this.k = rate / SR; }
  next(step) {
    this.p += this.k * step;
    while (this.p >= 1) { this.p -= 1; this.a = this.b; this.b = this.r.u(); }
    const f = this.p;
    return this.a + (this.b - this.a) * f * f * (3 - 2 * f);
  }
}

/** Small room baked into a stereo buffer (used by the jingles, which bypass the world reverb). */
function bakeRoom(ch, wet, decay) {
  const combs = [0.0297, 0.0371, 0.0411, 0.0437];
  for (let c = 0; c < ch.length; c++) {
    const x = ch[c], n = x.length, sum = new Float32Array(n);
    for (let k = 0; k < 4; k++) {
      const d = Math.round((combs[k] + c * 0.00053) * SR), line = new Float32Array(d);
      const fb = Math.pow(0.001, combs[k] / decay);
      let p = 0, lp = 0;
      for (let i = 0; i < n; i++) {
        const y = line[p];
        lp += (y - lp) * 0.38;
        line[p] = x[i] + lp * fb;
        if (++p >= d) p = 0;
        sum[i] += y * 0.25;
      }
    }
    const da = [Math.round(0.005 * SR), Math.round(0.0017 * SR)];
    for (let k = 0; k < 2; k++) {
      const d = da[k], line = new Float32Array(d);
      let p = 0;
      for (let i = 0; i < n; i++) {
        const y = line[p];
        const v = sum[i] + y * 0.6;
        line[p] = v; if (++p >= d) p = 0;
        sum[i] = y - v * 0.6;
      }
    }
    for (let i = 0; i < n; i++) x[i] += sum[i] * wet;
  }
}

// =====================================================================================================
// 2. Recipes
// =====================================================================================================

// ----------------------------------------------------------------------------------------------- guns
// What a shot is made of: the muzzle blast (a pressure wave of a few milliseconds that overshoots and sucks back),
// the snap of a round faster than sound, the bounce off the ground some milliseconds later, gas, and steel working.
const isShot = (def) => def.pellets > 1;
const isSonic = (def) => def.velocity > 343 && !isShot(def);

/** 0 = light pistol round .. 1 = magnum rifle round / 12 gauge. */
const calibre = (def) => clamp01((215 - def.sound.body) / 145);

// Every weapon has a voice of its own, so it can be told apart with closed eyes.
//   bark [Hz, q, amp]    the vowel of bore and barrel length
//   edge [Hz, amp]       how sharp the first millisecond is
//   gas                  hiss of what vents from ports, cylinder gap or breech
//   push [Hz, tau, amp]  the shove in the low end
//   ring [Hz, tau, amp]  what the receiver, tube or stock adds; short, or it turns into a bell
//   act  [pitch, weight, looseness, level] of the working parts
const VOICE = {
  szpak: { bark: [1560, 0.9, 0.62], edge: [5400, 0.55], gas: 0.1, push: [98, 0.022, 0.3], ring: [2900, 0.012, 0.05], act: [1.18, 0.2, 0.15, 1] },
  dzieciol: { bark: [590, 0.8, 0.85], edge: [3000, 0.18], gas: 0.13, push: [66, 0.044, 0.62], ring: [1500, 0.016, 0.06], act: [0.92, 0.4, 0.15, 1.1] },
  kruk: { bark: [1240, 1, 0.95], edge: [4600, 0.62], gas: 0.75, push: [62, 0.044, 0.5], ring: [2140, 0.05, 0.09, 3480, 0.03, 0.05], act: [1, 0.1, 0.05, 0.5] },
  kos: { bark: [1750, 1.4, 0.95], edge: [6200, 0.3], gas: 0.06, push: [118, 0.015, 0.2], ring: [3700, 0.008, 0.06], act: [1.4, 0.12, 0.35, 1.15] },
  jaskolka: { bark: [860, 1.3, 0.85], edge: [4300, 0.34], gas: 0.09, push: [96, 0.024, 0.32], ring: [760, 0.03, 0.12], act: [1.02, 0.32, 0.12, 0.9] },
  wrobel: { bark: [2900, 1, 0.85], edge: [7000, 1], gas: 0.12, push: [130, 0.013, 0.14], ring: [1240, 0.012, 0.07], act: [1.25, 0.2, 0.1, 0.8] },
  kawka: { bark: [470, 1, 0.9], edge: [2400, 0.14], gas: 0.1, push: [72, 0.04, 0.5], ring: [905, 0.05, 0.1, 1430, 0.035, 0.06], act: [0.62, 0.9, 0.3, 1.9] },
  sokol: { bark: [1160, 0.8, 0.7], edge: [6400, 0.9], gas: 0.16, push: [82, 0.03, 0.42], ring: [640, 0.055, 0.055], act: [1.05, 0.35, 0.08, 1] },
  jastrzab: { bark: [760, 0.75, 1], edge: [4400, 0.72], gas: 0.24, push: [64, 0.046, 0.62], ring: [1120, 0.03, 0.12], act: [0.8, 0.7, 0.8, 1.6] },
  orlik: { bark: [1380, 1.1, 0.72], edge: [5800, 0.75], gas: 0.24, push: [90, 0.026, 0.4], ring: [430, 0.04, 0.13], act: [0.95, 0.5, 0.25, 1.7] },
  myszolow: { bark: [590, 0.7, 1], edge: [5000, 0.8], gas: 0.22, push: [50, 0.066, 0.95], ring: [880, 0.04, 0.06], act: [0.78, 0.8, 0.2, 1.2] },
  puchacz: { bark: [330, 0.8, 1.2], edge: [2600, 0.18], gas: 0.14, push: [47, 0.075, 0.95], ring: [232, 0.06, 0.18], act: [0.8, 0.1, 0.05, 0.4] },
  bocian: { bark: [455, 0.75, 1.05], edge: [3000, 0.42], gas: 0.22, push: [54, 0.056, 0.8], ring: [610, 0.04, 0.1], act: [0.7, 0.9, 0.3, 1.5] },
  dudek: { bark: [285, 0.6, 1.3], edge: [3600, 0.42], gas: 0.34, push: [43, 0.09, 1.05], ring: [178, 0.05, 0.14], act: [0.9, 0.1, 0.05, 0.3] },
  krogulec: { bark: [1050, 0.7, 0.7], edge: [6800, 1.15], gas: 0.1, push: [58, 0.045, 0.55], ring: [1760, 0.06, 0.07], act: [0.9, 0.5, 0.05, 0.9] },
  orzel: { bark: [430, 0.55, 1.05], edge: [5600, 1.15], gas: 0.3, push: [38, 0.12, 1.25], ring: [520, 0.08, 0.07], act: [0.8, 0.1, 0.02, 0.3] },
  zuraw: { bark: [1010, 1.2, 0.95], edge: [5200, 0.58], gas: 0.16, push: [74, 0.032, 0.44], ring: [1310, 0.06, 0.13, 1970, 0.045, 0.08], act: [0.74, 0.8, 0.9, 1.6] },
  bielik: { bark: [500, 1.1, 1.1], edge: [3600, 0.36], gas: 0.18, push: [56, 0.056, 0.74], ring: [395, 0.075, 0.18], act: [0.68, 0.9, 0.7, 1.4] },
};
const voiceOf = (def) => {
  const v = VOICE[def.id];
  if (v) return v;
  const b = calibre(def);
  return { bark: [1500 - 1100 * b, 0.8, 0.6 + 0.5 * b], edge: [5200, isSonic(def) ? 0.7 : 0.3], gas: 0.15, push: [100 - 55 * b, 0.025 + 0.06 * b, 0.35 + 0.6 * b], ring: [], act: [1.1 - 0.35 * b, b, 0.2, 1] };
};

function gunNear(def, r) {
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.96, 1.04), V = voiceOf(def);
  const sonic = isSonic(def), shot = isShot(def);
  const out = buf(0.3 + s.len * 1.25);

  // Pressure wave, then its bounce off the ground a few milliseconds later.
  const T = 0.0004 + 0.0011 * big;
  pulse(out, 0, 1.5, T);
  const ground = r.r(0.0056, 0.0078);
  pulse(out, ground, 0.5, T * 1.5);
  pulse(out, ground * r.r(1.7, 2.1), 0.26, T * 2.4);

  // Edge: the snap of a supersonic round, or just the uncorking of a slow one.
  const ck = s.crack, eg = V.edge;
  if (sonic) nwave(out, 0.0006, 0.9 * ck, 0.00026 + 0.0002 * big);
  burst(out, r, 0.0003, 1.25 * eg[1], 0, 0.0024 + 0.002 * eg[1], HP, eg[0] * 0.68, 0.7);
  burst(out, r, 0, (sonic ? 0.8 : 0.6) * ck + 0.16, 0, 0.0085 + 0.005 * big, BP, 2700 - 800 * big, 0.5);

  // Blast: broadband at first, closing down to a dull roar. Noise, not tone, carries the weight.
  burst(out, r, 0.0002, 1.25, 0.0002, s.len * 0.17 + 0.01, LP, 9800 - 2600 * big, 0.55, B * 5, s.len * 0.13 + 0.006);
  const bk = V.bark, bf = bk[0] * r.r(0.97, 1.03);
  burst(out, r, 0.0006, bk[2] * 1.15, 0.0005, s.len * 0.17 + 0.012, BP, bf * 1.3, bk[1], bf * 0.82, 0.03);
  burst(out, r, 0.003, bk[2] * 0.5, 0.003, s.len * 0.3 + 0.016, BP, bf * 0.92, bk[1] * 1.15, bf * 0.7, 0.08);
  burst(out, r, 0.0015, 0.5 + 0.3 * big, 0.0012, s.len * 0.2 + 0.01, BP, Math.max(62, B * 0.95), 0.6);
  if (shot) burst(out, r, 0.002, 0.7, 0.002, 0.05, BP, 1050, 0.45, 480, 0.035);

  // Push: the part you feel in the chest. Pitch falls fast, or it would ring like a drum.
  const pu = V.push;
  thump(out, 0.0004, pu[2] * 1.15, pu[0] * 2.7, pu[0], 0.013 + 0.012 * big, 0.0006, pu[1]);
  burst(out, r, 0.001, pu[2] * 0.75, 0.0015, pu[1] * 1.15, BP, pu[0] * 1.6, 0.7);

  // Gas venting and the low push that trails it.
  burst(out, r, 0.005, V.gas * 1.1, 0.005, 0.03 + s.len * 0.16, BP, 5000 - 1500 * big, 0.5);
  burst(out, r, 0.006, 0.17 + 0.1 * big, 0.01, s.len * 0.42, LP, B * 7, 0.6, B * 2, s.len * 0.4);

  saturate(out, 1.9 + 0.9 * big);
  for (let i = 0; i < V.ring.length; i += 3) modal(out, 0.0008, V.ring[i + 2] * 1.6, V.ring[i] * r.r(0.985, 1.015), V.ring[i + 1]);
  // The barrel has the last word: its own vowel is lifted out of the noise and the edge decides how bright it stays.
  const own = filt(filt(out.slice(), BP, bf, 0.9), LP, bf * 3, 0.6), lift = 0.55 + 0.75 * bk[2];
  filt(out, LP, 3400 + 12500 * Math.min(1, eg[1]), 0.6);
  for (let i = 0; i < out.length; i++) out[i] = out[i] * 0.6 + own[i] * lift;
  saturate(out, 1.7 + 0.7 * big);
  return finish(out, 1, 0.09, 26);
}

/** The same shot from down the street: transient smeared by the way there, mostly body and vowel. */
function gunFar(def, r) {
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.94, 1.06), V = voiceOf(def);
  const out = buf(0.5 + s.len * 1.3), bf = V.bark[0] * r.r(0.96, 1.04);
  pulse(out, 0.0005, 0.7, 0.0011 + 0.0016 * big);
  burst(out, r, 0, 0.95, 0.0006, 0.014 + s.len * 0.1, LP, 4000 - 1300 * big, 0.6, B * 5, 0.03);
  burst(out, r, 0.001, V.bark[2] * 0.8, 0.001, 0.016 + s.len * 0.14, BP, bf, V.bark[1], bf * 0.8, 0.04);
  burst(out, r, 0.001, 0.5, 0.0012, 0.02 + s.len * 0.16, BP, B * 1.1, 0.6);
  thump(out, 0.0008, V.push[2] * 0.75, V.push[0] * 2, V.push[0], 0.02, 0.0012, V.push[1]);
  let t = 0.009;
  for (let k = 0; k < 9; k++) {
    const g = 0.66 * Math.exp(-k * 0.3) * r.r(0.6, 1.15);
    burst(out, r, t, g, 0.002 + k * 0.0012, 0.014 + s.len * 0.1 + k * 0.004, LP, (2700 - 900 * big) / (1 + k * 0.2), 0.6, B * 3, 0.03);
    t += r.r(0.006, 0.021) * (1 + k * 0.1);
  }
  saturate(out, 1.4);
  filt(out, LP, 3600 - 900 * big, 0.6);
  return finish(out, 1, 0.14, 28);
}

/** Through a can: no edge, a soft cough, gas and working steel. */
function gunSuppressed(def, r) {
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.95, 1.05), V = voiceOf(def);
  const out = buf(0.22 + s.len * 0.8), bf = clamp(V.bark[0] * 0.85, 420, 1500);
  pulse(out, 0.0004, 0.3, 0.0012 + 0.001 * big);
  burst(out, r, 0.0006, 0.8, 0.0012, 0.013 + s.len * 0.07, LP, 2900 - 500 * big, 0.6, B * 4.4, 0.022);
  burst(out, r, 0.0012, 0.6, 0.0014, 0.022, BP, bf * 1.15, 0.8, bf * 0.8, 0.02);
  thump(out, 0.0006, 0.24, B * 1.6, Math.max(52, B * 0.75), 0.012, 0.0014, s.len * 0.05 + 0.009);
  burst(out, r, 0.001, 0.3 + 0.1 * big, 0.0016, s.len * 0.08 + 0.01, BP, Math.max(80, B * 1.3), 0.6);
  burst(out, r, 0.003, 0.2 + V.gas * 0.3, 0.004, 0.032 + s.len * 0.08, BP, 3800, 0.55, 2400, 0.05);
  modal(out, 0.001, 0.05, 1650 - 500 * big, 0.03); // the tube itself
  if (isSonic(def)) burst(out, r, 0.0008, 0.24 * s.crack, 0.0002, 0.0019, HP, 4200, 0.7);
  saturate(out, 1.15);
  filt(out, LP, 8200, 0.6);
  return finish(out, 1, 0.06, 40);
}

/** Working parts after the shot: unlock, rear stop, home again. Manual actions only get the sear. */
function gunMech(def, r) {
  const out = buf(0.3), A = voiceOf(def).act;
  const f = (2500 / (0.62 + def.mass * 0.34)) * (0.4 + 0.6 * A[0]);
  const size = clamp01(0.5 * clamp01((def.mass - 0.6) / 6) + 0.5 * A[1]);
  const style = def.reload.style;
  const manual = def.cycle || style === 'cylinder' || style === 'break';
  clack(out, r, 0, 0.3, f * 1.7, 0.05, 0.6);
  if (manual) {
    spring(out, r, 0.012, 0.16, 1900, 0.05);
    return finish(out, 1, 0.05, 60);
  }
  const cyc = 60 / def.rpm;
  const back = Math.min(def.cls === 'pistol' ? 0.021 : 0.034, cyc * 0.4) * r.r(0.94, 1.06);
  const home = Math.min(def.cls === 'pistol' ? 0.056 : 0.078, cyc * 0.86) * r.r(0.95, 1.05);
  slide(out, r, 0.004, back, 0.28, 1700, 3000, 0.9, 0.5, 400, 0.7);
  clack(out, r, back, 0.72, f * r.r(0.95, 1.05), 0.2 + size * 0.5, 0.9);
  knock(out, r, back, 0.3 * A[1], 240, 0.016);
  slide(out, r, back + 0.003, home - back, 0.22, 2800, 1700, 0.9, 0.5, 400, 0.75);
  clack(out, r, home, 0.95, f * 0.86 * r.r(0.96, 1.04), 0.26 + size * 0.6, 1);
  knock(out, r, home, 0.36 * A[1], 205, 0.02);
  spring(out, r, back, 0.13, 1450 / (0.7 + size), 0.05);
  if (A[2] > 0.22) rattle(out, r, back + 0.006, 0.06, 0.34 * A[2], f * 1.5, 4);
  if (style === 'belt') {
    rattle(out, r, 0.012, 0.075, 0.26, 3400, 4);
    crackle(out, r, 0.02, 0.09, 160, 0.12, 2600, 7000, 0.002, 0.006, 1);
  }
  return finish(out, 1, 0.05, 60);
}

/** Gas thrown sideways by a muzzle brake: a second, brighter slap right into the shooter's face. */
function brakeSound(size, r) {
  const big = size / 2, out = buf(0.2);
  pulse(out, 0.0002, 1.1, 0.0005 + 0.0006 * big);
  nwave(out, 0.0009, 0.8, 0.0003);
  burst(out, r, 0.0003, 1.2, 0, 0.0085, HP, 3400 - 700 * big, 0.7);
  burst(out, r, 0.0005, 1.1, 0.0002, 0.02 + 0.008 * big, BP, 2900 - 700 * big, 0.55);
  pulse(out, r.r(0.0042, 0.0052), 0.7, 0.0011);
  burst(out, r, 0.0045, 0.55, 0.0003, 0.016, BP, 1300 - 300 * big, 0.6);
  saturate(out, 2.2);
  return finish(out, 1, 0.05, 120);
}

/** Supersonic snap heard ahead of a distant report. */
function crackFar(size, r) {
  const out = buf(0.14);
  const big = size / 2;
  nwave(out, 0.0003, 1, 0.0003 + 0.0002 * big);
  burst(out, r, 0.0004, 0.75, 0, 0.0022 + 0.0012 * big, HP, 2600, 0.7);
  burst(out, r, 0.0005, 0.6, 0, 0.0075, BP, 1900 - 400 * big, 0.6);
  let t = 0.006;
  for (let k = 0; k < 6; k++) {
    burst(out, r, t, 0.34 * Math.exp(-k * 0.45), 0.0005, 0.006 + k * 0.002, BP, 2300 / (1 + k * 0.22), 0.6);
    t += r.r(0.004, 0.012);
  }
  saturate(out, 1.4);
  filt(out, LP, 11000, 0.6);
  return finish(out, 1, 0.03, 90);
}

/** What a building or a street gives back after somebody else's shot; played from the opening it comes through. */
function tailSound(space, size, r) {
  const out = buf(SPACE_LEN[space] * 0.85);
  reflections(out, r, space, 0, 0.004 + 0.007 * size);
  filt(out, LP, 5200 - 1500 * size, 0.6);
  saturate(out, 1.3);
  return finish(out, 1, SPACE_LEN[space] * 0.25, 40);
}

// ----------------------------------------------------------------------------------------------- foley
// [seconds, variants, recipe]
const FOLEY = {
  magOut: [0.36, 3, (o, r) => {
    clack(o, r, 0.004, 0.62, 2250, 0.16, 0.6);
    slide(o, r, 0.02, 0.12, 0.42, 1250, 2700, 0.9, 0.65, 210, 0.6);
    knock(o, r, 0.036, 0.3, 640, 0.012);
    knock(o, r, 0.137, 0.4, 470, 0.016);
    rattle(o, r, 0.145, 0.09, 0.16, 2700, 3);
    crackle(o, r, 0.15, 0.09, 60, 0.05, 2400, 5200, 0.003, 0.008, 1);
  }],
  // Every name sounds at the moment the hand arrives, so an animation only has to call it on the contact frame.
  // magSlide is the way there: the magazine finds the well and runs up it for a tenth of a second before magIn.
  magSlide: [0.2, 3, (o, r) => {
    knock(o, r, 0.002, 0.62, 720, 0.01);
    clack(o, r, 0.003, 0.2, 2300, 0.06, 0.5);
    slide(o, r, 0.012, 0.1, 0.5, 2500, 1300, 0.9, 0.6, 210, 0.65);
  }],
  magIn: [0.3, 3, (o, r) => {
    slide(o, r, 0, 0.014, 0.3, 1900, 1300, 0.9, 0.5, 300, 0.8);
    knock(o, r, 0.010, 1, 290, 0.03);
    thump(o, 0.010, 0.5, 170, 92, 0.012, 0.0008, 0.026);
    clack(o, r, 0.012, 0.75, 1650, 0.34, 0.75);
    clack(o, r, 0.025, 0.4, 2700, 0.1, 0.6);
    rattle(o, r, 0.028, 0.08, 0.12, 2500, 3);
  }],
  magTap: [0.24, 3, (o, r) => {
    thump(o, 0, 0.9, 210, 105, 0.012, 0.001, 0.028);
    burst(o, r, 0, 0.55, 0.0005, 0.009, LP, 1700, 0.6);
    knock(o, r, 0.002, 0.42, 420, 0.016);
    rattle(o, r, 0.006, 0.06, 0.22, 2300, 3);
  }],
  boltBack: [0.36, 3, (o, r) => {
    clack(o, r, 0.002, 0.42, 1900, 0.14, 0.7);
    slide(o, r, 0.008, 0.115, 0.55, 1200, 2600, 1.1, 0.7, 320, 0.7);
    spring(o, r, 0.03, 0.18, 1150, 0.09);
    clack(o, r, 0.122, 0.95, 1420, 0.4, 0.9);
    knock(o, r, 0.122, 0.4, 260, 0.02);
    rattle(o, r, 0.135, 0.05, 0.14, 2900, 2);
  }],
  boltForward: [0.34, 3, (o, r) => {
    slide(o, r, 0, 0.052, 0.5, 2700, 1500, 1, 0.5, 420, 0.85);
    clack(o, r, 0.052, 1, 1180, 0.6, 1);
    knock(o, r, 0.052, 0.8, 195, 0.032);
    clack(o, r, 0.0615, 0.42, 2300, 0.14, 0.7);
    spring(o, r, 0.054, 0.2, 980, 0.1);
  }],
  slideBack: [0.28, 3, (o, r) => {
    slide(o, r, 0, 0.075, 0.5, 1900, 3600, 1, 0.65, 380, 0.65);
    spring(o, r, 0.02, 0.12, 1750, 0.06);
    clack(o, r, 0.078, 0.9, 2150, 0.24, 0.8);
    clack(o, r, 0.088, 0.35, 3100, 0.08, 0.7);
  }],
  slideForward: [0.28, 3, (o, r) => {
    slide(o, r, 0, 0.034, 0.42, 3300, 2100, 1, 0.5, 420, 0.85);
    clack(o, r, 0.034, 1, 1780, 0.34, 0.9);
    knock(o, r, 0.034, 0.42, 330, 0.017);
    spring(o, r, 0.036, 0.15, 1500, 0.07);
  }],
  pumpBack: [0.34, 3, (o, r) => {
    knock(o, r, 0.002, 0.42, 330, 0.014);
    slide(o, r, 0.006, 0.12, 0.75, 820, 1900, 0.75, 0.6, 260, 0.62);
    slide(o, r, 0.012, 0.11, 0.32, 2600, 4200, 0.9, 0.7, 420, 0.6);
    clack(o, r, 0.13, 1, 1120, 0.52, 0.8);
    knock(o, r, 0.13, 0.7, 205, 0.026);
    rattle(o, r, 0.142, 0.05, 0.16, 2500, 2);
  }],
  pumpForward: [0.34, 3, (o, r) => {
    slide(o, r, 0, 0.12, 0.75, 1900, 850, 0.75, 0.6, 260, 0.7);
    slide(o, r, 0.004, 0.11, 0.3, 4100, 2500, 0.9, 0.7, 420, 0.68);
    clack(o, r, 0.122, 1, 960, 0.6, 0.85);
    knock(o, r, 0.122, 0.85, 175, 0.032);
    clack(o, r, 0.133, 0.38, 2250, 0.12, 0.6);
  }],
  shellIn: [0.3, 4, (o, r) => {
    knock(o, r, 0.002, 0.42, 820, 0.008);
    slide(o, r, 0.004, 0.034, 0.5, 1100, 2100, 0.8, 0.55, 260, 0.7);
    spring(o, r, 0.012, 0.14, 860, 0.075);
    clack(o, r, 0.034, 0.62, 2050, 0.2, 0.75);
    knock(o, r, 0.034, 0.5, 390, 0.016);
  }],
  boltUp: [0.22, 3, (o, r) => {
    clack(o, r, 0.002, 0.55, 2050, 0.2, 0.8);
    slide(o, r, 0.006, 0.06, 0.32, 1500, 2300, 1.2, 0.5, 300, 0.5);
    clack(o, r, 0.064, 0.72, 1500, 0.3, 0.9);
  }],
  boltDown: [0.24, 3, (o, r) => {
    slide(o, r, 0, 0.05, 0.3, 2200, 1400, 1.2, 0.5, 300, 0.6);
    clack(o, r, 0.052, 0.95, 1240, 0.42, 0.85);
    knock(o, r, 0.052, 0.5, 250, 0.02);
  }],
  cylOpen: [0.42, 2, (o, r) => {
    clack(o, r, 0.002, 0.62, 2350, 0.18, 0.8);
    slide(o, r, 0.012, 0.075, 0.26, 1400, 2300, 1, 0.5, 200, 0.5);
    clack(o, r, 0.09, 0.75, 1380, 0.34, 1.1);
    for (let i = 0; i < 6; i++) clack(o, r, 0.118 + i * (0.022 + i * 0.0045), 0.24 * (1 - i * 0.11), 3300, 0.04, 0.5);
  }],
  cylClose: [0.3, 2, (o, r) => {
    slide(o, r, 0, 0.055, 0.28, 2300, 1300, 1, 0.5, 200, 0.7);
    clack(o, r, 0.056, 1, 1300, 0.45, 1);
    knock(o, r, 0.056, 0.5, 290, 0.02);
    clack(o, r, 0.07, 0.4, 3000, 0.08, 0.6);
  }],
  coverOpen: [0.46, 2, (o, r) => {
    clack(o, r, 0.002, 0.7, 2100, 0.18, 0.8);
    slide(o, r, 0.02, 0.13, 0.3, 900, 1700, 1.4, 0.7, 120, 0.5);
    clack(o, r, 0.158, 0.85, 860, 0.5, 1.5);
    modal(o, 0.158, 0.2, 1340, 0.09); modal(o, 0.158, 0.13, 2120, 0.06);
    rattle(o, r, 0.17, 0.1, 0.16, 2200, 3);
  }],
  coverClose: [0.44, 2, (o, r) => {
    slide(o, r, 0, 0.08, 0.24, 1600, 900, 1.4, 0.6, 120, 0.7);
    clack(o, r, 0.082, 1, 760, 0.7, 1.4);
    knock(o, r, 0.082, 0.8, 165, 0.034);
    modal(o, 0.082, 0.2, 1180, 0.08); modal(o, 0.082, 0.12, 1910, 0.05);
    clack(o, r, 0.118, 0.5, 2300, 0.14, 0.7);
  }],
  belt: [0.62, 3, (o, r) => {
    for (let i = 0; i < 15; i++) clack(o, r, 0.01 + i * 0.033 + r.r(0, 0.022), r.r(0.18, 0.62), r.r(2600, 4300), 0.05, 1);
    slide(o, r, 0, 0.55, 0.26, 2100, 2900, 0.7, 0.85, 70, 0.4);
    crackle(o, r, 0, 0.55, 130, 0.16, 3000, 7800, 0.002, 0.008, 1);
    knock(o, r, 0.5, 0.45, 420, 0.016);
  }],
  breakOpen: [0.42, 2, (o, r) => {
    clack(o, r, 0.002, 0.7, 1900, 0.22, 0.8);
    slide(o, r, 0.018, 0.11, 0.3, 700, 1200, 1.2, 0.6, 110, 0.5);
    knock(o, r, 0.13, 0.95, 210, 0.034);
    clack(o, r, 0.13, 0.75, 980, 0.5, 1);
    spring(o, r, 0.14, 0.16, 1300, 0.08);
  }],
  breakClose: [0.36, 2, (o, r) => {
    slide(o, r, 0, 0.03, 0.3, 1100, 700, 1.2, 0.5, 160, 0.8);
    clack(o, r, 0.026, 1, 880, 0.7, 1);
    knock(o, r, 0.026, 1, 150, 0.04);
    clack(o, r, 0.040, 0.42, 2200, 0.12, 0.7);
  }],
  safety: [0.12, 3, (o, r) => {
    clack(o, r, 0.002, 0.6, 3100, 0.06, 0.6);
    clack(o, r, 0.02, 0.85, 2500, 0.1, 0.6);
  }],
  light: [0.16, 3, (o, r) => {
    // Rubber tail cap pushed in, contact made, cap let go.
    knock(o, r, 0.002, 0.45, 760, 0.007);
    clack(o, r, 0.016, 0.85, 3300, 0.06, 0.45);
    knock(o, r, 0.017, 0.4, 1350, 0.006);
    clack(o, r, 0.068, 0.3, 4100, 0.03, 0.35);
  }],
  cloth: [0.42, 4, (o, r) => { cloth(o, r, 0, r.r(0.28, 0.4), 0.8, r.r(1050, 1450)); }],
  raise: [0.42, 3, (o, r) => {
    cloth(o, r, 0, 0.3, 0.75, 1200);
    rattle(o, r, 0.05, 0.16, 0.2, 2100, 4);
    knock(o, r, 0.19, 0.5, 260, 0.02);
    clack(o, r, 0.194, 0.24, 1700, 0.16, 0.6);
  }],
  draw: [0.46, 3, (o, r) => {
    slide(o, r, 0, 0.17, 0.62, 900, 1900, 0.6, 0.8, 90, 0.55);
    cloth(o, r, 0.05, 0.32, 0.5, 1150);
    clack(o, r, 0.15, 0.36, 2300, 0.14, 0.7);
    rattle(o, r, 0.17, 0.12, 0.16, 2400, 3);
    knock(o, r, 0.28, 0.42, 300, 0.018);
  }],
  knife: [0.34, 3, (o, r) => {
    slide(o, r, 0, 0.21, 0.85, 700, 2100, 1.1, 0.12, 60, 0.62);
    slide(o, r, 0.02, 0.16, 0.24, 2600, 5200, 1.4, 0.2, 60, 0.6);
    cloth(o, r, 0, 0.24, 0.3, 1200);
  }],
  pin: [0.5, 2, (o, r) => {
    slide(o, r, 0, 0.055, 0.32, 3200, 5200, 1.6, 0.6, 300, 0.7);
    clack(o, r, 0.056, 0.6, 3900, 0.06, 1.6);
    modal(o, 0.056, 0.3, 5230, 0.07); modal(o, 0.056, 0.2, 7410, 0.045);
    clack(o, r, 0.125, 0.75, 2900, 0.12, 1.8);
    modal(o, 0.125, 0.26, 3680, 0.1); modal(o, 0.125, 0.16, 6150, 0.06);
  }],
  throw: [0.42, 3, (o, r) => {
    slide(o, r, 0.02, 0.26, 0.85, 380, 1250, 0.9, 0.12, 40, 0.6);
    cloth(o, r, 0, 0.34, 0.55, 1150);
  }],
};
const FOLEY_ALIAS = {
  reload: 'magIn', mag: 'magIn', bolt: 'boltBack', charge: 'boltBack', slide: 'slideBack', pump: 'pumpBack',
  mode: 'safety', switch: 'safety', click: 'safety', laser: 'light', torch: 'light', equip: 'raise', holster: 'draw',
  aim: 'cloth', ads: 'cloth', lean: 'cloth', crouch: 'cloth', jump: 'cloth', melee: 'knife', swing: 'knife', gear: 'raise',
};

// ----------------------------------------------------------------------------------------------- materials
const MATS = ['concrete', 'brick', 'plaster', 'wood', 'metal', 'glass', 'dirt', 'carpet', 'tile'];
const MAT_ALIAS = {
  stone: 'concrete', asphalt: 'concrete', grass: 'dirt', gravel: 'dirt', sand: 'dirt', snow: 'dirt', paper: 'carpet',
  cloth: 'carpet', fabric: 'carpet', rubber: 'carpet', ceramic: 'tile', marble: 'tile', steel: 'metal', body: 'carpet',
};
const SHELL_SURF = {
  concrete: 'hard', brick: 'hard', plaster: 'hard', tile: 'hard', glass: 'hard', wood: 'wood', metal: 'metal', dirt: 'soft', carpet: 'soft',
};

// thud: [Hz, tau, amp]  sole: [Hz, q, tau, amp]  toe: level of the forefoot  scuff: [f0, f1, amp]
// grit: [grains/s, amp, fLo, fHi, tau]  modes: [f, tau, amp, ...] resonances of the floor itself
const STEP = {
  concrete: { thud: [104, 0.022, 0.95], sole: [1180, 0.55, 0.0085, 0.8], toe: 0.6, scuff: [2100, 3200, 0.15], grit: [80, 0.07, 2200, 6500, 0.0012], modes: [] },
  brick: { thud: [112, 0.02, 0.9], sole: [1300, 0.55, 0.0085, 0.8], toe: 0.58, scuff: [1900, 3300, 0.17], grit: [120, 0.08, 1900, 6000, 0.0013], modes: [] },
  plaster: { thud: [118, 0.019, 0.8], sole: [1000, 0.5, 0.009, 0.7], toe: 0.58, scuff: [2300, 4200, 0.23], grit: [230, 0.11, 1700, 6500, 0.0012], modes: [] },
  tile: { thud: [136, 0.014, 0.7], sole: [1950, 0.7, 0.0052, 0.95], toe: 0.66, scuff: [2700, 4100, 0.09], grit: [30, 0.05, 3200, 7000, 0.001], modes: [2350, 0.0065, 0.16, 3650, 0.0045, 0.09] },
  wood: { thud: [84, 0.04, 1.15], sole: [900, 0.55, 0.009, 0.95], toe: 0.66, scuff: [1500, 2400, 0.11], grit: [16, 0.05, 1500, 3600, 0.002], modes: [142, 0.045, 0.26, 231, 0.034, 0.21, 403, 0.022, 0.16, 698, 0.013, 0.12, 1180, 0.007, 0.07] },
  metal: { thud: [124, 0.024, 0.7], sole: [1500, 0.7, 0.0062, 0.62], toe: 0.72, scuff: [2300, 3300, 0.1], grit: [14, 0.05, 3000, 6500, 0.004], modes: [312, 0.12, 0.17, 517, 0.1, 0.19, 803, 0.085, 0.15, 1297, 0.062, 0.12, 2140, 0.04, 0.07] },
  glass: { thud: [150, 0.013, 0.55], sole: [2100, 0.7, 0.005, 0.75], toe: 0.62, scuff: [3200, 5200, 0.1], grit: [170, 0.13, 3600, 9500, 0.005], modes: [2900, 0.008, 0.12] },
  dirt: { thud: [76, 0.03, 0.95], sole: [620, 0.45, 0.016, 0.8], toe: 0.72, scuff: [900, 1700, 0.26], grit: [300, 0.12, 700, 3600, 0.0018], modes: [] },
  carpet: { thud: [74, 0.027, 0.95], sole: [430, 0.5, 0.013, 0.7], toe: 0.62, scuff: [700, 1300, 0.13], grit: [0, 0, 1000, 2000, 0.001], modes: [] },
};
/** How far each floor carries a step, relative to concrete. */
const FLOOR_REACH = { concrete: 1, brick: 1, plaster: 1, tile: 1.06, wood: 1.08, metal: 1.16, glass: 1.16, dirt: 0.88, carpet: 0.72 };

const SNEAK = 0, CROUCH = 1, WALK = 2, RUN = 3;

/** One contact patch: rubber hitting the floor, the weight that follows it, and whatever the floor answers. */
function contact(out, r, t, m, g, weight, hard, f) {
  thump(out, t, g * m.thud[2] * weight * 0.62, f * 1.8, f * 0.82, 0.007, 0.0008 + (1 - hard) * 0.004, m.thud[1] * (0.8 + 0.5 * weight));
  burst(out, r, t, g * m.sole[3] * hard * 1.5, 0.0003 + (1 - hard) * 0.0035, m.sole[2] * (1.7 - 0.7 * hard), BP, m.sole[0] * r.r(0.9, 1.1) * (0.72 + 0.28 * hard), m.sole[1]);
  if (hard > 0.5) {
    burst(out, r, t + 0.0004, g * m.sole[3] * 0.5 * hard, 0.0002, 0.0035, HP, m.sole[0] * 1.9, 0.6);
    // The click of the heel, 2 to 4 kHz whatever the floor: this is what tells the ears where somebody is.
    burst(out, r, t, g * (0.3 + 0.35 * m.sole[3]) * hard, 0.0001, 0.0032, BP, r.r(2500, 3300), 0.9);
  }
  burst(out, r, t, g * m.thud[2] * 0.32, 0.0006, m.thud[1] * 0.75, BP, f * 2.7, 0.5);
  for (let i = 0; i < m.modes.length; i += 3) modal(out, t, g * m.modes[i + 2] * (0.35 + 0.65 * hard), m.modes[i] * r.r(0.97, 1.03), m.modes[i + 1]);
}

/**
 * One foot on the ground. Walking: heel, roll with grit under the sole, ball of the foot. Running: one heavy
 * strike with the whole weight behind it and a scrape as it pushes off. Sneaking: the outer edge first, the
 * weight let down slowly, nothing hard.
 */
function footfall(out, r, t, mat, gait, g) {
  const m = STEP[mat], f = m.thud[0] * r.r(0.93, 1.07) * (gait === RUN ? 0.9 : 1);
  let gap;
  if (gait === SNEAK) {
    gap = r.r(0.11, 0.15);
    contact(out, r, t, m, g * 0.6, 0.18, 0.3, f);
    slide(out, r, t, gap + 0.07, g * m.scuff[2] * 2.1, m.scuff[0] * 0.7, m.scuff[1] * 0.72, 0.6, 0.75, 70, 0.4);
    contact(out, r, t + gap, m, g * 0.42, 0.3, 0.22, f * 0.95);
  } else if (gait === RUN) {
    gap = r.r(0.018, 0.03);
    contact(out, r, t, m, g, 0.62, 1, f);
    contact(out, r, t + gap, m, g * m.toe * 1.1, 0.5, 0.85, f * 1.05);
    burst(out, r, t + 0.002, g * m.thud[2] * 0.22, 0.002, 0.03, BP, f * 1.35, 0.7);
    slide(out, r, t + 0.012, 0.06, g * m.scuff[2] * 1.1, m.scuff[0], m.scuff[1], 0.6, 0.7, 130, 0.4);
    slide(out, r, t + r.r(0.1, 0.13), 0.055, g * m.scuff[2] * 1.7, m.scuff[0] * 0.8, m.scuff[1] * 1.1, 0.7, 0.6, 210, 0.7);
  } else {
    gap = r.r(0.078, 0.105);
    contact(out, r, t, m, g, 0.36, 0.95, f);
    slide(out, r, t + gap * 0.3, gap * 1.1, g * m.scuff[2], m.scuff[0], m.scuff[1], 0.6, 0.75, 130, 0.6);
    contact(out, r, t + gap, m, g * m.toe * r.r(0.85, 1.1), 0.26, 0.7, f * 1.1);
    slide(out, r, t + gap + 0.07, 0.05, g * m.scuff[2] * 0.45, m.scuff[0] * 0.9, m.scuff[1], 0.7, 0.8, 160, 0.6);
  }
  if (m.grit[0] > 0) crackle(out, r, t, gap + 0.1, m.grit[0] * (gait === SNEAK ? 0.7 : 1), g * m.grit[1] * (gait === SNEAK ? 0.7 : 1), m.grit[2], m.grit[3], m.grit[4] * 0.6, m.grit[4] * 1.6, 1);
}

function stepSound(mat, gait, r) {
  const out = buf(mat === 'metal' ? 0.46 : 0.34);
  footfall(out, r, 0.001, mat, gait === 'run' ? RUN : gait === 'soft' ? SNEAK : WALK, 1);
  // A foot is heavier than its first millisecond: rounding the peak off leaves more of the body at the same level.
  saturate(out, gait === 'soft' ? 1.2 : 1.8);
  return finish(out, 1, 0.06, 38);
}

/** Things that a step takes along: water, broken glass, the hollow edge of a stair, webbing and magazines. */
const EXTRA = {
  wet: [0.34, 5, (o, r) => {
    burst(o, r, 0.001, 0.9, 0.0016, 0.011, BP, r.r(1300, 1700), 0.6);
    burst(o, r, 0.002, 0.5, 0.002, 0.016, LP, 700, 0.6);
    slide(o, r, 0.006, 0.09, 0.55, 700, 2300, 0.9, 0.85, 260, 0.35);
    for (let i = 0; i < 3; i++) thump(o, r.r(0.03, 0.12), r.r(0.08, 0.2), r.r(700, 1100), r.r(1500, 2200), 0.02, 0.001, 0.007);
    crackle(o, r, 0.02, 0.2, 90, 0.16, 2400, 6800, 0.0006, 0.002, 1.3);
    slide(o, r, r.r(0.13, 0.16), 0.08, 0.3, 1900, 800, 1, 0.8, 300, 0.6); // the sole pulling loose
  }],
  shards: [0.4, 6, (o, r) => {
    crackle(o, r, 0, 0.05, 1500, 0.5, 3200, 9800, 0.002, 0.011, 1);
    burst(o, r, 0, 0.6, 0.0006, 0.012, HP, 3400, 0.7);
    crackle(o, r, 0.03, 0.14, 520, 0.36, 2400, 8600, 0.002, 0.014, 1.2);
    slide(o, r, 0.02, 0.13, 0.35, 3800, 5600, 0.8, 0.95, 190, 0.4);
    crackle(o, r, 0.12, 0.22, 70, 0.2, 3800, 9000, 0.006, 0.026, 1.4);
  }],
  stair: [0.26, 5, (o, r) => {
    knock(o, r, 0.001, 0.9, r.r(195, 250), 0.024);
    burst(o, r, 0.001, 0.4, 0.0005, 0.008, BP, 1700, 0.6);
    slide(o, r, 0.02, 0.07, 0.3, 1700, 2900, 0.7, 0.7, 180, 0.4);
    thump(o, 0.05, 0.35, 140, 88, 0.01, 0.001, 0.028);
  }],
  gear: [0.36, 6, (o, r) => {
    cloth(o, r, 0, r.r(0.2, 0.3), 0.55, r.r(1300, 1700));
    slide(o, r, 0.01, 0.1, 0.3, 700, 1300, 0.7, 0.9, 90, 0.4);
    knock(o, r, r.r(0.015, 0.04), 0.42, r.r(520, 760), 0.012);
    rattle(o, r, r.r(0.01, 0.05), 0.12, 0.2, r.r(2300, 3100), 3);
  }],
  // A step on the storey above: what is left after a concrete slab is weight, and the ceiling answers.
  slab: [0.5, 5, (o, r) => {
    const gap = r.r(0.05, 0.09), f = r.r(54, 66);
    thump(o, 0.002, 1, f * 2.1, f, 0.012, 0.003, 0.055);
    burst(o, r, 0.002, 0.8, 0.002, 0.026, BP, 190, 0.8);
    burst(o, r, 0.003, 0.6, 0.002, 0.018, BP, 460, 0.8);
    thump(o, 0.002 + gap, 0.55, f * 2, f, 0.012, 0.003, 0.045);
    burst(o, r, 0.002 + gap, 0.42, 0.002, 0.02, BP, 230, 0.8);
    modal(o, 0.003, 0.24, 131 * r.r(0.95, 1.05), 0.07); modal(o, 0.003, 0.13, 208 * r.r(0.95, 1.05), 0.045);
    crackle(o, r, 0.015, 0.16, 34, 0.03, 1400, 3400, 0.0012, 0.004, 1.2); // lamp, loose plaster
    filt(o, LP, 1500, 0.6);
    saturate(o, 1.6);
  }],
};

/** Paint arriving at speed: a flat wet smack, a short splutter, then what drips off. */
function paintSound(big, r) {
  const out = buf(0.34), f = big ? 0.8 : 1;
  burst(out, r, 0, 1, 0.0002, 0.0055, LP, 4200 * f, 0.6, 620 * f, 0.006);
  thump(out, 0, 0.75, 270 * f, 110 * f, 0.009, 0.0004, 0.017);
  burst(out, r, 0.0006, 0.75, 0.0006, 0.012, BP, r.r(850, 1100) * f, 0.7);
  slide(out, r, 0.002, 0.06, 0.62, 2100 * f, 620 * f, 0.7, 0.95, 330, 0.22);
  slide(out, r, 0.03, 0.12, 0.16, 1300, 500, 0.9, 0.95, 120, 0.3);
  for (let i = 0; i < 5; i++) thump(out, r.r(0.05, 0.26), r.r(0.03, 0.1), r.r(600, 1100), r.r(1200, 2100), 0.015, 0.001, 0.006);
  crackle(out, r, 0.012, 0.2, 130, 0.14, 1500, 4800, 0.0006, 0.0022, 1.7);
  saturate(out, 1.4);
  return finish(out, 1, 0.05, 45);
}

function landSound(mat, r) {
  const out = buf(0.6);
  const gap = r.r(0.012, 0.032);
  footfall(out, r, 0.001, mat, RUN, 1);
  footfall(out, r, 0.001 + gap, mat, RUN, 0.85);
  thump(out, 0.002, 1.35, 104, 46, 0.018, 0.002, 0.064);
  burst(out, r, 0.002, 0.6, 0.001, 0.028, LP, 620, 0.6);
  cloth(out, r, 0.012, 0.3, 0.3, 1050);
  knock(out, r, 0.05, 0.22, 420, 0.016);
  rattle(out, r, 0.03, 0.14, 0.16, 2300, 5);
  return finish(out, 1, 0.08, 32);
}

const METAL_MODES = [1, 1.47, 2.09, 2.56, 3.39, 4.08, 5.21];
function impactSound(mat, r) {
  const out = buf(mat === 'glass' ? 0.75 : mat === 'metal' ? 0.6 : 0.5);
  pulse(out, 0.0002, 0.5, 0.0004);
  if (mat === 'concrete' || mat === 'brick' || mat === 'plaster') {
    const soft = mat === 'plaster' ? 1 : 0, br = mat === 'brick' ? 1 : 0;
    burst(out, r, 0, 1, 0, 0.0065 + 0.004 * soft, LP, 7200 - 3400 * soft - 1200 * br, 0.6, 900, 0.006);
    burst(out, r, 0.0005, 0.6, 0.0002, 0.013, BP, 2100 - 700 * soft - 300 * br, 0.7);
    thump(out, 0, 0.3, 360 - 90 * br, 170, 0.006, 0.0003, 0.01);
    burst(out, r, 0.004, 0.16 + 0.1 * soft, 0.006, 0.06, BP, 3600 - 900 * soft, 0.5);
    crackle(out, r, 0.012, 0.38, 95 + 80 * br + 60 * soft, 0.17, 1100 - 300 * br, 5600, 0.0009, 0.003, 1.9);
  } else if (mat === 'wood') {
    burst(out, r, 0, 0.85, 0, 0.0052, LP, 5200, 0.6, 800, 0.004);
    thump(out, 0, 0.42, 410, 205, 0.007, 0.0003, 0.015);
    const f = r.r(290, 380);
    modal(out, 0.0004, 0.4, f, 0.03); modal(out, 0.0004, 0.28, f * 1.71, 0.02);
    modal(out, 0.0004, 0.2, f * 2.83, 0.013); modal(out, 0.0004, 0.13, f * 4.4, 0.009);
    crackle(out, r, 0.003, 0.09, 260, 0.26, 1700, 6200, 0.0006, 0.0018, 1.5);
    crackle(out, r, 0.07, 0.24, 26, 0.09, 700, 2400, 0.002, 0.005, 1.4);
  } else if (mat === 'metal') {
    burst(out, r, 0, 0.95, 0, 0.0038, HP, 1900, 0.7);
    burst(out, r, 0, 0.55, 0, 0.011, BP, 1500, 0.6);
    thump(out, 0, 0.6, 420, 190, 0.006, 0.0002, 0.018);
    const f = r.r(520, 880);
    for (let j = 0; j < 7; j++) modal(out, 0.0002, (0.4 * r.r(0.5, 1.2)) / (1 + j * 0.35), f * METAL_MODES[j] * r.r(0.97, 1.03), 0.16 / (1 + j * 0.5));
    crackle(out, r, 0.02, 0.18, 40, 0.07, 3500, 8200, 0.002, 0.007, 1.6);
  } else if (mat === 'glass') {
    burst(out, r, 0, 1, 0, 0.0042, HP, 2800, 0.7);
    burst(out, r, 0.001, 0.55, 0.0004, 0.028, BP, 4600, 0.5);
    thump(out, 0, 0.4, 520, 260, 0.005, 0.0002, 0.01);
    crackle(out, r, 0.002, 0.12, 520, 0.24, 2600, 9000, 0.002, 0.014, 1.5);
    crackle(out, r, 0.09, 0.55, 80, 0.17, 2900, 9800, 0.008, 0.04, 1.5);
  } else if (mat === 'dirt') {
    burst(out, r, 0, 1, 0.0002, 0.013, LP, 1500, 0.6, 420, 0.01);
    thump(out, 0, 0.55, 210, 92, 0.01, 0.0005, 0.019);
    burst(out, r, 0.004, 0.32, 0.004, 0.05, BP, 1700, 0.5);
    crackle(out, r, 0.03, 0.36, 120, 0.12, 500, 2900, 0.0012, 0.0032, 1.5);
  } else if (mat === 'carpet') {
    burst(out, r, 0, 0.9, 0.0004, 0.011, LP, 950, 0.6, 300, 0.01);
    thump(out, 0, 0.62, 190, 95, 0.01, 0.0006, 0.017);
    burst(out, r, 0.003, 0.18, 0.002, 0.032, BP, 1500, 0.5);
  } else { // tile
    burst(out, r, 0, 1, 0, 0.004, HP, 2100, 0.7);
    burst(out, r, 0.0003, 0.6, 0.0002, 0.0105, BP, 2900, 0.7);
    thump(out, 0, 0.6, 430, 200, 0.006, 0.0002, 0.012);
    const f = r.r(1700, 2100);
    modal(out, 0.0002, 0.32, f, 0.014); modal(out, 0.0002, 0.24, f * 1.62, 0.011); modal(out, 0.0002, 0.15, f * 2.71, 0.007);
    crackle(out, r, 0.01, 0.34, 120, 0.2, 2100, 7600, 0.002, 0.0085, 1.7);
  }
  saturate(out, 1.3);
  return finish(out, 1, 0.08, 40);
}

/** A spent case: strikes, tumbles, and rings differently every time it lands on its mouth or its side. */
const SHELL = {
  pistol: { f: 4350, tau: 0.03, body: 0.16, dull: 0 },
  rifle: { f: 3150, tau: 0.045, body: 0.24, dull: 0 },
  shotgun: { f: 1650, tau: 0.014, body: 0.6, dull: 0.7 },
};
function shellSound(surf, kind, r) {
  const k = SHELL[kind], out = buf(0.62);
  const soft = surf === 'soft', wood = surf === 'wood', metal = surf === 'metal';
  let t = 0.001, gap = soft ? 0.09 : r.r(0.11, 0.15), g = 1;
  const n = soft ? 2 : 4 + Math.floor(r.u() * 3);
  for (let b = 0; b < n; b++) {
    const side = r.r(0.86, 1.18), ring = r.r(0.55, 1.25);
    if (soft) {
      thump(out, t, g * 0.5, 320, 190, 0.006, 0.0006, 0.01);
      burst(out, r, t, g * 0.5, 0.0004, 0.006, BP, 1100, 0.6);
      modal(out, t, g * 0.1, k.f * side, k.tau * 0.25);
    } else {
      const m = 1 - k.dull;
      modal(out, t, g * 0.42 * m, k.f * side, k.tau * ring);
      modal(out, t, g * 0.34 * m, k.f * 1.62 * side, k.tau * 0.75 * ring);
      modal(out, t, g * 0.2 * m, k.f * 2.27 * side, k.tau * 0.5 * ring);
      burst(out, r, t, g * (0.4 + k.dull * 0.3), 0, 0.0017 + k.dull * 0.003, BP, wood ? 2300 : 3900 - k.dull * 2200, 0.7);
      thump(out, t, g * k.body * (wood ? 1.7 : 1), wood ? 420 : 760, wood ? 250 : 520, 0.004, 0.0003, wood ? 0.013 : 0.007);
      if (k.dull) modal(out, t, g * 0.4, k.f * 0.5 * side, 0.01);
      if (metal) { modal(out, t, g * 0.13, 830, 0.07); modal(out, t, g * 0.09, 1390, 0.05); }
    }
    t += gap; gap *= r.r(0.56, 0.74); g *= r.r(0.42, 0.62);
  }
  if (!soft) slide(out, r, t, 0.16, 0.05 * (1 - k.dull * 0.5), k.f * 0.7, k.f * 0.9, 2.5, 0.8, 55, 0.3);
  return finish(out, 1, 0.08, 120);
}

// ----------------------------------------------------------------------------------------------- bullets
function ricochetSound(r) {
  const dur = r.r(0.5, 0.75), out = buf(dur);
  burst(out, r, 0, 0.75, 0, 0.0035, HP, 2200, 0.7);
  thump(out, 0, 0.5, 420, 180, 0.006, 0.0002, 0.014);
  // A tumbling fragment: pitch falls as it leaves, amplitude flutters with the tumble.
  const f0 = r.r(2300, 4300), drop = r.r(0.32, 0.5), fT = r.r(0.14, 0.3), tum0 = r.r(85, 150), tau = dur * 0.27;
  let ph = 0, tp = r.u();
  let ic1 = 0, ic2 = 0;
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const u = i / SR;
    const f = f0 * (drop + (1 - drop) * Math.exp(-u / fT));
    tp += (tum0 * (0.45 + 0.55 * Math.exp(-u / 0.25))) / SR;
    const flut = Math.sin(TAU * tp);
    ph += (f * (1 + 0.018 * flut)) / SR;
    const g = Math.tan(Math.PI * Math.min(f * 1.06, SR * 0.4) / SR), k = 0.09;
    const a1 = 1 / (1 + g * (g + k)), v3 = r.n() - ic2;
    const v1 = a1 * ic1 + g * a1 * v3, v2 = ic2 + g * v1;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    const e = Math.min(1, u / 0.012) * Math.exp(-u / tau) * (0.62 + 0.38 * flut);
    out[i] += e * (0.42 * Math.sin(TAU * ph) + 0.1 * Math.sin(TAU * ph * 2.01) + v1 * k * 2.6);
  }
  return finish(out, 1, 0.1, 150);
}

/** Variants 0-2: supersonic snap right by the ear. 3-5: slower round, an airy zip. */
function whizzSound(v, r) {
  const out = buf(0.34);
  if (v < 3) {
    nwave(out, 0.0003, 1.1, 0.00028);
    burst(out, r, 0.0003, 0.9, 0, 0.0016, HP, 4200, 0.7);
    burst(out, r, 0.0006, 0.5, 0, 0.006, BP, 2500, 0.6);
    slide(out, r, 0.002, r.r(0.11, 0.17), 0.34, 6200, 1500, 1.8, 0.2, 90, 0.16);
    saturate(out, 1.3);
  } else {
    slide(out, r, 0, 0.15, 0.9, r.r(3600, 4600), r.r(900, 1300), 3.2, 0.12, 80, 0.36);
    slide(out, r, 0.01, 0.12, 0.35, 6800, 2600, 1.2, 0.2, 80, 0.32);
    modal(out, 0.02, 0.1, r.r(1500, 1900), 0.03);
  }
  return finish(out, 1, 0.05, 200);
}

function bodyHitSound(head, r) {
  const out = buf(0.3);
  if (head) {
    // Hollow wooden "tok": the ball head of a pencil figure.
    const f = r.r(760, 900);
    thump(out, 0, 0.7, 330, 150, 0.008, 0.0003, 0.024);
    modal(out, 0.0002, 0.75, f, 0.024); modal(out, 0.0002, 0.4, f * 1.52, 0.017); modal(out, 0.0002, 0.22, f * 2.74, 0.01);
    burst(out, r, 0, 0.75, 0, 0.0028, BP, 2600, 0.7);
    crackle(out, r, 0.003, 0.05, 260, 0.2, 2400, 6500, 0.0008, 0.002, 1.3);
  } else {
    thump(out, 0, 1, 215, 84, 0.012, 0.0005, 0.032);
    burst(out, r, 0, 0.85, 0.0003, 0.0085, LP, 2100, 0.6, 500, 0.008);
    burst(out, r, 0.002, 0.4, 0.001, 0.022, BP, 880, 0.6);
    cloth(out, r, 0.006, 0.15, 0.3, 1250);
    crackle(out, r, 0.004, 0.05, 120, 0.13, 1500, 4200, 0.0008, 0.002, 1.3);
  }
  saturate(out, 1.35);
  return finish(out, 1, 0.05, 36);
}

function bodyFallSound(r) {
  const out = buf(0.95);
  const t2 = r.r(0.13, 0.2), t3 = t2 + r.r(0.11, 0.19);
  cloth(out, r, 0, 0.5, 0.35, 950);
  thump(out, 0.01, 0.75, 135, 62, 0.016, 0.002, 0.045);
  burst(out, r, 0.01, 0.4, 0.001, 0.02, LP, 900, 0.6);
  thump(out, t2, 1, 118, 50, 0.018, 0.002, 0.062);
  burst(out, r, t2, 0.6, 0.001, 0.028, LP, 1100, 0.6);
  knock(out, r, t2 + 0.012, 0.34, 520, 0.014);
  thump(out, t3, 0.5, 150, 72, 0.014, 0.001, 0.036);
  for (let i = 0; i < 6; i++) knock(out, r, t3 + i * r.r(0.02, 0.05), 0.26 * Math.exp(-i * 0.35), r.r(480, 980), 0.012);
  rattle(out, r, t3 + 0.03, 0.2, 0.12, 2100, 4);
  return finish(out, 1, 0.12, 30);
}

// ----------------------------------------------------------------------------------------------- blasts
function explosionSound(r) {
  const out = buf(2.7);
  pulse(out, 0, 1.6, 0.0034);
  pulse(out, r.r(0.011, 0.016), 0.7, 0.005);
  burst(out, r, 0, 1, 0, 0.011, HP, 2200, 0.7);
  burst(out, r, 0, 1.5, 0.0004, 0.15, LP, 10500, 0.55, 260, 0.075);
  burst(out, r, 0.004, 1.15, 0.003, 0.27, BP, 330, 0.5, 130, 0.22);
  thump(out, 0.0006, 1.25, 125, 36, 0.06, 0.002, 0.13);
  burst(out, r, 0.002, 1.0, 0.004, 0.24, BP, 78, 0.6, 46, 0.25);
  burst(out, r, 0.002, 0.7, 0.002, 0.13, BP, 950, 0.45, 420, 0.1);
  burst(out, r, 0.05, 0.5, 0.06, 0.4, LP, 1900, 0.6, 240, 0.32);
  saturate(out, 2.7);
  // Debris goes on top of the saturated blast so it stays crisp.
  crackle(out, r, 0.12, 1.7, 90, 0.085, 420, 4200, 0.0012, 0.005, 1.5);
  for (let i = 0; i < 9; i++) {
    const t = 0.3 + 1.6 * Math.pow(r.u(), 1.4), g = r.r(0.05, 0.17) * (1.25 - t * 0.45);
    thump(out, t, g, r.r(150, 320), r.r(80, 130), 0.01, 0.001, r.r(0.015, 0.035));
    burst(out, r, t, g * 0.8, 0.0004, 0.009, BP, r.r(700, 2300), 0.6);
  }
  burst(out, r, 0.35, 0.05, 0.25, 0.42, BP, 2400, 0.5, 1200, 0.5);
  filt(out, LP, 13500, 0.6);
  return finish(out, 1, 0.5, 22);
}

function flashbangSound(r) {
  const out = buf(1.1);
  pulse(out, 0, 1.7, 0.0012);
  nwave(out, 0.0008, 0.9, 0.0004);
  burst(out, r, 0, 1.3, 0, 0.0085, HP, 1900, 0.7);
  burst(out, r, 0.0004, 1.2, 0.0002, 0.052, LP, 11500, 0.55, 480, 0.026);
  thump(out, 0.0004, 1.05, 215, 58, 0.026, 0.0008, 0.1);
  burst(out, r, 0.008, 0.3, 0.008, 0.2, BP, 760, 0.5, 300, 0.12);
  saturate(out, 2.7);
  modal(out, 0.002, 0.13, 1730, 0.16); modal(out, 0.002, 0.09, 2890, 0.11); modal(out, 0.002, 0.06, 4570, 0.08);
  for (let i = 0; i < 4; i++) clack(out, r, 0.22 + i * r.r(0.07, 0.12), 0.08 * Math.exp(-i * 0.5), 2300, 0.15, 1.5);
  filt(out, LP, 15000, 0.6);
  return finish(out, 1, 0.25, 26);
}

function smokeSound(r) {
  const out = buf(3.6);
  pulse(out, 0, 0.6, 0.0014);
  thump(out, 0, 0.75, 240, 95, 0.014, 0.0006, 0.04);
  burst(out, r, 0, 0.6, 0.0004, 0.014, LP, 3200, 0.6);
  burst(out, r, 0.012, 0.36, 0.09, 1.05, BP, 3500, 0.5, 2300, 1.6);
  burst(out, r, 0.012, 0.22, 0.05, 0.75, LP, 900, 0.6);
  crackle(out, r, 0.05, 2.2, 45, 0.05, 1800, 5200, 0.001, 0.003, 1.5);
  return finish(out, 1, 0.9, 40);
}

// ----------------------------------------------------------------------------------------------- body
function heartSound(r) {
  const out = buf(0.46);
  thump(out, 0.002, 1, 78, 41, 0.028, 0.006, 0.05);
  burst(out, r, 0.002, 0.24, 0.004, 0.02, LP, 210, 0.7);
  thump(out, 0.205, 0.68, 92, 52, 0.022, 0.005, 0.036);
  burst(out, r, 0.205, 0.16, 0.003, 0.015, LP, 260, 0.7);
  saturate(out, 1.6); // harmonics keep it audible on laptop speakers
  return finish(out, 1, 0.08, 24);
}

/** Air through a throat: noise shaped by two moving formants. */
function breathSound(inhale, r) {
  const dur = inhale ? r.r(0.72, 0.86) : r.r(0.84, 1.02), out = buf(dur + 0.04);
  if (inhale) {
    slide(out, r, 0, dur, 0.62, 720, 1250, 1.8, 0.22, 34, 0.58);
    slide(out, r, 0, dur, 0.4, 2100, 2900, 1.8, 0.25, 40, 0.62);
    slide(out, r, 0.05, dur * 0.9, 0.16, 4800, 6200, 0.8, 0.3, 40, 0.62);
  } else {
    slide(out, r, 0, dur, 0.85, 900, 480, 1.6, 0.2, 30, 0.27);
    slide(out, r, 0, dur, 0.3, 1900, 1350, 1.8, 0.22, 36, 0.24);
    slide(out, r, 0, dur * 0.8, 0.1, 4200, 3000, 0.8, 0.3, 36, 0.2);
  }
  return finish(out, 1, 0.06, 120);
}

// ----------------------------------------------------------------------------------------------- pencil & paper
function tap(out, r, t, amp, f = 1850) {
  modal(out, t, amp * 0.5, f * r.r(0.98, 1.02), 0.011);
  modal(out, t, amp * 0.36, f * 1.73, 0.007);
  modal(out, t, amp * 0.22, f * 2.61, 0.0045);
  burst(out, r, t, amp * 0.45, 0, 0.0014, HP, 3300, 0.7);
  thump(out, t, amp * 0.42, 340, 210, 0.006, 0.0003, 0.014);
}
function stroke(out, r, t, dur, amp, f = 3900) {
  slide(out, r, t, dur, amp, f * 0.82, f * 1.18, 0.8, 0.85, 340, 0.42);
  slide(out, r, t, dur, amp * 0.42, 1150, 1500, 0.9, 0.7, 190, 0.45);
}
function page(out, r, t, dur, amp) {
  slide(out, r, t, dur, amp * 0.8, 1700, 4200, 0.45, 0.88, 60, 0.6);
  crackle(out, r, t + dur * 0.1, dur * 0.9, 210, amp * 0.3, 1900, 7600, 0.0005, 0.0016, 0.8);
  burst(out, r, t + dur * 0.8, amp * 0.45, 0.002, 0.016, BP, 1250, 0.5);
}

// [seconds, recipe]
const UI = {
  click: [0.09, (o, r) => tap(o, r, 0.001, 0.9)],
  hover: [0.09, (o, r) => stroke(o, r, 0, 0.07, 0.35, 4300)],
  back: [0.24, (o, r) => { stroke(o, r, 0, 0.1, 0.7, 3000); tap(o, r, 0.1, 0.6, 1450); }],
  open: [0.4, (o, r) => { page(o, r, 0, 0.3, 0.9); }],
  close: [0.3, (o, r) => { page(o, r, 0, 0.19, 0.75); thump(o, 0.17, 0.4, 190, 110, 0.01, 0.001, 0.02); }],
  toggle: [0.14, (o, r) => { tap(o, r, 0.001, 0.6, 1600); tap(o, r, 0.052, 0.85, 2150); }],
  slider: [0.05, (o, r) => { burst(o, r, 0.001, 0.8, 0, 0.0018, BP, 4200, 0.9); modal(o, 0.001, 0.3, 2500, 0.005); }],
  start: [0.62, (o, r) => {
    stroke(o, r, 0, 0.11, 0.55, 3500); stroke(o, r, 0.12, 0.1, 0.6, 4200); stroke(o, r, 0.23, 0.13, 0.7, 3700);
    thump(o, 0.4, 1, 170, 72, 0.016, 0.0008, 0.05); burst(o, r, 0.4, 0.6, 0.0004, 0.012, LP, 2300, 0.6); tap(o, r, 0.402, 0.5, 1300);
  }],
  error: [0.3, (o, r) => { knock(o, r, 0.001, 0.8, 300, 0.024); knock(o, r, 0.115, 0.9, 225, 0.03); }],
  type: [0.08, (o, r) => { stroke(o, r, 0, 0.05, 0.5, 4600); tap(o, r, 0.03, 0.35, 2100); }],
  tick: [0.12, (o, r) => { tap(o, r, 0.001, 0.85, 1250); modal(o, 0.001, 0.35, 1250, 0.03); }],
  go: [0.4, (o, r) => { tap(o, r, 0.001, 0.9, 1900); modal(o, 0.001, 0.45, 1880, 0.06); stroke(o, r, 0.03, 0.22, 0.5, 4100); }],
  join: [0.3, (o, r) => { tap(o, r, 0.001, 0.7, 1400); tap(o, r, 0.085, 0.85, 1870); stroke(o, r, 0.1, 0.12, 0.25, 4500); }],
  leave: [0.3, (o, r) => { tap(o, r, 0.001, 0.8, 1870); tap(o, r, 0.095, 0.7, 1400); stroke(o, r, 0.1, 0.12, 0.25, 2900); }],
  chat: [0.16, (o, r) => { stroke(o, r, 0, 0.06, 0.45, 4600); stroke(o, r, 0.066, 0.07, 0.5, 4000); }],
  pickup: [0.26, (o, r) => { cloth(o, r, 0, 0.18, 0.5, 1300); tap(o, r, 0.1, 0.6, 1650); }],
  hit: [0.09, (o, r) => { tap(o, r, 0.0005, 0.8, 2650); burst(o, r, 0.0005, 0.35, 0, 0.004, BP, 5200, 0.8); }],
  kill: [0.36, (o, r) => {
    tap(o, r, 0.0005, 0.7, 2300); stroke(o, r, 0.012, 0.075, 0.75, 3400); stroke(o, r, 0.1, 0.09, 0.85, 4300);
    thump(o, 0.004, 0.75, 165, 74, 0.016, 0.001, 0.05);
  }],
};
const UI_ALIAS = {
  select: 'click', press: 'click', confirm: 'click', ok: 'click', focus: 'hover', move: 'hover', cancel: 'back', page: 'open',
  menu: 'open', pause: 'open', resume: 'close', check: 'toggle', slide: 'slider', change: 'slider', play: 'start', ready: 'start',
  deny: 'error', fail: 'error', toast: 'chat', message: 'chat', key: 'type', count: 'tick', countdown: 'tick', beep: 'tick', timer: 'tick',
};

// ----------------------------------------------------------------------------------------------- music
/** Soft upright-piano-like note: stiff-string partials, two-stage decay, felt hammer. */
function pianoNote(out, r, t, midi, vel, len) {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const stiff = 0.00032 * Math.pow(f / 262, 0.9);
  const N = Math.min(14, Math.floor(8200 / f));
  const dark = 0.5 - 0.27 * vel;
  const body = 1.7 * Math.pow(262 / f, 0.45);
  for (let n = 1; n <= N; n++) {
    const fn = f * n * Math.sqrt(1 + stiff * n * n);
    const strike = 0.35 + 0.65 * Math.abs(Math.sin((Math.PI * n) / 7.7));
    const a = vel * 0.36 * strike * Math.pow(n, -0.85) * Math.exp(-(n - 1) * dark) * r.r(0.9, 1.1);
    const tau = body / (1 + 0.3 * (n - 1));
    modal(out, t, a * 0.7, fn * 0.99972, tau * 0.34, len, 0.09);
    modal(out, t, a * 0.3, fn * 1.00036, tau * 1.25, len, 0.12);
  }
  burst(out, r, t, vel * 0.075, 0.0006, 0.011, LP, 1300, 0.6);
  thump(out, t, vel * 0.07, 150, 96, 0.012, 0.001, 0.028);
}

// Original stings. Notes: [seconds, midi, velocity, length]. Taps: [seconds, velocity, pitch].
// They all grow out of one five-note figure (D A G E B-flat) so the game has a voice of its own.
const JINGLE = {
  menu: { dur: 9.5, notes: [
    [0.0, 38, 0.42, 3.6], [0.02, 50, 0.3, 3.4], [0.45, 57, 0.38, 2.6], [0.95, 55, 0.34, 2.2], [1.25, 52, 0.3, 2.2], [1.9, 58, 0.4, 2.4],
    [2.85, 34, 0.4, 3.2], [2.87, 53, 0.28, 2.9], [3.3, 62, 0.36, 2.3], [3.8, 57, 0.32, 2.2], [4.55, 55, 0.34, 2.2],
    [5.25, 31, 0.4, 3.8], [5.27, 50, 0.3, 3.2], [5.7, 58, 0.34, 2.4], [6.2, 64, 0.36, 3], [6.95, 62, 0.3, 2.6], [7.0, 57, 0.24, 2.4],
  ], taps: [[0.7, 0.16, 1500], [1.6, 0.12, 1800], [3.55, 0.14, 1500], [5.95, 0.14, 1700]] },
  start: { dur: 3.2, notes: [
    [0.42, 38, 0.6, 1.9], [0.42, 45, 0.42, 1.9], [0.42, 62, 0.55, 0.3], [0.6, 69, 0.6, 0.3], [0.78, 67, 0.56, 0.2], [0.96, 64, 0.62, 0.32],
    [1.14, 34, 0.6, 1.8], [1.14, 58, 0.5, 1.8], [1.14, 65, 0.6, 1.8], [1.14, 74, 0.5, 1.8],
  ], taps: [[0, 0.7, 1500], [0.18, 0.6, 1500], [0.36, 0.85, 1900], [0.78, 0.35, 1700], [1.14, 0.6, 2100]] },
  round: { dur: 1.9, notes: [[0.18, 50, 0.5, 1.3], [0.18, 57, 0.45, 0.25], [0.34, 64, 0.5, 1.2], [0.34, 55, 0.35, 1.2]],
    taps: [[0, 0.7, 1500], [0.09, 0.5, 1700], [0.18, 0.8, 2000]] },
  roundWin: { dur: 2.7, notes: [
    [0.0, 41, 0.5, 1.7], [0.0, 57, 0.5, 0.25], [0.14, 60, 0.54, 0.25], [0.28, 67, 0.6, 0.45], [0.56, 46, 0.5, 1.5], [0.56, 65, 0.55, 0.3], [0.74, 69, 0.62, 1.5], [0.74, 62, 0.42, 1.5],
  ], taps: [[0, 0.5, 1700], [0.28, 0.55, 2100], [0.74, 0.7, 2300]] },
  roundLose: { dur: 2.8, notes: [
    [0.0, 43, 0.48, 1.8], [0.0, 58, 0.48, 0.35], [0.24, 57, 0.44, 0.35], [0.48, 53, 0.44, 0.5], [0.84, 38, 0.5, 1.6], [0.84, 52, 0.42, 1.6], [0.86, 45, 0.3, 1.6],
  ], taps: [[0, 0.4, 1300], [0.84, 0.5, 1100]] },
  win: { dur: 5.4, notes: [
    [0.0, 38, 0.58, 1.2], [0.0, 62, 0.55, 0.3], [0.2, 69, 0.6, 0.3], [0.4, 67, 0.56, 0.2], [0.55, 71, 0.6, 0.5], [0.95, 43, 0.56, 1.2], [0.95, 74, 0.62, 0.5], [0.95, 59, 0.4, 1.1],
    [1.35, 72, 0.52, 0.22], [1.5, 71, 0.52, 0.35], [1.9, 41, 0.56, 1.0], [1.9, 60, 0.42, 1.0], [1.9, 69, 0.58, 0.35], [2.2, 76, 0.6, 0.6],
    [2.75, 38, 0.66, 2.4], [2.75, 50, 0.5, 2.4], [2.77, 57, 0.46, 2.4], [2.79, 66, 0.52, 2.4], [2.83, 74, 0.6, 2.4],
  ], taps: [[0, 0.6, 1500], [0.2, 0.4, 1700], [0.55, 0.5, 1900], [0.95, 0.6, 1500], [1.35, 0.35, 1700], [1.9, 0.6, 1500], [2.2, 0.5, 2100], [2.75, 0.85, 2300]] },
  lose: { dur: 5.2, notes: [
    [0.0, 38, 0.5, 1.6], [0.0, 65, 0.46, 0.45], [0.36, 64, 0.42, 0.4], [0.72, 60, 0.42, 0.7], [1.3, 34, 0.48, 1.6], [1.3, 62, 0.44, 0.45], [1.66, 60, 0.4, 0.4], [2.02, 57, 0.4, 0.8],
    [2.75, 33, 0.48, 2.2], [2.77, 52, 0.36, 2.2], [2.8, 55, 0.36, 2.2], [2.9, 61, 0.34, 0.9], [3.75, 62, 0.34, 1.3],
  ], taps: [[0, 0.35, 1200], [1.3, 0.35, 1100], [2.75, 0.4, 1000]] },
  draw: { dur: 3.0, notes: [
    [0.0, 43, 0.5, 1.7], [0.0, 62, 0.48, 0.35], [0.26, 57, 0.44, 0.35], [0.52, 62, 0.48, 0.35], [0.78, 57, 0.44, 0.4], [1.12, 45, 0.48, 1.7], [1.14, 55, 0.42, 1.6], [1.16, 62, 0.42, 1.6],
  ], taps: [[0, 0.5, 1500], [0.52, 0.5, 1500], [1.12, 0.6, 1300]] },
};
const JINGLE_ALIAS = {
  match: 'start', matchStart: 'start', begin: 'start', go: 'round', roundStart: 'round', wave: 'round', waveStart: 'round', waveEnd: 'roundWin',
  victory: 'win', matchWin: 'win', defeat: 'lose', matchLose: 'lose', loss: 'lose', gameover: 'lose', tie: 'draw', roundDraw: 'draw',
  title: 'menu', intro: 'menu',
};

function jingleSound(name, r) {
  const j = JINGLE[name];
  const L = buf(j.dur), Rr = buf(j.dur), tmp = buf(j.dur);
  for (let i = 0; i < j.notes.length; i++) {
    const n = j.notes[i];
    tmp.fill(0);
    pianoNote(tmp, r, 0, n[1], n[2], n[3]);
    const pan = clamp((n[1] - 57) / 60, -0.42, 0.42);
    const gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
    const at = Math.round((n[0] + 0.004 + r.r(0, 0.009)) * SR), end = L.length - at;
    for (let k = 0; k < end; k++) { L[at + k] += tmp[k] * gl; Rr[at + k] += tmp[k] * gr; }
  }
  for (let i = 0; i < j.taps.length; i++) {
    const p = j.taps[i], left = i % 2 === 0;
    tap(L, r, p[0] + 0.004, p[1] * (left ? 0.34 : 0.2), p[2]);
    tap(Rr, r, p[0] + 0.004, p[1] * (left ? 0.2 : 0.34), p[2]);
  }
  const ch = [L, Rr];
  bakeRoom(ch, 0.34, 1.1);
  return finishStereo(ch, 1, 0.7, 30);
}

function finishStereo(ch, peak, fade, hp) {
  for (let c = 0; c < ch.length; c++) filt(ch[c], HP, hp, 0.707);
  const p = Math.max(peakOf(ch[0]), peakOf(ch[1]));
  const g = p > 1e-9 ? peak / p : 0, n = ch[0].length, nf = Math.round(fade * SR);
  for (let c = 0; c < ch.length; c++) {
    const x = ch[c];
    for (let i = 0; i < n; i++) x[i] *= g;
    for (let i = 0; i < nf; i++) { const w = i / nf; x[n - 1 - i] *= w * w * (3 - 2 * w); }
  }
  return ch;
}

// ----------------------------------------------------------------------------------------------- spaces
const ROOM = 0, HALL = 1, STAIR = 2, ATTIC = 3, YARD = 4, ESTATE = 5;
const SPACES = ['room', 'hall', 'stair', 'attic', 'yard', 'estate'];
const SPACE_LEN = [0.6, 2.3, 2.3, 0.5, 1.5, 3.4];

/**
 * Everything a place throws back. w = 0 writes an impulse response, w > 0 the answer to a blast w seconds long.
 *   room    bare plaster, a few metres: a wall of early reflections, gone in half a second
 *   hall    tiled corridor: flutter between two hard walls, then the far ends, two seconds of wash
 *   stair   concrete shaft: separate slaps from flight after flight, and a railing that hums along
 *   attic   timber and felt: short, boxy, dark
 *   yard    walls on all sides under open sky: a handful of hard slaps
 *   estate  blocks of flats far apart: nothing at first, then one facade after another, rolling away
 */
function reflections(x, r, space, c, w) {
  const L = w > 0 ? 0.6 : 1;
  const tap = (t, g, f, tau) => burst(x, r, t, g, w > 0 ? 0.0007 : 0, tau + w, LP, f * L, 0.6, w > 0 ? f * L * 0.35 : f * L, tau + w);
  const wash = (t, g, at, tau, f0, f1, fTau, swell) => {
    const y = swell > 0 ? new Float32Array(x.length) : x;
    burst(y, r, t, g, at, tau, LP, f0 * L, 0.55, f1, fTau);
    if (swell > 0) { const wn = new Wander(r, swell); for (let i = 0; i < x.length; i++) x[i] += y[i] * (0.45 + 1.1 * wn.next(1)); }
  };
  if (space === ROOM) {
    for (let i = 0; i < 26; i++) tap(0.0022 + 0.034 * Math.pow(i / 26, 1.15) * r.r(0.93, 1.07), 1.5 * Math.exp(-i * 0.08), 9200 - i * 200, 0.00045 + i * 0.00006);
    wash(0.005, 0.6, 0.008, 0.058, 8200, 1700, 0.09, 0);
    burst(x, r, 0.004, 0.22, 0.01, 0.075, LP, 420, 0.6);
  } else if (space === HALL) {
    for (let i = 1; i < 46; i++) tap(0.0138 * i * r.r(0.985, 1.015) + (c ? 0.0035 : 0), 1.05 * Math.pow(0.925, i), 6800 * Math.pow(0.965, i), 0.0008 + i * 0.0002);
    const ends = [0.086, 0.121, 0.172, 0.238, 0.33, 0.46, 0.62];
    for (let i = 0; i < ends.length; i++) tap(ends[i] * r.r(0.94, 1.06), 0.75 * Math.exp(-i * 0.3), 3400 / (1 + i * 0.2), 0.004 + i * 0.004);
    wash(0.02, 0.34, 0.05, 0.27, 4800, 900, 0.5, 9);
  } else if (space === STAIR) {
    const slap = [0.0085, 0.0172, 0.0262, 0.038, 0.0535, 0.071, 0.093, 0.121, 0.156, 0.2, 0.255, 0.32, 0.4, 0.5];
    for (let i = 0; i < slap.length; i++) tap(slap[i] * r.r(0.96, 1.04), 1.3 * Math.exp(-i * 0.165), 5800 / (1 + i * 0.13), 0.0011 + i * 0.0009);
    wash(0.01, 0.4, 0.03, 0.29, 3800, 620, 0.45, 6);
    const rail = [343, 0.34, 529, 0.3, 812, 0.22, 1237, 0.15];
    for (let i = 0; i < rail.length; i += 2) modal(x, 0.009, 0.045, rail[i] * r.r(0.995, 1.005), rail[i + 1]);
  } else if (space === ATTIC) {
    for (let i = 0; i < 11; i++) tap(0.0034 + 0.0036 * i * r.r(0.85, 1.15), 1.2 * Math.exp(-i * 0.24), 4600 - i * 280, 0.0008 + i * 0.0002);
    wash(0.005, 0.5, 0.008, 0.05, 3200, 520, 0.06, 0);
    modal(x, 0.003, 0.1, 118, 0.06); modal(x, 0.003, 0.08, 187, 0.05); modal(x, 0.003, 0.06, 262, 0.04);
  } else if (space === YARD) {
    tap(0.006 * r.r(0.9, 1.1), 0.5, 5600, 0.0012);
    const far = [0.042, 0.058, 0.091, 0.118, 0.163, 0.205, 0.262, 0.33, 0.43];
    for (let i = 0; i < far.length; i++) tap(far[i] * r.r(0.93, 1.07) + (((i + c) & 1) ? 0.005 : 0), 0.95 * Math.exp(-i * 0.27) * r.r(0.8, 1.15), 4400 / (1 + i * 0.22), 0.003 + i * 0.0028);
    wash(0.04, 0.2, 0.05, 0.17, 2700, 450, 0.25, 6);
  } else {
    tap(0.006 * r.r(0.9, 1.1), 0.34, 4800, 0.0012);
    const far = [0.176, 0.243, 0.338, 0.452, 0.61, 0.79, 1.02, 1.34, 1.72];
    for (let i = 0; i < far.length; i++) tap(far[i] * r.r(0.94, 1.06) + (((i + c) & 1) ? 0.007 : 0), 0.9 * Math.exp(-i * 0.23) * r.r(0.75, 1.2), 2700 / (1 + i * 0.26), 0.012 + i * 0.011);
    wash(0.12, 0.2, 0.25, 0.48, 1600, 260, 0.5, 4);
  }
}

/** Impulse responses, normalised to unity power gain between 90 Hz and 2.2 kHz. */
function impulse(space, r) {
  const ch = [];
  for (let c = 0; c < 2; c++) {
    const x = buf(SPACE_LEN[space]);
    reflections(x, r, space, c, 0);
    filt(x, HP, space < YARD ? 65 : 45, 0.707);
    const band = filt(filt(x.slice(), HP, 90, 0.707), LP, 2200, 0.707);
    let e = 0;
    for (let i = 0; i < band.length; i++) e += band[i] * band[i];
    const g = Math.sqrt(2110 / (SR * 0.5) / e), nf = Math.round(SPACE_LEN[space] * 0.18 * SR);
    for (let i = 0; i < x.length; i++) x[i] *= g;
    for (let i = 0; i < nf; i++) x[x.length - 1 - i] *= i / nf;
    ch.push(x);
  }
  return ch;
}

// ----------------------------------------------------------------------------------------------- environment
/** Moving air: resonant noise whose pitch and level wander together, decorrelated between the ears. */
function air(ch, r, amp, fLo, fHi, q, rate) {
  const slow = new Wander(r, rate), fast = new Wander(r, rate * 4.3);
  const n = ch[0].length, k = 1 / q;
  let l1 = 0, l2 = 0, r1 = 0, r2 = 0, g = 0, a1 = 0, a2 = 0, a3 = 0, lev = 0, target = 0;
  for (let i = 0; i < n; i++) {
    if ((i & 63) === 0) {
      const u = slow.next(64) * 0.72 + fast.next(64) * 0.28;
      g = Math.tan((Math.PI * lerp(fLo, fHi, u)) / SR);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
      target = amp * (0.25 + 1.1 * u * u);
      if (i === 0) lev = target;
    }
    lev += (target - lev) * 0.002;
    const m = r.n() * 0.5;
    let v3 = m + r.n() * 0.5 - l2;
    let v1 = a1 * l1 + a2 * v3, v2 = l2 + a2 * l1 + a3 * v3;
    l1 = 2 * v1 - l1; l2 = 2 * v2 - l2;
    ch[0][i] += v1 * k * lev;
    v3 = m + r.n() * 0.5 - r2;
    v1 = a1 * r1 + a2 * v3; v2 = r2 + a2 * r1 + a3 * v3;
    r1 = 2 * v1 - r1; r2 = 2 * v2 - r2;
    ch[1][i] += v1 * k * lev;
  }
}

const AMB_LEN = 10, AMB_XF = 1.4;
// events: distant one-shots; gap: seconds between them; level: loop gain; inside: the loop already is an interior
const AMBIENT = {
  desk: { level: 0.008, gap: [7, 16], events: ['scribble', 'scribble', 'creak'], render(ch, r) {
    air(ch, r, 0.5, 180, 330, 0.6, 0.3); air(ch, r, 0.06, 2600, 3600, 0.5, 0.4);
  }, hum: [] },
  yard: { level: 0.0046, soft: 950, gap: [4, 11], events: ['bird', 'bird', 'leaf', 'clank'], render(ch, r) {
    air(ch, r, 0.85, 170, 420, 0.8, 0.32); air(ch, r, 0.04, 1900, 3900, 0.5, 0.55); air(ch, r, 0.05, 520, 760, 2.6, 0.4);
  }, hum: [] },
  hall: { level: 0.011, gap: [6, 14], events: ['creak', 'drip', 'pipe', 'scribble'], render(ch, r) {
    air(ch, r, 0.55, 120, 240, 0.6, 0.2); air(ch, r, 0.12, 700, 1100, 0.5, 0.25);
  }, hum: [50, 0.09, 100, 0.13, 150, 0.035, 200, 0.03, 300.2, 0.012] },
  works: { level: 0.009, gap: [5, 12], events: ['clank', 'pipe', 'drip', 'clank'], render(ch, r) {
    air(ch, r, 0.65, 90, 200, 0.6, 0.25); air(ch, r, 0.14, 480, 860, 0.9, 0.35); air(ch, r, 0.05, 2400, 3600, 0.5, 0.3);
  }, hum: [48.4, 0.12, 96.8, 0.1, 145.2, 0.05, 121.5, 0.03, 243, 0.02] },
  // An empty hospital: draught through broken panes, a duct that never quite stops, water somewhere far down.
  ward: { level: 0.0062, gap: [13, 34], inside: true, events: ['hinge', 'groan', 'drip', 'groan', 'drip', 'hinge', 'duct'], render(ch, r) {
    air(ch, r, 0.7, 70, 150, 0.8, 0.16); air(ch, r, 0.3, 210, 380, 3.2, 0.22); air(ch, r, 0.05, 1500, 2300, 0.7, 0.3);
  }, hum: [41.3, 0.07, 82.6, 0.05, 63.1, 0.03] },
  // Between the blocks in late autumn: wind round the corners, a road beyond the last building.
  estate: { level: 0.0058, soft: 850, gap: [8, 20], events: ['crow', 'leaf', 'swing', 'leaf', 'bird'], render(ch, r) {
    air(ch, r, 0.9, 110, 260, 0.6, 0.18); air(ch, r, 0.26, 240, 560, 1.6, 0.4); air(ch, r, 0.03, 1700, 3300, 0.5, 0.5);
  }, hum: [] },
  attic: { level: 0.0095, soft: 1100, gap: [5, 12], events: ['creak', 'creak', 'bird', 'leaf'], render(ch, r) {
    air(ch, r, 0.5, 240, 480, 2.4, 0.35); air(ch, r, 0.5, 130, 260, 0.7, 0.3); air(ch, r, 0.025, 2100, 3800, 0.5, 0.5);
  }, hum: [] },
};

function ambientLoop(name, r) {
  const p = AMBIENT[name], n = AMB_LEN * SR, xf = Math.round(AMB_XF * SR);
  const raw = [new Float32Array(n + xf), new Float32Array(n + xf)];
  p.render(raw, r);
  const ch = [];
  for (let c = 0; c < 2; c++) {
    filt(raw[c], HP, 45, 0.707);
    if (p.soft) filt(raw[c], LP, p.soft, 0.6); // leave the band of footsteps to the footsteps
    const x = raw[c].slice(0, n);
    for (let i = 0; i < xf; i++) { const w = i / xf; x[i] = x[i] * Math.sqrt(w) + raw[c][n + i] * Math.sqrt(1 - w); }
    // Hum partials complete whole cycles inside the loop, so they need no crossfade.
    for (let h = 0; h < p.hum.length; h += 2) {
      const f = Math.round(p.hum[h] * AMB_LEN) / AMB_LEN, w = (TAU * f) / SR, ph = h + c * 0.7;
      for (let i = 0; i < n; i++) x[i] += p.hum[h + 1] * Math.sin(w * i + ph);
    }
    ch.push(x);
  }
  let e = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) e += ch[c][i] * ch[c][i];
  const g = 0.32 / Math.sqrt(e / (2 * n) + 1e-12);
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) ch[c][i] = Math.tanh(ch[c][i] * g);
  return ch;
}

const AMB_EVENT = {
  bird: [1.5, 5, (o, r) => {
    const n = 2 + Math.floor(r.u() * 5), base = r.r(2700, 4300), up = r.u() < 0.5;
    let t = 0.02;
    for (let s = 0; s < n && t < 1.2; s++) {
      const d = r.r(0.05, 0.13), f0 = base * r.r(0.9, 1.2), f1 = f0 * (up ? r.r(1.1, 1.4) : r.r(0.7, 0.92)), vib = r.r(18, 45);
      const a = Math.round(t * SR), m = Math.round(d * SR);
      let ph = 0;
      for (let i = 0; i < m && a + i < o.length; i++) {
        const u = i / m;
        ph += (lerp(f0, f1, u) * (1 + 0.03 * Math.sin((TAU * vib * i) / SR))) / SR;
        o[a + i] += Math.sin(Math.PI * u) * Math.sin(TAU * ph) * 0.8;
      }
      t += d + r.r(0.03, 0.12);
    }
  }],
  leaf: [1.3, 3, (o, r) => { slide(o, r, 0, 1.25, 0.6, 2300, 3600, 0.5, 0.9, 30, 0.45); crackle(o, r, 0.2, 0.9, 40, 0.14, 2300, 6000, 0.0008, 0.002, 1); }],
  creak: [1.1, 4, (o, r) => {
    // Stick-slip: a train of clicks whose rate drifts, exciting a plank.
    let t = 0.03, rate = r.r(26, 48);
    const f = r.r(330, 560), end = r.r(0.5, 0.95);
    while (t < end) {
      const u = t / end, g = Math.sin(Math.PI * u) * r.r(0.55, 1);
      modal(o, t, g * 0.5, f, 0.012); modal(o, t, g * 0.35, f * 2.2, 0.008); modal(o, t, g * 0.2, f * 3.7, 0.005);
      rate *= r.r(0.93, 1.1);
      t += 1 / clamp(rate, 18, 95);
    }
  }],
  drip: [0.5, 4, (o, r) => {
    const f = r.r(900, 1600);
    thump(o, 0.004, 0.8, f, f * 1.9, 0.03, 0.001, 0.022);
    if (r.u() < 0.6) thump(o, r.r(0.09, 0.16), 0.4, f * 1.2, f * 2.2, 0.03, 0.001, 0.016);
    burst(o, r, 0.002, 0.1, 0, 0.004, BP, 3200, 0.8);
  }],
  pipe: [1.4, 3, (o, r) => {
    const f = r.r(170, 260);
    // One knock only: two in a row would pass for somebody walking.
    modal(o, 0.005, 0.5, f, 0.26); modal(o, 0.005, 0.4, f * 2.02, 0.2); modal(o, 0.005, 0.25, f * 3.12, 0.12); modal(o, 0.005, 0.14, f * 4.6, 0.06);
    burst(o, r, 0.005, 0.12, 0.002, 0.006, BP, 1400, 0.7);
  }],
  clank: [1.3, 4, (o, r) => {
    const f = r.r(420, 760);
    for (let j = 0; j < 6; j++) modal(o, 0.003, 0.4 / (1 + j * 0.5), f * METAL_MODES[j] * r.r(0.97, 1.03), 0.26 / (1 + j * 0.5));
    burst(o, r, 0.003, 0.5, 0, 0.005, BP, 1800, 0.7);
  }],
  // A dry hinge or a bed castor pushed by the draught: one long glide of stick-slip, no attack.
  hinge: [2.6, 4, (o, r) => {
    const end = r.r(1.5, 2.4), f = r.r(520, 820), up = r.r(0.75, 1.35);
    let t = 0.05, rate = r.r(55, 85);
    while (t < end) {
      const u = t / end, g = Math.pow(Math.sin(Math.PI * u), 1.4) * r.r(0.7, 1), k = f * lerp(1, up, u);
      modal(o, t, g * 0.4, k, 0.016); modal(o, t, g * 0.3, k * 1.93, 0.011); modal(o, t, g * 0.16, k * 3.1, 0.007);
      rate = clamp(rate * r.r(0.965, 1.04), 42, 130);
      t += 1 / rate;
    }
  }],
  // The building settling: a moan far below speech that swells and goes.
  groan: [3.4, 3, (o, r) => {
    const f = r.r(62, 96);
    slide(o, r, 0, 3.3, 0.9, f, f * r.r(0.8, 1.25), 14, 0.5, 6, 0.45);
    slide(o, r, 0.2, 2.9, 0.5, f * 2.76, f * 2.5, 18, 0.5, 5, 0.5);
    slide(o, r, 0.3, 2.6, 0.2, f * 5.4, f * 5.1, 20, 0.6, 7, 0.5);
  }],
  duct: [2.8, 2, (o, r) => { slide(o, r, 0, 2.7, 0.8, 210, 330, 3, 0.5, 9, 0.4); slide(o, r, 0.3, 2.2, 0.3, 900, 1300, 2, 0.6, 14, 0.5); }],
  crow: [1.6, 3, (o, r) => {
    const n = 2 + (r.u() < 0.4 ? 1 : 0), base = r.r(480, 600);
    for (let s = 0; s < n; s++) {
      const a = Math.round((0.02 + s * r.r(0.4, 0.48)) * SR), m = Math.round(r.r(0.2, 0.3) * SR);
      let ph = 0, lp = 0;
      for (let i = 0; i < m && a + i < o.length; i++) {
        const u = i / m, f = base * (1.08 - 0.3 * u);
        ph += (f * (1 + 0.05 * r.n())) / SR; ph -= Math.floor(ph);
        const v = (ph * 2 - 1) * (0.65 + 0.35 * Math.sin(TAU * 72 * (i / SR))) + r.n() * 0.35;
        lp += (v - lp) * 0.32;
        o[a + i] += (v - lp) * Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.02)), 0.6) * (1 - 0.15 * s);
      }
    }
    filt(o, BP, 1500, 0.8);
  }],
  // The swing nobody sits on.
  swing: [3.2, 3, (o, r) => {
    const f = r.r(980, 1300);
    for (let k = 0; k < 2; k++) {
      slide(o, r, 0.05 + k * 1.5, 0.75, 0.6 - k * 0.2, f * (k ? 0.82 : 1), f * (k ? 0.74 : 1.12), 22, 0.35, 60, 0.45);
      slide(o, r, 0.05 + k * 1.5, 0.7, 0.24, f * 2.1, f * 2.3, 20, 0.4, 60, 0.45);
    }
  }],
  scribble: [1.5, 4, (o, r) => {
    let t = 0.02;
    const f = r.r(3000, 4200);
    while (t < 1.25) { const d = r.r(0.05, 0.13); stroke(o, r, t, d, r.r(0.4, 0.8), f * r.r(0.85, 1.2)); t += d + r.r(0.005, 0.05); if (r.u() < 0.15) t += 0.14; }
  }],
};

// ----------------------------------------------------------------------------------------------- dispatch
const customDefs = new Map(); // weapons that are not in WEAPONS (tests, future content)

/** Renders one sound. Keys look like 'gun/sokol/near/2'; the last part is always the variant number. */
export function renderKey(key, sampleRate) {
  SR = sampleRate;
  const p = key.split('/'), v = p[p.length - 1] | 0, r = new Rand(hash(key));
  switch (p[0]) {
    case 'gun': {
      const def = WEAPONS[p[1]] || customDefs.get(p[1]);
      return p[2] === 'near' ? gunNear(def, r) : p[2] === 'far' ? gunFar(def, r) : p[2] === 'sup' ? gunSuppressed(def, r) : gunMech(def, r);
    }
    case 'crack': return crackFar(p[1] | 0, r);
    case 'brake': return brakeSound(p[1] | 0, r);
    case 'tail': return tailSound(p[1] | 0, p[2] | 0, r);
    case 'step': return stepSound(p[1], p[2], r);
    case 'extra': { const o = buf(EXTRA[p[1]][0]); EXTRA[p[1]][2](o, r); return finish(o, 1, 0.05, p[1] === 'slab' ? 30 : 60); }
    case 'paint': return paintSound(p[1] === 'big', r);
    case 'land': return landSound(p[1], r);
    case 'impact': return impactSound(p[1], r);
    case 'shell': return shellSound(p[1], p[2], r);
    case 'foley': { const o = buf(FOLEY[p[1]][0]); FOLEY[p[1]][2](o, r); return finish(o, 1, 0.04, 70); }
    case 'dry': { const o = buf(0.14); clack(o, r, 0.001, 0.9, 2350, 0.16, 0.7); knock(o, r, 0.001, 0.3, 480, 0.01); spring(o, r, 0.004, 0.13, 1800, 0.035); return finish(o, 1, 0.03, 80); }
    case 'ric': return ricochetSound(r);
    case 'whizz': return whizzSound(v, r);
    case 'hit': return bodyHitSound(p[1] === 'head', r);
    case 'fall': return bodyFallSound(r);
    case 'boom': return explosionSound(r);
    case 'flash': return flashbangSound(r);
    case 'smoke': return smokeSound(r);
    case 'heart': return heartSound(r);
    case 'breath': return breathSound(p[1] === 'in', r);
    case 'ui': { const o = buf(UI[p[1]][0]); UI[p[1]][1](o, r); return finish(o, 1, 0.02, 90); }
    case 'jingle': return jingleSound(p[1], r);
    case 'amb': return ambientLoop(p[1], r);
    case 'event': { const o = buf(AMB_EVENT[p[1]][0]); AMB_EVENT[p[1]][2](o, r); return finish(o, 1, 0.1, 90); }
    case 'ir': return impulse(SPACES.indexOf(p[1]), r);
    default: return [new Float32Array(8)];
  }
}

// =====================================================================================================
// Worker entry: the same module, rendering keys one by one so urgent requests can jump the queue.
// =====================================================================================================

if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  let queue = [], rate = 48000, busy = false;
  // Timers are clamped to several milliseconds; a message to ourselves yields without waiting.
  const yielder = new MessageChannel();
  const work = () => {
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 10) {
      const key = queue.shift(), list = [];
      let ch = null;
      try { ch = renderKey(key, rate); } catch { /* reported as null: the page renders it itself */ }
      if (ch) for (let i = 0; i < ch.length; i++) list.push(ch[i].buffer);
      self.postMessage({ key, ch }, list);
    }
    if (queue.length) yielder.port2.postMessage(0); else busy = false;
  };
  yielder.port1.onmessage = work;
  self.onmessage = (e) => {
    rate = e.data.rate;
    queue = e.data.front ? e.data.keys.concat(queue) : queue.concat(e.data.keys);
    if (!busy) { busy = true; work(); }
  };
}

// =====================================================================================================
// 3. Store of rendered buffers (shared by every engine with the same sample rate)
// =====================================================================================================

class Bank {
  constructor(key, n) { this.key = key; this.n = n; this.bufs = new Array(n).fill(null); this.last = -1; }
}

class Store {
  constructor(rate) {
    this.rate = rate;
    this.banks = new Map();
    this.waiting = new Map();  // key -> callback|null, requested but not rendered yet
    this.queue = [];           // main-thread fallback
    this.pumping = false;
    this.worker = null;
    this.workerDead = false;
    this.started = false;
    this.total = 0; this.done = 0;
    const add = (key, n) => { const b = new Bank(key, n); this.banks.set(key, b); return b; };

    this.gun = new Map();
    for (const id of WEAPON_IDS) this._addGun(id, WEAPONS[id]);
    this.crack = [add('crack/0', 3), add('crack/1', 3), add('crack/2', 3)];
    this.brake = [add('brake/0', 3), add('brake/1', 3), add('brake/2', 3)];
    this.tail = [];
    for (let i = 0; i < SPACES.length; i++) this.tail.push([add(`tail/${i}/0`, 2), add(`tail/${i}/1`, 2)]);
    for (const n in EXTRA) this[n] = add(`extra/${n}`, EXTRA[n][1]);
    this.paint = add('paint/ball', 6); this.paintBig = add('paint/big', 4);
    this.stepWalk = {}; this.stepRun = {}; this.stepSoft = {}; this.land = {}; this.impact = {};
    for (const m of MATS) {
      this.stepWalk[m] = add(`step/${m}/walk`, 5); this.stepRun[m] = add(`step/${m}/run`, 5); this.stepSoft[m] = add(`step/${m}/soft`, 4);
      this.land[m] = add(`land/${m}`, 2); this.impact[m] = add(`impact/${m}`, 4);
    }
    this.shell = {};
    for (const s of ['hard', 'wood', 'metal', 'soft']) {
      this.shell[s] = {};
      for (const k in SHELL) this.shell[s][k] = add(`shell/${s}/${k}`, 4);
    }
    this.foley = {}; this.ui = {}; this.jingle = {}; this.amb = {}; this.event = {};
    for (const n in FOLEY) this.foley[n] = add(`foley/${n}`, FOLEY[n][1]);
    for (const n in FOLEY_ALIAS) this.foley[n] = this.foley[FOLEY_ALIAS[n]];
    for (const n in UI) this.ui[n] = add(`ui/${n}`, 1);
    for (const n in UI_ALIAS) this.ui[n] = this.ui[UI_ALIAS[n]];
    for (const n in JINGLE) this.jingle[n] = add(`jingle/${n}`, 1);
    for (const n in JINGLE_ALIAS) this.jingle[n] = this.jingle[JINGLE_ALIAS[n]];
    for (const n in AMBIENT) this.amb[n] = add(`amb/${n}`, 1);
    for (const n in AMB_EVENT) this.event[n] = add(`event/${n}`, AMB_EVENT[n][1]);
    this.dry = add('dry', 3); this.ric = add('ric', 6);
    this.snap = add('whizz', 6);
    this.hitBody = add('hit/body', 4); this.hitHead = add('hit/head', 3); this.fall = add('fall', 3);
    this.boom = add('boom', 2); this.flash = add('flash', 2); this.smoke = add('smoke', 1);
    this.heart = add('heart', 1); this.breathIn = add('breath/in', 3); this.breathOut = add('breath/out', 3);
    this.ir = {};
    for (const n of SPACES) this.ir[n] = add(`ir/${n}`, 1);
  }

  _addGun(id, def) {
    const mk = (part, n) => { const b = new Bank(`gun/${id}/${part}`, n); this.banks.set(b.key, b); return b; };
    const g = { near: mk('near', 4), far: mk('far', 2), mech: mk('mech', 3), sup: def.suppressible === false ? null : mk('sup', 3) };
    this.gun.set(id, g);
    return g;
  }

  gunFor(def) {
    const g = this.gun.get(def.id);
    if (g) return g;
    if (!def.id || !def.sound || !def.reload) return null;
    customDefs.set(def.id, def);
    return this._addGun(def.id, def);
  }

  _put(key, ch) {
    const cut = key.lastIndexOf('/');
    const bank = this.banks.get(key.slice(0, cut)), i = key.slice(cut + 1) | 0;
    if (!bank || bank.bufs[i]) return bank ? bank.bufs[i] : null;
    const b = new AudioBuffer({ numberOfChannels: ch.length, length: ch[0].length, sampleRate: this.rate });
    for (let c = 0; c < ch.length; c++) b.copyToChannel(ch[c], c);
    return (bank.bufs[i] = b);
  }

  /** Buffer for one variant, rendered on the spot if the background work has not reached it yet. */
  get(bank, i) { return bank.bufs[i] || this._put(`${bank.key}/${i}`, renderKey(`${bank.key}/${i}`, this.rate)); }

  /** Random variant, never the same twice in a row. */
  pick(bank) {
    const n = bank.n;
    let i = 0;
    if (n > 1) i = bank.last < 0 ? (Math.random() * n) | 0 : (bank.last + 1 + ((Math.random() * (n - 1)) | 0)) % n;
    let b = bank.bufs[i];
    if (!b) {
      for (let k = 0; k < n && !b; k++) { const j = (i + k) % n; if (bank.bufs[j] && (j !== bank.last || k === n - 1)) { b = bank.bufs[j]; i = j; } }
      if (!b) b = this.get(bank, i);
    }
    bank.last = i;
    return b;
  }

  /** Queues every remaining sound, most urgent first. */
  start(loadout) {
    if (this.started) return;
    this.started = true;
    const keys = [], seen = new Set();
    const push = (bank) => {
      if (!bank || seen.has(bank.key)) return;
      seen.add(bank.key);
      for (let i = 0; i < bank.n; i++) if (!bank.bufs[i]) keys.push(`${bank.key}/${i}`);
    };
    const gun = (id) => { const g = this.gun.get(id); if (g) { push(g.near); push(g.mech); push(g.sup); push(g.far); } };
    for (const n in UI) push(this.ui[n]);
    push(this.dry);
    if (loadout) { gun(loadout.primary); gun(loadout.secondary); }
    for (const n in FOLEY) push(this.foley[n]);
    for (const m of MATS) { push(this.stepWalk[m]); push(this.stepRun[m]); push(this.stepSoft[m]); }
    for (const n in EXTRA) push(this[n]);
    push(this.paint);
    for (const b of this.banks.values()) if (!b.key.startsWith('amb/') && !b.key.startsWith('ir/') && !b.key.startsWith('jingle/')) push(b);
    for (const n in JINGLE) push(this.jingle[n]);
    this.request(keys, false);
  }

  /** Asynchronous render of the given keys. `cb(buffer)` is called once per key. */
  request(keys, front, cb = null) {
    const list = [];
    for (let i = 0; i < keys.length; i++) {
      const old = this.waiting.get(keys[i]);
      if (old === undefined) { list.push(keys[i]); this.total++; this.waiting.set(keys[i], cb); }
      else if (cb) this.waiting.set(keys[i], old ? (b) => { old(b); cb(b); } : cb);
    }
    if (!list.length) return;
    const w = this._getWorker();
    if (w) w.postMessage({ keys: list, front, rate: this.rate });
    else { this.queue = front ? list.concat(this.queue) : this.queue.concat(list); this._pump(); }
  }

  _getWorker() {
    if (this.worker || this.workerDead) return this.worker;
    try {
      const w = new Worker(new URL('./audio.js', import.meta.url), { type: 'module', name: 'grafit-synth' });
      w.onmessage = (e) => { this.alive = true; this._arrived(e.data.key, e.data.ch); };
      w.onerror = () => this._abandonWorker();
      w.onmessageerror = () => this._abandonWorker();
      // Some environments create the worker but never run it: do the job here instead.
      setTimeout(() => { if (!this.alive) this._abandonWorker(); }, 5000);
      this.worker = w;
    } catch { this.workerDead = true; }
    return this.worker;
  }

  _abandonWorker() {
    if (this.workerDead) return;
    this.workerDead = true;
    if (this.worker) { try { this.worker.terminate(); } catch { /* already gone */ } }
    this.worker = null;
    this.queue = Array.from(this.waiting.keys());
    this._pump();
  }

  _arrived(key, ch) {
    const cb = this.waiting.get(key);
    if (cb === undefined) return;
    this.waiting.delete(key);
    this.done++;
    let b = null;
    try { b = this._put(key, ch || renderKey(key, this.rate)); } catch { /* out of memory: that sound stays silent */ }
    if (cb && b) cb(b);
  }

  _pump() {
    if (this.pumping) return;
    this.pumping = true;
    const slice = () => {
      const t0 = performance.now();
      while (this.queue.length && performance.now() - t0 < 4) this._arrived(this.queue.shift(), null);
      if (this.queue.length) setTimeout(slice, 12); else this.pumping = false;
    };
    setTimeout(slice, 0);
  }
}

const STORES = new Map();
function storeFor(rate) {
  let s = STORES.get(rate);
  if (!s) STORES.set(rate, (s = new Store(rate)));
  return s;
}

// =====================================================================================================
// 4. Propagation: how sound gets from there to here through a real building
// =====================================================================================================

const EAR_LIFT = 1.25;         // where a sound hangs in an opening, above the floor
const BIN = 0.1, BINS = 64;    // distance buckets of the flood
const FLOOD_MAX = 72;          // metres of walking distance that are worth knowing
// What a metre of each material weighs against concrete.
const DENSE = { concrete: 1, brick: 0.85, plaster: 0.5, wood: 0.42, metal: 1.6, glass: 1.1, dirt: 1.2, carpet: 0.3, tile: 1 };
const RX = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
const RZ = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];

/**
 * Answers three questions about the collision world: how much a straight line loses in walls and floors, through
 * which opening a sound reaches the listener, and what kind of space a point lies in. The walking distances from
 * the listener to everywhere are kept up to date by a flood over the navigation grid, a slice per frame, so any
 * number of sounds can ask for their way without a path search. Nothing allocates after setMap().
 */
export class Propagation {
  constructor(world) {
    this.world = world; this.nav = null; this.map = null;
    this.lx = 0; this.ly = 1.6; this.lz = 0;
    this.slab = 0;                       // set by loss(): 1 = the source is on a storey above, -1 = below
    this.walls = new Float32Array(8);    // set by space(): free distance in eight directions, 0 = open
    this.size = 0;                       // set by space(): 0 = closet .. 1 = hall
    this._h = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
    this._out = { x: 0, y: 0, z: 0, gain: 1, muffle: 0, len: 0, bends: 0 };
    this._key = new Int32Array(1024); this._has = new Uint8Array(1024); this._kind = new Uint8Array(1024); this._big = new Float32Array(1024);
    this._head = new Int32Array(BINS);
    this._ready = null; this._work = null;
    this._serial = 0; this._queued = 0; this._bin = 0; this._busy = false;
    this._rx = 1e9; this._ry = 0; this._rz = 0; this._wait = 0;
    this.stats = { floods: 0, nodes: 0, maxMs: 0 };
  }

  /** After a map is loaded, and again when its navigation grid is ready. map may carry wet:[{min,max}], shards:[{min,max}]. */
  setMap(nav, map) {
    this.nav = nav || null; this.map = map || null;
    this._has.fill(0);
    this._ready = this._work = null; this._busy = false; this._rx = 1e9;
    const n = nav ? nav.count : 0;
    if (!n) return;
    const field = () => ({ dist: new Float32Array(n), parent: new Int32Array(n), mark: new Int32Array(n), serial: 0 });
    this._work = field(); this._spare = field();
    this._next = new Int32Array(n); this._prev = new Int32Array(n); this._in = new Int8Array(n);
  }

  // ---------------------------------------------------------------------------------- walking distances
  /** Once per frame with the listener's ears. */
  update(x, y, z, dt) {
    this.lx = x; this.ly = y; this.lz = z;
    if (!this._work) return;
    if (!this._busy) {
      this._wait -= dt;
      const moved = Math.hypot(x - this._rx, (y - this._ry) * 2, z - this._rz);
      if (moved < 0.25 || (this._wait > 0 && moved < 3)) return;
      const root = this.nav.nearestNode(x, y - 1.5, z);
      if (root < 0) { this._wait = 0.3; return; }
      this._begin(root);
      this._rx = x; this._ry = y; this._rz = z;
    }
    const t0 = performance.now();
    this._flood(1100);
    const ms = performance.now() - t0;
    if (ms > this.stats.maxMs) this.stats.maxMs = ms;
  }

  _begin(root) {
    const F = this._work;
    F.serial = ++this._serial;
    this._head.fill(-1); this._queued = 0; this._bin = 0; this._busy = true;
    F.dist[root] = 0; F.parent[root] = -1; F.mark[root] = F.serial; this._in[root] = -1;
    this._push(root, 0);
  }
  _push(i, d) {
    const b = ((d / BIN) | 0) & (BINS - 1), h = this._head[b];
    this._next[i] = h; this._prev[i] = -1; this._in[i] = b;
    if (h >= 0) this._prev[h] = i;
    this._head[b] = i; this._queued++;
  }
  _pull(i) {
    const p = this._prev[i], n = this._next[i];
    if (p >= 0) this._next[p] = n; else this._head[this._in[i]] = n;
    if (n >= 0) this._prev[n] = p;
    this._in[i] = -1; this._queued--;
  }
  _flood(budget) {
    const F = this._work, nav = this.nav, { dist, parent, mark, serial } = F, { px, py, pz, link } = nav, head = this._head;
    while (budget-- > 0 && this._queued > 0) {
      while (head[this._bin] < 0) this._bin = (this._bin + 1) & (BINS - 1);
      const i = head[this._bin], di = dist[i];
      this._pull(i);
      this.stats.nodes++;
      for (let d = 0; d < 8; d++) {
        const j = link[i * 8 + d];
        if (j < 0) continue;
        const dx = px[j] - px[i], dy = py[j] - py[i], dz = pz[j] - pz[i];
        const nd = di + Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (nd > FLOOD_MAX) continue;
        if (mark[j] === serial) { if (nd >= dist[j] - 1e-3) continue; if (this._in[j] >= 0) this._pull(j); }
        mark[j] = serial; dist[j] = nd; parent[j] = i;
        this._push(j, nd);
      }
    }
    if (this._queued > 0) return;
    // Finished: the new field replaces the old one, which becomes the next work sheet.
    const old = this._ready || this._spare;
    this._ready = F; this._work = old; this._busy = false; this._wait = 0.22; this.stats.floods++;
  }

  /** Runs the flood to its end at once (tests, first sound after a spawn). */
  settle(x, y, z) {
    this.lx = x; this.ly = y; this.lz = z;
    if (!this._work) return;
    const root = this.nav.nearestNode(x, y - 1.5, z);
    if (root < 0) return;
    this._begin(root); this._rx = x; this._ry = y; this._rz = z;
    while (this._busy) this._flood(1e6);
  }

  // ---------------------------------------------------------------------------------- straight through
  /** dB lost on a straight line: every solid costs something for being there and more for its mass. */
  _through(ax, ay, az, bx, by, bz) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-3) return 0;
    dx /= len; dy /= len; dz /= len;
    const h = this._h, w = this.world;
    let left = len - 0.02, x = ax, y = ay, z = az, db = 0;
    this._floors = 0;
    for (let k = 0; k < 7 && left > 0.02; k++) {
      if (!w.raycast(x, y, z, dx, dy, dz, left, h, 'sight')) break;
      const t = Math.max(0.005, Math.min(h.thickness, left - h.t));
      db += 4 + 16 * (1 - Math.exp((-t * (DENSE[h.mat] || 1)) / 0.16));
      if (h.ny !== 0) this._floors++;
      const go = h.t + Math.max(0.01, h.thickness) + 0.004;
      x += dx * go; y += dy * go; z += dz * go; left -= go;
      if (db > 36) return 36;
    }
    return db;
  }

  /**
   * Loss in dB between the listener and a point: straight through, or bent over and around the obstacle when that
   * is cheaper, so a crate dulls a sound and a wall buries it. Also sets `slab`.
   */
  loss(x, y, z) {
    const lx = this.lx, ly = this.ly, lz = this.lz, w = this.world;
    this.slab = 0;
    let best = this._through(lx, ly, lz, x, y, z);
    if (best <= 0) return 0;
    if (this._floors > 0 && Math.abs(y - ly) > 1.2) this.slab = y > ly ? 1 : -1;
    const dx = x - lx, dz = z - lz, d = Math.hypot(dx, dz);
    if (d > 0.6 && best > 3.5) {
      if (w.losClear(x, y, z, x, y + 0.9, z)) best = Math.min(best, 3.5 + this._through(lx, ly + 0.3, lz, x, y + 0.9, z));
      const sx = (-dz / d) * 0.8, sz = (dx / d) * 0.8;
      if (best > 4.5 && w.losClear(x, y, z, x + sx, y, z + sz)) best = Math.min(best, 4.5 + this._through(lx, ly, lz, x + sx, y, z + sz));
      if (best > 4.5 && w.losClear(x, y, z, x - sx, y, z - sz)) best = Math.min(best, 4.5 + this._through(lx, ly, lz, x - sx, y, z - sz));
    }
    if (best < 9) this.slab = 0;
    return best;
  }

  // ---------------------------------------------------------------------------------- through the openings
  _sees(i) { const n = this.nav; return this.world.losClear(this.lx, this.ly, this.lz, n.px[i], n.py[i] + EAR_LIFT, n.pz[i]); }

  /**
   * The way a sound takes through doors, corridors and stairwells. Returns a shared object: x, y, z = the last
   * opening before the listener, len = metres travelled, gain and muffle (0..1) = what the corners cost; or null.
   */
  route(x, y, z) {
    const F = this._ready, nav = this.nav;
    if (!F || !nav) return null;
    const src = nav.nearestNode(x, y, z, 4);
    if (src < 0 || F.mark[src] !== F.serial || y - nav.py[src] > 2.3) return null; // no floor of ours under it
    const { parent, dist } = F, { px, py, pz } = nav, w = this.world;
    // Walk from the source towards the listener until he can see where we are, then feel back for the exact edge.
    let i = src, hidden = src, n = 0;
    while (i >= 0 && !this._sees(i)) {
      hidden = i;
      for (let k = 0; k < 4 && i >= 0; k++) i = parent[i];
      if (++n > 60) return null;
    }
    if (i < 0) { i = hidden; while (parent[i] >= 0) i = parent[i]; } else if (i !== src) {
      for (let j = parent[hidden]; j >= 0 && j !== i; j = parent[j]) if (this._sees(j)) { i = j; break; }
    }
    if (i === src && Math.hypot(x - px[src], z - pz[src]) < 0.7) return null; // only something low in between: that is loss()'s business
    // Corners between that opening and the source: each time the line of sight has to be picked up anew.
    let bends = 0, a = i, turn = 0;
    let vx = px[i] - this.lx, vz = pz[i] - this.lz, vl = Math.hypot(vx, vz) || 1; vx /= vl; vz /= vl;
    if (i !== src) {
      const seq = this._chain(src, i);
      let at = 0;
      while (at < seq && bends < 7) {
        let good = at + 1, step = 4;
        while (good + step <= seq && w.losClear(px[a], py[a] + EAR_LIFT, pz[a], px[this._seq[good + step]], py[this._seq[good + step]] + EAR_LIFT, pz[this._seq[good + step]])) { good += step; step += 3; }
        at = Math.min(seq, good);
        const b = this._seq[at];
        let ux = px[b] - px[a], uz = pz[b] - pz[a]; const ul = Math.hypot(ux, uz);
        if (ul > 0.3) { ux /= ul; uz /= ul; turn += 0.5 * (1 - (vx * ux + vz * uz)); vx = ux; vz = uz; }
        a = b; bends++;
      }
    }
    const o = this._out;
    o.x = px[i]; o.y = py[i] + EAR_LIFT; o.z = pz[i];
    o.len = Math.hypot(o.x - this.lx, o.y - this.ly, o.z - this.lz) + (dist[src] - dist[i]) * 0.95 + Math.hypot(x - px[src], z - pz[src]);
    o.bends = turn;
    // Sound bends well around a corner in the lows and badly in the highs.
    o.gain = Math.pow(10, -(5 * Math.min(turn * 2.5, 1) + 2.3 * turn) / 20);
    o.muffle = 1 - Math.exp(-0.2 * Math.min(turn * 4, 1) - 0.42 * turn - o.len * 0.006);
    return o;
  }
  /** Writes the nodes from `to` out to `from` into _seq (index 0 = to); returns the last index. */
  _chain(from, to) {
    if (!this._seq) this._seq = new Int32Array(512);
    const p = this._ready.parent;
    let n = 0;
    for (let i = from; i >= 0 && i !== to && n < 510; i = p[i]) n++;
    let k = n;
    for (let i = from; k > 0; i = p[i]) this._seq[k--] = i;
    this._seq[0] = to;
    return n;
  }

  // ---------------------------------------------------------------------------------- what kind of place
  /** Index into SPACES for a point at about head height. Also sets `walls` (fresh calls only) and `size`. */
  space(x, y, z, fresh = false) {
    const key = (Math.imul(Math.floor(x / 1.5), 73856093) ^ Math.imul(Math.floor(y / 1.4), 19349663) ^ Math.imul(Math.floor(z / 1.5), 83492791)) | 0;
    const s = (key ^ (key >>> 11)) & 1023;
    if (!fresh && this._has[s] && this._key[s] === key) { this.size = this._big[s]; return this._kind[s]; }
    const w = this.world, h = this._h, d = this.walls;
    // Abandoned wards are bare tile and plaster: even small rooms there ring like bathrooms.
    let wood = 0, hard = this.map && (this.map.dark > 0.5 || this.map.id === 'szpital') ? 3 : 0, open = 0, sum = 0;
    for (let k = 0; k < 8; k++) {
      const hit = w.raycast(x, y, z, RX[k], 0, RZ[k], 90, h, 'sight');
      d[k] = hit ? h.t : 0;
      const t = hit ? h.t : 90;
      sum += Math.min(t, 60);
      if (t > 30) open++;
      if (hit) { if (h.mat === 'wood') wood++; else if (h.mat === 'tile' || h.mat === 'concrete' || h.mat === 'metal') hard++; }
    }
    let sky = 0, beams = 0, ceil = 0, up0 = 0, floor0 = 0, vary = 0, sag = 0;
    for (let k = 0; k < 5; k++) {
      const q = (k - 1) * 2, ox = k ? RX[q] * Math.min(1.2, (d[q] || 9) * 0.8) : 0, oz = k ? RZ[q] * Math.min(1.2, (d[q] || 9) * 0.8) : 0;
      const up = w.raycast(x + ox, y, z + oz, 0, 1, 0, 14, h, 'sight') ? h.t : 14;
      if (up > 13.9) sky++; else if (h.mat === 'wood') beams++;
      const dn = w.raycast(x + ox, y, z + oz, 0, -1, 0, 9, h, 'sight') ? h.t : 9;
      if (k === 0) { up0 = up; floor0 = dn; if (h.mat === 'tile') hard += 2; else if (h.mat === 'wood') wood++; } else {
        if (Math.abs(up - up0) > 0.45) vary++;
        if (Math.abs(dn - floor0) > 0.3) sag++;
      }
      ceil = Math.max(ceil, up);
    }
    let long = 0, narrow = 99, area = 0;
    for (let k = 0; k < 4; k++) {
      const a = (d[k] || 40) + (d[k + 4] || 40);
      if (a > long) long = a;
      if (a < narrow) narrow = a;
      area += a * a * 0.196;
    }
    let kind = ROOM;
    if (sky >= 3) kind = open >= 3 || sum / 8 > 13 ? ESTATE : YARD;
    else if (narrow < 6.5 && ((vary >= 1 && sag >= 2) || vary + sag >= 4 || (ceil + floor0 > 4.6 && narrow < 5 && long < 11))) kind = STAIR;
    else if (beams >= 3 && wood >= 3) kind = ATTIC;
    else if ((long > 9.5 && narrow < 4.4 && hard >= 3) || area > 160 || (hard >= 6 && area > 42)) kind = HALL;
    this.size = clamp01(area / 90);
    this._key[s] = key; this._has[s] = 1; this._kind[s] = kind; this._big[s] = this.size;
    return kind;
  }

  /** Is a point on the floor inside one of the map's marked volumes? */
  static within(list, x, y, z) {
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i].min, b = list[i].max;
      if (x > a[0] && x < b[0] && z > a[2] && z < b[2] && y > a[1] - 0.3 && y < b[1] + 0.3) return true;
    }
    return false;
  }
}

// =====================================================================================================
// 5. Engine
// =====================================================================================================

const FLAT = 0, NEAR = 1, FAR = 2;           // voice kinds: own body / HRTF / plain panning
const POOL = [18, 24, 12];                   // 54 voices in total
const BUS_GUN = 0, BUS_FX = 1, BUS_SELF = 2; // FX is ducked by gunfire; SELF ignores ducking and deafness
const OPEN = 21500;                          // "no filter" cutoff

// Token buckets keep floods (nine pellets on one wall, a rain of brass) from eating the voice pool.
const G_IMPACT = 0, G_SHELL = 1, G_STEP = 2, G_WHIZZ = 3, G_RIC = 4, G_HIT = 5, G_UI = 6, G_FOLEY = 7, G_ECHO = 8, G_TAIL = 9;
const GATE_RATE = [16, 9, 34, 14, 7, 14, 24, 40, 6, 7];
const GATE_BURST = [4, 4, 10, 4, 3, 5, 5, 10, 2, 3];

// Distance law. A sound has a reach: the distance at which it sinks into the room tone of a quiet moment.
// Level there and steepness on the way: a jog at 8 m has to stand beside the reload in one's own hands.
const HUSH = 0.029, FALL = 1.9, FAINT = 0.0014;
// How loud each kind of space answers, and how much of it a footstep excites.
const SPACE_LEVEL = [1.05, 0.95, 1.05, 0.85, 0.7, 0.62];
// Loudest a step gets right beside the ear, by gait.
const STEP_CAP = [0.07, 0.17, 0.42, 0.56];
// The bed under everything: the profiles above give its colour, this its presence.
const AMB_GAIN = 1.8;
const SPACE_STEP = [0.8, 1.05, 1.15, 0.7, 0.5, 0.22];
const SPACE_SHOT = [2, 1.45, 1.75, 1.5, 0.95, 0.9];

const softClip = (x) => { const a = Math.abs(x); return a <= 0.62 ? x : Math.sign(x) * (0.62 + 0.35 * Math.tanh((a - 0.62) / 0.35)); };
const lossGain = (db) => Math.pow(10, (-0.5 * db) / 20);
const lossCut = (db) => 260 + (OPEN - 260) * Math.exp(-db * 0.29);

/**
 * How far a footstep carries, in metres on concrete. One law for the ears of players and of bots.
 * speed m/s, crouch 0..1, quiet = the sneak key, mat = floor. Sprint 28, jog 20, walk 14, crouched 5, sneaking 2-3.
 */
export function stepReach(speed, crouch = 0, quiet = false, mat = 'concrete') {
  const v = speed < 2.05 ? lerp(5, 14, clamp01(speed / 2.05)) : speed < 3.5 ? lerp(14, 20, (speed - 2.05) / 1.45) : lerp(20, 28, clamp01((speed - 3.5) / 2.2));
  let r = v * (1 - 0.59 * clamp01(crouch));
  if (quiet) r = lerp(2.9, 2, clamp01(crouch)) * clamp(speed / 1.65, 0.7, 1.4);
  return r * (FLOOR_REACH[mat] || 1);
}
/** The same from the plain loudness number (0.25 .. 1) when nothing better is known. */
const LOUD_REACH = [0.25, 2, 0.285, 2.6, 0.313, 5, 0.36, 8, 0.4675, 14, 0.685, 20, 1, 28, 1.6, 31];
function loudReach(l) {
  const L = LOUD_REACH;
  if (l <= L[0]) return L[1] * Math.max(0.5, l / L[0]);
  for (let i = 2; i < L.length; i += 2) if (l <= L[i]) return lerp(L[i - 1], L[i + 1], (l - L[i - 2]) / (L[i] - L[i - 2]));
  return L[L.length - 1];
}

// Handling noises: [reach in metres, level at arm's length]
const FOLEY_REACH = {
  cloth: [5, 0.18], raise: [8, 0.26], draw: [10, 0.32], safety: [8.5, 0.28], light: [8, 0.28], pin: [11, 0.36], throw: [10, 0.32], knife: [10, 0.32],
  magSlide: [11, 0.32], magOut: [17, 0.44], magIn: [20, 0.5], magTap: [17, 0.44], shellIn: [16, 0.42], belt: [18, 0.44],
};
const FOLEY_LOUD = [22, 0.54]; // bolts, slides, pumps, covers
const SOFT = { cloth: 0.55, raise: 0.6, throw: 0.6, knife: 0.6 };

function ambientProfile(id) {
  const s = String(id).toLowerCase();
  if (AMBIENT[s]) return s;
  if (/menu|desk|biurk|lobby/.test(s)) return 'desk';
  if (/szpit|hospit|klinik|oddzia|sanator/.test(s)) return 'ward';
  if (/blokow|osiedl|estate/.test(s)) return 'estate';
  if (/yard|podw|dach|roof|park|ogr|garden|ulic|street|plac|targ|rynek|most|dziedz|las/.test(s)) return 'yard';
  if (/fabry|factory|works|hala|huta|magaz|ware|port|warszt|dock|stoczn|kotl|metro|garaz|garage|druk/.test(s)) return 'works';
  if (/strych|attic|chat|dom|house|wood|drew|stodo|barn/.test(s)) return 'attic';
  if (/kamien|biur|office|szko|school|klas|kory|hall|piwn|cellar|blok|lab|bibl|muze/.test(s)) return 'hall';
  const all = ['yard', 'hall', 'works', 'attic'];
  return all[(hash(s) >>> 0) % all.length];
}

export class AudioEngine {
  constructor(settings) {
    this.settings = settings || null;
    const v = settings && Number.isFinite(settings.volume) ? settings.volume : 0.8;
    this.volume = clamp01(v);
    /** fn(x,y,z) -> 0 (clear line) .. 1 (fully blocked). Only used while setWorld() has not been called. */
    this.occlusion = null;
    /**
     * fn(x,y,z) -> { x, y, z, gain, muffle, len? } | null: the opening an unseen sound arrives through, what the way
     * costs (gain 0..1, muffle 0..1) and its length in metres. setWorld() brings a built-in one; this overrides it.
     */
    this.route = null;
    this.prop = null;
    this.ctx = null;
    this.offline = false;
    this.failed = false;
    this.store = null;
    this.voices = [[], [], []];
    this.stats = { voices: 0, peak: 0, stolen: 0, dropped: 0, played: 0 };

    this._grace = 0; this._graceN = 0;
    this._lx = 0; this._ly = 1.6; this._lz = 0;
    this._fx = 0; this._fy = 0; this._fz = -1;
    this._indoor = 0;
    this._here = YARD; this._hereSet = -1; this._hereT = 0; this._hereSize = 0.5; this._next = -1; this._maybe = 0;
    this._walls = new Float32Array(8);
    // Where the last located sound comes from, see _path().
    this._d = 0; this._loss = 0; this._slab = 0; this._via = false;
    this._ix = 0; this._iy = 0; this._iz = 0; this._iLen = 0; this._iGain = 0; this._iMuf = 0;
    this._slots = [];
    for (let i = 0; i < 32; i++) this._slots.push({ t: -10, st: -10, x: 0, y: 0, z: 0, sy: 0, id: -1, loss: 0, slab: 0, via: false, ix: 0, iy: 0, iz: 0, len: 0, gain: 0, muf: 0 });
    this._slot = this._slots[0];
    this._tokens = new Float64Array(GATE_BURST);
    this._tokenT = 0;
    this._duckT = -1;
    this._shock = 0; this._shockT = 0;
    this._weight = 1; this._big = 0;
    this._heart = 0; this._heartT = 0;
    this._breath = 0; this._breathT = 0; this._breathIn = true;
    this._ambId = null; this._amb = null; this._ambT = 6; this._ambSerial = 0; this._stepT = -10;
    this._ringNodes = null; this._ringT = -10;
    this._foot = 1; this._ownY = 0; this._ownT = -10;
    this._tick = 0;
    this._tubes = []; this._buzz = []; this._buzzT = 0; this._lampT = 0;
  }

  /** Match clock of the lamps in seconds: the buzz of a tube stops with its light. Call every frame. */
  setLampClock(time) { this._lampT = time; }

  /** Share of the sound library that is already rendered, 0..1. */
  get progress() { return this.store && this.store.total ? this.store.done / this.store.total : 0; }

  /** Call from a user gesture (any number of times). Never throws. Resolves to true when sound is running. */
  unlock() {
    if (this.failed) return Promise.resolve(false);
    if (!this.ctx) {
      try {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) throw new Error('no WebAudio');
        this._attach(new AC({ latencyHint: 'interactive' }), false);
      } catch (e) {
        console.warn('Audio disabled:', e && e.message);
        this.failed = true; this.ctx = null;
        return Promise.resolve(false);
      }
    }
    const c = this.ctx;
    if (c.state === 'running') return Promise.resolve(true);
    if (c.state === 'closed') return Promise.resolve(false);
    // The context needs a few milliseconds to start; let the click that unlocked it still be heard.
    this._grace = performance.now() + 350; this._graceN = 0;
    try { return Promise.resolve(c.resume()).then(() => c.state === 'running', () => false); } catch { return Promise.resolve(false); }
  }

  setVolume(v) {
    if (!Number.isFinite(v)) return;
    this.volume = clamp01(v);
    if (this.ctx) this.out.gain.setTargetAtTime(this._volGain(), this.ctx.currentTime, 0.02);
  }

  setListener(x, y, z, fx, fy, fz) {
    if (!Number.isFinite(x + y + z + fx + fy + fz)) return;
    this._lx = x; this._ly = y; this._lz = z;
    this._fx = fx; this._fy = fy; this._fz = fz;
    if (this.ctx) this._applyListener();
  }

  /**
   * Gives the ears a building: walls that dull, openings that lead sound round corners, spaces that answer.
   * Call it when a map is loaded, again when its NavGrid is ready, and with null when leaving.
   */
  setWorld(world, nav = null, map = null) {
    for (let i = 0; i < this._slots.length; i++) this._slots[i].t = this._slots[i].st = -10;
    if (!world) { this.prop = null; this._tubes.length = 0; this._buzzT = 0; return; }
    if (!this.prop || this.prop.world !== world) this.prop = new Propagation(world);
    this.prop.setMap(nav, map);
    this._tubes.length = 0; this._buzzT = 0;
    const L = (map && map.lamps) || [];
    for (let i = 0; i < L.length; i++) if (L[i].kind === 'tube') this._tubes.push({ i, x: L[i].x, y: L[i].y, z: L[i].z, flicker: L[i].flicker || 0, d: 0 });
    for (const v of this._buzz) { v.tube = null; v.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05); }
    this._hereT = 0; this._next = -1; this._maybe = 2; // the first look after a load counts at once
  }

  /** The weapon in the player's hands: a heavy one sounds heavier when it is worked. Optional. */
  setWeapon(def) {
    if (!def || !(def.mass > 0)) return;
    this._weight = clamp(Math.pow(2.9 / def.mass, 0.13), 0.84, 1.16);
  }

  /** 0 = open air, 1 = closed room. Safe to call every frame. Without setWorld() this also picks the echo. */
  setIndoor(v) {
    if (!Number.isFinite(v)) return;
    this._indoor = clamp01(v);
    if (this.ctx && !this.prop) this._enter(this._indoor > 0.5 ? ROOM : YARD, 0.3);
  }

  /** Moves the listener's own echo into a space. */
  _enter(kind, size) {
    this._hereSize = size;
    if (kind === this._hereSet) return;
    const first = this._hereSet < 0;
    this._here = this._hereSet = kind;
    const t = this.ctx.currentTime;
    for (let i = 0; i < SPACES.length; i++) { if (first) this.into[i].gain.value = i === kind ? 1 : 0; else this.into[i].gain.setTargetAtTime(i === kind ? 1 : 0, t, 0.11); }
    const inside = kind < YARD, k = inside && !(this._amb && AMBIENT[this._amb.name].inside);
    this.ambLp.frequency.setTargetAtTime(k ? 1500 : 9000, t, 0.3);
    this.ambTrim.gain.setTargetAtTime(k ? 0.72 : 1, t, 0.3);
  }

  // ------------------------------------------------------------------------------------------- weapons
  /** opts: { own, suppressed, muzzle: 'none'|'suppressor'|'brake'|'comp' }. A tuned def tells its brake by its flash. */
  gunshot(def, x, y, z, opts) {
    if (!def || !def.sound || !this._ok()) return;
    const own = !!(opts && opts.own), st = this.store;
    const g = st.gunFor(def);
    if (!g) return;
    const sup = !!(opts && (opts.suppressed || opts.muzzle === 'suppressor')) && !!g.sup;
    const dev = sup ? 0 : opts && opts.muzzle ? (opts.muzzle === 'brake' ? 2 : opts.muzzle === 'comp' ? 1 : 0) : def.flash > 1.3 ? 2 : def.flash > 1.05 ? 1 : 0;
    const s = def.sound, big = calibre(def), size = big < 0.3 ? 0 : big < 0.65 ? 1 : 2;
    // Every shot differs a little in pitch, level and brightness on top of the rotating variants.
    const rate = 1 + (Math.random() - 0.5) * 0.04;
    const jit = 0.94 + Math.random() * 0.12;
    const bright = 0.82 + Math.random() * 0.18;
    const level = Math.pow(s.gain, 2.3) * jit;

    if (own) {
      this.setWeapon(def);
      const here = this._here, shut = here === ROOM || here === ATTIC ? 1 - 0.35 * this._hereSize : here < YARD ? 0.75 : here === YARD ? 0.22 : 0.08;
      const act = voiceOf(def).act[3];
      if (sup) {
        this._play(st.pick(g.sup), FLAT, BUS_GUN, 0.4 * level, rate, 0, 9, OPEN * bright, 0.34 * SPACE_SHOT[here], 0, 0, 0);
        this._play(st.pick(g.mech), FLAT, BUS_GUN, 0.2 * act * jit, 0.97 + Math.random() * 0.06, 0, 4, OPEN, 0.08, 0.06, 0, 0);
        this._duck(0.4, 0.04);
        this._blast(0.05 * shut * (0.5 + big), 0);
      } else {
        const push = dev === 2 ? 1.12 : dev === 1 ? 1.04 : 1;
        this._play(st.pick(g.near), FLAT, BUS_GUN, 1.02 * level * push, rate, 0, 10, OPEN * bright, (0.42 + 0.4 * s.tail) * SPACE_SHOT[here], 0, 0, 0);
        this._play(st.pick(g.mech), FLAT, BUS_GUN, 0.2 * act * jit, 0.97 + Math.random() * 0.06, 0.001, 4, OPEN, 0.05, 0.06, 0, 0);
        if (dev) this._play(st.pick(st.brake[size]), FLAT, BUS_GUN, (dev === 2 ? 1 : 0.4) * level, dev === 2 ? rate : rate * 1.14, 0.0004, 8, OPEN, 0.5 * SPACE_SHOT[here], 0, 0, 0);
        this._duck(1, 0.07 + 0.09 * big);
        this._slapback(g, level * push);
        this._blast(shut * (0.2 + 0.42 * big) * (dev === 2 ? 1.6 : dev === 1 ? 1.15 : 1), shut);
      }
      return;
    }

    this._path(x, y, z, 0);
    const d = this._d, loss = this._loss, via = this._via;
    if (!(d <= 260)) return; // also rejects NaN positions
    const space = this._spaceAt(x, y, z);
    const back = 0.35 + 0.65 * this._back(x, z);
    const through = lossGain(loss), cut = Math.min(lossCut(loss), OPEN * bright * Math.exp(-d / 48) * back);
    const wet = (0.24 + 0.5 * s.tail) * (1 + d * 0.03) * (space < 0 ? SPACE_SHOT[this._here] : 0.8);
    const delay = Math.min(d / 343, 0.42);
    if (sup) {
      const a = 0.4 * level * (2.2 / (2.2 + Math.max(0, d - 1.5)));
      this._play(st.pick(g.sup), NEAR, BUS_GUN, a * through, rate, delay, 6, cut, wet * 0.5, x, y, z, space);
      if (via) this._play(st.pick(g.sup), NEAR, BUS_GUN, 0.4 * level * (2.2 / (2.2 + this._iLen)) * this._iGain, rate, Math.min(this._iLen / 343, 0.5), 5, this._viaCut(), wet * 0.5, this._ix, this._iy, this._iz, space);
      if (d < 9) this._play(st.pick(g.mech), NEAR, BUS_GUN, a * 0.5 * through, rate, delay, 2, cut, 0.1, x, y, z, space);
    } else {
      const a = this._report(d) * level * (dev === 2 ? 1.15 : 1);
      const far = smoothstep(13, 42, d + loss * 0.5);
      if (far < 0.97) this._play(st.pick(g.near), NEAR, BUS_GUN, a * through * Math.sqrt(1 - far), rate, delay, 8 - d * 0.05, cut, wet, x, y, z, space);
      if (far > 0.03) this._play(st.pick(g.far), d < 70 ? NEAR : FAR, BUS_GUN, a * 1.05 * through * Math.sqrt(far), rate, delay, 6.5 - d * 0.03, cut, wet, x, y, z, space);
      if (dev && d < 40 && loss < 8) this._play(st.pick(st.brake[size]), NEAR, BUS_GUN, a * through * (dev === 2 ? 0.6 : 0.25), dev === 2 ? rate : rate * 1.14, delay, 4, cut, wet * 0.6, x, y, z, space);
      if (d < 8 && loss < 8) this._play(st.pick(g.mech), NEAR, BUS_GUN, (0.2 * jit * voiceOf(def).act[3]) / (1 + d * 0.4), rate, delay, 2, cut, 0.08, x, y, z, space);
      let loudest = a * through, len = d, gain = through, ex = x, ey = y, ez = z;
      if (via) {
        const b = this._report(this._iLen) * level * this._iGain, turned = smoothstep(10, 40, this._iLen + 14 * this._iMuf);
        this._play(st.pick(turned > 0.5 ? g.far : g.near), NEAR, BUS_GUN, b, rate, Math.min(this._iLen / 343, 0.5), 7 - this._iLen * 0.04, this._viaCut(), wet, this._ix, this._iy, this._iz, space);
        if (b > loudest) loudest = b;
        len = this._iLen; gain = this._iGain; ex = this._ix; ey = this._iy; ez = this._iz;
      }
      // The place the shot was fired in rings on, and that ringing comes out of the same door, stairwell or street.
      const where = space < 0 ? this._here : space;
      if (d > 6 && this._gate(G_TAIL)) {
        this._play(st.pick(st.tail[where][size ? 1 : 0]), NEAR, BUS_GUN, this._report(len) * level * (0.25 + 0.75 * gain) * (0.16 + 0.24 * s.tail) * (where === ESTATE ? 1.5 : 1.15), 0.97 + Math.random() * 0.06,
          Math.min(len / 343, 0.5) + 0.004, 4.5, via ? this._viaCut() * 0.8 : cut * 0.8, 0.15, ex, ey, ez);
      }
      this._duck(clamp01(loudest * 1.1 - 0.08), 0.05);
      if (d < 7 && loss < 4) this._blast((1 - d / 7) * (0.1 + 0.25 * big) * (this._here < YARD ? 1 : 0.2), 0.5);
    }
    // The bullet outruns its own report: far away the snap comes first, the boom follows.
    if (isSonic(def) && d > 12 && loss < 9) {
      const c = 0.4 * s.crack * smoothstep(12, 30, d) * (12 / (12 + d * 0.5)) * through;
      this._play(st.pick(st.crack[size]), NEAR, BUS_GUN, c, 0.94 + Math.random() * 0.12, d / def.velocity, 4, cut * 1.3, 0.35, x, y, z);
    }
  }

  /** Level of somebody else's shot over open distance. */
  _report(d) { return 0.95 * (8 / (8 + Math.max(0, d - 2) * 0.72)); }
  _viaCut() { return clamp(OPEN * Math.exp(-this._iLen / 60) * Math.pow(0.05, this._iMuf), 420, OPEN); }

  /** Own shot coming back from the end of the corridor or the block of flats across the grass, from where it stands. */
  _slapback(g, level) {
    if (!this.prop || !this._gate(G_ECHO)) return;
    const w = this._walls, open = this._here >= YARD;
    let first = -1;
    for (let n = 0; n < (open ? 2 : 1); n++) {
      let best = -1, bd = 0;
      for (let k = 0; k < 8; k++) {
        const d = w[k];
        if (d < (open ? 14 : 8) || d > 90 || (first >= 0 && Math.abs(((k - first + 12) & 7) - 4) < 2)) continue;
        if (best < 0 || (open ? d < bd : d > bd)) { best = k; bd = d; }
      }
      if (best < 0) return;
      first = best;
      const a = level * (open ? 0.5 : 0.3) * (16 / (16 + 2 * bd));
      this._play(this.store.pick(g.far), NEAR, BUS_GUN, a, 0.96 + Math.random() * 0.05, (2 * bd) / 343, 4 - n, 3600 * Math.exp(-bd / 70), 0.5, this._lx + RX[best] * bd, this._ly + 2, this._lz + RZ[best] * bd);
    }
  }

  /**
   * Pressure on the ears. The world goes dull for a moment and a faint ring stays, more in small rooms and with a
   * brake, hardly anything with a suppressor. Adds up over a burst and wears off within a few seconds.
   */
  _blast(amount, ringing) {
    const t = this.ctx.currentTime;
    this._shock = Math.min(1, this._shock * Math.exp(-(t - this._shockT) / 1.5) + amount * (1 - 0.55 * this._shock));
    this._shockT = t;
    const k = this._shock;
    if (k < 0.04) return;
    const f = this.dull.gain, hold = 0.08 + 0.12 * k, tau = 0.16 + 0.2 * k;
    f.cancelScheduledValues(t);
    f.setTargetAtTime(-17 * k, t, 0.008);
    f.setTargetAtTime(0, t + hold, tau);
    if (!(ringing > 0.3) || k < 0.22) return;
    const g = this.tinGain.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0.0075 * (k - 0.15) * ringing, t + 0.05, 0.05);
    g.setTargetAtTime(0, t + 0.3 + 0.5 * k, 0.5 + 0.9 * k);
  }

  dry() {
    if (!this._ok()) return;
    this._play(this.store.pick(this.store.dry), FLAT, BUS_SELF, 0.3, (0.96 + Math.random() * 0.08) * this._weight, 0, 5, OPEN, 0.05, 0.05, 0, 0);
  }

  /** Weapon handling and clothing. pos = {x,y,z} (or [x,y,z]) for somebody else, null for the player. */
  foley(name, vol = 1, pos = null) {
    if (!this._ok() || !(vol > 0)) return;
    const bank = this.store.foley[name];
    if (!bank || !this._gate(G_FOLEY)) return;
    const rate = 0.965 + Math.random() * 0.07;
    const v = Math.min(vol, 2) * (0.92 + Math.random() * 0.16);
    if (pos) {
      const arr = pos.length === 3;
      const x = arr ? pos[0] : pos.x, y = arr ? pos[1] : pos.y, z = arr ? pos[2] : pos.z;
      const f = FOLEY_REACH[name] || FOLEY_LOUD, reach = f[0] * Math.pow(v, 0.7), cap = f[1] * v;
      this._spatial(bank, x, y, z, reach, cap, 0.4, 2.5, rate, 0);
      // Somebody else's pump or bolt is one event for the game but two for the ear.
      const back = name === 'pumpBack' ? 'pumpForward' : name === 'boltBack' ? 'boltForward' : '';
      if (back) this._spatial(this.store.foley[back], x, y, z, reach, cap, 0.4, 2.5, rate, back === 'pumpForward' ? 0.21 : 0.42);
    } else {
      this._play(this.store.pick(bank), FLAT, BUS_FX, 0.32 * v * (SOFT[name] || 1), rate * (name === 'cloth' ? 1 : this._weight), 0, 5, OPEN, 0.18, (Math.random() - 0.5) * 0.12, 0, 0);
    }
  }

  // ------------------------------------------------------------------------------------------- movement
  /**
   * One foot meets the floor at x,y,z. loudness 0.25 (sneaking) .. 1 (sprinting). info, when given, is exact and may
   * be one reused object: { reach: metres from stepReach(), gait: 0 sneak | 1 crouch | 2 walk | 3 run, id: who }.
   * Climbing stairs is recognised by itself; puddles and broken glass come from map.wet and map.shards.
   */
  footstep(mat, x, y, z, loudness = 0.6, own = false, info = null) {
    if (!this._ok() || !(loudness > 0.01) || !this._gate(G_STEP)) return;
    const st = this.store, m = this._mat(mat), l = Math.min(loudness, 1.6);
    const given = !!info && info.reach > 0;
    let reach = given ? info.reach : loudReach(l) * FLOOR_REACH[m];
    const gait = info && info.gait >= 0 ? info.gait | 0 : reach < 3.6 ? SNEAK : reach < 9.5 ? CROUCH : reach < 17 ? WALK : RUN;
    const bank = (gait === RUN ? st.stepRun : gait === WALK ? st.stepWalk : st.stepSoft)[m];
    const rate = (gait === RUN ? 0.95 : 0.97) + Math.random() * 0.08;
    const map = this.prop && this.prop.map;
    const wet = !!map && Propagation.within(map.wet, x, y, z), shards = m === 'glass' || (!!map && Propagation.within(map.shards, x, y, z));
    const now = this.ctx.currentTime;

    if (own) {
      // Your own feet are felt more than heard: low, dull, inside the head, and far below anybody else's.
      this._foot = -this._foot;
      const dy = now - this._ownT < 1.2 ? Math.abs(y - this._ownY) : 0;
      this._ownY = y; this._ownT = now;
      const g = gait === RUN ? 0.047 + 0.03 * clamp01((reach - 19) / 11) : gait === WALK ? 0.03 + 0.016 * clamp01((reach - 8) / 12) : gait === CROUCH ? 0.022 : 0.012;
      this._play(st.pick(bank), FLAT, BUS_FX, g, rate * 0.93, 0, 3, gait === RUN ? 2800 : 2300, 0.5 * SPACE_STEP[this._here], this._foot * 0.1, 0, 0);
      if (gait >= WALK) this._play(st.pick(gait === RUN ? st.gear : st.foley.cloth), FLAT, BUS_FX, gait === RUN ? 0.036 : 0.018, 0.9 + Math.random() * 0.2, 0.01, 0.6, 4200, 0, -this._foot * 0.12, 0, 0);
      if (wet) this._play(st.pick(st.wet), FLAT, BUS_FX, g * 0.8, rate, 0, 2, 5200, 0.2, this._foot * 0.1, 0, 0);
      if (shards) this._play(st.pick(st.shards), FLAT, BUS_FX, g * 1.2 + 0.02, rate, 0, 2, 9000, 0.25, this._foot * 0.1, 0, 0);
      if (dy > 0.09 && dy < 0.8) this._play(st.pick(st.stair), FLAT, BUS_FX, g * 0.6, rate * 0.95, 0, 1, 2400, 0.4, this._foot * 0.1, 0, 0);
      return;
    }

    const dx = x - this._lx, dz = z - this._lz, d = Math.hypot(dx, y - this._ly, dz);
    if (shards) reach = Math.max(reach * 1.25, 9); else if (wet) reach = Math.max(reach * 1.12, 5);
    if (!(d < reach * 1.35)) return; // the way round is never shorter than the straight line
    this._path(x, y, z, 0.7, given && info.id >= 0 ? info.id : -1);
    const cap = STEP_CAP[gait], s = this._slot, climb = now - s.st < 1.2 ? Math.abs(y - s.sy) : 0;
    s.sy = y; s.st = now;
    if (d < reach) this._stepT = now;
    const b = st.pick(bank), prio = 5.5;
    if (this._slab) {
      // Through a floor only the weight arrives: a dull knock right overhead, less from underneath.
      const above = this._slab > 0, r = reach * (above ? 0.42 : 0.3), a = this._law(d, r, Math.min(0.34, cap)) * (this._loss > 24 ? 0.5 : 1);
      this._play(st.pick(st.slab), NEAR, BUS_FX, a, rate * (gait === RUN ? 1 : 1.08) * (above ? 1 : 0.86), 0, prio, above ? 1500 : 520, 0.4 * SPACE_STEP[this._here], x, y, z);
    } else this._emit(b, x, y, z, reach, cap, SPACE_STEP, prio, rate, 0, false);
    if (this._via) this._emit(b, x, y, z, reach, cap, SPACE_STEP, prio - 0.5, rate, 0, true);
    if (this._slab) return;
    const near = this._loss < 9 || this._via;
    if (shards && near) this._emitBoth(st.pick(st.shards), x, y, z, reach * 0.95, 0.4, 4, rate);
    if (wet && near) this._emitBoth(st.pick(st.wet), x, y, z, reach * 0.85, 0.34, 4, rate);
    if (climb > 0.09 && climb < 0.8 && near) this._emitBoth(st.pick(st.stair), x, y, z, reach * 0.8, 0.26, 3, rate * (gait === RUN ? 1 : 0.94));
    // Webbing, magazines and sleeves, only when somebody is really close.
    if (d < 9 && this._loss < 6) {
      if (gait >= WALK) this._emit(st.pick(st.gear), x, y + 1.1, z, gait === RUN ? 9 : 5.5, 0.17, null, 1.5, 0.93 + Math.random() * 0.14, 0.02, false);
      else if (d < 3) this._emit(st.pick(st.foley.cloth), x, y + 0.9, z, gait === CROUCH ? 3 : 2, 0.05, null, 1, 0.9 + Math.random() * 0.2, 0.02, false);
    }
  }

  /** Coming down from a jump or a ledge, v = speed at the ground in m/s. */
  land(mat, x, y, z, v = 4) {
    if (!this._ok() || !this._gate(G_STEP)) return;
    const k = clamp((Number.isFinite(v) ? Math.abs(v) : 4) / 7, 0.18, 1.35), m = this._mat(mat);
    const d = Math.hypot(x - this._lx, y - this._ly, z - this._lz), rate = 1.06 - 0.1 * k + Math.random() * 0.04;
    if (d > 2.1 && this.prop) {
      this._path(x, y, z, 0.7);
      if (this._slab) this._play(this.store.pick(this.store.slab), NEAR, BUS_FX, this._law(d, (9 + 9 * k) * (this._slab > 0 ? 1 : 0.7), 0.4), 0.86, 0, 6, 900, 0.6, x, y, z);
    }
    const own = d < 2.1 && Math.hypot(x - this._lx, z - this._lz) < 0.3;
    this._spatial(this.store.land[m], x, y, z, (13 + 17 * k) * FLOOR_REACH[m], own ? 0.15 + 0.18 * k : 0.36 + 0.24 * k, 0.6, 5, rate, 0, 0.7);
    if (m === 'glass' || (this.prop && this.prop.map && Propagation.within(this.prop.map.shards, x, y, z))) this._spatial(this.store.shards, x, y, z, 26, 0.36, 0.5, 4, 0.92, 0, 0.7);
  }

  bodyFall(x, y, z) {
    if (!this._ok()) return;
    this._spatial(this.store.fall, x, y, z, 28, 0.62, 0.55, 5, 0.95 + Math.random() * 0.1, 0, 0.7);
  }

  bodyHit(x, y, z, head) {
    if (!this._ok() || !this._gate(G_HIT)) return;
    this._spatial(head ? this.store.hitHead : this.store.hitBody, x, y, z, 34, head ? 0.62 : 0.56, 0.35, 5.5, 0.94 + Math.random() * 0.12, 0);
    this._spatial(this.store.paint, x, y, z, 26, 0.34, 0.3, 3.5, 0.98 + Math.random() * 0.14, 0.002);
  }

  // ------------------------------------------------------------------------------------------- bullets
  /** A ball of paint arrives: the wall answers with its own voice, the paint with a wet slap. */
  impact(mat, x, y, z, big = false) {
    if (!this._ok() || !this._gate(G_IMPACT)) return;
    this._spatial(this.store.impact[this._mat(mat)], x, y, z, 40, 0.42, 0.5, 3.5, 0.9 + Math.random() * 0.2, 0);
    this._spatial(big ? this.store.paintBig : this.store.paint, x, y, z, 32, 0.46, 0.45, 3.6, 0.93 + Math.random() * 0.16, 0.0015);
  }

  ricochet(x, y, z) {
    if (!this._ok() || !this._gate(G_RIC)) return;
    this._spatial(this.store.ric, x, y, z, 34, 0.36, 0.6, 3, 0.86 + Math.random() * 0.3, 0.004);
  }

  whizz(x, y, z) {
    if (!this._ok() || !this._gate(G_WHIZZ)) return;
    this._spatial(this.store.snap, x, y, z, 26, 0.6, 0.3, 6, 0.92 + Math.random() * 0.18, 0);
  }

  /** One call plays the whole tumble of a spent case; kind: 'pistol' | 'rifle' | 'shotgun'. */
  shell(mat, x, y, z, kind = 'rifle') {
    if (!this._ok() || !this._gate(G_SHELL)) return;
    const set = this.store.shell[SHELL_SURF[this._mat(mat)]];
    this._spatial(set[kind] || set.rifle, x, y, z, 13, 0.2, 0.55, 1, 0.92 + Math.random() * 0.16, 0);
  }

  // ------------------------------------------------------------------------------------------- grenades
  explosion(x, y, z) { if (this._ok()) this._boom(this.store.boom, x, y, z, 3.4, 8, 0.5, 2); }
  flashbang(x, y, z) { if (this._ok()) this._boom(this.store.flash, x, y, z, 1.6, 6, 0.35, 1); }

  _boom(bank, x, y, z, level, ref, hold, size) {
    this._path(x, y, z, 0.5);
    const d = this._d, loss = this._loss, space = this._spaceAt(x, y + 1, z), st = this.store;
    if (!(d < 400)) return;
    const b = st.pick(bank), rate = 0.95 + Math.random() * 0.09, wet = 0.6 * (1 + d * 0.03) * (space < 0 ? SPACE_SHOT[this._here] : 0.8);
    const at = (len) => level * (ref / (ref + Math.max(0, len - 3) * 0.62));
    this._play(b, NEAR, BUS_GUN, at(d) * Math.pow(10, (-0.35 * loss) / 20), rate, Math.min(d / 343, 0.42), 12, Math.min(lossCut(loss * 0.8), OPEN * Math.exp(-d / 60)), wet, x, y, z, space);
    let ex = x, ey = y, ez = z, len = d, cut = 3200;
    if (this._via) {
      ex = this._ix; ey = this._iy; ez = this._iz; len = this._iLen; cut = this._viaCut();
      this._play(b, NEAR, BUS_GUN, at(len) * this._iGain, rate, Math.min(len / 343, 0.5), 11, cut, wet, ex, ey, ez, space);
    }
    this._play(st.pick(st.tail[space < 0 ? this._here : space][1]), NEAR, BUS_GUN, at(len) * 0.32, 0.86, Math.min(len / 343, 0.5) + 0.006, 6, cut * 0.8, 0.1, ex, ey, ez);
    this._duck(clamp01(1.25 - d / 60), hold);
    if (size > 1) this._blast(clamp01(1.1 - d / 16) * (loss > 6 ? 0.3 : 0.9), 0.6);
  }

  smoke(x, y, z) {
    if (!this._ok()) return;
    this._spatial(this.store.smoke, x, y, z, 28, 0.55, 0.4, 4, 0.97 + Math.random() * 0.06, 0, 0.6);
  }

  /** Tinnitus: a thin ringing while the world goes dull, both recovering over a few seconds. */
  ring(intensity) {
    const k = clamp01(intensity);
    if (!(k > 0.02) || !this._ok()) return;
    const c = this.ctx, t = c.currentTime;
    if (t - this._ringT < 0.12 && !this.offline) return;
    this._ringT = t;
    const hold = 0.25 + 1.1 * k, tail = 1.2 + 3.6 * k;
    const f = this.deaf.frequency, g = this.deafGain.gain;
    f.cancelScheduledValues(t); g.cancelScheduledValues(t);
    f.setValueAtTime(lerp(6000, 420, k), t + 0.02);
    f.setValueAtTime(lerp(6000, 420, k), t + hold);
    f.exponentialRampToValueAtTime(22000, t + hold + tail);
    g.setTargetAtTime(lerp(0.85, 0.22, k), t, 0.012);
    g.setTargetAtTime(1, t + hold, tail * 0.32);

    if (this._ringNodes) {
      const old = this._ringNodes;
      old.g.gain.cancelScheduledValues(t);
      old.g.gain.setTargetAtTime(0, t, 0.03);
      for (let i = 0; i < old.o.length; i++) { try { old.o[i].stop(t + 0.3); } catch { /* finished on its own */ } }
    }
    const out = c.createGain(), osc = [];
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(0.034 * (0.35 + 0.65 * k), t + 0.05);
    out.gain.setValueAtTime(0.034 * (0.35 + 0.65 * k), t + hold);
    out.gain.setTargetAtTime(0, t + hold, tail * 0.3);
    out.connect(this.bus[BUS_SELF]);
    const fr = [5870, 5893, 3911], am = [1, 0.7, 0.35];
    for (let i = 0; i < 3; i++) {
      const o = c.createOscillator(), a = c.createGain();
      o.frequency.value = fr[i]; a.gain.value = am[i];
      o.connect(a); a.connect(out);
      o.start(t); o.stop(t + hold + tail * 1.9);
      osc.push(o);
    }
    this._ringNodes = { g: out, o: osc };
  }

  // ------------------------------------------------------------------------------------------- own body
  /** 0..1, may be called every frame; beats are scheduled by update(). */
  heartbeat(level) { this._heart = Number.isFinite(level) ? clamp01(level) : 0; }
  /** 0..1 exhaustion/stress, may be called every frame. */
  breathing(level) { this._breath = Number.isFinite(level) ? clamp01(level) : 0; }

  hitmark(kill) {
    if (!this._ok() || !this._gate(G_UI)) return;
    this._play(this.store.pick(kill ? this.store.ui.kill : this.store.ui.hit), FLAT, BUS_SELF, kill ? 0.42 : 0.33, 0.97 + Math.random() * 0.06, 0, 7, OPEN, 0, 0, 0, 0);
  }

  // ------------------------------------------------------------------------------------------- interface
  ui(name) {
    if (!this._ok() || !this._gate(G_UI)) return;
    const bank = this.store.ui[name] || this.store.ui.click;
    const g = bank === this.store.ui.hover || bank === this.store.ui.slider ? 0.1 : 0.26;
    this._play(this.store.pick(bank), FLAT, BUS_SELF, g, 0.95 + Math.random() * 0.1, 0, 6, OPEN, 0, 0, 0, 0);
  }

  jingle(name) {
    if (!this._ok()) return;
    const bank = this.store.jingle[name] || this.store.jingle.round;
    const play = (b) => { if (this._ok()) this._play(b, FLAT, BUS_SELF, 0.3, 1, 0, 9, OPEN, 0, 0, 0, 0); };
    if (bank.bufs[0] || this.offline) play(this.store.get(bank, 0));
    else this.store.request([`${bank.key}/0`], true, play); // too long to render on the spot
  }

  /** Background for a map id ('menu' for the title screen, null for silence). */
  ambience(mapId) {
    this._ambId = mapId || null;
    if (!this.ctx) return; // remembered, starts on unlock
    const name = mapId ? ambientProfile(mapId) : null;
    if (this._amb && this._amb.name === name) return;
    const serial = ++this._ambSerial, c = this.ctx;
    if (this._amb) {
      const a = this._amb;
      a.g.gain.setTargetAtTime(0, c.currentTime, 0.35);
      try { a.src.stop(c.currentTime + 2.2); } catch { /* never started */ }
      this._amb = null;
    }
    if (!name) return;
    const begin = (b) => {
      if (serial !== this._ambSerial || this.ctx !== c || c.state === 'closed') return;
      const src = c.createBufferSource(), g = c.createGain();
      src.buffer = b; src.loop = true;
      g.gain.setValueAtTime(0, c.currentTime);
      g.gain.setTargetAtTime(AMB_GAIN * AMBIENT[name].level / 0.32, c.currentTime, 0.8);
      src.connect(g); g.connect(this.ambTrim);
      src.start(c.currentTime, this.offline ? 0 : Math.random() * AMB_LEN);
      this._amb = { name, src, g };
      this._ambT = 3 + Math.random() * 4;
    };
    const bank = this.store.amb[name];
    if (bank.bufs[0] || this.offline) begin(this.store.get(bank, 0));
    else this.store.request([`${bank.key}/0`], true, begin);
  }

  // ------------------------------------------------------------------------------------------- per frame
  update(dt) {
    if (!this.ctx || !(dt > 0)) return;
    const P = this.prop;
    if (P) P.update(this._lx, this._ly, this._lz, dt);
    if (!this._ok()) return;
    const st = this.store;
    if (P && (this._hereT -= dt) <= 0) {
      this._hereT = 0.14;
      const kind = P.space(this._lx, this._ly, this._lz, true);
      this._walls.set(P.walls);
      // A new space has to hold for a few looks, so an odd corner or a doorway does not make the echo flutter.
      if (kind === this._here) this._maybe = 0;
      else if (kind !== this._next && this._next >= 0) { this._next = kind; this._maybe = 1; }
      else { this._next = kind; if (++this._maybe >= 3) { this._maybe = 0; this._enter(kind, P.size); } }
    }

    if (this._heart > 0.02) {
      this._heartT -= dt;
      if (this._heartT <= 0) {
        this._heartT = 60 / lerp(64, 138, this._heart);
        this._play(st.pick(st.heart), FLAT, BUS_SELF, 0.27 * this._heart, 0.96 + 0.1 * this._heart, 0, 3, OPEN, 0, 0, 0, 0);
      }
    } else this._heartT = 0;

    if (this._breath > 0.03) {
      this._breathT -= dt;
      if (this._breathT <= 0) {
        const l = this._breath, rate = lerp(0.82, 1.42, l) * (0.96 + Math.random() * 0.08);
        const b = st.pick(this._breathIn ? st.breathIn : st.breathOut);
        this._play(b, FLAT, BUS_SELF, (this._breathIn ? 0.05 : 0.07) * Math.pow(l, 1.4), rate, 0, 3, lerp(2400, 6000, l), 0, 0, 0, 0);
        this._breathT = b.duration / rate + (this._breathIn ? 0.05 : lerp(0.9, 0.05, l));
        this._breathIn = !this._breathIn;
      }
    } else { this._breathT = 0; this._breathIn = true; }

    if (this._amb) {
      this._ambT -= dt;
      if (this._ambT <= 0) {
        // The building never speaks while somebody can be heard walking: nothing here may pass for a step.
        if (this.ctx.currentTime - this._stepT < 2.5) this._ambT = 1.5;
        else {
          const p = AMBIENT[this._amb.name], a = Math.random() * TAU, d = 14 + Math.random() * 14;
          this._ambT = lerp(p.gap[0], p.gap[1], Math.random());
          const ev = st.event[p.events[(Math.random() * p.events.length) | 0]];
          this._play(st.pick(ev), FAR, BUS_FX, 0.05 + Math.random() * 0.05, 0.9 + Math.random() * 0.2, 0, 0.3, p.inside ? 3000 : 6000, 1.3,
            this._lx + Math.cos(a) * d, this._ly + 1 + Math.random() * 4, this._lz + Math.sin(a) * d);
        }
      }
    }

    if (this._tubes.length || this._buzz.length) this._hum(dt);

    // Remember where each sounding panner points as the player turns (see _play).
    const now = this.ctx.currentTime;
    for (let k = NEAR; k <= FAR; k++) {
      const p = this.voices[k];
      for (let i = 0; i < p.length; i++) if (p[i].end > now) p[i].az = this._azimuth(p[i].x, p[i].z);
    }
    if ((++this._tick & 15) === 0) this.stats.voices = this.activeVoices();
  }

  /** Fluorescent tubes: the three closest ones buzz while they burn and tick when they catch or drop out. */
  _hum(dt) {
    const c = this.ctx, now = c.currentTime, V = this._buzz, T = this._tubes;
    if (!V.length) {
      const n = c.sampleRate, hum = c.createBuffer(1, n, n), tick = c.createBuffer(1, Math.round(n * 0.05), n), a = hum.getChannelData(0), b = tick.getChannelData(0);
      const ph = []; for (let h = 1; h <= 22; h++) ph.push(Math.random() * TAU);
      for (let i = 0; i < n; i++) {
        const t = i / n; let s = 0;
        // Twice the mains frequency and a comb of thin overtones: the choke rattles.
        for (let h = 1; h <= 22; h++) s += Math.sin(TAU * 100 * h * t + ph[h - 1]) * (h === 1 ? 0.55 : (h & 1 ? 0.5 : 0.8) / Math.pow(h, 0.62));
        a[i] = (s * 0.16 + (Math.random() * 2 - 1) * 0.10 * Math.abs(Math.sin(TAU * 50 * t))) * 0.8;
      }
      for (let i = 0; i < b.length; i++) {
        const t = i / n;
        b[i] = 0.6 * Math.sin(TAU * 3150 * t) * Math.exp(-t * 170) + 0.35 * Math.sin(TAU * 5270 * t) * Math.exp(-t * 240) + 0.4 * (Math.random() * 2 - 1) * Math.exp(-t * 900);
      }
      for (let k = 0; k < 3; k++) {
        const src = c.createBufferSource(), g = c.createGain(), all = c.createGain(), lp = c.createBiquadFilter(), pan = this._makePanner(NEAR), send = c.createGain();
        src.buffer = hum; src.loop = true; src.playbackRate.value = 0.997 + k * 0.003; g.gain.value = 0; all.gain.value = 0; send.gain.value = 0.3; lp.type = 'lowpass'; lp.frequency.value = 9000;
        src.connect(g); g.connect(all); all.connect(lp); lp.connect(pan); lp.connect(send); send.connect(this.rev); pan.connect(this.bus[BUS_FX]);
        src.start(now, k * 0.31);
        V.push({ g, all, lp, pan, tick, tube: null, level: -1, vol: 0, tickT: 0 });
      }
    }
    if ((this._buzzT -= dt) <= 0) {
      this._buzzT = 0.25;
      for (let i = 0; i < T.length; i++) T[i].d = Math.hypot(T[i].x - this._lx, (T[i].y - this._ly) * 1.6, T[i].z - this._lz);
      for (let k = 0; k < V.length; k++) {
        const v = V[k];
        // A voice keeps its tube until another one is clearly closer.
        let best = v.tube && T.includes(v.tube) && v.tube.d < 12 ? v.tube : null, near = best ? best.d * 0.8 - 0.3 : 11;
        for (let i = 0; i < T.length; i++) {
          if (T[i].d >= near) continue;
          let taken = false;
          for (let q = 0; q < V.length; q++) if (q !== k && V[q].tube === T[i]) taken = true;
          if (!taken) { best = T[i]; near = T[i].d; }
        }
        if (best !== v.tube) { v.tube = best; v.level = -1; }
        let vol = 0;
        if (best) {
          this._path(best.x, best.y, best.z, 0);
          const straight = this._law(this._d, 7, 0.028) * lossGain(this._loss), round = this._via ? this._law(this._iLen, 7, 0.028) * this._iGain : 0, p = v.pan;
          vol = Math.max(straight, round);
          const x = round > straight ? this._ix : best.x, y = round > straight ? this._iy : best.y, z = round > straight ? this._iz : best.z;
          if (p.positionX) { p.positionX.setTargetAtTime(x, now, 0.06); p.positionY.setTargetAtTime(y, now, 0.06); p.positionZ.setTargetAtTime(z, now, 0.06); } else p.setPosition(x, y, z);
          v.lp.frequency.setTargetAtTime(round > straight ? this._viaCut() : Math.min(9000, lossCut(this._loss)), now, 0.08);
        }
        if (Math.abs(vol - v.vol) > 0.0002 || vol === 0) { v.vol = vol; v.all.gain.setTargetAtTime(vol, now, 0.1); }
      }
    }
    for (let k = 0; k < V.length; k++) {
      const v = V[k];
      if (!v.tube) continue;
      const l = lampLevel(v.tube.i, v.tube.flicker, this._lampT), was = v.level;
      v.tickT -= dt;
      if (Math.abs(l - was) < 0.05) continue;
      v.level = l;
      v.g.gain.setTargetAtTime(l < 0.08 ? 0 : 0.35 + 0.65 * l, now, 0.006);
      if (was >= 0 && v.vol > 0.0008 && v.tickT <= 0 && (l > 0.4) !== (was > 0.4)) {
        v.tickT = 0.07;
        const s = c.createBufferSource(), a = c.createGain();
        s.buffer = v.tick; s.playbackRate.value = (l > was ? 1 : 0.72) * (0.94 + Math.random() * 0.12); a.gain.value = l > was ? 2.2 : 1.5;
        s.connect(a); a.connect(v.all); s.start(now);
      }
    }
  }

  /** Voices sounding right now (at most 54). */
  activeVoices() {
    if (!this.ctx) return 0;
    const now = this.ctx.currentTime;
    let n = 0;
    for (let k = 0; k < 3; k++) { const p = this.voices[k]; for (let i = 0; i < p.length; i++) if (p[i].end > now) n++; }
    if (n > this.stats.peak) this.stats.peak = n;
    return n;
  }

  // ------------------------------------------------------------------------------------------- internals
  _volGain() { return Math.pow(this.volume, 1.6); }

  /** Builds the mixing graph on any BaseAudioContext. With offline = true everything renders synchronously. */
  _attach(ctx, offline) {
    this.ctx = ctx; this.offline = offline;
    this.store = storeFor(ctx.sampleRate);
    const gain = (v, to) => { const g = ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };

    // Master: glue compressor as limiter, then a soft clipper that can never exceed 0.97.
    this.out = gain(this._volGain(), ctx.destination);
    const clip = ctx.createWaveShaper(), N = 4097, curve = new Float32Array(N), SPAN = 4;
    for (let i = 0; i < N; i++) curve[i] = softClip(((i / (N - 1)) * 2 - 1) * SPAN);
    clip.curve = curve;
    clip.connect(this.out);
    const pre = gain(1 / SPAN, clip);
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -8; lim.knee.value = 6; lim.ratio.value = 4.5; lim.attack.value = 0.0015; lim.release.value = 0.09;
    lim.connect(pre);
    this.limiter = lim;
    this.master = gain(0.8, lim);

    // World bus goes through the deafness filter, the player's own body and the UI do not. The dullness after own
    // shots only covers the rest of the world: guns and echoes keep their edge.
    this.deafGain = gain(1, this.master);
    this.deaf = ctx.createBiquadFilter();
    this.deaf.type = 'lowpass'; this.deaf.frequency.value = 22000; this.deaf.Q.value = 0.3;
    this.deaf.connect(this.deafGain);
    this.dull = ctx.createBiquadFilter();
    this.dull.type = 'highshelf'; this.dull.frequency.value = 1500; this.dull.gain.value = 0;
    this.dull.connect(this.deaf);
    this.duck = gain(1, this.dull);
    this.bus = [gain(1, this.deaf), gain(1, this.duck), gain(1, this.master)];

    // The ring that own shots leave behind: always running, almost always at zero.
    this.tinGain = gain(0, this.master);
    for (let i = 0; i < 2; i++) { const o = ctx.createOscillator(); o.frequency.value = i ? 6130 : 5210; o.connect(this.tinGain); o.start(); }

    // One convolver per kind of space. `rev` is the listener's own surroundings and fades from one to the next;
    // a sound made in another kind of space feeds that one directly.
    this.rev = gain(1, null);
    this.into = []; this.room = [];
    for (let i = 0; i < SPACES.length; i++) {
      const c = ctx.createConvolver(), room = gain(1, c), bank = this.store.ir[SPACES[i]];
      c.normalize = false;
      c.connect(gain(SPACE_LEVEL[i], this.deaf));
      const to = gain(0, room);
      this.rev.connect(to);
      this.into.push(to); this.room.push(room);
      if (offline) c.buffer = this.store.get(bank, 0);
      else if (bank.bufs[0]) c.buffer = bank.bufs[0];
      else this.store.request([`${bank.key}/0`], true, (b) => { try { c.buffer = b; } catch { /* context closed meanwhile */ } });
    }

    this.ambLp = ctx.createBiquadFilter();
    this.ambLp.type = 'lowpass'; this.ambLp.frequency.value = 9000; this.ambLp.Q.value = 0.3;
    this.ambLp.connect(this.duck);
    this.ambTrim = gain(1, this.ambLp);

    this.voices = [[], [], []];
    for (let k = 0; k < 3; k++) for (let i = 0; i < POOL[k]; i++) this.voices[k].push(this._makeVoice(k));

    const L = ctx.listener;
    if (L.positionX) {
      const ps = [L.positionX, L.positionY, L.positionZ, L.forwardX, L.forwardY, L.forwardZ, L.upX, L.upY, L.upZ];
      for (let i = 0; i < ps.length; i++) { try { ps[i].automationRate = 'k-rate'; } catch { /* fixed rate */ } }
    }
    this._applyListener();
    this._hereSet = -1; this._hereT = 0;
    this._enter(this.prop ? this.prop.space(this._lx, this._ly, this._lz) : this._indoor > 0.5 ? ROOM : YARD, 0.3);
    if (this.prop) { this._walls.set(this.prop.walls); this._hereSize = this.prop.size; }
    this._tokenT = 0;
    if (!offline) {
      this.store.start(this.settings && this.settings.loadout);
      if (this._ambId) { const id = this._ambId; this._ambId = null; this.ambience(id); }
    }
  }

  _makeVoice(kind) {
    const c = this.ctx;
    const amp = c.createGain(), lp = c.createBiquadFilter(), send = c.createGain();
    amp.gain.value = 0; lp.type = 'lowpass'; lp.frequency.value = OPEN; lp.Q.value = 0.4; send.gain.value = 0;
    const pan = kind === FLAT ? (c.createStereoPanner ? c.createStereoPanner() : c.createGain()) : this._makePanner(kind);
    let ear = null, tail = lp;
    if (kind === NEAR) {
      // The outer ear lifts the band around 7 kHz for sounds from above and loses it from below and from behind.
      ear = c.createBiquadFilter();
      ear.type = 'peaking'; ear.frequency.value = 7200; ear.Q.value = 1.1; ear.gain.value = 0;
      lp.connect(ear); tail = ear;
    }
    amp.connect(lp); tail.connect(pan); lp.connect(send); send.connect(this.rev);
    pan.connect(this.bus[BUS_FX]);
    // az: direction the panner last settled on, relative to the view. used: false until it has been aimed once.
    return { kind, amp, lp, ear, tail, pan, send, into: -1, src: null, bus: BUS_FX, end: 0, dur: 1, val: 0, g: 0, x: 0, y: 0, z: 0, az: 0, used: false };
  }

  _makePanner(kind) {
    const pan = this.ctx.createPanner();
    pan.panningModel = kind === NEAR ? 'HRTF' : 'equalpower';
    pan.distanceModel = 'linear'; pan.rolloffFactor = 0; // distance is handled per sound, see _law()
    return pan;
  }

  /** Angle of a point around the listener, relative to where he looks. */
  _azimuth(x, z) { return Math.atan2(x - this._lx, z - this._lz) - Math.atan2(this._fx, this._fz); }

  _ok() {
    const c = this.ctx;
    if (!c) return false;
    if (this.offline || c.state === 'running') return true;
    return this._graceN < 4 && this._grace > performance.now() && ++this._graceN > 0;
  }

  _mat(m) { return STEP[m] ? m : MAT_ALIAS[m] || 'concrete'; }

  _gate(i) {
    const now = this.ctx.currentTime, tk = this._tokens;
    const dt = now - this._tokenT;
    if (dt > 0) {
      for (let k = 0; k < tk.length; k++) { const v = tk[k] + dt * GATE_RATE[k]; tk[k] = v > GATE_BURST[k] ? GATE_BURST[k] : v; }
      this._tokenT = now;
    }
    if (tk[i] < 1) return false;
    tk[i] -= 1;
    return true;
  }

  _applyListener() {
    const L = this.ctx.listener;
    const h = Math.max(1e-3, Math.hypot(this._fx, this._fz)), len = Math.hypot(h, this._fy) || 1;
    const fx = this._fx / len, fy = this._fy / len, fz = this._fz / len, hh = h / len;
    const ux = (-fx / hh) * fy, uy = hh, uz = (-fz / hh) * fy;
    if (L.positionX) {
      L.positionX.value = this._lx; L.positionY.value = this._ly; L.positionZ.value = this._lz;
      L.forwardX.value = fx; L.forwardY.value = fy; L.forwardZ.value = fz;
      L.upX.value = ux; L.upY.value = uy; L.upZ.value = uz;
    } else {
      L.setPosition(this._lx, this._ly, this._lz);
      L.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  /** Share of the highs that the head and the ears keep from a sound behind the listener: 1 in front, 0.26 behind. */
  _back(x, z) {
    const dx = x - this._lx, dz = z - this._lz, d = Math.hypot(dx, dz), f = Math.hypot(this._fx, this._fz);
    if (d < 0.5 || f < 1e-3) return 1;
    const c = (dx * this._fx + dz * this._fz) / (d * f);
    return c >= 0 ? 1 : 1 - 0.74 * c * c;
  }

  /** Level at distance d of a sound that sinks into the room tone at `reach`, never above `cap`. */
  _law(d, reach, cap) {
    const a = HUSH * Math.pow(reach / Math.max(d, 0.7), FALL);
    return cap * Math.tanh(a / cap) * (1 - smoothstep(reach, reach * 1.35, d));
  }

  /**
   * Finds out how a point is heard and leaves the answer in _d, _loss, _slab (straight line) and _via, _ix.._iMuf
   * (through the openings). A source is remembered for a second by its position, so somebody walking past a
   * doorway swings over smoothly and a burst of sounds from one spot asks the world only once. A walker who gives his
   * id keeps his own memory: strides of two metres and people side by side do not mix it up.
   */
  _path(x, y, z, lift, id = -1) {
    const d = this._d = Math.hypot(x - this._lx, y - this._ly, z - this._lz);
    const now = this.ctx.currentTime, slots = this._slots;
    let s = null, old = slots[0], near = 1.7;
    for (let i = 0; i < slots.length; i++) {
      const q = slots[i];
      if (q.t < old.t) old = q;
      if (now - q.t > 1.3) continue;
      const e = Math.abs(q.x - x) + Math.abs(q.z - z) + Math.abs(q.y - y) * 0.6;
      if (id >= 0) { if (q.id === id && e < 7) { near = e; s = q; break; } } else if (e < near) { near = e; s = q; }
    }
    const known = !!s;
    if (!known) { s = old; s.st = -10; s.id = id; }
    this._slot = s;
    const again = known && now - s.t < 0.004 && near < 0.15;
    if (!again) {
      let loss = 0, slab = 0, r = null;
      if (d > 0.5) {
        try {
          if (this.prop) { loss = this.prop.loss(x, y + lift, z); slab = this.prop.slab; }
          else if (this.occlusion) loss = 14 * clamp01(this.occlusion(x, y + lift, z) || 0);
          if (loss > 3) r = this.route ? this.route(x, y, z) : this.prop ? this.prop.route(x, y, z) : null;
        } catch { r = null; }
      }
      const k = known ? 1 - Math.exp(-(now - s.t) / 0.2) : 1;
      s.loss += (loss - s.loss) * k; s.slab = slab;
      if (r) {
        const len = r.len > 0 ? r.len : d, gain = clamp01(r.gain), muf = clamp01(r.muffle);
        const j = s.via && Math.hypot(r.x - s.ix, r.y - s.iy, r.z - s.iz) < 5 ? k : 1;
        s.ix += (r.x - s.ix) * j; s.iy += (r.y - s.iy) * j; s.iz += (r.z - s.iz) * j;
        s.len += (len - s.len) * j; s.gain += (gain - s.gain) * j; s.muf += (muf - s.muf) * j;
      }
      s.via = !!r;
      s.x = x; s.y = y; s.z = z; s.t = now;
    }
    this._loss = s.loss; this._slab = s.slab; this._via = s.via;
    this._ix = s.ix; this._iy = s.iy; this._iz = s.iz; this._iLen = s.len; this._iGain = s.gain; this._iMuf = s.muf;
  }

  /** Space a sound is made in when it differs from the listener's own, otherwise -1. */
  _spaceAt(x, y, z) {
    if (!this.prop) return -1;
    const k = this.prop.space(x, y, z);
    return (k === this._here && this._d < 25) || (this._d < 5 && this._loss < 3) ? -1 : k;
  }

  /** One voice for a source that _path() has just looked at: straight through (via = false) or round the corner. */
  _emit(buffer, x, y, z, reach, cap, spaceWet, prio, rate, delay, via) {
    const space = this._spaceAt(x, y + 1.3, z), w = spaceWet ? 0.45 * spaceWet[space < 0 ? this._here : space] : 0.1;
    if (via) {
      const len = this._iLen, a = this._law(len, reach, cap) * this._iGain;
      if (a < FAINT) return;
      this._play(buffer, NEAR, BUS_FX, a, rate, delay + Math.min(len / 343, 0.3), prio - len * 0.03, this._viaCut(), w * (1 + len * 0.06), this._ix, this._iy, this._iz, space);
    } else {
      const d = this._d, loss = this._loss, a = this._law(d, reach, cap) * lossGain(loss);
      if (a < FAINT) return;
      this._play(buffer, NEAR, BUS_FX, a, rate, delay + (d > 5 ? d / 343 : 0), prio - d * 0.03,
        Math.min(lossCut(loss), OPEN * Math.exp(-d / 55) * (loss < 6 ? this._back(x, z) : 1)), w * (1 + d * 0.05), x, y, z, space);
    }
  }
  _emitBoth(buffer, x, y, z, reach, cap, prio, rate) {
    this._emit(buffer, x, y, z, reach, cap, null, prio, rate, 0, false);
    if (this._via) this._emit(buffer, x, y, z, reach, cap, null, prio, rate, 0, true);
  }

  /** Any sound at a world position: straight and round the corner. Sounds of the listener's own body stay centred. */
  _spatial(bank, x, y, z, reach, cap, wet, prio, rate, delay, lift = 0) {
    const d = Math.hypot(x - this._lx, y - this._ly, z - this._lz);
    if (!(d < reach * 1.35)) return;
    if (d < 0.35 || (Math.hypot(x - this._lx, z - this._lz) < 0.3 && d < 2.1)) {
      this._play(this.store.pick(bank), FLAT, BUS_FX, cap * 0.75, rate, delay, prio, OPEN, wet, 0, 0, 0);
      return;
    }
    this._path(x, y, z, lift);
    const b = this.store.pick(bank), a = this._law(d, reach, cap) * lossGain(this._loss), space = this._spaceAt(x, y + 0.4, z);
    if (a > FAINT) {
      this._play(b, NEAR, BUS_FX, a, rate, delay + (d > 5 ? d / 343 : 0), prio - d * 0.03,
        Math.min(lossCut(this._loss), OPEN * Math.exp(-d / 55) * (this._loss < 6 ? this._back(x, z) : 1)), wet * (1 + d * 0.04), x, y, z, space);
    }
    if (this._via) {
      const len = this._iLen, v = this._law(len, reach, cap) * this._iGain;
      if (v > FAINT) this._play(b, NEAR, BUS_FX, v, rate, delay + Math.min(len / 343, 0.3), prio - 0.4 - len * 0.03, this._viaCut(), wet * (1 + len * 0.05), this._ix, this._iy, this._iz, space);
    }
  }

  _duck(amount, hold = 0.06) {
    if (amount < 0.05) return;
    const t = this.ctx.currentTime, p = this.duck.gain;
    if (t - this._duckT < 0.03 && amount < 0.9) return;
    this._duckT = t;
    p.setTargetAtTime(1 - 0.8 * amount, t, 0.004);
    p.setTargetAtTime(1, t + hold + 0.05 * amount, 0.12 + 0.14 * amount);
  }

  /** What stopping this voice now would cost the listener. */
  _worth(v, now) {
    const left = clamp01((v.end - now) / v.dur); // tails are cheap: nobody misses the last half of a shot
    return v.val * (0.08 + 0.92 * left * left);
  }

  _voiceFor(kind, val, now, az) {
    const own = this.voices[kind], other = kind === FLAT ? null : this.voices[kind === NEAR ? FAR : NEAR];
    let best = null, low = val, free = null, near = 9;
    for (let i = 0; i < own.length; i++) {
      const v = own[i];
      if (v.end <= now) {
        // Any free voice will do, but one already pointing the right way needs no new panner.
        const off = kind === FLAT || !v.used ? 0.3 : 1 - Math.cos(v.az - az);
        if (off < near) { near = off; free = v; }
        continue;
      }
      const w = this._worth(v, now);
      if (w < low) { low = w; best = v; }
    }
    if (free) return free;
    if (other) for (let i = 0; i < other.length; i++) if (other[i].end <= now) return other[i];
    if (best) this.stats.stolen++;
    return best;
  }

  /**
   * Starts a buffer on a pooled voice. For FLAT voices `x` is the stereo position, otherwise x,y,z is the world.
   * space: which place answers it, -1 for wherever the listener is.
   */
  _play(buffer, kind, bus, g, rate, delay, prio, cut, wet, x, y, z, space = -1) {
    if (!buffer || !(g > 0.0012) || !Number.isFinite(g + rate + delay + cut + wet + x + y + z)) return false;
    const c = this.ctx, now = c.currentTime, val = prio + g * 2;
    const az = kind === FLAT ? 0 : this._azimuth(x, z);
    const v = this._voiceFor(kind, val, now, az);
    if (!v) { this.stats.dropped++; return false; }
    let at = now + (delay > 0 ? delay : 0);
    const amp = v.amp.gain;
    if (v.src) {
      if (v.end > now) {
        // Stolen: a 3 ms fade hides the cut.
        const cutAt = now + 0.003;
        amp.cancelScheduledValues(now);
        amp.setValueAtTime(v.g, now); amp.linearRampToValueAtTime(0, cutAt);
        try { v.src.stop(cutAt); } catch { /* already stopped */ }
        if (at < cutAt) at = cutAt;
      } else v.src.disconnect();
    }
    if (v.kind !== FLAT) {
      // Browsers glide a panner from its previous direction over some 50 ms, which would make the attack of a
      // shot come from the wrong side. If the voice points elsewhere, give it a fresh panner that starts right.
      if (!v.used || Math.cos(v.az - az) < 0.985 || Math.abs(v.y - y) > 0.8) {
        v.tail.disconnect(); v.pan.disconnect();
        if (v.tail === v.lp) v.lp.connect(v.send);
        v.pan = this._makePanner(v.kind);
        v.tail.connect(v.pan); v.pan.connect(this.bus[bus]); v.bus = bus;
      }
      v.used = true; v.az = az; v.x = x; v.y = y; v.z = z;
    }
    if (v.bus !== bus) { v.pan.disconnect(); v.pan.connect(this.bus[bus]); v.bus = bus; }
    if (v.into !== space) { v.send.disconnect(); v.send.connect(space < 0 ? this.rev : this.room[space]); v.into = space; }
    amp.setValueAtTime(g, at);
    v.lp.frequency.setValueAtTime(clamp(cut, 180, OPEN), at);
    v.send.gain.setValueAtTime(clamp(wet, 0, 3), at);
    if (v.ear) {
      const up = (y - this._ly) / Math.max(0.6, Math.hypot(x - this._lx, y - this._ly, z - this._lz));
      v.ear.gain.setValueAtTime(clamp((up > 0 ? up * 9 : up * 11) - 6.7 * (1 - this._back(x, z)), -11, 8), at);
    }
    const pan = v.pan;
    if (v.kind === FLAT) { if (pan.pan) pan.pan.setValueAtTime(clamp(x, -1, 1), at); }
    else if (pan.positionX) { pan.positionX.setValueAtTime(x, now); pan.positionY.setValueAtTime(y, now); pan.positionZ.setValueAtTime(z, now); }
    else pan.setPosition(x, y, z);
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    src.connect(v.amp);
    src.start(at);
    const dur = buffer.duration / rate;
    v.src = src; v.g = g; v.val = val; v.dur = dur; v.end = at + dur + 0.004;
    this.stats.played++;
    return true;
  }
}

/** Names accepted by foley(), ui(), jingle() and ambience(), for tools and tests. */
export const SOUND_NAMES = {
  foley: Object.keys(FOLEY), ui: Object.keys(UI), jingle: Object.keys(JINGLE), ambience: Object.keys(AMBIENT), materials: MATS, spaces: SPACES,
};
