// Film strips of the first-person hands inside the REAL game. Load it in the running game (localhost only):
//   await import('/test/viewmodel.ingame.js'); await V.start('podworko');
//   V.strip({ id:'sokol', sight:'dot', act:'reload', at:[0,.2,.4,.6,.8,1], cols:3 })
// Everything goes through the player's input and the actor state machine, exactly like a real match.
const G = window.GRAFIT;
const out = document.createElement('canvas');
out.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;width:100vw;height:100vh;object-fit:contain;background:#888';
const cx = out.getContext('2d');
out.id = 'strip'; { const old = document.getElementById('strip'); if (old) old.replaceWith(out); }
const errors = [];
addEventListener('error', (e) => errors.push(String(e.message)));
const ce = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 600)); ce(...a); };
let clock = performance.now() + 1e6;
const DT = 1 / 120;

const V = window.V = {
  errors, out,
  async start(map = 'podworko', quality = 'high') {
    out.remove();
    await G.startSolo({ mode: 'duel', players: 2, map, rounds: 9, skill: 0.5 });
    G.renderer.setQuality(quality); G.renderer.fixedScale = 1; G.renderer.resize();
    clock = Math.max(clock, performance.now());
    for (let i = 0; i < 900 && G.game.phase !== 'live'; i++) V.step();
    const me = G.game.local;
    for (const a of G.game.actors) if (a !== me) { a.brain = null; a.cmd.fire = false; a.cmd.mx = a.cmd.mz = 0; a.hp = 1e9; }
    document.body.appendChild(out);
    return { phase: G.game.phase, x: me.body.x, y: me.body.y, z: me.body.z, yaw: me.yaw };
  },
  place(x, y, z, yaw, pitch = 0) {
    const b = G.game.local.body; b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0;
    G.player.aimYaw = yaw; G.player.aimPitch = pitch; G.player.offX = G.player.offY = 0; V.home = [x, y, z, yaw, pitch];
  },
  step(dt = DT, draw = false) {
    clock = Math.max(clock + dt * 1000, 0);
    G.input.locked = true; G.input.enabled = true;
    if (G.game.phase === 'live') G.game.timer = 500;
    if (G.game.local) { G.game.local.hp = 100; }
    G.tick(clock, draw);
  },
  run(t, dt = DT, each) { const n = Math.round(t / dt); for (let i = 0; i < n; i++) { if (each) each(i * dt); V.step(dt); } },
  keys(...k) { G.input.keys.clear(); for (const c of k) G.input.keys.add(c); },
  hit(c) { G.input.hits.add(c); },
  /** Fresh weapon in the hands, through the actor. */
  equip(id, o = {}) {
    const a = G.game.local, d = G.game.local.weapon.def.id && id;
    V.keys();
    const pistol = ['szpak', 'dzieciol', 'kruk', 'kos'].includes(id);
    a.loadout = { primary: pistol ? 'sokol' : id, secondary: pistol ? id : 'szpak', throwable: o.throwable || 'frag',
      mods: { [id]: { sight: o.sight || 'iron', muzzle: o.muzzle || (o.suppressor ? 'suppressor' : 'none'), grip: o.grip || 'none', mag: o.mag || 'std', laser: !!o.laser, light: !!o.light } } };
    a.reset(); a.hp = 100; a.alive = true; a.frozen = false; a.cmd.yaw = G.player.aimYaw;
    if (pistol) { a.slot = 2; a.weapon = a.slots[2]; }
    if (o.ammo !== undefined) a.weapon.ammo = o.ammo;
    G.player.reset(); if (V.home) V.place(...V.home);
    a.weapon.state = 'idle';
    G.game.onEquip(a);
    V.run(1.6);
    return d;
  },
  /** One full-size frame of the current state. */
  one(w = 1280, h = 720) { V.step(DT, true); out.width = w; out.height = h; cx.drawImage(G.renderer.gl.domElement, 0, 0, w, h); return errors.slice(0, 4); },
  acts: {
    none: () => 1,
    reload: () => { V.hit('KeyR'); V.step(); return G.game.local.stateDur; },
    fire: () => { G.input.keys.add('Mouse0'); V.hit('Mouse0'); V.step(); G.input.keys.delete('Mouse0'); return 1; },
    auto: () => { G.input.keys.add('Mouse0'); return 1; },
    melee: () => { V.hit('KeyV'); V.step(); return 0.55; },
    throw: () => { V.hit('KeyG'); V.step(); return 0.95; },
    inspect: () => { V.hit('KeyI'); V.step(); return 3.4; },
    check: () => { V.hit('KeyT'); V.step(); return 1.55; },
    slot1: () => { V.hit('Digit1'); V.step(); return G.game.local.stateDur; },
    slot2: () => { V.hit('Digit2'); V.step(); return G.game.local.stateDur; },
    jump: () => { V.hit('Space'); G.input.keys.add('Space'); V.step(); G.input.keys.delete('Space'); return 1; },
  },
  /** at: moments as fractions of the action (or seconds with sec:true). keys: held keys. each(t). */
  strip(o) {
    const cols = o.cols || 4, n = o.at.length, cw = Math.floor((o.width || 1600) / cols), ch = Math.round(cw * 9 / 16);
    if (!o.keep) V.equip(o.id, o);
    if (o.keys) { V.keys(...o.keys); V.run(o.settle === undefined ? 0.8 : o.settle); }
    out.width = cw * cols; out.height = ch * Math.ceil(n / cols);
    const dur0 = V.acts[o.act || 'none'](o), dur = o.sec ? 1 : dur0;
    let t = 0;
    o.at.forEach((f, i) => {
      const to = f * dur;
      while (t < to - 1e-6) { if (o.each) o.each(t); V.step(); t += DT; }
      V.step(1e-5, true);
      V.cell(i % cols, Math.floor(i / cols), cw, ch, (i ? '' : (o.id || '') + ' ' + (o.act || '') + ' ') + f, o.crop);
    });
    V.keys();
    return { dur, errors: errors.slice(0, 4) };
  },
  cell(i, j, cw, ch, text, crop) {
    const c = G.renderer.gl.domElement, x = i * cw, y = j * ch, z = crop || [0, 0, 1, 1];
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(c, c.width * z[0], c.height * z[1], c.width * (z[2] - z[0]), c.height * (z[3] - z[1]), x, y, cw, ch);
    cx.font = '15px system-ui'; cx.fillStyle = '#fff'; cx.fillText(text, x + 7, y + 17); cx.fillStyle = '#a02'; cx.fillText(text, x + 6, y + 16);
    cx.strokeStyle = '#0004'; cx.strokeRect(x + 0.5, y + 0.5, cw, ch);
  },
  sheet(list, cols = 4, o = {}) {
    const cw = Math.floor((o.width || 1600) / cols), ch = Math.round(cw * 9 / 16);
    out.width = cw * cols; out.height = ch * Math.ceil(list.length / cols);
    list.forEach((q, i) => {
      V.equip(q.id, q);
      if (q.keys) { V.keys(...q.keys); V.run(q.t || 0.8); }
      V.step(DT, true); V.keys();
      V.cell(i % cols, Math.floor(i / cols), cw, ch, `${q.id} ${q.sight || ''} ${q.label || ''}`, q.crop || o.crop);
    });
    return errors.slice(0, 4);
  },
};
V.IDS = [['szpak'], ['dzieciol'], ['kruk'], ['kos'], ['jaskolka'], ['wrobel'], ['kawka'], ['sokol', 'dot'], ['jastrzab'], ['orlik', 'holo'], ['myszolow'], ['puchacz'], ['bocian'], ['dudek'],
  ['krogulec', 'scope'], ['orzel', 'scope'], ['zuraw', 'holo'], ['bielik']].map((a) => ({ id: a[0], sight: a[1] || 'iron' }));
V.rc = [0.3, 0.3, 0.95, 0.95];
/** Reload strip, cropped to the hands. */
V.r = (id, o = {}) => V.strip({ id, sight: o.sight || 'iron', act: 'reload', ammo: o.ammo, at: o.at || [0.08, 0.15, 0.22, 0.3, 0.4, 0.5, 0.58, 0.65, 0.7, 0.76, 0.84, 0.93], cols: o.cols || 4, width: 1920, crop: o.crop || V.rc });
/** Loads the game, starts a match and stands in an open place. */
V.go = async () => { await V.start('podworko'); V.place(9.6, 0, 2.9, 1.963, -0.04); };
/** Several strips below each other: one row per spec, each spec has its own `at`. */
V.rows = (list, o = {}) => {
  const cols = Math.max(...list.map((q) => q.at.length)), cw = Math.floor((o.width || 1920) / cols), ch = Math.round(cw * 9 / 16);
  const buf = document.createElement('canvas'), bx = buf.getContext('2d'); buf.width = cw * cols; buf.height = ch * list.length;
  list.forEach((q, i) => { V.strip({ crop: o.crop || V.rc, ...q, cols, width: cw * cols }); bx.drawImage(out, 0, i * ch); });
  out.width = buf.width; out.height = buf.height; cx.drawImage(buf, 0, 0);
  return errors.slice(0, 4);
};
/**
 * Random play for `sec` seconds of game time per weapon set. Reports NaN, sudden jumps of hands / weapon / magazine
 * (more than `limit` metres away from where the last velocity would have put them) and arm triangles that reach the lens.
 */
V.fuzz = (sec = 60, o = {}) => {
  const vm = G.viewmodel, I = G.input, R = Math.random, bad = { nan: 0, pop: {}, lens: {} }, limit = o.limit || 0.03;
  const hold = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ShiftLeft', 'KeyQ', 'KeyE', 'Mouse0', 'Mouse2'], tap = ['KeyR', 'KeyV', 'KeyG', 'KeyT', 'KeyI', 'KeyB', 'Digit1', 'Digit2', 'Space', 'KeyC'];
  const pts = [vm.L.p, vm.R.p, vm.wpos], names = ['L', 'R', 'gun'], last = [0, 1, 2].map(() => ({ p: new G.THREE.Vector3(), v: new G.THREE.Vector3(), a: new G.THREE.Vector3() }));
  const pos = vm.arms.pos, d = new G.THREE.Vector3(), e = new G.THREE.Vector3();
  let t = 0, n = 0, warm = 0, idx = 0, sw = 0, frames = 0;
  V.keys();
  while (t < sec) {
    if (t >= sw) { sw = t + (o.per || 6); const q = V.IDS[(o.first || 0) + idx++ % (o.ids || V.IDS.length)]; V.equip(q.id, { sight: q.sight, laser: true, suppressor: R() < 0.5 }); warm = 0; }
    const dt = o.dt || 1 / (R() < 0.1 ? 20 : 45 + R() * 195);
    if (n++ % 6 === 0) {
      if (R() < 0.25) { const c = hold[Math.floor(R() * hold.length)]; if (I.keys.has(c)) I.keys.delete(c); else I.keys.add(c); }
      if (R() < 0.12) I.hits.add(tap[Math.floor(R() * tap.length)]);
      if (R() < 0.02) I.keys.clear();
    }
    const a = G.game.local; a.hp = 100; a.alive = true; a.weapon.reserve = 90; a.throwable.count = 2;
    if (a.body.x < 5 || a.body.x > 14 || a.body.z < -3 || a.body.z > 9) { const h = V.home, b = a.body; b.x = h[0]; b.y = h[1]; b.z = h[2]; warm = 0; }
    { const m = o.mouse === undefined ? 1 : o.mouse; I.dx = Math.sin(t * 2.1) * 14 * m + (R() - 0.5) * m; I.dy = Math.sin(t * 3.3) * 5 * m + G.player.aimPitch * 20; }
    V.step(dt); t += dt; frames++; warm++;
    const act = vm.id + ':' + (vm.actName || 'idle') + (vm.next ? '>' : '');
    for (let i = 0; i < 3; i++) {
      const L = last[i], p = pts[i];
      if (!(p.x + p.y + p.z < 1e9)) bad.nan++;
      d.copy(p).sub(L.p).divideScalar(dt);
      if (warm > 3) { const j = e.copy(d).sub(L.v).length() * dt; if (j > (o.trace || 9)) V.trace.push([names[i], act, +j.toFixed(3), +(vm.actT / vm.actDur).toFixed(3), 'was', V.prev.join(' '), 'now', V.snap().join(' ')]); if (j > limit) { const k = names[i] + ' ' + act; const w = bad.pop[k] || (bad.pop[k] = [0, 0, 0, 0]); w[0]++; if (j > w[1]) { w[1] = +j.toFixed(3); w[2] = +(vm.actT / vm.actDur).toFixed(3); w[3] = +dt.toFixed(4); } } }
      L.v.copy(d); L.p.copy(p);
    }
    V.prev = V.snap();
    if (vm.visible) for (let i = 0; i < pos.length; i += 3) {
      const z = pos[i + 2];
      if (!(pos[i] < 1e9)) { bad.nan++; break; }
      if (z < 0.0 && z > -0.03 && Math.abs(pos[i]) < 0.05 && Math.abs(pos[i + 1]) < 0.03) { bad.lens[act] = (bad.lens[act] || 0) + 1; if (V.near.length < 12) V.near.push([act, 'tube ' + vm.arms.tubes.findIndex((q, k) => i / 3 < q.v0 + q.n * q.m), +(vm.actT / vm.actDur).toFixed(2), V.snap().join(' '), 'L', vm.L.p.toArray().map((v) => +v.toFixed(2)).join(), 'R', vm.R.p.toArray().map((v) => +v.toFixed(2)).join()].join(' ')); break; }
    }
  }
  V.keys();
  return { frames, t: +t.toFixed(1), ...bad, errors: errors.slice(0, 5) };
};
V.near = []; V.trace = []; V.prev = [];
V.snap = () => { const p = G.player.p, vm = G.viewmodel; return [vm.id, vm.actName, vm.hol, p.ads, p.sprint, p.wall, p.crouch, p.lean, p.vx, p.vz, p.grounded, vm.act6[1].x, vm.kickF.x, vm.backF.x, p.aimX, p.aimY, vm.L.off.x].map((v) => (typeof v === 'number' ? +v.toFixed(3) : v)); };
/** Milliseconds per ViewModel.update in the running game. */
V.cost = (n = 4000) => {
  const vm = G.viewmodel, r = {};
  for (const id of ['szpak', 'sokol', 'kruk', 'zuraw']) {
    V.equip(id, { sight: 'dot', laser: true }); G.player.p.speed = 3; vm.startReload(true, 1e5, 3);
    for (let i = 0; i < 1500; i++) vm.update(DT, G.player.p);
    const t = performance.now(); for (let i = 0; i < n; i++) vm.update(DT, G.player.p); r[id] = +((performance.now() - t) / n).toFixed(4);
  }
  return r;
};
/** Largest hand jolt (mm off the straight continuation in 1/120 s) and speed (m/s) in every reload of every weapon. */
V.jolts = (ids = V.IDS) => {
  const T = G.THREE, vm = G.viewmodel, res = [], limit = 9;
  for (const q of ids) for (const empty of [false, true]) {
    V.equip(q.id, q); const w = G.game.local.weapon; w.ammo = empty ? 0 : Math.max(1, w.def.mag >> 1);
    const dur = V.acts.reload(), H = [vm.L, vm.R].map((h, i) => ({ h, n: 'LR'[i], p: h.p.clone(), v: new T.Vector3(), l: [], sp: 0 }));
    for (let t = 0, k = 0; t < dur + 0.3; t += DT, k++) {
      V.step();
      for (const o of H) { const v = o.h.p.clone().sub(o.p), j = v.clone().sub(o.v).length() * 1000; if (k > 2 && j > limit) o.l.push(j.toFixed(0) + '@' + (t / dur).toFixed(3)); if (k > 2) o.sp = Math.max(o.sp, v.length() * 120); o.v = v; o.p.copy(o.h.p); }
    }
    res.push(`${q.id} ${empty ? 'empty' : 'tac'} ${H.map((o) => o.n + ' ' + (o.l.join(',') || 'ok') + ' v' + o.sp.toFixed(1)).join(' | ')}`);
  }
  return res.join('\n');
};
