// Sculpted props: compact meshes in assets/props, loaded once at start and merged into the maps by MapBuilder.
//
// File <id>.bin, little endian: uint32 vertex count V, uint32 index count I, then V * 3 int16 positions
// (value / 32767 * extent, extent from PROPS), V * 3 uint8 colours, padding to 4 bytes, I * uint16 indices.
// Origin: middle of the footprint on the floor, metres, front towards -Z. What stands against a wall (medCabinet, sofaOld,
// bench, tvOld) has its back at +size[2] / 2. The bed and the operating table have the head at +Z, the pram its handle.
// bikeWreck lies on its side: one steps over it. dripStand, medCabinet, bench and swing are drawn by hand, the rest was
// sculpted with a generator and repaired. test/props.html shows and checks them all.

/** id -> { extent: metres of the largest half axis, size: [w, h, d], solids: [[x0, y0, z0, x1, y1, z1, material], ...] stop bullets,
 *         body: [[x0, y0, z0, x1, y1, z1], ...] stop bodies }. Measured on the meshes, never read from them: a machine without the file has the same colliders. */
export const PROPS = {
  bikeWreck: { extent: 0.8252, size: [1.074, 0.757, 1.649], solids: [[-0.5, 0, -0.78, 0.5, 0.2, 0.78, 'metal'], [-0.3, 0.2, -0.75, 0.42, 0.38, 0.72, 'metal']], body: [[-0.42, 0, -0.7, 0.42, 0.3, 0.7]] },
  tvOld: { extent: 0.9205, size: [0.66, 0.92, 0.44], solids: [[-0.33, 0, -0.22, 0.33, 0.46, 0.22, 'wood']], body: [[-0.33, 0, -0.22, 0.33, 0.46, 0.22]] },
  operatingTable: { extent: 1.2005, size: [0.74, 1.2, 1.92], solids: [[-0.31, 0, -0.57, 0.32, 0.13, 0.33, 'metal'], [-0.06, 0.1, -0.23, 0.09, 0.7, -0.04, 'metal'], [-0.13, 0.58, -0.36, 0.14, 0.76, 0.21, 'metal'], [-0.33, 0.48, -0.22, 0.33, 0.6, -0.05, 'metal'], [-0.35, 0.74, -0.96, 0.35, 0.96, 0.57, 'metal'], [-0.34, 0.92, 0.5, 0.34, 1.18, 0.96, 'metal']], body: [[-0.32, 0, -0.96, 0.32, 0.96, 0.57], [-0.32, 0, 0.45, 0.32, 1.15, 0.96]] },
  swing: { extent: 2.152, size: [2.654, 2.151, 1.744], solids: [[-1.32, 0, -0.87, -1.24, 0.7, -0.57, 'metal'], [-1.32, 0, 0.57, -1.24, 0.7, 0.87, 'metal'], [-1.3, 0.7, -0.57, -1.21, 1.4, -0.28, 'metal'], [-1.3, 0.7, 0.28, -1.21, 1.4, 0.57, 'metal'], [-1.27, 1.4, -0.28, -1.18, 2.1, 0.28, 'metal'], [1.24, 0, -0.87, 1.32, 0.7, -0.57, 'metal'], [1.24, 0, 0.57, 1.32, 0.7, 0.87, 'metal'], [1.21, 0.7, -0.57, 1.3, 1.4, -0.28, 'metal'], [1.21, 0.7, 0.28, 1.3, 1.4, 0.57, 'metal'], [1.18, 1.4, -0.28, 1.27, 2.1, 0.28, 'metal'], [-0.88, 0.38, -0.1, -0.36, 0.5, 0.13, 'wood'], [0.36, 0.38, -0.1, 0.88, 0.5, 0.13, 'wood']], body: [[-1.32, 0, -0.87, -1.24, 0.7, -0.57], [-1.32, 0, 0.57, -1.24, 0.7, 0.87], [-1.3, 0.7, -0.57, -1.21, 1.4, -0.28], [-1.3, 0.7, 0.28, -1.21, 1.4, 0.57], [-1.27, 1.4, -0.28, -1.18, 2.1, 0.28], [1.24, 0, -0.87, 1.32, 0.7, -0.57], [1.24, 0, 0.57, 1.32, 0.7, 0.87], [1.21, 0.7, -0.57, 1.3, 1.4, -0.28], [1.21, 0.7, 0.28, 1.3, 1.4, 0.57], [1.18, 1.4, -0.28, 1.27, 2.1, 0.28]] },
  bench: { extent: 0.9005, size: [1.8, 0.863, 0.539], solids: [[-0.9, 0.3, -0.27, 0.9, 0.47, 0.19, 'wood'], [-0.74, 0, -0.24, -0.6, 0.32, 0.18, 'metal'], [0.6, 0, -0.24, 0.74, 0.32, 0.18, 'metal'], [-0.9, 0.5, 0.14, 0.9, 0.86, 0.27, 'wood']], body: [[-0.9, 0, -0.27, 0.9, 0.46, 0.18], [-0.9, 0.46, 0.14, 0.9, 0.86, 0.27]] },
  medCabinet: { extent: 1.7505, size: [0.872, 1.75, 0.757], solids: [[-0.43, 0, 0, 0.43, 1.75, 0.38, 'metal']], body: [[-0.43, 0, 0, 0.43, 1.75, 0.38]] },
  dripStand: { extent: 1.8642, size: [0.575, 1.864, 0.6], solids: [[-0.05, 0.1, -0.05, 0.05, 1.86, 0.05, 'metal'], [-0.28, 0, -0.04, 0.28, 0.12, 0.04, 'metal'], [-0.04, 0, -0.28, 0.04, 0.12, 0.28, 'metal'], [0.05, 1.3, -0.04, 0.21, 1.66, 0.05, 'metal']], body: [[-0.12, 0, -0.12, 0.12, 1.86, 0.12]] },
  xrayMachine: { extent: 1.7205, size: [0.7, 1.72, 1.8], solids: [[-0.35, 0, -0.16, 0.35, 0.42, 0.83, 'metal'], [-0.29, 0.42, -0.08, 0.29, 0.88, 0.9, 'metal'], [-0.12, 0.86, -0.05, 0.12, 1.72, 0.14, 'metal'], [-0.08, 1.48, -0.67, 0.08, 1.72, 0, 'metal'], [-0.22, 0.86, -0.9, 0.22, 1.5, -0.45, 'metal']], body: [[-0.33, 0, -0.16, 0.33, 0.88, 0.9], [-0.12, 0.88, -0.1, 0.12, 1.72, 0.14], [-0.2, 0, -0.9, 0.2, 1.72, -0.1]] },
  sofaOld: { extent: 0.8605, size: [1.62, 0.86, 0.88], solids: [[-0.75, 0, -0.43, 0.75, 0.45, 0.4, 'carpet'], [-0.68, 0.45, 0.1, 0.68, 0.86, 0.43, 'carpet'], [-0.81, 0.4, -0.41, -0.62, 0.65, 0.41, 'carpet'], [0.62, 0.4, -0.41, 0.81, 0.65, 0.41, 'carpet']], body: [[-0.78, 0, -0.42, 0.78, 0.45, 0.42], [-0.78, 0.45, 0.12, 0.78, 0.86, 0.42]] },
  operatingLamp: { extent: 1.9505, size: [1.05, 1.95, 1.25], solids: [[-0.5, 0, 0.1, 0.5, 0.2, 0.25, 'metal'], [-0.1, 0, -0.3, 0.1, 0.2, 0.62, 'metal'], [-0.12, 0.2, 0.08, 0.02, 1.3, 0.22, 'metal'], [-0.3, 1.22, -0.58, 0.2, 1.92, 0.15, 'metal']], body: [[-0.25, 0, -0.1, 0.25, 1.9, 0.4]] },
  pram: { extent: 1.0605, size: [0.58, 1.06, 0.98], solids: [[-0.26, 0.28, -0.49, 0.26, 0.82, 0.26, 'carpet'], [-0.27, 0, -0.48, -0.19, 0.3, 0.29, 'metal'], [0.19, 0, -0.48, 0.27, 0.3, 0.29, 'metal'], [-0.27, 0.8, -0.47, 0.27, 1.02, 0.0, 'carpet'], [-0.29, 0.78, 0.22, 0.29, 1.06, 0.49, 'metal']], body: [[-0.28, 0, -0.49, 0.28, 0.95, 0.45]] },
  dentistChair: { extent: 1.4705, size: [0.95, 1.47, 1.62], solids: [[-0.36, 0, -0.25, 0.4, 0.12, 0.62, 'metal'], [-0.32, 0.16, -0.81, 0.32, 0.42, 0.3, 'metal'], [-0.38, 0.37, -0.42, 0.38, 0.73, 0.4, 'carpet'], [-0.47, 0.72, 0.05, -0.36, 1.1, 0.55, 'metal'], [0.36, 0.72, 0.05, 0.47, 1.1, 0.55, 'metal'], [-0.33, 0.7, 0.28, 0.33, 1.1, 0.62, 'carpet'], [-0.3, 1.05, 0.48, 0.3, 1.3, 0.72, 'carpet'], [-0.13, 1.28, 0.58, 0.13, 1.47, 0.81, 'carpet']], body: [[-0.38, 0, -0.78, 0.38, 0.73, 0.6], [-0.42, 0.73, 0.05, 0.42, 1.12, 0.6], [-0.3, 0, 0.45, 0.3, 1.45, 0.75]] },
  wheelchair: { extent: 0.9218, size: [0.65, 0.921, 0.965], solids: [[-0.33, 0, -0.32, -0.2, 0.62, 0.48, 'metal'], [0.2, 0, -0.32, 0.33, 0.62, 0.48, 'metal'], [-0.25, 0.38, -0.32, 0.25, 0.58, 0.42, 'carpet'], [-0.29, 0.58, -0.17, -0.2, 0.74, 0.3, 'metal'], [0.2, 0.58, -0.17, 0.29, 0.74, 0.3, 'metal'], [-0.27, 0.56, 0.2, 0.27, 0.92, 0.45, 'carpet'], [-0.28, 0.06, -0.48, 0.28, 0.3, -0.28, 'metal']], body: [[-0.31, 0, -0.46, 0.31, 0.62, 0.46], [-0.28, 0.62, 0.1, 0.28, 0.92, 0.45]] },
  hospitalBed: { extent: 1.0255, size: [0.95, 0.98, 2.05], solids: [[-0.47, 0.42, -1.02, 0.47, 0.76, 1.02, 'carpet'], [-0.42, 0.22, -0.91, 0.42, 0.42, 0.9, 'metal'], [-0.42, 0, 0.7, -0.32, 0.24, 0.9, 'metal'], [0.32, 0, 0.7, 0.42, 0.24, 0.9, 'metal'], [-0.42, 0, -0.9, -0.32, 0.24, -0.7, 'metal'], [0.32, 0, -0.9, 0.42, 0.24, -0.7, 'metal'], [-0.47, 0.74, 0.85, 0.47, 0.98, 1.02, 'metal'], [-0.47, 0.74, -1.02, 0.47, 0.98, -0.85, 'metal']], body: [[-0.45, 0, -1, 0.45, 0.72, 1], [-0.45, 0.72, 0.88, 0.45, 0.98, 1.02], [-0.45, 0.72, -1.02, 0.45, 0.98, -0.88]] },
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
export const propMesh = (id) => (propMesh.off ? null : loaded.get(id) || null);
propMesh.off = false;                      // tests: as if no file had arrived
