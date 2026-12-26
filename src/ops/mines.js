// @ts-check
// Operation CLOSED DOOR (route denial, OPERATIONS 2). Federation reinforcements come in waves down every road in.
// Phases: mine (lay mines on the roads before the first wave) -> hold (no more than two vehicles may get through to
// the friendly side) -> return. Columns don't stop to fight: they push on and steer round a vehicle that hits a mine.
import { placeFarp, spawnAtFarp, squad, hedgeSpot, ids, edgeOf, clipRoad, driveRoads, clock } from './common.js';
import { makeRoute, routePoint } from '../sim/ai.js';

const SPEED = 7, ETA = [150, 240, 330], ALLOWED = 2;
const WAVES = [['truck', 'ifv', 'truck', 'mbt'], ['ifv', 'truck', 'truck', 'ifv'], ['mbt', 'truck', 'ifv', 'truck']];

/**
 * The routes in: the main road edge to edge, and the other roads from their map-edge ends into the village, joining
 * the main road there towards the friendly end. The friendly end is the main road's end that puts the most other
 * roads' entries on the far side.
 */
function throughRoads(map) {
  const roads = driveRoads(map), main = roads.find((r) => r.kind === 0); if (!main) return null;
  const M = clipRoad(map, main.pts); if (M.length < 20) return null;
  const atEdge = (p) => Math.min(p.x, p.y, map.size - p.x, map.size - p.y) < 60;
  const others = [];
  for (const r of roads) {
    if (r === main) continue;
    const P = clipRoad(map, r.pts); if (P.length < 10) continue;
    const a = atEdge(P[0]), b = atEdge(P[P.length - 1]);
    if (a === b) continue;
    others.push(a ? P : [...P].reverse()); // from the edge inwards
  }
  let best = null;
  for (const rev of [false, true]) {
    const MM = rev ? [...M].reverse() : M, E = MM[0], F = MM[MM.length - 1];
    const ins = others.filter((P) => Math.hypot(P[0].x - E.x, P[0].y - E.y) < Math.hypot(P[0].x - F.x, P[0].y - F.y));
    if (!best || ins.length > best.ins.length) best = { MM, ins };
  }
  const out = [makeRoute(best.MM)];
  for (const P of best.ins.slice(0, 2)) {
    const end = P[P.length - 1]; let ji = 0, jd = Infinity;
    best.MM.forEach((q, i) => { const d = Math.hypot(q.x - end.x, q.y - end.y); if (d < jd) { jd = d; ji = i; } });
    if (jd > 160 || ji > best.MM.length - 10) continue;
    out.push(makeRoute([...P, ...best.MM.slice(ji)]));
  }
  return out.length >= 2 ? out : null;
}

export const MINES = {
  id: 'mines', name: 'CLOSED DOOR', type: 'ROUTE DENIAL', seed: '1', timeLimit: 20 * 60, parTime: 11 * 60,
  preset: 'MINELAYER',
  blurb: 'Federation reinforcements will come down every road across the valley. Mine the roads before they arrive, then hold: no more than two vehicles may get through.',
  fits(map) { return !!throughRoads(map); },
  setup(w, map) {
    const rng = w.rng.fork('op-mines'), Rs = throughRoads(map);
    // ANVIL towards the roads' far ends, pulled in from the edge, hidden from the entries
    const ends = Rs.map((R) => R.pts[R.pts.length - 1]), cx = ends.reduce((s, p) => s + p.x, 0) / ends.length, cy = ends.reduce((s, p) => s + p.y, 0) / ends.length;
    const mx = map.size / 2, my = map.size / 2, dl = Math.hypot(mx - cx, my - cy) || 1;
    const watch = Rs.flatMap((R) => R.pts.filter((_, i) => i % 8 === 0 && R.s[i] < R.len * 0.5).map((p) => ({ x: p.x, y: p.y, h: 3 })));
    const farp = placeFarp(w, cx + (mx - cx) / dl * 320, cy + (my - cy) / dl * 320, w.rng.fork('farp'), watch);
    const gun = spawnAtFarp(w, farp, { x: mx, y: my });
    const cols = [], all = [], zones = {}, tags = {}, groups = {};
    Rs.forEach((R, k) => {
      const units = WAVES[k].map((kd) => w.addUnit(kd, 0, 0, 0, { side: 'red' }));
      groups['c' + k] = w.ai.addGroup({ side: 'red', kind: 'column', units, route: R, speed: SPEED, spacing: 30, s0: -SPEED * ETA[k], exit: true, pushThrough: true, pushSpeed: 9 }); // they drive round a vehicle that hits a mine
      all.push(...units); tags['c' + k] = ids(units);
      const e = routePoint(R, 40), x = routePoint(R, R.len - 40);
      zones['in' + k] = { x: e.x, y: e.y, r: 0, label: 'ROUTE ' + 'ABC'[k], kind: 'enemy' };
      zones['out' + k] = { x: x.x, y: x.y, r: 0, label: 'EXIT ' + 'ABC'[k], kind: 'zone' };
      cols.push(R);
    });
    // a missile team watching the first road a third of the way in
    const mp = routePoint(Rs[0], Rs[0].len * 0.3);
    const man = squad(w, 'red', ['manpads', 'rifle'], hedgeSpot(w, { x: mp.x + Math.cos(mp.h) * 80, y: mp.y + Math.sin(mp.h) * 80 }, 60, rng), mp.h);
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route: Rs[0], routes: cols, tags: { ...tags, all: ids(all), manpads: ids(man.units) }, groups, marks: { waves: Rs.length } };
  },
  spawn: {},
  objectives: [
    { id: 'hold', kind: 'primary', text: 'LET NO MORE THAN ' + ALLOWED + ' VEHICLES THROUGH' },
    { id: 'mines', kind: 'secondary', text: 'STOP 3 VEHICLES WITH MINES' },
    { id: 'shut', kind: 'hidden', text: 'NOTHING GETS THROUGH' },
  ],
  phases: [
    { id: 'mine', name: 'MINE', task: (op) => 'MINE THE ROADS  FIRST WAVE IN ' + clock(ETA[0] - op.t), markers: ['in0', 'in1', 'in2'] },
    { id: 'hold', name: 'HOLD', task: (op) => 'HOLD THE ROADS  ' + op.countEscaped('all') + ' THROUGH  ' + ALLOWED + ' ALLOWED  ' + op.countOut('all', 'stopped') + '/' + op.ctx.tags.all.length + ' STOPPED', markers: ['all', 'out0', 'out1', 'out2'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. REINFORCEMENTS INBOUND ON ALL ROADS. FIRST WAVE IN ' + Math.round(ETA[0] / 60 * 10) / 10 + ' MINUTES. CLOSE THE DOOR.' }] },
    { id: 'w0', when: { t: 'onmap', tag: 'c0' }, do: [{ t: 'reveal', tag: 'c0' }, { t: 'radio', from: 'CONTROL', text: 'FIRST WAVE ON ROUTE A.' }, { t: 'phase', id: 'hold' }] },
    { id: 'w1', when: { t: 'onmap', tag: 'c1' }, do: [{ t: 'reveal', tag: 'c1' }, { t: 'radio', from: 'CONTROL', text: 'SECOND WAVE ON ROUTE B.' }] },
    { id: 'w2', when: { t: 'onmap', tag: 'c2' }, do: [{ t: 'reveal', tag: 'c2' }, { t: 'radio', from: 'CONTROL', text: 'THIRD WAVE ON ROUTE C.' }] },
    { id: 'leak', when: { t: 'escaped', tag: 'all', n: 1 }, do: [{ t: 'radio', from: 'CONTROL', text: 'ONE HAS GOT THROUGH.' }] },
    { id: 'fail', when: { t: 'escaped', tag: 'all', n: ALLOWED + 1 }, do: [{ t: 'objective', id: 'hold', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'TOO MANY ARE THROUGH. THE DOOR IS OPEN.' }] },
    { id: 'held', when: { t: 'all', of: [{ t: 'phase', is: 'hold' }, { t: 'onmap', tag: 'c' + 0 }, { t: 'left', tag: 'all', how: 'stopped' }, { t: 'objective', id: 'hold', state: 'active' }, { t: 'time', gt: ETA[2] + 30 }] }, do: [{ t: 'objective', id: 'hold', state: 'done' }, { t: 'radio', from: 'CONTROL', text: 'ALL ROUTES QUIET. THE DOOR HELD.' }] },
    { id: 'mines', when: { t: 'killsBy', weapon: 'MINE', n: 3 }, do: [{ t: 'objective', id: 'mines', state: 'done' }] },
    { id: 'shut', when: { t: 'all', of: [{ t: 'objective', id: 'hold', state: 'done' }, { t: 'not', c: { t: 'escaped', tag: 'all', n: 1 } }] }, do: [{ t: 'objective', id: 'shut', state: 'done' }] },
  ],
  medals(op) { const m = []; if (op.kills.filter((k) => k.by === 'player' && String(k.weapon).includes('MINE')).length >= 5) m.push('GARDENER  FIVE VEHICLES ON YOUR MINES'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones, marks = [];
    ctx.routes.forEach((R, k) => marks.push({ kind: 'enemyRoute', pts: R.pts.filter((_, i) => i % 6 === 0).map((p) => ({ x: p.x, y: p.y })), label: 'ROUTE ' + 'ABC'[k] }));
    return {
      situation: 'The Federation is bringing reinforcements into the valley along every through road: ' + ctx.routes.length + ' routes, a wave of four vehicles on each, a minute and a half apart. Our line cannot take them all.',
      mission: 'Lay mines on the roads before the first wave arrives, then hold: no more than ' + ALLOWED + ' vehicles may get off the map on our side. The columns will not stop to fight: they drive round a wreck and keep coming, so mine the road in depth.',
      threats: 'Trucks, IFVs with 30 mm cannon, and tanks. Suspected: a missile team on route A.',
      friendly: 'None on the ground. FARP ANVIL is near the roads\' far ends. Rearm mines there.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [...marks, ...ctx.routes.map((R, k) => ({ kind: 'enemy', x: z['in' + k].x, y: z['in' + k].y, label: 'WAVE ' + (k + 1) })), { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' }],
    };
  },
};
