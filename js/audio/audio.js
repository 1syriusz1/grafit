// GRAFIT sound. Everything you hear is computed in this file, there are no audio assets.
//
// Layout
//   1. DSP kit        plain Float32Array building blocks (noise bursts, modal tones, thumps, friction...)
//   2. Recipes        one function per sound; `renderKey('gun/sokol/near/2', sampleRate)` -> [Float32Array, ...]
//   3. Store          caches rendered AudioBuffers; renders them in a worker running this very module, or in
//                     small main-thread slices when workers are unavailable
//   4. AudioEngine    voice pool, positional mixing, environment reverb, ducking, limiter
//
// A shot costs one or two AudioBufferSourceNodes; everything else is a pooled, permanently wired voice.

import { WEAPONS, WEAPON_IDS } from '../weapons/defs.js';
import { clamp, clamp01, lerp, smoothstep } from '../core/math.js';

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
const isShot = (def) => def.pellets > 1;
const isSonic = (def) => def.velocity > 343 && !isShot(def);

/** 0 = light pistol round .. 1 = magnum rifle round / 12 gauge. */
const calibre = (def) => clamp01((215 - def.sound.body) / 145);

function gunNear(def, r) {
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.95, 1.05);
  const sonic = isSonic(def), shot = isShot(def);
  const out = buf(0.3 + s.len * 1.25);

  // Pressure wave, then its bounce off the ground a few milliseconds later.
  pulse(out, 0, 1.35, 0.0004 + 0.0011 * big);
  const ground = r.r(0.0056, 0.0078);
  pulse(out, ground, 0.4, 0.0009 + 0.0014 * big);
  pulse(out, ground * r.r(1.7, 2.1), 0.2, 0.0018 + 0.0014 * big);

  // Crack: the snap of a supersonic round, or just the uncorking edge for slow ones.
  const ck = s.crack;
  if (sonic) {
    nwave(out, 0.0006, 0.9 * ck, 0.00026 + 0.0002 * big);
    burst(out, r, 0.0004, 1.15 * ck, 0, 0.0036, HP, 3400, 0.7);
  }
  burst(out, r, 0, (sonic ? 0.95 : 0.75) * ck + 0.16, 0, 0.0095 + 0.005 * big, BP, 2700 - 800 * big, 0.5);

  // Blast: broadband at first, closing down to a dull roar. Noise, not tone, carries the weight.
  burst(out, r, 0.0002, 1.2, 0.0002, s.len * 0.15 + 0.009, LP, 9800 - 2600 * big, 0.55, B * 5, s.len * 0.13 + 0.006);
  burst(out, r, 0.001, 0.62 + 0.12 * big, 0.0008, s.len * 0.17 + 0.009, BP, clamp(B * 5.2, 380, 1050), 0.55, B * 2.6, 0.045);
  burst(out, r, 0.0015, 0.5 + 0.3 * big, 0.0012, s.len * 0.2 + 0.01, BP, Math.max(62, B * 0.95), 0.6);
  if (shot) burst(out, r, 0.002, 0.7, 0.002, 0.05, BP, 1050, 0.45, 480, 0.035);

  // Body: the part you feel in the chest. Short, or it would ring like a drum.
  thump(out, 0.0004, 0.62 + 0.3 * big, B * 2.2, Math.max(46, B * 0.6), 0.016 + 0.012 * big, 0.0006, s.len * 0.12 + 0.011);

  // Gas venting and the low push that trails it.
  burst(out, r, 0.007, 0.13 + 0.04 * ck, 0.006, 0.035 + s.len * 0.14, BP, 5000 - 1500 * big, 0.5);
  burst(out, r, 0.006, 0.17 + 0.1 * big, 0.01, s.len * 0.42, LP, B * 7, 0.6, B * 2, s.len * 0.4);

  saturate(out, 1.5 + 0.7 * big);
  filt(out, LP, 15500 - 3000 * big, 0.6);
  return finish(out, 1, 0.09, 28);
}

/** The same shot from down the street: transient smeared by the way there, mostly body. */
function gunFar(def, r) {
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.94, 1.06);
  const out = buf(0.5 + s.len * 1.3);
  pulse(out, 0.0005, 0.7, 0.0011 + 0.0016 * big);
  burst(out, r, 0, 0.95, 0.0006, 0.014 + s.len * 0.1, LP, 4000 - 1300 * big, 0.6, B * 5, 0.03);
  burst(out, r, 0.001, 0.5, 0.0012, 0.02 + s.len * 0.16, BP, B * 1.1, 0.6);
  thump(out, 0.0008, 0.5, B * 1.8, Math.max(46, B * 0.6), 0.02, 0.0012, s.len * 0.13 + 0.014);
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
  const s = def.sound, big = calibre(def), B = s.body * r.r(0.95, 1.05);
  const out = buf(0.22 + s.len * 0.8);
  pulse(out, 0.0004, 0.3, 0.0012 + 0.001 * big);
  burst(out, r, 0.0006, 0.85, 0.0012, 0.013 + s.len * 0.07, LP, 2900 - 500 * big, 0.6, B * 4.4, 0.022);
  burst(out, r, 0.0012, 0.5, 0.0014, 0.02, BP, 1350 - 350 * big, 0.6);
  thump(out, 0.0006, 0.24, B * 1.6, Math.max(52, B * 0.75), 0.012, 0.0014, s.len * 0.05 + 0.009);
  burst(out, r, 0.001, 0.3 + 0.1 * big, 0.0016, s.len * 0.08 + 0.01, BP, Math.max(80, B * 1.3), 0.6);
  burst(out, r, 0.003, 0.24, 0.004, 0.032 + s.len * 0.08, BP, 3800, 0.55, 2400, 0.05);
  if (isSonic(def)) burst(out, r, 0.0008, 0.24 * s.crack, 0.0002, 0.0019, HP, 4200, 0.7);
  saturate(out, 1.15);
  filt(out, LP, 8200, 0.6);
  return finish(out, 1, 0.06, 40);
}
/** Working parts after the shot: unlock, rear stop, home again. Manual actions only get the sear. */
function gunMech(def, r) {
  const out = buf(0.3);
  const f = 2500 / (0.62 + def.mass * 0.34);
  const size = clamp01((def.mass - 0.6) / 6);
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
  slide(out, r, back + 0.003, home - back, 0.22, 2800, 1700, 0.9, 0.5, 400, 0.75);
  clack(out, r, home, 0.95, f * 0.86 * r.r(0.96, 1.04), 0.26 + size * 0.6, 1);
  spring(out, r, back, 0.13, 1450 / (0.7 + size), 0.05);
  if (style === 'belt') {
    rattle(out, r, 0.012, 0.075, 0.26, 3400, 4);
    crackle(out, r, 0.02, 0.09, 160, 0.12, 2600, 7000, 0.002, 0.006, 1);
  }
  return finish(out, 1, 0.05, 60);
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
    knock(o, r, 0.010, 0.95, 330, 0.024);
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
    clack(o, r, 0.052, 1, 1180, 0.55, 1);
    knock(o, r, 0.052, 0.62, 215, 0.026);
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
  light: [0.12, 3, (o, r) => {
    knock(o, r, 0.002, 0.8, 1250, 0.006);
    clack(o, r, 0.024, 0.5, 3600, 0.04, 0.4);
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
  concrete: { thud: [118, 0.02, 0.85], sole: [1150, 0.55, 0.0085, 0.8], toe: 0.55, scuff: [2100, 3200, 0.12], grit: [70, 0.06, 2200, 6500, 0.0012], modes: [] },
  brick: { thud: [126, 0.019, 0.8], sole: [1250, 0.55, 0.0085, 0.8], toe: 0.55, scuff: [1900, 3300, 0.15], grit: [110, 0.075, 1900, 6000, 0.0013], modes: [] },
  plaster: { thud: [132, 0.018, 0.75], sole: [1000, 0.5, 0.009, 0.7], toe: 0.55, scuff: [2300, 4200, 0.2], grit: [190, 0.09, 1700, 6500, 0.0012], modes: [] },
  tile: { thud: [150, 0.013, 0.6], sole: [1950, 0.7, 0.0052, 0.95], toe: 0.62, scuff: [2700, 4100, 0.08], grit: [26, 0.05, 3200, 7000, 0.001], modes: [2350, 0.0065, 0.16, 3650, 0.0045, 0.09] },
  wood: { thud: [96, 0.034, 1.0], sole: [940, 0.55, 0.009, 0.95], toe: 0.62, scuff: [1500, 2400, 0.1], grit: [16, 0.05, 1500, 3600, 0.002], modes: [168, 0.034, 0.19, 251, 0.028, 0.17, 423, 0.019, 0.14, 711, 0.012, 0.11, 1180, 0.007, 0.07] },
  metal: { thud: [138, 0.022, 0.62], sole: [1500, 0.7, 0.0062, 0.62], toe: 0.7, scuff: [2300, 3300, 0.09], grit: [14, 0.05, 3000, 6500, 0.004], modes: [312, 0.12, 0.17, 517, 0.1, 0.19, 803, 0.085, 0.15, 1297, 0.062, 0.12, 2140, 0.04, 0.07] },
  glass: { thud: [160, 0.012, 0.5], sole: [2100, 0.7, 0.005, 0.75], toe: 0.62, scuff: [3200, 5200, 0.1], grit: [170, 0.13, 3600, 9500, 0.005], modes: [2900, 0.008, 0.12] },
  dirt: { thud: [86, 0.027, 0.85], sole: [620, 0.45, 0.016, 0.8], toe: 0.7, scuff: [900, 1700, 0.24], grit: [280, 0.11, 700, 3600, 0.0018], modes: [] },
  carpet: { thud: [82, 0.024, 0.85], sole: [430, 0.5, 0.013, 0.7], toe: 0.6, scuff: [700, 1300, 0.12], grit: [0, 0, 1000, 2000, 0.001], modes: [] },
};

/** One foot contact: heel strike, roll, forefoot slap and the sole leaving the floor. */
function footfall(out, r, t, mat, run, g) {
  const m = STEP[mat];
  const f = m.thud[0] * r.r(0.92, 1.08) * (run ? 0.92 : 1);
  const k = run ? 1.2 : 1;
  thump(out, t, g * m.thud[2] * 0.3, f * 1.9, f, 0.006, 0.0008, m.thud[1] * k * 0.8);
  burst(out, r, t, g * m.sole[3] * (run ? 1.15 : 0.9), 0.0003, m.sole[2], BP, m.sole[0] * r.r(0.9, 1.1), m.sole[1]);
  burst(out, r, t + 0.0005, g * m.sole[3] * 0.34, 0.0002, 0.0035, HP, m.sole[0] * 1.9, 0.6);
  burst(out, r, t, g * m.thud[2] * 0.4, 0.0006, m.thud[1] * 0.7, BP, f * 2.8, 0.5);
  const gap = run ? r.r(0.03, 0.045) : r.r(0.075, 0.1);
  const tg = g * m.toe * r.r(0.85, 1.1);
  burst(out, r, t + gap, tg * m.sole[3] * 0.85, 0.0012, m.sole[2] * 1.25, BP, m.sole[0] * 1.35, m.sole[1]);
  thump(out, t + gap, tg * m.thud[2] * 0.18, f * 1.6, f, 0.008, 0.0015, m.thud[1] * 0.6);
  slide(out, r, t + gap * 0.5, run ? 0.07 : 0.11, g * m.scuff[2] * (run ? 1.35 : 0.9), m.scuff[0], m.scuff[1], 0.6, 0.7, 130, 0.45);
  const md = m.modes;
  for (let i = 0; i < md.length; i += 3) {
    const fm = md[i] * r.r(0.97, 1.03);
    modal(out, t, g * md[i + 2], fm, md[i + 1]);
    modal(out, t + gap, tg * md[i + 2] * 0.65, fm * 1.01, md[i + 1] * 0.9);
  }
  if (m.grit[0] > 0) crackle(out, r, t, gap + 0.08, m.grit[0], g * m.grit[1], m.grit[2], m.grit[3], m.grit[4] * 0.6, m.grit[4] * 1.6, 1);
}

function stepSound(mat, run, r) {
  const out = buf(mat === 'metal' ? 0.42 : 0.3);
  footfall(out, r, 0.001, mat, run, 1);
  return finish(out, 1, 0.05, 40);
}

function landSound(mat, r) {
  const out = buf(0.55);
  const gap = r.r(0.012, 0.032);
  footfall(out, r, 0.001, mat, true, 1);
  footfall(out, r, 0.001 + gap, mat, true, 0.85);
  thump(out, 0.002, 1.15, 105, 52, 0.018, 0.002, 0.052);
  burst(out, r, 0.002, 0.5, 0.001, 0.024, LP, 650, 0.6);
  cloth(out, r, 0.012, 0.3, 0.26, 1050);
  rattle(out, r, 0.03, 0.11, 0.1, 2300, 4);
  return finish(out, 1, 0.08, 34);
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

// ----------------------------------------------------------------------------------------------- environment
/** Impulse responses, normalised to unity power gain between 90 Hz and 2.2 kHz. */
function impulse(indoor, r) {
  const ch = [];
  for (let c = 0; c < 2; c++) {
    const x = buf(indoor ? 0.95 : 3.1);
    if (indoor) {
      // Nearest walls, floor and ceiling as separate taps, then a flutter between parallel walls.
      const taps = [0.0031, 0.0052, 0.0083, 0.0117, 0.0161, 0.0214, 0.0289, 0.0372];
      for (let i = 0; i < taps.length; i++) {
        burst(x, r, taps[i] * r.r(0.9, 1.1), 1.5 * Math.exp(-i * 0.22), 0, 0.00045 + i * 0.00012, LP, 8500 - i * 600, 0.6);
      }
      const per = 0.0315 * r.r(0.98, 1.02);
      for (let i = 1; i < 11; i++) {
        burst(x, r, per * i + (c ? 0.0062 : 0) * (i & 1), 1.05 * Math.pow(0.66, i), 0.0002, 0.0016 + i * 0.0004, LP, 5200 - i * 260, 0.6);
      }
      burst(x, r, 0.004, 0.42, 0.012, 0.098, LP, 7200, 0.55, 1500, 0.16);
      burst(x, r, 0.004, 0.16, 0.01, 0.13, LP, 620, 0.6);
    } else {
      burst(x, r, 0.009 * r.r(0.9, 1.1), 0.5, 0.0002, 0.0012, LP, 5200, 0.6);
      burst(x, r, 0.021 * r.r(0.9, 1.1), 0.34, 0.0004, 0.0022, LP, 4300, 0.6);
      // House fronts and tree lines answering one after another, each later one duller and wider.
      const far = [0.066, 0.104, 0.148, 0.214, 0.297, 0.41, 0.56, 0.74, 0.98];
      for (let i = 0; i < far.length; i++) {
        const t = far[i] * r.r(0.93, 1.07) + (((i + c) & 1) ? 0.006 : 0);
        burst(x, r, t, 0.92 * Math.exp(-i * 0.3) * r.r(0.75, 1.2), 0.002 + i * 0.0035, 0.0065 + i * 0.0065, LP, 3700 / (1 + i * 0.34), 0.6);
      }
      // Rolling tail with slow swells.
      const tail = buf(3.1);
      burst(tail, r, 0.03, 0.42, 0.1, 0.43, LP, 2300, 0.55, 320, 0.45);
      const w = new Wander(r, 5.5);
      for (let i = 0; i < x.length; i++) x[i] += tail[i] * (0.4 + 1.1 * w.next(1));
    }
    filt(x, HP, indoor ? 70 : 45, 0.707);
    const band = filt(filt(x.slice(), HP, 90, 0.707), LP, 2200, 0.707);
    let e = 0;
    for (let i = 0; i < band.length; i++) e += band[i] * band[i];
    const g = Math.sqrt(2110 / (SR * 0.5) / e), nf = Math.round((indoor ? 0.1 : 0.6) * SR);
    for (let i = 0; i < x.length; i++) x[i] *= g;
    for (let i = 0; i < nf; i++) x[x.length - 1 - i] *= i / nf;
    ch.push(x);
  }
  return ch;
}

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
// events: distant one-shots; gap: seconds between them; level: loop gain
const AMBIENT = {
  desk: { level: 0.008, gap: [7, 16], events: ['scribble', 'scribble', 'creak'], render(ch, r) {
    air(ch, r, 0.5, 180, 330, 0.6, 0.3); air(ch, r, 0.06, 2600, 3600, 0.5, 0.4);
  }, hum: [] },
  yard: { level: 0.0065, gap: [4, 11], events: ['bird', 'bird', 'leaf', 'clank'], render(ch, r) {
    air(ch, r, 0.8, 190, 520, 0.8, 0.32); air(ch, r, 0.16, 1900, 3900, 0.5, 0.55); air(ch, r, 0.1, 620, 980, 2.6, 0.4);
  }, hum: [] },
  hall: { level: 0.011, gap: [6, 14], events: ['creak', 'drip', 'pipe', 'scribble'], render(ch, r) {
    air(ch, r, 0.55, 120, 240, 0.6, 0.2); air(ch, r, 0.12, 700, 1100, 0.5, 0.25);
  }, hum: [50, 0.09, 100, 0.13, 150, 0.035, 200, 0.03, 300.2, 0.012] },
  works: { level: 0.009, gap: [5, 12], events: ['clank', 'pipe', 'drip', 'clank'], render(ch, r) {
    air(ch, r, 0.65, 90, 200, 0.6, 0.25); air(ch, r, 0.14, 480, 860, 0.9, 0.35); air(ch, r, 0.05, 2400, 3600, 0.5, 0.3);
  }, hum: [48.4, 0.12, 96.8, 0.1, 145.2, 0.05, 121.5, 0.03, 243, 0.02] },
  attic: { level: 0.011, gap: [5, 12], events: ['creak', 'creak', 'bird', 'leaf'], render(ch, r) {
    air(ch, r, 0.6, 260, 620, 2.4, 0.35); air(ch, r, 0.45, 130, 260, 0.7, 0.3); air(ch, r, 0.07, 2100, 3800, 0.5, 0.5);
  }, hum: [] },
};

function ambientLoop(name, r) {
  const p = AMBIENT[name], n = AMB_LEN * SR, xf = Math.round(AMB_XF * SR);
  const raw = [new Float32Array(n + xf), new Float32Array(n + xf)];
  p.render(raw, r);
  const ch = [];
  for (let c = 0; c < 2; c++) {
    filt(raw[c], HP, 45, 0.707);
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
    for (let k = 0; k < 2; k++) {
      const t = 0.005 + k * r.r(0.2, 0.42), g = k ? 0.5 : 1;
      modal(o, t, 0.5 * g, f, 0.2); modal(o, t, 0.4 * g, f * 2.02, 0.15); modal(o, t, 0.25 * g, f * 3.12, 0.09); modal(o, t, 0.14 * g, f * 4.6, 0.05);
      burst(o, r, t, 0.3 * g, 0, 0.004, BP, 1400, 0.7);
    }
  }],
  clank: [1.3, 4, (o, r) => {
    const f = r.r(420, 760);
    for (let j = 0; j < 6; j++) modal(o, 0.003, 0.4 / (1 + j * 0.5), f * METAL_MODES[j] * r.r(0.97, 1.03), 0.26 / (1 + j * 0.5));
    burst(o, r, 0.003, 0.5, 0, 0.005, BP, 1800, 0.7);
    if (r.u() < 0.6) clack(o, r, r.r(0.12, 0.25), 0.4, f * 1.1, 0.5, 2.5);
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
    case 'step': return stepSound(p[1], p[2] === 'run', r);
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
    case 'ir': return impulse(p[1] === 'in', r);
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
    this.stepWalk = {}; this.stepRun = {}; this.land = {}; this.impact = {};
    for (const m of MATS) {
      this.stepWalk[m] = add(`step/${m}/walk`, 4); this.stepRun[m] = add(`step/${m}/run`, 4);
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
    this.ir = { in: add('ir/in', 1), out: add('ir/out', 1) };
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
    for (const m of MATS) { push(this.stepWalk[m]); push(this.stepRun[m]); }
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
// 4. Engine
// =====================================================================================================

const FLAT = 0, NEAR = 1, FAR = 2;           // voice kinds: own body / HRTF / plain panning
const POOL = [16, 12, 20];                   // 48 voices in total
const BUS_GUN = 0, BUS_FX = 1, BUS_SELF = 2; // FX is ducked by gunfire; SELF ignores ducking and deafness
const OPEN = 21500;                          // "no filter" cutoff

// Token buckets keep floods (nine pellets on one wall, a rain of brass) from eating the voice pool.
const G_IMPACT = 0, G_SHELL = 1, G_STEP = 2, G_WHIZZ = 3, G_RIC = 4, G_HIT = 5, G_UI = 6, G_FOLEY = 7;
const GATE_RATE = [22, 9, 34, 14, 7, 16, 24, 40];
const GATE_BURST = [4, 4, 10, 4, 3, 6, 5, 10];

const softClip = (x) => { const a = Math.abs(x); return a <= 0.62 ? x : Math.sign(x) * (0.62 + 0.35 * Math.tanh((a - 0.62) / 0.35)); };

function ambientProfile(id) {
  const s = String(id).toLowerCase();
  if (AMBIENT[s]) return s;
  if (/menu|desk|biurk|lobby/.test(s)) return 'desk';
  if (/yard|podw|dach|roof|park|ogr|garden|ulic|street|plac|targ|rynek|most|dziedz|las/.test(s)) return 'yard';
  if (/fabry|factory|works|hala|huta|magaz|ware|port|warszt|dock|stoczn|kotl|metro|garaz|garage/.test(s)) return 'works';
  if (/strych|attic|chat|dom|house|wood|drew|stodo|barn|kamien/.test(s)) return 'attic';
  if (/biur|office|szko|school|klas|kory|hall|piwn|cellar|blok|lab|bibl|muze/.test(s)) return 'hall';
  const all = ['yard', 'hall', 'works', 'attic'];
  return all[(hash(s) >>> 0) % all.length];
}

export class AudioEngine {
  constructor(settings) {
    this.settings = settings || null;
    const v = settings && Number.isFinite(settings.volume) ? settings.volume : 0.8;
    this.volume = clamp01(v);
    /** fn(x,y,z) -> 0 (clear line) .. 1 (fully blocked). Set by the game. */
    this.occlusion = null;
    this.ctx = null;
    this.offline = false;
    this.failed = false;
    this.store = null;
    this.voices = [[], [], []];
    this.stats = { voices: 0, peak: 0, stolen: 0, dropped: 0, played: 0 };

    this._grace = 0; this._graceN = 0;
    this._lx = 0; this._ly = 1.6; this._lz = 0;
    this._fx = 0; this._fy = 0; this._fz = -1;
    this._indoor = 0; this._indoorSet = -1;
    this._d = 0; this._occ = 0;
    this._tokens = new Float64Array(GATE_BURST);
    this._tokenT = 0;
    this._duckT = -1;
    this._heart = 0; this._heartT = 0;
    this._breath = 0; this._breathT = 0; this._breathIn = true;
    this._ambId = null; this._amb = null; this._ambT = 6; this._ambSerial = 0;
    this._ringNodes = null; this._ringT = -10;
    this._foot = 1;
    this._tick = 0;
  }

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

  /** 0 = open air, 1 = closed room. Safe to call every frame. */
  setIndoor(v) {
    if (!Number.isFinite(v)) return;
    this._indoor = clamp01(v);
    if (!this.ctx || Math.abs(this._indoor - this._indoorSet) < 0.02) return;
    this._indoorSet = this._indoor;
    const t = this.ctx.currentTime, k = this._indoor;
    this.toIn.gain.setTargetAtTime(Math.sqrt(k), t, 0.09);
    this.toOut.gain.setTargetAtTime(Math.sqrt(1 - k), t, 0.09);
    this.ambLp.frequency.setTargetAtTime(lerp(9000, 1500, k), t, 0.3);
    this.ambTrim.gain.setTargetAtTime(lerp(1, 0.72, k), t, 0.3);
  }

  // ------------------------------------------------------------------------------------------- weapons
  gunshot(def, x, y, z, opts) {
    if (!def || !def.sound || !this._ok()) return;
    const own = !!(opts && opts.own);
    const g = this.store.gunFor(def);
    if (!g) return;
    const sup = !!(opts && opts.suppressed) && !!g.sup;
    const s = def.sound, st = this.store;
    // Every shot differs a little in pitch, level and brightness on top of the rotating variants.
    const rate = 1 + (Math.random() - 0.5) * 0.05;
    const jit = 0.93 + Math.random() * 0.14;
    const bright = 0.8 + Math.random() * 0.2;
    const level = Math.pow(s.gain, 1.9) * jit;

    if (own) {
      if (sup) {
        this._play(st.pick(g.sup), FLAT, BUS_GUN, 0.36 * level, rate, 0, 9, OPEN * bright, 0.3 * s.tail, 0, 0, 0);
        this._play(st.pick(g.mech), FLAT, BUS_GUN, 0.2 * jit, 0.97 + Math.random() * 0.06, 0, 4, OPEN, 0.05, 0.06, 0, 0);
        this._duck(0.35);
      } else {
        this._play(st.pick(g.near), FLAT, BUS_GUN, level, rate, 0, 10, OPEN * bright, 0.22 + 0.5 * s.tail, 0, 0, 0);
        this._play(st.pick(g.mech), FLAT, BUS_GUN, 0.23 * jit, 0.97 + Math.random() * 0.06, 0.001, 4, OPEN, 0.05, 0.06, 0, 0);
        this._duck(1);
      }
      return;
    }

    this._locate(x, y, z);
    const d = this._d, occ = this._occ;
    if (!(d <= 260)) return; // also rejects NaN positions
    const delay = Math.min(d / 343, 0.42);
    const kind = d < 15 ? NEAR : FAR;
    const cut = OPEN * bright * Math.exp(-d / 48) * Math.pow(0.042, occ) * (0.35 + 0.65 * this._back(x, z));
    const wet = (0.22 + 0.5 * s.tail) * (1 + d * 0.035);
    if (sup) {
      const a = 0.38 * level * (2.2 / (2.2 + Math.max(0, d - 1.5))) * (1 - 0.45 * occ);
      this._play(st.pick(g.sup), kind, BUS_GUN, a, rate, delay, 6, cut, wet * 0.5, x, y, z);
      if (d < 8) this._play(st.pick(g.mech), kind, BUS_GUN, a * 0.45, rate, delay, 2, cut, 0.1, x, y, z);
    } else {
      const a = 0.95 * level * (5 / (5 + Math.max(0, d - 2) * 0.72)) * (1 - 0.42 * occ);
      const far = smoothstep(13, 42, d + occ * 9);
      if (far < 0.97) this._play(st.pick(g.near), kind, BUS_GUN, a * Math.sqrt(1 - far), rate, delay, 8 - d * 0.05, cut, wet, x, y, z);
      if (far > 0.03) this._play(st.pick(g.far), FAR, BUS_GUN, a * 1.05 * Math.sqrt(far), rate, delay, 6.5 - d * 0.03, cut, wet, x, y, z);
      if (d < 7) this._play(st.pick(g.mech), kind, BUS_GUN, 0.2 * jit / (1 + d * 0.4), rate, delay, 2, cut, 0.08, x, y, z);
      this._duck(clamp01(a * 0.9 - 0.12));
    }
    // The bullet outruns its own report: far away the snap comes first, the boom follows.
    if (isSonic(def) && d > 16) {
      const c = 0.34 * s.crack * smoothstep(16, 34, d) * (12 / (12 + d * 0.5)) * (1 - 0.5 * occ);
      this._play(st.pick(st.crack[calibre(def) < 0.3 ? 0 : calibre(def) < 0.65 ? 1 : 2]), FAR, BUS_GUN, c, 0.94 + Math.random() * 0.12, d / def.velocity, 4, cut * 1.3, 0.35, x, y, z);
    }
  }

  dry() {
    if (!this._ok()) return;
    this._play(this.store.pick(this.store.dry), FLAT, BUS_SELF, 0.3, 0.96 + Math.random() * 0.08, 0, 5, OPEN, 0.05, 0.05, 0, 0);
  }

  /** Weapon handling and clothing. pos = {x,y,z} (or [x,y,z]) for somebody else, null for the player. */
  foley(name, vol = 1, pos = null) {
    if (!this._ok() || !(vol > 0)) return;
    const bank = this.store.foley[name];
    if (!bank || !this._gate(G_FOLEY)) return;
    const rate = 0.965 + Math.random() * 0.07;
    const soft = name === 'cloth' || name === 'raise' || name === 'throw' || name === 'knife' ? 0.6 : 1;
    const v = Math.min(vol, 2) * soft * (0.92 + Math.random() * 0.16);
    if (pos) {
      const arr = pos.length === 3;
      const x = arr ? pos[0] : pos.x, y = arr ? pos[1] : pos.y, z = arr ? pos[2] : pos.z;
      this._spatial(bank, x, y, z, 0.36 * v, 1.6, 1.0, 22, 0.35, 2.5, rate, 0);
      // Somebody else's pump or bolt is one event for the game but two for the ear.
      const back = name === 'pumpBack' ? 'pumpForward' : name === 'boltBack' ? 'boltForward' : '';
      if (back) this._spatial(this.store.foley[back], x, y, z, 0.36 * v, 1.6, 1.0, 22, 0.35, 2.5, rate, back === 'pumpForward' ? 0.21 : 0.42);
    } else {
      this._play(this.store.pick(bank), FLAT, BUS_FX, 0.3 * v, rate, 0, 5, OPEN, 0.16, (Math.random() - 0.5) * 0.12, 0, 0);
    }
  }

  // ------------------------------------------------------------------------------------------- movement
  footstep(mat, x, y, z, loudness = 0.6, own = false) {
    if (!this._ok() || !(loudness > 0.01) || !this._gate(G_STEP)) return;
    const l = Math.min(loudness, 1.6), run = l > 0.62, m = this._mat(mat);
    const bank = run ? this.store.stepRun[m] : this.store.stepWalk[m];
    const rate = (run ? 0.95 : 0.97) + Math.random() * 0.09;
    if (own) {
      this._foot = -this._foot;
      const g = 0.23 * Math.pow(l, 0.9);
      this._play(this.store.pick(bank), FLAT, BUS_FX, g, rate, 0, 3, lerp(2600, OPEN, clamp01(l * 1.6)), 0.34, this._foot * 0.13, 0, 0);
      if (l > 0.5) this._play(this.store.pick(this.store.foley.cloth), FLAT, BUS_FX, 0.032 * l, 0.95 + Math.random() * 0.2, 0.01, 0.6, 7000, 0, -this._foot * 0.1, 0, 0);
      return;
    }
    // Other people's steps are the main tell in a duel: a touch louder than life, but clearly occluded.
    this._spatial(bank, x, y, z, 0.92 * Math.pow(l, 1.12), 1.9, 0.72, 13 + 24 * l, 0.42, 4, rate, 0);
  }

  land(mat, x, y, z, v = 4) {
    if (!this._ok() || !this._gate(G_STEP)) return;
    const k = clamp((Number.isFinite(v) ? Math.abs(v) : 4) / 7, 0.18, 1.35);
    this._spatial(this.store.land[this._mat(mat)], x, y, z, 0.46 * k, 1.8, 0.9, 34, 0.5, 4.5, 1.06 - 0.1 * k + Math.random() * 0.04, 0);
  }

  bodyFall(x, y, z) {
    if (!this._ok()) return;
    this._spatial(this.store.fall, x, y, z, 0.6, 2.2, 0.8, 40, 0.45, 5, 0.95 + Math.random() * 0.1, 0);
  }

  bodyHit(x, y, z, head) {
    if (!this._ok() || !this._gate(G_HIT)) return;
    this._spatial(head ? this.store.hitHead : this.store.hitBody, x, y, z, head ? 0.62 : 0.55, 2.4, 0.7, 60, 0.3, 5.5, 0.94 + Math.random() * 0.12, 0);
  }

  // ------------------------------------------------------------------------------------------- bullets
  impact(mat, x, y, z) {
    if (!this._ok() || !this._gate(G_IMPACT)) return;
    this._spatial(this.store.impact[this._mat(mat)], x, y, z, 0.5, 2.2, 0.7, 70, 0.4, 3.5, 0.9 + Math.random() * 0.2, 0);
  }

  ricochet(x, y, z) {
    if (!this._ok() || !this._gate(G_RIC)) return;
    this._spatial(this.store.ric, x, y, z, 0.3, 3, 0.6, 70, 0.55, 3, 0.86 + Math.random() * 0.3, 0.004);
  }

  whizz(x, y, z) {
    if (!this._ok() || !this._gate(G_WHIZZ)) return;
    this._spatial(this.store.snap, x, y, z, 0.62, 1.6, 0.9, 22, 0.25, 6, 0.92 + Math.random() * 0.18, 0);
  }

  /** One call plays the whole tumble of a spent case; kind: 'pistol' | 'rifle' | 'shotgun'. */
  shell(mat, x, y, z, kind = 'rifle') {
    if (!this._ok() || !this._gate(G_SHELL)) return;
    const set = this.store.shell[SHELL_SURF[this._mat(mat)]];
    this._spatial(set[kind] || set.rifle, x, y, z, 0.17, 1.4, 1.2, 16, 0.5, 1, 0.92 + Math.random() * 0.16, 0);
  }

  // ------------------------------------------------------------------------------------------- grenades
  explosion(x, y, z) {
    if (!this._ok()) return;
    this._locate(x, y, z);
    const d = this._d, occ = this._occ;
    if (!(d < 400)) return;
    const a = 2.3 * (8 / (8 + Math.max(0, d - 3) * 0.62)) * (1 - 0.3 * occ);
    const cut = OPEN * Math.exp(-d / 60) * Math.pow(0.06, occ);
    this._play(this.store.pick(this.store.boom), FAR, BUS_GUN, a, 0.95 + Math.random() * 0.1, Math.min(d / 343, 0.42), 12, cut, 0.5 * (1 + d * 0.03), x, y, z);
    this._duck(1, 0.5);
  }

  flashbang(x, y, z) {
    if (!this._ok()) return;
    this._locate(x, y, z);
    const d = this._d, occ = this._occ;
    if (!(d < 400)) return;
    const a = 1.6 * (7 / (7 + Math.max(0, d - 3) * 0.75)) * (1 - 0.4 * occ);
    this._play(this.store.pick(this.store.flash), FAR, BUS_GUN, a, 0.96 + Math.random() * 0.08, Math.min(d / 343, 0.42), 11, OPEN * Math.exp(-d / 60) * Math.pow(0.05, occ), 0.7 * (1 + d * 0.04), x, y, z);
    this._duck(1, 0.35);
  }

  smoke(x, y, z) {
    if (!this._ok()) return;
    this._spatial(this.store.smoke, x, y, z, 0.5, 2.4, 0.8, 45, 0.35, 4, 0.97 + Math.random() * 0.06, 0);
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
      g.gain.setTargetAtTime(AMBIENT[name].level / 0.32, c.currentTime, 0.8);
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
    if (!this.ctx || !(dt > 0) || !this._ok()) return;
    const st = this.store;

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
        this._play(b, FLAT, BUS_SELF, (this._breathIn ? 0.085 : 0.12) * Math.pow(l, 0.8), rate, 0, 3, lerp(3200, 11000, l), 0, 0, 0, 0);
        this._breathT = b.duration / rate + (this._breathIn ? 0.05 : lerp(0.9, 0.05, l));
        this._breathIn = !this._breathIn;
      }
    } else { this._breathT = 0; this._breathIn = true; }

    if (this._amb) {
      this._ambT -= dt;
      if (this._ambT <= 0) {
        const p = AMBIENT[this._amb.name], a = Math.random() * TAU, d = 11 + Math.random() * 14;
        this._ambT = lerp(p.gap[0], p.gap[1], Math.random());
        const ev = st.event[p.events[(Math.random() * p.events.length) | 0]];
        this._play(st.pick(ev), FAR, BUS_FX, 0.028 + Math.random() * 0.03, 0.9 + Math.random() * 0.2, 0, 0.3, 6500, 1.1,
          this._lx + Math.cos(a) * d, this._ly + 1 + Math.random() * 4, this._lz + Math.sin(a) * d);
      }
    }

    // Remember where each sounding panner points as the player turns (see _play).
    const now = this.ctx.currentTime;
    for (let k = NEAR; k <= FAR; k++) {
      const p = this.voices[k];
      for (let i = 0; i < p.length; i++) if (p[i].end > now) p[i].az = this._azimuth(p[i].x, p[i].z);
    }
    if ((++this._tick & 15) === 0) this.stats.voices = this.activeVoices();
  }

  /** Voices sounding right now (at most 48). */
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
    lim.threshold.value = -7; lim.knee.value = 5; lim.ratio.value = 9; lim.attack.value = 0.0015; lim.release.value = 0.13;
    lim.connect(pre);
    this.limiter = lim;
    this.master = gain(0.8, lim);

    // World bus goes through the deafness filter, the player's own body and the UI do not.
    this.deafGain = gain(1, this.master);
    this.deaf = ctx.createBiquadFilter();
    this.deaf.type = 'lowpass'; this.deaf.frequency.value = 22000; this.deaf.Q.value = 0.3;
    this.deaf.connect(this.deafGain);
    this.duck = gain(1, this.deaf);
    this.bus = [gain(1, this.deaf), gain(1, this.duck), gain(1, this.master)];

    // Two rooms share one send; setIndoor() crossfades between them.
    this.rev = gain(1, null);
    this.toIn = gain(Math.sqrt(this._indoor), null);
    this.toOut = gain(Math.sqrt(1 - this._indoor), null);
    this.rev.connect(this.toIn); this.rev.connect(this.toOut);
    const conv = (input, level) => {
      const c = ctx.createConvolver();
      c.normalize = false;
      input.connect(c); c.connect(gain(level, this.deaf));
      return c;
    };
    const cIn = conv(this.toIn, 0.95), cOut = conv(this.toOut, 0.48);
    if (offline) { cIn.buffer = this.store.get(this.store.ir.in, 0); cOut.buffer = this.store.get(this.store.ir.out, 0); }
    else {
      const set = (node) => (b) => { try { node.buffer = b; } catch { /* context closed meanwhile */ } };
      for (const [bank, node] of [[this.store.ir.in, cIn], [this.store.ir.out, cOut]]) {
        if (bank.bufs[0]) node.buffer = bank.bufs[0]; else this.store.request([`${bank.key}/0`], true, set(node));
      }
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
    this._indoorSet = -1;
    this.setIndoor(this._indoor);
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
    amp.connect(lp); lp.connect(pan); lp.connect(send); send.connect(this.rev);
    pan.connect(this.bus[BUS_FX]);
    // az: direction the panner last settled on, relative to the view. used: false until it has been aimed once.
    return { kind, amp, lp, pan, send, src: null, bus: BUS_FX, end: 0, dur: 1, val: 0, g: 0, x: 0, y: 0, z: 0, az: 0, used: false };
  }

  _makePanner(kind) {
    const pan = this.ctx.createPanner();
    pan.panningModel = kind === NEAR ? 'HRTF' : 'equalpower';
    pan.distanceModel = 'linear'; pan.rolloffFactor = 0; // distance is handled per sound, see _spatial()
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

  /** Share of the highs that the head and the ears keep from a sound behind the listener: 1 in front, 0.42 behind. */
  _back(x, z) {
    const dx = x - this._lx, dz = z - this._lz, d = Math.hypot(dx, dz), f = Math.hypot(this._fx, this._fz);
    if (d < 0.5 || f < 1e-3) return 1;
    const c = (dx * this._fx + dz * this._fz) / (d * f);
    return c >= 0 ? 1 : 1 - 0.58 * c * c;
  }

  /** Distance and occlusion of a world point, into _d / _occ. */
  _locate(x, y, z) {
    this._d = Math.hypot(x - this._lx, y - this._ly, z - this._lz);
    let o = 0;
    if (this.occlusion && this._d > 0.5) {
      try { o = this.occlusion(x, y, z); } catch { o = 0; }
      o = o > 0 ? (o > 1 ? 1 : o) : 0;
    }
    this._occ = o;
  }

  /**
   * Plays a bank at a world position. Full level inside `ref` metres, then ref/(ref + roll*(d-ref)),
   * silent beyond `max`. Sounds made by the listener's own body stay centred.
   */
  _spatial(bank, x, y, z, g, ref, roll, max, wet, prio, rate, delay) {
    const d2 = Math.hypot(x - this._lx, y - this._ly, z - this._lz);
    if (!(d2 < max)) return;
    if (d2 < 0.35 || (Math.hypot(x - this._lx, z - this._lz) < 0.3 && d2 < 2.1)) {
      this._play(this.store.pick(bank), FLAT, BUS_FX, g, rate, delay, prio, OPEN, wet, 0, 0, 0);
      return;
    }
    this._locate(x, y, z);
    const d = this._d, occ = this._occ;
    const a = g * (ref / (ref + roll * Math.max(0, d - ref))) * (1 - smoothstep(max * 0.7, max, d)) * (1 - 0.5 * occ);
    if (a < 0.0016) return;
    this._play(this.store.pick(bank), d < 13 ? NEAR : FAR, BUS_FX, a, rate, delay + (d > 8 ? d / 343 : 0), prio - d * 0.03,
      OPEN * Math.exp(-d / 55) * Math.pow(0.036, occ) * (occ < 0.3 ? this._back(x, z) : 1), wet * (1 + d * 0.05), x, y, z);
  }

  _duck(amount, hold = 0.06) {
    if (amount < 0.05) return;
    const t = this.ctx.currentTime, p = this.duck.gain;
    if (t - this._duckT < 0.03 && amount < 0.9) return;
    this._duckT = t;
    p.setTargetAtTime(1 - 0.68 * amount, t, 0.005);
    p.setTargetAtTime(1, t + hold + 0.05 * amount, 0.13 + 0.13 * amount);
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

  /** Starts a buffer on a pooled voice. For FLAT voices `x` is the stereo position, otherwise x,y,z is the world. */
  _play(buffer, kind, bus, g, rate, delay, prio, cut, wet, x, y, z) {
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
      if (!v.used || Math.cos(v.az - az) < 0.94) {
        v.lp.disconnect(v.pan); v.pan.disconnect();
        v.pan = this._makePanner(v.kind);
        v.lp.connect(v.pan); v.pan.connect(this.bus[bus]); v.bus = bus;
      }
      v.used = true; v.az = az; v.x = x; v.y = y; v.z = z;
    }
    if (v.bus !== bus) { v.pan.disconnect(); v.pan.connect(this.bus[bus]); v.bus = bus; }
    amp.setValueAtTime(g, at);
    v.lp.frequency.setValueAtTime(clamp(cut, 180, OPEN), at);
    v.send.gain.setValueAtTime(clamp(wet, 0, 3), at);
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
  foley: Object.keys(FOLEY), ui: Object.keys(UI), jingle: Object.keys(JINGLE), ambience: Object.keys(AMBIENT), materials: MATS,
};
