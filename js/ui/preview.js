// Slowly turning pencil drawing of the selected weapon, shown in the armoury.
import * as THREE from 'three';
import { buildWeapon } from '../weapons/models.js';

export class WeaponPreview {
  constructor() {
    this.host = null; this.gl = null; this.root = null; this.key = ''; this.t = 0;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(24, 2, 0.05, 20);
    this.fill = new THREE.MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    this.line = new THREE.LineBasicMaterial({ color: 0x2b2a2c });
    this.box = new THREE.Box3(); this.c = new THREE.Vector3(); this.s = new THREE.Vector3();
  }

  show(host, id, attach) {
    this.host = host;
    if (!host) return;
    if (!this.gl) {
      try { this.gl = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' }); } catch { return; }
      this.gl.outputColorSpace = THREE.LinearSRGBColorSpace;   // vertex colours are already display values
      this.gl.domElement.style.cssText = 'width:100%;height:100%;display:block';
      this.gl.domElement.setAttribute('aria-hidden', 'true');
    }
    if (this.gl.domElement.parentNode !== host) host.replaceChildren(this.gl.domElement);
    const key = [id, attach.sight, attach.suppressor, attach.laser, attach.light].join();
    if (key === this.key) return;
    this.key = key;
    this._drop();
    const rig = buildWeapon(id, attach, this.fill);
    this.root = new THREE.Group();
    this.root.add(rig.root);
    const meshes = [];
    rig.root.traverse((o) => { if (o.isMesh) meshes.push(o); });
    for (const m of meshes) {
      if (m.name === 'lens') { m.visible = false; continue; }   // open glass
      m.material = this.fill;
      m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 28), this.line));
    }
    this.box.setFromObject(rig.root); this.box.getCenter(this.c); this.box.getSize(this.s);
    rig.root.position.sub(this.c);
    this.scene.add(this.root);
  }
  _drop() {
    if (!this.root) return;
    this.root.traverse((o) => { if (o.isLineSegments) o.geometry.dispose(); });
    this.scene.remove(this.root); this.root = null;
  }
  hide() { this.host = null; }

  update(dt) {
    if (!this.host || !this.gl || !this.root || !this.host.isConnected) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w < 10 || h < 10) return;
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h;
      this.gl.setPixelRatio(Math.min(2, devicePixelRatio || 1)); this.gl.setSize(w, h, false);
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    }
    this.t += dt;
    this.root.rotation.set(0.12, Math.PI / 2 + Math.sin(this.t * 0.45) * 0.6, 0);
    const half = Math.tan(this.camera.fov * Math.PI / 360);
    const need = Math.max(this.s.z / 2 / (half * this.camera.aspect), this.s.y / 2 / half) * 1.18 + 0.2;
    this.camera.position.set(0, 0, need); this.camera.lookAt(0, 0, 0);
    this.gl.render(this.scene, this.camera);
  }
}
