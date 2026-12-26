// @ts-check
// Pure simulation state (no DOM, no WebGL): runs in Node for tests.
// Tick order (TECH 3): controls -> player flight -> vehicles -> weapons and projectiles -> damage -> events.
import { Rng } from './rng.js';
import { TUNING } from '../data/tuning.js';
import { UNIT_CLASSES } from '../data/units.js';
import { stepFlight, newGunship, bearing, wrapPi } from './flight.js';
import { stepBallistic, sweepTerrain, sweepBox, solveAim, fly, leadSolve } from './ballistics.js';
import { damageState, resolveHit, resolveFrag, tickDamage, updateState } from './armour.js';
import { MAT } from './terrain.js';
import { LOS } from './los.js';
import { Spotting, PLAYER_ID } from './spotting.js';
import { Missiles } from './missiles.js';
import { AI } from './ai.js';
import { WEAPONS } from '../data/weapons.js';
import { INF_ROLES } from '../data/units.js';
import { resolveGunshipHit, tickGunshipDamage } from './gunshipdmg.js';
import { Armament, rocketStep } from './armament.js';
import { stepFarp } from './farp.js';
import { addSuppression, moraleHit, tickSuppression, SUPP } from './suppression.js';
import { STORES } from '../data/stores.js';
import { Structures } from './structures.js';
import { newWingman, stepWingman, setOrder, sweepWingman, hitWingman, ORDERS } from './wingman.js';

export const SIM_HZ = 120;
export const SIM_DT = 1 / SIM_HZ;
const C = TUNING.cannon, GS = TUNING.gunship;
const CELL = 16;
const PRONE_BOX = { L: 1.8, W: 0.6, H: 0.4, y: 0 };

/** Controls for one tick (built from input by the page, or by a script in tests). */
export function idleControls() {
  return { move: [0, 0], aim: [0, 0], fire: false, noseLock: false, climb: false, descend: false, burst: false, lock: false, cm: false, weapon: 0, next: 0, autoCm: false };
}

export class World {
  /** @param {{seed: number|string, terrain?: any}} o */
  constructor({ seed, terrain = null }) {
    this.seed = seed;
    this.rng = new Rng(seed).fork('sim');
    this.fxRng = new Rng(seed).fork('fx'); // randomness that only affects looks
    this.tick = 0;
    this.time = 0;
    this.terrain = terrain;
    this.units = [];
    this.player = null;
    this.projectiles = [];
    this.events = [];          // consumed by effects and audio each frame
    this.nextId = 1;
    const wr = new Rng(seed).fork('wind'), wa = wr.range(0, Math.PI * 2), ws = wr.range(2.5, 6);
    this.wind = { x: Math.sin(wa) * ws, y: -Math.cos(wa) * ws };
    this.hash = new Map();
    this.stats = { fired: 0, hits: 0, byW: {} };
    this.shells = [];          // indirect fire in the air: {t (arrival time), x, y, w, owner, side}
    this.op = null;            // the operation runtime (src/ops/runtime.js), stepped from here at 4 Hz
    this.animals = []; this.animalGrid = new Map();
    this.byId = new Map();
    this.los = terrain && terrain.grids ? new LOS(terrain) : null;
    this.spot = new Spotting(this);
    this.missiles = new Missiles(this);
    this.ai = new AI(this);
    this.arm = new Armament(this);
    this.farps = [];           // friendly landing sites: {x, y}; lz: a landing zone with no ground crew
    this.structs = null;       // buildings and bridges as targets (setStructures)
    this.wing = null;          // the AI wingman (wingman.js), when the campaign provides one
    this.scars = [];           // craters and scorch marks, kept for the campaign's region damage
    this.diff = { spot: 1, acc: 1, react: 1 }; // difficulty: red spotting rate, red aim cone, red reaction time
    this.playerWeapon = { name: C.name, v0: C.muzzle, drag: C.drag, pen: C.pen, penSpread: C.penSpread, spall: C.spall, frag: C.fragRadius, calibre: 30 };
  }
  /** Buildings and bridges from the map (with any campaign damage already flagged on them). */
  setStructures(map) { this.structs = new Structures(this, map); }
  /** A wingman next to the player, on the pad's far side. */
  addWingman(hp = 1) { const g = this.player; if (!g) return null; this.wing = newWingman(g.x + Math.cos(g.heading) * 30, g.y + Math.sin(g.heading) * 30, g.heading, hp); this.wing.alt = g.alt; return this.wing; }
  /** Livestock from the map (cow/sheep objects): they panic away from explosions and die to fragments. */
  setAnimals(objects) {
    this.animals = objects.filter((o) => o.type === 'cow' || o.type === 'sheep').map((o, i) => ({ id: i, x: o.x, y: o.y, rot: o.rot || 0, kind: o.type === 'sheep' ? 1 : 0, a: o.a, b: o.b, h: o.h, seed: o.seed, dead: false, vx: 0, vy: 0, panic: 0 }));
    this.rebuildAnimalGrid();
  }
  rebuildAnimalGrid() {
    this.animalGrid.clear();
    for (const a of this.animals) { const k = ((a.x / 32) | 0) * 4096 + ((a.y / 32) | 0); let c = this.animalGrid.get(k); if (!c) this.animalGrid.set(k, c = []); c.push(a); }
  }
  animalsNear(x, y, r) {
    const out = [];
    for (let gx = ((x - r) / 32) | 0; gx <= ((x + r) / 32) | 0; gx++) for (let gy = ((y - r) / 32) | 0; gy <= ((y + r) / 32) | 0; gy++) {
      const c = this.animalGrid.get(gx * 4096 + gy); if (c) for (const a of c) if (Math.hypot(a.x - x, a.y - y) <= r) out.push(a);
    }
    return out;
  }
  /** Fragments kill animals near a burst; everything within 70 m bolts away from it. Uses fxRng (no effect on combat). */
  animalBlast(x, y, fragR) {
    if (!this.animals.length) return;
    const r = this.fxRng;
    let moved = false;
    for (const a of this.animalsNear(x, y, 70)) {
      if (a.dead) continue;
      const d = Math.max(0, Math.hypot(a.x - x, a.y - y) - a.b), p = d < 0.5 ? 1 : d < fragR ? 0.85 * Math.pow(1 - d / fragR, 1.3) : 0;
      if (p > 0 && r.next() < p) { a.dead = true; a.vx = a.vy = 0; a.panic = 0; this.events.push({ t: 'animal', x: a.x, y: a.y, kind: a.kind }); continue; }
      const dx = a.x - x, dy = a.y - y, L = Math.hypot(dx, dy) || 1, sp = (a.kind ? 4.5 : 5.5) * r.range(0.7, 1.2);
      const ang = Math.atan2(dy / L, dx / L) + r.range(-0.5, 0.5);
      a.vx = Math.cos(ang) * sp; a.vy = Math.sin(ang) * sp; a.panic = Math.max(a.panic, r.range(4, 8)); moved = true;
    }
    if (moved) this._animalsMoving = true;
  }
  stepAnimals(dt) {
    if (!this._animalsMoving) return;
    let any = false;
    for (const a of this.animals) {
      if (a.panic <= 0) continue;
      a.panic -= dt; any = true;
      const k = a.panic < 1.5 ? Math.max(0, a.panic / 1.5) : 1;
      const nx = a.x + a.vx * k * dt, ny = a.y + a.vy * k * dt;
      // stay out of hedges, water and buildings
      if (this.terrain && this.terrain.solidAt && this.terrain.solidAt(nx, ny, this.groundAt(nx, ny) + 0.8) >= 0) { a.vx = -a.vx * 0.5 + a.vy * 0.5; a.vy = -a.vy * 0.5 - a.vx * 0.5; continue; }
      a.x = nx; a.y = ny;
      const want = Math.atan2(a.vy, a.vx), d = Math.atan2(Math.sin(want - a.rot), Math.cos(want - a.rot));
      a.rot += Math.max(-4 * dt, Math.min(4 * dt, d));
    }
    if (!any) { this._animalsMoving = false; this.rebuildAnimalGrid(); }
  }
  /** The player's gunship, armed with a loadout (the default one if none is given). */
  spawnPlayer(x, y, heading = 0, loadout = undefined) { this.player = newGunship(x, y, heading); this.arm.equip(this.player, loadout); return this.player; }
  /**
   * Add a vehicle. opts.path: polyline [{x,y}] to drive along (ping-pong), opts.speed m/s.
   * @param {string} kind
   */
  addUnit(kind, x, y, heading = 0, opts = {}) {
    const cls = UNIT_CLASSES[kind]; if (!cls) throw new Error('unknown unit ' + kind);
    const u = { id: this.nextId++, kind, x, y, z: this.groundAt(x, y), heading, turret: opts.turret ?? heading, vx: 0, vy: 0, speed: 0,
      side: opts.side || 'red', dmg: damageState(kind), path: null, wreck: null, hitT: -9, lastResult: '', inf: !!cls.inf, skill: opts.skill || 1,
      wpn: null, move: null, s: 0 };
    const wl = cls.inf ? INF_ROLES[opts.role || 'rifle'].weapons : cls.weapons || [];
    if (wl.length && !opts.passive) u.wpn = wl.map((k, i) => ({ key: k, def: WEAPONS[k], main: i === 0, cd: 0, burst: 0, react: 0, target: null, ammo: k === 'manpads' ? 2 : k === 'rpg' ? 3 : k === 'tank' ? 40 : k === 'sam' ? 4 : k === 'mortar' ? 36 : -1 }));
    if (cls.inf) { u.role = opts.role || 'rifle'; u.pose = 'stand'; u.dmg.dead = false; u.dmg.wounded = false; }
    if (opts.cargo) u.cargo = opts.cargo;
    if (opts.path) {
      const pts = opts.path, s = [0];
      for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      u.path = { pts, s, len: s[s.length - 1], pos: opts.start || 0, dir: 1, speed: opts.speed ?? cls.roadSpeed, loop: opts.loop ?? 'pingpong' };
      const p = pathPoint(u.path, u.path.pos); u.x = p.x; u.y = p.y; u.heading = p.h; u.z = this.groundAt(u.x, u.y);
      u.speed = u.path.speed;
    }
    this.units.push(u); this.byId.set(u.id, u);
    return u;
  }
  /** One soldier (infantry are individual units in fire teams). */
  addSoldier(side, role, x, y, heading = 0) { return this.addUnit('soldier', x, y, heading, { side, role }); }
  groundAt(x, y) { return this.terrain ? this.terrain.groundAt(x, y) : 0; }
  unitById(id) { return this.byId.get(id) || null; }
  /** Advance one fixed step. @param {any} [ctl] */
  step(ctl = null) {
    const dt = SIM_DT;
    this.tick++;
    this.time = this.tick * SIM_DT;
    ctl = ctl || idleControls();
    const g = this.player;
    if (g) {
      g._aim = ctl.aim;
      g.sensor = ctl.sensor || null;
      stepFlight(g, ctl, dt);
      stepFarp(this, g, ctl, dt);
      if (ctl.weapon) this.arm.select(g, ctl.weapon - 1);
      if (ctl.next && !this.arm.cycleLaser(g, ctl.next)) this.cycleLock(ctl.next);
      if (this.terrain) { const S = this.terrain.size, m = 30; if (g.x < m || g.x > S - m) { g.x = Math.max(m, Math.min(S - m, g.x)); g.vx = 0; } if (g.y < m || g.y > S - m) { g.y = Math.max(m, Math.min(S - m, g.y)); g.vy = 0; } }
      if (ctl.burst && !g.weapon) { g.burstIdx = (g.burstIdx + 1) % C.bursts.length; this.events.push({ t: 'ui', what: 'burst' }); }
      if (ctl.lock) this.toggleLock(ctl.aim);
      g.cmCd -= dt;
      // automatic countermeasures (Options): a pair on each missile warning and two more after it
      if (ctl.autoCm) for (const m of this.missiles.list) if (m.target === 'player' && !m.autoCm) { m.autoCm = true; g.autoCmQ = [this.time, this.time + 0.7, this.time + 1.4]; }
      const autoNow = g.autoCmQ && g.autoCmQ.length && g.autoCmQ[0] <= this.time;
      if ((ctl.cm || autoNow) && g.cmCd <= 0 && (g.flares > 0 || g.chaff > 0) && !g.dmg.down) { g.flares = Math.max(0, g.flares - 2); g.chaff = Math.max(0, g.chaff - 1); g.cmCd = 0.6; this.missiles.dispense(g); if (autoNow) g.autoCmQ.shift(); }
      if (!g.dmg.down) this.stepCannon(g, g.weapon ? { ...ctl, fire: false } : ctl, dt); else g.firing = false;
      this.arm.step(g, ctl, dt);
      if (this.tick % 120 === 0) this.radioCalls(g);
      for (const e of tickGunshipDamage(g, dt, this.rng)) this.gunshipEvents([e], 'damage');
      if (g.dmg.down === 'landing') {
        const m = this.terrain ? this.terrain.matAt(g.x, g.y) : 0, k = this.terrain ? this.terrain.cell(g.x, g.y) : -1;
        const rough = m === MAT.water || m === MAT.building || (m === MAT.tree && k >= 0 && this.terrain.grids.top[k] > 8);
        g.dmg.down = rough ? 'crashed' : 'landed';
        this.events.push({ t: 'player', what: g.dmg.down });
      } else if (g.dmg.down === 'crashed' && !g.crashT) { g.crashT = this.time; this.events.push({ t: 'player', what: 'crashed' }); this.events.push({ t: 'explode', x: g.x, y: g.y, z: this.groundAt(g.x, g.y), size: 1.6 }); }
    }
    if (this.wing) { if (ctl.wing && g) setOrder(this, this.wing, ORDERS[ctl.wing - 1]); stepWingman(this, this.wing, dt); }
    this.ai.step(dt);
    for (const u of this.units) this.stepVehicle(u, dt);
    this.rebuildHash();
    this.spot.update(dt);
    this.stepProjectiles(dt);
    this.missiles.update(dt);
    this.arm.update(dt);
    if (this.shells.length) this.stepShells();
    this.stepAnimals(dt);
    for (const u of this.units) {
      if (!u.inf) { for (const e of tickDamage(u, dt, this.rng)) this.unitEvent(u, e); continue; }
      if (u.dmg.dead || u.surrendered) continue;
      const e = tickSuppression(u, dt, this.time);
      if (e) this.events.push({ t: 'result', unit: u.id, what: e, x: u.x, y: u.y });
    }
    if (this.tick % 600 === 0) this.prune();
    if (g && g.lock >= 0) { const u = this.unitById(g.lock); if (!u || u.dmg.destroyed) g.lock = -1; }
    if (this.op) { this.op.scan(); if (this.tick % 30 === 0) this.op.step(0.25); }
  }
  /** Debrief accounting: rounds fired per weapon. */
  countShot(name, n = 1) { const s = this.stats.byW[name] || (this.stats.byW[name] = { fired: 0, hits: 0 }); s.fired += n; }
  /** A player's weapon hit a unit: remember with what and from how far (kill list), count one hit per round. */
  markHit(u, p) {
    u.pHitT = this.time;
    const name = p && p.w ? p.w.name : 'BLAST';
    u.pHitW = name; if (this.player) u.pHitR = Math.hypot(u.x - this.player.x, u.y - this.player.y);
    if (p && !p._counted) { p._counted = true; const s = this.stats.byW[name] || (this.stats.byW[name] = { fired: 0, hits: 0 }); s.hits++; }
  }
  /** A mortar round: lands after its flight time near the target, wider for the first rounds of a mission. */
  fireIndirect(u, wp, tp) {
    const D = wp.def, n = (wp.adj = (wp.target === wp.adjT ? (wp.adj || 0) + 1 : 1)); wp.adjT = wp.target;
    const s = D.sigma * Math.max(0.35, 1 - n * 0.15), a = this.rng.range(0, Math.PI * 2), r = Math.abs(this.rng.normal()) * s;
    this.shells.push({ t: this.time + this.rng.range(D.flight[0], D.flight[1]), x: tp.x + Math.cos(a) * r, y: tp.y + Math.sin(a) * r, w: D, owner: u.id, side: u.side });
    u.firedT = this.time;
    this.events.push({ t: 'fire', x: u.x, y: u.y, z: this.groundAt(u.x, u.y) + 1, dir: [0, 0], weapon: D.name, calibre: D.calibre, unit: u.id, side: u.side, indirect: true });
  }
  stepShells() {
    const keep = [];
    for (const s of this.shells) {
      if (this.time < s.t) { keep.push(s); continue; }
      const z = this.groundAt(s.x, s.y), m = this.terrain ? this.terrain.matAt(s.x, s.y) : 0;
      this.events.push({ t: 'impact', x: s.x, y: s.y, z, mat: m === MAT.water ? 'water' : 'ground', calibre: s.w.calibre });
      if (m !== MAT.water) { this.events.push({ t: 'explode', x: s.x, y: s.y, z, size: 0.7 }); this.blast(s.x, s.y, null, s.w.frag, { w: s.w, owner: s.owner }); this.scar(s.x, s.y, 1.6); }
    }
    this.shells = keep;
  }
  /** Drop dead soldiers after a while (corpses stay for 3 min) to keep loops short. */
  prune() {
    const keep = [];
    for (const u of this.units) { if (u.inf && u.dmg.dead && this.time - u.hitT > 180) { this.byId.delete(u.id); continue; } keep.push(u); }
    this.units = keep;
  }
  /** Gunship damage events: HUD, audio, debrief. */
  gunshipEvents(ev, cause) { for (const e of ev) this.events.push({ t: 'gunship', what: e, cause }); }
  unitEvent(u, e) {
    u.lastResult = e; u.hitT = this.time;
    if (u.inf) { this.events.push({ t: 'result', unit: u.id, what: e, x: u.x, y: u.y }); return; }
    if (e === 'DESTROYED') {
      this.animalBlast(u.x, u.y, 7);
      u.wreck = { t: this.time, burn: TUNING.wreck.burnMin + this.fxRng.next() * (TUNING.wreck.burnMax - TUNING.wreck.burnMin), cause: u.dmg.cause, turretToss: u.dmg.cause === 'cookoff' && u.kind !== 'truck' ? { dx: this.fxRng.range(-5, 5), dy: this.fxRng.range(-5, 5), rot: this.fxRng.range(-2, 2) } : null };
      this.events.push({ t: 'explode', x: u.x, y: u.y, z: u.z, size: u.dmg.cause === 'cookoff' ? 2 : u.kind === 'truck' ? 1.4 : 1.2, unit: u.id, fuel: u.kind === 'truck' || u.kind === 'tanker' });
      this.scar(u.x, u.y, 4.5, 1);
    }
    if (e === 'COOKOFF') this.events.push({ t: 'cookoff', x: u.x, y: u.y, unit: u.id });
    this.events.push({ t: 'result', unit: u.id, what: e, x: u.x, y: u.y });
  }
  /** T: lock the spotted target nearest the aim point; on the locked target (or nothing there) it unlocks. */
  toggleLock(aim) {
    const g = this.player; if (!g) return;
    const range = Math.hypot(aim[0] - g.x, aim[1] - g.y), r = C.lockRadius * Math.max(1, range / 500);
    let best = null, bd = r;
    for (const u of this.units) {
      if (u.dmg.destroyed || (u.inf && u.dmg.dead) || u.side === 'blue' || u.surrendered || u.offmap) continue;
      if (u.side === 'red' && !this.spot.get('blue', u.id) && !this.showAll) continue; // can't lock what hasn't been spotted
      const d = Math.hypot(u.x - aim[0], u.y - aim[1]); if (d < bd) { bd = d; best = u; }
    }
    if (best && best.id !== g.lock) { g.lock = best.id; this.events.push({ t: 'ui', what: 'lock' }); }
    else if (g.lock >= 0) { g.lock = -1; this.events.push({ t: 'ui', what: 'unlock' }); }
  }
  /** Q/E: step the lock through the spotted targets within 3 km, clockwise or anticlockwise by bearing. */
  cycleLock(dir) {
    const g = this.player; if (!g) return;
    const list = [];
    for (const c of this.spot.table('blue').values()) {
      if (c.id === PLAYER_ID || !c.seen || c.wreck) continue;
      const u = this.unitById(c.id); if (!u || u.dmg.destroyed || u.surrendered || (u.inf && u.dmg.dead)) continue;
      if (Math.hypot(u.x - g.x, u.y - g.y) > 3000) continue;
      list.push({ id: u.id, b: wrapPi(bearing(u.x - g.x, u.y - g.y) - g.heading) });
    }
    if (!list.length) return;
    list.sort((a, b) => a.b - b.b);
    const i = list.findIndex((e) => e.id === g.lock);
    g.lock = list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length].id;
    this.events.push({ t: 'ui', what: 'lock' });
  }
  /** Bingo fuel and Winchester (out of ammunition) calls. */
  radioCalls(g) {
    const d = g.dmg, min = d.fuel / 60 / ((1 + d.leak) * (g.mass ? g.mass.burn : 1));
    if (min < 8 && !g.bingo) { g.bingo = true; this.events.push({ t: 'radio', what: 'BINGO FUEL' }); } else if (min > 12) g.bingo = false;
    let left = g.ammo;
    for (const s of g.stations || []) { const k = STORES[s.store].kind; if (k === 'rockets' || k === 'atgm' || k === 'gunpod') left += s.n; }
    if (left === 0 && !g.winchester) { g.winchester = true; this.events.push({ t: 'radio', what: 'WINCHESTER' }); } else if (left > 0) g.winchester = false;
  }
  /** Gun muzzle position (world, z absolute). */
  muzzle(g) {
    const fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const gx = g.x + fx * GS.chinFwd, gy = g.y + fy * GS.chinFwd;
    return { x: gx, y: gy, z: this.groundAt(g.x, g.y) + g.alt - GS.chinDown };
  }
  /** The 3D aim point for a ground aim position: the locked unit's centre or the surface under the cursor. */
  aimPoint(aim) {
    const t = this.terrain;
    return { x: aim[0], y: aim[1], z: (t ? t.topAt(aim[0], aim[1]) : 0) + 0.8 };
  }
  /** Current dispersion cone (mrad, full diameter). */
  dispersion(g) {
    let m = C.baseMrad;
    if (Math.hypot(g.ax, g.ay) > C.hardAccel || Math.abs(g.yawRate) > C.fastYaw) m += C.manoeuvreMrad;
    m += C.heatMrad * Math.min(1, g.heat);
    if (g.crew) m *= g.crew.aim;
    if (g.lock >= 0 && Math.hypot(g.vx, g.vy) < 2) m += C.lockHoverMrad;
    return Math.max(2, m);
  }
  stepCannon(g, ctl, dt) {
    g.fireCd -= dt;
    const size = C.bursts[g.burstIdx];
    if (ctl.fire && g.burstLeft <= 0 && g.fireCd <= 0) {
      g.burstLeft = size || Infinity;
      // each burst's mean point is a little off (WEAPONS 3.1: "shots walk"); the player corrects from impacts
      const s = C.burstWalkMrad / 1000;
      g.walk = { x: this.rng.normal() * s, y: this.rng.normal() * s };
    }
    if (!ctl.fire && g.burstLeft === Infinity) g.burstLeft = 0;
    g.firing = g.burstLeft > 0 && g.ammo > 0;
    if (g.firing && g.fireCd <= 0) {
      this.fireRound(g, ctl.aim);
      g.fireCd += 1 / C.rof; g.burstLeft--; g.ammo--; g.contRounds++;
      if (g.contRounds > C.heatRounds) g.heat = Math.min(1, g.heat + 1 / 10);
    }
    if (!g.firing) { g.fireCd = Math.max(g.fireCd, 0); g.contRounds = 0; g.heat = Math.max(0, g.heat - dt / C.heatRecover); }
  }
  fireRound(g, aim) {
    const from = this.muzzle(g), target = this.aimPoint(aim);
    const sol = solveAim(from, target, C.muzzle, C.drag);
    // horizontal direction follows the turret (it may lag or sit at its limit)
    const h = Math.hypot(sol.dir.x, sol.dir.y);
    let dx = Math.sin(g.turret) * h, dy = -Math.cos(g.turret) * h, dz = sol.dir.z;
    // dispersion: a gaussian cone (sigma = a quarter of the cone) plus the burst walk
    const cone = this.dispersion(g) / 1000, sg = cone / 4;
    g.walk.x += this.rng.normal() * C.walkStepMrad / 1000; g.walk.y += this.rng.normal() * C.walkStepMrad / 1000;
    const ex = this.rng.normal() * sg + g.walk.x, ey = this.rng.normal() * sg + g.walk.y;
    // perpendicular axes to the shot
    const rx = -dy / (h || 1), ry = dx / (h || 1);
    const ux = -dz * dx / (h || 1), uy = -dz * dy / (h || 1), uz = h;
    dx += rx * ex + ux * ey; dy += ry * ex + uy * ey; dz += uz * ey;
    const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    this.stats.fired++; this.countShot(C.name);
    g.shotN = (g.shotN || 0) + 1;
    const tracer = g.shotN % C.tracerEvery === 0;
    this.projectiles.push({ x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z,
      vx: dx * C.muzzle + g.vx, vy: dy * C.muzzle + g.vy, vz: dz * C.muzzle + g.vz, t: 0, tracer, owner: 'player', side: 'blue', k: C.drag, w: this.playerWeapon, alive: true, leaf: -Math.log(1 - this.rng.next() * 0.999) * 6 }); // HEDP fuzes on branches
    g.firedT = this.time;
    this.events.push({ t: 'fire', x: from.x, y: from.y, z: from.z, dir: [dx, dy] });
  }
  rebuildHash() {
    this.hash.clear();
    for (const u of this.units) {
      if (u.offmap) continue;
      const k = (Math.floor(u.x / CELL) & 0xffff) | ((Math.floor(u.y / CELL) & 0xffff) << 16);
      let l = this.hash.get(k); if (!l) this.hash.set(k, (l = [])); l.push(u);
    }
  }
  unitsNear(x0, y0, x1, y1, pad) {
    const out = [];
    const i0 = Math.floor((Math.min(x0, x1) - pad) / CELL), i1 = Math.floor((Math.max(x0, x1) + pad) / CELL);
    const j0 = Math.floor((Math.min(y0, y1) - pad) / CELL), j1 = Math.floor((Math.max(y0, y1) + pad) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const l = this.hash.get((i & 0xffff) | ((j & 0xffff) << 16)); if (l) for (const u of l) out.push(u); }
    return out;
  }
  /** A round from a ground unit's weapon. */
  spawnRound(from, dx, dy, dz, D, u) {
    const n = (u._rounds = (u._rounds || 0) + 1);
    this.projectiles.push({ x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z, vx: dx * D.v0, vy: dy * D.v0, vz: dz * D.v0, t: 0,
      tracer: D.tracer ? n % D.tracer === 0 : false, owner: u.id, side: u.side, k: D.drag, w: D, alive: true, leaf: -Math.log(1 - this.rng.next() * 0.999) * (D.calibre >= 100 ? 40 : D.calibre >= 20 ? 18 : 8) });
    this.events.push({ t: 'fire', x: from.x, y: from.y, z: from.z, dir: [dx, dy], weapon: D.name, calibre: D.calibre, unit: u.id, side: u.side });
  }
  stepProjectiles(dt) {
    const live = [], g = this.player;
    for (const p of this.projectiles) {
      p.px = p.x; p.py = p.y; p.pz = p.z;
      if (p.rk) { rocketStep(p, this.wind, dt); p.t += dt; if (this.arm.rocketExtras(p, dt)) continue; }
      else { stepBallistic(p, p.k, dt); p.t += dt; }
      // units first (nearest along the segment), then the gunship, then terrain
      let best = null, bf = 2, bu = null;
      for (const u of this.unitsNear(p.px, p.py, p.x, p.y, 6)) {
        if (u.id === p.owner || (u.inf && u.dmg.dead)) continue;
        const cls = UNIT_CLASSES[u.kind];
        const box = u.inf && u.pose === 'prone' ? PRONE_BOX : cls.box;
        const h = sweepBox(u, box, p.px, p.py, p.pz, p.x, p.y, p.z);
        if (h && h.f < bf) { bf = h.f; best = h; bu = u; }
      }
      if (this.wing && p.side !== 'blue') { const f = sweepWingman(this.wing, p); if (f >= 0 && f < bf) { hitWingman(this, this.wing, p); continue; } }
      if (g && p.owner !== 'player' && p.owner !== 'wing' && !(g.dmg.down === 'crashed' || g.dmg.down === 'landed')) {
        const f = this.sweepGunship(g, p);
        if (f >= 0 && f < bf) { const th0 = this.terrain ? sweepTerrain(this.terrain, p.px, p.py, p.pz, p.x, p.y, p.z, p) : null; if (!th0 || f <= th0.f) { this.hitGunship(p, f); continue; } }
      }
      const th = this.terrain ? sweepTerrain(this.terrain, p.px, p.py, p.pz, p.x, p.y, p.z, p) : (p.z <= 0 ? { x: p.x, y: p.y, z: 0, f: 1, mat: 0 } : null);
      if (best && (!th || bf <= th.f)) { if (bu.inf) this.hitSoldier(p, bu, best); else this.hitUnit(p, bu, best); continue; }
      if (th) { this.impact(p, th.x, th.y, th.z, th.mat); continue; }
      if (p.t > 9 || p.z < -500) continue;
      live.push(p);
    }
    this.projectiles = live;
  }
  /** Segment against the gunship: fuselage capsule along the heading, and the rotor disc. Returns f or -1. */
  sweepGunship(g, p) {
    const gz = this.groundAt(g.x, g.y) + g.alt, fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const ax = g.x + fx * 4.5, ay = g.y + fy * 4.5, bx = g.x - fx * 8.5, by = g.y - fy * 8.5;
    // quick reject
    const mx = (p.px + p.x) / 2, my = (p.py + p.y) / 2, mz = (p.pz + p.z) / 2, half = Math.hypot(p.x - p.px, p.y - p.py, p.z - p.pz) / 2;
    if (Math.hypot(mx - g.x, my - g.y, mz - gz) > half + 10) return -1;
    const n = Math.max(2, Math.ceil(half * 2 / 0.5));
    for (let i = 0; i <= n; i++) {
      const f = i / n, x = p.px + (p.x - p.px) * f, y = p.py + (p.y - p.py) * f, z = p.pz + (p.z - p.pz) * f;
      // fuselage
      const ex = bx - ax, ey = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
      if (Math.hypot(x - ax - ex * t, y - ay - ey * t, z - gz) < 1.25) return f;
      // rotor disc (thin): blades fill a small part of it
      if (Math.abs(z - (gz + 1.9)) < 0.25 && Math.hypot(x - g.x, y - g.y) < 7.3 && ((p.owner * 7 + i) % 5 === 0)) return f;
    }
    return -1;
  }
  hitGunship(p, f) {
    const g = this.player, x = p.px + (p.x - p.px) * f, y = p.py + (p.y - p.py) * f, z = p.pz + (p.z - p.pz) * f;
    const v = Math.hypot(p.vx, p.vy, p.vz) || 1;
    const ev = resolveGunshipHit(g, [-p.vx / v, -p.vy / v, -p.vz / v], p.w.calibre, this.rng);
    g.dmg.lastHit = this.time;
    this.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: ev.length > 0, player: true, calibre: p.w.calibre });
    this.gunshipEvents(ev, p.w.name);
  }
  /** Bullet or shell strike on a soldier. */
  hitSoldier(p, u, h) {
    const x = p.px + (p.x - p.px) * h.f, y = p.py + (p.y - p.py) * h.f, z = p.pz + (p.z - p.pz) * h.f;
    if (p.owner === 'player') { this.stats.hits++; this.markHit(u, p); }
    if (p.w.special) { this.arm.landed(p, x, y); this.events.push({ t: 'impact', x, y, z, mat: 'ground', unit: u.id }); return; }
    if (p.w.boom) this.events.push({ t: 'explode', x, y, z, size: p.w.boom });
    const d = u.dmg;
    if (this.rng.next() < (d.wounded ? 0.8 : 0.55)) this.killSoldier(u, p.owner); else { d.wounded = true; u.hitT = this.time; this.unitEvent(u, 'WOUNDED'); }
    d.suppression = Math.min(1, d.suppression + 0.4);
    this.events.push({ t: 'impact', x, y, z, mat: 'ground', unit: u.id });
    if (p.w.frag) this.blast(x, y, u, p.w.frag, p);
  }
  killSoldier(u, by) {
    if (u.dmg.dead) return;
    u.dmg.dead = true; u.dmg.destroyed = true; u.move = null; u.vx = u.vy = 0; u.hitT = this.time; u.pose = 'dead';
    // morale: the squad and anyone close by see it
    for (const o of this.unitsNear(u.x, u.y, u.x, u.y, 25)) if (o !== u && o.inf && !o.dmg.dead && o.side === u.side) moraleHit(o, SUPP.casualty);
    if (u.group) for (const o of this.units) if (o.group === u.group && o !== u && o.inf && !o.dmg.dead && Math.hypot(o.x - u.x, o.y - u.y) >= 25) moraleHit(o, SUPP.casualty * 0.6);
    this.unitEvent(u, 'KILLED');
    this.events.push({ t: 'killed', unit: u.id, x: u.x, y: u.y, side: u.side, by });
  }
  hitUnit(p, u, h) {
    const x = p.px + (p.x - p.px) * h.f, y = p.py + (p.y - p.py) * h.f, z = p.pz + (p.z - p.pz) * h.f;
    if (p.owner === 'player') { this.stats.hits++; this.markHit(u, p); }
    const W = p.w;
    if (W.special) { this.arm.landed(p, x, y); this.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: false, unit: u.id, small: true }); return; }
    if (W.boom) this.events.push({ t: 'explode', x, y, z, size: W.boom });
    if (u.dmg.destroyed) { this.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: false, unit: u.id }); if (W.frag) this.blast(x, y, u, W.frag, p); return; }
    const shooter = p.owner === 'player' ? this.player : this.unitById(p.owner);
    if (shooter) u.lastShooter = { x: shooter.x, y: shooter.y };
    addSuppression(u, 0.15 + W.calibre / 200, this.time);
    if (W.pen < 15) { // small arms on armour: rattles, no effect on anything but soft-skins' crews
      this.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: false, unit: u.id, small: true });
      if (!UNIT_CLASSES[u.kind].soft) return;
    }
    const r = resolveHit(u, h, { pen: W.pen, penSpread: W.penSpread ?? 0.15, spall: W.spall ?? 0.45 }, this.rng);
    u.hitT = this.time; u.lastResult = r.events.length ? r.events[r.events.length - 1] : r.pen ? 'PEN' : 'NO PEN';
    this.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: r.pen, unit: u.id, face: h.face });
    this.events.push({ t: 'result', unit: u.id, what: u.lastResult, x: u.x, y: u.y, face: h.face, pen: r.pen });
    for (const e of r.events) this.unitEvent(u, e);
    if (W.frag) this.blast(x, y, u, W.frag, p);
  }
  /** Remember a crater (or a scorch mark, k 1) for the region's damage record. */
  scar(x, y, r, k = 0) { if (this.scars.length < 500) this.scars.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, r, k }); }
  impact(p, x, y, z, mat) {
    // a bridge deck takes the hit instead of the river below it; buildings wear down
    if (this.structs && p.w && !p.w.special && this.structs.hit(x, y, z, p.w, p.owner) && mat === MAT.water) mat = MAT.road;
    if (p.w && (p.w.frag || 0) >= 4 && mat !== MAT.water && mat !== MAT.building) this.scar(x, y, 1.2 + p.w.frag * 0.15);
    const name = mat === MAT.water ? 'water' : mat === MAT.tree ? 'tree' : mat === MAT.building ? 'building' : mat === MAT.road ? 'road' : mat === MAT.rail ? 'rail' : 'ground';
    if (p.w && p.w.special) { if (mat !== MAT.water) this.arm.landed(p, x, y); this.events.push({ t: 'impact', x, y, z, mat: name, calibre: 12, small: true }); return; }
    this.events.push({ t: 'impact', x, y, z, mat: name, calibre: p.w ? p.w.calibre : 30, small: p.w && !p.w.frag });
    if (p.w && p.w.boom && mat !== MAT.water) this.events.push({ t: 'explode', x, y, z, size: p.w.boom });
    if (p.w && p.w.frag && mat !== MAT.water) this.blast(x, y, null, p.w.frag, p);
    else this.suppress(x, y, p.w ? p.w.calibre : 7.62, 0);
  }
  /** Near misses and blasts raise suppression around a point (WEAPONS 7). */
  suppress(x, y, calibre, frag) {
    const R = 3 + calibre / 8 + frag * 2;
    for (const u of this.unitsNear(x, y, x, y, R)) {
      if (u.dmg.destroyed) continue;
      const d = Math.hypot(u.x - x, u.y - y); if (d > R) continue;
      addSuppression(u, (u.inf ? 0.18 : 0.05) * (1 - d / R) * (1 + calibre / 30), this.time);
    }
  }
  suppressUnit(u, amount) { addSuppression(u, amount, this.time); }
  fragUnit(u, d, R, round) { return resolveFrag(u, d, R, round, this.rng); }
  /** A big HE warhead close to a light armoured vehicle: tracks, wheels, optics and radar outside the armour suffer. */
  blastArmour(u, x, y, R, p) {
    const cls = UNIT_CLASSES[u.kind], d = Math.max(0, Math.hypot(u.x - x, u.y - y) - Math.min(cls.box.W, cls.box.L) / 2);
    if (d > R || cls.armour.side > 60) return;
    const k = 1 - d / R;
    for (const c of cls.components) if (c.ext && this.rng.next() < 0.6 * k) u.dmg.hp[c.id] -= 0.45 * k;
    if (p && p.owner === 'player') this.markHit(u, p);
    for (const e of updateState(u, this.rng)) this.unitEvent(u, e);
  }
  /** HE fragments against soft targets and soldiers nearby. */
  blast(x, y, except, fragR = C.fragRadius, p = null) {
    this.animalBlast(x, y, fragR * 1.6); // unarmoured and large: fragments reach further than against vehicles
    this.suppress(x, y, p && p.w ? p.w.calibre : 30, fragR);
    for (const u of this.unitsNear(x, y, x, y, fragR * 2.5 + 5)) {
      if (u === except || u.dmg.destroyed) continue;
      const cls = UNIT_CLASSES[u.kind];
      if (u.inf) {
        const d = Math.hypot(u.x - x, u.y - y), R = fragR * 2.5; if (d > R) continue;
        const m = this.terrain ? this.terrain.matAt(u.x, u.y) : 0;
        const cover = (u.pose === 'prone' ? 0.35 : 1) * (m === MAT.tree ? 0.6 : 1);
        const pk = Math.pow(1 - d / R, 1.5) * cover;
        const r = this.rng.next();
        if (p && p.owner === 'player' && r < pk) this.markHit(u, p);
        if (r < pk * 0.6) this.killSoldier(u, p ? p.owner : null);
        else if (r < pk) { if (u.dmg.wounded) this.killSoldier(u, p ? p.owner : null); else { u.dmg.wounded = true; this.unitEvent(u, 'WOUNDED'); } }
        if (!u.dmg.dead) moraleHit(u, SUPP.blast * (1 - d / R));
        continue;
      }
      if (!cls.soft) { if (p && p.w && p.w.blast) this.blastArmour(u, x, y, p.w.blast, p); continue; }
      const d = Math.max(0, Math.hypot(u.x - x, u.y - y) - Math.min(cls.box.W, cls.box.L) / 2);
      const ev = resolveFrag(u, d, fragR, { spall: C.spall }, this.rng);
      if (ev.length && p && p.owner === 'player') this.markHit(u, p);
      for (const e of ev) this.unitEvent(u, e);
    }
  }
  stepVehicle(u, dt) {
    if (u.wreck) { u.vx = u.vy = 0; return; }
    const P = u.path; if (!P) return;
    const stopped = u.dmg.mobility || u.dmg.bailed || u.dmg.destroyed;
    const target = stopped ? 0 : P.speed;
    const acc = stopped ? 6 : 2.5;
    u.speed += Math.max(-acc * dt, Math.min(acc * dt, target - u.speed));
    if (u.speed <= 0.001) { u.vx = u.vy = 0; return; }
    P.pos += P.dir * u.speed * dt;
    if (P.pos >= P.len || P.pos <= 0) {
      if (P.loop === 'pingpong') { P.dir = -P.dir; P.pos = Math.max(0, Math.min(P.len, P.pos)); }
      else P.pos = ((P.pos % P.len) + P.len) % P.len;
    }
    const p = pathPoint(P, P.pos);
    const nx = p.x, ny = p.y;
    u.vx = (nx - u.x) / dt; u.vy = (ny - u.y) / dt;
    u.x = nx; u.y = ny; u.z = this.groundAt(nx, ny);
    const want = P.dir > 0 ? p.h : wrapPi(p.h + Math.PI);
    u.heading = wrapPi(u.heading + Math.max(-1.2 * dt, Math.min(1.2 * dt, wrapPi(want - u.heading))));
  }
  // ---- aiming aids for the HUD (pure; same model as the rounds)
  /** Where a round fired now would land (no dispersion). */
  predictImpact() {
    const g = this.player; if (!g) return null;
    const from = this.muzzle(g), aim = g._aim || [g.x, g.y - 100];
    const sol = solveAim(from, this.aimPoint(aim), C.muzzle, C.drag);
    const h = Math.hypot(sol.dir.x, sol.dir.y);
    const dx = Math.sin(g.turret) * h, dy = -Math.cos(g.turret) * h;
    return fly(from, { x: dx * C.muzzle + g.vx, y: dy * C.muzzle + g.vy, z: sol.dir.z * C.muzzle + g.vz }, C.drag, { terrain: this.terrain, maxT: 6 });
  }
  /** Lead point for the locked unit: put the aim point here. */
  leadFor(u) {
    const g = this.player; if (!g || !u) return null;
    const cls = UNIT_CLASSES[u.kind];
    return leadSolve(this.muzzle(g), { x: g.vx, y: g.vy, z: g.vz }, { x: u.x, y: u.y, z: u.z + cls.box.H * 0.5, vx: u.vx, vy: u.vy }, C.muzzle, C.drag, (x, y) => this.groundAt(x, y));
  }
}

export function pathPoint(P, s) {
  const S = P.s, pts = P.pts;
  let i = 1; while (i < S.length - 1 && S[i] < s) i++;
  const a = pts[i - 1], b = pts[i], f = Math.max(0, Math.min(1, (s - S[i - 1]) / Math.max(1e-6, S[i] - S[i - 1])));
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, h: bearing(b.x - a.x, b.y - a.y) };
}
