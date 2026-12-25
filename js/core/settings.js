// Persistent player settings.
const KEY = 'grafit.settings.v2', OLD = 'grafit.settings.v1';

export const DEFAULTS = {
  name: 'Patyczak',
  sens: 1.0,            // mouse sensitivity multiplier
  adsSens: 0.8,         // multiplier while aiming
  invertY: false,
  fov: 102,             // horizontal FOV at 16:9 in degrees (80..120); the vertical FOV is derived from it
  lens: 0.7,            // 0..1 strength of the wide-angle lens distortion
  shake: 0.8,           // 0..1.2 camera shake/bob multiplier (motion sickness)
  freeAim: 1.0,         // 0..1.5 size of the weapon free-aim zone (0 = gun locked to view)
  grain: 0.6,           // 0..1 sensor grain/chromatic aberration
  quality: 'auto',      // 'auto' | 'low' | 'medium' | 'high'
  targetFps: 120,       // dynamic resolution target
  volume: 0.8,
  ammoHud: true,
  toggleAds: false,
  toggleCrouch: true,
  toggleLean: false,
  showFps: true,
  fullscreen: true,     // matches run in fullscreen, where the browser lets the game keep Ctrl+W to itself
  loadout: { primary: 'sokol', secondary: 'szpak', sight: 'dot', suppressor: false, laser: true, light: true, throwable: 'frag', mods: {} },   // mods: see modsOf() in js/weapons/defs.js
  binds: {
    forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD',
    jump: 'Space', crouch: 'ControlLeft', walk: 'ShiftLeft',
    leanL: 'KeyQ', leanR: 'KeyE', reload: 'KeyR', mode: 'KeyB', check: 'KeyT', inspect: 'KeyI',
    melee: 'KeyV', grenade: 'KeyG', light: 'KeyF', laser: 'KeyH',
    slot1: 'Digit1', slot2: 'Digit2', score: 'Tab',
    use: 'KeyE',          // doors; may share its key with a lean, see Player.readInput()
  },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  const out = {};
  for (const k in base) {
    const b = base[k];
    const o = over ? over[k] : undefined;
    if (k === 'mods') out[k] = isObj(o) ? o : {};           // free-form, cleaned by modsOf() where it is used
    else if (isObj(b)) out[k] = merge(b, isObj(o) ? o : null);
    else out[k] = typeof o === typeof b && (typeof o !== 'number' || Number.isFinite(o)) ? o : b;
  }
  return out;
}

export function loadSettings() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    // The keys changed with the new way of moving; everything else a player had set stays.
    if (!saved) { saved = JSON.parse(localStorage.getItem(OLD) || 'null'); if (saved) delete saved.binds; }
  } catch { /* corrupted or blocked storage */ }
  const s = merge(DEFAULTS, saved), old = saved && isObj(saved.binds) ? saved.binds : null;
  // Settings from before there were doors: if E already does something else, doors go where leaning right is.
  if (old && !old.use) for (const k in s.binds) if (k !== 'use' && k !== 'leanR' && s.binds[k] === s.binds.use) { s.binds.use = s.binds.leanR; break; }
  return s;
}
export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: keep in memory only */ }
}
