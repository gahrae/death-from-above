import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flatTerrain, MAT } from '../src/sim/terrain.js';
import { World, idleControls } from '../src/sim/world.js';
import { TUNING } from '../src/data/tuning.js';

// Check M3-2: a radar AA gun tracks the gunship while it is at HIGH and loses the track (and stops hitting it)
// when the gunship drops to NOE behind a tree line between them.
function setup() {
  const t = flatTerrain(1600, 10);
  t.addBox(900, 300, 925, 1300, 16, 3, MAT.tree); // tree line 25 m deep, crowns 3-16 m
  const w = new World({ seed: 'mask', terrain: t });
  const aa = w.addUnit('spaag', 400, 800, Math.PI / 2, { side: 'red' });
  const g = w.spawnPlayer(1000, 800, -Math.PI / 2);
  return { w, aa, g };
}
const setBand = (g, b) => { g.band = b; g.alt = g.altFrom = g.altTo = TUNING.gunship.bands[b].alt; g.altT = 1; };

test('M3-2: masking behind a tree line at NOE breaks an AA radar track', () => {
  const { w, aa, g } = setup();
  setBand(g, TUNING.gunship.bands.length - 1); // HIGH
  const ctl = idleControls();
  let tracked = 0, shotsHigh = 0;
  for (let i = 0; i < 120 * 12; i++) { w.step(ctl); if (aa.radarTrack) tracked++; for (const e of w.events) if (e.t === 'fire' && e.unit === aa.id) shotsHigh++; w.events.length = 0; }
  assert.ok(tracked > 120 * 4, 'tracked at HIGH for ' + (tracked / 120).toFixed(1) + ' s');
  assert.ok(shotsHigh > 0, 'the gun engages at HIGH');
  // drop to NOE behind the trees (60 m behind them, rotor below the crowns)
  setBand(g, 0);
  let trackedLow = 0, shotsLow = 0, hitsLow = 0;
  for (let i = 0; i < 120 * 3; i++) { w.step(ctl); w.events.length = 0; } // the rounds in flight land; a reaction to losing it
  for (let i = 0; i < 120 * 15; i++) { w.step(ctl); if (aa.radarTrack) trackedLow++; for (const e of w.events) { if (e.t === 'fire' && e.unit === aa.id) shotsLow++; if (e.t === 'gunship') hitsLow++; } w.events.length = 0; }
  assert.equal(trackedLow, 0, 'no radar track at NOE behind the tree line');
  assert.equal(shotsLow, 0, 'no rounds fired at a masked gunship');
  assert.equal(hitsLow, 0, 'no hits while masked');
  // pop up again: the track comes back
  setBand(g, TUNING.gunship.bands.length - 1);
  let back = false;
  for (let i = 0; i < 120 * 4 && !back; i++) { w.step(ctl); back = aa.radarTrack; w.events.length = 0; }
  assert.ok(back, 'track regained on popping up');
});
