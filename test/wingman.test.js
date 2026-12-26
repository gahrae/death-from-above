// The wingman (M7): follows, takes orders, engages what the coalition has spotted with real rounds, is shot at, rearms on
// the pad. Headless, in the CAS operation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFarmland } from '../src/gen/farmland.js';
import { buildGrids } from '../src/gen/grids.js';
import { Terrain } from '../src/sim/terrain.js';
import { World, idleControls, SIM_HZ } from '../src/sim/world.js';
import { startOperation, OPS } from '../src/ops/index.js';

function setup() {
  const def = OPS.cas, map = generateFarmland(def.seed); map.grids = buildGrids(map);
  const terrain = new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids });
  const w = new World({ seed: def.seed, terrain }); w.setAnimals(map.objects);
  const op = startOperation('cas', w, map);
  return { w, op };
}

test('the wingman follows, engages at will, is shot at, and returns to rearm', () => {
  const { w } = setup(), g = w.player, m = w.addWingman();
  assert.ok(m && m.order === 'follow');
  const ctl = idleControls(), radio = [];
  // fly the leader towards the enemy at the low band; order 3 (engage at will) after 20 s
  let fired = 0, hits = 0, shotAt = 0;
  for (let i = 0; i < 240 * SIM_HZ; i++) {
    ctl.wing = i === 20 * SIM_HZ ? 3 : 0;
    if (i === 20 * SIM_HZ) { // the leader moves up to 1100 m short of the enemy, at the low band
      const red = w.units.filter((u) => u.side === 'red' && !u.offmap), cx = red.reduce((a, u) => a + u.x, 0) / red.length, cy = red.reduce((a, u) => a + u.y, 0) / red.length;
      const dx = g.x - cx, dy = g.y - cy, d = Math.hypot(dx, dy); g.x = cx + dx / d * 1100; g.y = cy + dy / d * 1100; g.band = 1; g.alt = g.altFrom = g.altTo = 25; g.vx = g.vy = 0;
    }
    ctl.aim = [g.x, g.y - 300];
    w.step(ctl);
    for (const e of w.events) {
      if (e.t === 'fire' && e.unit === 'wing') fired++;
      if (e.t === 'radio' && e.wing) radio.push(e.what);
      if (e.t === 'impact' && e.wing) hits++;
    }
    for (const u of w.units) for (const wp of u.wpn || []) if (wp.target && wp.target.wing) shotAt++;
    w.events.length = 0;
    if (i === 10 * SIM_HZ) assert.ok(Math.hypot(m.x - g.x, m.y - g.y) < 120, 'formation at 10 s: ' + Math.hypot(m.x - g.x, m.y - g.y).toFixed(0));
    if (m.down) break;
  }
  assert.ok(radio.some((t) => /AT WILL/.test(t)), 'acknowledged the order');
  assert.ok(fired > 10, 'fired ' + fired);
  assert.ok(shotAt > 0, 'the enemy engaged the wingman');
  // order 5: back to ANVIL, where it settles and rearms
  if (!m.down) {
    m.ammo = 0; m.missiles = 0; ctl.wing = 5; w.step(ctl); ctl.wing = 0;
    for (let i = 0; i < 200 * SIM_HZ && m.order === 'rtb'; i++) { w.step(ctl); w.events.length = 0; }
    assert.equal(m.order, 'follow', 'rearmed and rejoined');
    assert.ok(m.ammo >= 300 && m.missiles === 4);
  }
});
