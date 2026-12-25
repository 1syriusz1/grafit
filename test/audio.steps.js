// Footsteps measured where they matter: the real sound engine, the real step law of the game and the real walls of a map,
// rendered offline and compared with the ambience at the same spot. Levels are A-weighted, the way ears count.
//   const { measureSteps } = await import('/test/audio.steps.js'); await measureSteps(GRAFIT.game)
import { AudioEngine } from '../js/audio/audio.js';
import { stepLoudness } from '../js/game/actor.js';

const RATE = 48000, LEAD = 0.128;
export const GAITS = { bieg: [5.5, 0], trucht: [3.45, 0], celowanie: [2.05, 0], kucki: [1.35, 1], klawisz: [1.25, 0] };
const dB = (e) => +(10 * Math.log10(e + 1e-14)).toFixed(1);

/** A-weighting out of one-pole filters, 0 dB at 1 kHz. */
function weigh(x) {
  const y = Float64Array.from(x);
  const hp = (f) => { const a = Math.exp(-2 * Math.PI * f / RATE); let p = 0, q = 0; for (let i = 0; i < y.length; i++) { const v = y[i]; q = a * (q + v - p); p = v; y[i] = q; } };
  const lp = (f) => { const a = Math.exp(-2 * Math.PI * f / RATE); let q = 0; for (let i = 0; i < y.length; i++) { q = y[i] * (1 - a) + q * a; y[i] = q; } };
  hp(20.6); hp(20.6); hp(107.7); hp(737.9); lp(12194); lp(12194);
  for (let i = 0; i < y.length; i++) y[i] *= 1.2589;
  return y;
}
function band(x, lo, hi) {
  const y = Float64Array.from(x);
  for (let n = 0; n < 2; n++) {
    let a = Math.exp(-2 * Math.PI * lo / RATE), p = 0, q = 0; for (let i = 0; i < y.length; i++) { const v = y[i]; q = a * (q + v - p); p = v; y[i] = q; }
    a = Math.exp(-2 * Math.PI * hi / RATE); q = 0; for (let i = 0; i < y.length; i++) { q = y[i] * (1 - a) + q * a; y[i] = q; }
  }
  return y;
}
const windows = (y, ms = 40) => { const n = Math.round(RATE * ms / 1000), o = []; for (let i = 0; i + n <= y.length; i += n >> 2) { let s = 0; for (let k = 0; k < n; k++) s += y[i + k] * y[i + k]; o.push(s / n); } return o; };
const loudest = (y) => windows(y).reduce((a, b) => Math.max(a, b), 0);
const middle = (y) => { const w = windows(y).sort((a, b) => a - b); return w[w.length >> 1]; };
const both = (ch, f) => Math.max(f(weigh(ch[0])), f(weigh(ch[1])));

export async function measureSteps(game, { seed = 7, quick = false, line = null, Engine = AudioEngine, onStep = game.onStep } = {}) {
  const { world, nav, map } = game, mapId = game.mapId, res = { problems: [] };
  const need = (ok, text) => { if (!ok) res.problems.push(text); };
  const random = Math.random;
  const render = async (seconds, ear, events, { deg = null, look = [0, 0, -1], bare = false } = {}) => {
    let s = seed; Math.random = () => { s = (Math.imul(s, 1664525) + 1013904223) | 0; return (s >>> 0) / 4294967296; };
    try {
      const ctx = new OfflineAudioContext(2, Math.ceil((seconds + LEAD) * RATE), RATE), e = new Engine({ volume: 1 });
      if (deg !== null) { const a = deg * Math.PI / 180; look = [Math.sin(a), 0, -Math.cos(a)]; }
      e.setListener(...ear, ...look);
      if (!bare) { e.setWorld(world, nav, map); e.prop.settle(...ear); }
      e._attach(ctx, true);
      const at = new Map();
      for (const [t, f] of events) { const q = Math.max(1, Math.round((t + LEAD) * RATE / 128)) * 128; if (!at.has(q)) at.set(q, []); at.get(q).push(f); }
      for (const [q, l] of at) if (q < (seconds + LEAD) * RATE - 256) ctx.suspend(q / RATE).then(() => { for (const f of l) f(e); ctx.resume(); });
      const b = await ctx.startRendering(), cut = Math.round(LEAD * RATE);
      return [b.getChannelData(0).subarray(cut), b.getChannelData(1).subarray(cut)];
    } finally { Math.random = random; }
  };
  // The game's own hook decides reach and gait: the same code as in a match.
  let serial = 100;
  const step = (p, gait, { own = false, mat = 'tile', id = 0 } = {}) => {
    const [speed, crouch] = GAITS[gait], a = { id: id || serial++, crouch, body: { x: p[0], y: p[1], z: p[2], groundMat: mat } };
    return (e) => onStep.call({ audio: e, auth: false, local: own ? a : null, player: { onStep() {} }, viewmodel: { footstep() {} } }, a, stepLoudness(speed, crouch));
  };
  const level = async (ear, p, gait, o = {}) => { let s = 0; const n = quick ? 2 : 3; for (let k = 0; k < n; k++) { seed = 7 + k * 31; s += both(await render(0.6, ear, [[0, step(p, gait, o)]], o), loudest) / n; } seed = 7; return s; };

  // ---- places: the longest straight view on the ground floor, a room behind a wall, a storey above and below
  const N = nav.count, los = (a, b) => world.losClear(...a, ...b);
  let far = line && { d: Math.hypot(line[1][0] - line[0][0], line[1][2] - line[0][2]), a: line[0], b: line[1] }; // line: [from, to] on the floor, to compare versions
  if (!far) for (let i = 0; i < N; i += 7) {
    if (Math.abs(nav.py[i]) > 0.3) continue;
    for (let j = i + 7; j < N; j += 7) {
      if (Math.abs(nav.py[j]) > 0.3) continue;
      const d = Math.hypot(nav.px[i] - nav.px[j], nav.pz[i] - nav.pz[j]);
      if ((far && d <= far.d) || d < 12) continue;
      if (los([nav.px[i], nav.py[i] + 1.54, nav.pz[i]], [nav.px[j], nav.py[j] + 0.7, nav.pz[j]])) far = { d, a: [nav.px[i], nav.py[i], nav.pz[i]], b: [nav.px[j], nav.py[j], nav.pz[j]] };
    }
  }
  const A = far.a, B = far.b, ear = [A[0], A[1] + 1.54, A[2]], on = (d) => { const k = d / far.d, x = A[0] + (B[0] - A[0]) * k, z = A[2] + (B[2] - A[2]) * k; return [x, A[1], z]; };
  res.corridor = { from: A.map((v) => +v.toFixed(1)), to: B.map((v) => +v.toFixed(1)), length: +far.d.toFixed(1) };

  // ---- the background: ambience and tubes of this very spot, no footsteps
  const quiet = async (at) => {
    const ev = [[0, (e) => e.ambience(mapId)]];
    for (let t = 0; t < 5; t += 1 / 30) ev.push([t, (e) => { e._ambT = 9; e.setLampClock(t); e.update(1 / 30); }]);
    const ch = await render(5, at, ev); return ch.map((c) => c.subarray(RATE * 3));
  };
  const floor = both(await quiet(ear), middle);
  res.ambience = dB(floor);
  const over = (e, f = floor) => +(dB(e) - dB(f)).toFixed(1);

  res.open = {};
  for (const g in GAITS) { const row = res.open[g] = {}; for (const d of [2, 3, 5, 6, 8, 10, 15, 18, 20, 25, 30]) if (d < far.d - 0.3) row[d] = over(await level(ear, on(d), g)); }
  const O = res.open;
  need(O.bieg[25] >= 10, `bieg z 25 m: ${O.bieg[25]} dB nad tłem`); need(O.trucht[18] >= 8, `trucht z 18 m: ${O.trucht[18]}`);
  need(O.kucki[5] >= 3, `kucki z 5 m: ${O.kucki[5]}`); need(O.klawisz[2] >= 3 && O.klawisz[6] < 0, `klawisz chodu: ${O.klawisz[2]} z 2 m, ${O.klawisz[6]} z 6 m`);

  // ---- behind a wall: same floor, same distance, no line of sight, a way round
  const spots = [];
  const probe = new AudioEngine({ volume: 1 }); probe.setListener(...ear, 0, 0, -1); probe.setWorld(world, nav, map); probe.prop.settle(...ear);
  const pick = (test, score) => { let best = null, bs = 1e9; for (let i = 0; i < N; i++) { const p = [nav.px[i], nav.py[i], nav.pz[i]]; if (nav.comp[i] !== nav.main || !test(p)) continue; const s = score(p); if (s >= bs) continue; const loss = probe.prop.loss(p[0], p[1] + 0.7, p[2]), slab = probe.prop.slab; if (loss < 9) continue; const r = probe.prop.route(...p); if (!r) continue; bs = s; best = { p, loss: +loss.toFixed(1), slab, len: +r.len.toFixed(1), via: [r.x, r.y, r.z].map((v) => +v.toFixed(1)) }; } return best; };
  const flat = (p) => Math.hypot(p[0] - ear[0], p[2] - ear[2]);
  for (const d of [4, 6, 9, 13]) spots.push(['za ścianą ' + d + ' m', pick((p) => Math.abs(p[1] - A[1]) < 0.3 && Math.abs(flat(p) - d) < 1, (p) => Math.abs(flat(p) - d)), d]);
  spots.push(['piętro wyżej', pick((p) => p[1] - A[1] > 2.5 && flat(p) < 3, flat), 0], ['piętro niżej', pick((p) => p[1] - A[1] < -2, flat), 0]);
  res.hidden = {};
  for (const [name, s, d] of spots) {
    if (!s) { res.hidden[name] = null; continue; }
    const row = res.hidden[name] = { loss: s.loss, slab: s.slab, route: s.len, at: s.p.map((v) => +v.toFixed(1)), via: s.via, dist: +Math.hypot(s.p[0] - ear[0], s.p[1] + 0.7 - ear[1], s.p[2] - ear[2]).toFixed(1) };
    for (const g of ['bieg', 'trucht', 'kucki', 'klawisz']) row[g] = over(await level(ear, s.p, g));
    const open = await level(ear, on(Math.max(2, row.dist)), 'bieg');
    row.quieterThanOpen = +(over(open) - row.bieg).toFixed(1);
    const tone = async (p) => { const ch = await render(0.6, ear, [[0, step(p, 'bieg')]]); return dB(loudest(band(ch[0], 2000, 8000)) + loudest(band(ch[1], 2000, 8000))) - dB(loudest(band(ch[0], 100, 800)) + loudest(band(ch[1], 100, 800))); };
    row.duller = +((await tone(on(Math.max(2, row.dist)))) - (await tone(s.p))).toFixed(1);
  }

  // ---- direction: one runner 6 m down the corridor, the head turns
  res.directions = {};
  const src = on(6), base = Math.atan2(src[0] - ear[0], -(src[2] - ear[2])) * 180 / Math.PI;
  for (let a = 0; a < 360; a += 45) {
    const ch = await render(0.6, ear, [[0, step(src, 'bieg')]], { deg: base - a });
    const l = band(ch[0], 1500, 9000), r = band(ch[1], 1500, 9000);
    const thr = Math.sqrt(Math.max(loudest(l), loudest(r))) * 0.5; let on0 = 0; while (on0 < l.length && Math.abs(l[on0]) < thr && Math.abs(r[on0]) < thr) on0++;
    const i0 = Math.max(0, on0 - 48), n = 480; let el = 0, er = 0; for (let i = i0; i < i0 + n; i++) { el += l[i] * l[i]; er += r[i] * r[i]; }
    let best = 0, bv = -1e9; for (let k = -48; k <= 48; k++) { let s = 0; for (let i = i0; i < i0 + n; i++) s += ch[0][i] * (ch[1][i + k] || 0); if (s > bv) { bv = s; best = k; } }
    const row = res.directions[a] = { rightLouderDb: +(dB(er) - dB(el)).toFixed(1), rightFirstMs: +(-best / 48).toFixed(2) }, side = Math.sin(a * Math.PI / 180);
    need(Math.abs(side) < 0.1 ? Math.abs(row.rightLouderDb) < 3 : side * row.rightLouderDb > 3 && side * row.rightFirstMs > 0.1, `kierunek ${a}: ${JSON.stringify(row)}`);
  }

  // ---- own body and own gun
  const enemy8 = await level(ear, on(8), 'bieg'), jog8 = await level(ear, on(8), 'trucht');
  res.own = {};
  for (const g in GAITS) { res.own[g] = over(await level(ear, A, g, { own: true })); }
  res.ownUnderEnemy8 = { bieg: +(over(enemy8) - res.own.bieg).toFixed(1), trucht: +(over(jog8) - res.own.trucht).toFixed(1) };
  need(res.ownUnderEnemy8.bieg >= 8 && res.ownUnderEnemy8.trucht >= 8, `własne kroki za głośne: ${JSON.stringify(res.ownUnderEnemy8)}`);
  const breath = async (l) => both(await render(3, ear, [...Array(90)].map((_, i) => [i / 30, (e) => { e.breathing(l); e.update(1 / 30); }])), loudest);
  res.breath = { zadyszka: over(await breath(1)), lekka: over(await breath(0.35)) };
  need(res.breath.zadyszka < over(jog8), 'oddech głośniejszy niż trucht z 8 m');

  res.afterShots = {};
  const def = (await import('../js/weapons/defs.js')).WEAPONS.sokol;
  for (const [name, n] of [['jeden strzał', 1], ['seria 12', 12]]) {
    const gap = 60 / def.rpm, T0 = (n - 1) * gap, T = T0 + 4.6, shots = [...Array(n)].map((_, i) => [i * gap, (e) => e.gunshot(def, ear[0], ear[1], ear[2], { own: true })]);
    const alone = await render(T, ear, shots), row = res.afterShots[name] = {};
    for (const t of [0.3, 0.6, 0.9, 1.2, 2, 4]) {
      const mix = await render(T, ear, [...shots, [T0 + t, step(on(10), 'bieg')]]), from = Math.round((T0 + t) * RATE), len = Math.round(0.45 * RATE);
      const part = [0, 1].map((c) => { const o = new Float32Array(len); for (let i = 0; i < len; i++) o[i] = mix[c][from + i] - alone[c][from + i]; return o; });
      const tail = Math.max(middle(weigh(alone[0].slice(from, from + len))), middle(weigh(alone[1].slice(from, from + len))));
      row[t] = { step: over(both(part, loudest)), tail: over(tail) };
    }
    need(row[1.2].step > row[4].step - 4 && row[1.2].step > row[1.2].tail + 6, `${name}: po 1,2 s krok nadal zagłuszony (${JSON.stringify(row[1.2])})`);
  }
  let peak = 0;
  { const ev = []; for (let k = 0; k < 6; k++) for (let t = 0.02 * k; t < 2; t += 0.34) ev.push([t, step(on(1.5 + k * 2), 'bieg', { id: k + 1, own: k === 0 })]);
    for (const c of await render(2.2, ear, ev)) for (const v of c) peak = Math.max(peak, Math.abs(v)); }
  res.peakSixRunners = +peak.toFixed(3); need(peak < 0.9, 'przesterowanie');
  return res;
}

/**
 * Loudness of the world in dBFS at the player's own volume setting: [peak, loudest 40 ms RMS, the same A-weighted].
 * Engine may be another build of the sound engine, to compare two versions on the same spot.
 */
export async function measureLevels(game, ear, dir, { volume = 0.8, Engine = AudioEngine, onStep = game.onStep } = {}) {
  const { world, nav, map } = game, random = Math.random, out = {};
  const at = (d, y = 0) => [ear[0] + dir[0] * d, ear[1] - 1.54 + y, ear[2] + dir[2] * d];
  const def = (await import('../js/weapons/defs.js')).WEAPONS.sokol;
  const run = async (f, seconds = 0.9, from = 0, stat = loudest) => {
    let pk = 0, rms = 0, a = 0;
    for (let k = 0; k < 3; k++) {
      let s = 11 + 31 * k; Math.random = () => { s = (Math.imul(s, 1664525) + 1013904223) | 0; return (s >>> 0) / 4294967296; };
      let ch;
      try {
        const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE), e = new Engine({ volume });
        e.setListener(...ear, ...dir); e.setWorld(world, nav, map); e.prop.settle(...ear); e._attach(ctx, true);
        if (from) for (let t = 0.128; t < seconds - 0.1; t += 1 / 30) { const q = Math.round(t * RATE / 128) * 128, u = t; ctx.suspend(q / RATE).then(() => { e._ambT = 9; e.setLampClock(u); e.update(1 / 30); ctx.resume(); }); }
        const go = () => { try { f(e); } finally { ctx.resume(); } };
        ctx.suspend(0.064).then(go);
        const b = await ctx.startRendering(); ch = [b.getChannelData(0).subarray(from * RATE), b.getChannelData(1).subarray(from * RATE)];
      } finally { Math.random = random; }
      for (const c of ch) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > pk) pk = v; }
      rms += Math.max(stat(ch[0]), stat(ch[1])) / 3; a += both(ch, stat) / 3;
    }
    return [dB(pk * pk), dB(rms), dB(a)];
  };
  const step = (p, gait, own = false) => (e) => { const [speed, crouch] = GAITS[gait], a = { id: 5, crouch, body: { x: p[0], y: p[1], z: p[2], groundMat: 'tile' } }; onStep.call({ audio: e, auth: false, local: own ? a : null, player: { onStep() {} }, viewmodel: { footstep() {} } }, a, stepLoudness(speed, crouch)); };
  const p8 = at(8), h8 = at(8, 1.2), v = (p) => ({ x: p[0], y: p[1], z: p[2] });
  const list = {
    'klik menu': (e) => e.ui('click'), 'własny magazynek': (e) => e.foley('magIn', 1), 'własny zamek': (e) => e.foley('boltForward', 1),
    'trucht 8 m': step(p8, 'trucht'), 'bieg 8 m': step(p8, 'bieg'), 'bieg 20 m': step(at(20), 'bieg'), 'kucki 3 m': step(at(3), 'kucki'), 'klawisz chodu 2 m': step(at(2), 'klawisz'),
    'własny trucht': step(at(0), 'trucht', true), 'własny bieg': step(at(0), 'bieg', true),
    'przeładowanie wroga 8 m': (e) => e.foley('magIn', 0.8, v(h8)), 'zeskok wroga 8 m': (e) => e.land('tile', ...p8, 4),
    'trafienie w ścianę 8 m': (e) => e.impact('plaster', ...h8), 'łuska pod nogami': (e) => e.shell('tile', ...at(1.2), 'rifle'),
    'strzał wroga 10 m': (e) => e.gunshot(def, ...at(10, 1.4), {}), 'strzał wroga 25 m': (e) => e.gunshot(def, ...at(25, 1.4), {}), 'własny strzał': (e) => e.gunshot(def, ...ear, { own: true }),
  };
  for (const n in list) out[n] = await run(list[n]);
  out['skrzypnięcie, odgłos budynku'] = await run((e) => { e.ambience(game.mapId); e._amb && (e._ambT = 0); e.update(0.016); });
  out['tło i świetlówki'] = await run((e) => e.ambience(game.mapId), 4, 2, middle);
  return out;
}
