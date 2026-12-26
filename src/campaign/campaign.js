// @ts-check
// The campaign (DESIGN 9-10): a theatre of turns on a front line between two regions, two or three operations offered
// each turn (flying one closes the others; ignored threats grow), requisition points, theatre-wide stocks of the
// scarce munitions, airframe condition, crew experience, upgrades, a wingman on loan, difficulty, and the damage each
// region carries into its later maps. Pure data and rules: runs in Node; the page saves it in localStorage.
import { Rng } from '../sim/rng.js';

export const VERSION = 1;
export const DIFFICULTY = {
  recruit: { name: 'RECRUIT', spot: 0.7, acc: 1.6, react: 1.5, aa: 0, rp: 1.25, text: 'Enemy gunners are slow to spot you and miss more. More requisition.' },
  regular: { name: 'REGULAR', spot: 1, acc: 1, react: 1, aa: 0, rp: 1, text: 'As designed.' },
  veteran: { name: 'VETERAN', spot: 1.25, acc: 0.8, react: 0.75, aa: 1, rp: 0.9, text: 'Sharper spotting and aim, faster reactions, an extra missile team in every operation.' },
  ironman: { name: 'IRONMAN', spot: 1.25, acc: 0.8, react: 0.75, aa: 1, rp: 0.9, ironman: true, text: 'Veteran, one save, and a crew lost is the campaign lost.' },
};
export const RANKS = [{ xp: 0, name: 'GREEN' }, { xp: 40, name: 'TRAINED' }, { xp: 100, name: 'SEASONED' }, { xp: 180, name: 'VETERAN' }, { xp: 300, name: 'ACE' }];
export const level = (xp) => { let l = 0; RANKS.forEach((r, i) => { if (xp >= r.xp) l = i; }); return l; };
const PILOTS = ['HALE', 'MORROW', 'OKAFOR', 'BRENNAN', 'VASQUEZ', 'LINDQVIST', 'TAMBE', 'KOWALSKI', 'ASHER', 'NAKAMURA'];
const GUNNERS = ['REID', 'DUARTE', 'PIKE', 'ODUYA', 'FENWICK', 'SATO', 'MERCER', 'KHAN', 'LAMBERT', 'NOVAK'];

/** The farmland theatre: two regions along the axis of advance; the front runs 0 (our start line) to 1 (through). */
export const THEATRES = {
  farmland: {
    id: 'farmland', name: 'ASHWELL VALE', turns: 8, front0: 0.25,
    regions: [
      { id: 'ashwell', name: 'ASHWELL', town: 'ASHWELL', seed: '1', from: 0, to: 0.5 },
      { id: 'kelby', name: 'KELBY CROSSING', town: 'KELBY', seed: '2', from: 0.5, to: 1 },
    ],
    // operations the theatre uses, with how often they come up and what ignoring them costs
    ops: {
      cas:    { w: 3, ignore: { front: -0.02 }, text: 'A company attack needs air cover.' },
      convoy: { w: 2, ignore: { threat: 'supply' }, text: 'Supplies for the enemy front.' },
      sead:   { w: 2, ignore: { threat: 'aa' }, text: 'An air-defence site closes a corridor.' },
      armour: { w: 2, ignore: { front: -0.04, threat: 'armour' }, text: 'Tanks are moving on a village.' },
      bridge: { w: 2, ignore: { front: -0.03 }, text: 'A column races for a bridge.' },
      mines:  { w: 2, ignore: { front: -0.03 }, text: 'Reinforcements on every road.' },
      csar:   { w: 1, ignore: { rp: -15 }, text: 'A crew is down behind the lines.' },
    },
  },
};
/** Requisition: munitions by the batch, repairs, upgrades (DESIGN 10, a first set). */
export const SHOP = {
  atgm:    { name: 'MISSILES  X4', cost: 30, stock: 'atgm', n: 4 },
  lg:      { name: 'LASER-GUIDED ROCKETS  X7', cost: 20, stock: 'lg', n: 7 },
  mines:   { name: 'MINES  X24', cost: 12, stock: 'mines', n: 24 },
  armour:  { name: 'ARMOUR KIT', cost: 110, upgrade: true, text: 'Cockpit and engines shrug off most 12.7 mm hits. Heavier: a little slower.' },
  tanks:   { name: 'SELF-SEALING TANKS', cost: 70, upgrade: true, text: 'Leaks seal faster and fires are less likely.' },
  cm:      { name: 'IMPROVED COUNTERMEASURES', cost: 60, upgrade: true, text: 'Twenty more flares and chaff.' },
  engine:  { name: 'ENGINE UPGRADE', cost: 150, upgrade: true, text: 'Ten per cent more power: quicker climbs and acceleration.' },
  wingman: { name: 'WINGMAN (ON LOAN)', cost: 160, upgrade: true, minTurn: 4, text: 'A second gunship flies with you, with simple orders. It can be lost.' },
};
const RESULT = {
  DECISIVE: { front: 0.14, rp: 70, xp: 30 }, SUCCESS: { front: 0.1, rp: 50, xp: 20 },
  MARGINAL: { front: 0.02, rp: 25, xp: 10 }, FAILURE: { front: -0.08, rp: 10, xp: 5 },
};

export function newCampaign(difficulty = 'regular', seed = 'c' + Date.now()) {
  const r = new Rng(seed + '/crew');
  const T = THEATRES.farmland;
  const s = {
    v: VERSION, seed: String(seed), theatre: T.id, difficulty, turn: 1, front: T.front0, rp: 60,
    stocks: { atgm: 16, lg: 14, mines: 48 }, airframe: 1, upgrades: [], wingman: null,
    crew: { pilot: { name: r.pick(PILOTS), xp: 0, ops: 0 }, gunner: { name: r.pick(GUNNERS), xp: 0, ops: 0 }, lost: 0 },
    threat: { armour: 0, aa: 0, supply: 0 }, regions: {}, history: [], offers: [], inOp: null, over: null,
  };
  s.offers = makeOffers(s);
  return s;
}
/** The region the front is in. */
export function regionAt(s, front = s.front) { const T = THEATRES[s.theatre]; return T.regions.find((r) => front < r.to) || T.regions[T.regions.length - 1]; }
export function regionById(s, id) { return THEATRES[s.theatre].regions.find((r) => r.id === id); }
export function damageOf(s, seed) { return s.regions[seed] || (s.regions[seed] = { buildings: [], bridges: [], scars: [], wrecks: [] }); }

/**
 * This turn's choices: two or three operations in the front's region (CSAR now and then in the rear). A growing
 * armour threat forces an armour hunt; a main bridge already down closes bridge denial and convoys in that region.
 */
export function makeOffers(s) {
  const T = THEATRES[s.theatre], r = new Rng(s.seed + '/turn' + s.turn), reg = regionAt(s), dmg = damageOf(s, reg.seed);
  const bridgeDown = dmg.bridges.length > 0;
  const pool = Object.entries(T.ops).filter(([id]) => !(bridgeDown && (id === 'bridge' || id === 'convoy')));
  const n = s.turn === 1 ? 2 : r.next() < 0.5 ? 3 : 2, out = [];
  if (s.threat.armour > 0) out.push('armour');
  if (s.turn === 1 && !out.length) out.push('cas');
  while (out.length < n) {
    const cand = pool.filter(([id]) => !out.includes(id)), tot = cand.reduce((a, [, o]) => a + o.w, 0);
    let x = r.next() * tot; let pick = cand[0][0];
    for (const [id, o] of cand) { x -= o.w; if (x <= 0) { pick = id; break; } }
    out.push(pick);
  }
  return out.map((op) => ({ op, region: op === 'csar' && s.front > 0.5 && r.next() < 0.5 ? T.regions[0].id : reg.id, note: T.ops[op].text }));
}

/** Can this be bought now? Returns null or a reason. */
export function cannotBuy(s, id) {
  const it = SHOP[id]; if (!it) return 'UNKNOWN';
  if (id === 'repair') return null;
  if (it.upgrade && s.upgrades.includes(id)) return 'FITTED';
  if (it.minTurn && s.turn < it.minTurn) return 'FROM TURN ' + it.minTurn;
  if (s.rp < it.cost) return 'NOT ENOUGH POINTS';
  return null;
}
export const repairCost = (s) => Math.ceil((1 - s.airframe) * 110);
export function buy(s, id) {
  if (id === 'repair') { const c = repairCost(s); if (c <= 0 || s.rp < c) return false; s.rp -= c; s.airframe = 1; return true; }
  if (cannotBuy(s, id)) return false;
  const it = SHOP[id]; s.rp -= it.cost;
  if (it.stock) s.stocks[it.stock] += it.n;
  if (it.upgrade) { s.upgrades.push(id); if (id === 'wingman') s.wingman = { hp: 1, name: 'SABER 2-2' }; }
  return true;
}

/** What the gunship and the world get from the campaign for an operation (applied by the page). */
export function sortieMods(s) {
  const D = DIFFICULTY[s.difficulty], lp = level(s.crew.pilot.xp), lg = level(s.crew.gunner.xp);
  return {
    diff: { spot: D.spot, acc: D.acc, react: D.react }, extraAA: D.aa + (s.threat.aa > 0 ? 1 : 0), extraEscort: s.threat.supply > 0 ? 1 : 0,
    crew: { spot: 1 + 0.08 * lg, aim: 1 - 0.05 * lg, repair: 1 + 0.12 * lp, pilot: lp, gunner: lg },
    upg: Object.fromEntries(s.upgrades.map((u) => [u, true])), airframe: s.airframe, stocks: { ...s.stocks }, wingman: s.wingman ? { ...s.wingman } : null,
  };
}

/** Start an operation: remember it so that quitting mid-flight counts (as a failure with nothing gained). */
export function beginOp(s, offer) { s.inOp = { ...offer, turn: s.turn }; }

/**
 * The operation's outcome: {result, primaries:[states], secondaries, hiddenDone, kills (by the gunship), used:{atgm,lg,mines},
 * hp (airframe 0..1), down: null|'crashed'|'landed', damage:{buildings,bridges,scars,wrecks}, wingman: null|{hp}|'lost'}.
 * Moves the front, pays requisition, spends stocks, ages the crew, records region damage, and opens the next turn.
 */
export function applyResult(s, out) {
  const T = THEATRES[s.theatre], offer = s.inOp || { op: '?', region: regionAt(s).id, turn: s.turn }, R = RESULT[out.result] || RESULT.FAILURE, D = DIFFICULTY[s.difficulty];
  const before = { front: s.front, rp: s.rp };
  const reg = regionById(s, offer.region) || regionAt(s);
  // the front: the result of the operation flown, then the cost of what was left alone
  let df = R.front;
  if (out.result === 'FAILURE' && (offer.op === 'armour' || offer.op === 'bridge')) df -= 0.04;
  const notes = [];
  for (const o of s.offers) {
    if (o.op === offer.op) continue;
    const ig = T.ops[o.op].ignore || {};
    if (ig.front) df += ig.front;
    if (ig.threat) { s.threat[ig.threat] = (s.threat[ig.threat] || 0) + 1; }
    if (ig.rp) s.rp = Math.max(0, s.rp + ig.rp);
    notes.push(o.op);
  }
  // an operation flown well answers its threat
  const ans = { armour: 'armour', sead: 'aa', convoy: 'supply' }[offer.op];
  if (ans && (out.result === 'SUCCESS' || out.result === 'DECISIVE')) s.threat[ans] = 0;
  s.front = Math.max(0, Math.min(1, s.front + df));
  // requisition
  let rp = R.rp + 10 * (out.secondaries || 0) + 15 * (out.hiddenDone || 0);
  rp = Math.round(rp * D.rp);
  // the airframe and the crew
  let crewLost = false;
  if (out.down === 'crashed') { crewLost = true; s.airframe = 1; rp -= 60; }
  else if (out.down === 'landed') { s.airframe = 0.5; rp -= 30; }
  else s.airframe = Math.max(0.2, Math.min(1, out.hp ?? s.airframe));
  s.rp = Math.max(0, s.rp + rp);
  const xp = R.xp + 2 * (out.kills || 0);
  if (crewLost) {
    s.crew.lost++;
    const r = new Rng(s.seed + '/crew' + s.crew.lost);
    s.crew.pilot = { name: r.pick(PILOTS), xp: 0, ops: 0 }; s.crew.gunner = { name: r.pick(GUNNERS), xp: 0, ops: 0 };
  } else { s.crew.pilot.xp += xp; s.crew.gunner.xp += xp; s.crew.pilot.ops++; s.crew.gunner.ops++; }
  // stocks spent (never below zero)
  for (const k of ['atgm', 'lg', 'mines']) s.stocks[k] = Math.max(0, s.stocks[k] - ((out.used && out.used[k]) || 0));
  if (s.wingman && out.wingman === 'lost') { s.wingman = null; s.upgrades = s.upgrades.filter((u) => u !== 'wingman'); }
  else if (s.wingman && out.wingman) s.wingman.hp = out.wingman.hp;
  // region damage: what is down stays down, craters and wrecks stay where they were
  if (out.damage) {
    const d = damageOf(s, reg.seed), uniq = (a, b) => [...new Set([...a, ...b])].sort((x, y) => x - y);
    d.buildings = uniq(d.buildings, out.damage.buildings || []); d.bridges = uniq(d.bridges, out.damage.bridges || []);
    // the same spot hit again is one crater, one wreck
    const near = (a, list, r) => list.some((b) => Math.abs(a.x - b.x) < r && Math.abs(a.y - b.y) < r);
    for (const sc of out.damage.scars || []) if (!near(sc, d.scars, 1.5)) d.scars.push(sc);
    for (const wk of out.damage.wrecks || []) if (!near(wk, d.wrecks, 4)) d.wrecks.push(wk);
    d.scars = d.scars.slice(-300); d.wrecks = d.wrecks.slice(-60);
  }
  const entry = { turn: s.turn, op: offer.op, region: reg.id, result: out.result, front: [round2(before.front), round2(s.front)], rp: s.rp - before.rp, ignored: notes, crewLost, down: out.down || null };
  s.history.push(entry);
  s.inOp = null;
  // the end of the theatre
  if (crewLost && D.ironman) s.over = { result: 'DEFEAT', text: 'THE CREW WAS LOST. IRONMAN CAMPAIGN OVER.' };
  else if (s.front >= 1) s.over = { result: 'VICTORY', text: 'THE FEDERATION IS PUSHED OUT OF ASHWELL VALE.' };
  else if (s.front <= 0) s.over = { result: 'DEFEAT', text: 'THE FRONT HAS COLLAPSED. THE VALLEY IS LOST.' };
  else if (s.turn >= T.turns) s.over = s.front >= 0.6 ? { result: 'VICTORY', text: 'THE LINE HAS MOVED FORWARD AND HOLDS.' } : s.front >= 0.35 ? { result: 'STALEMATE', text: 'NEITHER SIDE HAS BROKEN THROUGH.' } : { result: 'DEFEAT', text: 'THE FEDERATION HOLDS THE VALLEY.' };
  if (!s.over) { s.turn++; s.offers = makeOffers(s); }
  return { entry, rpGained: s.rp - before.rp, df: round2(s.front - before.front), xp: crewLost ? 0 : xp };
}
/** Leaving mid-operation (page closed, reload): counts as a failure that gains nothing. */
export function abandonOp(s) {
  if (!s.inOp) return null;
  return applyResult(s, { result: 'FAILURE', secondaries: 0, hiddenDone: 0, kills: 0, used: {}, hp: s.airframe, down: null, damage: null, aborted: true });
}
const round2 = (x) => Math.round(x * 100) / 100;

/** Save format: plain JSON. */
export function serialise(s) { return JSON.stringify(s); }
export function parse(text) {
  const s = JSON.parse(text);
  if (!s || s.v !== VERSION || !THEATRES[s.theatre]) throw new Error('not a campaign save');
  return s;
}
