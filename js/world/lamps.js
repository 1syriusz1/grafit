// Dying lamps. One pure function answers "how bright is lamp i right now" for everybody: the renderer, the bots and the
// sound of the fitting. It only depends on the lamp and on the match clock, so every player in a room sees the same.
//
// flicker 0      steady
//         ..0.5  something burning or a weak current: it wavers, it never goes out
//         ..1    a fluorescent tube on its last legs: steady spells, stutter, a few quick blinks, seconds of dark

/** 0..1 from two integers. Same result in every browser: integer arithmetic only. */
function hash(a, b) {
  let h = (Math.imul(a + 1, 0x9E3779B1) ^ Math.imul(b + 7, 0x85EBCA77)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D); h = Math.imul(h ^ (h >>> 12), 0x297A2D39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
const smooth = (t) => t * t * (3 - 2 * t);
/** Smooth noise 0..1 along x. */
function wave(seed, x) { const i = Math.floor(x), f = smooth(x - i), a = hash(seed, i); return a + (hash(seed, i + 1) - a) * f; }

const DARK = 0.03;       // the ends of a dead tube still glow a little
const CELL = 0.115;      // shortest blink in seconds

/**
 * index: place in MapData.lamps; time: match clock in seconds. calm 0..1 rounds off the quick blinks for people who
 * asked for a quiet picture; whoever decides something (bots) leaves it at 0.
 */
export function lampLevel(index, flicker, time, calm = 0) {
  if (!(flicker > 0)) return 1;
  if (flicker <= 0.5) return 1 - flicker * (0.75 * wave(index + 211, time * 2.3) + 0.35 * wave(index + 509, time * 7.1) * (1 - calm));
  // Each lamp has a rhythm of its own, and no two of its spells are alike.
  const beat = 4.2 + 3.4 * hash(index, 1), T = time + 40 * hash(index, 2) + 1000, k = Math.floor(T / beat), t = T - k * beat;
  const bad = (flicker - 0.5) * 2, kind = hash(index + 31, k), out = 0.14 + 0.24 * bad, stutter = 0.20 + 0.16 * bad;
  if (kind < out) {
    // Dark. Shortly before the end the starter tries: two or three weak blinks, then the tube catches.
    const left = beat - t;
    if (t < 0.12) return DARK + (1 - DARK) * (1 - t / 0.12) * 0.6;
    if (left > 1.15) return DARK;
    const on = hash(index + 77, k * 64 + Math.floor(left / (CELL * 1.6))) > 0.58 ? 0.55 : DARK;
    return on + (0.2 - on) * calm * 0.85;
  }
  const hum = 0.93 + 0.07 * wave(index + 97, time * 9);
  if (kind < out + stutter) {
    // Stutter comes in short fits with a breather between them.
    const fit = hash(index + 131, k * 16 + Math.floor(t / 0.62)) < 0.55;
    if (!fit) return hum;
    const on = hash(index + 163, k * 128 + Math.floor(t / CELL)) > 0.42 ? 0.95 : 0.26;
    return on + (0.72 - on) * calm * 0.85;
  }
  if (kind < out + stutter + 0.22) {
    // Two blinks somewhere in an otherwise quiet spell.
    const at = (0.2 + 0.6 * hash(index + 191, k)) * beat, d = t - at;
    if ((d > 0 && d < 0.09) || (d > 0.21 && d < 0.36)) return 0.1 + 0.62 * calm;
  }
  return hum;
}
