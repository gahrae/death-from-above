import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, idleControls } from '../src/sim/world.js';
import { flatTerrain } from '../src/sim/terrain.js';
import { bearing } from '../src/sim/flight.js';
import { TUNING } from '../src/data/tuning.js';

// A gunship hovering at LOW, firing bursts at a unit from a given bearing (degrees clockwise from the unit's nose).
function engage({ kind, from, range = 400, rounds = 200, aimAt = null, seed = 'armour', lead = false, unitOpts = {} }) {
  const w = new World({ seed, terrain: flatTerrain() });
  const u = w.addUnit(kind, 800, 800, 0, { passive: true, ...unitOpts }); // a target: armour tests, no return fire
  const a = from * Math.PI / 180;
  const g = w.spawnPlayer(800 + Math.sin(a) * range, 800 - Math.cos(a) * range, 0);
  g.ammo = rounds; g.burstIdx = 1;
  const ctl = idleControls();
  let t = 0;
  while (g.ammo > 0 && t < 60 && !(u.dmg.destroyed)) {
    let A = aimAt ? aimAt(u) : [u.x, u.y];
    if (lead) { const L = w.leadFor(u); A = [L.x, L.y]; }
    ctl.aim = A; ctl.fire = t > 2.5;
    w.step(ctl); t += 1 / 120;
  }
  for (let i = 0; i < 120 * 10; i++) w.step(idleControls());
  return { w, u, g };
}

test('the cannon destroys a truck from any side', () => {
  for (const from of [0, 90, 180, 270]) {
    const { u } = engage({ kind: 'truck', from, rounds: 80, seed: 'truck' + from });
    assert.ok(u.dmg.destroyed, 'truck from ' + from + ': ' + JSON.stringify(u.dmg));
  }
});

test('the cannon destroys an IFV from the side and rear', () => {
  for (const from of [90, 180, 270]) {
    const { u } = engage({ kind: 'ifv', from, rounds: 150, seed: 'ifv' + from });
    assert.ok(u.dmg.destroyed || u.dmg.bailed, 'ifv from ' + from + ': ' + JSON.stringify(u.dmg));
  }
});

test('the cannon cannot kill an MBT from the front', () => {
  const { u, w } = engage({ kind: 'mbt', from: 0, rounds: 300, seed: 'mbtfront' });
  assert.ok(!u.dmg.destroyed && !u.dmg.bailed, JSON.stringify(u.dmg));
  assert.ok(w.stats.hits > 100, 'hits ' + w.stats.hits);
});

test('the cannon can mobility-kill an MBT by shooting at its tracks', () => {
  // aim at the right-hand track from the right side
  const { u } = engage({ kind: 'mbt', from: 90, rounds: 300, seed: 'mbttrack', aimAt: (u) => [u.x + 1.5, u.y + 0.5] });
  assert.ok(u.dmg.mobility, JSON.stringify(u.dmg));
  assert.ok(!u.dmg.destroyed, 'side shots must not destroy it');
});

test('hitting a truck moving at 500 m needs lead, and the lead solution works', () => {
  // truck crossing west->east 500 m north of a hovering gunship
  const path = [{ x: 200, y: 300 }, { x: 1400, y: 300 }];
  const run = (lead) => {
    const w = new World({ seed: 'movingtruck', terrain: flatTerrain() });
    const u = w.addUnit('truck', 0, 0, 0, { path, speed: 15, start: 480, loop: 'pingpong' });
    const g = w.spawnPlayer(800, 800, 0); g.ammo = 10; g.burstIdx = 0;
    const ctl = idleControls();
    // settle (no firing), then one 10-round burst
    for (let i = 0; i < 240; i++) { ctl.aim = [u.x, u.y]; w.step(ctl); }
    const hits0 = w.stats.hits;
    for (let i = 0; i < 120 * 5; i++) { if (lead) { const L = w.leadFor(u); ctl.aim = [L.x, L.y]; } else ctl.aim = [u.x, u.y]; ctl.fire = i < 30; w.step(ctl); }
    return w.stats.hits - hits0;
  };
  const noLead = run(false), withLead = run(true);
  assert.ok(noLead <= 1, 'no lead hit ' + noLead);
  assert.ok(withLead >= 5, 'lead hit only ' + withLead);
});

test('rounds stop at a tree line between the gunship at NOE and the target', () => {
  const w = new World({ seed: 'trees', terrain: flatTerrain() });
  w.terrain.addBox(700, 690, 900, 700, 12, 0, 3); // a 12 m hedge and tree line, dense to the ground
  const u = w.addUnit('truck', 800, 600, 0);
  const g = w.spawnPlayer(800, 900, 0); g.band = 0; g.alt = g.altTo = TUNING.gunship.bands[0].alt;
  const ctl = idleControls(); ctl.aim = [800, 600];
  for (let i = 0; i < 120 * 3; i++) { ctl.fire = i > 240; w.step(ctl); }
  for (let i = 0; i < 120 * 3; i++) w.step(idleControls());
  assert.equal(w.stats.hits, 0);
  assert.ok(!u.dmg.destroyed && u.dmg.structure === 2.6);
});

test('same seed and controls give the same result', () => {
  const a = engage({ kind: 'ifv', from: 120, rounds: 60, seed: 'det' }), b = engage({ kind: 'ifv', from: 120, rounds: 60, seed: 'det' });
  assert.deepEqual(a.u.dmg, b.u.dmg);
  assert.equal(a.w.stats.hits, b.w.stats.hits);
});
