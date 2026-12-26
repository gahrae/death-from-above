// Buildings and bridges as targets (M7): hits wear them down, a dropped bridge stops columns at its edge, and the
// damage comes back on the next generation of the same region (check M7-2, sim side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFarmland } from '../src/gen/farmland.js';
import { buildGrids } from '../src/gen/grids.js';
import { applyDamage } from '../src/gen/damage.js';
import { Terrain, TOP_Q } from '../src/sim/terrain.js';
import { World, SIM_HZ } from '../src/sim/world.js';
import { RUBBLE_H } from '../src/sim/structures.js';
import { makeRoute } from '../src/sim/ai.js';
import { clipRoad } from '../src/ops/common.js';

const ATGM = { name: 'ATGM', pen: 800, frag: 3, calibre: 120, boom: 0.55 };
const HE = { name: 'HE ROCKET', pen: 15, frag: 6, calibre: 70, boom: 0.42 };
function world(seed, damage) {
  const map = generateFarmland(seed); applyDamage(map, damage); map.grids = buildGrids(map);
  const terrain = new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids });
  const w = new World({ seed, terrain }); w.setStructures(map);
  return { w, map };
}
const mainBridge = (map) => map.bridges.findIndex((b) => b.kind === 0);

test('missiles on the middle spans drop a bridge; hits on the ends do much less', () => {
  const { w, map } = world('2');
  const i = mainBridge(map), b = map.bridges[i];
  assert.ok(i >= 0, 'seed 2 has a main-road bridge');
  const ca = Math.cos(b.ang), sa = Math.sin(b.ang);
  // ten missiles on the abutments (outer ends) don't bring it down
  for (let k = 0; k < 10; k++) w.impact({ w: ATGM, owner: 'player' }, b.x + ca * b.len * 0.46, b.y + sa * b.len * 0.46, 0, 2);
  assert.equal(w.structs.bridges[i].down, false);
  let n = 0;
  while (!w.structs.bridges[i].down && n < 30) { w.impact({ w: ATGM, owner: 'player' }, b.x + ca * (n % 3 - 1) * 3, b.y + sa * (n % 3 - 1) * 3, 0, 2); n++; }
  assert.ok(w.structs.bridges[i].down, 'dropped');
  assert.ok(n >= 3 && n <= 8, 'missiles on the spans to drop it: ' + n);
  assert.ok(w.events.some((e) => e.t === 'collapse' && e.kind === 'bridge' && e.i === i));
  assert.deepEqual(w.structs.record().bridges, [i]);
});

test('a column whose road crosses a fallen bridge stops at the edge and reports it', () => {
  const { w, map } = world('2', { bridges: [mainBridge(map0())] });
  const road = map.roads.find((r) => r.kind === 0), b = map.bridges[mainBridge(map)];
  let pts = clipRoad(map, road.pts);
  // drive towards the bridge from the end that is farther from it along the road
  const d0 = Math.hypot(pts[0].x - b.x, pts[0].y - b.y), d1 = Math.hypot(pts[pts.length - 1].x - b.x, pts[pts.length - 1].y - b.y);
  if (d0 < d1) pts = pts.reverse();
  const route = makeRoute(pts), cut = w.structs.cutOn(route);
  assert.ok(cut !== null && cut > 100, 'the route meets the bridge: ' + cut);
  const units = ['truck', 'ifv', 'truck'].map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' }));
  w.ai.addGroup({ side: 'red', kind: 'column', units, route, speed: 10, spacing: 30, s0: 0, exit: true, pushThrough: true });
  let blocked = false;
  for (let t = 0; t < (cut / 10 + 60) * SIM_HZ; t++) { w.step(); if (w.events.some((e) => e.t === 'ai' && e.what === 'blocked')) blocked = true; w.events.length = 0; }
  assert.ok(blocked, 'blocked event');
  for (const u of units) assert.ok(u.s < cut, u.kind + ' stopped short: ' + u.s.toFixed(0) + ' < ' + cut.toFixed(0));
  assert.ok(Math.max(...units.map((u) => u.s)) > cut - 25, 'the lead got to the edge');
});
let _m0 = null; function map0() { return _m0 || (_m0 = generateFarmland('2')); }

test('HE rockets level a house; the rubble is low in the grids and stays low when the region is generated again', () => {
  const { w, map } = world('1');
  const i = map.buildings.findIndex((b) => b.kind !== 'church' && b.kind !== 'tower' && b.w * b.h > 50 && b.w * b.h < 140);
  const b = map.buildings[i], T = w.terrain, k = T.cell(b.x, b.y);
  const before = T.grids.top[k] * TOP_Q;
  let n = 0; while (!w.structs.buildings[i].down && n < 40) { w.impact({ w: HE, owner: 'player' }, b.x, b.y, 0, 4); n++; }
  assert.ok(w.structs.buildings[i].down && n >= 3 && n <= 12, 'rockets to level a house: ' + n);
  assert.ok(T.grids.top[k] * TOP_Q <= RUBBLE_H + 0.6 && before > 3, 'rubble ' + (T.grids.top[k] * TOP_Q) + ' m, was ' + before + ' m');
  // cannon rounds barely scratch it; small arms not at all
  const j = map.buildings.findIndex((o, q) => q !== i && o.w * o.h > 50 && o.w * o.h < 140);
  for (let r = 0; r < 20; r++) w.impact({ w: { name: '30 MM', calibre: 30, frag: 3 }, owner: 'player' }, map.buildings[j].x, map.buildings[j].y, 0, 4);
  assert.equal(w.structs.buildings[j].down, false);
  // the next generation of the region, with the record applied
  const again = world('1', w.structs.record());
  assert.ok(again.map.buildings[i].ruined && again.w.structs.buildings[i].down);
  assert.ok(again.w.terrain.grids.top[k] * TOP_Q <= RUBBLE_H + 0.6);
  assert.ok(!again.map.buildings[j].ruined);
});
