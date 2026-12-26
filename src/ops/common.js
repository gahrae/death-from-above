// @ts-check
// Helpers the operations share: placing things on the generated map (roads in from the edges, open spots, masked
// spots), the FARP and the friendly edge, and the gunship's start.
import { makeRoute } from '../sim/ai.js';
import { freeSpot } from '../sim/scenario.js';
import { bearing } from '../sim/flight.js';
import { MAT } from '../sim/terrain.js';
export { freeSpot, bearing, MAT };

export const inPlay = (map, p, m = 120) => p.x > m && p.y > m && p.x < map.size - m && p.y < map.size - m;
/** The map edge nearest a point. */
export function edgeOf(map, p) { const d = { w: p.x, e: map.size - p.x, n: p.y, s: map.size - p.y }; return /** @type {'n'|'s'|'e'|'w'} */ (Object.keys(d).sort((a, b) => d[a] - d[b])[0]); }
/** A road's points clipped to the inside of the map (from 25 m in from the edge). */
export function clipRoad(map, pts, m = 25) { return pts.filter((p) => p.x >= m && p.y >= m && p.x <= map.size - m && p.y <= map.size - m).map((p) => ({ x: p.x, y: p.y })); }
/** Roads that vehicles drive (no rail). */
export function driveRoads(map) { return map.roads.filter((r) => r.kind === 0 || r.kind === 1 || r.kind === 2); }
/** The main road from one edge to the other, starting at the end farther from a point. */
export function mainRoad(map, awayFrom) {
  const r = map.roads.find((q) => q.kind === 0) || map.roads[0];
  let pts = clipRoad(map, r.pts);
  const a = pts[0], b = pts[pts.length - 1];
  if (Math.hypot(b.x - awayFrom.x, b.y - awayFrom.y) > Math.hypot(a.x - awayFrom.x, a.y - awayFrom.y)) pts = pts.reverse();
  return makeRoute(pts);
}
/**
 * A route along a road from where it enters the map to its point nearest a target, entering on the side away
 * from a point (where the enemy comes from). Returns null if no road gets within reach of the target.
 */
export function roadIn(map, target, away, reach = 260) {
  let best = null, bs = -Infinity;
  for (const r of driveRoads(map)) {
    const P = clipRoad(map, r.pts); if (P.length < 4) continue;
    for (const rev of [false, true]) {
      const pts = rev ? [...P].reverse() : P, e = pts[0];
      const atEdge = Math.min(e.x, e.y, map.size - e.x, map.size - e.y) < 60; if (!atEdge) continue;
      let ni = 0, nd = Infinity; pts.forEach((p, i) => { const d = Math.hypot(p.x - target.x, p.y - target.y); if (d < nd) { nd = d; ni = i; } });
      if (nd > reach || ni < 8) continue;
      const s = Math.hypot(e.x - away.x, e.y - away.y) - nd * 2;
      if (s > bs) { bs = s; best = makeRoute(pts.slice(0, ni + 1)); }
    }
  }
  return best;
}
/**
 * Every way into a target by road: for each drivable road and direction that starts at a map edge, the route from
 * the edge to its point nearest the target (if within reach). Longest first.
 */
export function roadsInto(map, target, reach = 260) {
  const out = [];
  driveRoads(map).forEach((r, ri) => {
    const P = clipRoad(map, r.pts); if (P.length < 4) return;
    for (const rev of [false, true]) {
      const pts = rev ? [...P].reverse() : P, e = pts[0];
      if (Math.min(e.x, e.y, map.size - e.x, map.size - e.y) > 60) continue;
      let ni = 0, nd = Infinity; pts.forEach((p, i) => { const d = Math.hypot(p.x - target.x, p.y - target.y); if (d < nd) { nd = d; ni = i; } });
      if (nd > reach || ni < 8) continue;
      const route = makeRoute(pts.slice(0, ni + 1)); route.road = ri; route.entry = { x: e.x, y: e.y };
      out.push(route);
    }
  });
  return out.sort((a, b) => b.len - a.len);
}
/** Is b hidden from a (terrain, buildings, trees) at the given heights? */
export function masked(w, a, ah, b, bh, thr = 0.25) { return w.los.trace(a.x, a.y, w.groundAt(a.x, a.y) + ah, b.x, b.y, w.groundAt(b.x, b.y) + bh, 1.5, 4) < thr; }
/** How many of the points (with their heights h) can see q at height qh. */
export function seenBy(w, pts, q, qh) { let n = 0; for (const h of pts) if (!masked(w, h, h.h ?? 3, q, qh, 0.06)) n++; return n; }
/**
 * A free spot near c (within r) that the given points can't see at height qh: the best of n tries
 * (open ground, or next to trees when hedge is set).
 */
export function hiddenSpot(w, c, r, rng, from, qh = 2, hedge = false, clear = 0, n = 24) {
  let best = null, bs = Infinity;
  for (let i = 0; i < n * 3; i++) {
    if (i === n && bs < 10) break; // found a hidden one: done; else search wider
    if (i === n * 2 && bs < 10) break;
    const rr = r * (1 + Math.floor(i / n)), a = rng.range(0, Math.PI * 2), d = i === 0 ? 0 : Math.sqrt(rng.next()) * rr, p = { x: c.x + Math.cos(a) * d, y: c.y + Math.sin(a) * d };
    if (p.x < 80 || p.y < 80 || p.x > w.terrain.size - 80 || p.y > w.terrain.size - 80) continue;
    const q = hedge ? hedgeSpot(w, p, 25, rng) : freeSpot(w, p.x, p.y, rng, 15, true, clear);
    const s = seenBy(w, from, q, qh) * 10 + Math.hypot(q.x - c.x, q.y - c.y) / Math.max(1, rr);
    if (s < bs) { bs = s; best = q; if (s < 0.6 && i > 3) break; }
  }
  return best;
}
/** An open landing spot for the FARP near a point (clear of trees and buildings for the rotor). */
export function placeFarp(w, x, y, rng, hide = []) {
  const S = w.terrain.size, cx = Math.max(150, Math.min(S - 150, x)), cy = Math.max(150, Math.min(S - 150, y));
  // among open spots near the point, the one least seen from where the enemy is (masked at NOE)
  let best = null, bs = Infinity;
  for (let i = 0; i < (hide.length ? 40 : 1); i++) {
    const a = rng.range(0, Math.PI * 2), d = i === 0 ? 0 : rng.range(40, 420);
    const q = freeSpot(w, Math.max(130, Math.min(S - 130, cx + Math.cos(a) * d)), Math.max(130, Math.min(S - 130, cy + Math.sin(a) * d)), rng, 60, true, 22);
    let seen = seenBy(w, hide, q, 8);
    if (seen === 0 && hide.length) for (const [ox, oy] of [[25, 0], [-25, 0], [0, 25], [0, -25]]) seen += seenBy(w, hide, { x: q.x + ox, y: q.y + oy }, 6) * 0.5;
    const s = seen + Math.hypot(q.x - cx, q.y - cy) / 800;
    if (s < bs) { bs = s; best = q; }
  }
  const f = { x: best.x, y: best.y, name: 'ANVIL' }; w.farps.push(f); return f;
}
/**
 * The FARP anywhere on the map that keeps a distance range from a point, least seen from the given points (at
 * NOE on the pad and around it): for when no corner is safe.
 */
export function placeFarpHidden(w, rng, hide, from, dmin, dmax) {
  const S = w.terrain.size; let best = null, bs = Infinity;
  for (let i = 0; i < 90; i++) {
    const p = { x: rng.range(170, S - 170), y: rng.range(170, S - 170) }, d = Math.hypot(p.x - from.x, p.y - from.y);
    if (d < dmin || d > dmax) continue;
    const q = freeSpot(w, p.x, p.y, rng, 40, true, 22);
    let seen = seenBy(w, hide, q, 8);
    if (seen < bs) for (const [ox, oy] of [[28, 0], [-28, 0], [0, 28], [0, -28]]) seen += seenBy(w, hide, { x: q.x + ox, y: q.y + oy }, 5) * 0.5;
    const s = seen + rng.next() * 0.2;
    if (s < bs) { bs = s; best = q; }
  }
  const f = { x: best.x, y: best.y, name: 'ANVIL' }; w.farps.push(f); return f;
}
/** The gunship on the FARP pad's edge, at NOE, facing a point. */
export function spawnAtFarp(w, f, face) {
  const a = bearing(face.x - f.x, face.y - f.y), x = f.x + Math.sin(a) * 28, y = f.y - Math.cos(a) * 28;
  const g = w.spawnPlayer(x, y, a); g.band = 0; g.alt = g.altFrom = g.altTo = 5; return g;
}
/** n soldiers in a loose group around a point, prone, holding (a squad group). */
export function squad(w, side, roles, p, face, extra = {}) {
  const members = roles.map((role, i) => { const a = i * 2.4, r = 2 + (i % 3) * 1.8; const s = w.addSoldier(side, role, p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, face); s.pose = 'prone'; return s; });
  const g = w.ai.addGroup({ side, kind: 'squad', units: members, anchor: { x: p.x, y: p.y }, ...extra });
  g.covered = true;
  return { group: g, units: members };
}
/** A spot near p next to trees (a hedge or a copse) if there is one within r, else open ground. */
export function hedgeSpot(w, p, r, rng) {
  const T = w.terrain; let best = null, bs = -1;
  for (let i = 0; i < 60; i++) {
    const a = rng.range(0, Math.PI * 2), d = rng.range(0, r), x = p.x + Math.cos(a) * d, y = p.y + Math.sin(a) * d;
    const m = T.matAt(x, y); if (m === MAT.water || m === MAT.building || m === MAT.road || m === MAT.tree) continue;
    let k = 0; for (let j = 0; j < 8; j++) { const b = j * Math.PI / 4; if (T.matAt(x + Math.cos(b) * 4, y + Math.sin(b) * 4) === MAT.tree) k++; }
    if (k > bs) { bs = k; best = { x, y }; }
  }
  return best || freeSpot(w, p.x, p.y, rng, r);
}
export const ids = (us) => us.map((u) => u.id);
/** m:ss */
export const clock = (s) => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
