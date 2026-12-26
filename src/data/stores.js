// @ts-check
// Pylon stores, rocket warheads and loadouts (WEAPONS.md 3.2-3.4, 9). Masses are in kg and only matter relative to
// each other: they set the weight factor that slows acceleration, climbs and top speed and shortens time on station.
export const STATIONS = 4;
/** Stations 1 and 2 (0-based) are the inboard pair: the cargo hook only fits there. */
export const INBOARD = [1, 2];

// empty: kg of the store itself; per: kg per round/rocket/missile/mine
export const STORES = {
  empty:  { name: 'EMPTY', short: '--', kind: 'empty', n: 0, empty: 0, per: 0 },
  pod7:   { name: 'ROCKET POD 7', short: 'R7', kind: 'rockets', n: 7, empty: 38, per: 11, refill: 1.6 },
  pod19:  { name: 'ROCKET POD 19', short: 'R19', kind: 'rockets', n: 19, empty: 70, per: 11, refill: 1.0 },
  rail4:  { name: 'MISSILE RAIL 4', short: 'M4', kind: 'atgm', n: 4, empty: 45, per: 46, refill: 4 },
  aam2:   { name: 'AIR-TO-AIR 2', short: 'A2', kind: 'aam', n: 2, empty: 30, per: 16, refill: 5 },
  gunpod: { name: 'GUN POD 12.7', short: 'GP', kind: 'gunpod', n: 300, empty: 110, per: 0.16, refill: 0.03 },
  mines:  { name: 'MINE DISPENSER', short: 'MN', kind: 'mines', n: 24, empty: 60, per: 9, refill: 0.5 },
  tank:   { name: 'FUEL TANK', short: 'FT', kind: 'fuel', n: 0, empty: 380, per: 0, fuelS: 16 * 60 },
  hook:   { name: 'CARGO HOOK', short: 'HK', kind: 'cargo', n: 0, empty: 35, per: 0, inboard: true },
};
export const STORE_ORDER = ['empty', 'pod19', 'pod7', 'rail4', 'gunpod', 'mines', 'aam2', 'tank', 'hook'];

// rocket warheads: pen mm, frag (HE fragment radius m, as the cannon's), spall, blast radius against light armour
export const WARHEADS = {
  he:    { name: 'HE', long: 'HE FRAG', pen: 15, frag: 6, spall: 0.5, blast: 3.5, calibre: 70 },
  heat:  { name: 'HEAT', long: 'HEAT MULTIPURPOSE', pen: 300, frag: 2.5, spall: 0.75, blast: 1.5, calibre: 70 },
  flech: { name: 'FLECH', long: 'FLECHETTE', pen: 0, frag: 0, spall: 0, calibre: 70, special: 'flechette' },
  smoke: { name: 'SMOKE', long: 'SMOKE', pen: 0, frag: 0, spall: 0, calibre: 70, special: 'smoke' },
  illum: { name: 'ILLUM', long: 'ILLUMINATION', pen: 0, frag: 0, spall: 0, calibre: 70, special: 'illum' },
  lg:    { name: 'LG HE', long: 'LASER-GUIDED HE', pen: 15, frag: 6, spall: 0.5, blast: 3.5, calibre: 70, guided: true, only: 'pod7' },
};
export const WARHEAD_ORDER = ['he', 'heat', 'flech', 'smoke', 'illum', 'lg'];

export const CANNON_AMMO = { min: 300, max: 600, step: 50, per: 0.8 };
export const FLARES = { min: 30, max: 60, step: 10 };

/** Recommended loadouts (DESIGN 9). */
export const PRESETS = {
  'ANTI-ARMOUR':   { stations: [['pod7', 'heat'], ['rail4'], ['rail4'], ['pod7', 'heat']], ammo: 450, flares: 30 },
  'CLOSE SUPPORT': { stations: [['pod19', 'he'], ['rail4'], ['pod19', 'flech'], ['pod7', 'smoke']], ammo: 600, flares: 40 },
  'ESCORT':        { stations: [['aam2'], ['pod19', 'he'], ['rail4'], ['gunpod']], ammo: 450, flares: 50 },
  'RECON':         { stations: [['empty'], ['tank'], ['rail4'], ['empty']], ammo: 300, flares: 40 },
  'MINELAYER':     { stations: [['mines'], ['rail4'], ['pod19', 'he'], ['mines']], ammo: 450, flares: 40 },
  'RESCUE':        { stations: [['pod19', 'flech'], ['empty'], ['empty'], ['pod19', 'he']], ammo: 600, flares: 50 },
};
export const DEFAULT_PRESET = 'CLOSE SUPPORT';

/** A loadout as stored and edited: {stations:[{store, wh}], ammo, flares}. */
export function presetLoadout(name = DEFAULT_PRESET) {
  const p = PRESETS[name] || PRESETS[DEFAULT_PRESET];
  return { stations: p.stations.map(([store, wh]) => ({ store, wh: wh || (STORES[store].kind === 'rockets' ? 'he' : null) })), ammo: p.ammo, flares: p.flares };
}
/** Is this store allowed on station i, with this warhead? */
export function allowed(i, store, wh) {
  const S = STORES[store]; if (!S) return false;
  if (S.inboard && !INBOARD.includes(i)) return false;
  if (S.kind === 'rockets') { const W = WARHEADS[wh]; if (!W || (W.only && W.only !== store)) return false; }
  return true;
}

const BASE_MASS = 5250;    // airframe, crew, internal fuel, the cannon with no ammunition
/** Mass of a live station ({store, n}) or a loadout station (full). */
export function stationMass(st, full = false) { const S = STORES[st.store]; return S.empty + S.per * (full ? S.n : st.n ?? S.n); }
export function loadoutMass(lo, live = null) {
  let m = BASE_MASS + (live ? live.ammo : lo.ammo) * CANNON_AMMO.per + (live ? live.flares : lo.flares) * 0.6;
  const st = live ? live.stations : lo.stations;
  for (const s of st) m += stationMass(s, !live);
  return m;
}
/**
 * Flight performance from mass: heavier is slower to accelerate and climb, a little slower at the top end, and burns
 * more fuel. Factors are 1 at the cruise mass.
 */
/** The TUNING.gunship figures are written for the default loadout's mass. */
let CRUISE_MASS = 0;
export function massPerf(mass) {
  if (!CRUISE_MASS) CRUISE_MASS = loadoutMass(presetLoadout(DEFAULT_PRESET));
  const r = mass / CRUISE_MASS;
  return { mass, accel: Math.min(1.2, 1 / (r * r)), speed: Math.min(1.06, 1 / Math.pow(r, 0.9)), climb: Math.min(1.25, 1 / (r * r)), burn: Math.max(0.85, r) };
}
/** What a loadout draws from the campaign's scarce stocks: missiles, laser-guided rockets, mines. */
export function stockDemand(lo) {
  const d = { atgm: 0, lg: 0, mines: 0 };
  for (const s of lo.stations) { const S = STORES[s.store]; if (S.kind === 'atgm') d.atgm += S.n; else if (S.kind === 'mines') d.mines += S.n; else if (S.kind === 'rockets' && s.wh === 'lg') d.lg += S.n; }
  return d;
}
/** Endurance (minutes) of a loadout with full fuel. */
export function enduranceMin(lo) {
  const extra = lo.stations.reduce((a, s) => a + (STORES[s.store].fuelS || 0), 0);
  return (42 * 60 + extra) / 60 / massPerf(loadoutMass(lo)).burn;
}
