// @ts-check
// Line of sight over the 1 m obstacle grids (UNITS.md §4). A segment between two points with heights is marched
// at 1 m; the ground and buildings block, tree crowns and hedges attenuate (each metre of canopy passes a fraction).
// A coarse max-height grid (8 m blocks) lets the march skip open ground in one step. Pure: runs in Node.
import { MAT, TOP_Q } from './terrain.js';

export const LOS_BLOCK = 8;
const K_CROWN = 0.3;   // per metre inside a tree crown: 10 m of forest passes exp(-3) = 5 %
const K_HEDGE = 0.9;   // per metre of hedge (dense to the ground)
export const LOS_VISIBLE = 0.25; // transmission above which a target counts as visible

export class LOS {
  /** @param {import('./terrain.js').Terrain} terrain */
  constructor(terrain) {
    this.t = terrain;
    const g = terrain.grids, S = terrain.size, B = LOS_BLOCK, nb = Math.ceil(S / B);
    this.nb = nb; this.maxH = new Float32Array(nb * nb);
    for (let bj = 0; bj < nb; bj++) for (let bi = 0; bi < nb; bi++) {
      let m = -1e9;
      for (let y = bj * B; y <= Math.min(S, bj * B + B); y += 2) for (let x = bi * B; x <= Math.min(S, bi * B + B); x += 2) m = Math.max(m, terrain.groundAt(x, y));
      if (g) for (let y = bj * B; y < Math.min(g.n, bj * B + B); y++) for (let x = bi * B; x < Math.min(g.n, bi * B + B); x++) {
        const k = y * g.n + x, top = g.top[k];
        if (top && g.mat[k] !== MAT.water) m = Math.max(m, terrain.groundAt(x + 0.5, y + 0.5) + top * TOP_Q);
      }
      this.maxH[bj * nb + bi] = m + 0.6; // margin for bilinear ground between samples
    }
    this.traces = 0; // counter for budgets and the dev overlay
    /** Smoke screens {x, y, r, h, dens}: set by the armament each tick. */
    this.smokes = [];
  }
  blockMax(x, y) { const nb = this.nb, i = Math.max(0, Math.min(nb - 1, Math.floor(x / LOS_BLOCK))), j = Math.max(0, Math.min(nb - 1, Math.floor(y / LOS_BLOCK))); return this.maxH[j * nb + i]; }
  /**
   * Transmission (0 blocked .. 1 clear) from a to b. The last `skipB` metres before b (the target's own cell) and the
   * first `skipA` after a are not tested, so a vehicle doesn't hide behind itself.
   */
  trace(ax, ay, az, bx, by, bz, skipA = 1.2, skipB = 1.6) {
    this.traces++;
    const T = this.t, g = T.grids, dx = bx - ax, dy = by - ay, dz = bz - az, L = Math.hypot(dx, dy);
    if (L < 1e-3) return 1;
    const n = Math.ceil(L), ux = dx / L, uy = dy / L, sz = dz / L;
    let trans = 1;
    // smoke: a cylinder per cloud; transmission falls with the length of the line inside it
    for (const s of this.smokes) {
      const ox = s.x - ax, oy = s.y - ay, tc = ox * ux + oy * uy, d2 = ox * ox + oy * oy - tc * tc;
      if (d2 >= s.r * s.r) continue;
      const half = Math.sqrt(s.r * s.r - d2), t0 = Math.max(0, tc - half), t1 = Math.min(L, tc + half);
      if (t1 <= t0) continue;
      const zc = az + sz * Math.max(t0, Math.min(t1, tc)), gz = T.groundAt(s.x, s.y);
      if (zc > gz + s.h) continue;
      trans *= Math.exp(-0.22 * s.dens * (t1 - t0));
      if (trans < 0.02) return 0;
    }
    for (let s = skipA; s < L - skipB;) {
      // skip a whole block when the ray is above everything in it
      const s1 = Math.min(L - skipB, s + LOS_BLOCK * 0.5);
      const h0 = az + sz * s, h1 = az + sz * s1, hmin = Math.min(h0, h1);
      const m = Math.max(this.blockMax(ax + ux * s, ay + uy * s), this.blockMax(ax + ux * s1, ay + uy * s1));
      if (hmin > m) { s = s1 + 1e-6; continue; }
      for (; s < s1; s += 1) {
        const x = ax + ux * s, y = ay + uy * s, h = az + sz * s, gr = T.groundAt(x, y);
        if (h <= gr) return 0;
        if (!g) continue;
        const i = Math.floor(x), j = Math.floor(y);
        if (i < 0 || j < 0 || i >= g.n || j >= g.n) continue;
        const k = j * g.n + i, top = g.top[k];
        if (!top) continue;
        const mat = g.mat[k];
        if (mat === MAT.water) continue;
        const hi = gr + top * TOP_Q, lo = gr + g.low[k] * TOP_Q;
        if (h > hi || h < lo) continue;
        if (mat !== MAT.tree) return 0;            // buildings (and anything solid)
        trans *= Math.exp(-(g.low[k] === 0 ? K_HEDGE : K_CROWN));
        if (trans < 0.02) return 0;
      }
    }
    return trans;
  }
  /** Convenience: boolean visibility. */
  visible(ax, ay, az, bx, by, bz) { return this.trace(ax, ay, az, bx, by, bz) > LOS_VISIBLE; }
}
