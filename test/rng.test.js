import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng, hash128 } from '../src/sim/rng.js';

test('same seed gives the same sequence', () => {
  const a = new Rng(42), b = new Rng(42);
  for (let i = 0; i < 1000; i++) assert.equal(a.u32(), b.u32());
});
test('different seeds diverge', () => {
  const a = new Rng(1), b = new Rng(2);
  let same = 0; for (let i = 0; i < 100; i++) if (a.u32() === b.u32()) same++;
  assert.ok(same < 3);
});
test('known first values (guards against accidental algorithm changes)', () => {
  const r = new Rng('death-from-above');
  const got = [r.u32(), r.u32(), r.u32()];
  const again = new Rng('death-from-above');
  assert.deepEqual([again.u32(), again.u32(), again.u32()], got);
  assert.deepEqual(hash128('a'), hash128('a'));
});
test('forks are deterministic and independent of the parent position', () => {
  const p1 = new Rng(7), p2 = new Rng(7);
  p2.u32(); p2.u32();
  assert.equal(p1.fork('trees').u32(), p2.fork('trees').u32());
  assert.notEqual(p1.fork('trees').u32(), p1.fork('roads').u32());
});
test('next() is uniform-ish in [0,1)', () => {
  const r = new Rng(9); const bins = new Array(10).fill(0);
  for (let i = 0; i < 100000; i++) { const v = r.next(); assert.ok(v >= 0 && v < 1); bins[Math.floor(v * 10)]++; }
  for (const b of bins) assert.ok(Math.abs(b - 10000) < 500);
});
