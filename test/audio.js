// Sound test bench: buttons for ears, offline measurements for machines.
import { AudioEngine, Propagation, stepReach, renderKey, SOUND_NAMES } from '../js/audio/audio.js';
import { WEAPONS, WEAPON_IDS } from '../js/weapons/defs.js';
import { World } from '../js/world/world.js';
import { NavGrid } from '../js/world/nav.js';

const SRATE = 48000;
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ analysis
function fftMag(x, at, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (x[at + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const w = (-2 * Math.PI) / len, wr = Math.cos(w), wi = Math.sin(w);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  const m = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i]);
  return m;
}

/** peak, loudest 100 ms window (dB), total RMS, centroid, time until the level stays 40 dB under the loudest 10 ms. */
export function measure(ch) {
  const n = ch[0].length, sr = SRATE;
  let peak = 0, bad = 0, sum = 0;
  const W = Math.round(0.01 * sr), blocks = new Float64Array(Math.ceil(n / W));
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let c = 0; c < ch.length; c++) {
      const v = ch[c][i];
      if (!Number.isFinite(v)) { bad++; continue; }
      const a = Math.abs(v); if (a > peak) peak = a;
      e += v * v;
    }
    e /= ch.length; sum += e; blocks[(i / W) | 0] += e / W;
  }
  let loud = 0, top = 0;
  for (let i = 0; i < blocks.length; i++) {
    let s = 0; for (let k = 0; k < 10 && i + k < blocks.length; k++) s += blocks[i + k];
    if (s / 10 > loud) loud = s / 10;
    if (blocks[i] > top) top = blocks[i];
  }
  let last = 0; for (let i = 0; i < blocks.length; i++) if (blocks[i] > top * 1e-4) last = i;
  let num = 0, den = 0;
  const N = 4096;
  for (let at = 0; at < Math.min(n, sr); at += N) {
    const m = fftMag(ch[0], at, N);
    for (let i = 1; i < m.length; i++) { const p = m[i] * m[i]; num += (p * i * sr) / N; den += p; }
  }
  const db = (e) => (e > 0 ? +(10 * Math.log10(e)).toFixed(1) : -120);
  return { peak: +peak.toFixed(3), loud: db(loud), rms: db(sum / n), centroid: den ? Math.round(num / den) : 0, dur: +((last + 1) * 0.01).toFixed(2), bad };
}

/** Runs `fn(engine)` on the real mixing graph inside an OfflineAudioContext. events: [[time, fn], ...] */
export async function scene(seconds, fn, { indoor = 0, volume = 1, events = null, occlusion = null, setup = null, place = null } = {}) {
  const LEAD = fn ? 0.128 : 0;
  seconds += LEAD;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SRATE), SRATE);
  const e = new AudioEngine({ volume });
  e._indoor = indoor;
  e.occlusion = occlusion;
  if (place) {
    const [x, y, z] = place.ear;
    e.setListener(x, y, z, 0, 0, -1);
    e.setWorld(place.world, place.nav, place.map || null);
    e.prop.settle(x, y, z);
  }
  e._attach(ctx, true);
  if (setup) setup(e);
  if (fn) events = [[LEAD, fn]];
  if (events) {
    const slots = new Map();
    for (const [t, f] of events) {
      const q = Math.max(1, Math.round((t * SRATE) / 128)) * 128;
      if (!slots.has(q)) slots.set(q, []);
      slots.get(q).push(f);
    }
    for (const [q, list] of slots) if (q < seconds * SRATE - 256) ctx.suspend(q / SRATE).then(() => { for (const f of list) f(e); ctx.resume(); });
  }
  const b = await ctx.startRendering();
  const cut = Math.round(LEAD * SRATE), ch = [b.getChannelData(0).subarray(cut), b.getChannelData(1).subarray(cut)];
  return { ch, engine: e, m: measure(ch) };
}

// ------------------------------------------------------------------ spectrogram
/** Draws waveform + spectrogram (log frequency 40 Hz .. 16 kHz, 60 dB range). */
export function draw(title, ch, width = 420, height = 150, seconds = 0) {
  const c = document.createElement('canvas'); c.width = width; c.height = height + 44;
  const g = c.getContext('2d'), x = ch[0], n = seconds ? Math.min(x.length, seconds * SRATE) : x.length;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#333'; g.beginPath();
  for (let i = 0; i < width; i++) {
    let lo = 0, hi = 0;
    for (let k = Math.floor((i / width) * n); k < ((i + 1) / width) * n; k++) { if (x[k] < lo) lo = x[k]; if (x[k] > hi) hi = x[k]; }
    g.moveTo(i + 0.5, 24 - hi * 18); g.lineTo(i + 0.5, 24.5 - lo * 18);
  }
  g.stroke();
  const N = 1024, img = g.createImageData(width, height), cols = [];
  let max = 1e-9;
  for (let i = 0; i < width; i++) { const m = fftMag(x, Math.max(0, Math.floor((i / width) * n) - N / 4), N); cols.push(m); for (let k = 1; k < m.length; k++) if (m[k] > max) max = m[k]; }
  for (let i = 0; i < width; i++) for (let j = 0; j < height; j++) {
    const f = 40 * Math.pow(400, 1 - j / height), k = Math.min(N / 2 - 1, (f * N) / SRATE);
    const k0 = Math.floor(k), v = cols[i][k0] + ((cols[i][k0 + 1] || 0) - cols[i][k0]) * (k - k0);
    const u = Math.max(0, 1 + (20 * Math.log10(v / max + 1e-9)) / 60), o = (j * width + i) * 4;
    img.data[o] = 255 * Math.min(1, u * 1.7); img.data[o + 1] = 255 * Math.max(0, u * 1.6 - 0.55); img.data[o + 2] = 255 * Math.max(0, 0.35 - Math.abs(u - 0.3)) * 1.6; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 44);
  g.fillStyle = '#000'; g.font = '11px sans-serif'; g.fillText(`${title}  ${(n / SRATE).toFixed(2)} s`, 4, 10);
  g.fillStyle = '#fff';
  for (const f of [100, 1000, 10000]) g.fillText(String(f), 2, 44 + height * (1 - Math.log(f / 40) / Math.log(400)));
  return c;
}
function showSpec(list) { const d = $('spec'); d.innerHTML = ''; d.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px'; for (const c of list) d.appendChild(c); }

// ------------------------------------------------------------------ automated run
const P = { x: 0, y: 1.6, z: -5 };
export function soundList() {
  const L = [];
  for (const id of WEAPON_IDS) {
    const d = WEAPONS[id];
    L.push([`shot/${id}`, 2.5, (e) => e.gunshot(d, 0, 0, 0, { own: true })]);
    if (d.suppressible) L.push([`sup/${id}`, 2.5, (e) => e.gunshot(d, 0, 0, 0, { own: true, suppressed: true })]);
    L.push([`far40/${id}`, 3, (e) => e.gunshot(d, 0, 1.6, -40, {})]);
  }
  L.push(['explosion', 3.5, (e) => e.explosion(0, 0, -6)], ['flashbang', 3, (e) => e.flashbang(0, 0, -6)], ['smoke', 4, (e) => e.smoke(0, 0, -4)]);
  L.push(['dry', 0.6, (e) => e.dry()], ['ring', 5, (e) => e.ring(1)], ['hitmark', 0.4, (e) => e.hitmark(false)], ['hitmark kill', 0.6, (e) => e.hitmark(true)]);
  for (const n of SOUND_NAMES.foley) L.push([`foley/${n}`, 1.2, (e) => e.foley(n)]);
  for (const m of SOUND_NAMES.materials) {
    L.push([`step own/${m}`, 0.9, (e) => e.footstep(m, 0, 0, 0, 0.5, true)], [`step 5m/${m}`, 0.9, (e) => e.footstep(m, 0, 0, -5, 0.8, false)]);
    L.push([`land/${m}`, 1.2, (e) => e.land(m, 0, 0, 0, 5)], [`impact/${m}`, 1.4, (e) => e.impact(m, P.x, P.y, P.z)]);
    L.push([`shell/${m}`, 1.2, (e) => e.shell(m, 0.8, 0, -0.6, 'rifle')]);
  }
  L.push(['shell/shotgun', 1.2, (e) => e.shell('concrete', 0.8, 0, -0.6, 'shotgun')], ['shell/pistol', 1.2, (e) => e.shell('concrete', 0.8, 0, -0.6, 'pistol')]);
  L.push(['ricochet', 1.4, (e) => e.ricochet(P.x, P.y, P.z)], ['whizz', 0.8, (e) => e.whizz(0.6, 1.6, 0.4)]);
  L.push(['bodyHit', 0.8, (e) => e.bodyHit(P.x, P.y, P.z, false)], ['bodyHit head', 0.8, (e) => e.bodyHit(P.x, P.y, P.z, true)], ['bodyFall', 1.6, (e) => e.bodyFall(P.x, 0, P.z)]);
  L.push(['heartbeat', 1, (e) => { e.heartbeat(1); e.update(1 / 60); }], ['breathing', 1.2, (e) => { e.breathing(1); e.update(1 / 60); }]);
  for (const n of SOUND_NAMES.ui) L.push([`ui/${n}`, 0.8, (e) => e.ui(n)]);
  for (const n of SOUND_NAMES.jingle) L.push([`jingle/${n}`, 10, (e) => e.jingle(n)]);
  for (const n of SOUND_NAMES.ambience) L.push([`ambience/${n}`, 6, (e) => e.ambience(n)]);
  return L;
}

export async function runAll(indoor = 0) {
  const rows = [], errors = [];
  for (const [name, sec, fn] of soundList()) {
    try {
      const { m } = await scene(sec, fn, { indoor });
      if (m.bad) errors.push(`${name}: ${m.bad} non-finite samples`);
      if (m.peak > 1) errors.push(`${name}: peak ${m.peak}`);
      if (m.peak < 0.002) errors.push(`${name}: silent (${m.peak})`);
      rows.push({ name, ...m });
    } catch (e) { errors.push(`${name}: ${e.message}`); rows.push({ name, peak: 0, loud: 0, rms: 0, centroid: 0, dur: 0, bad: -1 }); }
  }
  // Loudness ordering by class averages.
  const avg = (f) => { const l = rows.filter(f); return +(l.reduce((s, r) => s + r.loud, 0) / l.length).toFixed(1); };
  const cls = (...c) => avg((r) => r.name.startsWith('shot/') && c.includes(WEAPONS[r.name.slice(5)].cls));
  const order = { suppressed: avg((r) => r.name.startsWith('sup/')), pistol: cls('pistol'), smg: cls('smg'), rifle: cls('rifle'), lmg: cls('lmg'), marksman: cls('marksman'), shotgun: cls('shotgun'), sniper: cls('sniper'), explosion: avg((r) => r.name === 'explosion') };
  if (!(order.suppressed < order.pistol && order.pistol < order.rifle && order.rifle < order.shotgun && order.rifle < order.sniper && Math.max(order.shotgun, order.sniper) < order.explosion)) errors.push('loudness ordering is wrong');
  const res = { rows, errors, order };
  window.lastRun = res;
  $('report').innerHTML = `<h2>${errors.length ? `<span class="err">Błędy: ${errors.join('; ')}</span>` : 'Bez błędów'}</h2><pre>${JSON.stringify(order)}</pre>` +
    '<table><tr><th>dźwięk</th><th>szczyt</th><th>głośność 100 ms dB</th><th>RMS dB</th><th>środek Hz</th><th>czas s</th></tr>' +
    rows.map((r) => `<tr><td>${r.name}</td><td>${r.peak}</td><td>${r.loud}</td><td>${r.rms}</td><td>${r.centroid}</td><td>${r.dur}</td></tr>`).join('') + '</table>';
  return res;
}

// ------------------------------------------------------------------ space: where a sound comes from and how loud it is
const dB = (x) => (x > 0 ? +(20 * Math.log10(x)).toFixed(1) : -120);
const top = (x) => { let p = 0; for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i])); return p; };
/** Loudest 30 ms of a band, two octave-steep filters on each side. */
export function bandLevel(x, lo, hi) {
  const y = Float32Array.from(x);
  for (let pass = 0; pass < 4; pass++) {
    const high = pass < 2, w = (2 * Math.PI * (high ? lo : hi)) / SRATE, c = Math.cos(w), al = Math.sin(w) / 1.414, a0 = 1 + al;
    const b1 = high ? -(1 + c) : 1 - c, b0 = high ? (1 + c) / 2 : (1 - c) / 2;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) { const v = y[i], o = (b0 * v + b1 * x1 + b0 * x2 + 2 * c * y1 - (1 - al) * y2) / a0; x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o; }
  }
  const n = Math.round(0.03 * SRATE);
  let best = 0;
  for (let i = 0; i + n <= y.length; i += n >> 2) { let s = 0; for (let k = 0; k < n; k++) s += y[i + k] * y[i + k]; best = Math.max(best, s / n); }
  return Math.sqrt(best);
}
/** Milliseconds by which the left ear hears it first. */
function earDelay(l, r) {
  let best = 0, bv = -Infinity;
  for (let k = -48; k <= 48; k++) { let s = 0; for (let i = 60; i < 4096; i++) s += l[i] * (r[i + k] || 0); if (s > bv) { bv = s; best = k; } }
  return +(best / 48).toFixed(2);
}
const GAIT = { bieg: { reach: 28, gait: 3 }, trucht: { reach: 20, gait: 3 }, marsz: { reach: 14, gait: 2 }, kucki: { reach: 5, gait: 1 }, skradanie: { reach: 2.5, gait: 0 } };
const step = (x, y, z, how, mat = 'concrete') => (e) => e.footstep(mat, x, y, z, 0.8, false, GAIT[how]);

/** Two rooms joined by one doorway, stairs to an identical storey above a concrete slab. */
export function house(mat = 'brick', th = 0.12) {
  const w = new World(), H = 2.7, U = H + 0.25;
  w.addBox(-6, -0.3, -6, 6, 0, 6, 'concrete');
  w.addBox(-6, H, -6, 4.4, U, 6, 'concrete'); w.addBox(4.4, H, -1, 6, U, 6, 'concrete'); w.addBox(4.4, H, -6, 6, U, -5.6, 'concrete');
  w.addBox(-6, U + H, -6, 6, U + H + 0.25, 6, 'concrete');
  for (const y of [0, U]) {
    w.addBox(-6.3, y, -6, -6, y + H, 6, 'brick'); w.addBox(6, y, -6, 6.3, y + H, 6, 'brick');
    w.addBox(-6.3, y, -6.3, 6.3, y + H, -6, 'brick'); w.addBox(-6.3, y, 6, 6.3, y + H, 6.3, 'brick');
  }
  w.addBox(-th / 2, 0, -6, th / 2, H, 4.6, mat); w.addBox(-th / 2, 2.2, 4.6, th / 2, H, 6, mat);
  for (let i = 0; i < 16; i++) w.addBox(4.4, (i * U) / 16, -5.58 + 0.28 * i, 6, ((i + 1) * U) / 16, -5.3 + 0.28 * i, 'concrete');
  w.build();
  const nav = new NavGrid(w, { min: [-6.3, -1, -6.3], max: [6.3, 5, 6.3] });
  nav.build();
  return { world: w, nav, ear: [-2, 1.62, 0] };
}

/** Direction, distance, walls and storeys, measured on finished renders. Returns { errors, ... } for machines and people. */
export async function runSpace() {
  const errors = [], res = { directions: [], reach: {}, walls: {}, storeys: {}, own: {}, ambience: {} };
  const need = (ok, text) => { if (!ok) errors.push(text); };

  for (const a of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const t = (a * Math.PI) / 180, { ch } = await scene(0.5, step(5 * Math.sin(t), 1.55, -5 * Math.cos(t), 'bieg'));
    const row = { angle: a, levelDb: +(dB(bandLevel(ch[1], 3000, 12000)) - dB(bandLevel(ch[0], 3000, 12000))).toFixed(1), rightFirstMs: -earDelay(ch[0], ch[1]) || 0 };
    row.brightDb = +(dB(bandLevel(ch[0], 4000, 12000) + bandLevel(ch[1], 4000, 12000)) - dB(bandLevel(ch[0], 300, 1500) + bandLevel(ch[1], 300, 1500))).toFixed(1);
    res.directions.push(row);
    const side = Math.sin(t);
    need(Math.abs(side) < 0.1 ? Math.abs(row.levelDb) < 1.5 : side * row.levelDb > 4, `kierunek ${a}: ${row.levelDb} dB`);
    need(Math.abs(side) < 0.1 ? Math.abs(row.rightFirstMs) < 0.05 : side * row.rightFirstMs > 0.2, `kierunek ${a}: ${row.rightFirstMs} ms`);
  }
  need(res.directions[0].brightDb > res.directions[4].brightDb + 3, 'przód i tył brzmią tak samo');
  const up = await scene(0.5, step(0, 4.6, -3, 'bieg')), down = await scene(0.5, step(0, -1.4, -3, 'bieg'));
  res.aboveBelowDb = +(dB(bandLevel(up.ch[0], 6000, 9000)) - dB(bandLevel(down.ch[0], 6000, 9000))).toFixed(1);
  need(res.aboveBelowDb > 6, 'góra i dół brzmią tak samo');

  const floor = async (name) => { const { ch } = await scene(4, (e) => e.ambience(name)); return bandLevel(ch[0].subarray(2 * SRATE), 800, 5000); };
  for (const n of ['yard', 'estate', 'hall', 'ward', 'attic', 'works']) res.ambience[n] = dB(await floor(n));
  for (const g in GAIT) {
    const R = GAIT[g].reach, at = async (d) => { let s = 0; for (let k = 0; k < 3; k++) s += bandLevel((await scene(0.45, step(0, 0, -d, g))).ch[0], 800, 5000) / 3; return dB(s); };
    const row = { reach: R, near: await at(Math.max(1.7, R * 0.2)), edge: await at(Math.max(1.8, R * 0.95)), beyond: await at(R * 1.4 + 1) };
    res.reach[g] = row;
    need(row.near > row.edge && row.edge > -66, `${g}: za cicho na granicy słyszalności (${row.edge} dB)`);
    need(row.beyond < -100, `${g}: słychać za daleko`);
    const own = await scene(0.45, (e) => e.footstep('concrete', 0, 0, 0, 0.8, true, GAIT[g])), other = await scene(0.45, step(1.2, 0, -1.2, g));
    res.own[g] = { own: dB(top(own.ch[0])), otherAt2m: dB(top(other.ch[1])) };
    need(res.own[g].own < res.own[g].otherAt2m - 4, `${g}: własne kroki za głośne`);
  }

  let last = 0;
  for (const [mat, th] of [['wood', 0.05], ['plaster', 0.1], ['brick', 0.12], ['brick', 0.25], ['concrete', 0.3]]) {
    const place = house(mat, th), P = new Propagation(place.world);
    P.setMap(place.nav, null); P.settle(...place.ear);
    const loss = P.loss(3, 0.7, 0), way = { ...P.route(3, 0, 0) };
    const direct = (await scene(0.5, (e) => { e.route = () => null; step(3, 0, 0, 'bieg')(e); }, { place })).ch[0], both = (await scene(0.5, step(3, 0, 0, 'bieg'), { place })).ch[0];
    res.walls[`${mat} ${th} m`] = { lossDb: +loss.toFixed(1), throughHighs: dB(bandLevel(direct, 1000, 6000)), withDoorway: dB(bandLevel(both, 1000, 6000)), doorway: [way.x, way.y, way.z].map((v) => +v.toFixed(1)), pathM: +way.len.toFixed(1) };
    need(loss > last, `${mat} ${th}: ściana nie tłumi mocniej od cieńszej`); last = loss;
    need(Math.abs(way.x) < 0.7 && way.z > 4 && way.len > 9, `${mat} ${th}: dźwięk nie idzie przez drzwi`);
  }
  const place = house();
  for (const g of ['bieg', 'marsz', 'skradanie']) { const x = (await scene(0.5, step(-2.5, 2.95, -1, g), { place })).ch[0]; res.storeys[`nad głową: ${g}`] = { low: dB(bandLevel(x, 50, 400)), high: dB(bandLevel(x, 1500, 8000)) }; }
  const below = (await scene(0.5, step(-2.5, 0, -1, 'bieg'), { place: { ...place, ear: [-2, 4.57, 0] } })).ch[0];
  res.storeys['pod nogami: bieg'] = { low: dB(bandLevel(below, 50, 400)), high: dB(bandLevel(below, 1500, 8000)) };
  const o = res.storeys['nad głową: bieg'];
  need(o.low > o.high + 18 && o.low > -40, 'krok piętro wyżej nie jest głuchy i ciężki');
  need(res.storeys['pod nogami: bieg'].low < o.low, 'krok z dołu głośniejszy niż z góry');
  need(stepReach(5.7) > 27 && Math.abs(stepReach(2.05) - 14) < 1 && Math.abs(stepReach(1.5, 1) - 5) < 0.8 && stepReach(1.65, 0, true) < 3.2, 'prawo zasięgu kroków');
  res.errors = errors;
  window.lastSpace = res;
  $('report').innerHTML = `<h2>${errors.length ? `<span class="err">Błędy: ${errors.join('; ')}</span>` : 'Przestrzeń bez błędów'}</h2><pre>${JSON.stringify(res, null, 1)}</pre>`;
  return res;
}

/** Six shooters on full auto for five seconds, with everything else going on around them. */
export async function stress(seconds = 5, indoor = 0) {
  const guns = ['sokol', 'jastrzab', 'wrobel', 'kos', 'zuraw', 'jaskolka'];
  const at = [[0, 1.6, 0], [6, 1.6, -4], [-9, 1.6, -7], [14, 1.6, 6], [-3, 4.6, 12], [30, 1.6, -20]];
  const ev = [], count = [];
  for (let s = 0; s < 6; s++) {
    const d = WEAPONS[guns[s]], p = at[s];
    for (let t = 0.02 + s * 0.013; t < seconds; t += 60 / d.rpm) {
      ev.push([t, (e) => { e.gunshot(d, p[0], p[1], p[2], { own: s === 0 }); }]);
      ev.push([t + 0.03, (e) => { e.impact('concrete', p[0] * 0.5 + 2, 1, -6); e.whizz(0.5, 1.6, 0.3); }]);
      ev.push([t + 0.45, (e) => e.shell('concrete', p[0], 0, p[2], 'rifle')]);
    }
    for (let t = 0.1 + s * 0.05; t < seconds; t += 0.36) ev.push([t, (e) => e.footstep('wood', p[0], 0, p[2], 0.8, s === 0)]);
  }
  for (let t = 0; t < seconds; t += 1 / 60) ev.push([t, (e) => { e.setListener(0, 1.6, 0, Math.sin(t), 0, -Math.cos(t)); e.heartbeat(0.8); e.breathing(0.7); e.update(1 / 60); count.push(e.activeVoices()); }]);
  const t0 = performance.now();
  const { ch, engine, m } = await scene(seconds, null, { indoor, events: ev });
  let clipped = 0; for (const c of ch) for (let i = 0; i < c.length; i++) if (Math.abs(c[i]) > 0.95) clipped++;
  return { m, voicesPeak: Math.max(...count), voicesMean: +(count.reduce((a, b) => a + b, 0) / count.length).toFixed(1), stats: { ...engine.stats }, over095: clipped / (ch[0].length * 2), renderMs: Math.round(performance.now() - t0), ch };
}

/** No calls may throw before unlock(), with a blocked context, or with rubbish arguments. */
export function safety() {
  const errors = [];
  const callAll = (e, tag) => {
    const d = WEAPONS.sokol, N = NaN;
    const calls = {
      setVolume: () => e.setVolume(0.5), setListener: () => e.setListener(0, 0, 0, 0, 0, -1), setIndoor: () => e.setIndoor(1), setWorld: () => { e.setWorld(null); const h = house(); e.setWorld(h.world, h.nav, { wet: [{ min: [0, 0, 0], max: [1, 1, 1] }] }); e.update(1 / 60); e.footstep('tile', 0.5, 0, 0.5, 1); e.setWorld(h.world); e.setWeapon(d); e.setWeapon(null); },
      gunshot: () => { e.gunshot(d, 0, 0, 0, { own: true }); e.gunshot(d, 1, 2, 3); e.gunshot(null, 0, 0, 0, {}); e.gunshot(d, N, N, N, {}); },
      dry: () => e.dry(), foley: () => { e.foley('magIn'); e.foley('nope', 1, null); e.foley('magIn', 1, { x: 1, y: 1, z: 1 }); e.foley('magIn', 1, [1, 1, 1]); e.foley('magIn', N); },
      footstep: () => { e.footstep('metal', 0, 0, 0, 1, true); e.footstep(undefined, 3, 0, 0, 1, false); e.footstep('x', N, 0, 0, N); },
      land: () => { e.land('wood', 0, 0, 0, 5); e.land(null, 0, 0, 0); }, impact: () => e.impact('glass', 1, 1, 1), ricochet: () => e.ricochet(1, 1, 1), whizz: () => e.whizz(1, 1, 1),
      body: () => { e.bodyHit(1, 1, 1, true); e.bodyHit(1, 1, 1); e.bodyFall(1, 1, 1); }, shell: () => { e.shell('tile', 1, 0, 1, 'pistol'); e.shell('tile', 1, 0, 1, 'odd'); },
      blasts: () => { e.explosion(5, 0, 5); e.flashbang(5, 0, 5); e.smoke(5, 0, 5); e.ring(1); e.ring(N); }, body2: () => { e.heartbeat(1); e.breathing(1); e.heartbeat(N); },
      ui: () => { e.hitmark(true); e.ui('click'); e.ui('nope'); e.jingle('win'); e.jingle('nope'); }, ambience: () => { e.ambience('test'); e.ambience(null); e.ambience('menu'); }, update: () => { e.update(1 / 60); e.update(0); e.update(N); },
    };
    for (const k in calls) try { calls[k](); } catch (x) { errors.push(`${tag}.${k}: ${x.message}`); }
  };
  callAll(new AudioEngine({ volume: 0.5 }), 'before unlock');
  callAll(new AudioEngine(), 'no settings');
  const AC = window.AudioContext;
  window.AudioContext = function () { throw new Error('blocked by test'); };
  const b = new AudioEngine({ volume: 0.5 }); b.unlock(); callAll(b, 'constructor throws');
  window.AudioContext = undefined;
  const c = new AudioEngine({ volume: 0.5 }); c.unlock(); callAll(c, 'no AudioContext');
  window.AudioContext = AC;
  const o = new AudioEngine({ volume: 0.5 }); o._attach(new OfflineAudioContext(2, 48000, 48000), true); callAll(o, 'live graph');
  return errors;
}

/** Time to render every key of the library on this thread. */
export function renderCost(sr = SRATE) {
  const e = new AudioEngine(); e._attach(new OfflineAudioContext(2, 128, sr), true);
  const by = {}; let total = 0, samples = 0, worst = ['', 0];
  for (const b of e.store.banks.values()) for (let i = 0; i < b.n; i++) {
    const t = performance.now(), ch = renderKey(`${b.key}/${i}`, sr), ms = performance.now() - t;
    const k = b.key.split('/')[0]; by[k] = +((by[k] || 0) + ms).toFixed(1); total += ms; for (const c of ch) samples += c.length;
    if (ms > worst[1]) worst = [b.key, +ms.toFixed(1)];
  }
  return { totalMs: Math.round(total), megabytes: +((samples * 4) / 1048576).toFixed(1), worst, by };
}

Object.assign(window, { AudioEngine, Propagation, house, bandLevel, runSpace, WEAPONS, SOUND_NAMES, renderKey, measure, scene, draw, showSpec, soundList, runAll, stress, safety, renderCost, SRATE });

// ------------------------------------------------------------------ buttons
const engine = new AudioEngine({ volume: 0.8, loadout: { primary: 'sokol', secondary: 'szpak' } });
window.engine = engine;
engine.occlusion = () => +$('occ').value;
const pos = () => { const d = +$('dist').value; return [d * 0.5, 1.6, -d * 0.866]; };
const pad = (title, items) => {
  const h = document.createElement('h2'); h.textContent = title; $('pads').appendChild(h);
  for (const [label, fn] of items) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { engine.unlock(); fn(); }; $('pads').appendChild(b); }
};
$('unlock').onclick = () => engine.unlock();
$('run').onclick = () => runAll(+$('indoor').value);
$('space').onclick = () => runSpace();
$('vol').oninput = (e) => engine.setVolume(+e.target.value);
$('indoor').oninput = (e) => engine.setIndoor(+e.target.value);
$('dist').oninput = (e) => { $('distv').textContent = +e.target.value ? `${e.target.value} m` : '0 m (własny)'; };
const shot = (d) => { const p = pos(), own = +$('dist').value === 0; engine.gunshot(d, p[0], p[1], p[2], { own, suppressed: $('sup').checked }); };
pad('Strzał', WEAPON_IDS.map((id) => [WEAPONS[id].name, () => shot(WEAPONS[id])]));
pad('Seria', WEAPON_IDS.filter((id) => WEAPONS[id].modes.includes('auto')).map((id) => [WEAPONS[id].name, () => { let n = 12; const f = () => { shot(WEAPONS[id]); if (--n > 0) setTimeout(f, 60000 / WEAPONS[id].rpm); }; f(); }]));
pad('Obsługa broni', SOUND_NAMES.foley.map((n) => [n, () => engine.foley(n)]).concat([['dry', () => engine.dry()]]));
const m = SOUND_NAMES.materials;
let walk = 0;
pad('Kroki', m.map((x) => [x, () => { let n = 6; clearInterval(walk); const f = () => { const p = pos(); engine.footstep(x, p[0], 0, p[2], 0.8, +$('dist').value === 0); if (--n <= 0) clearInterval(walk); }; f(); walk = setInterval(f, 360); }]));
pad('Lądowanie', m.map((x) => [x, () => engine.land(x, 0, 0, 0, 5)]));
pad('Trafienia w materiał', m.map((x) => [x, () => { const p = pos(); engine.impact(x, p[0], 1.5, p[2] - 3); }]));
pad('Łuski', ['pistol', 'rifle', 'shotgun'].flatMap((k) => ['concrete', 'wood', 'metal', 'carpet'].map((x) => [`${k} / ${x}`, () => engine.shell(x, 0.6, 0, -0.5, k)])));
pad('Pociski i ciała', [['rykoszet', () => engine.ricochet(3, 1, -4)], ['świst', () => engine.whizz(0.5, 1.7, 0.4)], ['trafienie', () => engine.bodyHit(1, 1, -4, false)], ['głowa', () => engine.bodyHit(1, 1.6, -4, true)], ['upadek', () => engine.bodyFall(1, 0, -4)], ['znacznik', () => engine.hitmark(false)], ['znacznik zabójstwa', () => engine.hitmark(true)]]);
pad('Granaty', [['wybuch', () => { const p = pos(); engine.explosion(p[0], 0, p[2] - 5); }], ['błyskowy', () => { engine.flashbang(0, 0, -5); engine.ring(1); }], ['dymny', () => engine.smoke(0, 0, -4)], ['dzwonienie', () => engine.ring(0.6)]]);
pad('Ciało', [['serce wł.', () => engine.heartbeat(0.9)], ['serce wył.', () => engine.heartbeat(0)], ['oddech wł.', () => engine.breathing(0.9)], ['oddech wył.', () => engine.breathing(0)]]);
pad('Interfejs', SOUND_NAMES.ui.map((n) => [n, () => engine.ui(n)]));
pad('Muzyka', SOUND_NAMES.jingle.map((n) => [n, () => engine.jingle(n)]));
pad('Tło', SOUND_NAMES.ambience.map((n) => [n, () => engine.ambience(n)]).concat([['cisza', () => engine.ambience(null)]]));

let last = performance.now();
setInterval(() => {
  const now = performance.now(); engine.update((now - last) / 1000); last = now;
  if (engine.ctx) $('info').textContent = `${engine.ctx.state} · głosy ${engine.activeVoices()} · biblioteka ${Math.round(engine.progress * 100)}%`;
}, 16);
