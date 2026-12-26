// @ts-check
// Operation DEEP WATER (bridge denial, OPERATIONS 2). A Federation column races for the main-road bridge over the
// river. Phases: approach (its ETA) -> race (drop the bridge before the column crosses: missiles and rockets on the
// middle spans) -> engineers (if the column is stopped at the gap, engineers come up to build a crossing: stop them).
import { freeSpot, bearing, mainRoad, placeFarp, spawnAtFarp, squad, hedgeSpot, ids, edgeOf, inPlay, clock } from './common.js';
import { routePoint } from '../sim/ai.js';

const SPEED = 6, ETA = 140, PONTOON = 210;
const KINDS = ['ifv', 'mbt', 'truck', 'mbt', 'truck', 'ifv', 'spaag'];

/** The main-road bridge (in play) and the road oriented so the column comes from the far side with room to drive. */
function plan(map) {
  const bi = map.bridges.findIndex((b) => b.kind === 0 && inPlay(map, b, 150)); if (bi < 0) return null;
  const b = map.bridges[bi];
  let best = null;
  for (const away of [{ x: 0, y: 0 }, { x: map.size, y: map.size }, { x: 0, y: map.size }, { x: map.size, y: 0 }]) {
    const R = mainRoad(map, away);
    let ni = 0, nd = Infinity; R.pts.forEach((p, i) => { const d = Math.hypot(p.x - b.x, p.y - b.y); if (d < nd) { nd = d; ni = i; } });
    if (nd > 30) continue;
    const s = R.s[ni];
    if (s < 300 || R.len - s < 500) continue;
    if (!best || R.len - s > best.R.len - best.s) best = { R, s, bi, b }; // the deeper friendly side
  }
  return best;
}

export const BRIDGE = {
  id: 'bridge', name: 'DEEP WATER', type: 'BRIDGE DENIAL', seed: '2', timeLimit: 18 * 60, parTime: 9 * 60,
  preset: 'ANTI-ARMOUR',
  blurb: 'A Federation column is racing for the river bridge. Drop the bridge before it crosses, then stop the engineers who try to bridge the gap.',
  fits(map) { return !!plan(map); },
  setup(w, map) {
    const rng = w.rng.fork('op-bridge'), P = plan(map), { R, b } = P;
    const near = routePoint(R, P.s - 60), far = routePoint(R, Math.min(R.len - 60, P.s + 700));
    // ANVIL on our side of the river, out of sight of the far bank
    const watch = R.pts.filter((p, i) => i % 4 === 0 && R.s[i] < P.s).map((p) => ({ x: p.x, y: p.y, h: 3 }));
    const farp = placeFarp(w, far.x + Math.cos(far.h) * 180, far.y + Math.sin(far.h) * 180, w.rng.fork('farp'), watch);
    const gun = spawnAtFarp(w, farp, b);
    const units = KINDS.map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' }));
    const grp = w.ai.addGroup({ side: 'red', kind: 'column', units, route: R, speed: SPEED, spacing: 30, s0: -SPEED * ETA, exit: true, pushThrough: true, pushSpeed: 9 });
    // the bridge guard on the far bank: a towed gun and a missile team in the hedges, an MG at the approach
    const g1 = freeSpot(w, near.x + Math.cos(near.h) * 60 - Math.sin(near.h) * 40, near.y + Math.sin(near.h) * 60 + Math.cos(near.h) * 40, rng, 40, true, 4);
    const gunAA = w.addUnit('aa_towed', g1.x, g1.y, bearing(b.x - g1.x, b.y - g1.y), { side: 'red' });
    w.ai.addGroup({ side: 'red', kind: 'site', units: [gunAA] });
    const man = squad(w, 'red', ['manpads', 'rifle'], hedgeSpot(w, { x: near.x - Math.cos(near.h) * 80 - Math.sin(near.h) * 90, y: near.y - Math.sin(near.h) * 80 + Math.cos(near.h) * 90 }, 60, rng), near.h);
    const mg = squad(w, 'red', ['mg', 'rifle', 'rifle'], hedgeSpot(w, { x: near.x + Math.cos(near.h) * 30, y: near.y + Math.sin(near.h) * 30 }, 40, rng), near.h);
    const e = routePoint(R, 30), bank = routePoint(R, P.s - b.len / 2 - 8);
    const zones = {
      bridge: { x: b.x, y: b.y, r: 45, label: 'BRIDGE', kind: 'objective' },
      entry: { x: e.x, y: e.y, r: 0, label: 'COLUMN ENTRY', kind: 'enemy' },
      bank: { x: bank.x + Math.cos(bank.h) * 18, y: bank.y + Math.sin(bank.h) * 18, r: 45, label: 'CROSSING SITE', kind: 'objective' },
    };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route: R, marks: { bridge: P.bi, bridgeS: P.s + b.len / 2 + 5 },
      tags: { column: ids(units), guard: ids([gunAA, ...man.units, ...mg.units]), engineers: [] }, groups: { column: grp } };
  },
  spawn: {
    // two engineer trucks come out of cover on the far bank and drive to the water's edge by the broken bridge
    engineers(w, ctx) {
      const R = ctx.route, s = ctx.marks.bridgeS - 5 - 260, p = routePoint(R, Math.max(20, s)), bank = ctx.zones.bank, rng = w.rng.fork('eng');
      const us = [0, 1].map((k) => { const q = freeSpot(w, p.x + Math.cos(p.h) * (40 + k * 14), p.y + Math.sin(p.h) * (40 + k * 14), rng, 30, true, 4); const u = w.addUnit('truck', q.x, q.y, bearing(bank.x - q.x, bank.y - q.y), { side: 'red' }); u.move = { x: bank.x + (k - 0.5) * 12, y: bank.y, v: 7 }; u.engineer = true; return u; });
      ctx.tags.engineers = ids(us);
    },
  },
  objectives: [
    { id: 'drop', kind: 'primary', text: 'DROP THE BRIDGE BEFORE THE COLUMN CROSSES' },
    { id: 'eng', kind: 'primary', text: 'STOP THE ENGINEERS BUILDING A CROSSING', start: 'inactive' },
    { id: 'column', kind: 'secondary', text: 'STOP 3 VEHICLES OF THE COLUMN' },
    { id: 'guard', kind: 'hidden', text: 'SILENCE THE BRIDGE GUARD' },
  ],
  phases: [
    { id: 'approach', name: 'APPROACH', task: (op) => 'GET TO THE BRIDGE  COLUMN IN ' + clock(ETA - op.t), markers: ['bridge', 'entry'] },
    { id: 'race', name: 'RACE', task: (op) => op.objective('drop').state === 'done' ? 'BRIDGE DOWN  HIT THE COLUMN' : 'DROP THE BRIDGE  HIT THE MIDDLE SPANS', markers: ['bridge', 'column'] },
    { id: 'engineers', name: 'ENGINEERS', task: (op) => 'STOP THE ENGINEERS  CROSSING READY IN ' + clock(PONTOON - op.phaseT), markers: ['engineers', 'bank'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. ENEMY COLUMN HEADING FOR THE RIVER BRIDGE. IT MUST NOT CROSS.' }] },
    { id: 'arrive', phase: 'approach', when: { t: 'onmap', tag: 'column' }, do: [{ t: 'reveal', tag: 'column' }, { t: 'radio', from: 'CONTROL', text: 'COLUMN ON THE MAP. SEVEN VEHICLES. THEY ARE NOT STOPPING FOR ANYTHING.' }, { t: 'phase', id: 'race' }] },
    { id: 'dropped', when: { t: 'collapsed', kind: 'bridge', mark: 'bridge' }, do: [{ t: 'objective', id: 'drop', state: 'done' }, { t: 'radio', from: 'CONTROL', text: 'BRIDGE IS DOWN. GOOD WORK.' }] },
    { id: 'crossed', when: { t: 'all', of: [{ t: 'past', tag: 'column', mark: 'bridgeS' }, { t: 'objective', id: 'drop', state: 'active' }] }, do: [{ t: 'objective', id: 'drop', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'THEY ARE ACROSS THE RIVER.' }] },
    { id: 'blocked', when: { t: 'all', of: [{ t: 'blocked', group: 'column' }, { t: 'objective', id: 'drop', state: 'done' }] }, do: [{ t: 'radio', from: 'CONTROL', text: 'THE COLUMN IS STUCK AT THE GAP. WATCH FOR ENGINEERS.' }] },
    { id: 'eng', when: { t: 'after', trigger: 'dropped', s: 45 }, do: [{ t: 'spawn', fn: 'engineers' }, { t: 'objective', id: 'eng', state: 'active' }, { t: 'radio', from: 'CONTROL', text: 'BRIDGING TRUCKS ON THE FAR BANK. STOP THEM BEFORE THEY GET A CROSSING IN.' }, { t: 'phase', id: 'engineers' }] },
    { id: 'engOut', when: { t: 'all', of: [{ t: 'phase', is: 'engineers' }, { t: 'out', tag: 'engineers', how: 'stopped' }] }, do: [{ t: 'objective', id: 'eng', state: 'done' }, { t: 'radio', from: 'CONTROL', text: 'NO CROSSING TODAY. THE COLUMN IS TURNING BACK.' }] },
    { id: 'pontoon', when: { t: 'all', of: [{ t: 'phase', is: 'engineers' }, { t: 'phaseTime', gt: PONTOON }, { t: 'unitsIn', tag: 'engineers', zone: 'bank', n: 1 }] }, do: [{ t: 'objective', id: 'eng', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'THEY HAVE A CROSSING IN. TOO LATE.' }] },
    { id: 'column', when: { t: 'out', tag: 'column', how: 'stopped', n: 3 }, do: [{ t: 'objective', id: 'column', state: 'done' }] },
    { id: 'guard', when: { t: 'out', tag: 'guard', n: 5 }, do: [{ t: 'objective', id: 'guard', state: 'done' }] },
  ],
  // after the drop, wait for the engineers (they come 45 s later) before sending the gunship home
  rtbHold(op) { return op.objective('drop').state === 'done' && !op.fired.has('eng'); },
  medals(op) { const m = []; if (op.objective('drop').state === 'done' && op.t < ETA + 30) m.push('EARLY BIRD  THE BRIDGE FELL BEFORE THE COLUMN SAW IT'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones, R = ctx.route;
    return {
      situation: 'A Federation column of tanks, IFVs and trucks is driving for the main-road bridge over the river. Once it is across, nothing stands between it and our rear area. The bridge has a guard on the far bank.',
      mission: 'Drop the bridge before the column crosses. Missiles and rockets on the middle spans work; hits near the banks do little. If the column stops at the gap, its engineers will try to bridge it. Stop them.',
      threats: 'Confirmed: a SPAAG with the column, tanks. Suspected: a towed AA gun, a missile team and a machine gun at the far end of the bridge.',
      friendly: 'None on the ground. FARP ANVIL is on our side of the river.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'objective', x: z.bridge.x, y: z.bridge.y, r: 40, label: '1  BRIDGE' },
        { kind: 'enemyRoute', pts: R.pts.filter((_, i) => i % 5 === 0 && R.s[i] < ctx.marks.bridgeS + 300).map((p) => ({ x: p.x, y: p.y })), label: 'COLUMN' },
        { kind: 'suspect', x: z.bank.x, y: z.bank.y, r: 130, label: 'AA, MANPADS?' },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
