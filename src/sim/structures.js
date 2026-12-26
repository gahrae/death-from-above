// @ts-check
// Buildings and bridges as targets (DESIGN 9: destroyed bridges stay down, a levelled village stays levelled).
// Each structure has hit points; warheads that land inside its footprint wear them down. A levelled building becomes
// rubble (low obstacle in the gameplay grids, rubble in the terrain bake); a dropped bridge loses its middle spans,
// and columns whose route crosses it stop short. The record of what is down goes into the campaign's region damage
// and comes back as map flags (b.ruined, br.broken) the next time that region is generated. Pure: runs in Node.
import { TOP_Q } from './terrain.js';

export const RUBBLE_H = 1.4;   // m, top of a levelled building's rubble
export const GAP = 0.42;       // fraction of a bridge's length that falls (the middle spans)

/** Structural damage from one warhead (0 for small arms). */
export function structDamage(W) {
  if (!W || W.special) return 0;
  const cal = W.calibre || 7.62; if (cal < 20) return 0;
  if (W.name === 'ATGM') return 22;
  const d = Math.pow(cal / 30, 1.5) * (0.5 + (W.frag || 0) / 4);
  return cal < 40 ? d * 0.4 : d;
}
export function buildingHp(b) { return Math.max(20, Math.min(110, b.w * b.h * 0.35)); }
export function bridgeHp(b) { return 90 + b.len; }

/** Local coordinates of a point in a rotated rectangle: u along w (or len), v along h. */
function local(o, x, y, ang) { const c = Math.cos(ang), s = Math.sin(ang), px = x - o.x, py = y - o.y; return { u: px * c + py * s, v: -px * s + py * c }; }

export class Structures {
  /** @param {any} world @param {{buildings:any[], bridges:any[]}} map */
  constructor(world, map) {
    this.w = world; this.version = 0;
    this.buildings = (map.buildings || []).map((b, i) => ({ i, x: b.x, y: b.y, w: b.w, h: b.h, rot: b.rot, kind: b.kind, hp: b.ruined ? 0 : buildingHp(b), max: buildingHp(b), down: !!b.ruined, R: Math.hypot(b.w, b.h) / 2 }));
    // bridge deck: length along ang (the road's direction across the river), width w
    this.bridges = (map.bridges || []).map((b, i) => ({ i, x: b.x, y: b.y, ang: b.ang, len: b.len, w: b.w, kind: b.kind, hp: b.broken ? 0 : bridgeHp(b), max: bridgeHp(b), down: !!b.broken, R: b.len / 2 + b.w }));
    this.cell = 64; this.grid = new Map();
    for (const b of this.buildings) for (const k of this.keys(b.x, b.y, b.R)) { const a = this.grid.get(k); if (a) a.push(b); else this.grid.set(k, [b]); }
  }
  keys(x, y, r) { const C = this.cell, out = []; for (let gy = Math.floor((y - r) / C); gy <= Math.floor((y + r) / C); gy++) for (let gx = Math.floor((x - r) / C); gx <= Math.floor((x + r) / C); gx++) out.push(gx * 4096 + gy); return out; }
  buildingAt(x, y, pad = 0.8) {
    const a = this.grid.get(Math.floor(x / this.cell) * 4096 + Math.floor(y / this.cell)); if (!a) return null;
    for (const b of a) { if (b.down) continue; const q = local(b, x, y, b.rot); if (Math.abs(q.u) <= b.w / 2 + pad && Math.abs(q.v) <= b.h / 2 + pad) return b; }
    return null;
  }
  /** A bridge whose deck covers the point; mid: only its middle spans (where hits bring it down). */
  bridgeAt(x, y, mid = false) {
    for (const b of this.bridges) {
      if (b.down || Math.hypot(x - b.x, y - b.y) > b.R) continue;
      const q = local(b, x, y, b.ang);
      if (Math.abs(q.v) <= b.w / 2 + 1.5 && Math.abs(q.u) <= (mid ? b.len * 0.36 : b.len / 2)) return b;
    }
    return null;
  }
  /** A round or warhead landed at (x, y): wear down what it hit. Returns true if it struck a bridge deck. */
  hit(x, y, z, W, owner) {
    const d = structDamage(W); if (!d) return false;
    const br = this.bridgeAt(x, y);
    if (br) {
      const mid = this.bridgeAt(x, y, true) === br;
      br.hp -= d * (mid ? 1 : 0.35);
      if (owner === 'player') br.pHit = true;
      if (br.hp <= 0) this.dropBridge(br);
      return true;
    }
    const b = this.buildingAt(x, y);
    if (b) { b.hp -= d; if (owner === 'player') b.pHit = true; if (b.hp <= 0) this.level(b); }
    return false;
  }
  /** Bring a building down: rubble in the grids, a dust cloud, an event for the renderer and the operation. */
  level(b) {
    if (b.down) return;
    b.down = true; b.hp = 0; this.version++;
    const T = this.w.terrain;
    if (T && T.grids) {
      const g = T.grids, n = g.n || T.size, q = Math.round(RUBBLE_H / TOP_Q), c = Math.cos(b.rot), s = Math.sin(b.rot);
      for (let y = Math.max(0, Math.floor(b.y - b.R)); y <= Math.min(n - 1, Math.ceil(b.y + b.R)); y++) for (let x = Math.max(0, Math.floor(b.x - b.R)); x <= Math.min(n - 1, Math.ceil(b.x + b.R)); x++) {
        const px = x + 0.5 - b.x, py = y + 0.5 - b.y, u = px * c + py * s, v = -px * s + py * c;
        if (Math.abs(u) > b.w / 2 || Math.abs(v) > b.h / 2) continue;
        const k = y * n + x; g.top[k] = Math.min(g.top[k], q + ((x * 7 + y * 13) % 3)); g.low[k] = 0;
      }
    }
    const z = this.w.groundAt(b.x, b.y);
    this.w.events.push({ t: 'collapse', kind: 'building', i: b.i, x: b.x, y: b.y, z, w: b.w, h: b.h, rot: b.rot });
    this.w.animalBlast(b.x, b.y, 8);
    // an attached wing or outbuilding touching it comes down with it
    for (const o of this.buildings) if (!o.down && o !== b && (o.kind === 'wing' || b.kind === 'wing') && Math.hypot(o.x - b.x, o.y - b.y) < b.R + o.R - 0.5) this.level(o);
    for (const u of this.w.unitsNear(b.x, b.y, b.x, b.y, b.R + 2)) {
      const q = local(b, u.x, u.y, b.rot);
      if (u.inf && !u.dmg.dead && Math.abs(q.u) <= b.w / 2 + 1 && Math.abs(q.v) <= b.h / 2 + 1) this.w.killSoldier(u, null);
    }
  }
  /** Drop a bridge's middle spans: vehicles on them go with it; routes across it are cut. */
  dropBridge(b) {
    if (b.down) return;
    b.down = true; b.hp = 0; this.version++;
    const z = this.w.groundAt(b.x, b.y);
    this.w.events.push({ t: 'collapse', kind: 'bridge', i: b.i, x: b.x, y: b.y, z, ang: b.ang, len: b.len, w: b.w });
    for (const u of this.w.unitsNear(b.x, b.y, b.x, b.y, b.R)) {
      if (u.dmg.destroyed || u.offmap) continue;
      const q = local(b, u.x, u.y, b.ang);
      if (Math.abs(q.u) > b.len * GAP / 2 + 2 || Math.abs(q.v) > b.w / 2 + 2) continue;
      if (u.inf) { this.w.killSoldier(u, null); continue; }
      u.dmg.mobility = true; u.dmg.destroyed = true; u.dmg.cause = 'fall'; u.path = null; u.move = null; u.speed = 0;
      this.w.unitEvent(u, 'DESTROYED');
      this.w.events.push({ t: 'result', unit: u.id, what: 'DESTROYED', x: u.x, y: u.y });
    }
  }
  /** Is a bridge down (by index)? */
  isDown(i) { const b = this.bridges[i]; return !!b && b.down; }
  /**
   * Where a route meets a fallen bridge: the arc length of its first point on the bridge, or null. Cached on the
   * route per version (bridges only ever go down during an operation).
   */
  cutOn(route) {
    if (!route || !route.pts) return null;
    if (route._cutV === this.version) return route._cut;
    let cut = null;
    for (const b of this.bridges) {
      if (!b.down || b.repaired) continue;
      for (let i = 0; i < route.pts.length; i++) {
        const p = route.pts[i];
        if (Math.hypot(p.x - b.x, p.y - b.y) > b.len / 2 + 4) continue;
        const q = local(b, p.x, p.y, b.ang);
        if (Math.abs(q.v) <= b.w / 2 + 4) { const s = route.s[i]; if (cut === null || s < cut) cut = s; break; }
      }
    }
    route._cutV = this.version; route._cut = cut;
    return cut;
  }
  /** What is down, for the campaign's region damage. */
  record() { return { buildings: this.buildings.filter((b) => b.down).map((b) => b.i), bridges: this.bridges.filter((b) => b.down).map((b) => b.i) }; }
}
