// Match simulation: modes, rounds, shooting, damage and replication.
// `auth` (offline or host) decides damage, deaths, spawns and score; clients show the result.
import * as THREE from 'three';
import { clamp, clamp01, damp, lerp, wrapAngle, dirFromAngles, Rng, rng, DEG, TAU } from '../core/math.js';
import { WEAPONS, WEAPON_IDS, MELEE, THROWABLES, damageAt, modsOf, modChoices, tunedDef } from '../weapons/defs.js';
import { World } from '../world/world.js';
import { NavGrid } from '../world/nav.js';
import { buildMap, MAPS } from '../world/maps.js';
import { BotBrain } from '../ai/bots.js';
import { Actor } from './actor.js';
import { Packer, Track, unpack } from '../net/net.js';

export const COLORS = ['#c8402f', '#2f68b5', '#3b8a4a', '#d9862a', '#7a4fa3', '#1f8f93', '#c65a8a', '#8a6236', '#5d6b78', '#a3a02c'];
export const MODES = {
  duel: { name: 'Pojedynek', rounds: true, respawn: 0, time: 100, target: 5 },
  ffa: { name: 'Każdy na każdego', rounds: false, respawn: 3, time: 480, target: 25 },
  teams: { name: 'Drużyny', rounds: true, respawn: 0, time: 150, target: 5 },
  waves: { name: 'Fale', rounds: true, respawn: 0, time: 0, target: 10 },
};
const BOT_NAMES = ['Gryzak', 'Rysik', 'Gumka', 'Kleks', 'Temperówka', 'Kreskówka', 'Ekierka', 'Cyrkiel', 'Bazgroł', 'Szkicownik', 'Zszywka', 'Kalka'];
const COUNTDOWN = 3, ROUND_END = 4.5;
// Wounds close by themselves where people live longer than one round: fully in waves, only partly in free-for-all.
const REGEN = { waves: { wait: 3.5, rate: 16, top: 100 }, ffa: { wait: 6, rate: 6, top: 60 } };
const LOUD = { shot: 60, quiet: 14, step: 13 };

const hitW = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
const hitA = { t: 0, part: 'torso' };
const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Vector3();
const eye = { x: 0, y: 0, z: 0 };
const shotRng = new Rng(1);
const pose = new Float32Array(12);
const PART = ['head', 'torso', 'arm', 'leg'];

const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || 'Patyczak';
export function cleanLoadout(l, base) {
  const o = { ...base };
  if (l && typeof l === 'object') {
    if (Object.hasOwn(WEAPONS, l.primary) && WEAPONS[l.primary].slot === 1) o.primary = l.primary;
    if (Object.hasOwn(WEAPONS, l.secondary) && WEAPONS[l.secondary].slot === 2) o.secondary = l.secondary;
    if (['iron', 'dot', 'holo', 'scope'].includes(l.sight)) o.sight = l.sight;
    for (const k of ['suppressor', 'laser', 'light']) if (typeof l[k] === 'boolean') o[k] = l[k];
    if (Object.hasOwn(THROWABLES, l.throwable)) o.throwable = l.throwable;
    if (l.mods && typeof l.mods === 'object') {
      // Only what this match needs, rebuilt field by field.
      o.mods = {};
      for (const id of [o.primary, o.secondary]) if (Object.hasOwn(l.mods, id)) { const m = modsOf(l, id); delete m.suppressor; o.mods[id] = m; }
    }
  }
  return o;
}
export { cleanName };
function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)), t = list[i]; list[i] = list[j]; list[j] = t; }
  return list;
}

export class Game {
  /** ctx: { settings, renderer, audio, ui, bus, input, net, fx, projectiles, stickmen, player, viewmodel, world, materials } */
  constructor(ctx) {
    Object.assign(this, ctx);
    this.world = ctx.world || new World();
    this.actors = []; this.byId = new Map(); this.local = null;
    this.map = null; this.mapGroup = null; this.nav = null; this.mapId = '';
    this.running = false; this.auth = true; this.attract = false;
    this.phase = 'idle'; this.phaseT = 0; this.time = 0; this.round = 0; this.scores = new Map();
    this.env = { world: this.world, nav: null, fx: this.fx, actors: this.actors, mode: 'ffa', pois: [], time: 0, isEnemy: (a, b) => a.team !== b.team };
    this.packer = new Packer(); this.sendT = 0; this.epoch = 0; this.shotSeed = 1;
    this.flash = 0; this.hurtFx = 0; this.suppress = 0; this.exposure = 1; this.indoor = 0; this.probeT = 0; this.lookIndoor = 0;
    this.specId = -1; this.specT = 0; this.specYaw = 0; this.ammoShow = 0; this.hudState = {};
    this.rows = [];
    this.judge = false; this.overtime = false; this.lastSet = ''; this.duelSets = null; this.frameDt = 0.016;
    this.projectiles.onDetonate = (type, x, y, z, owner) => { if (this.auth && this.running) this._detonate(type, x, y, z, owner, true); };
    this.fx.onShake = (x, y, z, power) => this._shakeFrom(x, y, z, power);
  }

  // ------------------------------------------------------------------ loading
  loadMap(id) {
    if (this.mapId === id && this.map) return;
    this.mapId = ''; this.map = null;            // a map that fails half way must not count as loaded
    this.fx.clear(); this.projectiles.clear();
    if (this.mapGroup) {
      this.renderer.scene.remove(this.mapGroup);
      this.mapGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    }
    this.world.clear();
    this.map = buildMap(id, this.world, this.materials);
    this.world.build();
    this.mapGroup = this.map.group;
    this.mapGroup.traverse((o) => { o.updateMatrixWorld(true); o.matrixAutoUpdate = false; });
    this.renderer.scene.add(this.mapGroup);
    this.renderer.bakeShadows(this.map.bounds, this.map.sun.dir);
    this.renderer.setEnvironment(this.map, this.world);
    this.nav = null; this.mapId = id; this.duelSets = null; this.lastSet = '';
    this.env.pois = this.map.pois;
    this.env.small = MAPS.some((m) => m.id === id && m.size === 'duel');
  }
  ensureNav() {
    if (!this.nav) { this.nav = new NavGrid(this.world, this.map.bounds); this.nav.build(); }
    this.env.nav = this.nav;
  }

  // ------------------------------------------------------------------ match lifecycle
  /**
   * cfg: { mode, map, target, time, players:[{ id, name, color, team, kind:'human'|'bot', loadout, skill }] }
   * localId: which player sits at this machine (-1 for none).
   */
  start(cfg, { auth = true, localId = 0, attract = false } = {}) {
    this.stop();
    this.cfg = cfg; this.auth = auth; this.attract = attract; this.mode = cfg.mode; this.rules = MODES[cfg.mode];
    this.target = cfg.target || this.rules.target;
    this.env.mode = cfg.mode;
    this.loadMap(cfg.map);
    if (auth && cfg.players.some((p) => p.kind === 'bot')) this.ensureNav();
    for (const p of cfg.players) {
      const kind = p.id === localId ? 'local' : p.kind === 'bot' && auth ? 'bot' : 'remote';
      const a = new Actor(p.id, kind, p, this.world, this);
      a.epoch = 0; a.human = p.kind !== 'bot'; a.link = p.link ?? -1; a.baseSkill = clamp01(p.skill ?? 0.5);
      a.sm = this.stickmen.create({ color: p.color, name: p.name });
      a.sm.state.visible = false;
      a.track = new Track(); a.stepMemo = 0; a.prevAction = 'none'; a.respawnT = 0; a.lastSeen = 0; a.shotBudget = 6; a.airV = 0; a.meleeAt = -1;
      if (kind === 'bot') a.brain = new BotBrain(a, this.env, a.baseSkill);
      this.actors.push(a); this.byId.set(a.id, a);
      if (kind === 'local') this.local = a;
    }
    if (this.local) this.player.attach(this.local);
    this.judge = false; this.overtime = false;
    this.scores.clear();
    for (const a of this.actors) this.scores.set(a.team, 0);
    this.running = true; this.round = 0; this.wave = 0; this.time = 0; this.hurtFx = 0; this.flash = 0; this.suppress = 0;
    this.input.enabled = !attract && !!this.local;
    if (!attract) this.audio.ambience(cfg.map);
    if (auth) this._beginRound(); else this.phase = 'wait';
  }

  stop() {
    for (const a of this.actors) if (a.sm) this.stickmen.remove(a.sm);
    this.actors.length = 0; this.byId.clear(); this.local = null;
    this.fx.clear(); this.projectiles.clear();
    this.running = false; this.phase = 'idle'; this.input.enabled = false; this.specId = -1;
    this.player.attach(null); this.viewmodel.visible = false;
  }

  removePlayer(id) {
    const a = this.byId.get(id);
    if (!a) return;
    if (a.gone) return;
    a.gone = true; a.alive = false; a.respawnT = 0;
    a.sm.state.visible = false;
    this.ui.toast(a.name + ' wychodzi z gry');
    if (!this.auth) return;
    this.net.broadcast({ t: 'left', id });
    this.judge = true;
    // Nobody left to play against: the match ends at once. Waves are won and lost by the round rules.
    if (this.mode === 'waves' || this.phase === 'matchEnd') return;
    let team = -1, sides = 0;
    for (const x of this.actors) if (!x.gone && x.team !== team) { team = x.team; sides++; }
    if (sides < 2) this._endMatch(team);
  }

  _beginRound() {
    this.round++;
    const list = this.actors.filter((a) => !a.gone);
    const spawns = [];
    const sp = this.map.spawns;
    this.epoch = (this.epoch + 1) & 255;
    if (this.mode === 'duel') {
      const spots = this._duelSpots(Math.min(4, list.length));
      shuffle(spots);
      list.forEach((a, i) => spawns.push(this._spawnRec(a, spots[i % spots.length])));
    } else if (this.mode === 'teams') {
      const swap = this.round % 2 === 0;
      const pools = swap ? [sp.b, sp.a] : [sp.a, sp.b], size = [0, 0];
      for (const a of list) size[a.team]++;
      // Nobody should start looking down an enemy barrel: the best of a few random line-ups is used.
      let best = pools, least = Infinity;
      for (let k = 0; k < 120 && least > 0; k++) {
        const p = [shuffle(pools[0].slice()), shuffle(pools[1].slice())];
        let seen = 0;
        for (let i = 0; i < Math.min(size[0], p[0].length); i++) for (let j = 0; j < Math.min(size[1], p[1].length); j++) if (this._facing(p[0][i], p[1][j])) seen++;
        if (seen < least) { least = seen; best = p; }
      }
      const n = [0, 0];
      for (const a of list) { const p = best[a.team]; spawns.push(this._spawnRec(a, p[n[a.team]++ % p.length])); }
    } else if (this.mode === 'waves') {
      this.wave++;
      const crew = this.crew = list.filter((a) => a.human).length;
      let bots = Math.min(list.length - crew, (this.cfg.wave || 3) + Math.floor((this.wave - 1) * (0.6 + 0.3 * crew)));
      const used = [], people = [], pool = sp.b.concat(sp.ffa, ...sp.duel);
      // A few random places on top, so late waves neither run out of hidden corners nor get predictable.
      for (let i = 0; i < 16 && this.nav; i++) {
        const p = this.nav.randomPoint(rng);
        if (p && this.world.canStand(p.x, p.y + 0.02, p.z, 0.3, 1.78)) pool.push({ x: p.x, y: p.y, z: p.z, yaw: Math.atan2(p.x, p.z) });
      }
      for (const a of list) if (a.human) { const s = sp.a[people.length % sp.a.length]; people.push(s); spawns.push(this._spawnRec(a, s)); }
      for (const a of list) {
        if (a.human || bots-- <= 0) continue;
        const s = this._farSpawn(pool, people, used);
        used.push(s);
        // The chosen difficulty is where the last wave ends up; the first one is well below it.
        if (a.brain) a.brain.skill = clamp01(a.baseSkill * (0.3 + 0.75 * clamp01((this.wave - 1) / Math.max(1, this.target - 1))));
        spawns.push(this._spawnRec(a, s));
      }
    } else {
      const used = [];
      for (const a of list) { const s = this._farSpawn(sp.ffa, used, used); used.push(s); spawns.push(this._spawnRec(a, s)); }
    }
    this.judge = false; this.overtime = false;
    const msg = { t: 'round', n: this.round, e: this.epoch, w: this.wave, s: spawns, sc: [...this.scores], tm: this.cfg.time ?? this.rules.time };
    this.net.broadcast(msg);
    this._applyRound(msg);
  }
  _spawnRec(a, s) { return [a.id, s.x, s.y, s.z, s.yaw]; }
  /** Could two people standing on these spots see each other? */
  _facing(p, q) {
    const w = this.world;
    return w.losClear(p.x, p.y + 1.5, p.z, q.x, q.y + 1.5, q.z) || w.losClear(p.x, p.y + 1.5, p.z, q.x, q.y + 0.7, q.z) || w.losClear(p.x, p.y + 0.7, p.z, q.x, q.y + 1.5, q.z);
  }
  /** Far from everybody in `from`, out of their sight, and never on a spot that is already taken. */
  _farSpawn(pool, from, used) {
    let best = pool[0], bs = -Infinity;
    for (const s of pool) {
      let near = 40, seen = 0, taken = 0;
      for (const p of used) if (Math.hypot(p.x - s.x, p.z - s.z) + Math.abs(p.y - s.y) < 1) taken = 1;
      for (const p of from) {
        const d = Math.hypot(p.x - s.x, p.z - s.z) + Math.abs(p.y - s.y) * 2;
        if (d < near) near = d;
        if (!seen && d < 60 && this._facing(s, p)) seen = 1;
      }
      const score = near + rng.range(0, 5) - seen * 32 - taken * 100;
      if (score > bs) { bs = score; best = s; }
    }
    return best;
  }
  /** Start positions of a duel: mutually hidden and about equally far apart; never the same ones twice in a row. */
  _duelSpots(n) {
    if (!this.duelSets) this.duelSets = [];
    let list = this.duelSets[n];
    if (!list) {
      list = this.duelSets[n] = [];
      const all = [];
      this.map.spawns.duel.forEach((set, k) => {
        for (let mask = 1; mask < 1 << set.length; mask++) {
          const pick = set.filter((_, i) => mask >> i & 1);
          if (pick.length !== n) continue;
          let near = Infinity, seen = 0;
          for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            near = Math.min(near, Math.hypot(pick[i].x - pick[j].x, pick[i].z - pick[j].z) + Math.abs(pick[i].y - pick[j].y) * 2);
            if (this._facing(pick[i], pick[j])) seen++;
          }
          all.push({ key: k + ':' + mask, pick, near, seen });
        }
      });
      const least = Math.min(...all.map((q) => q.seen)), hidden = all.filter((q) => q.seen === least), far = Math.max(...hidden.map((q) => q.near));
      for (const q of hidden) if (q.near >= far * 0.62) list.push(q);
    }
    const other = list.filter((q) => q.key !== this.lastSet), q = rng.pick(other.length ? other : list);
    this.lastSet = q.key;
    return q.pick.slice();
  }

  _applyRound(m) {
    this.round = m.n; this.epoch = m.e; this.wave = m.w || 0; this.timer = m.tm;
    this.scores = new Map(m.sc);
    this.fx.clear(); this.projectiles.clear();
    for (const a of this.actors) { a.alive = false; a.sm.state.visible = false; a.sm.respawn(); }
    for (const s of m.s) this._spawnActor(s, m.e);
    this.phase = 'countdown'; this.phaseT = this.attract ? 0.1 : COUNTDOWN;
    if (this.attract) return;
    this.ui.roundEnd(null);
    const title = this.mode === 'waves' ? 'Fala ' + this.wave : this.rules.rounds ? 'Runda ' + this.round : this.rules.name;
    this.ui.message(title, this._objective(), 2400);
    this.audio.jingle('round');
  }
  _objective() {
    switch (this.mode) {
      case 'duel': return `Ostatni na nogach bierze rundę. Gramy do ${this.target}.`;
      case 'teams': return `Wyeliminuj drugą drużynę. Gramy do ${this.target}.`;
      case 'waves': return `Przetrwajcie razem. Cel: fala ${this.target}.`;
      default: return `Kto pierwszy trafi ${this.target} razy, wygrywa.`;
    }
  }
  _spawnActor(s, epoch) {
    const a = this.byId.get(s[0]);
    if (!a || a.gone) return;
    a.epoch = epoch; a.track.clear(); a.respawnT = 0;
    a.spawn(s[1], s[2], s[3], s[4]);
    a.frozen = this.phase !== 'live' || this.rules.rounds;
    if (!this.rules.rounds) { a.protect = 1.5; if (this.phase === 'live') a.frozen = false; }
    a.sm.respawn(); this._pose(a);
    if (a.brain && a.brain.reset) a.brain.reset();
    if (a === this.local) { this.player.onSpawn(); this.hurtFx = 0; this.flash = 0; this.suppress = 0; this.specId = -1; this.ui.death(null); }
  }

  /** Runs once per frame after a death, so two people who fall in the same instant share the round. */
  _checkRound() {
    this.judge = false;
    if (!this.auth || this.phase !== 'live' || !this.rules.rounds) return;
    if (this.mode === 'waves') {
      const humans = this.actors.some((a) => a.alive && a.human), bots = this.actors.some((a) => a.alive && !a.human);
      if (!humans) this._endMatch(1);
      else if (!bots) { this.scores.set(0, this.wave); if (this.wave >= this.target) this._endMatch(0); else this._endRound(0); }
      return;
    }
    let team = -1;
    for (const a of this.actors) {
      if (!a.alive || a.team === team) continue;
      if (team >= 0) return;                 // two sides still standing
      team = a.team;
    }
    this._endRound(team);
  }
  _endRound(team, late = false) {
    if (this.phase !== 'live') return;
    if (team >= 0 && this.mode !== 'waves') this.scores.set(team, (this.scores.get(team) || 0) + 1);
    if (team >= 0 && this.mode !== 'waves' && this.scores.get(team) >= this.target) { this._endMatch(team); return; }
    const msg = { t: 'rend', w: team, sc: [...this.scores], l: late ? 1 : 0 };
    this.net.broadcast(msg); this._applyRoundEnd(msg);
  }
  _applyRoundEnd(m) {
    this.scores = new Map(m.sc);
    this.phase = 'roundEnd'; this.phaseT = this.attract ? 2.5 : ROUND_END;
    if (this.attract) return;
    const won = this.local && m.w === this.local.team;
    const waves = this.mode === 'waves';
    const sub = !m.l ? '' : m.w < 0 ? 'Koniec czasu, nikt nie ma przewagi.' : this.mode === 'teams' ? 'Koniec czasu. Decyduje liczba ocalałych.' : 'Koniec czasu. Decyduje zdrowie.';
    this.ui.roundEnd({ winner: this._teamInfo(m.w), me: won, title: waves ? `Fala ${this.wave} odparta` : m.w < 0 ? 'Remis' : '', sub, scores: waves ? null : this._teamRows(), next: ROUND_END, final: false });
    this.audio.jingle(m.w < 0 ? 'draw' : won ? 'win' : 'lose');
  }
  _endMatch(team) {
    if (this.phase === 'matchEnd') return;
    const msg = { t: 'mend', w: team, sc: [...this.scores], st: this.actors.map((a) => [a.id, a.stats.kills, a.stats.deaths, Math.round(a.stats.dmg)]) };
    this.net.broadcast(msg); this._applyMatchEnd(msg);
  }
  _applyMatchEnd(m) {
    this.scores = new Map(m.sc);
    for (const s of m.st) { const a = this.byId.get(s[0]); if (a) { a.stats.kills = s[1]; a.stats.deaths = s[2]; a.stats.dmg = s[3]; } }
    this.phase = 'matchEnd'; this.phaseT = this.attract ? 1 : Infinity;
    if (this.attract) return;
    const won = this.local && m.w === this.local.team;
    this.input.enabled = false; this.input.unlock();
    const waves = this.mode === 'waves';
    this.ui.roundEnd({
      winner: this._teamInfo(m.w), me: won, final: true, rows: this._scoreRows().slice(), online: this.net.role !== 'off',
      title: waves ? (won ? 'Wszystkie fale odparte' : `Koniec na fali ${this.wave}`) : '',
      sub: this.net.role === 'client' ? 'Rewanż włącza gospodarz.' : '',
    });
    this.audio.jingle(won ? 'victory' : m.w < 0 ? 'draw' : 'defeat');
  }
  _teamInfo(t) {
    if (t < 0) return null;
    if (this.mode === 'teams') return t === 0 ? { name: 'Czerwoni', color: COLORS[0] } : { name: 'Niebiescy', color: COLORS[1] };
    if (this.mode === 'waves') return { name: t === 0 ? 'Gracze' : 'Boty', color: '#3a3a3a' };
    for (const a of this.actors) if (a.team === t) return { id: a.id, name: a.name, color: a.color };
    return null;
  }
  /** One row per side: two in team modes, one per player otherwise. */
  _teamRows() {
    if (this.mode !== 'teams') return this._scoreRows().slice();
    const mine = this.local ? this.local.team : 0;
    return [mine, 1 - mine].map((t) => ({ ...this._teamInfo(t), score: this.scores.get(t) || 0, me: t === mine, alive: this.actors.some((a) => a.alive && a.team === t) }));
  }
  _scoreRows() {
    this.rows.length = 0;
    for (const a of this.actors) {
      if (a.gone) continue;
      this.rows.push({
        id: a.id, name: a.name, color: a.color, team: a.team, me: a === this.local, bot: !a.human, alive: a.alive, kills: a.stats.kills, deaths: a.stats.deaths,
        dmg: Math.round(a.stats.dmg), score: this.rules.rounds ? this.scores.get(a.team) || 0 : a.stats.kills, ping: a.stats.ping,
      });
    }
    return this.rows.sort((p, q) => q.score - p.score || q.kills - p.kills || p.deaths - q.deaths);
  }

  // ------------------------------------------------------------------ frame
  update(dt, controls) {
    if (!this.running) return;
    this.time += dt; this.env.time = this.time; this.frameDt = dt;
    this._phases(dt);
    if (!this.running) return;
    const me = this.local;
    if (me) {
      if (me.alive) this.player.readInput(dt, controls && this.phase !== 'matchEnd');
      else if (controls) this._spectateInput();
    }
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (a.gone) continue;
      if (a.kind === 'remote') this._remote(a, dt);
      else {
        if (a.brain && a.alive) {
          a.brain.think(dt);
          // Between rounds nobody shoots; after the match everyone lowers the gun and stops.
          if (this.phase !== 'live') { a.cmd.fire = a.cmd.melee = a.cmd.throwing = false; if (this.phase === 'matchEnd') { a.cmd.mx = a.cmd.mz = 0; a.cmd.ads = a.cmd.sprint = a.cmd.jump = false; } }
          if (a.blind > 0.3) { a.cmd.fire = a.cmd.fire && rng.next() < 0.3; a.cmd.yaw += rng.range(-2, 2) * dt; }
        }
        // Long frames are cut so nothing tunnels and automatic fire stays even.
        const n = Math.max(1, Math.ceil(dt / 0.0168));
        for (let k = 0; k < n; k++) { a.step(dt / n); a.cmd.reload = false; a.cmd.slot = 0; a.cmd.melee = false; a.cmd.throwing = false; }
      }
      if (this.auth && a.alive) {
        if (a.body.y < this.map.bounds.min[1] - 6) this._lost(a);
        this._heal(a, dt);
      } else if (a === this.local && a.alive) this._heal(a, dt);
      this._pose(a);
      if (!a.alive && a.respawnT > 0 && this.phase === 'live') {
        a.respawnT -= dt;                          // guests count along for the display only
        if (a.respawnT <= 0 && this.auth) this._respawn(a);
      }
    }
    this.projectiles.update(dt);
    if (this.judge) this._checkRound();
    this._camera(dt);
    const cam = this.renderer.camera;
    this.stickmen.update(dt, cam.position.x, cam.position.y, cam.position.z);
    this.fx.update(dt, cam);
    this._senses(dt);
    this._replicate(dt);
  }

  _phases(dt) {
    if (this.phase === 'countdown') {
      this.phaseT -= dt;
      if (this.phaseT <= 0) {
        this.phase = 'live';
        for (const a of this.actors) a.frozen = false;
        this.judge = true;                    // somebody may have left during the countdown
        if (!this.attract) this.audio.ui('go');
      }
    } else if (this.phase === 'live') {
      if (this.timer > 0) {
        this.timer -= dt;
        if (this.timer <= 0) {
          this.timer = 0;
          if (this.auth) { if (this.rules.rounds) this._endRound(this._timeWinner(), true); else this._timeUp(); }
        }
      }
    } else if (this.phase === 'roundEnd') {
      this.phaseT -= dt;
      if (this.phaseT <= 0 && this.auth) this._beginRound();
    } else if (this.phase === 'matchEnd' && this.attract) {
      this.phaseT -= dt;
      if (this.phaseT <= 0) { for (const k of this.scores.keys()) this.scores.set(k, 0); this._beginRound(); }
    }
  }
  /** When the clock runs out the side with more people standing takes the round; in a duel the healthier one. */
  _timeWinner() {
    if (this.mode !== 'teams') {
      let best = null, tie = false;
      for (const a of this.actors) {
        if (!a.alive) continue;
        if (!best || a.hp > best.hp) { best = a; tie = false; } else if (a.hp === best.hp) tie = true;
      }
      return best && !tie ? best.team : -1;
    }
    let n = 0;
    for (const a of this.actors) if (a.alive) n += a.team === 0 ? 1 : -1;
    return n > 0 ? 0 : n < 0 ? 1 : -1;
  }
  /** Free-for-all: a tie at the top goes into sudden death. */
  _timeUp() {
    const w = this._leader();
    if (w >= 0) { this._endMatch(w); return; }
    const msg = { t: 'over' };
    this.net.broadcast(msg); this._applyOvertime();
  }
  _applyOvertime() {
    this.overtime = true; this.timer = 0;
    if (!this.attract) { this.ui.message('Dogrywka', 'Kto pierwszy obejmie prowadzenie, wygrywa.', 2600); this.audio.jingle('round'); }
  }
  /** Host and owner run the same rule, so nothing has to be sent for it. */
  _heal(a, dt) {
    const r = REGEN[this.mode];
    if (!r || a.hp >= r.top || a.sinceHurt < r.wait || this.phase !== 'live' || (this.mode === 'waves' && !a.human)) return;
    a.hp = Math.min(r.top, a.hp + dt * r.rate);
  }
  /** Fell out of the world, whatever the reason. */
  _lost(a) {
    if (this.phase === 'live') { a.protect = 0; this._damage(a, 999, a, 'fall', false, 'torso', 0, -1, 0); return; }
    const s = this._farSpawn(this.map.spawns.ffa, [], []);
    a.body.x = s.x; a.body.y = s.y; a.body.z = s.z; a.body.vy = 0;
  }
  _leader() {
    let best = null, tie = false;
    for (const a of this.actors) {
      if (a.gone) continue;
      if (!best || a.stats.kills > best.stats.kills) { best = a; tie = false; } else if (a.stats.kills === best.stats.kills) tie = true;
    }
    return best && !tie ? best.team : -1;
  }
  _respawn(a) {
    const foes = [];
    for (const x of this.actors) if (x.alive && x !== a) foes.push(x.body);
    const s = this._farSpawn(this.map.spawns.ffa, foes, []);
    a.epoch = (a.epoch + 1) & 255;
    const rec = this._spawnRec(a, s);
    this.net.broadcast({ t: 'spawn', s: rec, e: a.epoch });
    this._spawnActor(rec, a.epoch);
  }

  _pose(a) {
    const s = a.sm.state, b = a.body, w = a.weapon;
    s.x = b.x; s.y = b.y; s.z = b.z; s.yaw = a.yaw; s.pitch = a.pitch; s.vx = b.vx; s.vy = b.vy; s.vz = b.vz;
    s.crouch = a.crouch; s.lean = a.lean; s.grounded = b.grounded; s.ads = a.ads; s.sprint = a.sprint;
    s.weapon = w.id; s.sight = w.sight; s.suppressor = w.suppressor; s.mods = w.mods; s.light = w.light;
    if (a.kind !== 'remote') { s.action = a.action(); s.actionT = a.actionT(); }
    if (a.alive) s.visible = a !== this.local;
  }

  // ------------------------------------------------------------------ remote puppets
  _remote(a, dt) {
    if (a.protect > 0) a.protect -= dt;
    a.sinceHurt += dt;
    const m = a.track.sample(performance.now(), pose);
    if (!m || !a.alive) return;
    const b = a.body, was = b.grounded;
    b.x = pose[0]; b.y = pose[1]; b.z = pose[2]; a.yaw = wrapAngle(pose[3]); a.pitch = pose[4];
    b.vx = pose[5]; b.vy = pose[6]; b.vz = pose[7]; a.crouch = pose[8]; a.lean = pose[9]; a.ads = pose[10]; a.sprint = pose[11];
    b.grounded = m.grounded; b.height = lerp(1.78, 1.15, a.crouch);
    const id = WEAPON_IDS[m.weapon] || 'szpak';
    if (a.weapon.id !== id) a.weapon = a.slots[WEAPONS[id].slot] && a.slots[WEAPONS[id].slot].id === id ? a.slots[WEAPONS[id].slot] : { ...a.weapon, id, def: WEAPONS[id] };
    a.weapon.sight = m.sight; a.weapon.suppressor = m.suppressor; a.weapon.light = m.light;
    const s = a.sm.state;
    s.action = m.action; s.actionT = m.actionT;
    if (m.action !== a.prevAction) { a.prevAction = m.action; a.actionMark = 0; }
    if (m.action === 'reload') {
      if (a.actionMark === 0 && m.actionT > 0.18) { a.actionMark = 1; this.audio.foley('magOut', 0.8, _v.set(b.x, b.y + 1.2, b.z)); }
      if (a.actionMark === 1 && m.actionT > 0.66) { a.actionMark = 2; this.audio.foley('magIn', 0.8, _v.set(b.x, b.y + 1.2, b.z)); }
    }
    // Footsteps are reconstructed from the distance covered, as on the owner's machine.
    const sp = Math.hypot(b.vx, b.vz);
    if (b.grounded && sp > 0.4) {
      a.stepMemo += sp * dt;
      const stride = sp / (1.35 + 0.28 * sp);
      if (a.stepMemo >= stride) { a.stepMemo -= stride; this.onStep(a, clamp01((sp - 0.6) / 5) * (1 - 0.55 * a.crouch)); }
    }
    if (!b.grounded) a.airV = Math.max(a.airV, -b.vy);
    else { if (!was) this.onLand(a, Math.max(1.5, a.airV)); a.airV = 0; }
    // Fire-rate allowance for claims coming from this player.
    a.shotBudget = Math.min(8, a.shotBudget + dt * a.weapon.def.rpm / 60 * 1.25);
  }

  // ------------------------------------------------------------------ actor hooks
  onEquip(a) {
    if (a === this.local) {
      const w = a.weapon;
      this.viewmodel.equip(w.id, { ...w.mods, laser: w.laser, light: w.light });
      this.ammoShow = 1.4;
    } else if (this.running && a.kind === 'bot') this.audio.foley('draw', 0.35, _v.set(a.body.x, a.body.y + 1.2, a.body.z));
  }
  onStep(a, loud) {
    const b = a.body, own = a === this.local;
    this.audio.footstep(b.groundMat || 'concrete', b.x, b.y, b.z, 0.25 + 0.75 * loud, own);
    if (own) { this.player.onStep(loud); this.viewmodel.footstep(loud); }
    if (this.auth && loud > 0.12) this._noise(b.x, b.y + 0.2, b.z, LOUD.step * loud, a);
  }
  onLand(a, v) {
    const b = a.body, own = a === this.local;
    this.audio.land(b.groundMat || 'concrete', b.x, b.y, b.z, v);
    a.sm.land(v);
    if (own) { this.player.onLand(v); this.viewmodel.land(v); }
    if (this.auth) this._noise(b.x, b.y, b.z, 6 + v * 2, a);
    if (this.auth && v > 8.2) this._damage(a, (v - 8.2) * 22, a, 'fall', false, 'leg', 0, -1, 0);
  }
  onJump(a) { if (a === this.local) this.audio.foley('cloth', 0.6); }
  onMantle(a) {
    this.audio.foley('cloth', 0.9, a === this.local ? null : _v.set(a.body.x, a.body.y + 1, a.body.z));
    if (a === this.local) this.player.onMantle();
  }
  onDry(a) { if (a === this.local) { this.viewmodel.dryFire(); this.ammoShow = 2; this.audio.dry(); } else this.audio.foley('safety', 0.5, _v.set(a.body.x, a.body.y + 1.3, a.body.z)); }
  onReload(a, empty, dur, shells) { if (a === this.local) this.viewmodel.startReload(empty, dur, shells); else if (a.kind === 'bot') this.audio.foley('magOut', 0.7, _v.set(a.body.x, a.body.y + 1.2, a.body.z)); }
  onReloadEnd(a, cancelled) {
    if (a === this.local) { if (cancelled) this.viewmodel.cancelReload(); this.ammoShow = 1.6; } else if (!cancelled && a.kind === 'bot') this.audio.foley('magIn', 0.7, _v.set(a.body.x, a.body.y + 1.2, a.body.z));
  }
  onShell(a) { if (a === this.local) this.viewmodel.shellLoaded(); else this.audio.foley('shellIn', 0.6, _v.set(a.body.x, a.body.y + 1.2, a.body.z)); }
  onCycle(a, dur) { if (a === this.local) this.viewmodel.startCycle(dur); else this.audio.foley(a.weapon.def.cycle === 'pump' ? 'pumpBack' : 'boltBack', 0.8, _v.set(a.body.x, a.body.y + 1.3, a.body.z)); }
  onMode(a) { if (a === this.local) { this.audio.foley('safety', 0.7); this.viewmodel.switchMode(); this.ammoShow = 1.6; } }
  onMelee(a) { if (a === this.local) this.viewmodel.melee(); this.audio.foley('knife', 0.7, a === this.local ? null : _v.set(a.body.x, a.body.y + 1.2, a.body.z)); }
  onThrow(a, type) { if (a === this.local) this.viewmodel.throwItem(type); else this.audio.foley('pin', 0.7, _v.set(a.body.x, a.body.y + 1.3, a.body.z)); }

  onMeleeHit(a) {
    a.eye(eye);
    let best = null, bd = MELEE.range;
    for (const t of this.actors) {
      if (!t.alive || t === a || t.team === a.team) continue;
      const dx = t.body.x - eye.x, dz = t.body.z - eye.z, d = Math.hypot(dx, dz);
      if (d > bd || Math.abs(t.body.y - a.body.y) > 1.3) continue;
      const facing = (-Math.sin(a.yaw) * dx - Math.cos(a.yaw) * dz) / Math.max(d, 1e-3);
      if (facing < 0.62 || !this.world.losClear(eye.x, eye.y, eye.z, t.body.x, t.body.y + 1.1, t.body.z)) continue;
      best = t; bd = d;
    }
    if (!best) return;
    const dx = Math.sin(a.yaw) * -1, dz = -Math.cos(a.yaw);
    const back = (-Math.sin(best.yaw) * dx - Math.cos(best.yaw) * dz) > 0.45;
    this.fx.ink(best.body.x - dx * 0.15, best.body.y + 1.2, best.body.z - dz * 0.15, dx, 0.1, dz, 0.8);
    this.audio.bodyHit(best.body.x, best.body.y + 1.2, best.body.z, false);
    this._claim(a, best, MELEE.dmg * (back ? MELEE.backMul : 1), MELEE.id, false, 'torso', dx, 0.1, dz);
  }

  onThrowRelease(a, type) {
    a.protect = 0;
    a.eye(eye);
    dirFromAngles(a.yaw, a.pitch, _d);
    _o.set(eye.x + _d.x * 0.35, eye.y + _d.y * 0.35 + 0.05, eye.z + _d.z * 0.35);
    // Do not release the grenade on the far side of a thin wall.
    if (this.world.raycast(eye.x, eye.y, eye.z, _d.x, _d.y, _d.z, 0.5, hitW, 'bullets')) _o.set(eye.x, eye.y, eye.z);
    _v.set(_d.x * 13.5 + a.body.vx * 0.6, _d.y * 13.5 + 2.6, _d.z * 13.5 + a.body.vz * 0.6);
    const fuse = THROWABLES[type].fuse;
    this.projectiles.throwItem(type, _o, _v, a.id, fuse);
    this.audio.foley('throw', 0.8, a === this.local ? null : _o);
    this._event({ t: 'throw', i: a.id, k: type, o: [_o.x, _o.y, _o.z], v: [_v.x, _v.y, _v.z] });
  }

  /** Somebody closer than the muzzle still gets hit: the round then starts right in front of them. */
  _pointBlank(a, o, d) {
    a.eye(eye);
    const back = (o.x - eye.x) * d.x + (o.y - eye.y) * d.y + (o.z - eye.z) * d.z;
    if (back < 0.05) return;
    const x = o.x - d.x * back, y = o.y - d.y * back, z = o.z - d.z * back;
    let best = back;
    for (let i = 0; i < this.actors.length; i++) {
      const t = this.actors[i];
      if (!t.alive || t === a || t.team === a.team) continue;
      if ((t === this.local ? t : t.sm).raycast(x, y, z, d.x, d.y, d.z, best, hitA)) best = Math.min(best, hitA.t);
    }
    if (best < back) { const k = Math.max(0, best - 0.03); o.set(x + d.x * k, y + d.y * k, z + d.z * k); }
  }

  /** Bodies are solid to each other: a soft push, so nobody walks through an opponent. */
  keepApart(a) {
    const b = a.body;
    for (let i = 0; i < this.actors.length; i++) {
      const t = this.actors[i];
      if (t === a || !t.alive || t.gone || Math.abs(b.y - t.body.y) > 1.5) continue;
      const R = t.team === a.team ? 0.42 : 0.62;
      let dx = b.x - t.body.x, dz = b.z - t.body.z, d = Math.hypot(dx, dz);
      if (d >= R + 0.35) continue;
      if (d < 1e-3) { dx = a.id < t.id ? 1 : -1; dz = 0; d = 1e-3; } else { dx /= d; dz /= d; }
      const vn = b.vx * dx + b.vz * dz, want = Math.min(2.5, (R - d) * 10);
      if (vn < want) { b.vx += (want - vn) * dx; b.vz += (want - vn) * dz; }
    }
  }

  onShot(a) {
    const w = a.weapon, own = a === this.local;
    let spread = a.spread();
    if (own) {
      this.player.getShot(this.renderer.camera, _o, _d);
      if (this.player.scope > 0.5) spread *= 0.35;
      this.viewmodel.fire({ last: w.ammo === 0 }); this.player.onShot(w.def);
      if (w.ammo <= Math.ceil(w.def.mag * 0.25)) this.ammoShow = 1.2;
    } else {
      a.sm.muzzle(_o, _d);
      a.eye(eye);
      // The drawn muzzle is where the round leaves; the aim comes from the shooter's angles.
      dirFromAngles(a.yaw + a.recoilY, a.pitch + a.recoilP, _d);
      if (!Number.isFinite(_o.x) || !this.world.losClear(eye.x, eye.y, eye.z, _o.x, _o.y, _o.z)) _o.set(eye.x, eye.y, eye.z);
      const at = a.brain && a.brain.target ? clamp(a.brain.target.dist, 1.2, 40) : 12;
      _v.set(eye.x + _d.x * at, eye.y + _d.y * at, eye.z + _d.z * at);
      _d.copy(_v).sub(_o).normalize();
    }
    this._pointBlank(a, _o, _d);
    a.protect = 0;
    const seed = (this.shotSeed = (this.shotSeed * 1103515245 + 12345) >>> 0);
    this._shoot(a, w.id, w.suppressor, _o, _d, spread, seed, true);
    this._event({ t: 'fire', i: a.id, w: w.id, q: w.suppressor ? 1 : 0, o: [_o.x, _o.y, _o.z], d: [_d.x, _d.y, _d.z], s: spread, r: seed });
  }

  /** Runs the same seeded pellets everywhere; only the shooter's machine reports hits. */
  _shoot(a, weaponId, quiet, o, d, spread, seed, claims) {
    const def = a.weapon.id === weaponId ? a.weapon.def : WEAPONS[weaponId], own = a === this.local;
    const ox = o.x, oy = o.y, oz = o.z, dx0 = d.x, dy0 = d.y, dz0 = d.z;
    this.audio.gunshot(def, ox, oy, oz, { own, suppressed: quiet });
    if (!own) a.sm.fire();
    _o.set(ox, oy, oz); _v.set(dx0, dy0, dz0);
    this.fx.muzzle(_o, _v, (quiet ? 0.35 : 1) * (def.cls === 'pistol' ? 0.75 : def.cls === 'shotgun' || def.cls === 'sniper' ? 1.4 : 1), own);
    if (!own && !def.cycle && def.reload.style !== 'cylinder' && def.reload.style !== 'break') {
      _e.set(-dz0 * 2 + rng.range(-0.4, 0.4), 1.6, dx0 * 2 + rng.range(-0.4, 0.4));
      _v.set(ox - dx0 * 0.4, oy, oz - dz0 * 0.4);
      this.fx.shell(_v, _e, def.cls === 'pistol' || def.cls === 'smg' ? 'pistol' : def.cls === 'shotgun' ? 'shotgun' : 'rifle');
    }
    if (this.auth) this._noise(ox, oy, oz, quiet ? LOUD.quiet : LOUD.shot, a);
    shotRng.s = seed;
    // Basis around the bore for the spread cone.
    let ux = -dz0, uz = dx0; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
    const vx = -uz * dy0, vy = uz * dx0 - ux * dz0, vz = ux * dy0;
    for (const t of this.actors) { t._dmg = 0; t._part = 9; }
    for (let p = 0; p < def.pellets; p++) {
      const r = Math.sqrt(shotRng.next()) * spread, th = shotRng.next() * TAU, cx = Math.cos(th) * r, cy = Math.sin(th) * r;
      let dx = dx0 + ux * cx + vx * cy, dy = dy0 + vy * cy, dz = dz0 + uz * cx + vz * cy;
      const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      this._pellet(a, def, ox, oy, oz, dx, dy, dz, p, own);
    }
    if (!claims) return;
    for (const t of this.actors) {
      if (t._dmg <= 0) continue;
      this._claim(a, t, t._dmg, weaponId, t._part === 0, PART[Math.min(3, t._part)], dx0, dy0, dz0);
    }
  }

  _pellet(a, def, ox, oy, oz, dx, dy, dz, index, own) {
    let x = ox, y = oy, z = oz, travelled = 0, power = 1, pen = def.pen, skip = null;
    let ex = ox + dx * 120, ey = oy + dy * 120, ez = oz + dz * 120;
    for (let leg = 0; leg < 5; leg++) {
      const max = 140 - travelled;
      const wall = this.world.raycast(x, y, z, dx, dy, dz, max, hitW, 'bullets');
      const wt = wall ? hitW.t : max;
      let who = null, bt = wt, part = 'torso';
      for (let i = 0; i < this.actors.length; i++) {
        const t = this.actors[i];
        if (!t.alive || t === a || t === skip || t === this.local && own) continue;
        const b = t.body, mx = b.x - x, my = b.y + 0.9 - y, mz = b.z - z;
        const along = mx * dx + my * dy + mz * dz;
        if (along < -1.3 || along > bt + 1.3) continue;
        const px = mx - dx * along, py = my - dy * along, pz = mz - dz * along;
        if (px * px + py * py + pz * pz > 1.7) continue;
        // The local player's own figure is not posed while alive, so the body itself is tested.
        if ((t === this.local ? t : t.sm).raycast(x, y, z, dx, dy, dz, bt, hitA) && hitA.t < bt) { bt = hitA.t; who = t; part = hitA.part; }
      }
      if (leg === 0 && index === 0) {
        if (!own && this.local && this.local.alive) this._nearMiss(x, y, z, dx, dy, dz, bt, a);
        if (this.auth) this._pressure(x, y, z, dx, dy, dz, bt, a);
      }
      travelled += bt; x += dx * bt; y += dy * bt; z += dz * bt;
      ex = x; ey = y; ez = z;
      if (who) {
        const mul = part === 'head' ? def.headMul : part === 'torso' ? 1 : def.limbMul;
        const friendly = who.team === a.team;
        if (!friendly) { who._dmg += damageAt(def, travelled) * mul * power; who._part = Math.min(who._part, PART.indexOf(part)); }
        this.fx.ink(x, y, z, dx, dy, dz, part === 'head' ? 1.3 : def.pellets > 1 ? 0.45 : 0.9, a.color);
        if (index < 2) this.audio.bodyHit(x, y, z, part === 'head');
        power *= 0.55; pen -= 0.15; skip = who;
        if (pen <= 0) break;
        continue;
      }
      if (!wall) break;
      this.fx.impact(x, y, z, hitW.nx, hitW.ny, hitW.nz, hitW.mat, def.dmg > 50, a.color);
      if (index < 3) this.audio.impact(hitW.mat, x, y, z);
      const graze = -(dx * hitW.nx + dy * hitW.ny + dz * hitW.nz);
      const hard = hitW.mat === 'metal' || hitW.mat === 'concrete' || hitW.mat === 'brick' ? 2.4 : hitW.mat === 'glass' ? 0.1 : 1;
      const thick = hitW.thickness * hard;
      if (graze < 0.2 && hitW.mat === 'metal' && index === 0) this.audio.ricochet(x, y, z);
      if (thick > pen || def.pellets > 1 && thick > 0.03) break;
      // Through the wall: continue from the far side, weaker.
      pen -= thick; power *= 1 - 0.65 * clamp01(thick / Math.max(0.05, def.pen));
      const step = hitW.thickness + 0.012;
      const mat = hitW.mat;
      x += dx * step; y += dy * step; z += dz * step; travelled += step; skip = null;
      if (this.world.raycast(x + dx * 0.02, y + dy * 0.02, z + dz * 0.02, -dx, -dy, -dz, 0.1, hitW, 'bullets')) this.fx.impact(x, y, z, hitW.nx, hitW.ny, hitW.nz, mat, false, a.color);
    }
    if (def.pellets === 1 || index % 3 === 0) this.fx.tracer(ox, oy, oz, ex, ey, ez, def.velocity, a.color);
  }

  _nearMiss(x, y, z, dx, dy, dz, max, from) {
    const o = this.player.out;
    const mx = o.x - x, my = o.y - y, mz = o.z - z, t = mx * dx + my * dy + mz * dz;
    if (t < 2 || t > max + 1) return;
    const d = Math.hypot(mx - dx * t, my - dy * t, mz - dz * t);
    if (d > 1.9 || from.team === this.local.team) return;
    this.audio.whizz(x + dx * t, y + dy * t, z + dz * t);
    this.suppress = Math.min(1, this.suppress + 0.34 * (1 - d / 2.4));
    this.player.addTrauma(0.12 * (1 - d / 2));
  }

  /** Bots duck away from rounds that pass close by. */
  _pressure(x, y, z, dx, dy, dz, max, from) {
    for (let i = 0; i < this.actors.length; i++) {
      const t = this.actors[i];
      if (!t.brain || !t.alive || t.team === from.team) continue;
      const mx = t.body.x - x, my = t.eyeY() - 0.2 - y, mz = t.body.z - z, k = mx * dx + my * dy + mz * dz;
      if (k < 1 || k > max + 1) continue;
      const d = Math.hypot(mx - dx * k, my - dy * k, mz - dz * k);
      if (d < 1.1) t.brain.suppressed(0.3 * (1.1 - d), from);
    }
  }

  // ------------------------------------------------------------------ damage
  _claim(from, to, dmg, weapon, head, part, dx, dy, dz) {
    if (this.phase !== 'live' || to.protect > 0) return;
    if (from === this.local) { this.ui.hitmark(false, head); this.audio.hitmark(false); }
    if (this.auth) this._damage(to, dmg, from, weapon, head, part, dx, dy, dz);
    else if (from === this.local) this.net.send(0, { t: 'hit', v: to.id, a: Math.round(dmg * 10) / 10, w: weapon, h: head ? 1 : 0, p: part, d: [dx, dy, dz] });
  }

  _damage(t, dmg, from, weapon, head, part, dx, dy, dz) {
    if (!t.alive || (this.phase !== 'live' && weapon !== 'fall') || t.protect > 0) return;
    if (from !== t && from.team === t.team) return;
    // One against a crowd: in waves people are tougher than the bots, a little less so with every wave.
    if (this.mode === 'waves' && t.human && from !== t) dmg *= (this.crew > 1 ? 0.38 : 0.22) + 0.34 * clamp01((this.wave - 1) / Math.max(1, this.target - 1));
    const real = Math.min(t.hp, dmg);
    t.hp -= dmg;
    if (from !== t) from.stats.dmg += real;
    if (t.brain && t.brain.damaged) t.brain.damaged(from);
    const msg = { t: 'dmg', v: t.id, f: from.id, hp: Math.max(0, Math.round(t.hp)), a: Math.round(dmg), p: part, d: [dx, dy, dz] };
    this.net.broadcast(msg);
    this._applyDamage(msg);
    if (t.hp <= 0) {
      t.stats.deaths++;
      if (from !== t) from.stats.kills++; else if (!this.rules.rounds) t.stats.kills = Math.max(0, t.stats.kills - 1);
      const k = { t: 'kill', v: t.id, f: from.id, w: weapon, h: head ? 1 : 0, p: part, d: [dx, dy, dz], a: Math.round(dmg), sk: from.stats.kills, vd: t.stats.deaths, vk: t.stats.kills };
      this.net.broadcast(k);
      this._applyKill(k);
      if (!this.rules.rounds) {
        t.respawnT = this.rules.respawn;
        this.scores.set(from.team, from.stats.kills);
        if (from.stats.kills >= this.target) this._endMatch(from.team);
        else if (this.overtime) { const w = this._leader(); if (w >= 0) this._endMatch(w); }
      } else this.judge = true;
    }
  }

  _applyDamage(m) {
    const t = this.byId.get(m.v), from = this.byId.get(m.f);
    if (!t) return;
    t.hp = m.hp; t.sinceHurt = 0; t.lastHurtBy = from;
    const [dx, dy, dz] = m.d;
    if (t !== this.local) { t.sm.hit(dx, dy, dz, m.p, clamp(m.a / 30, 0.3, 2.5)); return; }
    this.hurtFx = Math.min(1, this.hurtFx + 0.25 + m.a / 90);
    this.player.onHurt(dx, dz, m.a);
    const y = this.player.camYaw();
    this.viewmodel.hurt(Math.cos(y) * dx - Math.sin(y) * dz, Math.sin(y) * dx + Math.cos(y) * dz, clamp(m.a / 40, 0.2, 1.5));
    this.audio.bodyHit(t.body.x, t.body.y + 1.2, t.body.z, m.p === 'head');
    if (from && from !== t) this.ui.damageFrom(wrapAngle(Math.atan2(t.body.x - from.body.x, t.body.z - from.body.z) - y));
  }

  _applyKill(m) {
    const t = this.byId.get(m.v), from = this.byId.get(m.f);
    if (!t || !from) return;
    t.hp = 0; t.alive = false; t.sprint = 0;
    if (!this.auth) { from.stats.kills = m.sk; t.stats.deaths = m.vd; t.stats.kills = t === from ? m.vk : t.stats.kills; if (!this.rules.rounds) this.scores.set(from.team, from.stats.kills); }
    const [dx, dy, dz] = m.d, force = clamp(m.a / 28, 1, 5);
    t.sm.state.visible = true;
    t.sm.die(dx, dy, dz, force, m.p);
    this.audio.bodyFall(t.body.x, t.body.y, t.body.z);
    if (this.attract) return;
    const me = this.local;
    const weapon = m.w === 'fall' ? 'Upadek' : m.w, self = from === t;
    this.ui.kill({ killer: { name: from.name, color: from.color }, victim: { name: t.name, color: t.color }, weapon, head: !!m.h, me: t === me ? 'victim' : from === me ? 'killer' : false });
    if (me && from === me && t !== me) { this.ui.hitmark(true, !!m.h); this.audio.hitmark(true); }
    if (t === me) {
      this.player.onDeath(dx, dz); this.specT = 2.6; this.specId = -1; this.input.release();
      this.audio.heartbeat(0); this.audio.breathing(0);
      this.ui.death({
        killer: self ? null : { name: from.name, color: from.color }, weapon, head: !!m.h,
        dist: self ? 0 : Math.hypot(from.body.x - t.body.x, from.body.y - t.body.y, from.body.z - t.body.z),
        next: this.rules.respawn ? `Wracasz za ${this.rules.respawn} s` : this.mode === 'waves' ? 'Wracasz, gdy reszta odeprze falę' : 'Wracasz w następnej rundzie',
      });
      // The first thing to watch afterwards is whoever did it.
      if (!self && from.alive && this.mode !== 'teams' && this.mode !== 'waves') this.specId = from.id;
    }
  }

  _detonate(type, x, y, z, owner, send) {
    if (send) this.net.broadcast({ t: 'det', k: type, p: [x, y, z], i: owner });
    const def = THROWABLES[type];
    if (type === 'smoke') { this.fx.smokeCloud(x, y, z, def.radius, def.life); this.audio.smoke(x, y, z); return; }
    if (type === 'flash') this.audio.flashbang(x, y, z); else { this.fx.explosion(x, y, z); this.audio.explosion(x, y, z); }
    if (type === 'flash') this.fx.flashbang(x, y, z);
    if (this.auth) this._noise(x, y, z, 50, this.byId.get(owner) || this.actors[0]);
    const from = this.byId.get(owner);
    for (const t of this.actors) {
      if (!t.alive) continue;
      t.eye(eye);
      const dx = eye.x - x, dy = eye.y - y, dz = eye.z - z, dist = Math.hypot(dx, dy, dz);
      if (dist > def.radius) continue;
      const seesHead = this.world.losClear(x, y + 0.15, z, eye.x, eye.y, eye.z);
      const sees = seesHead || this.world.losClear(x, y + 0.15, z, t.body.x, t.body.y + 0.4, t.body.z);
      if (type === 'flash') {
        if (!seesHead) continue;
        dirFromAngles(t.yaw, t.pitch, _d);
        const face = -(_d.x * dx + _d.y * dy + _d.z * dz) / Math.max(dist, 0.1);
        const k = clamp01(1.15 - dist / def.radius) * (0.3 + 0.7 * clamp01(face * 0.8 + 0.45));
        t.blind = Math.max(t.blind, 3.6 * k); t.stun = Math.max(t.stun, 1.2 * k);
        if (t === this.local) { this.flash = Math.max(this.flash, Math.min(1, k * 1.5)); this.audio.ring(k); this.player.addTrauma(0.4 * k); }
      } else {
        if (t === this.local) { this.audio.ring(clamp01(1 - dist / def.radius) * 0.7); }
        if (!this.auth || !sees || !from) continue;
        const f = 1 - Math.pow(dist / def.radius, 1.4);
        this._damage(t, def.dmg * f * (seesHead ? 1 : 0.6), from, type, false, 'torso', dx / Math.max(dist, 0.2), 0.5, dz / Math.max(dist, 0.2));
      }
    }
  }
  _shakeFrom(x, y, z, power = 1) {
    const o = this.player.out, d = Math.hypot(o.x - x, o.y - y, o.z - z), k = clamp01(power * (1.1 - d / 16));
    if (k > 0) this.player.onBlast(x, z, k);
  }
  _noise(x, y, z, loud, source) {
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (a.brain && a.alive && a !== source && a.team !== source.team) a.brain.hear(x, y, z, loud, source);
    }
  }

  // ------------------------------------------------------------------ camera, senses, HUD data
  _spectateInput() {
    if (this.specT > 0) return;
    if (this.input.codePressed('Mouse0')) this._cycleSpec(1);
    if (this.input.codePressed('Mouse2')) this._cycleSpec(-1);
    this.specYaw -= this.input.dx * 0.002;
  }
  _cycleSpec(dir) {
    const n = this.actors.length;
    let i = this.actors.findIndex((a) => a.id === this.specId);
    const mates = this.mode === 'teams' && this.local && this.actors.some((a) => a.alive && a.team === this.local.team);
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n;
      const a = this.actors[i];
      if (a.alive && a !== this.local && (!mates || a.team === this.local.team)) { this.specId = a.id; this.specYaw = 0; return; }
    }
    this.specId = -1;
  }

  _camera(dt) {
    const cam = this.renderer.camera, me = this.local;
    if (me && (me.alive || this.specT > 0 || !this.actors.some((a) => a.alive))) {
      if (!me.alive) this.specT -= dt;
      this.player.update(dt);
      this.player.applyCamera(cam);
      return;
    }
    this.viewmodel.visible = false; this.player.scope = 0;
    if (this.attract) { this._attractCamera(dt, cam); return; }
    let t = this.byId.get(this.specId);
    if (!t || !t.alive) { this._cycleSpec(1); t = this.byId.get(this.specId); }
    if (!t) return;
    // Over-the-shoulder follow camera that never enters walls.
    const yaw = t.yaw + this.specYaw, y = t.eyeY() + 0.25;
    const bx = Math.sin(yaw), bz = Math.cos(yaw), rx = Math.cos(yaw) * 0.35, rz = -Math.sin(yaw) * 0.35;
    const k = 1 - Math.exp(-14 * dt), a = this._specRoom(t, y, bx * 2.3 + rx, bz * 2.3 + rz);
    // Cramped on the right: look over the left shoulder instead, but do not flip back and forth.
    const left = a < (this.specLeft ? 1.5 : 0.9) && this._specRoom(t, y, bx * 2.3 - rx, bz * 2.3 - rz) > a;
    this.specLeft = left;
    const s = left ? -1 : 1, ox = bx * 2.3 + rx * s, oz = bz * 2.3 + rz * s, l = Math.hypot(ox, 0.12, oz);
    const dist = Math.max(0.3, left ? this._specRoom(t, y, ox, oz) : a);
    _v.set(t.body.x + ox / l * dist, y + 0.12 / l * dist, t.body.z + oz / l * dist);
    if (cam.position.distanceToSquared(_v) > 9) cam.position.copy(_v); else cam.position.lerp(_v, k);
    this.specCamYaw = this.specCamYaw === undefined ? yaw : this.specCamYaw + wrapAngle(yaw - this.specCamYaw) * k;
    cam.rotation.set(clamp(t.pitch * 0.6 - 0.06, -1, 0.8), this.specCamYaw, 0, 'YXZ');
    this._plainFov(cam);
  }
  /** Free distance from a watched player towards a camera offset, through neither walls nor hanging cloth. */
  _specRoom(t, y, ox, oz) {
    const l = Math.hypot(ox, 0.12, oz);
    let d = l;
    if (this.world.raycast(t.body.x, y, t.body.z, ox / l, 0.12 / l, oz / l, l + 0.2, hitW, 'walk')) d = Math.min(d, hitW.t - 0.2);
    if (this.world.raycast(t.body.x, y, t.body.z, ox / l, 0.12 / l, oz / l, l + 0.2, hitW, 'sight')) d = Math.min(d, hitW.t - 0.2);
    return d;
  }
  _plainFov(cam) {
    const f = 62;
    if (Math.abs(cam.fov - f) > 0.01) { cam.fov = f; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }
  /** Slow establishing shots of a bot match behind the menu. */
  _attractCamera(dt, cam) {
    this.shotT = (this.shotT || 0) - dt;
    if (this.shotT <= 0 || !this.shotAt) {
      this.shotT = 9; this.shotAt = rng.pick(this.map.pois.length ? this.map.pois : this.map.spawns.ffa); this.shotYaw = rng.range(0, TAU);
      let best = 0;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        const free = this.world.raycast(this.shotAt.x, this.shotAt.y + 1.7, this.shotAt.z, -Math.sin(a), 0, -Math.cos(a), 30, hitW, 'sight') ? hitW.t : 30;
        if (free > best) { best = free; this.shotYaw = a; }
      }
    }
    const s = this.shotAt, drift = (this.shotT - 4.5) * 0.02;
    cam.position.set(s.x + Math.cos(this.shotYaw) * drift * 2, s.y + 1.75, s.z - Math.sin(this.shotYaw) * drift * 2);
    cam.rotation.set(-0.04, this.shotYaw + drift, 0, 'YXZ');
    this._plainFov(cam);
  }

  _inside(x, y, z) {
    const vols = this.map.indoor;
    for (let i = 0; i < vols.length; i++) {
      const v = vols[i];
      if (x > v.min[0] && x < v.max[0] && y > v.min[1] && y < v.max[1] && z > v.min[2] && z < v.max[2]) return 1;
    }
    return 0;
  }

  _senses(dt) {
    const cam = this.renderer.camera, p = cam.position;
    _d.set(0, 0, -1).transformDirection(cam.matrixWorld);
    this.audio.setListener(p.x, p.y, p.z, _d.x, _d.y, _d.z);
    this.probeT -= dt;
    if (this.probeT <= 0) {
      this.probeT = 0.1;
      this.here = this._inside(p.x, p.y, p.z);
      let far = 24;
      if (this.world.raycast(p.x, p.y, p.z, _d.x, _d.y, _d.z, 24, hitW, 'sight')) far = Math.max(0, hitW.t - 0.1);
      this.lookIndoor = this._inside(p.x + _d.x * far, p.y + _d.y * far, p.z + _d.z * far);
      this.audio.setIndoor(this.here);
    }
    this.indoor = damp(this.indoor, this.here || 0, 4, dt);
    // The sensor meters what it looks at: slow to open up in the dark, quick to stop down in the light.
    const want = 0.92 + 0.24 * (0.65 * this.lookIndoor + 0.35 * (this.here || 0));
    this.exposure = damp(this.exposure, want, want > this.exposure ? 1.1 : 2.8, dt);
    this.flash = Math.max(0, this.flash - dt * (this.flash > 0.75 ? 0.22 : 0.42));
    this.suppress = Math.max(0, this.suppress - dt * 0.55);
    const me = this.local;
    const low = me && me.alive ? clamp01((45 - me.hp) / 45) : 0;
    this.hurtFx = Math.max(low * 0.45, this.hurtFx - dt * 0.7);
    if (me && me.alive) {
      this.audio.heartbeat(low); this.audio.breathing(clamp01((0.75 - me.stamina) * 1.4));
    }
    this.ammoShow = Math.max(0, this.ammoShow - dt);
  }

  fillFx(fx) {
    const p = this.player, me = this.local;
    fx.time = this.time; fx.exposure = this.exposure; fx.flash = this.flash; fx.hurt = this.hurtFx;
    fx.dead = damp(fx.dead || 0, me && !me.alive && this.specT > 0 ? 1 : 0, 3, this.frameDt);
    fx.suppress = this.suppress; fx.aim = me && me.alive ? me.ads : 0; fx.scope = p.scope;
    fx.camYawVel = p.camYawVel; fx.camPitchVel = p.camPitchVel;
    const inBody = me && (me.alive || this.specT > 0);
    fx.lens = (inBody ? 1 : 0.35) * this.settings.lens * (1 - 0.6 * fx.aim); fx.grain = this.settings.grain; fx.indoor = this.indoor;
    return fx;
  }

  fillHud(h) {
    const me = this.local;
    if (!me) return null;
    const w = me.weapon;
    h.hp = Math.max(0, Math.ceil(me.hp)); h.ammo = w.ammo; h.mag = w.def.mag; h.reserve = w.reserve; h.mode = w.mode; h.weapon = w.id;
    h.showAmmo = this.settings.ammoHud ? clamp01(this.ammoShow * 2.5) : 0;
    h.throwable = me.throwable.type; h.throwCount = me.throwable.count;
    h.timer = this.phase === 'countdown' ? Math.ceil(this.phaseT) : this.timer > 0 ? Math.ceil(this.timer) : -1;
    h.round = this.mode === 'ffa' ? '' : this.mode === 'waves' ? (this.waveText === this.wave ? this.waveLabel : (this.waveText = this.wave, this.waveLabel = 'Fala ' + this.wave)) : this.round;
    const waves = this.mode === 'waves';
    let up = 0, foes = 0;
    for (let i = 0; i < this.actors.length; i++) if (this.actors[i].alive) { up++; if (this.actors[i].team !== me.team) foes++; }
    h.alive = this.actors.length > 2 && !waves ? up : 0;
    h.scores = this._hudScores();
    h.spectating = !me.alive && this.specT <= 0 && this.specId >= 0 ? this.byId.get(this.specId)?.name || '' : '';
    h.respawn = me.respawnT > 0 ? Math.ceil(me.respawnT) : 0;
    h.yaw = this.player.camYaw(); h.phase = this.phase;
    h.stamina = me.stamina; h.rec = true; h.reloading = w.state === 'reload'; h.ping = me.stats.ping; h.flashAlpha = this.flash;
    if (waves && foes !== this.foesShown) { this.foesShown = foes; this.foesText = foes ? 'Zostało wrogów: ' + foes : ''; }
    h.objective = waves ? this.foesText : this.overtime ? 'Dogrywka' : '';
    return h;
  }
  /** Rebuilt only when something in it changed. */
  _hudScores() {
    let key = this.actors.length * 7919;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      key = (key * 31 + (a.alive ? 1 : 0) + (a.gone ? 2 : 0) + a.stats.kills * 4 + (this.scores.get(a.team) || 0) * 4096) | 0;
    }
    if (key === this.scoreKey && this.scoreList) return this.scoreList;
    this.scoreKey = key;
    this.scoreList = this._teamRows();
    return this.scoreList;
  }
  scoreboardRows() { return this._scoreRows(); }

  // ------------------------------------------------------------------ networking
  _event(msg) {
    if (this.net.role === 'host') this.net.broadcast(msg); else if (this.net.role === 'client' && msg.i === this.local?.id) this.net.send(0, msg);
  }

  _replicate(dt) {
    if (this.net.role === 'off' || this.attract) return;
    this.sendT -= dt;
    if (this.sendT > 0) return;
    this.sendT = Math.max(this.sendT + 1 / 30, 0);
    const pk = this.packer;
    pk.begin(performance.now());
    if (this.auth) { for (const a of this.actors) if (!a.gone) pk.add(a, WEAPON_IDS); } else if (this.local) pk.add(this.local, WEAPON_IDS); else return;
    this.net.sendState(pk.bytes());
  }

  onState(link, buffer) {
    if (!this.running) return;
    const now = performance.now();
    unpack(buffer, (r, time) => {
      const a = this.byId.get(r.id);
      if (!a || a.kind !== 'remote' || a.gone) return;
      if (this.auth && a.link !== link) return;                 // a client may only move itself
      if (r.epoch !== a.epoch || !Number.isFinite(r.x)) return; // from before the last spawn
      a.track.push(r, time, now); a.lastSeen = now;
    });
  }

  /** Match messages. Returns true when handled. */
  onMessage(link, m) {
    if (!this.running) return false;
    if (this.auth) {
      const a = this.actors.find((x) => x.link === link && !x.gone);
      if (!a) return false;
      const vec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
      if (m.t === 'fire') {
        if (!a.alive || !WEAPONS[m.w] || !vec(m.o) || !vec(m.d) || !Number.isFinite(m.s)) return true;
        if (Math.hypot(m.o[0] - a.body.x, m.o[2] - a.body.z) > 4 || a.shotBudget < 1) return true;
        a.shotBudget -= 1; a.claimW = m.w; a.claims = WEAPONS[m.w].pellets > 1 ? 4 : 3; a.protect = 0;
        m.i = a.id;
        this.net.broadcast(m, link);
        this._remoteFire(a, m);
      } else if (m.t === 'hit') {
        const t = this.byId.get(m.v), def = WEAPONS[m.w];
        if (!t || !a.alive || !vec(m.d) || !Number.isFinite(m.a) || !PART.includes(m.p)) return true;
        const melee = m.w === MELEE.id;
        const dist = Math.hypot(t.body.x - a.body.x, t.body.z - a.body.z);
        if (melee) {
          if (dist > 3 || this.time - a.meleeAt < MELEE.time * 0.7) return true;
          a.meleeAt = this.time;
        } else if (!def || a.claimW !== m.w || !(a.claims-- > 0)) return true;
        const cap = melee ? MELEE.dmg * MELEE.backMul : def.dmg * def.pellets * def.headMul;
        this._damage(t, clamp(m.a, 0, cap), a, m.w, !!m.h, m.p, m.d[0], m.d[1], m.d[2]);
      } else if (m.t === 'throw') {
        if (!a.alive || !THROWABLES[m.k] || !vec(m.o) || !vec(m.v) || a.throwable.count <= 0) return true;
        if (Math.hypot(...m.v) > 24 || Math.hypot(m.o[0] - a.body.x, m.o[2] - a.body.z) > 4) return true;
        a.throwable.count--; a.protect = 0; m.i = a.id;
        this.net.broadcast(m, link);
        this._remoteThrow(m);
      } else return false;
      return true;
    }
    switch (m.t) {
      case 'round': this._applyRound(m); break;
      case 'spawn': this._spawnActor(m.s, m.e); break;
      case 'rend': this._applyRoundEnd(m); break;
      case 'over': this._applyOvertime(); break;
      case 'mend': this._applyMatchEnd(m); break;
      case 'fire': { const a = this.byId.get(m.i); if (a && a !== this.local && WEAPONS[m.w]) this._remoteFire(a, m); break; }
      case 'throw': if (m.i !== this.local?.id) this._remoteThrow(m); break;
      case 'det': this._detonate(m.k, m.p[0], m.p[1], m.p[2], m.i, false); break;
      case 'dmg': this._applyDamage(m); break;
      case 'kill': this._applyKill(m); if (!this.rules.rounds && m.v === this.local?.id) this.local.respawnT = this.rules.respawn; break;
      case 'left': this.removePlayer(m.id); break;
      default: return false;
    }
    return true;
  }
  _remoteFire(a, m) {
    _o.set(m.o[0], m.o[1], m.o[2]); _d.set(m.d[0], m.d[1], m.d[2]);
    if (_d.lengthSq() < 0.5) return;
    _d.normalize();
    this._shoot(a, m.w, !!m.q, _o, _d, clamp(m.s, 0, 0.2), m.r >>> 0, false);
  }
  _remoteThrow(m) {
    _o.set(m.o[0], m.o[1], m.o[2]); _v.set(m.v[0], m.v[1], m.v[2]);
    this.projectiles.throwItem(m.k, _o, _v, m.i, THROWABLES[m.k].fuse);
    this.audio.foley('throw', 0.8, _o);
  }
}

function botLoadout(primary, secondary) {
  const mods = {};
  for (const id of [primary, secondary]) {
    const c = modChoices(id), some = (list, p) => (list.length > 1 && rng.next() < p ? rng.pick(list.slice(1)) : list[0]);
    mods[id] = { sight: rng.pick(c.sight.filter((s) => s !== 'scope')), muzzle: some(c.muzzle, 0.4), grip: some(c.grip, 0.45), mag: some(c.mag, 0.3), laser: c.laser && rng.next() < 0.25, light: true };
  }
  return { primary, secondary, mods, throwable: rng.pick(['frag', 'flash', 'smoke']) };
}

/** Fills empty seats with bots and hands out colours and teams. */
export function makePlayers(mode, humans, botCount, skill, baseLoadout) {
  const out = [];
  humans.forEach((h, i) => out.push({ id: i, name: cleanName(h.name), kind: 'human', link: h.link ?? -1, loadout: cleanLoadout(h.loadout, baseLoadout) }));
  const prim = WEAPON_IDS.filter((w) => WEAPONS[w].slot === 1 && WEAPONS[w].cls !== 'sniper'), sec = WEAPON_IDS.filter((w) => WEAPONS[w].slot === 2);
  const names = shuffle(BOT_NAMES.slice());
  for (let i = 0; i < botCount; i++) {
    const primary = rng.pick(prim);
    out.push({
      id: out.length, name: names[i % names.length], kind: 'bot', skill: clamp01(skill + rng.range(-0.1, 0.1)),
      loadout: botLoadout(primary, rng.pick(sec)),
    });
  }
  let r = 0;
  for (const p of out) {
    if (mode === 'teams') { p.team = r++ % 2; p.color = p.team === 0 ? COLORS[0] : COLORS[1]; }
    else if (mode === 'waves') { p.team = p.kind === 'bot' ? 1 : 0; p.color = p.kind === 'bot' ? '#3a3a3a' : COLORS[p.id % COLORS.length]; }
    else { p.team = p.id; p.color = COLORS[p.id % COLORS.length]; }
  }
  return out;
}
export { MAPS };
