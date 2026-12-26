// @ts-check
// Gunship component damage (DESIGN.md 8.1): no hit points, named components whose state changes how it flies and
// fights. Hits pick a component by where the shot comes from relative to the nose, and calibre decides whether it
// gets through the armour. Pure: runs in Node.

export const GS_COMPONENTS = ['eng1', 'eng2', 'rotor', 'tail', 'hyd', 'fuel', 'sensors', 'turret', 'pilot', 'gunner'];
export const GS_LABEL = { eng1: 'ENG1', eng2: 'ENG2', rotor: 'ROTOR', tail: 'T/R', hyd: 'HYD', fuel: 'FUEL', sensors: 'SENS', turret: 'TURRET', pilot: 'PILOT', gunner: 'GUNNER' };
const ARMOURED = { pilot: 1, gunner: 1, eng1: 1, eng2: 1 }; // cockpit tub and engine bays resist small arms

// component weights by aspect of the incoming fire
const W = {
  front: { pilot: 0.12, gunner: 0.16, sensors: 0.16, turret: 0.12, hyd: 0.07, fuel: 0.06, eng1: 0.05, eng2: 0.05, rotor: 0.13, tail: 0.08 },
  side:  { eng1: 0.11, eng2: 0.11, fuel: 0.14, hyd: 0.11, pilot: 0.08, gunner: 0.08, rotor: 0.13, tail: 0.13, sensors: 0.04, turret: 0.07 },
  rear:  { tail: 0.3, eng1: 0.13, eng2: 0.13, rotor: 0.12, hyd: 0.1, fuel: 0.1, pilot: 0.04, gunner: 0.03, sensors: 0.02, turret: 0.03 },
  below: { fuel: 0.2, hyd: 0.16, turret: 0.14, sensors: 0.1, gunner: 0.1, pilot: 0.08, eng1: 0.06, eng2: 0.06, rotor: 0.05, tail: 0.05 },
};

export function newGunshipDamage() {
  const hp = {}; for (const c of GS_COMPONENTS) hp[c] = 1;
  return { hp, fire: 0, fireEngine: '', autorot: false, down: '', fuel: 42 * 60, leak: 0, vib: 0, lastHit: -9 };
}
/** 'ok' | 'dmg' | 'dead' */
export const compState = (hp) => (hp > 0.6 ? 'ok' : hp > 0 ? 'dmg' : 'dead');

function pick(weights, rng) {
  let s = 0; for (const k in weights) s += weights[k];
  let r = rng.next() * s;
  for (const k in weights) { r -= weights[k]; if (r <= 0) return k; }
  return 'rotor';
}

/**
 * Aspect of incoming fire. dir: unit vector from the gunship towards where the shot came from (world x, y, z).
 * @returns {'front'|'side'|'rear'|'below'}
 */
export function aspect(heading, dir) {
  const h = Math.hypot(dir[0], dir[1]);
  if (dir[2] < -0.75 * Math.hypot(h, dir[2])) return 'below';
  const fx = Math.sin(heading), fy = -Math.cos(heading), c = (dir[0] * fx + dir[1] * fy) / (h || 1);
  return c > 0.7 ? 'front' : c < -0.6 ? 'rear' : 'side';
}

/**
 * One projectile hit (or a fragment strike). calibre mm; frag: true for missile/shell fragments.
 * @returns {string[]} events: 'HIT <COMP>' / '<COMP> DAMAGED' / '<COMP> DESTROYED'
 */
export function resolveGunshipHit(g, dir, calibre, rng, frag = false) {
  const d = g.dmg, ev = [];
  const comp = pick(W[aspect(g.heading, dir)], rng);
  let p, dmg;
  if (frag) { p = 0.9; dmg = 0.2 + rng.next() * 0.5; }
  else if (calibre < 10) { p = ARMOURED[comp] ? 0.03 : (g.upg && g.upg.armour ? 0.05 : 0.12); dmg = 0.12 + rng.next() * 0.15; }
  else if (calibre < 20) { p = ARMOURED[comp] ? (g.upg && g.upg.armour ? 0.06 : 0.3) : (g.upg && g.upg.armour ? 0.4 : 0.6); dmg = 0.2 + rng.next() * 0.25; }
  else if (calibre < 50) { p = ARMOURED[comp] ? 0.25 : 0.5; dmg = 0.25 + rng.next() * 0.3; } // most strike structure
  else { p = 1; dmg = 0.8 + rng.next() * 0.5; }
  d.vib = Math.max(d.vib, Math.min(1, calibre / 40));
  if (rng.next() > p) return ev;
  const before = compState(d.hp[comp]);
  d.hp[comp] = Math.max(-1, d.hp[comp] - dmg);
  const after = compState(d.hp[comp]);
  if (after !== before) ev.push(GS_LABEL[comp] + (after === 'dead' ? ' DESTROYED' : ' DAMAGED'));
  else ev.push('HIT ' + GS_LABEL[comp]);
  // consequences
  if (comp === 'fuel' && after !== 'ok') d.leak = after === 'dead' ? 3 : 1.5;
  if ((comp === 'fuel' || comp === 'eng1' || comp === 'eng2') && after === 'dead' && !d.fire && rng.next() < (g.upg && g.upg.tanks ? 0.15 : 0.35)) { d.fire = 0.001; d.fireEngine = comp === 'eng2' ? 'eng2' : 'eng1'; ev.push('FIRE ' + GS_LABEL[d.fireEngine]); }
  if (comp === 'rotor' && after === 'dead' && before !== 'dead') { d.down = d.down || 'rotor'; ev.push('ROTOR FAILURE'); }
  if (comp === 'pilot' && after === 'dead' && before !== 'dead') { d.down = d.down || 'pilot'; ev.push('PILOT KILLED'); }
  if (d.hp.eng1 <= 0 && d.hp.eng2 <= 0 && !d.autorot) { d.autorot = true; ev.push('DUAL ENGINE FAILURE'); }
  return ev;
}

/** Fragment damage from a missile or shell bursting at distance r (m). */
export function resolveGunshipFrag(g, dir, r, lethalR, rng) {
  const ev = [], n = r < lethalR * 0.4 ? 5 : r < lethalR ? 3 : 1;
  for (let i = 0; i < n; i++) if (rng.next() < 1 - r / (lethalR * 1.6)) ev.push(...resolveGunshipHit(g, dir, 0, rng, true));
  return ev;
}

/** Fires, leaks and fuel burn over time. @returns {string[]} */
export function tickGunshipDamage(g, dt, rng) {
  const d = g.dmg, ev = [];
  d.fuel -= dt * (1 + d.leak) * (g.mass ? g.mass.burn : 1);
  if (d.leak > 0) d.leak = Math.max(g.upg && g.upg.tanks ? 0.1 : 0.3, d.leak - dt / (g.upg && g.upg.tanks ? 10 : 30) * d.leak); // self-sealing slows the leak
  d.vib = Math.max(0, d.vib - dt * 2);
  if (d.fire > 0) {
    d.fire += dt;
    if (d.fire > 25) { const e = d.fireEngine; if (d.hp[e] > 0) { d.hp[e] = -1; ev.push(GS_LABEL[e] + ' DESTROYED'); } d.fire = 0; ev.push('FIRE OUT'); if (d.hp.eng1 <= 0 && d.hp.eng2 <= 0 && !d.autorot) { d.autorot = true; ev.push('DUAL ENGINE FAILURE'); } }
  }
  if (d.fuel <= 0 && !d.autorot) { d.autorot = true; ev.push('FUEL EXHAUSTED'); }
  return ev;
}

/** Flight and weapon performance from the damage state. */
export function gunshipPerf(g) {
  const h = g.dmg.hp, st = (c) => compState(h[c]);
  let power = 1, engOut = 0;
  for (const e of ['eng1', 'eng2']) { if (st(e) === 'dmg') power *= 0.9; if (st(e) === 'dead') { power *= 0.65; engOut++; } }
  const hyd = st('hyd'), tail = st('tail'), tur = st('turret');
  return {
    speed: power,                                     // one engine out: top speed -35 %
    accel: (hyd === 'dead' ? 0.45 : hyd === 'dmg' ? 0.7 : 1) * power,
    yaw: tail === 'dead' ? 0.5 : tail === 'dmg' ? 0.8 : 1,
    spin: tail === 'dead' ? 0.35 : 0,                 // rad/s drift with the tail rotor gone
    slew: (hyd === 'dead' ? 0.3 : hyd === 'dmg' ? 0.6 : 1) * (tur === 'dmg' ? 0.5 : 1),
    turretLocked: tur === 'dead' || st('gunner') === 'dead',
    maxBand: engOut ? 1 : 2,
    sensors: st('sensors') !== 'dead',
    vib: Math.max(g.dmg.vib, st('rotor') === 'dmg' ? 0.35 : 0),
  };
}
