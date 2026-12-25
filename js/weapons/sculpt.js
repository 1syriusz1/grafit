// Sculpted gear: small meshes in assets/parts that replace a hand-written shape when they are there.
//
// File <id>.bin, little endian: uint32 vertex count V, uint32 index count I, float32 extent in metres, then V * 3 int16
// positions (value / 32767 * extent), V * 3 int8 normals, V uint8 tone (value / 128 multiplies the colour of the wearer),
// V uint8 outline id, padding to 4 bytes, I * uint16 indices. Positions are already in the frame of the body part:
//   boot  Y forward from under the ankle, Z up, origin on the line heel - toe, cut off flat at the ankle
//   hat   origin at the middle of the head, Y up, front toward -Z
//   vest  origin at the neck base, Y along the spine, front toward -Z; open armholes, own pockets, lining kept because it shows through them
// All began as generated meshes of our own designs and were cut, slimmed, closed and toned for the pencil.
// Weapons are not sculpted: they stay as they are in models.js. test/sculpt.html shows every part next to the plain shape.

import * as THREE from 'three';

export const PARTS = ['boot', 'hat', 'vest'];
const cache = new Map();
let loading = null;

function decode(buf) {
  const h = new DataView(buf), V = h.getUint32(0, true), I = h.getUint32(4, true), k = h.getFloat32(8, true) / 32767, at = Math.ceil((12 + V * 11) / 4) * 4;
  if (!V || !I || V > 65535 || buf.byteLength < at + I * 2) throw new Error('broken file');
  const q = new Int16Array(buf, 12, V * 3), m = new Int8Array(buf, 12 + V * 6, V * 3), t = new Uint8Array(buf, 12 + V * 9, V), d = new Uint8Array(buf, 12 + V * 10, V);
  const position = new Float32Array(V * 3), normal = new Float32Array(V * 3), color = new Float32Array(V * 3), id = new Float32Array(V);
  for (let i = 0; i < V * 3; i++) { position[i] = q[i] * k; normal[i] = m[i] / 127; color[i] = t[(i / 3) | 0] / 128; }
  for (let i = 0; i < V; i++) id[i] = d[i];
  const g = new THREE.BufferGeometry(), B = THREE.BufferAttribute;
  g.setAttribute('position', new B(position, 3)); g.setAttribute('normal', new B(normal, 3)); g.setAttribute('color', new B(color, 3));
  g.setAttribute('aId', new B(id, 1)); g.setAttribute('aCap', new B(new Float32Array(V * 2), 2));
  g.setIndex(new B(new Uint16Array(buf.slice(at, at + I * 2)), 1));
  return g;
}

/** Fetches every part once. A missing, slow or broken file only means that the plain shape stays; it never stops the game. */
export function loadParts(ids = PARTS, patience = 4000) {
  return loading || (loading = Promise.all(ids.map(async (id) => {
    try {
      const r = await fetch(new URL(`../../assets/parts/${id}.bin`, import.meta.url), { signal: AbortSignal.timeout(patience) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      cache.set(id, decode(await r.arrayBuffer()));
    } catch (err) { console.warn('Rzeźbiona część niedostępna, zostaje zwykła:', id, String(err)); }
  })));
}

/** A fresh copy of one part (attributes shared, never write to them), or null when it was not loaded. */
export function partGeometry(id) {
  const g = cache.get(id);
  if (!g) return null;
  const c = new THREE.BufferGeometry();
  for (const n in g.attributes) c.setAttribute(n, g.attributes[n]);
  return c.setIndex(g.index);
}
