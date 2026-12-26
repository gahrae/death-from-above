// Invariants of the farmland generator: determinism and layout rules the art and gameplay depend on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFarmland, SIZE, ROAD, LU, SP } from '../src/gen/farmland.js';
import { segDist } from '../src/gen/geom.js';

const SEEDS = ['1', '7', 'farm-42'];
const maps = new Map();
const get = (s) => { if (!maps.has(s)) maps.set(s, generateFarmland(s)); return maps.get(s); };

function digest(m) {
  let h = 2166136261;
  const mix = (v) => { h = Math.imul(h ^ (Math.round(v * 1000) | 0), 16777619) >>> 0; };
  for (const f of m.fields) { mix(f.cx); mix(f.cy); mix(f.lu); }
  for (let i = 0; i < m.treeCount * 8; i += 37) mix(m.trees[i]);
  for (const b of m.buildings) { mix(b.x); mix(b.y); mix(b.rot); }
  for (const o of m.objects) { mix(o.x); mix(o.y); }
  return h;
}

test('same seed gives the same map; different seeds differ', () => {
  const a = digest(get('1')), b = digest(generateFarmland('1')), c = digest(get('7'));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

for (const s of SEEDS) {
  test('layout rules hold for seed ' + s, () => {
    const m = get(s);
    assert.ok(m.fields.length >= 60, 'fields: ' + m.fields.length);
    assert.ok(m.treeCount > 5000, 'trees: ' + m.treeCount);
    assert.ok(m.buildings.some((b) => b.kind === 'church'), 'church');
    assert.ok(m.bridges.length >= 1, 'at least one bridge');
    for (const f of m.fields) assert.ok(Number.isInteger(f.lu) && f.lu >= 0 && f.lu <= 15, 'land use of field ' + f.id);
    // buildings: inside the map, clear of road carriageways and out of the river
    for (const b of m.buildings) {
      assert.ok(b.x > 0 && b.y > 0 && b.x < SIZE && b.y < SIZE, 'building inside map');
      const cs = Math.cos(b.rot), sn = Math.sin(b.rot);
      for (const [u, v] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
        const x = b.x + u * b.w * cs - v * b.h * sn, y = b.y + u * b.w * sn + v * b.h * cs;
        for (const r of m.roads) {
          if (r.kind === ROAD.rail && b.kind === 'church') continue;
          for (let i = 0; i < r.pts.length - 1; i++) {
            const d = segDist({ x, y }, r.pts[i], r.pts[i + 1]);
            assert.ok(d > r.halfW * 0.9, 'building corner on ' + (r.name || 'road') + ' (' + d.toFixed(2) + ' m, seed ' + s + ')');
          }
        }
        const rv = m.riverAt(x, y, 30);
        assert.ok(!rv || rv.edge > 0, 'building in the river');
      }
    }
    // trees: none standing in open water except willows and alders at the bank
    let wet = 0;
    for (let i = 0; i < m.treeCount; i++) {
      const k = i * 8, sp = m.trees[k + 4];
      if (sp === SP.willow || sp === SP.alder) continue;
      const rv = m.riverAt(m.trees[k], m.trees[k + 1], 20);
      if (rv && rv.edge < -0.5) wet++;
    }
    assert.equal(wet, 0, 'trees in the river');
    // every place a road crosses the river has a bridge
    for (const r of m.roads) {
      if (r.kind > ROAD.minor && r.kind !== ROAD.rail) continue;
      for (let i = 0; i < r.pts.length - 1; i += 1) {
        const p = r.pts[i];
        if (p.x < 0 || p.y < 0 || p.x > SIZE || p.y > SIZE) continue;
        const rv = m.riverAt(p.x, p.y, 10);
        if (rv && rv.edge < -1) assert.ok(m.bridges.some((b) => Math.hypot(b.x - p.x, b.y - p.y) < b.len / 2 + 6), 'road over water without a bridge at ' + p.x.toFixed(0) + ',' + p.y.toFixed(0));
      }
    }
  });
}
