// Actor = a body with a weapon state machine. The local player, bots and network puppets all use it.
import { clamp, clamp01, damp, approach, wrapAngle, smooth01, lerp, rayCapsule, DEG, rng } from '../core/math.js';
import { MELEE, THROWABLES, drift, modsOf, tunedDef } from '../weapons/defs.js';

export const STAND_H = 1.78;
export const CROUCH_H = 1.15;
const EYE_STAND = 1.54;           // chest-rig camera / gun line, slightly below the real eyes
const EYE_CROUCH = 0.98;
const GRAVITY = 12.2;
const JUMP_V = 3.45;
const SPEED = { jog: 3.5, sprint: 5.7, walk: 1.65, crouch: 1.5, ads: 2.05 };
export const LEAN_OFFSET = 0.34;

/**
 * How loud a step is, 0 .. 1, from what the body really does: 0.1 on the walk key, up to 0.16 crouched, 0.2 aiming, 0.66
 * jogging, 1 sprinting. How far that carries for bots and for headphones is decided in game.js (LOUD.step, EAR). The owner's machine,
 * the referee and every listener use this one law, so nothing about it has to be sent.
 */
export function stepLoudness(speed, crouch) {
  const up = speed <= 1.75 ? 0.1 * clamp(speed / 1.65, 0.6, 1.06) : speed < 3.5 ? 0.106 + 0.554 * (speed - 1.75) / 1.75 : 0.66 + 0.34 * clamp01((speed - 3.5) / 1.9);
  const low = Math.min(0.16, 0.14 * speed * speed / 1.69);
  return up + (low - up) * clamp01(crouch);
}

export const newCmd = () => ({
  mx: 0, mz: 0, yaw: 0, pitch: 0, jump: false, crouch: false, sprint: false, walk: false, lean: 0,
  fire: false, ads: false, reload: false, slot: 0, melee: false, throwing: false, mode: false,
});

function makeWeapon(id, loadout) {
  const mods = modsOf(loadout, id), def = tunedDef(id, mods);
  return {
    id, def, ammo: def.mag, reserve: def.reserve, modeIdx: 0, mode: def.modes[0], state: 'idle',
    mods, sight: mods.sight, suppressor: mods.suppressor, laser: mods.laser,
    light: false,                 // burning right now; mods.light says whether a torch is fitted at all
    needCycle: false,
  };
}

const probe = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };

export class Actor {
  /** kind: 'local' | 'bot' | 'remote' */
  constructor(id, kind, info, world, hooks) {
    this.id = id; this.kind = kind; this.world = world; this.hooks = hooks;
    this.name = info.name; this.color = info.color; this.team = info.team ?? id;
    this.loadout = info.loadout;
    this.cmd = newCmd();
    this.body = {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: 0.28, height: STAND_H, step: 0.42,
      grounded: true, groundMat: 'concrete', stepDelta: 0, hitWall: false,
    };
    this.yaw = 0; this.pitch = 0; this.crouch = 0; this.lean = 0; this.ads = 0; this.sprint = 0;
    this.alive = false; this.frozen = false; this.hp = 100;
    this.stats = { kills: 0, deaths: 0, score: 0, dmg: 0, ping: 0 };
    this.sm = null;               // Stickman, assigned by the game
    this.brain = null;
    this.recoilP = 0; this.recoilY = 0;   // aim error from recoil for actors without a viewmodel
    this.slots = [null, null, null];
    this.torch = false;           // whether its owner wants light; stays as it was from round to round
    this.beam = { on: false, x: 0, y: 0, z: 0, d: 0 };   // where the torch lands, kept by the game
    this.reset();
  }

  reset() {
    this.hp = 100; this.stamina = 1; this.exhausted = false;
    this.crouch = this.lean = this.ads = this.sprint = 0; this.leanLimit = 1;
    this.stepDist = 0; this.stepSide = 1; this.airT = 0; this.landSlow = 0;
    this.spray = 0; this.fireTimer = 0; this.burst = 0; this.trigger = false; this.pullT = 0; this.cycleWait = 0; this.sprintBlock = 0;
    this.stateT = 0; this.stateDur = 0; this.committed = false; this.reloadEmpty = false;
    this.shells = 0; this.shellsDone = 0; this.meleeDone = false; this.throwDone = false;
    this.mantle = null; this.jumpHeld = false; this.blind = 0; this.stun = 0; this.recoilP = this.recoilY = 0;
    this.lastHurtBy = null; this.sinceHurt = 99; this.modeHeld = false; this.protect = 0;
    this.pendingSlot = 0;
    const l = this.loadout;
    this.slots[1] = makeWeapon(l.primary, l);
    this.slots[2] = makeWeapon(l.secondary, l);
    this.slot = 1;
    this.weapon = this.slots[1];
    this.throwable = { type: l.throwable, count: THROWABLES[l.throwable].count };
    this.setTorch(this.torch);
  }

  /** Switches the light on every weapon that has a torch. */
  setTorch(on) {
    this.torch = on;
    for (let i = 1; i < 3; i++) this.slots[i].light = on && this.slots[i].mods.light;
  }

  spawn(x, y, z, yaw) {
    this.reset();
    const b = this.body;
    b.x = x; b.y = y; b.z = z; b.vx = b.vy = b.vz = 0; b.height = STAND_H; b.grounded = true; b.stepDelta = 0;
    this.yaw = yaw; this.pitch = 0;
    this.cmd = newCmd(); this.cmd.yaw = yaw;
    this.alive = true;
    this._enter('draw', this.weapon.def.draw);
    this.hooks.onEquip(this);
  }

  eyeHeight() { return EYE_STAND + (EYE_CROUCH - EYE_STAND) * smooth01(this.crouch) + 0.05 * this.ads * (1 - this.crouch); }
  eyeY() { return this.body.y + this.eyeHeight() - Math.abs(this.lean) * 0.05; }
  /** Eye position including the lean offset. */
  eye(out) {
    const s = this.lean * LEAN_OFFSET;
    out.x = this.body.x + Math.cos(this.yaw) * s;
    out.y = this.eyeY();
    out.z = this.body.z - Math.sin(this.yaw) * s;
    return out;
  }
  /**
   * Ray against the body of somebody whose stick figure is not drawn (the player seen from inside). Same limb
   * sizes as the figure, joints from the stance alone. Unit direction; fills out {t, part}.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist, out) {
    const b = this.body, k = smooth01(this.crouch), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw), fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const hs = this.lean * LEAN_OFFSET, cs = hs * 0.75;
    const head = b.y + lerp(1.62, 1.03, k), neck = b.y + lerp(1.45, 0.88, k), hip = b.y + lerp(0.94, 0.5, k), bend = 0.12 * k;
    const cx = b.x + rx * cs + fx * bend, cz = b.z + rz * cs + fz * bend;
    let best = maxDist, part = '';
    const hx = b.x + rx * hs + fx * (0.05 + bend), hz = b.z + rz * hs + fz * (0.05 + bend);
    let t = rayCapsule(ox, oy, oz, dx, dy, dz, hx, head - 0.02, hz, hx, head + 0.02, hz, 0.15);
    if (t >= 0 && t < best) { best = t; part = 'head'; }
    t = rayCapsule(ox, oy, oz, dx, dy, dz, b.x, hip, b.z, cx, neck, cz, 0.13);
    if (t >= 0 && t < best - (part ? 0.22 : 0)) { best = t; part = 'torso'; }
    // Both arms hold the gun out in front of the chest.
    for (let s = -1; s <= 1; s += 2) {
      const ax = cx + rx * 0.17 * s, az = cz + rz * 0.17 * s, reach = s < 0 ? 0.42 : 0.24;
      t = rayCapsule(ox, oy, oz, dx, dy, dz, ax, neck - 0.04, az, cx + rx * 0.06 * s + fx * reach, neck - 0.16, cz + rz * 0.06 * s + fz * reach, 0.055);
      if (t >= 0 && t < best - (part === 'head' ? 0.22 : 0)) { best = t; part = 'arm'; }
      t = rayCapsule(ox, oy, oz, dx, dy, dz, b.x + rx * 0.09 * s, hip, b.z + rz * 0.09 * s, b.x + rx * 0.13 * s, b.y + 0.07, b.z + rz * 0.13 * s, 0.07);
      if (t >= 0 && t < best) { best = t; part = 'leg'; }
    }
    if (!part) return false;
    out.t = best; out.part = part;
    return true;
  }
  speed2d() { return Math.hypot(this.body.vx, this.body.vz); }
  busy() { return this.weapon.state !== 'idle'; }

  // ------------------------------------------------------------------ simulation
  step(dt) {
    if (!this.alive) return;
    this.sinceHurt += dt;
    if (this.blind > 0) this.blind = Math.max(0, this.blind - dt);
    if (this.stun > 0) this.stun = Math.max(0, this.stun - dt);
    if (this.protect > 0) this.protect -= dt;
    this.yaw = wrapAngle(this.cmd.yaw);
    this.pitch = clamp(this.cmd.pitch, -1.45, 1.45);
    this._move(dt);
    this._weapon(dt);
    // A firm hold brings the barrel back quickly, a loose one lets it hang where the last round threw it.
    const back = this.recoilP > 1e-5 || Math.abs(this.recoilY) > 1e-5 ? 3.2 + 2.6 * this.brace() : 5;
    this.recoilP = damp(this.recoilP, 0, back, dt);
    this.recoilY = damp(this.recoilY, 0, back, dt);
    if (this.fireTimer <= 0) this.spray = Math.max(0, this.spray - dt * 14);
  }

  _move(dt) {
    const b = this.body, c = this.cmd, w = this.weapon;
    if (this.mantle) { this._mantle(dt); return; }
    let mx = this.frozen ? 0 : c.mx, mz = this.frozen ? 0 : c.mz;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const moving = len > 0.05;

    // Crouch (cannot stand up under a low ceiling).
    let wantCrouch = c.crouch;
    if (!wantCrouch && this.crouch > 0.02 && !this.world.canStand(b.x, b.y + 0.02, b.z, b.radius * 0.95, STAND_H)) wantCrouch = true;
    this.crouch = approach(this.crouch, wantCrouch ? 1 : 0, dt / (wantCrouch ? 0.28 : 0.32));
    b.height = STAND_H + (CROUCH_H - STAND_H) * this.crouch;

    // Sprint and stamina.
    const canSprint = c.sprint && mz > 0.35 && !wantCrouch && !this.exhausted && !c.ads && this.stun <= 0
      && (w.state === 'idle' || w.state === 'draw') && !(c.fire && w.state === 'idle');
    this.sprint = approach(this.sprint, canSprint && moving ? 1 : 0, dt / (canSprint ? 0.22 : 0.16 + w.def.mass * 0.018));
    if (this.sprint > 0.5) this.stamina = Math.max(0, this.stamina - dt / 11);
    else this.stamina = Math.min(1, this.stamina + dt / (moving ? 12 : 7));
    if (this.stamina <= 0) this.exhausted = true; else if (this.stamina > 0.3) this.exhausted = false;

    // Aim down sights.
    const canAds = c.ads && this.sprint < 0.25 && w.state !== 'melee' && w.state !== 'throw' && w.state !== 'draw'
      && !(w.state === 'reload') && !(w.state === 'cycle' && w.def.cycle === 'bolt' && w.sight === 'scope');
    this.ads = approach(this.ads, canAds ? 1 : 0, dt / (canAds ? w.def.ads : w.def.ads * 0.8));

    // Lean, limited by the wall next to us.
    let lean = this.sprint > 0.3 || this.frozen ? 0 : clamp(c.lean, -1, 1);
    if (lean !== 0) {
      const s = Math.sign(lean), rx = Math.cos(this.yaw) * s, rz = -Math.sin(this.yaw) * s;
      const room = this.world.raycast(b.x, this.eyeY(), b.z, rx, 0, rz, LEAN_OFFSET + 0.2, probe, 'walk')
        ? clamp01((probe.t - 0.2) / LEAN_OFFSET) : 1;
      lean = s * Math.min(Math.abs(lean), room);
    }
    this.lean = damp(this.lean, lean, 11, dt);
    if (Math.abs(this.lean) < 0.002 && lean === 0) this.lean = 0;

    // Target velocity.
    let top = SPEED.jog;
    if (c.walk) top = SPEED.walk;
    top += (SPEED.ads - top) * this.ads * (top > SPEED.ads ? 1 : 0);
    top += (SPEED.crouch - top) * this.crouch * (top > SPEED.crouch ? 1 : 0);
    top += (SPEED.sprint - top) * this.sprint;
    top *= clamp(1.07 - w.def.mass * 0.021, 0.86, 1.05);
    if (w.state === 'reload') top *= 0.86;
    if (this.landSlow > 0) { top *= 0.62; this.landSlow -= dt; }
    if (this.stun > 0) top *= 0.7;
    top *= 1 - Math.abs(this.lean) * 0.25;
    if (mz < 0) mz *= 0.78;
    mx *= 0.88;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const tx = (cy * mx - sy * mz) * top, tz = (-sy * mx - cy * mz) * top;
    const rate = b.grounded ? (moving ? 10.5 : 14) : 1.3;
    b.vx = damp(b.vx, tx, rate, dt); b.vz = damp(b.vz, tz, rate, dt);

    // Jump or climb.
    if (c.jump && !this.jumpHeld && !this.frozen && b.grounded && this.landSlow <= 0) {
      if (!this._tryMantle() && this.stamina > 0.08 && this.crouch < 0.4) {
        b.vy = JUMP_V; b.grounded = false; this.stamina = Math.max(0, this.stamina - 0.07);
        this.hooks.onJump(this);
      }
    }
    this.jumpHeld = c.jump;
    if (this.mantle) return;

    b.vy = Math.max(-28, b.vy - GRAVITY * dt);
    const fall = b.vy, was = b.grounded;
    if (this.hooks.keepApart) this.hooks.keepApart(this);
    this.world.moveBody(b, dt);
    if (!b.grounded) this.airT += dt;
    else {
      if (!was && this.airT > 0.12) {
        const v = Math.max(0, -fall);
        if (v > 3) this.landSlow = 0.25;
        this.hooks.onLand(this, v);
        this.stepDist = 0;
      }
      this.airT = 0;
      // Footsteps from distance travelled, so sound, camera and legs agree.
      const sp = this.speed2d();
      if (sp > 0.4) {
        this.stepDist += sp * dt;
        const stride = sp / (1.35 + 0.28 * sp);
        if (this.stepDist >= stride) {
          this.stepDist -= stride; this.stepSide = -this.stepSide;
          this.hooks.onStep(this, stepLoudness(sp, this.crouch));
        }
      } else this.stepDist = Math.max(0, this.stepDist - dt);
    }
  }

  _tryMantle() {
    const b = this.body, w = this.world;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    if (this.cmd.mz < 0.3) return false;
    if (!w.raycast(b.x, b.y + 0.45, b.z, fx, 0, fz, 0.85, probe, 'walk')) return false;
    const edge = probe.t, thick = probe.thickness;
    let reach = edge + 0.34, x = b.x + fx * reach, z = b.z + fz * reach;
    let top = w.floorBelow(x, b.y + 1.38, z, 1.0), over = false;
    if (top - b.y < 0.42 && thick < 0.45) {
      // A railing, a low wall or a window sill: nothing to stand on, so the body goes over and drops behind it.
      top = w.floorBelow(b.x + fx * (edge + Math.min(0.03, thick * 0.5)), b.y + 1.38, b.z + fz * (edge + Math.min(0.03, thick * 0.5)), 1.0);
      reach = edge + thick + b.radius + 0.04;
      x = b.x + fx * reach; z = b.z + fz * reach;
      over = true;
    }
    const rise = top - b.y;
    if (!(rise > 0.42 && rise < 1.3)) return false;
    if (!w.canStand(x, top + 0.02, z, b.radius * 0.95, CROUCH_H)) return false;
    if (!w.canStand(b.x, b.y + rise + 0.05, b.z, b.radius * 0.9, CROUCH_H)) return false;
    // Nothing may hang in the way between here and there (a lintel, a half-open shutter).
    if (!w.canStand((b.x + x) / 2, top + 0.04, (b.z + z) / 2, b.radius * 0.8, CROUCH_H)) return false;
    const dur = 0.34 + rise * 0.24 + (over ? 0.04 : 0);
    this.mantle = {
      t: 0, dur, low: !w.canStand(x, top + 0.02, z, b.radius * 0.95, STAND_H),
      s: over ? Math.min(2, 2.4 * 0.62 * dur / Math.max(0.3, reach)) : 0,     // speed kept when dropping off the far side
      x0: b.x, y0: b.y, z0: b.z, x1: x, y1: top, z1: z, over, vx: fx * 2.4, vz: fz * 2.4,
    };
    this.stamina = Math.max(0, this.stamina - 0.1);
    this.hooks.onMantle(this);
    return true;
  }
  _mantle(dt) {
    const m = this.mantle, b = this.body;
    m.t += dt;
    const k = clamp01(m.t / m.dur);
    // Up first, then over: the way a body actually clears an edge.
    const up = smooth01(k / 0.68), u = clamp01((k - 0.38) / 0.62), over = u * u * (3 - 2 * u) + m.s * u * u * (u - 1);
    b.x = m.x0 + (m.x1 - m.x0) * over; b.z = m.z0 + (m.z1 - m.z0) * over;
    b.y = m.y0 + (m.y1 - m.y0) * up + Math.sin(k * Math.PI) * 0.03;
    this.crouch = approach(this.crouch, m.low && k > 0.3 ? 1 : 0.75 * Math.sin(Math.min(1, k * 1.15) * Math.PI), dt * 4.4);
    this.ads = approach(this.ads, 0, dt * 6); this.sprint = 0; this.lean = damp(this.lean, 0, 12, dt);
    b.vx = b.vz = 0; b.vy = 0; b.grounded = false;
    if (k >= 1) {
      this.mantle = null; b.y = m.y1; this.airT = 0;
      if (m.over) { b.vx = m.vx; b.vz = m.vz; return; }       // the landing comes from the drop itself
      b.grounded = true;
      if (!this.world.canStand(b.x, b.y + 0.02, b.z, b.radius * 0.95, STAND_H)) this.crouch = 1;
      this.hooks.onLand(this, 1.6);
    }
  }

  // ------------------------------------------------------------------ weapon
  _enter(state, dur) { this.weapon.state = state; this.stateT = 0; this.stateDur = dur; this.committed = false; }

  equipSlot(n) {
    if (n === this.slot || !this.slots[n]) return;
    if (this.weapon.state === 'reload') this._endReload(true);
    this.weapon.state = 'idle';
    this.slot = n; this.weapon = this.slots[n];
    this.fireTimer = 0; this.burst = 0; this.cycleWait = 0;
    this._enter('draw', this.weapon.def.draw);
    this.hooks.onEquip(this);
  }

  canReload() {
    const w = this.weapon;
    const cap = w.def.mag + (w.def.chamber && w.ammo > 0 && w.def.reload.style !== 'tube' ? 1 : 0);
    return w.reserve > 0 && w.ammo < cap;
  }

  _startReload() {
    const w = this.weapon, r = w.def.reload;
    this.reloadEmpty = w.ammo === 0;
    let dur;
    if (r.style === 'tube') {
      this.shells = Math.min(w.def.mag - w.ammo, w.reserve); this.shellsDone = 0;
      dur = r.start + this.shells * r.shell + r.end;
    } else { this.shells = 0; dur = this.reloadEmpty ? r.empty : r.tactical; }
    this._enter('reload', dur);
    this.burst = 0;
    this.hooks.onReload(this, this.reloadEmpty, dur, this.shells);
  }
  _endReload(cancelled) {
    const w = this.weapon;
    if (w.state !== 'reload') return;
    w.state = 'idle';
    if (!cancelled || this.shellsDone > 0) w.needCycle = false;
    this.hooks.onReloadEnd(this, cancelled);
  }
  _commitMag() {
    const w = this.weapon, d = w.def;
    const want = d.mag + (d.chamber && w.ammo > 0 ? 1 : 0) - w.ammo;
    const take = Math.min(want, w.reserve);
    w.ammo += take; w.reserve -= take; this.committed = true;
  }

  _weapon(dt) {
    const c = this.cmd, w = this.weapon, d = w.def;
    if (this.fireTimer > 0) this.fireTimer -= dt;
    // A press a moment too early (gun still cycling, still coming out of a sprint) counts once the gun is ready.
    const press = c.fire && !this.trigger;
    this.trigger = c.fire;
    this.pullT = press ? 0.2 : Math.max(0, this.pullT - dt);
    const pull = press || this.pullT > 0;
    if (this.frozen) { if (w.state === 'draw') { this.stateT += dt; if (this.stateT >= this.stateDur) w.state = 'idle'; } this.fireTimer = Math.max(0, this.fireTimer); return; }

    if (c.slot && c.slot !== this.slot) {
      if (w.state !== 'throw' && w.state !== 'melee') { this.equipSlot(c.slot); return; }
    }

    switch (w.state) {
      case 'draw':
        this.stateT += dt;
        if (this.stateT >= this.stateDur) w.state = 'idle';
        this.fireTimer = Math.max(0, this.fireTimer);
        return;
      case 'cycle':
        this.stateT += dt;
        if (this.stateT >= this.stateDur) { w.state = 'idle'; w.needCycle = false; }
        this.fireTimer = Math.max(0, this.fireTimer);
        return;
      case 'reload': this._reload(dt, press); return;
      case 'melee':
        this.stateT += dt;
        if (!this.meleeDone && this.stateT >= MELEE.hitAt) { this.meleeDone = true; this.hooks.onMeleeHit(this); }
        if (this.stateT >= this.stateDur) w.state = 'idle';
        return;
      case 'throw':
        this.stateT += dt;
        if (!this.throwDone && this.stateT >= this.stateDur * 0.62) {
          this.throwDone = true; this.throwable.count--; this.hooks.onThrowRelease(this, this.throwable.type);
        }
        if (this.stateT >= this.stateDur) w.state = 'idle';
        return;
      default:
    }

    if (this.mantle) return;
    if (c.melee) { this.meleeDone = false; this._enter('melee', MELEE.time); this.hooks.onMelee(this); return; }
    if (c.throwing && this.throwable.count > 0) {
      this.throwDone = false; this._enter('throw', 0.95); this.hooks.onThrow(this, this.throwable.type); return;
    }
    if (c.mode && !this.modeHeld && d.modes.length > 1) {
      w.modeIdx = (w.modeIdx + 1) % d.modes.length; w.mode = d.modes[w.modeIdx]; this.burst = 0; this.hooks.onMode(this);
    }
    this.modeHeld = c.mode;

    if (w.needCycle && w.ammo > 0) {
      this.cycleWait -= dt;
      if (this.cycleWait <= 0) { this._enter('cycle', d.cycleTime); this.hooks.onCycle(this, d.cycleTime); return; }
    }
    if (c.reload && this.canReload()) { this._startReload(); return; }

    // Firing. The timer carries its remainder so the cyclic rate is exact at any frame rate.
    let want = w.mode === 'auto' ? c.fire : pull;
    if (w.mode === 'burst') { if (pull && this.burst === 0) this.burst = 3; want = this.burst > 0; }
    if (this.sprint > 0.35) want = false;
    if (!want) { this.fireTimer = Math.max(0, this.fireTimer); return; }
    if (w.needCycle && w.ammo > 0) return;
    let guard = 0;
    while (this.fireTimer <= 0 && guard++ < 4) {
      if (w.ammo <= 0) {
        this.burst = 0; this.fireTimer = 0.18;
        if (pull) this.hooks.onDry(this);
        this.pullT = 0;
        return;
      }
      w.ammo--; this.pullT = 0;
      this.fireTimer += 60 / d.rpm;
      if (d.cycle) { w.needCycle = true; this.cycleWait = 0.14; }
      this.hooks.onShot(this);
      // The kick arrives after the round has left the barrel.
      // Held firmly a burst stays together; held loosely every further round throws it wider, always the same way round.
      const loose = 1 - this.brace(), run = w.mode === 'auto' ? clamp01((this.spray - 1) / 6) : 0;
      const k = DEG * (0.74 + 0.6 * loose) * (1 + 1.1 * run * loose);
      this.recoilP = Math.min(0.2, this.recoilP + d.recoil.pitch * 0.5 * k);
      this.recoilY = clamp(this.recoilY + d.recoil.yaw * 0.5 * k * (rng.range(-0.75, 0.75) + drift(w.id, this.spray) * run * (0.4 + 1.6 * loose)), -0.16, 0.16);
      this.spray = Math.min(40, this.spray + 1);
      if (this.burst > 0 && --this.burst === 0) { this.fireTimer += 0.09; break; }
      if (w.mode === 'semi') break;
    }
  }

  _reload(dt, pull) {
    const w = this.weapon, r = w.def.reload;
    this.stateT += dt;
    this.fireTimer = Math.max(0, this.fireTimer);
    if (r.style === 'tube') {
      const at = r.start + (this.shellsDone + 0.72) * r.shell;
      if (this.shellsDone < this.shells && this.stateT >= at) {
        this.shellsDone++; w.ammo++; w.reserve--; this.hooks.onShell(this);
        // A trigger pull stops the loading after the shell in hand.
      }
      if (pull && w.ammo > 0 && this.shellsDone > 0 && this.shellsDone < this.shells) { this._endReload(true); this._enter('cycle', 0.32); return; }
    } else if (!this.committed && this.stateT >= this.stateDur * 0.74) this._commitMag();
    if (this.stateT >= this.stateDur) this._endReload(false);
  }

  /**
   * How well the body holds the weapon, 0 (loose: from the hip, running, in the air) .. 1 (aimed, crouched, still).
   * Recoil of the aim, the camera and the drawn weapon all scale with it.
   */
  brace() {
    let b = 0.34 + 0.36 * this.ads + 0.2 * this.crouch - 0.3 * clamp01(this.speed2d() / 3.5) - 0.35 * this.sprint;
    if (this.ads > 0.5 && this.speed2d() < 0.3) b += 0.1;
    if (!this.body.grounded) b -= 0.4;
    b -= 0.18 * (1 - this.stamina) + (this.stun > 0 ? 0.25 : 0) + 0.08 * Math.abs(this.lean);
    return clamp01(b);
  }

  /** Cone half-angle (radians) added on top of where the barrel points. */
  spread() {
    const d = this.weapon.def;
    const hip = 1 - this.ads;
    // A shot pattern is wide anyway: unsteady hands move it, they do not make it much wider.
    const loose = d.pellets > 1 ? 0.4 : 1;
    let s = d.spread + (d.hip * 0.42 * hip + this.speed2d() * 0.14 * (0.35 + 0.65 * hip)) * loose;
    if (!this.body.grounded) s += 1.6;
    s *= 1 - 0.22 * this.crouch;
    return s * DEG;
  }

  /** Name and 0..1 progress of the visible action, for third-person animation and the network. */
  action() {
    const s = this.weapon.state;
    return s === 'idle' ? 'none' : s;
  }
  actionT() { return this.weapon.state === 'idle' ? 0 : clamp01(this.stateT / Math.max(0.01, this.stateDur)); }
}
