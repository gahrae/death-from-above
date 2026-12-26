// @ts-check
// The gunship's pylon weapons (WEAPONS.md 3.2-3.4): unguided rockets (warheads, salvos, CCIP with wind and inherited
// velocity, weathervaning during the burn), semi-active laser missiles (loft, top attack, laser loss, ripple with a
// second target), the 12.7 mm gun pod, scatterable mines, smoke screens and illumination flares. Rockets and gun pod
// rounds are ordinary world projectiles (with a motor for rockets); the missiles fly here. Pure: runs in Node.
import { TUNING } from '../data/tuning.js';
import { STORES, WARHEADS, presetLoadout, loadoutMass, massPerf } from '../data/stores.js';
import { UNIT_CLASSES } from '../data/units.js';
import { sweepBox, sweepTerrain, solveAim, fly } from './ballistics.js';
import { bearing, wrapPi } from './flight.js';

const G = TUNING.gravity, C = TUNING.cannon, GS = TUNING.gunship;
/** Rockets: eject speed, motor burn, thrust, drag, attitude lag (weathervaning), dispersion (sigma, rad). */
export const RK = { eject: 70, burn: 0.6, thrust: 690, drag: 1.4e-4, attTau: 0.08, sigma: 0.0045, ripple: 1 / 12, maxT: 9, maxRange: 2400, minRange: 120, lgAcc: 70 };
export const SALVOS = [1, 2, 4, 8];
/** Laser missiles. */
export const AT = { eject: 25, boost: 0.8, speed: 180, maxAcc: 120, minRange: 150, maxRange: 1800, maxT: 16, lostGrace: 0.6, cd: 0.8,
  w: { name: 'ATGM', pen: 800, penSpread: 0.1, spall: 2.2, frag: 3, calibre: 120, boom: 0.55 } };
export const GP = { name: '12.7', v0: 880, drag: 5.0e-4, rof: 14, sigma: 0.0011, pen: 22, penSpread: 0.15, spall: 0.3, frag: 0, calibre: 12.7, tracer: 5 };
export const MINE = { arm: 8, line: 6, gap: 0.14, trigger: 2.2, pen: 150, spall: 0.9 };
export const SMOKE = { grow: 4, r0: 5, r1: 17, h: 14, life: 40, k: 0.22 };
/** Pod positions: lateral offset (m, right positive) by station, forward and down from the rotor mast. */
const POD_X = [-2.3, -1.5, 1.5, 2.3], POD_FWD = 0.4, POD_DOWN = 1.1;

/** One rocket integration step (fixed dt): thrust along the rocket's attitude, which lags the air-relative velocity. */
export function rocketStep(p, wind, dt) {
  const ax = p.vx - wind.x, ay = p.vy - wind.y, az = p.vz, A = Math.hypot(ax, ay, az) || 1, r = p.rk;
  let fx = 0, fy = 0, fz = -G;
  if (p.t < RK.burn) {
    // fins turn the nose into the relative wind: the motor then pushes the rocket upwind (weathervaning)
    const k = Math.min(1, dt / RK.attTau);
    r.ax += (ax / A - r.ax) * k; r.ay += (ay / A - r.ay) * k; r.az += (az / A - r.az) * k;
    const l = Math.hypot(r.ax, r.ay, r.az) || 1; r.ax /= l; r.ay /= l; r.az /= l;
    fx += r.ax * RK.thrust; fy += r.ay * RK.thrust; fz += r.az * RK.thrust;
  }
  const d = RK.drag * A; fx -= d * ax; fy -= d * ay; fz -= d * az;
  p.vx += fx * dt; p.vy += fy * dt; p.vz += fz * dt;
  p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
}

export class Armament {
  constructor(world) {
    this.w = world;
    this.atgms = []; this.mines = []; this.smokes = []; this.illums = []; this.nextId = 1;
    this.solveCache = { tick: -1, key: '', e: 0 };
  }
  // ------------------------------------------------------------------ loadout
  /** Arm the gunship with a loadout: live stations, ammunition, flares, the mass and its performance. */
  equip(g, lo = presetLoadout()) {
    g.loadout = JSON.parse(JSON.stringify(lo));
    g.stations = lo.stations.map((s) => ({ store: s.store, wh: s.wh || null, n: STORES[s.store].n }));
    g.ammo = lo.ammo; g.ammoMax = lo.ammo; g.flares = lo.flares + (g.upg && g.upg.cm ? 20 : 0); g.chaff = 30 + (g.upg && g.upg.cm ? 20 : 0);
    const extra = g.stations.reduce((a, s) => a + (STORES[s.store].fuelS || 0), 0);
    if (g.dmg) { g.dmg.fuel = 42 * 60 + extra; g.fuelMax = g.dmg.fuel; }
    g.weapon = g.weapon || 0; g.salvoIdx = g.salvoIdx ?? 1; g.rkWh = this.rocketWarheads(g)[0] || null;
    g.special = this.specials(g)[0] || null;
    g.laser = g.laser || { id: -1, on: false };
    this.updateMass(g);
  }
  updateMass(g) {
    const M = g.mass = massPerf(loadoutMass(g.loadout, g) + (g.upg && g.upg.armour ? 180 : 0)); // the armour kit's weight
    if (g.upg && g.upg.engine) { M.speed = Math.min(1.12, M.speed * 1.06); M.accel *= 1.1; M.climb *= 1.1; }
  }
  /** Warheads currently loaded in rocket pods (in station order, unique). */
  rocketWarheads(g) { const out = []; for (const s of g.stations || []) if (STORES[s.store].kind === 'rockets' && !out.includes(s.wh)) out.push(s.wh); return out; }
  specials(g) { const out = []; for (const s of g.stations || []) { const k = STORES[s.store].kind; if (['gunpod', 'mines', 'aam', 'cargo'].includes(k) && !out.includes(k)) out.push(k); } return out; }
  count(g, kind, wh = null) { let n = 0; for (const s of g.stations || []) if (STORES[s.store].kind === kind && (!wh || s.wh === wh)) n += s.n; return n; }
  /** Weapon select: 1 cannon, 2 rockets (again: next warhead), 3 missiles, 4 special (again: next special). */
  select(g, k) {
    const w = this.w;
    if (k === 1) { const whs = this.rocketWarheads(g); if (g.weapon === 1 && whs.length > 1) g.rkWh = whs[(whs.indexOf(g.rkWh) + 1) % whs.length]; else if (!whs.includes(g.rkWh)) g.rkWh = whs[0] || null; }
    if (k === 3) { const sp = this.specials(g); if (g.weapon === 3 && sp.length > 1) g.special = sp[(sp.indexOf(g.special) + 1) % sp.length]; else if (!sp.includes(g.special)) g.special = sp[0] || null; }
    g.weapon = k; g.rkSalvo = 0; g.mineLeft = 0;
    w.events.push({ t: 'ui', what: 'weapon' });
  }
  // ------------------------------------------------------------------ per tick
  step(g, ctl, dt) {
    const w = this.w;
    const trig = ctl.fire && !g._fireHeld; g._fireHeld = ctl.fire;
    if (ctl.burst && g.weapon === 1) { g.salvoIdx = (g.salvoIdx + 1) % SALVOS.length; w.events.push({ t: 'ui', what: 'burst' }); }
    if (g.dmg && g.dmg.down) { g.rkSalvo = 0; return; }
    this.updateLaser(g);
    g.rkCd = (g.rkCd || 0) - dt; g.atCd = (g.atCd || 0) - dt; g.gpCd = (g.gpCd || 0) - dt; g.mnCd = (g.mnCd || 0) - dt;
    if (g.weapon === 1) { if (trig && !g.rkSalvo && g.rkWh) g.rkSalvo = SALVOS[g.salvoIdx]; if (g.rkSalvo > 0 && g.rkCd <= 0) { if (this.fireRocket(g, ctl.aim)) { g.rkSalvo--; g.rkCd = RK.ripple; } else g.rkSalvo = 0; } }
    if (g.weapon === 2 && trig && g.atCd <= 0) this.fireATGM(g);
    if (g.weapon === 3) {
      if (g.special === 'gunpod' && ctl.fire && g.gpCd <= 0) { if (this.fireGunPod(g, ctl.aim)) g.gpCd += 1 / GP.rof; }
      if (g.special === 'mines') { if (trig && !g.mineLeft) g.mineLeft = MINE.line; if (g.mineLeft > 0 && g.mnCd <= 0) { if (this.dropMine(g)) { g.mineLeft--; g.mnCd = MINE.gap; } else g.mineLeft = 0; } }
      if (g.special === 'aam' && trig) w.events.push({ t: 'ui', what: 'noTarget' });
    }
    if (g.gpCd < 0) g.gpCd = 0;
    if (w.tick % 30 === 0) this.updateMass(g);
  }
  /** Shared per-tick updates that don't depend on the player's input: missiles, mines, smoke, flares. */
  update(dt) {
    this.stepATGMs(dt);
    if (this.w.tick % 6 === 0) this.stepMines();
    this.stepSmoke(dt);
    for (const f of this.illums) { f.z = Math.max(this.w.groundAt(f.x, f.y) + 2, f.z - 1.6 * dt); f.x += this.w.wind.x * 0.8 * dt; f.y += this.w.wind.y * 0.8 * dt; }
    this.illums = this.illums.filter((f) => this.w.time - f.t0 < 30);
  }
  // ------------------------------------------------------------------ geometry
  podPos(g, i) {
    const fx = Math.sin(g.heading), fy = -Math.cos(g.heading), rx = -fy, ry = fx;
    return { x: g.x + fx * POD_FWD + rx * POD_X[i], y: g.y + fy * POD_FWD + ry * POD_X[i], z: this.w.groundAt(g.x, g.y) + g.alt - POD_DOWN };
  }
  /** The station that fires next for a store kind (alternating left and right). */
  nextStation(g, kind, wh = null) {
    const ids = [];
    g.stations.forEach((s, i) => { if (STORES[s.store].kind === kind && s.n > 0 && (!wh || s.wh === wh)) ids.push(i); });
    if (!ids.length) return -1;
    g._alt = ((g._alt || 0) + 1) % 1024;
    // prefer the opposite side to the last shot
    const want = g._lastSide === 'L' ? ids.filter((i) => POD_X[i] > 0) : ids.filter((i) => POD_X[i] < 0);
    const pick = (want.length ? want : ids)[0];
    g._lastSide = POD_X[pick] < 0 ? 'L' : 'R';
    return pick;
  }
  // ------------------------------------------------------------------ rockets
  /** Range along the nose (m) that the rocket sight is set to: the aim point's distance, projected on the nose. */
  rocketRange(g, aim) {
    const fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const along = (aim[0] - g.x) * fx + (aim[1] - g.y) * fy;
    return Math.max(RK.minRange, Math.min(RK.maxRange, along));
  }
  /**
   * Launch elevation (rad) that puts a rocket at range R along the nose at height tz in still air, with the
   * gunship's own velocity included (the sight knows the airframe's motion, not the wind). Bisection on a fast
   * simulation; cached per tick.
   */
  solveElevation(g, R, tz) {
    const key = Math.round(R) + ':' + Math.round(tz * 4) + ':' + Math.round(g.vx * 4) + ':' + Math.round(g.vy * 4) + ':' + Math.round(g.heading * 500) + ':' + Math.round(g.alt * 4);
    const c = this.solveCache; if (c.key === key) return c.e;
    const from = this.podPos(g, 1), fx = Math.sin(g.heading), fy = -Math.cos(g.heading), still = { x: 0, y: 0 };
    const rangeAt = (e) => {
      const ce = Math.cos(e), se = Math.sin(e);
      const p = { x: from.x, y: from.y, z: from.z, vx: g.vx + fx * ce * RK.eject, vy: g.vy + fy * ce * RK.eject, vz: (g.vz || 0) + se * RK.eject, t: 0, rk: { ax: fx * ce, ay: fy * ce, az: se } };
      const dt = 1 / 60;
      for (let i = 0; i < RK.maxT * 60; i++) {
        const px = p.x, py = p.y, pz = p.z;
        rocketStep(p, still, dt); p.t += dt;
        if (p.z <= tz && p.vz < 0) { const f = (pz - tz) / Math.max(1e-6, pz - p.z), x = px + (p.x - px) * f, y = py + (p.y - py) * f; return (x - from.x) * fx + (y - from.y) * fy; }
      }
      return (p.x - from.x) * fx + (p.y - from.y) * fy + 1e4; // never came down (shooting up)
    };
    let lo = -0.7, hi = 0.25;
    for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (rangeAt(m) < R) lo = m; else hi = m; }
    c.key = key; c.e = (lo + hi) / 2;
    return c.e;
  }
  /** A rocket's initial state from station i, aimed by the sight (no dispersion when rng is null). */
  rocketLaunch(g, i, aim, rng) {
    const w = this.w, R = this.rocketRange(g, aim), fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const tx = g.x + fx * R, ty = g.y + fy * R, tz = (w.terrain ? w.terrain.topAt(tx, ty) : 0) + 0.5;
    let e = this.solveElevation(g, R, tz), hd = g.heading;
    if (rng) { e += rng.normal() * RK.sigma; hd += rng.normal() * RK.sigma; }
    const from = this.podPos(g, i), ce = Math.cos(e), se = Math.sin(e), dx = Math.sin(hd) * ce, dy = -Math.cos(hd) * ce;
    return { x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z, vx: g.vx + dx * RK.eject, vy: g.vy + dy * RK.eject, vz: (g.vz || 0) + se * RK.eject, t: 0,
      rk: { ax: dx, ay: dy, az: se }, aimR: R, aimX: tx, aimY: ty };
  }
  /** CCIP: where a rocket fired now lands, with wind and the airframe's velocity (what the HUD marker shows). */
  predictRocket(g, aim) {
    const w = this.w; if (!g || !g.stations) return null;
    const p = this.rocketLaunch(g, 1, aim, null), dt = 1 / 120, T = w.terrain;
    for (let i = 0; i < RK.maxT * 120; i++) {
      const px = p.x, py = p.y, pz = p.z;
      rocketStep(p, w.wind, dt); p.t += dt;
      const top = T ? T.topAt(p.x, p.y) : 0;
      if (p.z <= top) { const t0 = T ? T.topAt(px, py) : 0, f = Math.max(0, Math.min(1, (pz - t0) / Math.max(1e-6, (pz - t0) - (p.z - top)))); return { x: px + (p.x - px) * f, y: py + (p.y - py) * f, z: top, t: p.t }; }
    }
    return null;
  }
  fireRocket(g, aim) {
    const w = this.w, i = this.nextStation(g, 'rockets', g.rkWh); if (i < 0) return false;
    const st = g.stations[i], W = WARHEADS[st.wh], p = this.rocketLaunch(g, i, aim, w.rng);
    st.n--; if (st.wh === 'lg') { g.spent = g.spent || {}; g.spent.lg = (g.spent.lg || 0) + 1; }
    Object.assign(p, { tracer: false, owner: 'player', side: 'blue', k: 0, w: { ...W, name: W.name + ' ROCKET', boom: W.special ? 0 : 0.42 }, alive: true, leaf: -Math.log(1 - w.rng.next() * 0.999) * 4, rocket: true, launchT: w.time });
    w.projectiles.push(p); w.countShot(p.w.name);
    g.firedT = w.time;
    w.events.push({ t: 'rocket', x: p.x, y: p.y, z: p.z, dir: [Math.sin(g.heading), -Math.cos(g.heading)], wh: st.wh });
    return true;
  }
  /** Per-step rocket extras: laser guidance after burnout, flechette burst before impact, illumination. True when consumed. */
  rocketExtras(p, dt) {
    const w = this.w, W = p.w;
    if (W.guided && p.t > RK.burn && w.player) {
      const tgt = this.laserPoint(w.player);
      if (tgt) {
        const dx = tgt.x - p.x, dy = tgt.y - p.y, dz = tgt.z - p.z, L = Math.hypot(dx, dy, dz) || 1, V = Math.hypot(p.vx, p.vy, p.vz) || 1;
        // steer the velocity towards the spot (limited lateral acceleration) and hold the glide against gravity
        let cx = dx / L * V - p.vx, cy = dy / L * V - p.vy, cz = dz / L * V - p.vz;
        const cl = Math.hypot(cx, cy, cz), m = RK.lgAcc * dt; if (cl > m) { cx *= m / cl; cy *= m / cl; cz *= m / cl; }
        p.vx += cx; p.vy += cy; p.vz += cz + G * dt;
      }
    }
    if (W.special === 'flechette' && p.t > RK.burn) {
      const rem = Math.hypot(p.aimX - p.x, p.aimY - p.y);
      if (rem < 140 || p.vz < -60) { this.flechette(p); return true; }
    }
    if (W.special === 'illum' && p.t > 2.4) {
      this.illums.push({ x: p.x, y: p.y, z: Math.max(p.z, w.groundAt(p.x, p.y) + 160), t0: w.time });
      w.events.push({ t: 'illum', x: p.x, y: p.y });
      return true;
    }
    return false;
  }
  /** Flechettes: the warhead bursts ~140 m short and the darts beat an ellipse of ground beyond it. */
  flechette(p) {
    const w = this.w, V = Math.hypot(p.vx, p.vy) || 1, dx = p.vx / V, dy = p.vy / V;
    const gz = w.groundAt(p.x, p.y), drop = Math.max(5, p.z - gz), slope = -p.vz / V;
    const dist = Math.min(260, drop / Math.max(0.05, slope + 0.04));
    const cx = p.x + dx * dist, cy = p.y + dy * dist, L = 70, Wd = 22;
    w.events.push({ t: 'flechette', x: cx, y: cy, dir: [dx, dy], L, W: Wd, bx: p.x, by: p.y, bz: p.z });
    for (const u of w.unitsNear(cx, cy, cx, cy, L / 2 + 4)) {
      if (u.dmg.destroyed) continue;
      const rx = u.x - cx, ry = u.y - cy, a = (rx * dx + ry * dy) / (L / 2), b = (-rx * dy + ry * dx) / (Wd / 2), q = a * a + b * b;
      if (q > 1) continue;
      const k = 1 - q * 0.6;
      if (u.inf) {
        const m = w.terrain ? w.terrain.matAt(u.x, u.y) : 0, covered = m === 3 || m === 4;
        const ph = (u.pose === 'prone' ? 0.3 : 0.6) * (covered ? 0.12 : 1) * k;
        w.suppressUnit(u, 0.5 * k);
        const r = w.rng.next();
        if (r < ph) w.markHit(u, { w: { name: 'FLECH ROCKET' } });
        if (r < ph * 0.6) w.killSoldier(u, 'player'); else if (r < ph) { if (u.dmg.wounded) w.killSoldier(u, 'player'); else { u.dmg.wounded = true; w.unitEvent(u, 'WOUNDED'); } }
      } else if (UNIT_CLASSES[u.kind].soft) {
        w.markHit(u, { w: { name: 'FLECH ROCKET' } });
        for (const e of w.fragUnit(u, 0, 6, { spall: 0.25 * k })) w.unitEvent(u, e);
      } else w.suppressUnit(u, 0.15 * k);
    }
    w.animalBlast(cx, cy, 14);
  }
  /** Special warheads that act where the rocket lands: smoke. */
  landed(p, x, y) {
    if (p.w.special === 'smoke') { this.smokes.push({ x, y, t0: this.w.time, r: SMOKE.r0, h: 4, dens: 0, id: this.nextId++ }); this.w.events.push({ t: 'smoke', x, y }); }
  }
  stepSmoke(dt) {
    const w = this.w;
    for (const s of this.smokes) {
      const age = w.time - s.t0, k = Math.min(1, age / SMOKE.grow), q = s.mark ? 0.4 : 1; // a marking grenade: a small coloured plume
      s.r = (SMOKE.r0 + (SMOKE.r1 - SMOKE.r0) * Math.sqrt(k)) * q; s.h = (4 + (SMOKE.h - 4) * k) * (s.mark ? 0.7 : 1);
      s.dens = Math.min(1, age / 1.5) * Math.min(1, (SMOKE.life - age) / 8);
      s.x += w.wind.x * 0.5 * dt; s.y += w.wind.y * 0.5 * dt;
    }
    this.smokes = this.smokes.filter((s) => w.time - s.t0 < SMOKE.life);
    if (w.los) w.los.smokes = this.smokes;
  }
  // ------------------------------------------------------------------ laser and missiles
  /** The unit the laser is on: the oldest guiding missile's target, else the lock. */
  laserTarget(g) { return g.laser && g.laser.id >= 0 ? g.laser.id : g.lock; }
  /** Laser spot (a point on the target), or null when the laser is off. */
  laserPoint(g) {
    if (!g.laser || !g.laser.on) return null;
    const u = this.w.unitById(this.laserTarget(g)); if (!u) return null;
    const cls = UNIT_CLASSES[u.kind];
    return { x: u.x, y: u.y, z: u.z + (cls.box ? cls.box.H * 0.9 : 1), vx: u.vx || 0, vy: u.vy || 0 };
  }
  /** Laser on: a target, sensors working, within the turret's arc, in line of sight (smoke and trees block it). */
  updateLaser(g) {
    const w = this.w, L = g.laser;
    // the laser follows the missiles: when the one it guides is gone it moves to the oldest one still flying
    const flying = this.atgms.filter((m) => m.alive && m.guided);
    if (L.id >= 0 && !flying.some((m) => m.target === L.id)) { const next = flying[0]; const was = L.id; L.id = next ? next.target : -1; if (next && was !== L.id) w.events.push({ t: 'laser', what: 'switch', id: L.id }); }
    if (w.tick % 6) return;
    const id = this.laserTarget(g), u = id >= 0 ? w.unitById(id) : null;
    let on = !!u && !(g.perf && g.perf.sensors === false) && !(g.dmg && g.dmg.down);
    if (on) {
      const rel = wrapPi(bearing(u.x - g.x, u.y - g.y) - g.heading);
      if (Math.abs(rel) > C.turretLimit) on = false;
    }
    if (on && w.los) { const cls = UNIT_CLASSES[u.kind]; on = w.los.trace(g.x, g.y, w.groundAt(g.x, g.y) + g.alt - 1.4, u.x, u.y, u.z + (cls.box ? cls.box.H * 0.7 : 1), 4, 1.6) > 0.3; }
    if (L.on && !on && flying.length) w.events.push({ t: 'laser', what: 'lost' });
    L.on = on;
  }
  /** Cycle the laser between the targets of missiles in flight (Q/E). True if it did something. */
  cycleLaser(g, dir) {
    const ids = [...new Set(this.atgms.filter((m) => m.alive && m.guided).map((m) => m.target))];
    if (ids.length < 2) return false;
    const i = ids.indexOf(g.laser.id); g.laser.id = ids[(i + dir + ids.length) % ids.length];
    this.w.events.push({ t: 'laser', what: 'switch', id: g.laser.id });
    return true;
  }
  /** Missile launch constraints for the HUD: 'NO LOCK' | 'MIN RANGE' | 'MAX RANGE' | 'IN RANGE' | 'NO MISSILES'. */
  atgmStatus(g) {
    if (this.count(g, 'atgm') === 0) return 'NO MISSILES';
    const u = g.lock >= 0 ? this.w.unitById(g.lock) : null; if (!u) return 'NO LOCK';
    const r = Math.hypot(u.x - g.x, u.y - g.y);
    return r < AT.minRange ? 'MIN RANGE' : r > AT.maxRange ? 'MAX RANGE' : 'IN RANGE';
  }
  fireATGM(g) {
    const w = this.w, u = g.lock >= 0 ? w.unitById(g.lock) : null;
    if (!u) { w.events.push({ t: 'ui', what: 'noTarget' }); return false; }
    const r = Math.hypot(u.x - g.x, u.y - g.y); if (r > AT.maxRange) { w.events.push({ t: 'ui', what: 'noTarget' }); return false; }
    const i = this.nextStation(g, 'atgm'); if (i < 0) return false;
    g.stations[i].n--; g.atCd = AT.cd; g.spent = g.spent || {}; g.spent.atgm = (g.spent.atgm || 0) + 1;
    const from = this.podPos(g, i), fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const cls = UNIT_CLASSES[u.kind];
    const m = { id: this.nextId++, x: from.x, y: from.y, z: from.z, px: from.x, py: from.y, pz: from.z, vx: g.vx + fx * AT.eject, vy: g.vy + fy * AT.eject, vz: 2, t: 0,
      target: u.id, end: { x: u.x, y: u.y, z: u.z + (cls.box ? cls.box.H * 0.6 : 1) }, sz: from.z, T: Math.max(2.5, r / AT.speed), had: false, lostT: 0, guided: true, alive: true, dist: 0,
      cruise: Math.max(22, Math.min(70, r * 0.075)), sx: from.x, sy: from.y, leaf: 3, w: AT.w, owner: 'player', side: 'blue', atgm: true };
    this.atgms.push(m); w.countShot(AT.w.name);
    // the laser goes to this target unless it is busy guiding an earlier missile
    if (!(g.laser.id >= 0 && this.atgms.some((o) => o !== m && o.alive && o.guided && o.target === g.laser.id))) g.laser.id = u.id;
    g.firedT = w.time; g.launchT = w.time;
    w.events.push({ t: 'plaunch', x: from.x, y: from.y, z: from.z, id: m.id, dir: [fx, fy] });
    return true;
  }
  /**
   * Missiles fly a scripted arc (game logic, not a guidance model): from the rail up over a hump and down onto the end
   * point. While the laser is on their target the end point follows it; when the laser is lost for longer than the
   * grace time the end point freezes where it was and the missile goes wide. A missile still waiting for the laser
   * (ripple) aims at where its target was at launch until the laser comes to it.
   */
  stepATGMs(dt) {
    const w = this.w, g = w.player;
    for (const m of this.atgms) {
      if (!m.alive) continue;
      m.px = m.x; m.py = m.y; m.pz = m.z; m.t += dt;
      if (m.guided && g) {
        const spot = this.laserTarget(g) === m.target ? this.laserPoint(g) : null;
        if (spot) { m.had = true; m.lostT = 0; m.end = { x: spot.x, y: spot.y, z: spot.z }; }
        else if (m.had) { m.lostT += dt; if (m.lostT > AT.lostGrace) { m.guided = false; const a = w.rng.range(0, Math.PI * 2), r = w.rng.range(25, 60); m.end = { x: m.end.x + Math.cos(a) * r, y: m.end.y + Math.sin(a) * r, z: w.groundAt(m.end.x, m.end.y) }; w.events.push({ t: 'laser', what: 'miss', id: m.id }); } }
      }
      const f = Math.min(1, m.t / m.T), e = m.end;
      const bx = m.sx + (e.x - m.sx) * f, by = m.sy + (e.y - m.sy) * f, bz = m.sz + (e.z - m.sz) * f;
      // hump: rises early, falls steeply at the end (top attack)
      const hump = m.cruise * Math.sin(Math.PI * Math.pow(f, 0.7));
      m.x = bx; m.y = by; m.z = bz + hump;
      m.vx = (m.x - m.px) / dt; m.vy = (m.y - m.py) / dt; m.vz = (m.z - m.pz) / dt;
      m.dist += Math.hypot(m.x - m.px, m.y - m.py);
      if (f >= 1) { m.z = bz - 2; } // carry through the end point so the last segment reaches the target
      this.collideATGM(m);
      if (m.alive && f >= 1) { m.alive = false; w.impact(m, m.x, m.y, w.groundAt(m.x, m.y), 0); }
    }
    this.atgms = this.atgms.filter((m) => m.alive);
  }
  collideATGM(m) {
    const w = this.w;
    let best = null, bf = 2, bu = null;
    for (const u of w.unitsNear(m.px, m.py, m.x, m.y, 6)) {
      if (u.inf && u.dmg.dead) continue;
      const box = UNIT_CLASSES[u.kind].box; if (!box) continue;
      const h = sweepBox(u, box, m.px, m.py, m.pz, m.x, m.y, m.z);
      if (h && h.f < bf) { bf = h.f; best = h; bu = u; }
    }
    const th = w.terrain ? sweepTerrain(w.terrain, m.px, m.py, m.pz, m.x, m.y, m.z, m) : (m.z <= 0 ? { x: m.x, y: m.y, z: 0, f: 1, mat: 0 } : null);
    if (!best && !th) return;
    m.alive = false;
    const armed = Math.hypot(m.x - m.sx, m.y - m.sy) >= AT.minRange;
    const x = best && (!th || bf <= th.f) ? m.px + (m.x - m.px) * bf : th.x, y = best && (!th || bf <= th.f) ? m.py + (m.y - m.py) * bf : th.y, z = best && (!th || bf <= th.f) ? m.pz + (m.z - m.pz) * bf : th.z;
    if (!armed) { w.events.push({ t: 'impact', x, y, z, mat: 'metal', pen: false, dud: true }); w.events.push({ t: 'laser', what: 'dud', id: m.id }); return; }
    if (best && (!th || bf <= th.f)) { w.hitUnit(m, bu, best); if (bu.inf && !bu.dmg.dead) w.killSoldier(bu, 'player'); }
    else w.impact(m, th.x, th.y, th.z, th.mat);
  }
  // ------------------------------------------------------------------ gun pod and mines
  /** Gun pod aim: along the nose, elevated for the aim point's range (like the rockets). */
  gunPodShot(g, aim, i) {
    const w = this.w, from = this.podPos(g, i), R = Math.max(50, this.rocketRange(g, aim)), fx = Math.sin(g.heading), fy = -Math.cos(g.heading);
    const tx = g.x + fx * R, ty = g.y + fy * R, tz = (w.terrain ? w.terrain.topAt(tx, ty) : 0) + 0.5;
    const sol = solveAim(from, { x: tx, y: ty, z: tz }, GP.v0, GP.drag), h = Math.hypot(sol.dir.x, sol.dir.y);
    return { from, dir: { x: fx * h, y: fy * h, z: sol.dir.z } };
  }
  predictGunPod(g, aim) {
    const i = (g.stations || []).findIndex((s) => STORES[s.store].kind === 'gunpod'); if (i < 0) return null;
    const s = this.gunPodShot(g, aim, i);
    return fly(s.from, { x: s.dir.x * GP.v0 + g.vx, y: s.dir.y * GP.v0 + g.vy, z: s.dir.z * GP.v0 + (g.vz || 0) }, GP.drag, { terrain: this.w.terrain, maxT: 5 });
  }
  fireGunPod(g, aim) {
    const w = this.w, i = this.nextStation(g, 'gunpod'); if (i < 0) return false;
    const st = g.stations[i]; st.n--;
    const s = this.gunPodShot(g, aim, i);
    let { x: dx, y: dy, z: dz } = s.dir;
    const h = Math.hypot(dx, dy) || 1, ex = w.rng.normal() * GP.sigma, ey = w.rng.normal() * GP.sigma;
    dx += (-dy / h) * ex - dz * dx / h * ey; dy += (dx / h) * ex - dz * dy / h * ey; dz += h * ey;
    const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    const n = (g._gpN = (g._gpN || 0) + 1);
    w.projectiles.push({ x: s.from.x, y: s.from.y, z: s.from.z, px: s.from.x, py: s.from.y, pz: s.from.z, vx: dx * GP.v0 + g.vx, vy: dy * GP.v0 + g.vy, vz: dz * GP.v0 + (g.vz || 0), t: 0,
      tracer: n % GP.tracer === 0, owner: 'player', side: 'blue', k: GP.drag, w: GP, alive: true, leaf: -Math.log(1 - w.rng.next() * 0.999) * 8 });
    w.stats.fired++; w.countShot(GP.name); g.firedT = w.time;
    w.events.push({ t: 'fire', x: s.from.x, y: s.from.y, z: s.from.z, dir: [dx, dy], pod: true });
    return true;
  }
  dropMine(g) {
    const w = this.w, i = this.nextStation(g, 'mines'); if (i < 0) return false;
    g.stations[i].n--; g.spent = g.spent || {}; g.spent.mines = (g.spent.mines || 0) + 1;
    const fx = Math.sin(g.heading), fy = -Math.cos(g.heading), r = w.rng;
    // the mine falls for about a second and carries the airframe's speed with it
    const fall = Math.sqrt(2 * Math.max(1, g.alt) / G) * 0.8;
    const x = g.x + g.vx * fall + r.range(-1.2, 1.2) - fx * 2, y = g.y + g.vy * fall + r.range(-1.2, 1.2) - fy * 2;
    this.mines.push({ id: this.nextId++, x, y, t0: w.time, armT: w.time + MINE.arm + fall, alive: true, side: 'blue' }); w.countShot('MINE');
    w.events.push({ t: 'mine', x, y });
    return true;
  }
  stepMines() {
    const w = this.w;
    for (const m of this.mines) {
      if (!m.alive || w.time < m.armT) continue;
      for (const u of w.unitsNear(m.x, m.y, m.x, m.y, 4)) {
        if (u.inf || u.offmap || u.dmg.destroyed || u.wreck) continue;
        const fx = Math.sin(u.heading), fy = -Math.cos(u.heading), rx = m.x - u.x, ry = m.y - u.y;
        const lat = rx * -fy + ry * fx, fwd = rx * fx + ry * fy, box = UNIT_CLASSES[u.kind].box;
        if (Math.abs(lat) > box.W / 2 + 0.3 || Math.abs(fwd - box.y) > box.L / 2 + 0.3) continue;
        m.alive = false; this.mineBlast(m, u, lat, fwd); break;
      }
    }
    this.mines = this.mines.filter((m) => m.alive);
  }
  /** A mine under a vehicle: the track or wheels above it are wrecked; the belly may be holed. */
  mineBlast(m, u, lat, fwd) {
    const w = this.w, cls = UNIT_CLASSES[u.kind];
    w.events.push({ t: 'explode', x: m.x, y: m.y, z: w.groundAt(m.x, m.y), size: 0.7 });
    let near = null, nd = Infinity;
    for (const c of cls.components) if (c.role === 'track' || c.role === 'wheels') { const d = Math.abs(c.a[0] - lat); if (d < nd) { nd = d; near = c; } }
    if (near) u.dmg.hp[near.id] = Math.min(u.dmg.hp[near.id], -0.2);
    const hit = { f: 0, face: 'top', local: [lat, fwd, 0.25], dirLocal: [0, 0, 1], cos: 1 };
    const fake = { px: m.x, py: m.y, pz: u.z, x: m.x, y: m.y, z: u.z + 0.3, owner: 'player', w: { name: 'MINE', pen: MINE.pen, penSpread: 0.2, spall: MINE.spall, frag: 0, calibre: 120 } };
    w.hitUnit(fake, u, hit);
  }
}
