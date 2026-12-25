// Sculpted props: compact meshes in assets/props, loaded once at start and merged into the maps by MapBuilder.
//
// File <id>.bin, little endian: uint32 vertex count V, uint32 index count I, then V * 3 int16 positions
// (value / 32767 * extent, extent from PROPS), V * 3 uint8 colours, padding to 4 bytes, I * uint16 indices.
// Origin: middle of the footprint on the floor, metres, front towards -Z. What stands against a wall (medCabinet, sofaOld,
// bench, tvOld) has its back at +size[2] / 2. The bed and the operating table have the head at +Z, the pram its handle.
// bikeWreck lies on its side and has no solids. dripStand, medCabinet, bench and swing are drawn by hand, the rest was
// sculpted with a generator and repaired. test/props.html shows and checks them all.

/** id -> { extent: metres of the largest half axis, size: [w, h, d], solids: [[x0, y0, z0, x1, y1, z1, material], ...] } */
export const PROPS = {
  bikeWreck: { extent: 0.8252, size: [1.074, 0.757, 1.649], solids: [] },
  tvOld: { extent: 0.9205, size: [0.66, 0.92, 0.44], solids: [[-0.33, 0, -0.18, 0.33, 0.425, 0.21, 'wood']] },
  operatingTable: { extent: 1.2005, size: [0.74, 1.2, 1.92], solids: [[-0.3, 0, -0.55, 0.3, 0.1, 0.35, 'metal'], [-0.33, 0.62, -0.94, 0.33, 0.94, 0.94, 'metal'], [-0.18, 0.1, -0.35, 0.18, 0.62, 0.05, 'metal']] },
  swing: { extent: 2.152, size: [2.654, 2.151, 1.744], solids: [[-1.32, 0, -0.87, -1.24, 0.7, -0.57, 'metal'], [-1.32, 0, 0.57, -1.24, 0.7, 0.87, 'metal'], [-1.3, 0.7, -0.57, -1.21, 1.4, -0.28, 'metal'], [-1.3, 0.7, 0.28, -1.21, 1.4, 0.57, 'metal'], [-1.27, 1.4, -0.28, -1.18, 2.1, 0.28, 'metal'], [1.24, 0, -0.87, 1.32, 0.7, -0.57, 'metal'], [1.24, 0, 0.57, 1.32, 0.7, 0.87, 'metal'], [1.21, 0.7, -0.57, 1.3, 1.4, -0.28, 'metal'], [1.21, 0.7, 0.28, 1.3, 1.4, 0.57, 'metal'], [1.18, 1.4, -0.28, 1.27, 2.1, 0.28, 'metal']] },
  bench: { extent: 0.9005, size: [1.8, 0.863, 0.539], solids: [[-0.88, 0, -0.24, 0.88, 0.46, 0.2, 'wood'], [-0.88, 0.46, 0.14, 0.88, 0.84, 0.269, 'wood']] },
  medCabinet: { extent: 1.7505, size: [0.872, 1.75, 0.757], solids: [[-0.42, 0.12, 0, 0.42, 1.72, 0.37, 'metal']] },
  dripStand: { extent: 1.8642, size: [0.575, 1.864, 0.6], solids: [[-0.05, 0, -0.05, 0.05, 1.8, 0.05, 'metal']] },
  xrayMachine: { extent: 1.7205, size: [0.7, 1.72, 1.8], solids: [[-0.29, 0.08, -0.05, 0.29, 0.8, 0.88, 'metal'], [-0.1, 0.8, -0.04, 0.1, 1.68, 0.13, 'metal']] },
  sofaOld: { extent: 0.8605, size: [1.62, 0.86, 0.88], solids: [[-0.78, 0, -0.42, 0.78, 0.44, 0.42, 'carpet'], [-0.78, 0.44, 0.14, 0.78, 0.8, 0.42, 'carpet']] },
  operatingLamp: { extent: 1.9505, size: [1.05, 1.95, 1.25], solids: [[-0.1, 0, 0.05, 0.1, 1.5, 0.25, 'metal']] },
  pram: { extent: 1.0605, size: [0.58, 1.06, 0.98], solids: [[-0.26, 0.1, -0.48, 0.26, 0.72, 0.28, 'carpet']] },
  dentistChair: { extent: 1.4705, size: [0.95, 1.47, 1.62], solids: [[-0.3, 0, -0.75, 0.3, 0.72, 0.42, 'metal'], [-0.33, 0.72, 0.33, 0.33, 1.4, 0.8, 'carpet']] },
  wheelchair: { extent: 0.9218, size: [0.65, 0.921, 0.965], solids: [[-0.3, 0, -0.2, 0.3, 0.6, 0.48, 'metal']] },
  hospitalBed: { extent: 1.0255, size: [0.95, 0.98, 2.05], solids: [[-0.44, 0.3, -1, 0.44, 0.66, 1, 'metal']] },
};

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
