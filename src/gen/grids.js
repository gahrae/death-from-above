// @ts-check
// Gameplay grids at 1 m: obstacle top and underside (quarter metres above the ground) and material.
// Used by ballistics now and line of sight later. Built in the generation worker; buffers are transferred.
import { MAT, TOP_Q } from '../sim/terrain.js';
import { RUBBLE_H } from '../sim/structures.js';
import { ROAD, SP } from './farmland.js';

/** @param {any} map  the generated layout (before functions are stripped) */
export function buildGrids(map) {
  const n = map.size, top = new Uint8Array(n * n), low = new Uint8Array(n * n), mat = new Uint8Array(n * n);
  const q = (h) => Math.max(0, Math.min(255, Math.round(h / TOP_Q)));
  const capsule = (a, b, r, fn) => {
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - r)), x1 = Math.min(n - 1, Math.ceil(Math.max(a.x, b.x) + r));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - r)), y1 = Math.min(n - 1, Math.ceil(Math.max(a.y, b.y) + r));
    const ex = b.x - a.x, ey = b.y - a.y, l2 = ex * ex + ey * ey;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let t = l2 ? ((px - a.x) * ex + (py - a.y) * ey) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - a.x - ex * t, py - a.y - ey * t);
      if (d <= r) fn(y * n + x, d, t);
    }
  };
  // roads and rail (ground materials: no obstacle)
  for (const rd of map.roads) {
    const m = rd.kind === ROAD.rail ? MAT.rail : MAT.road;
    for (let i = 0; i < rd.pts.length - 1; i++) capsule(rd.pts[i], rd.pts[i + 1], rd.halfW, (k) => { mat[k] = m; });
  }
  // river: the water surface is an obstacle (splashes) at the river's level
  const rv = map.river;
  if (rv && rv.pts) for (let i = 0; i < rv.pts.length - 1; i++) {
    const lv0 = rv.level[i], lv1 = rv.level[i + 1];
    capsule(rv.pts[i], rv.pts[i + 1], rv.w[i] / 2, (k, d, t) => {
      const x = k % n + 0.5, y = (k / n | 0) + 0.5, g = map.hAt(x, y), lv = lv0 + (lv1 - lv0) * t;
      mat[k] = MAT.water; top[k] = q(Math.max(0.25, lv - g)); low[k] = 0;
    });
  }
  // tree crowns: dome profile, underside by species
  const T = map.trees, LO = { [SP.conifer]: 0.12, [SP.yew]: 0.1, [SP.bush]: 0.05, [SP.fruit]: 0.3, [SP.poplar]: 0.18, [SP.willow]: 0.2, [SP.dead]: 0.45 };
  for (let i = 0; i < map.treeCount; i++) {
    const x = T[i * 8], y = T[i * 8 + 1], r = T[i * 8 + 2], h = T[i * 8 + 3], sp = T[i * 8 + 4];
    const lo = h * (LO[sp] ?? 0.38), rr = sp === SP.dead ? r * 0.5 : r;
    capsule({ x, y }, { x, y }, rr, (k, d) => {
      const th = lo + (h - lo) * Math.sqrt(Math.max(0, 1 - (d / rr) * (d / rr)));
      if (th * 4 > top[k]) { top[k] = q(th); low[k] = q(lo); mat[k] = MAT.tree; }
    });
  }
  // buildings: walls to the eave, then the roof (gable, hip or pyramid) to the ridge
  for (const b of map.buildings) {
    const ca = Math.cos(b.rot), sa = Math.sin(b.rot), hw = b.w / 2, hd = b.h / 2, R = Math.hypot(hw, hd);
    const pitch = Math.tan((b.pitch || 35) * Math.PI / 180);
    capsule({ x: b.x, y: b.y }, { x: b.x, y: b.y }, R, (k) => {
      const px = k % n + 0.5 - b.x, py = (k / n | 0) + 0.5 - b.y;
      const u = px * ca + py * sa, v = -px * sa + py * ca; // u along w, v along h
      if (Math.abs(u) > hw || Math.abs(v) > hd) return;
      let rise;
      if (b.roof === 'flat') rise = 0;
      else if (b.roof === 'gable') rise = b.ridgeAcross ? (hw - Math.abs(u)) * pitch : (hd - Math.abs(v)) * pitch;
      else rise = Math.min(hw - Math.abs(u), hd - Math.abs(v)) * pitch; // hip, pyramid
      const th = b.ruined ? RUBBLE_H * (0.7 + 0.3 * (((k * 2654435761) >>> 0) % 7) / 6) : (b.eave || 4) + rise;
      if (th * 4 > top[k]) { top[k] = q(th); low[k] = 0; mat[k] = MAT.building; }
    });
  }
  return { n, top, low, mat };
}
