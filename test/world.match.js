// Headless match simulator: the real Game, Actor, BotBrain, World, stick figures and grenades run as fast as the
// machine allows; only the screen, the speakers and the interface are stubs.
//   await SIM.match({ mode, map, players, skill, rounds, minutes, dt, weapons, passive })  -> statistics
//   await SIM.rules()                                                                      -> rule checks
import * as THREE from 'three';
import * as materials from '../js/render/materials.js';
import { DEFAULTS } from '../js/core/settings.js';
import { Game, makePlayers, MODES, MAPS } from '../js/game/game.js';
import { Player } from '../js/game/player.js';
import { World, LightField } from '../js/world/world.js';
import { FX } from '../js/fx/fx.js';
import { Projectiles } from '../js/fx/projectiles.js';
import { StickmanSystem } from '../js/chars/stickman.js';
import { Actor } from '../js/game/actor.js';
import { WEAPONS, WEAPON_IDS, damageAt, defaultMods, modChoices } from '../js/weapons/defs.js';
import { STATE_NAMES } from '../js/ai/bots.js';

const noop = () => {};
const silent = (own = {}) => new Proxy(own, { get: (o, k) => (k in o ? o[k] : noop), set: (o, k, v) => { o[k] = v; return true; } });

export function makeGame() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 200), world = new World();
  const settings = structuredClone(DEFAULTS);
  const calls = [];
  const renderer = silent({ scene, camera, viewRoot: new THREE.Group(), tier: 0, stats: {} });
  const audio = silent({}), ui = new Proxy({}, { get: (_, k) => (...a) => { if (k !== 'hud') calls.push([k, ...a]); } });
  const input = { enabled: false, locked: false, dx: 0, dy: 0, wheel: 0, keys: new Set(), hits: new Set(), down: (a) => input.keys.has(settings.binds[a]), pressed: (a) => input.hits.has(settings.binds[a]), code: (c) => input.keys.has(c), codePressed: (c) => input.hits.has(c), release() { input.keys.clear(); input.hits.clear(); }, unlock: noop, lock: noop };
  const net = { role: 'off', sent: [], send(id, m) { net.sent.push(m); }, broadcast(m) { net.sent.push(m); }, sendState: noop };
  const fx = new FX({ scene, world, renderer, audio, settings });
  const projectiles = new Projectiles({ scene, world, fx, audio });
  const stickmen = new StickmanSystem(scene, { max: 16, world, materials });
  const viewmodel = silent({ camKick: { pitch: 0, yaw: 0, roll: 0, x: 0, y: 0, z: 0 }, visible: true, adsAmount: 0, getShot(p, d) { p.set(0.12, -0.12, -0.6); d.set(0, 0, -1); } });
  const player = new Player({ settings, input, renderer, viewmodel, world, audio });
  const game = new Game({ settings, renderer, audio, ui, bus: null, input, net, fx, projectiles, stickmen, player, viewmodel, world, materials });
  return { game, scene, world, input, net, calls, settings, stickmen, projectiles, fx };
}

// Background tabs throttle timers; message ports are not throttled.
const port = new MessageChannel();
let wake = null;
port.port1.onmessage = () => { const w = wake; wake = null; if (w) w(); };
const breathe = () => new Promise((r) => { wake = r; port.port2.postMessage(0); });

let shared = null;
const rig = () => (shared = shared || makeGame());
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;

/** Turns the lights out (1) or on again (0) on the loaded map, whatever its author says. */
export function setDark(g, dark) {
  g.dark = g.env.dark = dark; g.env.light = new LightField(g.world, g.map, dark); g.env.flashes.fill(-1e9);
}

/** Plays one match and measures it. weapons: ids handed out in seat order. passive: seat 0 is an idle local player. */
export async function match(o = {}) {
  const { mode = 'duel', map = 'podworko', players = mode === 'duel' ? 2 : 8, skill = 0.5, rounds = 0, minutes = 12, dt = 1 / 60, weapons = null, passive = false, sight = 'dot', skills = null, throwable = null, drive = null, watch = null, humans = 1, humanSkill = 0.8 } = o;
  const s = o.sim || rig(), g = s.game;
  const list = makePlayers(mode, passive || drive ? [{ name: 'Ja', loadout: { ...s.settings.loadout, primary: weapons ? weapons[0] : 'sokol' } }] : [], players - (passive || drive ? 1 : 0), skill, s.settings.loadout);
  list.forEach((p, i) => {
    if (weapons) { const id = weapons[i % weapons.length], d = WEAPONS[id]; if (d.slot === 1) p.loadout.primary = id; else { p.loadout.primary = 'sokol'; p.loadout.secondary = id; p.only2 = true; } p.loadout.sight = d.sights.includes(sight) ? sight : d.sights[0]; p.loadout.suppressor = false; }
    if (skills) p.skill = skills[i % skills.length];
    if (throwable) p.loadout.throwable = throwable;
  });
  // Waves without a player at the keyboard: the first seats are bots on the players' side.
  const crew = mode === 'waves' && !passive && !drive ? humans : 0;
  for (let i = 0; i < crew; i++) { list[i].team = 0; list[i].skill = humanSkill; }
  s.calls.length = 0; s.net.sent.length = 0;
  if (g.mapId === 'range') g.mapId = '';
  g.loadMap(map);
  const own = MAPS.find((m) => m.id === map).dark, dark = o.dark ?? (g.map.dark ?? own ?? 0);
  if (g.dark !== +dark) setDark(g, +dark);
  g.start({ mode, map, players: list, target: rounds || undefined, wave: o.wave }, { auth: true, localId: passive || drive ? 0 : -1 });
  if (crew) { g.stop(); const real = g._beginRound; g._beginRound = function () { for (let i = 0; i < crew; i++) g.byId.get(i).human = true; delete g._beginRound; real.call(g); }; g.start({ mode, map, players: list, target: rounds || undefined, wave: o.wave }, { auth: true, localId: -1 }); }
  if (weapons) for (const a of g.actors) if (list[a.id].only2) { const sp = a.spawn.bind(a); a.spawn = (...q) => { sp(...q); a.slots[1].ammo = a.slots[1].reserve = 0; a.equipSlot(2); }; a.slots[1].ammo = a.slots[1].reserve = 0; a.equipSlot(2); }

  const st = { rounds: [], draws: 0, shots: 0, hitShots: 0, kills: 0, heads: 0, by: {}, dist: [], falls: 0, selfs: 0, nades: 0, stuck: [], wall: 0, look: 0, states: {}, nan: 0, inWall: 0, thinkMs: 0, ms: 0, frames: 0, end: null, ttk: [], wins: {}, blind: 0, unseen: 0, tex: 0, torch: 0 };
  const wrap = (k, f) => { const real = Game.prototype[k]; g[k] = function (...a) { f(...a); return real.apply(g, a); }; };
  let roundT = 0; const first = new Map();
  st.doorMoves = 0; wrap('_useDoor', () => { st.doorMoves++; });
  wrap('onShot', () => { st.shots++; });
  wrap('onThrowRelease', () => { st.nades++; });
  wrap('_claim', () => { st.hitShots++; });
  wrap('_damage', (t, dmg, from, w, head) => {
    if (!t.alive || g.phase !== 'live' || t.protect > 0 || (from !== t && from.team === t.team)) return;
    if (from !== t && !first.has(t.id)) first.set(t.id, g.time);
    if (t.hp - dmg > 0) return;
    st.kills++; if (head) st.heads++;
    st.by[w] = (st.by[w] || 0) + 1;
    if (from === t) { st.selfs++; if (w === 'fall') st.falls++; } else { st.dist.push(Math.hypot(t.body.x - from.body.x, t.body.z - from.body.z)); if (WEAPONS[w]) st.ttk.push(g.time - first.get(t.id)); }
    first.delete(t.id);
  });
  wrap('_applyRoundEnd', (m) => { st.rounds.push(roundT); if (m.w < 0) st.draws++; else st.wins[m.w] = (st.wins[m.w] || 0) + 1; });
  wrap('_applyMatchEnd', (m) => { st.rounds.push(roundT); st.wins[m.w] = (st.wins[m.w] || 0) + 1; st.end = { w: m.w, sc: m.sc }; });
  wrap('_applyRound', () => { roundT = 0; first.clear(); });
  const out = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
  const tr = new Map(), t0 = performance.now(), maxT = minutes * 60;
  let slice = performance.now();
  while (g.phase !== 'matchEnd' && g.time < maxT) {
    const f0 = performance.now();
    if (drive) drive(g, s.input, dt);
    g.update(dt, !!drive);
    s.input.hits.clear(); s.input.dx = s.input.dy = 0;
    st.ms += performance.now() - f0; st.frames++;
    if (watch) watch(g, dt);
    if (g.phase !== 'live') { if (performance.now() - slice > 200) { await breathe(); slice = performance.now(); } continue; }
    roundT += dt;
    for (const a of g.actors) {
      if (!a.alive || !a.brain) continue;
      const b = a.body, br = a.brain, c = a.cmd;
      let t = tr.get(a.id); if (!t) tr.set(a.id, (t = { x: b.x, z: b.z, y: b.y, t: 0, wall: 0, seen: 0 }));
      if (!Number.isFinite(b.x + b.y + b.z + a.yaw + a.pitch)) st.nan++;
      st.states[br.stateName] = (st.states[br.stateName] || 0) + dt;
      t.t += dt;
      if (Math.hypot(c.mx, c.mz) < 0.3 || br.state === 1 || br.state === 3) { t.t = 0; t.x = b.x; t.z = b.z; t.y = b.y; }
      else if (t.t >= 1) { const m = Math.hypot(b.x - t.x, b.z - t.z) + Math.abs(b.y - t.y); if (m < 0.35) { st.stuck.push([r1(b.x), r1(b.y), r1(b.z), br.stateName, r1(b.crouch || a.crouch)]); } t.t = 0; t.x = b.x; t.z = b.z; t.y = b.y; }
      st.look += dt; if (a.weapon.light) st.torch += dt;
      if (!br.target) {
        const cp = Math.cos(a.pitch);
        g.world.raycast(br.ex, br.ey, br.ez, -Math.sin(a.yaw) * cp, Math.sin(a.pitch), -Math.cos(a.yaw) * cp, 1.1, out, 'sight');
        if (out.box >= 0 && a.speed2d() < 0.4) { t.wall += dt; if (t.wall > 0.7) st.wall += dt; } else t.wall = 0;
      }
    }
    if (performance.now() - slice > 200) { await breathe(); slice = performance.now(); }
  }
  for (const k of ['onShot', 'onThrowRelease', '_claim', '_damage', '_applyRoundEnd', '_applyMatchEnd', '_applyRound', '_useDoor']) delete g[k];
  const S = (a) => { const q = a.slice().sort((x, y) => x - y); return q.length ? { n: q.length, min: r1(q[0]), med: r1(q[q.length >> 1]), mean: r1(q.reduce((x, y) => x + y, 0) / q.length), max: r1(q[q.length - 1]) } : { n: 0 }; };
  const live = st.look || 1;
  return {
    mode, map, players, skill, ended: g.phase === 'matchEnd', end: st.end, simS: r1(g.time), wallS: r1((performance.now() - t0) / 1000), msPerFrame: r2(st.ms / st.frames),
    rounds: S(st.rounds), draws: st.draws, wins: st.wins, kills: st.kills, headPct: Math.round(100 * st.heads / Math.max(1, st.kills)), acc: Math.round(100 * st.hitShots / Math.max(1, st.shots)), shots: st.shots,
    dist: S(st.dist), ttkMs: Math.round(1000 * st.ttk.reduce((x, y) => x + y, 0) / Math.max(1, st.ttk.length)), by: st.by, selfs: st.selfs, nades: st.nades, falls: st.falls, stuckPerMin: r2(st.stuck.length / (live / 60)), stuck: st.stuck.slice(0, 400), wave: g.wave, wallPct: r1(100 * st.wall / live), nan: st.nan, dark: g.dark, torchPct: Math.round(100 * st.torch / live),
    states: Object.fromEntries(Object.entries(st.states).map(([k, v]) => [k, Math.round(100 * v / live)])), doorMoves: st.doorMoves, stats: g.actors.map((a) => [a.name, a.loadout.primary, a.stats.kills, a.stats.deaths, Math.round(a.stats.dmg)]),
  };
}


// ---------------------------------------------------------------------------------------------- shooting range
let rangeRig = null;
/** An empty field instead of a map: two spots facing each other `dist` metres apart. */
function field(dist) {
  const s = (rangeRig = rangeRig || makeGame()), g = s.game, h = dist / 2;
  if (g.mapId !== 'range') {
    g.loadMap('podworko');
    g.scene = s.scene; s.world.clear(); s.world.addBox(-60, -1, -60, 60, 0, 60, 'concrete'); s.world.build();
    g.mapId = 'range'; g.nav = null; g.doors = g.env.doors = null;
  }
  const S = [{ x: 0, y: 0, z: h, yaw: 0 }, { x: 0, y: 0, z: -h, yaw: Math.PI }];
  g.map = { ...g.map, bounds: { min: [-20, -1, -20], max: [20, 5, 20] }, pois: [{ x: 0, y: 0, z: 0 }], indoor: [], spawns: { a: S, b: S, ffa: S, duel: [S] } };
  g.env.pois = g.map.pois; g.duelSets = null;
  g._duelSpots = () => S.slice();
  return s;
}
const kit = (id, sight = 'dot') => { const d = WEAPONS[id]; return { primary: d.slot === 1 ? id : 'sokol', secondary: d.slot === 2 ? id : 'szpak', sight: d.sights.includes(sight) ? sight : d.sights[0], suppressor: false, laser: false, light: false, throwable: 'smoke' }; };

/** Leaves an actor with nothing but the sidearm, and lets its brain know. */
function only2(a) { a.slots[1].ammo = a.slots[1].reserve = 0; a.equipSlot(2); Object.defineProperty(a.brain, 'primaryDry', { get: () => 1e9, set: noop }); }
/** Dummy: stands, or strafes with a changing rhythm, and never shoots. */
function dummy(a, how) {
  let t = 0, dir = 1;
  return { think(dt) { t -= dt; if (t <= 0) { t = 0.35 + Math.random() * 0.7; dir = -dir; } a.cmd.mx = how === 'strafe' ? dir : 0; a.cmd.mz = 0; a.cmd.yaw = a.yaw; a.cmd.fire = false; }, hear: noop, damaged: noop, suppressed: noop, reset: noop, state: 0, target: null };
}
/** Seconds from "go" until a bot has killed a dummy. */
export async function range({ weapon = 'sokol', skill = 0.5, dist = 10, how = 'strafe', n = 40, sight = 'dot', limit = 20 } = {}) {
  const s = field(dist), g = s.game, out = []; let shots = 0, hits = 0, first = [];
  for (let k = 0; k < n; k++) {
    g.start({ mode: 'duel', map: 'range', target: 99, players: [{ id: 0, name: 'A', color: '#000', team: 0, kind: 'bot', skill, loadout: kit(weapon, sight) }, { id: 1, name: 'B', color: '#000', team: 1, kind: 'bot', skill, loadout: kit('sokol') }] }, { auth: true, localId: -1 });
    const [a, b] = g.actors; b.brain = dummy(b, how); a.throwable.count = 0;
    if (WEAPONS[weapon].slot === 2) only2(a);
    if (g.actors[1].body.z > 0) { a.yaw = a.cmd.yaw = Math.PI; }
    g.phaseT = 1.3; let t0 = -1, f = 0, m0;
    const total = () => a.slots[1].ammo + a.slots[1].reserve + a.slots[2].ammo + a.slots[2].reserve;
    m0 = total(); const c0 = g._claim; g._claim = function (...q) { hits++; return Game.prototype._claim.apply(g, q); };
    while (b.alive && g.time < limit) { if (g.phase !== "live") a.brain.reset(); g.update(1 / 60, false); if (g.phase === "live") { if (t0 < 0) { t0 = g.time; a.brain.reset(); a.brain.yaw = a.yaw + (k % 2 ? 0.45 : -0.45); a.brain.yawS.set(a.brain.yaw); a.brain.outYaw = a.brain.yaw; } if (!f && total() < m0) f = g.time - t0; } }
    delete g._claim; shots += m0 - total(); if (f) first.push(f);
    out.push(b.alive ? limit : g.time - t0);
    if (k % 5 === 4) await breathe();
  }
  g.stop(); out.sort((x, y) => x - y);
  const mean = (l) => l.reduce((x, y) => x + y, 0) / Math.max(1, l.length);
  return { weapon, skill, dist, how, med: r2(out[n >> 1]), mean: r2(mean(out)), p10: r2(out[Math.floor(n * 0.1)]), p90: r2(out[Math.floor(n * 0.9)]), first: r2(mean(first)), acc: Math.round(100 * hits / Math.max(1, shots)) };
}
/** Share of fights weapon `a` wins against `b` when two equal bots meet in the open. */
export async function versus({ a = 'sokol', b = 'jaskolka', skill = 0.6, dist = 10, n = 40, limit = 25, mods = null } = {}) {
  const s = field(dist), g = s.game; let won = 0, done = 0;
  for (let k = 0; k < n; k++) {
    g.start({ mode: 'duel', map: 'range', target: 99, players: [a, b].map((w, i) => ({ id: i, name: 'P' + i, color: '#000', team: i, kind: 'bot', skill, loadout: kit(w, w === 'orzel' || w === 'krogulec' ? 'scope' : 'dot') })) }, { auth: true, localId: -1 });
    // mods: [parts of a, parts of b]; the sides change every fight.
    [a, b].forEach((w, i) => { const q = g.actors[i]; if (mods) { q.loadout.mods = { [w]: { ...defaultMods(w), light: false, ...mods[i] } }; const p = q.body; q.spawn(p.x, p.y, p.z, q.yaw); q.frozen = true; } q.throwable.count = 0; if (WEAPONS[w].slot === 2) only2(q); });
    g.phaseT = 1.3;
    // Nobody sees the other before "go": both have to notice, turn and shoot.
    while (g.phase !== 'roundEnd' && g.phase !== 'matchEnd' && g.time < limit) { if (g.phase === 'countdown') for (const q of g.actors) q.brain.reset(); g.update(1 / 60, false); }
    if (g.actors[0].alive !== g.actors[1].alive) { done++; if (g.actors[0].alive) won++; }
    if (k % 5 === 4) await breathe();
  }
  g.stop();
  return { a, b, dist, won: Math.round(100 * won / Math.max(1, done)), done };
}
/** Every part of one weapon against the bare weapon: share of fights won per distance. Around 50 is what we want. */
export async function modLeague({ id = 'sokol', dists = [5, 14, 28], n = 60, skill = 0.7, only = null } = {}) {
  const c = modChoices(id), rows = [];
  for (const k of ['muzzle', 'grip', 'mag']) for (const v of c[k].slice(1)) {
    if (only && !only.includes(v)) continue;
    let line = (id + ' ' + v).padEnd(22), won = 0;
    for (const dist of dists) { const r = await versus({ a: id, b: id, dist, n, skill, mods: [{ [k]: v }, {}] }); line += String(r.won).padStart(5); won += r.won; window.SIM.log.at = line; }
    rows.push(line + '  = ' + Math.round(won / dists.length));
  }
  return rows.join('\n');
}
/** Every weapon against every other one: mean share of fights won per distance. */
export async function league({ ids = WEAPON_IDS, dists = [4, 10, 20, 35], n = 10, skill = 0.6 } = {}) {
  const tab = {};
  for (const id of ids) tab[id] = dists.map(() => [0, 0]);
  for (let d = 0; d < dists.length; d++) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    window.SIM.log.at = `${dists[d]} m ${ids[i]} ${ids[j]}`;
    const r = await versus({ a: ids[i], b: ids[j], dist: dists[d], n, skill });
    tab[ids[i]][d][0] += r.won * r.done / 100; tab[ids[i]][d][1] += r.done; tab[ids[j]][d][0] += r.done - r.won * r.done / 100; tab[ids[j]][d][1] += r.done;
  }
  return Object.entries(tab).map(([k, v]) => k.padEnd(10) + v.map((q) => String(Math.round(100 * q[0] / Math.max(1, q[1]))).padStart(5)).join('')).join('\n');
}

/** Where bots get stuck: positions rounded to a metre, most frequent first. */
export async function stuckMap(map, n = 4) {
  const H = {}; let total = 0, minutes = 0;
  for (let k = 0; k < n; k++) {
    const r = await match({ mode: k % 2 ? 'teams' : 'duel', map, players: k % 2 ? 10 : 4, rounds: 12, minutes: 12 });
    minutes += r.simS / 60;
    for (const q of r.stuck) { total++; const key = [Math.round(q[0]), r1(q[1]), Math.round(q[2]), q[3]].join(','); H[key] = (H[key] || 0) + 1; }
  }
  return `${map}: ${total} in ${Math.round(minutes)} min  ` + Object.entries(H).sort((a, b) => b[1] - a[1]).slice(0, 14).map((e) => e.join(' x')).join(' | ');
}
/** One line per match. */
export async function batch(list) {
  const o = [];
  for (const c of list) {
    const r = await match(c);
    o.push([c.mode, c.map, c.players || '', c.skill ?? '', c.passive ? 'PASSIVE' : '', r.ended ? '' : 'NOT ENDED', 't', r.simS, 'rds', Object.values(r.rounds).join('/'), 'dr', r.draws, 'k', r.kills, 'hd%', r.headPct, 'acc', r.acc, 'ttk', r.ttkMs, 'dist', r.dist.med, 'stk/m', r.stuckPerMin, 'wall%', r.wallPct, r.nan ? 'NAN ' + r.nan : '', 'nades', r.nades, JSON.stringify(Object.fromEntries(Object.entries(r.by).filter(([k]) => !WEAPONS[k]))), 'self', r.selfs, 'fall', r.falls, 'ms', r.msPerFrame, c.mode === 'waves' ? 'wave ' + r.wave : '', r.dark ? `dark, torch ${r.torchPct}%` : '', JSON.stringify(r.states), JSON.stringify(r.end)].join(' '));
  }
  return o.join('\n');
}
/** Runs a job without holding the caller: poll SIM.log for the answer. */
export function job(name, f) { window.SIM.log[name] = '...'; f().then((r) => { window.SIM.log[name] = r; }, (e) => { window.SIM.log[name] = String(e && e.stack); }); return 'started'; }

/** Rules that random matches rarely reach. Returns { failed, lines }. */
export async function rules() {
  const lines = []; let failed = 0;
  const check = (name, ok, info = '') => { if (!ok) failed++; lines.push(`${ok ? 'ok   ' : 'BŁĄD '} ${name}${info !== '' ? '  [' + info + ']' : ''}`); };
  const s = makeGame(), g = s.game;
  const seat = (n, kind = 'dummy') => Array.from({ length: n }, (_, i) => ({ id: i, name: 'G' + i, color: '#000', team: i, kind: kind === 'remote' && i ? 'human' : i || kind !== 'local' ? 'bot' : 'human', link: i, skill: 0.5, loadout: kit('sokol') }));
  const go = (mode, players, o = {}) => {
    g.start({ mode, map: o.map || 'podworko', players, target: o.target, wave: o.wave, time: o.time }, { auth: o.auth !== false, localId: o.local ?? -1 });
    if (o.idle !== false) for (const a of g.actors) if (a.brain) { a.brain = dummy(a, 'still'); }
  };
  const run = (t, dt = 1 / 60) => { for (let x = 0; x < t; x += dt) g.update(dt, false); };
  const live = () => { run(3.05); };
  const last = (k) => { for (let i = s.calls.length - 1; i >= 0; i--) if (s.calls[i][0] === k) return s.calls[i][1]; return undefined; };
  const kill = (v, by, w = 'sokol') => g._damage(g.actors[v], 999, g.actors[by], w, false, 'torso', 0, 0, 1);

  go('duel', seat(2)); check('odliczanie blokuje ruch', g.phase === 'countdown' && g.actors[0].frozen);
  kill(1, 0); check('w odliczaniu nikt nie ginie', g.actors[1].alive);
  live(); check('start po 3 s', g.phase === 'live' && !g.actors[0].frozen);
  kill(1, 0); kill(0, 1); run(0.05); check('dwie śmierci w jednej chwili to remis', g.phase === 'roundEnd' && (g.scores.get(0) || 0) === 0 && (g.scores.get(1) || 0) === 0 && last('roundEnd').winner === null);
  run(5); check('po remisie nowa runda', g.round === 2 && g.actors.every((a) => a.alive && a.hp === 100));
  live(); kill(0, 0, 'frag'); run(0.05); check('własny granat oddaje rundę', g.scores.get(1) === 1 && g.phase === 'roundEnd');
  go('duel', seat(3), { target: 2 }); live(); kill(1, 0); run(0.1); check('we trzech runda trwa po pierwszej śmierci', g.phase === 'live'); kill(2, 0); run(0.1); check('ostatni na nogach bierze rundę', g.scores.get(0) === 1);
  run(8); kill(1, 0); kill(2, 0); run(0.1); check('mecz kończy się na celu', g.phase === 'matchEnd' && g.scores.get(0) === 2 && last('roundEnd').final === true);
  const n = s.net.sent.filter((m) => m.t === 'mend').length; g._endMatch(1); run(3); check('mecz kończy się raz', s.net.sent.filter((m) => m.t === 'mend').length === n && g.phase === 'matchEnd');

  go('duel', seat(2), { time: 4 }); live(); g.actors[0].hp = 40; run(4.2); check('koniec czasu: wygrywa zdrowszy', g.phase === 'roundEnd' && g.scores.get(1) === 1, last('roundEnd').sub);
  go('duel', seat(2), { time: 4 }); live(); run(4.2); check('koniec czasu bez przewagi: remis', g.phase === 'roundEnd' && !g.scores.get(0) && !g.scores.get(1), last('roundEnd').title);
  const T4 = seat(4).map((p) => ({ ...p, team: p.id % 2 }));
  go('teams', T4, { time: 6 }); live(); kill(1, 0); run(6.2); check('koniec czasu w drużynach: liczy się liczba ocalałych', g.scores.get(0) === 1);
  go('teams', T4); live(); kill(1, 0); kill(3, 2); run(0.1); check('drużyna wybita', g.scores.get(0) === 1 && g.phase === 'roundEnd');
  g.actors[0].hp = 100; const h2 = g.actors[2].hp; g.phase = 'live'; g._damage(g.actors[2], 50, g.actors[0], 'sokol', false, 'torso', 0, 0, 1); check('swoi nie ranią swoich', g.actors[2].hp === h2);

  go('duel', seat(2)); g.removePlayer(1); run(0.1); check('wyjście w odliczaniu kończy pojedynek', g.phase === 'matchEnd' && last('roundEnd').winner.id === 0);
  go('duel', seat(3)); g.removePlayer(1); run(3.3); check('we trzech gra się dalej po wyjściu jednego', g.phase === 'live'); kill(2, 0); run(0.1); check('i runda się kończy', g.phase === 'roundEnd' && g.scores.get(0) === 1);
  go('teams', T4); live(); g.removePlayer(1); g.removePlayer(3); run(0.1); check('cała drużyna wyszła: koniec meczu', g.phase === 'matchEnd');
  go('duel', seat(2)); live(); kill(1, 0); run(0.1); g.removePlayer(1); run(6); check('wyjście po rundzie kończy mecz', g.phase === 'matchEnd');

  go('ffa', seat(3), { target: 3, time: 5 }); live(); run(1.6); kill(1, 0); check('śmierć w ffa daje punkt', g.scores.get(0) === 1); run(3.3); check('ffa: powrót po 3 s', g.actors[1].alive);
  g.actors[1].protect = 0; kill(0, 1); run(2); check('remis na szczycie: dogrywka', g.phase === 'live' && g.overtime);
  run(3); for (const a of g.actors) a.protect = 0; kill(2, 1); check('dogrywka kończy się prowadzeniem', g.phase === 'matchEnd' && last('roundEnd').winner.id === 1);
  go('ffa', seat(3), { target: 2 }); live(); run(1.6); kill(1, 0); kill(2, 0); check('ffa: cel kończy mecz', g.phase === 'matchEnd' && g.scores.get(0) === 2);
  go('ffa', seat(2), { target: 9 }); live(); run(1.6); kill(0, 0, 'fall'); check('samobójstwo nie daje punktów poniżej zera', g.scores.get(0) === 0);

  go('ffa', seat(2, 'remote'), { local: 0 }); live(); const rem = g.actors[1]; rem.protect = 1.5; rem.sinceHurt = 0; run(1.7); check('ochrona gracza z sieci mija', rem.protect <= 0, rem.protect.toFixed(2));
  s.calls.length = 0; rem.protect = 1; g._claim(g.actors[0], rem, 30, 'sokol', false, 'torso', 0, 0, 1); check('trafienie chronionego nie daje znacznika', !s.calls.some((c) => c[0] === 'hitmark') && rem.hp === 100);
  rem.protect = 0; g._claim(g.actors[0], rem, 30, 'sokol', false, 'torso', 0, 0, 1); check('zwykłe trafienie daje', s.calls.some((c) => c[0] === 'hitmark') && rem.hp === 70);
  rem.sinceHurt = 7; rem.hp = 40; run(1); check('rany w ffa zasklepiają się', rem.hp > 45 && rem.hp < 47.2, rem.hp.toFixed(1));

  go('waves', [{ ...seat(1)[0], kind: 'human', team: 0 }, ...seat(6).map((p) => ({ ...p, id: p.id + 1, team: 1, kind: 'bot' }))], { local: 0, wave: 3, target: 3 });
  check('pierwsza fala ma tylu wrogów, ile ustawiono', g.actors.filter((a) => a.alive && !a.human).length === 3);
  const clear = () => { for (const a of g.actors) if (a.alive && !a.human) g._damage(a, 999, g.actors[0], 'sokol', false, 'torso', 0, 0, 1); run(0.1); };
  live(); clear(); check('fala odparta', g.phase === 'roundEnd' && g.scores.get(0) === 1); run(8); clear(); run(8); check('trzecia fala większa od pierwszej', g.wave === 3 && g.actors.filter((a) => a.alive && !a.human).length === 4);
  clear(); check('ostatnia fala wygrywa mecz', g.phase === 'matchEnd' && last('roundEnd').me === true);

  // The player in the first person must be a target like everybody else.
  const spots = field(8), G = spots.game; const save = { ...g };
  G.start({ mode: 'duel', map: 'range', target: 9, players: [{ id: 0, name: 'Ja', color: '#000', team: 0, kind: 'human', loadout: kit('sokol') }, { id: 1, name: 'B', color: '#000', team: 1, kind: 'bot', skill: 1, loadout: kit('sokol') }] }, { auth: true, localId: 0 });
  G.actors[1].brain = dummy(G.actors[1], 'still'); G.phaseT = 0.1; for (let i = 0; i < 20; i++) G.update(1 / 60, false);
  const me = G.actors[0], o = { t: 0, part: '' }, z0 = me.body.z + (me.yaw === 0 ? -5 : 5), dz = Math.sign(me.body.z - z0);
  const at = (y, x = 0) => (me.raycast(me.body.x + x, y, z0, 0, 0, dz, 50, o) ? o.part : '-');
  check('ciało gracza: głowa, tors, noga, obok', at(1.64) === 'head' && at(1.2) === 'torso' && at(0.5, 0.11) === 'leg' && at(1.2, 0.5) === '-', [at(1.64), at(1.2), at(0.5, 0.11), at(1.2, 0.5)].join(' '));
  const o3 = new THREE.Vector3(me.body.x, 1.2, z0), d3 = new THREE.Vector3(0, 0, dz); G._shoot(G.actors[1], 'sokol', false, o3, d3, 0, 1, true); check('kula bota trafia gracza', me.hp < 100, me.hp);
  G.stop(); void save;

  // Darkness: a bot sees what is lit, near, or flashes at it, and nothing else.
  {
    const night = (dist, prep, secs = 2.5) => {
      const F = field(dist), H = F.game; setDark(H, 1); H.env.light = { at: () => 0, tick() {} };                 // not even stars
      H.start({ mode: 'duel', map: 'range', target: 9, players: [0, 1].map((i) => ({ id: i, name: 'N' + i, color: '#000', team: i, kind: 'bot', skill: 0.7, loadout: { ...kit('sokol'), mods: { sokol: { ...defaultMods('sokol'), light: true } } } })) }, { auth: true, localId: -1 });
      const [a, b] = H.actors; b.brain = dummy(b, 'still'); a.throwable.count = 0; H.phaseT = 0.1; for (let i = 0; i < 12; i++) H.update(1 / 60, false);
      const br = a.brain; br._torchCare = noop; br._move = noop; br.hear = noop; br._pickPatrol = noop; a.setTorch(false); b.setTorch(false);
      const to = Math.atan2(a.body.x - b.body.x, a.body.z - b.body.z); br.yaw = to; br.yawS.set(to); br.outYaw = a.yaw = a.cmd.yaw = to; br._look = () => { br.lookYaw = to; br.lookPitch = 0; };
      br._trigger = noop; if (prep) prep(H, a, b, to);
      let seen = -1; for (let t = 0; t < secs && seen < 0; t += 1 / 60) { H.update(1 / 60, false); if (br.target) seen = t; }
      const m = br.mems.find((q) => q.actor === b), out = { seen, knows: !!m && H.time - m.t < secs + 0.3, off: m ? Math.hypot(m.x - b.body.x, m.z - b.body.z) : 99 };
      H.stop(); setDark(H, 0); return out;
    };
    check('po ciemku bez latarki nie widać z 12 m', night(12).seen < 0);
    check('po ciemku widać z dwóch metrów', night(2.2).seen >= 0);
    const lit = night(12, (H, a) => a.setTorch(true)); check('własna latarka odsłania cel z 12 m', lit.seen >= 0, lit.seen.toFixed(2) + ' s');
    check('latarka nie sięga na 30 m', night(30, (H, a) => a.setTorch(true)).seen < 0);
    check('cudza latarka świecąca w oczy zdradza z 25 m', night(25, (H, a, b, to) => { b.yaw = b.cmd.yaw = to + Math.PI; b.setTorch(true); }).seen >= 0);
    const fl = night(18, (H, a, b) => H._flashSeen(b, b.body.x, 1.4, b.body.z, 1), 1); check('błysk strzału zdradza miejsce strzelca', fl.knows && fl.off < 3, fl.off.toFixed(2) + ' m');
    check('tłumik nie zdradza błyskiem', !night(18, (H, a, b) => H._flashSeen(b, b.body.x, 1.4, b.body.z, 0.08), 1).knows);
  }
  // Steps: what a bot four metres away behind its back hears.
  {
    const heard = (loud, dist) => { const H = field(dist).game; H.start({ mode: 'duel', map: 'range', target: 9, players: seat(2) }, { auth: true, localId: -1 }); let n = 0; const [a, b] = H.actors; b.brain = dummy(b, 'still'); H.phaseT = 0; H.update(1 / 60, false); const br = a.brain; H.onStep(b, loud); for (const m of br.mems) if (m.actor === b && H.time - m.t < 0.1) n++; H.stop(); return n > 0; };
    check('skradanie słychać dopiero z metra, bieg z daleka', !heard(0.1, 4) && heard(0.1, 1.4) && heard(1, 18) && !heard(0.66, 18) && heard(0.66, 11));
  }

  // Spawns: hidden from each other, apart, on the floor.
  for (const m of MAPS) {
    let seen = 0, near = 99, bad = 0, same = 0, prev = '', twin = 0;
    for (const n of [2, 3, 4]) for (let k = 0; k < 25; k++) {
      go('duel', seat(n), { map: m.id });
      const b = g.actors.map((a) => a.body), sig = b.map((q) => Math.round(q.x) + ',' + Math.round(q.z)).sort().join(' ');
      if (sig === prev) same++; prev = sig;
      for (let i = 0; i < n; i++) { if (!g.world.canStand(b[i].x, b[i].y + 0.02, b[i].z, 0.28, 1.78)) bad++; for (let j = i + 1; j < n; j++) { if (g._facing(b[i], b[j])) seen++; near = Math.min(near, Math.hypot(b[i].x - b[j].x, b[i].z - b[j].z) + Math.abs(b[i].y - b[j].y) * 2); } }
    }
    check(`${m.name}: starty pojedynku ukryte i na podłodze`, seen === 0 && bad === 0 && near > 9, `widać ${seen}, źle ${bad}, najbliżej ${near.toFixed(1)} m`);
    seen = 0; const crowd = seat(8).map((p) => ({ ...p, team: p.id % 2 }));
    for (let k = 0; k < 12; k++) { go('teams', crowd, { map: m.id }); for (const a of g.actors) for (const c of g.actors) if (a.id < c.id) { if (a.team !== c.team && g._facing(a.body, c.body)) seen++; if (Math.hypot(a.body.x - c.body.x, a.body.z - c.body.z) + Math.abs(a.body.y - c.body.y) < 0.6) twin++; } }
    check(`${m.name}: drużyny 4 na 4 startują poza zasięgiem wzroku`, seen === 0 && twin === 0, `widać ${seen}, w tym samym miejscu ${twin}`);
    seen = twin = 0; near = 99;
    for (let k = 0; k < 12; k++) {
      go('waves', [{ ...seat(1)[0], kind: 'human', team: 0 }, ...seat(9).map((p) => ({ ...p, id: p.id + 1, team: 1 }))], { map: m.id, wave: 9, local: 0 });
      const me = g.actors[0].body; for (const a of g.actors) if (a.id && a.alive) { if (g._facing(me, a.body)) seen++; near = Math.min(near, Math.hypot(me.x - a.body.x, me.z - a.body.z) + 2 * Math.abs(me.y - a.body.y)); for (const c of g.actors) if (c.id > a.id && c.alive && Math.hypot(a.body.x - c.body.x, a.body.z - c.body.z) + Math.abs(a.body.y - c.body.y) < 0.6) twin++; }
    }
    check(`${m.name}: fale zaczynają się z dala i poza wzrokiem`, seen === 0 && twin === 0 && near > 8, `widać ${seen}, w tym samym miejscu ${twin}, najbliżej ${near.toFixed(1)} m`);
    await breathe();
  }

  // Many restarts in a row: nothing piles up.
  const count = () => { let c = 0; s.scene.traverse(() => c++); return c; };
  go('ffa', seat(8), { map: MAPS[0].id, idle: false }); run(1); g.stop(); g.start({ mode: 'duel', map: MAPS[0].id, players: seat(2) }, { auth: true, localId: -1 }); g.stop();
  const c0 = count();
  for (let k = 0; k < 24; k++) { go(['duel', 'ffa', 'teams', 'waves'][k % 4], k % 4 === 2 ? T4 : k % 4 === 3 ? [{ ...seat(1)[0], kind: 'human', team: 0 }, ...seat(6).map((p) => ({ ...p, id: p.id + 1, team: 1 }))] : seat(4), { map: MAPS[k % MAPS.length].id, idle: false }); run(3.5); }
  g.stop(); g.loadMap(MAPS[0].id); const c1 = count();
  check('24 mecze pod rząd: scena nie rośnie', c1 === c0 && g.actors.length === 0 && s.stickmen.list.length === 0, `${c0} -> ${c1} obiektów`);
  g.stop();
  return { failed, lines };
}

/**
 * Movement on a real map. Runs along random routes (jog, sprint, crouch, lean), then climbs and vaults at whatever is
 * in the way of a random run. Counts everything a player would feel as sticking or jitter.
 */
export async function walk(map, { routes = 60, climbs = 1500, hz = 120 } = {}) {
  const s = makeGame(), g = s.game, dt = 1 / hz, rnd = (a, b) => a + Math.random() * (b - a);
  g.loadMap(map); g.ensureNav();
  const W = g.world, nav = g.nav, log = {};
  const a = new Actor(0, 'local', { name: 'T', color: '#000', team: 0, loadout: kit('sokol') }, W, new Proxy({}, { get: (_, k) => () => { log[k] = (log[k] || 0) + 1; } }));
  const st = { map, metres: 0, flicker: 0, stops: 0, inside: 0, lost: 0, worstDrop: 0, climbs: 0, vaults: 0, badEnd: 0, trapped: 0, where: [] };
  const path = [], bad = (k, extra = '') => { st[k]++; if (st.where.length < 12) st.where.push(`${k} ${r1(a.body.x)},${r1(a.body.y)},${r1(a.body.z)} ${extra}`); };
  const floor = g.map.bounds.min[1] - 1;
  for (let r = 0; r < routes; r++) {
    const p = nav.randomPoint(), q = nav.randomPoint();
    if (!nav.findPath(p.x, p.y, p.z, q.x, q.y, q.z, path)) continue;
    a.spawn(p.x, p.y, p.z, 0); a.weapon.state = 'idle';
    let i = 0, slow = 0, air = 0, was = true, t = 0; const mode = r % 4;
    let px = a.body.x, pz = a.body.z;
    while (i < path.length && t < 60) {
      t += dt; const w = path[i], b = a.body, dx = w.x - b.x, dz = w.z - b.z;
      if (Math.hypot(dx, dz) < 0.25) { i++; continue; }
      const yaw = Math.atan2(-dx, -dz), c = a.cmd;
      c.yaw = a.yaw + Math.max(-12 * dt, Math.min(12 * dt, ((yaw - a.yaw + 9.42478) % 6.28319) - 3.14159)); c.pitch = 0;
      const off = Math.abs(((yaw - a.yaw + 9.42478) % 6.28319) - 3.14159);
      c.mz = off < 0.6 ? 1 : 0.2; c.mx = 0; c.sprint = mode === 1; c.crouch = mode === 2 || w.crouch; c.lean = mode === 3 ? Math.sign(Math.sin(t * 2)) : 0; c.jump = false;
      const y0 = b.y; a.step(dt);
      const v = Math.hypot(b.x - px, b.z - pz) / dt; px = b.x; pz = b.z; st.metres += v * dt;
      if (v < 0.25 && off < 0.6) { slow += dt; if (slow > 0.4) { bad('stops', 'to ' + r1(w.x) + ',' + r1(w.z)); slow = -9; } } else if (slow > 0) slow = 0;
      if (!b.grounded) air += dt; else { if (!was && air < 0.05) bad('flicker'); air = 0; } was = b.grounded;
      st.worstDrop = Math.max(st.worstDrop, Math.abs(b.y - y0 - b.stepDelta));
      if (!W.canStand(b.x, b.y + 0.03, b.z, 0.25, b.height - 0.06)) bad('inside');
      if (b.y < floor) { bad('lost'); break; }
      if (slow < -5) break;
    }
    if (r % 10 === 9) await breathe();
  }
  for (let r = 0; r < climbs; r++) {
    const p = nav.randomPoint(); a.spawn(p.x, p.y, p.z, rnd(-3.14, 3.14)); a.weapon.state = 'idle';
    const yaw = a.yaw; let did = null, held = 0;
    for (let t = 0; t < 1.9; t += dt) {
      const c = a.cmd; c.yaw = yaw; c.mz = 1; c.sprint = r % 2 === 0; held += dt; c.jump = held > 0.12; if (held > 0.2) held = 0;
      a.step(dt); if (a.mantle && a.mantle !== did) { did = a.mantle; st.climbs++; if (did.over) st.vaults++; }
      if (a.body.y < floor) { bad('lost', 'climb'); break; }
    }
    if (!did) continue;
    a.cmd.jump = false; a.cmd.mz = 0; for (let t = 0; t < 1; t += dt) a.step(dt);
    const b = a.body;
    if (!W.canStand(b.x, b.y + 0.03, b.z, 0.25, b.height - 0.06)) bad('badEnd');
    // Whoever got up somewhere must be able to leave again.
    let free = 0; const x = b.x, y = b.y, z = b.z;
    for (let k = 0; k < 8 && !free; k++) { b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; a.cmd.yaw = k * 0.785; a.cmd.mz = 1; a.cmd.crouch = false; for (let t = 0; t < 1.1; t += dt) a.step(dt); if (Math.hypot(b.x - x, b.z - z) > 0.6) free = 1; }
    if (!free) bad('trapped');
    if (r % 100 === 99) await breathe();
  }
  st.metres = Math.round(st.metres); st.worstDrop = r2(st.worstDrop); st.log = log;
  return st;
}

/**
 * Doors and ladders on a map, with the real Game and Player: every door is walked through with the key, blocked, looked and
 * shot through; every ladder is climbed up and down. -> { ok, bad: [...], counts }
 */
export async function moving(map = 'szpital') {
  const s = rig(), g = s.game, bad = [], n = { doors: 0, through: 0, sight: 0, pushed: 0, ladders: 0 }, F = 1 / 60, keys = s.settings.binds;
  const list = makePlayers('duel', [{ name: 'Ja', loadout: s.settings.loadout }], 1, 0.5, s.settings.loadout);
  if (g.mapId === 'range') g.mapId = '';
  g.start({ mode: 'duel', map, players: list, target: 99, time: 0 }, { auth: true, localId: 0 }); g._checkRound = () => {}; s.input.locked = true;
  const me = g.local, foe = g.actors.find((a) => a !== me); foe.brain = null; foe.kind = 'dummy'; let t = 0; while (g.phase !== 'live' && t++ < 900) g.update(F, true);
  foe.body.x = 500; foe.body.y = 0; me.protect = foe.protect = 1e9;
  const D = g.doors, W = g.world, run = (sec, f) => { for (let i = 0; i < sec * 60; i++) { if (f) f(i); foe.body.vx = foe.body.vz = foe.body.vy = 0; g.update(F, true); s.input.hits.clear(); } };
  const put = (a, x, y, z, yaw) => { const b = a.body; b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; b.grounded = true; a.mantle = a.climb = null; if (a === me) { g.player.aimYaw = yaw; g.player.aimPitch = 0; g.player.offX = 0; } a.yaw = yaw; };
  const press = (k) => { s.input.hits.add(k); s.input.keys.add(k); g.update(F, true); s.input.hits.clear(); s.input.keys.delete(k); };
  for (let i = 0; D && i < D.n; i++) {
    const d = D.list[i], mx = d.x + d.ux * d.w / 2, mz = d.z + d.uz * d.w / 2, at = `door ${i} @${[mx, d.y, mz].map(r1)}`; let went = 0;
    n.doors++;
    for (const side of [1, -1]) {
      D.all(false); s.input.keys.clear();
      const nx = -d.uz * side, nz = d.ux * side, x = mx + nx * 0.9, z = mz + nz * 0.9, y = W.standAt(x, d.y + 0.05, z, 0.27, 1.78, 0.3, 0.5);
      if (y === -Infinity) continue;                                                  // furniture on this side
      put(me, x, y, z, Math.atan2(nx, nz)); run(0.1);
      if (W.losClear(mx + nx * 0.5, d.y + 0.8, mz + nz * 0.5, mx - nx * 0.5, d.y + 0.8, mz - nz * 0.5)) bad.push(at + ' shut, but one sees through the wood');
      const bx = me.body.x; me.body.vx = -nx * 3; me.body.vz = -nz * 3; for (let k = 0; k < 30; k++) { me.body.vx = -nx * 3; me.body.vz = -nz * 3; W.moveBody(me.body, F); }
      if ((me.body.x - mx) * nx + (me.body.z - mz) * nz < 0.2) bad.push(at + ' shut, but a body passes'); put(me, x, y, z, Math.atan2(nx, nz)); void bx;
      press(keys.use); if (me.cmd.lean) bad.push(at + ' the press leaned as well');
      run(1.8);
      const a = D.ang[i]; if (Math.abs(a) < 60) { bad.push(`${at} side ${side}: at ${r1(a)} after 1.8 s`); continue; }
      if (Math.sign(a) === side && Math.min(...d.lim) > 60) bad.push(at + ' opens towards the player');
      if (!W.losClear(mx + nx * 0.4, d.y + 1.2, mz + nz * 0.4, mx - nx * 0.4, d.y + 1.2, mz - nz * 0.4)) bad.push(at + ' open, but no view through the middle'); else n.sight++;
      s.input.keys.add(keys.forward); run(0.95); s.input.keys.clear();
      if ((me.body.x - mx) * nx + (me.body.z - mz) * nz < 0) went++;
      else {                                                  // is it the door, or a wardrobe behind it?
        const at1 = [me.body.x, me.body.z].map(r1); W.ghosts(true); put(me, x, y, z, Math.atan2(nx, nz)); s.input.keys.add(keys.forward); run(0.95); s.input.keys.clear(); W.ghosts(false);
        if ((me.body.x - mx) * nx + (me.body.z - mz) * nz < 0) bad.push(`${at} side ${side}: the leaf holds him at ${at1}`); else went += 0.1;
      }
      // Shutting it on somebody: he is moved aside or it opens again; he never ends up inside something.
      put(foe, mx, me.body.y, mz, 0); D.go(i, 0); run(2.6); const q = foe.body; if (!W.canStand(q.x, q.y + 0.02, q.z, 0.26, 1.7)) bad.push(at + ' squeezed somebody into something'); else n.pushed++;
      if (D.moving[i]) bad.push(at + ' never comes to rest'); foe.body.x = 500;
    }
    if (went >= 0.1) n.through++; else bad.push(at + ' nobody got through');
    if (i % 12 === 11) await breathe();
  }
  for (const L of W.ladders) {
    n.ladders++; const at = `ladder @${[L.x, L.y0, L.z].map(r1)}`; if (D) D.all(true);
    for (const low of [false, true]) {
      s.input.keys.clear(); put(me, L.x + L.nx * 0.6, L.y0 + 0.05, L.z + L.nz * 0.6, Math.atan2(L.nx, L.nz)); me.crouch = 0; g.player.crouchOn = low; run(0.4);
      let gun = 0, on = 0, top = -99; s.input.keys.add(keys.forward); run((L.y1 - L.y0) / (low ? 1.3 : 1.7) + 1.6, () => { top = Math.max(top, me.body.y); if (me.climb) { on = 1; gun = Math.max(gun, g.player.p.sprint); if (!me.sm.state.climb && on++ > 3) bad.push(at + ' the figure is not told'); } });
      s.input.keys.clear(); if (!on) bad.push(at + ' does not take hold'); if (top < L.y1 - 0.1) bad.push(`${at} ${low ? 'crouched' : 'upright'}: gets to ${r1(top)} instead of ${r1(L.y1)}`); else if (gun < 0.6) bad.push(at + ' gun stays up');
    }
    // Down again: over the edge, looking at the floor.
    const X = L.x - L.nx * 0.45, Z = L.z - L.nz * 0.45, y = W.floorBelow(X, L.y1 + 0.3, Z, 0.8), low = !W.canStand(X, y + 0.02, Z, 0.26, 1.78), hp = me.hp;
    g.player.crouchOn = low; put(me, X, y, Z, Math.atan2(-L.nx, -L.nz)); me.crouch = low ? 1 : 0; me.body.height = low ? 1.15 : 1.78; g.player.aimPitch = -1; let was = 0; s.input.keys.add(keys.forward);
    run((L.y1 - L.y0) / 1.2 + 1, () => { if (me.climb) was = 1; else if (was) s.input.keys.clear(); }); s.input.keys.clear();
    if (!was) bad.push(at + ' cannot be taken from above'); else if (Math.abs(me.body.y - L.y0) > 0.45) bad.push(`${at} down: ends at ${r1(me.body.y)}`); if (me.hp < hp) bad.push(at + ' hurts');
    // Jump lets go.
    g.player.crouchOn = false; put(me, L.x + L.nx * 0.5, L.y0 + 0.05, L.z + L.nz * 0.5, Math.atan2(L.nx, L.nz)); me.crouch = 0; s.input.keys.add(keys.forward); run(0.5); s.input.keys.clear(); if (!me.climb) bad.push(at + ' no hold for the jump'); press(keys.jump); if (me.climb) bad.push(at + ' jump does not let go'); run(0.6);
  }
  if (D) { g.world.ghosts(false); D.reset(0); }
  delete g._checkRound; g.stop(); s.input.locked = false;
  return { map, ok: !bad.length, bad: bad.slice(0, 40), nBad: bad.length, ...n };
}

window.SIM = { log: {}, job, moving, setDark, modLeague, rules, walk, batch, stuckMap, match, range, versus, league, field, makeGame, rig, breathe, WEAPONS, WEAPON_IDS, MODES, MAPS, STATE_NAMES, damageAt, THREE };
