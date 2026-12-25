// GRAFIT arsenal. Every weapon is an original design; names are Polish birds.
//
// Units: kg, metres, seconds, degrees. Damage is per projectile against 100 HP.
// reload.style: 'mag' | 'pistol' | 'bullpup' | 'tube' | 'break' | 'cylinder' | 'belt' | 'boltmag'
// cycle: what the shooter must do after each shot: null | 'pump' | 'bolt'
// recoil: pitch/yaw/roll in degrees per shot (peak, shouldered), back in metres,
//         climb = share of the pitch that stays until the shooter pulls it down,
//         rec = recovery spring frequency in Hz.

const W = (o) => ({
  modes: ['semi'], pellets: 1, headMul: 2.2, limbMul: 0.72, cycle: null, cycleTime: 0,
  suppressible: true, sights: ['iron', 'dot', 'holo'], zoom: 1.18, twoHanded: true, chamber: true, ...o,
});

export const WEAPONS = {
  // ---------------------------------------------------------------- pistols
  szpak: W({
    name: 'P9 Szpak', cls: 'pistol', slot: 2, desc: 'Lekki pistolet 9 mm. Szybki, pewny, zawsze przy boku.',
    mass: 0.85, length: 0.2, rpm: 480, dmg: 34, range: [9, 38], minDmg: 0.55, velocity: 370, spread: 0.35, hip: 1.0,
    mag: 17, reserve: 68, ads: 0.17, draw: 0.38, pen: 0.12,
    reload: { style: 'pistol', tactical: 1.55, empty: 1.95 },
    recoil: { pitch: 3.6, yaw: 0.9, roll: 1.6, back: 0.022, climb: 0.18, rec: 6.5 },
    sound: { body: 190, crack: 0.55, tail: 0.35, len: 0.16, gain: 0.8 },
  }),
  dzieciol: W({
    name: 'K45 Dzięcioł', cls: 'pistol', slot: 2, desc: 'Ciężki pistolet .45. Mało kulek, każda się liczy.',
    mass: 1.1, length: 0.22, rpm: 390, dmg: 46, range: [10, 34], minDmg: 0.58, velocity: 260, spread: 0.32, hip: 1.1,
    mag: 8, reserve: 48, ads: 0.19, draw: 0.42, pen: 0.1,
    reload: { style: 'pistol', tactical: 1.6, empty: 2.05 },
    recoil: { pitch: 5.2, yaw: 1.2, roll: 2.2, back: 0.03, climb: 0.2, rec: 5.6 },
    sound: { body: 140, crack: 0.4, tail: 0.42, len: 0.2, gain: 0.88 },
  }),
  kruk: W({
    name: 'R6 Kruk', cls: 'pistol', slot: 2, desc: 'Rewolwer magnum. Sześć strzałów, sześć argumentów.',
    mass: 1.3, length: 0.29, rpm: 170, dmg: 72, range: [16, 55], minDmg: 0.65, velocity: 440, spread: 0.28, hip: 1.3,
    mag: 6, reserve: 36, ads: 0.22, draw: 0.48, pen: 0.24, suppressible: false, chamber: false, sights: ['iron', 'dot'],
    reload: { style: 'cylinder', tactical: 3.0, empty: 3.0 },
    recoil: { pitch: 9.5, yaw: 1.8, roll: 3.6, back: 0.045, climb: 0.22, rec: 4.2 },
    sound: { body: 120, crack: 0.85, tail: 0.6, len: 0.28, gain: 1.0 },
  }),
  kos: W({
    name: 'MP9 Kos', cls: 'pistol', slot: 2, desc: 'Pistolet maszynowy do kabury. Pluje farbą i podrywa lufę.',
    mass: 1.15, length: 0.24, rpm: 1050, dmg: 23, range: [7, 24], minDmg: 0.48, velocity: 360, spread: 0.8, hip: 1.5,
    modes: ['auto', 'semi'], mag: 20, reserve: 80, ads: 0.19, draw: 0.42, pen: 0.1,
    reload: { style: 'pistol', tactical: 1.65, empty: 2.1 },
    recoil: { pitch: 3.2, yaw: 1.6, roll: 1.8, back: 0.018, climb: 0.24, rec: 6.2 },
    sound: { body: 210, crack: 0.5, tail: 0.3, len: 0.13, gain: 0.78 },
  }),

  // ---------------------------------------------------------------- SMG
  jaskolka: W({
    name: 'SM9 Jaskółka', cls: 'smg', slot: 1, desc: 'Celny pistolet maszynowy 9 mm. Król klatek schodowych.',
    mass: 2.7, length: 0.62, rpm: 820, dmg: 34, range: [9, 34], minDmg: 0.42, velocity: 400, spread: 0.24, hip: 0.9,
    modes: ['auto', 'burst', 'semi'], mag: 30, reserve: 120, ads: 0.21, draw: 0.55, pen: 0.13,
    reload: { style: 'mag', tactical: 1.95, empty: 2.55 },
    recoil: { pitch: 0.95, yaw: 0.42, roll: 0.7, back: 0.012, climb: 0.38, rec: 7.4 },
    sound: { body: 180, crack: 0.5, tail: 0.36, len: 0.15, gain: 0.8 },
  }),
  wrobel: W({
    name: 'PK5 Wróbel', cls: 'smg', slot: 1, desc: 'Maleńki PDW z długim magazynkiem i szaloną szybkostrzelnością.',
    mass: 2.0, length: 0.5, rpm: 980, dmg: 26, range: [14, 44], minDmg: 0.5, velocity: 690, spread: 0.3, hip: 1.0,
    modes: ['auto', 'semi'], mag: 40, reserve: 160, ads: 0.19, draw: 0.48, pen: 0.24,
    reload: { style: 'mag', tactical: 1.9, empty: 2.45 },
    recoil: { pitch: 0.82, yaw: 0.48, roll: 0.7, back: 0.01, climb: 0.4, rec: 8 },
    sound: { body: 230, crack: 0.68, tail: 0.34, len: 0.13, gain: 0.8 },
  }),
  kawka: W({
    name: 'SM45 Kawka', cls: 'smg', slot: 1, desc: 'Powolny i ciężki .45. Kopie jak drzwi od stodoły.',
    mass: 3.2, length: 0.66, rpm: 540, dmg: 46, range: [8, 30], minDmg: 0.45, velocity: 280, spread: 0.3, hip: 0.95,
    modes: ['auto', 'semi'], mag: 25, reserve: 100, ads: 0.23, draw: 0.6, pen: 0.11,
    reload: { style: 'mag', tactical: 2.05, empty: 2.7 },
    recoil: { pitch: 1.35, yaw: 0.5, roll: 1.0, back: 0.017, climb: 0.36, rec: 6.2 },
    sound: { body: 135, crack: 0.36, tail: 0.42, len: 0.19, gain: 0.86 },
  }),

  // ---------------------------------------------------------------- rifles
  sokol: W({
    name: 'KB5 Sokół', cls: 'rifle', slot: 1, desc: 'Uniwersalny karabinek 5,56. Dobry w każdym korytarzu.',
    mass: 3.3, length: 0.82, rpm: 800, dmg: 35, range: [32, 95], minDmg: 0.65, velocity: 880, spread: 0.12, hip: 1.0,
    modes: ['auto', 'semi'], mag: 30, reserve: 120, ads: 0.25, draw: 0.62, pen: 0.34, sights: ['iron', 'dot', 'holo', 'scope'],
    reload: { style: 'mag', tactical: 2.1, empty: 2.7 },
    recoil: { pitch: 1.15, yaw: 0.4, roll: 0.8, back: 0.016, climb: 0.42, rec: 7 },
    sound: { body: 150, crack: 0.9, tail: 0.6, len: 0.2, gain: 0.95 },
  }),
  jastrzab: W({
    name: 'KB7 Jastrząb', cls: 'rifle', slot: 1, desc: 'Karabinek 7,62 z zakrzywionym magazynkiem. Twardy i głośny.',
    mass: 3.7, length: 0.88, rpm: 600, dmg: 46, range: [30, 88], minDmg: 0.65, velocity: 715, spread: 0.2, hip: 1.1,
    modes: ['auto', 'semi'], mag: 30, reserve: 90, ads: 0.28, draw: 0.68, pen: 0.42, sights: ['iron', 'dot', 'holo', 'scope'],
    reload: { style: 'mag', rock: true, tactical: 2.35, empty: 3.1 },
    recoil: { pitch: 2.1, yaw: 0.78, roll: 1.3, back: 0.024, climb: 0.45, rec: 5.8 },
    sound: { body: 115, crack: 0.85, tail: 0.66, len: 0.24, gain: 1.0 },
  }),
  orlik: W({
    name: 'KB5B Orlik', cls: 'rifle', slot: 1, desc: 'Bezkolbowy. Długa lufa w krótkiej broni, magazynek przy barku.',
    mass: 3.5, length: 0.7, rpm: 720, dmg: 34, range: [36, 100], minDmg: 0.66, velocity: 920, spread: 0.13, hip: 0.95,
    modes: ['auto', 'burst', 'semi'], mag: 30, reserve: 120, ads: 0.24, draw: 0.58, pen: 0.34, sights: ['iron', 'dot', 'holo', 'scope'],
    reload: { style: 'bullpup', tactical: 2.5, empty: 3.15 },
    recoil: { pitch: 1.05, yaw: 0.38, roll: 0.7, back: 0.018, climb: 0.4, rec: 7 },
    sound: { body: 155, crack: 0.92, tail: 0.6, len: 0.2, gain: 0.95 },
  }),
  myszolow: W({
    name: 'BR7 Myszołów', cls: 'rifle', slot: 1, desc: 'Karabin bojowy pełnej mocy. Dwa trafienia i po sprawie.',
    mass: 4.3, length: 0.98, rpm: 500, dmg: 54, range: [45, 130], minDmg: 0.7, velocity: 830, spread: 0.11, hip: 1.5,
    modes: ['semi', 'auto'], mag: 20, reserve: 80, ads: 0.32, draw: 0.75, pen: 0.55, sights: ['iron', 'dot', 'holo', 'scope'],
    reload: { style: 'mag', tactical: 2.4, empty: 3.05 },
    recoil: { pitch: 2.5, yaw: 0.8, roll: 1.6, back: 0.03, climb: 0.44, rec: 5 },
    sound: { body: 100, crack: 1.0, tail: 0.8, len: 0.28, gain: 1.05 },
  }),

  // ---------------------------------------------------------------- shotguns
  puchacz: W({
    name: 'S12 Puchacz', cls: 'shotgun', slot: 1, desc: 'Pompka kalibru 12. Klasyczne „czik-czik”.',
    mass: 3.4, length: 0.96, rpm: 75, dmg: 18, pellets: 9, headMul: 1.5, range: [7, 24], minDmg: 0.28, velocity: 400, spread: 1.5, hip: 0.6,
    mag: 7, reserve: 35, ads: 0.28, draw: 0.68, pen: 0.06, suppressible: false, cycle: 'pump', cycleTime: 0.52,
    reload: { style: 'tube', start: 0.55, shell: 0.5, end: 0.45, tactical: 0, empty: 0 },
    recoil: { pitch: 6.4, yaw: 1.4, roll: 2.6, back: 0.055, climb: 0.3, rec: 3.8 },
    sound: { body: 78, crack: 0.75, tail: 0.85, len: 0.34, gain: 1.1 },
  }),
  bocian: W({
    name: 'S12A Bocian', cls: 'shotgun', slot: 1, desc: 'Samopowtarzalna strzelba na magazynki. Żarłoczna.',
    mass: 3.9, length: 0.92, rpm: 230, dmg: 14, pellets: 9, headMul: 1.5, range: [6, 21], minDmg: 0.28, velocity: 390, spread: 1.95, hip: 0.7,
    mag: 8, reserve: 32, ads: 0.3, draw: 0.74, pen: 0.06, suppressible: false,
    reload: { style: 'mag', rock: true, tactical: 2.6, empty: 3.3 },
    recoil: { pitch: 5.2, yaw: 1.6, roll: 2.4, back: 0.046, climb: 0.38, rec: 4 },
    sound: { body: 84, crack: 0.72, tail: 0.8, len: 0.31, gain: 1.08 },
  }),
  dudek: W({
    name: 'D2 Dudek', cls: 'shotgun', slot: 1, desc: 'Obrzyn-dwururka. Dwa strzały, potem modlitwa.',
    mass: 2.6, length: 0.68, rpm: 300, dmg: 19, pellets: 10, headMul: 1.5, range: [5, 17], minDmg: 0.22, velocity: 380, spread: 2.6, hip: 0.5,
    mag: 2, reserve: 28, ads: 0.24, draw: 0.55, pen: 0.06, suppressible: false, chamber: false, sights: ['iron'],
    reload: { style: 'break', tactical: 2.35, empty: 2.55 },
    recoil: { pitch: 8.2, yaw: 2.2, roll: 3.4, back: 0.062, climb: 0.3, rec: 3.6 },
    sound: { body: 72, crack: 0.8, tail: 0.95, len: 0.38, gain: 1.15 },
  }),

  // ---------------------------------------------------------------- marksman & sniper
  krogulec: W({
    name: 'DM7 Krogulec', cls: 'marksman', slot: 1, desc: 'Karabin wyborowy. Szybki drugi strzał na dystans.',
    mass: 4.8, length: 1.08, rpm: 330, dmg: 64, headMul: 2.5, range: [60, 160], minDmg: 0.75, velocity: 860, spread: 0.05, hip: 1.9,
    mag: 10, reserve: 50, ads: 0.36, draw: 0.85, pen: 0.6, sights: ['scope', 'dot', 'iron'], zoom: 3,
    reload: { style: 'mag', tactical: 2.5, empty: 3.2 },
    recoil: { pitch: 3.1, yaw: 0.8, roll: 1.8, back: 0.034, climb: 0.34, rec: 4.4 },
    sound: { body: 95, crack: 1.0, tail: 0.9, len: 0.32, gain: 1.08 },
  }),
  orzel: W({
    name: 'SN8 Orzeł', cls: 'sniper', slot: 1, desc: 'Karabin czterotaktowy. Jeden strzał, potem ręczny zamek.',
    mass: 6.0, length: 1.18, rpm: 48, dmg: 115, headMul: 2.5, limbMul: 0.88, range: [90, 220], minDmg: 0.85, velocity: 930, spread: 0.02, hip: 2.6,
    mag: 5, reserve: 25, ads: 0.42, draw: 1.0, pen: 0.8, sights: ['scope', 'iron'], zoom: 5, cycle: 'bolt', cycleTime: 1.05,
    reload: { style: 'boltmag', tactical: 2.9, empty: 3.6 },
    recoil: { pitch: 6.0, yaw: 1.2, roll: 2.8, back: 0.055, climb: 0.25, rec: 3.2 },
    sound: { body: 70, crack: 1.0, tail: 1.0, len: 0.42, gain: 1.15 },
  }),

  // ---------------------------------------------------------------- machine guns
  zuraw: W({
    name: 'LK5 Żuraw', cls: 'lmg', slot: 1, desc: 'Lekki karabin maszynowy na taśmę. Ciężki, wolny, nie do zatrzymania.',
    mass: 7.4, length: 1.03, rpm: 740, dmg: 34, range: [24, 100], minDmg: 0.62, velocity: 900, spread: 0.52, hip: 1.7,
    modes: ['auto'], mag: 100, reserve: 200, ads: 0.46, draw: 1.1, pen: 0.4, chamber: false, sights: ['iron', 'dot', 'holo'],
    reload: { style: 'belt', tactical: 5.2, empty: 5.9 },
    recoil: { pitch: 1.1, yaw: 0.66, roll: 1.0, back: 0.019, climb: 0.36, rec: 5 },
    sound: { body: 125, crack: 0.9, tail: 0.66, len: 0.22, gain: 1.0 },
  }),
  bielik: W({
    name: 'LK7 Bielik', cls: 'lmg', slot: 1, desc: 'Ręczny karabin maszynowy z długim magazynkiem. Kompromis z pazurem.',
    mass: 5.2, length: 1.04, rpm: 590, dmg: 36, range: [20, 95], minDmg: 0.62, velocity: 745, spread: 0.48, hip: 1.45,
    modes: ['auto', 'semi'], mag: 45, reserve: 135, ads: 0.37, draw: 0.9, pen: 0.45, sights: ['iron', 'dot', 'holo'],
    reload: { style: 'mag', rock: true, tactical: 2.8, empty: 3.6 },
    recoil: { pitch: 1.7, yaw: 0.76, roll: 1.2, back: 0.022, climb: 0.4, rec: 5.4 },
    sound: { body: 110, crack: 0.86, tail: 0.7, len: 0.25, gain: 1.02 },
  }),
};

for (const id in WEAPONS) WEAPONS[id].id = id;

export const WEAPON_IDS = Object.keys(WEAPONS);
export const PRIMARIES = WEAPON_IDS.filter((id) => WEAPONS[id].slot === 1);
export const SECONDARIES = WEAPON_IDS.filter((id) => WEAPONS[id].slot === 2);

export const CLASS_NAMES = {
  pistol: 'Pistolety', smg: 'Pistolety maszynowe', rifle: 'Karabinki', shotgun: 'Strzelby',
  marksman: 'Wyborowe', sniper: 'Snajperskie', lmg: 'Karabiny maszynowe',
};
export const SIGHT_NAMES = { iron: 'Mechaniczne', dot: 'Kolimator', holo: 'Holograf', scope: 'Luneta' };

export const MELEE = { id: 'olowek', name: 'Ołówek 2B', dmg: 60, backMul: 2, range: 1.7, time: 0.55, hitAt: 0.32 };
export const THROWABLES = {
  frag: { id: 'frag', name: 'Granat', fuse: 3.4, radius: 7.5, dmg: 140, count: 2 },
  flash: { id: 'flash', name: 'Błyskowy', fuse: 1.7, radius: 13, dmg: 2, count: 2 },
  smoke: { id: 'smoke', name: 'Dymny', fuse: 1.4, radius: 4.2, dmg: 0, count: 2, life: 14 },
};

/** Damage after distance falloff for one projectile. */
export function damageAt(def, dist) {
  const [a, b] = def.range;
  if (dist <= a) return def.dmg;
  const t = Math.min(1, (dist - a) / (b - a));
  return def.dmg * (1 + (def.minDmg - 1) * t);
}

// ---------------------------------------------------------------------------------------------- gunsmith
// Every weapon keeps its own set of modifications: loadout.mods[weaponId] = { sight, muzzle, grip, mag, laser, light }.
// `fx` holds multipliers on the bare weapon; `kg` is added to its mass. Every part gives something and takes something:
// two equal shooters with and without a part win about as often (SIM.modLeague in test/world.match.js).
export const MODS = {
  muzzle: {
    none: { name: 'Bez dodatku', fx: {} },
    suppressor: { name: 'Tłumik', text: 'Cichy strzał bez błysku. Dłuższa broń, wolniejsze celowanie.', kg: 0.45, len: 0.16, fx: { pitch: 0.93, ads: 1.1, range: 0.94 } },
    brake: { name: 'Hamulec wylotowy', text: 'Mocno zbija podrzut lufy, ale szarpie nią na boki. Huk i błysk zdradzają cię z daleka.', kg: 0.15, len: 0.05, fx: { pitch: 0.8, back: 0.88, yaw: 1.14, ads: 1.03, flash: 1.45 } },
    comp: { name: 'Kompensator', text: 'Lufa nie ucieka na boki, za to mocniej kopie w bark. Błysk trochę większy.', kg: 0.12, len: 0.04, fx: { yaw: 0.7, back: 1.08, ads: 1.02, flash: 1.15 } },
  },
  grip: {
    none: { name: 'Bez chwytu', fx: {} },
    vertical: { name: 'Chwyt pionowy', text: 'Pewne trzymanie: mniejszy podrzut w serii. Trochę wolniej składasz się do strzału.', kg: 0.16, fx: { pitch: 0.89, climb: 0.92, ads: 1.06, draw: 1.04 } },
    angled: { name: 'Chwyt skośny', text: 'Szybciej składasz się do strzału, ale lufa skacze wyżej.', kg: 0.1, fx: { ads: 0.86, pitch: 1.04 } },
    stubby: { name: 'Krótki chwyt', text: 'Ciaśniejszy rozrzut z biodra i szybsze dobycie. W długiej serii trzyma słabiej.', kg: 0.08, fx: { hip: 0.78, draw: 0.94, climb: 1.07 } },
  },
  mag: {
    std: { name: 'Zwykły', fx: {} },
    ext: { name: 'Powiększony', text: 'Więcej kulek kosztem wagi i wolniejszej wymiany.', kg: 0.3, size: 1.5, fx: { reload: 1.14, ads: 1.06, draw: 1.05 } },
    fast: { name: 'Szybki', text: 'Z pętlą do wyrywania. Krótsza wymiana, trochę mniej kulek.', kg: -0.05, size: 0.8, fx: { reload: 0.82 } },
  },
};
const LONG = { rifle: 1, smg: 1, marksman: 1, sniper: 1, lmg: 1, shotgun: 1 };
/** Which choices fit a weapon, per slot, in display order. */
export function modChoices(id) {
  const d = WEAPONS[id], box = d.reload.style === 'mag' || d.reload.style === 'pistol' || d.reload.style === 'bullpup' || d.reload.style === 'boltmag';
  return {
    sight: d.sights,
    muzzle: d.suppressible ? ['none', 'suppressor', 'brake', 'comp'] : ['none'],
    grip: LONG[d.cls] && d.cls !== 'sniper' && d.cycle !== 'pump' && d.reload.style !== 'break' ? ['none', 'vertical', 'angled', 'stubby'] : ['none'],
    mag: box ? ['std', 'ext', 'fast'] : ['std'],
    laser: d.reload.style !== 'break', light: true,
  };
}
/** Parts without numbers of their own: what they do is seen, not calculated. */
export const SIGHT_TEXT = {
  iron: 'Nic nie waży i niczego nie zasłania. Celujesz wolniej na dalszy dystans.',
  dot: 'Czerwona kropka i szeroki obraz. Najlepszy w biegu i z bliska.',
  holo: 'Większe okno i pierścień ze środkiem. Trochę więcej zasłania.',
  scope: 'Powiększa daleki cel. Z bliska widać za mało.',
};
export const EXTRAS = {
  laser: { name: 'Laser', text: 'Kropka tam, gdzie patrzy lufa. Pomaga z biodra, ale widzą ją też inni.' },
  light: { name: 'Latarka', text: 'Niezbędna w ciemnych budynkach. Snop światła zdradza, gdzie stoisz.' },
};
export const defaultMods = (id) => ({ sight: WEAPONS[id].sights[0], muzzle: 'none', grip: 'none', mag: 'std', laser: false, light: true });

/** The modifications of one weapon in a loadout, cleaned. Old loadouts (one shared set) are still understood. */
export function modsOf(loadout, id) {
  const c = modChoices(id), o = defaultMods(id), own = loadout && loadout.mods && Object.hasOwn(loadout.mods, id) ? loadout.mods[id] : null;
  const m = own && typeof own === 'object' ? own : { sight: loadout?.sight, muzzle: loadout?.suppressor ? 'suppressor' : 'none', laser: loadout?.laser };
  for (const k of ['sight', 'muzzle', 'grip', 'mag']) if (c[k].includes(m[k])) o[k] = m[k];
  if (WEAPONS[id].slot === 2 && o.sight === 'scope') o.sight = 'iron';
  o.laser = c.laser && m.laser === true;
  if (typeof m.light === 'boolean') o.light = m.light;
  o.suppressor = o.muzzle === 'suppressor';
  return o;
}

// One byte says everything about the fitted parts on the wire (the sight has bits of its own in the packet).
const MUZZLES = Object.keys(MODS.muzzle), GRIPS = Object.keys(MODS.grip), MAGS = Object.keys(MODS.mag);
export function modBits(m) {
  return m ? Math.max(0, MUZZLES.indexOf(m.muzzle)) | Math.max(0, GRIPS.indexOf(m.grip)) << 2 | Math.max(0, MAGS.indexOf(m.mag)) << 4 | (m.laser ? 64 : 0) | (m.light ? 128 : 0) : 0;
}
/** The same set back from the byte; whatever does not fit the weapon falls back to the bare part. */
export function modsFromBits(id, bits, sight) {
  return modsOf({ mods: { [id]: { sight, muzzle: MUZZLES[bits & 3], grip: GRIPS[bits >> 2 & 3], mag: MAGS[bits >> 4 & 3], laser: !!(bits & 64), light: !!(bits & 128) } } }, id);
}

/**
 * Where a badly held weapon wanders in a long burst: -1 (right) .. 1 (left) for the n-th round. The same for every
 * burst of the same weapon, so it can be learnt; actor.brace() decides how much of it is felt.
 */
export function drift(id, n) {
  let s = drifts.get(id);
  if (s === undefined) { s = 7; for (let i = 0; i < id.length; i++) s = (s * 31 + id.charCodeAt(i)) % 997; drifts.set(id, s); }
  const side = s & 1 ? 1 : -1, slow = 0.34 + (s % 7) * 0.035;
  return side * (0.35 + 0.65 * Math.sin(n * slow + (s % 5) * 0.18));
}
const drifts = new Map();

const tuned = new Map();
/** The weapon definition with its modifications worked in. Same shape as WEAPONS[id], cached, never mutate it. */
export function tunedDef(id, mods) {
  const key = id + '|' + mods.muzzle + '|' + mods.grip + '|' + mods.mag;
  let t = tuned.get(key);
  if (t) return t;
  const d = WEAPONS[id], f = { pitch: 1, yaw: 1, back: 1, climb: 1, ads: 1, draw: 1, hip: 1, reload: 1, range: 1, flash: 1 };
  let kg = 0, len = 0, size = 1;
  for (const p of [MODS.muzzle[mods.muzzle], MODS.grip[mods.grip], MODS.mag[mods.mag]]) {
    for (const k in p.fx) f[k] *= p.fx[k];
    kg += p.kg || 0; len += p.len || 0; size *= p.size || 1;
  }
  const r = d.reload;
  t = {
    ...d, mass: Math.max(0.5, d.mass + kg), length: d.length + len, ads: d.ads * f.ads, draw: d.draw * f.draw, hip: d.hip * f.hip,
    mag: Math.max(1, Math.round(d.mag * size)), range: [d.range[0] * f.range, d.range[1] * f.range], flash: f.flash,
    reload: { ...r, tactical: r.tactical * f.reload, empty: r.empty * f.reload },
    recoil: { ...d.recoil, pitch: d.recoil.pitch * f.pitch, yaw: d.recoil.yaw * f.yaw, roll: d.recoil.roll * (f.yaw + 1) / 2, back: d.recoil.back * f.back, climb: d.recoil.climb * f.climb },
  };
  tuned.set(key, t);
  return t;
}
