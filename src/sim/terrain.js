// @ts-check
// Terrain queries for the simulation: ground height, obstacles (crowns, roofs, water surface) and material.
// Built from the map's 2 m height grid and the 1 m obstacle grid (src/gen/grids.js). Pure: runs in Node.

export const MAT = { ground: 0, road: 1, water: 2, tree: 3, building: 4, rail: 5 };
export const MAT_NAMES = ['ground', 'road', 'water', 'tree', 'building', 'rail'];
export const TOP_Q = 0.25; // obstacle heights are stored in quarter metres

export class Terrain {
  /**
   * @param {{size:number, hcell:number, heightGrid:Float32Array, grids?:{n:number, top:Uint8Array, low:Uint8Array, mat:Uint8Array}}} o
   */
  constructor({ size, hcell, heightGrid, grids }) {
    this.size = size; this.hcell = hcell; this.H = heightGrid; this.hn = Math.round(size / hcell) + 1;
    this.grids = grids || null;
  }
  /** Ground height (bilinear on the height grid). */
  groundAt(x, y) {
    const c = this.hcell, n = this.hn;
    let fx = x / c, fy = y / c;
    fx = fx < 0 ? 0 : fx > n - 1.001 ? n - 1.001 : fx; fy = fy < 0 ? 0 : fy > n - 1.001 ? n - 1.001 : fy;
    const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, H = this.H, k = j * n + i;
    return (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) + (H[k + n] * (1 - u) + H[k + n + 1] * u) * v;
  }
  cell(x, y) {
    const g = this.grids; if (!g) return -1;
    const i = Math.floor(x), j = Math.floor(y);
    return i < 0 || j < 0 || i >= g.n || j >= g.n ? -1 : j * g.n + i;
  }
  matAt(x, y) { const k = this.cell(x, y); return k < 0 ? 0 : this.grids.mat[k]; }
  /** Highest surface at a point: ground, or the top of a crown, roof or water surface. */
  topAt(x, y) { const k = this.cell(x, y), g = this.groundAt(x, y); return k < 0 ? g : g + this.grids.top[k] * TOP_Q; }
  /**
   * What a point at height z is inside, if anything: 'ground' when below the ground, the obstacle's material when
   * inside a crown, building or water, else -1.
   * @returns {number} -1 free; otherwise MAT id (ground hits report the cell's ground material: road, rail or ground)
   */
  solidAt(x, y, z) {
    const g = this.groundAt(x, y), k = this.cell(x, y);
    if (k < 0) return z <= g ? MAT.ground : -1;
    const m = this.grids.mat[k];
    if (z <= g) return m === MAT.road || m === MAT.rail ? m : MAT.ground;
    const top = this.grids.top[k];
    if (top && z <= g + top * TOP_Q && z >= g + this.grids.low[k] * TOP_Q) return m;
    return -1;
  }
}

/** A flat test terrain (no obstacles unless added with addBox). */
export function flatTerrain(size = 1600, h = 10) {
  const hcell = 2, n = size / hcell + 1;
  const t = new Terrain({ size, hcell, heightGrid: new Float32Array(n * n).fill(h), grids: { n: size, top: new Uint8Array(size * size), low: new Uint8Array(size * size), mat: new Uint8Array(size * size) } });
  /** Add a rectangular obstacle (test helper). */
  t.addBox = (x0, y0, x1, y1, top, low = 0, mat = MAT.building) => {
    const g = /** @type {any} */ (t.grids);
    for (let j = Math.floor(y0); j < y1; j++) for (let i = Math.floor(x0); i < x1; i++) { const k = j * g.n + i; g.top[k] = Math.round(top / TOP_Q); g.low[k] = Math.round(low / TOP_Q); g.mat[k] = mat; }
  };
  return t;
}
