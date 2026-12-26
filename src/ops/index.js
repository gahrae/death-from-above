// @ts-check
// The operations, by id, and starting one on a world.
import { CAS } from './cas.js';
import { CONVOY } from './convoy.js';
import { SEAD } from './sead.js';
import { ARMOUR } from './armour.js';
import { BRIDGE } from './bridge.js';
import { MINES } from './mines.js';
import { CSAR } from './csar.js';
import { Operation } from './runtime.js';

export const OPS = { cas: CAS, convoy: CONVOY, sead: SEAD, armour: ARMOUR, bridge: BRIDGE, mines: MINES, csar: CSAR };
export const OP_ORDER = ['cas', 'convoy', 'sead', 'armour', 'bridge', 'mines', 'csar'];
/** Set up an operation's forces on the world and attach its runtime. Returns the runtime. */
/**
 * The operations were written around Ashwell, the village of region 1. Flown in another region (map.town), every
 * string the operation shows names that village instead: strings in the definition, and what its functions return.
 */
function renamed(def, town) {
  const fix = (s) => s.replace(/ASHWELL/g, town.toUpperCase()).replace(/Ashwell/g, town.charAt(0) + town.slice(1).toLowerCase());
  const deep = (v, depth = 0) => {
    if (typeof v === 'string') return fix(v);
    if (typeof v === 'function') return function (...a) { return deep(v.apply(this, a), depth + 1); };
    if (Array.isArray(v)) return v.map((x) => deep(x, depth + 1));
    if (v && typeof v === 'object' && depth < 8 && Object.getPrototypeOf(v) === Object.prototype) { const o = {}; for (const k in v) o[k] = deep(v[k], depth + 1); return o; }
    return v;
  };
  const out = {}; for (const k in def) out[k] = k === 'setup' || k === 'seed' || k === 'id' ? def[k] : deep(def[k]);
  // setup returns zones with labels
  out.setup = (w, map) => { const ctx = def.setup(w, map); if (ctx.zones) for (const z of Object.values(ctx.zones)) if (z && typeof z.label === 'string') z.label = fix(z.label); return ctx; };
  return out;
}

export function startOperation(id, w, map) {
  let def = OPS[id]; if (!def) throw new Error('no operation ' + id);
  if (map.town && map.town.toUpperCase() !== 'ASHWELL') def = renamed(def, map.town);
  if (!w.structs) w.setStructures(map);
  const ctx = def.setup(w, map);
  const op = new Operation(def, w, ctx);
  w.op = op;
  return op;
}
