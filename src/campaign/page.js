// @ts-check
// The campaign in the page: the save in localStorage, what the campaign does to a sortie (difficulty, crew, upgrades,
// airframe, wingman, extra threats), the region's old damage put back on the map, and the outcome gathered at the end.
import { sortieMods, parse, serialise } from './campaign.js';
import { squad, hedgeSpot } from '../ops/common.js';
import { MAT } from '../sim/terrain.js';
import { GS_COMPONENTS } from '../sim/gunshipdmg.js';

export const SAVE_KEY = 'dfa.campaign.v1';
export function loadCamp() { try { const t = localStorage.getItem(SAVE_KEY); return t ? parse(t) : null; } catch { return null; } }
export function saveCamp(s) { try { localStorage.setItem(SAVE_KEY, serialise(s)); } catch (e) { console.warn('campaign save: ' + e); } }
export function clearCamp() { try { localStorage.removeItem(SAVE_KEY); } catch {} }

/** Apply the campaign to a freshly set-up operation. */
export function applySortie(w, g, s) {
  const M = sortieMods(s);
  w.diff = { ...M.diff };
  g.crew = M.crew; g.upg = M.upg; g.spent = {};
  // the airframe: what the ground crew could not fix between operations
  for (const c of GS_COMPONENTS) g.dmg.hp[c] = Math.min(1, 0.4 + 0.6 * M.airframe);
  if (M.wingman) w.addWingman(M.wingman.hp);
  // threats left alone: another missile team in front of the enemy, more escorts
  const red = w.units.filter((u) => u.side === 'red' && !u.offmap && !u.inf);
  const rng = w.rng.fork ? w.rng.fork('camp') : w.rng;
  for (let i = 0; i < M.extraAA && red.length; i++) {
    const c = red[Math.floor(red.length * (i + 0.5) / (M.extraAA + 0.5)) % red.length], dx = g.x - c.x, dy = g.y - c.y, d = Math.hypot(dx, dy) || 1;
    const p = hedgeSpot(w, { x: c.x + dx / d * 260, y: c.y + dy / d * 260 }, 120, rng) || { x: c.x + dx / d * 260, y: c.y + dy / d * 260 };
    squad(w, 'red', ['manpads', 'rifle'], p, Math.atan2(dx, -dy));
  }
  return M;
}

/** Old wrecks and craters from earlier operations in this region. */
export function restoreRegion(w, effects, dmg) {
  if (!dmg) return;
  if (effects) for (const s of dmg.scars || []) effects.decal(s.x, s.y, s.r, s.k ? 1 : 0, 0.85);
  for (const k of dmg.wrecks || []) {
    const u = w.addUnit(k.k, k.x, k.y, k.h || 0, { side: 'red' });
    u.dmg.destroyed = true; u.dmg.structure = 0; u.old = true; u.wreck = { t: -999, burn: 0, cause: 'old', turretToss: null };
  }
}

/** Nudge a wreck off the road it died on (the enemy bulldozed it into the verge). */
function offRoad(w, x, y) {
  const T = w.terrain; if (!T) return { x, y };
  const bad = (px, py) => { const m = T.matAt(px, py); return m === MAT.road || m === MAT.rail || m === MAT.water || m === MAT.building; };
  if (!bad(x, y)) return { x, y };
  for (let r = 3; r <= 14; r += 1.5) for (let a = 0; a < 6.283; a += 0.5) { const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r; if (!bad(px, py) && !bad(x + Math.cos(a) * (r + 3), y + Math.sin(a) * (r + 3))) return { x: px, y: py }; }
  return null;
}

/** The outcome of the operation for applyResult. */
export function collectOutcome(w, op) {
  const g = w.player, R = op.over, kinds = (k) => op.objectives.filter((o) => o.kind === k);
  const down = g.dmg.down === 'crashed' ? 'crashed' : g.dmg.down ? 'landed' : null;
  const hp = GS_COMPONENTS.reduce((a, c) => a + (Math.max(-1, g.dmg.hp[c]) + 1) / 2, 0) / GS_COMPONENTS.length;
  const wrecks = [];
  for (const u of w.units) if (!u.inf && u.dmg.destroyed && !u.old && !u.offmap) { const p = offRoad(w, u.x, u.y); if (p) wrecks.push({ k: u.kind, x: Math.round(p.x), y: Math.round(p.y), h: Math.round(u.heading * 100) / 100 }); }
  const rec = w.structs ? w.structs.record() : { buildings: [], bridges: [] };
  return {
    result: R.result, secondaries: kinds('secondary').filter((o) => o.state === 'done').length, hiddenDone: kinds('hidden').filter((o) => o.state === 'done').length,
    kills: op.kills.filter((k) => k.by === 'player').length, used: { ...(g.spent || {}) }, hp, down,
    damage: { buildings: rec.buildings, bridges: rec.bridges, scars: w.scars.slice(-200), wrecks: wrecks.slice(-30) },
    wingman: w.wing ? (w.wing.down ? 'lost' : { hp: w.wing.hp }) : null,
  };
}
