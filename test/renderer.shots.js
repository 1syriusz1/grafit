// Pictures and numbers from the real game without a person at the screen, for a headless browser:
//   msedge --headless=new --screenshot=out.png --window-size=1280,900 "http://localhost:8123/test/renderer.game.html#dark"
// The hash names a scene below, optionally with arguments: #dark/szpital/low. Without a hash the page is the plain game.
import * as M from './renderer.game.js';

const errors = [];
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 700)); ce(...a); };
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.stack) || e.reason)));

const v = (x, y, z) => ({ x, y, z });
/** Turns the lights of the current map off, whatever it says itself. */
export function night(V, dark = 1, lamps = []) {
  const m = V.G.game.map; V.R.setEnvironment({ ...m, dark, lamps }, V.G.world); return V;
}
/** The own torch, held a little to the right of and below the camera, as on a real weapon. */
export function torch(V, on = true) {
  const c = V.R.camera; c.updateMatrixWorld();
  const e = c.matrixWorld.elements, p = v(c.position.x + e[0] * 0.16 - e[4] * 0.14 - e[8] * 0.35, c.position.y + e[1] * 0.16 - e[5] * 0.14 - e[9] * 0.35, c.position.z + e[2] * 0.16 - e[6] * 0.14 - e[10] * 0.35);
  V.R.setFlashlight(on, p, v(-e[8], -e[9], -e[10])); return V;
}
const lines = [];
const say = (o) => lines.push(typeof o === 'string' ? o : JSON.stringify(o));
const maps = (a) => (a && a !== '-' ? a : 'kamienica');

export const scenes = {
  async day(map, quality = 'high', from = '0') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 1280, h: 720, quality, scale: quality === 'high' ? 1.4 : 1 });
    V.calm(); V.ticks(20); const n = V.G.game.map.pois.length, list = [];
    for (let k = 0; k < 4; k++) {
      const i = +from + k * Math.max(1, Math.floor(n / 9)); V.poi(i);
      if (k === 0) { V.figure(0, 4, -0.8); V.figure(1, 9, 1); V.ticks(3); V.poi(i); }
      V.draw(); await V.save('day' + k); list.push('day' + k);
    }
    say({ lost: V.R.lost, calls: V.R.stats.calls, tris: V.R.stats.tris, ms: V.gpu(20) });
    await M.sheet(list, 2);
  },
  async dark(map, quality = 'high', from = '0') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 1280, h: 720, quality, scale: quality === 'high' ? 1.4 : 1 });
    V.calm(); V.ticks(20); if (!(V.G.game.map.dark > 0)) night(V);
    const i = +from, P = V.poi(i); V.figure(0, 4, -0.8); V.figure(1, Math.min(P[4] - 1, 8), 1); V.ticks(3);
    const list = [], snap = async (n) => { V.draw(); await V.save(n); list.push(n); };
    torch(V, false); V.poi(i); for (let k = 0; k < 90; k++) V.R._eye(0.1, V.R.camera.position.x, V.R.camera.position.y, V.R.camera.position.z);
    await snap('nothing'); torch(V); V.draw(); V.draw(); await snap('torch');
    torch(V, false); const c = V.R.camera.position, y = V.R.camera.rotation.y;
    V.draw(); V.draw(); V.R.addLight(c.x - Math.sin(y) * 5 + Math.cos(y) * 0.6, c.y - 0.2, c.z - Math.cos(y) * 5 - Math.sin(y) * 0.6, 2.3, 1.55, 0.72, 5.6, 0.055); await snap('flash');
    V.ticks(0); for (let k = 0; k < 8; k++) V.draw();
    const f = v(c.x - Math.sin(y) * 7, c.y, c.z - Math.cos(y) * 7);
    for (let k = 0; k < 12; k++) { V.R.setSpot(1, true, f, v(Math.sin(y + 0.05), 0, Math.cos(y + 0.05))); V.draw(); } await snap('glare');
    V.R.setSpot(1, false); say({ lost: V.R.lost, ms: V.gpu(20), calls: V.R.stats.calls });
    await M.sheet(list, 2);
  },
  /** The running game through the player's own eyes, whole and in detail. what: day, torch, shot */
  async play(map, quality = 'high', what = 'day', poi = '0', turn = '0') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 1600, h: 900, quality, scale: quality === 'high' ? 1.3 : 1 }), G = V.G, R = V.R;
    V.calm(); G.input.locked = G.input.enabled = true; V.ticks(400);
    if ((what === 'torch' || what === 'shot') && !(G.game.map.dark > 0)) night(V);
    const me = G.game.local, P = V.poi(+poi, +turn); if (me) { me.body.x = P[0]; me.body.y = P[1]; me.body.z = P[2]; me.yaw = P[3]; if (me.cmd) me.cmd.yaw = P[3]; G.player.yaw = P[3]; G.player.pitch = -0.06; me.weapon.light = what === 'torch' || what === 'shot'; }
    V.ticks(20); V.poi(+poi, +turn); R.viewRoot.visible = true; V.figure(0, Math.min(P[4] - 0.8, 3.5), -0.7); V.figure(1, Math.min(P[4] - 0.6, 7), 0.8);
    if (what === 'shot') G.input.keys.add('Mouse0');
    V.ticks(what === 'shot' ? 5 : 90);
    if (what === 'paint') { const live = (n) => { for (let i = 0; i < n; i++) V.ticks(1); }; V.G.input.keys.add('Mouse0'); live(70); V.G.input.keys.delete('Mouse0'); live(60); }
    const k = V.copy(), W = innerWidth, H = innerHeight, o = V.o; o.width = W; o.height = H; o.style.width = W + 'px'; o.style.height = H + 'px';
    o.getContext('2d').drawImage(k, 0, 0, W, W * 9 / 16); const g = o.getContext('2d'), y = W * 9 / 16 + 4;
    for (const [i, [cx, cy]] of [[600, 330], [120, 420], [1080, 560]].entries()) g.drawImage(k, cx, cy, W / 3, H - y, i * W / 3, y, W / 3 - 4, H - y);
    say({ lost: R.lost, map: G.game.map.id, dark: G.game.map.dark, light: !!(me && me.weapon.light), spot: Array.from(R._sp.slice(0, 9)).map((x) => +x.toFixed(2)), calls: R.stats.calls });
    document.getElementById('ui').style.display = 'none';
  },
  /** Somebody else's beam seen from the side, dust in the own one close up, and how much the picture trembles in a slow pan. */
  async beam(map, quality = 'high', from = '2') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 1280, h: 720, quality, scale: quality === 'high' ? 1.4 : 1 }), R = V.R;
    V.calm(); V.ticks(20); if (!(V.G.game.map.dark > 0)) night(V);
    const P = V.poi(+from), c = R.camera.position, y = R.camera.rotation.y, f = v(-Math.sin(y), 0, -Math.cos(y)), s = v(Math.cos(y), 0, -Math.sin(y));
    torch(V, false); const d = Math.min(P[4] - 1.5, 4.5), side = 0.7;
    for (let k = 0; k < 12; k++) { R.setSpot(1, true, v(c.x + f.x * d + s.x * side, c.y - 0.1, c.z + f.z * d + s.z * side), v(-s.x * 0.5 - f.x * 0.45, -0.08, -s.z * 0.5 - f.z * 0.45)); V.draw(1 / 60); }
    const a = V.copy(); R.setSpot(1, false); torch(V); for (let k = 0; k < 8; k++) V.draw(1 / 60); const b = V.copy();
    const o = V.o, W = innerWidth, H = innerHeight; o.width = W; o.height = H; o.style.width = W + 'px'; o.style.height = H + 'px';
    const g = o.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, W, H);
    g.drawImage(a, 0, 0, W * 0.7, W * 0.7 * 9 / 16); g.imageSmoothingEnabled = false; g.drawImage(b, 440, 160, 400, 300, W * 0.7 + 4, 0, W * 0.3 - 4, (W * 0.3 - 4) * 0.75);
    g.drawImage(b, 560, 260, 160, 120, W * 0.7 + 4, W * 0.225 + 4, W * 0.3 - 4, (W * 0.3 - 4) * 0.75);
    say({ torch: V.shimmer(), lost: R.lost }); torch(V, false); R.setEnvironment({ ...V.G.game.map, dark: 0, ambient: 0.6 }, V.G.world); say({ day: V.shimmer() });
  },
  /** How much the picture trembles in a slow pan and what loading costs; also for an older renderer. */
  async still(map, quality = 'high') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 1280, h: 720, quality, scale: 1 }), R = V.R, G = V.G, n = G.game.map.pois.length;
    V.calm(); V.ticks(20);
    for (let k = 0; k < 4; k++) { V.poi(Math.floor(k * n / 4)); say({ poi: Math.floor(k * n / 4), slow: V.shimmer(0.0006), quick: V.shimmer(0.004) }); }
    let t = performance.now(); R.setEnvironment({ ...G.game.map, group: null }, G.world); const vol = performance.now() - t;
    t = performance.now(); R.setEnvironment(G.game.map, G.world); say({ volumeMs: Math.round(vol), tagMs: Math.round(performance.now() - t - vol) });
    t = performance.now(); await R.warmup(); say({ warmupMs: Math.round(performance.now() - t) });
    const jump = []; for (const q of ['low', 'high', 'medium', 'high', 'low', 'medium']) { const a = performance.now(); R.setQuality(q); V.draw(); const px = new Uint8Array(4); R.ctx.readPixels(0, 0, 1, 1, R.ctx.RGBA, R.ctx.UNSIGNED_BYTE, px); jump.push(q + ' ' + Math.round(performance.now() - a)); }
    say({ switchMs: jump, lost: R.lost });
  },
  /** Every map in every quality for a moment, with torch and shots, then a lost and restored context: is anything wrong? */
  async health(list = 'podworko,strych,kamienica,drukarnia') {
    let V = null; const t0 = performance.now();
    for (const map of list.split(',')) {
      V = await M.open({ map, mode: 'ffa', players: 6, w: 960, h: 540, quality: 'high', scale: 1 }); const G = V.G, R = V.R, row = [];
      G.input.locked = G.input.enabled = true; const from = performance.now(); let worst = 0;
      for (const q of ['high', 'low', 'medium']) {
        R.setQuality(q); G.game.local.weapon.light = true; G.input.keys.add('Mouse0');
        for (let i = 0; i < 40; i++) { const a = performance.now(); V.ticks(1); if (i) worst = Math.max(worst, performance.now() - a); }
        G.input.keys.delete('Mouse0'); for (let i = 0; i < 10; i++) V.ticks(1);
        row.push(q[0] + ':' + R.stats.calls + '/' + Math.round(R.stats.tris / 1000) + 'k');
      }
      say(map + ' dark ' + G.game.map.dark + '  ' + row.join(' ') + '  worst js ' + worst.toFixed(1) + ' ms  gl error ' + R.ctx.getError() + (R.lost ? ' LOST' : '') + '  ' + Math.round(performance.now() - from) + ' ms');
    }
    const R = V.R, ext = R.ctx.getExtension('WEBGL_lose_context'), mean = () => { V.draw(); const a = V.pixels(); let s = 0; for (let i = 1; i < a.length; i += 4) s += a[i]; return +(s / a.length * 4 / 255).toFixed(3); };
    V.calm(); V.poi(0); torch(V); V.draw(); const before = mean(); ext.loseContext(); await new Promise((r) => setTimeout(r, 300)); const lost = R.lost; ext.restoreContext(); await new Promise((r) => setTimeout(r, 900));
    torch(V); V.draw(); say({ context: [before, lost, R.lost, mean()], total: Math.round(performance.now() - t0) }); V.o.width = V.o.height = 10;
  },
  /** Milliseconds of each pass, and of the world pass with parts of its shader cut out. */
  async cost(map, quality = 'low', size = '1280x720', lit = 'day') {
    const [w, h] = size.split('x').map(Number), V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w, h, quality, scale: 1 }), R = V.R, gl = R.ctx, px = new Uint8Array(4);
    const { sketchMaterial } = await import('../js/render/materials.js'), mat = sketchMaterial('static'), src = mat.fragmentShader;
    V.calm(); V.ticks(20); const n = V.G.game.map.pois.length; if (lit === 'torch' && !(V.G.game.map.dark > 0)) night(V);
    const read = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    const world = () => { R.gl.setRenderTarget(R.rt); gl.clearBufferfv(gl.DEPTH, 0, new Float32Array([1])); R.gl.render(R.scene, R.camera); };
    const time = (extra) => { const v = []; for (let k = 0; k < 4; k++) for (let r = 0; r < 3; r++) { V.poi(Math.floor(k * n / 4)); if (lit === 'torch') torch(V); V.draw(); read(); const t = performance.now(); for (let q = 0; q < 6; q++) { V.draw(1 / 120); if (extra) for (let i = 0; i < 3; i++) extra(); } read(); (v[k] = v[k] || []).push((performance.now() - t) / 6); } return v.reduce((s, a) => s + Math.min(...a), 0) / 4; };
    const base = time(), out = { frame: base, trace: (time(() => R._quad(R.trace[R.tier], R.edge)) - base) / 3, page: (time(() => R._quad(R.post[R.tier], null)) - base) / 3, air: (time(() => R._quad(R.air[R.tier], R.beam)) - base) / 3, world: (time(world) - base) / 3 };
    const cut = { full: (s) => s, noGrain: (s) => s.replace('vec2 mark = texture(uGrain, vec3(cell, vS.x)).rg * vS.z;', 'vec2 mark = vec2(0.2, 0.1);'), oneHatch: (s) => s.replace(/vec4 h = mix\(.*?\);\n/s, 'vec4 h = texture(uHatch, p * exp2(-oe));\n'), flat: (s) => s.replace('vec3 L = lightAt(vW, n, (h.ga - 0.4) * 2.2, 0.0);', 'vec3 L = vec3(0.6);'), nothing: (s) => s.replace('void main() {', 'void main() { if (vI.x >= 0.0) { oColor = vec4(vC, 1.0); oNormal = vec4(normalize(vN) * 0.5 + 0.5, vI.x); return; }') };
    for (const k in cut) { mat.fragmentShader = cut[k](src); mat.needsUpdate = true; V.draw(); out['world ' + k] = (time(world) - time()) / 3; }
    for (const k in out) out[k] = +out[k].toFixed(2); say(R.stats.gpu); say(out); V.o.width = V.o.height = 10;
  },
  /** Which part of the light makes a place as bright as it is: mean tone of the frame with parts switched off. */
  async light(map, poi = '2') {
    const V = await M.open({ map: maps(map), mode: 'ffa', players: 4, w: 640, h: 360, quality: 'high', scale: 1 }), R = V.R;
    const S = (await import('../js/render/materials.js')).sketch;
    V.calm(); V.ticks(20); const P = V.poi(+poi), c = R.camera.position, lo = S.uVolMin.value, inv = S.uVolInv.value, W = R._vol;
    const mean = () => { V.draw(); const a = V.pixels(); let s = 0; for (let i = 0; i < a.length; i += 4) s += a[i + 1]; return +(s / (a.length / 4) / 255).toFixed(3); };
    const at = (x, y, z) => { const i = Math.round((x - lo.x) * inv.x * (W.nx - 1)), j = Math.round((y - lo.y) * inv.y * (W.ny - 1)), k = Math.round((z - lo.z) * inv.z * (W.nz - 1)), o = ((k * W.ny + j) * W.nx + i) * 4; return Array.from(W.data.slice(o, o + 4)); };
    say({ at: P.map((x) => +x.toFixed(1)), vol: at(c.x, c.y, c.z), lamps: V.G.game.map.lamps.length, sun: S.uSunStrength.value, amb: S.uAmbient.value, cfg: S.uShadowCfg.value.toArray(), box: V.G.game.map.bounds });
    let sky = 0, n = 0; for (let i = 3; i < W.data.length; i += 4) { sky += W.data[i]; n++; } say({ meanSky: sky / n });
    const d = S.uSunDir.value, hit = {}; say({ sunBlocked: V.G.world.raycast(c.x, c.y, c.z, d.x, d.y, d.z, 60, hit, 'sight'), t: hit.t, mat: hit.mat });
    R.bakeShadows(V.G.game.map.bounds, V.G.game.map.sun.dir); say({ bakedAgain: mean() });
    say(V.G.game.map.group.children.map((o) => (o.name || o.type) + (o.isLOD ? '*' + o.children[0].visible : '') + (o.userData.noShadow ? '-' : '')).join(' '));
    const T3 = V.G.THREE, ray = new T3.Raycaster(c.clone(), d.clone(), 0.05, 60); ray.layers.enableAll();
    V.G.game.map.group.updateMatrixWorld(true);
    say(V.G.game.map.group.children.map((o) => { const h = []; (o.isLOD ? o.children[0] : o).raycast(ray, h); const m = o.isLOD ? o.children[0] : o; return (m.geometry ? m.geometry.index.count / 3 : 0) + ':' + h.slice(0, 3).map((q) => q.distance.toFixed(1)).join(',') + (m.layers.mask >>> 0).toString(16); }).join(' | '));
    const I = R.gl.info; I.reset(); R.bakeShadows(V.G.game.map.bounds, V.G.game.map.sun.dir); say({ bakeTris: I.render.triangles, calls: I.render.calls, near: R.shadowCam.near, far: R.shadowCam.far, l: R.shadowCam.left, r: R.shadowCam.right, b: R.shadowCam.bottom, t: R.shadowCam.top });
    { const q = c.clone().applyMatrix4(S.uShadowMat.value); say({ seat: q.toArray(), dyn: S.uDynCfg.value.toArray(), pts: S.uPointCount.value, pc: Array.from(S.uPointCol.value.slice(0, 8)), spots: S.uSpotCount.value }); }
    say({ all: mean() }); const s = S.uSunStrength.value; S.uSunStrength.value = 0; say({ noSun: mean() }); const a = S.uAmbient.value; S.uAmbient.value = 0; say({ noSunNoAmbient: mean() }); S.uSunStrength.value = s; say({ onlySun: mean() }); S.uAmbient.value = a;
  },
  /** Milliseconds per frame: plain, own torch, own torch with three others and a shot every fourth frame. */
  async perf(map, quality = 'high', size = '1920x1080', fx = 'all') {
    const [w, h] = size.split('x').map(Number), V = await M.open({ map: maps(map), mode: 'ffa', players: 8, w, h, quality, scale: 1 });
    V.calm(); V.ticks(20); const n = V.G.game.map.pois.length, gl = V.R.ctx, px = new Uint8Array(4), out = { gpu: V.R.stats.gpu, size: [V.R._iw, V.R._ih] };
    const run = (name, f) => {
      const best = [];
      for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) {
        const i = Math.floor(k * n / 4); V.poi(i); if (f) f(0, r); V.draw(1 / 60); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const t = performance.now(); let js = 0;
        for (let q = 0; q < 12; q++) { if (f) f(q, r); const a = performance.now(); V.draw(1 / 120); js += performance.now() - a; }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); (best[k] = best[k] || []).push([(performance.now() - t) / 12, js / 12]);
      }
      const m = best.map((b) => b.sort((a, c) => a[0] - c[0])[1]);
      out[name] = { ms: m.map((x) => +x[0].toFixed(2)), js: +(m.reduce((s, x) => s + x[1], 0) / 4).toFixed(2), calls: V.R.stats.calls, tris: V.R.stats.tris };
    };
    run('day'); if (!V.R._lightShadows) { for (const k in out) say(k + ' ' + JSON.stringify(out[k])); return; }
    if (!(V.G.game.map.dark > 0)) night(V);
    run('dark'); run('torch', () => torch(V)); 
    run('battle', (q) => {
      torch(V); const c = V.R.camera.position, y = V.R.camera.rotation.y;
      for (let k = 1; k < 4; k++) { const a = y + (k - 2) * 0.35, d = 4 + k; V.R.setSpot(k, true, v(c.x - Math.sin(a) * d, c.y, c.z - Math.cos(a) * d), v(Math.sin(a + k), 0, Math.cos(a + k))); }
      if (q % 4 === 0) V.R.addLight(c.x - Math.sin(y) * 4, c.y, c.z - Math.cos(y) * 4, 2.3, 1.55, 0.72, 5.6, 0.055);
    });
    for (const k in out) say(k + ' ' + JSON.stringify(out[k])); V.o.width = V.o.height = 10;
  },
};

if (location.hash.length > 1) {
  const hold = document.body.appendChild(document.createElement('iframe')); hold.style.display = 'none'; hold.contentDocument.open();
  const [name, ...args] = decodeURIComponent(location.hash.slice(1)).split('/');
  const note = document.createElement('pre'); note.style.cssText = 'position:fixed;left:0;bottom:0;z-index:10000;margin:0;padding:4px 8px;max-width:100%;white-space:pre-wrap;background:#fff;color:#000;font:12px/1.35 monospace';
  Promise.race([scenes[name](...args), new Promise((r, j) => setTimeout(() => j(new Error('45 s are over')), 45000))])
    .catch((e) => say(String((e && e.stack) || e)))
    .finally(() => { note.textContent = [...lines, ...errors.slice(0, 5)].join('\n'); document.body.appendChild(note); hold.contentDocument.close(); });
}
