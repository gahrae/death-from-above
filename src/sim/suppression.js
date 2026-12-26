// @ts-check
// Suppression and morale (WEAPONS.md 7). Near misses, blasts and casualties raise a unit's suppression; it decays
// when nothing comes close. Levels: alert -> suppressed (accuracy -50 %, slower reactions) -> pinned (stops firing,
// goes to ground, seeks cover) -> broken (retreats; surrenders if the enemy is on top of it). Morale falls with
// casualties nearby and with time spent pinned, and recovers when quiet. Vehicles go no further than suppressed
// (crew buttoned up). Pure: runs in Node.

export const SUPP = {
  suppressed: 0.25,   // suppression at or above: suppressed
  pinned: 0.55,       // at or above: pinned (soldiers)
  unpin: 0.3,         // pinned soldiers get up again below this
  decay: 0.12,        // per second while under fire
  quietDecay: 0.2,    // per second when nothing has come near for QUIET seconds
  quiet: 3,
  pinnedMorale: 0.03, // morale lost per second pinned
  casualty: 0.18,     // morale lost when a soldier nearby (same squad or within 25 m) is killed
  blast: 0.04,        // morale lost to a close blast (scaled by closeness)
  recover: 0.01,      // morale regained per second when alert and quiet
  breakAt: 0.2,       // morale below this: broken
  rallyAt: 0.6,       // broken soldiers rally above this when left alone
  surrender: 50,      // m: broken soldiers with an enemy ground unit this close give up
};

/** 'alert' | 'suppressed' | 'pinned' | 'broken' */
export function level(u) {
  if (u.broken) return 'broken';
  if (u.pinned) return 'pinned';
  return (u.dmg.suppression || 0) >= SUPP.suppressed ? 'suppressed' : 'alert';
}
/** Aim error multiplier: suppressed fire is half as accurate. */
export function accuracyMult(u) { return level(u) === 'alert' ? 1 : 2; }
/** Reaction time multiplier. */
export function reactionMult(u) { return level(u) === 'alert' ? 1 : 1.7; }
/** Pinned and broken units don't fire. */
export function canFire(u) { const l = level(u); return l === 'alert' || l === 'suppressed'; }
export function morale(u) { return u.morale ?? 1; }

/** Raise suppression (near miss, hit, blast). */
export function addSuppression(u, amount, time) {
  u.dmg.suppression = Math.min(1, (u.dmg.suppression || 0) + amount);
  u.suppT = time;
  if (u.inf) u.alertT = time + 20;
}
export function moraleHit(u, amount) { u.morale = Math.max(-0.5, morale(u) - amount); }

/**
 * Per-tick update for soldiers: decay, pinned hysteresis, morale. Returns a new state reached ('PINNED', 'BROKEN',
 * 'RALLIED') or ''.
 */
export function tickSuppression(u, dt, time) {
  const d = u.dmg, quiet = time - (u.suppT ?? -99) > SUPP.quiet;
  d.suppression = Math.max(0, (d.suppression || 0) - dt * (quiet ? SUPP.quietDecay : SUPP.decay));
  let ev = '';
  if (!u.pinned && !u.broken && d.suppression >= SUPP.pinned) { u.pinned = true; ev = 'PINNED'; }
  else if (u.pinned && d.suppression < SUPP.unpin) u.pinned = false;
  if (u.pinned) moraleHit(u, SUPP.pinnedMorale * dt);
  else if (quiet && !u.broken) u.morale = Math.min(1, morale(u) + SUPP.recover * dt);
  else if (quiet && u.broken) u.morale = morale(u) + SUPP.recover * 0.8 * dt;
  if (!u.broken && morale(u) < SUPP.breakAt) { u.broken = true; u.pinned = false; ev = 'BROKEN'; }
  else if (u.broken && quiet && morale(u) > SUPP.rallyAt) { u.broken = false; u.retreat = null; ev = 'RALLIED'; }
  return ev;
}
