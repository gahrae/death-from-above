import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flatTerrain } from '../src/sim/terrain.js';
import { World, idleControls } from '../src/sim/world.js';
import { TUNING } from '../src/data/tuning.js';

// Check M4-3: flares defeat a MANPADS only when released inside the window: after the launch warning and more than
// about 1.5 s before impact. Too early (before the launch) or too late, the missile hits.
function engagement(seed, when) {
  const w = new World({ seed, terrain: flatTerrain(3000, 10) });
  const g = w.spawnPlayer(1500, 1500, 0);
  g.band = 1; g.alt = g.altFrom = g.altTo = TUNING.gunship.bands[1].alt; g.altT = 1;
  const shooter = w.addUnit('soldier', 1500, 3000 - 400, 0, { side: 'red', passive: true });
  const ctl = idleControls();
  let launched = -1, hit = false, released = false, m = null;
  for (let i = 0; i < 120 * 14; i++) {
    const t = w.time;
    if (launched < 0 && t >= 1.5) { m = w.missiles.launchIR({ x: shooter.x, y: shooter.y, z: 12 }, shooter); launched = t; }
    ctl.cm = false;
    if (!released) {
      if (when === 'early' && t >= 0.5) ctl.cm = true;
      if (when === 'window' && launched >= 0 && t >= launched + 0.4) ctl.cm = true;
      if (when === 'late' && m && m.alive) { const gz = w.groundAt(g.x, g.y) + g.alt, tgo = Math.hypot(g.x - m.x, g.y - m.y, gz - m.z) / Math.max(50, Math.hypot(m.vx, m.vy, m.vz)); if (tgo < 0.9) ctl.cm = true; }
      if (ctl.cm) released = true;
    }
    w.step(ctl);
    for (const e of w.events) if (e.t === 'missileHit') hit = true;
    w.events.length = 0;
  }
  return hit;
}
const seeds = Array.from({ length: 16 }, (_, i) => 'f' + i);

test('M4-3: flares released in the window defeat most MANPADS shots', () => {
  const defeated = seeds.filter((s) => !engagement(s, 'window')).length;
  assert.ok(defeated >= 10, 'defeated ' + defeated + '/16');
});
test('M4-3: flares released before the launch do nothing', () => {
  const hits = seeds.filter((s) => engagement(s, 'early')).length;
  assert.ok(hits >= 14, 'hits ' + hits + '/16');
});
test('M4-3: flares released under ~1 s before impact are too late', () => {
  const hits = seeds.filter((s) => engagement(s, 'late')).length;
  assert.ok(hits >= 14, 'hits ' + hits + '/16');
});
test('control: with no flares the missile hits', () => {
  const hits = seeds.filter((s) => engagement(s, 'none')).length;
  assert.ok(hits >= 14, 'hits ' + hits + '/16');
});
