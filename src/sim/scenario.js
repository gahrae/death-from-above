// @ts-check
// Scenarios shared by the page and the headless tools. The "battle": a Federation column advances along the main
// road towards the village with an AA site covering its approach; coalition armour and infantry hold the village edge.
// The gunship starts behind the coalition line. Deterministic for a seed.
import { makeRoute, routePoint } from './ai.js';
import { bearing } from './flight.js';
import { MAT } from './terrain.js';

/** Main road, oriented so that it runs towards the village, cut a little past the village. */
export function approachRoute(map, fromEnd) {
  const road = map.roads.find((r) => r.kind === 0) || map.roads[0], v = map.village;
  let pts = road.pts.map((p) => ({ x: p.x, y: p.y }));
  if (fromEnd) pts = pts.reverse();
  let iv = 0, bd = Infinity; pts.forEach((p, i) => { const d = Math.hypot(p.x - v.x, p.y - v.y); if (d < bd) { bd = d; iv = i; } });
  // start inside the play area
  let i0 = 0; while (i0 < iv && (pts[i0].x < 150 || pts[i0].y < 150 || pts[i0].x > map.size - 150 || pts[i0].y > map.size - 150)) i0++;
  return makeRoute(pts.slice(i0, iv + 1));
}
/** A free spot near (x, y): open ground, not water, building, road or trees. */
export function freeSpot(world, x, y, rng, r = 30, avoidTrees = true, clear = 0) {
  const T = world.terrain;
  const bad = (px, py) => { const m = T.matAt(px, py); return m === MAT.water || m === MAT.building || m === MAT.road || m === MAT.rail || (avoidTrees && m === MAT.tree); };
  for (let i = 0; i < 120; i++) {
    const a = rng.range(0, Math.PI * 2), d = i === 0 ? 0 : rng.range(0, r + i * 2);
    const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
    if (bad(px, py) || px < 60 || py < 60 || px > T.size - 60 || py > T.size - 60) continue;
    // clearance: nothing in the way (or overhead) within the radius, and away from plots and yards (buildings near)
    let ok = true;
    for (let k = 0; k < 16 && ok && clear > 0; k++) { const b = k * Math.PI / 8; for (const f of [0.5, 1]) if (bad(px + Math.cos(b) * clear * f, py + Math.sin(b) * clear * f) || T.matAt(px + Math.cos(b) * clear * 2, py + Math.sin(b) * clear * 2) === MAT.building) ok = false; }
    if (!ok) continue;
    return { x: px, y: py };
  }
  return { x, y };
}

/**
 * @param {import('./world.js').World} w
 * @param {any} map
 * @param {{scale?:number, player?:boolean}} [o]
 */
export function setupBattle(w, map, o = {}) {
  const scale = o.scale || 1, rng = w.rng.fork('scenario');
  // which end of the main road is farther from the village: the enemy comes from there
  const road = map.roads.find((r) => r.kind === 0) || map.roads[0], v = map.village;
  const a = road.pts[0], b = road.pts[road.pts.length - 1];
  const fromEnd = Math.hypot(b.x - v.x, b.y - v.y) > Math.hypot(a.x - v.x, a.y - v.y);
  const R = approachRoute(map, fromEnd);
  const at = (s) => routePoint(R, s);
  // ---- Federation (red)
  const red = [];
  for (let c = 0; c < scale; c++) {
    const kinds = ['mbt', 'ifv', 'mbt', 'spaag', 'ifv', 'truck', 'ifv', 'truck', 'mbt', 'ifv', 'truck'];
    const units = kinds.map((k, i) => w.addUnit(k, 0, 0, 0, { side: 'red', cargo: k === 'truck' && i === 5 ? ['mg', 'rpg', 'manpads', 'rifle', 'rifle', 'rifle', 'rifle', 'rifle'] : undefined }));
    w.ai.addGroup({ side: 'red', kind: 'column', units, route: R, speed: 8, spacing: 34, s0: 5 - c * 600, objective: { x: v.x, y: v.y } }); // enters from the map edge; takes the village
    red.push(...units);
  }
  // the gunship's start, behind the coalition line (needed to place the AA site where it is masked from it)
  const sv = Math.max(0, R.len - 260), hold = at(sv);
  // behind the line and to one side of the road, in an open field (rotor clear of trees and buildings)
  // chosen among open spots behind the line as the one least seen from the approach road (masked at NOE)
  let gstart = null, gbest = Infinity;
  for (let i = 0; i < 24; i++) {
    const p = at(Math.min(R.len, sv + rng.range(60, 260))), off = rng.range(-260, 260);
    const q = freeSpot(w, p.x + Math.cos(p.h) * off, p.y + Math.sin(p.h) * off, rng, 40, true, 14);
    let seen = 0;
    if (w.los) for (let s = 0; s < sv - 100; s += 60) { const r = at(s); if (w.los.trace(r.x, r.y, w.groundAt(r.x, r.y) + 2.5, q.x, q.y, w.groundAt(q.x, q.y) + 5, 1.5, 4) > 0.25) seen++; }
    const score = seen + Math.abs(off) / 400;
    if (score < gbest) { gbest = score; gstart = q; }
  }
  // AA site: two towed guns and a MANPADS team covering the first part of the approach, chosen among open spots
  // so that terrain or trees mask it from where the gunship starts (it has to find it)
  {
    let c = null, bs = -Infinity;
    for (let i = 0; i < 40; i++) {
      const p = at(R.len * rng.range(0.1, 0.45)), side = rng.chance(0.5) ? 1 : -1, off = rng.range(70, 220);
      const q = freeSpot(w, p.x + Math.cos(p.h) * side * off, p.y + Math.sin(p.h) * side * off, rng, 20);
      const gz = w.groundAt(gstart.x, gstart.y) + 30, d = Math.hypot(q.x - gstart.x, q.y - gstart.y);
      const masked = w.los ? w.los.trace(q.x, q.y, w.groundAt(q.x, q.y) + 1.8, gstart.x, gstart.y, gz) < 0.25 : false;
      const s = (masked ? 1000 : 0) + Math.min(d, 900);
      if (s > bs) { bs = s; c = q; }
    }
    const toV = bearing(v.x - c.x, v.y - c.y);
    const g1 = w.addUnit('aa_towed', c.x, c.y, toV, { side: 'red' });
    const c2 = freeSpot(w, c.x + Math.sin(toV + 1.6) * 45, c.y - Math.cos(toV + 1.6) * 45, rng, 15);
    const g2 = w.addUnit('aa_towed', c2.x, c2.y, toV, { side: 'red' });
    // the MANPADS team close by, also out of sight of the gunship's start
    let mp = { x: c.x - 20, y: c.y + 12 };
    for (let i = 0; i < 30 && w.los; i++) {
      const q = freeSpot(w, c.x + rng.range(-45, 45), c.y + rng.range(-45, 45), rng, 5);
      if (w.los.trace(q.x, q.y, w.groundAt(q.x, q.y) + 1.6, gstart.x, gstart.y, w.groundAt(gstart.x, gstart.y) + 5) < 0.25) { mp = q; break; }
    }
    const m1 = w.addSoldier('red', 'manpads', mp.x, mp.y), m2 = w.addSoldier('red', 'rifle', mp.x - 2, mp.y + 2);
    w.ai.addGroup({ side: 'red', kind: 'site', units: [g1, g2] });
    w.ai.addGroup({ side: 'red', kind: 'squad', units: [m1, m2] });
    red.push(g1, g2, m1, m2);
  }
  // ---- Coalition (blue): holding the village edge facing the approach
  const blue = [];
  for (let c = 0; c < scale; c++) {
    const pos = (along, across, clear = 5) => { const p = at(Math.max(0, sv - along - c * 160)); return freeSpot(w, p.x + Math.cos(p.h) * across, p.y + Math.sin(p.h) * across, rng, 20, true, clear); };
    const face = bearing(at(0).x - hold.x, at(0).y - hold.y);
    const mk = (kind, along, across) => { const q = pos(along, across); return w.addUnit(kind, q.x, q.y, face, { side: 'blue' }); };
    const tanks = [mk('mbt', -40, 45), mk('mbt', -60, -50)];
    const ifvs = [mk('ifv', -120, 70), mk('ifv', -130, -70), mk('ifv', -180, 20)];
    w.ai.addGroup({ side: 'blue', kind: 'site', units: [...tanks, ...ifvs] });
    blue.push(...tanks, ...ifvs);
    // infantry dug in along the hedges ahead of the vehicles, already dismounted from the IFVs
    for (const [k, f] of [[0, 1], [1, -1], [2, 1]]) {
      const iv = ifvs[k]; iv.dismounted = true;
      const p = pos(-10 - k * 30, f * (30 + k * 15)), members = [];
      for (const role of ['mg', 'rpg', 'rifle', 'rifle', 'rifle', 'rifle']) members.push(w.addSoldier('blue', role, p.x + rng.range(-6, 6), p.y + rng.range(-6, 6), face));
      const sq = w.ai.addGroup({ side: 'blue', kind: 'squad', units: members, anchor: p });
      sq.covered = true; members.forEach((m) => { m.pose = 'prone'; });
      blue.push(...members);
    }
  }
  // ---- the gunship behind the coalition line, at LOW, facing the approach
  let gun = null;
  if (o.player !== false) {
    gun = w.spawnPlayer(gstart.x, gstart.y, bearing(at(0).x - gstart.x, at(0).y - gstart.y));
    gun.band = 0; gun.alt = gun.altFrom = gun.altTo = 5; // start at NOE, masked
  }
  // ---- the FARP ("Anvil"): an open field 400-600 m behind the village, away from the enemy's approach
  const fr = w.rng.fork('farp'), dx = v.x - hold.x, dy = v.y - hold.y, dl = Math.hypot(dx, dy) || 1;
  let farp = null;
  for (const d of [480, 400, 560, 620, 340]) {
    const S = w.terrain.size, fx = Math.max(140, Math.min(S - 140, v.x + dx / dl * d)), fy = Math.max(140, Math.min(S - 140, v.y + dy / dl * d));
    const q = freeSpot(w, fx, fy, fr, 60, true, 22);
    if (q.x !== fx || q.y !== fy || w.terrain.matAt(fx, fy) === MAT.ground) { farp = { x: q.x, y: q.y, name: 'ANVIL' }; break; }
  }
  if (farp) w.farps.push(farp);
  return { route: R, red, blue, gunship: gun, hold };
}

/** The M2 target range (kept for testing gunnery). */
export function setupRange(w, map) {
  const road = map.roads.find((r) => r.kind === 0) || map.roads[0], pts = road.pts, v = map.village;
  const inPlay = (p, m = 200) => p.x > m && p.y > m && p.x < map.size - m && p.y < map.size - m;
  let best = -1, bs = -Infinity;
  for (let i = 0; i < pts.length; i++) { const d = Math.hypot(pts[i].x - v.x, pts[i].y - v.y); if (d < 260 || d > 520 || !inPlay(pts[i])) continue; const s = -Math.abs(d - 380); if (s > bs) { bs = s; best = i; } }
  if (best < 0) best = pts.length >> 1;
  const span = [];
  let s = 0; for (let i = best; i > 0 && s < 260; i--) { span.unshift(pts[i]); s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); }
  s = 0; for (let i = best + 1; i < pts.length && s < 260; i++) { span.push(pts[i]); s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); }
  const mid = pts[best], a = pts[Math.max(0, best - 2)], b = pts[Math.min(pts.length - 1, best + 2)];
  const rh = bearing(b.x - a.x, b.y - a.y), nx = Math.cos(rh), ny = Math.sin(rh);
  const side = (v.x - mid.x) * nx + (v.y - mid.y) * ny > 0 ? -1 : 1;
  const P = { passive: true };
  w.addUnit('truck', 0, 0, 0, { ...P, path: span, speed: 15, start: 40 });
  w.addUnit('truck', 0, 0, 0, { ...P, path: span, speed: 13, start: 300 });
  const gx = mid.x + nx * side * 380, gy = mid.y + ny * side * 380;
  const off = (along, across) => ({ x: mid.x + Math.sin(rh) * along + nx * side * across, y: mid.y - Math.cos(rh) * along + ny * side * across });
  const toG = (p) => bearing(gx - p.x, gy - p.y);
  let p = off(-70, 30); w.addUnit('mbt', p.x, p.y, toG(p), P);
  p = off(30, 45); w.addUnit('mbt', p.x, p.y, toG(p) + Math.PI / 2, { ...P, turret: toG(p) + Math.PI / 2 - 0.6 });
  p = off(90, 25); w.addUnit('ifv', p.x, p.y, toG(p) + 2.2, P);
  p = off(-130, 18); w.addUnit('truck', p.x, p.y, rh + 0.4, P);
  p = off(150, 40); w.addUnit('truck', p.x, p.y, toG(p) - 1.2, P);
  w.showAll = true; // a range: everything is known
  const g = w.spawnPlayer(gx, gy, bearing(mid.x - gx, mid.y - gy));
  // a FARP behind the firing point
  const fp = freeSpot(w, mid.x + nx * side * 560, mid.y + ny * side * 560, w.rng.fork('farp'), 80, true, 22);
  w.farps.push({ x: fp.x, y: fp.y, name: 'ANVIL' });
  return { gunship: g };
}
