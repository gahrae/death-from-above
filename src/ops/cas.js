// @ts-check
// Operation IRON HEDGE (close air support, OPERATIONS 2). A coalition mechanised company attacks Brannock Farm, held by
// a Federation platoon with a mortar team behind it. Phases: recon (find the defences) -> assault (cover the company;
// they mark targets with red smoke) -> counter-attack (Federation armour comes down the road to retake the farm).
import { freeSpot, bearing, roadIn, placeFarp, spawnAtFarp, squad, hedgeSpot, hiddenSpot, ids, edgeOf, inPlay, masked, clock, mainRoad } from './common.js';

/** Brannock Farm: a farm 380-950 m from the village, inside the play area, with a road into it from an edge. */
function pickFarm(map) {
  const v = map.village;
  const c = map.farms.filter((f) => inPlay(map, f, 260)).map((f) => ({ f, d: Math.hypot(f.x - v.x, f.y - v.y) })).filter((o) => o.d > 380 && o.d < 950);
  c.sort((a, b) => Math.abs(a.d - 600) - Math.abs(b.d - 600));
  return c.length ? c[0].f : null;
}

export const CAS = {
  id: 'cas', name: 'IRON HEDGE', type: 'CLOSE AIR SUPPORT', seed: '1', timeLimit: 20 * 60, parTime: 12 * 60,
  labels: { blueVeh: 'HAMMER' },
  blurb: 'A coalition company attacks Brannock Farm. Find the defences, cover the assault, then stop the armour that comes to retake it.',
  preset: 'CLOSE SUPPORT',
  fits(map) { return !!pickFarm(map); },
  setup(w, map) {
    const rng = w.rng.fork('op-cas'), v = map.village, F = pickFarm(map);
    const fx = F.x, fy = F.y, dx = v.x - fx, dy = v.y - fy, dl = Math.hypot(dx, dy) || 1, ux = dx / dl, uy = dy / dl;
    // the company's start line: 600 m from the farm towards the village, spread across the axis, out of sight of it
    const line = { x: fx + ux * 600, y: fy + uy * 600 }, face = bearing(fx - line.x, fy - line.y);
    const farmEyes = [{ x: fx, y: fy, h: 2.5 }, { x: fx + ux * 40, y: fy + uy * 40, h: 2.5 }, { x: fx - uy * 90, y: fy + ux * 90, h: 2.5 }, { x: fx + uy * 90, y: fy - ux * 90, h: 2.5 }];
    const at = (along, across, clear = 6) => hiddenSpot(w, { x: line.x + ux * along - uy * across, y: line.y + uy * along + ux * across }, 45, rng, farmEyes, 2.4, false, clear, 16);
    const veh = [];
    for (const [k, a, c] of [['mbt', -10, 60], ['mbt', 0, -60], ['ifv', 40, 110], ['ifv', 40, -5], ['ifv', 40, -120]]) { const p = at(a, c); veh.push(w.addUnit(k, p.x, p.y, face, { side: 'blue' })); }
    const co = w.ai.addGroup({ side: 'blue', kind: 'column', units: veh, state: 'hold' });
    co.state = 'hold';
    const blue = [...veh];
    for (const [k, c] of [[2, 100], [3, 0], [4, -110]]) {
      veh[k].dismounted = true;
      const p = at(-25, c, 3), sq = squad(w, 'blue', ['mg', 'rpg', 'rifle', 'rifle', 'rifle', 'rifle'], p, face, { parent: co.id });
      blue.push(...sq.units);
    }
    // ---- the farm's defenders: two squads in the yard hedges, an IFV dug in, an MG team on the flank
    const fromF = face + Math.PI, def = [];
    const sq1 = squad(w, 'red', ['mg', 'rpg', 'rifle', 'rifle', 'rifle'], hedgeSpot(w, { x: fx + ux * 35 - uy * 30, y: fy + uy * 35 + ux * 30 }, 30, rng), fromF);
    const sq2 = squad(w, 'red', ['mg', 'rpg', 'rifle', 'rifle', 'rifle'], hedgeSpot(w, { x: fx + ux * 30 + uy * 40, y: fy + uy * 30 - ux * 40 }, 30, rng), fromF);
    const mg = squad(w, 'red', ['mg', 'rifle'], hedgeSpot(w, { x: fx + ux * 60 + uy * 110, y: fy + uy * 60 - ux * 110 }, 40, rng), fromF);
    const sq3 = squad(w, 'red', ['rpg', 'rpg', 'rifle', 'rifle'], hedgeSpot(w, { x: fx + ux * 10, y: fy + uy * 10 }, 25, rng), fromF);
    const ip = freeSpot(w, fx + ux * 15, fy + uy * 15, rng, 30, true, 4), ifv = w.addUnit('ifv', ip.x, ip.y, bearing(line.x - ip.x, line.y - ip.y), { side: 'red' });
    ifv.dismounted = true; w.ai.addGroup({ side: 'red', kind: 'site', units: [ifv] });
    def.push(...sq1.units, ...sq2.units, ...sq3.units, ...mg.units, ifv);
    // ---- the mortar team 450-600 m behind the farm, hidden from the start line; a MANPADS team between
    let mp = null;
    for (let i = 0; i < 30 && !mp; i++) { const d = rng.range(450, 600), a = rng.range(-0.6, 0.6), c = { x: fx - (ux * Math.cos(a) - uy * Math.sin(a)) * d, y: fy - (uy * Math.cos(a) + ux * Math.sin(a)) * d }; if (!inPlay(map, c, 90)) continue; const q = freeSpot(w, c.x, c.y, rng, 30); if (masked(w, q, 1.5, line, 3)) mp = q; }
    if (!mp) mp = freeSpot(w, fx - ux * 450, fy - uy * 450, rng, 60);
    const mor = squad(w, 'red', ['mortar', 'mortar', 'rifle'], mp, face);
    const man = squad(w, 'red', ['manpads', 'rifle'], hedgeSpot(w, { x: fx - ux * 200, y: fy - uy * 200 }, 60, rng), face);
    // ---- the FARP behind the company, the gunship on it; the friendly edge is the one nearest the FARP
    const farp = placeFarp(w, line.x + ux * 520, line.y + uy * 520, w.rng.fork('farp'), [{ x: fx, y: fy, h: 2 }, { x: fx - ux * 200, y: fy - uy * 200, h: 2 }, { x: mp.x, y: mp.y, h: 2 }]);
    const gun = spawnAtFarp(w, farp, line);
    // the counter-attack comes down a road from the far side (spawned in phase 3)
    const route = roadIn(map, F, line) || mainRoad(map, line);
    const zones = {
      farm: { x: fx, y: fy, r: 95, label: 'BRANNOCK FARM', kind: 'objective' },
      line: { x: line.x, y: line.y, r: 0, label: 'HAMMER', kind: 'friend' },
      mortar: { x: mp.x + rng.range(-120, 120), y: mp.y + rng.range(-120, 120), r: 220, label: 'MORTAR (SUSPECTED)', kind: 'suspect' },
    };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route,
      tags: { blue: ids(blue), blueVeh: ids(veh), defenders: ids(def), mortar: ids(mor.units), manpads: ids(man.units), counter: [] },
      groups: { company: co } };
  },
  spawn: {
    counter(w, ctx, op) {
      const kinds = ['mbt', 'ifv', 'mbt', 'ifv', 'mbt'], units = kinds.map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' }));
      const f = ctx.zones.farm;
      w.ai.addGroup({ side: 'red', kind: 'column', units, route: ctx.route, speed: 8, spacing: 32, s0: -10, objective: { x: f.x, y: f.y } });
      ctx.tags.counter = ids(units);
    },
  },
  objectives: [
    { id: 'farm', kind: 'primary', text: 'TAKE BRANNOCK FARM' },
    { id: 'hold', kind: 'primary', text: 'HOLD THE FARM AGAINST THE COUNTER-ATTACK' },
    { id: 'mortar', kind: 'secondary', text: 'SILENCE THE MORTAR' },
    { id: 'novehloss', kind: 'hidden', text: 'NO COALITION VEHICLE LOST' },
  ],
  phases: [
    { id: 'recon', name: 'RECON', task: (op) => 'FIND THE DEFENCES AT BRANNOCK FARM  ' + op.units('defenders').filter((u) => u && op.w.spot.get('blue', u.id)).length + ' FOUND', markers: ['farm', 'defenders'] },
    { id: 'assault', name: 'ASSAULT', task: 'COVER HAMMER  SUPPRESS BRANNOCK FARM', markers: ['farm', 'defenders', 'blueVeh'] },
    { id: 'counter', name: 'COUNTER-ATTACK', task: (op) => 'STOP THE ARMOURED COUNTER-ATTACK  ' + op.countOut('counter', 'stopped') + '/' + op.ctx.tags.counter.length, markers: ['counter', 'farm'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'HAMMER 6', text: 'SABER, HAMMER. WE STEP OFF WHEN YOU HAVE EYES ON THE FARM.' }] },
    { id: 'go', phase: 'recon', when: { t: 'any', of: [{ t: 'spotted', tag: 'defenders', n: 3 }, { t: 'phaseTime', gt: 150 }] },
      do: [{ t: 'radio', from: 'HAMMER 6', text: 'GOOD COPY. MOVING NOW. KEEP THEIR HEADS DOWN.' }, { t: 'orders', group: 'company', assault: 'farm' }, { t: 'phase', id: 'assault' }] },
    { id: 'mark', phase: 'assault', every: 75, when: { t: 'all', of: [{ t: 'phaseTime', gt: 30 }, { t: 'not', c: { t: 'out', tag: 'defenders', frac: 0.85 } }] },
      do: [{ t: 'radio', from: 'HAMMER 2', text: 'TAKING FIRE FROM THE FARM. MARKING WITH RED SMOKE.' }, { t: 'smoke', tag: 'defenders' }] },
    { id: 'mortarFire', when: { t: 'all', of: [{ t: 'time', gt: 200 }, { t: 'objective', id: 'mortar', state: 'active' }] }, do: [{ t: 'radio', from: 'HAMMER 6', text: 'MORTAR FIRE ON US. IT IS BEHIND THE FARM SOMEWHERE.' }] },
    { id: 'taken', phase: 'assault', when: { t: 'zoneHeld', zone: 'farm', side: 'blue', n: 2 },
      do: [{ t: 'objective', id: 'farm', state: 'done' }, { t: 'radio', from: 'HAMMER 6', text: 'FARM IS OURS. ENEMY ARMOUR ON THE ROAD, FIVE VEHICLES. STOP THEM.' }, { t: 'spawn', fn: 'counter' }, { t: 'phase', id: 'counter' }] },
    { id: 'mortarOut', when: { t: 'out', tag: 'mortar', n: 2 }, do: [{ t: 'objective', id: 'mortar', state: 'done' }, { t: 'radio', from: 'HAMMER 6', text: 'MORTAR HAS STOPPED. THANKS.' }] },
    { id: 'stopped', phase: 'counter', when: { t: 'out', tag: 'counter', how: 'stopped' },
      do: [{ t: 'objective', id: 'hold', state: 'done' }, { t: 'radio', from: 'HAMMER 6', text: 'COUNTER-ATTACK IS FINISHED. WE HOLD BRANNOCK.' }] },
    { id: 'retaken', phase: 'counter', when: { t: 'all', of: [{ t: 'phaseTime', gt: 20 }, { t: 'zoneHeld', zone: 'farm', side: 'red', n: 2 }] },
      do: [{ t: 'objective', id: 'hold', state: 'failed' }, { t: 'radio', from: 'HAMMER 6', text: 'WE ARE PUSHED OFF THE FARM. FALLING BACK.' }] },
    { id: 'broken', when: { t: 'losses', gt: 0.6 },
      do: [{ t: 'objective', id: 'farm', state: 'failed' }, { t: 'objective', id: 'hold', state: 'failed' }, { t: 'radio', from: 'HAMMER 6', text: 'TOO MANY CASUALTIES. HAMMER IS COMBAT INEFFECTIVE. PULLING BACK.' }] },
    { id: 'vehOk', when: { t: 'all', of: [{ t: 'objective', id: 'hold', state: 'done' }, { t: 'not', c: { t: 'out', tag: 'blueVeh', n: 1 } }] }, do: [{ t: 'objective', id: 'novehloss', state: 'done' }] },
  ],
  medals(op, r) { const m = []; if (op.objective('hold').state === 'done' && r.loss < 0.1) m.push('GUARDIAN  THE COMPANY TOOK THE FARM ALMOST UNHURT'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones;
    return {
      situation: 'Federation infantry hold Brannock Farm, ' + Math.round(Math.hypot(z.farm.x - map.village.x, z.farm.y - map.village.y) / 10) * 10 + ' m from Ashwell. From its hedges they overlook the road into the village. Coalition company HAMMER (two tanks, three IFVs, three rifle squads) will clear the farm. A Federation armoured reserve is reported further back, and may counter-attack.',
      mission: 'Find the defences and cover HAMMER\'s assault. Then stop any counter-attack until the farm is secure.',
      threats: 'Confirmed: infantry with machine guns and anti-tank rockets in the farm, and one IFV. Suspected: a mortar team behind the farm, and shoulder-launched missiles. Possible: tanks and IFVs on the road from the far side.',
      friendly: 'HAMMER at the start line, call sign HAMMER 6. They mark targets with red smoke. FARP ANVIL is behind them.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'objective', x: z.farm.x, y: z.farm.y, r: z.farm.r, label: '1  BRANNOCK FARM' },
        { kind: 'friend', x: z.line.x, y: z.line.y, label: 'HAMMER' },
        { kind: 'enemy', x: z.farm.x, y: z.farm.y, r: 140, label: 'INFANTRY, IFV' },
        { kind: 'suspect', x: z.mortar.x, y: z.mortar.y, r: z.mortar.r, label: 'MORTAR?' },
        { kind: 'route', pts: [ctx.farp, z.line, z.farm].map((p) => ({ x: p.x, y: p.y })) },
        { kind: 'possible', pts: ctx.route.pts.filter((_, i) => i % 6 === 0).map((p) => ({ x: p.x, y: p.y })), label: 'RESERVE?' },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
