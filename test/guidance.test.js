import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flatTerrain, MAT } from '../src/sim/terrain.js';
import { World, idleControls } from '../src/sim/world.js';
import { TUNING } from '../src/data/tuning.js';
import { presetLoadout } from '../src/data/stores.js';

// M4: laser missiles (hit, laser loss, ripple, minimum range) and the rocket sight (CCIP agrees with where rockets go).
const setBand = (g, b) => { g.band = b; g.alt = g.altFrom = g.altTo = TUNING.gunship.bands[b].alt; g.altT = 1; };
const knockedOut = (u) => u.dmg.destroyed || u.dmg.firepower || u.dmg.bailed;
function setup(seed, loadout = 'ANTI-ARMOUR') {
  const w = new World({ seed, terrain: flatTerrain(2400, 10) });
  const g = w.spawnPlayer(1200, 2100, 0, presetLoadout(loadout));
  setBand(g, 1); w.showAll = true;
  return { w, g };
}
function run(w, ctl, seconds, each) { for (let i = 0; i < seconds * 120; i++) { if (each) each(ctl); w.step(ctl); w.events.length = 0; } }
function fireAt(w, g, u, ctl) { g.lock = u.id; ctl.weapon = 3; w.step(ctl); ctl.weapon = 0; ctl.fire = true; w.step(ctl); ctl.fire = false; }

test('laser missile: one top-attack hit knocks out an MBT at 1 km', () => {
  let ko = 0;
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const { w, g } = setup(seed);
    const t = w.addUnit('mbt', 1200, 1100, Math.PI / 2, { side: 'red', passive: true });
    const ctl = idleControls(); ctl.aim = [t.x, t.y];
    fireAt(w, g, t, ctl); run(w, ctl, 10);
    if (knockedOut(t)) ko++;
  }
  assert.ok(ko >= 5, 'knocked out ' + ko + '/6');
});

test('laser missile: losing the laser (target outside the turret arc) makes it miss', () => {
  let ok = 0;
  for (const seed of ['a', 'b', 'c', 'd']) {
    const { w, g } = setup(seed);
    const t = w.addUnit('mbt', 1200, 1100, Math.PI / 2, { side: 'red', passive: true });
    const ctl = idleControls(); ctl.aim = [t.x, t.y];
    fireAt(w, g, t, ctl);
    run(w, ctl, 1.5);
    // turn away: the target is behind the turret's arc; hold the nose there
    ctl.noseLock = true; g.heading = Math.PI; g.yawRate = 0;
    run(w, ctl, 9, () => { g.heading = Math.PI; });
    if (!knockedOut(t) && Object.values(t.dmg.hp).every((v) => v > 0.99)) ok++;
  }
  assert.equal(ok, 4, 'missed after laser loss in ' + ok + '/4');
});

test('M4-2: two missiles rippled from one exposure kill two tanks', () => {
  let both = 0;
  for (const seed of ['r1', 'r2', 'r3', 'r4']) {
    const { w, g } = setup(seed);
    const a = w.addUnit('mbt', 1150, 1150, Math.PI / 2, { side: 'red', passive: true });
    const b = w.addUnit('mbt', 1290, 1010, Math.PI / 2, { side: 'red', passive: true });
    const ctl = idleControls(); ctl.aim = [a.x, a.y];
    const t0 = w.time;
    fireAt(w, g, a, ctl);
    run(w, ctl, 1.0);
    fireAt(w, g, b, ctl); // the lock moves to B; the laser stays on A until the first missile lands
    assert.equal(g.laser.id, a.id, 'laser stays on the first target');
    let done = -1;
    run(w, ctl, 18, () => { if (done < 0 && knockedOut(a) && knockedOut(b)) done = w.time; });
    const exposure = (done < 0 ? 99 : done) - t0;
    if (knockedOut(a) && knockedOut(b) && exposure < 15) both++;
  }
  assert.ok(both >= 3, 'two kills from one exposure in ' + both + '/4');
});

test('laser missile: under the minimum range it does not arm', () => {
  const { w, g } = setup('min');
  const t = w.addUnit('mbt', 1200, 2000, Math.PI / 2, { side: 'red', passive: true });
  const ctl = idleControls(); ctl.aim = [t.x, t.y];
  fireAt(w, g, t, ctl); run(w, ctl, 6);
  assert.ok(Object.values(t.dmg.hp).every((v) => v > 0.99), 'no damage from an unarmed missile');
});

test('rockets: the CCIP marker predicts the salvo centre with wind and sideways drift', () => {
  const { w, g } = setup('rk', 'CLOSE SUPPORT');
  w.wind = { x: 5, y: 0 };
  g.vx = 12; // drifting sideways while firing
  const ctl = idleControls(); ctl.aim = [1200, 1300]; ctl.move = [g.vx / TUNING.gunship.cruise, 0];
  ctl.weapon = 2; w.step(ctl); ctl.weapon = 0;
  const pred = w.arm.predictRocket(g, ctl.aim);
  assert.ok(pred, 'a prediction');
  // the marker is off the nose line: the sight shows the drift for the pilot to correct
  assert.ok(Math.abs(pred.x - g.x) > 4, 'drift shown: ' + (pred.x - g.x).toFixed(1) + ' m');
  const hits = [];
  w.events.length = 0;
  ctl.fire = true; w.step(ctl); ctl.fire = false;
  for (let i = 0; i < 120 * 8; i++) { w.step(ctl); for (const e of w.events) if (e.t === 'impact' && !e.unit) hits.push(e); w.events.length = 0; }
  assert.ok(hits.length >= 2, 'rockets landed: ' + hits.length);
  const mx = hits.reduce((a, e) => a + e.x, 0) / hits.length, my = hits.reduce((a, e) => a + e.y, 0) / hits.length;
  const err = Math.hypot(mx - pred.x, my - pred.y);
  assert.ok(err < 25, 'salvo centre within 25 m of the marker: ' + err.toFixed(1));
});
