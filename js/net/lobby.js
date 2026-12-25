// Room before and between matches. The host owns the player list and the match settings.
//
// Course of a match: `load` (everybody prepares the map and answers `loaded`) -> `start` -> match events -> `back`.
// Whoever joins in between waits in the room. Whoever loses the connection has a moment to come back to the same seat.
import { MAX_PLAYERS, single } from './net.js';
import { COLORS, MODES, MAPS, cleanLoadout, cleanName, makePlayers } from '../game/game.js';
import { WEAPONS, MELEE, THROWABLES } from '../weapons/defs.js';

const VERSION = 5;
const GRACE = 12;            // seconds a lost player's seat is kept during a match
const LOAD_LIMIT = 20;       // seconds the host waits for slow computers
const HELLO_LIMIT = 8;       // seconds a connection may stay anonymous
const PARTS = ['head', 'torso', 'arm', 'leg'];

const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const num = (v, a, b) => (Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : a);
const isVec = (v, max) => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && Math.abs(x) <= max);

export const defaultRoom = () => ({ mode: 'duel', map: MAPS[0].id, players: 2, bots: 0, skill: 0.55, rounds: MODES.duel.target, fill: true });

/** Keeps whatever arrives from the UI or the network inside sensible limits. */
export function cleanRoom(c) {
  const o = defaultRoom();
  if (!c || typeof c !== 'object') return o;
  if (own(MODES, c.mode)) o.mode = c.mode;
  if (MAPS.some((m) => m.id === c.map)) o.map = c.map;
  const int = (v, a, b, d) => (Number.isFinite(+v) ? Math.max(a, Math.min(b, Math.round(+v))) : d);
  o.players = o.mode === 'duel' ? int(c.players, 2, 4, 2) : int(c.players, 1, 10, 6);
  o.bots = int(c.bots, 0, 10, 4);          // in waves: size of the first one
  o.skill = Number.isFinite(+c.skill) ? Math.max(0, Math.min(1, +c.skill)) : 0.55;
  o.rounds = int(c.rounds || MODES[o.mode].target, 1, 50, MODES[o.mode].target);
  o.fill = c.fill !== false;
  return o;
}

/** How many bots join, given the mode and the number of people. */
export function botCount(cfg, humans) {
  if (cfg.mode === 'waves') return Math.min(9, 10 - humans);
  return cfg.fill ? Math.max(0, cfg.players - humans) : 0;
}
/** Seats for people; waves are open to the whole room. */
export const seats = (cfg) => (cfg.mode === 'waves' ? MAX_PLAYERS : Math.min(MAX_PLAYERS, cfg.players));

function tidyLoadout(l, base) {
  const o = cleanLoadout(l, base);
  if (!own(THROWABLES, o.throwable)) o.throwable = 'frag';
  return o;
}

/** Rebuilds a match message from a client field by field. null = refuse it. */
export function cleanEvent(m, actor) {
  const mine = (id) => own(WEAPONS, id) && (actor.slots.some((s) => s && s.id === id) || id === actor.loadout.primary || id === actor.loadout.secondary);
  switch (m.t) {
    case 'fire':
      if (!mine(m.w) || !isVec(m.o, 1000) || !isVec(m.d, 1.5)) return null;
      return { t: 'fire', i: actor.id, w: m.w, q: m.q ? 1 : 0, o: m.o, d: m.d, s: num(m.s, 0, 0.2), r: num(m.r, 0, 4294967295) >>> 0 };
    case 'hit':
      if (!(m.w === MELEE.id || mine(m.w)) || !Number.isInteger(m.v) || m.v === actor.id || !isVec(m.d, 1.5) || !Number.isFinite(m.a) || !PARTS.includes(m.p)) return null;
      return { t: 'hit', v: m.v, a: num(m.a, 0, 2000), w: m.w, h: m.h ? 1 : 0, p: m.p, d: m.d };
    case 'throw':
      if (!own(THROWABLES, m.k) || !isVec(m.o, 1000) || !isVec(m.v, 40)) return null;
      return { t: 'throw', i: actor.id, k: m.k, o: m.o, v: m.v };
    case 'use':
      if (!Number.isInteger(m.i) || m.i < 0 || m.i > 999) return null;
      return { t: 'use', i: m.i, q: m.q ? 1 : 0 };
    default: return null;
  }
}

const inMatch = (game) => game.running && !game.attract;

/** Everything a returning player needs to catch up with a match his own page is still showing. */
export function snapshot(game) {
  return {
    n: game.round, w: game.wave || 0, e: game.epoch, tm: Math.max(0, game.timer || 0), ph: game.phase, pt: Number.isFinite(game.phaseT) ? game.phaseT : 0, ov: !!game.overtime, sc: [...game.scores], d: game.doors ? game.doors.states() : [],
    a: game.actors.map((a) => {
      const b = a.body, r = (v) => Math.round(v * 1000) / 1000;
      return [a.id, a.gone ? 2 : a.alive ? 1 : 0, a.epoch, r(b.x), r(b.y), r(b.z), r(a.yaw), Math.round(a.hp), a.stats.kills, a.stats.deaths, Math.round(a.stats.dmg)];
    }),
  };
}
export function applySnapshot(game, m) {
  if (!inMatch(game) || !m || !Array.isArray(m.a) || !Array.isArray(m.sc)) return;
  const old = game.round !== m.n || game.phase !== m.ph;
  game.round = m.n; game.wave = m.w; game.epoch = m.e; game.timer = m.tm; game.scores = new Map(m.sc); game.overtime = !!m.ov;
  if (game.doors && Array.isArray(m.d)) game.doors.apply(m.d);
  if (m.ph !== 'matchEnd') { game.phase = m.ph; game.phaseT = m.pt; }
  if (old && (m.ph === 'live' || m.ph === 'countdown')) game.ui.roundEnd(null);
  for (const r of m.a) {
    const a = game.byId.get(r[0]);
    if (!a) continue;
    a.stats.kills = r[8]; a.stats.deaths = r[9]; a.stats.dmg = r[10];
    if (r[1] !== 1) {
      if (r[1] === 2) a.gone = true;
      if (a.alive) { a.alive = false; a.hp = 0; a.sm.state.visible = false; if (a === game.local) game.specT = 0; }
      continue;
    }
    if (!a.alive || a.epoch !== r[2]) game._spawnActor([r[0], r[3], r[4], r[5], r[6]], r[2]);
    a.hp = r[7]; a.frozen = m.ph !== 'live';
  }
}

export class Lobby {
  /**
   * onLoad(mapId) -> Promise<boolean>   prepares the map; false when something else took over
   * onStart(cfg, opts, started)         starts the match and calls started() once messages may be applied
   * onClosed('back' | 'lost', note)     back to the room | the room is gone
   */
  constructor({ net, ui, settings, game, onLoad, onStart, onClosed }) {
    this.net = net; this.ui = ui; this.settings = settings; this.game = game;
    this.onLoad = onLoad; this.onStart = onStart; this.onClosed = onClosed;
    this.members = []; this.cfg = defaultRoom(); this.active = false; this.hosting = false; this.code = '';
    this.key = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');   // random; proves that a returning player is the same one
    this.pingT = 0; this.pushT = 0; this.dirty = false; this.last = null;
    this.loading = null;         // host: { left } while the others prepare the map
    this.playing = false;        // this machine takes part in the current match
    this.queue = null;           // client: match events that came before the match was ready
    this.retry = 0;              // client: > 0 while trying to come back
    this.serial = 0; this.anon = new Map();
    net.onOpen = (link) => this.anon.set(link, HELLO_LIMIT);
    net.onMessage = (link, m) => (this.isHost() ? this._fromClient(link, m) : this._fromHost(m));
    net.onState = (link, buf) => this._state(link, buf);
    net.onLeave = (link) => this._lost(link);
    net.onBroadcast = (m) => { if (m.t === 'mend') this.ending = m; else if (m.t === 'round') this.ending = null; };
  }
  me() { return { name: cleanName(this.settings.name), loadout: this.settings.loadout }; }
  isHost() { return this.net.role === 'host'; }
  /** Would the others notice if this tab closed now? */
  get busy() { return this.active && (this.playing || this.members.length > 1); }

  // ------------------------------------------------------------------ entering and leaving
  async host(cfg) {
    this._reset();
    const n = ++this.serial;
    const code = await this.net.host();
    if (n !== this.serial) return;
    this.cfg = cleanRoom(cfg); this.code = code; this.active = true; this.hosting = true;
    this.members = [{ link: -1, key: this.key, ...this.me(), ready: true, ping: 0, host: true, play: false, loaded: false, lost: 0 }];
    this.push(true);
  }
  async join(code) {
    this._reset();
    const n = ++this.serial;
    const got = await this.net.join(code);
    if (n !== this.serial) return;
    this.code = got; this.active = true;
    this._hello();
  }
  _hello() { this.net.send(0, { t: 'hello', ver: VERSION, key: this.key, ...this.me() }); }
  _reset() {
    this.active = false; this.hosting = false; this.members = []; this.loading = null; this.playing = false; this.queue = null; this.retry = 0;
    this.last = null; this.dirty = false; this.ending = null; this.code = ''; this.waited = false; this.anon.clear();
  }
  /** Leaves on purpose: the others are told at once instead of finding out. */
  leave() {
    const said = !this.active ? undefined : this.hosting ? { t: 'bye', why: 'Gospodarz zamknął pokój.' } : { t: 'quit' };
    this.serial++;
    this._reset();
    this.net.close(said);
  }

  setCfg(cfg) { if (this.isHost() && !this.loading) { this.cfg = cleanRoom({ ...this.cfg, ...cfg }); this.push(true); } }
  setReady(on) { if (this.active && !this.hosting) this.net.send(0, { t: 'ready', on: !!on }); }
  setMe() {
    if (!this.active) return;
    if (this.isHost()) { Object.assign(this.members[0], this.me()); this.push(); } else this.net.send(0, { t: 'me', ...this.me() });
  }

  // ------------------------------------------------------------------ room state
  /** Tells everybody about the room; small changes are gathered for a moment. */
  push(now = false) {
    if (!this.isHost()) return;
    if (!now) { this.dirty = true; return; }
    this.dirty = false; this.pushT = 0.12;
    const names = this._names(), on = inMatch(this.game) || !!this.loading;
    const list = this.members.map((m, i) => ({ id: i, name: names[i], ready: !!m.ready, ping: m.ping, host: !!m.host, color: COLORS[i % COLORS.length] }));
    for (let i = 0; i < this.members.length; i++) {
      const m = this.members[i], msg = { t: 'lobby', cfg: this.cfg, list, you: i, in: m.play, on, go: !!this.loading };
      if (m.link === -1) this._show(msg); else if (m.link >= 0) this.net.send(m.link, msg);
    }
  }
  /** Two people called the same become "Ala" and "Ala 2". */
  _names() {
    const used = new Set();
    return this.members.map((m) => {
      let name = m.name;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = m.name.slice(0, 13).trimEnd() + ' ' + k;
      used.add(name.toLowerCase());
      return name;
    });
  }
  _show(m) {
    if (this.playing) return;                                 // a match is on: the room waits behind it
    this.ui.lobby({ code: this.code, isHost: this.hosting, meId: m.you, players: m.list, config: m.cfg, starting: !!m.go && m.in !== false, running: !!m.on && !m.in });
  }
  refresh() { if (this.isHost()) this.push(true); else if (this.last) this._show(this.last); }

  // ------------------------------------------------------------------ starting and ending a match (host)
  start() {
    if (!this.isHost() || this.loading || inMatch(this.game)) return false;
    const limit = seats(this.cfg), n = this.members.length;
    if (n > limit) { this.ui.toast(`W tym trybie mieści się ${limit} graczy.`); return false; }
    if (n < 2 && !this.cfg.fill && this.cfg.mode !== 'waves') { this.ui.toast('Czekamy, aż ktoś dołączy.'); return false; }
    if (this.members.some((m) => !m.host && !m.ready)) { this.ui.toast('Nie wszyscy są gotowi.'); return false; }
    this.loading = { left: LOAD_LIMIT }; this.playing = true;
    for (const m of this.members) {
      m.play = true; m.loaded = false; m.seat = -1; m.told = false;
      if (m.link < 0) continue;
      this.net.setPatience(m.link, 40);                      // compiling shaders can block a weak computer for a while
      this.net.send(m.link, { t: 'load', map: this.cfg.map });
    }
    this.push(true);
    const n0 = this.serial;
    this.onLoad(this.cfg.map).then((ok) => { if (ok && n0 === this.serial && this.members[0]) this.members[0].loaded = true; });
    return true;
  }
  _go() {
    this.loading = null;
    const names = this._names(), people = [];
    this.members.forEach((m, i) => { if (m.play) { m.seat = people.length; people.push({ ...m, name: names[i] }); } });
    const bots = botCount(this.cfg, people.length);
    if (people.length + bots < 2) { this.ui.toast('Nie ma już z kim grać.'); this.end(); return; }
    const players = makePlayers(this.cfg.mode, people, bots, this.cfg.skill, this.settings.loadout);
    const cfg = { mode: this.cfg.mode, map: this.cfg.map, target: this.cfg.rounds, wave: this.cfg.bots, players };
    this.open = { ...cfg, players: players.map((p) => ({ id: p.id, name: p.name, color: p.color, team: p.team, kind: p.kind, loadout: p.loadout })) };
    for (const p of players) {
      if (p.kind !== 'human' || !(p.link >= 0)) continue;
      this._tell(this.members.find((m) => m.link === p.link));
    }
    for (const m of this.members) m.ready = !!m.host;
    this.onStart(cfg, { auth: true, localId: 0 }, () => {
      // Whoever came back or left in the very moment of starting.
      for (const p of players) {
        if (p.kind !== 'human' || p.id === 0) continue;
        const m = this.members.find((x) => x.play && x.seat === p.id), a = this.game.byId.get(p.id);
        if (!m) this.game.removePlayer(p.id); else if (a) a.link = m.link;
      }
    });
  }
  _tell(who) {
    who.told = true;
    this.net.setPatience(who.link); this.net.setPlay(who.link, true);
    this.net.send(who.link, { t: 'start', cfg: this.open, you: who.seat });
  }
  /** Brings everybody back to the room. */
  end() {
    if (!this.isHost()) return;
    this.loading = null; this.playing = false; this.ending = null;
    for (const m of this.members) {
      if (m.play && m.link >= 0) { this.net.setPatience(m.link); this.net.setPlay(m.link, false); this.net.send(m.link, { t: 'back' }); }
      m.play = false; m.ready = !!m.host;
    }
    this.members = this.members.filter((m) => m.host || m.link >= 0);
    this.onClosed('back');
    this.push(true);
  }
  kick(index) {
    const m = this.members[index];
    if (!this.isHost() || !m || m.host) return;
    m.quit = true;
    if (m.link >= 0) this.net.kick(m.link, { t: 'bye', why: 'Gospodarz usunął cię z pokoju.' }); else this._remove(m);
  }

  // ------------------------------------------------------------------ messages from players (host)
  _fromClient(link, m) {
    const who = this.members.find((x) => x.link === link);
    if (!who) { if (m.t === 'hello') this._welcome(link, m); return; }
    switch (m.t) {
      case 'hello': return;
      case 'quit': who.quit = true; this.net.kick(link); return;
      case 'ready': who.ready = !!m.on; this.push(); return;
      case 'loaded': who.loaded = true; return;
      case 'me': {
        who.name = cleanName(m.name); who.loadout = tidyLoadout(m.loadout, this.settings.loadout);
        const a = this._actor(who);
        if (a) a.loadout = who.loadout;                      // from the next spawn on, as on his own machine
        this.push(); return;
      }
      case 'pong':
        if (!Number.isFinite(m.c)) return;
        who.ping = Math.round(num(performance.now() - m.c, 1, 999));
        { const a = this._actor(who); if (a) a.stats.ping = who.ping; }
        return;
      default: {
        const a = this._actor(who);
        if (!a) return;
        const e = cleanEvent(m, a);
        if (e) this.game.onMessage(link, e);
      }
    }
  }
  _actor(m) { return m.play && m.link >= 0 && inMatch(this.game) ? this.game.actors.find((a) => a.link === m.link && !a.gone) : undefined; }

  _welcome(link, m) {
    if (m.ver !== VERSION) { this.net.kick(link, { t: 'bye', why: 'Gospodarz ma inną wersję gry. Odświeżcie stronę po obu stronach.' }); return; }
    if (typeof m.key !== 'string' || !/^[a-f0-9]{24}$/.test(m.key)) { this.net.kick(link); return; }
    this.anon.delete(link);
    const back = this.members.find((x) => !x.host && x.key === m.key);
    if (back) { this._return(back, link); return; }
    if (this.members.length >= MAX_PLAYERS) { this.net.kick(link, { t: 'full' }); return; }
    const who = { link, key: m.key, name: cleanName(m.name), loadout: tidyLoadout(m.loadout, this.settings.loadout), ready: false, ping: 0, host: false, play: false, loaded: false, lost: 0 };
    this.members.push(who);
    this.ui.toast(this.playing ? `${who.name} czeka w pokoju na następny mecz` : `${who.name} wchodzi do pokoju`);
    this.push(true);
  }
  /** The same player on a new connection. */
  _return(who, link) {
    const old = who.link, a = inMatch(this.game) && who.play ? this.game.byId.get(who.seat) : null;
    who.link = link; who.lost = 0;
    if (old >= 0) this.net.kick(old);                        // a half-dead link nobody noticed yet
    if (a && !a.gone) {
      a.link = link; a.track.clear();
      if (who.told) this.net.setPlay(link, true); else this._tell(who);
      this.net.send(link, { t: 'resync', s: snapshot(this.game) });
      if (this.ending && this.game.phase === 'matchEnd') this.net.send(link, this.ending);
      this.ui.toast(who.name + ' wraca do gry');
    } else if (this.playing && who.play && who.seat >= 0) this._tell(who);
    else if (this.loading && who.play) { this.net.setPatience(link, 40); this.net.send(link, { t: 'load', map: this.cfg.map }); } else who.play = false;
    this.push(true);
  }

  // ------------------------------------------------------------------ messages from the host (client)
  _fromHost(m) {
    switch (m.t) {
      case 'lobby': {
        if (!Array.isArray(m.list) || m.list.length > MAX_PLAYERS) return;
        m.cfg = cleanRoom(m.cfg);
        for (const p of m.list) { p.name = cleanName(p.name); if (!COLORS.includes(p.color)) p.color = COLORS[0]; }
        this.last = m; this.members = m.list;
        if (this.playing && !m.in) {                          // our seat was given up while we were away
          this._idle(); this.onClosed('back'); this.ui.toast('Mecz gra dalej bez ciebie. Wejdziesz do następnego.');
        } else if (m.on && !m.in && !this.waited) { this.waited = true; this.ui.toast('Mecz już trwa. Wejdziesz do następnego.'); }
        if (!m.on) this.waited = false;
        this._show(m); return;
      }
      case 'load':
        if (!MAPS.some((x) => x.id === m.map)) return;
        this.playing = true; this.queue = [];
        this.onLoad(m.map).then((ok) => { if (ok && this.playing) this.net.send(0, { t: 'loaded' }); });
        return;
      case 'start': {
        const c = this._cleanMatch(m.cfg, m.you);
        if (!c) return;
        this.playing = true;
        if (!this.queue) this.queue = [];
        this.onStart(c, { auth: false, localId: m.you }, () => this._drain());
        return;
      }
      case 'ping': this._ping(m); return;
      case 'back': if (this.playing) { this._idle(); this.onClosed('back'); } return;
      case 'full': this._drop('Ten pokój jest pełny.'); return;
      case 'bye': this._drop(typeof m.why === 'string' ? m.why.slice(0, 120) : 'Gospodarz zamknął pokój.'); return;
      default:
        if (!this.playing) return;
        if (this.queue) { if (this.queue.length < 4000) this.queue.push(m); } else this._play(m);
    }
  }
  _idle() { this.playing = false; this.queue = null; }
  _play(m) { if (m.t === 'resync') applySnapshot(this.game, m.s); else this.game.onMessage(0, m); }
  _drain() {
    const q = this.queue;
    this.queue = null;
    if (q) for (const m of q) { try { this._play(m); } catch (err) { console.warn('Pominięta wiadomość', m.t, err); } }
  }
  _cleanMatch(c, you) {
    if (!c || !own(MODES, c.mode) || !MAPS.some((x) => x.id === c.map) || !Array.isArray(c.players) || c.players.length > 16) return null;
    const ids = new Set();
    for (const p of c.players) {
      if (!p || !Number.isInteger(p.id) || p.id < 0 || p.id > 63 || ids.has(p.id) || !Number.isInteger(p.team)) return null;
      ids.add(p.id);
      p.name = cleanName(p.name); p.loadout = tidyLoadout(p.loadout, this.settings.loadout); p.kind = p.kind === 'bot' ? 'bot' : 'human';
      if (!COLORS.includes(p.color)) p.color = '#3a3a3a';
      delete p.link;
    }
    if (!ids.has(you)) return null;
    return { mode: c.mode, map: c.map, target: num(c.target, 1, 999), wave: num(c.wave, 0, 10), players: c.players };
  }
  _ping(m) {
    this.net.send(0, { t: 'pong', c: m.c });
    const g = this.game;
    if (!this.playing || this.queue || !inMatch(g) || g.auth) return;
    if (Array.isArray(m.pg)) for (const p of m.pg) { const a = Array.isArray(p) && g.byId.get(p[0]); if (a) a.stats.ping = num(p[1], 0, 999); }
    if (m.n !== g.round) return;
    // Clocks drift when a tab stutters: the host's one counts.
    if (m.ph === 'live' && g.phase === 'live' && Number.isFinite(m.tm) && Math.abs(m.tm - g.timer) > 0.35) g.timer = m.tm;
    else if (g.phase === 'countdown' && (m.ph === 'live' ? g.phaseT > 0.05 : m.ph === 'countdown' && Math.abs(m.pt - g.phaseT) > 0.25)) g.phaseT = m.ph === 'live' ? 0.001 : m.pt;
  }

  // ------------------------------------------------------------------ state packets
  _state(link, buf) {
    if (!this.isHost()) { if (this.playing && !this.queue) this.game.onState(0, buf); return; }
    // A player reports only himself. His packet goes on to the others as it is: no second delay, one clock per player.
    const one = single(buf);
    if (one < 0 || !inMatch(this.game)) return;
    const a = this.game.byId.get(one & 255);
    if (!a || a.link !== link || a.gone || !a.alive || (one >> 8) !== a.epoch) return;
    this.game.onState(link, buf);
    this.net.sendState(buf, link);
  }

  // ------------------------------------------------------------------ people disappearing
  _lost(link) {
    if (!this.active) return;
    if (!this.hosting) { this._comeBack(); return; }
    this.anon.delete(link);
    const who = this.members.find((x) => x.link === link);
    if (!who) return;
    const a = this._actor(who);
    who.link = -2;
    if (!who.quit && (this.loading || (a && this.game.phase !== 'matchEnd'))) {
      who.lost = GRACE;
      if (a) a.link = -2;
      this.ui.toast(who.name + ' traci połączenie, czekamy na powrót');
      this.push(true);
    } else this._remove(who);
  }
  _remove(who) {
    const i = this.members.indexOf(who);
    if (i < 0) return;
    this.members.splice(i, 1);
    if (who.play && who.seat >= 0 && inMatch(this.game)) this.game.removePlayer(who.seat);
    else this.ui.toast(who.name + ' wychodzi z pokoju');
    this.push(true);
  }

  /** The connection broke, not the player: dial the same room again, a few times, while the match stays on screen. */
  async _comeBack() {
    const code = this.code, n = ++this.serial;
    this.retry = 1;
    if (this.playing) this.ui.message('Zerwane połączenie', 'Łączymy ponownie…', 9000); else { this.ui.toast('Zerwane połączenie. Łączymy ponownie…'); this.ui.lobby({ connecting: 'Łączymy ponownie…' }); }
    let why = 'Połączenie z gospodarzem się urwało.';
    for (let k = 0; k < 4 && n === this.serial; k++) {
      try {
        await this.net.join(code);
        if (n !== this.serial) return;
        this.retry = 0;
        this._hello();
        if (this.playing) this.ui.message('Jesteś z powrotem', '', 1400);
        return;
      } catch (err) {
        if (n !== this.serial) return;
        if (err.code === 'not-found' && k > 0) { why = 'Gospodarz zniknął, więc pokój już nie istnieje.'; break; }
      }
      await new Promise((r) => setTimeout(r, 900 + k * 600));
    }
    if (n === this.serial) this._drop(why);
  }
  _drop(why) { this.serial++; this._reset(); this.net.close(); this.onClosed('lost', why); }

  // ------------------------------------------------------------------ clock
  update(dt) {
    if (!this.active) return;
    this.net.update(dt);
    if (!this.isHost()) return;
    for (const [link, left] of this.anon) { if (left <= dt) { this.anon.delete(link); this.net.kick(link); } else this.anon.set(link, left - dt); }
    for (let i = this.members.length - 1; i > 0; i--) {
      const m = this.members[i];
      if (m && m.lost > 0 && (m.lost -= dt) <= 0) this._remove(m);
    }
    if (this.loading) {
      this.loading.left -= dt;
      const me = this.members[0], all = this.members.every((m) => !m.play || m.loaded || m.lost > 0);
      if (me.loaded && (all || this.loading.left <= 0)) this._go();
    }
    this.pushT -= dt;
    if (this.dirty && this.pushT <= 0) this.push(true);
    this.pingT -= dt;
    if (this.pingT > 0) return;
    this.pingT = 1;
    const g = this.game, on = inMatch(g), now = performance.now();
    const beat = on ? { t: 'ping', c: now, n: g.round, ph: g.phase, pt: Number.isFinite(g.phaseT) ? g.phaseT : 0, tm: g.timer, pg: g.actors.filter((a) => a.human && !a.gone).map((a) => [a.id, a.stats.ping]) } : { t: 'ping', c: now };
    for (const m of this.members) if (m.link >= 0) this.net.send(m.link, beat);
    if (!this.playing) this.dirty = true;
  }
}
