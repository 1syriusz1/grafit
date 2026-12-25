// Helpers for looking at the interface inside the real game. In the console of http://localhost:8123/:
//   const T = (await import('/test/ui.game.js')).default; await T.solo({ mode: 'duel', players: 2, map: 'podworko' }); T.run(4); T.settle();
const G = window.GRAFIT, ui = G.ui;
let now = performance.now();

const T = {
  /** Advances the game by `sec` seconds of its own clock; draws only the last frame unless asked otherwise. */
  run(sec, each, hz = 60) {
    const n = Math.max(1, Math.round(sec * hz));
    now = Math.max(now, performance.now());
    for (let i = 0; i < n; i++) { now += 1000 / hz; if (each) each(i, n); G.tick(now, i === n - 1); }
    return T;
  },
  /** Ends every CSS transition and animation, and stops scripted ones at a readable moment. */
  settle(at = 0.35) {
    void document.body.offsetWidth;
    for (const a of document.getAnimations()) {
      const t = a.effect && a.effect.getComputedTiming();
      if (!t || !Number.isFinite(t.endTime)) continue;
      if (a instanceof CSSTransition || a instanceof CSSAnimation) a.finish(); else { a.pause(); a.currentTime = Math.min(t.endTime * at, 900); }
    }
    return T;
  },
  async solo(cfg) {
    now = Math.max(now, performance.now());
    ui._emit('ui:play', { mode: 'duel', players: 2, map: 'podworko', rounds: 5, skill: 0.5, bots: 1, ...cfg });
    await T.started();
    now = Math.max(now, performance.now());
    G.input.locked = true; G.input.enabled = true;
    return T;
  },
  /** Resolves once the match is on screen. */
  async started() { for (let i = 0; i < 80; i++) { await new Promise((r) => setTimeout(r, 100)); if (!ui.menuOpen && ui.o.load.hidden && G.game.local) return; } throw new Error('the match did not start'); },
  /** Bots stand still so a situation can be arranged by hand. */
  freeze() { for (const a of G.game.actors) { a.brain = null; Object.assign(a.cmd, { mx: 0, mz: 0, fire: false, lean: 0, sprint: false }); } return T; },
  others() { return G.game.actors.filter((a) => a !== G.game.local); },
  key(code, sec = 0.05) { const I = G.input; I.keys.add(code); I.hits.add(code); dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })); T.run(sec); I.keys.delete(code); dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })); return T; },
  screen(name, tab) { ui.go(name); if (tab !== undefined) ui.screens[name].tab(tab); return T.settle(); },
  /** Things that stick out of the window or whose text does not fit its box. */
  overlaps() {
    const bad = [], W = innerWidth, H = innerHeight;
    for (const el of document.querySelectorAll('#ui button, #ui h1, #ui h2, #ui p, #ui label, #ui strong, #ui small, #ui b, #ui span, #ui output, #ui input, #ui li')) {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      if (!r.width || !r.height || s.visibility === 'hidden') continue;
      if (r.right > W + 1 || r.left < -1) bad.push(['x', el.className || el.tagName, (el.textContent || '').slice(0, 30), Math.round(r.left), Math.round(r.right)]);
      if (el.closest('.hud') && (r.bottom > H + 1 || r.top < -1)) bad.push(['y', el.className || el.tagName, (el.textContent || '').slice(0, 30), Math.round(r.top), Math.round(r.bottom)]);
      if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth && s.overflow !== 'hidden' && s.display !== 'inline') bad.push(['fit', el.className || el.tagName, (el.textContent || '').slice(0, 30), el.scrollWidth, el.clientWidth]);
    }
    const sh = document.querySelector('.sheet');
    if (sh && sh.offsetHeight && sh.scrollHeight > sh.clientHeight + 1) bad.push(['scroll', ui.current, sh.scrollHeight - sh.clientHeight]);
    return bad;
  },
};
window.T = T;
export default T;
