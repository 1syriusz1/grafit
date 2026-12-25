// GRAFIT relay on Cloudflare: one Durable Object per room passes packets between the host and the guests whose networks
// refuse a direct connection. It knows nothing about the game and stores nothing. Everything else is served from the repo.
//
//   wss://<worker>/relay/<room>?role=h              the host (one per room)
//   wss://<worker>/relay/<room>?role=g&id=<8 chars> a guest
// Guest -> host: the packet arrives as id (8 bytes) + packet. Host -> guest: id (8 bytes) + packet, the guest gets the packet.

const ORIGINS = /^(https:\/\/1syriusz1\.github\.io|https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev|http:\/\/localhost(:\d+)?)$/;
const ROOM = /^\/relay\/([0-9a-f]{20})$/, GUEST = /^[a-z2-7]{8}$/;
const MAX_GUESTS = 11, MAX_HOST = 70000, MAX_GUEST = 6000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/relay/')) return env.ASSETS.fetch(request);
    const room = ROOM.exec(url.pathname);
    if (!room || request.headers.get('Upgrade') !== 'websocket') return new Response('GRAFIT', { status: 404 });
    if (!ORIGINS.test(request.headers.get('Origin') || '')) return new Response('Forbidden', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(room[1]), { locationHint: 'eeur' }).fetch(request);
  },
};

export class Room {
  constructor(state) {
    this.state = state;
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));   // answered without waking the room
  }

  async fetch(request) {
    const q = new URL(request.url).searchParams, host = q.get('role') === 'h', id = q.get('id') || '';
    if (!host && !GUEST.test(id)) return new Response('Bad guest', { status: 400 });
    if (!host && this.state.getWebSockets('g').length >= MAX_GUESTS) return new Response('Full', { status: 429 });
    // Somebody coming back after a break takes his own place again.
    for (const old of this.state.getWebSockets(host ? 'h' : id)) { try { old.close(4000, 'replaced'); } catch { /* gone */ } }
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], host ? ['h'] : ['g', id]);
    pair[1].serializeAttachment(host ? 'h' : id);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  webSocketMessage(ws, data) {
    if (!(data instanceof ArrayBuffer)) return;
    const who = ws.deserializeAttachment();
    if (who === 'h') {
      if (data.byteLength < 9 || data.byteLength > MAX_HOST) return;
      const id = new TextDecoder().decode(data.slice(0, 8));
      if (GUEST.test(id)) this.pass(id, data.slice(8));
    } else {
      if (data.byteLength < 1 || data.byteLength > MAX_GUEST) return;
      const out = new Uint8Array(8 + data.byteLength);
      out.set(new TextEncoder().encode(who)); out.set(new Uint8Array(data), 8);
      this.pass('h', out);
    }
  }
  pass(tag, data) { for (const s of this.state.getWebSockets(tag)) { try { s.send(data); } catch { /* closing */ } } }
  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ } }
  webSocketError() { /* the close event follows */ }
}
