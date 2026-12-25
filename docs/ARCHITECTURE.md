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
export class LightField {                // how light a place is for whoever has to see there (bots)
  constructor(world, map, dark); at(x,y,z) /* 0 black .. 0.6+ an ordinary room */; tick(lampTime) /* once per frame */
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

## js/world/lamps.js
`lampLevel(index, flicker, time, calm = 0) -> 0..1` is the only place that knows how a dying lamp behaves. Pure: index = place in
`MapData.lamps`, time = lamp clock of the match. flicker 0 steady, up to 0.5 wavers without going out (candle, embers), above that a
tube with steady spells, stutter, blinks and seconds of dark. Renderer, bots (`LightField.tick`) and the buzz of the tubes
(`audio.setLampClock`) all read it. The clock is `game.time + game.lampOff`; the host sends `{ t:'lamps', v }` every two seconds.
calm (from a low 'shake' setting) rounds off the quick blinks in the picture only.

## js/world/maps.js + js/world/mapbuilder.js
```js
// dark 0..1 = how much daylight is missing; worn = how much walls age; raw = the map brings its own faded colours
export const MAPS = [{ id, name, desc, size:'duel'|'medium', maxPlayers, dark, worn, raw, build(b) }];   // the first one is preselected
export function buildMap(id, world, materials) -> MapData
// MapData: { id, group:THREE.Group, bounds:{min:[],max:[]}, spawns:{ a:[S], b:[S], ffa:[S] },  S={x,y,z,yaw}
//   duel:[[S,S,S,S], ...] (sets of 4 mutually hidden, equally fair spawns), pois:[{x,y,z}],
//   sun:{dir:[x,y,z], strength}, ambient, indoor:[{min,max}] (volumes), lamps:[{x,y,z,color,radius,intensity,flicker,kind}],
//   dark, wet:[{min,max}], shards:[{min,max}] (puddles and broken glass, for footsteps), name }
```
Six maps: szpital (map-szpital.js, dark, with islands of light), podworko, strych, kamienica, blokowisko (map-blokowisko.js, exports the
WEAR helpers) and drukarnia. `b.model(id, x, z, deg, { core })` places a sculpted prop of props3d.js; with `core` the solids always come
from an ordinary prop, so they agree between players even if the file did not load. The size guidelines are: two small duel arenas (about 18x18 to 26x26 m) made for 1v1 / 1v1v1 / 1v1v1v1, and two medium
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
  setEnvironment(map, world);            // after buildMap() and bakeShadows(): sun, darkness, lamp volumes, material codes
  addLight(x,y,z, r,g,b, radius, life);  // short-lived point light (muzzle, explosion). Pool of 5, radius * (1 + 0.5 * dark)
  setSpot(i, on, pos, dir, range = 26, cosOuter = 0.885, intensity = 1);   // 0 = own torch, 1..3 = the most relevant others
  render(dt, fx);                        // fx below; world, then viewRoot over a cleared depth buffer
  setDoor(index, box, open);             // a door opened or closed: call once when the swing starts and once when it ends, after its collider
                                         // in world has been switched. box = {min:[x,y,z], max:[x,y,z]}. Light and shadows catch up over some frames.
  invalidateShadows(box);                // the same for anything else static that changed
  stats: { fps, frameMs, scale, calls, tris };
  warmup(): Promise;                     // compile everything before the first frame
}
// fx: { time, lamps (lamp clock), exposure(0..2), flash(0..1 whiteout), hurt(0..1), dead(0..1), suppress(0..1), aim(0..1),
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
Light is baked in setEnvironment() on a grid of about 42 cm (0.5 s): walls between cells come from the solids of `world`, so nothing leaks.
`low` reads direct + bounced light from one volume. `medium` and `high` read only the bounced light there and add up to four key lamps
per pixel: true position, falloff, highlight and soft shadows from a depth atlas (six views per lamp, drawn once). The one to three lamps
nearest the camera also throw the shadows of figures (layer 2). Lamps with flicker > 0: four strengths per cell plus whose they are;
`uFlick[row]` holds the light of each right now, so nothing is rebaked and any number (up to 32) costs two fetches.
Floors mirror the previous picture (`uPrev`, a quarter of the size), which also feeds the glow round lamps.
Each quality level has its own surface shaders (define TIER); a material derived from sketchMaterial() must keep its `defines`.
The fourth byte of the static vertex colour is a code written by setEnvironment(): material, or GLOW + row for the glass of a lamp.
Map code leaves it at 255. inkMaterial takes `glow` and `wet`; a shape may set the GLSL global `gGlow`.
A door leaf is a Mesh with `sketchMaterial('object')`, `mesh.userData.staticShadow = true`, in the scene (or map.group) before `bakeShadows()`, NOT on layer 2.
Torches and flashes see it move by themselves; `setDoor` renews what is baked (shadows of lamps and sun, light volume), a little per frame.
Never sample a sampler2DShadow in a vertex shader: Direct3D cannot compile it and the browser's whole GPU process dies.
Dynamic resolution: hold `settings.targetFps` between scale 0.5 and 1.0 (DPR capped) without pumping.

## js/chars/stickman.js + js/chars/ragdoll.js
```js
export class StickmanSystem {
  constructor(scene, { max = 16, world, materials });
  create({ color, name }) -> Stickman;  remove(s);
  update(dt, camX, camY, camZ);         // poses everyone, fills one InstancedMesh per primitive
  loadSculpted();                       // Promise, once before the first create(); missing files keep the plain shapes
}
export function preloadVariant(id, mods);   // builds a weapon with its parts now instead of when it is first seen
Stickman.state = { x,y,z,yaw,pitch, vx,vy,vz, crouch, lean, grounded, ads, sprint, weapon /*id*/,
  sight, suppressor, mods /* from modsOf */, brace /* 0..1, -1 = estimate */, action:'none'|'reload'|'cycle'|'draw'|'melee'|'throw', actionT:0..1, light:false, visible:true }
Stickman.fire(); .land(speed); .hit(dx,dy,dz, part, force); .die(dx,dy,dz, force, part); .respawn(); .alive
Stickman.muzzle(outPos, outDir); .head(outPos)
Stickman.raycast(ox,oy,oz,dx,dy,dz,maxDist,out)  // out {t, part:'head'|'torso'|'arm'|'leg'}; uses the DRAWN pose
```
The player's colour is only on the scarf and two armbands; the outfit follows from name + colour, so every client draws the same person.
js/weapons/sculpt.js: `loadParts(ids, patience) -> Promise` (never rejects), `partGeometry(id) -> BufferGeometry | null`; files in
assets/parts/<id>.bin, format in the file header.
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
`weaponHold(id, mods) -> { gripR, gripL, support, muzzle, magGrip, laser, light }` says where the hands and fittings of a modified weapon
are. thirdPersonGeometry takes the whole set of mods; `userData.parts[name] = { start, count }` are the vertex runs of each part.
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
  getLight(outPos, outDir);   // the torch in VIEW space; false when none is fitted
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
  setWorld(world, nav, map);  // propagation through walls and openings; reads map.wet, map.shards and the tubes in map.lamps
  setLampClock(time); setWeapon(def); route = null /* fn(x,y,z) -> {x,y,z,gain,muffle,len?} overrides the built-in way */
  footstep(mat, x,y,z, loudness, own, { reach, gait /* 0 sneak 1 crouch 2 walk 3 run */ }); land(mat, x,y,z, v); impact(mat, x,y,z); ricochet(x,y,z); whizz(x,y,z);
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
  // color = '#rrggbb' of the shooter. Impacts and ink of a frame with a muzzle() appear when the ball arrives.
  muzzle(pos, dir, size, own, def, device); tracer(ax,ay,az, bx,by,bz, speed, color); figures /* StickmanSystem, for paint on bodies */
  impact(x,y,z, nx,ny,nz, mat, big, color); ink(x,y,z, dx,dy,dz, amount, color);
  shell(pos, vel, kind /* 'pistol'|'rifle'|'shotgun' */); dropMag(pos, vel, quat, weaponId, geometry); puff(x,y,z, size, life);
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
`stepLoudness(speed, crouch)` is the one law for how loud a step is; `setTorch(on)`, `torch`, `beam`, `spray` and `brace()` (0 loose .. 1 stiff).
defs.js: `drift(id, n)`, `modBits` / `modsFromBits` (parts in one byte), `modsOf(loadout, id)`, `tunedDef(id, mods)`.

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
PeerJS data channels, star topology, host is the referee. Works from static hosting. State packets: format 2, 25 bytes per player (REC);
lobby VERSION 3, so an old cached page is asked to refresh before joining.
