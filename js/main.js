// Boot, main loop and the glue between interface, room and match.
import * as THREE from 'three';
import { Bus } from './core/bus.js';
import { loadSettings, saveSettings } from './core/settings.js';
import { Input } from './core/input.js';
import { damp } from './core/math.js';
import { WEAPONS } from './weapons/defs.js';
import { SketchRenderer } from './render/renderer.js';
import * as materials from './render/materials.js';
import { World } from './world/world.js';
import { MAPS } from './world/maps.js';
import { StickmanSystem } from './chars/stickman.js';
import { ViewModel } from './weapons/viewmodel.js';
import { AudioEngine } from './audio/audio.js';
import { FX } from './fx/fx.js';
import { Projectiles } from './fx/projectiles.js';
import { Game, makePlayers, MODES } from './game/game.js';
import { Player } from './game/player.js';
import { Net } from './net/net.js';
import { Lobby, cleanRoom, botCount } from './net/lobby.js';
import { UI } from './ui/ui.js';
import { WeaponPreview } from './ui/preview.js';

const settings = loadSettings();
const bus = new Bus();
const canvas = document.getElementById('game');
const nextFrame = () => new Promise((r) => { const t = setTimeout(r, 60); requestAnimationFrame(() => { clearTimeout(t); r(); }); });

async function boot() {
  const ui = new UI({ bus, settings, maps: MAPS, weapons: WEAPONS });
  ui.showLoading('Ostrzę ołówki', 0.05);
  await nextFrame();

  const renderer = new SketchRenderer(canvas, settings);
  const world = new World();
  const audio = new AudioEngine(settings);
  const input = new Input(canvas, settings);
  const net = new Net();
  const fx = new FX({ scene: renderer.scene, world, renderer, audio, settings });
  const projectiles = new Projectiles({ scene: renderer.scene, world, fx, audio });
  const stickmen = new StickmanSystem(renderer.scene, { max: 16, world, materials });
  ui.showLoading('Składam arsenał', 0.3);
  await nextFrame();
  const viewmodel = new ViewModel({ viewRoot: renderer.viewRoot, settings, world, audio, fx });
  const player = new Player({ settings, input, renderer, viewmodel, world, audio });
  const game = new Game({ settings, renderer, audio, ui, bus, input, net, fx, projectiles, stickmen, player, viewmodel, world, materials });
  const preview = new WeaponPreview();
  audio.occlusion = (x, y, z) => { const p = renderer.camera.position; return world.losClear(p.x, p.y, p.z, x, y, z) ? 0 : 0.75; };

  let paused = false, menu = true, session = null, busy = false;

  // ---------------------------------------------------------------- flow
  const attract = () => {
    const players = makePlayers('ffa', [], 5, 0.55, settings.loadout);
    game.start({ mode: 'ffa', map: MAPS[0].id, players, target: 999 }, { auth: true, localId: -1, attract: true });
  };
  const toMenu = async (note) => {
    menu = true; paused = false; session = null;
    input.enabled = false; input.unlock(); lobby.leave(); game.stop();
    attract(); ui.showMenu();
    if (note) ui.toast(note);
  };
  const begin = async (cfg, opts) => {
    if (busy) return;
    busy = true;
    try {
      menu = false; paused = false; preview.hide();
      input.enabled = false;
      ui.showLoading('Rysuję mapę: ' + (MAPS.find((m) => m.id === cfg.map)?.name || ''), 0.4);
      await nextFrame(); await nextFrame();
      session = { cfg, opts };
      game.start(cfg, opts);
      ui.showLoading('Ostatnie kreski', 0.9);
      await nextFrame();
      await renderer.warmup();
      ui.hideAll();
      if (!document.pointerLockElement) input.lock();
      last = performance.now();
    } catch (err) {
      console.error(err);
      await toMenu('Nie udało się uruchomić meczu.');
    } finally { busy = false; }
  };
  const startSolo = (raw) => {
    const c = cleanRoom({ ...raw, fill: true });
    const players = makePlayers(c.mode, [{ name: settings.name, loadout: settings.loadout }], Math.max(1, botCount(c, 1)), c.skill, settings.loadout);
    return begin({ mode: c.mode, map: c.map, target: c.rounds, wave: c.bots, players }, { auth: true, localId: 0 });
  };
  const toRoom = () => {
    game.stop(); menu = true; paused = false; input.unlock();
    attract(); ui.showMenu(); lobby.refresh();
  };
  const lobby = new Lobby({
    net, ui, settings, game,
    onStart: (cfg, opts) => begin(cfg, opts),
    onClosed: (why, note) => {
      if (why === 'back') toRoom(); else { toMenu(); ui.lobby({ error: note }); }
    },
  });

  let lastSolo = null;
  bus.on('ui:play', (c) => { audio.unlock(); lastSolo = c; startSolo(c); });
  bus.on('ui:host', async (c) => {
    audio.unlock();
    try { await lobby.host(c || {}); } catch (err) { ui.lobby({ error: err.message }); }
  });
  bus.on('ui:join', async (c) => {
    audio.unlock();
    try { await lobby.join(c.code); } catch (err) { ui.lobby({ error: err.message }); }
  });
  bus.on('ui:config', (c) => lobby.setCfg(c));
  bus.on('ui:ready', (on) => lobby.setReady(on));
  bus.on('ui:start', (c) => { lobby.setCfg(c); lobby.start(); });
  bus.on('ui:resume', () => { paused = false; ui.showPause(false); input.enabled = true; input.lock(); });
  // From a match: back to the main menu. From the room or a pending connection: only the network closes.
  bus.on('ui:leave', () => { if (menu) lobby.leave(); else toMenu(); });
  bus.on('ui:rematch', () => {
    if (!lobby.active) { if (lastSolo) startSolo(lastSolo); } else if (lobby.isHost()) { net.broadcast({ t: 'back' }); toRoom(); }
  });
  bus.on('ui:settings', (key) => { renderer.applySettings(settings); audio.setVolume(settings.volume); if (key === 'name') lobby.setMe(); });
  bus.on('ui:loadout', () => { saveSettings(settings); lobby.setMe(); if (game.local) game.local.loadout = { ...settings.loadout }; });
  bus.on('ui:preview', (id) => {
    const host = document.getElementById('weapon-preview');
    if (!id || !host || !WEAPONS[id]) { preview.hide(); return; }
    const l = settings.loadout, d = WEAPONS[id];
    preview.show(host, id, { sight: d.sights.includes(l.sight) ? l.sight : d.sights[0], suppressor: l.suppressor && d.suppressible, laser: l.laser, light: l.light });
  });
  bus.on('ui:sound', (name) => audio.ui(name || 'click'));
  addEventListener('pointerdown', () => audio.unlock(), { once: true });

  input.onLockChange = (locked) => {
    if (locked) { if (paused) { paused = false; ui.showPause(false); } return; }
    if (menu || busy || !game.running || game.phase === 'matchEnd') return;
    paused = true; ui.showPause(true);
  };
  addEventListener('resize', () => renderer.resize());
  addEventListener('beforeunload', (e) => { if (!menu && lobby.active) e.preventDefault(); });

  // ---------------------------------------------------------------- loop
  const fxState = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.5, grain: 0.5, indoor: 0 };
  const hud = {};
  let last = performance.now(), slow = 1, torch = false;
  const spotDir = new THREE.Vector3();

  const tick = (now, draw) => {
    let dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    // Offline a pause really pauses; online the world goes on without you.
    const halt = paused && net.role === 'off';
    const inGame = !menu && game.running;
    if (!halt) {
      if (inGame && game.local) {
        const w = game.local.weapon;
        if (input.locked && input.pressed('light')) { w.light = !w.light; audio.foley('light', 0.6); }
        if (input.locked && input.pressed('laser')) { w.laser = !w.laser; audio.foley('safety', 0.4); viewmodel.setLaser?.(w.laser); }
        if (input.locked && input.pressed('check') && game.local.alive && !game.local.busy()) { viewmodel.checkMag(w.ammo / w.def.mag); game.ammoShow = 2.2; }
        if (input.locked && input.pressed('inspect') && game.local.alive && !game.local.busy()) viewmodel.inspect();
      }
      game.update(dt, inGame && !paused && !busy);
      audio.update(dt);
      lobby.update(dt);
    }
    if (inGame) {
      const h = game.fillHud(hud);
      if (h) { h.fps = renderer.stats.fps; h.ms = renderer.stats.frameMs; ui.hud(h); }
      const show = input.down('score') && !paused;
      if (show !== tick.board || (show && (tick.boardT = (tick.boardT || 0) - dt) <= 0)) { tick.board = show; tick.boardT = 0.5; ui.scoreboard(show, show ? game.scoreboardRows() : null); }
    }
    input.endFrame();
    if (!draw) return;
    const me = game.local, on = !!(me && me.alive && me.weapon.light);
    if (on || torch) { renderer.setFlashlight(on, renderer.camera.position, spotDir.set(0, 0, -1).transformDirection(renderer.camera.matrixWorld)); torch = on; }
    slow = damp(slow, halt ? 0 : 1, 6, dt);
    game.fillFx(fxState);
    renderer.render(dt, fxState);
    if (menu) preview.update(dt);
  };
  const frame = (now) => { requestAnimationFrame(frame); tick(now, true); };

  // A hidden tab stops requestAnimationFrame. The host keeps the match alive from a worker clock.
  const clock = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),33)'], { type: 'text/javascript' })));
  clock.onmessage = () => { if (document.hidden && net.role !== 'off') tick(performance.now(), false); };

  ui.showLoading('Rysuję świat', 0.55);
  await nextFrame();
  attract();
  ui.showLoading('Cieniuję', 0.85);
  await nextFrame();
  await renderer.warmup();
  ui.showMenu();
  last = performance.now();
  requestAnimationFrame(frame);

  if (location.hostname === 'localhost') window.GRAFIT = { game, renderer, player, viewmodel, audio, world, ui, input, net, lobby, settings, fx, projectiles, stickmen, tick, startSolo, MODES, THREE };
}

boot().catch((err) => {
  console.error(err);
  const box = document.createElement('p');
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:fixed;inset:auto 0 0;margin:0;padding:18px;background:#f4efe4;color:#222;font:16px/1.4 system-ui;text-align:center;z-index:99';
  box.textContent = 'Gra nie wystartowała. Odśwież stronę albo sprawdź, czy przeglądarka ma włączoną akcelerację grafiki (WebGL2).';
  document.body.appendChild(box);
});
