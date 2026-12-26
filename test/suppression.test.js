import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flatTerrain } from '../src/sim/terrain.js';
import { World, idleControls } from '../src/sim/world.js';
import { level, accuracyMult, reactionMult, canFire, SUPP } from '../src/sim/suppression.js';

// M4: suppression levels, their effects on firing, morale breaking and surrender.
const world = (seed) => new World({ seed, terrain: flatTerrain(1600, 10) });
const steps = (w, s, each) => { const c = idleControls(); for (let i = 0; i < s * 120; i++) { if (each) each(i); w.step(c); w.events.length = 0; } };

test('near misses raise a soldier through suppressed to pinned; it wears off when quiet', () => {
  const w = world('s1'), u = w.addSoldier('red', 'rifle', 800, 800);
  steps(w, 0.1); // the position hash is built by the first step
  assert.equal(level(u), 'alert');
  w.suppress(801, 800, 7.62, 0); w.suppress(801, 800, 7.62, 0);
  assert.equal(level(u), 'suppressed');
  assert.equal(accuracyMult(u), 2); assert.ok(reactionMult(u) > 1);
  steps(w, 2, (i) => { if (i % 12 === 0) w.suppress(800.5, 801, 7.62, 0); });
  assert.equal(level(u), 'pinned'); assert.equal(canFire(u), false); assert.equal(u.pose, 'prone');
  steps(w, 20);
  assert.equal(level(u), 'alert');
});

test('pinned soldiers stop firing; alert ones fire', () => {
  const shots = (pin) => {
    const w = world('s2'), b = w.addSoldier('blue', 'rifle', 800, 900), r = w.addUnit('truck', 800, 650, 0, { side: 'red', passive: true });
    let n = 0; const c = idleControls();
    for (let i = 0; i < 120 * 20; i++) { if (pin && i % 12 === 0) w.suppress(b.x + 0.5, b.y, 7.62, 0); w.step(c); for (const e of w.events) if (e.t === 'fire' && e.unit === b.id) n++; w.events.length = 0; }
    return n;
  };
  assert.ok(shots(false) > 0, 'alert soldier fires');
  assert.equal(shots(true), 0, 'pinned soldier holds fire');
});

test('casualties and pinning break a squad; broken soldiers fall back away from the threat', () => {
  const w = world('s3');
  const sq = [0, 1, 2, 3, 4].map((i) => w.addSoldier('red', 'rifle', 790 + i * 4, 800));
  w.ai.addGroup({ side: 'red', kind: 'squad', units: sq, anchor: { x: 800, y: 800 } });
  for (const u of sq) u.lastShooter = { x: 800, y: 1100 }; // the threat is to the south
  steps(w, 0.1);
  w.killSoldier(sq[0], null); w.killSoldier(sq[1], null);
  steps(w, 20, (i) => { if (i % 10 === 0) for (const u of sq) if (!u.dmg.dead) w.suppress(u.x + 0.5, u.y, 7.62, 0); });
  const alive = sq.filter((u) => !u.dmg.dead);
  assert.ok(alive.every((u) => u.broken), 'survivors broken: ' + alive.map((u) => level(u)).join(','));
  const y0 = alive.map((u) => u.y);
  steps(w, 25);
  alive.forEach((u, i) => assert.ok(y0[i] - u.y > 60, 'fell back north: ' + (y0[i] - u.y).toFixed(0) + ' m'));
});

test('broken soldiers with an enemy on top of them surrender and stop being targets', () => {
  const w = world('s4');
  const u = w.addSoldier('red', 'rifle', 800, 800); u.morale = SUPP.breakAt - 0.1; u.lastShooter = { x: 800, y: 760 };
  w.addSoldier('blue', 'rifle', 800, 770);
  steps(w, 3);
  assert.ok(u.surrendered, 'surrendered');
  const g = w.spawnPlayer(800, 1000); w.showAll = true;
  w.toggleLock([800, 800]);
  assert.notEqual(g.lock, u.id, 'not lockable');
});
