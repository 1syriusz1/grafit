// Peer-to-peer transport over PeerJS. Star topology: everybody talks to the host.
// Events travel as JSON text on a reliable ordered channel, state on a lossy unordered one.
// Nothing in here trusts the other side: sizes and rates are capped before anybody reads a message.

import { modBits } from '../weapons/defs.js';
import { RelayHost, relayJoin } from './relay.js';

const PEER_URL = new URL('../../vendor/peerjs.min.js', import.meta.url).href;
const PREFIX = 'grafit-patyczaki-2-';   // public id of a room = prefix + random code, nothing personal in it
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const STATE_CHANNEL = 77;
const OPEN_MS = 12000, JOIN_MS = 24000;
const DIRECT_MS = 3000;                 // a direct link that is not up by then gets company from the relay
const MAX_TEXT_HOST = 65536, MAX_TEXT_CLIENT = 4096;
const SILENCE = 9;                      // seconds of our own running time without a word from the other side
export const MAX_PLAYERS = 8;

// Two independent STUN providers find the public address. Where that is not enough (mobile data, offices) relay.js takes over.
const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  ],
};

const MESSAGES = {
  module: 'Nie udało się pobrać modułu sieciowego. Sprawdź internet i spróbuj ponownie.',
  'bad-code': 'Kod pokoju ma 5 znaków.',
  'not-found': 'Nie ma pokoju o tym kodzie. Sprawdź litery albo poproś o nowy link.',
  unsupported: 'Ta przeglądarka nie obsługuje połączeń między graczami.',
  network: 'Nie mamy połączenia z serwerem pokojów. Sprawdź internet i spróbuj ponownie.',
  timeout: 'Pokój nie odpowiada, ani wprost, ani przez serwer zapasowy. Odświeżcie oboje stronę i spróbujcie jeszcze raz.',
  failed: 'Nie udało się połączyć. Spróbujcie, żeby pokój założył ktoś inny.',
  'no-code': 'Nie udało się utworzyć pokoju. Spróbuj ponownie.',
  cancelled: 'Przerwano łączenie.',
};
/** Error with a Polish sentence for the player and a `code` for the program. */
export function netError(code) { const e = new Error(MESSAGES[code] || MESSAGES.failed); e.code = MESSAGES[code] ? code : 'failed'; return e; }
function translate(err) {
  switch (err && err.type) {
    case 'peer-unavailable': return netError('not-found');
    case 'browser-incompatible': return netError('unsupported');
    case 'negotiation-failed': return netError('timeout');
    case 'network': case 'server-error': case 'socket-error': case 'socket-closed': case 'disconnected': return netError('network');
    default: return netError(err && err.code);
  }
}

let loading = null;
function loadPeer() {
  if (window.Peer) return Promise.resolve();
  if (!loading) {
    loading = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = PEER_URL;
      s.onload = () => ok();
      s.onerror = () => { loading = null; s.remove(); fail(netError('module')); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
function makeCode() {
  const r = crypto.getRandomValues(new Uint32Array(5));
  let s = '';
  for (let i = 0; i < 5; i++) s += ALPHABET[r[i] % ALPHABET.length];
  return s;
}

const destroy = (peer) => { try { peer.destroy(); } catch { /* already gone */ } };
const cut = (conn) => { try { conn.close(); } catch { /* already closed */ } };

export class Net {
  constructor() {
    this.role = 'off';           // 'off' | 'host' | 'client'
    this.code = '';
    this.peer = null;
    this.links = new Map();      // link id -> { id, conn, state, open, play, silent, patience, ... }
    this.nextId = 1;
    this.gen = 0;                // bumped by close(); whatever was started before that is void
    this.onOpen = null;          // host: (linkId)
    this.onLeave = null;         // host: (linkId); client: (0)
    this.onMessage = null;       // (linkId, msg)
    this.onState = null;         // (linkId, ArrayBuffer)
    this.onBroadcast = null;     // (msg) every match event the host sends out
    this.retryT = 0; this.retryN = 0;
    this.relay = null;           // host: RelayHost
    this.relayOnly = false;      // tests: never try the direct way
  }

  /** Creates a room and returns its code. Rejects with netError(); code 'cancelled' when close() came first. */
  async host() {
    this.close();
    const gen = this.gen;
    await loadPeer();
    for (let attempt = 0; attempt < 5; attempt++) {
      if (gen !== this.gen) throw netError('cancelled');
      const code = makeCode();
      let peer;
      try { peer = await this._open(PREFIX + code, gen); } catch (err) {
        if (gen !== this.gen) throw netError('cancelled');
        if (err.type === 'unavailable-id') continue;
        throw translate(err);
      }
      this.peer = peer; this.code = code; this.role = 'host'; this.retryN = 0; this.retryT = 0;
      peer.on('connection', (c) => this._accept(c, gen));
      this.relay = new RelayHost((c) => this._admit(c, gen));
      this.relay.start(code).catch((err) => console.warn('Serwer zapasowy niedostępny', err));
      return code;
    }
    throw netError('no-code');
  }

  async join(raw) {
    this.close();
    const gen = this.gen, code = cleanCode(raw);
    if (code.length !== 5) throw netError('bad-code');
    await loadPeer();
    let peer;
    try { peer = await this._open(undefined, gen); } catch (err) { throw gen !== this.gen ? netError('cancelled') : translate(err); }
    this.peer = peer;
    return new Promise((ok, fail) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearTimeout(second); clearInterval(watch); peer.off('error', onErr);
        if (around && !viaRelay) around.abort();
        if (gen !== this.gen) { fail(netError('cancelled')); return; }
        if (err) { this.close(); fail(err); } else ok(code);
      };
      // The way round: started when the direct way takes too long or fails. Whoever is through first, wins.
      let around = null, viaRelay = false;
      const goRound = () => {
        if (around || settled) return;
        around = relayJoin(code);
        around.promise.then((c) => {
          if (gen !== this.gen || settled) { c.close(); return; }
          viaRelay = true; if (direct) cut(direct);
          this.role = 'client'; this.code = code; this._wire(0, c); done(null);
        });
      };
      const second = setTimeout(goRound, this.relayOnly ? 0 : DIRECT_MS);
      let direct = null;
      const onErr = (e) => { const err = translate(e); if (err.code === 'timeout' || err.code === 'failed') goRound(); else done(err); };
      const timer = setTimeout(() => done(netError('timeout')), JOIN_MS);
      const watch = setInterval(() => { if (gen !== this.gen) done(null); }, 200);
      peer.on('error', onErr);
      if (this.relayOnly) return;
      const conn = direct = peer.connect(PREFIX + code, { reliable: true, serialization: 'raw', label: 'gra' });
      if (!conn) { done(netError('network')); return; }
      conn.on('open', () => {
        if (gen !== this.gen || settled) { cut(conn); return; }
        this.role = 'client'; this.code = code; this._wire(0, conn); done(null);
      });
      conn.on('error', onErr);
    });
  }

  _open(id, gen) {
    return new Promise((ok, fail) => {
      const opts = { debug: 0, config: ICE };
      const peer = id ? new window.Peer(id, opts) : new window.Peer(opts);
      let settled = false;
      const end = (err) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (!err && gen !== this.gen) err = netError('cancelled');
        if (err) { destroy(peer); fail(err); } else ok(peer);
      };
      const timer = setTimeout(() => end(netError('network')), OPEN_MS);
      peer.on('error', end);            // stays on: later errors of a settled peer end here quietly
      peer.on('open', () => end(null));
      peer.on('disconnected', () => end(netError('network')));
    });
  }

  _accept(conn, gen) {
    conn.on('open', () => { if (!this._admit(conn, gen)) cut(conn); });
  }
  _admit(conn, gen) {
    // A few spare links beyond the seats, so people can be told that the room is full.
    if (gen !== this.gen || conn.serialization !== 'raw' || this.links.size >= MAX_PLAYERS + 3) return false;
    const id = this.nextId++;
    this._wire(id, conn);
    if (this.onOpen) this.onOpen(id);
    return true;
  }

  _wire(id, conn) {
    const host = this.role === 'host', limit = host ? MAX_TEXT_CLIENT : MAX_TEXT_HOST;
    const link = {
      id, conn, state: null, open: true, play: !host, silent: 0, patience: SILENCE,   // a guest always talks to the host
      events: 240, states: 160, fill: performance.now(), bad: 0, gone: null,
    };
    this.links.set(id, link);
    conn.on('data', (raw) => {
      if (!link.open) return;
      if (typeof raw !== 'string' || raw.length > limit) { this._strike(link, 25); return; }
      if (host && !this._allow(link, 'events')) return;
      let msg = null;
      try { msg = JSON.parse(raw); } catch { /* handled below */ }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') { this._strike(link, 10); return; }
      link.silent = 0;
      // A bad message may be refused, but it must never take the room down with it.
      try { if (this.onMessage) this.onMessage(id, msg); } catch (err) { console.warn('Odrzucona wiadomość', err); this._strike(link, 5); }
    });
    link.gone = () => {
      if (!link.open) return;
      link.open = false; this.links.delete(id);
      if (this.onLeave) this.onLeave(id);
    };
    conn.on('close', link.gone);
    conn.on('error', () => { if (!conn.open) link.gone(); });
    const heard = (e) => {
      if (!link.open || !(e.data instanceof ArrayBuffer) || e.data.byteLength > 2048) return;
      if (host && !this._allow(link, 'states')) return;
      link.silent = 0;
      try { if (this.onState) this.onState(id, e.data); } catch (err) { console.warn('Odrzucony stan', err); this._strike(link, 5); }
    };
    if (conn.relay) { link.state = conn.state; conn.state.onmessage = heard; return; }
    const pc = conn.peerConnection;
    if (!pc) return;
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { link.gone(); cut(conn); }
    });
    try {
      const ch = pc.createDataChannel('state', { negotiated: true, id: STATE_CHANNEL, ordered: false, maxRetransmits: 0 });
      ch.binaryType = 'arraybuffer';
      ch.onmessage = heard;
      link.state = ch;
    } catch (err) { console.warn('Kanał stanu niedostępny', err); }
  }

  /** Token buckets: 120 events and 90 state packets a second, with room for a burst after a hiccup. */
  _allow(link, kind) {
    const now = performance.now(), dt = Math.max(0, now - link.fill) / 1000;
    link.fill = now;
    link.events = Math.min(240, link.events + dt * 120); link.states = Math.min(160, link.states + dt * 90);
    if (link[kind] < 1) { this._strike(link, 0.2); return false; }
    link[kind]--;
    return true;
  }
  _strike(link, n) {
    link.bad += n;
    if (link.bad > 400 && this.role === 'host') this.kick(link.id);
  }

  /** Heartbeat and the way back to the room server. Call every tick with a capped dt, so a stall is not taken for silence. */
  update(dt) {
    for (const l of this.links.values()) {
      l.silent += dt;
      if (l.bad > 0) l.bad = Math.max(0, l.bad - dt * 4);
      if (l.silent > l.patience) { l.gone(); cut(l.conn); }
    }
    if (this.role !== 'host') return;
    // Losing the room server does not hurt the match, but nobody new gets in until we are back.
    const p = this.peer;
    if (!p || p.destroyed || p.open) { this.retryN = 0; this.retryT = 0; return; }
    if (!p.disconnected) return;
    this.retryT -= dt;
    if (this.retryT > 0) return;
    this.retryT = Math.min(20, 1 << Math.min(5, this.retryN++));
    try { p.reconnect(); } catch { /* next round */ }
  }

  /** A hit is held until the end of the tick, so that the shot it belongs to is always on the wire first. */
  send(id, msg) {
    const l = this.links.get(id);
    if (!l || !l.open || !l.conn.open) return;
    if (msg.t === 'hit') queueMicrotask(() => { if (l.open && l.conn.open) this._post(l, JSON.stringify(msg)); });
    else this._post(l, JSON.stringify(msg));
  }
  _post(l, text) { try { l.conn.send(text); } catch (err) { console.warn('Nie wysłano', err); } }
  /** Match events: only for people who are in the match. */
  broadcast(msg, except = -1) {
    if (this.onBroadcast) this.onBroadcast(msg);
    let text = '';
    for (const l of this.links.values()) if (l.play && l.open && l.id !== except && l.conn.open) this._post(l, text || (text = JSON.stringify(msg)));
  }
  /** Lossy: silently skipped when the channel is congested. */
  sendState(bytes, except = -1) {
    for (const l of this.links.values()) {
      if (l.id === except || !l.play || !l.state || l.state.readyState !== 'open' || l.state.bufferedAmount > 4000) continue;
      try { l.state.send(bytes); } catch { /* closing */ }
    }
  }
  /** Marks who takes part in the match. */
  setPlay(id, on) { const l = this.links.get(id); if (l) l.play = !!on; }
  setPatience(id, seconds = SILENCE) { const l = this.links.get(id); if (l) { l.patience = seconds; l.silent = 0; } }
  /** Cuts one link; `why` (a message) gets a moment to arrive. */
  kick(id, why) {
    const l = this.links.get(id);
    if (!l) return;
    if (why) this.send(id, why);
    l.gone();
    if (why) setTimeout(() => cut(l.conn), 500); else cut(l.conn);
  }

  /** Ends everything. `farewell` (a message) is sent first and given a moment to arrive. */
  close(farewell) {
    this.gen++;
    const links = [...this.links.values()], peer = this.peer, relay = this.relay;
    this.relay = null;
    let said = false;
    if (farewell) {
      const text = JSON.stringify(farewell);
      for (const l of links) if (l.open && l.conn.open) { this._post(l, text); said = true; }
    }
    for (const l of links) l.open = false;
    this.links.clear();
    this.peer = null; this.role = 'off'; this.code = ''; this.nextId = 1;
    const end = () => { for (const l of links) cut(l.conn); if (relay) relay.close(); if (peer) destroy(peer); };
    if (said) setTimeout(end, 300); else end();
  }
}

// ---------------------------------------------------------------------- state packets
export const REC = 25;
const FORMAT = 2;                                   // first byte of every packet; anything else is refused
export const HEAD = 6;
const ACTIONS = ['none', 'draw', 'cycle', 'reload', 'melee', 'throw'];
const SIGHTS = ['iron', 'dot', 'holo', 'scope'];
const i8 = (v) => Math.max(-127, Math.min(127, Math.round(v)));
const u8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const i16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));

export class Packer {
  constructor(max = 24) { this.buf = new ArrayBuffer(HEAD + REC * max); this.dv = new DataView(this.buf); this.n = 0; }
  begin(timeMs) { this.n = 0; this.dv.setUint8(0, FORMAT); this.dv.setUint32(1, timeMs >>> 0); }
  /** People on other machines are skipped: the host passes their own packets on untouched, which is fresher. */
  add(a, weaponIds) {
    if (a.kind === 'remote') return;
    const d = this.dv, o = HEAD + REC * this.n++, b = a.body, w = a.weapon;
    d.setUint8(o, a.id);
    d.setUint8(o + 1, (a.alive ? 1 : 0) | (b.grounded ? 2 : 0) | (w.light ? 4 : 0) | (w.laser ? 8 : 0) | (w.suppressor ? 16 : 0) | (SIGHTS.indexOf(w.sight) << 5) | (a.sneak ? 128 : 0));
    d.setUint8(o + 2, weaponIds.indexOf(w.id));
    d.setUint8(o + 3, ACTIONS.indexOf(a.action()) | (a.climb ? 128 : 0));
    d.setUint8(o + 4, u8(a.actionT() * 255));
    d.setUint8(o + 5, u8(a.crouch * 255));
    d.setInt8(o + 6, i8(a.lean * 127));
    d.setUint8(o + 7, u8(a.ads * 255));
    d.setUint8(o + 8, u8(a.sprint * 255));
    d.setUint8(o + 9, u8(a.hp));
    d.setInt16(o + 10, i16(b.x * 200)); d.setInt16(o + 12, i16(b.y * 200)); d.setInt16(o + 14, i16(b.z * 200));
    d.setInt16(o + 16, i16(a.yaw / Math.PI * 32767)); d.setInt16(o + 18, i16(a.pitch / Math.PI * 32767));
    d.setInt8(o + 20, i8(b.vx * 10)); d.setInt8(o + 21, i8(b.vy * 8)); d.setInt8(o + 22, i8(b.vz * 10));
    d.setUint8(o + 23, a.epoch & 255);
    d.setUint8(o + 24, modBits(w.mods));
  }
  bytes() { this.dv.setUint8(5, this.n); return new Uint8Array(this.buf, 0, HEAD + REC * this.n); }
}

/** Calls fn(record) for each entry; the record object is reused. Returns the sender time or -1 when malformed. */
const rec = {
  id: 0, alive: false, grounded: true, light: false, laser: false, suppressor: false, sight: 'iron', weapon: 0, action: 'none',
  actionT: 0, crouch: 0, lean: 0, ads: 0, sprint: 0, hp: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, epoch: 0, mods: 0, climb: false,
};
export function unpack(buffer, fn) {
  if (buffer.byteLength < HEAD) return -1;
  const d = new DataView(buffer), n = d.getUint8(5);
  if (d.getUint8(0) !== FORMAT || buffer.byteLength < HEAD + REC * n) return -1;
  const time = d.getUint32(1);
  for (let k = 0; k < n; k++) {
    const o = HEAD + REC * k, f = d.getUint8(o + 1);
    rec.id = d.getUint8(o); rec.alive = !!(f & 1); rec.grounded = !!(f & 2); rec.light = !!(f & 4); rec.sneak = !!(f & 128); rec.laser = !!(f & 8);
    rec.suppressor = !!(f & 16); rec.sight = SIGHTS[(f >> 5) & 3];
    rec.weapon = d.getUint8(o + 2); rec.action = ACTIONS[d.getUint8(o + 3) & 127] || 'none'; rec.climb = d.getUint8(o + 3) > 127; rec.actionT = d.getUint8(o + 4) / 255;
    rec.crouch = d.getUint8(o + 5) / 255; rec.lean = d.getInt8(o + 6) / 127; rec.ads = d.getUint8(o + 7) / 255;
    rec.sprint = d.getUint8(o + 8) / 255; rec.hp = d.getUint8(o + 9);
    rec.x = d.getInt16(o + 10) / 200; rec.y = d.getInt16(o + 12) / 200; rec.z = d.getInt16(o + 14) / 200;
    rec.yaw = d.getInt16(o + 16) / 32767 * Math.PI; rec.pitch = d.getInt16(o + 18) / 32767 * Math.PI;
    rec.vx = d.getInt8(o + 20) / 10; rec.vy = d.getInt8(o + 21) / 8; rec.vz = d.getInt8(o + 22) / 10; rec.epoch = d.getUint8(o + 23); rec.mods = d.getUint8(o + 24);
    fn(rec, time);
  }
  return time;
}

/** For a packet with exactly one record: actor id in the low byte, epoch above it. -1 when malformed. */
export function single(buffer) {
  if (buffer.byteLength !== HEAD + REC) return -1;
  const d = new DataView(buffer);
  if (d.getUint8(0) !== FORMAT || d.getUint8(5) !== 1) return -1;
  return d.getUint8(HEAD) | (d.getUint8(HEAD + 23) << 8);
}

const N = 32, W = 12;
const before = new Float32Array(W), after = new Float32Array(W);
const newMeta = () => ({ alive: false, grounded: true, light: false, laser: false, action: 'none', actionT: 0, weapon: 0, sight: 'iron', suppressor: false, hp: 100, mods: 0, climb: false });
function copyMeta(m, r) {
  m.alive = r.alive; m.grounded = r.grounded; m.light = r.light; m.sneak = r.sneak; m.laser = r.laser; m.action = r.action; m.actionT = r.actionT;
  m.weapon = r.weapon; m.sight = r.sight; m.suppressor = r.suppressor; m.hp = r.hp; m.mods = r.mods; m.climb = !!r.climb;
}
const turn = (d) => (d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d);
/** Cubic through two positions with the velocities at both ends. */
function curve(p0, v0, p1, v1, h, f) {
  const f2 = f * f, f3 = f2 * f;
  return p0 * (2 * f3 - 3 * f2 + 1) + v0 * h * (f3 - 2 * f2 + f) + p1 * (3 * f2 - 2 * f3) + v1 * h * (f3 - f2);
}

/**
 * Snapshot buffer that plays a remote actor back slightly in the past.
 * The playback clock never jumps: it runs a little faster or slower until the delay fits the route.
 */
export class Track {
  constructor() {
    this.t = new Float64Array(N); this.v = new Float32Array(N * W); this.meta = new Array(N);
    for (let i = 0; i < N; i++) this.meta[i] = newMeta();
    this.cur = newMeta();                 // what sample() returns
    this.res = new Float32Array(5);       // x y z yaw pitch: a correction that fades instead of snapping
    this.offset = Infinity; this.gap = 33; this.late = 4;
    this.clear();
  }
  /** Forgets the poses (a respawn) but keeps what we know about the route. */
  clear() { this.head = -1; this.count = 0; this.play = 0; this.playing = false; this.at = 0; this.res.fill(0); }
  /** Milliseconds between the freshest news and what is on screen. */
  get delay() { return Math.max(28, Math.min(260, this.gap * 1.3 + 6 + this.late * 1.15)); }

  /** `time` is the sender clock in ms, `now` ours. */
  push(r, time, now) {
    if (this.count) {
      const last = this.t[this.head];
      if (time <= last) {
        if (last - time < 1500) return;       // late or duplicated
        this.clear(); this.offset = Infinity; // the sender's clock started over
      } else if (time - last < 250) this.gap += (time - last - this.gap) * 0.08;
    }
    const off = now - time;
    // Follow the smallest delay seen, but let it creep up when the route gets slower.
    if (off < this.offset || off - this.offset > 3000) this.offset = off; else this.offset += Math.min(1, (off - this.offset) * 0.01);
    const late = Math.min(200, off - this.offset);
    this.late += (late - this.late) * (late > this.late ? 0.35 : 0.015);
    // We ran dry a moment ago: what the new pose changes is blended away, not shown as a jump.
    const dry = this.playing && this.count > 0 && this.play > this.t[this.head];
    if (dry) this._eval(this.play, before);
    this.head = (this.head + 1) % N; this.count = Math.min(N, this.count + 1);
    this.t[this.head] = time;
    const o = this.head * W, v = this.v;
    v[o] = r.x; v[o + 1] = r.y; v[o + 2] = r.z; v[o + 3] = r.yaw; v[o + 4] = r.pitch; v[o + 5] = r.vx; v[o + 6] = r.vy; v[o + 7] = r.vz;
    v[o + 8] = r.crouch; v[o + 9] = r.lean; v[o + 10] = r.ads; v[o + 11] = r.sprint;
    copyMeta(this.meta[this.head], r);
    if (!dry) return;
    this._eval(this.play, after);
    const e = this.res;
    for (let i = 0; i < 5; i++) e[i] += i === 3 ? turn(before[3] - after[3]) : before[i] - after[i];
    if (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] > 6) e.fill(0);
  }

  /** Writes the pose for this moment into `out` (12 floats). Returns the matching meta or null. */
  sample(now, out) {
    if (!this.count) return null;
    const want = now - this.offset - this.delay, d = Math.max(0, now - this.at);
    this.at = now;
    if (!this.playing || d > 1000) { this.play = want; this.playing = true; } else {
      const err = want - this.play - d;
      if (Math.abs(err) > 400) this.play = want;
      else this.play += d + Math.max(-0.25 * d, Math.min(0.35 * d, err * (1 - Math.exp(-d / 220))));
    }
    const m = this._eval(this.play, out), e = this.res;
    if (e[0] !== 0 || e[1] !== 0 || e[2] !== 0 || e[3] !== 0 || e[4] !== 0) {
      const k = Math.exp(-d / 80);
      for (let i = 0; i < 5; i++) { e[i] = Math.abs(e[i]) < 1e-4 ? 0 : e[i] * k; out[i] += e[i]; }
    }
    return m;
  }

  _eval(at, out) {
    const v = this.v, t = this.t, cur = this.cur;
    let b = this.head, k = 0;
    while (k < this.count - 1 && t[(b - 1 + N) % N] > at) { b = (b - 1 + N) % N; k++; }
    const ob = b * W;
    if (t[b] <= at || k >= this.count - 1) {
      // Past the newest sample: coast for 100 ms, then stand still. Before the oldest: hold it.
      for (let i = 0; i < W; i++) out[i] = v[ob + i];
      const ahead = (at - t[b]) / 1000;
      if (ahead > 0) {
        const s = Math.min(0.1, ahead);
        out[0] += out[5] * s; out[2] += out[7] * s;
        if (ahead > 0.1) { const f = Math.max(0, 1 - (ahead - 0.1) * 8); out[5] *= f; out[6] = 0; out[7] *= f; }
      }
      copyMeta(cur, this.meta[b]);
      return cur;
    }
    const a = (b - 1 + N) % N, oa = a * W, span = Math.max(1, t[b] - t[a]), h = span / 1000, f = Math.max(0, Math.min(1, (at - t[a]) / span));
    for (let i = 0; i < W; i++) out[i] = v[oa + i] + (v[ob + i] - v[oa + i]) * f;
    out[3] = v[oa + 3] + turn(v[ob + 3] - v[oa + 3]) * f;
    const ma = this.meta[a], mb = this.meta[b], dx = v[ob] - v[oa], dz = v[ob + 2] - v[oa + 2], far = dx * dx + dz * dz;
    if (far > 9) for (let i = 0; i < 3; i++) out[i] = v[(f > 0.5 ? ob : oa) + i];   // a jump, not a run
    else if (h < 0.15) {
      out[0] = curve(v[oa], v[oa + 5], v[ob], v[ob + 5], h, f);
      out[2] = curve(v[oa + 2], v[oa + 7], v[ob + 2], v[ob + 7], h, f);
      if (!ma.grounded && !mb.grounded) out[1] = curve(v[oa + 1], v[oa + 6], v[ob + 1], v[ob + 6], h, f);
    }
    copyMeta(cur, f > 0.5 ? mb : ma);
    if (ma.action === mb.action && mb.actionT >= ma.actionT) cur.actionT = ma.actionT + (mb.actionT - ma.actionT) * f;
    return cur;
  }
}
