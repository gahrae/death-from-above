// @ts-check
// Operation QUIET SKY (SEAD, OPERATIONS 2). A Federation air-defence site (search radar, three SAM launchers, a SPAAG)
// closes the corridor a coalition strike package needs. Towed guns and missile teams cover the approach. Phases:
// find (the site is somewhere in the marked area) -> strike (kill the radar before the strike package's go/no-go time).
import { freeSpot, bearing, placeFarp, placeFarpHidden, spawnAtFarp, squad, hedgeSpot, hiddenSpot, ids, edgeOf, inPlay, masked, clock } from './common.js';

const GO_NO_GO = 14 * 60;

/** The site: open fields 380 m or more from the village, at least 300 m in from the edges. */
function siteFor(w, map, rng) {
  let best = null, bs = -Infinity; const v = map.village;
  for (let i = 0; i < 80; i++) {
    const c = { x: rng.range(300, map.size - 300), y: rng.range(300, map.size - 300) };
    if (Math.hypot(c.x - v.x, c.y - v.y) < 380) continue;
    const q = freeSpot(w, c.x, c.y, rng, 40, true, 14);
    let open = 0; for (let k = 0; k < 8; k++) { const b = k * Math.PI / 4; if (w.terrain.matAt(q.x + Math.cos(b) * 40, q.y + Math.sin(b) * 40) === 0) open++; }
    const s = open + rng.next();
    if (s > bs) { bs = s; best = q; }
  }
  return best;
}

export const SEAD = {
  id: 'sead', name: 'QUIET SKY', type: 'SEAD', seed: '3', timeLimit: 18 * 60, parTime: 9 * 60,
  preset: 'ANTI-ARMOUR',
  blurb: 'A search radar and its SAM launchers close the strike corridor. Find the site, stay masked, and kill the radar before the go/no-go time.',
  fits(map) { return true; },
  setup(w, map) {
    const rng = w.rng.fork('op-sead');
    // the site: open ground away from the village; the FARP 900-1300 m away where the site's ground can't see it
    const site = siteFor(w, map, rng);
    const ring = [{ x: site.x, y: site.y, h: 5.5 }];
    for (let k = 0; k < 8; k++) ring.push({ x: site.x + Math.cos(k * Math.PI / 4) * 160, y: site.y + Math.sin(k * Math.PI / 4) * 160, h: 3 });
    const farp = placeFarpHidden(w, w.rng.fork('farp'), ring, site, 900, 1300);
    const toF = bearing(farp.x - site.x, farp.y - site.y);
    // what must not see them at the start: the pad and the ground around it, at NOE and LOW
    const gun = spawnAtFarp(w, farp, site), eyes = [];
    for (const p of [farp, gun]) eyes.push({ x: p.x, y: p.y, h: 6 }, { x: p.x, y: p.y, h: 12 });
    const hid = (c, r, hedge = false, clear = 0) => hiddenSpot(w, c, r, rng, eyes, 3, hedge, clear);
    const radar = w.addUnit('radar', site.x, site.y, rng.range(-3, 3), { side: 'red' });
    const sams = [];
    for (let k = 0; k < 3; k++) {
      const a = toF + (k - 1) * 2.1 + rng.range(-0.25, 0.25), d = rng.range(90, 150);
      const p = hid({ x: site.x + Math.sin(a) * d, y: site.y - Math.cos(a) * d }, 50, false, 8);
      const u = w.addUnit('sam', p.x, p.y, toF + rng.range(-0.5, 0.5), { side: 'red' }); u.link = radar.id; sams.push(u);
    }
    const sp = hid({ x: site.x + Math.sin(toF) * 70, y: site.y - Math.cos(toF) * 70 }, 50, false, 6);
    const spaag = w.addUnit('spaag', sp.x, sp.y, toF, { side: 'red' });
    w.ai.addGroup({ side: 'red', kind: 'site', units: [radar, ...sams, spaag] });
    const guard = squad(w, 'red', ['mg', 'rpg', 'rifle', 'rifle'], hid({ x: site.x + Math.sin(toF + 0.6) * 60, y: site.y - Math.cos(toF + 0.6) * 60 }, 40, true), toF);
    // the outer ring, towards the FARP: two towed guns in a hedge 380-520 m out, missile teams on the flanks
    const dF = Math.hypot(farp.x - site.x, farp.y - site.y), out = Math.min(450, dF * 0.36);
    const along = (d, lat) => ({ x: site.x + Math.sin(toF) * d + Math.cos(toF) * lat, y: site.y - Math.cos(toF) * d + Math.sin(toF) * lat });
    const gp = hid(along(out, rng.range(-80, 80)), 120, true);
    const g1 = w.addUnit('aa_towed', gp.x, gp.y, toF, { side: 'red' });
    const gp2 = hid({ x: gp.x + Math.cos(toF) * 40, y: gp.y + Math.sin(toF) * 40 }, 40);
    const g2 = w.addUnit('aa_towed', gp2.x, gp2.y, toF, { side: 'red' });
    w.ai.addGroup({ side: 'red', kind: 'site', units: [g1, g2] });
    const m1 = squad(w, 'red', ['manpads', 'rifle'], hid(along(out * 0.8, 200), 100, true), toF);
    const m2 = squad(w, 'red', ['manpads', 'rifle'], hid(along(out * 0.8, -200), 100, true), toF);
    // the intelligence picture: a circle that contains the site, not centred on it
    const oa = rng.range(0, Math.PI * 2), od = rng.range(60, 160);
    const zones = { area: { x: site.x + Math.cos(oa) * od, y: site.y + Math.sin(oa) * od, r: 320, label: 'SUSPECTED SAM SITE', kind: 'suspect' } };
    return { gunship: gun, farp, edge: edgeOf(map, farp), zones, site,
      tags: { radar: [radar.id], sams: ids(sams), site: ids([radar, ...sams, spaag]), outer: ids([g1, g2, ...m1.units, ...m2.units]), guns: [g1.id, g2.id], spaag: [spaag.id], guard: ids(guard.units) }, groups: {} };
  },
  spawn: {},
  objectives: [
    { id: 'radar', kind: 'primary', text: 'DESTROY THE SEARCH RADAR' },
    { id: 'sams', kind: 'secondary', text: 'DESTROY THE THREE SAM LAUNCHERS' },
    { id: 'outer', kind: 'hidden', text: 'CLEAR THE OUTER AIR DEFENCES' },
  ],
  phases: [
    { id: 'find', name: 'FIND', task: (op) => 'FIND THE SAM SITE IN THE MARKED AREA  STRIKE IN ' + clock(GO_NO_GO - op.t), markers: ['area', 'guns'] },
    { id: 'strike', name: 'STRIKE', task: (op) => 'DESTROY THE SEARCH RADAR  STRIKE IN ' + clock(GO_NO_GO - op.t), markers: ['radar', 'sams'] },
    { id: 'rtb', name: 'RETURN', task: 'RETURN TO ANVIL OR LEAVE BY THE {edge} EDGE', markers: ['farp'] },
  ],
  triggers: [
    { id: 'brief', when: { t: 'time', gt: 3 }, do: [{ t: 'radio', from: 'CONTROL', text: 'SABER, CONTROL. THE STRIKE PACKAGE GOES IN ' + Math.round(GO_NO_GO / 60) + ' MINUTES IF THE SKY IS QUIET.' }] },
    { id: 'found', phase: 'find', when: { t: 'any', of: [{ t: 'spotted', tag: 'radar' }, { t: 'spotted', tag: 'sams' }] },
      do: [{ t: 'reveal', tag: 'radar' }, { t: 'radio', from: 'CONTROL', text: 'SITE CONFIRMED. KILL THE RADAR AND THE LAUNCHERS ARE BLIND.' }, { t: 'phase', id: 'strike' }] },
    { id: 'radarOut', when: { t: 'out', tag: 'radar' }, do: [{ t: 'objective', id: 'radar', state: 'done' }, { t: 'radio', from: 'CONTROL', text: 'RADAR IS OFF THE AIR. STRIKE PACKAGE IS GO.' }] },
    { id: 'noGo', when: { t: 'all', of: [{ t: 'time', gt: GO_NO_GO }, { t: 'objective', id: 'radar', state: 'active' }] },
      do: [{ t: 'objective', id: 'radar', state: 'failed' }, { t: 'radio', from: 'CONTROL', text: 'NO-GO. THE STRIKE PACKAGE IS TURNING BACK.' }] },
    { id: 'samsOut', when: { t: 'out', tag: 'sams' }, do: [{ t: 'objective', id: 'sams', state: 'done' }] },
    { id: 'outerOut', when: { t: 'out', tag: 'outer' }, do: [{ t: 'objective', id: 'outer', state: 'done' }] },
  ],
  medals(op, r) { const m = []; if (op.objective('radar').state === 'done' && r.hp > 0.98) m.push('SILENT SKY  THE SITE DIED WITHOUT TOUCHING YOU'); return m; },
  briefing(ctx, map) {
    const z = ctx.zones;
    return {
      situation: 'A Federation air-defence site closes the corridor a coalition strike package needs tonight. Signals intelligence puts a search radar and its missile launchers inside the marked area. Its exact position is not known.',
      mission: 'Find the site and destroy the search radar before the go/no-go time. Without the radar the launchers cannot guide. Destroy the launchers if you can.',
      threats: 'Confirmed: a search radar (it will see you whenever you are in its line of sight) and radar-guided SAMs. Flares do not decoy them. Chaff and terrain masking break their track. Suspected: towed AA guns and shoulder-launched missiles on the approaches.',
      friendly: 'None in the area. FARP ANVIL is in the far corner.',
      weather: 'Summer, late afternoon. Light wind, good visibility.',
      marks: [
        { kind: 'suspect', x: z.area.x, y: z.area.y, r: z.area.r, label: 'SAM SITE (SUSPECTED)' },
        { kind: 'threat', x: z.area.x, y: z.area.y, r: 900, label: '' },
        { kind: 'route', pts: [ctx.farp, { x: (ctx.farp.x * 2 + z.area.x) / 3, y: (ctx.farp.y * 2 + z.area.y) / 3 }].map((p) => ({ x: p.x, y: p.y })) },
        { kind: 'farp', x: ctx.farp.x, y: ctx.farp.y, label: 'ANVIL' },
      ],
    };
  },
};
