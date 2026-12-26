// Operations (check M5-1): each completes successfully and can fail, in scripted headless runs. The "player" in the
// success runs knocks targets out through the damage model (as if hit) at the moments a pilot would, then lands at
// the FARP; in the failure runs the gunship stays on the ground and the operation runs its course.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFarmland } from '../src/gen/farmland.js';
import { buildGrids } from '../src/gen/grids.js';
import { Terrain } from '../src/sim/terrain.js';
import { World, idleControls, SIM_HZ } from '../src/sim/world.js';
import { OPS, startOperation } from '../src/ops/index.js';
import { isOut } from '../src/ops/runtime.js';
import { updateState } from '../src/sim/armour.js';

const maps = new Map();
function setup(id) {
  const def = OPS[id];
  if (!maps.has(def.seed)) { const m = generateFarmland(def.seed); m.grids = buildGrids(m); maps.set(def.seed, m); }
  const map = maps.get(def.seed);
  const terrain = new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids });
  const w = new World({ seed: def.seed, terrain }); w.setAnimals(map.objects);
  const op = startOperation(id, w, map);
  return { w, op, map };
}
/** A hit from the gunship that puts the unit out (destroyed vehicle, dead soldier, or a wrecked radar antenna). */
function knock(w, u, what = 'destroy') {
  if (!u || isOut(u, 'stopped')) return;
  const g = w.player; u.pHitT = w.time; u.pHitW = 'ATGM'; u.pHitR = Math.hypot(u.x - g.x, u.y - g.y);
  if (u.inf) { w.killSoldier(u, 'player'); return; }
  if (what === 'radar') u.dmg.hp.radar = -1; else if (what === 'track') { for (const c of ['trackL', 'wheelsF']) if (c in u.dmg.hp) u.dmg.hp[c] = -1; } else u.dmg.structure = 0;
  for (const e of updateState(u, w.rng)) w.unitEvent(u, e);
}
/** Run until the operation ends or a time limit; each second call act(w, op). Checks the task line all the way. */
function run(w, op, secs, act) {
  const ctl = idleControls(), tasks = new Set();
  for (let i = 0; i < secs * SIM_HZ && !op.over; i++) {
    ctl.aim = [w.player.x, w.player.y - 100];
    if (i % SIM_HZ === 0) { if (act) act(w, op, ctl); const t = op.task(); assert.ok(t && t.length > 8, 'task line at ' + w.time.toFixed(0)); tasks.add(t.replace(/[0-9:/]+/g, '#')); }
    w.step(ctl); w.events.length = 0;
  }
  return tasks;
}
/** Put the gunship on the FARP pad: it settles, lands and the operation ends if its job is done. */
function landAtFarp(w) { const g = w.player, f = w.farps[0]; g.x = f.x; g.y = f.y; g.vx = g.vy = 0; g.band = 0; g.alt = g.altFrom = g.altTo = 5; g.altT = 1; }
const primaries = (op) => op.objectives.filter((o) => o.kind === 'primary').map((o) => o.state);

test('CAS: covering the assault and stopping the counter-attack succeeds; doing nothing does not', () => {
  const { w, op } = setup('cas');
  let landed = false;
  const tasks = run(w, op, 20 * 60, (w, op) => {
    // the gunship works the farm over once the company moves, takes the mortar out, then kills the armour as it arrives
    if (op.phase === 'assault' && op.phaseT > 30) for (const u of op.units('defenders')) if (u && w.rng.next() < 0.08) knock(w, u);
    if (op.t > 120) for (const u of op.units('mortar')) knock(w, u);
    if (op.phase === 'counter') for (const u of op.units('counter')) if (u && !u.offmap && w.rng.next() < 0.2) knock(w, u);
    if (op.phase === 'rtb' && !landed) { landed = true; landAtFarp(w); }
  });
  assert.ok(op.over, 'operation ended');
  assert.equal(op.over.why, 'landed');
  assert.deepEqual(primaries(op), ['done', 'done']);
  assert.ok(['SUCCESS', 'DECISIVE'].includes(op.over.result), op.over.result);
  assert.ok(op.kills.filter((k) => k.by === 'player').length >= 8, 'kills credited to the gunship');
  assert.ok(op.frames.length > 100, 'timeline recorded');
  assert.ok(tasks.size >= 4, 'task line changed with the phases: ' + [...tasks].join(' | '));

  const f = setup('cas');
  run(f.w, f.op, 21 * 60);
  assert.ok(f.op.over, 'ends by time');
  assert.ok(primaries(f.op).includes('failed'), 'an unsupported attack fails: ' + primaries(f.op));
  assert.ok(['FAILURE', 'MARGINAL'].includes(f.op.over.result));
});

test('Convoy: stopping four supply vehicles succeeds; letting it pass fails', () => {
  const { w, op } = setup('convoy');
  let landed = false;
  run(w, op, 16 * 60, (w, op) => {
    if (op.phase === 'strike') { let n = 0; for (const u of op.units('convoy')) if (u && !u.offmap && !isOut(u, 'stopped') && n++ < 1 && w.rng.next() < 0.12) knock(w, u, u.kind === 'tanker' || u.kind === 'truck' ? 'track' : 'destroy'); }
    if (op.phase === 'rtb' && !landed) { landed = true; landAtFarp(w); }
  });
  assert.ok(op.over && op.over.why === 'landed', 'landed at ANVIL: ' + (op.over && op.over.why));
  assert.equal(op.objective('stop').state, 'done');
  assert.ok(op.countOut('supply', 'stopped') >= 4);
  assert.ok(['SUCCESS', 'DECISIVE'].includes(op.over.result), op.over.result);

  const f = setup('convoy');
  run(f.w, f.op, 17 * 60);
  assert.equal(f.op.objective('stop').state, 'failed');
  assert.ok(f.op.countEscaped('supply') >= 3, 'the convoy got through');
  assert.equal(f.op.over.result, 'FAILURE');
});

test('SEAD: killing the radar before the go/no-go succeeds; leaving it fails; leaving by the edge ends the operation', () => {
  const { w, op } = setup('sead');
  let landed = false;
  run(w, op, 18 * 60, (w, op) => {
    if (op.t > 240) knock(w, op.units('radar')[0], 'radar');
    if (op.t > 300) for (const u of op.units('sams')) knock(w, u);
    if (op.phase === 'rtb' && !landed && op.t > 320) { landed = true; landAtFarp(w); }
  });
  assert.ok(op.over && op.over.why === 'landed');
  assert.equal(op.objective('radar').state, 'done');
  assert.equal(op.objective('sams').state, 'done');
  assert.ok(['SUCCESS', 'DECISIVE'].includes(op.over.result), op.over.result);
  // a search radar with its antenna wrecked is out of action and stops tracking
  const r = op.units('radar')[0];
  assert.ok(!r.radarTrack && !r.radarSearch);

  const f = setup('sead');
  run(f.w, f.op, 19 * 60);
  assert.equal(f.op.objective('radar').state, 'failed');
  assert.equal(f.op.over.result, 'FAILURE');

  // the friendly edge: flying off it ends the operation early (a failure with nothing done)
  const e = setup('sead');
  run(e.w, e.op, 30, (w, op) => { const g = w.player, S = w.terrain.size; const p = { n: [g.x, 20], s: [g.x, S - 20], w: [20, g.y], e: [S - 20, g.y] }[op.ctx.edge]; g.x = p[0]; g.y = p[1]; });
  assert.ok(e.op.over && e.op.over.why === 'left');
  assert.equal(e.op.over.result, 'FAILURE');
});

test('Operation runtime: conditions, every-triggers, objectives and markers', () => {
  const { w, op } = setup('cas');
  assert.equal(op.phase, 'recon');
  assert.ok(op.markers().some((m) => m.kind === 'objective' && m.label === 'BRANNOCK FARM'));
  assert.equal(op.cond({ t: 'all', of: [{ t: 'time', gt: 0 }, { t: 'not', c: { t: 'phase', is: 'counter' } }] }), true);
  assert.equal(op.cond({ t: 'out', tag: 'mortar', n: 1 }), false);
  for (const u of op.units('mortar')) knock(w, u);
  assert.equal(op.cond({ t: 'out', tag: 'mortar' }), true);
  op.step(0.25);
  assert.equal(op.objective('mortar').state, 'done');
  // a hidden objective stays hidden in the HUD list until done
  assert.equal(op.objective('novehloss').state, 'hidden');
});
