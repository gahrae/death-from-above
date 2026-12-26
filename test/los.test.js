import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Terrain, flatTerrain, MAT } from '../src/sim/terrain.js';
import { LOS } from '../src/sim/los.js';

function ridgeTerrain() {
  // flat at 10 m with a 30 m high ridge running north-south at x = 800 (gaussian, 60 m wide)
  const size = 1600, hcell = 2, n = size / hcell + 1, H = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = i * hcell; H[j * n + i] = 10 + 30 * Math.exp(-((x - 800) ** 2) / (2 * 30 * 30)); }
  return new Terrain({ size, hcell, heightGrid: H, grids: { n: size, top: new Uint8Array(size * size), low: new Uint8Array(size * size), mat: new Uint8Array(size * size) } });
}

test('LOS: a ridge hides a vehicle from a low observer, not from a high one', () => {
  const t = ridgeTerrain(), los = new LOS(t);
  assert.equal(los.trace(500, 500, 12.5, 1100, 500, 12.5), 0, 'vehicle to vehicle across the ridge');
  assert.equal(los.trace(500, 500, 10 + 5, 1100, 500, 12.5), 0, 'gunship at NOE behind the ridge');
  assert.ok(los.trace(500, 500, 10 + 150, 1100, 500, 12.5) > 0.99, 'gunship at HIGH sees over');
  assert.ok(los.trace(500, 500, 12.5, 700, 500, 12.5) > 0.99, 'same side of the ridge');
});

test('LOS: a building blocks, and only where it stands', () => {
  const t = flatTerrain(1600, 10); t.addBox(600, 590, 612, 610, 7, 0, MAT.building);
  const los = new LOS(t);
  assert.equal(los.trace(500, 600, 12.5, 700, 600, 12.5), 0, 'through the house');
  assert.ok(los.trace(500, 600, 10 + 30, 700, 600, 12.5) > 0.99, 'over the roof from LOW');
  assert.ok(los.trace(500, 620, 12.5, 700, 620, 12.5) > 0.99, 'beside the house');
});

test('LOS: forest attenuates with depth; a hedge blocks a crouching view, not one from above', () => {
  const t = flatTerrain(1600, 10);
  t.addBox(600, 400, 640, 800, 14, 4, MAT.tree);   // 40 m deep wood, crowns 4-14 m
  t.addBox(900, 400, 903, 800, 2.5, 0, MAT.tree);  // 3 m hedge
  t.addBox(1200, 400, 1205, 800, 14, 4, MAT.tree); // 5 m tree line
  const los = new LOS(t);
  assert.equal(los.trace(500, 600, 15, 700, 600, 15), 0, '40 m of crowns block');
  assert.ok(los.trace(500, 600, 12, 700, 600, 12) > 0.99, 'under the crowns (trunks are not obstacles)');
  const tl = los.trace(1100, 600, 15, 1300, 600, 15);
  assert.ok(tl > 0.1 && tl < 0.5, '5 m tree line is partial: ' + tl);
  assert.ok(los.trace(850, 600, 11.2, 950, 600, 11.2) < 0.1, 'hedge blocks at ground level');
  assert.ok(los.trace(850, 600, 40, 950, 600, 11.5) > 0.99, 'from above the hedge is no obstacle');
});

test('LOS: masking behind a tree line at NOE, visible at LOW', () => {
  const t = flatTerrain(1600, 10); t.addBox(800, 300, 806, 900, 16, 4, MAT.tree);
  const los = new LOS(t), gun = [1300, 600, 12.5];
  assert.ok(los.trace(780, 600, 10 + 5, ...gun) < 0.25, 'NOE behind the trees');
  assert.ok(los.trace(780, 600, 10 + 30, ...gun) > 0.99, 'LOW above the trees');
});
