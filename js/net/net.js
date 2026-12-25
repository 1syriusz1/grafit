// Peer-to-peer transport over PeerJS. Star topology: everybody talks to the host.
// Events travel on a reliable ordered channel, state on a lossy unordered one.

const PEER_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
const PREFIX = 'grafit-patyczaki-1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const STATE_CHANNEL = 77;
export const MAX_PLAYERS = 8;

let loading = null;
function loadPeer() {
  if (window.Peer) return Promise.resolve();
  if (!loading) {
    loading = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = PEER_URL; s.crossOrigin = 'anonymous';
      s.onload = () => ok();
      s.onerror = () => { loading = null; fail(new Error('Nie udało się pobrać modułu sieciowego. Sprawdź internet.')); };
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
function explain(err) {
  switch (err && err.type) {
    case 'peer-unavailable': return 'Nie ma pokoju o takim kodzie.';
    case 'browser-incompatible': return 'Ta przeglądarka nie obsługuje połączeń między graczami.';
    case 'network': case 'server-error': case 'socket-error': case 'socket-closed':
      return 'Brak połączenia z serwerem pokojów. Spróbuj ponownie za chwilę.';
    default: return 'Nie udało się połączyć. Spróbuj, żeby pokój założył ktoś inny.';
  }
}

export class Net {
  constructor() {
    this.role = 'off';           // 'off' | 'host' | 'client'
    this.code = '';
    this.peer = null;
    this.links = new Map();      // link id -> { id, conn, state, open }
    this.nextId = 1;
    this.onOpen = null;          // host: (linkId)
    this.onLeave = null;         // host: (linkId); client: (0)
    this.onMessage = null;       // (linkId, msg)
    this.onState = null;         // (linkId, ArrayBuffer)
  }

  async host() {
    this.close();
    await loadPeer();
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = makeCode();
      try {
        this.peer = await this._open(PREFIX + code);
        this.code = code; this.role = 'host';
        this.peer.on('connection', (c) => this._accept(c));
        this.peer.on('disconnected', () => { if (this.peer && !this.peer.destroyed) this.peer.reconnect(); });
        return code;
      } catch (err) {
        if (err.type !== 'unavailable-id') throw new Error(explain(err));
      }
    }
    throw new Error('Nie udało się utworzyć pokoju. Spróbuj ponownie.');
  }

  async join(raw) {
    this.close();
    const code = cleanCode(raw);
    if (code.length !== 5) throw new Error('Kod pokoju ma 5 znaków.');
    await loadPeer();
    let peer;
    try { peer = this.peer = await this._open(undefined); } catch (err) { throw new Error(explain(err)); }
    await new Promise((ok, fail) => {
      const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
      const timer = setTimeout(() => done(new Error('Pokój nie odpowiada. Sieć jednego z graczy może blokować połączenie.')), 16000);
      const done = (err) => {
        clearTimeout(timer); peer.off('error', onErr);
        if (err) { this.close(); fail(err); } else ok();
      };
      const onErr = (e) => done(new Error(explain(e)));
      peer.on('error', onErr);
      conn.on('open', () => { this.role = 'client'; this.code = code; this._wire(0, conn); done(); });
      conn.on('error', onErr);
    });
    return code;
  }

  _open(id) {
    return new Promise((ok, fail) => {
      const peer = id ? new window.Peer(id, { debug: 0 }) : new window.Peer({ debug: 0 });
      const onErr = (e) => { peer.destroy(); fail(e); };
      peer.once('open', () => { peer.off('error', onErr); peer.on('error', () => {}); ok(peer); });
      peer.once('error', onErr);
    });
  }

  _accept(conn) {
    conn.on('open', () => {
      if (this.links.size >= MAX_PLAYERS - 1) {
        conn.send({ t: 'full' }); setTimeout(() => conn.close(), 400); return;
      }
      const id = this.nextId++;
      this._wire(id, conn);
      if (this.onOpen) this.onOpen(id);
    });
  }

  _wire(id, conn) {
    const link = { id, conn, state: null, open: true, last: performance.now() };
    this.links.set(id, link);
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      link.last = performance.now();
      if (this.onMessage) this.onMessage(id, msg);
    });
    const gone = () => {
      if (!link.open) return;
      link.open = false; this.links.delete(id);
      if (this.onLeave) this.onLeave(id);
    };
    conn.on('close', gone); conn.on('error', gone);
    const pc = conn.peerConnection;
    if (!pc) return;
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { gone(); try { conn.close(); } catch { /* already closed */ } }
    });
    try {
      const ch = pc.createDataChannel('state', { negotiated: true, id: STATE_CHANNEL, ordered: false, maxRetransmits: 0 });
      ch.binaryType = 'arraybuffer';
      ch.onmessage = (e) => {
        link.last = performance.now();
        if (this.onState && e.data instanceof ArrayBuffer) this.onState(id, e.data);
      };
      link.state = ch;
    } catch (err) { console.warn('Kanał stanu niedostępny', err); }
  }

  send(id, msg) {
    const l = this.links.get(id);
    if (l && l.open && l.conn.open) l.conn.send(msg);
  }
  broadcast(msg, except = -1) { for (const id of this.links.keys()) if (id !== except) this.send(id, msg); }
  /** Lossy: silently skipped when the channel is congested. */
  sendState(bytes, except = -1) {
    for (const l of this.links.values()) {
      if (l.id === except || !l.state || l.state.readyState !== 'open' || l.state.bufferedAmount > 16000) continue;
      l.state.send(bytes);
    }
  }
  kick(id) { const l = this.links.get(id); if (l) l.conn.close(); }

  close() {
    for (const l of this.links.values()) { l.open = false; try { l.conn.close(); } catch { /* already closed */ } }
    this.links.clear();
    if (this.peer) { this.peer.destroy(); this.peer = null; }
    this.role = 'off'; this.code = ''; this.nextId = 1;
  }
}

// ---------------------------------------------------------------------- state packets
export const REC = 24;
const HEAD = 6;
const ACTIONS = ['none', 'draw', 'cycle', 'reload', 'melee', 'throw'];
const SIGHTS = ['iron', 'dot', 'holo', 'scope'];
const i8 = (v) => Math.max(-127, Math.min(127, Math.round(v)));
const u8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const i16 = (v) => Math.max(-32767, Math.min(32767, Math.round(v)));

export class Packer {
  constructor(max = 24) { this.buf = new ArrayBuffer(HEAD + REC * max); this.dv = new DataView(this.buf); this.n = 0; }
  begin(timeMs) { this.n = 0; this.dv.setUint8(0, 1); this.dv.setUint32(1, timeMs >>> 0); }
  add(a, weaponIds) {
    const d = this.dv, o = HEAD + REC * this.n++, b = a.body, w = a.weapon;
    d.setUint8(o, a.id);
    d.setUint8(o + 1, (a.alive ? 1 : 0) | (b.grounded ? 2 : 0) | (w.light ? 4 : 0) | (w.laser ? 8 : 0) | (w.suppressor ? 16 : 0) | (SIGHTS.indexOf(w.sight) << 5));
    d.setUint8(o + 2, weaponIds.indexOf(w.id));
    d.setUint8(o + 3, ACTIONS.indexOf(a.action()));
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
  }
  bytes() { this.dv.setUint8(5, this.n); return new Uint8Array(this.buf, 0, HEAD + REC * this.n); }
}

/** Calls fn(record) for each entry; the record object is reused. Returns the sender time or -1 when malformed. */
const rec = {
  id: 0, alive: false, grounded: true, light: false, laser: false, suppressor: false, sight: 'iron', weapon: 0, action: 'none',
  actionT: 0, crouch: 0, lean: 0, ads: 0, sprint: 0, hp: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, epoch: 0,
};
export function unpack(buffer, fn) {
  if (buffer.byteLength < HEAD) return -1;
  const d = new DataView(buffer), n = d.getUint8(5);
  if (d.getUint8(0) !== 1 || buffer.byteLength < HEAD + REC * n) return -1;
  const time = d.getUint32(1);
  for (let k = 0; k < n; k++) {
    const o = HEAD + REC * k, f = d.getUint8(o + 1);
    rec.id = d.getUint8(o); rec.alive = !!(f & 1); rec.grounded = !!(f & 2); rec.light = !!(f & 4); rec.laser = !!(f & 8);
    rec.suppressor = !!(f & 16); rec.sight = SIGHTS[(f >> 5) & 3];
    rec.weapon = d.getUint8(o + 2); rec.action = ACTIONS[d.getUint8(o + 3)] || 'none'; rec.actionT = d.getUint8(o + 4) / 255;
    rec.crouch = d.getUint8(o + 5) / 255; rec.lean = d.getInt8(o + 6) / 127; rec.ads = d.getUint8(o + 7) / 255;
    rec.sprint = d.getUint8(o + 8) / 255; rec.hp = d.getUint8(o + 9);
    rec.x = d.getInt16(o + 10) / 200; rec.y = d.getInt16(o + 12) / 200; rec.z = d.getInt16(o + 14) / 200;
    rec.yaw = d.getInt16(o + 16) / 32767 * Math.PI; rec.pitch = d.getInt16(o + 18) / 32767 * Math.PI;
    rec.vx = d.getInt8(o + 20) / 10; rec.vy = d.getInt8(o + 21) / 8; rec.vz = d.getInt8(o + 22) / 10; rec.epoch = d.getUint8(o + 23);
    fn(rec, time);
  }
  return time;
}

/** Snapshot buffer that plays a remote actor back slightly in the past. */
const N = 24;
export class Track {
  constructor() {
    this.t = new Float64Array(N); this.v = new Float32Array(N * 12); this.meta = new Array(N);
    for (let i = 0; i < N; i++) this.meta[i] = { alive: false, grounded: true, light: false, action: 'none', weapon: 0, sight: 'iron', suppressor: false, laser: false, hp: 100 };
    this.clear();
  }
  clear() { this.head = -1; this.count = 0; this.offset = Infinity; this.jitter = 0.02; }
  /** `time` is the sender clock in ms, `now` ours. */
  push(r, time, now) {
    const last = this.count ? this.t[this.head] : -Infinity;
    if (time <= last) return;     // late or duplicated
    const off = now - time;
    // Follow the smallest delay seen, but let it creep up when the route gets slower.
    if (off < this.offset) this.offset = off; else this.offset += Math.min(2, (off - this.offset) * 0.01);
    this.jitter += (Math.min(0.12, (off - this.offset) / 1000) - this.jitter) * 0.05;
    this.head = (this.head + 1) % N; this.count = Math.min(N, this.count + 1);
    this.t[this.head] = time;
    const o = this.head * 12, v = this.v, m = this.meta[this.head];
    v[o] = r.x; v[o + 1] = r.y; v[o + 2] = r.z; v[o + 3] = r.yaw; v[o + 4] = r.pitch; v[o + 5] = r.vx; v[o + 6] = r.vy; v[o + 7] = r.vz;
    v[o + 8] = r.crouch; v[o + 9] = r.lean; v[o + 10] = r.ads; v[o + 11] = r.sprint;
    m.alive = r.alive; m.grounded = r.grounded; m.light = r.light; m.laser = r.laser; m.action = r.action; m.actionT = r.actionT;
    m.weapon = r.weapon; m.sight = r.sight; m.suppressor = r.suppressor; m.hp = r.hp;
  }
  /** Writes the interpolated pose into `out` (12 floats). Returns the newest applicable meta or null. */
  sample(now, out) {
    if (!this.count) return null;
    const at = now - this.offset - (70 + Math.min(110, this.jitter * 2000));
    let b = this.head, k = 0;
    while (k < this.count - 1 && this.t[(b - 1 + N) % N] > at) { b = (b - 1 + N) % N; k++; }
    const v = this.v;
    if (this.t[b] <= at || this.count === 1) {
      // Past the newest sample: extrapolate for at most 100 ms, then hold.
      const o = b * 12, dt = Math.max(0, Math.min(0.1, (at - this.t[b]) / 1000));
      for (let i = 0; i < 12; i++) out[i] = v[o + i];
      out[0] += out[5] * dt; out[2] += out[7] * dt;
      return this.meta[b];
    }
    const a = (b - 1 + N) % N;
    if (k >= this.count - 1) { for (let i = 0; i < 12; i++) out[i] = v[b * 12 + i]; return this.meta[b]; }
    const f = Math.max(0, Math.min(1, (at - this.t[a]) / Math.max(1, this.t[b] - this.t[a])));
    const oa = a * 12, ob = b * 12;
    for (let i = 0; i < 12; i++) out[i] = v[oa + i] + (v[ob + i] - v[oa + i]) * f;
    let dy = v[ob + 3] - v[oa + 3];
    if (dy > Math.PI) dy -= 2 * Math.PI; else if (dy < -Math.PI) dy += 2 * Math.PI;
    out[3] = v[oa + 3] + dy * f;
    return this.meta[f > 0.5 ? b : a];
  }
}
