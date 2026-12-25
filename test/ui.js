// Drives the UI with a real bus and invented data. From the console: view('solo'), list, log, bench().
import { UI } from '../js/ui/ui.js';
import { Bus } from '../js/core/bus.js';
import { loadSettings } from '../js/core/settings.js';
import { WEAPONS } from '../js/weapons/defs.js';
import { MAPS } from '../js/world/maps.js';


const log = [];
class LogBus extends Bus { emit(n, a, b) { if (n !== 'ui:sound') log.push([n, a === undefined ? null : JSON.parse(JSON.stringify(a))]); super.emit(n, a, b); } }
const bus = new LogBus();
const settings = loadSettings();
const ui = new UI({ bus, settings, maps: MAPS, weapons: WEAPONS });

// A stand-in for the rendered world: paper, a dark side and a bright window.
const cv = document.getElementById('game'), cx = cv.getContext('2d');
function backdrop() {
  cx.fillStyle = '#ddd7c9'; cx.fillRect(0, 0, 640, 360);
  cx.fillStyle = '#4a4844'; cx.fillRect(0, 210, 230, 150);
  cx.fillStyle = '#8d8980'; cx.fillRect(420, 0, 220, 150);
  cx.fillStyle = '#6b6861'; cx.fillRect(470, 230, 170, 130);
  cx.strokeStyle = '#333'; cx.lineWidth = 1;
  for (let i = 0; i < 90; i++) { cx.beginPath(); cx.moveTo(i * 9, 0); cx.lineTo(i * 9 - 160, 360); cx.globalAlpha = 0.18; cx.stroke(); }
  cx.globalAlpha = 1;
}
backdrop();

const P = [
  { id: 1, name: 'Patyczak', color: 0xb52c1e, score: 3, kills: 7, deaths: 4, ping: 0, me: true, alive: true },
  { id: 2, name: 'Oleńka Żółć', color: 0x26568f, score: 2, kills: 5, deaths: 5, ping: 34, alive: true },
  { id: 3, name: '<b>Bartek</b>', color: 0x3f7a48, score: 4, kills: 8, deaths: 3, ping: 61, alive: false },
  { id: 4, name: 'Bot Grafek', color: 0xb8791a, score: 0, kills: 1, deaths: 9, bot: true, alive: true },
];
const state = {
  hp: 100, ammo: 30, mag: 30, reserve: 120, mode: 'auto', weapon: 'sokol', showAmmo: 0, throwable: 'frag', throwCount: 2, timer: 94, scores: P.slice(0, 2),
  round: 4, alive: 2, fps: 119.4, ms: 8.36, ping: 34, rec: true, spectating: false, flashAlpha: 0, objective: '',
};
const reset = () => Object.assign(state, { hp: 100, ammo: 30, mag: 30, reserve: 120, mode: 'auto', weapon: 'sokol', showAmmo: 0, throwable: 'frag', throwCount: 2, timer: 94, scores: P.slice(0, 2), round: 4, alive: 2, spectating: false, flashAlpha: 0, objective: '' });
const play = (over) => { ui.lobby(null); ui.hideAll(); reset(); Object.assign(state, over); ui.hud(state); };
const lobby = (over) => ({
  code: 'K7QWZ', isHost: true, meId: 1, players: [{ ...P[0], host: true }, { ...P[1], ready: true }, { ...P[2], ready: false }],
  config: { mode: 'duel', players: 4, map: 'strych', rounds: 5, skill: 0.55, bots: 1, fill: true }, ...over,
});

const views = {
  main: () => ui.showMenu(),
  solo: () => { ui.showMenu(); ui.go('solo'); },
  online: () => { ui.showMenu(); ui.openJoin('K7Q'); },
  onlineBusy: () => { ui.showMenu(); ui.go('online'); ui.lobby({ connecting: 'Szukamy pokoju K7QWZ…' }); },
  onlineError: () => { ui.showMenu(); ui.go('online'); ui.lobby({ error: 'not-found' }); },
  lobbyHost: () => { ui.showMenu(); ui.lobby(lobby()); },
  lobbyRunning: () => { ui.showMenu(); ui.lobby(lobby({ isHost: false, meId: 2, running: true })); },
  lobbyGuest: () => { ui.showMenu(); ui.lobby(lobby({ isHost: false, meId: 2 })); },
  arsenal: () => { ui.showMenu(); ui.go('arsenal'); },
  settings0: () => { ui.showMenu(); ui.go('settings'); ui.screens.settings.tab(0); },
  settings1: () => { ui.showMenu(); ui.go('settings'); ui.screens.settings.tab(1); },
  settings2: () => { ui.showMenu(); ui.go('settings'); ui.screens.settings.tab(2); },
  settings3: () => { ui.showMenu(); ui.go('settings'); ui.screens.settings.tab(3); },
  controls: () => { ui.showMenu(); ui.go('controls'); },
  pause: () => { play({}); ui.showPause(true); },
  loading: () => { ui.showLoading('Rysujemy mapę: Drukarnia', 0.62); },
  hud: () => { play({ showAmmo: 1, ammo: 21 }); ui.message('Runda 4', 'Pierwszy do pięciu wygranych', 60000); ui.kill({ killer: P[0], victim: P[1], weapon: 'sokol', head: true, me: 'killer' }); ui.kill({ killer: P[2], victim: P[3], weapon: 'frag' }); ui.kill({ killer: P[1], victim: P[2], weapon: 'kruk' }); },
  hudLow: () => { play({ hp: 23, ammo: 4, scores: P, alive: 3, timer: 8, objective: 'Zostań ostatnim patyczakiem' }); ui.damageFrom(1.1); ui.hitmark(false, false); },
  hudEmpty: () => { play({ hp: 61, ammo: 0, mag: 7, weapon: 'puchacz', mode: 'semi', reserve: 12, throwCount: 0, throwable: 'smoke', scores: P.slice(0, 3) }); ui.damageFrom(0); ui.hitmark(true, true); },
  hudWaves: () => { play({ round: 'Fala 3', timer: -1, scores: P, objective: 'Zostało wrogów: 4' }); },
  hudFfa: () => { play({ round: '', scores: [...P.map((p, i) => ({ ...p, me: false, id: 10 + i, score: 20 - i, name: 'Bot ' + i })), { ...P[0], id: 0 }] }); },
  hints: () => { localStorage.removeItem('grafit.hints.v1'); play({}); ui._hintStep(0); ui.hud(state); },
  hudBelt: () => { play({ ammo: 62, mag: 100, weapon: 'zuraw', reserve: 200, showAmmo: 1, throwable: 'flash', round: 'Fala 3', scores: P.slice(0, 1) }); },
  death: () => { play({ hp: 0, spectating: 'Oleńka Żółć', scores: P }); ui.death({ killer: P[1], weapon: 'orzel', head: true, dist: 31.4, next: 'Wracasz w następnej rundzie' }); },
  round: () => { play({ scores: P }); ui.roundEnd({ winner: P[1], scores: P, next: 4 }); },
  match: () => { play({ scores: P }); ui.roundEnd({ winner: P[0], me: true, final: true, rows: P, sub: 'Pięć wygranych rund do trzech' }); },
  board: () => { play({ scores: P }); ui.scoreboard(true, P); },
  toast: () => { ui.showMenu(); ui.toast('Ustawienia są znów domyślne. Nick i broń zostają.'); },
};

window.ui = ui; window.log = log; window.state = state; window.views = views; window.list = Object.keys(views); window.settings = settings; window.P = P;
window.step = (over) => { Object.assign(state, over); ui.hud(state); };
/** Shows a view with every running animation settled at a readable moment. */
window.view = (name) => {
  for (const f of ui.e.feedRows) { clearTimeout(f.t); f.el.hidden = true; }
  views[name]();
  void document.body.offsetWidth;
  document.getAnimations().forEach((a) => {
    const t = a.effect && a.effect.getComputedTiming();
    if (!t || !Number.isFinite(t.endTime)) return;
    if (a instanceof CSSTransition || a instanceof CSSAnimation) a.finish();
    else { a.pause(); a.currentTime = Math.min(t.endTime * 0.35, 400); }
  });
  return name;
};
/** Things that stick out of the window or whose text does not fit its box. */
window.overlaps = () => {
  const bad = [], W = innerWidth, H = innerHeight;
  for (const el of document.querySelectorAll('#ui button, #ui h1, #ui h2, #ui p, #ui label, #ui strong, #ui small, #ui b, #ui span, #ui output, #ui input')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
    if (r.right > W + 1 || r.left < -1) bad.push(['x', el.className || el.tagName, (el.textContent || '').slice(0, 30), Math.round(r.left), Math.round(r.right)]);
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth && getComputedStyle(el).overflow !== 'hidden' && getComputedStyle(el).display !== 'inline') bad.push(['fit', el.className || el.tagName, (el.textContent || '').slice(0, 30), el.scrollWidth, el.clientWidth]);
  }
  const sh = document.querySelector('.sheet');
  if (sh && sh.offsetHeight && sh.scrollHeight > sh.clientHeight + 1) bad.push(['scroll', ui.current, sh.scrollHeight - sh.clientHeight]);
  return bad;
};
window.bench = (n = 10000) => {
  play({});
  const s = { ...state };
  const run = (fn) => { const t = performance.now(); for (let i = 0; i < n; i++) { fn(i); ui.hud(s); } return +(performance.now() - t).toFixed(2); };
  run(() => {});
  const idle = run(() => {});
  const typical = run((i) => { s.timer = 180 - i / 120; s.fps = 118 + (i % 5); s.showAmmo = 0; if (i % 12 === 0) s.ammo = 30 - ((i / 12) % 31); if (i % 60 === 0) s.hp = 100 - ((i / 60) % 80); });
  const worst = run((i) => { s.ammo = i % 31; s.hp = 1 + (i % 100); s.timer = i % 600; s.showAmmo = (i % 17) / 16; s.flashAlpha = (i % 9) / 9; });
  reset(); ui.hud(state);
  return { calls: n, idleMs: idle, typicalMs: typical, everythingChangesMs: worst };
};
const first = new URLSearchParams(location.search).get('v');
window.view(first && views[first] ? first : 'main');
