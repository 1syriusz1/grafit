# GRAFIT — module contract

An ORIGINAL first-person shooter for the browser. A world drawn in graphite and coloured pencil on
paper; everyone in it is a 3D stick figure; you see it through a chest-mounted wide-angle camera.
Own name, own maps, own weapons (Polish bird names), own characters, own UI. No real brands, no
real camera-vendor overlays, nothing lifted from another game.

Hard rules for every module
- Plain ES modules, no build step, no npm. `import * as THREE from 'three'` resolves through the
  import map in `index.html` (three 0.170.0 from jsDelivr). WebGL2 only.
- 120 fps target on an RTX 3050 laptop, 60 on integrated graphics. Zero per-frame allocations in hot
  paths: reuse vectors, preallocate pools. No `for..of`, closures, spreads or array literals per frame.
- Whole-game budget at 10 characters: < 90 draw calls, < 250k triangles, < 3 ms JS per frame.
- UI strings are Polish with correct diacritics. Code and comments are English. Files are UTF-8.
- Only edit the files you own. If the contract blocks you, implement the closest thing and say so.
- Any dt in 1/240..1/20 must behave. Use `Spring` / `damp` from `js/core/math.js`.

Conventions: Y up, metres, radians, seconds. Yaw 0 looks to -Z, positive yaw turns LEFT, positive
pitch looks UP (THREE Euler order 'YXZ'). Right of the viewer = +X at yaw 0. `lean` -1 = left, +1 = right.
A character stands 1.78 m tall (eye 1.62), crouched 1.15 m (eye 1.02), radius 0.28.

Shared, already written: `js/core/math.js`, `js/core/bus.js`, `js/core/settings.js`, `js/weapons/defs.js`.
Read them first.

## js/world/world.js + js/world/nav.js
```js
export class World {
  clear();
  // Axis-aligned solid. mat: 'concrete'|'brick'|'plaster'|'wood'|'metal'|'glass'|'dirt'|'carpet'|'tile'
  addBox(x0,y0,z0, x1,y1,z1, mat='concrete', opts={ walk:true, bullets:true, sight:true }); // -> index
  build();                       // uniform XZ grid; call after all boxes
  // out: {t,x,y,z,nx,ny,nz,box,mat,thickness}. Returns boolean. filter: 'bullets' (default)|'walk'|'sight'
  raycast(ox,oy,oz, dx,dy,dz, maxDist, out, filter);
  losClear(ax,ay,az, bx,by,bz);  // 'sight' boxes only
  // body: {x,y,z(feet), vx,vy,vz, radius, height, step, grounded, groundMat, stepDelta, hitWall}
  // Circle-vs-AABB in XZ, height interval in Y, substepped, slides, auto step-up <= body.step (0.42),
  // snaps down stairs while grounded, never tunnels, never jitters in corners. stepDelta = instant feet
  // height change this call caused by stepping (so the camera can smooth it).
  moveBody(body, dt);
  canStand(x,y,z, radius, height);     // is the volume free
  floorBelow(x,y,z, maxDrop);          // y or -Infinity
}
export class NavGrid {
  constructor(world, bounds, cell=0.5);  // multi-storey: several layers per cell, links if |dy|<=0.45
  build();                               // < 400 ms for the largest map
  findPath(ax,ay,az, bx,by,bz, outArray); // A* (binary heap, preallocated), string-pulled; -> bool; pushes {x,y,z}
  nearest(x,y,z);                        // -> {x,y,z}|null
  randomPoint(rng);                      // reachable from the biggest connected component
  coverPoint(fromX,fromY,fromZ, threatX,threatY,threatZ, maxDist, out); // spot hidden from the threat
}
```

## js/world/maps.js + js/world/mapbuilder.js
```js
export const MAPS = [{ id, name, desc, size:'duel'|'medium', maxPlayers, build(b) }];
export function buildMap(id, world, materials) -> MapData
// MapData: { id, group:THREE.Group, bounds:{min:[],max:[]}, spawns:{ a:[S], b:[S], ffa:[S] },  S={x,y,z,yaw}
//   duel:[[S,S,S,S], ...] (sets of 4 mutually hidden, equally fair spawns), pois:[{x,y,z}],
//   sun:{dir:[x,y,z], strength}, ambient, indoor:[{min,max}] (volumes), lamps:[{x,y,z,color,radius,intensity}], name }
```
Four maps: two small duel arenas (about 18x18 to 26x26 m) made for 1v1 / 1v1v1 / 1v1v1v1, and two medium
ones (about 45x45 m) for teams, FFA and co-op waves. Every map: many corners to lean around, crouch-height
cover, at least one height change (stairs with 0.18-0.2 m risers), readable landmarks, no dead ends without
a second way out, doorways >= 1.1 m wide and >= 2.1 m high, every spawn on the floor and not inside a box.
`b.box()` etc. adds BOTH the visual and the collider, so they can never disagree. Visuals are merged into a
few big BufferGeometries (attributes `position`, `normal`, `color`, `aId`) using the shared sketch material.
Props (crates, shelves, cars, desks, radiators, pipes, plants, doodles on the walls) are what make it look
hand drawn: slightly uneven corners are allowed visually (<= 1.5 cm).

## js/render/renderer.js + js/render/materials.js
```js
export class SketchRenderer {
  constructor(canvas, settings);
  gl /* THREE.WebGLRenderer */; scene; camera /* PerspectiveCamera */; viewRoot /* THREE.Group in view space */
  resize(); setQuality('auto'|'low'|'medium'|'high'); applySettings(settings);
  bakeShadows(bounds, sunDirArray);      // static casters once after a map loads
  addLight(x,y,z, r,g,b, radius, life);  // short-lived point light (muzzle, explosion). Pool of 4.
  setFlashlight(on, pos, dir);           // the local player's torch (one spot), others via setSpot(i,...)
  render(dt, fx);                        // fx below; world, then viewRoot over a cleared depth buffer
  stats: { fps, frameMs, scale, calls, tris };
  warmup(): Promise;                     // compile everything before the first frame
}
// fx: { time, exposure(0..2), flash(0..1 whiteout), hurt(0..1), dead(0..1), suppress(0..1), aim(0..1),
//       scope(0..1), camYawVel, camPitchVel, lens(0..1), grain(0..1), indoor(0..1) }
// materials.js
export const sketch;                     // shared uniforms
export function sketchMaterial(kind);    // 'static' | 'instanced' | 'object' | 'view'  (cached)
export function inkMaterial(opts);       // transparent billboards/decals that match the G-buffer
```
Look: warm off-white paper, graphite outlines with a hand wobble that redraws ("boils") at about 8 Hz, tonal
cross-hatching that follows light and shadow, restrained coloured-pencil fills that do not quite reach the
lines. Pipeline: one MRT pass (RGBA8 colour + RGBA8 normal.xyz/id + depth texture) at a dynamic resolution,
then ONE fullscreen pass doing edges, paper, lens distortion, vignette, grain, light chromatic fringing and
the exposure. Edges come from depth + normal + id discontinuities. `aId` (float 0..255) separates objects.
MRT outputs are `layout(location=0) out vec4 oColor; layout(location=1) out vec4 oNormal;` in GLSL3.
Transparent materials write `oNormal = vec4(0.0)` so blending leaves the normals untouched.
Shadows: static sun map baked once; a small dynamic map for objects with `layers` bit 2 on 'high' only.
Geometry fed to sketch materials: `position`, `normal`, `color` (vec3, display-space 0..1), `aId`.
InstancedMesh may use `instanceColor`; per-instance id comes from an InstancedBufferAttribute `aInstId`.
Dynamic resolution: hold `settings.targetFps` between scale 0.5 and 1.0 (DPR capped) without pumping.

## js/chars/stickman.js + js/chars/ragdoll.js
```js
export class StickmanSystem {
  constructor(scene, { max = 16, world, materials });
  create({ color, name }) -> Stickman;  remove(s);
  update(dt, camX, camY, camZ);         // poses everyone, fills one InstancedMesh per primitive
}
Stickman.state = { x,y,z,yaw,pitch, vx,vy,vz, crouch, lean, grounded, ads, sprint, weapon /*id*/,
  sight, suppressor, action:'none'|'reload'|'cycle'|'draw'|'melee'|'throw', actionT:0..1, light:false, visible:true }
Stickman.fire(); .land(speed); .hit(dx,dy,dz, part, force); .die(dx,dy,dz, force, part); .respawn(); .alive
Stickman.muzzle(outPos, outDir); .head(outPos)
Stickman.raycast(ox,oy,oz,dx,dy,dz,maxDist,out)  // out {t, part:'head'|'torso'|'arm'|'leg'}; uses the DRAWN pose
```
Stick figure = ball head, thin limbs (capsules, about 3-4 cm radius), small hands and feet. The motion must look
like a real person: gait phase driven by distance travelled, feet planted with two-bone IK and never sliding,
pelvis bob/sway/list, counter-rotating shoulders, lean into acceleration, turn-in-place steps, proper strafe
and backpedal, crouch-walk, jump/land compression, both hands really on the weapon by IK, breathing, springy
hit reactions, and death = verlet ragdoll that inherits the pose and velocity and drops the weapon.

## js/weapons/models.js
```js
export function getWeaponModel(id) -> cached { parts, anchors, dims }
export function buildWeapon(id, { sight, suppressor, laser, light }, material) -> WeaponRig
// WeaponRig: { root:THREE.Group, parts:{ body, mag, bolt, slide, pump, trigger, cylinder, cover, belt, barrels,
//   shell, sight, lens, suppressor, ... only those that exist }, anchors:{ name: THREE.Vector3 } }
export function thirdPersonGeometry(id, { sight, suppressor }) -> BufferGeometry   // merged, < 900 tris
```
Weapon space: origin where the web of the right hand sits on the grip, barrel along -Z, up +Y, right +X, real
metres. Anchors: muzzle, eject, gripR, gripL (support hand), magWell, magGrip (palm on the magazine), bolt
(charging handle / slide rear / bolt knob), boltRelease, port (tube loading), coverGrip, cylinder, stock
(shoulder point), sight (eye line: centre of the aperture/lens; aiming puts the eye on this point's -Z line).
Moving parts pivot/slide correctly around their own origin; `parts.*.userData.travel` gives metres or radians.
Original silhouettes, no markings of real makers, chunky enough to read as pencil drawings, 1.5k-4k triangles.

## js/weapons/viewmodel.js
```js
export class ViewModel {
  constructor({ viewRoot, settings, world, audio, fx });
  equip(id, attachments); fire(shot); dryFire(); startReload(empty, duration, shellsToLoad); shellLoaded();
  startCycle(duration); cancelReload(); melee(); throwItem(type); inspect(); checkMag(fillRatio);
  land(speed); footstep(strength); hurt(dirX, dirY, force);
  // p: { vx,vz (local strafe/forward m/s), speed, grounded, crouch, lean, ads, sprint, airborne, yawRate, pitchRate,
  //      aimX, aimY (gun offset from the view centre, radians, right/up +), wall (0..1 muzzle blocked), breath,
  //      stamina, dead, ammo, reloading }
  update(dt, p);
  getShot(outPos, outDir);    // real muzzle position and bore direction in VIEW space (camera looks -Z)
  camKick: { pitch, yaw, roll, x, y, z }   // what recoil and handling do to the chest camera, read every frame
  adsAmount; visible
}
```
You see two stick arms (upper arm, forearm, hand with simple fingers) and the weapon, from the chest. No crosshair:
the gun points where bullets go. Layered springs (position + rotation, frequency falls with mass), look inertia,
breathing, footstep impulses, shoulder-anchored recoil, wall retraction to high/low ready, sprint carry, lean cant.
Hands are IK targets that travel on minimum-jerk arcs; reloads are choreographed per `reload.style` with the
real order of operations: magazine out → reach to the vest → index → seat → tug → bolt release or handle.

## js/audio/audio.js
Everything is synthesised with WebAudio, no files.
```js
export class AudioEngine {
  constructor(settings); unlock(); setVolume(v); setListener(x,y,z, fx,fy,fz); setIndoor(0..1);
  occlusion = null /* fn(x,y,z)->0..1 set by the game */
  gunshot(def, x,y,z, { own, suppressed });  dry(); foley(name, vol=1, pos=null);
  footstep(mat, x,y,z, loudness, own); land(mat, x,y,z, v); impact(mat, x,y,z); ricochet(x,y,z); whizz(x,y,z);
  bodyHit(x,y,z, head); bodyFall(x,y,z); shell(mat, x,y,z, kind); explosion(x,y,z); flashbang(x,y,z); smoke(x,y,z);
  ring(intensity); heartbeat(level); breathing(level); hitmark(kill); ui(name); jingle(name); ambience(mapId); update(dt);
}
// foley names: magOut, magIn, magTap, boltBack, boltForward, slideBack, slideForward, pumpBack, pumpForward,
// shellIn, boltUp, boltDown, cylOpen, cylClose, coverOpen, coverClose, belt, breakOpen, breakClose, safety, cloth,
// raise, draw, knife, pin, throw, light
```

## js/fx/fx.js + js/fx/projectiles.js
```js
export class FX {
  constructor({ scene, world, renderer, audio, settings });
  muzzle(pos, dir, size, own); tracer(ax,ay,az, bx,by,bz, speed); impact(x,y,z, nx,ny,nz, mat, big); ink(x,y,z, dx,dy,dz, amount);
  shell(pos, vel, kind /* 'pistol'|'rifle'|'shotgun' */); dropMag(pos, vel, quat, weaponId); puff(x,y,z, size, life);
  explosion(x,y,z); smokeCloud(x,y,z, radius, life); smokeBlocks(ax,ay,az, bx,by,bz) -> 0..1; clear(); update(dt, camera);
}
export class Projectiles {
  constructor({ scene, world, fx, audio }); throwItem(type, pos, vel, owner, fuseLeft); onDetonate = (type,x,y,z,owner)=>{};
  update(dt); clear();
}
```
Everything is drawn: starburst scribble flashes, dashed speed-line tracers, pencil-dust puffs, cracks and holes as
decals, ink splats instead of blood. All pooled, all instanced.

## js/ai/bots.js
```js
export class BotBrain { constructor(actor, env, skill /* 0..1 */); think(dt); }   // fills actor.cmd
// env: { world, nav, fx, actors:[], mode, pois }
```
Sees with a view cone, line of sight and reaction time; hears shots and steps; remembers last known positions;
uses cover, peeks by leaning, crouches, bursts by weapon class and range, reloads in cover, flanks, throws
grenades, never snaps instantly (aim is a spring with human error). 10 bots must cost < 1 ms per frame (stagger).

## js/game/actor.js (lead)
Actor = body + weapon state machine + health. `actor.cmd = { mx, mz, yaw, pitch, jump, crouch, sprint, walk, lean,
fire, ads, reload, slot, melee, throwing, mode }`. The same class runs the local player, bots and network puppets.

## js/ui/ui.js + index.html + css/style.css
```js
export class UI {
  constructor({ bus, settings, maps, weapons }); showMenu(); showPause(on); showLoading(text, 0..1); hideAll();
  hud(state);   // called every frame; touches the DOM only when a value changes
  // state: { hp, ammo, mag, reserve, mode, weapon, showAmmo(0..1), throwable, throwCount, timer, scores, round, alive, fps, ms,
  //          ping, rec, spectating, flashAlpha, objective }
  kill({ killer, victim, weapon, head, me }); hitmark(kill, head); damageFrom(angle); message(text, sub, ms);
  scoreboard(show, rows); roundEnd(info); lobby(state); toast(text);
}
// UI -> game over the bus: 'ui:play' {mode, map, bots, skill, players}, 'ui:host' {...}, 'ui:join' {code}, 'ui:resume',
// 'ui:leave', 'ui:start', 'ui:settings', 'ui:loadout', 'ui:rematch'
```
Modes: `duel` (main mode: 2, 3 or 4 players, everyone for themselves, rounds without respawn, first to N),
`ffa`, `teams` (rounds), `waves` (co-op against bots). Empty seats can be filled with bots.

## js/net/net.js (lead)
PeerJS data channels, star topology, host is the referee. Works from static hosting.
