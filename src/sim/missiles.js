// @ts-check
// Missiles against the gunship and its countermeasures (WEAPONS.md 3.5, 8). IR missiles (MANPADS) fly proportional
// navigation towards the gunship or a flare; flares decoy only when released between launch and ~1.5 s before
// impact; a seeker that loses its target behind terrain or trees for 0.5 s flies on unguided. Chaff breaks radar
// tracks for a few seconds. Pure: runs in Node.
import { resolveGunshipFrag } from './gunshipdmg.js';
import { PLAYER_ID } from './spotting.js';

const G = 9.81;
export const IR = { boost: 2.4, thrust: 260, drag: 1.4e-4, maxT: 11, nav: 4, maxAcc: 240, fuze: 6, lethal: 10, fov: 0.45, decoy: 0.75, lateWindow: 1.5 };
// radar SAM (command-guided from the site's radar): flares do nothing; it flies on only while the radar holds the track
export const SAM = { boost: 4, thrust: 200, drag: 1.0e-4, maxT: 22, nav: 4, maxAcc: 200, fuze: 9, lethal: 13, lostGrace: 1.2 };

export class Missiles {
  constructor(world) { this.w = world; this.list = []; this.flares = []; this.chaffT = -99; this.nextId = 1; }
  /** Launch an IR missile from a point at the gunship. */
  launchIR(from, owner) {
    const g = this.w.player; if (!g) return null;
    const tz = this.w.groundAt(g.x, g.y) + g.alt;
    const dx = g.x - from.x, dy = g.y - from.y, dz = tz - from.z, L = Math.hypot(dx, dy, dz) || 1;
    const m = { id: this.nextId++, x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z, vx: dx / L * 30, vy: dy / L * 30, vz: dz / L * 30 + 8, t: 0, target: 'player', lostT: 0, guided: true, owner: owner.id, side: owner.side, kind: 'ir', alive: true };
    this.list.push(m);
    this.w.events.push({ t: 'launch', x: from.x, y: from.y, z: from.z, id: m.id, kind: 'ir', owner: owner.id });
    return m;
  }
  /** Launch a radar SAM from a launcher; link is the search radar that guides it. */
  launchRadar(from, owner, link) {
    const g = this.w.player; if (!g) return null;
    const tz = this.w.groundAt(g.x, g.y) + g.alt;
    const dx = g.x - from.x, dy = g.y - from.y, dz = tz - from.z, L = Math.hypot(dx, dy, dz) || 1;
    const m = { id: this.nextId++, x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z, vx: dx / L * 25, vy: dy / L * 25, vz: dz / L * 25 + 22, t: 0, target: 'player', lostT: 0, guided: true, owner: owner.id, side: owner.side, kind: 'radar', link, alive: true };
    this.list.push(m);
    this.w.events.push({ t: 'launch', x: from.x, y: from.y, z: from.z, id: m.id, kind: 'radar', owner: owner.id });
    return m;
  }
  /** Release a flare pair and a chaff bundle. */
  dispense(g) {
    const w = this.w, z = w.groundAt(g.x, g.y) + g.alt, r = w.rng;
    for (const s of [-1, 1]) {
      const a = g.heading + s * (Math.PI / 2 + r.range(-0.3, 0.3));
      const f = { x: g.x, y: g.y, z: z - 1, vx: g.vx + Math.sin(a) * 18, vy: g.vy - Math.cos(a) * 18, vz: -4, t: 0, life: 3.5, alive: true };
      this.flares.push(f);
      // flares decoy missiles already in flight, only if released early enough before impact
      for (const m of this.list) {
        if (!m.alive || m.target !== 'player' || !m.guided || m.kind === 'radar') continue;
        const rr = Math.hypot(g.x - m.x, g.y - m.y, z - m.z), vc = Math.max(50, Math.hypot(m.vx, m.vy, m.vz));
        if (rr / vc > IR.lateWindow && r.next() < IR.decoy) { m.target = f; w.events.push({ t: 'decoyed', id: m.id }); }
      }
    }
    this.chaffT = w.time + 2.8;
    w.events.push({ t: 'cm', x: g.x, y: g.y, z });
    // radar trackers lose the track with a good chance
    for (const u of w.units) if (u.radarTrack && r.next() < 0.7) { u.radarTrack = false; u.radarBreakT = w.time + 2.8; }
  }
  targetPos(m) {
    const g = this.w.player;
    if (m.target === 'player') return g ? { x: g.x, y: g.y, z: this.w.groundAt(g.x, g.y) + g.alt, vx: g.vx, vy: g.vy, vz: g.vz || 0 } : null;
    const f = m.target; return f && f.alive ? f : null;
  }
  update(dt) {
    const w = this.w, g = w.player;
    for (const f of this.flares) { if (!f.alive) continue; f.t += dt; f.vz -= G * 0.3 * dt; f.vx *= Math.exp(-dt * 1.5); f.vy *= Math.exp(-dt * 1.5); f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt; if (f.t > f.life || f.z < w.groundAt(f.x, f.y)) f.alive = false; }
    this.flares = this.flares.filter((f) => f.alive);
    for (const m of this.list) {
      if (!m.alive) continue;
      m.px = m.x; m.py = m.y; m.pz = m.z; m.t += dt;
      let T = this.targetPos(m);
      const P = m.kind === 'radar' ? SAM : IR;
      // command guidance: the radar must hold its track (chaff or masking breaks it)
      if (m.kind === 'radar' && m.guided && (w.tick + m.id) % 12 === 0) {
        const R = w.unitById(m.link), ok = !!R && !R.dmg.destroyed && !R.dmg.bailed && R.radarTrack && !(R.dmg.hp.radar <= 0);
        m.lostT = ok ? 0 : m.lostT + 0.1;
        if (m.lostT > SAM.lostGrace) { m.guided = false; w.events.push({ t: 'lost', id: m.id }); }
      }
      // a decoyed missile whose flare has burnt out may reacquire the gunship if it is in the seeker's view
      if (!T && m.target !== 'player' && m.guided && g) {
        const gz = w.groundAt(g.x, g.y) + g.alt, dx = g.x - m.x, dy = g.y - m.y, dz = gz - m.z, L = Math.hypot(dx, dy, dz), V = Math.hypot(m.vx, m.vy, m.vz) || 1;
        if ((dx * m.vx + dy * m.vy + dz * m.vz) / (L * V) > Math.cos(IR.fov)) { m.target = 'player'; T = this.targetPos(m); } else m.guided = false;
      }
      // seeker line of sight (10 Hz): terrain and trees mask the gunship
      if (T && m.target === 'player' && m.guided && m.kind !== 'radar' && w.los && (w.tick + m.id) % 12 === 0) {
        if (w.los.trace(m.x, m.y, m.z, T.x, T.y, T.z, 2, 4) < 0.3) m.lostT += 0.1; else m.lostT = 0;
        if (m.lostT > 0.5) { m.guided = false; w.events.push({ t: 'lost', id: m.id }); }
      }
      const V = Math.hypot(m.vx, m.vy, m.vz) || 1;
      let ax = 0, ay = 0, az = -G;
      if (m.t < P.boost) { ax += m.vx / V * P.thrust; ay += m.vy / V * P.thrust; az += m.vz / V * P.thrust; }
      const k = P.drag * V; ax -= k * m.vx; ay -= k * m.vy; az -= k * m.vz;
      if (T && m.guided) {
        // proportional navigation: a = N * Vc * (rate of the line of sight), perpendicular to the velocity
        const rx = T.x - m.x, ry = T.y - m.y, rz = T.z - m.z, R2 = rx * rx + ry * ry + rz * rz, R = Math.sqrt(R2) || 1;
        const vrx = (T.vx || 0) - m.vx, vry = (T.vy || 0) - m.vy, vrz = (T.vz || 0) - m.vz;
        const Vc = -(rx * vrx + ry * vry + rz * vrz) / R;
        // omega = (r x vr) / R^2 ; a = N Vc (omega x r/R)
        const ox = (ry * vrz - rz * vry) / R2, oy = (rz * vrx - rx * vrz) / R2, oz = (rx * vry - ry * vrx) / R2;
        let cx = P.nav * Vc * (oy * rz - oz * ry) / R, cy = P.nav * Vc * (oz * rx - ox * rz) / R, cz = P.nav * Vc * (ox * ry - oy * rx) / R + G;
        const cl = Math.hypot(cx, cy, cz); if (cl > P.maxAcc) { cx *= P.maxAcc / cl; cy *= P.maxAcc / cl; cz *= P.maxAcc / cl; }
        ax += cx; ay += cy; az += cz;
      }
      m.vx += ax * dt; m.vy += ay * dt; m.vz += az * dt;
      m.x += m.vx * dt; m.y += m.vy * dt; m.z += m.vz * dt;
      // proximity fuze on the gunship (closest approach within this step)
      if (g && !(g.dmg && g.dmg.down === 'crashed')) {
        const gz = w.groundAt(g.x, g.y) + g.alt, d = segPointDist(m.px, m.py, m.pz, m.x, m.y, m.z, g.x, g.y, gz);
        if (d < P.fuze) { this.detonate(m, d); continue; }
      }
      if (m.z <= w.groundAt(m.x, m.y) || m.t > P.maxT) { m.alive = false; w.events.push({ t: 'explode', x: m.x, y: m.y, z: Math.max(m.z, w.groundAt(m.x, m.y)), size: 0.5, air: m.z > w.groundAt(m.x, m.y) + 3 }); }
    }
    this.list = this.list.filter((m) => m.alive);
  }
  detonate(m, d) {
    const w = this.w, g = w.player; m.alive = false;
    const gz = w.groundAt(g.x, g.y) + g.alt, L = Math.hypot(m.x - g.x, m.y - g.y, m.z - gz) || 1;
    w.events.push({ t: 'explode', x: m.x, y: m.y, z: m.z, size: 0.6, air: true });
    w.events.push({ t: 'missileHit', id: m.id, d });
    const ev = resolveGunshipFrag(g, [(m.x - g.x) / L, (m.y - g.y) / L, (m.z - gz) / L], d, m.kind === 'radar' ? SAM.lethal : IR.lethal, w.rng);
    w.gunshipEvents(ev, m.kind === 'radar' ? 'SAM' : 'missile');
  }
}
function segPointDist(ax, ay, az, bx, by, bz, px, py, pz) {
  const ex = bx - ax, ey = by - ay, ez = bz - az, l2 = ex * ex + ey * ey + ez * ez;
  let t = l2 ? ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + ex * t - px, ay + ey * t - py, az + ez * t - pz);
}
export { PLAYER_ID };
