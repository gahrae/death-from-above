// @ts-check
// Operation HARD RAIN (armour hunt, OPERATIONS 2). A Federation tank battalion's lead company comes down two roads
// at Ashwell, held by a coalition platoon. Phases: intercept (the first column's ETA) -> fight (stop the armour before
// it reaches the village; the second column follows) -> return. Missile management and rearm runs.
import { freeSpot, bearing, roadsInto, placeFarp, spawnAtFarp, squad, hedgeSpot, ids, edgeOf, inPlay, clock } from './common.js';
import { routePoint } from '../sim/ai.js';

const SPEED = 7, ETA = [90, 230];
const COL_A = ['mbt', 'mbt', 'spaag', 'mbt', 'mbt'], COL_B = ['ifv', 'mbt', 'mbt', 'mbt', 'mbt', 'ifv'];
const NEED = 8; // of the 10 armoured vehicles

function routesFor(map) {
  const v = map.village, all = roadsInto(map, v, 220).filter((r) => r.len > 500);
  if (!all.length) return null;
  const a = all[0];
  const b = all.find((r) => r.road !== a.road && Math.hypot(r.entry.x - a.entry.x, r.entry.y - a.entry.y) < 1300 && Math.hypot(r.entry.x - a.entry.x, r.entry.y - a.entry.y) > 250) || all.find((r) => r !== a) || a;
  return [a, b];
}

export const ARMOUR = {
  id: 'armour', name: 'HARD RAIN', type: 'ARMOUR HUNT', seed: '1', timeLimit: 22 * 60, parTime: 12 * 60,
  preset: 'ANTI-ARMOUR',
  blurb: 'Two columns of Federation tanks are coming for Ashwell. Stop the armour before it reaches the village. Expect to rearm.',
  fits(map) { return !!routesFor(map); },
  setup(w, map) {
    const rng = w.rng.fork('op-armour'), v = map.village, [ra, rb] = routesFor(map);
    const em = { x: (ra.entry.x + rb.entry.x) / 2, y: (ra.entry.y + rb.entry.y) / 2 }, dx = v.x - em.x, dy = v.y - em.y, dl = Math.hypot(dx, dy) || 1;
    // ANVIL behind the village, away from the roads in
    const watch = [...ra.pts, ...rb.pts].filter((_, i) => i % 6 === 0).map((p) => ({ x: p.x, y: p.y, h: 3 }));
    const farp = placeFarp(w, v.x + dx / dl * 480, v.y + dy / dl * 480, w.rng.fork('farp'), watch);
    const gun = spawnAtFarp(w, farp, v);
    // the coalition platoon in the village: two IFVs and a squad facing the roads
    const face = bearing(em.x - v.x, em.y - v.y), blue = [];
    for (const k of [-1, 1]) { const p = freeSpot(w, v.x - dy / dl * 45 * k + dx / dl * -30, v.y + dx / dl * 45 * k + dy / dl * -30, rng, 40, true, 5); const u = w.addUnit('ifv', p.x, p.y, face, { side: 'blue' }); u.dismounted = true; blue.push(u); }
    w.ai.addGroup({ side: 'blue', kind: 'site', units: blue.slice() });
    const sq = squad(w, 'blue', ['mg', 'rpg', 'rifle', 'rifle', 'rifle'], hedgeSpot(w, { x: v.x - dx / dl * 60, y: v.y - dy / dl * 60 }, 50, rng), face);
    blue.push(...sq.units);
    // the columns: A first, B later; both assault the village when they meet resistance
    const mk = (kinds, route, eta) => {
      const units = kinds.map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' }));
      const g = w.ai.addGroup({ side: 'red', kind: 'column', units, route, speed: SPEED, spacing: 32, s0: -SPEED * eta, objective: { x: v.x, y: v.y } });
      return { g, units };
    };
    const A = mk(COL_A, ra, ETA[0]), Bc = mk(COL_B, rb, ETA[1]);
    const armour = [...A.units, ...Bc.units].filter((u) => u.kind !== 'spaag'), aa = A.units.filter((u) => u.kind === 'spaag');
    // a missile team covering the first road halfway in
    const mp = routePoint(ra, ra.len * 0.45);
    const man = squad(w, 'red', ['manpads', 'rifle'], hedgeSpot(w, { x: mp.x + Math.cos(mp.h) * 70, y: mp.y + Math.sin(mp.h) * 70 }, 60, rng), mp.h);
    const ea = routePoint(ra, 30), eb = routePoint(rb, 30);
    const zones = {
      town: { x: v.x, y: v.y, r: Math.max(150, (map.villageRadius || 200) * 0.75), label: 'ASHWELL', kind: 'objective' },
      entryA: { x: ea.x, y: ea.y, r: 0, label: 'COLUMN A', kind: 'enemy' },
      entryB: { x: eb.x, y: eb.y, r: 0, label: 'COLUMN B', kind: 'enemy' },
    };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route: ra, routeB: rb,
      tags: { blue: ids(blue), armour: ids(armour), aa: ids(aa), colA: ids(A.units), colB: ids(Bc.units), manpads: ids(man.units) },
      groups: { a: A.g, b: Bc.g } };
  },
  spawn: {},
  objectives: [
    { id: 'stop', kind: 'primary', text: 'STOP ' + NEED + ' OF THE 10 ARMOURED VEHICLES' },
    { id: 'town', kind: 'primary', text: 'KEEP THE ARMOUR OUT OF ASHWELL', endState: 'done' },
    { id: 'aa', kind: 'secondary', text: 'DESTROY THE SPAAG' },
    { id: 'garrison', kind: 'hidden', text: 'NO LOSSES IN THE GARRISON' },
  ],
  phases: [
    { id: 'intercept', name: 'INTERCEPT', task: (op) => 'MEET THE COLUMNS BEFORE ASHWELL  FIRST IN ' + clock(ETA[0] - op.t), markers: ['entryA', 'entryB', 'town'] },
    { id: 'fight', name: 'FIGHT', task: (op) => 'STOP THE ARMOUR  ' + op.countOut('armour', 'either') + '/10 STOPPED  ' + NEED + ' NEEDED', markers: ['armour', 'town'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. TANK COLUMNS ON TWO ROADS, HEADING FOR ASHWELL. STOP THEM.' }] },
    { id: 'aIn', when: { t: 'onmap', tag: 'colA' }, do: [{ t: 'reveal', tag: 'colA' }, { t: 'radio', from: 'BADGER 1', text: 'TANKS ON THE ROAD, FIVE OF THEM. WE CANNOT HOLD THAT ALONE.' }, { t: 'phase', id: 'fight' }] },
    { id: 'bIn', when: { t: 'onmap', tag: 'colB' }, do: [{ t: 'reveal', tag: 'colB' }, { t: 'radio', from: 'CONTROL', text: 'SECOND COLUMN ON THE OTHER ROAD. SIX VEHICLES.' }] },
    { id: 'half', when: { t: 'out', tag: 'armour', how: 'either', n: 5 }, do: [{ t: 'radio', from: 'BADGER 1', text: 'HALF OF THEM ARE BURNING. KEEP IT UP.' }] },
    { id: 'stopped', when: { t: 'out', tag: 'armour', how: 'either', n: NEED }, do: [{ t: 'objective', id: 'stop', state: 'done' }, { t: 'objective', id: 'town', state: 'done' }, { t: 'radio', from: 'BADGER 1', text: 'THE ATTACK HAS BROKEN UP. ASHWELL HOLDS.' }] },
    { id: 'inTown', when: { t: 'unitsIn', tag: 'armour', zone: 'town', n: 3 }, do: [{ t: 'objective', id: 'town', state: 'failed' }, { t: 'objective', id: 'stop', state: 'failed' }, { t: 'radio', from: 'BADGER 1', text: 'TANKS IN THE VILLAGE. WE ARE PULLING OUT.' }] },
    { id: 'aa', when: { t: 'out', tag: 'aa', n: 1 }, do: [{ t: 'objective', id: 'aa', state: 'done' }] },
    { id: 'garrison', when: { t: 'all', of: [{ t: 'objective', id: 'stop', state: 'done' }, { t: 'not', c: { t: 'out', tag: 'blue', n: 1 } }] }, do: [{ t: 'objective', id: 'garrison', state: 'done' }] },
  ],
  medals(op) { const m = []; if (op.countOut('armour', 'either') === 10) m.push('TANK BREAKER  THE WHOLE COMPANY STOPPED'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones;
    return {
      situation: 'The Federation lead company, ten tanks and IFVs with a SPAAG, is moving on Ashwell down two roads. A coalition platoon, BADGER, holds the village with two IFVs and a rifle squad. It cannot stop tanks on its own.',
      mission: 'Stop at least ' + NEED + ' of the ten armoured vehicles before three of them reach the village. A vehicle counts as stopped if it is immobilised, disarmed or destroyed.',
      threats: 'Confirmed: tanks (125 mm, dangerous to a hovering gunship), IFVs with 30 mm cannon, and one SPAAG with the first column. Suspected: a missile team along the first road.',
      friendly: 'BADGER in Ashwell. FARP ANVIL is behind the village. Rearm there: eight missiles will not be enough for ten vehicles.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'objective', x: z.town.x, y: z.town.y, r: z.town.r, label: '1  ASHWELL' },
        { kind: 'enemyRoute', pts: ctx.route.pts.filter((_, i) => i % 5 === 0).map((p) => ({ x: p.x, y: p.y })), label: 'COLUMN A' },
        { kind: 'enemyRoute', pts: ctx.routeB.pts.filter((_, i) => i % 5 === 0).map((p) => ({ x: p.x, y: p.y })), label: 'COLUMN B' },
        { kind: 'friend', x: z.town.x, y: z.town.y, label: 'BADGER' },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
