// @ts-check
// The FARP (WEAPONS.md 9): a friendly landing site. Settle on the pad at NOE, slow, with no stick input, and the
// ground crew rearm by station, refuel and repair over time (progress per station; leave whenever you like with a
// partial reload). A changed loadout (L on the pad) swaps the stores first. Pure: runs in Node.
import { STORES, CANNON_AMMO } from '../data/stores.js';
import { GS_COMPONENTS } from './gunshipdmg.js';
import { TUNING } from '../data/tuning.js';

export const FARP = { r: 18, settle: 1.2, maxSpeed: 3, swap: 6, ammoRate: 30, flareRate: 4, fuelRate: 50, repairRate: 0.02, sink: 2.5, skid: 0.7 };

/** Is the gunship over a pad, low and slow enough to settle? */
export function overPad(w, g) {
  for (const f of w.farps || []) if (Math.hypot(g.x - f.x, g.y - f.y) < FARP.r) return f;
  return null;
}

/** Called every tick after the flight step. */
export function stepFarp(w, g, ctl, dt) {
  const f = overPad(w, g), input = Math.hypot(ctl.move[0], ctl.move[1]) > 0.1 || ctl.climb;
  const st = g.farp || (g.farp = { t: 0, on: false, prog: null });
  if (st.on) {
    if (input || g.dmg.down) { // lift off back to NOE
      st.on = false; st.t = 0; g.band = 0; g.altFrom = g.alt; g.altTo = TUNING.gunship.bands[0].alt; g.altT = 0;
      w.events.push({ t: 'farp', what: st.pad && st.pad.lz ? 'lzoff' : 'liftoff' });
      return;
    }
    g.vx = g.vy = 0; g.x += (st.x - g.x) * Math.min(1, dt * 2); g.y += (st.y - g.y) * Math.min(1, dt * 2);
    g.alt = Math.max(FARP.skid, g.alt - FARP.sink * dt); g.altFrom = g.altTo = g.alt; g.altT = 1;
    if (!(st.pad && st.pad.lz)) service(w, g, dt);
    return;
  }
  const ok = f && g.band === 0 && g.altT >= 1 && Math.hypot(g.vx, g.vy) < FARP.maxSpeed && !input && !g.dmg.down;
  st.t = ok ? st.t + dt : 0;
  if (ok && st.t > FARP.settle) { st.on = true; st.x = g.x; st.y = g.y; st.swapT = {}; st.pad = f; w.events.push({ t: 'farp', what: f.lz ? 'lz' : 'landed', pad: f.name }); }
}

/** Rearm, refuel, repair; progress per station for the HUD. */
function service(w, g, dt) {
  const lo = g.loadout, st = g.farp, prog = { stations: [], ammo: 1, flares: 1, fuel: 1, repair: 1 };
  if (lo) lo.stations.forEach((want, i) => {
    const s = g.stations[i], S = STORES[want.store];
    if (s.store !== want.store || s.wh !== (want.wh || null)) { // swap the store: unload, hang the new one
      st.swapT[i] = (st.swapT[i] || 0) + dt;
      prog.stations[i] = Math.min(1, st.swapT[i] / FARP.swap) * 0.3;
      if (st.swapT[i] >= FARP.swap) { s.store = want.store; s.wh = want.wh || null; s.n = 0; st.swapT[i] = 0; }
      return;
    }
    if (S.n > 0 && s.n < S.n) { s.acc = (s.acc || 0) + dt / S.refill; while (s.acc >= 1 && s.n < S.n) { s.n++; s.acc -= 1; } }
    prog.stations[i] = S.n > 0 ? 0.3 + 0.7 * s.n / S.n : 1;
  });
  const ammoMax = lo ? lo.ammo : CANNON_AMMO.max;
  const fill = (key, max, rate) => { st[key] = (st[key] || 0) + rate * dt; while (st[key] >= 1 && g[key] < max) { g[key]++; st[key] -= 1; } if (g[key] >= max) st[key] = 0; };
  fill('ammo', ammoMax, FARP.ammoRate);
  g.ammoMax = ammoMax; prog.ammo = g.ammo / ammoMax;
  const flMax = (lo ? lo.flares : 30) + (g.upg && g.upg.cm ? 20 : 0);
  fill('flares', flMax, FARP.flareRate); fill('chaff', 30, FARP.flareRate);
  prog.flares = Math.min(g.flares / flMax, g.chaff / 30);
  const d = g.dmg, fuelMax = 42 * 60 + (g.stations || []).reduce((a, s) => a + (STORES[s.store].fuelS || 0), 0);
  g.fuelMax = fuelMax;
  if (d.fuel < fuelMax) d.fuel = Math.min(fuelMax, d.fuel + FARP.fuelRate * dt);
  prog.fuel = d.fuel / fuelMax;
  let worst = 1;
  for (const c of GS_COMPONENTS) { if (d.hp[c] < 1) { d.hp[c] = Math.min(1, d.hp[c] + FARP.repairRate * (g.crew ? g.crew.repair : 1) * dt); } worst = Math.min(worst, (d.hp[c] + 1) / 2); }
  d.leak = d.hp.fuel > 0.6 ? 0 : d.leak; d.fire = 0;
  prog.repair = worst;
  const done = prog.stations.every((p) => p >= 0.999) && prog.ammo >= 0.999 && prog.flares >= 0.999 && prog.fuel >= 0.999 && prog.repair >= 0.999;
  if (done && !st.done) w.events.push({ t: 'farp', what: 'complete' });
  st.done = done; st.prog = prog;
}
