// @ts-check
// Gunship flight (DESIGN.md 5): commanded velocity with limited acceleration, nose yaw towards the aim point,
// altitude bands with smooth transitions, chin turret slewing within its limits.
import { TUNING } from '../data/tuning.js';
import { newGunshipDamage, gunshipPerf } from './gunshipdmg.js';

const T = TUNING.gunship, C = TUNING.cannon;
export const wrapPi = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
export const bearing = (dx, dy) => Math.atan2(dx, -dy); // clockwise from north

export function newGunship(x, y, heading = 0) {
  const band = T.startBand, alt = T.bands[band].alt;
  return {
    kind: 'gunship', x, y, vx: 0, vy: 0, ax: 0, ay: 0, heading, yawRate: 0,
    turret: heading, turretLimit: false,
    band, alt, altFrom: alt, altTo: alt, altT: 1, vz: 0,
    ammo: C.ammo, burstIdx: 1, burstLeft: 0, fireCd: 0, heat: 0, contRounds: 0, walk: { x: 0, y: 0 }, firing: false,
    lock: -1, rotor: 0, flares: 30, chaff: 30, cmCd: 0,
    dmg: newGunshipDamage(), perf: null,
  };
}

/** @param {any} g @param {{move:number[], aim:number[], noseLock:boolean, climb:boolean, descend:boolean}} ctl */
export function stepFlight(g, ctl, dt) {
  const P = g.perf = g.dmg ? gunshipPerf(g) : { speed: 1, accel: 1, yaw: 1, spin: 0, slew: 1, turretLocked: false, maxBand: 2, sensors: true, vib: 0 };
  if (g.dmg && (g.dmg.autorot || g.dmg.down)) return stepDown(g, dt);
  // altitude band
  if (g.band > P.maxBand && g.altT >= 1) startBand(g, P.maxBand);
  if (ctl.climb && g.band < P.maxBand && g.altT >= 0.6) startBand(g, g.band + 1);
  if (ctl.descend && g.band > 0 && g.altT >= 0.6) startBand(g, g.band - 1);
  const prevAlt = g.alt;
  const M = g.mass || { speed: 1, accel: 1, climb: 1 };
  if (g.altT < 1) {
    g.altT = Math.min(1, g.altT + dt / (T.bandTime / M.climb));
    const s = g.altT * g.altT * (3 - 2 * g.altT);
    g.alt = g.altFrom + (g.altTo - g.altFrom) * s;
  }
  g.vz = (g.alt - prevAlt) / dt;
  // horizontal: accelerate towards the commanded velocity
  let mx = ctl.move[0], my = ctl.move[1];
  const ml = Math.hypot(mx, my); if (ml > 1) { mx /= ml; my /= ml; }
  const fwdx = Math.sin(g.heading), fwdy = -Math.cos(g.heading);
  let vmax = T.cruise;
  if (ml > 0.01) {
    const cosA = (mx * fwdx + my * fwdy) / Math.max(ml, 1e-6);
    const c0 = Math.cos(T.sprintCone);
    vmax = cosA >= c0 ? T.sprint : cosA > 0 ? T.cruise + (T.sprint - T.cruise) * Math.max(0, (cosA - 0.2) / (c0 - 0.2)) : T.cruise;
  }
  if (g.band === 0) vmax = Math.min(vmax, T.noeMax);
  vmax *= P.speed * M.speed;
  const tx = mx * vmax, ty = my * vmax;
  let dx = tx - g.vx, dy = ty - g.vy;
  const dl = Math.hypot(dx, dy);
  const opposing = g.vx * dx + g.vy * dy < 0;
  const amax = (opposing ? T.brake : T.accel) * P.accel * M.accel * dt;
  if (dl > amax) { dx *= amax / dl; dy *= amax / dl; }
  g.ax = dx / dt; g.ay = dy / dt;
  g.vx += dx; g.vy += dy;
  g.x += g.vx * dt; g.y += g.vy * dt;
  // nose: yaw towards the aim point at a limited rate, unless locked
  const ax = ctl.aim[0] - g.x, ay = ctl.aim[1] - g.y;
  let want = 0;
  if (!ctl.noseLock && Math.hypot(ax, ay) > 4) want = wrapPi(bearing(ax, ay) - g.heading);
  // rate that would stop exactly at the target: sqrt(2 a |err|)
  const target = Math.sign(want) * Math.min(T.yawRate * P.yaw, Math.sqrt(2 * T.yawAccel * P.yaw * Math.abs(want))) + P.spin;
  const dr = target - g.yawRate, mr = T.yawAccel * P.yaw * dt;
  if (!P.spin && !ctl.noseLock && Math.abs(want) < 2e-3 && Math.abs(g.yawRate) < 0.05) { g.heading = wrapPi(g.heading + want); g.yawRate = 0; } // settle, no chatter
  else {
    g.yawRate += Math.max(-mr, Math.min(mr, dr));
    g.heading = wrapPi(g.heading + g.yawRate * dt);
  }
  // turret: slews towards the aim bearing within +-limit of the nose
  const aimB = bearing(ax, ay);
  let rel = P.turretLocked ? 0 : wrapPi(aimB - g.heading);
  g.turretLimit = P.turretLocked || Math.abs(rel) > C.turretLimit;
  rel = Math.max(-C.turretLimit, Math.min(C.turretLimit, rel));
  const cur = wrapPi(g.turret - g.heading);
  const step = Math.max(-C.slew * P.slew * dt, Math.min(C.slew * P.slew * dt, wrapPi(rel - cur)));
  g.turret = wrapPi(g.heading + Math.max(-C.turretLimit, Math.min(C.turretLimit, cur + step)));
  g.rotor += dt * 2 * Math.PI * 4.8;
}

/**
 * Going down: autorotation (both engines out or no fuel) glides down over about 8 s, keeping some control of the
 * direction; a rotor failure or a dead pilot falls. g.dmg.down becomes 'landed' or 'crashed' on the ground
 * (the world decides which from what is under it).
 */
function stepDown(g, dt) {
  const d = g.dmg, falling = d.down === 'rotor' || d.down === 'pilot';
  if (d.down === 'landed' || d.down === 'crashed') { g.vx = g.vy = 0; g.vz = 0; g.yawRate = 0; return; }
  const sink = falling ? 9 + g.alt * 0.5 : Math.max(3, g.alt / 7);
  const prev = g.alt;
  g.alt = Math.max(0, g.alt - sink * dt);
  g.vz = (g.alt - prev) / dt;
  const drag = Math.exp(-dt * (falling ? 0.4 : 0.25));
  g.vx *= drag; g.vy *= drag;
  g.x += g.vx * dt; g.y += g.vy * dt;
  if (falling) { g.yawRate += dt * 1.5; g.heading = wrapPi(g.heading + g.yawRate * dt); }
  g.altT = 1; g.altFrom = g.altTo = g.alt;
  g.rotor += dt * 2 * Math.PI * (falling && d.down === 'rotor' ? 0.5 : 4.2);
  if (g.alt <= 0) d.down = falling ? 'crashed' : 'landing'; // the world turns 'landing' into landed or crashed
}

export function startBand(g, b) { g.band = b; g.altFrom = g.alt; g.altTo = T.bands[b].alt; g.altT = 0; }

/** Sprite scale for the altitude (DESIGN 5: 1.0 / 1.06 / 1.15, blended through transitions). */
export function altScale(alt) {
  const B = T.bands;
  if (alt <= B[1].alt) return B[0].scale + (B[1].scale - B[0].scale) * Math.max(0, (alt - B[0].alt) / (B[1].alt - B[0].alt));
  return B[1].scale + (B[2].scale - B[1].scale) * Math.min(1, (alt - B[1].alt) / (B[2].alt - B[1].alt));
}
