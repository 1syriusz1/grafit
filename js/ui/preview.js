// Pencil drawing of a weapon, built from the very model used in the game: the slowly turning one in the
// armoury (it can be dragged round) and the small still ones on lists and cards.
import * as THREE from 'three';
import { buildWeapon } from '../weapons/models.js';

const PIXELS = { value: 1 };                          // device pixels per pencil unit

const COMMON = /* glsl */`
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }`;

/** Coloured pencil over paper; shade is hatched in, a second layer crosses the darkest parts. */
const pencil = new THREE.ShaderMaterial({
  uniforms: { uPx: PIXELS }, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 1.5,
  vertexShader: /* glsl */`
    attribute vec3 color; varying vec3 vC, vN;
    void main() { vC = color; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform float uPx; varying vec3 vC, vN;
    ${COMMON}
    float strokes(vec2 p, vec2 across, float gap, float ink) {
      float w = noise(p * 0.045) * 2.4 + noise(p * vec2(0.31, 0.27)) * 0.5;
      float d = abs(fract((dot(p, across) + w) / gap) - 0.5) * 2.0;
      return smoothstep(1.0 - ink, 1.12 - ink, 1.0 - d) * smoothstep(0.0, 0.05, ink);
    }
    void main() {
      vec2 p = gl_FragCoord.xy / uPx;
      vec3 n = normalize(gl_FrontFacing ? vN : -vN);
      float lit = dot(n, normalize(vec3(-0.35, 0.8, 0.48))) * 0.5 + 0.5;
      vec3 paper = vec3(0.945, 0.929, 0.89);
      float grain = noise(p * 1.9) * 0.55 + noise(p * 0.8 + 7.0) * 0.45;
      // Dark metal is lifted so that the shading still reads on top of it.
      vec3 body = mix(vC, vec3(dot(vC, vec3(0.33))), -0.12) * 0.86 + 0.13;
      vec3 c = mix(paper, body, 0.66 + 0.26 * smoothstep(0.22, 0.6, grain) + 0.1 * (1.0 - lit));
      c = mix(c, paper, smoothstep(0.84, 1.0, lit) * 0.34);
      float a = strokes(p, vec2(0.74, 0.67), 3.6, clamp((0.72 - lit) * 1.5, 0.0, 0.62));
      float b = strokes(p, vec2(-0.6, 0.8), 4.2, clamp((0.4 - lit) * 1.7, 0.0, 0.55));
      c = mix(c, vec3(0.13, 0.125, 0.13), max(a * 0.6, b * 0.6) * (0.7 + 0.3 * grain));
      gl_FragColor = vec4(c, 1.0);
    }`,
});
/** Back faces pushed outwards: the heavier contour round every part. */
const contour = new THREE.ShaderMaterial({
  uniforms: { uPx: PIXELS, uGrow: { value: 0.0016 } }, side: THREE.BackSide,
  vertexShader: /* glsl */`uniform float uGrow;
    void main() { vec4 v = modelViewMatrix * vec4(position, 1.0); v.xyz += normalize(normalMatrix * normal) * uGrow; gl_Position = projectionMatrix * v; }`,
  fragmentShader: 'void main() { gl_FragColor = vec4(0.155, 0.15, 0.155, 1.0); }',
});
/** Glass: a cool wash you can see through, with two slanted streaks of bare paper. */
const glass = new THREE.ShaderMaterial({
  uniforms: { uPx: PIXELS }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: 'varying vec3 vP; void main() { vec4 v = modelViewMatrix * vec4(position, 1.0); vP = v.xyz; gl_Position = projectionMatrix * v; }',
  fragmentShader: /* glsl */`
    uniform float uPx; varying vec3 vP;
    void main() {
      float s = fract((vP.x + vP.y * 0.8) * 34.0);
      float streak = smoothstep(0.1, 0.16, s) - smoothstep(0.34, 0.4, s) + smoothstep(0.5, 0.54, s) - smoothstep(0.6, 0.64, s);
      vec2 p = gl_FragCoord.xy / uPx;
      float hatch = smoothstep(0.55, 0.9, abs(fract((p.x * 0.7 + p.y * 0.7) / 3.4) - 0.5) * 2.0);
      gl_FragColor = vec4(mix(mix(vec3(0.6, 0.76, 0.86), vec3(0.4, 0.58, 0.72), hatch * 0.6), vec3(0.99), streak), mix(0.5, 0.92, streak));
    }`,
});
const ink = new THREE.LineBasicMaterial({ color: 0x262527 });

let gl = null, dead = false;
function context() {
  if (gl || dead) return gl;
  try { gl = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' }); } catch { dead = true; return null; }
  gl.outputColorSpace = THREE.LinearSRGBColorSpace;   // the shaders already work in display values
  gl.domElement.style.cssText = 'width:100%;height:100%;display:block;cursor:grab;touch-action:none';
  gl.domElement.setAttribute('aria-hidden', 'true');
  return gl;
}

const box = new THREE.Box3(), centre = new THREE.Vector3();

/** The whole weapon as one drawing, its middle at the origin. `size` receives its extent. */
function drawing(id, attach, size) {
  const rig = buildWeapon(id, attach, { main: pencil, lens: glass });
  const meshes = [];
  rig.root.traverse((o) => { if (o.isMesh && o.name !== 'lens') meshes.push(o); });
  for (const m of meshes) {
    const g = new THREE.EdgesGeometry(m.geometry, 32);
    m.add(new THREE.LineSegments(g, ink), new THREE.Mesh(m.geometry, contour));
  }
  box.setFromObject(rig.root); box.getCenter(centre); box.getSize(size);
  rig.root.position.sub(centre);
  const root = new THREE.Group();
  root.add(rig.root);
  return root;
}
function discard(root) { root.traverse((o) => { if (o.isLineSegments) o.geometry.dispose(); }); }

const SIDE = -Math.PI / 2;                            // muzzle to the right, ejection port towards us

export class WeaponPreview {
  constructor() {
    this.host = null; this.root = null; this.key = ''; this.t = 0; this.w = this.h = this.dpr = 0;
    this.turn = 0; this.tilt = 0.1; this.spin = 0; this.drag = false; this.idle = 9;
    this.pumping = false; this.self = false; this.seen = this.beat = 0;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(22, 2, 0.05, 20);
    this.size = new THREE.Vector3();
  }

  show(host, id, attach) {
    this.host = host;
    if (!host || !context()) return;
    if (gl.domElement.parentNode !== host) host.replaceChildren(gl.domElement);
    this._listen(gl.domElement);
    const key = [id, attach.sight, attach.muzzle, attach.grip, attach.mag, attach.suppressor, attach.laser, attach.light].join();
    if (key !== this.key) {
      if (id !== this.id) { this.id = id; this.t = 0; this.turn = 0; this.tilt = 0.1; this.spin = 0; this.idle = 9; }
      this.key = key;
      if (this.root) { this.scene.remove(this.root); discard(this.root); }
      this.root = drawing(id, attach, this.size);
      this.scene.add(this.root);
    }
    this.update(0);
    if (!this.pumping) { this.pumping = true; requestAnimationFrame(this.pump); }
  }

  /** The main loop turns the drawing only in the menu; during a match (armoury opened from the pause) it turns itself. */
  pump = (now) => {
    if (!this.host || !this.host.isConnected) { this.pumping = false; return; }
    requestAnimationFrame(this.pump);
    if (now - this.seen > 40) { this.self = true; this.update(Math.min(0.05, (now - this.beat) / 1000)); this.self = false; }
    this.beat = now;
  };
  hide() { this.host = null; this.drag = false; }

  _listen(el) {
    if (this.el === el) return;
    this.el = el;
    el.addEventListener('pointerdown', (e) => { this.drag = true; this.spin = 0; el.setPointerCapture(e.pointerId); el.style.cursor = 'grabbing'; });
    el.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const k = 7 / Math.max(200, el.clientWidth);
      this.turn += e.movementX * k; this.spin = e.movementX * k * 60;
      this.tilt = Math.max(-0.9, Math.min(1.1, this.tilt + e.movementY * k));
    });
    const up = () => { this.drag = false; this.idle = 0; el.style.cursor = 'grab'; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }

  update(dt) {
    if (dt > 0 && !this.self) this.seen = performance.now();
    if (!this.host || !gl || !this.root || !this.host.isConnected) return;
    const w = this.host.clientWidth, h = this.host.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (w < 10 || h < 10) return;
    if (w !== this.w || h !== this.h || dpr !== this.dpr || gl.userData !== this) {
      this.w = w; this.h = h; this.dpr = dpr; gl.userData = this;
      gl.setPixelRatio(dpr); gl.setSize(w, h, false);
      this.camera.aspect = w / h;
    }
    // Sways round the side view; after a drag it coasts, waits, then returns to swaying.
    if (this.drag) this.spin *= Math.exp(-10 * dt);
    else {
      this.idle += dt;
      this.turn += this.spin * dt; this.spin *= Math.exp(-3.2 * dt);
      if (this.idle > 4) {
        this.t += dt;
        const k = 1 - Math.exp(-1.6 * dt), full = Math.PI * 2;
        this.turn -= Math.round(this.turn / full) * full;
        this.turn += (Math.sin(this.t * 0.42) * 0.52 - this.turn) * k; this.tilt += (0.1 - this.tilt) * k;
      }
    }
    PIXELS.value = dpr * Math.max(1, h / 300);
    this.root.rotation.set(this.tilt, SIDE + this.turn, 0);
    // Close enough to fill the frame in the side view, far enough not to clip the muzzle when turned.
    const half = Math.tan(this.camera.fov * Math.PI / 360), s = this.size;
    const reach = s.z * 0.5 * Math.abs(Math.sin(this.turn));
    const need = Math.max(s.z * 0.5 / (half * this.camera.aspect), (s.y * 0.5 + s.x * 0.5) / half) * 1.1 + reach * 0.6;
    this.camera.position.set(0, 0, Math.max(need, 1.1 * s.y / half * 0.62));
    contour.uniforms.uGrow.value = this.camera.position.z * half * 2 / h * 0.9;
    this.camera.updateProjectionMatrix();
    gl.render(this.scene, this.camera);
  }
}

const shelf = new THREE.Scene(), flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 4), extent = new THREE.Vector3();
/**
 * Small side view as a PNG data URL, `w` x `h` pixels, muzzle to the right. All long guns share one scale and
 * all handguns another, so a carbine still looks shorter than a sniper rifle. Returns '' without WebGL.
 */
export function weaponThumb(def, w, h) {
  if (!context()) return '';
  const root = drawing(def.id, { sight: def.sights[0], suppressor: false, laser: false, light: false }, extent);
  shelf.add(root);
  root.rotation.set(0, SIDE, 0);
  const wide = Math.max(def.slot === 2 ? 0.27 : 0.84, extent.z * 1.03, extent.y * 1.06 * w / h), tall = wide * h / w;
  flat.left = -wide / 2; flat.right = wide / 2; flat.top = tall / 2; flat.bottom = -tall / 2; flat.position.z = 2;
  flat.updateProjectionMatrix();
  gl.userData = null;                                 // the big preview takes its size back on its next frame
  gl.setPixelRatio(1); gl.setSize(w, h, false);
  PIXELS.value = w / 190; contour.uniforms.uGrow.value = wide / w * 1.5;
  gl.render(shelf, flat);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(gl.domElement, 0, 0);
  shelf.remove(root); discard(root);
  return cv.toDataURL();
}
