import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTofTable, fly, solveAim, leadSolve, sweepBox } from '../src/sim/ballistics.js';
import { TUNING } from '../src/data/tuning.js';

const C = TUNING.cannon;

test('TOF table matches the closed form and a direct integration', () => {
  const tab = buildTofTable();
  // drag only: t(s) = (e^{ks} - 1) / (k v0); gravity barely changes a level shot's horizontal speed
  for (const r of [100, 300, 500, 700, 900]) {
    const closed = (Math.exp(C.drag * r) - 1) / (C.drag * C.muzzle);
    assert.ok(Math.abs(tab.at(r).tof - closed) / closed < 0.01, 'tof ' + r + ': ' + tab.at(r).tof + ' vs ' + closed);
    const e = fly({ x: 0, y: 0, z: 0 }, { x: C.muzzle, y: 0, z: 0 }, C.drag, { dist: r });
    assert.ok(Math.abs(e.t - tab.at(r).tof) < 0.01);
  }
  // design targets: ~1.5 s at 500 m, ~3 s at 900 m, ~40 % speed lost by 1,100 m
  assert.ok(tab.at(500).tof > 1.3 && tab.at(500).tof < 1.6, 'tof 500 ' + tab.at(500).tof);
  assert.ok(tab.at(900).tof > 2.6 && tab.at(900).tof < 3.1, 'tof 900 ' + tab.at(900).tof);
  assert.ok(Math.abs(Math.exp(-C.drag * 1100) - 0.6) < 0.01);
});

test('fire control hits a fixed point from altitude, including the gravity drop', () => {
  const from = { x: 0, y: 0, z: 30 };
  for (const [x, y, z] of [[0, -500, 0], [400, -300, 12], [0, -900, 0], [150, 0, 2]]) {
    const s = solveAim(from, { x, y, z }, C.muzzle, C.drag);
    const e = fly(from, { x: s.dir.x * C.muzzle, y: s.dir.y * C.muzzle, z: s.dir.z * C.muzzle }, C.drag, { dist: Math.hypot(x, y) });
    assert.ok(Math.hypot(e.x - x, e.y - y, e.z - z) < 0.3, 'miss ' + [x, y, z] + ' by ' + Math.hypot(e.x - x, e.y - y, e.z - z));
  }
});

test('lead solution meets a target crossing at 15 m/s, 500 m away; aiming at it does not', () => {
  const from = { x: 0, y: 0, z: 30 }, own = { x: 6, y: 0, z: 0 };
  const tgt = { x: 0, y: -500, z: 1.5, vx: 15, vy: 0 };
  const L = leadSolve(from, own, tgt, C.muzzle, C.drag, () => 0);
  const shoot = (A) => {
    const s = solveAim(from, A, C.muzzle, C.drag);
    const e = fly(from, { x: s.dir.x * C.muzzle + own.x, y: s.dir.y * C.muzzle + own.y, z: s.dir.z * C.muzzle + own.z }, C.drag, { dist: 500 });
    return Math.hypot(e.x - (tgt.x + tgt.vx * e.t), e.y - (tgt.y + tgt.vy * e.t));
  };
  assert.ok(shoot(L) < 1.0, 'lead miss ' + shoot(L));
  // 15 m/s x 1.4 s less the drift from own velocity: well over half a truck length
  assert.ok(shoot({ x: tgt.x, y: tgt.y, z: tgt.z }) > 8, 'no-lead miss only ' + shoot(tgt));
  assert.ok(L.tof > 1.2 && L.tof < 1.7);
});

test('armour facing from the swept box: front, side, rear, top', () => {
  const u = { x: 0, y: 0, z: 0, heading: 0 }; // facing north (-y)
  const box = { L: 7, W: 3.6, H: 2.3, y: 0 };
  const face = (x0, y0, z0, x1, y1, z1) => sweepBox(u, box, x0, y0, z0, x1, y1, z1)?.face;
  assert.equal(face(0, -20, 1, 0, 0, 1), 'front');
  assert.equal(face(0, 20, 1, 0, 0, 1), 'rear');
  assert.equal(face(-20, 0, 1, 0, 0, 1), 'side');
  assert.equal(face(20, 0, 1, 0, 0, 1), 'side');
  assert.equal(face(0.5, 0.5, 30, 0, 0, 0), 'top');
  // turned 90 degrees (facing east): a shot from the east is frontal
  assert.equal(sweepBox({ ...u, heading: Math.PI / 2 }, box, 20, 0, 1, 0, 0, 1)?.face, 'front');
  assert.equal(face(10, -20, 1, 10, 20, 1), undefined);
});
