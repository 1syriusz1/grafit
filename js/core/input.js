// Keyboard, mouse and pointer lock. Mouse deltas are summed raw and consumed once per frame.

const isTyping = () => {
  const el = document.activeElement;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

export class Input {
  constructor(canvas, settings) {
    this.canvas = canvas;
    this.settings = settings;
    this.enabled = false;         // true only while a match is being played
    this.locked = false;
    this.keys = new Set();
    this.hits = new Set();        // codes pressed since the last endFrame()
    this.dx = 0; this.dy = 0; this.wheel = 0;
    this.onLockChange = null;
    this._raw = true;

    addEventListener('keydown', (e) => {
      if (!this.enabled || isTyping()) return;
      // The game uses these; the browser must not scroll, change focus or open menus.
      if (this.locked || e.code === 'Tab' || e.code === 'Space') {
        if (!/^F\d+$/.test(e.code)) e.preventDefault();
      }
      if (e.repeat) return;
      this.keys.add(e.code);
      this.hits.add(e.code);
    });
    addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      // Letting go of a lone Alt (sneaking) would open the menu of the browser and take the keyboard away.
      if (this.locked && (e.code === 'AltLeft' || e.code === 'AltRight')) e.preventDefault();
    });
    addEventListener('blur', () => this.release());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.release(); });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.locked) { this.immerse(); this.lock(); return; }
      e.preventDefault();
      const code = 'Mouse' + e.button;
      this.keys.add(code); this.hits.add(code);
    });
    addEventListener('mouseup', (e) => this.keys.delete('Mouse' + e.button));
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      // Some drivers report a single huge bogus delta right after locking.
      if (Math.abs(e.movementX) > 900 || Math.abs(e.movementY) > 900) return;
      this.dx += e.movementX; this.dy += e.movementY;
    });
    addEventListener('wheel', (e) => { if (this.locked) this.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (this.locked) this._tries = 0; else this.release();
      if (this.onLockChange) this.onLockChange(this.locked);
    });
  }

  release() { this.keys.clear(); this.hits.clear(); this.dx = this.dy = this.wheel = 0; }

  async lock() {
    if (this.locked || !this.canvas.requestPointerLock) return;
    try {
      const p = this._raw
        ? this.canvas.requestPointerLock({ unadjustedMovement: true })
        : this.canvas.requestPointerLock();
      if (p && p.then) await p;
    } catch (err) {
      // Raw input unsupported here: retry once without it. Any other refusal waits for the next click.
      if (this._raw && err && err.name === 'NotSupportedError') { this._raw = false; this.lock(); } else if (this.enabled && !this._retry && (this._tries = (this._tries || 0) + 1) < 4) {
        // Browsers refuse the mouse for about a second after Esc: ask again a little later.
        this._retry = setTimeout(() => { this._retry = 0; if (this.enabled && !this.locked && !document.hidden) this.lock(); }, 1350);
      }
    }
  }
  /**
   * Fullscreen with the keyboard captured. Crouching sits on Ctrl, and Ctrl+W would close the tab: only in fullscreen
   * does the browser hand such keys to the page. Needs a click; without it (or in Firefox and Safari) the page still asks before closing.
   */
  async immerse() {
    if (!this.settings.fullscreen || window !== window.top) return;
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock(['ControlLeft', 'ControlRight', 'KeyW', 'KeyT', 'KeyN', 'KeyQ', 'Tab']);
    } catch { /* refused: the match goes on in the window */ }
  }

  unlock() { clearTimeout(this._retry); this._retry = 0; if (document.pointerLockElement) document.exitPointerLock(); }

  down(action) { return this.keys.has(this.settings.binds[action]); }
  pressed(action) { return this.hits.has(this.settings.binds[action]); }
  code(c) { return this.keys.has(c); }
  codePressed(c) { return this.hits.has(c); }
  endFrame() { if (this.hits.size) this.hits.clear(); this.dx = 0; this.dy = 0; this.wheel = 0; }
}
