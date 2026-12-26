import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFarmland } from '../src/gen/farmland.js';
import { buildGrids } from '../src/gen/grids.js';
import { Terrain } from '../src/sim/terrain.js';
import { World, idleControls } from '../src/sim/world.js';
import { setupBattle } from '../src/sim/scenario.js';

// Part of check M3-4: the battle is deterministic (the full 10-minute run is tools/battle.mjs).
function run(seed, seconds) {
  const map = generateFarmland(seed); map.grids = buildGrids(map);
  const w = new World({ seed, terrain: new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids }) });
  setupBattle(w, map);
  const ctl = idleControls(); let fires = 0;
  for (let i = 0; i < seconds * 120; i++) { ctl.cm = i % 2400 === 1200; w.step(ctl); for (const e of w.events) if (e.t === 'fire') fires++; w.events.length = 0; }
  return { fires, state: w.units.map((u) => [u.id, u.x.toFixed(4), u.y.toFixed(4), u.dmg.destroyed, u.dmg.suppression.toFixed(5)].join()).join(';') + '|' + w.rng.next() };
}

test('M3-4: two runs of the battle give the same state', () => {
  const a = run('7', 75), b = run('7', 75);
  assert.ok(a.fires > 0, 'something happened');
  assert.equal(a.state, b.state);
});
