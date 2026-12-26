// @ts-check
// Spotting and contacts (UNITS.md 4). Each side keeps one contact table (the radio net shares contacts). Observers
// are checked a few times a second, staggered; each check traces LOS to candidate targets and adds "spot progress"
// at a rate set by range, target size, movement, firing, concealment and optics. Progress 1 makes a contact.
// Contacts that leave LOS become last-known positions that are dropped after 60 s. Pure: runs in Node.
import { UNIT_CLASSES } from '../data/units.js';
import { MAT } from './terrain.js';
import { LOS_VISIBLE } from './los.js';

export const PLAYER_ID = 0;
const OBS_HZ = 3, MEMORY = 60;
const SIGHT = { vehicle: 2600, inf: 1400, gunship: 4000 };
export const CLS = { unknown: 0, classified: 1, identified: 2 };

export class Spotting {
  constructor(world) {
    this.w = world;
    /** @type {Record<string, Map<number, any>>} */
    this.sides = { red: new Map(), blue: new Map() };
    this.budget = 260; // LOS traces per tick
    this.used = 0;
  }
  table(side) { return this.sides[side]; }
  /** Contact of a side on a target id (or undefined). */
  get(side, id) { return this.sides[side].get(id); }
  /** Is the target currently seen (not just remembered) by the side? */
  seen(side, id) { const c = this.sides[side].get(id); return !!c && c.seen; }
  contact(side, id, x, y, kind, cls, t) {
    const T = this.sides[side];
    let c = T.get(id);
    if (!c) { c = { id, x, y, kind, cls, firstT: t, lastT: t, seen: true, prog: 1 }; T.set(id, c); this.w.events.push({ t: 'contact', side, id, kind }); }
    c.x = x; c.y = y; c.lastT = t; c.seen = true; c.cls = Math.max(c.cls, cls); c.prog = Math.max(c.prog, 1);
    return c;
  }
  /** Called every tick. */
  update(dt) {
    const w = this.w, tick = w.tick, t = w.time;
    this.used = 0;
    const period = Math.round(120 / OBS_HZ);
    // forget old contacts, mark unseen ones
    if (tick % 30 === 0) for (const side of ['red', 'blue']) for (const [id, c] of this.sides[side]) {
      if (t - c.lastT > 0.8) c.seen = false;
      if (t - c.lastT > MEMORY) this.sides[side].delete(id);
      const u = id === PLAYER_ID ? null : w.unitById(id);
      if (id !== PLAYER_ID && (!u || u.dmg.destroyed || u.surrendered)) { if (u && u.wreck) c.wreck = true; if (t - c.lastT > 5) this.sides[side].delete(id); }
    }
    for (const o of w.units) {
      if ((o.id + tick) % period) continue;
      if (o.offmap || o.dmg.destroyed || o.dmg.bailed || o.inf && o.dmg.dead || o.surrendered) continue;
      if (this.used > this.budget) break;
      this.observe(o, period / 120);
    }
    const g = w.player;
    if (g && !(g.dmg && g.dmg.down) && tick % 30 === 0) this.observeFromGunship(g, 0.25);
    const m = w.wing; if (m && !m.down && tick % 30 === 15) this.observeFromGunship(m, 0.25); // the wingman's crew look too
  }
  /** Rate multiplier for a target's signature. */
  signature(u) {
    const cls = UNIT_CLASSES[u.kind], w = this.w;
    let s = cls.size || 1;
    const sp = Math.hypot(u.vx || 0, u.vy || 0);
    if (sp > 1) s *= cls.inf ? 2.0 : 2.5;
    if (w.time - (u.firedT ?? -99) < 4) s *= cls.inf ? 5 : 6;
    if (cls.inf && u.pose === 'prone') s *= 0.35;
    if (cls.dugIn) s *= 0.5;
    const m = w.terrain ? w.terrain.matAt(u.x, u.y) : 0;
    if (m === MAT.tree) s *= 0.35;
    return s;
  }
  observe(o, dt) {
    const w = this.w, cls = UNIT_CLASSES[o.kind], side = o.side, enemy = side === 'red' ? 'blue' : 'red';
    const R = cls.inf ? SIGHT.inf : SIGHT.vehicle;
    const ez = w.groundAt(o.x, o.y) + (cls.inf && o.pose === 'prone' ? 0.4 : cls.eye || 2);
    const sightQ = (cls.sight || 1) * (o.dmg.suppression > 0.5 ? 0.5 : 1) * (w.time < (o.alertT || 0) ? 2 : 1) * (o.dmg.hp && o.dmg.hp.optics !== undefined && o.dmg.hp.optics <= 0 ? 0.5 : 1) * (side === 'red' ? w.diff.spot : 1);
    const T = this.sides[side];
    for (const u of w.units) { // a few hundred units: a plain loop beats the 16 m hash at these radii
      if (u.side !== enemy || u.offmap || u.dmg.destroyed || (u.inf && u.dmg.dead) || u.surrendered) continue;
      const dx = u.x - o.x, dy = u.y - o.y, r = Math.hypot(dx, dy);
      if (r > R) continue;
      const c = T.get(u.id);
      if (c && c.seen && w.time - c.lastT < 0.4) continue; // fresh from another observer
      this.used++;
      const tz = w.groundAt(u.x, u.y) + (u.inf ? (u.pose === 'prone' ? 0.3 : 1.2) : UNIT_CLASSES[u.kind].box.H * 0.7);
      const tr = w.los.trace(o.x, o.y, ez, u.x, u.y, tz);
      if (tr <= LOS_VISIBLE * 0.5) { if (c && !c.seen) c.prog = Math.max(0, (c.prog || 0) - dt * 0.3); continue; }
      const rate = 1.4 * sightQ * this.signature(u) * tr / (1 + (r / 600) ** 2);
      const prog = (c ? c.prog : (o._prog?.get(u.id) || 0)) + rate * dt;
      if (prog >= 1 || c) this.contact(side, u.id, u.x, u.y, u.kind, r < 900 ? CLS.classified : CLS.unknown, w.time);
      else { if (!o._prog) o._prog = new Map(); o._prog.set(u.id, prog); }
    }
    // the gunship as a target for red observers
    const g = w.player;
    if (side === 'red' && g && !(g.dmg && g.dmg.down === 'crashed')) this.observeGunship(o, ez, sightQ, dt);
  }
  /** Gunship signature: altitude band, speed, firing (muzzle flash and launches reveal it for 4 s). */
  gunshipSignature(g) {
    let s = [1.0, 1.6, 3.2][g.band] || 1;
    const sp = Math.hypot(g.vx, g.vy);
    if (sp > 15) s *= 1.5;
    if (this.w.time - (g.firedT ?? -99) < 4) s *= 6;
    return s * 2.2; // it is a big, noisy aircraft
  }
  gz(g) { return this.w.groundAt(g.x, g.y) + Math.max(1, g.alt); }
  observeGunship(o, ez, sightQ, dt) {
    const w = this.w, g = w.player, dx = g.x - o.x, dy = g.y - o.y, r = Math.hypot(dx, dy);
    if (r < 300) o.alertT = w.time + 20; // rotor noise: alert without a fix
    if (r > SIGHT.gunship) return;
    const T = this.sides.red, c = T.get(PLAYER_ID);
    if (c && c.seen && w.time - c.lastT < 0.3) return;
    this.used++;
    const tr = w.los.trace(o.x, o.y, ez, g.x, g.y, this.gz(g), 1.2, 4);
    if (tr <= LOS_VISIBLE * 0.5) return;
    const rate = 1.4 * sightQ * this.gunshipSignature(g) * tr / (1 + (r / 900) ** 2);
    const prog = (c ? c.prog : (o._gprog || 0)) + rate * dt;
    if (prog >= 1 || c) this.contact('red', PLAYER_ID, g.x, g.y, 'gunship', CLS.identified, w.time);
    else o._gprog = prog;
  }
  /** The gunship's sensors spot for the blue side: long range, good optics, identifies what is close. */
  observeFromGunship(g, dt) {
    const w = this.w, R = g.perf && !g.perf.sensors ? 1200 : SIGHT.gunship, ez = this.gz(g), T = this.sides.blue;
    for (const u of w.units) {
      if (u.side !== 'red' || u.offmap || u.dmg.destroyed || (u.inf && u.dmg.dead) || u.surrendered) continue;
      const r = Math.hypot(u.x - g.x, u.y - g.y);
      // the sensor view: magnified optics on a small patch of ground spot faster and further, and identify on dwell
      const S = g.sensor && g.perf && g.perf.sensors !== false ? g.sensor : null;
      const ds = S ? Math.hypot(u.x - S.x, u.y - S.y) : Infinity, inSensor = ds < (S ? S.r : 0);
      if (r > (inSensor ? 5500 : R)) continue;
      const c = T.get(u.id);
      this.used++;
      const tz = w.groundAt(u.x, u.y) + (u.inf ? (u.pose === 'prone' ? 0.3 : 1.2) : UNIT_CLASSES[u.kind].box.H * 0.7);
      const tr = w.los.trace(g.x, g.y, ez, u.x, u.y, tz, 4, 1.6);
      if (tr <= LOS_VISIBLE * 0.5) continue;
      const rate = 3.0 * this.signature(u) * tr / (1 + (r / (inSensor ? 3500 : 1100)) ** 2) * (inSensor ? 2 : 1) * (g.crew ? g.crew.spot : 1);
      const prog = (c ? c.prog : (g._prog?.get(u.id) || 0)) + rate * dt;
      if (prog >= 1 || c) {
        const cc = this.contact('blue', u.id, u.x, u.y, u.kind, r < 700 ? CLS.identified : CLS.classified, w.time);
        if (inSensor && ds < S.r * 0.4) { cc.dwell = (cc.dwell || 0) + dt; if (cc.dwell >= 1.0 && cc.cls < CLS.identified) { cc.cls = CLS.identified; w.events.push({ t: 'ident', id: u.id, kind: u.kind }); } }
      }
      else { if (!g._prog) g._prog = new Map(); g._prog.set(u.id, prog); }
    }
  }
}
