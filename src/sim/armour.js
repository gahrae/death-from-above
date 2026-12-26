// @ts-check
// Armour by facing, penetration with obliquity, behind-armour and external component damage, graded results.
// WEAPONS.md 5, DESIGN.md 8.2. Pure: runs in Node.
import { UNIT_CLASSES } from '../data/units.js';

const MAX_OBLIQUITY = 3; // armour x 1/cos(angle), capped

/** Fresh damage state for a unit of a class. */
export function damageState(kind) {
  const cls = UNIT_CLASSES[kind];
  const hp = {}; for (const c of cls.components) hp[c.id] = 1;
  return { hp, structure: cls.structure, suppression: 0, mobility: false, firepower: false, bailed: false, destroyed: false, burning: 0, cookoff: 0, fireOut: false, cause: '' };
}

/** Squared distance between segments p0-p1 and q0-q1 (3D arrays). */
function segSegD2(p0, p1, q0, q1) {
  const d1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], d2 = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]];
  const r = [p0[0] - q0[0], p0[1] - q0[1], p0[2] - q0[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s = 0, t = 0;
  if (a < 1e-9 && e < 1e-9) { s = t = 0; }
  else if (a < 1e-9) { t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = dot(d1, r);
    if (e < 1e-9) { s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  const dx = r[0] + d1[0] * s - d2[0] * t, dy = r[1] + d1[1] * s - d2[1] * t, dz = r[2] + d1[2] * s - d2[2] * t;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Resolve one hit on a unit.
 * @param {any} unit  { kind, dmg }
 * @param {{face:string, cos:number, local:number[], dirLocal:number[]}} hit  from sweepBox
 * @param {{pen:number, penSpread:number, spall:number}} round
 * @param {{next:()=>number}} rng
 * @returns {{pen:boolean, armour:number, effective:number, penValue:number, events:string[], hitComps:string[]}}
 */
export function resolveHit(unit, hit, round, rng) {
  const cls = UNIT_CLASSES[unit.kind], d = unit.dmg;
  const armour = cls.armour[hit.face];
  const effective = armour / Math.max(1 / MAX_OBLIQUITY, hit.cos);
  const penValue = round.pen * (1 + (rng.next() * 2 - 1) * round.penSpread);
  const pen = penValue > effective;
  const hitComps = [];
  const p = hit.local, dir = hit.dirLocal;
  if (pen) {
    // behind-armour spall: a cone along the shot line, about 2.2 m deep
    const q1 = [p[0] + dir[0] * 2.2, p[1] + dir[1] * 2.2, p[2] + dir[2] * 2.2];
    for (const c of cls.components) {
      const b = c.b || c.a, rr = c.r + 0.5;
      if (segSegD2(p, q1, c.a, b) < rr * rr && rng.next() < 0.85) { d.hp[c.id] -= round.spall * (0.6 + 0.8 * rng.next()); hitComps.push(c.id); }
    }
    d.structure -= round.spall * (cls.soft ? 1 : 0.7);
    d.suppression = Math.min(1, d.suppression + 0.35);
  } else {
    d.suppression = Math.min(1, d.suppression + 0.12);
  }
  // external components near the impact are damaged either way (tracks, wheels, optics, the gun barrel)
  for (const c of cls.components) {
    if (!c.ext) continue;
    const b = c.b || c.a, rr = c.r + 0.3;
    if (segSegD2(p, p, c.a, b) < rr * rr && rng.next() < 0.7) { d.hp[c.id] -= round.spall * 0.55 * (0.6 + 0.8 * rng.next()); if (!hitComps.includes(c.id)) hitComps.push(c.id); }
  }
  const events = updateState(unit, rng);
  return { pen, armour, effective, penValue, events, hitComps };
}

/** Blast fragments against soft-skinned units (trucks; infantry later). */
export function resolveFrag(unit, dist, radius, round, rng) {
  const cls = UNIT_CLASSES[unit.kind];
  if (!cls.soft || dist > radius) return [];
  const d = unit.dmg, k = 1 - dist / radius;
  d.structure -= round.spall * 0.35 * k;
  d.suppression = Math.min(1, d.suppression + 0.2 * k);
  for (const c of cls.components) if ((c.role === 'wheels' || c.role === 'crew' || c.role === 'fuel') && rng.next() < 0.18 * k) d.hp[c.id] -= 0.35;
  return updateState(unit, rng);
}

/** Recompute graded results from component health; returns newly reached states. */
export function updateState(unit, rng) {
  const cls = UNIT_CLASSES[unit.kind], d = unit.dmg, ev = [];
  if (d.destroyed) return ev;
  const dead = (id) => d.hp[id] !== undefined && d.hp[id] <= 0;
  const crew = cls.components.filter((c) => c.role === 'crew');
  const crewDead = crew.filter((c) => dead(c.id)).length;
  const mob = cls.components.some((c) => (c.role === 'track' || c.role === 'wheels' || c.role === 'engine') && dead(c.id)) || dead('driver');
  const fp = (cls.components.some((c) => c.role === 'gun' || c.role === 'turret') && (dead('gun') || dead('turretDrive') || (dead('gunner') && dead('commander')))) || dead('radar');
  if (mob && !d.mobility) { d.mobility = true; ev.push('MOBILITY'); }
  if (fp && !d.firepower) { d.firepower = true; ev.push('FIREPOWER'); }
  // fuel or engine destroyed may start a fire; ammunition destroyed may cook off
  if (!d.burning && !d.fireOut && (dead('fuel') || dead('engine'))) {
    const chance = dead('fuel') ? (cls.soft ? 0.85 : 0.5) : 0.25;
    if (rng.next() < chance) { d.burning = 0.001; ev.push('FIRE'); } else d.fireOut = true;
  }
  if (!d.cookoff && dead('ammo') && rng.next() < (unit.kind === 'mbt' ? 0.5 : 0.7)) { d.cookoff = 0.001; ev.push('COOKOFF'); }
  if (!d.bailed && crew.length && (crewDead * 2 >= crew.length || d.burning > 0 || d.cookoff > 0)) { d.bailed = true; ev.push('BAILED'); }
  if (d.structure <= 0) { d.destroyed = true; d.cause = 'structure'; ev.push('DESTROYED'); }
  return ev;
}

/** Fires and cook-offs develop over time. Returns new events. @param {number} dt */
export function tickDamage(unit, dt, rng) {
  const d = unit.dmg, ev = [];
  d.suppression = Math.max(0, d.suppression - dt * 0.08);
  if (d.destroyed) return ev;
  if (d.cookoff > 0) {
    d.cookoff += dt;
    if (d.cookoff > 1.5 + rng.next() * 0.02 * 60) { d.destroyed = true; d.cause = 'cookoff'; ev.push('DESTROYED'); }
  } else if (d.burning > 0) {
    d.burning += dt;
    // a tank's fire suppression may put out an engine fire; soft vehicles burn out
    if (unit.kind === 'mbt' && !d.fireOut && d.burning > 4) { d.fireOut = true; if (rng.next() < 0.5) { d.burning = 0; ev.push('FIRE OUT'); return ev; } }
    const limit = unit.kind === 'truck' ? 8 : unit.kind === 'ifv' ? 18 : 30;
    if (d.burning > limit) { d.destroyed = true; d.cause = 'fire'; ev.push('DESTROYED'); }
  }
  return ev;
}
