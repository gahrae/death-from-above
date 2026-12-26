// @ts-check
// Operation runtime (OPERATIONS.md 1): phases, objectives, an event script of plain objects (when -> do), the task
// line and map markers, the exit rules (back to the FARP or off the friendly edge) and the record the debrief
// replays. Pure: runs in Node. The operation files (src/ops/*.js) hold the data and a few named spawners.
import { UNIT_CLASSES } from '../data/units.js';
import { PLAYER_ID } from '../sim/spotting.js';

const OUT_RESULTS = new Set(['DESTROYED', 'BAILED', 'KILLED', 'SURRENDERED', 'FIREPOWER', 'MOBILITY']);
const SAMPLE = 0.5; // s between recorded frames (2 Hz)

/**
 * Is a unit out of the fight? how: 'killed' (destroyed, crew gone, weapons or radar out, soldier dead, broken or
 * surrendered) or 'stopped' (killed, or immobilised: what matters for a convoy).
 */
export function isOut(u, how = 'killed') {
  if (!u) return true;
  const d = u.dmg;
  if (u.inf) return d.dead || u.surrendered || !!u.broken;
  if (d.destroyed || d.bailed) return true;
  const cls = UNIT_CLASSES[u.kind];
  if (how === 'stopped') return d.mobility || (cls.soft && d.firepower);
  if (how === 'either' && (d.mobility || d.firepower)) return true;
  if (cls.radar && !cls.weapons.length) return d.hp.radar <= 0; // a search radar is out when its antenna is
  if (cls.weapons.length && d.firepower) return true;
  return false;
}
/** Grade letters from a score in [0, 1]. */
export function grade(s) { return s >= 0.9 ? 'A' : s >= 0.75 ? 'B' : s >= 0.55 ? 'C' : s >= 0.35 ? 'D' : 'E'; }

export class Operation {
  /**
   * @param {any} def operation definition (src/ops/*.js)
   * @param {any} w world
   * @param {{tags:Record<string, number[]>, zones:Record<string, any>, groups:Record<string, any>, edge:string, farp:any}} ctx from def.setup
   */
  constructor(def, w, ctx) {
    this.def = def; this.w = w; this.ctx = ctx;
    this.t = 0; this.phase = ''; this.phaseT = 0; this.over = null; this.fired = new Map();
    // start 'inactive': not shown or counted until a trigger makes it active (an objective that may never arise)
    this.objectives = def.objectives.map((o) => ({ ...o, state: o.start || (o.kind === 'hidden' ? 'hidden' : 'active'), t: null }));
    this.collapses = []; ctx.marks = ctx.marks || {};
    this.log = []; this.kills = []; this.losses = []; this.frames = []; this.nextSample = 0;
    this.counted = new Set(); this.taskOverride = null; this.edgeT = 0; this.downT = -1;
    this.missilesAtUs = 0; this.missilesDefeated = 0;
    this.blueStart = (ctx.tags.blue || []).length;
    this.setPhase(def.phases[0].id);
  }
  // ------------------------------------------------------------------ queries
  units(tag) { return (this.ctx.tags[tag] || []).map((id) => this.w.unitById(id)); }
  countOut(tag, how) { return this.units(tag).filter((u) => isOut(u, how)).length; }
  countEscaped(tag) { return this.units(tag).filter((u) => u && u.escaped).length; }
  inZone(u, z) { return !!u && !u.offmap && Math.hypot(u.x - z.x, u.y - z.y) <= z.r; }
  /** Units of a side still able to hold ground in a zone (not out, not broken). */
  present(side, z) { let n = 0; for (const u of this.w.units) if (u.side === side && !isOut(u) && this.inZone(u, z)) n++; return n; }
  zoneOf(name) { const z = this.ctx.zones[name]; if (!z) throw new Error('no zone ' + name); return z; }
  objective(id) { return this.objectives.find((o) => o.id === id); }
  primariesResolved() { return this.objectives.filter((o) => o.kind === 'primary' && o.state !== 'inactive').every((o) => o.state === 'done' || o.state === 'failed'); }
  /** Is the gunship settled on a pad (a landing zone when lz, ANVIL otherwise)? */
  onPad(lz) { const g = this.w.player, st = g && g.farp; return !!(st && st.on && (lz ? st.pad && st.pad.lz && (typeof lz !== 'string' || st.pad.name === lz) : !(st.pad && st.pad.lz))); }
  blueLosses() { return this.blueStart ? this.countOut('blue') / this.blueStart : 0; }
  /** Evaluate a condition (plain object). */
  cond(c) {
    const w = this.w, g = w.player;
    switch (c.t) {
      case 'time': return this.t >= c.gt;
      case 'phaseTime': return this.phaseT >= c.gt;
      case 'after': return this.fired.has(c.trigger) && this.t - this.fired.get(c.trigger) >= (c.s || 0);
      case 'phase': return this.phase === c.is;
      case 'out': { const n = this.countOut(c.tag, c.how), all = (this.ctx.tags[c.tag] || []).length; return n >= (c.n ?? (c.frac !== undefined ? Math.ceil(c.frac * all) : all)); }
      case 'left': { const all = (this.ctx.tags[c.tag] || []).length; return all - this.countOut(c.tag, c.how) - this.countEscaped(c.tag) <= (c.n ?? 0); }
      case 'escaped': return this.countEscaped(c.tag) >= c.n;
      case 'onmap': return this.units(c.tag).filter((u) => u && !u.offmap).length >= (c.n || 1);
      case 'zoneHeld': { const z = this.zoneOf(c.zone); return this.present(c.side, z) >= (c.n || 1) && this.present(c.side === 'blue' ? 'red' : 'blue', z) <= (c.enemy || 0); }
      case 'zoneClear': return this.present(c.side, this.zoneOf(c.zone)) <= (c.n || 0);
      case 'playerIn': return !!g && this.inZone(g, this.zoneOf(c.zone));
      case 'unitsIn': { const z = this.zoneOf(c.zone); return this.units(c.tag).filter((u) => u && !isOut(u) && this.inZone(u, z)).length >= (c.n || 1); }
      case 'spotted': return this.units(c.tag).filter((u) => u && w.spot.get('blue', u.id)).length >= (c.n || 1);
      case 'objective': return this.objective(c.id).state === c.state;
      case 'losses': return this.blueLosses() >= c.gt;
      case 'playerDown': return !!g && !!g.dmg.down;
      case 'blocked': { const G = this.ctx.groups[c.group]; return !!G && !!G.cutHalt; }
      case 'past': return this.units(c.tag).filter((u) => u && !isOut(u, 'stopped') && u.s > this.ctx.marks[c.mark]).length >= (c.n || 1);
      case 'near': { const a = this.units(c.tag).filter((u) => u && !isOut(u) && !u.offmap), b = this.units(c.of).filter((u) => u && !isOut(u) && !u.offmap && !u.aboard); return a.some((u) => b.some((v) => Math.hypot(u.x - v.x, u.y - v.y) < c.r)); }
      case 'onLz': return this.onPad(c.lz || true);
      case 'onFarp': return this.onPad(false);
      case 'collapsed': return this.collapses.some((e) => e.kind === c.kind && (c.mark === undefined || e.i === this.ctx.marks[c.mark]));
      case 'killsBy': return this.kills.filter((k) => k.by === 'player' && String(k.weapon).includes(c.weapon)).length >= c.n;
      case 'flag': return !!this.ctx.marks[c.name];
      case 'all': return c.of.every((k) => this.cond(k));
      case 'any': return c.of.some((k) => this.cond(k));
      case 'not': return !this.cond(c.c);
      default: throw new Error('unknown condition ' + c.t);
    }
  }
  // ------------------------------------------------------------------ actions
  act(a) {
    const w = this.w;
    switch (a.t) {
      case 'radio': this.radio(a.text, a.from); break;
      case 'phase': this.setPhase(a.id); break;
      case 'objective': this.setObjective(a.id, a.state); break;
      case 'task': this.taskOverride = a.text || null; break;
      case 'orders': {
        const G = this.ctx.groups[a.group]; if (!G) break;
        if (a.assault) { G.objective = { x: this.zoneOf(a.assault).x, y: this.zoneOf(a.assault).y }; if (G.kind === 'column') { G.state = 'assault'; G.boundT = w.time; G.half = 0; } }
        if (a.move) G.state = 'move';
        if (a.speed) G.speed = a.speed;
        break;
      }
      case 'spawn': this.def.spawn[a.fn](w, this.ctx, this); break;
      case 'smoke': {
        const p = a.zone ? this.zoneOf(a.zone) : this.units(a.tag).find((u) => u && !isOut(u));
        if (p) { w.arm.smokes.push({ x: p.x + w.rng.range(-8, 8), y: p.y + w.rng.range(-8, 8), t0: w.time, r: 3, h: 4, dens: 0, id: w.arm.nextId++, mark: true, col: a.col || [0.72, 0.22, 0.17] }); w.events.push({ t: 'smoke', x: p.x, y: p.y, mark: true }); }
        break;
      }
      case 'reveal': for (const u of this.units(a.tag)) if (u && !u.offmap) w.spot.contact('blue', u.id, u.x, u.y, u.kind, a.cls ?? 1, w.time); break;
      case 'end': this.finish(a.why || 'script'); break;
      default: throw new Error('unknown action ' + a.t);
    }
  }
  radio(text, from) { const s = (from ? from + '  ' : '') + text; this.w.events.push({ t: 'radio', what: s }); this.log.push({ t: this.t, kind: 'radio', text: s }); }
  setPhase(id) {
    const P = this.def.phases.find((p) => p.id === id); if (!P) throw new Error('no phase ' + id);
    this.phase = id; this.phaseT = 0; this.taskOverride = null;
    this.log.push({ t: this.t, kind: 'phase', text: P.name || id });
    this.w.events.push({ t: 'opPhase', id });
  }
  setObjective(id, state) {
    const o = this.objective(id); if (!o || o.state === state || ((o.state === 'done' || o.state === 'failed') && state !== 'active')) return;
    o.state = state; o.t = this.t;
    this.log.push({ t: this.t, kind: 'objective', text: o.text + (state === 'done' ? '  COMPLETE' : state === 'failed' ? '  FAILED' : '') });
    this.w.events.push({ t: 'objective', id, state, text: o.text });
  }
  // ------------------------------------------------------------------ the loop (4 Hz, from World.step)
  step(dt) {
    if (this.over) return;
    const w = this.w, g = w.player;
    this.t += dt; this.phaseT += dt;
    for (const T of this.def.triggers) {
      const once = T.once !== false;
      if (once && this.fired.has(T.id)) continue;
      if (T.every && this.fired.has(T.id) && this.t - this.fired.get(T.id) < T.every) continue;
      if (T.phase && T.phase !== this.phase) continue;
      if (!this.cond(T.when)) continue;
      this.fired.set(T.id, this.t);
      for (const a of T.do) { this.act(a); if (this.over) return; }
    }
    // primaries resolved: head home (unless the script has moved on to its own last phase)
    if (this.primariesResolved() && this.phase !== 'rtb' && this.def.phases.some((p) => p.id === 'rtb') && !(this.def.rtbHold && this.def.rtbHold(this))) {
      const ok = this.objectives.every((o) => o.kind !== 'primary' || o.state === 'done');
      this.setPhase('rtb'); this.radio(ok ? 'GOOD WORK, SABER. RETURN TO ANVIL.' : 'SABER, CONTROL. NOTHING MORE TO DO HERE. RETURN TO ANVIL.', 'CONTROL');
    }
    // exits: back on the FARP with the job done, off the friendly edge (any time), down, or out of time
    if (g) {
      if (this.phase === 'rtb' && this.onPad(false)) return this.finish('landed');
      const S = w.terrain ? w.terrain.size : 1e9, m = 45, e = this.ctx.edge;
      const atEdge = (e === 'w' && g.x < m) || (e === 'e' && g.x > S - m) || (e === 'n' && g.y < m) || (e === 's' && g.y > S - m);
      this.edgeT = atEdge ? this.edgeT + dt : 0;
      if (this.edgeT >= 2) return this.finish('left');
      if (g.dmg.down) { if (this.downT < 0) this.downT = this.t; if (this.t - this.downT > 5) return this.finish('down'); }
    }
    if (this.def.timeLimit && this.t >= this.def.timeLimit) this.finish('time');
    if (this.t >= this.nextSample) { this.sample(); this.nextSample = this.t + SAMPLE; }
  }
  /** Read the world's events since the last look (the page clears the array between frames). */
  scan() { for (const e of this.w.events) if (!e._op) { e._op = 1; this.event(e); } }
  event(e) {
    const w = this.w;
    if (e.t === 'result' && OUT_RESULTS.has(e.what)) {
      const u = w.unitById(e.unit); if (!u || this.counted.has(u.id)) return;
      if (!isOut(u, 'stopped') && e.what !== 'SURRENDERED') return;
      this.counted.add(u.id);
      if (u.side === 'red') {
        const mine = w.time - (u.pHitT ?? -99) < 15;
        this.kills.push({ t: this.t, id: u.id, kind: u.kind, name: UNIT_CLASSES[u.kind].name, what: e.what, x: u.x, y: u.y, by: mine ? 'player' : 'friendly', weapon: mine ? u.pHitW : '', range: mine ? Math.round(u.pHitR || 0) : 0 });
      } else if (u.side === 'blue') this.losses.push({ t: this.t, id: u.id, kind: u.kind, x: u.x, y: u.y });
    } else if (e.t === 'launch' && w.player) this.missilesAtUs++;
    else if ((e.t === 'decoyed' || e.t === 'lost') && !this.counted.has('m' + e.id)) { this.counted.add('m' + e.id); this.missilesDefeated++; }
    else if (e.t === 'collapse') { this.collapses.push({ kind: e.kind, i: e.i, t: this.t }); this.log.push({ t: this.t, kind: 'collapse', text: e.kind === 'bridge' ? 'BRIDGE DOWN' : 'BUILDING LEVELLED' }); }
    else if (e.t === 'escaped') this.log.push({ t: this.t, kind: 'escaped', text: UNIT_CLASSES[w.unitById(e.unit).kind].name + ' ESCAPED' });
  }
  sample() {
    const w = this.w, g = w.player, u = [];
    for (const v of w.units) { if (v.offmap || (v.inf && v.dmg.dead && w.time - v.hitT > 5)) continue; u.push(v.id, Math.round(v.x), Math.round(v.y), (v.side === 'blue' ? 1 : 0) | (isOut(v) ? 2 : 0) | (v.inf ? 4 : 0) | (v.side === 'red' && !w.spot.get('blue', v.id) ? 8 : 0)); }
    this.frames.push({ t: +this.t.toFixed(1), g: g ? [Math.round(g.x), Math.round(g.y)] : null, u });
  }
  // ------------------------------------------------------------------ HUD
  /** The task line: the phase's task (text or a function of the operation), or a scripted override. */
  task() {
    if (this.over) return 'OPERATION OVER';
    if (this.taskOverride) return this.taskOverride;
    const P = this.def.phases.find((p) => p.id === this.phase);
    const t = typeof P.task === 'function' ? P.task(this) : P.task;
    return this.phase === 'rtb' ? t.replace('{edge}', EDGE_NAME[this.ctx.edge]) : t;
  }
  /** Where to go: markers for the current phase (zones as rings, a FARP, or the known units of a tag). */
  markers() {
    const P = this.def.phases.find((p) => p.id === this.phase), out = [];
    for (const m of (P && P.markers) || []) {
      if (m === 'farp' && this.ctx.farp) { out.push({ x: this.ctx.farp.x, y: this.ctx.farp.y, r: 0, label: 'ANVIL', kind: 'farp' }); continue; }
      if (this.ctx.zones[m]) { const z = this.ctx.zones[m]; out.push({ x: z.x, y: z.y, r: z.r, label: z.label, kind: z.kind || 'zone' }); continue; }
      // a tag: its known (spotted) members, or friendlies' centre
      const us = this.units(m).filter((u) => u && !isOut(u) && !u.offmap);
      if (!us.length) continue;
      if (us[0].side === 'blue') { const x = us.reduce((s, u) => s + u.x, 0) / us.length, y = us.reduce((s, u) => s + u.y, 0) / us.length; out.push({ x, y, r: 0, label: (this.def.labels && this.def.labels[m]) || m.toUpperCase(), kind: 'friend' }); }
      else for (const u of us) { const c = this.w.spot.get('blue', u.id); if (c) out.push({ x: c.x, y: c.y, r: 0, label: '', kind: 'target' }); }
    }
    return out;
  }
  // ------------------------------------------------------------------ the end
  finish(why) {
    if (this.over) return;
    for (const o of this.objectives) if (o.state === 'active') this.setObjective(o.id, o.endState || 'failed');
    this.sample();
    this.over = { why, t: this.t, ...this.rate(why) };
    this.log.push({ t: this.t, kind: 'end', text: END_TEXT[why] || why });
    this.w.events.push({ t: 'opEnd', why });
  }
  /** Ratings (DESIGN 11): objectives, friendly losses, collateral, own damage, ammunition efficiency, time. */
  rate(why) {
    const w = this.w, g = w.player, O = this.objectives;
    const prim = O.filter((o) => o.kind === 'primary' && o.state !== 'inactive'), sec = O.filter((o) => o.kind === 'secondary' && o.state !== 'inactive'), hid = O.filter((o) => o.kind === 'hidden');
    const pd = prim.filter((o) => o.state === 'done').length, sd = sec.filter((o) => o.state === 'done').length;
    const loss = this.blueLosses();
    const hp = g ? Object.values(g.dmg.hp).reduce((s, v) => s + Math.max(0, Math.min(1, Number(v))), 0) / Object.keys(g.dmg.hp).length : 0;
    const lost = !!(g && g.dmg.down && g.dmg.down !== 'landing');
    const livestock = w.animals.filter((a) => a.dead).length;
    const levelled = w.structs ? w.structs.buildings.filter((b) => b.down && b.pHit).length : 0;
    let fired = 0, hits = 0; for (const s of Object.values(w.stats.byW)) { fired += s.fired; hits += s.hits; }
    let result = pd === prim.length ? 'SUCCESS' : pd > 0 ? 'MARGINAL' : 'FAILURE';
    if (result === 'SUCCESS' && sd === sec.length && loss < 0.25 && hp > 0.8 && !lost) result = 'DECISIVE';
    if (lost && result !== 'FAILURE') result = result === 'DECISIVE' || result === 'SUCCESS' ? 'MARGINAL' : 'FAILURE';
    if (why === 'left' && !this.primariesResolved()) result = pd > 0 ? 'MARGINAL' : 'FAILURE';
    const eff = fired ? hits / fired : 0, par = this.def.parTime || 900;
    const grades = {
      OBJECTIVES: grade((pd / Math.max(1, prim.length)) * 0.75 + (sd / Math.max(1, sec.length)) * 0.25),
      'FRIENDLY LOSSES': this.blueStart ? grade(1 - loss * 1.6) : '-',
      COLLATERAL: grade(1 - livestock / 12 - levelled / 6),
      'OWN DAMAGE': lost ? 'E' : grade(hp),
      'AMMUNITION': fired ? grade(Math.min(1, eff * 3)) : '-',
      TIME: grade(Math.min(1, par / Math.max(1, this.t))),
    };
    const best = this.kills.filter((k) => k.by === 'player').sort((a, b) => b.range - a.range)[0] || null;
    const medals = [];
    if (this.def.medals) for (const m of this.def.medals(this, { result, loss, hp, lost })) medals.push(m);
    if (best && best.range >= 1500) medals.push('LONG REACH  A KILL AT ' + best.range + ' M');
    if (hp > 0.98 && !lost && pd > 0 && this.kills.some((k) => k.by === 'player')) medals.push('UNTOUCHED  NO DAMAGE TAKEN');
    if (this.missilesDefeated >= 2 && !lost) medals.push('COOL HEAD  ' + this.missilesDefeated + ' MISSILES DEFEATED');
    if (hid.length && hid.every((o) => o.state === 'done')) medals.push('ABOVE AND BEYOND  HIDDEN OBJECTIVE COMPLETE');
    return { result, grades, best, medals, loss, hp, lost, livestock, levelled, byW: JSON.parse(JSON.stringify(w.stats.byW)) };
  }
}
export const EDGE_NAME = { n: 'NORTH', s: 'SOUTH', e: 'EAST', w: 'WEST' };
const END_TEXT = { landed: 'LANDED AT ANVIL', left: 'LEFT THE AREA', down: 'GUNSHIP DOWN', time: 'OUT OF TIME', script: 'OPERATION OVER' };
export { PLAYER_ID };
