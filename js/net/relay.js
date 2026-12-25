// The way round for networks that refuse direct connections (mobile data, offices, schools): both sides talk to a public
// server and it passes the packets on. Slower than a direct link, but it needs nothing except an ordinary web connection.
// First choice is our own room server (worker/index.js on Cloudflare), the spare one a public message broker (MQTT 3.1.1
// over a secure WebSocket). RelayConn looks to net.js like a PeerJS connection.
//
// Topics: <base>h is read by the host, <base><guest id> by one guest. The base is a hash of the room code.
// Frame to the host: 8 characters guest id, 1 byte kind, payload. Frame to a guest: 1 byte kind, payload.

const SERVER = 'wss://grafit.grafit-gra.workers.dev/relay/';   // worker/index.js; empty: only the broker is used
const BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const SPARE_MS = 3500;                   // a guest who hears nothing from our server by then also asks at the broker
const HELLO = 0, TEXT = 1, STATE = 2, BYE = 3, OK = 4, ACK = 5;
const RESEND = 350, STATE_MS = 32, MAX_AHEAD = 200;

const enc = new TextEncoder(), dec = new TextDecoder();
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const newId = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (v) => 'abcdefghijklmnopqrstuvwxyz234567'[v & 31]).join('');

export async function relayBase(code) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('grafit-patyczaki|' + code)));
  return 'grafit-p/' + Array.from(h.subarray(0, 10), (v) => v.toString(16).padStart(2, '0')).join('') + '/';
}

/** Our own room server. send(to, frame): the host names a guest, for a guest `to` is null. */
class Server {
  constructor(room, id, onMessage) {
    this.url = SERVER + room + (id ? '?role=g&id=' + id : '?role=h'); this.host = !id; this.onMessage = onMessage;
    this.ready = false; this.dead = false; this.tries = 0; this.onReady = null;
    this._open();
    this.ping = setInterval(() => { if (this.ready) this.ws.send('ping'); }, 25000);
  }
  _open() {
    if (this.dead) return;
    const ws = this.ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.ready = true; this.tries = 0; if (this.onReady) this.onReady(); };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ready = false;
      if (!this.dead && e.code !== 4000) setTimeout(() => this._open(), Math.min(8000, 500 << Math.min(4, this.tries++)));
    };
    ws.onmessage = (e) => { if (e.data instanceof ArrayBuffer) this.onMessage(new Uint8Array(e.data)); };
  }
  send(to, f) {
    if (!this.ready || this.ws.readyState !== 1) return;
    if (!to) { this.ws.send(f); return; }
    const out = new Uint8Array(8 + f.length);
    out.set(enc.encode(to)); out.set(f, 8);
    this.ws.send(out);
  }
  get backlog() { return this.ws ? this.ws.bufferedAmount : 0; }
  close() { this.dead = true; this.ready = false; clearInterval(this.ping); const ws = this.ws; setTimeout(() => { try { ws.close(); } catch { /* already closed */ } }, 200); }
}

/** The little of MQTT that is needed: connect, subscribe, publish without receipt, keep alive, come back after a break. */
class Broker {
  constructor(base, id, onMessage) {
    this.base = base; this.id = id; this.topic = base + (id || 'h'); this.onMessage = onMessage; this.ready = false; this.dead = false; this.tries = 0;
    this.onReady = null;
    this._open();
    this.ping = setInterval(() => { if (this.ready) this.ws.send(new Uint8Array([0xc0, 0])); }, 20000);
  }
  _open() {
    if (this.dead) return;
    let ws;
    try { ws = this.ws = new WebSocket(BROKER, 'mqtt'); } catch { this._again(); return; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(this._packet(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('grafit' + newId(14))]));
    ws.onclose = () => { if (this.ws === ws) { this.ready = false; this._again(); } };
    ws.onmessage = (e) => { if (e.data instanceof ArrayBuffer) this._read(new Uint8Array(e.data)); };
  }
  _again() { if (!this.dead) setTimeout(() => this._open(), Math.min(8000, 500 << Math.min(4, this.tries++))); }
  _packet(head, body) {
    const len = [];
    let n = body.length;
    do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
    const out = new Uint8Array(1 + len.length + body.length);
    out[0] = head; out.set(len, 1); out.set(body, 1 + len.length);
    return out;
  }
  _read(d) {
    // A packet may be split over several frames.
    if (this.rest) { const j = new Uint8Array(this.rest.length + d.length); j.set(this.rest); j.set(d, this.rest.length); d = j; this.rest = null; }
    let i = 0;
    while (i < d.length) {
      let len = 0, mul = 1, j = i + 1, more = true;
      while (more && j < d.length && j < i + 5) { more = !!(d[j] & 128); len += (d[j++] & 127) * mul; mul *= 128; }
      if (more || j + len > d.length) { if (d.length - i < 300000) this.rest = d.slice(i); return; }
      const kind = d[i] >> 4;
      if (kind === 2) this.ws.send(this._packet(0x82, [0, 1, ...str(this.topic), 0]));
      else if (kind === 9) { this.ready = true; this.tries = 0; if (this.onReady) this.onReady(); } else if (kind === 3) {
        const at = j + 2 + (d[j] << 8 | d[j + 1]);
        if (at <= j + len) this.onMessage(d.subarray(at, j + len));
      }
      i = j + len;
    }
  }
  send(to, f) {
    if (to) { this.publish(this.base + to, f); return; }
    const out = new Uint8Array(8 + f.length);
    out.set(enc.encode(this.id)); out.set(f, 8);
    this.publish(this.base + 'h', out);
  }
  publish(topic, payload) {
    if (!this.ready || this.ws.readyState !== 1) return false;
    const t = str(topic), body = new Uint8Array(t.length + payload.length);
    body.set(t); body.set(payload, t.length);
    this.ws.send(this._packet(0x30, body));
    return true;
  }
  get backlog() { return this.ws ? this.ws.bufferedAmount : 0; }
  close() { this.dead = true; this.ready = false; clearInterval(this.ping); const ws = this.ws; if (ws) setTimeout(() => { try { ws.close(); } catch { /* already closed */ } }, 200); }
}

/** One player on the other side of the broker. Text arrives complete and in order, state may get lost. */
export class RelayConn {
  constructor(post, backlog, onEnd) {
    this.post = post; this.onEnd = onEnd; this.open = true; this.serialization = 'raw'; this.relay = true;
    this.on1 = {}; this.out = new Map(); this.outN = 1; this.inN = 1; this.early = new Map(); this.stateT = 0;
    this.timer = setInterval(() => this._resend(), 150);
    const self = this;
    // Same shape as an RTCDataChannel, as far as net.js uses it.
    this.state = {
      get readyState() { return self.open ? 'open' : 'closed'; }, get bufferedAmount() { return backlog(); }, onmessage: null,
      send(bytes) { const now = performance.now(); if (now - self.stateT < STATE_MS) return; self.stateT = now; self.post(STATE, bytes); },
    };
  }
  on(name, fn) { (this.on1[name] || (this.on1[name] = [])).push(fn); }
  _emit(name, v) { for (const f of this.on1[name] || []) f(v); }
  send(text) {
    if (!this.open) return;
    const b = enc.encode(text), f = new Uint8Array(4 + b.length), n = this.outN++;
    new DataView(f.buffer).setUint32(0, n); f.set(b, 4);
    this.out.set(n, { f, t: performance.now() });
    this.post(TEXT, f);
  }
  _resend() {
    const now = performance.now();
    let k = 0;
    for (const o of this.out.values()) { if (now - o.t < RESEND) continue; o.t = now; this.post(TEXT, o.f); if (++k >= 20) break; }
  }
  receive(kind, d) {
    if (!this.open) return;
    if (kind === STATE) { if (this.state.onmessage) this.state.onmessage({ data: d.slice().buffer }); return; }
    if (kind === BYE) { this._end(); return; }
    if (d.length < 4) return;
    const n = new DataView(d.buffer, d.byteOffset, 4).getUint32(0);
    if (kind === ACK) { for (const k of this.out.keys()) if (k < n) this.out.delete(k); return; }
    if (kind !== TEXT) return;
    if (n >= this.inN && n < this.inN + MAX_AHEAD) this.early.set(n, dec.decode(d.subarray(4)));
    while (this.open && this.early.has(this.inN)) { const s = this.early.get(this.inN); this.early.delete(this.inN++); this._emit('data', s); }
    const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, this.inN);
    this.post(ACK, a);
  }
  _end() { if (!this.open) return; this.open = false; clearInterval(this.timer); this._emit('close'); if (this.onEnd) this.onEnd(); }
  close() { if (this.open) { this.post(BYE, new Uint8Array(0)); this._end(); } }
}

const NONE = new Uint8Array(0);
const frame = (kind, body) => { const f = new Uint8Array(1 + body.length); f[0] = kind; f.set(body, 1); return f; };
const roomOf = (base) => base.slice(9, -1);          // 'grafit-p/<20 hex digits>/'

/** Host side: answers everybody who knocks, at both servers. onConn(conn) returns false to refuse. */
export class RelayHost {
  constructor(onConn) { this.onConn = onConn; this.conns = new Map(); this.lines = []; this.closed = false; }
  async start(code) {
    const base = await relayBase(code);
    if (this.closed) return;
    if (SERVER) this._line((read) => new Server(roomOf(base), '', read));
    this._line((read) => new Broker(base, '', read));
  }
  _line(make) {
    const line = make((d) => {
      if (d.length < 9) return;
      const id = dec.decode(d.subarray(0, 8)), kind = d[8];
      if (!/^[a-z2-7]{8}$/.test(id)) return;
      const c = this.conns.get(id);
      if (kind !== HELLO) { if (c && c.line === line) c.receive(kind, d.subarray(9)); return; }
      if (c) { if (c.line === line) line.send(id, frame(OK, NONE)); return; }
      const n = new RelayConn((k, b) => line.send(id, frame(k, b)), () => line.backlog, () => this.conns.delete(id));
      n.line = line;
      this.conns.set(id, n);
      line.send(id, frame(OK, NONE));
      if (this.onConn(n) === false) n.close();
    });
    this.lines.push(line);
  }
  close() { this.closed = true; for (const c of [...this.conns.values()]) c.close(); for (const l of this.lines) l.close(); }
}

/** Guest side: resolves with an open RelayConn. abort() gives up. */
export function relayJoin(code) {
  const lines = [];
  let timer = 0, spare = 0, over = false;
  const stop = () => { clearInterval(timer); clearTimeout(spare); };
  const promise = new Promise((ok) => {
    relayBase(code).then((base) => {
      if (over) return;
      let conn = null;
      const line = (make) => {
        // An id of its own for every line, so that the host can never mix the two up.
        const id = newId(8), l = make(id, (d) => {
          if (!d.length) return;
          if (conn) { if (conn.line === l) conn.receive(d[0], d.subarray(1)); return; }
          if (d[0] !== OK || over) return;
          stop();
          conn = new RelayConn((k, b) => l.send(null, frame(k, b)), () => l.backlog, () => l.close());
          conn.line = l;
          for (const o of lines) if (o !== l) { o.send(null, frame(BYE, NONE)); o.close(); }
          ok(conn);
        });
        l.onReady = () => { if (!conn) l.send(null, frame(HELLO, NONE)); };
        lines.push(l);
      };
      const broker = () => line((id, read) => new Broker(base, id, read));
      if (SERVER) { line((id, read) => new Server(roomOf(base), id, read)); spare = setTimeout(broker, SPARE_MS); } else broker();
      timer = setInterval(() => { for (const l of lines) if (!conn && l.ready) l.send(null, frame(HELLO, NONE)); }, 1500);
    });
  });
  return { promise, abort() { over = true; stop(); for (const l of lines) l.close(); } };
}
