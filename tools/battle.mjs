// Headless battle (check M3-4): generate a map, set up the battle, run it for N minutes of game time with the
// gunship hovering behind the coalition line, and print a summary and a state hash. Run twice to compare.
// Usage: node tools/battle.mjs [--seed 1] [--minutes 10] [--scale 1]
import { generateFarmland } from '../src/gen/farmland.js';
import { buildGrids } from '../src/gen/grids.js';
import { Terrain } from '../src/sim/terrain.js';
import { World, idleControls, SIM_HZ } from '../src/sim/world.js';
import { setupBattle } from '../src/sim/scenario.js';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const seed = opt('seed', '1'), minutes = +opt('minutes', '10'), scale = +opt('scale', '1');
const t0 = performance.now();
const map = generateFarmland(seed); map.grids = buildGrids(map);
const terrain = new Terrain({ size: map.size, hcell: map.hcell, heightGrid: map.heightGrid, grids: map.grids });
const w = new World({ seed, terrain });
w.setAnimals(map.objects);
const sc = setupBattle(w, map, { scale });
const tGen = performance.now() - t0;
const ctl = idleControls();
const g = w.player;
const counts = {}, tally = (k) => { counts[k] = (counts[k] || 0) + 1; };
let maxUnits = 0, maxProj = 0, traces = 0;
const t1 = performance.now();
const N = Math.round(minutes * 60 * SIM_HZ);
for (let i = 0; i < N; i++) {
  // the gunship hovers and, every 20 s, releases countermeasures (exercises the missile code)
  ctl.aim = [sc.route.pts[0].x, sc.route.pts[0].y];
  ctl.cm = i % (SIM_HZ * 20) === 0 && i > 0;
  w.step(ctl);
  for (const e of w.events) { if (args.includes('--log') && (e.t === 'gunship' || e.t === 'launch' || e.t === 'player' || (e.t === 'contact' && e.side === 'red' && e.id === 0) || e.t === 'ai')) console.log(w.time.toFixed(1), JSON.stringify(e)); if (e.t === 'result' || e.t === 'gunship' || e.t === 'launch' || e.t === 'contact' || e.t === 'killed' || e.t === 'ai' || e.t === 'player') tally(e.t + ':' + (e.what || e.side || e.kind || '')); }
  w.events.length = 0;
  maxUnits = Math.max(maxUnits, w.units.length); maxProj = Math.max(maxProj, w.projectiles.length);
}
const tRun = performance.now() - t1;
traces = w.los.traces;
const alive = (side) => w.units.filter((u) => u.side === side && !u.dmg.destroyed && !u.surrendered).length;
// state hash: positions, damage, rng
let h = 2166136261 >>> 0;
const mix = (v) => { const s = String(v); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
for (const u of w.units) { mix(u.id); mix(u.x.toFixed(3)); mix(u.y.toFixed(3)); mix(u.dmg.destroyed); mix(u.dmg.suppression.toFixed(4)); }
mix(g ? g.x.toFixed(3) + JSON.stringify(g.dmg.hp) : '-'); mix(w.rng.next());
const out = { seed, minutes, scale, genMs: Math.round(tGen), runMs: Math.round(tRun), msPerSimSecond: +(tRun / (minutes * 60)).toFixed(2),
  units: { maxUnits, now: w.units.length, redAlive: alive('red'), blueAlive: alive('blue') }, maxProjectiles: maxProj, losTraces: traces,
  gunship: g ? { hp: Object.fromEntries(Object.entries(g.dmg.hp).map(([k, v]) => [k, +v.toFixed(2)])), down: g.dmg.down, flares: g.flares } : null,
  events: counts, hash: h.toString(16) };
console.log(JSON.stringify(out, null, 1));
