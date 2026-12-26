// The farmland operations added in M7 (armour hunt, bridge denial, route denial, CSAR): each completes and each can
// fail, in scripted headless runs (as test/ops.test.js: knocks stand in for the gunship's hits).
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
  if (!maps.has(def.seed)) { const m = generateFarmland(def.seed); maps.set(def.seed, m); }
  const m0 = maps.get(def.seed), map = { ...m0, buildings: m0.buildings.map((b) => ({ ...b })), bridges: m0.bridges.map((b) => ({ ...b })) };
  map.grids = buildGrids(m0); // fresh grids: structures edit them
  const terrain = new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids });
  const w = new World({ seed: def.seed, terrain }); w.setAnimals(map.objects);
  const op = startOperation(id, w, map);
  return { w, op, map };
}
function knock(w, u, what = 'destroy', weapon = 'ATGM') {
  if (!u || isOut(u, 'stopped')) return;
  const g = w.player; u.pHitT = w.time; u.pHitW = weapon; u.pHitR = Math.hypot(u.x - g.x, u.y - g.y);
  if (u.inf) { w.killSoldier(u, 'player'); return; }
  if (what === 'track') { for (const c of ['trackL', 'wheelsF']) if (c in u.dmg.hp) u.dmg.hp[c] = -1; } else u.dmg.structure = 0;
  for (const e of updateState(u, w.rng)) w.unitEvent(u, e);
}
function run(w, op, secs, act) {
  const ctl = idleControls(), tasks = new Set();
  for (let i = 0; i < secs * SIM_HZ && !op.over; i++) {
    ctl.aim = [w.player.x, w.player.y - 100];
    if (i % SIM_HZ === 0) { if (act) act(w, op, ctl); const t = op.task(); assert.ok(t && t.length > 8, 'task line at ' + w.time.toFixed(0)); tasks.add(t.replace(/[0-9:/]+/g, '#')); }
    w.step(ctl); w.events.length = 0;
  }
  return tasks;
}
/** Put the gunship over a pad, low and still: it settles there. */
function landOn(w, f) { const g = w.player; g.x = f.x; g.y = f.y; g.vx = g.vy = 0; g.band = 0; g.alt = g.altFrom = g.altTo = 5; g.altT = 1; }
const anvil = (w) => w.farps.find((f) => !f.lz);
const prim = (op) => op.objectives.filter((o) => o.kind === 'primary' && o.state !== 'inactive').map((o) => o.id + ':' + o.state).join(' ');

test('Armour hunt: stopping the tanks holds Ashwell; doing nothing loses it', () => {
  const { w, op } = setup('armour');
  let landed = false;
  const tasks = run(w, op, 22 * 60, (w, op) => {
    if (op.phase === 'fight') { let n = 0; for (const u of op.units('armour')) if (u && !u.offmap && !isOut(u, 'either') && n++ < 1 && w.rng.next() < 0.1) knock(w, u); }
    if (op.phase === 'rtb' && !landed) { landed = true; landOn(w, anvil(w)); }
  });
  assert.ok(op.over && op.over.why === 'landed', 'landed: ' + (op.over && op.over.why) + ' ' + prim(op));
  assert.equal(op.objective('stop').state, 'done'); assert.equal(op.objective('town').state, 'done');
  assert.ok(['SUCCESS', 'DECISIVE'].includes(op.over.result), op.over.result);
  assert.ok(tasks.size >= 3, [...tasks].join(' | '));
  const f = setup('armour');
  run(f.w, f.op, 23 * 60);
  assert.equal(f.op.objective('town').state, 'failed', prim(f.op));
  assert.equal(f.op.over.result, 'FAILURE');
});

test('Bridge denial: dropping the bridge and stopping the engineers succeeds; the column crosses if left alone', () => {
  const { w, op, map } = setup('bridge');
  const b = map.bridges[op.ctx.marks.bridge], ATGM = { name: 'ATGM', pen: 800, frag: 3, calibre: 120, boom: 0.55 };
  let landed = false, blocked = false;
  run(w, op, 18 * 60, (w, op) => {
    if (op.phase === 'race' && !w.structs.bridges[op.ctx.marks.bridge].down && op.t > 150) w.impact({ w: ATGM, owner: 'player' }, b.x, b.y, 0, 2);
    if (op.cond({ t: 'blocked', group: 'column' })) blocked = true;
    if (op.phase === 'engineers' && op.phaseT > 40) for (const u of op.units('engineers')) knock(w, u);
    if (op.phase === 'rtb' && !landed) { landed = true; landOn(w, anvil(w)); }
  });
  assert.equal(op.objective('drop').state, 'done', prim(op));
  assert.ok(blocked, 'the column stopped at the gap');
  assert.equal(op.objective('eng').state, 'done', prim(op));
  assert.ok(op.over && op.over.why === 'landed');
  assert.ok(['SUCCESS', 'DECISIVE'].includes(op.over.result), op.over.result);
  for (const u of op.units('column')) if (u && !isOut(u, 'stopped')) assert.ok(u.s < op.ctx.marks.bridgeS, 'nobody crossed');
  assert.deepEqual(w.structs.record().bridges, [op.ctx.marks.bridge]);
  const f = setup('bridge');
  run(f.w, f.op, 19 * 60);
  assert.equal(f.op.objective('drop').state, 'failed', prim(f.op));
  assert.equal(f.op.over.result, 'FAILURE');
});

test('Route denial: stopping the waves holds the door; letting them through fails', () => {
  const { w, op } = setup('mines');
  let landed = false;
  run(w, op, 20 * 60, (w, op) => {
    for (const u of op.units('all')) if (u && !u.offmap && !isOut(u, 'stopped') && u.s > 250 && w.rng.next() < 0.3) knock(w, u, 'track', 'MINE');
    if (op.phase === 'rtb' && !landed) { landed = true; landOn(w, anvil(w)); }
  });
  assert.equal(op.objective('hold').state, 'done', prim(op));
  assert.equal(op.objective('mines').state, 'done');
  assert.ok(op.over && op.over.why === 'landed', op.over && op.over.why);
  assert.ok(op.ctx.routes.length >= 2);
  const f = setup('mines');
  run(f.w, f.op, 21 * 60);
  assert.equal(f.op.objective('hold').state, 'failed', prim(f.op));
  assert.ok(f.op.countEscaped('all') >= 3);
});

test('CSAR: landing at the LZ picks the crew up and landing at ANVIL brings them home; waiting loses them', () => {
  const { w, op } = setup('csar');
  const z = op.ctx.zones;
  let stage = 0;
  run(w, op, 18 * 60, (w, op) => {
    const g = w.player;
    for (const u of op.units('search')) if (u && !u.offmap && w.rng.next() < 0.05) knock(w, u);
    if (stage === 0 && op.t > 30) { stage = 1; g.x = z.crew.x + 300; g.y = z.crew.y; }
    if (stage === 1 && op.phase === 'pickup') { stage = 2; landOn(w, z.lz); }
    if (stage === 2 && op.phase === 'rtb') { stage = 3; g.farp.on = false; landOn(w, anvil(w)); }
  });
  assert.equal(op.objective('pickup').state, 'done', prim(op));
  assert.equal(op.objective('home').state, 'done', prim(op));
  assert.ok(op.over && op.over.why === 'landed');
  assert.ok(op.units('crew').every((u) => u.aboard));
  const f = setup('csar');
  run(f.w, f.op, 19 * 60);
  assert.equal(f.op.objective('pickup').state, 'failed', prim(f.op));
  assert.equal(f.op.over.result, 'FAILURE');
});
