// Tools for judging the picture inside the real game. In the console of http://localhost:8123/ :
//   const V = await (await import('/test/renderer.game.js')).open({ map: 'podworko', w: 1920, h: 1080, quality: 'high' });
//   V.pose(x, y, z, yaw, pitch); V.draw(); V.show();              whole frame on an overlay canvas
//   V.show([[x, y, w, h, zoom], ...]);                           crops side by side, nearest-neighbour zoom
//   V.shimmer(...)                                               mean and tail of the change between frames of a slow pan
//   V.gpu(n)                                                     milliseconds per frame, measured with readPixels
// Frames are drawn synchronously, so everything also works in a background tab.

export async function open({ map = 'podworko', mode = 'duel', players = 2, w = 1920, h = 1080, quality = 'high', scale = 1, freeze = true, start = true } = {}) {
  while (!window.GRAFIT) await new Promise((r) => setTimeout(r, 200));
  const G = window.GRAFIT, R = G.renderer, gl = R.ctx;
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = () => 0;                       // stop the game's own loop: time is ours now
  if (start) {
    window.requestAnimationFrame = raf;
    G.input.lock = () => {};
    await G.startSolo({ mode, players, map, rounds: 5, skill: 0.5 });
    window.requestAnimationFrame = () => 0; await new Promise((r) => setTimeout(r, 120));
  }
  G.settings.quality = quality; R.applySettings(G.settings); R.setQuality(quality);
  const c = R.canvas;
  c.style.width = w + 'px'; c.style.height = h + 'px';
  Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
  R.fixedScale = scale; R._dirty = true;
  let o = document.getElementById('v-overlay');
  if (!o) { o = document.createElement('canvas'); o.id = 'v-overlay'; o.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;background:#777'; document.body.appendChild(o); }
  const fx = { time: 10, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.7, grain: 0.6, indoor: 0 };
  const px = new Uint8Array(4);
  const V = window.V = {
    G, R, fx, o, t: performance.now(),
    ticks(n = 60, dt = 1 / 120) { for (let i = 0; i < n; i++) G.tick(V.t += dt * 1000, i === n - 1); return V; },
    calm() { for (const a of G.game.actors) a.brain = null; return V; },
    pose(x, y, z, yaw, pitch = 0, view = false) {
      const cam = R.camera; cam.position.set(x, y, z); cam.rotation.set(pitch, yaw, 0, 'YXZ'); cam.fov = R.baseFov;
      R.viewRoot.visible = view; return V;
    },
    /** Stands at the i-th landmark, looks where the view is longest. Returns [x, y, z, yaw, distance]. */
    poi(i, turn = 0, pitch = -0.06) {
      const m = G.game.map, l = m.pois.length ? m.pois : m.spawns.ffa, p = l[i % l.length], hit = {};
      let best = 0, yaw = 0;
      for (let k = 0; k < 24; k++) {
        const a = k / 24 * Math.PI * 2, d = G.world.raycast(p.x, p.y + 1.5, p.z, -Math.sin(a), 0, -Math.cos(a), 40, hit, 'sight') ? hit.t : 40;
        if (d > best) { best = d; yaw = a; }
      }
      V.pose(p.x, p.y + 1.55, p.z, yaw + turn, pitch); return [p.x, p.y, p.z, yaw + turn, best];
    },
    /** Puts bot k (frozen by calm()) `dist` metres in front of the camera, `side` metres to the right. */
    figure(k, dist, side = 0, turn = 2.6) {
      const a = G.game.actors.filter((q) => q !== G.game.local)[k], cam = R.camera, y = cam.rotation.y;
      a.body.x = cam.position.x - Math.sin(y) * dist + Math.cos(y) * side; a.body.z = cam.position.z - Math.cos(y) * dist - Math.sin(y) * side;
      a.body.y = G.world.floorBelow(a.body.x, cam.position.y, a.body.z, 6); a.body.vx = a.body.vz = 0; a.yaw = y + turn; if (a.cmd) a.cmd.yaw = a.yaw;
      return V;
    },
    draw(dt = 0) { V.fx.time += dt; R.render(1 / 60, V.fx); return V; },
    copy() { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d').drawImage(c, 0, 0); return k; },
    show(crops, from) {
      V.draw(); const src = from || c;
      const W = innerWidth, H = innerHeight; o.width = W; o.height = H; o.style.width = W + 'px'; o.style.height = H + 'px';
      const g = o.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, W, H);
      if (!crops) { const s = Math.min(W / src.width, H / src.height); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, src.width * s, src.height * s); return V; }
      g.imageSmoothingEnabled = false; let x = 0, y = 0, row = 0;
      for (const [cx, cy, cw, ch, z = 1, img] of crops) {
        if (x + cw * z > W + 2) { x = 0; y += row + 6; row = 0; }
        g.drawImage(img || src, cx, cy, cw, ch, x, y, cw * z, ch * z); x += cw * z + 6; row = Math.max(row, ch * z);
      }
      return V;
    },
    pixels() { const a = new Uint8Array(c.width * c.height * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; },
    /** Slow pan: yaw in steps far below a pixel to a few pixels. Compares each frame with the average of its neighbours. */
    shimmer(step = 0.0006, n = 9, grain = 0) {
      const y0 = R.camera.rotation.y, keep = V.fx.grain; V.fx.grain = grain;
      const L = [];
      for (let i = 0; i < n; i++) {
        R.camera.rotation.y = y0 + step * i; V.fx.camYawVel = step * 120; V.draw(0);
        const p = V.pixels(), l = new Uint8Array(p.length / 4);
        for (let k = 0; k < l.length; k++) l[k] = (p[k * 4] * 3 + p[k * 4 + 1] * 6 + p[k * 4 + 2]) / 10;
        L.push(l);
      }
      let sum = 0, cnt = 0, big = 0;
      for (let i = 1; i < n - 1; i++) for (let k = 0; k < L[0].length; k += 3) {
        const d = Math.abs(L[i][k] - 0.5 * (L[i - 1][k] + L[i + 1][k])); sum += d; cnt++; if (d > 24) big++;
      }
      R.camera.rotation.y = y0; V.fx.grain = keep; V.fx.camYawVel = 0;
      return { mean: +(sum / cnt).toFixed(3), popPercent: +(big / cnt * 100).toFixed(3) };
    },
    gpu(n = 60) {
      V.draw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t = performance.now(); for (let i = 0; i < n; i++) V.draw(1 / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return +((performance.now() - t) / n).toFixed(2);
    },
    async save(name) { const b = await new Promise((r) => V.copy().toBlob(r)); await (await caches.open('v-shots')).put('/' + name, new Response(b)); return name; },
    async load(name) { const r = await (await caches.open('v-shots')).match('/' + name); return createImageBitmap(await r.blob()); },
  };
  return V;
}

/** The same views of the given maps, saved under `tag` for a comparison before and after a change. */
export async function suite(tag, maps, opts = {}) {
  const out = {};
  for (const m of maps) {
    const V = window.V = await open({ map: m, mode: 'ffa', players: 4, ...opts });
    V.calm(); V.ticks(30);
    const n = V.G.game.map.pois.length;
    for (let i = 0; i < 4; i++) {
      const k = Math.floor(i * n / 4), P = V.poi(k);
      if (i % 2 === 0) { V.figure(0, 4, -0.8); V.figure(1, Math.min(P[4] - 1.5, 9), 1); V.figure(2, Math.min(P[4] - 1, 17), -1.5); V.ticks(3); }
      V.poi(k); V.draw(); await V.save(tag + '-' + m + '-' + i);
    }
    V.poi(0); out[m] = { gpu: V.gpu(40), ...V.shimmer() };
  }
  return out;
}

/** Saved pictures side by side on the overlay. */
export async function sheet(names, cols = 2, crop = null) {
  const V = window.V, W = innerWidth, H = innerHeight, o = V.o, g = o.getContext('2d');
  o.width = W; o.height = H; o.style.width = W + 'px'; o.style.height = H + 'px'; g.imageSmoothingQuality = 'high';
  g.fillStyle = '#777'; g.fillRect(0, 0, W, H);
  for (let k = 0; k < names.length; k++) {
    const im = await V.load(names[k]), c = crop || [0, 0, im.width, im.height], w = W / cols - 3, h = w * c[3] / c[2];
    g.drawImage(im, c[0], c[1], c[2], c[3], (k % cols) * (w + 6), Math.floor(k / cols) * (h + 6), w, h);
  }
}

/** Shows one channel of the tracing pass: 0 lines, 1 contact shade, 2 figures, 3 sky. */
export function channel(ch) {
  const V = window.V, R = V.R, w = R._iw, h = R._ih, a = new Uint8Array(w * h * 4), W = innerWidth, H = innerHeight, o = V.o;
  R.gl.readRenderTargetPixels(R.edge, 0, 0, w, h, a);
  const k = document.createElement('canvas'); k.width = w; k.height = h;
  const g = k.getContext('2d'), im = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = a[((h - 1 - y) * w + x) * 4 + ch], i = (y * w + x) * 4; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  o.width = W; o.height = H; o.style.width = W + 'px'; o.style.height = H + 'px'; o.getContext('2d').drawImage(k, 0, 0, W, H);
}

/** A frozen scene with figures at 4 and 9 m, ready to look at. */
export async function prep(quality = 'high', scale = 1.4, map = 'drukarnia', w = 1920, h = 1080, poi = 0) {
  const V = await open({ map, mode: 'ffa', players: 4, quality, w, h, scale });
  V.calm(); V.ticks(20); V.poi(poi); V.figure(0, 4, -0.8); V.figure(1, 9, 1); V.ticks(3); V.poi(poi); V.draw();
  return V;
}

/** Interleaved timing of post variants: { name: () => void before drawing }, so other load on the GPU cancels out. */
export function race(variants, rounds = 6, n = 12) {
  const V = window.V, sum = {}, names = Object.keys(variants);
  for (const k of names) sum[k] = [];
  for (let r = 0; r < rounds; r++) for (const k of names) { variants[k](); sum[k].push(V.gpu(n)); }
  const out = {}; for (const k of names) { sum[k].sort((a, b) => a - b); out[k] = [sum[k][0], sum[k][rounds >> 1]]; }
  return out;                                                   // [best, median] in ms
}

/** The current view under many states: list of [label, fx overrides]. Tiled on the overlay. */
export async function states(list, cols = 3) {
  const V = window.V, keep = { ...V.fx }, W = innerWidth, H = innerHeight, o = V.o, shots = [];
  for (const [, f] of list) {
    Object.assign(V.fx, keep, f, f.flash ? { flash: 0 } : null); V.draw(); if (f.flash) { V.fx.flash = f.flash; V.draw(); }
    shots.push(V.copy());
  }
  Object.assign(V.fx, keep);
  o.width = W; o.height = H; const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.font = '18px sans-serif'; g.fillStyle = '#777'; g.fillRect(0, 0, W, H);
  const w = W / cols, h = w * 9 / 16;
  shots.forEach((s, k) => { const x = (k % cols) * w, y = Math.floor(k / cols) * h; g.drawImage(s, x, y, w - 3, h - 3); g.fillStyle = '#c00'; g.fillText(list[k][0], x + 8, y + 22); });
}

/**
 * Runs the resolution governor against an imaginary GPU, no drawing involved.
 * cost: [low, medium, high] milliseconds at scale 1; hz: refresh rate; tier: the tier 'auto' starts in.
 * Returns the moments at which the tier or the scale changed.
 */
export function governor({ cost, hz = 120, tier = 1, seconds = 60, strong = false, timer = true, target = 120, jsMs = 1 }) {
  const V = window.V, R = V.R, g = R._gov, keep = { q: R.quality, timer: R.timer, fixed: R.fixedScale, strong: R._strong, auto: R._autoStart, wait: R._climbWait, climbed: R._climbed, last: R._lastNow, fps: R.targetFps };
  R.timer = timer ? keep.timer || {} : null; R.fixedScale = 0; R._strong = strong; R._autoStart = tier; R._climbWait = 12; R._climbed = 0; R.targetFps = target;
  R.scale = 1; R.setQuality('auto'); R._top = 0; R.resize(); g.refresh = 0; g.wait = 4; g.top = 0; R._resetGovernor();
  let now = 1e6; g.t = now; R._lastNow = now;
  const log = [], step = 1000 / hz; let was = '', frames = 0;
  while (now < 1e6 + seconds * 1000) {
    const ms = cost[R.tier] * R.scale * R.scale, busy = Math.max(ms, jsMs), iv = Math.ceil(busy / step - 1e-6) * step;
    now += iv; frames++;
    R._lastNow = now; g.iv[g.ivn % 90] = iv; g.ivn++;
    if (timer && frames % 4 === 0) { if (g.skip > 0) g.skip--; else { g.ema = g.n ? g.ema + (ms - g.ema) * 0.15 : ms; g.n++; } }
    R._govern(now);
    if (R._dirty) R.resize();
    const s = R.tier + '@' + R.scale.toFixed(2);
    if (s !== was) { log.push(((now - 1e6) / 1000).toFixed(1) + 's ' + s); was = s; }
  }
  R.timer = keep.timer; R.fixedScale = keep.fixed; R._strong = keep.strong; R._autoStart = keep.auto; R._climbWait = keep.wait; R._climbed = keep.climbed; R.targetFps = keep.fps; R._lastNow = keep.last;
  R.setQuality(keep.q); R._dirty = true;
  return { end: was, changes: log.length, fps: Math.round(frames / seconds), log: log.length > 14 ? [...log.slice(0, 7), '...', ...log.slice(-6)] : log };
}

/** Many frames of one motion in a single image. step(i) moves the world or the camera before frame i. */
export async function strip(n, cols, step, crop, z = 1) {
  const V = window.V, W = innerWidth, H = innerHeight, o = V.o, shots = [];
  for (let i = 0; i < n; i++) { step(i); V.draw(1 / 60); shots.push(V.copy()); }
  o.width = W; o.height = H; const g = o.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, W, H);
  shots.forEach((s, i) => g.drawImage(s, ...crop, (i % cols) * (crop[2] * z + 4), Math.floor(i / cols) * (crop[3] * z + 4), crop[2] * z, crop[3] * z));
}
