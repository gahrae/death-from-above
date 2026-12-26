// @ts-check
// Map annotations for the briefing and debrief: military-style symbols drawn on a picture of the baked terrain.
// Friendly blue, enemy red, objectives and routes in the HUD colour; suspected positions hatched and dashed.
export const COL = { friend: '#79a9d8', enemy: '#e2553f', hud: getComputedStyle(document.documentElement).getPropertyValue('--hud').trim() || '#f0b860', text: '#e8e6dc' };

/** Draw the map picture and the marks. k: canvas px per metre. */
export function drawMarks(ctx, marks, k, lw = 1.6) {
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const P = (p) => [p.x * k, p.y * k];
  const label = (x, y, s, col, align = 'left') => { if (!s) return; ctx.font = '600 12px "B612 Mono", monospace'; ctx.textAlign = /** @type {any} */ (align); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(10,12,12,0.85)'; ctx.strokeText(s, x, y); ctx.fillStyle = col; ctx.fillText(s, x, y); };
  const arrow = (pts, col) => { if (pts.length < 2) return; const a = P(pts[pts.length - 2]), b = P(pts[pts.length - 1]), an = Math.atan2(b[1] - a[1], b[0] - a[0]); ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] - Math.cos(an - 0.45) * 10, b[1] - Math.sin(an - 0.45) * 10); ctx.moveTo(b[0], b[1]); ctx.lineTo(b[0] - Math.cos(an + 0.45) * 10, b[1] - Math.sin(an + 0.45) * 10); ctx.strokeStyle = col; ctx.stroke(); };
  const line = (pts, col, dash) => { ctx.setLineDash(dash); ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = P(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.strokeStyle = col; ctx.lineWidth = lw * 1.3; ctx.stroke(); ctx.setLineDash([]); };
  for (const m of marks) {
    const [x, y] = m.x !== undefined ? P(m) : [0, 0], r = (m.r || 0) * k;
    ctx.lineWidth = lw;
    if (m.kind === 'threat') { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(226,85,63,0.45)'; ctx.setLineDash([2, 6]); ctx.stroke(); ctx.setLineDash([]); continue; }
    if (m.kind === 'suspect') {
      ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip();
      ctx.strokeStyle = 'rgba(226,85,63,0.35)'; ctx.lineWidth = 1; for (let d = -r * 2; d < r * 2; d += 9) { ctx.beginPath(); ctx.moveTo(x + d - r, y - r); ctx.lineTo(x + d + r, y + r); ctx.stroke(); }
      ctx.restore(); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.strokeStyle = COL.enemy; ctx.setLineDash([7, 5]); ctx.lineWidth = lw; ctx.stroke(); ctx.setLineDash([]);
      label(x, y - r - 6, m.label, COL.enemy, 'center'); continue;
    }
    if (m.kind === 'objective') {
      ctx.beginPath(); ctx.arc(x, y, Math.max(r, 10), 0, Math.PI * 2); ctx.strokeStyle = COL.hud; ctx.lineWidth = lw * 1.4; ctx.stroke();
      label(x, y - Math.max(r, 10) - 6, m.label, COL.hud, 'center'); continue;
    }
    if (m.kind === 'enemy') {
      if (r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(226,85,63,0.7)'; ctx.stroke(); }
      const d = 8; ctx.beginPath(); ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath(); ctx.fillStyle = 'rgba(226,85,63,0.35)'; ctx.fill(); ctx.strokeStyle = COL.enemy; ctx.stroke();
      label(x + 12, y + 4, m.label, COL.enemy); continue;
    }
    if (m.kind === 'friend') {
      ctx.fillStyle = 'rgba(121,169,216,0.3)'; ctx.fillRect(x - 11, y - 7, 22, 14); ctx.strokeStyle = COL.friend; ctx.strokeRect(x - 11, y - 7, 22, 14);
      ctx.beginPath(); ctx.moveTo(x - 11, y - 7); ctx.lineTo(x + 11, y + 7); ctx.moveTo(x + 11, y - 7); ctx.lineTo(x - 11, y + 7); ctx.stroke();
      label(x + 15, y + 4, m.label, COL.friend); continue;
    }
    if (m.kind === 'farp') { ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.strokeStyle = COL.friend; ctx.stroke(); ctx.font = '700 11px "B612 Mono", monospace'; ctx.fillStyle = COL.friend; ctx.textAlign = 'center'; ctx.fillText('H', x, y + 4); label(x + 13, y + 4, m.label, COL.friend); continue; }
    if (m.kind === 'route') { line(m.pts, COL.hud, [8, 6]); arrow(m.pts, COL.hud); if (m.label) label(P(m.pts[m.pts.length >> 1])[0] + 8, P(m.pts[m.pts.length >> 1])[1], m.label, COL.hud); continue; }
    if (m.kind === 'enemyRoute') { line(m.pts, COL.enemy, [10, 5]); arrow(m.pts, COL.enemy); if (m.label) label(P(m.pts[m.pts.length >> 1])[0] + 10, P(m.pts[m.pts.length >> 1])[1], m.label, COL.enemy); continue; }
    if (m.kind === 'possible') { line(m.pts, 'rgba(226,85,63,0.7)', [2, 6]); arrow(m.pts.slice().reverse(), 'rgba(226,85,63,0.7)'); if (m.label) label(P(m.pts[0])[0] + 8, P(m.pts[0])[1] + 14, m.label, COL.enemy); continue; }
  }
  ctx.restore();
}
/** Scale bar (500 m) and north arrow in the bottom-left corner. */
export function drawScale(ctx, k, h) {
  ctx.save(); const x = 14, y = h - 16, L = 500 * k;
  ctx.strokeStyle = COL.text; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + L, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); ctx.moveTo(x + L, y - 4); ctx.lineTo(x + L, y + 4); ctx.stroke();
  ctx.font = '11px "B612 Mono", monospace'; ctx.fillStyle = COL.text; ctx.fillText('500 M', x + L + 6, y + 4);
  ctx.beginPath(); ctx.moveTo(x + 6, y - 44); ctx.lineTo(x + 12, y - 28); ctx.lineTo(x, y - 28); ctx.closePath(); ctx.fill(); ctx.fillText('N', x + 2, y - 48);
  ctx.restore();
}
