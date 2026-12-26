// Campaign rules (M7): offers, results moving the front, requisition, stocks, crew, region damage, the end of a
// theatre, saves. A whole theatre is played through with scripted results (check M7-1, the rules side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newCampaign, applyResult, makeOffers, beginOp, buy, cannotBuy, repairCost, sortieMods, abandonOp, serialise, parse, level, regionAt, THEATRES } from '../src/campaign/campaign.js';
import { OPS } from '../src/ops/index.js';

const win = (extra = {}) => ({ result: 'SUCCESS', secondaries: 1, hiddenDone: 0, kills: 5, used: { atgm: 6 }, hp: 0.8, down: null, damage: { buildings: [3], bridges: [], scars: [{ x: 1, y: 2, r: 2, k: 0 }], wrecks: [{ k: 'mbt', x: 5, y: 5, h: 0 }] }, ...extra });

test('a new campaign offers operations that exist and fit the theatre', () => {
  const s = newCampaign('regular', 'seed-a');
  assert.equal(s.turn, 1); assert.ok(s.offers.length >= 2);
  for (const o of s.offers) { assert.ok(OPS[o.op], o.op); assert.ok(THEATRES.farmland.regions.some((r) => r.id === o.region)); }
  assert.deepEqual(makeOffers(s), s.offers, 'offers are deterministic for a seed and turn');
  assert.notEqual(s.crew.pilot.name, '');
});

test('results move the front, pay points, spend stocks, train the crew and record damage', () => {
  const s = newCampaign('regular', 'seed-b');
  const f0 = s.front, rp0 = s.rp, a0 = s.stocks.atgm;
  beginOp(s, s.offers[0]);
  const r = applyResult(s, win());
  assert.ok(s.front > f0 - 0.2 && r.df === Math.round((s.front - f0) * 100) / 100);
  assert.ok(s.rp > rp0, 'points earned');
  assert.equal(s.stocks.atgm, a0 - 6);
  assert.equal(s.crew.pilot.xp, 20 + 10);
  assert.equal(s.airframe, 0.8);
  const seed = THEATRES.farmland.regions.find((q) => q.id === s.history[0].region).seed;
  assert.deepEqual(s.regions[seed].buildings, [3]);
  assert.equal(s.turn, 2); assert.equal(s.inOp, null);
  // ignoring an armour threat forces an armour hunt next turn
  const t = newCampaign('regular', 'seed-c'); t.offers = [{ op: 'cas', region: 'ashwell' }, { op: 'armour', region: 'ashwell' }];
  beginOp(t, t.offers[0]); applyResult(t, win());
  assert.equal(t.threat.armour, 1);
  assert.ok(t.offers.some((o) => o.op === 'armour'));
});

test('requisition: stocks, repairs and upgrades cost points; difficulty and crew reach the sortie', () => {
  const s = newCampaign('veteran', 'seed-d'); s.rp = 400; s.airframe = 0.6;
  assert.ok(buy(s, 'atgm')); assert.equal(s.stocks.atgm, 20);
  assert.equal(repairCost(s), 44); assert.ok(buy(s, 'repair')); assert.equal(s.airframe, 1);
  assert.ok(buy(s, 'armour')); assert.equal(cannotBuy(s, 'armour'), 'FITTED');
  assert.equal(cannotBuy(s, 'wingman'), 'FROM TURN 4');
  s.crew.gunner.xp = 120;
  const m = sortieMods(s);
  assert.equal(m.diff.spot, 1.25); assert.equal(m.extraAA, 1); assert.ok(m.upg.armour);
  assert.equal(level(120), 2); assert.ok(m.crew.spot > 1 && m.crew.aim < 1);
});

test('losing the gunship costs the crew (and an ironman campaign); quitting mid-flight is a failure', () => {
  const s = newCampaign('regular', 'seed-e'); const name = s.crew.pilot.name + s.crew.gunner.name;
  s.crew.pilot.xp = 90; beginOp(s, s.offers[0]);
  applyResult(s, win({ result: 'FAILURE', down: 'crashed' }));
  assert.equal(s.crew.pilot.xp, 0); assert.equal(s.crew.lost, 1); assert.equal(s.over, null);
  const i = newCampaign('ironman', 'seed-f'); beginOp(i, i.offers[0]);
  applyResult(i, win({ result: 'FAILURE', down: 'crashed' }));
  assert.equal(i.over.result, 'DEFEAT');
  const q = newCampaign('regular', 'seed-g'); beginOp(q, q.offers[0]); const f = q.front;
  abandonOp(q); assert.equal(q.history[0].result, 'FAILURE'); assert.ok(q.front < f);
  // saves round-trip
  assert.deepEqual(parse(serialise(s)), s);
  assert.throws(() => parse('{"v":0}'));
});

test('a whole theatre plays out: winning moves the front through both regions to victory, losing collapses it', () => {
  const s = newCampaign('regular', 'seed-h'); const regions = new Set();
  while (!s.over) { const o = s.offers[0]; regions.add(regionAt(s).id); beginOp(s, o); applyResult(s, win({ result: 'DECISIVE' })); assert.ok(s.history.length < 20); }
  assert.equal(s.over.result, 'VICTORY'); assert.equal(regions.size, 2, 'the front crossed into the second region');
  const l = newCampaign('regular', 'seed-i');
  while (!l.over) { beginOp(l, l.offers[0]); applyResult(l, win({ result: 'FAILURE', damage: null })); }
  assert.equal(l.over.result, 'DEFEAT');
});
