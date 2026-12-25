// Local player: turns input into commands and drives the chest-mounted camera.
// The mouse moves the GUN with zero lag; the camera is a body part that catches up.
import { clamp, clamp01, damp, lerp, smoothstep, smooth01, wrapAngle, Spring, DEG, PI, fbm1, rng } from '../core/math.js';
import { LEAN_OFFSET } from './actor.js';

const HIP_ZONE_X = 7.5 * DEG, HIP_ZONE_Y = 4.6 * DEG;
const ADS_ZONE = 0.8 * DEG;
const BASE_SENS = 0.0021;

export function sightZoom(def, sight) {
  if (sight === 'scope') return Math.max(2.4, def.zoom);
  return sight === 'iron' ? 1.14 : 1.2;
}
export const verticalFov = (hDeg) => 2 * Math.atan(Math.tan(hDeg * DEG / 2) * 9 / 16) / DEG;

const probe = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
const v = { x: 0, y: 0, z: 0 };

export class Player {
  constructor({ settings, input, renderer, viewmodel, world, audio }) {
    this.settings = settings; this.input = input; this.renderer = renderer;
    this.vm = viewmodel; this.world = world; this.audio = audio;
    this.actor = null;
    this.landY = new Spring(3.2, 0.55); this.jolt = new Spring(9, 0.45); this.side = new Spring(5, 0.6);
    this.hurtP = new Spring(5, 0.5); this.hurtR = new Spring(4.5, 0.5);
    this.out = { yaw: 0, pitch: 0, roll: 0, x: 0, y: 1.5, z: 0 };
    this.p = {
      vx: 0, vz: 0, speed: 0, grounded: true, crouch: 0, lean: 0, ads: 0, sprint: 0, airborne: 0, yawRate: 0, pitchRate: 0,
      aimX: 0, aimY: 0, wall: 0, breath: 1, stamina: 1, dead: false, ammo: 0, reloading: false,
    };
    this.reset();
  }

  reset() {
    this.aimYaw = 0; this.aimPitch = 0; this.offX = 0; this.offY = 0;
    this.climbP = 0; this.climbY = 0; this.stepOff = 0; this.trauma = 0; this.t = 0;
    this.camYawVel = 0; this.camPitchVel = 0; this.wall = 0; this.zoom = 1; this.scope = 0; this.bobAmp = 0;
    this.crouchOn = false; this.adsOn = false; this.leanOn = 0; this.holdBreath = 3; this.steady = 0;
    this.pendingSlot = 0; this.dead = 0; this.fall = null; this.exertion = 0;
    this.landY.set(0); this.jolt.set(0); this.side.set(0); this.hurtP.set(0); this.hurtR.set(0);
  }

  attach(actor) { this.actor = actor; }

  /** Call after the actor was (re)spawned. */
  onSpawn() {
    const a = this.actor;
    this.reset();
    this.aimYaw = a.yaw; this.aimPitch = 0;
  }

  camYaw() { return this.aimYaw + this.offX; }
  camPitch() { return this.aimPitch - this.offY; }

  // ------------------------------------------------------------------ input -> cmd
  readInput(dt, allow) {
    const a = this.actor, i = this.input, s = this.settings, c = a.cmd, w = a.weapon;
    const live = allow && i.locked;
    // Mouse: weapon first.
    const zoom = lerp(1, this.zoom, a.ads);
    const k = BASE_SENS * s.sens * lerp(1, s.adsSens, a.ads) / Math.max(1, zoom);
    const mx = live ? i.dx * k : 0, my = live ? i.dy * k * (s.invertY ? -1 : 1) : 0;
    this.aimYaw = wrapAngle(this.aimYaw - mx);
    this.aimPitch = clamp(this.aimPitch - my, -1.42, 1.42);
    this.offX += mx; this.offY -= my;
    this.mouseX = mx; this.mouseY = my;

    c.mx = live ? (i.down('right') ? 1 : 0) - (i.down('left') ? 1 : 0) : 0;
    c.mz = live ? (i.down('forward') ? 1 : 0) - (i.down('back') ? 1 : 0) : 0;
    c.jump = live && i.down('jump');
    c.walk = live && i.down('walk');
    c.sprint = live && i.down('sprint');
    if (s.toggleCrouch) {
      if (live && i.pressed('crouch')) this.crouchOn = !this.crouchOn;
      if (this.crouchOn && live && c.sprint && c.mz > 0) this.crouchOn = false;
      if (this.crouchOn && live && i.pressed('jump')) { this.crouchOn = false; c.jump = false; }
      c.crouch = this.crouchOn;
    } else c.crouch = live && i.down('crouch');

    const l = live && i.down('leanL'), r = live && i.down('leanR');
    if (s.toggleLean) {
      if (live && i.pressed('leanL')) this.leanOn = this.leanOn === -1 ? 0 : -1;
      if (live && i.pressed('leanR')) this.leanOn = this.leanOn === 1 ? 0 : 1;
      if (c.sprint && c.mz > 0) this.leanOn = 0;
      c.lean = this.leanOn;
    } else c.lean = (r ? 1 : 0) - (l ? 1 : 0);

    if (s.toggleAds) {
      if (live && i.codePressed('Mouse2')) this.adsOn = !this.adsOn;
      if (a.sprint > 0.4 || w.state === 'reload') this.adsOn = false;
      c.ads = this.adsOn;
    } else c.ads = live && i.code('Mouse2');

    const blocked = this.wall > 0.82;
    c.fire = live && i.code('Mouse0') && !blocked;
    c.reload = live && i.pressed('reload');
    c.melee = live && i.pressed('melee');
    c.throwing = live && i.pressed('grenade');
    c.mode = live && i.pressed('mode');
    c.slot = 0;
    if (live) {
      if (i.pressed('slot1')) c.slot = 1;
      if (i.pressed('slot2')) c.slot = 2;
      if (i.wheel !== 0) c.slot = a.slot === 1 ? 2 : 1;
    }
    c.yaw = this.aimYaw; c.pitch = this.aimPitch;
    // Holding breath: steadier sights for a moment while standing still.
    const hold = live && a.ads > 0.8 && c.sprint && this.holdBreath > 0 && a.speed2d() < 0.6;
    this.steady = damp(this.steady, hold ? 1 : 0, 6, dt);
    this.holdBreath = clamp(this.holdBreath + (hold ? -dt : dt * 0.5), 0, 3);
    return live;
  }

  // ------------------------------------------------------------------ events
  onShot(def) {
    const a = this.actor;
    const k = DEG * def.recoil.climb * (1 - 0.18 * a.crouch) * (1 + 0.2 * (1 - a.ads));
    this.climbP += def.recoil.pitch * k * rng.range(0.85, 1.15);
    this.climbY += def.recoil.yaw * k * rng.range(-1, 1) * 1.3;
    this.trauma = Math.min(1, this.trauma + def.recoil.back * 1.4);
  }
  onLand(speed) { this.landY.kick(-(0.35 + speed * 0.16)); this.jolt.kick(-0.25 - speed * 0.07); }
  onStep(strength) { this.jolt.kick(-0.12 - 0.42 * strength); }
  onMantle() { this.jolt.kick(-0.5); this.side.kick(rng.range(-0.3, 0.3)); }
  addTrauma(x) { this.trauma = Math.min(1, this.trauma + x); }
  /** Direction the hit came from, in world space. */
  onHurt(dx, dz, dmg) {
    const y = this.camYaw();
    const right = Math.cos(y) * dx - Math.sin(y) * dz, back = Math.sin(y) * dx + Math.cos(y) * dz;
    const f = clamp(dmg / 40, 0.25, 1.4);
    this.hurtP.kick(-back * 2.2 * f + rng.range(-0.4, 0.4)); this.hurtR.kick(right * 2.6 * f);
    this.climbP += rng.range(0.2, 0.9) * DEG * f; this.climbY += rng.range(-0.9, 0.9) * DEG * f;
  }
  onDeath(dx, dz) {
    const a = this.actor, y = this.camYaw();
    const right = Math.cos(y) * dx - Math.sin(y) * dz;
    const b = a.body;
    this.fall = {
      x: this.out.x, y: this.out.y, z: this.out.z, vx: b.vx * 0.6 + dx * 1.3, vy: 0.4, vz: b.vz * 0.6 + dz * 1.3,
      roll: this.out.roll, rollV: 0, rollTo: (right >= 0 ? -1 : 1) * rng.range(62, 84) * DEG, yaw: this.out.yaw,
      pitch: this.out.pitch, pitchTo: rng.range(-4, 16) * DEG, t: 0, rest: false,
    };
  }

  // ------------------------------------------------------------------ per frame, after the actor stepped
  update(dt) {
    const a = this.actor, b = a.body, s = this.settings, o = this.out;
    this.t += dt;
    if (!a.alive) { this._fallen(dt); return; }
    const w = a.weapon, def = w.def;
    const prevYaw = o.yaw, prevPitch = o.pitch;

    // Persistent part of the recoil flows into the aim over a few frames.
    const e = 1 - Math.exp(-26 * dt);
    const cp = this.climbP * e, cy = this.climbY * e;
    this.climbP -= cp; this.climbY -= cy;
    this.aimPitch = clamp(this.aimPitch + cp, -1.42, 1.42); this.aimYaw = wrapAngle(this.aimYaw + cy);
    this.offY += cp; this.offX -= cy;

    // Free aim: the camera drifts after the gun, faster the further apart they are.
    const scoped = w.sight === 'scope';
    const free = s.freeAim * (1 - 0.92 * a.sprint);
    const zx = Math.max(1e-4, lerp(HIP_ZONE_X * free, scoped ? 1e-4 : ADS_ZONE * Math.min(1, s.freeAim), smooth01(a.ads)));
    const zy = Math.max(1e-4, lerp(HIP_ZONE_Y * free, scoped ? 1e-4 : ADS_ZONE * 0.8 * Math.min(1, s.freeAim), smooth01(a.ads)));
    let r = Math.hypot(this.offX / zx, this.offY / zy);
    const follow = lerp(1.1 + 8 * smoothstep(0.35, 1, r), 13, a.ads);
    const f = Math.exp(-follow * dt);
    this.offX *= f; this.offY *= f; r *= f;
    if (r > 1) { this.offX /= r; this.offY /= r; }

    // Gait, landing, steps.
    const sp = a.speed2d();
    const amp = b.grounded ? clamp01(sp / 5.7) : 0;
    this.bobAmp = damp(this.bobAmp, amp * (1 - 0.55 * a.ads), 7, dt);
    const stride = Math.max(0.3, sp / (1.35 + 0.28 * sp));
    const ph = clamp01(a.stepDist / stride);
    const A = this.bobAmp * s.shake;
    const bobY = -Math.cos(ph * 2 * PI) * 0.034 * A;
    const swing = Math.sin(ph * PI) * a.stepSide;
    this.stepOff = damp(this.stepOff - b.stepDelta, 0, 13, dt);
    this.landY.step(dt); this.jolt.step(dt); this.side.step(dt); this.hurtP.step(dt); this.hurtR.step(dt);
    this.exertion = damp(this.exertion, 1 - a.stamina, a.stamina < 0.6 ? 2 : 0.25, dt);

    // Decaying shake from shots and blasts.
    this.trauma = Math.max(0, this.trauma - dt * 1.5);
    const tr = this.trauma * this.trauma * s.shake;
    const n = this.t * 21;

    const kick = this.vm.camKick;
    const side = a.lean * LEAN_OFFSET + swing * 0.014 * A + (this.side.x * 0.02 + kick.x) * s.shake;
    const yaw = this.camYaw(), cs = Math.cos(yaw), sn = Math.sin(yaw);
    // The camera sits on the chest: a little ahead of the spine, swinging with the torso.
    const fwd = 0.05 + a.crouch * 0.05 + kick.z * s.shake;
    o.x = b.x + cs * side - sn * fwd;
    o.z = b.z - sn * side - cs * fwd;
    o.y = b.y + a.eyeHeight() - Math.abs(a.lean) * 0.05 + this.stepOff + bobY
      + (clamp(this.landY.x * 0.06, -0.14, 0.05) + kick.y) * (0.35 + 0.65 * s.shake);
    // Never let the lens poke through a wall or a low ceiling.
    this._keepOut(b, a);

    const sway = (scoped ? a.ads : 0) * (1 - 0.75 * this.steady) * (1 + 1.6 * this.exertion) * (1 - 0.4 * a.crouch);
    const swayP = fbm1(this.t * 0.55, 2) * 0.34 * DEG * sway, swayY = fbm1(this.t * 0.47, 6) * 0.4 * DEG * sway;
    let rotP = (this.jolt.x * 0.45 * DEG * 3 + this.hurtP.x * 2.4 * DEG) * s.shake + kick.pitch
      + fbm1(n, 1) * 2.2 * DEG * tr;
    let rotR = (swing * 1.05 * DEG * A + this.hurtR.x * 3 * DEG) * s.shake + kick.roll + fbm1(n, 4) * 3 * DEG * tr;
    const rotY = kick.yaw + fbm1(n, 7) * 2 * DEG * tr;
    rotP = clamp(rotP, -6 * DEG, 8 * DEG); rotR = clamp(rotR, -7 * DEG, 7 * DEG);
    o.yaw = yaw + rotY + swayY;
    o.pitch = clamp(this.camPitch() + rotP + swayP, -1.5, 1.5);
    o.roll = rotR - a.lean * 9.5 * DEG;

    // Zoom and scope.
    this.zoom = sightZoom(def, w.sight);
    this.scope = scoped ? smoothstep(0.72, 1, a.ads) : 0;
    this.vm.visible = this.scope < 0.6;

    if (dt > 0) {
      this.camYawVel = damp(this.camYawVel, wrapAngle(o.yaw - prevYaw) / dt, 25, dt);
      this.camPitchVel = damp(this.camPitchVel, (o.pitch - prevPitch) / dt, 25, dt);
    }
    this._wall(dt, a, def);
    this._viewmodel(dt, a);
  }

  _keepOut(b, a) {
    const o = this.out, wld = this.world;
    const dx = o.x - b.x, dz = o.z - b.z, d = Math.hypot(dx, dz);
    if (d > 1e-3 && wld.raycast(b.x, o.y, b.z, dx / d, 0, dz / d, d + 0.14, probe, 'walk')) {
      const k = Math.max(0, probe.t - 0.14) / d;
      o.x = b.x + dx * k; o.z = b.z + dz * k;
    }
    const base = b.y + 0.5;
    if (wld.raycast(o.x, base, o.z, 0, 1, 0, o.y - base + 0.1, probe, 'walk')) o.y = Math.min(o.y, base + probe.t - 0.1);
  }

  _wall(dt, a, def) {
    // How far the muzzle would be inside an obstacle.
    const reach = def.length * 0.72 + 0.16;
    const y = this.aimYaw, p = this.aimPitch, c = Math.cos(p);
    const o = this.out;
    let k = 0;
    if (this.world.raycast(o.x, o.y - 0.06, o.z, -Math.sin(y) * c, Math.sin(p), -Math.cos(y) * c, reach, probe, 'bullets')) {
      k = clamp01((reach - probe.t) / (reach * 0.62));
    }
    this.wall = damp(this.wall, k, k > this.wall ? 16 : 10, dt);
  }

  _viewmodel(dt, a) {
    const p = this.p, b = a.body, y = this.camYaw();
    const sn = Math.sin(y), cs = Math.cos(y);
    p.vx = cs * b.vx - sn * b.vz; p.vz = -sn * b.vx - cs * b.vz;
    p.speed = a.speed2d(); p.grounded = b.grounded; p.airborne = b.grounded ? 0 : 1;
    p.crouch = a.crouch; p.lean = a.lean; p.ads = a.ads; p.sprint = a.sprint;
    p.yawRate = dt > 0 ? -this.mouseX / dt : 0; p.pitchRate = dt > 0 ? -this.mouseY / dt : 0;
    p.aimX = this.offX; p.aimY = this.offY; p.wall = this.wall;
    p.breath = (1 - 0.8 * this.steady) * (1 + 1.5 * this.exertion); p.stamina = a.stamina;
    p.dead = false; p.ammo = a.weapon.ammo; p.reloading = a.weapon.state === 'reload';
    this.vm.update(dt, p);
  }

  /** The camera keeps recording after the wearer goes down. */
  _fallen(dt) {
    const f = this.fall, o = this.out;
    this.vm.visible = false; this.scope = 0;
    this.camYawVel = damp(this.camYawVel, 0, 6, dt); this.camPitchVel = damp(this.camPitchVel, 0, 6, dt);
    if (!f || f.rest) return;
    f.t += dt;
    f.vy -= 11 * dt;
    const d = Math.hypot(f.vx, f.vz);
    if (d > 0.02 && this.world.raycast(f.x, f.y, f.z, f.vx / d, 0, f.vz / d, d * dt + 0.16, probe, 'walk')) { f.vx *= -0.2; f.vz *= -0.2; }
    f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
    const floor = this.world.floorBelow(f.x, f.y + 0.3, f.z, 4) + 0.13;
    if (f.y < floor) {
      if (f.vy < -1.2) { this.trauma = Math.min(1, this.trauma + 0.5); f.vy *= -0.24; } else f.vy = 0;
      f.y = floor; f.vx = damp(f.vx, 0, 9, dt); f.vz = damp(f.vz, 0, 9, dt);
    }
    const acc = (f.rollTo - f.roll) * 34 - f.rollV * 6.5;
    f.rollV += acc * dt; f.roll += f.rollV * dt;
    f.pitch = damp(f.pitch, f.pitchTo, 3.2, dt);
    this.trauma = Math.max(0, this.trauma - dt * 1.6);
    const tr = this.trauma * this.trauma * this.settings.shake;
    o.x = f.x; o.y = f.y; o.z = f.z; o.yaw = f.yaw + fbm1(f.t * 20, 3) * 0.05 * tr;
    o.pitch = f.pitch + fbm1(f.t * 20, 8) * 0.06 * tr; o.roll = f.roll;
    if (f.t > 4) f.rest = true;
  }

  applyCamera(camera) {
    const o = this.out;
    camera.position.set(o.x, o.y, o.z);
    camera.rotation.set(o.pitch, o.yaw, o.roll, 'YXZ');
    const base = verticalFov(this.settings.fov);
    const a = this.actor;
    const z = a.alive ? lerp(1, this.zoom, smooth01(a.ads)) : 1;
    const fov = 2 * Math.atan(Math.tan(base * DEG / 2) / z) / DEG + (a.alive ? a.sprint * 2.5 : 0);
    if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
  }

  /** World-space muzzle and bore, exactly as rendered. */
  getShot(camera, outPos, outDir) {
    if (this.scope > 0.5) {
      outDir.set(0, 0, -1).transformDirection(camera.matrixWorld);
      outPos.copy(camera.position).addScaledVector(outDir, 0.3);
      return;
    }
    this.vm.getShot(outPos, outDir);
    outPos.applyMatrix4(camera.matrixWorld);
    outDir.transformDirection(camera.matrixWorld);
    // Muzzle poking through a wall: the round starts at the chest instead.
    const o = this.out;
    v.x = outPos.x - o.x; v.y = outPos.y - o.y; v.z = outPos.z - o.z;
    const d = Math.hypot(v.x, v.y, v.z);
    if (d > 1e-3 && this.world.raycast(o.x, o.y, o.z, v.x / d, v.y / d, v.z / d, d, probe, 'bullets')) outPos.set(o.x, o.y, o.z);
  }
}
