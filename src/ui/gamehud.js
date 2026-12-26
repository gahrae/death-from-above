// @ts-check
// The in-flight HUD: aim reticle, cannon pipper (predicted impact, dispersion), lock and lead, range and time of
// flight, weapon panel, airframe panel (placeholder until M3's damage), flight readouts, short hit-result tags.
import { TUNING } from '../data/tuning.js';
import { UNIT_CLASSES } from '../data/units.js';
import { hexRgb } from './hud.js';
import { GS_COMPONENTS, GS_LABEL, compState } from '../sim/gunshipdmg.js';
import { PLAYER_ID } from '../sim/spotting.js';
import { STORES, WARHEADS } from '../data/stores.js';
import { SALVOS, MINE } from '../sim/armament.js';

const C = TUNING.cannon, GS = TUNING.gunship;
const WARN = [0.886, 0.333, 0.247, 1];

/**
 * @param {import('./hud.js').HudRenderer} H
 * @param {{world:any, toScreen:(x:number,y:number)=>number[], scale:number, w:number, h:number, dpr:number,
 *          mouse:number[], colour:string, impact:any, lead:any, fps?:number, task?:string, assist:string, messages?:any[]}} s
 */
export function drawGameHud(H, s) {
  const { world, toScreen, w, h, dpr } = s, g = world.player; if (!g) return;
  const base = hexRgb(s.colour), col = [base[0], base[1], base[2], 1], dim = [base[0], base[1], base[2], 0.6];
  const fs = 14 * dpr, fsS = 12 * dpr, lw = 1.4 * dpr;
  const [mx, my] = s.mouse;
  // ---- aim reticle at the cursor: four ticks around a gap and a dot
  const r0 = 7 * dpr, r1 = 15 * dpr;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) H.line(mx + dx * r0, my + dy * r0, mx + dx * r1, my + dy * r1, col, lw);
  H.line(mx - 0.8 * dpr, my, mx + 0.8 * dpr, my, col, 2 * dpr);
  // ---- range and time of flight next to the reticle
  const ax = s.world.player._aim ? s.world.player._aim[0] : mx, ay = s.world.player._aim ? s.world.player._aim[1] : my;
  const range = Math.hypot(ax - g.x, ay - g.y);
  const imp = s.impact;
  const rTxt = Math.round(range) + (range > C.maxRange ? ' MAX' : '');
  H.text(rTxt, mx + 20 * dpr, my - 8 * dpr, fs, range > C.maxRange ? WARN : col);
  if (imp) H.text(imp.t.toFixed(1) + 'S', mx + 20 * dpr, my + 8 * dpr, fsS, dim);
  // ---- pipper: where rounds fired now land, with the dispersion circle at that range
  if (imp && s.assist !== 'off') {
    const [px, py] = toScreen(imp.x, imp.y);
    const dist = Math.hypot(imp.x - g.x, imp.y - g.y, imp.z - (world.groundAt(g.x, g.y) + g.alt));
    const rad = Math.max(5 * dpr, world.dispersion(g) / 1000 * dist * 0.5 * s.scale);
    H.circle(px, py, rad, g.turretLimit ? WARN : col, lw);
    H.line(px - 1, py, px + 1, py, g.turretLimit ? WARN : col, 2.2 * dpr);
    if (g.turretLimit) H.text('LIMIT', px, py + rad + 10 * dpr, fsS, WARN, 'center');
  }
  // ---- lock: corner brackets on the target, lead diamond where to put the reticle
  const lu = g.lock >= 0 ? world.unitById(g.lock) : null;
  if (lu) {
    const cls = UNIT_CLASSES[lu.kind], [ux, uy] = toScreen(lu.x, lu.y), b = Math.max(14 * dpr, cls.box.L * 0.6 * s.scale), k = b * 0.35;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { H.line(ux + sx * b, uy + sy * b, ux + sx * (b - k), uy + sy * b, col, lw); H.line(ux + sx * b, uy + sy * b, ux + sx * b, uy + sy * (b - k), col, lw); }
    H.text(cls.name + ' ' + Math.round(Math.hypot(lu.x - g.x, lu.y - g.y)), ux + b + 6 * dpr, uy - b + 4 * dpr, fsS, col);
    if (s.lead && s.assist === 'full') {
      const [lx, ly] = toScreen(s.lead.x, s.lead.y), d = 6 * dpr;
      H.poly([[lx, ly - d], [lx + d, ly], [lx, ly + d], [lx - d, ly]], col, lw, true);
      const len = Math.hypot(lx - ux, ly - uy);
      if (len > b + d) { const tx = (lx - ux) / len, ty = (ly - uy) / len; H.line(ux + tx * b, uy + ty * b, lx - tx * d, ly - ty * d, dim, 1 * dpr); }
    }
  }
  // ---- hit results: a short tag by the unit (fades over 1.5 s)
  for (const u of world.units) {
    const age = world.time - (u.pHitT ?? -9); if (age > 1.6 || !u.lastResult) continue;
    const [ux, uy] = toScreen(u.x, u.y), a = 1 - Math.max(0, (age - 0.9) / 0.7);
    const bad = u.lastResult === 'NO PEN';
    H.text(u.lastResult, ux, uy - 22 * dpr - age * 6 * dpr, fsS, [col[0], col[1], col[2], a * (bad ? 0.75 : 1)], 'center');
  }
  // ---- contacts: what the coalition net knows. Seen: small corner marks; remembered: a dim diamond at the last fix
  const known = world.spot ? world.spot.table('blue') : new Map();
  for (const c of known.values()) {
    if (c.id === PLAYER_ID || c.wreck) continue;
    const [ux, uy] = toScreen(c.x, c.y); if (ux < -20 || uy < -20 || ux > w + 20 || uy > h + 20) continue;
    const inf = c.kind === 'soldier', b = (inf ? 6 : 11) * dpr, k = b * 0.45;
    if (c.seen) {
      const cc = [WARN[0], WARN[1], WARN[2], inf ? 0.5 : 0.7];
      for (const [sx, sy] of [[-1, -1], [1, 1]]) { H.line(ux + sx * b, uy + sy * b, ux + sx * (b - k), uy + sy * b, cc, 1 * dpr); H.line(ux + sx * b, uy + sy * b, ux + sx * b, uy + sy * (b - k), cc, 1 * dpr); }
      if (Math.hypot(ux - mx, uy - my) < 60 * dpr && !inf) H.text(c.cls >= 2 ? UNIT_CLASSES[c.kind].name : c.cls >= 1 ? (UNIT_CLASSES[c.kind].tracked ? 'TRACKED' : 'WHEELED') : 'VEHICLE', ux + b + 4 * dpr, uy - b, fsS * 0.9, cc);
    } else {
      const age = world.time - c.lastT, a = Math.max(0.15, 0.55 - age / 120), d = 5 * dpr;
      H.poly([[ux, uy - d], [ux + d, uy], [ux, uy + d], [ux - d, uy]], [col[0], col[1], col[2], a], 1 * dpr, true);
    }
  }
  // ---- off-screen contacts: ticks at the screen edge (only what has been spotted)
  for (const c of known.values()) {
    if (c.id === PLAYER_ID || c.wreck || !c.seen) continue;
    const [ux, uy] = toScreen(c.x, c.y);
    if (ux > 0 && uy > 0 && ux < w && uy < h) continue;
    const cx = w / 2, cy = h / 2, dx = ux - cx, dy = uy - cy, m = 18 * dpr;
    const t = Math.min((cx - m) / Math.abs(dx || 1e-6), (cy - m) / Math.abs(dy || 1e-6));
    const ex = cx + dx * t, ey = cy + dy * t, l = Math.hypot(dx, dy), nx = dx / l, ny = dy / l;
    H.poly([[ex + nx * 7 * dpr, ey + ny * 7 * dpr], [ex - ny * 5 * dpr, ey + nx * 5 * dpr], [ex + ny * 5 * dpr, ey - nx * 5 * dpr]], [WARN[0], WARN[1], WARN[2], 0.85], lw, true);
  }
  // ---- ownship: four small ticks around the gunship when zoomed out (it is small and dark at NOE)
  if (s.scale < 6) { const [ox, oy] = toScreen(g.x, g.y), q = 24 * dpr, t = 6 * dpr; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) H.line(ox + dx * q, oy + dy * q, ox + dx * (q + t), oy + dy * (q + t), dim, 1.2 * dpr); }
  // ---- RWR: a ring around the gunship. Radar search: short dim tick; track: long bright tick; missile: flashing wedge
  const [gx, gy] = toScreen(g.x, g.y), rr = 64 * dpr, flash = Math.floor(world.time * 6) % 2 === 0;
  let warn = '';
  if (world.units.some((u) => u.radarSearch || u.radarTrack) || (world.missiles && world.missiles.list.length)) H.circle(gx, gy, rr, [col[0], col[1], col[2], 0.25], 1 * dpr, 48);
  for (const u of world.units) {
    if (!u.radarSearch && !u.radarTrack) continue;
    const a = Math.atan2(u.y - g.y, u.x - g.x), cx = Math.cos(a), cy = Math.sin(a);
    const L = u.radarTrack ? 16 * dpr : 7 * dpr;
    H.line(gx + cx * rr, gy + cy * rr, gx + cx * (rr + L), gy + cy * (rr + L), u.radarTrack ? WARN : dim, (u.radarTrack ? 2.4 : 1.4) * dpr);
    if (u.radarTrack) warn = warn || 'RADAR TRACK';
  }
  if (world.missiles) for (const m of world.missiles.list) {
    if (m.target !== 'player') continue;
    const a = Math.atan2(m.y - g.y, m.x - g.x), cx = Math.cos(a), cy = Math.sin(a), r1 = rr + 4 * dpr, r2 = rr + 22 * dpr, sp = 0.12;
    if (flash) H.poly([[gx + cx * r1, gy + cy * r1], [gx + Math.cos(a + sp) * r2, gy + Math.sin(a + sp) * r2], [gx + Math.cos(a - sp) * r2, gy + Math.sin(a - sp) * r2]], WARN, lw, true);
    warn = 'MISSILE';
  }
  const d = g.dmg;
  if (d) {
    if (d.down === 'crashed') warn = 'CRASHED'; else if (d.down === 'landed') warn = 'LANDED'; else if (d.down) warn = d.down === 'pilot' ? 'PILOT DOWN' : 'AUTOROTATION';
    else if (d.fire > 0) warn = warn || 'FIRE ' + GS_LABEL[d.fireEngine];
  }
  if (warn && (flash || warn === 'RADAR TRACK' || warn === 'CRASHED' || warn === 'LANDED')) H.text(warn, w / 2, h * 0.2, 22 * dpr, WARN, 'center');
  // recent damage messages (left, under the task line)
  if (s.messages) s.messages.forEach((m, i) => { const a = Math.max(0, 1 - (world.time - m.t - 4) / 2); if (a > 0) H.text(m.text, 18 * dpr, 46 * dpr + i * 16 * dpr, fsS, m.warn ? [WARN[0], WARN[1], WARN[2], a] : [col[0], col[1], col[2], a]); });
  // ---- flight readouts (top centre): altitude band ladder, speed, heading
  const band = GS.bands[g.band].name;
  const cxTop = w / 2, yTop = 22 * dpr;
  let x = cxTop - 120 * dpr;
  for (let i = 0; i < 3; i++) {
    const on = g.band === i, name = GS.bands[i].name;
    const tw = H.text(name, x, yTop, fs, on ? col : dim);
    if (on) H.line(x, yTop + 10 * dpr, x + tw, yTop + 10 * dpr, col, lw);
    x += tw + 12 * dpr;
  }
  if (g.altT < 1) H.text(g.altTo > g.altFrom ? '▲' : '▼', x - 4 * dpr, yTop, fs, col);
  H.text(Math.round(g.alt) + 'M', cxTop - 120 * dpr, yTop + 22 * dpr, fsS, dim);
  const spd = Math.hypot(g.vx, g.vy);
  H.text('SPD ' + String(Math.round(spd)).padStart(2, ' '), cxTop + 60 * dpr, yTop, fs, col);
  let hdg = Math.round(g.heading * 180 / Math.PI); if (hdg < 0) hdg += 360;
  H.text('HDG ' + String(hdg).padStart(3, '0'), cxTop + 60 * dpr, yTop + 22 * dpr, fsS, dim);
  // ---- task line (top left) and where it points: markers on the map, the first one also off screen
  if (s.task) H.text(s.task, 18 * dpr, yTop, fs, col);
  if (s.markers) s.markers.forEach((m, i) => {
    const [mx2, my2] = toScreen(m.x, m.y), R = m.r * s.scale, on = mx2 > -R && my2 > -R && mx2 < w + R && my2 < h + R;
    const mc = m.kind === 'suspect' ? [WARN[0], WARN[1], WARN[2], 0.8] : m.kind === 'friend' ? [0.47, 0.66, 0.85, 0.9] : col;
    if (on) {
      if (m.kind === 'farp') return; // drawn with the pad
      if (R > 12 * dpr) { H.circle(mx2, my2, R, [mc[0], mc[1], mc[2], 0.55], (m.kind === 'suspect' ? 1.2 : 1.6) * dpr, 64); if (m.label) H.text(m.label, mx2, my2 - R - 6 * dpr, fsS, mc, 'center'); }
      else if (m.kind === 'target') { const q = 9 * dpr; H.poly([[mx2, my2 - q - 16 * dpr], [mx2 + 6 * dpr, my2 - q - 26 * dpr], [mx2 - 6 * dpr, my2 - q - 26 * dpr]], mc, 1.4 * dpr, true); }
      else if (m.kind === 'friend') { H.rect(mx2 - 9 * dpr, my2 - 6 * dpr, 18 * dpr, 12 * dpr, mc, 1.4 * dpr); H.text(m.label, mx2 + 13 * dpr, my2 + 4 * dpr, fsS * 0.9, mc); }
      else { H.circle(mx2, my2, 9 * dpr, mc, 1.6 * dpr, 20); if (m.label) H.text(m.label, mx2, my2 - 14 * dpr, fsS, mc, 'center'); }
    } else if (i === 0 || (m.kind === 'target' && i < 3)) {
      const cx = w / 2, cy = h / 2, dx = mx2 - cx, dy = my2 - cy, mm = 44 * dpr, t = Math.min((cx - mm) / Math.abs(dx || 1e-6), (cy - mm) / Math.abs(dy || 1e-6));
      const ex = cx + dx * t, ey = cy + dy * t, l = Math.hypot(dx, dy), nx = dx / l, ny = dy / l, a = 11 * dpr;
      H.poly([[ex + nx * a, ey + ny * a], [ex - ny * a * 0.6, ey + nx * a * 0.6], [ex + ny * a * 0.6, ey - nx * a * 0.6]], mc, 1.6 * dpr, true);
      if (i === 0) H.text((m.label ? m.label + '  ' : '') + (Math.hypot(m.x - g.x, m.y - g.y) / 1000).toFixed(1) + 'K', ex - nx * 22 * dpr, ey - ny * 22 * dpr + 4 * dpr, fsS, mc, nx > 0.5 ? 'right' : nx < -0.5 ? 'left' : 'center');
    }
  });
  // ---- weapon panel (bottom left): the selected weapon, its count and mode; the stations below
  const px0 = 18 * dpr, py0 = h - 96 * dpr, pw = 230 * dpr, A = world.arm, sel = g.weapon || 0;
  H.line(px0, py0, px0 + pw, py0, dim, 1 * dpr);
  let title = '', count = 0, sub = '', low = false;
  if (sel === 0) { title = '1 GUN ' + C.name + ' ' + C.round; count = Math.floor(g.ammo); const b = C.bursts[g.burstIdx]; sub = 'BURST ' + (b || 'FREE'); low = g.ammo < 50; }
  else if (sel === 1) { const wh = g.rkWh; title = '2 ROCKETS ' + (wh ? WARHEADS[wh].long : 'NONE'); count = A.count(g, 'rockets', wh); sub = 'SALVO ' + SALVOS[g.salvoIdx] + (A.rocketWarheads(g).length > 1 ? '  2: NEXT' : ''); low = count === 0; }
  else if (sel === 2) { title = '3 MISSILES LASER'; count = A.count(g, 'atgm'); const st = A.atgmStatus(g); sub = st; low = st !== 'IN RANGE'; }
  else { const sp = g.special; title = '4 ' + (sp === 'gunpod' ? 'GUN POD 12.7' : sp === 'mines' ? 'MINES' : sp === 'aam' ? 'AIR-TO-AIR' : sp === 'cargo' ? 'CARGO HOOK' : 'NO SPECIAL'); count = sp === 'gunpod' ? A.count(g, 'gunpod') : sp === 'mines' ? A.count(g, 'mines') : sp === 'aam' ? A.count(g, 'aam') : 0; sub = sp === 'mines' ? 'LINE OF ' + MINE.line + '  ARM ' + MINE.arm + 'S' : sp === 'aam' ? 'NO AIR TARGETS' : sp === 'cargo' ? 'NO LOAD' : ''; low = count === 0 && sp !== 'cargo'; }
  H.text(title, px0, py0 + 14 * dpr, fs, col);
  H.text(String(count).padStart(3, ' '), px0, py0 + 38 * dpr, 20 * dpr, low ? WARN : col);
  H.text(sub, px0 + 66 * dpr, py0 + 34 * dpr, fsS, low && sel === 2 ? WARN : col);
  if (sel === 0) {
    const bw = pw - 66 * dpr, frac = g.ammo / (g.ammoMax || C.ammo);
    H.line(px0 + 66 * dpr, py0 + 46 * dpr, px0 + 66 * dpr + bw * frac, py0 + 46 * dpr, col, 3 * dpr);
    H.line(px0 + 66 * dpr + bw * frac, py0 + 46 * dpr, px0 + 66 * dpr + bw, py0 + 46 * dpr, [col[0], col[1], col[2], 0.25], 3 * dpr);
    if (g.heat > 0.02) H.text('HEAT', px0 + 66 * dpr + bw - 30 * dpr, py0 + 34 * dpr, fsS, g.heat > 0.6 ? WARN : dim);
  } else H.text('GUN ' + Math.floor(g.ammo), px0 + 66 * dpr, py0 + 50 * dpr, fsS * 0.9, dim);
  if (sel === 2) { // laser state and the missiles in flight with their time to impact
    const L = g.laser, on = L && L.on && (L.id >= 0 || g.lock >= 0);
    H.text(on ? 'LASER ON' : 'LASER OFF', px0 + 150 * dpr, py0 + 50 * dpr, fsS * 0.9, on ? col : dim);
    A.atgms.forEach((m, i) => { const left = Math.max(0, m.T - m.t); H.text('M' + (i + 1) + ' ' + left.toFixed(1) + 'S' + (m.guided ? (L.id === m.target ? ' LSR' : ' WAIT') : ' LOST'), px0 + pw + 12 * dpr, py0 + 14 * dpr + i * 14 * dpr, fsS, m.guided ? col : WARN); });
  }
  // stations: four pylons with their store and count; the selected weapon's stations bright; the gun in the middle
  const sy = py0 + 62 * dpr, kindOf = ['gun', 'rockets', 'atgm', g.special === 'cargo' ? 'cargo' : g.special];
  const prog = g.farp && g.farp.on && g.farp.prog;
  (g.stations || []).forEach((st, i) => {
    const S = STORES[st.store], sx = px0 + i * 44 * dpr + (i > 1 ? 34 * dpr : 0), on = S.kind === kindOf[sel] && (sel !== 1 || st.wh === g.rkWh);
    const c = on ? col : [col[0], col[1], col[2], 0.45];
    H.rect(sx, sy, 40 * dpr, 13 * dpr, c, 1 * dpr);
    H.text(S.short + (S.n ? ' ' + st.n : ''), sx + 20 * dpr, sy + 10 * dpr, fsS * 0.8, c, 'center');
    if (prog && prog.stations[i] !== undefined && prog.stations[i] < 0.999) H.line(sx, sy + 16 * dpr, sx + 40 * dpr * prog.stations[i], sy + 16 * dpr, col, 2 * dpr);
  });
  H.circle(px0 + 96 * dpr, sy + 6 * dpr, 5 * dpr, sel === 0 ? col : dim, 1.2 * dpr, 12);
  // ---- rocket / gun pod sight (CCIP): where they land if fired now, with a line from the nose
  if (s.ccip) {
    const [cx, cy] = toScreen(s.ccip.x, s.ccip.y), [nx, ny] = toScreen(g.x + Math.sin(g.heading) * 12, g.y - Math.cos(g.heading) * 12), r = 9 * dpr;
    H.line(nx, ny, cx, cy, [col[0], col[1], col[2], 0.3], 1 * dpr);
    H.circle(cx, cy, r, col, lw, 20);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) H.line(cx + dx * r, cy + dy * r, cx + dx * (r + 6 * dpr), cy + dy * (r + 6 * dpr), col, lw);
    H.text(Math.round(Math.hypot(s.ccip.x - g.x, s.ccip.y - g.y)) + '  ' + s.ccip.t.toFixed(1) + 'S', cx + r + 10 * dpr, cy + 4 * dpr, fsS, dim);
  }
  // ---- the laser spot on its target (missiles and laser-guided rockets ride it)
  if (A && g.laser && (A.atgms.length || sel === 2)) {
    const id = A.laserTarget(g), u = id >= 0 ? world.unitById(id) : null;
    if (u && (g.laser.on || flash)) { const [ux, uy] = toScreen(u.x, u.y), q = 5 * dpr; H.line(ux - q, uy - q, ux + q, uy + q, g.laser.on ? col : WARN, lw); H.line(ux - q, uy + q, ux + q, uy - q, g.laser.on ? col : WARN, lw); H.text('LSR', ux, uy + 16 * dpr, fsS * 0.85, g.laser.on ? col : WARN, 'center'); }
  }
  // ---- mines: small crosses, dim until armed
  if (A) for (const m of A.mines) { const [mx2, my2] = toScreen(m.x, m.y); if (mx2 < -10 || my2 < -10 || mx2 > w + 10 || my2 > h + 10) continue; const armed = world.time >= m.armT, q = 3 * dpr, c = armed ? col : dim; H.line(mx2 - q, my2, mx2 + q, my2, c, 1 * dpr); H.line(mx2, my2 - q, mx2, my2 + q, c, 1 * dpr); }
  // ---- FARP: the pad, and a tick at the screen edge when it is off screen
  for (const f of world.farps || []) {
    const [fx, fy] = toScreen(f.x, f.y), R = 18 * s.scale;
    if (fx > -R && fy > -R && fx < w + R && fy < h + R) {
      H.circle(fx, fy, R, [col[0], col[1], col[2], 0.5], 1 * dpr, 40);
      H.text('H', fx, fy + 5 * dpr, 14 * dpr, [col[0], col[1], col[2], 0.7], 'center');
      H.text(f.name || 'FARP', fx, fy - R - 6 * dpr, fsS * 0.9, dim, 'center');
    } else {
      const cx = w / 2, cy = h / 2, dx = fx - cx, dy = fy - cy, m = 30 * dpr, t = Math.min((cx - m) / Math.abs(dx || 1e-6), (cy - m) / Math.abs(dy || 1e-6));
      const ex = cx + dx * t, ey = cy + dy * t;
      H.circle(ex, ey, 7 * dpr, dim, 1 * dpr, 16); H.text('H ' + (Math.hypot(f.x - g.x, f.y - g.y) / 1000).toFixed(1) + 'K', ex, ey + 20 * dpr, fsS * 0.85, dim, 'center');
    }
  }
  if (prog) { // service progress (centre bottom)
    const bx = w / 2 - 110 * dpr, by = h - 120 * dpr, bw2 = 220 * dpr;
    H.text(g.farp.done ? 'ANVIL  REARM COMPLETE' : 'ANVIL  REARMING', w / 2, by - 8 * dpr, fs, col, 'center');
    [['AMMO', prog.ammo], ['FUEL', prog.fuel], ['REPAIR', prog.repair], ['FLARES', prog.flares]].forEach(([k, v], i) => {
      const yy = by + 8 * dpr + i * 15 * dpr; H.text(String(k), bx, yy + 4 * dpr, fsS * 0.85, dim);
      H.line(bx + 60 * dpr, yy, bx + 60 * dpr + (bw2 - 60 * dpr) * Number(v), yy, col, 3 * dpr); H.line(bx + 60 * dpr + (bw2 - 60 * dpr) * Number(v), yy, bx + bw2, yy, [col[0], col[1], col[2], 0.2], 3 * dpr);
    });
  }
  // ---- airframe panel (bottom right): top-down schematic, all components shown as OK until M3
  const ax0 = w - 210 * dpr, ay0 = h - 92 * dpr, sc = dpr;
  H.circle(ax0, ay0, 34 * sc, [col[0], col[1], col[2], 0.35], 1 * dpr, 40);
  H.poly([[ax0 - 6 * sc, ay0 - 30 * sc], [ax0 + 6 * sc, ay0 - 30 * sc], [ax0 + 8 * sc, ay0 + 8 * sc], [ax0 + 3 * sc, ay0 + 14 * sc], [ax0 + 2 * sc, ay0 + 48 * sc], [ax0 - 2 * sc, ay0 + 48 * sc], [ax0 - 3 * sc, ay0 + 14 * sc], [ax0 - 8 * sc, ay0 + 8 * sc]], col, 1.2 * dpr, true);
  H.line(ax0 - 7 * sc, ay0 + 46 * sc, ax0 + 7 * sc, ay0 + 46 * sc, col, 1.2 * dpr);
  // components: dim = ok, amber = damaged, red = destroyed
  const comps = GS_COMPONENTS.filter((k) => k !== 'pilot' && k !== 'gunner' && k !== 'fuel');
  const stc = (k) => { const st = d ? compState(d.hp[k]) : 'ok'; return st === 'ok' ? dim : st === 'dmg' ? col : WARN; };
  comps.forEach((k, i) => { const st = d ? compState(d.hp[k]) : 'ok'; H.text(GS_LABEL[k] + (st === 'ok' ? '' : st === 'dmg' ? ' DMG' : ' OUT'), ax0 + 48 * sc, ay0 - 36 * sc + i * 12 * sc, fsS * 0.9, stc(k)); });
  // schematic marks: engines either side, rotor ring, tail
  if (d) {
    H.rect(ax0 - 13 * sc, ay0 - 8 * sc, 5 * sc, 12 * sc, stc('eng1'), 1.2 * dpr); H.rect(ax0 + 8 * sc, ay0 - 8 * sc, 5 * sc, 12 * sc, stc('eng2'), 1.2 * dpr);
    if (compState(d.hp.rotor) !== 'ok') H.circle(ax0, ay0, 34 * sc, stc('rotor'), 1.6 * dpr, 40);
    if (compState(d.hp.tail) !== 'ok') H.line(ax0 - 7 * sc, ay0 + 46 * sc, ax0 + 7 * sc, ay0 + 46 * sc, stc('tail'), 2.4 * dpr);
  }
  const fuelMin = d ? Math.max(0, d.fuel / 60 / ((1 + d.leak) * (g.mass ? g.mass.burn : 1))) : 42;
  H.text('FUEL ' + Math.round(fuelMin) + ' MIN' + (d && d.leak > 0.5 ? ' LEAK' : ''), ax0 + 48 * sc, ay0 + 46 * sc, fsS, d && (d.leak > 0.5 || fuelMin < 8) ? WARN : col);
  const crew = d ? [['PLT', d.hp.pilot], ['GNR', d.hp.gunner]] : [];
  crew.forEach(([k, v], i) => { const st = compState(v); H.text(k, ax0 - 34 * sc + i * 40 * sc, ay0 + 62 * sc, fsS * 0.85, st === 'ok' ? dim : st === 'dmg' ? col : WARN); });
  // countermeasures (by the weapons panel)
  H.text('FLR ' + String(Math.floor(g.flares ?? 0)).padStart(2, ' ') + '  CHF ' + String(Math.floor(g.chaff ?? 0)).padStart(2, ' '), px0, sy + 32 * dpr, fsS, (g.flares ?? 0) < 6 ? WARN : dim);
  if (s.fps) H.text(Math.round(s.fps) + ' FPS', w - 18 * dpr, yTop, fsS, dim, 'right');
}
