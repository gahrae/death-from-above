// @ts-check
// Projectiles: quadratic drag, gravity, inherited velocity, swept collision against terrain, obstacles and units.
// Aiming solutions (fire control, predicted impact, lead) integrate the same model, so the HUD never disagrees with
// where rounds actually go.
import { TUNING } from '../data/tuning.js';

const G = TUNING.gravity;
export const DT = 1 / 120;

/** One semi-implicit Euler step: v -= k|v|v dt, gravity on z, then position. Mutates p. */
export function stepBallistic(p, k, dt = DT) {
  const sp = Math.hypot(p.vx, p.vy, p.vz), d = k * sp * dt;
  p.vx -= d * p.vx; p.vy -= d * p.vy; p.vz -= d * p.vz + G * dt;
  p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
}

/**
 * Time of flight against horizontal range for a level shot, from integrating the drag model (no terrain).
 * @returns {{step:number, tof:Float32Array, drop:Float32Array, at:(r:number)=>{tof:number, drop:number}}}
 */
export function buildTofTable(v0 = TUNING.cannon.muzzle, k = TUNING.cannon.drag, maxR = 1400, step = 10) {
  const n = Math.ceil(maxR / step) + 1, tof = new Float32Array(n).fill(NaN), drop = new Float32Array(n).fill(NaN);
  const p = { x: 0, y: 0, z: 0, vx: v0, vy: 0, vz: 0 };
  let t = 0, prevX = 0, prevZ = 0, prevT = 0;
  tof[0] = 0; drop[0] = 0;
  for (let i = 1; i < n && t < 30; ) {
    prevX = p.x; prevZ = p.z; prevT = t;
    stepBallistic(p, k); t += DT;
    while (i < n && p.x >= i * step) { const f = (i * step - prevX) / (p.x - prevX); tof[i] = prevT + f * DT; drop[i] = -(prevZ + f * (p.z - prevZ)); i++; }
  }
  const at = (r) => { const f = Math.max(0, Math.min(n - 1.001, r / step)), i = f | 0, u = f - i; return { tof: tof[i] + (tof[i + 1] - tof[i]) * u, drop: drop[i] + (drop[i + 1] - drop[i]) * u }; };
  return { step, tof, drop, at };
}

/**
 * Fly a round (no units) until its horizontal distance from the start reaches dist, or until it hits the terrain if
 * a terrain is given. Returns the end point and time.
 * @param {{x:number,y:number,z:number}} from @param {{x:number,y:number,z:number}} vel
 */
export function fly(from, vel, k, { dist = Infinity, terrain = null, maxT = 8 } = {}) {
  const p = { x: from.x, y: from.y, z: from.z, vx: vel.x, vy: vel.y, vz: vel.z };
  let t = 0, px, py, pz;
  while (t < maxT) {
    px = p.x; py = p.y; pz = p.z;
    stepBallistic(p, k); t += DT;
    const d = Math.hypot(p.x - from.x, p.y - from.y);
    if (terrain) {
      const hit = sweepTerrain(terrain, px, py, pz, p.x, p.y, p.z);
      if (hit) return { x: hit.x, y: hit.y, z: hit.z, t: t - DT + hit.f * DT, mat: hit.mat, hit: true };
    }
    if (d >= dist) {
      const d0 = Math.hypot(px - from.x, py - from.y), f = d > d0 ? (dist - d0) / (d - d0) : 1;
      return { x: px + (p.x - px) * f, y: py + (p.y - py) * f, z: pz + (p.z - pz) * f, t: t - DT + f * DT, mat: -1, hit: false };
    }
  }
  return { x: p.x, y: p.y, z: p.z, t, mat: -1, hit: false };
}

/**
 * Swept test of a segment against the terrain (ground, crowns, roofs, water), sampled every metre.
 * @returns {{x:number,y:number,z:number,f:number,mat:number}|null} f: fraction along the segment
 */
export function sweepTerrain(terrain, x0, y0, z0, x1, y1, z1, round = null) {
  const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0), n = Math.max(1, Math.ceil(len));
  let pf = 0;
  for (let i = 1; i <= n; i++) {
    const f = i / n, x = x0 + (x1 - x0) * f, y = y0 + (y1 - y0) * f, z = z0 + (z1 - z0) * f;
    const m = terrain.solidAt(x, y, z);
    // foliage: a round carries a budget of metres of leaves and twigs it can get through (hedges cost 3x)
    if (m === 3 && round && round.leaf > 0) {
      const k = terrain.cell(x, y), hedge = k >= 0 && terrain.grids && terrain.grids.low[k] === 0;
      round.leaf -= (hedge ? 3 : 1) * len / n;
      if (round.leaf > 0) { pf = f; continue; }
    }
    if (m >= 0) {
      // refine between the last free sample and this one
      let a = pf, b = f;
      for (let it = 0; it < 6; it++) { const c = (a + b) / 2; if (terrain.solidAt(x0 + (x1 - x0) * c, y0 + (y1 - y0) * c, z0 + (z1 - z0) * c) >= 0) b = c; else a = c; }
      const xf = x0 + (x1 - x0) * b, yf = y0 + (y1 - y0) * b, zf = z0 + (z1 - z0) * b;
      return { x: xf, y: yf, z: Math.max(zf, terrain.groundAt(xf, yf)), f: b, mat: m };
    }
    pf = f;
  }
  return null;
}

/**
 * Fire control: the launch direction (unit vector) whose round, with the given inherited velocity, passes through
 * the target point. Iterates on the model itself (3-4 passes).
 * @returns {{dir:{x:number,y:number,z:number}, tof:number}}
 */
export function solveAim(from, target, v0, k, inherit = { x: 0, y: 0, z: 0 }) {
  let ax = target.x, ay = target.y, az = target.z, dir = { x: 0, y: 1, z: 0 }, tof = 0;
  for (let it = 0; it < 4; it++) {
    const dx = ax - from.x, dy = ay - from.y, dz = az - from.z, l = Math.hypot(dx, dy, dz) || 1;
    dir = { x: dx / l, y: dy / l, z: dz / l };
    const D = Math.hypot(target.x - from.x, target.y - from.y);
    const e = fly(from, { x: dir.x * v0 + inherit.x, y: dir.y * v0 + inherit.y, z: dir.z * v0 + inherit.z }, k, { dist: D });
    tof = e.t;
    ax += target.x - e.x; ay += target.y - e.y; az += target.z - e.z;
  }
  return { dir, tof };
}

/**
 * Lead: the aim point (on the target's height) that makes rounds fired now meet a target moving at constant velocity.
 * The gun's fire control aims at that point without knowing about own motion, so own velocity is included here.
 * @param {(x:number,y:number)=>number} heightAt  ground height for the aim point
 * @returns {{x:number,y:number,z:number,tof:number, impact:{x:number,y:number,z:number}}}
 */
export function leadSolve(from, inherit, target, v0, k, heightAt) {
  let A = { x: target.x, y: target.y, z: target.z }, tof = 0, I = A;
  for (let it = 0; it < 5; it++) {
    const s = solveAim(from, A, v0, k);
    const P0 = { x: target.x + target.vx * tof, y: target.y + target.vy * tof };
    const D = Math.hypot(P0.x - from.x, P0.y - from.y);
    const e = fly(from, { x: s.dir.x * v0 + inherit.x, y: s.dir.y * v0 + inherit.y, z: s.dir.z * v0 + inherit.z }, k, { dist: D });
    tof = e.t; I = e;
    const P = { x: target.x + target.vx * tof, y: target.y + target.vy * tof };
    A = { x: A.x + (P.x - e.x), y: A.y + (P.y - e.y), z: 0 };
    A.z = heightAt(A.x, A.y) + (target.z - heightAt(target.x, target.y));
  }
  return { x: A.x, y: A.y, z: A.z, tof, impact: { x: I.x, y: I.y, z: I.z } };
}

/**
 * Swept segment against an oriented 3D box (a unit's hit box). Returns the entry fraction and face, or null.
 * @param {{x:number,y:number,z:number,heading:number}} u  unit (z = ground height under it)
 * @param {{L:number,W:number,H:number,y:number}} box
 */
export function sweepBox(u, box, x0, y0, z0, x1, y1, z1) {
  const fx = Math.sin(u.heading), fy = -Math.cos(u.heading), rx = -fy, ry = fx; // forward and right
  const lx0 = (x0 - u.x) * rx + (y0 - u.y) * ry, ly0 = (x0 - u.x) * fx + (y0 - u.y) * fy - box.y, lz0 = z0 - u.z;
  const lx1 = (x1 - u.x) * rx + (y1 - u.y) * ry, ly1 = (x1 - u.x) * fx + (y1 - u.y) * fy - box.y, lz1 = z1 - u.z;
  const d = [lx1 - lx0, ly1 - ly0, lz1 - lz0], o = [lx0, ly0, lz0];
  const lo = [-box.W / 2, -box.L / 2, 0], hi = [box.W / 2, box.L / 2, box.H];
  let t0 = 0, t1 = 1, axis = -1, sign = 0;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-9) { if (o[a] < lo[a] || o[a] > hi[a]) return null; continue; }
    let ta = (lo[a] - o[a]) / d[a], tb = (hi[a] - o[a]) / d[a], s = -1;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
    if (ta > t0) { t0 = ta; axis = a; sign = s; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (axis < 0) { axis = 2; sign = 1; } // started inside: treat as a top hit
  const face = axis === 2 ? 'top' : axis === 1 ? (sign > 0 ? 'front' : 'rear') : 'side';
  const n = [0, 0, 0]; n[axis] = sign;
  const dl = Math.hypot(d[0], d[1], d[2]) || 1;
  return { f: t0, face, local: [o[0] + d[0] * t0, o[1] + d[1] * t0 + box.y, o[2] + d[2] * t0], dirLocal: [d[0] / dl, d[1] / dl, d[2] / dl], cos: Math.abs(d[axis] / dl) };
}
