// Room before and between matches. The host owns the player list and the match settings.
import { MAX_PLAYERS } from './net.js';
import { COLORS, MODES, MAPS, cleanLoadout, cleanName, makePlayers } from '../game/game.js';

const VERSION = 1;
export const defaultRoom = () => ({ mode: 'duel', map: MAPS[0].id, players: 2, bots: 0, skill: 0.55, rounds: MODES.duel.target, fill: true });

/** Keeps whatever arrives from the UI or the network inside sensible limits. */
export function cleanRoom(c) {
  const o = defaultRoom();
  if (!c || typeof c !== 'object') return o;
  if (MODES[c.mode]) o.mode = c.mode;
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

export class Lobby {
  constructor({ net, ui, settings, game, onStart, onClosed }) {
    this.net = net; this.ui = ui; this.settings = settings; this.game = game; this.onStart = onStart; this.onClosed = onClosed;
    this.members = []; this.cfg = defaultRoom(); this.active = false; this.pingT = 0;
    net.onOpen = () => {};
    net.onMessage = (link, m) => this._message(link, m);
    net.onState = (link, buf) => this.game.onState(link, buf);
    net.onLeave = (link) => this._leave(link);
  }
  me() { return { name: cleanName(this.settings.name), loadout: this.settings.loadout }; }
  isHost() { return this.net.role === 'host'; }

  async host(cfg) {
    this.cfg = cleanRoom(cfg);
    await this.net.host();
    this.active = true;
    this.members = [{ link: -1, ...this.me(), ready: true, ping: 0, host: true }];
    this.push();
  }
  async join(code) {
    await this.net.join(code);
    this.active = true; this.members = [];
    this.net.send(0, { t: 'hello', ver: VERSION, ...this.me() });
  }
  leave() { this.active = false; this.members = []; this.net.close(); }

  setCfg(cfg) { if (this.isHost()) { this.cfg = cleanRoom({ ...this.cfg, ...cfg }); this.push(); } }
  setReady(on) { if (!this.isHost()) this.net.send(0, { t: 'ready', on: !!on }); }
  setMe() {
    if (!this.active) return;
    if (this.isHost()) { Object.assign(this.members[0], this.me()); this.push(); } else this.net.send(0, { t: 'me', ...this.me() });
  }

  push() {
    if (!this.isHost()) return;
    const list = this.members.map((m, i) => ({ id: i, name: m.name, ready: m.ready, ping: m.ping, host: !!m.host, color: COLORS[i % COLORS.length] }));
    for (let i = 0; i < this.members.length; i++) {
      const m = this.members[i];
      const msg = { t: 'lobby', cfg: this.cfg, list, you: i, code: this.net.code };
      if (m.link < 0) this._show(msg); else this.net.send(m.link, msg);
    }
  }
  _show(m) {
    if (this.game.running && !this.game.attract) return;     // a match is on: the room waits behind it
    this.ui.lobby({ code: this.net.code, isHost: this.isHost(), meId: m.you, players: m.list, config: m.cfg });
  }

  start() {
    if (!this.isHost()) return null;
    const limit = seats(this.cfg);
    if (this.members.length > limit) { this.ui.toast(`W tym trybie mieści się ${limit} graczy.`); return null; }
    const players = makePlayers(this.cfg.mode, this.members, botCount(this.cfg, this.members.length), this.cfg.skill, this.settings.loadout);
    const cfg = { mode: this.cfg.mode, map: this.cfg.map, target: this.cfg.rounds, wave: this.cfg.bots, players };
    players.forEach((p) => { if (p.kind === 'human' && p.link >= 0) this.net.send(p.link, { t: 'start', cfg, you: p.id }); });
    for (const m of this.members) m.ready = !!m.host;
    this.onStart(cfg, { auth: true, localId: 0 });
    return cfg;
  }

  _message(link, m) {
    if (this.isHost()) {
      const who = this.members.find((x) => x.link === link);
      switch (m.t) {
        case 'hello':
          if (who) return;
          if (m.ver !== VERSION) { this.net.send(link, { t: 'bye', why: 'Masz inną wersję gry niż gospodarz. Odświeżcie stronę.' }); return; }
          this.members.push({ link, name: cleanName(m.name), loadout: cleanLoadout(m.loadout, this.settings.loadout), ready: false, ping: 0 });
          this.ui.toast(cleanName(m.name) + ' wchodzi do pokoju');
          this.push(); return;
        case 'ready': if (who) { who.ready = !!m.on; this.push(); } return;
        case 'me': if (who) { who.name = cleanName(m.name); who.loadout = cleanLoadout(m.loadout, this.settings.loadout); this.push(); } return;
        case 'pong':
          if (who && Number.isFinite(m.c)) {
            who.ping = Math.max(0, Math.min(999, Math.round(performance.now() - m.c)));
            const a = this.game.actors.find((x) => x.link === link);
            if (a) a.stats.ping = who.ping;
          }
          return;
        default: if (who) this.game.onMessage(link, m);
      }
      return;
    }
    switch (m.t) {
      case 'lobby': this.last = m; this._show(m); return;
      case 'start':
        if (!m.cfg || !MODES[m.cfg.mode] || !MAPS.some((x) => x.id === m.cfg.map) || !Array.isArray(m.cfg.players)) return;
        for (const p of m.cfg.players) { p.name = cleanName(p.name); p.loadout = cleanLoadout(p.loadout, this.settings.loadout); if (!COLORS.includes(p.color)) p.color = '#3a3a3a'; }
        this.onStart(m.cfg, { auth: false, localId: m.you }); return;
      case 'ping': this.net.send(0, { t: 'pong', c: m.c }); return;
      case 'back': this.onClosed('back'); return;
      case 'full': this._drop('Pokój jest pełny.'); return;
      case 'bye': this._drop(typeof m.why === 'string' ? m.why.slice(0, 120) : 'Połączenie zakończone.'); return;
      default: this.game.onMessage(0, m);
    }
  }
  _drop(why) { this.leave(); this.onClosed('lost', why); }

  _leave(link) {
    if (!this.active) return;
    if (!this.isHost()) { this._drop('Gospodarz zamknął pokój albo zerwało połączenie.'); return; }
    const i = this.members.findIndex((x) => x.link === link);
    if (i < 0) return;
    this.members.splice(i, 1);
    const a = this.game.actors.find((x) => x.link === link && !x.gone);
    if (a) this.game.removePlayer(a.id);
    this.push();
  }

  refresh() { if (this.isHost()) this.push(); else if (this.last) this._show(this.last); }

  update(dt) {
    if (!this.active || !this.isHost()) return;
    this.pingT -= dt;
    if (this.pingT <= 0) { this.pingT = 2; this.net.broadcast({ t: 'ping', c: performance.now() }); if (!this.game.running || this.game.attract) this.push(); }
  }
}
