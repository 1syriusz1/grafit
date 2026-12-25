// Local player: turns input into commands and drives the chest-mounted camera.
// The mouse moves the GUN with zero lag; the camera is a body part that catches up.
//
// Everything the body does to the camera is a spring in real units (metres, radians) that is pushed by an event:
// a foot that lands, a bullet, a ledge. `punch(spring, peak)` gives the push that reaches `peak` at any frame rate.
// The arms hold the gun steadier than the chest carries the camera: ARMS is the share of that wobble they take out.
//
// Recoil has three parts. The weapon itself jumps in the hands (viewmodel). The aim climbs with every round and wanders the
// way this weapon always wanders (drift() in defs.js): that part stays until the mouse pulls it down, and how big it is
// depends on actor.brace(). When the trigger is let go, a share of what was not pulled down sinks back by itself.
// The chest takes one dull shove per round, a slow push of a body and never a rattle.
import { approach, clamp, clamp01, damp, lerp, smoothstep, smooth01, wrapAngle, Spring, DEG, PI, TAU, fbm1, rng } from '../core/math.js';
import { LEAN_OFFSET } from './actor.js';
import { drift } from '../weapons/defs.js';

const HIP_ZONE_X = 7.5 * DEG, HIP_ZONE_Y = 4.6 * DEG;
const ADS_ZONE = 0.8 * DEG;
const BASE_SENS = 0.0021;
const ARMS = 0.62;
const PEEK = 0.07;                 // the camera hangs on the outer shoulder: it looks round a corner before the head does
const TOP_SPEED = 5.7;
const LENS = 0.105;                // metres the eye keeps from every surface

export function sightZoom(def, sight) {
  if (sight === 'scope') return Math.max(2.4, def.zoom);
  return sight === 'iron' ? 1.14 : 1.2;
}
export const verticalFov = (hDeg) => 2 * Math.atan(Math.tan(hDeg * DEG / 2) * 9 / 16) / DEG;

/** Velocity that makes a resting spring swing out to exactly `peak`. */
function punch(spring, peak) {
  const z = spring.zeta, q = Math.sqrt(1 - z * z);
  spring.v += peak * TAU * spring.freq * Math.exp((z / q) * Math.acos(z));
}
/** Linear for small values, never beyond `max`. */
const soft = (x, max) => max * Math.tanh(x / max);
/** Smooth hill over a..b with its top in the middle. */
const hill = (x, a, b) => (x <= a || x >= b ? 0 : 0.5 - 0.5 * Math.cos(((x - a) / (b - a)) * TAU));

const probe = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
const v = { x: 0, y: 0, z: 0 };

export class Player {
  constructor({ settings, input, renderer, viewmodel, world, audio }) {
    this.settings = settings; this.input = input; this.renderer = renderer;
    this.vm = viewmodel; this.world = world; this.audio = audio;
    this.actor = null;
    // Heights in metres, angles in radians.
    this.landY = new Spring(3.2, 0.55); this.landP = new Spring(3.6, 0.6); this.landR = new Spring(3, 0.5);
    this.stairs = new Spring(3.8, 0.9999);                       // feet jump from tread to tread, the chest glides
    this.heelP = new Spring(8.5, 0.42); this.heelY = new Spring(8, 0.5); this.heelR = new Spring(6.5, 0.45);
    this.hurtP = new Spring(4.6, 0.5); this.hurtR = new Spring(4.2, 0.48); this.hurtX = new Spring(3.6, 0.6); this.hurtZ = new Spring(3.6, 0.6);
    this.duckP = new Spring(3.4, 0.62); this.duckY = new Spring(3.0, 0.7);
    this.tiltR = new Spring(2.4, 0.72); this.tiltP = new Spring(2.4, 0.72);
    this.buttZ = new Spring(3.4, 0.82); this.buttP = new Spring(3.0, 0.85); this.buttY = new Spring(2.8, 0.85); this.buttR = new Spring(2.6, 0.8);
    this.springs = [this.landY, this.landP, this.landR, this.stairs, this.heelP, this.heelY, this.heelR, this.hurtP, this.hurtR, this.hurtX, this.hurtZ,
      this.duckP, this.duckY, this.tiltR, this.tiltP, this.buttZ, this.buttP, this.buttY, this.buttR];
    this.out = { yaw: 0, pitch: 0, roll: 0, x: 0, y: 1.5, z: 0 };
    this.p = {
      vx: 0, vz: 0, speed: 0, grounded: true, crouch: 0, lean: 0, ads: 0, sprint: 0, airborne: 0, yawRate: 0, pitchRate: 0,
      aimX: 0, aimY: 0, wall: 0, breath: 1, stamina: 1, dead: false, ammo: 0, reloading: false, mantle: 0,
    };
    this.reset();
  }

  reset() {
    this.aimYaw = 0; this.aimPitch = 0; this.offX = 0; this.offY = 0;
    this.climbP = 0; this.climbY = 0; this.owedP = 0; this.owedY = 0; this.quiet = 9; this.trauma = 0; this.quake = 0; this.t = 0;
    this.camYawVel = 0; this.camPitchVel = 0; this.wall = 0; this.zoom = 1; this.scope = 0; this.bobAmp = 0;
    this.crouchOn = false; this.adsOn = false; this.leanOn = 0; this.leanCmd = 0; this.holdBreath = 3; this.steady = 0;
    this.careful = 0; this.pickUp = 1; this.stillness = 0;
    this.fireBuf = 0; this.reloadBuf = 0; this.wheelT = 0; this.dead = 0; this.fall = null; this.exertion = 0;
    this.zx = HIP_ZONE_X; this.zy = HIP_ZONE_Y;
    this.gait = 0; this.gaitErr = 0; this.pace = 0; this.stride = 1; this.strideTo = 1; this.breathPh = 0; this.climbSide = 1; this.climbK = 0; this.ladderK = 0; this.useHeld = false;
    this.shakeP = 0; this.shakeY = 0; this.wasAir = false; this.reach = this.held = 1; this.lid = 0; this.cushX = this.cushZ = 0; this.lastVx = 0; this.lastVz = 0;
    for (let i = 0; i < this.springs.length; i++) this.springs[i].set(0);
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
    const pitch = this.aimPitch;
    this.aimPitch = clamp(pitch - my, -1.42, 1.42);
    this._lead(mx, this.aimPitch - pitch);
    this.mouseX = mx; this.mouseY = my;
    // Whatever the hand takes back of the climb need not sink back by itself later.
    if (my > 0) this.owedP = Math.max(0, this.owedP - my);
    if (mx * this.owedY > 0) this.owedY = Math.abs(mx) >= Math.abs(this.owedY) ? 0 : this.owedY - mx;

    c.mx = live ? (i.down('right') ? 1 : 0) - (i.down('left') ? 1 : 0) : 0;
    c.mz = live ? (i.down('forward') ? 1 : 0) - (i.down('back') ? 1 : 0) : 0;
    c.jump = live && (i.down('jump') || i.pressed('jump'));
    c.walk = live && i.down('walk');
    this._tread(dt, a, c);
    if (s.toggleCrouch) {
      if (live && i.pressed('crouch')) this.crouchOn = !this.crouchOn;
      if (this.crouchOn && live && i.pressed('jump')) { this.crouchOn = false; c.jump = false; }
      c.crouch = this.crouchOn;
    } else c.crouch = live && i.down('crouch');

    // One key may be both: a door in reach and in view takes the press, and until the key comes up it does not lean as well.
    const B = s.binds, shared = B.use === B.leanR || B.use === B.leanL;
    if (live && i.pressed('use') && a.hooks.useDoor && a.hooks.useDoor(a) === true) this.useHeld = true;
    else if (!i.down('use')) this.useHeld = false;
    const mine = this.useHeld && shared, l = live && i.down('leanL') && !(mine && B.use === B.leanL), r = live && i.down('leanR') && !(mine && B.use === B.leanR);
    if (s.toggleLean) {
      if (live && i.pressed('leanL') && !(mine && B.use === B.leanL)) this.leanOn = this.leanOn === -1 ? 0 : -1;
      if (live && i.pressed('leanR') && !(mine && B.use === B.leanR)) this.leanOn = this.leanOn === 1 ? 0 : 1;
    } else this.leanOn = (r ? 1 : 0) - (l ? 1 : 0);
    // Weight has to shift before the torso can follow: a short ramp takes the jerk out of both ends of a lean.
    // Holding the walk key, the body goes round the corner a hand's breadth at a time.
    c.lean = this.leanCmd = approach(this.leanCmd, this.leanOn, dt * (c.walk && !c.sprint ? 1.5 : 9));

    if (s.toggleAds) {
      if (live && i.codePressed('Mouse2')) this.adsOn = !this.adsOn;
      if (a.sprint > 0.4 || w.state === 'reload') this.adsOn = false;
      c.ads = this.adsOn;
    } else c.ads = live && i.code('Mouse2');

    const blocked = this.wall > 0.82;
    c.fire = live && this._trigger(dt, a, w, c) && !blocked;
    // A reload asked for while the hands are busy starts as soon as they are free.
    if (live && i.pressed('reload')) this.reloadBuf = 0.35;
    c.reload = live && this.reloadBuf > 0;
    this.reloadBuf = w.state === 'idle' || w.state === 'reload' ? 0 : Math.max(0, this.reloadBuf - dt);
    c.melee = live && i.pressed('melee');
    c.throwing = live && i.pressed('grenade');
    c.mode = live && i.pressed('mode');
    c.slot = 0;
    if (live) {
      if (i.pressed('slot1')) c.slot = 1;
      if (i.pressed('slot2')) c.slot = 2;
      // One turn of the wheel is one change, also on a touchpad that sends a storm of events.
      this.wheelT -= dt;
      if (i.wheel !== 0) { if (this.wheelT <= 0) c.slot = a.slot === 1 ? 2 : 1; this.wheelT = 0.18; }
    }
    c.yaw = this.aimYaw; c.pitch = this.aimPitch;
    // Holding breath: steadier sights for a moment while standing still.
    const hold = live && a.ads > 0.8 && c.walk && this.holdBreath > 0 && a.speed2d() < 0.6;
    this.steady = damp(this.steady, hold ? 1 : 0, 6, dt);
    this.holdBreath = clamp(this.holdBreath + (hold ? -dt : dt * 0.5), 0, 3);
    return live;
  }

  /** Sneaking and crouch-walking: shorter steps, taken up slowly and set down again without a lurch. */
  _tread(dt, a, c) {
    const slow = (c.walk || a.crouch > 0.5) && !c.sprint && a.sprint < 0.1, go = c.mx !== 0 || c.mz !== 0;
    this.careful = damp(this.careful, slow ? 1 : 0, 6, dt);
    this.pickUp = go ? approach(this.pickUp, 1, dt * (slow ? 2.6 : 9)) : slow ? 0.35 : 1;
    if (!slow || !go) return;
    const pace = (c.walk ? (a.crouch > 0.5 ? 0.62 : 0.74) : 0.86) * (1 - 0.22 * Math.abs(a.lean)) * this.pickUp;
    c.mx *= pace; c.mz *= pace;
  }

  /**
   * Trigger finger. A click is never lost: not when it is shorter than a frame, and not when it comes a moment before
   * the weapon is ready (coming out of a sprint, drawing, working the bolt, the last instant of a semi-automatic cycle).
   */
  _trigger(dt, a, w, c) {
    const down = this.input.code('Mouse0');
    if (this.input.codePressed('Mouse0')) this.fireBuf = a.sprint > 0.35 ? 0.45 : 0.18;
    if (this.fireBuf <= 0) return down;
    const sprinting = a.sprint > 0.35;
    if (sprinting || a.trigger || w.state === 'draw' || w.state === 'cycle' || (w.needCycle && w.ammo > 0) || a.fireTimer > dt) {
      this.fireBuf -= dt;
      if (sprinting) c.sprint = false;
      return false;
    }
    this.fireBuf = 0;
    return true;
  }

  /**
   * The gun runs ahead of the camera by (x, y). The closer it gets to the edge of its zone, the more of the movement
   * the chest takes over, so the picture starts to turn softly instead of when the gun hits a wall. Coming back is free.
   */
  _lead(x, y) {
    const zx = this.zx, zy = this.zy;
    if (zx < 1e-3) { this.offX = this.offY = 0; return; }
    x /= zx; y /= zy;
    const m = Math.hypot(x, y);
    if (!(m > 0)) return;
    let qx = this.offX / zx, qy = this.offY / zy;
    const n = Math.min(24, Math.ceil(m * 6));
    x /= n; y /= n;
    for (let i = 0; i < n; i++) {
      const r = Math.hypot(qx, qy);
      if (r > 1e-4) {
        const out = (qx * x + qy * y) / r, k = out > 0 ? (out * Math.min(1, r * r)) / r : 0;
        qx += x - qx * k; qy += y - qy * k;
      } else { qx += x; qy += y; }
      const e = Math.hypot(qx, qy);
      if (e > 1) { qx /= e; qy /= e; }
    }
    this.offX = qx * zx; this.offY = qy * zy;
  }

  // ------------------------------------------------------------------ events
  onShot(def) {
    const a = this.actor, r = def.recoil, loose = 1 - clamp01(a.brace() + 0.14 * this.steady), n = a.spray || 0;
    // The first rounds of a burst climb least, then the shoulder gives way, then the body has found its lean.
    const run = clamp01(n / 3), settled = 0.60 + 0.52 * run - 0.16 * clamp01((n - 6) / 5);
    const share = DEG * r.climb;
    // A loose hold multiplies a light kick more than a heavy one: nobody lets a shotgun go completely.
    const wild = 1.7 / (0.38 + r.pitch * r.climb);
    const up = r.pitch * share * settled * (0.98 + wild * Math.pow(loose, 1.35)) * (1 + rng.range(-1, 1) * (0.05 + 0.32 * loose));
    const way = drift(def.id, n) * (0.35 + 0.65 * run), side = r.yaw * share * (way * (1 + 2.2 * wild * loose) + rng.range(-1, 1) * (0.16 + 0.7 * wild * loose * loose));
    this.climbP += up; this.climbY += side;
    const back = lerp(0.28, 0.6, 1 - loose);
    this.owedP += up * back; this.owedY += side * back;
    this.quiet = 0;
    // The butt pushes the right shoulder back, the chest turns and sinks with it. A pistol only reaches it through the arms.
    const s = (def.cls === 'pistol' ? 0.35 : 1) * (0.75 + 0.7 * loose) * (1 - 0.2 * a.crouch), room = 1 / (1 + Math.max(0, this.buttZ.x) * 55);
    punch(this.buttZ, r.back * 0.62 * s * room);
    punch(this.buttP, r.back * 13 * s * room * DEG); punch(this.buttY, -r.back * 9 * s * room * DEG); punch(this.buttR, -r.back * 15 * s * room * rng.range(0.85, 1.15) * DEG);
  }
  /** speed = how fast the feet met the floor. The chest goes on falling and is caught by the legs. */
  onLand(speed) {
    const v = clamp(speed, 0, 12);
    this.landY.v -= 0.9 * v;
    punch(this.landP, -(0.7 + 0.42 * v) * DEG);
    punch(this.landR, rng.range(-1, 1) * (0.15 + 0.16 * v) * DEG);
    punch(this.heelP, -(0.15 + 0.07 * v) * DEG);
  }
  onStep(strength) {
    const a = this.actor, k = clamp01(strength) * (1 - 0.6 * a.ads);
    punch(this.heelP, -(0.10 + 0.52 * k) * rng.range(0.85, 1.15) * DEG);
    punch(this.heelY, -(0.0008 + 0.0042 * k));
    punch(this.heelR, (Math.round(this.gait) & 1 ? -1 : 1) * (0.04 + 0.26 * k) * rng.range(0.7, 1.2) * DEG);
    this.gaitErr = Math.round(this.gait) - this.gait;
    this.strideTo = rng.range(0.88, 1.12);
  }
  onMantle() { this.climbSide = rng.next() < 0.5 ? -1 : 1; }
  /** A bang or a round close by: the shoulders come up and the chest folds before anyone decides to do it. */
  addTrauma(x) {
    this.trauma = Math.min(1, this.trauma + x);
    const k = Math.min(1, x);
    punch(this.duckP, -(0.55 + 2.2 * k) * Math.min(1, k * 9) * DEG);
    punch(this.duckY, -(0.012 + 0.03 * k) * Math.min(1, k * 9));
    punch(this.heelR, rng.range(-1, 1) * (0.3 + 1.4 * k) * Math.min(1, k * 9) * DEG);
  }
  /** An explosion at (x, y, z); power 0..1 as felt here. The pressure shoves the body away from it. */
  onBlast(x, z, power) {
    const o = this.out, y = this.camYaw(), l = Math.hypot(o.x - x, o.z - z) || 1, dx = (o.x - x) / l, dz = (o.z - z) / l;
    const right = Math.cos(y) * dx - Math.sin(y) * dz, back = Math.sin(y) * dx + Math.cos(y) * dz;
    punch(this.hurtX, right * 0.07 * power); punch(this.hurtZ, back * 0.07 * power);
    punch(this.hurtR, -right * 3.2 * power * DEG); punch(this.hurtP, back * 2.2 * power * DEG);
    this.addTrauma(power);
  }
  /** (dx, dz) = where the bullet was going, in world space: the body is pushed that way. */
  onHurt(dx, dz, dmg) {
    const y = this.camYaw();
    const right = Math.cos(y) * dx - Math.sin(y) * dz, back = Math.sin(y) * dx + Math.cos(y) * dz;
    const f = clamp(dmg / 40, 0.3, 1.5);
    punch(this.hurtP, (back * 3.1 - 0.9 + rng.range(-0.5, 0.5)) * f * DEG);
    punch(this.hurtR, (-right * 4.3 + rng.range(-1, 1)) * f * DEG);
    punch(this.hurtX, right * 0.048 * f); punch(this.hurtZ, back * 0.048 * f);
    this.trauma = Math.min(1, this.trauma + 0.22 * f);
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
    this._settle(dt, a, def);

    // Free aim: the camera drifts after the gun, faster the further apart they are.
    const scoped = w.sight === 'scope', aim = smooth01(a.ads);
    const free = s.freeAim * (1 - 0.92 * a.sprint);
    this.zx = Math.max(1e-4, lerp(HIP_ZONE_X * free, scoped ? 1e-4 : ADS_ZONE * Math.min(1, s.freeAim), aim));
    this.zy = Math.max(1e-4, lerp(HIP_ZONE_Y * free, scoped ? 1e-4 : ADS_ZONE * 0.8 * Math.min(1, s.freeAim), aim));
    let r = Math.hypot(this.offX / this.zx, this.offY / this.zy);
    const follow = lerp(1.1 + 8 * smoothstep(0.35, 1, r), 13, a.ads);
    const f = Math.exp(-follow * dt);
    this.offX *= f; this.offY *= f; r *= f;
    if (r > 1) { this.offX /= r; this.offY /= r; }

    const yaw = this.camYaw(), cs = Math.cos(yaw), sn = Math.sin(yaw);
    const S = s.shake, legs = 0.1 + 0.9 * S;               // the legs give way a little even with a calm camera

    // ---- gait: one phase per step, pulled onto the real footfalls
    // The body does not stop with the feet: it finishes the step it is in.
    const sp = this.pace = damp(this.pace, b.grounded ? a.speed2d() : 0, 9, dt), pace = clamp01(sp / TOP_SPEED);
    this.bobAmp = damp(this.bobAmp, b.grounded ? clamp01(sp / 1.3) * (1 - 0.6 * a.ads) * (1 - 0.25 * a.crouch) : 0, 8, dt);
    this.stride = damp(this.stride, this.strideTo, 6, dt);
    // Chest and arms must swing with the same leg: start every walk on the foot the arms are on.
    if (this.bobAmp < 0.02 && Number.isFinite(this.vm.phase)) this.gait = Math.round(this.vm.phase);
    if (sp > 0.55 && b.grounded) {
      const fix = this.gaitErr * (1 - Math.exp(-16 * dt));
      this.gaitErr -= fix;
      this.gait += (1.35 + 0.28 * sp) * dt + fix;
      if (this.gait > 4096) this.gait -= 4096;
    } else { this.gait = damp(this.gait, Math.ceil(this.gait - 0.35), 4, dt); this.gaitErr = 0; }
    const A = this.bobAmp * S * this.stride, ph = this.gait * TAU;
    // The body is lowest just after the foot lands when walking and in the middle of the support when running.
    const u = ph - lerp(0.5, 1.15, pace);
    // Careful steps: the foot is rolled down instead of dropped, and the body waits over the standing leg before it goes on.
    const care = this.careful * clamp01(1.6 - sp * 0.5), side0 = Math.sin(ph * 0.5 - 0.25);
    const bobY = -(Math.cos(u) + 0.2 * (1 - care) * Math.cos(2 * u + 0.7)) * (0.011 + 0.0265 * pace) * (1 - 0.35 * care) * A;
    const swing = lerp(side0, Math.tanh(1.9 * side0) * 1.05, care), twist = Math.cos(ph * 0.5 - 0.1);

    // ---- everything that was pushed
    this.stairs.x = clamp(this.stairs.x - b.stepDelta, -0.45, 0.45);
    if (!b.grounded && !this.wasAir && b.vy > 1.5) { this.landY.v -= 0.75; punch(this.landP, 0.9 * DEG); }    // push-off
    this.wasAir = !b.grounded;
    // Leaning into the run and against the turn; falling makes you look where you will land.
    const vx = cs * b.vx - sn * b.vz, vz = -sn * b.vx - cs * b.vz, idt = dt > 1e-5 ? 1 / dt : 0;
    const ax = clamp((vx - this.lastVx) * idt, -45, 45), az = clamp((vz - this.lastVz) * idt, -45, 45);
    this.lastVx = vx; this.lastVz = vz;
    const hip = 1 - 0.7 * a.ads, land = b.grounded ? 0 : clamp(b.vy * 0.4, -3.2, 1.2) * DEG;
    for (let i = 0; i < this.springs.length; i++) {
      const q = this.springs[i];
      if (q === this.tiltR) q.step(dt, (-vx * 0.16 - ax * 0.045 + clamp(this.camYawVel * 0.35, -1.1, 1.1)) * DEG * hip);
      else if (q === this.tiltP) q.step(dt, -az * 0.028 * DEG * hip + land);
      else q.step(dt, 0);
    }
    // Out of breath: the chest that carries the camera heaves, quick in and slower out, and calms down over half a minute.
    const spent = clamp01((1 - a.stamina) * 1.3);
    this.exertion = damp(this.exertion, spent, spent > this.exertion ? 1.4 : 0.16, dt);
    const ex = this.exertion;
    this.breathPh += dt * (0.23 + 0.40 * ex);
    if (this.breathPh > 1024) this.breathPh -= 1024;
    const bu = this.breathPh - Math.floor(this.breathPh), breath = (bu < 0.4 ? -Math.cos(bu / 0.4 * PI) : Math.cos((bu - 0.4) / 0.6 * PI)) * S * (1 - 0.45 * a.ads) * (1 - 0.7 * this.steady) * (1 - 0.6 * a.sprint);
    // Nobody stands quite still: the weight drifts from leg to leg.
    this.stillness = damp(this.stillness, b.grounded && sp < 0.25 ? 1 : 0, 2, dt);
    const idle = this.stillness * S * (1 - 0.65 * a.ads) * (1 - 0.4 * a.crouch) * (1 + 0.8 * ex), idleX = fbm1(this.t * 0.23, 13) * idle, idleZ = fbm1(this.t * 0.19, 17) * idle;

    // Decaying shake from shots and blasts.
    this.trauma = Math.max(0, this.trauma - dt * 1.25);
    const tr = this.quake = damp(this.quake, this.trauma * this.trauma * S, 45, dt), n = this.t * 19;

    // ---- climbing: reach for the edge and sink, haul up over one arm, get stuck for a moment, swing the leg over
    const m = a.mantle, ck = m ? clamp01(m.t / m.dur) : 0;
    let climbP = 0, climbR = 0, climbY = 0, climbX = 0, climbZ = 0;
    if (m) {
      const reach = hill(ck, 0, 0.42), haul = hill(ck, 0.14, 0.72), stuck = hill(ck, 0.34, 0.60), over = hill(ck, 0.55, 1);
      climbY = -0.075 * reach - 0.045 * stuck + 0.02 * over;
      climbP = -(5 * reach + 6.5 * haul - 3.2 * stuck + 3 * over) * DEG;
      climbR = this.climbSide * (4.2 * haul - 3.4 * over + 1.6 * stuck) * DEG;
      climbX = this.climbSide * (0.05 * haul - 0.035 * over); climbZ = 0.05 * reach;
    }
    this.climbK = m ? Math.max(1e-3, ck) : 0;

    const kick = this.vm.camKick;
    const side = a.lean * (LEAN_OFFSET + PEEK) + swing * (0.006 + 0.012 * pace + 0.015 * care) * A + idleX * 0.014 + (this.hurtX.x + kick.x) * S + fbm1(n, 9) * 0.03 * tr + climbX * legs;
    // The camera sits on the chest: a little ahead of the spine, swinging with the torso.
    // The hands pass on every round as a tap; most of it drowns in the slow push of the shoulder.
    const butt = soft(this.buttZ.x, 0.055) * S;
    const fwd = 0.05 + a.crouch * 0.05 - (this.hurtZ.x + kick.z * 0.35) * S - butt + breath * (0.0015 + 0.008 * ex) + idleZ * 0.010 + climbZ * legs;
    o.x = b.x + cs * side - sn * fwd;
    o.z = b.z - sn * side - cs * fwd;
    o.y = b.y + a.eyeHeight() + 0.05 * (aim - a.ads) * (1 - a.crouch) - Math.abs(a.lean) * 0.05 + this.stairs.x + bobY + this.heelY.x * S + fbm1(n, 11) * 0.03 * tr + breath * (0.0018 + 0.0085 * ex) - butt * 0.22
      + (soft(this.landY.x, 0.15) + this.duckY.x + kick.y + climbY) * legs;
    // Never let the lens poke through a wall or a low ceiling.
    this._keepOut(b, dt);

    const sway = (scoped ? a.ads : 0) * (1 - 0.75 * this.steady) * (1 + 1.6 * this.exertion) * (1 - 0.4 * a.crouch);
    const swayP = fbm1(this.t * 0.55, 2) * 0.34 * DEG * sway, swayY = fbm1(this.t * 0.47, 6) * 0.4 * DEG * sway;
    // Body motion that the arms partly take out again (see ARMS), then recoil, which gun and camera share.
    const nod = -Math.sin(u + 0.5) * (0.10 + 0.42 * pace) * DEG * A, bend = a.crouch > 0 && a.crouch < 1 ? hill(a.crouch, 0, 1) * -1.6 * DEG * S : 0;
    const wobP = soft((this.heelP.x + this.hurtP.x + this.tiltP.x + this.duckP.x + this.buttP.x) * S + this.landP.x * legs + nod + bend
      + breath * (0.06 + 0.72 * ex) * DEG + idleZ * 0.16 * DEG + fbm1(n, 1) * 3.2 * DEG * tr, 7 * DEG) + climbP * legs;
    const wobY = twist * (0.12 + 0.85 * pace * pace) * DEG * A + this.buttY.x * S + idleX * 0.22 * DEG + fbm1(n, 7) * 2.6 * DEG * tr;
    const rotR = soft((this.heelR.x + this.hurtR.x + this.tiltR.x + this.buttR.x) * S + this.landR.x * legs + swing * (0.12 + 0.95 * pace + 0.55 * care) * DEG * A
      + (idleX * 0.30 + breath * 0.10 * ex) * DEG
      + kick.roll + fbm1(n, 4) * 4 * DEG * tr, 7 * DEG) + climbR * legs;
    const steady = ARMS * (scoped ? 1 - aim : 1);
    this.shakeP = wobP * steady; this.shakeY = wobY * steady;
    o.yaw = yaw + wobY + kick.yaw + swayY;
    o.pitch = clamp(this.camPitch() + wobP + kick.pitch + swayP, -1.5, 1.5);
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

  /** The trigger is released: the gun sinks back part of the way it climbed, at the pace of its own weight. */
  _settle(dt, a, def) {
    this.quiet += dt;
    if (this.quiet < clamp(80 / def.rpm, 0.09, 0.2)) return;
    if (Math.abs(this.owedP) + Math.abs(this.owedY) < 1e-6) return;
    const e = 1 - Math.exp(-clamp(def.recoil.rec * 1.25, 4.5, 9) * dt), p = this.owedP * e, y = this.owedY * e;
    this.owedP -= p; this.owedY -= y;
    this.aimPitch = clamp(this.aimPitch - p, -1.42, 1.42); this.aimYaw = wrapAngle(this.aimYaw - y);
    this.offY -= p; this.offX += y;
  }

  _keepOut(b, dt) {
    const o = this.out, wld = this.world, GAP = 0.15;
    // Along the way from the spine to the lens. The same is asked for a moment ahead, so that a door post that comes
    // up beside a leaning player brings the camera in gently instead of knocking it aside.
    const dx = o.x - b.x, dz = o.z - b.z, d = Math.hypot(dx, dz);
    if (d > 1e-3) {
      const ux = dx / d, uz = dz / d;
      const now = wld.raycast(b.x, o.y, b.z, ux, 0, uz, d + GAP, probe, 'walk') ? Math.max(0, probe.t - GAP) / d : 1;
      const soon = wld.raycast(b.x + b.vx * 0.14, o.y, b.z + b.vz * 0.14, ux, 0, uz, d + GAP, probe, 'walk') ? Math.max(0, probe.t - GAP) / d : 1;
      const want = Math.min(now, soon);
      this.reach = damp(this.reach, want, want < this.reach ? 18 : 9, dt);
      // Turning past a post would knock the lens aside within one frame: it gives way fast, but it travels.
      const k = this.held = Math.max(Math.min(1, this.reach, now), Math.min(this.held, 1) - (8 * dt) / d);
      o.x = b.x + dx * k; o.z = b.z + dz * k;
    }
    // Then a cushion on all sides, or a wide lens would look into the wall it slides along. In a gap: the middle.
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? 1 : 0, sz = 1 - sx;
      const p = wld.raycast(o.x, o.y, o.z, sx, 0, sz, GAP * 2, probe, 'walk') ? probe.t : GAP * 2;
      const n = wld.raycast(o.x, o.y, o.z, -sx, 0, -sz, GAP * 2, probe, 'walk') ? probe.t : GAP * 2;
      let k = 0;
      if (p < GAP) k = -Math.min(GAP - p, Math.max(0, (n - p) * 0.5)); else if (n < GAP) k = Math.min(GAP - n, Math.max(0, (p - n) * 0.5));
      if (p < GAP && n < GAP) k = (p - n) * 0.5;
      const was = i ? this.cushZ : this.cushX, c = damp(was, k, 28, dt);
      if (i) this.cushZ = c; else this.cushX = c;
      o.x += sx * c; o.z += sz * c;
    }
    // Head room, measured from just below the lens.
    const low = o.y - 0.3;
    const over = wld.raycast(o.x, low, o.z, 0, 1, 0, 0.42, probe, 'walk') && probe.t > 1e-4 ? Math.max(0, 0.42 - probe.t) : 0;
    this.lid = damp(this.lid, over, over > this.lid ? 40 : 9, dt);
    o.y -= Math.max(this.lid, over - 0.07);
    // And never sink into a step while leaning low over the stairs.
    const floor = wld.floorBelow(o.x, o.y + 0.25, o.z, 0.6), up = floor > -1e8 ? Math.max(0, floor + 0.14 - o.y) : 0;
    this.sill = damp(this.sill || 0, up, up > this.sill ? 30 : 9, dt);
    o.y += Math.max(this.sill, up - 0.07);
    // All of the above moves softly and may be late by a frame. This is the hard limit: the corners of the near plane are
    // 9 cm away from the eye with the widest lens, so nothing solid may ever come closer than LENS.
    wld.clearPoint(o, LENS);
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
    p.crouch = a.crouch; p.ads = a.ads;
    // Aiming, the whole upper body tilts as one piece: a gun canted against the eye would shoot beside its own sights.
    p.lean = a.lean * (1 - smooth01(a.ads));
    // Hands are needed on the ledge: the gun swings down to the side for the climb.
    p.mantle = this.climbK;
    // On a ladder both hands hold the rungs: the gun hangs at the side the whole way.
    this.ladderK = damp(this.ladderK, a.climb ? 1 : 0, 9, dt); p.climb = this.ladderK;
    p.sprint = this.ladderK > 0.02 && this.climbK === 0 ? Math.max(a.sprint, this.ladderK) : this.climbK > 0 ? Math.max(a.sprint, smoothstep(0, 0.22, this.climbK) * (1 - smoothstep(0.66, 1, this.climbK))) : a.sprint;
    p.yawRate = dt > 0 ? -this.mouseX / dt : 0; p.pitchRate = dt > 0 ? -this.mouseY / dt : 0;
    p.aimX = this.offX + this.shakeY; p.aimY = this.offY - this.shakeP; p.wall = this.wall;
    p.brace = a.brace();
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
    // The camera has come off the chest: it rolls clear of the head instead of looking into it.
    const sm = this.actor.sm;
    if (sm && sm.head && f.t > 0.25 && f.t < 2.5) {
      sm.head(v);
      const hx = f.x - v.x, hz = f.z - v.z, hd = Math.hypot(hx, hz), want = 0.62;
      if (hd < want && Math.abs(f.y - v.y) < 0.6) {
        const k = ((want - hd) / Math.max(hd, 0.05)) * (1 - Math.exp(-5 * dt)), mx = hx * k, mz = hz * k, l = Math.hypot(mx, mz);
        if (l > 1e-5 && !this.world.raycast(f.x, f.y, f.z, mx / l, 0, mz / l, l + 0.18, probe, 'walk')) { f.x += mx; f.z += mz; }
      }
    }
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
    o.x = f.x; o.y = f.y; o.z = f.z; this.world.clearPoint(o, LENS); o.yaw = f.yaw + fbm1(f.t * 20, 3) * 0.05 * tr;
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
