// @ts-check
// Operation SHEPHERD (combat search and rescue, OPERATIONS 2). The crew of a downed coalition helicopter is hiding in
// a copse behind enemy lines; Federation search parties close in. Phases: find (fly to the area; the crew pops green
// smoke when they see you) -> pickup (land on the open ground next to them and wait while they run to you) -> home.
import { freeSpot, bearing, placeFarp, spawnAtFarp, squad, hedgeSpot, hiddenSpot, roadsInto, ids, edgeOf, clock } from './common.js';

const STEP = 40, STRIDE = 80;

export const CSAR = {
  id: 'csar', name: 'SHEPHERD', type: 'COMBAT SEARCH AND RESCUE', seed: '2', timeLimit: 18 * 60, parTime: 8 * 60,
  preset: 'RESCUE',
  blurb: 'A downed crew is hiding in enemy ground with search parties closing in. Find them, land, pick them up and bring them home.',
  fits(map) { return true; },
  setup(w, map) {
    const rng = w.rng.fork('op-csar'), S = map.size, M = S / 2;
    const corners = [{ x: 260, y: 260 }, { x: S - 260, y: 260 }, { x: 260, y: S - 260 }, { x: S - 260, y: S - 260 }];
    const c0 = corners[Math.floor(rng.next() * 4)];
    const farp = placeFarp(w, c0.x, c0.y, w.rng.fork('farp'));
    const gun = spawnAtFarp(w, farp, { x: M, y: M });
    // the crew: in a copse or hedge 1000-1250 m from ANVIL towards the far side; the LZ: open ground near them
    const dx = M - farp.x, dy = M - farp.y, dl = Math.hypot(dx, dy) || 1;
    let crewP = null, lz = null;
    for (let i = 0; i < 20 && !lz; i++) {
      const d = rng.range(1000, 1250), a = rng.range(-0.5, 0.5), ca = Math.cos(a), sa = Math.sin(a);
      const ux = (dx * ca - dy * sa) / dl, uy = (dx * sa + dy * ca) / dl;
      const c = { x: Math.max(200, Math.min(S - 200, farp.x + ux * d)), y: Math.max(200, Math.min(S - 200, farp.y + uy * d)) };
      crewP = hedgeSpot(w, c, 80, rng);
      const q = freeSpot(w, crewP.x + rng.range(-90, 90), crewP.y + rng.range(-90, 90), rng, 120, true, 22);
      if (q && Math.hypot(q.x - crewP.x, q.y - crewP.y) < 170) lz = q;
    }
    if (!lz) lz = freeSpot(w, crewP.x, crewP.y, rng, 200, true, 18);
    w.farps.push({ x: lz.x, y: lz.y, name: 'LZ', lz: true });
    const crew = [0, 1].map((k) => { const s = w.addSoldier('blue', 'rifle', crewP.x + k * 1.5, crewP.y + k, 0); s.pose = 'prone'; s.wpn = []; s.crew = true; return s; });
    // search parties: three squads 450-650 m out on the far side, and a vehicle pair on the nearest road
    const away = bearing(crewP.x - farp.x, crewP.y - farp.y), search = [], squads = [];
    for (let k = 0; k < 3; k++) {
      const a = away + (k - 1) * 0.9 + rng.range(-0.2, 0.2), d = rng.range(450, 650);
      const p = freeSpot(w, Math.max(100, Math.min(S - 100, crewP.x + Math.sin(a) * d)), Math.max(100, Math.min(S - 100, crewP.y - Math.cos(a) * d)), rng, 60, true);
      const sq = squad(w, 'red', k === 1 ? ['mg', 'rifle', 'rifle', 'rifle'] : ['rifle', 'rifle', 'rpg', 'rifle'], p, a + Math.PI);
      for (const u of sq.units) u.pose = 'stand';
      squads.push(sq.group); search.push(...sq.units);
    }
    const R = roadsInto(map, crewP, 450)[0];
    if (R) { const units = ['ifv', 'truck'].map((k) => w.addUnit(k, 0, 0, 0, { side: 'red' })); w.ai.addGroup({ side: 'red', kind: 'column', units, route: R, speed: 6, spacing: 30, s0: -6 * 40, objective: { x: crewP.x, y: crewP.y } }); search.push(...units); }
    const man = squad(w, 'red', ['manpads', 'rifle'], hiddenSpot(w, { x: (farp.x + crewP.x) / 2 + rng.range(-150, 150), y: (farp.y + crewP.y) / 2 + rng.range(-150, 150) }, 120, rng, [{ x: farp.x, y: farp.y, h: 8 }], 1.6, true), away + Math.PI);
    const zones = {
      area: { x: crewP.x + rng.range(-120, 120), y: crewP.y + rng.range(-120, 120), r: 260, label: 'CREW (LAST KNOWN)', kind: 'suspect' },
      seen: { x: crewP.x, y: crewP.y, r: 650, label: '', kind: 'zone' },
      crew: { x: crewP.x, y: crewP.y, r: 0, label: 'CREW', kind: 'friend' },
      lz: { x: lz.x, y: lz.y, r: 18, label: 'LZ', kind: 'objective' },
      lzIn: { x: lz.x, y: lz.y, r: 9, label: '', kind: 'zone' },
    };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, route: R, squads, marks: {},
      tags: { crew: ids(crew), search: ids(search), manpads: ids(man.units) }, groups: {} };
  },
  spawn: {
    // the search parties walk towards where the crew went down, a bound at a time
    search(w, ctx, op) {
      const c = ctx.zones.crew, rng = w.rng.fork('search' + Math.round(op.t));
      for (const g of ctx.squads) {
        const us = g.units.filter((u) => !u.dmg.dead && !u.surrendered && !u.broken && !u.pinned); if (!us.length) continue;
        const lx = us.reduce((s, u) => s + u.x, 0) / us.length, ly = us.reduce((s, u) => s + u.y, 0) / us.length, d = Math.hypot(c.x - lx, c.y - ly);
        if (d < 15) continue;
        const k = Math.min(1, STRIDE / d), tx = lx + (c.x - lx) * k + rng.range(-20, 20), ty = ly + (c.y - ly) * k + rng.range(-20, 20);
        us.forEach((u, i) => { u.pose = 'stand'; u.move = { x: tx + Math.cos(i * 2.4) * 4, y: ty + Math.sin(i * 2.4) * 4, v: 2.4 }; });
      }
    },
    // the crew run to the gunship on the LZ
    come(w, ctx) { const z = ctx.zones.lz; for (const id of ctx.tags.crew) { const u = w.unitById(id); if (u && !u.dmg.dead) { u.pose = 'stand'; u.move = { x: z.x, y: z.y, v: 3.4 }; } } },
    board(w, ctx) { for (const id of ctx.tags.crew) { const u = w.unitById(id); if (u && !u.dmg.dead) { u.aboard = true; u.offmap = true; u.move = null; } } w.player.passengers = ctx.tags.crew.length; },
    captured(w, ctx) { for (const id of ctx.tags.crew) { const u = w.unitById(id); if (u && !u.dmg.dead && !u.aboard) u.surrendered = true; } },
  },
  objectives: [
    { id: 'pickup', kind: 'primary', text: 'PICK UP THE DOWNED CREW' },
    { id: 'home', kind: 'primary', text: 'BRING THEM HOME TO ANVIL' },
    { id: 'search', kind: 'secondary', text: 'DRIVE OFF THE SEARCH PARTIES' },
    { id: 'quick', kind: 'hidden', text: 'CREW ABOARD IN UNDER FOUR MINUTES' },
  ],
  phases: [
    { id: 'find', name: 'FIND', task: 'FIND THE CREW  WATCH FOR GREEN SMOKE', markers: ['area'] },
    { id: 'pickup', name: 'PICKUP', task: (op) => op.onPad('LZ') ? 'HOLD ON THE GROUND  CREW COMING' : 'LAND AT THE LZ BY THE GREEN SMOKE', markers: ['lz', 'crew'] },
    { id: 'rtb', name: 'HOME', task: 'BRING THE CREW HOME  LAND AT ANVIL', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. TWO CREW DOWN IN ENEMY GROUND. SEARCH PARTIES ARE OUT. GO GET THEM.' }] },
    { id: 'search', every: STEP, once: false, when: { t: 'all', of: [{ t: 'time', gt: 20 }, { t: 'objective', id: 'pickup', state: 'active' }] }, do: [{ t: 'spawn', fn: 'search' }] },
    { id: 'smoke', when: { t: 'playerIn', zone: 'seen' }, do: [{ t: 'smoke', zone: 'crew', col: [0.3, 0.62, 0.28] }, { t: 'radio', from: 'DUSTER 2', text: 'WE SEE YOU. POPPING GREEN SMOKE. OPEN FIELD NEXT TO US.' }, { t: 'phase', id: 'pickup' }] },
    { id: 'resmoke', every: 60, once: false, phase: 'pickup', when: { t: 'objective', id: 'pickup', state: 'active' }, do: [{ t: 'smoke', zone: 'crew', col: [0.3, 0.62, 0.28] }] },
    { id: 'landed', every: 3, once: false, when: { t: 'all', of: [{ t: 'onLz', lz: 'LZ' }, { t: 'objective', id: 'pickup', state: 'active' }] }, do: [{ t: 'spawn', fn: 'come' }] },
    { id: 'shout', when: { t: 'onLz', lz: 'LZ' }, do: [{ t: 'radio', from: 'DUSTER 2', text: 'COMING TO YOU. HOLD THERE.' }] },
    { id: 'board', when: { t: 'all', of: [{ t: 'onLz', lz: 'LZ' }, { t: 'objective', id: 'pickup', state: 'active' }, { t: 'unitsIn', tag: 'crew', zone: 'lzIn', n: 1 }] }, do: [{ t: 'spawn', fn: 'board' }, { t: 'objective', id: 'pickup', state: 'done' }, { t: 'radio', from: 'DUSTER 2', text: 'WE ARE ON. GO, GO.' }, { t: 'phase', id: 'rtb' }] },
    { id: 'quick', when: { t: 'all', of: [{ t: 'objective', id: 'pickup', state: 'done' }, { t: 'not', c: { t: 'time', gt: 240 } }] }, do: [{ t: 'objective', id: 'quick', state: 'done' }] },
    { id: 'caught', when: { t: 'all', of: [{ t: 'objective', id: 'pickup', state: 'active' }, { t: 'near', tag: 'search', of: 'crew', r: 25 }] }, do: [{ t: 'spawn', fn: 'captured' }, { t: 'objective', id: 'pickup', state: 'failed' }, { t: 'objective', id: 'home', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'THEY HAVE THE CREW. WE ARE TOO LATE.' }] },
    { id: 'killed', when: { t: 'all', of: [{ t: 'objective', id: 'pickup', state: 'active' }, { t: 'out', tag: 'crew', n: 2 }] }, do: [{ t: 'objective', id: 'pickup', state: 'failed' }, { t: 'objective', id: 'home', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'WE HAVE LOST THE CREW.' }] },
    { id: 'home', when: { t: 'all', of: [{ t: 'objective', id: 'pickup', state: 'done' }, { t: 'onFarp' }] }, do: [{ t: 'objective', id: 'home', state: 'done' }, { t: 'radio', from: 'DUSTER 2', text: 'THANKS FOR THE LIFT, SABER.' }] },
    { id: 'drove', when: { t: 'out', tag: 'search', frac: 0.6 }, do: [{ t: 'objective', id: 'search', state: 'done' }] },
  ],
  medals(op) { const m = []; if (op.objective('home').state === 'done' && op.t < 300) m.push('SHEPHERD  CREW HOME IN UNDER FIVE MINUTES'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones;
    return {
      situation: 'A coalition helicopter, DUSTER 2, went down in Federation ground this morning. Its two crew are alive and hiding near the crash, last heard from the marked area. Federation infantry and a vehicle pair are searching for them.',
      mission: 'Find the crew, land next to them and wait on the ground while they run to you (land on the open field at the LZ: settle low and slow). Then bring them home to ANVIL.',
      threats: 'Search parties: three infantry squads, an IFV and a truck. Suspected: a missile team between ANVIL and the crew. On the ground you are a sitting target: clear the area first.',
      friendly: 'DUSTER 2 crew (two, unarmed except pistols). They pop green smoke when they see you.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'suspect', x: z.area.x, y: z.area.y, r: z.area.r, label: 'CREW (LAST KNOWN)' },
        { kind: 'enemy', x: z.area.x, y: z.area.y, r: 650, label: 'SEARCH PARTIES' },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
