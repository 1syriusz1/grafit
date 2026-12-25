// Boot, main loop and the glue between interface, room and match.
import * as THREE from 'three';
import { Bus } from './core/bus.js';
import { loadSettings, saveSettings } from './core/settings.js';
import { Input } from './core/input.js';
import { damp } from './core/math.js';
import { WEAPONS, modsOf } from './weapons/defs.js';
import { SketchRenderer } from './render/renderer.js';
import * as materials from './render/materials.js';
import { World } from './world/world.js';
import { MAPS } from './world/maps.js';
import { loadProps } from './world/props3d.js';
import { StickmanSystem, preloadStickmen } from './chars/stickman.js';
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
  fx.figures = stickmen;                               // paint sticks to whoever it hits
  ui.showLoading('Składam arsenał', 0.3);
  await nextFrame();
  const viewmodel = new ViewModel({ viewRoot: renderer.viewRoot, settings, world, audio, fx });
  ui.showLoading('Temperuję patyczaki', 0.45);
  await nextFrame();
  await Promise.all([loadProps(), stickmen.loadSculpted()]);
  preloadStickmen();
  const player = new Player({ settings, input, renderer, viewmodel, world, audio });
  const game = new Game({ settings, renderer, audio, ui, bus, input, net, fx, projectiles, stickmen, player, viewmodel, world, materials });
  const preview = new WeaponPreview();
  audio.occlusion = (x, y, z) => { const p = renderer.camera.position; return world.losClear(p.x, p.y, p.z, x, y, z) ? 0 : 0.75; };


  let last = performance.now(), slow = 1, clickT = 0;
  let paused = false, menu = true, busy = false;
  let flow = 0;                  // bumped whenever the player goes somewhere else; late continuations check it
  let ready = null;              // { map, done: Promise<boolean> } the map being prepared or already prepared

  // ---------------------------------------------------------------- browser history
  // One extra entry while in a room or a match, so that "back" steps out of it instead of out of the page.
  let guard = false, popping = false, wanted = false;
  const framed = window !== window.top;
  const guardUrl = () => (lobby.active && !lobby.hosting && lobby.code ? '?pokoj=' + lobby.code : location.pathname);
  const guardOn = () => {
    if (framed) return;
    if (popping) { wanted = true; return; }
    if (guard) history.replaceState(null, '', guardUrl()); else { guard = true; history.pushState(null, '', guardUrl()); }
  };
  const guardOff = () => { wanted = false; if (guard) { guard = false; popping = true; history.back(); } };
  addEventListener('popstate', () => {
    if (popping) {
      popping = false;
      if (location.search) history.replaceState(null, '', location.pathname);    // that room is behind us
      if (wanted) { wanted = false; guardOn(); }
      return;
    }
    if (!guard) return;
    guard = false;
    if (menu) { if (lobby.active) { lobby.leave(); ui.showMenu(); } } else if (game.phase === 'matchEnd' && !lobby.active) toMenu();
    else { guardOn(); pause(); }
  });

  // ---------------------------------------------------------------- flow
  const attract = () => {
    const players = makePlayers('ffa', [], 5, 0.55, settings.loadout);
    game.start({ mode: 'ffa', map: MAPS[0].id, players, target: 999 }, { auth: true, localId: -1, attract: true });
  };
  const pause = () => {
    if (menu || busy || paused || !game.running || game.phase === 'matchEnd') return;
    paused = true; input.unlock(); ui.showPause(true);
  };
  const backstage = () => {
    flow++; ready = null; busy = false; menu = true; paused = false;
    input.enabled = false; input.unlock(); game.stop();
    attract(); ui.showMenu();
  };
  const toMenu = (note) => {
    lobby.leave(); backstage(); guardOff();
    if (note) ui.toast(note);
  };
  /** Draws a map behind the loading page. Resolves to false when something else took over in the meantime. */
  const load = (id) => {
    if (ready && ready.map === id) return ready.done;
    const f = ++flow, name = MAPS.find((m) => m.id === id)?.name || '';
    menu = false; paused = false; busy = true; preview.hide(); input.enabled = false;
    ui.showLoading('Rysuję mapę: ' + name, 0.35);
    guardOn();
    const run = async () => {
      try {
        await nextFrame(); await nextFrame();
        if (f !== flow) return false;
        game.stop(); game.loadMap(id);
        ui.showLoading('Ostatnie kreski', 0.75);
        await nextFrame();
        if (f !== flow) return false;
        await renderer.warmup();
        if (f !== flow) return false;
        ui.showLoading(lobby.active ? 'Czekamy na pozostałych' : 'Gotowe', 1);
        return true;
      } catch (err) {
        if (f === flow) { console.error(err); toMenu('Nie udało się uruchomić meczu.'); }
        return false;
      }
    };
    return (ready = { map: id, done: run() }).done;
  };
  const begin = async (cfg, opts, started) => {
    if (!(await load(cfg.map))) return;
    ready = null;
    const f = flow;
    try {
      game.start(cfg, opts);
      if (started) started();
      await renderer.warmup();
      await nextFrame();
      if (f !== flow) return;
      busy = false; clickT = 0.6;
      ui.hideAll(); input.lock();
      last = performance.now();
    } catch (err) {
      console.error(err);
      if (f === flow) toMenu('Nie udało się uruchomić meczu.');
    }
  };
  const startSolo = (raw) => {
    if (busy) return undefined;
    if (lobby.active) lobby.leave();
    ready = null;
    const c = cleanRoom({ ...raw, fill: true });
    const players = makePlayers(c.mode, [{ name: settings.name, loadout: settings.loadout }], Math.max(1, botCount(c, 1)), c.skill, settings.loadout);
    return begin({ mode: c.mode, map: c.map, target: c.rounds, wave: c.bots, players }, { auth: true, localId: 0 });
  };
  const lobby = new Lobby({
    net, ui, settings, game,
    onLoad: (map) => { ready = null; return load(map); },
    onStart: begin,
    onClosed: (why, note) => {
      if (why === 'back') { backstage(); lobby.refresh(); } else { backstage(); guardOff(); ui.lobby({ error: note }); }
    },
  });
  const enter = async (job) => {
    audio.unlock();
    try { await job(); if (lobby.active) guardOn(); } catch (err) {
      if (err.code === 'cancelled') return;
      if (!err.code) console.error(err);
      ui.lobby({ error: err.message });
    }
  };

  let lastSolo = null;
  bus.on('ui:play', (c) => { audio.unlock(); input.immerse(); lastSolo = c; startSolo(c); });
  bus.on('ui:host', (c) => enter(() => lobby.host(c || {})));
  bus.on('ui:join', (c) => enter(() => lobby.join(c && c.code)));
  bus.on('ui:config', (c) => lobby.setCfg(c));
  bus.on('ui:ready', (on) => { if (on) input.immerse(); lobby.setReady(on); });
  bus.on('ui:kick', (id) => lobby.kick(id));
  bus.on('ui:start', (c) => { input.immerse(); lobby.setCfg(c); lobby.start(); });
  bus.on('ui:resume', () => { if (menu || game.phase === 'matchEnd') return; paused = false; ui.showPause(false); input.enabled = true; input.immerse(); input.lock(); });
  // From a match: back to the main menu. From the room or a pending connection: only the network closes.
  bus.on('ui:leave', () => { if (menu) { lobby.leave(); guardOff(); } else toMenu(); });
  bus.on('ui:rematch', () => { if (!lobby.active) { if (lastSolo) startSolo(lastSolo); } else if (lobby.isHost()) lobby.end(); });
  bus.on('ui:settings', (key) => { renderer.applySettings(settings); audio.setVolume(settings.volume); if (key === 'name') lobby.setMe(); });
  bus.on('ui:loadout', () => { saveSettings(settings); lobby.setMe(); if (game.local) game.local.loadout = { ...settings.loadout }; });
  bus.on('ui:preview', (id) => {
    const host = document.getElementById('weapon-preview');
    if (!id || !host || !WEAPONS[id]) { preview.hide(); return; }
    preview.show(host, id, modsOf(settings.loadout, id));
  });
  bus.on('ui:sound', (name) => audio.ui(name || 'click'));
  // Headphones plugged in, a sleeping laptop or a phone call can stop the sound at any time: every key or click revives it.
  const revive = () => { if (!audio.ctx || audio.ctx.state !== 'running') audio.unlock(); };
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, revive);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && audio.ctx) revive(); });

  input.onLockChange = (locked) => {
    if (locked) { if (paused) { paused = false; ui.showPause(false); } return; }
    pause();
  };
  // Esc without a captured mouse: the interface calls preventDefault() whenever it uses the key itself.
  addEventListener('keydown', (e) => { if (e.code === 'Escape' && !e.defaultPrevented && !input.locked) pause(); });
  addEventListener('resize', () => renderer.resize());
  addEventListener('beforeunload', (e) => { if (lobby.busy || (!menu && game.running && game.phase !== 'matchEnd')) e.preventDefault(); });
  // Say goodbye on the way out, so nobody has to wait for a timeout.
  addEventListener('pagehide', () => { if (lobby.active) lobby.leave(); });
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  // ---------------------------------------------------------------- loop
  const fxState = { time: 0, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0.5, grain: 0.5, indoor: 0 };
  const hud = {};

  const tick = (now, draw) => {
    let dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    if (paused && game.phase === 'matchEnd') paused = false;
    // Offline a pause really pauses, and so does a mouse that is not ours yet; online the world goes on without you.
    const inGame = !menu && game.running;
    const free = inGame && !busy && !input.locked && !document.hidden && game.phase !== 'matchEnd';
    const halt = !lobby.active && (paused || free);
    if (!halt) {
      if (inGame && game.local) {
        const w = game.local.weapon;
        if (input.locked && input.pressed('light')) game.toggleTorch();
        if (input.locked && input.pressed('laser')) game.toggleLaser();
        if (input.locked && input.pressed('check') && game.local.alive && !game.local.busy()) { viewmodel.checkMag(w.ammo / w.def.mag); game.ammoShow = 2.2; }
        if (input.locked && input.pressed('inspect') && game.local.alive && !game.local.busy()) viewmodel.inspect();
      }
      game.update(dt, inGame && !paused && !busy);
      audio.update(dt);
      lobby.update(dt);
    }
    // The browser gives the mouse away only after a click, and a guest may have clicked long ago.
    if (inGame && !busy && !paused && !input.locked && !document.hidden && game.phase !== 'matchEnd' && (clickT -= dt) <= 0) { clickT = 6; ui.toast('Kliknij w obraz, żeby przejąć mysz.'); }
    if (inGame) {
      const h = game.fillHud(hud);
      if (h) { h.fps = renderer.stats.fps; h.ms = renderer.stats.frameMs; ui.hud(h); }
      const show = input.down('score') && !paused;
      if (show !== tick.board || (show && (tick.boardT = (tick.boardT || 0) - dt) <= 0)) { tick.board = show; tick.boardT = 0.5; ui.scoreboard(show, show ? game.scoreboardRows() : null); }
    }
    input.endFrame();
    if (!draw) return;
    game.torches(dt);
    slow = damp(slow, halt ? 0 : 1, 6, dt);
    game.fillFx(fxState);
    renderer.render(dt, fxState);
    if (menu) preview.update(dt);
  };
  const frame = (now) => { requestAnimationFrame(frame); tick(now, true); };

  // A hidden tab stops requestAnimationFrame. A worker clock keeps the room and the match alive.
  const clock = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),33)'], { type: 'text/javascript' })));
  clock.onmessage = () => { if (document.hidden && lobby.active) tick(performance.now(), false); };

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
