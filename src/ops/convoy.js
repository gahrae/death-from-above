// @ts-check
// Operation LONG ROAD (convoy interdiction, OPERATIONS 2). A Federation supply convoy (fuel and ammunition) crosses the
// map on the main road with SPAAG and IFV escorts and pushes through any ambush rather than stopping. Phases: ambush
// (pick the spot before it arrives) -> strike (stop enough of it before it leaves by the far edge).
import { freeSpot, bearing, mainRoad, placeFarp, placeFarpHidden, spawnAtFarp, squad, hedgeSpot, hiddenSpot, ids, edgeOf, inPlay, clock } from './common.js';
import { routePoint } from '../sim/ai.js';

const SPEED = 7, SPACING = 30, ETA = 100;
const KINDS = ['spaag', 'ifv', 'tanker', 'truck', 'tanker', 'truck', 'tanker', 'truck', 'ifv', 'spaag'];
const NEED = 4;

export const CONVOY = {
  id: 'convoy', name: 'LONG ROAD', type: 'CONVOY INTERDICTION', seed: '2', timeLimit: 16 * 60, parTime: 8 * 60,
  preset: 'CLOSE SUPPORT',
  blurb: 'A fuel and ammunition convoy with SPAAG escorts crosses on the main road. Choose an ambush point and stop four of its six supply vehicles.',
  fits(map) { const r = map.roads.find((q) => q.kind === 0); return !!r && r.pts.length > 40; },
  setup(w, map) {
    const rng = w.rng.fork('op-convoy'), S = map.size;
    // the FARP in the quarter of the map farthest from the main road's middle; the convoy enters at the far end
    const r0 = map.roads.find((q) => q.kind === 0), mid = r0.pts[r0.pts.length >> 1];
    const corners = [{ x: 260, y: 260 }, { x: S - 260, y: 260 }, { x: 260, y: S - 260 }, { x: S - 260, y: S - 260 }];
    const distRoad = (p) => Math.min(...r0.pts.map((q) => Math.hypot(q.x - p.x, q.y - p.y)));
    corners.sort((a, b) => distRoad(b) - distRoad(a));
    const farp = placeFarpHidden(w, w.rng.fork('farp'), r0.pts.filter((_, i) => i % 6 === 0).map((p) => ({ x: p.x, y: p.y, h: 4.5 })), mid, 350, 1100);
    const route = mainRoad(map, farp);
    const units = KINDS.map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' }));
    const grp = w.ai.addGroup({ side: 'red', kind: 'column', units, route, speed: SPEED, spacing: SPACING, s0: -SPEED * ETA, exit: true, pushThrough: true, pushSpeed: 11 });
    const supply = units.filter((u) => u.kind === 'tanker' || u.kind === 'truck'), aa = units.filter((u) => u.kind === 'spaag');
    // route security: a MANPADS team and an MG team by the road a third of the way along, in hedges
    const p1 = routePoint(route, route.len * 0.38), p2 = routePoint(route, route.len * 0.62);
    const side = (p, d) => ({ x: p.x + Math.cos(p.h) * d, y: p.y + Math.sin(p.h) * d });
    const eyes = [{ x: farp.x, y: farp.y, h: 10 }, { x: farp.x, y: farp.y, h: 30 }];
    const man = squad(w, 'red', ['manpads', 'rifle'], hiddenSpot(w, side(p1, rng.chance(0.5) ? 70 : -70), 60, rng, eyes, 1.6, true), p1.h);
    const mg = squad(w, 'red', ['mg', 'rpg', 'rifle'], hiddenSpot(w, side(p2, rng.chance(0.5) ? 50 : -50), 60, rng, eyes, 1.6, true), p2.h);
    // a bridge on the main road, if there is one: the obvious choke point
    const br = (map.bridges || []).find((b) => b.road === 0 && inPlay(map, b, 150));
    const gun = spawnAtFarp(w, farp, routePoint(route, route.len * 0.5));
    const entry = routePoint(route, 30), exit = routePoint(route, route.len - 30);
    const zones = {
      entry: { x: entry.x, y: entry.y, r: 0, label: 'CONVOY ENTRY', kind: 'enemy' },
      exit: { x: exit.x, y: exit.y, r: 0, label: 'EXIT', kind: 'zone' },
      ...(br ? { bridge: { x: br.x, y: br.y, r: 60, label: 'BRIDGE', kind: 'zone' } } : {}),
    };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route, tags: { convoy: ids(units), supply: ids(supply), aa: ids(aa), security: ids([...man.units, ...mg.units]) }, groups: { convoy: grp } };
  },
  spawn: {},
  objectives: [
    { id: 'stop', kind: 'primary', text: 'STOP ' + NEED + ' OF THE 6 SUPPLY VEHICLES' },
    { id: 'aa', kind: 'secondary', text: 'DESTROY BOTH SPAAG ESCORTS' },
    { id: 'all', kind: 'hidden', text: 'STOP THE WHOLE SUPPLY CONVOY' },
  ],
  phases: [
    { id: 'ambush', name: 'AMBUSH', task: (op) => 'SET UP ON THE MAIN ROAD  CONVOY IN ' + clock(ETA - op.t), markers: ['entry', 'bridge'] },
    { id: 'strike', name: 'STRIKE', task: (op) => 'STOP THE CONVOY  ' + op.countOut('supply', 'stopped') + '/6 STOPPED  ' + NEED + ' NEEDED  ' + op.countEscaped('supply') + ' ESCAPED', markers: ['convoy', 'exit'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. CONVOY ON THE MAIN ROAD, TEN VEHICLES, ESCORTED. ETA ' + Math.round(ETA / 60 * 10) / 10 + ' MINUTES.' }] },
    { id: 'arrive', phase: 'ambush', when: { t: 'onmap', tag: 'convoy' }, do: [{ t: 'reveal', tag: 'convoy' }, { t: 'radio', from: 'CONTROL', text: 'CONVOY IS ON THE MAP. SPAAG LEADING.' }, { t: 'phase', id: 'strike' }] },
    { id: 'push', when: { t: 'out', tag: 'convoy', how: 'stopped', n: 1 }, do: [{ t: 'radio', from: 'CONTROL', text: 'THEY ARE NOT STOPPING. THEY ARE PUSHING THROUGH.' }] },
    { id: 'stopped', when: { t: 'out', tag: 'supply', how: 'stopped', n: NEED }, do: [{ t: 'objective', id: 'stop', state: 'done' }, { t: 'radio', from: 'CONTROL', text: 'THAT IS ENOUGH TO STARVE THE FRONT. GOOD SHOOTING.' }] },
    { id: 'escaped', when: { t: 'escaped', tag: 'supply', n: 7 - NEED }, do: [{ t: 'objective', id: 'stop', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'TOO MANY HAVE GOT THROUGH.' }] },
    { id: 'gone', phase: 'strike', when: { t: 'left', tag: 'supply', how: 'stopped' }, do: [{ t: 'radio', from: 'CONTROL', text: 'THE CONVOY IS GONE OR STOPPED.' }] },
    { id: 'aa', when: { t: 'out', tag: 'aa', n: 2 }, do: [{ t: 'objective', id: 'aa', state: 'done' }] },
    { id: 'all', when: { t: 'out', tag: 'supply', how: 'stopped', n: 6 }, do: [{ t: 'objective', id: 'all', state: 'done' }] },
  ],
  medals(op) { const m = []; if (op.countOut('supply', 'stopped') === 6 && op.countOut('aa') === 2) m.push('ROADBLOCK  NOTHING GOT THROUGH'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones, R = ctx.route;
    return {
      situation: 'A Federation supply convoy is carrying fuel and ammunition to the front on the main road. Three fuel bowsers and three ammunition trucks are escorted by two SPAAGs and two IFVs. The front cannot keep fighting for long without them.',
      mission: 'Ambush the convoy and stop at least ' + NEED + ' of the six supply vehicles before they leave the map. A vehicle counts as stopped if it is immobilised or destroyed.',
      threats: 'Confirmed: two SPAAGs with radar in the convoy. Suspected: shoulder-launched missiles and machine guns along the road. Expect the convoy to drive through an ambush rather than stop.',
      friendly: 'None on the ground. FARP ANVIL is away from the road.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'enemy', x: z.entry.x, y: z.entry.y, label: 'CONVOY ENTRY' },
        { kind: 'enemyRoute', pts: R.pts.filter((_, i) => i % 5 === 0).map((p) => ({ x: p.x, y: p.y })), label: 'CONVOY ROUTE' },
        ...(z.bridge ? [{ kind: 'objective', x: z.bridge.x, y: z.bridge.y, r: 40, label: 'BRIDGE  CHOKE POINT' }] : []),
        { kind: 'suspect', x: routePoint(R, R.len * 0.38).x, y: routePoint(R, R.len * 0.38).y, r: 160, label: 'MANPADS?' },
        { kind: 'suspect', x: routePoint(R, R.len * 0.62).x, y: routePoint(R, R.len * 0.62).y, r: 160, label: 'MG?' },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
