// Contact sheets and automatic checks for js/weapons/models.js.
// Everything is driven by functions on window, so it also works in a background tab:
//   sheet(kind, ids, opts)  kind: 'side' | 'left' | 'quarter' | 'top' | 'ads' | 'explode' | 'far' | 'anchors'
//   one(id, opts)           one weapon large; opts: { yaw, pitch, dist, sight, suppressor, laser, light, open, x, y, z }
//   kit(ids, sets, opts)    the same weapons with several sets of modifications, one row per weapon; far: true = third person
//   check()                 geometry, anchors, sight lines, triangle counts -> { ok, rows, errors }
import * as THREE from 'three';
import { WEAPONS, WEAPON_IDS, modChoices } from '../js/weapons/defs.js';
import * as M from '../js/weapons/models.js';
import { sketchMaterial } from '../js/render/materials.js';

const sheetCanvas = document.getElementById('sheet');
const g2 = sheetCanvas.getContext('2d');
const glCanvas = document.getElementById('gl');
// ?numbers in the address: no WebGL, for check() alone.
const blind = location.search.includes('numbers');
const R = blind ? { scene: new THREE.Scene(), viewRoot: new THREE.Group(), camera: new THREE.PerspectiveCamera(), stats: { tris: 0 }, resize() {}, bakeShadows() {}, render() {} }
  : new (await import('../js/render/renderer.js')).SketchRenderer(glCanvas, { quality: 'high', fov: 82, lens: 0, grain: 0, targetFps: 60 });
R.fixedScale = 1;
R.bakeShadows({ min: [-3, -3, -15], max: [3, 3, 3] }, [0.45, 0.8, 0.4]);   // the shadow map must exist before the first draw
const FX = { time: 1.3, exposure: 1, flash: 0, hurt: 0, dead: 0, suppress: 0, aim: 0, scope: 0, camYawVel: 0, camPitchVel: 0, lens: 0, grain: 0, indoor: 0 };
const matObj = sketchMaterial('object'), matView = sketchMaterial('view');
const EXTRA = ['olowek', 'frag', 'flash', 'smoke'];
const box = new THREE.Box3(), size = new THREE.Vector3(), mid = new THREE.Vector3();

function setSize(w, h) { glCanvas.style.width = w + 'px'; glCanvas.style.height = h + 'px'; R.resize(); R.fixedScale = 1; }
function clearScene() { while (R.scene.children.length) R.scene.remove(R.scene.children[0]); while (R.viewRoot.children.length) R.viewRoot.remove(R.viewRoot.children[0]); }
function blit(x, y, w, h, fx = FX) { if (blind) return; R.render(1 / 60, fx); g2.drawImage(glCanvas, x, y, w, h); }
function label(t, x, y) { g2.fillStyle = '#333'; g2.font = '13px system-ui'; g2.fillText(t, x + 6, y + 15); }

/** Frames an object so that it fills the view from a given direction. */
function frame(obj, yaw, pitch, aspect, zoom = 1) {
  obj.updateMatrixWorld(true);
  box.makeEmpty();
  obj.traverse((o) => { if (o.isMesh && o.visible) { o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
  box.getCenter(mid); box.getSize(size);
  const c = R.camera;
  c.fov = 12;
  const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  // Extents as seen from that side.
  const wx = Math.abs(Math.cos(yaw)) * size.x + Math.abs(Math.sin(yaw)) * size.z;
  const wy = size.y * Math.cos(pitch) + Math.sin(pitch) * (Math.abs(Math.sin(yaw)) * size.x + Math.abs(Math.cos(yaw)) * size.z);
  const t = Math.tan(6 * Math.PI / 180);
  const d = Math.max(wx / 2 / (t * aspect), wy / 2 / t) * 1.1 / zoom;
  c.position.copy(mid).addScaledVector(dir, d + 0.3);
  c.near = Math.max(0.05, d - 1.5); c.far = d + 3;
  c.lookAt(mid); c._f = 0;
  c.updateProjectionMatrix();
  R._fov = 0;
}

function openRig(rig, t = 1) {                     // poses every moving part and pulls the assembly apart
  const p = rig.parts, m = M.movePart;
  if (p.mag) m(p.mag, 1, p.mag.userData.rock ? 0.6 : 0);
  if (p.slide) m(p.slide, t);
  if (p.bolt) m(p.bolt, t, t);
  if (p.carrier) m(p.carrier, t);
  if (p.pump) m(p.pump, t);
  if (p.trigger) m(p.trigger, t);
  if (p.hammer) m(p.hammer, t);
  if (p.cover) m(p.cover, t);
  if (p.barrels) m(p.barrels, t);
  if (p.rounds) m(p.rounds, t);
  if (p.cylinder) { m(p.cylinder, t); m(p.ejector, t); }
  if (p.drum) m(p.drum, 0.3);
  if (p.pin) m(p.pin, t);
  if (p.lever) m(p.lever, t * 0.6);
  const L = rig.dims.length;
  if (p.shell) { p.shell.visible = true; p.shell.position.set(0, -0.19, 0.02 - L * 0.2); }
  if (p.speedloader) { p.speedloader.visible = true; p.speedloader.position.set(0, 0.0, -0.1); p.speedloader.position.y = -0.1; }
}

window.one = (id, o = {}) => {
  const w = o.w || 1280, h = o.h || 720;
  sheetCanvas.width = w; sheetCanvas.height = h;
  setSize(w, h); clearScene();
  const rig = M.buildWeapon(id, { ...o, sight: o.sight || 'iron' }, matObj);
  if (o.open) openRig(rig, o.open === true ? 1 : o.open);
  R.scene.add(rig.root);
  frame(rig.root, o.yaw === undefined ? Math.PI / 2 : o.yaw, o.pitch || 0, w / h, o.zoom || 1);
  if (o.at) { const d = new THREE.Vector3(...o.at).sub(mid); R.camera.position.add(d); }
  blit(0, 0, w, h);
  label(id + ' ' + JSON.stringify(o), 0, 0);
  return R.stats.tris;
};

window.sheet = (kind, ids = [...WEAPON_IDS, ...EXTRA], o = {}) => {
  const cols = o.cols || (ids.length > 9 ? 4 : ids.length > 4 ? 3 : 2);
  let cells = [];
  if (kind === 'ads') { for (const id of ids) if (WEAPONS[id]) for (const s of WEAPONS[id].sights) cells.push([id, s]); }
  else cells = ids.map((id) => [id, WEAPONS[id] ? (o.sight === 'first' ? WEAPONS[id].sights[0] : o.sight || 'iron') : 'none']);
  const cw = Math.floor((o.width || 1280) / cols), ch = Math.round(cw * (o.ratio || 0.5));
  const rows = Math.ceil(cells.length / cols);
  sheetCanvas.width = cw * cols; sheetCanvas.height = ch * rows;
  const ss = o.ss || 2;
  setSize(cw * ss, ch * ss);
  cells.forEach(([id, sight], i) => {
    const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
    clearScene();
    const opt = { ...o, sight };
    if (kind === 'far') {
      const m = new THREE.Mesh(M.thirdPersonGeometry(id, opt), matObj);
      R.scene.add(m);
      frame(m, 1.1, 0.25, cw / ch);
      blit(x, y, cw, ch);
    } else if (kind === 'ads') {
      const rig = M.buildWeapon(id, opt, matView);
      const e = rig.dims.eyeRelief + (o.back || 0.05), a = rig.anchors.sight;
      rig.root.position.set(-a.x + (o.ox || 0), -a.y + (o.oy || 0), -a.z - e);
      R.viewRoot.add(rig.root);
      // A target board 12 m away so that the reticle and the post have something to sit on.
      const t = new THREE.Mesh(new THREE.CircleGeometry(0.5, 24), matObj); t.position.set(0, 0, -12); R.scene.add(t);
      const t2 = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 0.1), matObj); t2.position.set(0, 0, -12.2); R.scene.add(t2);
      R.camera.position.set(0, 0, 0); R.camera.quaternion.identity(); R.camera.fov = o.fov || 44; R.camera.near = 0.05; R.camera.far = 140; R.camera.updateProjectionMatrix(); R._fov = 0;
      blit(x, y, cw, ch, { ...FX, aim: 1 });
    } else {
      const rig = M.buildWeapon(id, opt, matObj);
      if (kind === 'explode') openRig(rig);
      R.scene.add(rig.root);
      if (kind === 'anchors') {
        const geo = new THREE.SphereGeometry(0.007, 8, 6), col = new Float32Array(geo.attributes.position.count * 3);
        for (let q = 0; q < col.length; q += 3) { col[q] = 0.9; col[q + 1] = 0.1; col[q + 2] = 0.1; }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        const X = 0.12;                              // pulled towards the camera so that they are not hidden
        for (const k in rig.anchors) { const s = new THREE.Mesh(geo, matObj); s.position.copy(rig.anchors[k]); s.position.x += X; rig.root.add(s); }
      }
      const v = kind === 'side' || kind === 'anchors' || kind === 'explode' ? [Math.PI / 2, 0] : kind === 'left' ? [-0.95, 0.28] : kind === 'top' ? [Math.PI / 2, 1.35] : kind === 'front' ? [2.5, 0.2] : [0.85, 0.32];
      frame(rig.root, o.yaw === undefined ? v[0] : o.yaw, o.pitch === undefined ? v[1] : o.pitch, cw / ch);
      blit(x, y, cw, ch);
      if (kind === 'anchors') {
        for (const k in rig.anchors) {
          const p = rig.anchors[k].clone(); p.x += 0.12; p.project(R.camera);
          g2.fillStyle = '#b00'; g2.font = '11px system-ui';
          g2.fillText(k, x + (p.x * 0.5 + 0.5) * cw + 4, y + (0.5 - p.y * 0.5) * ch - 4);
        }
      }
    }
    label(id + (kind === 'ads' ? ' / ' + sight : ''), x, y);
    g2.strokeStyle = '#0002'; g2.strokeRect(x + 0.5, y + 0.5, cw, ch);
  });
  clearScene();
  return cells.length;
};

window.KITS = [{}, { muzzle: 'suppressor', grip: 'vertical', mag: 'ext', laser: true, light: true }, { muzzle: 'brake', grip: 'angled', mag: 'fast', light: true }, { muzzle: 'comp', grip: 'stubby', mag: 'ext', laser: true }];
window.kit = (ids, sets = window.KITS, o = {}) => {
  const cols = sets.length * (o.pair || 1), cw = Math.floor((o.width || 1280) / cols), ch = Math.round(cw * (o.ratio || 0.5));
  sheetCanvas.width = cw * cols; sheetCanvas.height = ch * Math.ceil(ids.length / (o.pair || 1)); setSize(cw * 2, ch * 2);
  let most = 0;
  ids.forEach((id, n) => sets.forEach((q, i) => {
    clearScene();
    const x = (i + sets.length * (n % (o.pair || 1))) * cw, y = Math.floor(n / (o.pair || 1)) * ch;
    const root = o.far ? new THREE.Mesh(M.thirdPersonGeometry(id, q), matObj) : M.buildWeapon(id, { sight: 'iron', ...q }, matObj).root;
    if (o.far) most = Math.max(most, root.geometry.index.count / 3);
    R.scene.add(root); frame(root, o.yaw === undefined ? -0.95 : o.yaw, o.pitch === undefined ? 0.12 : o.pitch, cw / ch, o.zoom || 1);
    blit(x, y, cw, ch); label(id + ' ' + [q.muzzle, q.grip, q.mag].filter(Boolean).join(' '), x, y);
  }));
  clearScene();
  return most;
};

const ray = new THREE.Raycaster();
function meshesOf(rig, skip = []) {
  const out = [];
  rig.root.updateMatrixWorld(true);
  rig.root.traverse((o) => { if (o.isMesh && o.visible && !skip.includes(o.name)) out.push(o); });
  return out;
}
function cast(list, x, y, z, dx, dy, dz, far) {
  ray.set(new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, dz)); ray.near = 0; ray.far = far;
  return ray.intersectObjects(list, false);
}
const probeMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

window.check = () => {
  const rows = [], errors = [];
  const bad = (id, m) => errors.push(id + ': ' + m);
  const t0 = performance.now();
  M.preloadWeapons();
  const buildMs = performance.now() - t0;
  for (const id of [...WEAPON_IDS, ...EXTRA]) {
    const def = WEAPONS[id];
    const w = M.getWeaponModel(id);
    if (w !== M.getWeaponModel(id)) bad(id, 'model is not cached');
    const row = { id, dims: [w.dims.length, w.dims.height, w.dims.width].map((v) => +(v * 1000).toFixed(0)).join('x'), want: def ? def.length * 1000 : '-' };
    if (def && Math.abs(w.dims.length - def.length) > def.length * 0.06) bad(id, 'length ' + w.dims.length.toFixed(3) + ' instead of ' + def.length);
    let bare = 0;
    for (const k in w.parts) {
      const g = w.parts[k].geometry, a = g.attributes;
      if (!w.parts[k].data.hidden) bare += g.index.count / 3;
      for (const n of ['position', 'normal', 'color', 'aId']) {
        if (!a[n]) { bad(id, k + ' lacks ' + n); continue; }
        for (let i = 0; i < a[n].array.length; i++) if (!Number.isFinite(a[n].array[i])) { bad(id, k + ' ' + n + ' is not finite'); break; }
      }
      for (let i = 0; i < a.normal.count; i++) { const l = Math.hypot(a.normal.getX(i), a.normal.getY(i), a.normal.getZ(i)); if (Math.abs(l - 1) > 0.01) { bad(id, k + ' normal length ' + l); break; } }
      for (let i = 0; i < a.aId.count; i++) { const v = a.aId.getX(i); if (v < 1 || v > 255) { bad(id, k + ' aId ' + v); break; } }
      // Faces must look the same way as their normals.
      let flip = 0; const ix = g.index.array, P = a.position, N = a.normal;
      const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), Q = new THREE.Vector3();
      for (let i = 0; i < ix.length; i += 3) {
        A.fromBufferAttribute(P, ix[i]); B.fromBufferAttribute(P, ix[i + 1]).sub(A); C.fromBufferAttribute(P, ix[i + 2]).sub(A); B.cross(C);
        Q.fromBufferAttribute(N, ix[i]); if (B.dot(Q) < -1e-10) flip++;
      }
      if (flip > ix.length / 3 * 0.02) bad(id, k + ': ' + flip + ' faces against their normals');
    }
    row.bare = bare;
    const far = M.thirdPersonGeometry(id, { sight: 'iron' });
    row.far = far.index.count / 3; let worst = 0;
    const sights = def ? def.sights : ['none'];
    row.los = '';
    let most = 0;
    for (const s of sights) {
      for (const sup of [false, true]) worst = Math.max(worst, M.thirdPersonGeometry(id, { sight: s, suppressor: sup }).index.count / 3);
      const rig = M.buildWeapon(id, { sight: s, suppressor: true, laser: true, light: true }, probeMat);
      let tris = 0; rig.root.traverse((o) => { if (o.isMesh && o.visible) tris += o.geometry.index.count / 3; });
      most = Math.max(most, tris);
      for (const k in rig.anchors) { const v = rig.anchors[k]; if (!v || !v.isVector3 || !Number.isFinite(v.x + v.y + v.z)) bad(id, 'anchor ' + k + ' is not finite'); }
      const need = def ? ['muzzle', 'eject', 'gripR', 'gripL', 'magWell', 'magGrip', 'bolt', 'boltRelease', 'stock', 'sight', 'laser', 'light'] : ['muzzle', 'gripR', 'gripL', 'sight'];
      for (const k of need) if (!rig.anchors[k]) bad(id, 'anchor ' + k + ' is missing');
      if (!def) continue;
      const a = rig.anchors, list = meshesOf(rig, ['lens']);
      if (a.muzzle.z > a.gripR.z - 0.05) bad(id, 'muzzle behind the grip');
      if (def.suppressible !== !!rig.parts.suppressor) bad(id, 'suppressor mismatch');
      if (rig.parts.suppressor && a.muzzle.z > w.anchors.muzzle.z - 0.05) bad(id, 'suppressor does not move the muzzle');
      if (a.stock.z < 0) bad(id, 'stock point in front of the grip');
      if ((s !== 'iron') !== !!rig.parts.lens) bad(id, s + ': lens mismatch');
      // Sight line: the eye sits behind the anchor and looks along -Z.
      const back = rig.dims.eyeRelief + 0.05;
      const hit = cast(list, a.sight.x, a.sight.y, a.sight.z + back, 0, 0, -1, 3);
      let up = 0;
      for (const [dx, dy] of [[0, 0.002], [0.0015, 0.0012], [-0.0015, 0.0012], [0, 0.0035]]) if (cast(list, a.sight.x + dx, a.sight.y + dy, a.sight.z + back, 0, 0, -1, 3).length) up++;
      if (hit.length) bad(id, s + ': sight line blocked by ' + hit[0].object.name + ' at z ' + hit[0].point.z.toFixed(3));
      if (up) bad(id, s + ': ' + up + ' of 4 rays above the sight line are blocked');
      row.los += s + (hit.length || up ? '!' : '') + ' ';
      if (s === 'iron') {
        // The post must stand right under the line, otherwise there is nothing to aim with.
        const post = cast(list, a.sight.x, a.sight.y - 0.0015, a.sight.z + back, 0, 0, -1, 3).filter((h) => h.point.z < a.sight.z - 0.05);
        if (!post.length) bad(id, 'no front post under the sight line');
        // Muzzle anchor on the bore, open space in front of it.
        if (cast(list, a.muzzle.x, a.muzzle.y, a.muzzle.z - 0.001, 0, 0, -1, 1).length) bad(id, 'something in front of the muzzle');
        // Support hand: surface close above the palm, free space below.
        const solid = meshesOf(rig, ['lens', 'laser', 'light']);
        const L = a.gripL;
        if (rig.dims.support === 'under') {
          const over = cast(solid, L.x, L.y - 0.02, L.z, 0, 1, 0, 0.2)[0];
          row.palm = over ? +((over.point.y - L.y) * 1000).toFixed(1) : 'none';
          if (!over || Math.abs(over.point.y - L.y) > 0.012) bad(id, 'gripL is ' + (over ? ((over.point.y - L.y) * 1000).toFixed(1) + ' mm from the surface' : 'not under anything'));
          for (const dz of [-0.035, 0, 0.035]) if (cast(solid, L.x, L.y - 0.012, L.z + dz, 0, -1, 0, 0.09).length) bad(id, 'something under the support hand');
          if (L.z > -0.05 || L.z < a.muzzle.z) bad(id, 'gripL out of place');
        }
        // The magazine must be able to leave: its top has to clear the well after full travel.
        const m = rig.parts.mag;
        if (m && def.reload.style !== 'belt') {
          m.geometry.computeBoundingBox();
          const top0 = m.position.y + m.geometry.boundingBox.max.y;
          M.movePart(m, 1);
          const top1 = m.position.y + m.geometry.boundingBox.max.y;
          const lower = cast([rig.parts.body], a.magWell.x, top0, a.magWell.z, 0, -1, 0, 0.4);
          row.mag = (top0 * 1000).toFixed(0) + '->' + (top1 * 1000).toFixed(0) + ' well ' + (a.magWell.y * 1000).toFixed(0);
          if (top1 > a.magWell.y + 0.004) bad(id, 'magazine does not clear the well: ' + row.mag);
          void lower;
          M.movePart(m, 0);
          if (!!m.userData.rock !== !!def.reload.rock) bad(id, 'rock flag differs from defs');
          if (m.userData.rock) {                     // unhooking swings the bottom forward and drops the rear edge
            const g = m.geometry.boundingBox, low = new THREE.Vector3(0, g.min.y, 0), rear = new THREE.Vector3(0, 0, 0.05);
            M.movePart(m, 0, 1);
            if (low.applyQuaternion(m.quaternion).z > -0.02 || rear.applyQuaternion(m.quaternion).y > -0.01) bad(id, 'magazine rocks the wrong way');
            M.movePart(m, 0, 0);
          }
        }
      }
      if (s === 'iron') for (const k in rig.parts) {
        const u = rig.parts[k].userData;
        if (u.type === 'slide' || u.type === 'rotate') if (!(u.travel > 0) || !u.axis || Math.abs(u.axis.length() - 1) > 1e-6) bad(id, k + ' has no proper travel');
        if (!u.rest) bad(id, k + ' has no rest position');
      }
      if (rig.parts.belt) {
        const u = rig.parts.belt.userData;
        if (!Number.isInteger(u.indicesPerRound) || u.indicesPerRound % 3) bad(id, 'belt rounds differ in size');
        M.setBeltRounds(rig.parts.belt, 3);
        if (rig.parts.belt.geometry.drawRange.count !== 3 * u.indicesPerRound) bad(id, 'belt draw range');
        M.setBeltRounds(rig.parts.belt, 99);
      }
    }
    row.full = most; row.farMax = worst;
    row.parts = Object.keys(w.parts).join(' ');
    // Every possible set: triangles from afar, anchors in place, the parts that were asked for.
    if (def) {
      const c = modChoices(id), std = w.parts.mag, C0 = w.anchors;
      for (const muzzle of c.muzzle) for (const grip of c.grip) for (const mag of c.mag) {
        const q = { sight: c.sight[c.sight.length - 1], muzzle, grip, mag, laser: c.laser, light: true }, tag = muzzle + '/' + grip + '/' + mag;
        const n = M.thirdPersonGeometry(id, q).index.count / 3; if (n > worst) worst = n;
        const rig = M.buildWeapon(id, q, probeMat), a = rig.anchors, h = M.weaponHold(id, q);
        if (!!rig.parts.suppressor !== (muzzle === 'suppressor') || !!rig.parts.muzzle !== (muzzle === 'brake' || muzzle === 'comp') || !!rig.parts.grip !== (grip !== 'none')) bad(id, tag + ' parts');
        if (muzzle !== 'none' && (a.muzzle.z > C0.muzzle.z - 0.03 || rig.parts.device)) bad(id, tag + ' muzzle anchor or factory device');
        if (h.muzzle.distanceTo(a.muzzle) + h.gripL.distanceTo(a.gripL) + h.light.distanceTo(a.light) > 1e-6 || h.support !== rig.dims.support) bad(id, tag + ' weaponHold differs from the rig');
        if (cast(meshesOf(rig, ['lens']), a.muzzle.x, a.muzzle.y, a.muzzle.z - 0.001, 0, 0, -1, 1).length) bad(id, tag + ' something in front of the muzzle');
        if (c.laser && cast(meshesOf(rig, ['lens']), a.laser.x, a.laser.y, a.laser.z - 0.001, 0, 0, -1, 1).length) bad(id, tag + ' laser looks into the weapon');
        if (cast(meshesOf(rig, ['lens']), a.light.x, a.light.y, a.light.z - 0.001, 0, 0, -1, 1).length) bad(id, tag + ' torch looks into the weapon');
        if (std && mag !== 'std') {
          const k = -(rig.parts.mag.geometry.boundingBox.min.y - std.geometry.boundingBox.min.y) * 1000; (row.grow || (row.grow = {}))[mag] = +k.toFixed(0);
          if (mag === 'ext' && k < 5) bad(id, 'the bigger magazine is not longer'); if (!(rig.parts.mag.userData.base < 0)) bad(id, tag + ' no base');
          const top = rig.parts.mag.position.y + rig.parts.mag.geometry.boundingBox.max.y - rig.parts.mag.userData.travel * -rig.parts.mag.userData.axis.y;
          if (top > a.magWell.y + 0.004) bad(id, tag + ' does not clear the well');
        }
      }
      row.farMax = worst;
    }
    if (worst >= 900) bad(id, 'third person model has ' + worst + ' triangles');
    if (def && (bare < 1100 || bare > 4000 || most > 6000)) bad(id, 'triangles ' + bare + ' bare, ' + most + ' with everything on');
    rows.push(row);
  }
  return { ok: !errors.length, buildMs: +buildMs.toFixed(1), errors, rows };
};

for (const b of document.querySelectorAll('button')) {
  b.addEventListener('click', () => {
    if (b.dataset.k === 'check') { const r = window.check(); document.getElementById('log').textContent = JSON.stringify(r, null, 1); } else window.sheet(b.dataset.k);
  });
}
window.M = M; window.R = R; window.THREE = THREE;
window.ready = true;
window.sheet('side');
