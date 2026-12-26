// @ts-check
// The theatre screen (DESIGN 9): a schematic of the two regions with the front line, what is down for good, and the
// operations on offer; requisition, crew, airframe and stocks; save to and load from a file; the end of the theatre.
import { overlay, esc } from './screens.js';
import { COL } from './mapdraw.js';
import { OPS } from '../ops/index.js';
import { THEATRES, DIFFICULTY, SHOP, RANKS, level, cannotBuy, buy, repairCost, regionAt, damageOf, serialise, parse } from '../campaign/campaign.js';

const CSS2 = `
#theatre .panel { gap: 18px; }
#theatre .side { width: 380px; overflow-y: auto; padding-right: 6px; }
#theatre .offer { text-align: left; display: block; width: 100%; padding: 10px 12px; margin-bottom: 8px; }
#theatre .offer b { color: var(--hud); letter-spacing: 0.18em; font-size: 14px; }
#theatre .offer span { display: block; color: var(--dim); font-size: 12px; margin-top: 3px; text-transform: none; letter-spacing: 0.03em; }
#theatre .shops { display: grid; grid-template-columns: 1fr 1fr; column-gap: 26px; }
#theatre .shop { display: flex; justify-content: space-between; align-items: center; font-size: 12px; padding: 3px 0; gap: 8px; }
#theatre .shop button { padding: 3px 10px; font-size: 11px; }
#theatre .shop button:disabled { opacity: 0.35; cursor: default; }
#theatre .tag { color: var(--dim); font-size: 11px; }
#theatre .hist { font-family: 'B612 Mono', monospace; font-size: 11px; line-height: 1.5; }
.screen .diff { text-align: left; display: block; width: 100%; padding: 10px 12px; margin-bottom: 8px; }
.screen .diff b { color: var(--hud); letter-spacing: 0.2em; } .screen .diff span { display: block; color: var(--dim); font-size: 12px; margin-top: 3px; text-transform: none; }
`;
function css2() { if (!document.getElementById('theatre-css')) { const s = document.createElement('style'); s.id = 'theatre-css'; s.textContent = CSS2; document.head.appendChild(s); } }
const pct = (x) => Math.round(x * 100) + '%';

/** Difficulty for a new campaign. Resolves a DIFFICULTY key or null (back). */
export function chooseDifficulty() {
  css2();
  const el = overlay('newcamp');
  el.innerHTML = '<div class="panel"><div class="col" style="width:520px"><h1>NEW CAMPAIGN</h1><div class="sub">THEATRE 1  ' + THEATRES.farmland.name + '  CHOOSE A DIFFICULTY</div>' +
    Object.entries(DIFFICULTY).map(([k, d]) => '<button class="diff" data-d="' + k + '"><b>' + d.name + '</b><span>' + esc(d.text) + '</span></button>').join('') +
    '<p style="color:var(--dim);font-size:12px">Difficulty changes how fast the enemy spots you, how well and how soon they shoot, and how much air defence they bring. Never hit points.</p>' +
    '<div class="btns"><button data-d="">BACK</button></div></div></div>';
  return new Promise((done) => el.addEventListener('click', (e) => { const b = /** @type {HTMLElement} */ (e.target).closest('[data-d]'); if (!b) return; el.remove(); done(/** @type {HTMLElement} */ (b).dataset.d || null); }));
}

/** Draw both regions side by side: fields, river, roads, buildings (levelled ones red), bridges (down ones broken), the front. */
export function drawTheatre(ctx, s, maps, W, H, offers) {
  const T = THEATRES[s.theatre], n = T.regions.length, sw = W / n, k = sw / 1600;
  ctx.fillStyle = '#1d2220'; ctx.fillRect(0, 0, W, H);
  const oy = (H - sw) / 2;
  T.regions.forEach((reg, ri) => {
    const m = maps[reg.seed], ox = ri * sw, dmg = damageOf(s, reg.seed), P = (p) => [ox + p.x * k, oy + p.y * k];
    ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, sw, sw); ctx.clip();
    ctx.fillStyle = '#2b322a'; ctx.fillRect(ox, oy, sw, sw);
    if (m) {
      // woods as dots
      ctx.fillStyle = '#26402b';
      for (let i = 0; i < m.trees.length; i += 6) { const t = m.trees[i]; const [x, y] = P(t); ctx.fillRect(x - 1, y - 1, 2, 2); }
      const poly = (pts, col, w, dash = []) => { ctx.setLineDash(dash); ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = P(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); ctx.setLineDash([]); };
      if (m.river) poly(m.river.pts, '#3c6a86', Math.max(3, (m.river.w || 14) * k));
      for (const r of m.roads) poly(r.pts, r.kind === 4 ? '#8a847a' : '#bdb5a2', r.kind === 0 ? 2.4 : r.kind === 4 ? 1.2 : 1.2, r.kind === 4 ? [4, 3] : []);
      const ruined = new Set(dmg.buildings);
      m.buildings.forEach((b, i) => { const [x, y] = P(b); const r = ruined.has(i); ctx.fillStyle = r ? COL.enemy : '#9a948a'; const sz = Math.max(2, Math.min(b.w, b.h) * k + (r ? 1.5 : 0.5)); ctx.fillRect(x - sz / 2, y - sz / 2, sz, sz); });
      const broken = new Set(dmg.bridges);
      m.bridges.forEach((b, i) => {
        const [x, y] = P(b), dx = Math.cos(b.ang) * b.len / 2 * k, dy = Math.sin(b.ang) * b.len / 2 * k, down = broken.has(i);
        ctx.lineWidth = 4; ctx.strokeStyle = down ? COL.enemy : '#e8e6dc';
        if (down) { ctx.beginPath(); ctx.moveTo(x - dx * 1.6, y - dy * 1.6); ctx.lineTo(x - dx * 0.3, y - dy * 0.3); ctx.moveTo(x + dx * 0.3, y + dy * 0.3); ctx.lineTo(x + dx * 1.6, y + dy * 1.6); ctx.stroke(); }
        else { ctx.beginPath(); ctx.moveTo(x - dx * 1.6, y - dy * 1.6); ctx.lineTo(x + dx * 1.6, y + dy * 1.6); ctx.stroke(); }
      });
      for (const wk of dmg.wrecks) { const [x, y] = P(wk); ctx.strokeStyle = COL.enemy; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x - 2, y - 2); ctx.lineTo(x + 2, y + 2); ctx.moveTo(x + 2, y - 2); ctx.lineTo(x - 2, y + 2); ctx.stroke(); }
    } else { ctx.fillStyle = COL.text; ctx.font = '12px "B612 Mono"'; ctx.fillText('SURVEYING...', ox + 12, oy + 20); }
    ctx.restore();
    ctx.strokeStyle = '#4a5054'; ctx.lineWidth = 1; ctx.strokeRect(ox + 0.5, oy + 0.5, sw - 1, sw - 1);
    ctx.font = '600 13px "B612 Mono", monospace'; ctx.fillStyle = COL.text; ctx.fillText(reg.name, ox + 10, oy + 20);
    if (m) { ctx.font = '11px "B612 Mono"'; ctx.fillStyle = '#c8c2b4'; const [vx, vy] = P(m.village); ctx.fillText('VILLAGE', vx + 10, vy - 8); }
  });
  // the front: friendly ground to its left, enemy to its right
  const fx = s.front * W;
  ctx.fillStyle = 'rgba(121,169,216,0.10)'; ctx.fillRect(0, oy, fx, sw);
  ctx.fillStyle = 'rgba(226,85,63,0.10)'; ctx.fillRect(fx, oy, W - fx, sw);
  ctx.strokeStyle = COL.hud; ctx.lineWidth = 2.5; ctx.setLineDash([10, 5]);
  ctx.beginPath(); for (let y = 0; y <= sw; y += 20) { const x = fx + Math.sin(y * 0.05 + s.turn) * 8; y ? ctx.lineTo(x, oy + y) : ctx.moveTo(x, oy + y); } ctx.stroke(); ctx.setLineDash([]);
  ctx.font = '600 12px "B612 Mono"'; ctx.fillStyle = COL.hud; ctx.fillText('FRONT', Math.min(W - 50, fx + 8), oy + sw - 10);
  ctx.fillStyle = COL.friend; ctx.fillText('FRIENDLY', 10, oy + sw - 10); ctx.fillStyle = COL.enemy; ctx.textAlign = 'right'; ctx.fillText('FEDERATION', W - 10, oy + sw - 10); ctx.textAlign = 'left';
  // offers at the villages of their regions
  (offers || []).forEach((o, i) => {
    const ri = T.regions.findIndex((r) => r.id === o.region), m = maps[T.regions[ri].seed]; if (!m) return;
    const x = ri * sw + (m.village.x + (i - 1) * 180) * k, y = oy + (m.village.y + 260) * k;
    ctx.fillStyle = 'rgba(10,12,12,0.85)'; ctx.fillRect(x - 13, y - 13, 26, 26); ctx.strokeStyle = COL.hud; ctx.lineWidth = 2; ctx.strokeRect(x - 13, y - 13, 26, 26);
    ctx.fillStyle = COL.hud; ctx.font = '700 15px "B612 Mono"'; ctx.textAlign = 'center'; ctx.fillText(String(i + 1), x, y + 5); ctx.textAlign = 'left';
  });
}

/**
 * The theatre screen. Resolves {fly: offer} | {menu: true} | {abandon: true} | {loaded: state}. maps: seed -> map (may
 * fill in later; call the returned redraw).
 */
export function showTheatre(s, maps, save) {
  css2();
  const el = overlay('theatre'), T = THEATRES[s.theatre], D = DIFFICULTY[s.difficulty];
  const W = Math.min(980, Math.round(innerWidth - 470)), H = Math.round(W / 2) + 40;
  let msg = '';
  const crewRow = (role, c) => '<div class="kv"><span>' + role + '  ' + esc(c.name) + '</span><span>' + RANKS[level(c.xp)].name + '  ' + c.xp + ' XP</span></div>';
  const render = () => {
    const reg = regionAt(s);
    const offers = s.over ? '' : s.offers.map((o, i) => { const d = OPS[o.op]; const r = T.regions.find((q) => q.id === o.region); return '<button class="offer" data-fly="' + i + '"><b>' + (i + 1) + '  ' + esc(d.name) + '</b><span>' + esc(d.type) + '  ' + esc(r.name) + '. ' + esc(o.note) + '</span></button>'; }).join('');
    const shop = Object.entries(SHOP).map(([id, it]) => { const why = cannotBuy(s, id); return '<div class="shop"><span>' + esc(it.name) + (it.stock ? '' : '') + '<br><span class="tag">' + esc(it.text || ('IN STOCK ' + s.stocks[it.stock])) + '</span></span><button data-buy="' + id + '"' + (why ? ' disabled title="' + why + '"' : '') + '>' + (why === 'FITTED' ? 'FITTED' : it.cost + ' RP') + '</button></div>'; }).join('');
    const rc = repairCost(s);
    const thr = Object.entries(s.threat).filter(([, v]) => v > 0).map(([k, v]) => ({ armour: 'ARMOUR MASSING', aa: 'MORE AIR DEFENCE', supply: 'CONVOYS ESCORTED' })[k] + (v > 1 ? ' X' + v : '')).join('  ') || 'NONE';
    const hist = s.history.slice().reverse().map((h) => '<div>T' + h.turn + '  ' + esc(OPS[h.op] ? OPS[h.op].name : h.op) + '  ' + h.result + '  ' + (h.front[1] >= h.front[0] ? '+' : '') + Math.round((h.front[1] - h.front[0]) * 100) + '%' + (h.crewLost ? '  CREW LOST' : '') + '</div>').join('') || '<div style="color:var(--dim)">NO OPERATIONS YET.</div>';
    const over = s.over ? '<div class="result" style="color:' + (s.over.result === 'VICTORY' ? 'var(--hud)' : s.over.result === 'DEFEAT' ? 'var(--warn)' : 'var(--text)') + '">' + s.over.result + '</div><p>' + esc(s.over.text) + '</p>' : '';
    const shops = '<div class="h">REQUISITION  ' + s.rp + ' RP' + (msg ? '  <span class="done">' + esc(msg) + '</span>' : '') + '</div><div class="shops">' +
      '<div class="shop"><span>REPAIR THE AIRFRAME<br><span class="tag">' + (rc > 0 ? 'BACK TO 100%' : 'NOTHING TO REPAIR') + '</span></span><button data-buy="repair"' + (rc <= 0 || s.rp < rc ? ' disabled' : '') + '>' + rc + ' RP</button></div>' + shop + '</div>';
    el.innerHTML = '<div class="panel"><div class="col"><canvas class="map" width="' + W + '" height="' + H + '"></canvas>' + shops + '</div>' +
      '<div class="col side"><h2>' + T.name + '</h2><div class="sub">THEATRE 1  TURN ' + s.turn + ' OF ' + T.turns + '  ' + D.name + '</div>' + over +
      (s.over ? '' : '<div class="h">OPERATIONS OFFERED  FLYING ONE CLOSES THE OTHERS</div>' + offers) +
      '<div class="kv"><span>FRONT</span><span>' + pct(s.front) + '  IN ' + esc(reg.name) + '</span></div>' +
      '<div class="kv"><span>THREATS GROWING</span><span>' + thr + '</span></div>' +
      '<div class="h">SABER 2-1</div>' + crewRow('PILOT', s.crew.pilot) + crewRow('GUNNER', s.crew.gunner) +
      '<div class="kv"><span>AIRFRAME</span><span>' + pct(s.airframe) + '</span></div>' +
      '<div class="kv"><span>WINGMAN</span><span>' + (s.wingman ? esc(s.wingman.name) + '  ' + pct(s.wingman.hp) : 'NONE') + '</span></div>' +
      '<div class="kv"><span>UPGRADES</span><span>' + (s.upgrades.filter((u) => u !== 'wingman').map((u) => SHOP[u].name.split(' ')[0]).join(' ') || 'NONE') + '</span></div>' +
      '<div class="h">HISTORY</div><div class="hist">' + hist + '</div>' +
      '<div class="btns"><button data-a="menu">MENU</button><button data-a="savefile">SAVE TO FILE</button>' + (D.ironman ? '' : '<button data-a="loadfile">LOAD FILE</button>') + '<button data-a="abandon">ABANDON</button></div></div></div>';
    draw();
  };
  const draw = () => { const c = /** @type {HTMLCanvasElement|null} */ (el.querySelector('canvas.map')); if (c) drawTheatre(/** @type {CanvasRenderingContext2D} */ (c.getContext('2d')), s, maps, W, H, s.over ? [] : s.offers); };
  render();
  return {
    redraw: draw,
    done: new Promise((done) => {
      el.addEventListener('click', (e) => {
        const b = /** @type {HTMLElement} */ (e.target).closest('[data-fly],[data-buy],[data-a]'); if (!b) return;
        const d = /** @type {HTMLElement} */ (b).dataset;
        if (d.fly !== undefined) { el.remove(); done({ fly: s.offers[+d.fly] }); return; }
        if (d.buy) { if (buy(s, d.buy)) { msg = (d.buy === 'repair' ? 'AIRFRAME REPAIRED.' : SHOP[d.buy].name + ' REQUISITIONED.'); save(s); } render(); return; }
        if (d.a === 'menu') { el.remove(); done({ menu: true }); }
        if (d.a === 'abandon') { if (confirm('Abandon this campaign? The save is deleted.')) { el.remove(); done({ abandon: true }); } }
        if (d.a === 'savefile') { const a = document.createElement('a'); a.href = 'data:application/json,' + encodeURIComponent(serialise(s)); a.download = 'death-from-above-campaign-t' + s.turn + '.json'; a.click(); msg = 'SAVED TO FILE.'; render(); }
        if (d.a === 'loadfile') {
          const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
          inp.onchange = () => { const f = inp.files && inp.files[0]; if (!f) return; f.text().then((t) => { try { const ns = parse(t); el.remove(); done({ loaded: ns }); } catch (er) { msg = 'NOT A CAMPAIGN SAVE.'; render(); } }); };
          inp.click();
        }
      });
    }),
  };
}
