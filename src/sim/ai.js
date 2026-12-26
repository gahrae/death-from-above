// @ts-check
// Enemy and friendly AI (UNITS.md 5, 6): groups with orders (columns on roads, squads, static sites) and a unit
// layer that picks targets from its side's contacts and fires with lead. Readable on purpose: a column halts when
// hit or when it sees the enemy, pushes off the road into cover and dismounts its infantry. Pure: runs in Node.
import { UNIT_CLASSES } from '../data/units.js';
import { WEAPONS } from '../data/weapons.js';
import { solveAim } from './ballistics.js';
import { MAT } from './terrain.js';
import { PLAYER_ID } from './spotting.js';
import { wrapPi, bearing } from './flight.js';
import { SUPP, canFire, accuracyMult, reactionMult } from './suppression.js';
import { wingSeenBy } from './wingman.js';

const GROUP_HZ = 5, TARGET_HZ = 2;
const REACT = [0.6, 2.5];

/** Arc-length point on a polyline with precomputed cumulative lengths. */
export function routePoint(R, s) {
  const P = R.pts, S = R.s;
  s = Math.max(0, Math.min(S[S.length - 1], s));
  let i = 1; while (i < S.length - 1 && S[i] < s) i++;
  const t = (s - S[i - 1]) / Math.max(1e-6, S[i] - S[i - 1]);
  const a = P[i - 1], b = P[i];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, h: bearing(b.x - a.x, b.y - a.y) };
}
export function makeRoute(pts) { const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)); return { pts, s, len: s[s.length - 1] }; }

export class AI {
  constructor(world) { this.w = world; this.groups = []; this.nextGroup = 1; }
  /**
   * @param {{side:string, kind:'column'|'squad'|'site', units:any[], route?:any, speed?:number, spacing?:number, s0?:number, anchor?:{x:number,y:number}, facing?:number}} spec
   */
  addGroup(spec) {
    const g = { id: this.nextGroup++, state: spec.kind === 'column' ? 'move' : 'hold', contactT: -99, deployT: -1, threat: null, ...spec };
    g.units.forEach((u, i) => { u.group = g.id; u.slot = i; });
    if (spec.kind === 'column' && spec.route) {
      const sp = spec.spacing || 35;
      g.leadS = spec.s0 ?? (g.units.length - 1) * sp + 5;
      // vehicles behind the route start are still off the map: they arrive one by one
      g.units.forEach((u, i) => { u.s = g.leadS - i * sp; u.offmap = u.s < 0; const p = routePoint(g.route, u.s); u.x = p.x; u.y = p.y; u.heading = p.h; u.turret = p.h; });
    }
    this.groups.push(g);
    return g;
  }
  groupOf(u) { return this.groups.find((g) => g.id === u.group); }
  step(dt) {
    const w = this.w, tick = w.tick, gp = Math.round(120 / GROUP_HZ);
    for (const g of this.groups) {
      if (g.pushThrough) for (const u of g.units) if (!u.inf && !u.dmg.destroyed && (u.dmg.mobility || u.dmg.bailed)) { (g.stalled || (g.stalled = [])).push(u); u.speed = 0; u.vx = u.vy = 0; }
      g.units = g.units.filter((u) => !u.dmg.destroyed && !(u.inf && u.dmg.dead) && !u.surrendered && !u.escaped && !(g.pushThrough && (u.dmg.mobility || u.dmg.bailed)));
      if (!g.units.length) continue;
      if ((g.id + tick) % gp === 0) this.think(g, gp / 120);
      if (g.kind === 'column' && g.state === 'move') this.advance(g, dt);
    }
    const tp = Math.round(120 / TARGET_HZ);
    for (const u of w.units) {
      const cls = UNIT_CLASSES[u.kind];
      if (cls.radar && !u.offmap) {
        if (u.dmg.destroyed || u.dmg.bailed) { u.radarSearch = u.radarTrack = false; }
        else { if ((u.id + tick) % tp === 0) this.radarScan(u); if (!cls.weapons.length && !(u.dmg.hp.radar <= 0)) u.turret = wrapPi(u.turret + dt * 1.6); }
      }
      if (u.offmap || u.dmg.destroyed || u.dmg.bailed || (u.inf && u.dmg.dead) || !u.wpn || u.surrendered) continue;
      if ((u.id + tick) % tp === 0) this.selectTargets(u);
      this.fire(u, dt);
      if (u.move) this.drive(u, dt);
      if (u.inf) this.stepSoldier(u, dt);
    }
  }
  // ------------------------------------------------------------------ group layer
  think(g, dt) {
    const w = this.w, side = w.spot.table(g.side), lead = g.units[0];
    // contact: hit recently, or a seen enemy close enough, or the gunship seen within reach
    let threat = null, td = Infinity;
    for (const c of side.values()) {
      if (!c.seen || c.wreck) continue;
      const d = Math.hypot(c.x - lead.x, c.y - lead.y);
      const reach = c.id === PLAYER_ID ? 800 : 1200; // the gunship alone doesn't stop a column unless it comes close or fires
      if (d < reach && d < td) { td = d; threat = c; }
    }
    const hit = g.units.some((u) => w.time - u.hitT < 3);
    if (threat || hit) { g.contactT = w.time; if (threat) g.threat = { x: threat.x, y: threat.y }; else if (!g.threat) { const u = g.units.find((v) => w.time - v.hitT < 3); g.threat = u && u.lastShooter ? { x: u.lastShooter.x, y: u.lastShooter.y } : null; } }
    if (g.kind === 'column') {
      if (g.pushThrough && g.state === 'move' && (threat || hit) && !g.pushing) { g.pushing = true; g.speed = g.pushSpeed || g.speed * 1.5; w.events.push({ t: 'ai', what: 'push', group: g.id }); }
      if (!g.pushThrough && g.state === 'move' && (threat || hit)) { g.state = 'halt'; g.deployT = w.time + w.rng.range(REACT[0], REACT[1]); w.events.push({ t: 'ai', what: 'halt', group: g.id }); }
      if (g.state === 'halt' && w.time >= g.deployT) { g.state = 'deploy'; this.deploy(g); }
      // resume the advance when nothing has happened for a while
      // with an objective: after deploying, assault towards it in bounds (vehicles overwatch each other: half move at a time)
      if (g.state === 'deploy' && g.objective && w.time - g.deployT > 20) { g.state = 'assault'; g.boundT = w.time; g.half = 0; }
      if (g.state === 'assault' && w.time >= g.boundT) { this.bound(g); g.boundT = w.time + w.rng.range(22, 34); }
      if ((g.state === 'deploy' || g.state === 'hold') && w.time - g.contactT > 75 && g.route && !g.objective) { g.state = 'remount'; this.remount(g); }
      if (g.state === 'remount' && g.units.every((u) => !u.move)) { g.state = 'move'; this.rejoinRoute(g); }
    }
    if (g.kind === 'squad') {
      if (g.state === 'hold' && (threat || hit) && !g.covered) { g.covered = true; this.squadToCover(g); }
      // dismounted squads of an assaulting column follow it forward
      const parent = g.parent && this.groups.find((p) => p.id === g.parent);
      if (parent && parent.state === 'assault' && w.time >= (g.boundT || 0)) { g.boundT = w.time + w.rng.range(26, 40); this.squadBound(g, parent.objective); }
    }
  }
  /** Leader drives the route; the others keep their spacing behind it. */
  advance(g, dt) {
    const w = this.w, sp = g.spacing || 35;
    const blocked = g.units.some((u) => u.dmg.mobility && !u.offmap) || (!g.exit && g.leadS >= g.route.len - 2);
    const v = blocked ? 0 : g.speed || 10;
    g.leadS = g.exit ? g.leadS + v * dt : Math.min(g.route.len, g.leadS + v * dt);
    // a fallen bridge on the route: everyone short of it stops at the edge (the column queues behind)
    const cut = w.structs ? w.structs.cutOn(g.route) : null;
    if (cut !== null && g.leadS < cut + 30) g.leadS = Math.min(g.leadS, cut - 10);
    for (const u of g.units) {
      if (g.exit && u.s >= g.route.len - 1) { u.escaped = true; u.offmap = true; u.speed = 0; u.vx = u.vy = 0; w.events.push({ t: 'escaped', unit: u.id, group: g.id }); continue; }
      const want = g.leadS - u.slot * sp;
      const cls = UNIT_CLASSES[u.kind], vmax = Math.min(cls.roadSpeed || 12, (g.speed || 10) * 1.3);
      const target = u.dmg.mobility ? 0 : Math.max(0, Math.min(vmax, v + (want - u.s) * 0.5));
      u.speed += Math.max(-4 * dt, Math.min(2.5 * dt, target - u.speed));
      // don't drive into the vehicle ahead (a halted or knocked-out vehicle blocks the road)
      const ahead = g.units.find((o) => o !== u && o.s > u.s && o.s - u.s < 14);
      if (ahead && u.speed > 0) u.speed = Math.max(0, Math.min(u.speed, (ahead.s - u.s - 10) * 0.6));
      if (cut !== null && u.s < cut) {
        const room = cut - 8 - u.s;
        if (room < 16 && u.speed > 0) u.speed = Math.max(0, Math.min(u.speed, room * 0.6));
        if (room < 3 && !g.cutHalt) { g.cutHalt = true; w.events.push({ t: 'ai', what: 'blocked', group: g.id, x: u.x, y: u.y }); }
      }
      u.s += u.speed * dt;
      if (u.offmap) { if (u.s >= 0) u.offmap = false; else continue; }
      const p = routePoint(g.route, u.s);
      // steer round vehicles stalled on the road
      if (g.stalled) for (const st of g.stalled) { const ds = Math.abs(st.s - u.s); if (ds < 14) { const k = (1 - ds / 14) * 4.8; p.x += Math.cos(p.h) * k; p.y += Math.sin(p.h) * k; } }
      u.vx = (p.x - u.x) / dt; u.vy = (p.y - u.y) / dt;
      u.x = p.x; u.y = p.y;
      if (u.speed > 0.3) u.heading = p.h;
    }
  }
  /** Push off the road into cover; carriers dismount their squads. */
  deploy(g) {
    const w = this.w;
    for (const u of g.units) {
      const cls = UNIT_CLASSES[u.kind];
      if (u.offmap) { u.s = 0; u.offmap = false; const p = routePoint(g.route, 0); u.x = p.x; u.y = p.y; }
      u.speed = 0;
      if (cls.static) continue;
      // SPAAGs stay where they can see the sky and keep their radar on the threat
      if (u.kind === 'spaag') continue;
      const c = this.coverPoint(u, g.threat, cls.tracked ? 60 : 35, !cls.tracked);
      if (c) u.move = { x: c.x, y: c.y, v: cls.tracked ? 8 : 6 };
      if (cls.carries && !u.dismounted) this.dismount(u, g);
    }
  }
  /** One bound of an assault: half the vehicles move up to cover 80-130 m nearer the objective, the rest overwatch. */
  bound(g) {
    const w = this.w; g.half ^= 1;
    g.units.forEach((u, i) => {
      const cls = UNIT_CLASSES[u.kind];
      if (cls.static || u.kind === 'spaag' || u.kind === 'truck' || u.dmg.mobility || u.move) return;
      if ((i & 1) !== g.half) return;
      if (u.dmg.suppression > 0.6) return; // pinned by fire: stay put this time
      const p = this.advancePoint(u, g.objective, w.rng.range(80, 130), !cls.tracked);
      if (p) u.move = { x: p.x, y: p.y, v: cls.tracked ? 7 : 6 };
    });
  }
  squadBound(g, obj) {
    const lead = g.units.find((u) => !u.broken); if (!lead || g.units.some((u) => u.pinned)) return;
    const p = this.advancePoint(lead, obj, this.w.rng.range(50, 80), false, true);
    if (!p) return;
    g.anchor = p;
    g.units.forEach((s, i) => { if (s.broken) return; const a = i * 2.4, rr = 2 + (i % 3) * 1.6; s.move = { x: p.x + Math.cos(a) * rr, y: p.y + Math.sin(a) * rr, v: 3.5 }; s.pose = 'stand'; });
  }
  /** A spot about `bound` metres nearer the objective, preferring cover, reachable without crossing obstacles. */
  advancePoint(u, obj, bound, wheeled, soldier = false) {
    const w = this.w, T = w.terrain, d = Math.hypot(obj.x - u.x, obj.y - u.y);
    if (d < 60) return null;
    const dx = (obj.x - u.x) / d, dy = (obj.y - u.y) / d, b = Math.min(bound, d - 40);
    let best = null, bs = -Infinity;
    for (let i = 0; i < 14; i++) {
      const lat = w.rng.range(-0.5, 0.5) * b, fw = b * w.rng.range(0.75, 1.1);
      const x = u.x + dx * fw - dy * lat, y = u.y + dy * fw + dx * lat;
      if (!this.passable(u.x, u.y, x, y, wheeled, soldier)) continue;
      let conceal = 0;
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, m = T.matAt(x + Math.cos(a) * (soldier ? 2.5 : 6), y + Math.sin(a) * (soldier ? 2.5 : 6)); if (m === MAT.tree || m === MAT.building) conceal++; }
      const s = conceal + (fw / b) * 2 - Math.abs(lat) / b + w.rng.next() * 0.3;
      if (s > bs) { bs = s; best = { x, y }; }
    }
    return best;
  }
  remount(g) { for (const u of g.units) { const p = routePoint(g.route, u.s); u.move = { x: p.x, y: p.y, v: 6 }; } }
  rejoinRoute(g) { g.leadS = Math.max(...g.units.map((u) => u.s)); for (const u of g.units) u.speed = 0; }
  /** A point within reach that is next to trees or buildings, preferring the side away from the threat. */
  coverPoint(u, threat, reach, wheeled, soldier = false) {
    const w = this.w, T = w.terrain, r = w.rng;
    let best = null, bs = -Infinity;
    const ax = threat ? u.x - threat.x : 0, ay = threat ? u.y - threat.y : 0, al = Math.hypot(ax, ay) || 1;
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2 + r.range(-0.1, 0.1), d = reach * r.range(0.35, 1);
      const x = u.x + Math.cos(a) * d, y = u.y + Math.sin(a) * d;
      if (!this.passable(u.x, u.y, x, y, wheeled, soldier)) continue;
      let conceal = 0;
      for (let k = 0; k < 8; k++) { const b = k * Math.PI / 4, m = T.matAt(x + Math.cos(b) * (soldier ? 2.5 : 5), y + Math.sin(b) * (soldier ? 2.5 : 5)); if (m === MAT.tree || m === MAT.building) conceal++; }
      const away = threat ? (Math.cos(a) * ax + Math.sin(a) * ay) / al : 0;
      const s = conceal * 1.0 + away * 0.9 - d / reach * 0.4 + r.next() * 0.2;
      if (s > bs) { bs = s; best = { x, y }; }
    }
    return best;
  }
  passable(x0, y0, x1, y1, wheeled, soldier) {
    const T = this.w.terrain, n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3);
    for (let i = 1; i <= n; i++) {
      const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n;
      if (x < 40 || y < 40 || x > T.size - 40 || y > T.size - 40) return false;
      const m = T.matAt(x, y), k = T.cell(x, y);
      if (m === MAT.water || m === MAT.building) return false;
      if (!soldier && m === MAT.tree && k >= 0 && T.grids.low[k] === 0) return false; // hedges stop vehicles
      if (wheeled && m === MAT.tree) return false;
      if (Math.abs(T.groundAt(x, y) - T.groundAt(x0 + (x1 - x0) * (i - 1) / n, y0 + (y1 - y0) * (i - 1) / n)) > 1.8) return false;
    }
    return true;
  }
  dismount(u, g) {
    const w = this.w, cls = UNIT_CLASSES[u.kind];
    u.dismounted = true;
    const n = u.cargoN ?? cls.carries, roles = u.cargo || defaultSquad(n, w.rng);
    const fx = Math.sin(u.heading), fy = -Math.cos(u.heading), members = [];
    roles.forEach((role, i) => {
      const s = w.addSoldier(u.side, role, u.x - fx * 5 + (i - roles.length / 2) * 1.4 * fy, u.y - fy * 5 - (i - roles.length / 2) * 1.4 * fx);
      members.push(s);
    });
    const sq = this.addGroup({ side: u.side, kind: 'squad', units: members, anchor: { x: u.x - fx * 8, y: u.y - fy * 8 }, parent: g.id });
    sq.threat = g.threat; sq.covered = true; this.squadToCover(sq);
    w.events.push({ t: 'ai', what: 'dismount', unit: u.id, n: members.length });
  }
  /** Squad: a cover point for the group, each soldier to a spot around it. */
  squadToCover(g) {
    const lead = g.units[0];
    const c = this.coverPoint(lead, g.threat, 70, false, true) || { x: lead.x, y: lead.y };
    g.anchor = c;
    g.units.forEach((s, i) => {
      if (s.broken) return;
      const a = i * 2.4, rr = 2 + (i % 3) * 1.6;
      s.move = { x: c.x + Math.cos(a) * rr, y: c.y + Math.sin(a) * rr, v: 3.2 };
    });
  }
  // ------------------------------------------------------------------ movement
  drive(u, dt) {
    const w = this.w, cls = UNIT_CLASSES[u.kind], m = u.move;
    const dx = m.x - u.x, dy = m.y - u.y, d = Math.hypot(dx, dy);
    if (d < (u.inf ? 0.6 : 3) || u.dmg.mobility || (u.inf && u.pinned)) { u.move = null; u.speed = 0; u.vx = u.vy = 0; return; }
    const want = bearing(dx, dy), err = wrapPi(want - u.heading);
    if (u.inf) { u.heading = want; u.speed = m.v * (u.dmg.wounded ? 0.4 : 1); }
    else {
      const turn = cls.tracked ? 0.9 : Math.max(0.15, u.speed / 9);
      u.heading = wrapPi(u.heading + Math.max(-turn * dt, Math.min(turn * dt, err)));
      const mat = w.terrain.matAt(u.x, u.y), terr = mat === MAT.road ? 1 : mat === MAT.tree ? 0.3 : 0.6;
      const vt = Math.abs(err) > 1 && cls.tracked ? 0 : Math.min(m.v * terr, d * 0.5 + 0.5);
      u.speed += Math.max(-4 * dt, Math.min(2 * dt, vt - u.speed));
    }
    const fx = Math.sin(u.heading), fy = -Math.cos(u.heading);
    const nx = u.x + fx * u.speed * dt, ny = u.y + fy * u.speed * dt;
    const mat = w.terrain.matAt(nx, ny);
    if (mat === MAT.building || mat === MAT.water) { u.move = null; u.speed = 0; u.vx = u.vy = 0; return; }
    u.vx = fx * u.speed; u.vy = fy * u.speed; u.x = nx; u.y = ny;
  }
  /** Posture and morale states (suppression.js keeps the numbers): pinned soldiers go prone, broken ones run. */
  stepSoldier(u, dt) {
    const w = this.w, s = u.dmg.suppression;
    if (u.broken) {
      if (!u.retreat) { u.retreat = this.retreatPoint(u) || { x: u.x, y: u.y }; u.move = { x: u.retreat.x, y: u.retreat.y, v: 4.2 }; w.events.push({ t: 'ai', what: 'broken', unit: u.id }); }
      u.pose = u.move ? 'stand' : 'prone';
      // the enemy on top of them: they give up
      if ((u.id + w.tick) % 30 === 0 && this.enemyClose(u, SUPP.surrender)) {
        u.surrendered = true; u.move = null; u.speed = 0; u.vx = u.vy = 0; u.pose = 'stand';
        w.events.push({ t: 'result', unit: u.id, what: 'SURRENDERED', x: u.x, y: u.y });
      }
      return;
    }
    if (u.pinned) { u.pose = 'prone'; return; }
    if (u.move) u.pose = 'stand';
    else if (!u.move && !u.pinned) u.pose = this.w.time - (u.firedT ?? -99) < 6 || s > 0.2 ? 'prone' : u.pose || 'stand';
  }
  /** Where a broken soldier runs: 120-220 m away from the threat, preferring cover. */
  retreatPoint(u) {
    const w = this.w, g = this.groupOf(u), side = w.spot.table(u.side);
    let t = (g && g.threat) || u.lastShooter || null;
    if (!t) { let bd = Infinity; for (const c of side.values()) { if (!c.seen || c.wreck) continue; const d = Math.hypot(c.x - u.x, c.y - u.y); if (d < bd) { bd = d; t = c; } } }
    if (!t && w.player) t = w.player;
    const a0 = t ? Math.atan2(u.y - t.y, u.x - t.x) : w.rng.range(0, Math.PI * 2), T = w.terrain;
    let best = null, bs = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = a0 + w.rng.range(-0.9, 0.9), d = w.rng.range(120, 220), x = u.x + Math.cos(a) * d, y = u.y + Math.sin(a) * d;
      if (!this.passable(u.x, u.y, x, y, false, true)) continue;
      let conceal = 0;
      for (let k = 0; k < 8; k++) { const b = k * Math.PI / 4, m = T.matAt(x + Math.cos(b) * 3, y + Math.sin(b) * 3); if (m === MAT.tree || m === MAT.building) conceal++; }
      const s = conceal * 0.5 + Math.cos(a - a0) + w.rng.next() * 0.2;
      if (s > bs) { bs = s; best = { x, y }; }
    }
    return best;
  }
  /** An enemy ground unit within r metres (soldiers and vehicles that are still fighting). */
  enemyClose(u, r) {
    for (const o of this.w.unitsNear(u.x, u.y, u.x, u.y, r)) {
      if (o.side === u.side || o.dmg.destroyed || o.surrendered || (o.inf && (o.dmg.dead || o.broken))) continue;
      if (Math.hypot(o.x - u.x, o.y - u.y) < r) return true;
    }
    return false;
  }
  // ------------------------------------------------------------------ weapons
  selectTargets(u) {
    const w = this.w, side = w.spot.table(u.side), g = w.player, cls = UNIT_CLASSES[u.kind];
    const ez = w.groundAt(u.x, u.y) + (u.inf ? (u.pose === 'prone' ? 0.45 : 1.5) : cls.eye || 2.2);
    for (const wp of u.wpn) {
      const D = wp.def;
      if (wp.ammo === 0) { wp.target = null; continue; }
      if (u.inf && !canFire(u)) { wp.target = null; continue; }
      if (!u.inf && u.dmg.firepower && wp.main) { wp.target = null; continue; }
      let best = null, bs = 0;
      // the gunship: top priority for anything that can reach it (it is blue)
      if (u.side === 'red' && g && D.air && !(g.dmg && g.dmg.down)) {
        const c = side.get(PLAYER_ID), radar = cls.radar && u.radarTrack && !(u.dmg.hp.radar <= 0);
        const link = u.link ? w.unitById(u.link) : null, linked = !!link && !link.dmg.destroyed && !link.dmg.bailed && link.radarTrack && !(link.dmg.hp.radar <= 0);
        if (D.missile === 'radar' ? linked : (c && c.seen) || radar) {
          const r = Math.hypot(g.x - u.x, g.y - u.y), hover = Math.hypot(g.vx, g.vy) < 4;
          if (r < D.air && r > (D.minAir || 0) && (!D.airHoverOnly || hover)) {
            const gz = w.groundAt(g.x, g.y) + g.alt;
            if (D.missile === 'radar' || w.los.trace(u.x, u.y, ez, g.x, g.y, gz, 1.5, 4) > 0.3) { best = { player: true }; bs = 10; }
          }
        }
      }
      if (!best && u.side === 'red' && w.wing && D.air && !D.missile && wingSeenBy(w, w.wing, u, ez, D.air) && (!D.airHoverOnly || Math.hypot(w.wing.vx, w.wing.vy) < 4)) { best = { wing: true }; bs = 8; }
      if (!best && D.range > 0) for (const c of side.values()) {
        if (!c.seen || c.id === PLAYER_ID || c.wreck) continue;
        const t = w.unitById(c.id); if (!t || t.dmg.destroyed || (t.inf && t.dmg.dead) || t.surrendered) continue;
        const r = Math.hypot(t.x - u.x, t.y - u.y); if (r > D.range) continue;
        const tc = UNIT_CLASSES[t.kind];
        let pri = 1;
        if (D.indirect) pri = t.inf ? 2 : tc.soft ? 1.5 : 0.3;                                  // mortars: troops in the open
        else if (D.pen >= 300) pri = t.inf ? 0.05 : tc.armour.front >= 100 ? 3 : 2;           // tank guns, RPGs: armour first
        else if (D.pen >= 40) pri = t.inf ? 0.6 : tc.armour.front >= 100 ? 0.4 : 2;      // autocannon: light vehicles
        else pri = t.inf ? 2 : tc.soft ? 1.2 : 0.15;                                      // MGs, rifles: infantry, soft skins
        const s = pri / (1 + r / 400);
        if (s <= bs) continue;
        const tz = w.groundAt(t.x, t.y) + (t.inf ? (t.pose === 'prone' ? 0.3 : 1.1) : tc.box.H * 0.6);
        if (!D.indirect && w.los.trace(u.x, u.y, ez, t.x, t.y, tz) < 0.3) continue;
        best = { id: t.id }; bs = s;
      }
      const same = wp.target && best && ((wp.target.player && best.player) || (wp.target.wing && best.wing) || (best.id !== undefined && wp.target.id === best.id));
      if (!same) {
        wp.target = best; wp.react = w.time + w.rng.range(REACT[0], REACT[1]) * (u.inf ? 1.2 : 1) * reactionMult(u) * (u.side === 'red' ? w.diff.react : 1); wp.burst = 0;
        if (D.missile) wp.react = w.time + w.rng.range(2.5, 4.5) * reactionMult(u) * (u.side === 'red' ? w.diff.react : 1); // shoulder, uncage, wait for the seeker tone
        // a fresh target: the first rounds go wide and walk in (gunners correct from their tracers)
        const a = w.rng.range(0, Math.PI * 2), r = best ? (best.player ? 30 : 5) * w.rng.range(0.7, 1.3) : 0;
        wp.err = { x: Math.cos(a) * r, y: Math.sin(a) * r, z: w.rng.range(-0.5, 0.5) * r * 0.6 }; wp.errT = w.time;
      }
    }
  }
  /** Radar: search when the gunship is in range, track when it is in line of sight (and not chaffed). */
  radarScan(u) {
    const w = this.w, g = w.player, cls = UNIT_CLASSES[u.kind], ez = w.groundAt(u.x, u.y) + (cls.eye || 2.2);
    if (cls.radar && !(u.dmg.hp.radar <= 0) && g && !(g.dmg && g.dmg.down)) {
      const r = Math.hypot(g.x - u.x, g.y - u.y);
      u.radarSearch = r < cls.radar.search;
      const can = r < cls.radar.track && w.time > (u.radarBreakT || 0) && w.los.trace(u.x, u.y, ez + 1, g.x, g.y, w.groundAt(g.x, g.y) + g.alt, 1.5, 4) > 0.3;
      if (can && !u.radarTrack) { u.radarTrack = true; w.events.push({ t: 'rwr', what: 'track', unit: u.id }); }
      if (!can) u.radarTrack = false;
    } else { u.radarSearch = false; u.radarTrack = false; }
  }
  fire(u, dt) {
    const w = this.w;
    for (const wp of u.wpn) {
      wp.cd -= dt;
      const t = wp.target; if (!t || w.time < wp.react) continue;
      if (u.inf && !canFire(u)) { wp.target = null; continue; }
      const D = wp.def;
      const tp = this.targetState(t); if (!tp) { wp.target = null; continue; }
      // turret / body slew (vehicles); fire only when on target
      if (!u.inf) {
        const want = bearing(tp.x - u.x, tp.y - u.y), rate = (UNIT_CLASSES[u.kind].radar || D.calibre === 23 ? 1.3 : 0.7) * dt;
        const err = wrapPi(want - u.turret);
        u.turret = wrapPi(u.turret + Math.max(-rate, Math.min(rate, err)));
        if (Math.abs(err) > 0.05) continue;
      } else u.heading = bearing(tp.x - u.x, tp.y - u.y);
      if (wp.cd > 0) continue;
      if (D.missile === 'radar' && w.missiles.list.some((m) => m.kind === 'radar' && m.link === u.link)) { wp.cd = 1; continue; }
      if (D.missile === 'radar') { w.missiles.launchRadar({ x: u.x, y: u.y, z: w.groundAt(u.x, u.y) + 3 }, u, u.link); wp.ammo--; wp.cd = w.rng.range(D.pause[0], D.pause[1]); u.firedT = w.time; continue; }
      if (D.indirect) { w.fireIndirect(u, wp, tp); wp.ammo--; wp.cd = w.rng.range(D.pause[0], D.pause[1]); continue; }
      if (D.missile) { w.missiles.launchIR({ x: u.x, y: u.y, z: w.groundAt(u.x, u.y) + 1.6 }, u); wp.ammo--; wp.cd = w.rng.range(D.pause[0], D.pause[1]); u.firedT = w.time; continue; }
      if (wp.burst <= 0) { wp.burst = w.rng.int(D.burst[1] - D.burst[0] + 1) + D.burst[0]; wp.burstNo = (wp.burstNo || 0) + 1; }
      this.shoot(u, wp, tp);
      wp.burst--; if (wp.ammo > 0) wp.ammo--;
      wp.cd = wp.burst > 0 ? 1 / D.rof : w.rng.range(D.pause[0], D.pause[1]);
    }
  }
  targetState(t) {
    const w = this.w;
    if (t.wing) { const m = w.wing; if (!m || m.down) return null; return { x: m.x, y: m.y, z: m.z, vx: m.vx, vy: m.vy, air: true, wing: true }; }
    if (t.player) { const g = w.player; if (!g || (g.dmg && g.dmg.down)) return null; return { x: g.x, y: g.y, z: w.groundAt(g.x, g.y) + g.alt, vx: g.vx, vy: g.vy, air: true }; }
    const u = w.unitById(t.id); if (!u || u.dmg.destroyed || (u.inf && u.dmg.dead)) return null;
    const H = u.inf ? (u.pose === 'prone' ? 0.25 : 1.0) : UNIT_CLASSES[u.kind].box.H * 0.5;
    return { x: u.x, y: u.y, z: w.groundAt(u.x, u.y) + H, vx: u.vx || 0, vy: u.vy || 0, unit: u };
  }
  shoot(u, wp, tp) {
    const w = this.w, D = wp.def, cls = UNIT_CLASSES[u.kind];
    const from = { x: u.x, y: u.y, z: w.groundAt(u.x, u.y) + (u.inf ? (u.pose === 'prone' ? 0.4 : 1.4) : (cls.box.H || 2) * 0.85) };
    // lead with a smoothed estimate of the target's velocity (a jinking target beats the gunner's estimate)
    const k = 1 - Math.exp(-0.12);
    wp.vx = (wp.vx ?? tp.vx) + (tp.vx - (wp.vx ?? tp.vx)) * k; wp.vy = (wp.vy ?? tp.vy) + (tp.vy - (wp.vy ?? tp.vy)) * k;
    const r = Math.hypot(tp.x - from.x, tp.y - from.y, tp.z - from.z);
    const tof = r / D.v0 * (1 + D.drag * r * 0.6);
    // aim error: shrinks while the target holds its course (radar fire control corrects faster), grows when it jinks
    const e = wp.err || (wp.err = { x: 0, y: 0, z: 0 }), tau = tp.air ? (UNIT_CLASSES[u.kind].radar && u.radarTrack ? 1.8 : 2.6) : u.inf ? 2.2 : 1.5;
    const decay = Math.exp(-Math.max(0, w.time - (wp.errT ?? w.time)) / tau); wp.errT = w.time;
    e.x *= decay; e.y *= decay; e.z *= decay;
    if (tp.air) {
      const g = tp.wing ? { ax: 0, ay: 0, vz: 0 } : w.player, acc = Math.hypot(g.ax || 0, g.ay || 0) + Math.abs(g.vz || 0) * 0.5;
      if (acc > 3) { const a = w.rng.range(0, Math.PI * 2), k = Math.min(1, (acc - 3) * 0.08); e.x += Math.cos(a) * 12 * k; e.y += Math.sin(a) * 12 * k; e.z += w.rng.range(-4, 4) * k; }
      const em = Math.hypot(e.x, e.y, e.z); if (em > 30) { e.x *= 30 / em; e.y *= 30 / em; e.z *= 30 / em; }
    }
    // each burst carries its own fire-control error (range estimate, laying), proportional to range
    if (!wp.bias || wp.biasBurst !== wp.burstNo) { const s = r * (tp.air ? 0.004 : 0.002); wp.bias = { x: w.rng.normal() * s, y: w.rng.normal() * s, z: w.rng.normal() * s * 0.6 }; wp.biasBurst = wp.burstNo; }
    const aim = { x: tp.x + wp.vx * tof + e.x + wp.bias.x, y: tp.y + wp.vy * tof + e.y + wp.bias.y, z: tp.z + e.z + wp.bias.z };
    const sol = solveAim(from, aim, D.v0, D.drag);
    let { x: dx, y: dy, z: dz } = sol.dir;
    const supp = u.dmg.suppression || 0, moving = Math.hypot(u.vx || 0, u.vy || 0) > 1;
    const wounded = u.inf && u.dmg.wounded;
    const cone = D.mrad / 1000 * accuracyMult(u) * (1 + supp * 0.5) * (moving ? 1.8 : 1) * (wounded ? 2 : 1) * (u.skill || 1) * (u.side === 'red' ? w.diff.acc : 1), sg = cone / 4;
    const h = Math.hypot(dx, dy) || 1, ex = w.rng.normal() * sg, ey = w.rng.normal() * sg;
    dx += (-dy / h) * ex - dz * dx / h * ey; dy += (dx / h) * ex - dz * dy / h * ey; dz += h * ey;
    const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    w.spawnRound(from, dx, dy, dz, D, u);
    u.firedT = w.time;
  }
}

/** Roles for a dismount squad of n. */
export function defaultSquad(n, rng) {
  const roles = ['mg', 'rpg'];
  while (roles.length < n) roles.push('rifle');
  return roles.slice(0, n);
}
export { WEAPONS };
