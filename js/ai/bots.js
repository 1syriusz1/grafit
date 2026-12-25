// Bot brains. A brain only ever writes actor.cmd: it plays through the same controls as a human.
//
// Three clocks keep it cheap: senses run at about 18 Hz, decisions at about 8 Hz (both staggered between
// bots), and only steering, aim and trigger run every frame. Path and cover searches share a budget of one
// each per frame across every bot in the same env.
//
// Aim is a pair of damped springs chasing a *perceived* target: late by the bot's latency, wrong by a slowly
// wandering tracking error, thrown off by hits and by recoil it only partly holds down.

import { clamp, clamp01, lerp, damp, wrapAngle, noise1, fbm1, rng, Spring, DEG } from '../core/math.js';
import { WEAPONS, THROWABLES } from '../weapons/defs.js';

const PATROL = 0, ENGAGE = 1, COVER = 2, PEEK = 3, HOLD = 4, SEARCH = 5, FLANK = 6;
export const STATE_NAMES = ['patrol', 'engage', 'cover', 'peek', 'hold', 'search', 'flank'];

/** Sideways travel of the head at full lean, metres. Must match the Actor. */
export const LEAN_OFFSET = 0.34;
/** Throw model the grenade arc is solved for: speed along the view plus an upward lift, from the eye. */
export const THROW_SPEED = 13.5, THROW_LIFT = 2.6;

const GRAVITY = 9.81;        // of a thrown item; env.throwGravity overrides it
const FORGET = 16;           // seconds until an old sighting stops mattering
const LIT = 0.6;             // this much light is as good as day (LightField.at)
const BEAM = 0.885;          // cosine of half a torch beam
const FLASH_LIFE = 0.13;     // seconds a muzzle flash lights up its surroundings
const EYE_STAND = 1.54;      // eye heights of the Actor
const EYE_CROUCH = 0.98;

// pref = comfortable distance, ads = aim down sights beyond this distance, run = eagerness to close in.
const CLASS = {
  pistol: { pref: 9, ads: 5, run: 0.1, hold: 0.2, tol: 1 },
  smg: { pref: 7, ads: 5, run: 0.6, hold: 0, tol: 1.15 },
  rifle: { pref: 13, ads: 4.5, run: 0.25, hold: 0.3, tol: 1 },
  shotgun: { pref: 4.5, ads: 6, run: 0.9, hold: 0.3, tol: 1.05 },
  marksman: { pref: 22, ads: 3.5, run: -0.3, hold: 1, tol: 0.8 },
  sniper: { pref: 26, ads: 2.5, run: -0.5, hold: 1.4, tol: 0.65 },
  lmg: { pref: 15, ads: 6, run: -0.1, hold: 0.8, tol: 1.2 },
};

// Automatic burst lengths [min, max] at close, middle and long range.
const BURST = {
  pistol: [5, 9, 3, 5, 2, 3], smg: [7, 14, 4, 7, 2, 4], rifle: [5, 11, 3, 5, 2, 4], shotgun: [2, 4, 1, 2, 1, 1],
  marksman: [1, 2, 1, 1, 1, 1], sniper: [1, 1, 1, 1, 1, 1], lmg: [12, 28, 6, 11, 3, 5],
};

const hit = { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, box: -1, mat: '', thickness: 0 };
const tip = { x: 0, z: 0, dx: 0, dz: 0 };
const spot = { x: 0, y: 0, z: 0, crouch: false, peek: false };

const bearingTo = (dx, dz) => Math.atan2(-dx, -dz);
const chance = (p) => rng.next() < p;

/** What one bot knows about one opponent. */
class Memory {
  constructor(actor) {
    this.actor = actor;
    this.x = 0; this.y = 0; this.z = 0;      // feet, last known
    this.vx = 0; this.vz = 0;
    this.pvx = 0; this.pvz = 0;              // perceived velocity, lags behind the real one
    this.t = -1e9;                           // when this position was learned (any source)
    this.seenT = -1e9;                       // when it was last seen with own eyes
    this.charge = 0; this.react = 0.3; this.lost = 0;
    this.aware = false; this.visible = false; this.head = false; this.body = false; this.smoke = false;
    this.dist = 1e9;
    this.conf = 0;
    this.eye = EYE_STAND;                    // eye height above the feet when last seen
  }
}

const sharedByEnv = new WeakMap();
function sharedState(env) {
  let s = sharedByEnv.get(env);
  if (!s) { s = { brains: [], time: -1, paths: 1, covers: 1, nadeT: -1e9, phase: 0 }; sharedByEnv.set(env, s); }
  return s;
}

export class BotBrain {
  constructor(actor, env, skill = 0.5) {
    this.actor = actor;
    this.env = env;
    this.shared = sharedState(env);
    const list = this.shared.brains;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].actor === actor || env.actors.indexOf(list[i].actor) < 0) list.splice(i, 1);
    }
    list.push(this);
    this.setSkill(skill);

    // Personality: two bots of the same skill should not play the same way.
    this.aggr = clamp01(0.5 + rng.gauss() * 0.2);
    this.patience = clamp01(0.5 + rng.gauss() * 0.22);
    this.cunning = clamp01(0.45 + rng.gauss() * 0.22);
    this.crouchy = clamp01(0.4 + rng.gauss() * 0.22);
    this.lane = rng.int(0, 11);
    this.seed = rng.range(0, 500);
    this.night = lerp(2.2, 3.8, skill);          // metres at which a figure can be made out in pitch darkness

    // An Actor with recoilP/recoilY kicks the barrel itself and the bot only pulls against it. Without those
    // fields the bot adds the recoil to its own aim.
    this.ownRecoil = actor.recoilP === undefined;
    this.pullP = 0; this.pullY = 0;

    this.yawS = new Spring(2, 0.9);
    this.pitchS = new Spring(2, 0.9);
    this.mems = [];
    this.path = [];
    this.poiSeen = null;
    this.now = 0;
    this.wasAlive = false;
    this.phase = (this.shared.phase = (this.shared.phase + 0.618) % 1);
    this.reset();
  }

  get skill() { return this._skill; }
  set skill(v) { this.setSkill(v); }

  setSkill(skill) {
    const s = (this._skill = clamp01(skill));
    // Most of the difference between a beginner and an average player is accuracy; between an average and a
    // very good one it is time.
    const e = Math.pow(s, 0.8);
    this.latency = lerp(0.17, 0.06, s);
    this.errAmp = lerp(3.1, 0.5, e) * DEG;
    this.aimFreq = lerp(1.35, 3.2, s);
    this.maxTurn = lerp(6, 12.5, s);
    this.comp = lerp(0.25, 0.84, s);
    this.headBias = lerp(0.03, 0.42, s);
  }

  get stateName() { return STATE_NAMES[this.state]; }

  dispose() {
    const l = this.shared.brains, i = l.indexOf(this);
    if (i >= 0) l.splice(i, 1);
  }

  /** Forget everything; called automatically on respawn. */
  reset() {
    const a = this.actor, b = a.body;
    if (this.env.time !== undefined) this.now = this.env.time;
    // The clock starts again with every match; a throw from the last one must not hold back this one.
    if (this.shared.nadeT > this.now) this.shared.nadeT = -1e9;
    this.yaw = a.yaw || 0; this.pitch = a.pitch || 0;
    this.yawS.set(this.yaw); this.pitchS.set(this.pitch);
    this.outYaw = this.yaw; this.outPitch = this.pitch;
    this.ex = b.x; this.ey = b.y + EYE_STAND; this.ez = b.z;
    this.kickP = 0; this.kickY = 0; this.climbP = 0; this.climbY = 0;
    this.acqY = 0; this.acqP = 0; this.flinch = 0; this.stress = 0; this.blind = 0; this.sawBlind = 0; this.pullP = this.pullY = 0;
    for (let i = 0; i < this.mems.length; i++) {
      const m = this.mems[i];
      m.t = m.seenT = -1e9; m.aware = m.visible = false; m.charge = 0; m.conf = 0;
    }
    this.target = null; this.contact = null;
    this.contactT = this.now; this.alertT = -1e9; this.hurtT = -1e9; this.targetT = -1e9;
    this.aimHead = false; this.aimRollT = 0;

    this.state = PATROL; this.stateT = 0; this.stateEnd = 0;
    this.tSense = this.phase * 0.055; this.tDecide = this.phase * 0.12; this.tShare = this.phase * 0.6;
    this.path.length = 0; this.pi = 0; this.needPath = false; this.pathFails = 0; this.repathT = 0;
    this.gx = b.x; this.gy = b.y; this.gz = b.z; this.sx = b.x; this.sz = b.z;
    this.avX = 0; this.avZ = 0; this.avR = 0;
    this.wx = 0; this.wz = 0; this.sprint = false; this.walk = false;
    this.arrived = true; this.pauseT = 0.2 + this.phase * 0.7;
    this.goT = this.now; this.second = false;
    this.holdOff = this.env.mode === 'waves' ? rng.range(0, 16) * (1.1 - this.skill) : 0;
    this.openT = (rng.range(2, 4) + this.aggr * 3) * (this.env.small ? 0.4 : 1); this.creep = false; this.opened = false; this.holdLow = false;
    this.hunchT = 0; this.nextHunch = this.env.mode === 'waves' ? rng.range(0.5, 5) : rng.range(0.8, 1.3); this.goalPoi = -1; this.searchLeft = 0;

    this.strafe = chance(0.5) ? 1 : -1; this.strafeT = 0; this.moveCheckT = 0; this.moveOk = true;
    this.crouchT = 0; this.stand = true;
    this.leanWant = 0; this.leanHold = 0; this.leanT = 0; this.side = chance(0.5) ? 1 : -1;
    this.lookYaw = this.yaw; this.lookPitch = 0; this.lookT = 0; this.preT = 0; this.preYaw = this.yaw; this.prePitch = 0;
    this.glanceYaw = 0; this.glanceT = 0; this.glanceGap = rng.range(1, 3);

    this.peekPhase = 0; this.peekT = 0; this.peekLeft = 0; this.peekSide = 1;
    this.inX = b.x; this.inZ = b.z; this.outX = b.x; this.outZ = b.z; this.peekTall = false;
    this.coverCrouch = false; this.wantCover = false; this.outT = -1e9;

    this.burst = 0; this.gapT = 0; this.pressT = 0; this.nextPress = 0; this.lastAmmo = -1; this.lastId = '';
    this.adsT = 0; this.laneOk = true; this.reloadAsk = 0; this.slotAsk = 0; this.slotT = 0; this.switchT = 0; this.primaryDry = -1e9; this.meleeT = 0;
    this.shotsAt = 0;
    this.torchT = this.now + this.phase * 0.5; this.dim = false; this.glare = 0; this.beamT = this.phase * 0.2;

    this.nade = 0; this.nadeTime = 0; this.nadeYaw = 0; this.nadePitch = 0; this.nadeT = this.now + rng.range(1.5, 5);
    this.nadeCount = 0; this.nadeType = '';

    this.stT = 0; this.stX = b.x; this.stZ = b.z; this.stuck = 0; this.unstickT = 0; this.unstickSide = 1; this.jumpT = 0; this.doorT = 0; this.doorN = 0;
    this.wpI = -1; this.wpBest = 0; this.wpT = 0; this.blocked = 0; this.blockX = 0; this.blockZ = 0; this.blockT = -1e9;
    this.bumpT = 0; this.sideT = 0; this.sideX = 0; this.sideZ = 0;
  }

  // ------------------------------------------------------------------------------------------ hooks

  _mem(actor) {
    const l = this.mems;
    for (let i = 0; i < l.length; i++) if (l[i].actor === actor) return l[i];
    const m = new Memory(actor);
    m.react = this._reaction();
    l.push(m);
    return m;
  }

  _reaction() { return clamp(lerp(0.58, 0.2, this.skill) * rng.range(0.85, 1.25), 0.18, 0.75); }

  /**
   * Something made a sound. loudness = the distance in metres at which it can just be heard in the open
   * (gunshot 60-70, suppressed 20, running steps 14, walking 4); walls shorten it. The bot works out for
   * itself whether it hears it. sourceActor may be null for sounds without an owner.
   */
  hear(x, y, z, loudness, sourceActor) {
    const a = this.actor;
    if (!a.alive || sourceActor === a) return;
    if (sourceActor && !this.env.isEnemy(a, sourceActor)) return;
    // Another storey counts double; the height of a body between the ears and somebody's feet does not count at all.
    const dx = x - this.ex, dy = Math.max(0, Math.abs(y - this.ey) - 1.5), dz = z - this.ez;
    const d = Math.sqrt(dx * dx + dy * dy * 4 + dz * dz);
    let radius = loudness;
    if (d > radius) return;
    if (!this.env.world.losClear(this.ex, this.ey, this.ez, x, y + 0.8, z)) radius *= 0.62;
    if (this.blind > 0.4) radius *= 0.4;
    if (d > radius) return;
    const err = 0.4 + d * lerp(0.17, 0.07, this.skill);
    if (!sourceActor) { if (!this.target) this._glanceAt(bearingTo(dx, dz), 0.8); return; }
    const m = this._mem(sourceActor);
    if (this.now - m.seenT < 0.7) return;
    m.x = x + rng.gauss() * err * 0.7; m.z = z + rng.gauss() * err * 0.7; m.y = y;
    m.vx = m.vz = 0; m.eye = EYE_STAND;
    m.t = this.now;
    m.conf = Math.max(0.35, 0.8 - d / 80);
    this.alertT = this.now;
    this.contactT = this.now;
  }

  /** A muzzle flash in the dark: if it was in view, the bot knows exactly where the shooter stood. */
  sawFlash(x, y, z, power, from) {
    const a = this.actor;
    if (!a.alive || this.blind > 0.2 || !this.env.isEnemy(a, from)) return;
    const dx = x - this.ex, dz = z - this.ez, d = Math.hypot(dx, dz);
    if (d > 12 + 60 * power || Math.abs(wrapAngle(bearingTo(dx, dz) - this.outYaw)) > 1.35) return;
    const m = this._mem(from);
    if (m.aware || !this.env.world.losClear(this.ex, this.ey, this.ez, x, y, z)) return;
    const err = 0.15 + d * lerp(0.06, 0.02, this.skill), b = from.body;
    m.x = b.x + rng.gauss() * err; m.y = b.y; m.z = b.z + rng.gauss() * err; m.vx = m.vz = 0; m.eye = from.eyeY() - b.y;
    m.t = this.now; m.conf = 0.95; m.charge = Math.max(m.charge, m.react * 0.5);
    this.alertT = this.contactT = this.now;
  }

  /** The bot was hit by fromActor (may be null for falls and explosions without an owner). */
  damaged(fromActor) {
    const s = this.skill;
    this.hurtT = this.now;
    this.alertT = this.now;
    this.flinch = 1;
    this.yawS.v += rng.sign() * rng.range(1, 3.2) * lerp(1.2, 0.7, s);
    this.pitchS.v += rng.range(-0.6, 2.4) * lerp(1.2, 0.7, s);
    if (this.burst > 2 && chance(0.4)) this.burst = 1;
    if (!fromActor || fromActor === this.actor || !this.env.isEnemy(this.actor, fromActor)) return;
    const m = this._mem(fromActor), b = fromActor.body;
    if (!m.aware) {
      // You know roughly where it came from, not exactly.
      const err = 0.5 + m.dist * 0.06;
      const d = Math.hypot(b.x - this.ex, b.z - this.ez);
      const e = Math.min(err, 0.5 + d * 0.1);
      m.x = b.x + rng.gauss() * e; m.y = b.y; m.z = b.z + rng.gauss() * e;
      m.vx = m.vz = 0;
      m.t = this.now; m.conf = 0.8;
      this.contactT = this.now;
    }
    if (this.actor.hp < lerp(52, 30, this.aggr) && chance(0.75)) this.wantCover = true;
    if (this.state === PEEK && this.peekPhase === 2 && chance(0.7)) this.peekT = Math.min(this.peekT, 0.08);
  }

  /** A flashbang went off in view, intensity 0..1. Not needed when the Actor sets its own `blind` time. */
  flashed(intensity) {
    this.blind = Math.max(this.blind, clamp01(intensity) * lerp(3, 2.1, this.skill));
    this.alertT = this.now;
    if (intensity > 0.45) { this.flinch = 1; this.wantCover = true; }
  }

  /** A bullet passed close by. */
  suppressed(amount = 0.3, from = null) {
    this.stress = Math.min(1, this.stress + amount * lerp(1.3, 0.6, this.skill));
    this.alertT = this.now;
    if (this.target || this.stress < 0.25) return;
    // Under fire from somebody unseen: get small, and behind something if this goes on.
    if (this.crouchT <= 0 && chance(this.crouchy * 0.35)) this.crouchT = rng.range(0.5, 1.2);
    if (this.stress > 0.5 && this.contact && chance(0.3 * (1 - this.aggr) + 0.05)) this.wantCover = true;
    if (from && !this._mem(from).aware) this.contactT = this.now;
  }

  // ------------------------------------------------------------------------------------------- think

  think(dt) {
    const a = this.actor, env = this.env, cmd = a.cmd, sh = this.shared;
    if (!(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    const now = env.time;
    this.now = now === undefined ? this.now + dt : now;
    if (sh.time !== this.now) { sh.time = this.now; sh.paths = 1; sh.covers = 1; }

    cmd.jump = false; cmd.fire = false; cmd.reload = false; cmd.melee = false; cmd.throwing = false; cmd.slot = 0;
    if (!a.alive) {
      cmd.mx = cmd.mz = 0; cmd.crouch = cmd.sprint = cmd.walk = cmd.ads = false; cmd.lean = 0;
      this.wasAlive = false;
      return;
    }
    if (!this.wasAlive) { this.wasAlive = true; this.reset(); }

    this.stateT += dt;
    this.blind = Math.max(0, this.blind - dt);
    if (a.blind > 0) {
      // The Actor keeps its own blindness (seconds left). A jump in it is a flash going off in our face.
      if (a.blind > this.sawBlind + 0.4) { this.flinch = 1; this.alertT = this.now; if (a.blind > 1.2) this.wantCover = true; }
      this.blind = Math.max(this.blind, a.blind - lerp(0.35, 0.7, this.skill));
    }
    this.sawBlind = a.blind || 0;
    this.flinch = damp(this.flinch, 0, lerp(3, 6, this.skill), dt);
    this.stress = damp(this.stress, 0, 0.9, dt);
    this.glare = damp(this.glare, 0, 2.5, dt);
    this._eye();
    this._countShots();

    this.tSense -= dt;
    if (this.tSense <= 0) { const step = 0.055; this.tSense = this.tSense < -step ? step : this.tSense + step; this._sense(Math.max(step, dt)); }
    this.tDecide -= dt;
    if (this.tDecide <= 0) { this.tDecide = 0.12; this._decide(); }
    this.tShare -= dt;
    if (this.tShare <= 0) { this.tShare = 0.6; this._share(); }

    this._move(dt);
    this._aim(dt);
    this._trigger(dt);
    this._output(dt);
  }

  _eye() {
    const a = this.actor, b = a.body, l = (a.lean || 0) * LEAN_OFFSET;
    this.ex = b.x + Math.cos(this.outYaw) * l;
    this.ez = b.z - Math.sin(this.outYaw) * l;
    this.ey = a.eyeY();
  }

  // ------------------------------------------------------------------------------------------ senses

  _sense(step) {
    const a = this.actor, env = this.env, acts = env.actors, world = env.world, fx = env.fx, now = this.now;
    const ex = this.ex, ey = this.ey, ez = this.ez;
    const half = now - this.alertT < 6 ? 1.3 : 1.08, dark = env.dark > 0;
    let best = null, bs = Infinity, con = null, cs = Infinity;
    if (dark) { this.beamT -= step; if (this.beamT <= 0) { this.beamT = 0.22; this._beams(half); } }

    for (let i = 0; i < acts.length; i++) {
      const o = acts[i];
      if (o === a || !env.isEnemy(a, o)) continue;
      const m = this._mem(o);
      if (!o.alive) { m.aware = m.visible = false; m.charge = 0; m.t = m.seenT = -1e9; m.conf = 0; continue; }
      const tb = o.body, ty = o.eyeY();
      const dx = tb.x - ex, dz = tb.z - ez;
      const d = Math.sqrt(dx * dx + dz * dz + (ty - ey) * (ty - ey));
      m.dist = d;
      const off = Math.abs(wrapAngle(bearingTo(dx, dz) - this.outYaw));
      let vis = false, hx0 = 0, hz0 = 0;
      m.smoke = false;
      if (this.blind <= 0 && (off < half || d < 1.3)) {
        const ol = (o.lean || 0) * LEAN_OFFSET;
        const hx = hx0 = tb.x + Math.cos(o.yaw) * ol, hz = hz0 = tb.z - Math.sin(o.yaw) * ol;
        const cy = tb.y + (ty - tb.y) * 0.7;
        m.head = world.losClear(ex, ey, ez, hx, ty, hz);
        m.body = world.losClear(ex, ey, ez, tb.x, cy, tb.z);
        if (m.head || m.body) {
          if (fx && fx.smokeBlocks && fx.smokeBlocks(ex, ey, ez, hx, ty, hz) > 0.45) m.smoke = true;
          else vis = true;
        }
      }
      let clear = 1;
      if (vis && dark) {
        // In the dark the eyes only reach as far as there is light on the other one.
        const reach = this._sight(o, hx0, ty, hz0, d);
        if (d > reach) vis = false; else clear = clamp((reach - d) / (reach * 0.45), 0.35, 1);
      }
      m.visible = vis;

      if (vis) {
        // Awareness fills up: slower at the edge of vision and far away, faster when expecting trouble.
        let rate = off > 0.7 ? 0.6 : 1;
        if (d > 28) rate *= 0.75;
        if (ty - tb.y < 1.2 && Math.abs(tb.vx) + Math.abs(tb.vz) < 0.6) rate *= 0.8;
        if (now - m.t < 4 && rate < 1) rate = Math.min(1, rate * 1.4);
        rate *= clear;
        m.charge += step * rate;
        m.lost = 0;
        if (!m.aware && m.charge >= m.react) { m.aware = true; m.pvx = tb.vx * 0.5; m.pvz = tb.vz * 0.5; }
      } else {
        m.charge = Math.max(0, m.charge - step * 2);
        if (m.aware) {
          m.lost += step;
          if (m.smoke || this.blind > 0 || m.lost > (dark ? 0.34 : 0.14)) { m.aware = false; m.charge = 0; m.react = this._reaction(); }
        }
      }

      if (m.aware) {
        if (vis) {
          m.x = tb.x; m.y = tb.y; m.z = tb.z; m.vx = tb.vx; m.vz = tb.vz;
          m.eye = ty - tb.y;
          m.t = m.seenT = now; m.conf = 1;
        }
        const s = d + off * 7 - (m === this.target ? 4 : 0) + (m.body ? 0 : 2);
        if (s < bs) { bs = s; best = m; }
      } else if (now - m.t < FORGET) {
        const s = (now - m.t) * 1.5 + d * 0.2 - m.conf * 3;
        if (s < cs) { cs = s; con = m; }
      }
    }

    if (best !== this.target) {
      if (best && (!this.target || now - this.targetT > 0.6)) this._acquire(best);
      this.target = best;
      this.burst = 0;
    }
    if (best) { this.targetT = now; this.contactT = now; this.alertT = now; this.laneOk = this._laneClear(best); }
    this.contact = best || con;
  }

  /**
   * How far away a figure whose head is at (x, y, z) can still be made out: by the light of the place, our own torch,
   * the torch it carries, somebody else's beam on it, or the flash of a shot.
   */
  _sight(o, x, y, z, d) {
    const env = this.env, a = this.actor, acts = env.actors;
    let l = env.light ? env.light.at(x, y - 0.4, z) : 1 - env.dark;
    if (l < LIT) {
      const k = 1 / Math.max(0.3, d), dx = (x - this.ex) * k, dy = (y - this.ey) * k, dz = (z - this.ez) * k;
      if (a.weapon.light) l += this._cone(a, dx, dy, dz) * clamp01(1.3 - d / 19);
      if (o.weapon.light) {
        const cp = Math.cos(o.pitch), f = Math.sin(o.yaw) * cp * dx - Math.sin(o.pitch) * dy + Math.cos(o.yaw) * cp * dz;
        // Straight into the lamp it is seen from anywhere, and it blinds; from the side only the glow round it shows.
        l += f > BEAM ? 1 : f > 0 ? 0.26 + 0.2 * f : 0.14;
        if (f > 0.93 && d < 15) this.glare = Math.max(this.glare, (1 - d / 16) * (a.weapon.light ? 0.6 : 1));
      }
      const fl = env.flashes;
      if (fl && l < LIT) for (let i = 0; i < fl.length; i += 5) {
        if (this.now - fl[i + 3] > FLASH_LIFE) continue;
        if (fl[i + 4] < 0.12) continue;                                                     // a suppressor leaves nothing to see by
        const r = 9 * fl[i + 4], q = Math.hypot(fl[i] - x, fl[i + 1] - y, fl[i + 2] - z);
        if (q < r) l += (1 - q / r) * 1.2;
      }
      if (l < LIT) for (let i = 0; i < acts.length; i++) {
        const q = acts[i];
        if (q === a || q === o || !q.alive || !q.weapon.light) continue;
        const qx = x - q.body.x, qy = y - 0.35 - q.eyeY(), qz = z - q.body.z, r = Math.hypot(qx, qy, qz);
        if (r > 20 || r < 0.3 || this._cone(q, qx / r, qy / r, qz / r) < 0.3) continue;
        if (env.world.losClear(q.body.x, q.eyeY(), q.body.z, x, y - 0.35, z)) l += clamp01(1.25 - r / 19);
      }
    }
    return this.night + 70 * Math.pow(Math.min(1, l / LIT), 1.6);
  }

  /** 0..1: how well the torch of `q` covers a unit direction. */
  _cone(q, dx, dy, dz) {
    const cp = Math.cos(q.pitch), f = -Math.sin(q.yaw) * cp * dx + Math.sin(q.pitch) * dy - Math.cos(q.yaw) * cp * dz;
    return clamp01((f - BEAM + 0.02) / 0.07);
  }

  /** A strange patch of light on a wall: somebody with a torch is about to come round that corner. */
  _beams(half) {
    const env = this.env, a = this.actor, acts = env.actors, now = this.now;
    if (this.blind > 0) return;
    for (let i = 0; i < acts.length; i++) {
      const o = acts[i], q = o.beam;
      if (o === a || !o.alive || !q || !q.on || !env.isEnemy(a, o)) continue;
      const m = this._mem(o);
      if (m.aware || now - m.t < 1) continue;
      const dx = q.x - this.ex, dz = q.z - this.ez, d = Math.hypot(dx, dz);
      if (d > 26 || Math.abs(wrapAngle(bearingTo(dx, dz) - this.outYaw)) > half) continue;
      if (env.light && env.light.at(q.x, q.y, q.z) > LIT) continue;                        // washed out by the lamps
      if (!env.world.losClear(this.ex, this.ey, this.ez, q.x, q.y, q.z)) continue;
      // The patch says where the beam ends; the way back along it is a guess that gets better with experience.
      const b = o.body, err = 1 + q.d * lerp(0.22, 0.09, this.skill);
      m.x = b.x + rng.gauss() * err; m.y = b.y; m.z = b.z + rng.gauss() * err; m.vx = m.vz = 0; m.eye = EYE_STAND;
      m.t = now; m.conf = 0.55;
      this.alertT = this.contactT = now;
      if (!this.target) this._glanceAt(bearingTo(dx, dz), 0.9);
      if (a.torch && !this.target && chance(this.cunning * 0.8)) this._setTorch(false, rng.range(1.5, 4));
    }
  }

  _setTorch(on, hold) {
    this.torchT = this.now + hold;
    if (this.actor.setTorch && this.actor.torch !== on) this.actor.setTorch(on);
  }

  /** Light shows the way and shows the owner. Beginners leave it burning; the others know when to stand in the dark. */
  _torchCare(t, c, age) {
    const env = this.env, a = this.actor, now = this.now;
    if (!(env.dark > 0)) { this.dim = false; if (a.torch) this._setTorch(false, 2); return; }
    const here = env.light ? env.light.at(this.ex, this.ey - 0.4, this.ez) : 0;
    this.dim = here < 0.3 && !a.weapon.light;
    if (t) {
      // Somebody in the open who shines himself, or stands in the light, can be fought from the dark.
      if (now < this.torchT) return;
      const given = t.actor.weapon.light || (env.light && env.light.at(t.x, t.y + 1, t.z) > LIT);
      this._setTorch(!given || chance(0.75 - this.cunning * 0.6), rng.range(0.7, 1.6));
      return;
    }
    if (now < this.torchT) return;
    const sly = this.cunning * clamp01(this.skill * 1.5 + 0.1);
    let p = 0.97 - sly * 0.3;
    if (here > 0.5) p = 0.12;
    else if (this.state === HOLD || (this.state === PATROL && this.arrived && this.pauseT > 1) || this._waiting()) p = 0.55 - sly * 0.55;
    else if ((this.state === COVER && this.arrived) || this.state === PEEK) p = 0.4 - sly * 0.35;
    else if (c && age < 6) p = 0.85 - sly * 0.7;
    const on = chance(p);
    this._setTorch(on, on ? rng.range(2.5, 7) : rng.range(1.4, 3.8));
  }

  /** The first look at a new target always lands beside it. */
  _acquire(m) {
    const k = lerp(8, 1.7, Math.sqrt(this.skill)) * DEG * (0.6 + 0.4 * clamp01(m.dist / 10));
    this.acqY = rng.sign() * rng.range(0.45, 1) * k;
    this.acqP = rng.gauss() * 0.45 * k;
    this.aimHead = chance(this.headBias * (m.dist < 16 ? 1 : 0.5));
    this.aimRollT = rng.range(0.7, 1.8);
    this.gapT = Math.max(this.gapT, 0);
    this.crouchT = m.dist > 7 && chance(this.crouchy * 0.55) ? rng.range(0.6, 1.8) : 0;
  }

  /** No team mate close to the line of fire (also a little behind the target). */
  _laneClear(m) {
    const env = this.env, a = this.actor, acts = env.actors;
    let dx = m.actor.body.x - this.ex, dz = m.actor.body.z - this.ez;
    const d = Math.hypot(dx, dz) || 1;
    dx /= d; dz /= d;
    for (let i = 0; i < acts.length; i++) {
      const o = acts[i];
      if (o === a || o === m.actor || !o.alive || env.isEnemy(a, o)) continue;
      if (Math.abs(o.body.y - a.body.y) > 2.2) continue;
      const ox = o.body.x - this.ex, oz = o.body.z - this.ez;
      const t = ox * dx + oz * dz;
      if (t < 0.1 || t > d + 2.5) continue;
      if (Math.abs(ox * dz - oz * dx) < 0.42 + t * 0.025) return false;
    }
    return true;
  }

  /** Call-outs: team mates pass on what they see, late and imprecise. */
  _share() {
    const env = this.env, a = this.actor, list = this.shared.brains, now = this.now;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b === this || !b.actor.alive || env.isEnemy(a, b.actor)) continue;
      for (let k = 0; k < b.mems.length; k++) {
        const s = b.mems[k];
        if (!s.aware || !s.actor.alive || !env.isEnemy(a, s.actor)) continue;
        const m = this._mem(s.actor);
        if (now - m.t < 0.8) continue;
        m.x = s.x + rng.gauss() * 0.9; m.y = s.y; m.z = s.z + rng.gauss() * 0.9;
        m.vx = m.vz = 0; m.eye = s.eye;
        m.t = now - 0.5; m.conf = 0.6;
        this.contactT = now;
      }
    }
  }

  // --------------------------------------------------------------------------------------- decisions

  _set(state, end = 0) {
    this.state = state; this.stateT = 0; this.stateEnd = end;
    this.avR = 0;
    this.leanWant = 0;
  }

  _goTo(x, y, z) {
    this.gx = x; this.gy = y; this.gz = z;
    this.needPath = true; this.arrived = false; this.repathT = 0;
  }

  _cls() { return CLASS[this.actor.weapon.def.cls] || CLASS.rifle; }

  /** Distance beyond which this gun is not worth a fair exchange (shotguns, mostly). */
  _reach() {
    const d = this.actor.weapon.def;
    return d.cls === 'shotgun' ? lerp(d.range[0], d.range[1], 0.15) : d.range[1];
  }

  _decide() {
    const a = this.actor, w = a.weapon, def = w.def, now = this.now;
    const t = this.target, c = this.contact;
    const cls = this._cls();
    const age = c ? now - c.t : 1e9;

    this._weaponCare(t, age);
    this._torchCare(t, c, age);
    if (this.nade > 0) return;
    if (this.env.mode === 'waves') this._rank(t);

    if (t) {
      const empty = w.ammo <= 0 || w.state === 'reload';
      const bothDry = w.ammo <= 0 && w.reserve <= 0 && w.state !== 'reload';
      const outranged = t.dist > this._reach() && now > this.outT;
      if (outranged) this.outT = now + 4;
      if ((this.wantCover || outranged || (empty && !bothDry && t.dist > 3.5)) && this.state !== COVER) {
        if (this._seekCover(t)) return;
      }
      if (this.state === COVER && !this.arrived) return;
      if (this.state === PEEK && this.peekPhase === 2) return;
      if (this.state !== ENGAGE && !(this.state === COVER && empty)) this._set(ENGAGE);
      return;
    }

    switch (this.state) {
      case ENGAGE: {
        if (now - this.targetT < 0.25) return;
        if (!c || age > FORGET) { this._set(PATROL); this.arrived = true; return; }
        if (this.wantCover && this._seekCover(c)) return;
        if (this._considerThrow(c, age)) return;
        this._reactToLoss(c, cls);
        return;
      }
      case COVER: {
        if (!this.arrived) {
          if (this.stateT > 6) this._set(HOLD, 1);
          return;
        }
        if (w.state === 'reload' || (w.ammo < def.mag * 0.4 && w.reserve > 0 && this.stateT < 7)) return;
        if (this.stateT < this.stateEnd) return;
        this.wantCover = false;
        if (c && age < 9) {
          if (this._considerThrow(c, age)) return;
          if (c.dist > this._reach() || chance(0.3 + this.cunning * 0.35)) this._flank(c); else if (!this._planPeek(c)) this._search(c);
        } else this._set(PATROL);
        return;
      }
      case PEEK: {
        if (!c || age > 10 || this.peekLeft <= 0) {
          if (c && age <= 10) { if (chance(0.35 + this.cunning * 0.3)) this._flank(c); else this._search(c); } else this._set(PATROL);
        } else if (this.peekPhase === 4) this._considerThrow(c, age);
        return;
      }
      case HOLD: {
        if (c && this.wantCover && this._seekCover(c)) return;
        if (this.stateT < this.stateEnd) return;
        if (c && age < 12) { if (this._considerThrow(c, age)) return; if (chance(0.3)) this._flank(c); else this._search(c); } else this._set(PATROL);
        return;
      }
      case SEARCH:
      case FLANK: {
        if (c && this.wantCover && now - this.hurtT < 1 && this._seekCover(c)) return;
        if (!c) { if (this.searchLeft <= 0 || this.arrived) this._nextSearch(null); return; }
        // Somebody new, or the old one heard elsewhere: go there instead.
        const moved = Math.hypot(c.x - this.sx, c.z - this.sz);
        if (moved > 2.5 && this.repathT > 0.9 && age < 3) { this._search(c); return; }
        const near = Math.hypot(c.x - this.ex, c.z - this.ez);
        const looked = near < 7 && age > 1.2 && this.env.world.losClear(this.ex, this.ey, this.ez, c.x, c.y + 1.2, c.z);
        if (this.arrived || (looked && near < 3.5)) { c.t = -1e9; this._nextSearch(c); } else if (looked && this.stateT > 1) c.conf = 0.1;
        else if (age < 6 && this.stateT > 0.8) this._considerThrow(c, age);
        return;
      }
      default: {
        // PATROL: something was heard, seen by a friend or felt.
        if (!c || age > FORGET || this._waiting()) return;
        if (this.wantCover && this._seekCover(c)) return;
        if (this._considerThrow(c, age)) return;
        const d = Math.hypot(c.x - this.ex, c.z - this.ez);
        if (now - this.hurtT < 0.6 && chance(0.4) && this._seekCover(c)) return;
        if (chance(clamp01(cls.hold * 0.45 + this.patience * 0.3 - this.aggr * 0.25)) && d < 25) this._hold(c);
        else if (chance(this.cunning * 0.35)) this._flank(c); else this._search(c);
      }
    }
  }

  /** A crowd does not fire as one: only the closest few press the same person, the rest shoot less and worse. */
  _rank(t) {
    this.second = false;
    if (!t) return;
    const list = this.shared.brains, room = 1 + Math.floor(this.skill * 4);
    let before = 0;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b !== this && b.actor.alive && b.target && b.target.actor === t.actor && b.target.dist < t.dist) before++;
    }
    this.second = before >= room;
  }

  _reactToLoss(c, cls) {
    const hp = clamp01(this.actor.hp / 100), d = c.dist;
    const wave = this.env.mode === 'waves' ? 0.8 : 0;
    const hold = this.patience * 0.7 + cls.hold * 0.8 + (1 - hp) * 0.5;
    const peek = d > this._reach() ? 0.05 : 0.7 + this.skill * 0.6;
    const push = Math.max(0.05, this.aggr * 0.9 * hp + cls.run + wave + (d < 7 ? 0.3 : 0));
    const flank = this.cunning * 0.7 + (d > 10 ? 0.25 : 0);
    let r = rng.next() * (hold + peek + push + flank);
    if ((r -= peek) < 0 && this._planPeek(c)) return;
    if ((r -= hold) < 0) { this._hold(c); return; }
    if ((r -= flank) < 0) { this._flank(c); return; }
    this._search(c);
  }

  _hold(c) {
    const k = this._cls().hold;
    this._set(HOLD, rng.range(0.9, 2.2) + k * rng.range(0.4, 2) + this.patience * 0.8);
    this.crouchT = chance(this.crouchy * 0.7) ? this.stateEnd : 0;
    this.sx = c.x; this.sz = c.z;
  }

  _search(c) {
    this._set(SEARCH);
    this.sx = c.x; this.sz = c.z;
    const lead = clamp(this.now - c.t, 0, 1.2) + 0.4;
    this._goTo(c.x + c.vx * lead, c.y, c.z + c.vz * lead);
    this.searchLeft = rng.int(1, 3);
  }

  /** Same destination, but the direct way is made expensive: the path comes in from another side. */
  _flank(c) {
    this._search(c);
    this.state = FLANK;
    const d = Math.hypot(c.x - this.ex, c.z - this.ez);
    this.avX = lerp(this.ex, c.x, 0.55); this.avZ = lerp(this.ez, c.z, 0.55);
    this.avR = clamp(d * 0.5, 2.5, 9);
  }

  _nextSearch(c) {
    if (this.searchLeft-- <= 0) { this._set(PATROL); this.arrived = true; this.pauseT = rng.range(0.3, 1.1); return; }
    const x = c ? c.x + c.vx * 1.5 : this.ex, z = c ? c.z + c.vz * 1.5 : this.ez;
    this.state = SEARCH; this.avR = 0;
    this.pauseT = rng.range(0.25, 0.9);
    if (this.env.nav.randomNear(x, this.actor.body.y, z, 7, rng, spot)) {
      this.sx = spot.x; this.sz = spot.z;
      this._goTo(spot.x, spot.y, spot.z);
    }
  }

  _seekCover(m) {
    const sh = this.shared;
    if (sh.covers <= 0) return false;
    sh.covers--;
    const b = this.actor.body;
    if (!this.env.nav.coverPoint(b.x, b.y, b.z, m.x, m.y + m.eye, m.z, 13, spot)) { this.wantCover = false; return false; }
    this._set(COVER, rng.range(0.4, 1.3) + (this.actor.hp < 45 ? rng.range(0.4, 1.6) : 0));
    this.coverCrouch = spot.crouch;
    this.sx = m.x; this.sz = m.z;
    this._goTo(spot.x, spot.y, spot.z);
    return true;
  }

  /**
   * Finds how to expose as little as possible: lean from where we stand, else one or two side steps plus a
   * lean, else stand up from behind low cover. The side is whichever opens the line of sight first.
   */
  _planPeek(c) {
    const world = this.env.world, b = this.actor.body;
    const tx = c.x, ty = c.y + 1.45, tz = c.z;
    const yaw = bearingTo(tx - b.x, tz - b.z);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const eye = b.y + EYE_STAND;
    if (world.losClear(b.x, eye, b.z, tx, ty, tz)) {
      if (world.losClear(b.x, b.y + EYE_CROUCH, b.z, tx, ty, tz)) return false;
      this._startPeek(0, b.x, b.z, true);      // low cover: duck and stand
      return true;
    }
    for (let k = 0; k <= 5; k++) {
      const s = k * 0.3;
      for (let n = 0; n < 2; n++) {
        const side = n ? -this.side : this.side;
        const x = b.x + rx * side * s, z = b.z + rz * side * s;
        if (s > 0 && (world.standAt(x, b.y, z, 0.29, 1.7) === -Infinity
          || world.standAt(b.x + rx * side * s * 0.5, b.y, b.z + rz * side * s * 0.5, 0.29, 1.7) === -Infinity)) continue;
        const l = side * LEAN_OFFSET;
        if (world.losClear(x + rx * l, eye - 0.04, z + rz * l, tx, ty, tz)) { this._startPeek(side, x, z, false); return true; }
      }
    }
    return false;
  }

  _startPeek(side, x, z, tall) {
    const b = this.actor.body;
    this._set(PEEK);
    this.peekSide = side; this.peekTall = tall;
    this.inX = b.x; this.inZ = b.z; this.outX = x; this.outZ = z;
    this.peekPhase = 4; this.peekT = rng.range(0.15, 0.7);
    this.peekLeft = rng.int(1, 2) + (chance(this.patience) ? 1 : 0);
  }

  // ----------------------------------------------------------------------------------- weapon care

  _weaponCare(t, age) {
    const a = this.actor, w = a.weapon, def = w.def, now = this.now;
    const calm = !t && now - this.hurtT > 1.2;
    this.reloadAsk = 0;
    if (w.state === 'reload' || w.state === 'draw' || this.nade > 0) return;
    const fill = w.ammo / Math.max(1, def.mag);
    const primary = def.slot === 1;

    if (w.ammo <= 0 && w.reserve <= 0) {
      // Nothing left in this gun: use the other one, at the very end the pencil.
      if (primary) this.primaryDry = 1e9;
      if (now > this.switchT) { this.switchT = now + 1.4; this._useSlot(primary ? 2 : this.primaryDry > now ? 0 : 1); }
      return;
    }
    if (w.ammo <= 0) {
      if (t && t.dist < 9 && primary && now > this.switchT && chance(0.4 + this.skill * 0.5)) {
        this.switchT = now + 2.5; this._useSlot(2);         // a sidearm is faster than a reload
      } else this.reloadAsk = 1;
      return;
    }
    if (!primary && this.primaryDry < now && calm && age > 2.2 && now > this.switchT) { this.switchT = now + 2; this._useSlot(1); return; }
    if (w.reserve <= 0 || !calm) return;
    if ((fill < 0.35 && age > 1) || (fill < 0.7 && age > 3.5) || (fill < 0.95 && age > 8) || (this.state === COVER && this.arrived && fill < 0.75)) this.reloadAsk = 1;
  }

  /** Asks for a weapon slot until it is in hand, for at most half a second. */
  _useSlot(slot) { this.slotAsk = slot; this.slotT = this.now + 0.5; }

  _countShots() {
    const w = this.actor.weapon, def = w.def;
    if (w.id !== this.lastId) { this.lastId = w.id; this.lastAmmo = w.ammo; this.burst = 0; this.adsT = 0; return; }
    let n = this.lastAmmo - w.ammo;
    this.lastAmmo = w.ammo;
    if (n <= 0) return;
    if (n > 4) n = 4;
    this.shotsAt += n;
    const r = def.recoil;
    for (let i = 0; i < n; i++) {
      const p = r.pitch * DEG, y = r.yaw * DEG;
      // The visible jump comes back by itself; the climb has to be pulled down, and nobody does it perfectly.
      this.kickP += p * 0.5 * rng.range(0.8, 1.2);
      this.kickY += y * 0.5 * rng.gauss() * 0.8;
      this.climbP += p * r.climb * (1 - this.comp * rng.range(0.75, 1.15));
      this.climbY += y * r.climb * (1 - this.comp * 0.7) * (0.35 * noise1(this.now * 1.7 + this.seed, 4) + rng.gauss() * 0.5);
    }
    if (this.burst > 0) {
      this.burst -= n;
      if (this.burst <= 0) {
        this.burst = 0;
        const d = this.target ? this.target.dist : 12;
        this.gapT = (d < 8 ? rng.range(0.08, 0.22) : d < 20 ? rng.range(0.18, 0.42) : rng.range(0.32, 0.7)) * lerp(3.2, 0.8, Math.sqrt(this.skill)) * lerp(1.3, 0.92, this._hold01());
        if (this.second) this.gapT += rng.range(0.5, 1.4);
      }
    }
  }

  /** How firmly the weapon sits in the hands right now, 0..1. */
  _hold01() { return this.actor.brace ? this.actor.brace() : 0.75; }

  // --------------------------------------------------------------------------------------- grenades

  _considerThrow(c, age) {
    const a = this.actor, th = a.throwable, now = this.now;
    if (!th || !(th.count > 0) || now < this.nadeT || now - this.shared.nadeT < 1.8 || this.blind > 0) return false;
    if (a.weapon.state !== 'idle' || age < 0.5 || age > 7) return false;
    const info = THROWABLES[th.type];
    if (!info) return false;
    let tx = c.x + c.vx * 0.5, ty = c.y, tz = c.z + c.vz * 0.5;
    const d = Math.hypot(tx - this.ex, tz - this.ez);
    let p = 0.18 + this.skill * 0.35 + this.cunning * 0.2;
    if (th.type === 'frag') {
      if (d < 6.5 || d > 24 || c.conf < 0.4) return false;
    } else if (th.type === 'flash') {
      if (d < 4 || d > 18) return false;
    } else {
      // Smoke is for leaving: it goes between us and them, when hurt or badly out-ranged.
      if (d < 6 || !(a.hp < 45 || (d > 18 && this._cls().pref < 12))) return false;
      p += 0.25;
      const k = clamp(d * 0.4, 3, 7) / d;
      tx = lerp(this.ex, tx, k); tz = lerp(this.ez, tz, k); ty = a.body.y;
    }
    this.nadeT = now + 1;          // think again in a second if the dice or the arc say no
    if (!chance(p)) return false;
    if (th.type !== 'smoke') {
      const acts = this.env.actors;
      for (let i = 0; i < acts.length; i++) {
        const o = acts[i];
        if (o !== a && o.alive && !this.env.isEnemy(a, o) && Math.hypot(o.body.x - tx, o.body.z - tz) < info.radius + 0.5) return false;
      }
    }
    if (!this._solveArc(tx, ty + 0.1, tz)) return false;
    this.nade = 1; this.nadeTime = 0; this.nadeType = th.type; this.nadeCount = th.count;
    this.nadeT = now + rng.range(9, 16);
    this.shared.nadeT = now;
    return true;
  }

  /** How far above (+) or below (-) a point `d` away and `dy` up the arc passes for a given pitch. */
  _arcMiss(pitch, d, dy, g) {
    const t = d / (THROW_SPEED * Math.cos(pitch));
    return (THROW_SPEED * Math.sin(pitch) + THROW_LIFT) * t - 0.5 * g * t * t - dy;
  }

  /** Launch angles for a lob onto the target, flat arc first, high arc if something is in the way. */
  _solveArc(tx, ty, tz) {
    const g = this.env.throwGravity || GRAVITY;
    const dx = tx - this.ex, dz = tz - this.ez, dy = ty - this.ey;
    const d = Math.hypot(dx, dz);
    if (d < 1) return false;
    let low = -0.9, miss = this._arcMiss(low, d, dy, g);
    for (let p = -0.8; p <= 1.25; p += 0.1) {
      const m = this._arcMiss(p, d, dy, g);
      if (m * miss <= 0) {
        // Crossing between two samples: close in on it, then see whether the way is free.
        let a = low, b = p;
        const rising = m > miss;
        for (let i = 0; i < 12; i++) { const c = (a + b) / 2; if (this._arcMiss(c, d, dy, g) > 0 === rising) b = c; else a = c; }
        if (this._arcFree((a + b) / 2, dx / d, dz / d, d, g)) {
          const e = lerp(3.5, 1, this.skill) * DEG;
          this.nadeYaw = bearingTo(dx, dz) + rng.gauss() * e;
          this.nadePitch = (a + b) / 2 + rng.gauss() * e;
          return true;
        }
      }
      low = p; miss = m;
    }
    return false;
  }

  _arcFree(pitch, ux, uz, d, g) {
    const vh = THROW_SPEED * Math.cos(pitch), vv = THROW_SPEED * Math.sin(pitch) + THROW_LIFT, T = d / vh;
    let px = this.ex, py = this.ey, pz = this.ez;
    for (let i = 1; i <= 8; i++) {
      const t = (T * i * 0.94) / 8;
      const qx = this.ex + ux * vh * t, qz = this.ez + uz * vh * t, qy = this.ey + vv * t - 0.5 * g * t * t;
      const lx = qx - px, ly = qy - py, lz = qz - pz, l = Math.hypot(lx, ly, lz);
      if (l > 1e-6 && this.env.world.raycast(px, py, pz, lx / l, ly / l, lz / l, l, hit, 'walk')) return false;
      px = qx; py = qy; pz = qz;
    }
    return true;
  }

  // ---------------------------------------------------------------------------------------- movement

  _tryPath() {
    const sh = this.shared, nav = this.env.nav, b = this.actor.body;
    if (sh.paths <= 0) return;
    sh.paths--;
    if (this.now < this.blockT) nav.setAvoid(this.blockX, this.blockZ, 1.3, 14);
    else if (this.avR > 0) nav.setAvoid(this.avX, this.avZ, this.avR, 2.5);
    const ok = nav.findPath(b.x, b.y, b.z, this.gx, this.gy, this.gz, this.path);
    nav.clearAvoid();
    this.needPath = false;
    this.pi = 0;
    this.repathT = 0;
    this.wpI = -1;
    if (!ok || !this.path.length) {
      this.arrived = true;
      if (!ok && ++this.pathFails > 3) { this.pathFails = 0; this._set(PATROL); }
    } else this.pathFails = 0;
  }

  /** Steers along the path; sets the wish direction and `arrived`. */
  _follow(dt) {
    if (this.needPath) this._tryPath();
    const p = this.path, b = this.actor.body;
    this.wx = this.wz = 0;
    if (this.needPath || this.arrived) return;
    while (this.pi < p.length) {
      const w = p[this.pi], dx = w.x - b.x, dz = w.z - b.z;
      const d2 = dx * dx + dz * dz;
      const last = this.pi === p.length - 1;
      let pass = d2 < (last ? 0.09 : 0.1) && Math.abs(w.y - b.y) < 1;
      if (!pass && !last && d2 < 0.36 && Math.abs(w.y - b.y) < 1) {
        const n = p[this.pi + 1];
        pass = (n.x - w.x) * dx + (n.z - w.z) * dz < 0;      // already beyond this corner
      }
      if (!pass) {
        const d = Math.sqrt(d2);
        this.wx = dx / d; this.wz = dz / d;
        if (d > 3 && this.repathT > 2 && this.pi > 0) {
          // Pushed off the route (blast, fall, team mate): ask for a new one.
          const q = p[this.pi - 1], ex = w.x - q.x, ez = w.z - q.z, l = Math.hypot(ex, ez) || 1;
          if (Math.abs((b.x - q.x) * ez - (b.z - q.z) * ex) / l > 1.6) this.needPath = true;
        }
        this._progress(dt, d);
        return;
      }
      this.pi++;
    }
    this.arrived = true;
  }

  /** Watches the distance to the next corner: no progress means something the grid does not know is there. */
  _progress(dt, d) {
    if (this.wpI !== this.pi || d < this.wpBest - 0.25) { this.wpI = this.pi; this.wpBest = d; this.wpT = 0; if (this.pi > 0) this.blocked = 0; return; }
    this.wpT += dt;
    if (this.wpT < 1.8) return;
    this.wpT = 0; this.wpBest = d;
    const b = this.actor.body;
    if (++this.blocked > 3) { this.blocked = 0; this.arrived = true; return; }     // give up on this goal
    this.blockX = b.x + this.wx * 0.7; this.blockZ = b.z + this.wz * 0.7;
    this.blockT = this.now + 5;
    this.needPath = true;
  }

  /** Can the body take two short steps in this direction? */
  _open(dx, dz) {
    const b = this.actor.body, w = this.env.world;
    const y = w.standAt(b.x + dx * 0.25, b.y, b.z + dz * 0.25, 0.27, b.height, 0.42, 0.5);
    return y > -Infinity && w.standAt(b.x + dx * 0.55, y, b.z + dz * 0.55, 0.27, b.height, 0.42, 0.5) > -Infinity;
  }

  /** Walked into something: go around it on the side that is open and closer to where we are heading. */
  _sidestep(dt) {
    const b = this.actor.body;
    if (this.sideT > 0) {
      this.sideT -= dt;
      this.wx = this.sideX; this.wz = this.sideZ;
      return;
    }
    if (!b.hitWall || this.wx * b.vx + this.wz * b.vz > 0.8 || Math.hypot(this.wx, this.wz) < 0.5) { this.bumpT = 0; return; }
    this.bumpT += dt;
    if (this.bumpT < 0.12) return;
    this.bumpT = 0;
    for (let k = 1; k <= 3; k++) {
      const c = Math.cos(k * 0.52), s = Math.sin(k * 0.52);
      for (let n = 0; n < 2; n++) {
        const q = (n ? -s : s) * this.side;
        const x = this.wx * c - this.wz * q, z = this.wx * q + this.wz * c;
        if (this._open(x, z)) { this.sideX = x; this.sideZ = z; this.sideT = 0.1 + k * 0.09; return; }
      }
    }
    this.side = -this.side;
  }

  _move(dt) {
    const a = this.actor, t = this.target, c = this.contact, now = this.now;
    this.repathT += dt;
    this.sprint = this.walk = false;
    this.stand = true;
    if (this.crouchT > 0) { this.crouchT -= dt; this.stand = false; }

    if (a.frozen) {
      // Waiting for the round to start: look around, plan nothing, count nothing as being stuck.
      this.wx = this.wz = 0; this.stT = 0; this.wpT = 0; this.contactT = this.hunchT = this.goT = now;
      return;
    }
    if (this.nade > 0) { this.wx = this.wz = 0; this._throwStep(dt); this.stT = 0; return; }

    switch (this.state) {
      case ENGAGE: this._moveEngage(dt, t || c); break;
      case COVER: {
        this._follow(dt);
        this._sidestep(dt);
        const watch = t && a.weapon.ammo > 0 && a.weapon.state === 'idle';
        if (this.arrived) this.stand = !(this.coverCrouch || (this.crouchy > 0.35 && a.weapon.state === 'reload'));
        else { this.sprint = !watch; this.crouchT = 0; this.stand = true; }
        break;
      }
      case PEEK: this._movePeek(dt); break;
      case HOLD: this.wx = this.wz = 0; break;
      case SEARCH:
      case FLANK: {
        if (this.arrived && this.pauseT > 0) { this.pauseT -= dt; this.wx = this.wz = 0; break; }
        this._follow(dt);
        this._sidestep(dt);
        const d = c ? Math.hypot(c.x - this.ex, c.z - this.ez) : 6;
        const far = this.state === FLANK ? 6 : 11;
        this.sprint = d > far && now - this.targetT > 1.5 && (this.aggr > 0.35 || d > 18);
        this.walk = !this.sprint && d < 8 && this.aggr < 0.72 && this.env.mode !== 'waves';
        break;
      }
      default: this._movePatrol(dt);
    }
    // Nobody runs blind, but only somebody who senses an opponent near tiptoes; otherwise people in the dark can be heard.
    if (this.dim && !t) { this.sprint = false; if (this.env.mode !== 'waves') this.walk = now - this.alertT < 4 && this.aggr < 0.55; }
    this._avoidOthers();
    this._doors();
    this._unstick(dt);
  }

  /**
   * Paths lead through doors as if they were not there. Here the hand goes to the handle: a leaf in the way is opened (softly by
   * whoever is sneaking), one that is moving is waited for, and one that stands open across the route is walked round or shut.
   */
  _doors() {
    const D = this.env.doors, l = Math.hypot(this.wx, this.wz);
    if (!D || l < 0.3) return;
    const w = this.env.world, b = this.actor.body, x = this.wx / l, z = this.wz / l;
    let box = -1;
    for (let k = -1; k <= 1 && box < 0; k++) box = w._trace(b.x - z * 0.2 * k, b.y + 0.9, b.z + x * 0.2 * k, x, 0, z, 0.95, 8, false);
    if (box < 0) return;
    const i = w.doorOf.get(box), a = Math.abs(D.ang[i]);
    if (D.moving[i]) { this.wx *= 0.2; this.wz *= 0.2; this.stT = this.wpT = this.bumpT = 0; return; }
    if (a < 60) {
      if (this.now < this.doorT) return;
      this.doorT = this.now + 1.2;
      // The way somebody pushes is away from him; if that did not work the last time, it is pulled.
      let deg = D.away(i, b.x, b.z); if (++this.doorN > 2 && D.lim(i, -deg) > 60) { deg = -Math.sign(deg) * D.lim(i, -deg); this.doorN = 0; }
      this.env.useDoor(this.actor, i, this.walk || this.actor.sneak, deg);
      this.stT = this.wpT = 0;
      return;
    }
    D.tip(i, box, tip);
    const tx = tip.x + tip.dx * 0.42 - b.x, tz = tip.z + tip.dz * 0.42 - b.z, d = Math.hypot(tx, tz);
    if (d > 0.1 && this._open(tx / d, tz / d)) { this.wx = this.sideX = tx / d; this.wz = this.sideZ = tz / d; this.sideT = Math.max(this.sideT, 0.12); this.doorN = 0; } else if (this.now >= this.doorT) { this.doorT = this.now + 1.2; this.env.useDoor(this.actor, i, this.walk, 0); }
  }

  /** One life per round: people move as if every corner could be the last one. */
  _tense() { return this.env.mode === 'duel' || this.env.mode === 'teams'; }

  /** Waves come in one after another: a bot that has not been touched yet stays put until its turn. */
  _waiting() { return this.holdOff > 0 && this.now - this.goT < this.holdOff && this.hurtT < this.goT; }

  /** Metres to the next real turn of the route, up to `max`. */
  _cornerAhead(max) {
    const p = this.path, b = this.actor.body;
    let x = b.x, z = b.z, s = 0, ux = 0, uz = 0;
    for (let i = this.pi; i < p.length; i++) {
      const dx = p[i].x - x, dz = p[i].z - z, d = Math.hypot(dx, dz);
      if (d < 0.05) continue;
      if (i > this.pi && s > 0 && (dx * ux + dz * uz) / d < 0.75) return s;
      ux = dx / d; uz = dz / d; s += d; x = p[i].x; z = p[i].z;
      if (s > max) break;
    }
    return max;
  }

  _movePatrol(dt) {
    if (this._waiting()) { this.wx = this.wz = 0; return; }
    const tense = this._tense(), t = this.now - this.goT, late = t > 50;
    if (this.arrived) {
      this.wx = this.wz = 0;
      this.pauseT -= dt;
      if (this.pauseT > 0) { if (this.holdLow) this.stand = false; return; }
      this._pickPatrol();
      const first = !this.opened;
      this.opened = true;
      if (tense && !late && chance((first ? 0.55 : 0.3) + this.patience * 0.55)) {
        // Hold the angle for a while: watch, listen, often from a crouch.
        this.pauseT = rng.range(1.4, first ? 7 : 5) * (0.55 + this.patience) * (this.env.small ? 1.5 : 1);
        this.holdLow = chance(this.crouchy * 0.6);
      } else { this.pauseT = chance(0.45) ? rng.range(0.15, 0.5) : rng.range(0.6, 2.2) * (0.5 + this.patience); this.holdLow = false; }
    }
    this._follow(dt);
    this._sidestep(dt);
    const p = this.path;
    let left = 0;
    if (this.pi < p.length) left = Math.hypot(p[this.pi].x - this.ex, p[this.pi].z - this.ez);
    const quiet = this.now - this.alertT > 5;
    const more = p.length - this.pi > 1;
    const keen = noise1(this.now * 0.21 + this.seed, 2);
    this.sprint = quiet && (left > 4.5 || (more && left > 2.4)) && keen < 0.1 + this.aggr * 0.5;
    this.walk = !quiet && this.aggr < 0.6;
    if (tense && t > this.openT) {
      // After the opening rush to a first position nobody runs into the unknown any more.
      if (keen > this.aggr - 0.75 || !late) this.sprint = this.sprint && keen < this.aggr - 0.75;
      const c = this._cornerAhead(3);
      this.creep = this.creep ? c < 2.8 : c < 2 + this.patience * 0.6;
      this.walk = !this.sprint && !late && (this.creep ? this.aggr < 0.42 : noise1(this.now * 0.13 + this.seed, 7) < (this.env.small ? 0.1 : -0.15) - this.aggr);
    }
  }

  _pickPatrol() {
    const env = this.env, nav = env.nav, acts = env.actors, a = this.actor, now = this.now;
    this._set(PATROL);
    // Nobody around for a while: follow a hunch. It points at the area of an opponent, never at the opponent.
    const wait = (env.mode === 'waves' ? 2 : now - this.goT > 50 ? 5 : 12) * this.nextHunch;
    if (now - Math.max(this.contactT, this.hunchT) > wait) {
      let n = 0, pick = null;
      for (let i = 0; i < acts.length; i++) {
        const o = acts[i];
        if (o !== a && o.alive && env.isEnemy(a, o) && chance(1 / ++n)) pick = o;
      }
      if (pick) {
        this.hunchT = now; this.nextHunch = env.mode === 'waves' ? rng.range(1, 4.5) : rng.range(0.7, 1.3);
        const off = (now - this.goT > 65 ? 0.6 : 1) * lerp(8, 4.5, this.skill), b = pick.body;
        if (nav.randomNear(b.x + rng.gauss() * off * 0.5, b.y, b.z + rng.gauss() * off * 0.5, off, rng, spot)) { this._goTo(spot.x, spot.y, spot.z); return; }
      }
    }
    const pois = env.pois;
    if (pois && pois.length > 1) {
      if (!this.poiSeen || this.poiSeen.length !== pois.length) this.poiSeen = new Float64Array(pois.length).fill(-60);
      const list = this.shared.brains;
      let best = -1, bs = Infinity;
      for (let i = 0; i < pois.length; i++) {
        if (i === this.goalPoi) continue;
        const p = pois[i];
        const d = Math.hypot(p.x - this.ex, p.z - this.ez) + Math.abs(p.y - a.body.y) * 1.5;
        // The first move of a round is to a good spot close by, not across the whole map.
        let s = Math.abs(d - (this.opened || !this._tense() ? 12 : this.env.small ? 5 : 8)) * (this.opened ? 0.35 : 1) - Math.min(60, now - this.poiSeen[i]) * 0.3 + rng.range(0, 9);
        for (let k = 0; k < list.length; k++) {
          const o = list[k];
          if (o === this || !o.actor.alive || env.isEnemy(a, o.actor)) continue;
          if (Math.hypot(o.gx - p.x, o.gz - p.z) < 6) s += 9;
          if (Math.hypot(o.ex - p.x, o.ez - p.z) < 5) s += 5;
        }
        if (s < bs) { bs = s; best = i; }
      }
      if (best >= 0) {
        this.goalPoi = best; this.poiSeen[best] = now;
        const p = pois[best];
        if (nav.randomNear(p.x, p.y, p.z, 1.2, rng, spot)) { this._goTo(spot.x, spot.y, spot.z); return; }
      }
    }
    if (nav.randomPoint(rng, spot)) this._goTo(spot.x, spot.y, spot.z);
  }

  /** Close fights: strafe with an uneven rhythm, plant the feet for long shots, keep a comfortable range. */
  _moveEngage(dt, m) {
    if (!m) { this.wx = this.wz = 0; return; }
    const a = this.actor, b = a.body, cls = this._cls(), w = a.weapon;
    const dx = m.x - b.x, dz = m.z - b.z, d = Math.hypot(dx, dz) || 1;
    const fx = dx / d, fz = dz / d;
    const pref = w.ammo <= 0 && w.reserve <= 0 ? 0.9 : cls.pref;

    if (d > Math.max(pref * 1.7, pref + 4) && cls.run + this.aggr > 0.55) {
      // Too far for this gun: close in along a real path instead of running into furniture.
      if (this.arrived || this.repathT > 1.1) this._goTo(m.x, m.y, m.z);
      this._follow(dt);
      this._sidestep(dt);
      this.wx += -fz * this.strafe * 0.35; this.wz += fx * this.strafe * 0.35;
      this._flipStrafe(dt, d);
      return;
    }
    this._flipStrafe(dt, d);
    let along = d > pref * 1.35 ? 0.6 * (0.4 + this.aggr) : d < pref * 0.5 ? -0.55 : 0.18 * noise1(this.now * 0.8 + this.seed, 6);
    if (pref < 1) along = 1;
    let side = this.strafe;
    if (this.crouchT > 0 && d > 6) { side = 0; along *= 0.3; }
    if (d > 13 && this.burst > 0) { side *= 0.15; along = 0; }
    // An automatic is only worth its rounds from firm feet: whoever knows that stops for the burst.
    else if (d > 7 && this.burst > 1 && this.skill > 0.45) { side *= 0.35; along *= 0.4; }
    let wx = fx * along - fz * side, wz = fz * along + fx * side;

    this.moveCheckT -= dt;
    if (this.moveCheckT <= 0) {
      this.moveCheckT = 0.09;
      const l = Math.hypot(wx, wz);
      if (l > 0.05) {
        const k = 0.6 / l;
        this.moveOk = this.env.world.standAt(b.x + wx * k, b.y, b.z + wz * k, 0.28, 1.2, 0.42, 0.5) > -Infinity;
        if (!this.moveOk && this.strafe !== 0) { this.strafe = -this.strafe; this.strafeT = rng.range(0.3, 0.8); }
      } else this.moveOk = true;
    }
    if (!this.moveOk) { wx = 0; wz = 0; }
    this.wx = wx; this.wz = wz;
  }

  _flipStrafe(dt, d) {
    this.strafeT -= dt;
    if (this.strafeT > 0) return;
    const still = d > 18 ? 0.5 : d > 10 ? 0.25 : 0.1;
    if (chance(still)) { this.strafe = 0; this.strafeT = rng.range(0.25, 0.7); return; }
    this.strafe = this.strafe === 0 ? rng.sign() : chance(0.75) ? -this.strafe : this.strafe;
    this.strafeT = rng.range(0.3, 1.05) * lerp(1.25, 0.95, this.skill);
  }

  _movePeek(dt) {
    const b = this.actor.body;
    this.peekT -= dt;
    // Phases: 4 waiting behind the edge, 1 stepping out, 2 exposed, 3 stepping back.
    let tx = this.inX, tz = this.inZ;
    if (this.peekPhase === 4) {
      this.stand = !this.peekTall && !(this.crouchy > 0.6);
      if (this.peekT <= 0 && this.actor.weapon.state !== 'reload') { this.peekPhase = 1; this.peekT = 0.9; }
    } else if (this.peekPhase === 1 || this.peekPhase === 2) {
      tx = this.outX; tz = this.outZ;
      this.leanWant = this.peekSide; this.leanHold = 0.2;
      if (this.peekPhase === 1 && (this.peekT <= 0 || Math.hypot(tx - b.x, tz - b.z) < 0.12)) {
        this.peekPhase = 2; this.peekT = rng.range(0.45, 1.15) + this.patience * 0.4;
      } else if (this.peekPhase === 2) {
        if (this.target && this.actor.weapon.ammo > 0 && this.peekT < 0.25 && this.now - this.hurtT > 0.6 && this.stateT < 9 && this.actor.hp > 30) this.peekT = 0.25;
        if (this.peekT <= 0) { this.peekPhase = 3; this.peekT = 0.8; this.peekLeft--; }
      }
    } else if (this.peekPhase === 3) {
      if (this.peekT <= 0 || Math.hypot(tx - b.x, tz - b.z) < 0.12) { this.peekPhase = 4; this.peekT = rng.range(0.35, 1.3); }
    }
    const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
    if (d > 0.05) { const k = clamp(d / 0.3, 0.25, 1) / d; this.wx = dx * k; this.wz = dz * k; } else this.wx = this.wz = 0;
  }

  /** People do not walk into each other: pass on the right, keep some distance from the team. */
  _avoidOthers() {
    const a = this.actor, b = a.body, acts = this.env.actors;
    const wl = Math.hypot(this.wx, this.wz);
    let px = 0, pz = 0;
    for (let i = 0; i < acts.length; i++) {
      const o = acts[i];
      if (o === a || !o.alive) continue;
      const dx = b.x - o.body.x, dz = b.z - o.body.z, d2 = dx * dx + dz * dz;
      if (d2 > 2.25 || d2 < 1e-6 || Math.abs(b.y - o.body.y) > 1.2 || this.env.isEnemy(a, o)) continue;
      const d = Math.sqrt(d2), k = (1.5 - d) / 1.5;
      px += (dx / d) * k * 0.55; pz += (dz / d) * k * 0.55;
      if (wl > 0.1 && -(dx * this.wx + dz * this.wz) > 0) { px += -this.wz * k * 1.1; pz += this.wx * k * 1.1; }
    }
    if (px !== 0 || pz !== 0) {
      if (wl < 0.1 && px * px + pz * pz < 0.06) return;
      this.wx += px; this.wz += pz;
    }
  }

  _unstick(dt) {
    const b = this.actor.body;
    if (this.unstickT > 0) {
      this.unstickT -= dt;
      const c = Math.cos(1.25 * this.unstickSide), s = Math.sin(1.25 * this.unstickSide), x = this.wx, z = this.wz;
      this.wx = x * c - z * s; this.wz = x * s + z * c;
      if (this.jumpT > 0) { this.jumpT -= dt; if (this.jumpT <= 0) this.actor.cmd.jump = true; }
    }
    if (Math.hypot(this.wx, this.wz) < 0.35 || this.state === ENGAGE && this.arrived || this.state === PEEK) {
      this.stT = 0; this.stX = b.x; this.stZ = b.z;
      return;
    }
    this.stT += dt;
    if (this.stT < 0.5) return;
    const moved = Math.hypot(b.x - this.stX, b.z - this.stZ);
    this.stT = 0; this.stX = b.x; this.stZ = b.z;
    if (moved > 0.28) { if (this.stuck > 0) this.stuck--; return; }
    this.stuck++;
    this.unstickSide = rng.sign();
    this.unstickT = rng.range(0.25, 0.45);
    if (this.stuck === 2) this.jumpT = 0.1;
    else if (this.stuck === 3) this.needPath = true;
    else if (this.stuck > 4) {
      // This way does not work. Go somewhere else and forget the plan.
      this.stuck = 0;
      this._set(PATROL);
      if (this.env.nav.randomNear(b.x, b.y, b.z, 6, rng, spot)) this._goTo(spot.x, spot.y, spot.z);
    }
  }

  _throwStep(dt) {
    const a = this.actor, th = a.throwable;
    this.nadeTime += dt;
    if (this.nade === 1) {
      // Turn and raise the arm first; drop the idea when somebody shows up.
      if (this.target && this.target.dist < 14) { this.nade = 0; this.nadeT = this.now + 3; return; }
      const e = Math.abs(wrapAngle(this.nadeYaw - this.outYaw)) + Math.abs(this.nadePitch - this.outPitch);
      if (e < 0.06 || this.nadeTime > 1.2) { this.nade = 2; this.nadeTime = 0; }
    } else if (this.nade === 2) {
      a.cmd.throwing = this.nadeTime < 0.45;
      const gone = !th || th.count < this.nadeCount;
      if (gone || this.nadeTime > 1.6) {
        this.nade = 3; this.nadeTime = 0;
        if (!gone) this.nadeT = this.now + 20;
      }
    } else {
      // After a flash: look away until it pops, then push. Otherwise carry on.
      const flash = this.nadeType === 'flash';
      if (this.nadeTime > (flash ? 1.5 : 0.35)) {
        this.nade = 0;
        const c = this.contact;
        if (c && flash) this._search(c); else if (c) this._hold(c); else this._set(PATROL);
      }
    }
  }

  // --------------------------------------------------------------------------------------------- aim

  _glanceAt(yaw, time) { this.glanceYaw = yaw; this.glanceT = time; }

  _aim(dt) {
    const a = this.actor, t = this.target, now = this.now;
    this.acqY = damp(this.acqY, 0, lerp(2, 4.2, this.skill), dt);
    this.acqP = damp(this.acqP, 0, lerp(2, 4.2, this.skill), dt);
    let yaw, pitch, freq, zeta, cap = this.maxTurn;

    if (this.nade === 1 || this.nade === 2) {
      yaw = this.nadeYaw; pitch = this.nadePitch; freq = 1.9; zeta = 1;
    } else if (this.nade === 3 && this.nadeType === 'flash') {
      yaw = this.nadeYaw + 2.2 * this.side; pitch = -0.35; freq = 1.7; zeta = 1;
    } else if (t && this.blind <= 0) {
      const o = t.actor, tb = o.body, s = this.skill, k = 1 - Math.exp(-lerp(4.5, 10, s) * dt);
      t.pvx += (tb.vx - t.pvx) * k; t.pvz += (tb.vz - t.pvz) * k;
      // The bot sees where the target was a moment ago and extrapolates with the speed it believes in.
      const fly = t.dist / a.weapon.def.velocity;
      const lat = this.latency;
      const px = tb.x - tb.vx * lat + t.pvx * (lat + fly), pz = tb.z - tb.vz * lat + t.pvz * (lat + fly);
      this.aimRollT -= dt;
      if (this.aimRollT <= 0) { this.aimRollT = rng.range(0.7, 1.8); this.aimHead = chance(this.headBias * (t.dist < 16 ? 1 : 0.5)); }
      const eye = o.eyeY();
      const head = (this.aimHead && t.head) || !t.body;
      const ol = head ? (o.lean || 0) * LEAN_OFFSET : 0;
      const qx = px + Math.cos(o.yaw) * ol, qz = pz - Math.sin(o.yaw) * ol;
      const py = head ? eye + 0.03 : tb.y + (eye - tb.y) * 0.72;
      const dx = qx - this.ex, dy = py - this.ey, dz = qz - this.ez, flat = Math.hypot(dx, dz) || 1e-3;
      // Tracking error: grows with how fast the target crosses, with own movement, pain and stress.
      const cross = Math.abs((tb.vx - a.body.vx) * dz - (tb.vz - a.body.vz) * dx) / (flat * flat);
      const own = Math.hypot(a.body.vx, a.body.vz);
      const amp = this.errAmp * (0.55 + 0.55 * Math.min(2, cross) + 0.09 * own + this.flinch * 1.2 + this.stress * 0.9) * (a.cmd.ads ? 0.85 : 1.2) * (this.second ? 1.6 : 1) * (1 + 1.1 * this.glare);
      yaw = bearingTo(dx, dz) + this.acqY + fbm1(now * 1.15 + this.seed, this.lane) * amp * 1.5;
      pitch = Math.atan2(dy, flat) + this.acqP + fbm1(now * 1.05 + this.seed + 40, this.lane + 1) * amp * 1.1;
      freq = this.aimFreq; zeta = lerp(0.72, 0.86, s);
    } else {
      this._look(dt);
      yaw = this.lookYaw; pitch = this.lookPitch;
      const urgent = now - this.alertT < 1.2;
      freq = urgent ? lerp(1.6, 2.3, this.skill) : now - this.alertT < 8 ? 1.5 : 1.05;
      zeta = 0.95;
      cap = urgent ? cap * 0.8 : 5;
      yaw += fbm1(now * 0.5 + this.seed, this.lane) * 0.035;
      pitch += fbm1(now * 0.45 + this.seed + 9, this.lane + 2) * 0.02;
    }

    const ys = this.yawS, ps = this.pitchS;
    ys.freq = freq; ys.zeta = zeta; ps.freq = freq; ps.zeta = zeta;
    const from = ys.x;
    ys.step(dt, from + wrapAngle(yaw - from));
    const lim = cap * dt;
    if (ys.x - from > lim) { ys.x = from + lim; ys.v = Math.min(ys.v, cap); } else if (from - ys.x > lim) { ys.x = from - lim; ys.v = Math.max(ys.v, -cap); }
    ps.step(dt, clamp(pitch, -1.35, 1.35));

    // Recoil: a jump that settles by itself plus a climb that is pulled down with some delay.
    const rec = a.weapon.def.recoil.rec;
    this.kickP = damp(this.kickP, 0, rec * 1.9, dt); this.kickY = damp(this.kickY, 0, rec * 1.9, dt);
    const pull = lerp(2.2, 5.5, this.skill);
    this.climbP = damp(this.climbP, 0, pull, dt); this.climbY = damp(this.climbY, 0, pull, dt);
    if (this.ownRecoil) {
      this.outYaw = ys.x + this.kickY + this.climbY;
      this.outPitch = clamp(ps.x + this.kickP + this.climbP, -1.5, 1.5);
    } else {
      // The Actor kicks the barrel; hands pull it back, a little late and never completely.
      const k = 1 - Math.exp(-lerp(6, 15, this.skill) * dt);
      const comp = this.comp * lerp(0.72, 1.06, this._hold01());
      this.pullP += (a.recoilP * comp - this.pullP) * k;
      this.pullY += (a.recoilY * comp * 0.6 - this.pullY) * k;
      this.outYaw = ys.x - this.pullY;
      this.outPitch = clamp(ps.x - this.pullP, -1.5, 1.5);
    }
  }

  /** Where to look without a target: known danger, the next corner of the route, or around. */
  _look(dt) {
    const c = this.contact, now = this.now, b = this.actor.body;
    const age = c ? now - c.t : 1e9;
    this.glanceT -= dt;

    if (this.blind > 0) {
      this.lookYaw = this.yawS.x + noise1(now * 2 + this.seed, 3) * 0.6; this.lookPitch = -0.25;
      return;
    }

    const moving = !this.arrived && !this.needPath && this.pi < this.path.length;
    let danger = c && age < 9 && this.state !== PATROL;
    if (danger && this.sprint) danger = false;
    if (danger && moving && this.state !== COVER) {
      // On the move keep the route in view unless the threat lies ahead or close.
      const rel = Math.abs(wrapAngle(bearingTo(c.x - b.x, c.z - b.z) - bearingTo(this.wx, this.wz)));
      if (rel > 1.9 && c.dist > 7) danger = false;
    }
    if (danger) {
      this.preT -= dt;
      if (this.preT <= 0) { this.preT = 0.2; this._preaim(c.x, c.y + Math.max(1.1, c.eye * 0.92), c.z); }
      this.lookYaw = this.preYaw; this.lookPitch = this.prePitch;
      return;
    }
    if (this.glanceT > 0 && !this.sprint) { this.lookYaw = this.glanceYaw; this.lookPitch = 0; return; }

    if (moving) {
      // A point a few steps ahead on the route: the view swings into corners before the feet do.
      let left = this.sprint ? 3.2 : 3.8, x = b.x, y = b.y, z = b.z;
      for (let i = this.pi; i < this.path.length; i++) {
        const p = this.path[i], dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
        if (d >= left) { const k = left / d; x += dx * k; z += dz * k; y += (p.y - y) * k; left = 0; break; }
        left -= d; x = p.x; y = p.y; z = p.z;
      }
      const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz);
      if (d > 0.4) {
        this.lookYaw = bearingTo(dx, dz);
        this.lookPitch = clamp(Math.atan2(y + 1.5 - this.ey, Math.max(1.5, d)), -0.6, 0.6);
      }
      this.glanceGap -= dt;
      if (this.glanceGap <= 0) { this.glanceGap = rng.range(1.6, 4.5); this._openView(this.lookYaw, 1.35); this.glanceT = rng.range(0.35, 0.7); }
    } else {
      this.glanceGap -= dt * 2.2;
      if (this.glanceGap <= 0) { this.glanceGap = rng.range(1.2, 2.6); this._openView(this.yawS.x, 2.6); this.glanceT = 2; }
    }
  }

  /** Picks the direction with the longest free view within +-range of a heading. */
  _openView(yaw, range) {
    let best = yaw, bs = -1;
    for (let i = 0; i < 5; i++) {
      const y = yaw + rng.range(-range, range);
      this.env.world.raycast(this.ex, this.ey, this.ez, -Math.sin(y), 0, -Math.cos(y), 22, hit, 'sight');
      const s = hit.t * rng.range(0.7, 1.3);
      if (s > bs) { bs = s; best = y; }
    }
    this.glanceYaw = best;
  }

  /**
   * Pre-aim: if a wall hides the place where the enemy should be, aim at the opening closest to that line
   * (door frame, corner, window) - the spot where he will appear, not at the plaster in front of him.
   */
  _preaim(x, y, z) {
    const world = this.env.world;
    const dx = x - this.ex, dy = y - this.ey, dz = z - this.ez, d = Math.hypot(dx, dz) || 1e-3;
    const base = bearingTo(dx, dz), pit = Math.atan2(dy, d);
    this.preYaw = base; this.prePitch = clamp(pit, -0.9, 0.9);
    const cp = Math.cos(pit), sp = Math.sin(pit);
    if (!world.raycast(this.ex, this.ey, this.ez, -Math.sin(base) * cp, sp, -Math.cos(base) * cp, d, hit, 'sight')) return;
    const wall = hit.t;
    const need = Math.min(d * 0.8, wall + 2.2);
    for (let k = 1; k <= 7; k++) {
      for (let n = 0; n < 2; n++) {
        const yaw = base + (n ? -k : k) * 0.085 * this.side;
        world.raycast(this.ex, this.ey, this.ez, -Math.sin(yaw) * cp, sp, -Math.cos(yaw) * cp, d, hit, 'sight');
        if (hit.t >= need) { this.preYaw = yaw; return; }
      }
    }
  }

  // ----------------------------------------------------------------------------------------- trigger

  _trigger(dt) {
    const a = this.actor, w = a.weapon, def = w.def, t = this.target, cmd = a.cmd, now = this.now;
    const cls = this._cls();
    this.gapT -= dt;
    this.meleeT -= dt;

    const near = t ? t.dist : this.contact && now - this.contact.t < 5 ? this.contact.dist : 1e9;
    const still = this.state === HOLD || (this.state === PEEK && this.peekPhase !== 4) || (this.state === SEARCH && this.walk);
    const ads = this.nade === 0 && this.blind <= 0 && !this.sprint && w.state !== 'reload' && near > cls.ads && (t !== null || (still && near < 60));
    this.adsT = ads ? this.adsT + dt : 0;
    cmd.ads = ads;

    if (this.pressT > 0) { this.pressT -= dt; cmd.fire = w.ammo > 0; return; }
    if (!t || this.nade > 0 || this.blind > 0) { this.burst = 0; return; }

    if (t.dist < 1.55 && this.meleeT <= 0 && t.body && (w.ammo <= 0 || w.state !== 'idle' || chance(0.02))) {
      const off = Math.abs(wrapAngle(bearingTo(t.actor.body.x - this.ex, t.actor.body.z - this.ez) - this.outYaw));
      if (off < 0.45) { cmd.melee = true; this.meleeT = rng.range(0.75, 1.1); return; }
    }
    const ready = w.state === 'idle' || (w.state === 'reload' && def.reload.style === 'tube' && w.ammo > 0 && t.dist < 12);
    if (!ready || w.ammo <= 0) { this.burst = 0; return; }

    // Error between where the gun points right now and the real target.
    const o = t.actor, tb = o.body, eye = o.eyeY();
    const head = !t.body || (this.aimHead && t.head);
    const cy = head ? eye + 0.03 : tb.y + (eye - tb.y) * 0.72;
    const dx = tb.x - this.ex, dz = tb.z - this.ez, flat = Math.hypot(dx, dz) || 1e-3;
    const gunY = this.outYaw + (this.ownRecoil ? 0 : a.recoilY), gunP = this.outPitch + (this.ownRecoil ? 0 : a.recoilP);
    const ey = Math.abs(wrapAngle(bearingTo(dx, dz) - gunY));
    const ep = Math.abs(Math.atan2(cy - this.ey, flat) - gunP);
    const size = Math.atan2(head ? 0.13 : 0.23, t.dist);
    const err = Math.hypot(ey, ep * (head ? 1 : 0.6));
    const tol = (size * lerp(1.75, 1.15, this.skill) + 0.35 * DEG) * cls.tol * (def.cycle ? 0.7 : 1);   // a wasted round costs a whole cycle
    // Never through smoke or a friend, and only for a blink after the target slipped behind something.
    const clear = this.laneOk && t.dist < this._reach() * 1.3 && !t.smoke && (t.visible || t.lost < (this.env.dark > 0 ? 0.3 : 0.12));
    const up = a.ads !== undefined ? a.ads : clamp01(this.adsT / def.ads);
    const settled = near <= cls.ads || up > (t.dist > 12 ? 0.9 : 0.55);

    if (w.mode === 'auto') {
      if (this.burst <= 0) {
        if (this.gapT > 0 || err > tol || !clear || !settled) return;
        const tab = BURST[def.cls] || BURST.rifle, i = t.dist < 8 ? 0 : t.dist < 20 ? 2 : 4;
        // Beginners let go of the trigger early and need a while to find the target again.
        // On the move or from the hip the rounds go anywhere after the third one, so good shooters keep it short.
        const firm = lerp(1, lerp(0.45, 1.2, this._hold01()), i ? 0.4 + 0.6 * this.skill : 0.35);
        this.burst = Math.max(tab[i] > 1 ? 2 : 1, Math.round(rng.range(tab[i], tab[i + 1]) * lerp(0.4, 1.1, this.skill) * firm));
      }
      if (err > tol * 2.4 || !clear) { this.burst = 0; this.gapT = 0.1; return; }
      cmd.fire = true;
      return;
    }
    // One press, one shot (or one mechanical burst). The rhythm follows range, recoil and nerves.
    if (now < this.nextPress || err > tol || !clear || !settled) return;
    this.pressT = 0.05;
    cmd.fire = true;
    const human = lerp(0.52, 0.13, Math.sqrt(this.skill)) * (1 + clamp01((t.dist - 6) / 26) * 1.3) * (w.mode === 'burst' ? 1.7 : 1);
    this.nextPress = now + Math.max(60 / def.rpm, human) * rng.range(0.9, 1.35) + 0.05;
  }

  // ------------------------------------------------------------------------------------------ output

  _output(dt) {
    const a = this.actor, b = a.body, cmd = a.cmd, w = a.weapon, world = this.env.world;
    const yaw = this.outYaw;

    // --- lean: hold a chosen side for a moment, test sides only while something is expected
    this.leanT -= dt;
    this.leanHold -= dt;
    if (this.leanT <= 0 && this.state !== PEEK) { this.leanT = 0.11; this._chooseLean(world); }
    cmd.lean = this.sprint || this.nade > 0 ? 0 : this.leanWant;

    // --- stance: low passages on the route force a crouch, a low ceiling keeps it
    let low = !this.stand;
    if (this.pi < this.path.length && !this.arrived) {
      const p = this.path[this.pi];
      if (p.crouch && Math.hypot(p.x - b.x, p.z - b.z) < 1.3) low = true;
      if (this.pi > 0 && this.path[this.pi - 1].crouch && Math.hypot(this.path[this.pi - 1].x - b.x, this.path[this.pi - 1].z - b.z) < 0.9) low = true;
    }
    if (!low && a.crouch > 0.3 && !world.canStand(b.x, b.y, b.z, b.radius, 1.78)) low = true;
    cmd.crouch = low;
    if (low) this.sprint = false;

    // --- world wish direction into the frame of the view
    const l = Math.hypot(this.wx, this.wz), k = l > 1 ? 1 / l : 1;
    const wx = this.wx * k, wz = this.wz * k, sy = Math.sin(yaw), cy = Math.cos(yaw);
    let mz = -wx * sy - wz * cy, mx = wx * cy - wz * sy;
    if (this.sprint && (mz < 0.75 || w.state === 'draw')) this.sprint = mz > 0.5 && this.state === COVER;
    if (Math.abs(mx) < 0.02) mx = 0;
    if (Math.abs(mz) < 0.02) mz = 0;
    cmd.mx = mx; cmd.mz = mz;
    cmd.sprint = this.sprint && l > 0.3;
    cmd.walk = this.walk && !cmd.sprint;

    cmd.yaw = yaw; cmd.pitch = this.outPitch;
    this.yaw = this.yawS.x; this.pitch = this.pitchS.x;

    if (this.slotAsk) {
      if (w.def.slot === this.slotAsk || this.now > this.slotT) this.slotAsk = 0; else cmd.slot = this.slotAsk;
    }
    if (this.reloadAsk && !cmd.fire && w.state === 'idle' && !cmd.slot) cmd.reload = true;
  }

  _chooseLean(world) {
    if (this.leanHold > 0) return;
    const c = this.contact, b = this.actor.body, now = this.now;
    const age = c ? now - c.t : 1e9;
    let want = 0;
    if (c && age < 7 && this.state !== PATROL && c.dist > 1.8 && !(this.state === COVER)) {
      // From the unleaned head: which side opens the line of sight to where he is or was?
      const tx = c.x, ty = c.y + c.eye, tz = c.z, ey = this.ey;
      if (!world.losClear(b.x, ey, b.z, tx, ty, tz)) {
        const rx = Math.cos(this.outYaw) * LEAN_OFFSET, rz = -Math.sin(this.outYaw) * LEAN_OFFSET;
        const right = world.losClear(b.x + rx, ey, b.z + rz, tx, ty, tz), left = world.losClear(b.x - rx, ey, b.z - rz, tx, ty, tz);
        if (right !== left) want = right ? 1 : -1;
      }
    }
    if (want === 0 && !this.arrived && this.pi < this.path.length - 1 && (now - this.alertT < 9 || (this.walk && this._tense())) && !this.target && !this.sprint) {
      // Slicing a corner on the route: tip the head into the turn just before it.
      const p = this.path[this.pi], n = this.path[this.pi + 1];
      const ax = p.x - b.x, az = p.z - b.z, d = Math.hypot(ax, az);
      if (d < 1.2 && d > 0.05) {
        const bx = n.x - p.x, bz = n.z - p.z, l = Math.hypot(bx, bz) || 1;
        const cross = (ax * bz - az * bx) / (d * l);
        if (Math.abs(cross) > 0.7 && l > 1) want = cross > 0 ? 1 : -1;
      }
    }
    if (want !== this.leanWant) { this.leanWant = want; this.leanHold = want ? 0.45 : 0.15; }
  }
}

/** Weapon classes the bots have tables for (sanity check for new weapons). */
export function missingClasses() {
  const out = [];
  for (const id in WEAPONS) if (!CLASS[WEAPONS[id].cls] || !BURST[WEAPONS[id].cls]) out.push(id);
  return out;
}
