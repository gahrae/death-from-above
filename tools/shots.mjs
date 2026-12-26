// Scripted screenshot sets through headless Chrome on the real GPU.
// Usage: node tools/shots.mjs <set> [--out dir] [--seeds 1,2,3] [--w 1920 --h 1080] [--swiftshader]
// Starts its own static server on a free port, logs the WebGL renderer string, and fails loudly if it isn't the NVIDIA GPU.
import { serve } from '../serve.mjs';
import { runChrome, GPU_FLAGS, SWIFTSHADER_FLAGS, CHROME } from './cdp.mjs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const setName = args[0] || 'gpu';
const W = Number(opt('w', 1920)), H = Number(opt('h', 1080));
const soft = args.includes('--swiftshader');

const RENDERER = `(() => { const c = document.createElement('canvas'); const g = c.getContext('webgl2'); if (!g) return 'NO WEBGL2';
  const e = g.getExtension('WEBGL_debug_renderer_info'); const r = e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
  return r + ' | EXT_color_buffer_float=' + !!g.getExtension('EXT_color_buffer_float'); })()`;

/** Each set: (ctx) => [{ url, steps, name? }] */
const G0 = (body) => '(() => { const G = window.__game, w = G.world(), g = G.player(); ' + body + ' })()';
const SETS = {
  // M3: the battle. Start (masked at NOE), LOS debug view, the column under way, contacts, sensor view, the fight,
  // soldiers close up, popping up into the AA (RWR, tracers, a missile and flares), damage, then 200+ units perf.
  // M6: effects. An explosion sequence (a fuel truck on light ground, a tank by a wood on dark ground) frame by frame,
  // rotor wash at NOE over a field and over the river, muzzle flash and debris.
  // Structures (M7): a bridge and village houses before and after they come down, then the same region generated
  // again with that damage carried over (check M7-2).
// Campaign (M7-1): a whole farmland theatre in the browser. New campaign, then each turn: the theatre screen, the first
  // offer, briefing, loadout (limited by stocks), the operation resolved by knocking the enemy out as the gunship
  // would, the debrief, CONTINUE CAMPAIGN; requisition on the way (a wingman when it can be had). Ends at the theatre end.
  m7c: () => {
    const SAVE = 'dfa.campaign.v1';
    const over = '(JSON.parse(localStorage.getItem("' + SAVE + '") || "{}").over)';
    const steps = [
      { waitFor: 'document.querySelector("[data-id=camp-new]")', timeout: 60000 }, { shot: 'menu' },
      { eval: '(async () => { const C = await import("/src/campaign/campaign.js"); const s = C.newCampaign("regular", "shots-theatre"); localStorage.setItem("' + SAVE + '", C.serialise(s)); location.search = "?campaign"; return "new campaign"; })()' },
    ];
    for (let t = 1; t <= 9; t++) {
      steps.push(
        { waitFor: 'window.__game && window.__game.theatre && window.__game.theatre() && document.getElementById("theatre")', timeout: 90000 },
        { wait: 300 },
        { eval: '(() => { const s = JSON.parse(localStorage.getItem("' + SAVE + '")); return "turn " + s.turn + " front " + s.front.toFixed(2) + " rp " + s.rp + " over " + JSON.stringify(s.over) + " offers " + s.offers.map((o) => o.op + "@" + o.region).join(","); })()' },
        { shot: 'theatre-' + t },
        { eval: '(() => { if (' + over + ') return "over"; for (const id of ["wingman", "repair", "atgm", "cm"]) { const b = document.querySelector("[data-buy=" + id + "]"); if (b && !b.disabled) { b.click(); return "bought " + id; } } return "nothing bought"; })()' },
        { eval: '(() => { if (' + over + ') return "over"; document.querySelector("[data-fly]").click(); return "fly"; })()' },
        { waitFor: '(' + over + ') || (window.__game && window.__game.ready && document.getElementById("briefing"))', timeout: 120000 },
        ...(t === 1 || t === 5 ? [{ shot: 'briefing-' + t }] : []),
        { eval: '(() => { const b = document.querySelector("#briefing [data-a=fly]"); if (b) b.click(); return !!b; })()' },
        { waitFor: '(' + over + ') || document.getElementById("loadout")', timeout: 20000 },
        ...(t === 1 || t === 5 ? [{ shot: 'loadout-' + t }] : []),
        { eval: '(() => { const L = document.getElementById("loadout"); if (!L) return "no loadout"; const go = L.querySelector("[data-go]"); if (go.disabled) { [...L.querySelectorAll("[data-preset]")].find((b) => b.dataset.preset === "CLOSE SUPPORT").click(); } L.querySelector("[data-go]").click(); return "fly " + !document.getElementById("loadout"); })()' },
        { wait: 500 },
        ...(t === 5 ? [{ eval: G0('G.advance(20); const m = w.wing; if (m) G.camera(m.x, m.y, 1.6); return m ? "wingman " + m.order : "no wingman";') }, { wait: 500 }, { shot: 'wingman-' + t }] : []),
        { eval: G0('if (!w || !w.op) return "no op"; const op = w.op; if (op.def.id === "bridge") G.collapse("bridge", op.ctx.marks.bridge); for (let n = 0; n < 70 && !op.over; n++) { if (n % 2 === 0) for (const u of w.units) if (u.side === "red" && !u.offmap && !u.dmg.destroyed && !(u.inf && u.dmg.dead) && (n > 4 || !u.inf)) G.knock(u.id); G.advance(5); } G.debrief(); return JSON.stringify(G.op());') },
        { waitFor: '(' + over + ') || document.getElementById("debrief")', timeout: 30000 },
        { wait: 600 },
        ...(t === 1 || t === 4 ? [{ shot: 'debrief-' + t }] : []),
        { eval: '(() => { const b = document.querySelector("#debrief [data-a=camp]"); if (b) b.click(); return !!b; })()' },
      );
    }
    steps.push({ waitFor: 'document.getElementById("theatre")', timeout: 90000 }, { wait: 500 }, { shot: 'theatre-end' },
      { eval: 'localStorage.getItem("' + SAVE + '")' });
    return [{ name: 'm7-campaign', url: '/index.html', steps }];
  },
  m7dbg: () => [{ name: 'm7-dbg', url: '/index.html', steps: [
    { waitFor: 'document.querySelector("[data-id=camp-new]")', timeout: 60000 },
    { eval: '(async () => { window.__errs = []; const C = await import("/src/campaign/campaign.js"); const s = C.newCampaign("regular", "dbg"); localStorage.setItem("dfa.campaign.v1", C.serialise(s)); location.search = "?campaign"; return "ok"; })()' },
    { waitFor: 'window.__game && window.__game.theatre && window.__game.theatre()', timeout: 60000 },
    { eval: '(async () => { const errs = []; addEventListener("error", (e) => errs.push(String(e.message))); addEventListener("unhandledrejection", (e) => errs.push(String(e.reason && e.reason.stack || e.reason))); const b = document.querySelector("[data-fly]"); if (!b) return "no button"; b.click(); await new Promise((r) => setTimeout(r, 500)); return location.href + " errs " + errs.join(" | "); })()' },
    { wait: 3000 }, { eval: 'location.href' },
  ] }],
  // The theatre screen with damage in both regions and the front in the second (M7-2 on the strategic map).
  m7t: () => [{ name: 'm7-theatre', url: '/index.html', steps: [
    { waitFor: 'document.querySelector("[data-id=camp-new]")', timeout: 60000 },
    { eval: '(async () => { const C = await import("/src/campaign/campaign.js"); const s = C.newCampaign("veteran", "shots-t2"); s.turn = 6; s.front = 0.62; s.rp = 240; s.crew.pilot.xp = 150; s.crew.gunner.xp = 190; s.airframe = 0.7; s.threat.armour = 1; s.regions["1"] = { buildings: [3, 11, 12], bridges: [0], scars: [], wrecks: [{ k: "mbt", x: 700, y: 400, h: 0 }, { k: "ifv", x: 720, y: 430, h: 1 }] }; s.regions["2"] = { buildings: [3, 11, 12, 13, 21, 28], bridges: [], scars: [], wrecks: [{ k: "mbt", x: 900, y: 500, h: 0 }] }; s.history = [{ turn: 5, op: "armour", region: "ashwell", result: "DECISIVE", front: [0.48, 0.62], rp: 70, ignored: [], crewLost: false }]; s.offers = C.makeOffers(s); localStorage.setItem("dfa.campaign.v1", C.serialise(s)); location.search = "?campaign"; return "ok"; })()' },
    { waitFor: 'window.__game && window.__game.theatre && window.__game.theatre()', timeout: 60000 }, { wait: 400 }, { shot: 'theatre-damaged' },
  ] }],
  // The wingman in a campaign operation: following, then engaging at will.
  m7w: () => [{ name: 'm7-wingman', url: '/index.html', steps: [
    { waitFor: 'document.querySelector("[data-id=camp-new]")', timeout: 60000 },
    { eval: '(async () => { const C = await import("/src/campaign/campaign.js"); const s = C.newCampaign("regular", "shots-wing"); s.turn = 4; s.rp = 400; C.buy(s, "wingman"); s.offers = [{ op: "armour", region: "ashwell", note: "" }]; C.beginOp(s, s.offers[0]); localStorage.setItem("dfa.campaign.v1", C.serialise(s)); location.search = "?op=armour&camp=1&seed=1"; return "ok"; })()' },
    { waitFor: 'location.search.includes("camp") && window.__game && window.__game.ready && document.getElementById("briefing")', timeout: 90000 },
    { eval: 'document.querySelector("#briefing [data-a=fly]").click(); 1' }, { waitFor: 'document.getElementById("loadout")', timeout: 20000 },
    { eval: 'document.querySelector("#loadout [data-go]").click(); 1' }, { wait: 300 },
    { eval: G0('G.pause(true); G.advance(12); const m = w.wing; G.camera((g.x + m.x) / 2, (g.y + m.y) / 2, 3.2); return m.order + " " + Math.hypot(m.x - g.x, m.y - g.y).toFixed(0);') }, { wait: 500 }, { shot: 'wingman-follow' },
    { eval: G0('const m = w.wing; let r = []; for (let n = 0; n < 40 && !r.length; n++) { G.advance(5); r = w.units.filter((u) => u.side === "red" && !u.offmap && !u.inf && !u.dmg.destroyed); } const t = r[0]; g.x = t.x + 1000; g.y = t.y; g.vx = g.vy = 0; m.x = g.x + 30; m.y = g.y + 40; G.advance(1); w.step({ ...{ move: [0, 0], aim: [t.x, t.y], fire: false }, wing: 3 }); for (let n = 0; n < 60 && (m._rounds || 0) < 12; n++) G.advance(1); G.advance(0.3); G.camera(m.x + (t.x - m.x) * 0.15, m.y + (t.y - m.y) * 0.15, 1.6); return m.order + " target " + m.target + " fired " + m._rounds;') }, { wait: 500 }, { shot: 'wingman-engaging' },
  ] }],
  m7s: () => {
    const near = 'const m = G.map(), v = m.village; const S = G.structs(); ';
    return [{ name: 'm7-structures', url: '/index.html?range&shot&nohud&seed=2', steps: [
      { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
      { eval: G0('G.pause(true); const S = G.structs(); const b = S.bridges.find((q) => q.kind === 0); w.__br = b; G.camera(b.x, b.y, 3); return JSON.stringify(b);') },
      { wait: 400 }, { shot: 'bridge-before' },
      { eval: G0('return G.collapse("bridge", w.__br.i);') }, { eval: G0('G.advance(1.2); return 1;') }, { wait: 300 }, { shot: 'bridge-falling' },
      { eval: G0('G.advance(20); return 1;') }, { wait: 300 }, { shot: 'bridge-down' },
      { eval: G0('const m = G.map(), v = m.village; const near = m.buildings.map((b, i) => ({ i, d: Math.hypot(b.x - v.x, b.y - v.y), k: b.kind })).filter((o) => o.k !== "tower").sort((a, b) => a.d - b.d).slice(0, 6).map((o) => o.i); w.__vb = near; G.camera(v.x, v.y, 2.2); return JSON.stringify(near);') },
      { wait: 400 }, { shot: 'village-before' },
      { eval: G0('for (const i of w.__vb) G.collapse("building", i); G.advance(1.5); return 1;') }, { wait: 300 }, { shot: 'village-falling' },
      { eval: G0('G.advance(25); return JSON.stringify(G.structs().down);') }, { wait: 300 }, { shot: 'village-after' },
      { eval: G0('const v = G.map().village; G.camera(v.x, v.y, 5); return 1;') }, { wait: 300 }, { shot: 'village-after-close' },
      // M7-2: the same region generated again from its damage record (as a later operation there would be)
      { eval: G0('const rec = w.structs.record(); localStorage.setItem("dfa.m7s.view", JSON.stringify({ bx: w.__br.x, by: w.__br.y })); location.search = "?range&shot&nohud&seed=2&dmg=" + encodeURIComponent(JSON.stringify(rec)); return JSON.stringify(rec);') },
      { waitFor: 'location.search.includes("dmg=") && window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
      { eval: G0('G.pause(true); const S = w.structs; return JSON.stringify({ buildingsDown: S.buildings.filter((b) => b.down).map((b) => b.i), bridgesDown: S.bridges.filter((b) => b.down).map((b) => b.i) });') },
      { eval: G0('const p = JSON.parse(localStorage.getItem("dfa.m7s.view")); G.camera(p.bx, p.by, 3); return 1;') }, { wait: 400 }, { shot: 'reloaded-bridge' },
      { eval: G0('const v = G.map().village; G.camera(v.x, v.y, 2.2); return 1;') }, { wait: 400 }, { shot: 'reloaded-village' },
    ] }];
  },
  m6: () => {
    const seq = [0.05, 0.12, 0.25, 0.5, 0.9, 1.5, 2.5, 4, 8];
    const boom = (name, kind, dx, dy) => [
      { eval: G0('const x = g.x + ' + dx + ', y = g.y + ' + dy + '; const id = G.spawn("' + kind + '", x, y, 1.1); w.__boom = id; G.camera(x, y, 4); G.advance(0.5); return id;') },
      { eval: G0('G.knock(w.__boom); return "knocked";') },
      ...seq.flatMap((t, i) => [{ eval: G0('const u = w.unitById(w.__boom); G.camera(u.x, u.y, 4); G.advance(' + (i ? (t - seq[i - 1]).toFixed(2) : t) + '); return w.time.toFixed(2);') }, { shot: name + '-' + String(i).padStart(2, '0') + '-' + t + 's' }]),
    ];
    return [{ name: 'm6-explosion', url: '/index.html?range&shot&nohud', steps: [
      { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
      { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
      { eval: G0('G.pause(true); return "paused";') },
      ...boom('tanker', 'tanker', 180, -260),
      ...boom('mbt', 'mbt', -260, -120),
      // stress: twelve fuel explosions in view at once, frame time with the page running
      { eval: G0('const fx = G.effects(); G.camera(g.x, g.y - 150, 1); for (let i = 0; i < 12; i++) fx.explosion(g.x + (i % 4) * 60 - 90, g.y - 220 + Math.floor(i / 4) * 60, 1.5, true); G.pause(false); G.frameStats(1); return "bake ms " + fx.explMs.toFixed(0);') },
      { wait: 600 }, { shot: 'stress-0.6s' }, { wait: 3000 },
      { eval: '"stress frames " + JSON.stringify(window.__game.frameStats(300))' },
    ] }, { name: 'm6-wash', url: '/index.html?range&shot&nohud', steps: [
      { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
      { eval: G0('g.band = 0; g.alt = g.altFrom = g.altTo = 5; g.altT = 1; G.follow(); G.control({ aim: [g.x, g.y - 100] }); G.advance(3); G.camera(g.x, g.y, 5); return g.alt;') },
      { shot: 'wash-field' },
      { eval: G0('const r = G.map().river; const p = r && (r.pts || r.path || r)[Math.floor((r.pts || r.path || r).length / 2)]; if (p) { g.x = p[0] ?? p.x; g.y = p[1] ?? p.y; } G.follow(); G.advance(3); G.camera(g.x, g.y, 5); return JSON.stringify([g.x, g.y]);') },
      { shot: 'wash-river' },
      { eval: G0('G.follow(); G.control({ aim: [g.x, g.y - 120], fire: true }); G.advance(0.43); G.camera(g.x, g.y - 20, 5); return "firing";') },
      { shot: 'muzzle' },
    ] }];
  },
  // M5: operations. The menu; for each operation the briefing, one frame per phase with the task line and markers
  // (moved along by knocking targets out as the gunship would), and the debrief with its replay.
  m5: () => {
    const sets = [{ name: 'm5-menu', url: '/index.html', steps: [{ waitFor: 'document.querySelector("#menu")', timeout: 30000 }, { wait: 400 }, { shot: 'menu' }] }];
    sets.push({ name: 'm5-flow', url: '/index.html?op=convoy', steps: [{ waitFor: 'document.querySelector("#briefing")', timeout: 120000 }, { wait: 500 }, { shot: 'flow-briefing' },
      { eval: '(() => { document.querySelector("#briefing [data-a=fly]").click(); return "fly"; })()' }, { waitFor: 'document.querySelector("#loadout")', timeout: 5000 }, { wait: 300 }, { shot: 'flow-loadout' }] });
    const start = (id) => [
      { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
      { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
      { eval: G0('G.briefing(); return "briefing";') }, { wait: 900 }, { shot: id + '-0-briefing' },
      { eval: '(() => { document.querySelector("#briefing [data-a=fly]").click(); return "fly"; })()' }, { wait: 300 },
      { eval: '(() => { const b = document.querySelector("#loadout [data-go]"); if (b) b.click(); return "loadout done"; })()' }, { wait: 200 },
      { eval: G0('G.follow(); G.control({ aim: [g.x, g.y - 150] }); G.advance(6); return JSON.stringify(G.op());') }, { shot: id + '-1' },
    ];
    const end = (id) => [
      { eval: G0('G.follow(); G.advance(3); return JSON.stringify(G.op());') }, { shot: id + '-9-rtb' },
      { eval: G0('G.debrief(); return "debrief";') }, { wait: 4500 }, { shot: id + '-debrief' },
    ];
    // move the gunship (at LOW, nose on a point) d metres from a point towards another
    const put = 'const put = (p, from, d, band = 1) => { const L = Math.hypot(from.x - p.x, from.y - p.y) || 1; g.x = p.x + (from.x - p.x) / L * d; g.y = p.y + (from.y - p.y) / L * d; g.vx = g.vy = 0; g.band = band; g.alt = g.altFrom = g.altTo = band ? 30 : 5; g.altT = 1; g.heading = Math.atan2(p.x - g.x, -(p.y - g.y)); G.control({ aim: [p.x, p.y] }); }; const op = w.op, Z = op.ctx.zones, U = (t) => op.units(t).filter((u) => u && !u.dmg.destroyed);';
    sets.push({ name: 'm5-cas', url: '/index.html?op=cas&shot', steps: [...start('cas'),
      { eval: G0(put + 'put(Z.farm, Z.line, 950, 0); G.follow(); for (let n = 0; n < 90 && !(G.op().phase !== "recon"); n++) G.advance(1); G.advance(35); const b = U("blueVeh")[0]; if (b) put(Z.farm, b, Math.hypot(b.x - Z.farm.x, b.y - Z.farm.y) + 250, 0); G.follow(); G.advance(2); return JSON.stringify(G.op());') }, { shot: 'cas-2-assault' },
      { eval: G0(put + 'U("defenders").forEach((u, i) => { if (i % 5) G.knock(u.id); }); for (const u of U("mortar")) G.knock(u.id); for (let n = 0; n < 80 && !["counter", "rtb"].includes(G.op().phase) && !G.op().over; n++) G.advance(5); const c = U("counter").filter((u) => !u.offmap); for (let n = 0; n < 60 && !(U("counter").some((u) => !u.offmap)); n++) G.advance(1); const v = U("counter").find((u) => !u.offmap) || Z.farm; put(v, Z.farm, 900, 0); G.follow(); G.advance(4); return JSON.stringify(G.op());') }, { shot: 'cas-3-counter' },
      { eval: G0(put + 'for (const u of U("counter")) G.knock(u.id); for (let n = 0; n < 30 && !(G.op().phase !== "counter"); n++) G.advance(1); put(op.ctx.farp, Z.farm, 500, 0); return JSON.stringify(G.op());') },
      ...end('cas')] });
    sets.push({ name: 'm5-convoy', url: '/index.html?op=convoy&shot', steps: [...start('convoy'),
      { eval: G0(put + 'for (let n = 0; n < 120 && !(G.op().phase !== "ambush"); n++) G.advance(1); G.advance(45); const v = U("convoy").find((u) => !u.offmap); put(v, w.farps[0], 650); G.follow(); G.advance(3); return JSON.stringify(G.op());') }, { shot: 'convoy-2-strike' },
      { eval: G0(put + 'let k = 0; for (const u of U("supply")) if (!u.offmap && k++ < 4) G.knock(u.id); G.advance(3); return JSON.stringify(G.op());') }, { shot: 'convoy-3-stopped' },
      { eval: G0(put + 'put(w.farps[0], op.ctx.zones.exit, 500, 0); return JSON.stringify(G.op());') },
      ...end('convoy')] });
    sets.push({ name: 'm5-sead', url: '/index.html?op=sead&shot', steps: [...start('sead'),
      { eval: G0(put + 'put(Z.area, w.farps[0], 700, 0); G.follow(); G.advance(2); return JSON.stringify(G.op());') }, { shot: 'sead-1b-area' },
      { eval: G0(put + 'put(op.ctx.site, w.farps[0], 800, 1); G.follow(); for (let n = 0; n < 20 && !(G.op().phase !== "find"); n++) G.advance(0.5); G.advance(4); return JSON.stringify(G.op()) + " missiles " + w.missiles.list.length;') }, { shot: 'sead-2-strike' },
      { eval: G0(put + 'G.knock(op.units("radar")[0].id, "radar"); G.advance(2); for (const u of U("sams")) G.knock(u.id); put(w.farps[0], op.ctx.site, 400, 0); G.advance(2); return JSON.stringify(G.op());') },
      ...end('sead')] });
    return sets;
  },
  // M4: loadout screen; on the range: rockets (sight, salvo, impacts), a smoke screen, two laser missiles rippled at two
  // tanks; the sensor inset moving away from the cursor; the FARP rearming a damaged, empty gunship.
  m4: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'm4-' + s, url: '/index.html?shot&range&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
    { eval: G0('G.loadout(false); return "loadout";') }, { wait: 300 }, { shot: 's' + s + '-loadout' },
    { eval: '(() => { document.querySelector("#loadout [data-preset=\\"ANTI-ARMOUR\\"]").click(); document.querySelector("#loadout g[data-st=\\"3\\"]").dispatchEvent(new MouseEvent("click", { bubbles: true })); return "anti-armour, station 4"; })()' }, { wait: 200 }, { shot: 's' + s + '-loadout-aa' },
    { eval: '(() => { document.querySelector("#loadout [data-preset=\\"CLOSE SUPPORT\\"]").click(); document.querySelector("#loadout [data-go]").click(); return "fly"; })()' }, { wait: 200 },
    { eval: G0('const t = w.units.filter((u) => u.kind === "mbt")[1]; window.__t = t.id; g.band = 1; g.alt = g.altFrom = g.altTo = 30; g.altT = 1; G.camera((g.x + t.x) / 2, (g.y + t.y) / 2, 0.85); G.control({ aim: [t.x, t.y], weapon: 2 }); G.advance(0.01); G.control({ aim: [t.x, t.y] }); G.advance(2.5); const p = w.arm.predictRocket(g, [t.x, t.y]); return "rockets: marker " + (p ? Math.hypot(p.x - t.x, p.y - t.y).toFixed(1) + " m from the tank" : "none") + " wind " + JSON.stringify(w.wind);') }, { shot: 's' + s + '-rocket-sight' },
    { eval: G0('const t = w.unitById(window.__t); G.control({ aim: [t.x, t.y], fire: true }); G.advance(0.01); G.control({ aim: [t.x, t.y] }); G.advance(0.3); return "salvo away";') }, { shot: 's' + s + '-rocket-flight' },
    { eval: G0('G.advance(1.4); return "impacts";') }, { shot: 's' + s + '-rocket-impact' },
    { eval: G0('const t = w.unitById(window.__t); for (let i = 0; i < 4 && g.rkWh !== "smoke"; i++) { G.control({ aim: [t.x, t.y], weapon: 2 }); G.advance(0.01); } G.control({ aim: [t.x, t.y], fire: true }); G.advance(0.01); G.control({ aim: [t.x, t.y] }); G.advance(6); return "smoke clouds " + w.arm.smokes.length;') }, { shot: 's' + s + '-smoke' },
    { eval: G0('G.advance(40); return "smoke gone " + w.arm.smokes.length;') },
    // ripple: lock tank A, fire, lock tank B, fire; the laser stays on A until the first missile lands
    { eval: G0('const [a, b] = w.units.filter((u) => u.kind === "mbt" || u.kind === "ifv").slice(0, 2); window.__ab = [a.id, b.id]; g.lock = a.id; G.control({ aim: [a.x, a.y], weapon: 3 }); G.advance(0.01); G.control({ aim: [a.x, a.y], fire: true }); G.advance(0.01); G.control({ aim: [a.x, a.y] }); G.advance(1); g.lock = b.id; G.control({ aim: [b.x, b.y], fire: true }); G.advance(0.01); G.control({ aim: [b.x, b.y] }); G.advance(0.8); return "two missiles away, laser on " + (g.laser.id === a.id ? "A" : "?") + " " + g.laser.on;') }, { shot: 's' + s + '-ripple' },
    { eval: G0('const [a, b] = window.__ab.map((id) => w.unitById(id)); let n = 0; while (w.arm.atgms.length && n++ < 80) G.advance(0.2); G.advance(0.5); return "A " + a.lastResult + " B " + b.lastResult;') }, { shot: 's' + s + '-ripple-hits' },
    // sensor view with the cursor near the top right: the inset moves to the top left
    { eval: G0('G.follow(); const a = G.screenToWorld(0.86, 0.2); G.control({ aim: a }); G.sensor(true); G.advance(0.5); return "sensor with cursor top right";') }, { shot: 's' + s + '-sensor-left' },
    { eval: G0('G.sensor(false); G.control(null); return "off";') },
    // the FARP: a damaged, empty gunship lands on the pad
    { eval: G0('const f = w.farps[0]; if (!f) return "no farp"; g.x = f.x + 2; g.y = f.y + 1; g.vx = g.vy = 0; g.band = 0; g.alt = g.altFrom = g.altTo = 5; g.altT = 1; g.ammo = 40; g.flares = 4; for (const st of g.stations) st.n = 0; g.dmg.hp.hyd = 0.3; g.dmg.hp.eng2 = 0.4; g.dmg.fuel = 600; G.control({ aim: [f.x, f.y - 100] }); G.advance(5); return "farp " + JSON.stringify(g.farp && { on: g.farp.on, prog: g.farp.prog });') }, { shot: 's' + s + '-farp' },
    { eval: G0('G.advance(40); return "farp later " + JSON.stringify(g.farp.prog) + " stations " + JSON.stringify(g.stations.map((s) => s.n));') }, { shot: 's' + s + '-farp-done' },
  ] })),
  m3: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'm3-' + s, url: '/index.html?shot&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
    { eval: G0('G.advance(1); return "start " + JSON.stringify(G.battle());') }, { shot: 's' + s + '-start' },
    { eval: G0('G.camera(g.x, g.y, 0.42); return "los " + JSON.stringify(G.losView(true, 1400));') }, { shot: 's' + s + '-los-noe' },
    { eval: G0('g.band = 2; g.alt = g.altFrom = g.altTo = 150; return "los high " + JSON.stringify(G.losView(true, 1400));') }, { shot: 's' + s + '-los-high' },
    { eval: G0('G.losView(false); g.band = 0; g.alt = g.altFrom = g.altTo = 5; G.follow(); G.advance(20); return "t20 " + JSON.stringify(G.battle());') }, { shot: 's' + s + '-t20' },
    // the column, as the coalition sees it, and as it really is
    { eval: G0('const red = w.units.filter((u) => u.side === "red" && !u.offmap && !u.inf && u.kind !== "aa_towed"); const open = red.filter((u) => w.terrain.matAt(u.x, u.y) !== 3); const c = open[Math.floor(open.length / 2)] || red[0]; window.__col = { x: c.x, y: c.y }; G.camera(c.x, c.y, 1.0); return "column at " + (c.x | 0) + "," + (c.y | 0) + " contacts " + w.spot.table("blue").size;') }, { shot: 's' + s + '-column-known' },
    { eval: G0('G.showAll(true); G.render(); return "show all";') }, { shot: 's' + s + '-column-all' },
    { eval: G0('G.showAll(false); G.follow(); G.advance(25); return "t45 " + JSON.stringify(G.battle());') }, { shot: 's' + s + '-t45' },
    // the fight at the village edge: tracers both ways, soldiers
    { eval: G0('const b = w.units.filter((u) => u.side === "blue" && u.inf && !u.dmg.dead); const u = b[0]; G.camera(u.x, u.y, 1.6); G.advance(0.4); return "front " + JSON.stringify(G.battle());') }, { shot: 's' + s + '-front' },
    { eval: G0('const b = w.units.filter((u) => u.side === "blue" && u.inf); const u = b[0]; G.camera(u.x + 2, u.y + 1, 6); G.advance(0.3); return "squad close-up";') }, { shot: 's' + s + '-troops' },
    { eval: G0('const r = w.units.filter((u) => u.side === "red" && u.inf && w.terrain.matAt(u.x, u.y) !== 3); const u = r.find((q) => q.dmg.dead) || r[0]; if (!u) return "no red infantry"; G.showAll(true); G.camera(u.x, u.y, 5); G.render(); G.showAll(false); return "red infantry " + (u.dmg.dead ? "dead" : u.pose);') }, { shot: 's' + s + '-troops-red' },
    // the sensor view on a seen contact
    { eval: G0('G.follow(); const c = [...w.spot.table("blue").values()].filter((c) => c.id && c.seen && c.kind !== "soldier" && w.terrain.matAt(c.x, c.y) !== 3).sort((a, b) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y))[0]; if (!c) return "no contact"; G.control({ aim: [c.x, c.y] }); G.sensor(true); G.advance(1.6); return "sensor on " + c.kind + " at " + (Math.hypot(c.x - g.x, c.y - g.y) | 0) + " m cls " + c.cls;') }, { shot: 's' + s + '-sensor' },
    { eval: G0('G.sensor(false); G.control(null); return "sensor off";') },
    // pop up to HIGH and turn towards the AA site: radar track, AA fire, a missile, then flares
    { eval: G0('const aa = w.units.find((u) => u.kind === "aa_towed"); g.band = 2; g.alt = g.altFrom = g.altTo = 150; let launch = false, track = false; const t0 = w.time; G.control({ aim: [aa.x, aa.y] }); for (let i = 0; i < 80 && !launch; i++) { G.advance(0.25); track = track || w.units.some((u) => u.radarTrack); launch = w.missiles.list.length > 0; } return "high for " + (w.time - t0).toFixed(1) + " s track " + track + " missile " + launch + " " + JSON.stringify(g.dmg.hp);') }, { shot: 's' + s + '-aa' },
    { eval: G0('G.control({ aim: g._aim, cm: true }); G.advance(0.7); G.control({ aim: g._aim }); G.advance(0.5); return "flares " + g.flares + " missiles " + w.missiles.list.length;') }, { shot: 's' + s + '-flares' },
    { eval: G0('G.advance(6); return "after " + JSON.stringify(g.dmg.hp) + " down " + g.dmg.down;') }, { shot: 's' + s + '-damage' },
  ] })),
  // M3-3: 200+ units at 60 fps (scale 3, everything shown), real-time frames over the battle
  'm3-perf': () => [{ name: 'm3-perf', url: '/index.html?shot&seed=1&scale=3&all', steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: G0('G.advance(40); const n = w.units.filter((u) => !u.offmap).length; const b = w.units.filter((u) => u.side === "blue"); let cx = 0, cy = 0; for (const u of b) { cx += u.x; cy += u.y; } G.camera(cx / b.length, cy / b.length, 0.35); return "units on map " + n + " total " + w.units.length;') },
    { eval: 'window.__game.state.frameTimes.length = 0; "reset"' }, { wait: 12000 },
    { eval: G0('return "units " + w.units.filter((u) => !u.offmap).length + " frames " + JSON.stringify(G.frameStats(600)) + " battle " + JSON.stringify(G.battle());') }, { shot: 'perf' },
  ] }],
  // M1 checks: for each seed a full view at zoom 1 (village), a 2x view of a busy area, the 10 m grid, colour stats
  m1: ({ seeds }) => (seeds.length ? seeds : ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']).map((s) => ({ name: 'm1-' + s, url: '/index.html?shot&free&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
    { eval: 'const m = window.__game.map(); window.__game.camera(m.village.x + 150, m.village.y + 60, 1); "stats " + JSON.stringify(window.__game.colourStats())' }, { shot: 's' + s + '-z1' },
    { eval: 'const m1 = window.__game.map(); window.__game.camera(m1.village.x, m1.village.y, 0.5); "stats-z0.5 " + JSON.stringify(window.__game.colourStats())' }, { shot: 's' + s + '-z05' },
    { eval: 'const u = window.__game.units()[0]; window.__game.camera(u.x, u.y, 2); 1' }, { shot: 's' + s + '-z2-units' },
    { eval: 'const m2 = window.__game.map(); window.__game.camera(m2.village.x, m2.village.y, 2); 1' }, { shot: 's' + s + '-z2-village' },
    { eval: 'const u2 = window.__game.units()[0]; window.__game.camera(u2.x, u2.y, 1.5); window.__game.grid(1)' }, { shot: 's' + s + '-grid' },
    { eval: 'window.__game.grid(0)' },
  ] })),
  // panning frame rate at 1080p over the whole map
  perf: ({ seeds }) => [{ name: 'perf', url: '/index.html?free&seed=' + (seeds[0] || '1'), steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__game.camera(400, 400, 1); window.__game.pan(160, 110); 1' }, { wait: 2000 }, { eval: 'window.__game.frameStats(1); 1' }, { wait: 8000 },
    { eval: '"frames " + JSON.stringify(window.__game.frameStats(900)) + " fps " + window.__game.info().fps' },
    { eval: 'window.__game.camera(800, 800, 0.5); 1' }, { wait: 4000 }, { eval: '"z0.5 " + JSON.stringify(window.__game.frameStats(400))' },
  ] }],
  // Terrain views of one seed: overview at zoom 0.3, zoom 1 at the village, a 2x-zoomed detail, the 10 m grid.
  terrain: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'terrain-' + s, url: '/index.html?shot&free&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 }, { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
    { eval: 'window.__game.camera(800, 800, 0.3)' }, { shot: 's' + s + '-overview' },
    { eval: 'const m = window.__game.map(); window.__game.camera(m.village.x, m.village.y, 1)' }, { shot: 's' + s + '-village' },
    { eval: 'const m2 = window.__game.map(); window.__game.camera(m2.village.x + 120, m2.village.y + 60, 1.5)' }, { shot: 's' + s + '-zoom' },
    { eval: 'const m3 = window.__game.map(); const b = m3.bridges[0]; window.__game.camera(b.x, b.y, 1)' }, { shot: 's' + s + '-bridge' },
    { eval: 'const m4 = window.__game.map(); const f = m4.forestSeeds && m4.forestSeeds[0]; window.__game.camera(f ? f.x : 800, f ? f.y : 800, 1.5)' }, { shot: 's' + s + '-forest' },
    { eval: 'const m5 = window.__game.map(); const p5 = m5.river.pts[Math.floor(m5.river.pts.length * 0.45)]; window.__game.camera(p5.x, p5.y, 1.5)' }, { shot: 's' + s + '-river' },
    { eval: 'const u = window.__game.units()[0]; u ? window.__game.camera(u.x, u.y, 1.5) : 0' }, { shot: 's' + s + '-units' },
    { eval: 'const u2 = window.__game.units()[0]; u2 ? window.__game.camera(u2.x, u2.y, 1.0) : 0' }, { shot: 's' + s + '-units-z1' },
    { eval: 'const u3 = window.__game.units()[0]; u3 ? window.__game.camera(u3.x, u3.y, 4) : 0' }, { shot: 's' + s + '-units-4x' },
    { eval: 'const u4 = window.__game.units()[0]; window.__game.camera(u4 ? u4.x : 800, u4 ? u4.y : 800, 1); window.__game.grid(1)' }, { shot: 's' + s + '-grid' },
  ] })),
  // Layout debug view per seed (not the game look).
  layout: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'layout-' + s, url: '/bake/layout.html?seed=' + s + '&px=0.6', w: 960, h: 960, steps: [{ waitFor: 'window.DONE', timeout: 60000 }, { eval: 'JSON.stringify(window.DONE)' }, { shot: 'layout-' + s }] })),
  // M2: the target range, scripted: start view, a led burst on the moving truck (tracers in flight), the MBT nose-on
  // (no penetration), its tracks from the side (mobility kill), the IFV and a parked truck, then burning wrecks.
  m2: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'm2-' + s, url: '/index.html?shot&range&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__game.failed ? "FAILED: " + window.__game.failed : JSON.stringify(window.__game.info())' },
    { eval: 'window.__game.advance(1.0); "units " + window.__game.world().units.map(u => u.id + ":" + u.kind).join(" ")' }, { shot: 's' + s + '-start' },
    { eval: '"truck lead burst " + JSON.stringify(window.__game.engage(1, 2.1, { lead: true, burst: 1 }))' }, { shot: 's' + s + '-lead' },
    { eval: '"truck lead " + JSON.stringify(window.__game.engage(1, 6, { lead: true, burst: 1 }))' },
    { eval: '"mbt front " + JSON.stringify(window.__game.engage(3, 6, { lead: false, burst: 2 }))' }, { shot: 's' + s + '-mbt-front' },
    { eval: '(() => { const g = window.__game.player(), u = window.__game.world().unitById(4); const r = window.__game.engage(4, 9, { lead: false, burst: 2, aimOffset: [Math.cos(u.heading) * 1.5, Math.sin(u.heading) * 1.5] }); return "mbt tracks " + JSON.stringify(r); })()' },
    { eval: '"ifv " + JSON.stringify(window.__game.engage(5, 6, { lead: false, burst: 2 }))' },
    { eval: '"truck parked " + JSON.stringify(window.__game.engage(6, 4, { lead: false, burst: 1 }))' },
    { eval: 'window.__game.advance(6); const w = window.__game.world(); "states " + w.units.map(u => u.id + ":" + u.kind + ":" + (u.dmg.destroyed ? "DESTROYED" : [u.dmg.mobility && "MOB", u.dmg.firepower && "FP", u.dmg.bailed && "BAILED"].filter(Boolean).join("+") || "ok")).join(" ") + " ammo " + window.__game.player().ammo' },
    { shot: 's' + s + '-wrecks' },
    { eval: 'const w2 = window.__game.world(), d = w2.units.find(u => u.wreck) || w2.units[0]; window.__game.camera(d.x - 8, d.y + 12, 1.5); window.__game.advance(0.05); "zoom on " + d.kind' }, { shot: 's' + s + '-smoke' },
    { eval: 'window.__game.state.renderer.noFxShadow = true; window.__game.render(); "no smoke shadow"' }, { shot: 's' + s + '-smoke-noshadow' },
    { eval: 'window.__game.state.renderer.noFxShadow = false; "x"' },
    { eval: 'window.__game.follow(); window.__game.grid(1); window.__game.advance(0.1); "grid"' }, { shot: 's' + s + '-grid' },
    // livestock: fire a burst into the nearest herd; close-up of the dead (on their sides, blood) and the panicking rest
    { eval: '(() => { const G = window.__game, w = G.world(), g = G.player(); const live = w.animals.filter((a) => !a.dead && a.kind === 0); live.sort((a, b) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y)); const c = live[0]; if (!c) return "no cows"; window.__herd = { x: c.x, y: c.y }; const r = G.fireAt(c.x, c.y, 3.2, 1); const dead = w.animals.filter((a) => a.dead); return "herd at " + (Math.hypot(c.x - g.x, c.y - g.y) | 0) + " m: " + JSON.stringify(r) + " dead " + dead.length + " panicking " + w.animals.filter((a) => a.panic > 0).length; })()' },
    { eval: 'window.__game.camera(window.__herd.x, window.__herd.y, 3); window.__game.advance(2.5); "herd close-up"' }, { shot: 's' + s + '-herd' },
    { eval: 'window.__game.follow(); "follow"' },
    // frame time in combat: real-time frames while firing continuously at the second truck with four wrecks burning
    { eval: '(() => { const G = window.__game, u = G.world().unitById(2); G.grid(0); G.player().burstIdx = 3; G.player().ammo = 450; G.player().lock = 2; G.control((wd) => { const L = wd.leadFor(u); return { aim: L ? [L.x, L.y] : [u.x, u.y], fire: true }; }); window.__t0 = performance.now(); G.state.frameTimes.length = 0; return "combat perf start"; })()' },
    { waitFor: 'performance.now() > window.__t0 + 5000', timeout: 20000 },
    { eval: '"combat frames " + JSON.stringify(window.__game.frameStats(600)) + " particles " + window.__game.state.effects.particles.length' }, { shot: 's' + s + '-combat' },
  ] })),
  // Real input events (CDP): mouse aim, W held, R climb, Tab burst, T lock, left button fire, wheel zoom.
  input: () => [{ name: 'input', url: '/index.html?shot&seed=1', steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: 'window.__p0 = { ...window.__game.player() }; "start " + JSON.stringify({ x: __p0.x | 0, y: __p0.y | 0, band: __p0.band, ammo: __p0.ammo })' },
    { mouse: { type: 'move', x: 1400, y: 300 } }, { wait: 300 },
    { key: 'w', code: 'KeyW', vk: 87, type: 'down' }, { wait: 2000 }, { key: 'w', code: 'KeyW', vk: 87, type: 'up' },
    { key: 'r', code: 'KeyR', vk: 82 }, { key: 'Tab', code: 'Tab', vk: 9 }, { key: 't', code: 'KeyT', vk: 84 },
    { mouse: { type: 'down', x: 1400, y: 300 } }, { wait: 1500 }, { mouse: { type: 'up', x: 1400, y: 300 } },
    { mouse: { type: 'wheel', x: 1400, y: 300, deltaY: 300 } }, { wait: 1500 },
    { eval: '(() => { const g = window.__game.player(), p = window.__p0, w = window.__game.world(); return "after " + JSON.stringify({ moved: Math.hypot(g.x - p.x, g.y - p.y) | 0, speed: Math.hypot(g.vx, g.vy).toFixed(1), band: g.band, alt: g.alt.toFixed(1), burstIdx: g.burstIdx, lock: g.lock, fired: w.stats.fired, ammo: g.ammo, zoom: window.__game.state.cam.zoom.toFixed(2), headingDeg: (g.heading * 180 / Math.PI).toFixed(0) }); })()' },
    { shot: 'input' },
  ] }],
  // Livestock close-ups: half of the nearest herd killed (on their sides, blood), at gameplay zoom 1.5 and at 3.
  animals: ({ seeds }) => (seeds.length ? seeds : ['1']).map((s) => ({ name: 'animals-' + s, url: '/index.html?shot&nohud&seed=' + s, steps: [
    { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
    { eval: '(() => { const G = window.__game, w = G.world(), g = G.player(); for (const kind of [0, 1]) { const L = w.animals.filter((a) => a.kind === kind); if (!L.length) continue; L.sort((a, b) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y)); const c = L[0]; const herd = w.animalsNear(c.x, c.y, 25).filter((a) => a.kind === kind); herd.forEach((a, i) => { if (i % 2 === 0) { a.dead = true; w.events.push({ t: "animal", x: a.x, y: a.y, kind: a.kind }); } }); window["__h" + kind] = { x: c.x, y: c.y, n: herd.length }; } G.advance(0.2); return JSON.stringify([window.__h0, window.__h1]); })()' },
    { eval: 'window.__game.camera(window.__h0.x, window.__h0.y, 1.5); "cows z1.5"' }, { shot: 'cows-z15' },
    { eval: 'window.__game.camera(window.__h0.x, window.__h0.y, 3); "cows z3"' }, { shot: 'cows-z3' },
    { eval: 'window.__h1 ? (window.__game.camera(window.__h1.x, window.__h1.y, 3), "sheep z3") : "no sheep"' }, { shot: 'sheep-z3' },
  ] })),
  // M0: proves the GPU path and the screenshot pipeline.
  gpu: () => [{ url: '/index.html?shot', steps: [{ waitFor: 'window.__game && window.__game.ready', timeout: 30000 }, { eval: 'JSON.stringify(window.__game.info())' }, { shot: 'gpu-boot' }] }],
};

const set = SETS[setName];
if (!set) { console.error('unknown set ' + setName + '; sets: ' + Object.keys(SETS).join(', ')); process.exit(2); }
const out = resolve(opt('out', resolve(ROOT, 'docs/shots', setName)));
const server = await serve(ROOT, 0);
const base = 'http://127.0.0.1:' + server.address().port;
let failed = false;
try {
  for (const job of set({ seeds: (opt('seeds', '') || '').split(',').filter(Boolean) })) {
    const t0 = Date.now();
    const r = await runChrome({ chrome: CHROME.shell, url: base + job.url, outDir: out, flags: soft ? SWIFTSHADER_FLAGS : GPU_FLAGS, width: job.w || W, height: job.h || H,
      steps: [{ eval: RENDERER }, ...job.steps] });
    const gpu = String(r.results[0]);
    console.log('[' + (job.name || job.url) + '] renderer: ' + gpu + ' (' + (Date.now() - t0) + ' ms)');
    if (!soft && !/NVIDIA/.test(gpu)) { console.error('NOT THE NVIDIA GPU: ' + gpu); failed = true; }
    for (const x of r.results.slice(1)) console.log('  ' + (typeof x === 'string' ? x : JSON.stringify(x)));
    for (const l of r.logs) console.log('  log ' + l);
    if (r.logs.some((l) => l.startsWith('EXC') || l.startsWith('error'))) failed = true;
    if (r.results.some((x) => typeof x === 'string' && (x.startsWith('ERR') || x.startsWith('TIMEOUT') || x.startsWith('SAVE FAILED')))) failed = true;
  }
} finally { server.close(); }
console.log(failed ? 'FAILED' : 'ok: ' + out);
process.exit(failed ? 1 : 0);
