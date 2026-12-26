// @ts-check
// Loadout screen (DESIGN 9, WEAPONS 9): four pylons and the chin gun on a top-down schematic, store and warhead
// choice per pylon, recommended presets, cannon rounds and flares, and the weight with what it does to performance
// and time on station. An HTML overlay in the menu style (dark slate, thin rules, B612).
import { STORES, STORE_ORDER, WARHEADS, WARHEAD_ORDER, PRESETS, presetLoadout, allowed, loadoutMass, massPerf, enduranceMin, CANNON_AMMO, FLARES, DEFAULT_PRESET, stockDemand } from '../data/stores.js';

const KEY = 'dfa.loadout.v1';
const CSS = `
#loadout { position: fixed; inset: 0; background: rgba(14,16,17,0.86); display: flex; align-items: center; justify-content: center; z-index: 20; font-family: 'B612', monospace; }
#loadout .panel { width: 920px; background: var(--slate); border: 1px solid var(--rule); padding: 22px 26px; color: var(--text); }
#loadout h2 { margin: 0 0 4px; font-size: 18px; letter-spacing: 0.24em; font-weight: 700; }
#loadout .sub { color: var(--dim); font-size: 12px; letter-spacing: 0.08em; margin-bottom: 16px; }
#loadout .row { display: flex; gap: 22px; }
#loadout .col { flex: 1; }
#loadout .presets { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
#loadout button { font: inherit; font-size: 12px; letter-spacing: 0.06em; background: var(--slate2); color: var(--text); border: 1px solid var(--rule); padding: 6px 10px; cursor: pointer; }
#loadout button:hover { border-color: var(--hud); }
#loadout button.on { border-color: var(--hud); color: var(--hud); }
#loadout button:disabled { opacity: 0.35; cursor: default; }
#loadout .h { font-size: 11px; color: var(--dim); letter-spacing: 0.14em; margin: 12px 0 6px; border-bottom: 1px solid var(--rule); padding-bottom: 3px; }
#loadout .opts { display: flex; flex-wrap: wrap; gap: 6px; }
#loadout svg { display: block; margin: 0 auto; }
#loadout svg .pyl { cursor: pointer; }
#loadout .bar { height: 6px; background: var(--slate2); margin: 3px 0 8px; position: relative; }
#loadout .bar div { position: absolute; left: 0; top: 0; bottom: 0; background: var(--hud); }
#loadout .bar.warn div { background: var(--warn); }
#loadout .kv { display: flex; justify-content: space-between; font-family: 'B612 Mono', monospace; font-size: 12px; }
#loadout .step { display: flex; align-items: center; gap: 8px; font-family: 'B612 Mono', monospace; font-size: 13px; margin: 4px 0; }
#loadout .step span.v { min-width: 44px; text-align: center; color: var(--hud); }
#loadout .go { margin-top: 18px; display: flex; justify-content: flex-end; gap: 10px; }
#loadout .go button { font-size: 14px; padding: 9px 22px; }
#loadout .go button.fly { border-color: var(--hud); color: var(--hud); }
`;

export function savedLoadout() {
  try { const s = JSON.parse(globalThis.localStorage?.getItem(KEY) || 'null'); if (s && s.stations && s.stations.length === 4 && s.stations.every((x, i) => allowed(i, x.store, x.wh))) return s; } catch {}
  return presetLoadout(DEFAULT_PRESET);
}

/**
 * Show the loadout screen. Resolves with the chosen loadout.
 * @param {{current?: any, farp?: boolean}} o
 */
export function showLoadout({ current = null, farp = false, stocks = null } = {}) {
  if (!document.getElementById('loadout-css')) { const st = document.createElement('style'); st.id = 'loadout-css'; st.textContent = CSS; document.head.appendChild(st); }
  const lo = JSON.parse(JSON.stringify(current || savedLoadout()));
  let sel = 0;
  const el = document.createElement('div'); el.id = 'loadout';
  document.body.appendChild(el);
  return new Promise((done) => {
    const over = () => { if (!stocks) return false; const d = stockDemand(lo); return d.atgm > stocks.atgm || d.lg > stocks.lg || d.mines > stocks.mines; };
    const finish = () => { if (over()) return; try { globalThis.localStorage?.setItem(KEY, JSON.stringify(lo)); } catch {} removeEventListener('keydown', key, true); el.remove(); done(lo); };
    const key = (e) => { if (e.code === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(); } };
    addEventListener('keydown', key, true);
    el.addEventListener('mousedown', (e) => e.stopPropagation());
    const render = () => {
      const m = loadoutMass(lo), P = massPerf(m), endu = enduranceMin(lo);
      const bar = (label, v, lo2, hi, txt, warnLow = true) => { const f = Math.max(0, Math.min(1, (v - lo2) / (hi - lo2))); return '<div class="kv"><span>' + label + '</span><span>' + txt + '</span></div><div class="bar' + (warnLow && f < 0.35 ? ' warn' : '') + '"><div style="width:' + (f * 100).toFixed(0) + '%"></div></div>'; };
      const st = lo.stations[sel], S = STORES[st.store];
      const preset = Object.keys(PRESETS).find((k) => JSON.stringify(presetLoadout(k)) === JSON.stringify(lo));
      el.innerHTML = '<div class="panel"><h2>LOADOUT</h2><div class="sub">' + (farp ? 'ANVIL FARP  THE GROUND CREW CHANGE STORES AND REARM WHILE YOU STAY ON THE PAD' : 'SABER 2-1  CHOOSE STORES FOR THE SORTIE') + '</div>' +
        '<div class="presets">' + Object.keys(PRESETS).map((k) => '<button data-preset="' + k + '" class="' + (k === preset ? 'on' : '') + '">' + k + '</button>').join('') + '</div>' +
        '<div class="row"><div class="col" style="flex:0 0 300px">' + schematic(lo, sel) + '</div>' +
        '<div class="col"><div class="h">STATION ' + (sel + 1) + (sel === 1 || sel === 2 ? '  INBOARD' : '  OUTBOARD') + '</div><div class="opts">' +
          STORE_ORDER.map((k) => '<button data-store="' + k + '" class="' + (k === st.store ? 'on' : '') + '"' + (allowed(sel, k, k.startsWith('pod') ? (allowed(sel, k, st.wh) ? st.wh : 'he') : null) ? '' : ' disabled') + '>' + STORES[k].name + '</button>').join('') + '</div>' +
          (S.kind === 'rockets' ? '<div class="h">WARHEAD</div><div class="opts">' + WARHEAD_ORDER.map((w) => '<button data-wh="' + w + '" class="' + (w === st.wh ? 'on' : '') + '"' + (allowed(sel, st.store, w) ? '' : ' disabled') + '>' + WARHEADS[w].long + '</button>').join('') + '</div>' : '') +
          '<div class="h">CHIN GUN AND DISPENSERS</div>' +
          '<div class="step"><button data-ammo="-1">-</button><span class="v">' + lo.ammo + '</span><button data-ammo="1">+</button> 30 MM ROUNDS</div>' +
          '<div class="step"><button data-fl="-1">-</button><span class="v">' + lo.flares + '</span><button data-fl="1">+</button> FLARES</div>' +
        '</div><div class="col" style="flex:0 0 210px"><div class="h">PERFORMANCE</div>' +
          bar('WEIGHT', m, 5300, 7400, Math.round(m) + ' KG', false) +
          bar('ACCELERATION', P.accel, 0.6, 1.2, Math.round(P.accel * 100) + '%') +
          bar('TOP SPEED', P.speed, 0.85, 1.06, Math.round(P.speed * 100) + '%') +
          bar('CLIMB', P.climb, 0.6, 1.25, Math.round(P.climb * 100) + '%') +
          bar('ON STATION', endu, 25, 60, Math.round(endu) + ' MIN') +
          '<div class="sub" style="margin-top:10px">100% IS THE STANDARD CLOSE SUPPORT LOAD.</div>' + stockBlock(lo, stocks) + '</div></div>' +
        '<div class="go">' + (farp ? '' : '<button data-menu="1">OPERATIONS MENU</button>') + '<button class="fly" data-go="1"' + (over() ? ' disabled' : '') + '>' + (farp ? 'DONE' : 'FLY') + '  (ENTER)</button></div></div>';
    };
    el.addEventListener('click', (e) => {
      if (/** @type {HTMLElement} */ (e.target).closest('[data-menu]')) { location.href = location.pathname; return; }
      const b = /** @type {HTMLElement} */ (e.target).closest('[data-preset],[data-store],[data-wh],[data-ammo],[data-fl],[data-go],[data-st]'); if (!b) return;
      const d = /** @type {HTMLElement} */ (b).dataset;
      if (d.go) return finish();
      if (d.preset) Object.assign(lo, presetLoadout(d.preset));
      if (d.st) sel = +d.st;
      if (d.store) { const st = lo.stations[sel]; st.store = d.store; st.wh = STORES[d.store].kind === 'rockets' ? (allowed(sel, d.store, st.wh) ? st.wh || 'he' : 'he') : null; }
      if (d.wh) lo.stations[sel].wh = d.wh;
      if (d.ammo) lo.ammo = Math.max(CANNON_AMMO.min, Math.min(CANNON_AMMO.max, lo.ammo + +d.ammo * CANNON_AMMO.step));
      if (d.fl) lo.flares = Math.max(FLARES.min, Math.min(FLARES.max, lo.flares + +d.fl * FLARES.step));
      render();
    });
    render();
  });
}

/** Campaign stocks against what this loadout needs (the theatre's scarce munitions). */
function stockBlock(lo, stocks) {
  if (!stocks) return '';
  const d = stockDemand(lo), row = (k, name) => '<div class="kv"' + (d[k] > stocks[k] ? ' style="color:var(--warn)"' : '') + '><span>' + name + '</span><span>' + d[k] + ' / ' + stocks[k] + '</span></div>';
  return '<div class="h">THEATRE STOCKS</div>' + row('atgm', 'MISSILES') + row('lg', 'LG ROCKETS') + row('mines', 'MINES') + (d.atgm > stocks.atgm || d.lg > stocks.lg || d.mines > stocks.mines ? '<div class="sub" style="color:var(--warn)">NOT ENOUGH IN STOCK.</div>' : '');
}

/** Top-down gunship with the four pylons as clickable boxes labelled with their stores. */
function schematic(lo, sel) {
  const hud = 'var(--hud)', rule = '#4a5054', txt = '#d8d6cc';
  const xs = [42, 94, 206, 258];
  let s = '<svg width="300" height="300" viewBox="0 0 300 300">';
  s += '<circle cx="150" cy="120" r="104" fill="none" stroke="' + rule + '" stroke-dasharray="3 5"/>';
  s += '<path d="M140 30 L160 30 L166 150 L156 170 L154 280 L146 280 L144 170 L134 150 Z" fill="#2a2e31" stroke="' + txt + '" stroke-width="1.2"/>';
  s += '<line x1="128" y1="276" x2="172" y2="276" stroke="' + txt + '" stroke-width="1.2"/>';
  s += '<path d="M70 132 L230 132 L230 140 L70 140 Z" fill="#2a2e31" stroke="' + txt + '"/>';
  s += '<circle cx="150" cy="22" r="7" fill="none" stroke="' + txt + '"/><text x="150" y="12" fill="#8d8f88" font-size="9" text-anchor="middle" font-family="B612 Mono">GUN ' + lo.ammo + '</text>';
  lo.stations.forEach((st, i) => {
    const S = STORES[st.store], on = i === sel, x = xs[i];
    s += '<g class="pyl" data-st="' + i + '"><rect x="' + (x - 22) + '" y="146" width="44" height="64" fill="' + (on ? 'rgba(240,184,96,0.12)' : '#1d2023') + '" stroke="' + (on ? hud : rule) + '" stroke-width="' + (on ? 1.6 : 1) + '"/>' +
      '<text x="' + x + '" y="172" fill="' + (on ? hud : txt) + '" font-size="13" text-anchor="middle" font-family="B612 Mono" data-st="' + i + '">' + S.short + '</text>' +
      '<text x="' + x + '" y="190" fill="#8d8f88" font-size="9" text-anchor="middle" font-family="B612 Mono" data-st="' + i + '">' + (st.wh ? WARHEADS[st.wh].name : S.n ? 'x' + S.n : '') + '</text>' +
      '<text x="' + x + '" y="224" fill="#8d8f88" font-size="9" text-anchor="middle" font-family="B612 Mono">' + (i + 1) + '</text></g>';
  });
  return s + '</svg>';
}
