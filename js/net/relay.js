// The way round for networks that refuse direct connections (mobile data, offices, schools): both sides talk to a public
// message broker (MQTT 3.1.1 over a secure WebSocket) and it passes the packets on. Slower than a direct link, but it
// needs nothing except an ordinary web connection. RelayConn looks to net.js like a PeerJS connection.
//
// Topics: <base>h is read by the host, <base><guest id> by one guest. The base is a hash of the room code.
// Frame to the host: 8 characters guest id, 1 byte kind, payload. Frame to a guest: 1 byte kind, payload.

const BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const HELLO = 0, TEXT = 1, STATE = 2, BYE = 3, OK = 4, ACK = 5;
const RESEND = 350, STATE_MS = 32, MAX_AHEAD = 200;

const enc = new TextEncoder(), dec = new TextDecoder();
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const newId = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (v) => 'abcdefghijklmnopqrstuvwxyz234567'[v & 31]).join('');

export async function relayBase(code) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('grafit-patyczaki|' + code)));
  return 'grafit-p/' + Array.from(h.subarray(0, 10), (v) => v.toString(16).padStart(2, '0')).join('') + '/';
}

/** The little of MQTT that is needed: connect, subscribe, publish without receipt, keep alive, come back after a break. */
class Broker {
  constructor(topic, onMessage) {
    this.topic = topic; this.onMessage = onMessage; this.ready = false; this.dead = false; this.tries = 0;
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

const frame = (head, kind, body) => { const f = new Uint8Array(head.length + 1 + body.length); f.set(head); f[head.length] = kind; f.set(body, head.length + 1); return f; };

/** Host side: answers everybody who knocks. onConn(conn) returns false to refuse. */
export class RelayHost {
  constructor(onConn) { this.onConn = onConn; this.conns = new Map(); this.closed = false; }
  async start(code) {
    const base = await relayBase(code);
    if (this.closed) return;
    const none = new Uint8Array(0);
    this.broker = new Broker(base + 'h', (d) => {
      if (d.length < 9) return;
      const id = dec.decode(d.subarray(0, 8)), kind = d[8];
      if (!/^[a-z2-7]{8}$/.test(id)) return;
      let c = this.conns.get(id);
      if (kind === HELLO) {
        const topic = base + id, post = (k, b) => this.broker.publish(topic, frame(none, k, b));
        if (!c) {
          c = new RelayConn(post, () => this.broker.backlog, () => this.conns.delete(id));
          this.conns.set(id, c);
          post(OK, none);
          if (this.onConn(c) === false) c.close();
        } else post(OK, none);
      } else if (c) c.receive(kind, d.subarray(9));
    });
  }
  close() { this.closed = true; const b = this.broker; for (const c of [...this.conns.values()]) c.close(); if (b) b.close(); }
}

/** Guest side: resolves with an open RelayConn. abort() gives up. */
export function relayJoin(code) {
  let broker = null, timer = 0, over = false;
  const promise = new Promise((ok) => {
    relayBase(code).then((base) => {
      if (over) return;
      const id = newId(8), head = enc.encode(id), none = new Uint8Array(0);
      let conn = null;
      const post = (k, b) => broker.publish(base + 'h', frame(head, k, b));
      broker = new Broker(base + id, (d) => {
        if (!d.length) return;
        if (d[0] === OK) {
          if (conn || over) return;
          clearInterval(timer);
          conn = new RelayConn(post, () => broker.backlog, () => broker.close());
          ok(conn);
        } else if (conn) conn.receive(d[0], d.subarray(1));
      });
      broker.onReady = () => { if (!conn) post(HELLO, none); };
      timer = setInterval(() => { if (!conn && broker.ready) post(HELLO, none); }, 1500);
    });
  });
  return { promise, abort() { over = true; clearInterval(timer); if (broker) broker.close(); } };
}
