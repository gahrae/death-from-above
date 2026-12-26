// @ts-check
// The wingman (DESIGN 9): a second gunship flown by the computer, with simple orders: follow, engage my target, engage
// at will, hold here, return to the FARP. It flies a simple kinematic model at the leader's altitude band, fires real
// 30 mm rounds and unguided missiles (aimed with lead) at targets the coalition has spotted, takes real hits from
// enemy gunners (who see it as they see any low helicopter close by), rearms and repairs on the pad, and can be lost.
// Pure: runs in Node.
import { solveAim } from './ballistics.js';
import { bearing, wrapPi } from './flight.js';
import { UNIT_CLASSES } from '../data/units.js';
import { TUNING } from '../data/tuning.js';

export const ORDERS = ['follow', 'target', 'free', 'hold', 'rtb'];
export const ORDER_TEXT = { follow: 'FOLLOWING', target: 'ENGAGING YOUR TARGET', free: 'ENGAGING AT WILL', hold: 'HOLDING HERE', rtb: 'RETURNING TO ANVIL' };
const VMAX = 50, ACC = 7, STANDOFF = 850, GUN_RANGE = 1500, MSL_RANGE = 2600, AMMO = 300, MISSILES = 4;
const R = 4.5; // m, hit sphere

export function newWingman(x, y, heading, hp = 1) {
  return { id: 'wing', side: 'blue', name: 'SABER 2-2', x, y, z: 0, alt: 5, vx: 0, vy: 0, heading, turret: 0, rotor: 0, hp, down: false, order: 'follow',
    holdAt: null, target: null, ammo: AMMO, missiles: MISSILES, cd: 0, burst: 0, mcd: 4, pad: false, firedT: -99, _rounds: 0, hitT: -9 };
}

/** One tick. w: the world (its player is the leader). */
export function stepWingman(w, m, dt) {
  if (m.down) return;
  const g = w.player;
  m.rotor = (m.rotor + dt * 38) % 6.283;
  // ---- where to be
  let goal = null, face = null, alt = g ? g.alt : 25;
  const farp = w.farps.find((f) => !f.lz);
  if (m.order === 'rtb' && farp) { goal = { x: farp.x + 22, y: farp.y }; alt = 5; }
  else if (m.order === 'hold' && m.holdAt) goal = m.holdAt;
  else if (m.order === 'target' || m.order === 'free') {
    const t = pickTarget(w, m);
    m.target = t ? t.id : null;
    if (t) { // stand off on the line from the target towards the leader
      const ax = g ? g.x - t.x : m.x - t.x, ay = g ? g.y - t.y : m.y - t.y, al = Math.hypot(ax, ay) || 1, d = Math.min(STANDOFF, Math.hypot(m.x - t.x, m.y - t.y));
      goal = { x: t.x + ax / al * Math.max(500, d) + ay / al * 120, y: t.y + ay / al * Math.max(500, d) - ax / al * 120 }; face = t;
    }
  }
  if (!goal && g) { // follow: behind and to the right of the leader
    const fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    goal = { x: g.x - fx * 45 - fy * 40, y: g.y - fy * 45 + fx * 40 };
  }
  if (!goal) goal = { x: m.x, y: m.y };
  // ---- fly there (speed limit by distance, simple acceleration)
  const dx = goal.x - m.x, dy = goal.y - m.y, d = Math.hypot(dx, dy), vw = Math.min(VMAX, d * 0.5), wx = d > 0.5 ? dx / d * vw : 0, wy = d > 0.5 ? dy / d * vw : 0;
  const ax = wx - m.vx, ay = wy - m.vy, al = Math.hypot(ax, ay), k = Math.min(1, ACC * dt / (al || 1));
  m.vx += ax * k; m.vy += ay * k;
  m.x += m.vx * dt; m.y += m.vy * dt;
  if (w.terrain) { const S = w.terrain.size; m.x = Math.max(30, Math.min(S - 30, m.x)); m.y = Math.max(30, Math.min(S - 30, m.y)); }
  const sp = Math.hypot(m.vx, m.vy);
  const wantH = face ? bearing(face.x - m.x, face.y - m.y) : sp > 3 ? bearing(m.vx, m.vy) : m.heading;
  m.heading = wrapPi(m.heading + Math.max(-1.2 * dt, Math.min(1.2 * dt, wrapPi(wantH - m.heading))));
  // altitude: the leader's band, but clear of the trees and buildings below
  const top = w.terrain ? w.terrain.topAt(m.x, m.y) - w.groundAt(m.x, m.y) : 0;
  const altGoal = m.order === 'rtb' && d < 8 ? 0.7 : Math.max(alt, top + 4);
  m.alt += Math.max(-4 * dt, Math.min(4 * dt, altGoal - m.alt));
  m.z = w.groundAt(m.x, m.y) + m.alt;
  // ---- on the pad: rearm and repair, then back to the leader
  m.pad = m.order === 'rtb' && d < 8 && m.alt < 1.5;
  if (m.pad) {
    m.ammo = Math.min(AMMO, m.ammo + 30 * dt); m.mcd -= dt; if (m.mcd <= 0 && m.missiles < MISSILES) { m.missiles++; m.mcd = 4; }
    m.hp = Math.min(1, m.hp + 0.02 * dt);
    if (m.ammo >= AMMO && m.missiles >= MISSILES && m.hp >= 0.95) { setOrder(w, m, 'follow'); }
    return;
  }
  // ---- low on everything or badly hit: go home
  if (m.order !== 'rtb' && (m.hp < 0.35 || (m.ammo < 20 && m.missiles === 0))) setOrder(w, m, 'rtb', m.hp < 0.35 ? 'HIT. RETURNING TO ANVIL.' : 'WINCHESTER. RETURNING TO ANVIL.');
  // ---- shoot
  m.cd -= dt; m.mcd -= dt;
  const tu = m.target != null ? w.unitById(m.target) : null;
  if (tu && !tu.dmg.destroyed && (m.order === 'target' || m.order === 'free')) shootAt(w, m, tu);
}

export function setOrder(w, m, order, text) {
  if (!m || m.down || !ORDERS.includes(order)) return;
  m.order = order;
  if (order === 'hold') m.holdAt = { x: m.x, y: m.y };
  w.events.push({ t: 'radio', what: m.name + '  ' + (text || ORDER_TEXT[order] + '.'), wing: true });
}

/** A target: the leader's lock (engage my target), or the nearest spotted enemy within reach (at will). */
function pickTarget(w, m) {
  const g = w.player, T = w.spot.table('blue');
  if (m.order === 'target') {
    const u = g && g.lock >= 0 ? w.unitById(g.lock) : null;
    return u && !u.dmg.destroyed && !u.inf ? u : null;
  }
  const keep = m.target != null ? w.unitById(m.target) : null;
  if (keep && !keep.dmg.destroyed && !keep.dmg.bailed && T.get(keep.id)) return keep;
  let best = null, bs = Infinity;
  const ax = g ? g.x : m.x, ay = g ? g.y : m.y;
  for (const c of T.values()) {
    if (!c.seen || c.wreck) continue;
    const u = w.unitById(c.id); if (!u || u.side !== 'red' || u.dmg.destroyed || u.dmg.bailed || u.offmap || (u.inf && u.dmg.dead)) continue;
    const r = Math.hypot(u.x - ax, u.y - ay); if (r > 1800) continue;
    const cls = UNIT_CLASSES[u.kind], pri = cls.weapons.some((k) => k === 'ac23' || k === 'manpads') ? 0.5 : u.inf ? 1.6 : 1; // AA first
    const s = r * pri; if (s < bs) { bs = s; best = u; }
  }
  return best;
}

const GUN = { name: '2-2 30 MM', v0: TUNING.cannon.muzzle, drag: TUNING.cannon.drag, pen: TUNING.cannon.pen, penSpread: TUNING.cannon.penSpread, spall: TUNING.cannon.spall, frag: TUNING.cannon.fragRadius, calibre: 30, tracer: 3, boom: 0 };
const MSL = { name: '2-2 MISSILE', v0: 320, drag: 0, pen: 800, penSpread: 0.1, spall: 2.2, frag: 3, calibre: 120, boom: 0.55, tracer: 1 };

function shootAt(w, m, u) {
  const r = Math.hypot(u.x - m.x, u.y - m.y);
  const cls = UNIT_CLASSES[u.kind], tz = w.groundAt(u.x, u.y) + (u.inf ? 0.8 : cls.box.H * 0.5);
  if (w.los && w.los.trace(m.x, m.y, m.z - 0.5, u.x, u.y, tz, 1.5, 4) < 0.3) return;
  const armour = !u.inf && !cls.soft && cls.armour && cls.armour.front >= 100;
  const useMsl = m.missiles > 0 && m.mcd <= 0 && r < MSL_RANGE && (armour || r > GUN_RANGE) && !u.inf;
  if (!useMsl && (r > GUN_RANGE || m.ammo <= 0 || armour)) return;
  if (!useMsl && m.cd > 0) return;
  const D = useMsl ? MSL : GUN, from = { x: m.x + Math.sin(m.heading) * 3, y: m.y - Math.cos(m.heading) * 3, z: m.z - 1 };
  const tof = r / D.v0 * (1 + D.drag * r * 0.6);
  const sol = solveAim(from, { x: u.x + (u.vx || 0) * tof, y: u.y + (u.vy || 0) * tof, z: tz }, D.v0, D.drag);
  let { x: dx, y: dy, z: dz } = sol.dir;
  const s = (useMsl ? 0.0012 : 0.004) * (Math.hypot(m.vx, m.vy) > 5 ? 2 : 1);
  dx += w.rng.normal() * s; dy += w.rng.normal() * s; dz += w.rng.normal() * s * 0.5;
  const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
  w.spawnRound(from, dx, dy, dz, D, m);
  m.firedT = w.time;
  if (useMsl) { m.missiles--; m.mcd = 6; w.events.push({ t: 'rocket', x: from.x, y: from.y, z: from.z, dir: [Math.sin(m.heading), -Math.cos(m.heading)], wing: true }); return; }
  m.ammo--; m.burst = (m.burst || 0) + 1;
  m.cd = m.burst >= 8 ? (m.burst = 0, 1.8) : 0.1;
}

/** A round (segment p -> its previous position) against the wingman: f along the segment, or -1. */
export function sweepWingman(m, p) {
  if (!m || m.down) return -1;
  const ex = p.x - p.px, ey = p.y - p.py, ez = p.z - p.pz, l2 = ex * ex + ey * ey + ez * ez || 1;
  let f = ((m.x - p.px) * ex + (m.y - p.py) * ey + (m.z - p.pz) * ez) / l2; f = Math.max(0, Math.min(1, f));
  const d = Math.hypot(p.px + ex * f - m.x, p.py + ey * f - m.y, p.pz + ez * f - m.z);
  return d < R ? f : -1;
}
/** A hit on the wingman: hit points by calibre; at zero it goes down. */
export function hitWingman(w, m, p) {
  const c = p.w.calibre || 7.62, dmg = c < 10 ? 0.03 : c < 20 ? 0.07 : c < 50 ? 0.12 : 0.5;
  if (w.rng.next() > (c < 10 ? 0.35 : 0.7)) return; // most rounds strike something that doesn't matter
  m.hp -= dmg; m.hitT = w.time;
  w.events.push({ t: 'impact', x: m.x, y: m.y, z: m.z, mat: 'metal', pen: true, calibre: c, wing: true });
  if (m.hp <= 0 && !m.down) {
    m.down = true; m.vx = m.vy = 0;
    const z = w.groundAt(m.x, m.y);
    w.events.push({ t: 'explode', x: m.x, y: m.y, z, size: 1.6 });
    w.events.push({ t: 'radio', what: 'SABER 2-1, 2-2 IS GOING DOWN.', wing: true });
    w.events.push({ t: 'wingman', what: 'lost' });
  }
}
/** Seen by an enemy at o (eye height ez)? Close, low helicopters are seen; far ones only when firing. */
export function wingSeenBy(w, m, o, ez, range) {
  if (!m || m.down || m.pad) return false;
  const r = Math.hypot(m.x - o.x, m.y - o.y); if (r > range) return false;
  const reach = (w.time - m.firedT < 4 ? 2200 : 1100) * (w.diff ? w.diff.spot : 1);
  if (r > reach) return false;
  return w.los.trace(o.x, o.y, ez, m.x, m.y, m.z, 1.5, 4) > 0.3;
}
