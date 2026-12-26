import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, idleControls } from '../src/sim/world.js';
import { flatTerrain } from '../src/sim/terrain.js';
import { TUNING } from '../src/data/tuning.js';

const T = TUNING.gunship;

test('accelerates with momentum to sprint speed along the nose, cruise sideways', () => {
  const w = new World({ seed: 'f', terrain: flatTerrain() });
  const g = w.spawnPlayer(800, 800, 0);
  const ctl = idleControls(); ctl.move = [0, -1]; ctl.aim = [800, 0];
  w.step(ctl); assert.ok(Math.hypot(g.vx, g.vy) < 0.2);
  for (let i = 0; i < 120 * 8; i++) { ctl.aim = [g.x, g.y - 400]; w.step(ctl); }
  assert.ok(Math.abs(Math.hypot(g.vx, g.vy) - T.sprint) < 0.5, 'sprint ' + Math.hypot(g.vx, g.vy));
  // sideways (nose kept north by aiming north) -> cruise
  ctl.move = [1, 0];
  for (let i = 0; i < 120 * 10; i++) { ctl.aim = [g.x, g.y - 400]; w.step(ctl); }
  assert.ok(Math.abs(Math.hypot(g.vx, g.vy) - T.cruise) < 0.5, 'cruise ' + Math.hypot(g.vx, g.vy));
});

test('nose yaws at a limited rate; shift holds it', () => {
  const w = new World({ seed: 'f', terrain: flatTerrain() });
  const g = w.spawnPlayer(800, 800, 0);
  const ctl = idleControls(); ctl.aim = [1200, 800]; // east: 90 degrees
  for (let i = 0; i < 60; i++) w.step(ctl); // 0.5 s
  assert.ok(g.heading > 0.2 && g.heading < 0.55, 'heading after 0.5 s ' + g.heading);
  for (let i = 0; i < 240; i++) w.step(ctl);
  assert.ok(Math.abs(g.heading - Math.PI / 2) < 0.01);
  ctl.aim = [800, 400]; ctl.noseLock = true;
  for (let i = 0; i < 240; i++) w.step(ctl);
  assert.ok(Math.abs(g.heading - Math.PI / 2) < 1e-6);
});

test('turret slews within +-110 degrees and reports its limit', () => {
  const w = new World({ seed: 'f', terrain: flatTerrain() });
  const g = w.spawnPlayer(800, 800, 0);
  const ctl = idleControls(); ctl.aim = [800, 1200]; ctl.noseLock = true; // straight behind
  for (let i = 0; i < 240; i++) w.step(ctl);
  assert.ok(g.turretLimit);
  assert.ok(Math.abs(Math.abs(g.turret) - TUNING.cannon.turretLimit) < 1e-6);
});

test('altitude bands change smoothly in about 1.7 s', () => {
  const w = new World({ seed: 'f', terrain: flatTerrain() });
  const g = w.spawnPlayer(800, 800, 0);
  const ctl = idleControls(); ctl.climb = true; w.step(ctl); ctl.climb = false;
  assert.equal(g.band, 2);
  for (let i = 0; i < 100; i++) w.step(ctl);
  assert.ok(g.alt > 40 && g.alt < 145, 'mid-climb ' + g.alt);
  for (let i = 0; i < 120; i++) w.step(ctl);
  assert.equal(g.alt, T.bands[2].alt);
});
