// Sculpted props: compact meshes in assets/props, loaded once at start and merged into the maps by MapBuilder.
//
// File <id>.bin, little endian: uint32 vertex count V, uint32 index count I, then V * 3 int16 positions
// (value / 32767 * extent, extent from PROPS), V * 3 uint8 colours, padding to 4 bytes, I * uint16 indices.
// Origin: middle of the footprint on the floor, metres, front towards -Z.

/** id -> { extent: metres of the largest half axis, size: [w, h, d], solids: [[x0, y0, z0, x1, y1, z1, material], ...] } */
export const PROPS = {};

const loaded = new Map();

/** Fetches every prop. A missing or broken file only means that prop is left out; it never stops the game. */
export async function loadProps() {
  await Promise.all(Object.keys(PROPS).map(async (id) => {
    try {
      const r = await fetch(new URL(`../../assets/props/${id}.bin`, import.meta.url));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer(), head = new Uint32Array(buf, 0, 2), V = head[0], I = head[1], k = PROPS[id].extent / 32767;
      const q = new Int16Array(buf, 8, V * 3), position = new Float32Array(V * 3);
      for (let i = 0; i < position.length; i++) position[i] = q[i] * k;
      const color = new Uint8Array(buf, 8 + V * 6, V * 3), at = Math.ceil((8 + V * 9) / 4) * 4;
      loaded.set(id, { position, color, index: new Uint16Array(buf, at, I) });
    } catch (err) { console.warn('Rekwizyt niedostępny:', id, err); }
  }));
}

/** { position, color, index } or null when it was not loaded. */
export const propMesh = (id) => loaded.get(id) || null;
