// @ts-check
// Vehicle classes: hit boxes, armour by facing (mm steel equivalent, WEAPONS 5), named components.
// Local frame: x right, y forward, z up from the ground; the box is centred on the unit position.
// Components are capsules (a -> b, radius r) with hp 1. ext: outside the armour (hit by non-penetrating rounds).

/** @typedef {{id:string, role:string, a:number[], b?:number[], r:number, ext?:boolean}} Component */

const crew = (id, x, y, z) => ({ id, role: 'crew', a: [x, y, z], r: 0.55 });

// weapons: [main, secondary]; eye: observer height (m); sight: spotting multiplier (optics); radar: search radar
// carries: dismounts (soldiers) it carries; inf: infantry (not a vehicle; no armour model)
export const UNIT_CLASSES = {
  mbt: {
    name: 'MBT', sprite: 'mbt', tracked: true, weapons: ['tank', 'mg'], eye: 2.6, sight: 1.2, size: 1.3, box: { L: 7.0, W: 3.6, H: 2.3, y: -0.2 },
    armour: { front: 500, side: 80, rear: 40, top: 30 },
    structure: 14, roadSpeed: 15,
    components: [
      crew('driver', 0, 2.5, 1.0), crew('gunner', -0.6, 0.2, 1.8), crew('commander', 0.6, 0.0, 1.9),
      { id: 'engine', role: 'engine', a: [0, -2.2, 1.0], b: [0, -3.2, 1.0], r: 1.2 },
      { id: 'ammo', role: 'ammo', a: [-0.6, -1.3, 1.7], b: [0.6, -1.3, 1.7], r: 0.55 },
      { id: 'fuel', role: 'fuel', a: [-1.2, 1.2, 0.9], b: [1.2, 1.2, 0.9], r: 0.45 },
      { id: 'turretDrive', role: 'turret', a: [0, 0, 1.6], r: 0.8 },
      { id: 'gun', role: 'gun', a: [0, 1.6, 1.95], b: [0, 4.7, 1.95], r: 0.28, ext: true },
      { id: 'optics', role: 'optics', a: [0.7, 0.9, 2.3], r: 0.45, ext: true },
      { id: 'trackL', role: 'track', a: [-1.5, -3.3, 0.5], b: [-1.5, 3.3, 0.5], r: 0.62, ext: true },
      { id: 'trackR', role: 'track', a: [1.5, -3.3, 0.5], b: [1.5, 3.3, 0.5], r: 0.62, ext: true },
    ],
  },
  ifv: {
    name: 'IFV', sprite: 'ifv', tracked: true, weapons: ['ac30', 'mg'], eye: 2.8, sight: 1.1, size: 1.1, carries: 6, box: { L: 6.8, W: 3.2, H: 2.5, y: 0 },
    armour: { front: 40, side: 25, rear: 15, top: 15 },
    structure: 5, roadSpeed: 16,
    components: [
      crew('driver', -0.7, 2.5, 1.1), crew('gunner', -0.4, 0.4, 1.9), crew('commander', 0.4, 0.3, 1.9),
      { id: 'engine', role: 'engine', a: [0.6, 1.6, 1.0], b: [0.6, 2.8, 1.0], r: 0.8 },
      { id: 'ammo', role: 'ammo', a: [0, 0.2, 1.3], r: 0.5 },
      { id: 'fuel', role: 'fuel', a: [-1.1, -1.8, 0.9], b: [1.1, -1.8, 0.9], r: 0.4 },
      { id: 'turretDrive', role: 'turret', a: [0, 0.3, 1.7], r: 0.6 },
      { id: 'gun', role: 'gun', a: [0, 1.2, 2.15], b: [0, 3.6, 2.15], r: 0.15, ext: true },
      { id: 'optics', role: 'optics', a: [0.5, 0.8, 2.4], r: 0.35, ext: true },
      { id: 'trackL', role: 'track', a: [-1.4, -3.1, 0.45], b: [-1.4, 3.1, 0.45], r: 0.55, ext: true },
      { id: 'trackR', role: 'track', a: [1.4, -3.1, 0.45], b: [1.4, 3.1, 0.45], r: 0.55, ext: true },
    ],
  },
  truck: {
    name: 'TRUCK', sprite: 'truck', tracked: false, soft: true, weapons: [], eye: 2.6, sight: 0.7, size: 1.1, carries: 8, box: { L: 7.5, W: 2.5, H: 3.0, y: 0 },
    armour: { front: 3, side: 3, rear: 3, top: 2 },
    structure: 2.6, roadSpeed: 16,
    components: [
      crew('driver', -0.5, 2.9, 1.8), crew('passenger', 0.5, 2.9, 1.8),
      { id: 'engine', role: 'engine', a: [0, 3.2, 1.2], r: 0.7 },
      { id: 'fuel', role: 'fuel', a: [-1.15, 0.9, 0.8], b: [-1.15, 1.9, 0.8], r: 0.35 },
      { id: 'cargo', role: 'cargo', a: [0, -2.6, 1.6], b: [0, 1.0, 1.6], r: 1.1 },
      { id: 'wheelsF', role: 'wheels', a: [-1.1, 2.9, 0.5], b: [1.1, 2.9, 0.5], r: 0.5, ext: true },
      { id: 'wheelsR', role: 'wheels', a: [-1.1, -2.4, 0.5], b: [1.1, -2.4, 0.5], r: 0.55, ext: true },
    ],
  },
  spaag: {
    name: 'SPAAG', sprite: 'spaag', tracked: true, weapons: ['ac23'], radar: { search: 9000, track: 4500 }, eye: 3.2, sight: 1.0, size: 1.1,
    box: { L: 6.5, W: 3.1, H: 2.6, y: 0 },
    armour: { front: 25, side: 15, rear: 10, top: 10 },
    structure: 4.5, roadSpeed: 15,
    components: [
      crew('driver', -0.6, 2.4, 1.0), crew('gunner', -0.6, 0.6, 1.9), crew('commander', 0.6, 0.4, 1.9), crew('radarOp', 0.3, -0.4, 1.9),
      { id: 'engine', role: 'engine', a: [0, -2.0, 1.0], b: [0, -2.9, 1.0], r: 0.8 },
      { id: 'ammo', role: 'ammo', a: [-0.9, 0.3, 1.6], b: [0.9, 0.3, 1.6], r: 0.45 },
      { id: 'fuel', role: 'fuel', a: [-1.0, 1.4, 0.8], b: [1.0, 1.4, 0.8], r: 0.4 },
      { id: 'turretDrive', role: 'turret', a: [0, 0.3, 1.6], r: 0.7 },
      { id: 'gun', role: 'gun', a: [-1.12, 1.0, 2.0], b: [1.12, 1.0, 2.0], r: 0.35, ext: true },
      { id: 'radar', role: 'radar', a: [0, -1.05, 2.8], r: 0.65, ext: true },
      { id: 'trackL', role: 'track', a: [-1.3, -3.0, 0.45], b: [-1.3, 3.0, 0.45], r: 0.5, ext: true },
      { id: 'trackR', role: 'track', a: [1.3, -3.0, 0.45], b: [1.3, 3.0, 0.45], r: 0.5, ext: true },
    ],
  },
  aa_towed: {
    name: 'AA GUN', sprite: 'aa_towed', tracked: false, soft: true, static: true, weapons: ['ac23'], eye: 1.8, sight: 0.9, size: 0.8,
    box: { L: 4.5, W: 2.4, H: 1.6, y: 0 },
    armour: { front: 4, side: 4, rear: 4, top: 2 },
    structure: 1.6, roadSpeed: 0, dugIn: true,
    components: [
      crew('gunner', -0.55, 0.25, 1.1), crew('loader', 0.55, 0.25, 1.1),
      { id: 'ammo', role: 'ammo', a: [-0.55, 0.25, 0.9], b: [0.55, 0.25, 0.9], r: 0.3 },
      { id: 'gun', role: 'gun', a: [0, 0.5, 1.3], b: [0, 2.7, 1.3], r: 0.25, ext: true },
      { id: 'turretDrive', role: 'turret', a: [0, 0.1, 0.8], r: 0.5 },
    ],
  },
  tanker: {
    name: 'FUEL TRUCK', sprite: 'tanker', tracked: false, soft: true, weapons: [], eye: 2.6, sight: 0.7, size: 1.1, box: { L: 7.5, W: 2.5, H: 3.0, y: 0 },
    armour: { front: 3, side: 3, rear: 3, top: 2 },
    structure: 2.2, roadSpeed: 15,
    components: [
      crew('driver', -0.5, 2.9, 1.8), crew('passenger', 0.5, 2.9, 1.8),
      { id: 'engine', role: 'engine', a: [0, 3.2, 1.2], r: 0.7 },
      { id: 'fuel', role: 'fuel', a: [0, -3.6, 2.0], b: [0, 0.6, 2.0], r: 1.0, ext: true },
      { id: 'wheelsF', role: 'wheels', a: [-1.1, 2.9, 0.5], b: [1.1, 2.9, 0.5], r: 0.5, ext: true },
      { id: 'wheelsR', role: 'wheels', a: [-1.1, -2.4, 0.5], b: [1.1, -2.4, 0.5], r: 0.55, ext: true },
    ],
  },
  radar: {
    name: 'SEARCH RADAR', sprite: 'radar', tracked: false, soft: true, weapons: [], radar: { search: 12000, track: 7000 }, eye: 4.5, sight: 1.0, size: 1.3,
    box: { L: 7.5, W: 2.6, H: 3.6, y: 0 },
    armour: { front: 4, side: 4, rear: 4, top: 3 },
    structure: 2.4, roadSpeed: 12,
    components: [
      crew('driver', -0.5, 2.9, 1.8), crew('operator', 0.4, -0.4, 1.8), crew('operator2', -0.4, -0.6, 1.8),
      { id: 'engine', role: 'engine', a: [0, 3.2, 1.2], r: 0.7 },
      { id: 'fuel', role: 'fuel', a: [-1.15, 0.9, 0.8], b: [-1.15, 1.9, 0.8], r: 0.35 },
      { id: 'shelter', role: 'cargo', a: [0, -1.6, 1.9], b: [0, 0.7, 1.9], r: 1.1 },
      { id: 'radar', role: 'radar', a: [-2.0, -2.85, 3.3], b: [2.0, -2.85, 3.3], r: 0.8, ext: true },
      { id: 'wheelsF', role: 'wheels', a: [-1.1, 2.9, 0.5], b: [1.1, 2.9, 0.5], r: 0.5, ext: true },
      { id: 'wheelsR', role: 'wheels', a: [-1.1, -2.4, 0.5], b: [1.1, -2.4, 0.5], r: 0.55, ext: true },
    ],
  },
  sam: {
    name: 'SAM LAUNCHER', sprite: 'sam', tracked: true, weapons: ['sam'], eye: 3.0, sight: 0.9, size: 1.2, box: { L: 6.8, W: 3.1, H: 3.2, y: 0 },
    armour: { front: 20, side: 12, rear: 10, top: 8 },
    structure: 4, roadSpeed: 14,
    components: [
      crew('driver', -0.6, 2.4, 1.0), crew('commander', -0.6, 2.0, 1.7), crew('operator', 0.5, -0.4, 1.9),
      { id: 'engine', role: 'engine', a: [0, -2.4, 1.0], b: [0, -3.2, 1.0], r: 0.8 },
      { id: 'fuel', role: 'fuel', a: [-1.0, 1.4, 0.8], b: [1.0, 1.4, 0.8], r: 0.4 },
      { id: 'ammo', role: 'ammo', a: [0, -1.5, 2.6], b: [0, 1.9, 2.9], r: 0.6, ext: true },
      { id: 'turretDrive', role: 'turret', a: [0, -0.6, 1.6], r: 0.6 },
      { id: 'gun', role: 'gun', a: [0, -0.5, 2.3], b: [0, 1.0, 2.5], r: 0.5, ext: true },
      { id: 'trackL', role: 'track', a: [-1.35, -3.1, 0.45], b: [-1.35, 3.1, 0.45], r: 0.5, ext: true },
      { id: 'trackR', role: 'track', a: [1.35, -3.1, 0.45], b: [1.35, 3.1, 0.45], r: 0.5, ext: true },
    ],
  },
  soldier: {
    name: 'INFANTRY', inf: true, weapons: ['rifle'], eye: 1.6, sight: 0.8, size: 0.25, roadSpeed: 3.5,
    box: { L: 0.5, W: 0.5, H: 1.75, y: 0 }, armour: { front: 0, side: 0, rear: 0, top: 0 }, structure: 1, components: [],
  },
};
/** Infantry roles: weapon and how they move. */
export const INF_ROLES = {
  rifle: { weapons: ['rifle'] },
  mg: { weapons: ['mg'] },
  rpg: { weapons: ['rpg', 'rifle'] },
  manpads: { weapons: ['manpads', 'rifle'] },
  mortar: { weapons: ['mortar', 'rifle'] },
};
