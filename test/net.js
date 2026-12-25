// Network tests. Offline part: packets, playback smoothness, message cleaning. Online part: several real copies
// of the game in iframes, talking over the public room server, driven through window.H from the console.
import { Net, Packer, Track, unpack, single, HEAD, REC, cleanCode, netError } from '../js/net/net.js';
import { cleanEvent, cleanRoom, botCount, seats } from '../js/net/lobby.js';
import { WEAPON_IDS, modsFromBits } from '../js/weapons/defs.js';

const logBox = document.getElementById('log');
const results = [];
export function log(text, bad) { const p = document.createElement('div'); p.textContent = text; if (bad) p.className = 'bad'; logBox.append(p); }
function check(name, ok, info = '') { results.push({ name, ok: !!ok, info }); log(`${ok ? 'OK  ' : 'ZLE '} ${name} ${info}`, !ok); return !!ok; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 30) {
  const end = performance.now() + ms;
  while (performance.now() < end) { const v = fn(); if (v) return v; await wait(step); }
  return null;
}

// ---------------------------------------------------------------------------- offline
const actor = (over = {}) => ({
  id: 3, kind: 'local', alive: true, epoch: 7, yaw: 3.1, pitch: -0.4, crouch: 0.5, lean: -1, ads: 1, sprint: 0, hp: 87,
  body: { x: 12.345, y: -1.5, z: -20.01, vx: 3.3, vy: -2, vz: -5.7, grounded: false },
  weapon: { id: WEAPON_IDS[4], light: true, laser: false, suppressor: true, sight: 'holo', mods: { sight: 'holo', muzzle: 'suppressor', grip: 'angled', mag: 'fast', laser: true, light: true } }, action: () => 'reload', actionT: () => 0.5, ...over,
});

function packets() {
  const p = new Packer();
  p.begin(123456); p.add(actor(), WEAPON_IDS); p.add(actor({ kind: 'remote', id: 4 }), WEAPON_IDS);
  const b = p.bytes().slice().buffer;
  let n = 0, r = null;
  const t = unpack(b, (x) => { n++; r = { ...x }; });
  check('packet round trip', t === 123456 && n === 1 && r.id === 3 && r.epoch === 7 && Math.abs(r.x - 12.345) < 0.006 && Math.abs(r.yaw - 3.1) < 1e-3 && r.action === 'reload' && r.sight === 'holo' && r.suppressor && r.light && !r.laser && !r.grounded);
  const parts = modsFromBits(WEAPON_IDS[4], r.mods, r.sight);
  check('fitted parts travel in the packet', parts.muzzle === 'suppressor' && parts.grip === 'angled' && parts.mag === 'fast' && parts.laser && parts.light && parts.sight === 'holo', JSON.stringify(parts));
  check('single() reads owner and epoch', single(b) === (3 | (7 << 8)));
  check('single() refuses other sizes', single(new ArrayBuffer(0)) === -1 && single(new ArrayBuffer(HEAD + REC * 2)) === -1 && single(new ArrayBuffer(HEAD + REC)) === -1);
  let threw = false;
  for (let i = 0; i < 3000; i++) {
    const g = crypto.getRandomValues(new Uint8Array(Math.floor(Math.random() * 120)));
    if (i % 2 && g.length > 6) { g[0] = 2; g[5] = i % 5; }
    try { unpack(g.buffer, (x) => { if (!Number.isFinite(x.x + x.yaw)) threw = true; }); single(g.buffer); } catch { threw = true; }
  }
  check('3000 random packets do no harm', !threw);
}

/** A runner on a curvy path, sent at `hz` over a route with delay, jitter and loss, played back at 120 fps. */
function smooth(hz, jitter, loss, TrackClass = Track) {
  const tr = new TrackClass(), out = new Float32Array(12), q = [], rng = (() => { let s = 12345; return () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296); })();
  const pos = (t) => ({ x: Math.sin(t * 1.3) * 4, z: Math.cos(t * 0.9) * 4, vx: Math.cos(t * 1.3) * 5.2, vz: -Math.sin(t * 0.9) * 3.6 });
  const base = { y: 0, yaw: 0, pitch: 0, vy: 0, crouch: 0, lean: 0, ads: 0, sprint: 0, alive: true, grounded: true, light: false, laser: false, suppressor: false, sight: 'iron', weapon: 0, action: 'none', actionT: 0, hp: 100 };
  let next = 0, prev = null, pv = null, worst = 0, sum = 0, n = 0, err = 0, frozen = 0;
  for (let ms = 0; ms < 20000; ms += 1000 / 120) {
    while (next <= ms) { if (rng() >= loss) q.push({ at: next + 40 + rng() * jitter, t: Math.round(next) + 5000, r: { ...base, ...pos(Math.round(next) / 1000) } }); next += 1000 / hz; }
    q.sort((a, b) => a.at - b.at);
    while (q.length && q[0].at <= ms) { const p = q.shift(); tr.push(p.r, p.t, ms); }
    if (!tr.sample(ms, out) || ms < 2000) { prev = null; continue; }
    if (prev) {
      const vx = (out[0] - prev[0]) * 120, vz = (out[2] - prev[1]) * 120;
      if (pv) { const jerk = Math.hypot(vx - pv[0], vz - pv[1]); worst = Math.max(worst, jerk); sum += jerk; n++; if (Math.hypot(vx, vz) < 0.2) frozen++; }
      pv = [vx, vz];
    } else pv = null;
    prev = [out[0], out[2]];
    const real = pos(ms / 1000 - 0.04 - tr.delay / 1000);
    err = Math.max(err, Math.hypot(real.x - out[0], real.z - out[2]));
  }
  return { mean: sum / n, worst, delay: tr.delay ?? 0, err, frozen };
}
function playback() {
  for (const [hz, jit, loss, lim] of [[30, 6, 0, 0.4], [60, 6, 0, 0.4], [30, 40, 0.05, 1.6], [60, 60, 0.1, 2.2]]) {
    const s = smooth(hz, jit, loss);
    check(`playback ${hz} Hz, jitter ${jit} ms, loss ${loss * 100}%`, s.mean < lim, `mean speed step ${s.mean.toFixed(3)} m/s, worst ${s.worst.toFixed(2)}, delay ${s.delay.toFixed(0)} ms`);
  }
  const tr = new Track(), o = new Float32Array(12), r = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 5, vy: 0, vz: 0, crouch: 0, lean: 0, ads: 0, sprint: 0 };
  for (let i = 0; i < 20; i++) { r.x = i * 0.1667; tr.push(r, 9000 + i * 33.3, 1000 + i * 33.3); tr.sample(1000 + i * 33.3, o); }
  for (let ms = 1700; ms < 2600; ms += 8) tr.sample(ms, o);
  check('silence: stops within reach and stops walking', Math.abs(o[0] - 19 * 0.1667) < 0.6 && o[5] === 0, `x ${o[0].toFixed(2)}`);
  r.x = 1; tr.push(r, 50, 2700); tr.sample(2708, o);
  check('sender clock started over: accepted', Math.abs(o[0] - 1) < 0.6);
  r.yaw = 3.1; tr.clear(); tr.push(r, 100, 3000); r.yaw = -3.1; tr.push(r, 133, 3033);
  tr.sample(3000, o); let bad = 0;
  for (let ms = 3000; ms < 3200; ms += 4) { tr.sample(ms, o); if (Math.abs(Math.abs(o[3]) - 3.14) > 0.06) bad++; }
  check('yaw takes the short way round', bad === 0);
}
function messages() {
  const a = { id: 1, slots: [null, { id: 'sokol' }, { id: 'szpak' }], loadout: { primary: 'sokol', secondary: 'szpak' } };
  const fire = { t: 'fire', i: 0, w: 'sokol', o: [0, 1, 0], d: [0, 0, -1], s: 0.01, r: 5, junk: 'x' };
  const f = cleanEvent(fire, a);
  check('fire is rebuilt and signed with the sender', f && f.i === 1 && f.junk === undefined);
  const bad = [{ ...fire, w: 'constructor' }, { ...fire, w: '__proto__' }, { ...fire, w: 'orzel' }, { ...fire, w: { toString: 1 } }, { ...fire, o: [0, null, 0] }, { ...fire, o: 'abc' }, { ...fire, d: [1e9, 0, 0] }, { ...fire, o: [NaN, 0, 0] },
    { t: 'hit', v: 1, a: 5, w: 'sokol', p: 'head', d: [0, 0, 1] }, { t: 'hit', v: 0, a: 'x', w: 'sokol', p: 'head', d: [0, 0, 1] }, { t: 'hit', v: 0, a: 5, w: 'sokol', p: 'nose', d: [0, 0, 1] },
    { t: 'throw', k: 'constructor', o: [0, 0, 0], v: [0, 0, 0] }, { t: 'throw', k: 'frag', o: [0, 0, 0], v: [0, 900, 0] }, { t: 'round' }, { t: 'kill', v: 0, f: 1 }, { t: 'dmg' }, { t: 'mend' }, { t: 'spawn' }];
  check('refused messages', bad.every((m) => cleanEvent(m, a) === null), bad.map((m, i) => (cleanEvent(m, a) ? i : '')).join(''));
  check('room settings are clamped', cleanRoom({ mode: 'constructor', map: 'x', players: 99, rounds: -4, skill: 'a' }).mode === 'duel' && cleanRoom({ players: 99 }).players === 4 && cleanRoom({ mode: 'ffa', players: 99 }).players === 10);
  check('seats and bots', botCount(cleanRoom({ players: 4 }), 3) === 1 && botCount(cleanRoom({ players: 2, fill: false }), 1) === 0 && seats(cleanRoom({ mode: 'waves' })) === 8);
  check('room code', cleanCode(' ab-c d9! ') === 'ABCD9' && netError('timeout').message.length > 20);
}

// ---------------------------------------------------------------------------- online
const frames = [];
async function open(n, query = '') {
  for (let i = 0; i < n; i++) {
    const f = document.createElement('iframe');
    f.src = '../index.html' + query; f.allow = 'autoplay; clipboard-write';
    document.getElementById('stage').append(f);
    const e = { f, errors: [], get w() { return f.contentWindow; }, get g() { return f.contentWindow.GRAFIT; } };
    frames.push(e);
    f.contentWindow.addEventListener('error', (x) => e.errors.push(x.message));
    f.addEventListener('load', () => {
      f.contentWindow.addEventListener('error', (x) => e.errors.push(x.message));
      f.contentWindow.addEventListener('unhandledrejection', (x) => e.errors.push('rejected: ' + (x.reason && x.reason.message)));
      for (const k of ['error', 'warn']) { const old = f.contentWindow.console[k]; f.contentWindow.console[k] = (...a) => { e.errors.push(k + ': ' + a.map((v) => (v && v.stack) || String(v)).join(' ').slice(0, 400)); old.apply(f.contentWindow.console, a); }; }
    });
    if (!await until(() => f.contentWindow.GRAFIT && f.contentWindow.GRAFIT.ui.current === 'main' || f.contentWindow.GRAFIT && f.contentWindow.GRAFIT.ui.current === 'online', 40000)) { check('game ' + i + ' boots', false); return frames; }
    const g = e.g;
    g.settings.name = ['Ala', 'Olek', 'Ela', 'Jan', 'Iga'][frames.length - 1] || 'Gracz'; g.settings.volume = 0; g.audio.setVolume(0);
    g.settings.quality = 'low'; g.renderer.setQuality('low');
  }
  return frames;
}
const bus = (i, name, arg) => frames[i].g.ui.bus.emit(name, arg);

/** Room with everybody in it and ready. */
async function leaveAll() {
  for (const f of frames) { f.g.ui.bus.emit('ui:leave'); f.g.ui.showMenu(); }
  await wait(500);
}
async function room(cfg, guests = frames.length - 1) {
  await leaveAll();
  bus(0, 'ui:host', cfg);
  const st = await until(() => frames[0].g.ui.lobbyState, 20000);
  if (!check('room created', !!st, st ? st.code : frames[0].g.ui.netError)) return null;
  for (let i = 1; i <= guests; i++) {
    const t = performance.now();
    bus(i, 'ui:join', { code: st.code });
    const ok = await until(() => frames[i].g.ui.lobbyState || frames[i].g.ui.netError, 25000);
    check(`guest ${i} joins`, ok && ok.players, `${Math.round(performance.now() - t)} ms ${typeof ok === 'string' ? ok : ''}`);
  }
  for (let i = 1; i <= guests; i++) bus(i, 'ui:ready', true);
  check('host sees everybody ready', await until(() => { const l = frames[0].g.ui.lobbyState; return l.players.length === guests + 1 && l.players.every((p) => p.ready); }, 5000));
  return st.code;
}
const phase = (i) => frames[i].g.game.phase;
const inGame = (i) => frames[i].g.game.running && !frames[i].g.game.attract;
async function live(ids = frames.map((f, i) => i), ms = 30000) {
  const ok = await until(() => ids.every((i) => inGame(i) && phase(i) === 'live'), ms);
  for (const i of ids) { const p = frames[i].g.input; p.locked = true; p.enabled = true; }
  return ok;
}
const actorOf = (i, id) => frames[i].g.game.byId.get(id);
/** Puts two players in a clear line of sight `d` metres apart, each on his own machine. */
function face(i, j, d = 7) {
  const gi = frames[i].g.game, gj = frames[j].g.game, w = gi.world, spots = [...gi.map.spawns.ffa, ...gi.map.pois];
  for (const s of spots) for (let k = 0; k < 16; k++) {
    const a = (k / 16) * 6.283, x = s.x + Math.sin(a) * d, z = s.z + Math.cos(a) * d, y = w.floorBelow(x, s.y + 1, z, 2);
    if (Math.abs(y - s.y) > 0.3 || !w.canStand(x, y + 0.02, z, 0.4, 1.8) || !w.canStand(s.x, s.y + 0.02, s.z, 0.4, 1.8) || !w.losClear(s.x, s.y + 1.4, s.z, x, y + 1.4, z)) continue;
    if (w.raycast(s.x, s.y + 1.3, s.z, (x - s.x) / d, 0, (z - s.z) / d, d, { t: 0 }, 'bullets')) continue;
    const A = gi.local.body, B = gj.local.body;
    Object.assign(A, { x: s.x, y: s.y, z: s.z, vx: 0, vy: 0, vz: 0 }); Object.assign(B, { x, y, z, vx: 0, vy: 0, vz: 0 });
    look(i, x, z); look(j, s.x, s.z);
    return true;
  }
  return false;
}
function look(i, x, z, pitch = -0.02) {
  const g = frames[i].g, b = g.game.local.body;
  g.player.aimYaw = Math.atan2(b.x - x, b.z - z); g.player.aimPitch = pitch; g.player.offX = g.player.offY = 0;
}
/** Holds the trigger of player i, turned to where he sees player j, until `stop` or time runs out. */
async function shoot(i, j, stop, ms = 6000) {
  const g = frames[i].g, id = frames[j].g.game.local.id, end = performance.now() + ms;
  let k = 0;
  g.input.keys.add('Mouse2');
  while (performance.now() < end && !stop()) {
    const t = g.game.byId.get(id).body; look(i, t.x, t.z, -0.03);
    if (++k % 4 < 2) g.input.keys.add('Mouse0'); else g.input.keys.delete('Mouse0');
    if (g.game.local.weapon.ammo === 0) g.input.hits.add('KeyR');
    await wait(25);
  }
  g.input.keys.delete('Mouse0'); g.input.keys.delete('Mouse2');
  return stop();
}
const agree = (what) => { const v = frames.filter((f, i) => inGame(i)).map((f) => JSON.stringify(what(f.g.game))); return v.every((x) => x === v[0]) ? v[0] : ''; };
const table = (g) => [g.round, [...g.scores].sort((a, b) => a[0] - b[0]), g.actors.map((a) => [a.id, a.alive, a.stats.kills, a.stats.deaths, Math.max(0, Math.round(a.hp))])];
const problems = () => frames.map((f, i) => f.errors.map((e) => i + ': ' + e)).flat();

/** Two people, first to two rounds, both sides shooting. */
async function duel(map = 'podworko') {
  if (!await room({ mode: 'duel', map, players: 2, rounds: 2, fill: false }, 1)) return;
  const t = performance.now();
  bus(0, 'ui:start', {});
  check('both reach the live round', await live([0, 1]), `${Math.round(performance.now() - t)} ms after start`);
  check('no bots, two seats', frames[1].g.game.actors.length === 2);
  for (const [i, j] of [[1, 0], [0, 1], [1, 0]]) {
    if (!await live([0, 1])) { check('next round goes live', false); return; }
    const r = frames[0].g.game.round;
    if (!check('found a line of sight', face(i, j))) return;
    await wait(400);
    const dead = () => !frames[j].g.game.local.alive;
    const hit0 = frames[j].g.game.local.hp;
    check(`round ${r}: ${i ? 'guest' : 'host'} shoots ${j ? 'guest' : 'host'}`, await shoot(i, j, dead), `hp ${hit0} -> ${frames[j].g.game.local.hp}`);
    await wait(500);
    check('both sides agree on score, kills and health', agree(table), agree(table));
    if (phase(0) === 'matchEnd') break;
    await until(() => phase(0) === 'countdown' && phase(1) === 'countdown', 9000);
  }
  check('match ends on both sides', phase(0) === 'matchEnd' && phase(1) === 'matchEnd', phase(0) + ' ' + phase(1));
  check('no errors', problems().length === 0, problems().join(' | '));
}
async function again() {
  bus(0, 'ui:rematch');
  check('everybody is back in the room', await until(() => frames.every((f, i) => !inGame(i) && f.g.ui.current === 'lobby'), 8000), frames.map((f) => f.g.ui.current).join(' '));
}

/** Parts, torches and quiet steps have to look the same on both screens, on a dark map. */
async function gear(map = 'szpital') {
  const L = frames[1].g.settings.loadout, keep = JSON.stringify(L);
  Object.assign(L, { primary: 'jaskolka', secondary: 'kos', mods: { jaskolka: { sight: 'holo', muzzle: 'comp', grip: 'vertical', mag: 'ext', laser: true, light: true }, kos: { sight: 'dot', muzzle: 'suppressor', grip: 'none', mag: 'fast', laser: false, light: false } } });
  if (!await room({ mode: 'duel', map, players: 3, rounds: 3, fill: true }, 1)) return;
  bus(0, 'ui:start', {});
  check('both reach the live round on ' + map, await live([0, 1], 40000));
  const me = frames[1].g.game.local, twin = () => actorOf(0, me.id).weapon, own = () => actorOf(1, me.id).weapon;
  const same = () => { const a = twin(), b = own(); return a.id === b.id && ['sight', 'muzzle', 'grip', 'mag', 'laser', 'light'].every((k) => a.mods[k] === b.mods[k]) && a.def.mag === b.def.mag; };
  check('the host sees every fitted part', await until(same, 3000) && twin().def.mag === 45, JSON.stringify(twin().mods));
  check('torches burn from the start in the dark', await until(() => own().light && twin().light, 2000));
  frames[1].g.game.toggleTorch(); check('switching the torch off reaches the host', await until(() => !twin().light, 2000));
  frames[1].g.game.toggleTorch(); check('and on again', await until(() => twin().light, 2000));
  me.cmd.slot = 2; me.equipSlot(2);
  check('the sidearm arrives with its own parts and no torch', await until(() => twin().id === 'kos' && same() && !twin().light, 3000), JSON.stringify(twin().mods));
  check('its suppressor counts', twin().suppressor && twin().def.mag === own().def.mag, twin().def.mag);
  check('lamps blink together', await until(() => { const [p, q] = [frames[0].g.game, frames[1].g.game]; return Math.abs((p.time + p.lampOff) - (q.time + q.lampOff)) < 0.25; }, 6000), JSON.stringify(frames.map((f) => +(f.g.game.time + f.g.game.lampOff).toFixed(2))));
  check('a bot plays along in the dark', frames[0].g.game.actors.some((a) => a.brain) && frames[1].g.game.actors.length === 3);
  check('no errors', problems().length === 0, problems().join(' | '));
  Object.assign(L, JSON.parse(keep));
}

/** A bare connection without a game behind it, for things a real page would never do. */
async function stranger(code, hello = {}) {
  const net = new Net(), got = [];
  net.onMessage = (l, m) => { got.push(m); if (m.t === 'ping') net.send(0, { t: 'pong', c: m.c }); };
  let lost = false; net.onLeave = () => { lost = true; };
  await net.join(code);
  const key = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hello) net.send(0, { t: 'hello', ver: 3, key, name: 'Obcy', loadout: {}, ...hello });
  return { net, got, key, get lost() { return lost; }, last: (t) => got.filter((m) => m.t === t).pop() };
}

/** Everything that can go wrong before a match. Needs one game. */
async function doors() {
  const g = frames[0].g, err = async (code) => { await leaveAll(); bus(0, 'ui:join', { code }); return until(() => g.ui.netError, 25000); };
  let t = performance.now();
  check('wrong code: clear message', /Nie ma pokoju/.test(await err('ZZZZ9')), `${Math.round(performance.now() - t)} ms "${g.ui.netError}"`);
  check('short code', /5 znaków/.test(await err('AB')));
  await leaveAll();
  bus(0, 'ui:host', {}); await wait(5); bus(0, 'ui:leave'); g.ui.showMenu(); await wait(4000);
  check('creating a room can be cancelled', g.net.role === 'off' && !g.lobby.active && g.ui.current === 'main', `${g.net.role} ${g.ui.current}`);
  bus(0, 'ui:host', {}); bus(0, 'ui:leave'); bus(0, 'ui:host', { mode: 'waves' });
  const st = await until(() => g.ui.lobbyState, 15000);
  check('cancel and create again at once', st && g.net.role === 'host' && st.config.mode === 'waves');
  const code = st.code, folk = [];
  const old = await stranger(code, { ver: 1 }); await until(() => old.last('bye'), 4000);
  check('another version is turned away with a reason', old.last('bye') && /wersj/.test(old.last('bye').why), old.last('bye')?.why);
  for (let i = 0; i < 7; i++) folk.push(await stranger(code));
  await wait(400);
  check('eight people fit, names stay apart', g.ui.lobbyState.players.length === 8 && new Set(g.ui.lobbyState.players.map((p) => p.name)).size === 8, g.ui.lobbyState.players.map((p) => p.name).join(', '));
  const nine = await stranger(code); await until(() => nine.last('full'), 4000);
  check('the ninth hears that the room is full', !!nine.last('full') && g.ui.lobbyState.players.length === 8);
  folk[0].net.send(0, { t: 'quit' }); await wait(500);
  check('a goodbye frees the seat at once', g.ui.lobbyState.players.length === 7);
  for (const f of folk) f.net.close(); nine.net.close(); old.net.close();
  await until(() => g.ui.lobbyState.players.length === 1, 12000);
  check('closed connections empty the room', g.ui.lobbyState.players.length === 1);
  g.net.peer.disconnect();
  const down = !g.net.peer.open, back = await until(() => g.net.peer && g.net.peer.open, 12000);
  check('host finds the way back to the room server', down && back);
  const again = await stranger(code).catch(() => null); await wait(300);
  check('and people can join again', again && g.ui.lobbyState.players.length === 2);
  if (again) again.net.close();
  await leaveAll();
  // The room server is out of reach.
  const w = frames[0].w, Real = w.Peer;
  w.Peer = function (a, b) { const o = { ...(typeof a === 'object' ? a : b), host: '127.0.0.1', port: 9, secure: false }; return typeof a === 'string' ? new Real(a, o) : new Real(o); };
  t = performance.now();
  bus(0, 'ui:host', {}); const e1 = await until(() => g.ui.netError, 16000);
  check('room server out of reach: clear message', /serwerem pokojów/.test(e1), `${Math.round(performance.now() - t)} ms "${e1}"`);
  w.Peer = Real;
}

/** A guest that lies. Needs one game (the host). */
async function liar() {
  await leaveAll();
  const g = frames[0].g;
  bus(0, 'ui:host', { mode: 'duel', map: 'podworko', players: 3, rounds: 9, fill: true });
  const st = await until(() => g.ui.lobbyState, 20000), a = await stranger(st.code), b = await stranger(st.code);
  for (const s of [a, b]) s.net.send(0, { t: 'ready', on: true });
  await wait(400); bus(0, 'ui:start', {});
  await until(() => a.last('load'), 5000); for (const s of [a, b]) s.net.send(0, { t: 'loaded' });
  check('match starts', await until(() => a.last('round') && phase(0) === 'live', 25000));
  const G = g.game, me = G.actors.find((x) => x.link === 1), other = G.actors.find((x) => x.link === 2);
  const raw = a.net.links.get(0), before = { hp: G.actors.map((x) => x.hp).join(), pos: JSON.stringify([other.body.x, other.body.z]) };
  for (const text of ['', '{', 'null', '[]', '{"t":5}', '{"t":"fire"}', '{"t":"__proto__"}', '"x"', '{"t":"hit","v":0,"a":1e999}', 'x'.repeat(9000)]) raw.conn.send(text);
  raw.conn.send(new Uint8Array([1, 2, 3]));
  const at = [me.body.x, 1.3, me.body.z], sh = { t: 'fire', i: 0, w: me.slots[1].id, o: at, d: [0, 0, -1], s: 0, r: 1 };
  for (const m of [{ t: 'round', n: 9, e: 1, s: [], sc: [] }, { t: 'kill', v: 0, f: 1 }, { t: 'dmg', v: 0, hp: 0, d: [0, 0, 0] }, { t: 'mend', w: 1, sc: [], st: [] }, { t: 'left', id: 0 }, { t: 'back' }, { t: 'lobby', list: [] }, { t: 'start' },
    { t: 'hit', v: 0, a: 9999, w: 'orzel', h: 1, p: 'head', d: [0, 0, 1] }, { t: 'hit', v: 0, a: 9999, w: me.slots[1].id, h: 1, p: 'head', d: [0, 0, 1] }, { t: 'hit', v: 0, a: 9999, w: 'olowek', h: 1, p: 'head', d: [0, 0, 1] },
    { t: 'throw', k: 'constructor', o: at, v: [0, 0, 0] }, { t: 'me', name: '<b>x</b>'.repeat(50), loadout: { primary: 'constructor', throwable: '__proto__' } }]) a.net.send(0, m);
  const p = new Packer();
  const state = (id, epoch) => { p.begin(performance.now()); p.add(actor({ id, epoch, body: { x: 50, y: 5, z: 50, vx: 0, vy: 0, vz: 0, grounded: true } }), WEAPON_IDS); a.net.sendState(p.bytes().slice()); };
  for (let i = 0; i < 20; i++) { state(other.id, other.epoch); state(0, G.local.epoch); state(me.id, (me.epoch + 1) & 255); await wait(10); }
  await wait(500);
  check('lies change nothing', phase(0) === 'live' && G.actors.map((x) => x.hp).join() === before.hp && JSON.stringify([other.body.x, other.body.z]) === before.pos && inGame(0), G.actors.map((x) => x.hp).join());
  const seen = b.got.length; a.net.send(0, sh); await wait(300);
  const f = b.got.slice(seen).find((m) => m.t === 'fire');
  check('a shot "by somebody else" is signed with the real shooter', f && f.i === me.id, f && f.i);
  const ammo = b.got.filter((m) => m.t === 'fire').length;
  for (let i = 0; i < 200; i++) a.net.send(0, sh); await wait(600);
  const n = b.got.filter((m) => m.t === 'fire').length - ammo;
  check('rate of fire is capped', n < 25, `${n} of 200 passed`);
  for (let i = 0; i < 6000 && !a.lost; i++) { raw.conn.send('{"t":"ready","on":true}'); if (i % 500 === 0) await wait(20); }
  check('a flood gets thrown out', await until(() => a.lost, 6000));
  check('host still runs', inGame(0) && phase(0) !== 'idle' && g.renderer.stats.fps > 5);
  b.net.close(); await leaveAll();
  const e = problems().filter((x) => !/Odrzucon/.test(x)); check('no errors', e.length === 0, e.join(' | '));
}

const sleepBots = () => { for (const a of frames[0].g.game.actors) if (a.brain) { a.brain = null; a.cmd.fire = false; a.cmd.mx = a.cmd.mz = 0; } };
/** Largest distance between where a player is and where the others draw him. */
const spread = () => {
  let d = 0;
  frames.forEach((f, i) => { if (!inGame(i)) return; const me = f.g.game.local; if (!me || !me.alive) return;
    frames.forEach((o, j) => { if (i === j || !inGame(j)) return; const p = actorOf(j, me.id); if (p) d = Math.max(d, Math.hypot(p.body.x - me.body.x, p.body.z - me.body.z)); }); });
  return d;
};

/** 1v1v1 plus a bot: movement, grenades, smoke, new weapons between rounds, pause, a player leaving. Three games. */
async function party() {
  frames[1].g.settings.loadout.throwable = 'frag'; frames[2].g.settings.loadout.throwable = 'smoke';
  if (!await room({ mode: 'duel', map: 'podworko', players: 4, rounds: 9, fill: true, skill: 0.3 }, 2)) return;
  const slow = frames[2].g; const real = slow.renderer.warmup.bind(slow.renderer);
  slow.renderer.warmup = async () => { await wait(2500); return real(); };          // a weak computer
  bus(0, 'ui:start', {});
  await until(() => inGame(0), 20000); sleepBots();
  check('the match waits for the slowest computer', slow.lobby.playing && inGame(0), '');
  check('1v1v1v1 goes live everywhere', await live());
  slow.renderer.warmup = real;
  check('four players, one of them a bot', agree((g) => g.actors.map((a) => a.name)).includes('Olek') && frames[2].g.game.actors.length === 4 && frames[2].g.game.actors.filter((a) => !a.human).length === 1, agree((g) => g.actors.map((a) => [a.name, a.color])));
  check('timers agree', Math.max(...frames.map((f) => f.g.game.timer)) - Math.min(...frames.map((f) => f.g.game.timer)) < 1.2, frames.map((f) => f.g.game.timer.toFixed(1)).join(' '));
  // Everybody runs around.
  let worst = 0;
  for (const f of frames) { f.g.input.keys.add('KeyW'); f.g.input.keys.add('ShiftLeft'); }
  for (let k = 0; k < 60; k++) { frames.forEach((f) => { f.g.player.aimYaw += 0.12; }); await wait(50); worst = Math.max(worst, spread()); }
  for (const f of frames) f.g.input.keys.clear();
  await wait(900);
  check('everybody is drawn where he is', spread() < 0.06, `standing ${spread().toFixed(3)} m, running up to ${worst.toFixed(2)} m behind`);
  // Smoke from a guest, then a grenade that kills the host.
  frames[2].g.input.hits.add('KeyG');
  check('smoke shows up everywhere', await until(() => frames.every((f) => f.g.projectiles.count > 0), 4000));
  const booms = frames.map(() => 0); frames.forEach((f, i) => { const o = f.g.game._detonate; f.g.game._detonate = function (...a) { booms[i]++; return o.apply(this, a); }; });
  await until(() => booms.every((b) => b > 0), 5000);
  check('and goes off once on every side', booms.every((b) => b === 1), booms.join(' '));
  check('guest has one left', frames[2].g.game.local.throwable.count === 1 && actorOf(0, 2).throwable.count === 1);
  booms.fill(0); face(1, 0, 3); frames[1].g.player.aimPitch = -1.2; await wait(300);
  const hp = frames[0].g.game.local.hp; frames[1].g.input.hits.add('KeyG');
  await until(() => booms.every((b) => b > 0), 7000); await wait(300);
  check('grenade from a guest hurts the host', frames[0].g.game.local.hp < hp, `hp ${hp} -> ${frames[0].g.game.local.hp}`);
  check('health agrees', agree((g) => g.actors.map((a) => [a.id, a.alive, Math.round(a.hp)])), agree((g) => g.actors.map((a) => [a.id, a.alive, Math.round(a.hp)])) || frames.map((f) => JSON.stringify(f.g.game.actors.map((a) => [a.id, a.alive, a.hp]))).join(' '));
  // A knife in the back.
  if (frames[2].g.game.local.alive && frames[1].g.game.local.alive) {
    face(1, 2, 1.1); frames[2].g.player.aimYaw += Math.PI; await wait(500); frames[1].g.input.hits.add('KeyV');
    check('pencil in the back kills', await until(() => !frames[2].g.game.local.alive, 2500), `hp ${frames[2].g.game.local.hp}`);
  }
  // New weapons count from the next round.
  frames[1].g.settings.loadout.primary = 'zuraw'; bus(1, 'ui:loadout');
  const r = frames[0].g.game.round;
  const h = frames[0].g.game; for (const a of h.actors) if (a !== h.local && a.alive) h._damage(a, 999, h.local, 'sokol', true, 'head', 0, 0, 1);
  check('next round starts', await until(() => frames.every((f, i) => f.g.game.round === r + 1) && frames.every((f, i) => phase(i) === 'live'), 15000)); sleepBots();
  await wait(700);
  check('new weapon in every hand', frames[1].g.game.local.weapon.id === 'zuraw' && actorOf(0, 1).weapon.id === 'zuraw' && actorOf(2, 1).weapon.id === 'zuraw', frames.map((f) => f.g.game.byId.get(1).weapon.id).join(' '));
  await live(); face(1, 0, 6); await wait(500);
  check('and it really hits', await shoot(1, 0, () => !frames[0].g.game.local.alive), `host hp ${frames[0].g.game.local.hp}`);
  // Pause: the world goes on.
  frames[2].g.input.onLockChange(false); await wait(200); const t = frames[2].g.game.time; await wait(500);
  check('pause online does not stop the world', frames[2].g.ui.paused && frames[2].g.game.time > t + 0.3);
  bus(2, 'ui:resume'); await wait(100); check('resume', !frames[2].g.ui.paused && !frames[2].g.ui.menuOpen);
  // One leaves from the pause page.
  bus(2, 'ui:leave');
  check('leaver is gone at once', await until(() => actorOf(0, 2).gone && actorOf(1, 2).gone, 3000) && frames[2].g.ui.current === 'main');
  await until(() => phase(0) === 'live' && phase(1) === 'live', 12000); sleepBots();
  check('the others play on', inGame(0) && inGame(1));
  check('no errors', problems().length === 0, problems().join(' | '));
}

/** Late guests, broken connections, a vanished tab, a leaving host. Three games. */
async function trouble() {
  const code = await room({ mode: 'duel', map: 'podworko', players: 2, rounds: 9, fill: false }, 1);
  bus(0, 'ui:start', {}); check('match runs', await live([0, 1]));
  bus(2, 'ui:join', { code });
  const l = await until(() => frames[2].g.ui.lobbyState, 15000); await wait(1500);
  check('late guest waits in the room', l && frames[2].g.ui.lobbyState.running && !inGame(2) && frames[2].g.ui.current === 'lobby' && inGame(0) && inGame(1));
  check('and does not disturb the match', frames[0].g.game.actors.length === 2 && phase(0) === 'live');
  // The guest's connection breaks in the middle of a round.
  const g = frames[1].g, h = frames[0].g, cutLink = () => g.net.links.get(0).conn.peerConnection.close();
  let t = performance.now(); face(0, 1); await wait(300); const pos = { ...g.game.local.body };
  cutLink();
  await until(() => !g.net.links.size, 3000);
  check('guest comes back by himself', await until(() => g.net.links.size && h.game.byId.get(1).link >= 0 && !g.lobby.retry, 20000), `${Math.round(performance.now() - t)} ms`);
  await wait(800);
  check('same life, same place', g.game.local.alive && Math.hypot(g.game.local.body.x - pos.x, g.game.local.body.z - pos.z) < 0.5 && inGame(1) && agree(table), agree(table));
  g.input.locked = true; face(1, 0); await wait(400);
  check('and can fight again', await shoot(1, 0, () => !h.game.local.alive), `host hp ${h.game.local.hp}`);
  // Away while a round ends and a new one begins.
  const r = h.game.round; g.lobby.net.join = (c) => wait(6500).then(() => { delete g.lobby.net.join; return g.lobby.net.join(c); });
  await wait(300); cutLink(); await until(() => h.game.round === r + 1 && h.game.phase === 'live', 15000);
  check('misses a round start, then catches up', await until(() => g.game.round === r + 1 && g.game.phase === 'live' && g.game.local.alive && g.game.local.epoch === h.game.byId.get(1).epoch, 15000) && await until(() => agree(table), 3000), agree(table) + ' ' + g.game.round + g.game.phase);
  // Half-dead link: no goodbye, just silence.
  const c = g.net.links.get(0); c.conn.send = () => {}; g.net.sendState = () => {}; t = performance.now();
  check('silence is noticed', await until(() => !h.net.links.has(c.id) && h.game.byId.get(1).link === -2 || h.game.byId.get(1).gone, 16000), `${Math.round(performance.now() - t)} ms`);
  delete g.net.sendState;
  await until(() => h.game.byId.get(1).link >= 0 || h.game.byId.get(1).gone, 25000); await wait(500);
  check('and healed', h.game.byId.get(1).link >= 0 && inGame(1), `link ${h.game.byId.get(1).link}`);
  // Back to the room, the late guest gets in.
  bus(0, 'ui:config', { players: 3 }); bus(0, 'ui:rematch');
  check('all three in the room', await until(() => frames.every((f, i) => f.g.ui.current === 'lobby' && f.g.ui.lobbyState && f.g.ui.lobbyState.players.length === 3), 8000), frames.map((f) => f.g.ui.current).join(' '));
  bus(0, 'ui:config', { players: 3 }); bus(1, 'ui:ready', true); bus(2, 'ui:ready', true); await wait(500);
  bus(0, 'ui:start', { mode: 'ffa', map: 'podworko', players: 3, rounds: 5, fill: false });
  check('late guest plays now', await live(), frames.map((f, i) => phase(i)).join(' '));
  check('ffa with three people', agree((x) => x.actors.length) === '3');
  // Free for all: death, a count down, a new life.
  face(1, 2); await wait(1900);
  check('ffa kill', await shoot(1, 2, () => !frames[2].g.game.local.alive), `hp ${frames[2].g.game.local.hp}`);
  await wait(200); const e0 = frames[2].g.game.local.epoch;
  check('respawn on every side', await until(() => frames.every((f) => f.g.game.byId.get(2).alive && f.g.game.byId.get(2).epoch !== e0), 6000)); await wait(600);
  check('drawn at the new place', spread() < 0.1, spread().toFixed(3)); check('kills agree', agree((x) => table(x)[2]), agree((x) => table(x)[2]));
  // A tab closed without a word.
  t = performance.now(); frames[2].f.remove(); frames.pop();
  check('closed tab leaves the match', await until(() => actorOf(0, 2).gone && actorOf(1, 2).gone, 30000), `${Math.round(performance.now() - t)} ms`);
  // The host goes away.
  t = performance.now(); bus(0, 'ui:leave');
  check('guest learns that the room is closed', await until(() => g.ui.current === 'online' && g.ui.netError, 5000), `${Math.round(performance.now() - t)} ms "${g.ui.netError}"`);
  check('no errors', problems().length === 0, problems().join(' | '));
}

/** A tab nobody looks at: no animation frames, document.hidden is true, only the worker clock is left. */
const hide = (i) => { const w = frames[i].w; Object.defineProperty(w.document, 'hidden', { configurable: true, get: () => true }); w.requestAnimationFrame = () => 0; };
/** Both players switch to other tabs at bad moments; every map and mode is started once. Two games. */
async function hidden() {
  if (!await room({ mode: 'duel', map: 'podworko', players: 2, rounds: 3, fill: false }, 1)) return;
  hide(1); bus(0, 'ui:start', {});
  check('guest in a hidden tab still gets into the match', await live([0, 1]), phase(0) + ' ' + phase(1));
  hide(0); await wait(300);
  const t = [frames[0].g.game.time, frames[1].g.game.time]; await wait(2000);
  const v = frames.map((f, i) => (f.g.game.time - t[i]) / 2);
  check('time runs at full speed in both hidden tabs', v.every((x) => x > 0.9 && x < 1.1), v.map((x) => x.toFixed(2)).join(' '));
  frames[0].g.input.keys.add('KeyW'); await wait(1200); frames[0].g.input.keys.clear(); await wait(900);
  check('movement still arrives', spread() < 0.06, spread().toFixed(3));
  for (const [mode, map, extra] of [['ffa', 1, { players: 5, fill: true, rounds: 9 }], ['teams', 2, { players: 6, fill: true, rounds: 3 }], ['waves', 3, { bots: 3 }], ['duel', 0, { players: 4, fill: true }]]) {
    const maps = frames[0].g.ui.maps;
    bus(0, 'ui:rematch'); if (!await until(() => frames.every((f) => f.g.ui.current === 'lobby'), 9000)) { check('back in the room', false); return; }
    bus(1, 'ui:ready', true); await until(() => frames[0].g.ui.lobbyState.players.every((p) => p.ready), 4000);
    const t0 = performance.now(); bus(0, 'ui:start', { mode, map: maps[map % maps.length].id, ...extra });
    check(`${mode} on ${maps[map % maps.length].id}`, await live([0, 1]), `${Math.round(performance.now() - t0)} ms, ${frames[1].g.game.actors.length} players`);
    await wait(2500);
    const bots = frames[0].g.game.actors.filter((a) => a.kind === 'bot' && a.alive); let d = 0;
    for (const b of bots) { const p = actorOf(1, b.id); d = Math.max(d, Math.hypot(p.body.x - b.body.x, p.body.z - b.body.z)); }
    check('bots are where the host has them', d < 1.6 && bots.every((b) => actorOf(1, b.id).alive), `${bots.length} alive, up to ${d.toFixed(2)} m behind`);
  }
  check('no errors', problems().length === 0, problems().join(' | '));
}

/** Real doors and ladders in the hospital: one state on both sides, the host decides, latecomers and new rounds get everything. */
async function leaves(map = 'szpital') {
  if (!await room({ mode: 'duel', map, players: 2, rounds: 3, fill: false }, 1)) return;
  bus(0, 'ui:start', {}); if (!check('both live', await live([0, 1]))) return;
  const h = frames[0].g, g = frames[1].g, D = (i) => frames[i].g.game.doors, st = (i) => D(i).states().join(), rest = (i) => !D(i).moving.some((m) => m), same = () => st(0) === st(1) && rest(0) && rest(1);
  check('same doors, same start', D(0).n === D(1).n && st(0) === st(1), `${D(0).n} doors, ${D(0).states().filter((v) => v === 0).length} shut`);
  /** Somebody in front of door i, looking at it. */
  const stand = (f, i, away = 0.95) => {
    const q = frames[f].g, d = q.game.doors.list[i], mx = d.x + d.ux * d.w / 2, mz = d.z + d.uz * d.w / 2;
    for (const s of [1, -1]) { const x = mx - d.uz * s * away, z = mz + d.ux * s * away, y = q.world.floorBelow(x, d.y + 0.3, z, 0.6); if (!(Math.abs(y - d.y) < 0.1) || !q.world.canStand(x, y + 0.02, z, 0.3, 1.78)) continue; Object.assign(q.game.local.body, { x, y, z, vx: 0, vy: 0, vz: 0 }); look(f, mx, mz); return true; }
    return false;
  };
  const press = async (f) => { const q = frames[f].g; q.input.hits.add(q.settings.binds.use); q.input.keys.add(q.settings.binds.use); await wait(80); q.input.keys.delete(q.settings.binds.use); };
  const shut = (n, not = -1) => D(0).list.findIndex((d, i) => i >= n && i !== not && D(0).goal[i] === 0 && d.style !== 'glass' && Math.min(...d.lim) === 90 && stand(0, i));
  const a = shut(0), b = shut(20, a);
  stand(0, a); await wait(500); await press(0);
  check('host opens, guest sees it', await until(() => D(0).goal[a] !== 0 && same(), 3000), `door ${a}: ${D(0).goal[a]} / ${D(1).goal[a]}`);
  const box = D(1).list[a], mx = box.x + box.ux * box.w / 2, mz = box.z + box.uz * box.w / 2, see = (q) => q.world.losClear(mx - box.uz * 0.5, box.y + 1.2, mz + box.ux * 0.5, mx + box.uz * 0.5, box.y + 1.2, mz - box.ux * 0.5);
  check('and looks through it, both do', see(h) && see(g)); await press(0);
  check('host shuts it again', await until(() => D(1).goal[a] === 0 && same(), 3000)); check('nobody sees through it', !see(h) && !see(g));
  stand(1, b); await wait(600); const t = performance.now(); await press(1);
  check('guest opens, host agrees', await until(() => D(0).goal[b] !== 0 && same(), 3000), `door ${b}: ${D(0).goal[b]} / ${D(1).goal[b]}, ${Math.round(performance.now() - t)} ms`);
  const far = D(0).list.findIndex((d, i) => i !== a && i !== b && Math.hypot(d.x - g.game.local.body.x, d.z - g.game.local.body.z) > 12), was = D(0).goal[far];
  g.game._useDoor(g.game.local, far, false); await wait(1200);
  check('a door out of reach stays as it was, on both sides', D(0).goal[far] === was && await until(same, 2500), `${D(0).goal[far]} / ${D(1).goal[far]}`);
  // Both at once, again and again: whatever happens, they end up the same.
  stand(0, b); await wait(400); for (let k = 0; k < 5; k++) { press(0); press(1); await wait(170); }
  check('two people fight over a door', await until(same, 6000), `${D(0).goal[b]} / ${D(1).goal[b]}`);
  // A guest who missed everything.
  const { snapshot } = await import('../js/net/lobby.js');
  for (let i = 0; i < D(1).n; i++) D(1).put(i, 0); h.net.send(h.game.actors.find((x) => x.link >= 0).link, { t: 'resync', s: snapshot(h.game) });
  check('who comes back gets every door', await until(same, 3000));
  // Ladder: the host sees the guest climb.
  const L = g.world.ladders[1], body = g.game.local.body, id = g.game.local.id; Object.assign(body, { x: L.x + L.nx * 0.5, y: L.y0 + 0.02, z: L.z + L.nz * 0.5, vx: 0, vy: 0, vz: 0 }); look(1, L.x, L.z); await wait(300); g.input.keys.add('KeyW');
  let saw = false, top = -9; await until(() => { const p = actorOf(0, id); saw = saw || (p.climb === true && p.sm.state.climb === true && p.body.y > L.y0 + 0.5); top = Math.max(top, p.body.y); return top > L.y1 - 0.15; }, 6000); g.input.keys.delete('KeyW');
  check('host sees the guest on the ladder, all the way up', saw && top > L.y1 - 0.15, `${top.toFixed(2)} of ${L.y1.toFixed(2)}`);
  // Next round: a fresh set, the same for both.
  const old = st(0); h.game._damage(actorOf(0, id), 999, h.game.local, 'sokol', false, 'torso', 0, 0, 1); check('next round', await until(() => h.game.round === 2 && g.game.round === 2 && phase(1) !== 'roundEnd', 12000));
  check('new round, new doors, the same on both sides', st(0) === st(1) && st(0) !== old && st(0) === D(0).startStates(2).map(Math.round).join());
  check('no errors', problems().length === 0, problems().join(' | '));
}

/** A lively match with bots for a while, watched from both sides; then the host's computer dies. Two games. */
async function soak(seconds = 35) {
  if (!await room({ mode: 'ffa', map: 'kamienica', players: 10, rounds: 50, fill: true, skill: 0.8 }, 1)) return;
  bus(0, 'ui:start', {}); check('ten players', await live([0, 1]) && frames[1].g.game.actors.length === 10);
  const g = frames[1].g, h = frames[0].g, cost = [0, 0]; let n = 0;
  for (const [i, f] of frames.entries()) { const L = f.g.lobby, up = L.update; L.update = function (dt) { const t = performance.now(); up.call(this, dt); cost[i] += performance.now() - t; if (!i) n++; }; }
  const pos = new Map(); let jumps = 0, worst = 0;
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    await wait(30);
    for (const a of g.game.actors) {
      const p = pos.get(a.id), b = a.body, t = g.game.time;
      if (p && p.e === a.epoch && a.alive && t > p.t) { const v = Math.hypot(b.x - p.x, b.z - p.z) / (t - p.t); if (v > 11) jumps++; worst = Math.max(worst, v); }
      pos.set(a.id, { x: b.x, z: b.z, t, e: a.epoch });
    }
    for (const f of frames) if (!f.g.game.local.alive) f.g.input.release();
  }
  const kills = (x) => x.actors.map((a) => [a.id, a.stats.kills, a.stats.deaths]);
  check('nobody jumps on the guest\'s screen', jumps === 0, `fastest ${worst.toFixed(1)} m/s, ${jumps} jumps`);
  check('kills agree after the fight', await until(() => agree(kills), 3000), agree(kills));
  check('room code costs next to nothing', cost[0] / n < 0.1, `${(cost[0] / n).toFixed(4)} ms per frame on the host`);
  const t = performance.now(); h.net.onLeave = null; h.net.peer.destroy();
  check('guest learns that the host vanished', await until(() => g.ui.current === 'online' && g.ui.netError, 45000), `${Math.round(performance.now() - t)} ms "${g.ui.netError}"`);
  check('no errors', problems().length === 0, problems().join(' | '));
}

packets(); playback(); messages();
const failed = results.filter((r) => !r.ok).length;
log(failed ? `Offline: ${failed} bad` : 'Offline: all good', failed > 0);
window.H = { soak, leaves, gear, hidden, hide, party, trouble, spread, doors, liar, stranger, frames, open, bus, wait, until, check, results, log, smooth, Track, room, leaveAll, live, face, look, shoot, agree, table, problems, phase, inGame, duel, again, actorOf };
window.done = true;
const n = +new URLSearchParams(location.search).get('n');
if (n) open(n).then(() => { window.ready = true; });
