// Recoil through the whole chain without a picture: real Actor, Player, World and ViewModel, a floor and a wall.
// Load it in test/viewmodel.html?numbers :  const G = await import('/test/viewmodel.recoil.js')
//   G.burst('sokol', { keys: ['Mouse2'], n: 12, pull: 'hold', path: true })   where the rounds of one burst really go
//   G.table(ids)      the same burst held well, held badly, left alone, for every automatic weapon
//   G.fuzz(seconds)   G.reloads()    random play and every reload with random modifications
//   G.torch()         the light leaves the lens of the fitted torch and follows the barrel
import * as THREE from 'three';
import { World } from '../js/world/world.js';
import { Actor } from '../js/game/actor.js';
import { Player } from '../js/game/player.js';
import { Input } from '../js/core/input.js';
import { DEFAULTS } from '../js/core/settings.js';
import { WEAPONS, WEAPON_IDS, modChoices } from '../js/weapons/defs.js';
import { ViewModel } from '../js/weapons/viewmodel.js';

const DEG = Math.PI / 180, DT = 1 / 120, noop = () => {};
const settings = JSON.parse(JSON.stringify(DEFAULTS));
const world = new World();
world.addBox(-40, -1, -70, 40, 0, 40, 'concrete'); world.addBox(-40, 0, -70, 40, 30, -69, 'concrete'); world.build();
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 200), input = new Input(document.createElement('canvas'), settings);
const audio = new Proxy({}, { get: () => noop }), renderer = { camera };
export const vm = new ViewModel({ viewRoot: new THREE.Group(), settings, world, audio, fx: { shell: noop, dropMag: noop }, camera });
export const player = new Player({ settings, input, renderer, viewmodel: vm, world, audio });
const o = new THREE.Vector3(), d = new THREE.Vector3(), shots = [];
const hooks = new Proxy({
  onEquip(a) { const w = a.weapon; vm.equip(w.id, { ...w.mods, laser: w.laser, light: w.light }); },
  onShot(a) { player.getShot(camera, o, d); shots.push([Math.atan2(d.x, -d.z), Math.asin(d.y)]); vm.fire({ last: a.weapon.ammo === 0 }); player.onShot(a.weapon.def); },
  onCycle(a, t) { vm.startCycle(t); }, onReload(a, e, t, n) { vm.startReload(e, t, n); }, onReloadEnd(a, c) { if (c) vm.cancelReload(); }, onShell() { vm.shellLoaded(); },
  onStep(a, l) { player.onStep(l); vm.footstep(l); }, onLand(a, v) { player.onLand(v); vm.land(v); },
}, { get: (t, k) => t[k] || noop });
let me = null;
export function step(dt = DT) {
  input.locked = input.enabled = true;
  player.readInput(dt, true);
  me.step(dt); me.cmd.reload = false; me.cmd.slot = 0;
  player.update(dt); player.applyCamera(camera);
  input.hits.clear(); input.dx = input.dy = input.wheel = 0;
}
export function run(t) { for (let i = 0, n = Math.round(t / DT); i < n; i++) step(); }
export function hold(id, m = {}) {
  const two = WEAPONS[id].slot === 2;
  me = new Actor(1, 'local', { name: 'T', color: '#345', loadout: { primary: two ? 'sokol' : id, secondary: two ? id : 'szpak', throwable: 'frag', mods: { [id]: { sight: 'iron', muzzle: 'none', grip: 'none', mag: 'std', laser: false, light: false, ...m } } } }, world, hooks);
  input.release(); player.reset(); player.attach(me);
  me.spawn(0, 0, 30, 0); me.alive = true; me.frozen = false;
  if (two) { me.slot = 2; me.weapon = me.slots[2]; }
  me.weapon.state = 'idle'; player.onSpawn(); hooks.onEquip(me); run(1.6);
  return me;
}
/** keys: held keys. pull: 0 nothing, 'hold' = a practised player who corrects what he saw 0.15 s ago. Degrees, + = right, up. */
export function burst(id, q = {}) {
  hold(id, q.mods); const w = me.weapon;
  w.mode = q.mode || w.def.modes[0]; w.ammo = 200;
  for (const k of q.keys || []) { input.keys.add(k); input.hits.add(k); }
  run(1.1);
  const brace = me.brace(), seen = [], n = q.n || 12; let t = 0, ix = 0, iy = 0;
  input.dy = 1; player.readInput(DT, true); const k = player.mouseY || 1e-3; player.aimPitch += k; input.dy = 0;
  shots.length = 0; input.keys.add('Mouse0'); input.hits.add('Mouse0');
  let lo = 0, hi = 0, cam0 = camera.rotation.x;
  while (shots.length < n && t < 5) {
    if (q.pull === 'hold' && shots.length) {
      player.getShot(camera, o, d); seen.push([Math.atan2(d.x, -d.z) - shots[0][0], Math.asin(d.y) - shots[0][1]]);
      const s = seen[seen.length - 19];
      if (s) { ix += s[0] * DT; iy += s[1] * DT; input.dx = -(s[0] * 3 + ix * 7) * DT / k; input.dy = (s[1] * 3 + iy * 7) * DT / k; }
    }
    if (w.mode === 'semi') { input.hits.add('Mouse0'); if ((t * 120 | 0) % 8 < 4) input.keys.add('Mouse0'); else input.keys.delete('Mouse0'); }
    step(); t += DT;
    const c = (camera.rotation.x - cam0) / DEG; lo = Math.min(lo, c); hi = Math.max(hi, c);
  }
  input.release();
  const p = shots.map((s) => [(s[0] - shots[0][0]) / DEG, (s[1] - shots[0][1]) / DEG]);
  const rms = (i) => Math.sqrt(p.reduce((a, s) => a + s[i] * s[i], 0) / p.length), end = p[p.length - 1];
  return { id, brace: +brace.toFixed(2), x: +rms(0).toFixed(2), y: +rms(1).toFixed(2), end: end.map((v) => +v.toFixed(1)), cam: [+lo.toFixed(1), +hi.toFixed(1)], path: q.path ? p.map((s) => s.map((v) => +v.toFixed(1)).join(',')).join(' ') : '' };
}
const AVG = 4;
function mean(id, q) { let x = 0, y = 0, b = 0, ex = 0, ey = 0, c = 0; for (let i = 0; i < AVG; i++) { const r = burst(id, q); x += r.x; y += r.y; b = r.brace; ex += r.end[0]; ey += r.end[1]; c = Math.max(c, r.cam[1]); } return `b${b} x${(x / AVG).toFixed(2)} y${(y / AVG).toFixed(2)} end ${(ex / AVG).toFixed(1)},${(ey / AVG).toFixed(1)} cam ${c}`; }
export function table(ids = WEAPON_IDS.filter((i) => WEAPONS[i].modes.includes('auto')), n = 12) {
  return ids.map((id) => id + ' | aimed, crouched, held: ' + mean(id, { n, keys: ['Mouse2', settings.binds.crouch], pull: 'hold', mode: 'auto' }) + ' | aimed, held: ' + mean(id, { n, keys: ['Mouse2'], pull: 'hold', mode: 'auto' })
    + ' | aimed, no hand: ' + mean(id, { n, keys: ['Mouse2'], mode: 'auto' }) + ' | hip, no hand: ' + mean(id, { n, mode: 'auto' }) + ' | hip on the move, held: ' + mean(id, { n, keys: [settings.binds.right], pull: 'hold', mode: 'auto' })).join('\n');
}
const pick = (l) => l[Math.floor(Math.random() * l.length)];
const anyMods = (id) => { const c = modChoices(id); return { sight: pick(c.sight), muzzle: pick(c.muzzle), grip: pick(c.grip), mag: pick(c.mag), laser: c.laser && Math.random() < 0.5, light: Math.random() < 0.5 }; };
/** Random play with random sets: NaN, hands or weapon that jump away from their own path, arm triangles in the lens. */
export function fuzz(sec = 120, limit = 0.03) {
  const bad = { nan: 0, pop: {}, lens: {} }, B = settings.binds, keys = [B.forward, B.back, B.left, B.right, B.sprint, B.leanL, B.leanR, 'Mouse0', 'Mouse2'], tap = [B.reload, B.melee, B.throw, B.crouch, B.jump, B.mode, B.slot1, B.slot2].filter(Boolean);
  const pts = [vm.L.p, vm.R.p, vm.wpos], names = ['L', 'R', 'gun'], last = pts.map(() => [new THREE.Vector3(), new THREE.Vector3()]), v = new THREE.Vector3(), pos = vm.arms.pos;
  let sw = 0, warm = 0, n = 0, most = 0, was = 0;
  for (let t = 0; t < sec;) {
    if (t >= sw) { sw = t + 5; const id = pick(WEAPON_IDS); hold(id, anyMods(id)); warm = 0; }
    const dt = 1 / (Math.random() < 0.1 ? 20 : 45 + Math.random() * 195);
    if (n++ % 6 === 0) { if (Math.random() < 0.3) { const k = pick(keys); if (input.keys.has(k)) input.keys.delete(k); else { input.keys.add(k); input.hits.add(k); } } if (Math.random() < 0.12) input.hits.add(pick(tap)); }
    input.dx = Math.sin(t * 2.1) * 14; input.dy = Math.sin(t * 3.3) * 5 + player.aimPitch * 20;
    me.hp = 100; me.weapon.reserve = 90; me.throwable.count = 2; if (Math.abs(me.body.x) > 25 || Math.abs(me.body.z) > 50) { me.body.x = 0; me.body.z = 20; warm = 0; }
    step(dt); t += dt; warm++;
    const act = vm.id + ':' + (vm.actName || 'idle') + (vm.lastShot < 0.2 ? '*' : '');
    for (let i = 0; i < 3; i++) {
      const p = pts[i]; if (!Number.isFinite(p.x + p.y + p.z)) bad.nan++;
      v.copy(p).sub(last[i][0]).divideScalar(dt); const j = v.distanceTo(last[i][1]) * dt;
      if (warm > 3 && dt < 1 / 60 && was < 1 / 60) { most = Math.max(most, j); if (j > limit) { const k = names[i] + ' ' + act, w = bad.pop[k] || (bad.pop[k] = [0, 0]); w[0]++; w[1] = Math.max(w[1], +j.toFixed(3)); } }
      last[i][1].copy(v); last[i][0].copy(p);
    }
    was = dt;
    const K = vm.camKick; if (!Number.isFinite(K.pitch + K.yaw + K.roll + K.x + K.y + K.z)) bad.nan++;
    for (let i = 0; i < pos.length; i += 3) { if (!Number.isFinite(pos[i])) { bad.nan++; break; } const z = pos[i + 2]; if (z < 0 && z > -0.03 && Math.abs(pos[i]) < 0.05 && Math.abs(pos[i + 1]) < 0.03) { bad.lens[act] = (bad.lens[act] || 0) + 1; break; } }
  }
  input.release();
  return { frames: n, most: +most.toFixed(3), ...bad };
}
/** Every reload of every weapon with every magazine: jolts of the hands (mm off the straight continuation in 1/120 s), hand on the magazine. */
export function reloads(limit = 9) {
  const out = [];
  for (const id of WEAPON_IDS) for (const mag of modChoices(id).mag) for (const empty of [false, true]) {
    hold(id, { mag, grip: pick(modChoices(id).grip) }); const w = me.weapon; w.ammo = empty ? 0 : Math.max(1, w.def.mag >> 1);
    run(0.3); input.hits.add(settings.binds.reload); step();
    const H = [vm.L, vm.R].map((h) => ({ h, p: h.p.clone(), v: new THREE.Vector3(), l: [], sp: 0 })), dur = me.stateDur || 3;
    for (let t = 0, k = 0; t < dur + 0.3; t += DT, k++) {
      step(); const tag = vm.actName + ' ' + (vm.actT / vm.actDur).toFixed(2);
      H.forEach((q) => { const v = q.h.p.clone().sub(q.p), j = v.distanceTo(q.v) * 1000; if (k > 2 && j > limit) q.l.push(j.toFixed(0) + '@' + tag); if (k > 2) q.sp = Math.max(q.sp, v.length() / DT); q.v.copy(v); q.p.copy(q.h.p); });
    }
    if (H[0].l.length || H[1].l.length || H[0].sp > 6) out.push(id + ' ' + mag + (empty ? ' empty' : '') + ' L ' + H[0].l.slice(0, 4) + ' v' + H[0].sp.toFixed(1) + ' R ' + H[1].l.slice(0, 4) + ' v' + H[1].sp.toFixed(1));
    if (me.weapon.state !== 'idle' || vm.act) out.push(id + ' ' + mag + ' did not finish: ' + me.weapon.state + ' ' + vm.actName);
  }
  return out.length ? out : 'ok';
}
export function torch() {
  const out = [], a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3(), n = new THREE.Vector3();
  for (const id of WEAPON_IDS) {
    hold(id, { light: true }); vm.equip(id, { ...me.weapon.mods, light: true }); run(1.5);
    const on = vm.getLight(a, b); vm.getShot(m, n);
    if (!on || Math.abs(b.length() - 1) > 1e-6 || Math.acos(Math.min(1, b.dot(n))) > 1e-3 || a.distanceTo(m) > 0.75 || a.z > -0.1) out.push(id + ' ' + on + ' ' + a.toArray().map((v) => +v.toFixed(3)));
    vm.equip(id, { ...me.weapon.mods, light: false }); run(1.5); if (vm.getLight(a, b) !== false) out.push(id + ' light without a torch');
  }
  return out.length ? out : 'ok';
}
