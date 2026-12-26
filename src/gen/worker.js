// Map generation off the main thread. Posts the layout and gameplay grids with their typed arrays transferred.
import { generateFarmland } from './farmland.js';
import { buildGrids } from './grids.js';
import { applyDamage } from './damage.js';
self.onmessage = (e) => {
  const { seed, sector, damage } = e.data;
  try {
    const map = generateFarmland(seed);
    applyDamage(map, damage);
    const t0 = Date.now();
    map.grids = buildGrids(map);
    map.gridMs = Date.now() - t0;
    for (const k of Object.keys(map)) if (typeof map[k] === 'function') delete map[k];
    for (const f of map.fields) delete f.pts; // sample points are generation-only
    self.postMessage({ map }, [map.heightGrid.buffer, map.blockRaster.buffer, map.trees.buffer, map.grids.top.buffer, map.grids.low.buffer, map.grids.mat.buffer]);
  } catch (err) { self.postMessage({ error: String(err && err.stack || err) }); }
};
