// @ts-check
// Out-of-flight screens (OPERATIONS 3-4, DESIGN 11): the operations menu, the briefing on a picture of the real map,
// and the debrief with ratings, kills and a replay of the operation from its 2 Hz record. HTML overlays.
import { drawMarks, drawScale, COL } from './mapdraw.js';
import { EDGE_NAME } from '../ops/runtime.js';

const CSS = "\n.screen { position: fixed; inset: 0; background: rgba(14,16,17,0.94); display: flex; align-items: center; justify-content: center; z-index: 20; font-family: 'B612', monospace; color: var(--text); }\n.screen .panel { background: var(--slate); border: 1px solid var(--rule); padding: 20px 24px; display: flex; gap: 22px; max-height: 94vh; box-sizing: border-box; }\n.screen h1 { margin: 0 0 2px; font-size: 22px; letter-spacing: 0.26em; font-weight: 700; }\n.screen h2 { margin: 0 0 2px; font-size: 18px; letter-spacing: 0.22em; font-weight: 700; }\n.screen .sub { color: var(--dim); font-size: 12px; letter-spacing: 0.12em; margin-bottom: 12px; }\n.screen .h { font-size: 11px; color: var(--dim); letter-spacing: 0.14em; margin: 12px 0 5px; border-bottom: 1px solid var(--rule); padding-bottom: 3px; }\n.screen p { margin: 0 0 6px; font-size: 13px; line-height: 1.45; }\n.screen .col { display: flex; flex-direction: column; min-width: 0; }\n.screen .text { width: 420px; overflow-y: auto; padding-right: 6px; }\n.screen canvas.map { display: block; border: 1px solid var(--rule); }\n.screen button { font: inherit; font-size: 13px; letter-spacing: 0.08em; background: var(--slate2); color: var(--text); border: 1px solid var(--rule); padding: 8px 16px; cursor: pointer; }\n.screen button:hover { border-color: var(--hud); }\n.screen button.go { border-color: var(--hud); color: var(--hud); }\n.screen .btns { display: flex; gap: 10px; justify-content: flex-end; margin-top: auto; padding-top: 14px; }\n.screen ol, .screen ul { margin: 0 0 4px; padding-left: 20px; font-size: 13px; line-height: 1.5; }\n.screen .mono { font-family: 'B612 Mono', monospace; font-size: 12px; }\n.screen .kv { display: flex; justify-content: space-between; font-family: 'B612 Mono', monospace; font-size: 13px; padding: 1px 0; }\n.screen .grade { color: var(--hud); font-weight: 700; }\n.screen .done { color: var(--hud); } .screen .failed { color: var(--warn); }\n.screen .result { font-size: 26px; letter-spacing: 0.3em; font-weight: 700; margin: 4px 0 8px; }\n.screen .ops { display: flex; flex-direction: column; gap: 10px; width: 560px; }\n.screen .op { text-align: left; padding: 12px 14px; display: block; width: 100%; }\n.screen .op b { display: block; font-size: 15px; letter-spacing: 0.2em; color: var(--hud); }\n.screen .op span { display: block; font-size: 12px; color: var(--dim); margin-top: 3px; letter-spacing: 0.04em; text-transform: none; }\n.screen input[type=range] { width: 100%; accent-color: var(--hud); }\n.screen .log { font-family: 'B612 Mono', monospace; font-size: 11px; line-height: 1.5; max-height: 170px; overflow-y: auto; }\n.screen .log div.now { color: var(--hud); }\n";
function css() { if (!document.getElementById('screens-css')) { const s = document.createElement('style'); s.id = 'screens-css'; s.textContent = CSS; document.head.appendChild(s); } }
export const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const mmss = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
export function overlay(id) { css(); const el = document.createElement('div'); el.id = id; el.className = 'screen'; document.body.appendChild(el); el.addEventListener('mousedown', (e) => e.stopPropagation()); return el; }

/** The operations menu. Resolves with an operation id, 'battle' or 'range'. */
export function showMenu(ops, camp = null) {
  const el = overlay('menu');
  el.innerHTML = '<div class="panel"><div class="col"><h1>DEATH FROM ABOVE</h1><div class="sub">THEATRE 1  FARMLAND</div><div class="ops"><div class="h">CAMPAIGN</div>' +
    (camp ? '<button class="op" data-id="camp"><b>CONTINUE CAMPAIGN</b><span>' + (camp.over ? 'Theatre over: ' + esc(camp.over.result) : 'Turn ' + camp.turn + '. Front at ' + Math.round(camp.front * 100) + '%. ' + camp.rp + ' requisition points.') + '</span></button>' : '') +
    '<button class="op" data-id="camp-new"><b>NEW CAMPAIGN</b><span>' + (camp ? 'Starts again: the current campaign is replaced.' : 'A theatre of operations on a moving front, with stocks, crew and damage that lasts.') + '</span></button><div class="h">SINGLE OPERATIONS</div>' +
    ops.map((o) => '<button class="op" data-id="' + o.id + '"><b>' + esc(o.name) + '</b><span>' + esc(o.type) + '  ' + esc(o.blurb) + '</span></button>').join('') +
    '<div class="h">PRACTICE</div><button class="op" data-id="battle"><b>SKIRMISH</b><span>Hold the village against an armoured column. No briefing, no end.</span></button>' +
    '<button class="op" data-id="range"><b>TARGET RANGE</b><span>Parked and moving targets by a road. Everything is known.</span></button></div></div></div>';
  return new Promise((done) => el.addEventListener('click', (e) => { const b = /** @type {HTMLElement} */ (e.target).closest('[data-id]'); if (!b) return; el.remove(); done(/** @type {HTMLElement} */ (b).dataset.id); }));
}

function mapCanvas(img, size, px) {
  const c = document.createElement('canvas'); c.className = 'map'; c.width = c.height = px;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')); ctx.drawImage(img, 0, 0, px, px);
  return { c, ctx, k: px / size };
}

/** The briefing. Resolves 'fly' or 'menu'. */
export function showBriefing({ def, brief, objectives, img, size, edge }) {
  const el = overlay('briefing'), px = Math.min(760, Math.round(innerHeight * 0.86));
  const M = mapCanvas(img, size, px);
  drawMarks(M.ctx, brief.marks, M.k); drawScale(M.ctx, M.k, px);
  const obj = objectives.filter((o) => o.kind !== 'hidden').map((o) => '<li>' + esc(o.text) + (o.kind === 'secondary' ? '  <span style="color:var(--dim)">(SECONDARY)</span>' : '') + '</li>').join('');
  el.innerHTML = '<div class="panel"><div class="col" id="bm"></div><div class="col text"><h2>OPERATION ' + esc(def.name) + '</h2><div class="sub">' + esc(def.type) + '  SABER 2-1  ONE GUNSHIP</div>' +
    '<div class="h">SITUATION</div><p>' + esc(brief.situation) + '</p><div class="h">MISSION</div><p>' + esc(brief.mission) + '</p><ol>' + obj + '</ol>' +
    '<div class="h">THREATS</div><p>' + esc(brief.threats) + '</p><div class="h">FRIENDLY FORCES</div><p>' + esc(brief.friendly) + '</p>' +
    '<div class="h">WEATHER AND LIGHT</div><p>' + esc(brief.weather) + '</p><div class="h">EXIT</div><p>When the job is done, land at ANVIL or leave by the ' + EDGE_NAME[edge] + ' edge. You can leave early, but anything left undone counts as failed.</p>' +
    '<div class="h">RECOMMENDED LOADOUT</div><p>' + esc(def.preset) + '</p>' +
    '<div class="btns"><button data-a="menu">BACK</button><button class="go" data-a="fly">LOADOUT AND FLY</button></div></div></div>';
  /** @type {HTMLElement} */ (el.querySelector('#bm')).appendChild(M.c);
  return new Promise((done) => {
    const fin = (a) => { removeEventListener('keydown', key, true); el.remove(); done(a); };
    const key = (e) => { if (e.code === 'Enter') { e.preventDefault(); e.stopPropagation(); fin('fly'); } };
    addEventListener('keydown', key, true);
    el.addEventListener('click', (e) => { const a = /** @type {HTMLElement} */ (e.target).dataset.a; if (a) fin(a); });
  });
}

/** The debrief. Resolves 'again' or 'menu'. */
export function showDebrief({ def, op, img, size, unitKind, camp = false }) {
  const el = overlay('debrief'), px = Math.min(700, Math.round(innerHeight * 0.8)), R = op.over;
  const M = mapCanvas(img, size, px), base = document.createElement('canvas'); base.width = base.height = px; /** @type {CanvasRenderingContext2D} */ (base.getContext('2d')).drawImage(M.c, 0, 0);
  const resCol = R.result === 'FAILURE' ? 'var(--warn)' : R.result === 'MARGINAL' ? 'var(--text)' : 'var(--hud)';
  const objs = op.objectives.filter((o) => o.kind !== 'hidden' || o.state === 'done').map((o) => '<div class="kv"><span>' + esc(o.text) + '</span><span class="' + o.state + '">' + (o.state === 'done' ? 'DONE' : 'FAILED') + '</span></div>').join('');
  const grades = Object.entries(R.grades).map(([k, v]) => '<div class="kv"><span>' + k + '</span><span class="grade">' + v + '</span></div>').join('');
  const mine = op.kills.filter((k) => k.by === 'player');
  const grp = new Map();
  for (const k of mine) { const key = k.name + '|' + (k.weapon || ''); const e = grp.get(key) || { t: k.t, name: k.name, weapon: k.weapon || '', n: 0, max: 0 }; e.n++; e.max = Math.max(e.max, k.range); grp.set(key, e); }
  const kills = [...grp.values()].slice(0, 10).map((k) => '<div class="kv"><span>' + mmss(k.t) + '  ' + esc(k.name) + (k.n > 1 ? '  X' + k.n : '') + '</span><span>' + esc(k.weapon) + '  ' + (k.n > 1 ? 'TO ' : '') + k.max + ' M</span></div>').join('') || '<p style="color:var(--dim)">None.</p>';
  const ammo = Object.entries(R.byW).map(([k, s]) => '<div class="kv"><span>' + esc(k) + '</span><span>' + s.hits + ' HITS / ' + s.fired + '</span></div>').join('') || '<p style="color:var(--dim)">Nothing fired.</p>';
  const medals = R.medals.map((m) => '<div class="kv"><span class="done">' + esc(m) + '</span></div>').join('');
  const best = R.best ? esc(R.best.name) + ' AT ' + R.best.range + ' M WITH ' + esc(R.best.weapon || '') : 'NONE';
  el.innerHTML = '<div class="panel"><div class="col"><div id="dm"></div><input type="range" id="scrub" min="0" max="1000" value="0"><div class="mono" id="clock" style="margin-top:4px;color:var(--dim)"></div></div>' +
    '<div class="col text"><h2>DEBRIEF  ' + esc(def.name) + '</h2><div class="sub">' + esc(def.type) + '  ' + mmss(R.t) + '  ' + esc(({ landed: 'LANDED AT ANVIL', left: 'LEFT THE AREA', down: 'GUNSHIP LOST', time: 'OUT OF TIME' })[R.why] || R.why) + '</div>' +
    '<div class="result" style="color:' + resCol + '">' + R.result + '</div>' + objs +
    '<div class="h">RATINGS</div>' + grades + (medals ? '<div class="h">COMMENDATIONS</div>' + medals : '') +
    '<div class="h">KILLS  ' + mine.length + (op.losses.length ? '   FRIENDLY LOSSES  ' + op.losses.length : '') + '</div>' + kills +
    '<div class="h">BEST SHOT</div><p class="mono">' + best + '</p><div class="h">AMMUNITION</div>' + ammo +
    '<div class="h">TIMELINE</div><div class="log" id="log">' + op.log.map((l, i) => '<div data-i="' + i + '">' + mmss(l.t) + '  ' + esc(l.text) + '</div>').join('') + '</div>' +
    (camp ? '<div class="btns"><button class="go" data-a="camp">CONTINUE CAMPAIGN</button></div></div></div>' : '<div class="btns"><button data-a="menu">OPERATIONS</button><button class="go" data-a="again">FLY AGAIN</button></div></div></div>');
  /** @type {HTMLElement} */ (el.querySelector('#dm')).appendChild(M.c);
  const scrub = /** @type {HTMLInputElement} */ (el.querySelector('#scrub')), clockEl = /** @type {HTMLElement} */ (el.querySelector('#clock')), logEl = /** @type {HTMLElement} */ (el.querySelector('#log'));
  const F = op.frames, T = R.t, ctx = M.ctx, k = M.k;
  // the replay: flight path so far, units (blue, red as known, out of action crossed), kills, the log line in force
  const draw = (t) => {
    ctx.drawImage(base, 0, 0);
    ctx.fillStyle = 'rgba(10,12,12,0.25)'; ctx.fillRect(0, 0, px, px);
    let fi = 0; while (fi < F.length - 1 && F[fi + 1].t <= t) fi++;
    const fr = F[fi]; if (!fr) return;
    for (let i = 0; i < fr.u.length; i += 4) {
      const x = fr.u[i + 1] * k, y = fr.u[i + 2] * k, f = fr.u[i + 3], blue = f & 1, out = f & 2, inf = f & 4, hid = f & 8;
      if (hid && !out) continue;
      ctx.fillStyle = blue ? COL.friend : COL.enemy; ctx.globalAlpha = out ? 0.45 : 1;
      if (inf) ctx.fillRect(x - 1, y - 1, 2.5, 2.5); else if (out) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4); ctx.stroke(); } else ctx.fillRect(x - 3.5, y - 3.5, 7, 7);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = COL.hud; ctx.lineWidth = 2; ctx.beginPath(); let st = false;
    for (let i = 0; i <= fi; i++) { const g = F[i].g; if (!g) continue; st ? ctx.lineTo(g[0] * k, g[1] * k) : ctx.moveTo(g[0] * k, g[1] * k); st = true; }
    ctx.stroke();
    const g = fr.g; if (g) { ctx.fillStyle = COL.hud; ctx.beginPath(); ctx.arc(g[0] * k, g[1] * k, 5, 0, Math.PI * 2); ctx.fill(); }
    for (const kl of op.kills) if (kl.t <= t && kl.by === 'player') { ctx.strokeStyle = COL.hud; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(kl.x * k, kl.y * k, 7, 0, Math.PI * 2); ctx.stroke(); }
    drawScale(ctx, k, px);
    clockEl.textContent = mmss(t) + ' / ' + mmss(T) + '   GUNSHIP PATH (AMBER)  KILLS (RINGS)  FRIENDLY  ENEMY AS SEEN';
    let li = -1; op.log.forEach((l, i) => { if (l.t <= t) li = i; });
    logEl.querySelectorAll('div').forEach((d) => d.classList.toggle('now', Number(/** @type {HTMLElement} */ (d).dataset.i) === li));
  };
  let t = 0, playing = true, last = performance.now(), raf = 0;
  const speed = Math.max(20, T / 25); // the whole operation in about 25 s
  const tick = (now) => { const dt = (now - last) / 1000; last = now; if (playing) { t = Math.min(T, t + dt * speed); scrub.value = String(Math.round(t / T * 1000)); if (t >= T) playing = false; } draw(t); raf = requestAnimationFrame(tick); };
  raf = requestAnimationFrame(tick);
  scrub.addEventListener('input', () => { playing = false; t = Number(scrub.value) / 1000 * T; });
  return new Promise((done) => {
    const fin = (a) => { cancelAnimationFrame(raf); removeEventListener('keydown', key, true); el.remove(); done(a); };
    const key = (e) => { if (e.code === 'Enter') { e.preventDefault(); e.stopPropagation(); if (playing) { playing = false; t = T; } else fin(camp ? 'camp' : 'again'); } };
    addEventListener('keydown', key, true);
    el.addEventListener('click', (e) => { const a = /** @type {HTMLElement} */ (e.target).dataset.a; if (a) fin(a); });
  });
}
