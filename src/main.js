// Boot, loading screen, fixed-step loop (120 Hz with render interpolation), pause on focus loss, test hooks.
import { World, SIM_DT, idleControls } from './sim/world.js';
import { Terrain } from './sim/terrain.js';
import { altScale, bearing } from './sim/flight.js';
import { TUNING } from './data/tuning.js';
import { Input } from './input.js';
import { settings, hudColour } from './settings.js';
import { rendererString } from './gfx/gl.js';
import { Renderer, BASE_PPM } from './gfx/renderer.js';
import { bakeTerrain, rebakeArea } from './gfx/bake/terrain.js';
import { Effects } from './gfx/effects.js';
import { Animals } from './gfx/animals.js';
import { HudRenderer } from './ui/hud.js';
import { drawGameHud } from './ui/gamehud.js';
import { Audio } from './audio/audio.js';
import { Rng } from './sim/rng.js';
import { setupBattle, setupRange as rangeScenario } from './sim/scenario.js';
import { Troops } from './gfx/troops.js';
import { UNIT_CLASSES } from './data/units.js';
import { showLoadout, savedLoadout } from './ui/loadout.js';
import { presetLoadout } from './data/stores.js';
import { OPS, OP_ORDER, startOperation } from './ops/index.js';
import { showMenu, showBriefing, showDebrief } from './ui/screens.js';
import { showTheatre, chooseDifficulty } from './ui/theatre.js';
import { newCampaign, applyResult, beginOp, abandonOp, THEATRES, regionById } from './campaign/campaign.js';
import { loadCamp, saveCamp, clearCamp, applySortie, restoreRegion, collectOutcome } from './campaign/page.js';
import { stockDemand } from './data/stores.js';

const MAX_STEPS = 12;
const params = new URLSearchParams(location.search);
const OP_ID = params.get('op') && OPS[params.get('op')] ? params.get('op') : null;
const CAMP = OP_ID && params.has('camp') ? loadCamp() : null; // flying a campaign operation
const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('view'));
const loadingEl = /** @type {HTMLElement} */ (document.getElementById('loading'));
const hudText = /** @type {HTMLElement} */ (document.getElementById('hud-text'));

export function setLoading(frac, stage) {
  /** @type {HTMLElement} */ (loadingEl.querySelector('.bar div')).style.width = Math.round(frac * 100) + '%';
  if (stage) /** @type {HTMLElement} */ (loadingEl.querySelector('.stage')).textContent = stage;
}
function fail(msg) {
  if (window.__game) window.__game.failed = msg;
  loadingEl.classList.add('error'); loadingEl.classList.remove('hidden');
  /** @type {HTMLElement} */ (loadingEl.querySelector('.stage')).textContent = msg;
  console.error(msg);
}

const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: true, preserveDrawingBuffer: params.has('shot'), powerPreference: 'high-performance' });
if (!gl) {
  fail('WebGL2 is required and is not available in this browser.\nTry a current Chrome, Edge or Firefox with hardware acceleration enabled.');
  throw new Error('no webgl2');
}
document.documentElement.style.setProperty('--hud', hudColour());

const state = {
  world: new World({ seed: params.get('seed') || 1 }),
  input: new Input(canvas),
  paused: false, ready: false,
  acc: 0, last: 0, fps: 0, frameMs: 0, frames: 0, fpsT: 0,
  map: null, terrain: null, renderer: null,
  cam: { x: 800, y: 800, zoom: 1, tz: 1 },
  bakeMs: 0, genMs: 0, frameTimes: [],
  mode: params.has('free') ? 'free' : 'fly', // 'fly' (gunship) or 'free' (M1 free camera)
  effects: null, hud: null, audio: new Audio(),
  scripted: null,  // controls set by test hooks: {aim, fire, move, ...}
  mouseSeen: false, look: { x: 0, y: 0 }, shake: 0,
  troopList: [], messages: [], sensor: null, sensorRT: null,
};
const CAM = TUNING.camera;
const ZOOM_MIN = params.has('free') ? 0.3 : CAM.zoomMin, ZOOM_MAX = CAM.zoomMax;

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

const lerp = (a, b, t) => a + (b - a) * t;
const wrapAng = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const lerpAng = (a, b, t) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * t; };
/** Sim state -> sprites for the renderer (interpolated between the last two ticks). */
/** What the player gets to see: friendly units, and enemy units the coalition has spotted (or wrecks it knows of). */
function shown(w, u) {
  if (u.offmap) return false;
  if (u.side !== 'red' || w.showAll || params.has('all')) return true;
  const c = w.spot.get('blue', u.id);
  if (c && (c.seen || c.wreck)) return true;
  if (u.wreck && u.seenWreck) return true;
  const g = w.player; return !!g && Math.hypot(u.x - g.x, u.y - g.y) < 60;
}
function drawables(alpha) {
  const w = state.world, out = [], troops = state.troopList; troops.length = 0;
  const us = state.renderer && state.renderer.sprites;
  for (const u of w.units) {
    if (!shown(w, u)) continue;
    if (u.wreck) u.seenWreck = true;
    const x = lerp(u._px ?? u.x, u.x, alpha), y = lerp(u._py ?? u.y, u.y, alpha), heading = lerpAng(u._ph ?? u.heading, u.heading, alpha);
    if (u.inf) {
      const fired = w.time - (u.firedT ?? -9);
      troops.push({ x, y, heading, pose: u.dmg.dead ? 2 : u.pose === 'prone' ? 1 : 0, blue: u.side === 'blue', seed: (u.id * 0.6180339) % 1, flash: fired < 0.05 ? 1 : 0, launcher: u.role === 'rpg' || u.role === 'manpads' });
      continue;
    }
    const burn = u.wreck ? Math.min(1, (w.time - u.wreck.t) / 2.5) : u.dmg.burning > 0 ? Math.min(0.5, u.dmg.burning / 20) : 0;
    // coalition vehicles use the tan-painted sprites when they have been baked
    const tan = u.side === 'blue' && us && (us.sets[u.kind + '_tan'] || us.sets[u.kind + '_tan_hull']) ? u.kind + '_tan' : u.kind;
    out.push({ kind: tan, x, y, heading, turret: wrapAng((u.turret ?? u.heading) - u.heading), burn, toss: u.wreck && u.wreck.turretToss });
  }
  const g = w.player;
  if (g) {
    const alt = lerp(g._palt ?? g.alt, g.alt, alpha), low = TUNING.gunship.bands[1].alt;
    out.push({ kind: 'gunship', x: lerp(g._px ?? g.x, g.x, alpha), y: lerp(g._py ?? g.y, g.y, alpha), heading: lerpAng(g._ph ?? g.heading, g.heading, alpha),
      alt: Math.max(alt, 0.6), shadowAlt: Math.min(alt, low * TUNING.gunship.shadowCapLow), rotor: g.rotor, scale: altScale(alt) });
  }
  const m = w.wing;
  if (m && !m.down) out.push({ kind: 'gunship', x: m.x, y: m.y, heading: m.heading, alt: Math.max(m.alt, 0.6), shadowAlt: Math.min(m.alt, TUNING.gunship.bands[1].alt * TUNING.gunship.shadowCapLow), rotor: m.rotor, scale: altScale(m.alt) });
  return out;
}
function toScreen(x, y) { const sc = BASE_PPM * state.cam.zoom; return [(x - state.cam.x) * sc + canvas.width / 2, (y - state.cam.y) * sc + canvas.height / 2]; }
function toWorld(sx, sy) { const sc = BASE_PPM * state.cam.zoom; return [(sx - canvas.width / 2) / sc + state.cam.x, (sy - canvas.height / 2) / sc + state.cam.y]; }
function render(alpha) {
  resize();
  const R = state.renderer; if (!R) return;
  const flying = state.mode === 'fly' && state.world.player;
  if (flying) { R.units = drawables(alpha); R.world = state.world; R.alphaT = alpha; }
  const cam = state.shake > 0.01 ? { ...state.cam, x: state.cam.x + (Math.random() - 0.5) * state.shake, y: state.cam.y + (Math.random() - 0.5) * state.shake } : state.cam;
  R.render(cam, canvas.width, canvas.height);
  const inset = flying && state.sensorOn ? renderSensor(R) : null;
  if (flying && state.hud && !params.has('nohud')) {
    const w = state.world, g = w.player, dpr = canvas.width / Math.max(1, canvas.clientWidth);
    const m = state.scripted && state.lastAim ? toScreen(state.lastAim[0], state.lastAim[1]) : [state.input.mouse.x, state.input.mouse.y];
    const lu = g.lock >= 0 ? w.unitById(g.lock) : null;
    drawGameHud(state.hud, { world: w, toScreen, scale: BASE_PPM * state.cam.zoom, w: canvas.width, h: canvas.height, dpr, mouse: m, colour: hudColour(),
      impact: g.weapon === 0 ? w.predictImpact() : null, lead: lu ? w.leadFor(lu) : null,
      ccip: g.weapon === 1 ? w.arm.predictRocket(g, g._aim || [g.x, g.y]) : g.weapon === 3 && g.special === 'gunpod' ? w.arm.predictGunPod(g, g._aim || [g.x, g.y]) : null, fps: (settings.showFps || params.has('fps')) ? state.fps : 0,
      task: w.op ? w.op.task() : state.task, markers: w.op ? w.op.markers() : null, assist: settings.assist, messages: state.messages });
    if (inset) drawSensorHud(state.hud, inset, w, dpr);
    state.hud.flush(canvas.width, canvas.height);
  }
}
// ---- sensor view: a magnified picture of the ground around the aim point in an inset (top right, ~40 % of the height)
const SENSOR_MAG = 5;
function sensorGeom() {
  const H = canvas.height, s = Math.round(H * 0.4), dpr = canvas.width / Math.max(1, canvas.clientWidth), m = Math.round(16 * dpr);
  const right = { x: canvas.width - s - m, y: m }, left = { x: m, y: m + Math.round(64 * dpr) };
  // keep the inset off the cursor: move it to the other top corner when the cursor comes near it
  const [mx, my] = state.scripted && state.lastAim ? toScreen(state.lastAim[0], state.lastAim[1]) : [state.input.mouse.x, state.input.mouse.y], pad = 40 * dpr;
  const near = (r) => mx > r.x - pad && mx < r.x + s + pad && my > r.y - pad && my < r.y + s + pad;
  if (state.sensorSide !== 'left' && near(right)) state.sensorSide = 'left';
  else if (state.sensorSide === 'left' && near(left)) state.sensorSide = 'right';
  const p = state.sensorSide === 'left' ? left : right;
  return { x: p.x, y: p.y, s };
}
/** Radius (m) of ground the sensor sees. */
function sensorField() { const s = sensorGeom().s; return s / 2 / (BASE_PPM * Math.max(state.cam.zoom * SENSOR_MAG, 3)); }
function renderSensor(R) {
  const gl2 = gl, G = sensorGeom(), g = state.world.player; if (!g) return null;
  if (!state.sensorRT || state.sensorRT.s !== G.s) {
    if (state.sensorRT) { gl2.deleteTexture(state.sensorRT.tex); gl2.deleteFramebuffer(state.sensorRT.fb); }
    const tex = gl2.createTexture(); gl2.bindTexture(gl2.TEXTURE_2D, tex); gl2.texStorage2D(gl2.TEXTURE_2D, 1, gl2.RGBA8, G.s, G.s);
    const fb = gl2.createFramebuffer(); gl2.bindFramebuffer(gl2.FRAMEBUFFER, fb); gl2.framebufferTexture2D(gl2.FRAMEBUFFER, gl2.COLOR_ATTACHMENT0, gl2.TEXTURE_2D, tex, 0);
    state.sensorRT = { s: G.s, tex, fb };
  }
  const aim = state.lastAim || g._aim || [g.x, g.y];
  const zoom = Math.max(state.cam.zoom * SENSOR_MAG, 3);
  R.xray = true;
  R.render({ x: aim[0], y: aim[1], zoom }, G.s, G.s, state.sensorRT.fb);
  R.xray = false;
  // the inset is drawn into the bottom-left-origin default framebuffer: flip y for the destination rectangle
  gl2.bindFramebuffer(gl2.READ_FRAMEBUFFER, state.sensorRT.fb); gl2.bindFramebuffer(gl2.DRAW_FRAMEBUFFER, null);
  const y0 = canvas.height - G.y - G.s;
  gl2.blitFramebuffer(0, 0, G.s, G.s, G.x, y0, G.x + G.s, y0 + G.s, gl2.COLOR_BUFFER_BIT, gl2.NEAREST);
  gl2.bindFramebuffer(gl2.FRAMEBUFFER, null);
  gl2.viewport(0, 0, canvas.width, canvas.height);
  return { ...G, aim, zoom, r: sensorField() };
}
function drawSensorHud(H, S, w, dpr) {
  const col = [...hexRgbA(hudColour()), 1], dim = [col[0], col[1], col[2], 0.6];
  H.rect(S.x, S.y, S.s, S.s, col, 1.5 * dpr);
  const cx = S.x + S.s / 2, cy = S.y + S.s / 2, gap = 10 * dpr, L = S.s * 0.12;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) H.line(cx + dx * gap, cy + dy * gap, cx + dx * (gap + L), cy + dy * (gap + L), col, 1.2 * dpr);
  const g = w.player, range = Math.hypot(S.aim[0] - g.x, S.aim[1] - g.y);
  H.text('TV  X' + (S.zoom / state.cam.zoom).toFixed(0) + '  ' + Math.round(range) + ' M', S.x + 8 * dpr, S.y + 16 * dpr, 12 * dpr, col);
  // identification: contacts inside the inset get their class; the one under the cross shows dwell progress
  const sc = BASE_PPM * S.zoom;
  for (const c of w.spot.table('blue').values()) {
    if (c.id === 0 || !c.seen) continue;
    const ux = cx + (c.x - S.aim[0]) * sc, uy = cy + (c.y - S.aim[1]) * sc;
    if (ux < S.x + 10 || uy < S.y + 24 || ux > S.x + S.s - 10 || uy > S.y + S.s - 10) continue;
    const cls = UNIT_CLASSES[c.kind], b = Math.max(8 * dpr, (cls.box ? cls.box.L : 1) * 0.6 * sc);
    const name = c.cls >= 2 ? cls.name : c.kind === 'soldier' ? 'INF' : (cls.tracked ? 'TRACKED' : 'WHEELED');
    H.rect(ux - b, uy - b, b * 2, b * 2, c.cls >= 2 ? [0.886, 0.333, 0.247, 1] : dim, 1 * dpr);
    H.text(name, ux - b, uy - b - 6 * dpr, 11 * dpr, c.cls >= 2 ? [0.886, 0.333, 0.247, 1] : dim);
    if (c.cls < 2 && c.dwell) H.line(ux - b, uy + b + 4 * dpr, ux - b + 2 * b * Math.min(1, c.dwell), uy + b + 4 * dpr, col, 2 * dpr);
  }
}
function hexRgbA(h) { const v = parseInt(h.slice(1), 16); return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]; }
/** Controls for this tick: from a test script, else from the keyboard and mouse. */
function controls() {
  const inp = state.input, c = idleControls(), g = state.world.player;
  if (state.scripted) {
    const sc = typeof state.scripted === 'function' ? state.scripted(state.world) : state.scripted;
    Object.assign(c, sc); if (!sc.aim && g) c.aim = [g.x + Math.sin(g.heading) * 200, g.y - Math.cos(g.heading) * 200];
    if (state.sensorOn) c.sensor = { x: c.aim[0], y: c.aim[1], r: sensorField() };
    state.lastAim = c.aim; return c;
  }
  if (inp.held('left')) c.move[0] -= 1; if (inp.held('right')) c.move[0] += 1; if (inp.held('up')) c.move[1] -= 1; if (inp.held('down')) c.move[1] += 1;
  if (state.mouseSeen || inp.mouse.inside) { state.mouseSeen = true; c.aim = toWorld(inp.mouse.x, inp.mouse.y); }
  else if (g) c.aim = [g.x + Math.sin(g.heading) * 200, g.y - Math.cos(g.heading) * 200];
  c.fire = (inp.mouse.buttons & 1) !== 0;
  c.noseLock = inp.held('noseLock'); c.climb = inp.pressed('climb'); c.descend = inp.pressed('descend');
  c.burst = inp.pressed('salvo'); c.lock = inp.pressed('lock');
  c.cm = inp.held('countermeasures'); c.autoCm = !!settings.autoCountermeasures;
  for (let k = 1; k <= 4; k++) if (inp.pressed('weapon' + k)) c.weapon = k;
  for (let k = 1; k <= 5; k++) if (inp.pressed('wing' + k)) c.wing = k; // wingman: follow, my target, at will, hold, home
  c.next = inp.pressed('nextTarget') ? 1 : inp.pressed('prevTarget') ? -1 : 0;
  if (inp.pressed('loadout') && g && g.farp && g.farp.on && !(g.farp.pad && g.farp.pad.lz)) openLoadout(true);
  // sensor view: hold the right button; the magnified patch is centred on the aim point
  state.sensorOn = (inp.mouse.buttons & 4) !== 0;
  if (state.sensorOn) c.sensor = { x: c.aim[0], y: c.aim[1], r: sensorField() };
  if (inp.pressed('grid') && state.renderer) state.renderer.showGrid = !state.renderer.showGrid;
  return c;
}
/** Camera follows the gunship with look-ahead towards the aim point (up to 35 % of the screen), smoothed. */
function followCamera(dt, alpha) {
  const g = state.world.player, cam = state.cam, inp = state.input; if (!g || state.camHold) return;
  const w = inp.takeWheel();
  if (w) cam.tz = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cam.tz * Math.pow(0.88, w)));
  cam.zoom += (cam.tz - cam.zoom) * Math.min(1, dt * 10);
  const sc = BASE_PPM * cam.zoom, W = canvas.width, H = canvas.height;
  let lx = 0, ly = 0;
  const free = (inp.mouse.buttons & 2) !== 0; // middle button (bit = 1 << e.button)
  if (state.scripted && state.lastAim) { const [ax, ay] = state.lastAim; lx = (ax - g.x) * 0.41; ly = (ay - g.y) * 0.41; }
  else if (state.mouseSeen) { const ox = (inp.mouse.x - W / 2) / sc, oy = (inp.mouse.y - H / 2) / sc; const k = free ? 1.6 : 0.7; lx = ox * k; ly = oy * k; }
  const maxX = free ? CAM.freeLook : CAM.lookAhead * W / sc, maxY = free ? CAM.freeLook : CAM.lookAhead * H / sc;
  lx = Math.max(-maxX, Math.min(maxX, lx)); ly = Math.max(-maxY, Math.min(maxY, ly));
  const k = 1 - Math.exp(-dt * CAM.smooth);
  state.look.x += (lx - state.look.x) * k; state.look.y += (ly - state.look.y) * k;
  cam.x = lerp(g._px ?? g.x, g.x, alpha) + state.look.x; cam.y = lerp(g._py ?? g.y, g.y, alpha) + state.look.y;
  clampCamera();
}
// keep the view inside the baked map (centre the map when the view is wider than it)
function clampCamera() {
  const cam = state.cam; if (!state.map) return;
  const s = state.map.size, sc = BASE_PPM * cam.zoom, hw = canvas.width / 2 / sc, hh = canvas.height / 2 / sc;
  cam.x = hw * 2 >= s ? s / 2 : Math.max(hw, Math.min(s - hw, cam.x));
  cam.y = hh * 2 >= s ? s / 2 : Math.max(hh, Math.min(s - hh, cam.y));
}
// Free camera (M1): WASD pans, wheel zooms smoothly, F2 toggles the 10 m grid.
function updateCamera(dt) {
  const inp = state.input, cam = state.cam;
  if (state.pan) { cam.x += state.pan.vx * dt; cam.y += state.pan.vy * dt; const s = state.map ? state.map.size : 1600; if (cam.x < 150 || cam.x > s - 150) state.pan.vx *= -1; if (cam.y < 150 || cam.y > s - 150) state.pan.vy *= -1; }
  const w = inp.takeWheel();
  if (w) cam.tz = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cam.tz * Math.pow(0.88, w)));
  cam.zoom += (cam.tz - cam.zoom) * Math.min(1, dt * 10);
  const sp = 220 / cam.zoom * (inp.held('noseLock') ? 2.5 : 1);
  let vx = 0, vy = 0;
  if (inp.held('left')) vx -= 1; if (inp.held('right')) vx += 1; if (inp.held('up')) vy -= 1; if (inp.held('down')) vy += 1;
  cam.x += vx * sp * dt; cam.y += vy * sp * dt;
  clampCamera();
  if (inp.pressed('grid') && state.renderer) state.renderer.showGrid = !state.renderer.showGrid;
}

/** Remember the previous tick's poses for render interpolation. */
function snapshot() {
  const w = state.world, g = w.player;
  if (g) { g._px = g.x; g._py = g.y; g._ph = g.heading; g._palt = g.alt; }
  for (const u of w.units) { u._px = u.x; u._py = u.y; u._ph = u.heading; }
}
/** Effects and sound from this frame's simulation events. */
function afterSim(dt) {
  const w = state.world, ev = w.events; w.events = [];
  if (state.effects) { state.effects.consume(ev, w); state.effects.update(dt, w); }
  state.audio.consume(ev, w.player); state.audio.update(w.player, w);
  for (const e of ev) {
    if (e.t === 'objective' && e.state !== 'hidden') { state.messages.unshift({ t: w.time, text: (e.state === 'done' ? 'COMPLETE  ' : e.state === 'failed' ? 'FAILED  ' : '') + e.text, warn: e.state === 'failed' }); if (state.messages.length > 6) state.messages.length = 6; }
    if (e.t === 'opEnd' && !state.ending && !params.has('shot')) { state.ending = true; setTimeout(openDebrief, 2500); }
  }
  for (const e of ev) if (e.t === 'gunship' || e.t === 'ident' || e.t === 'launch' || e.t === 'radio' || e.t === 'farp' || (e.t === 'laser' && e.what !== 'switch')) {
    const FARPMSG = { lz: 'ON THE GROUND  HOLD STILL', lzoff: 'LIFTING OFF', landed: 'ANVIL  ON THE PAD  REARMING  L FOR LOADOUT', complete: 'ANVIL  REARM COMPLETE', liftoff: 'ANVIL  CLEAR OF THE PAD' };
    const LMSG = { lost: 'LASER LOST', miss: 'MISSILE LOST GUIDANCE', dud: 'MISSILE INSIDE MINIMUM RANGE' };
    const text = e.t === 'gunship' ? e.what : e.t === 'ident' ? 'IDENTIFIED ' + UNIT_CLASSES[e.kind].name : e.t === 'radio' ? e.what : e.t === 'farp' ? FARPMSG[e.what] : e.t === 'laser' ? LMSG[e.what] : 'LAUNCH';
    if (!text) continue;
    state.messages.unshift({ t: w.time, text, warn: e.t === 'gunship' || e.t === 'launch' || e.t === 'laser' || (e.t === 'radio' && !e.wing) }); if (state.messages.length > 6) state.messages.length = 6;
  }
  for (const e of ev) if (e.t === 'collapse') queueRebake(e);
  if (state.rebake && performance.now() >= state.rebake.at) runRebake();
  for (const e of ev) if (e.t === 'explode' && w.player) { const d = Math.hypot(e.x - w.player.x, e.y - w.player.y); state.shake = Math.max(state.shake, 2.5 * e.size * Math.exp(-d / 150)); }
  state.shake *= Math.exp(-dt * 6);
  if (state.devEl && !state.devEl.classList.contains('hidden')) updateDev();
}
/** A building or bridge came down: flag it on the layout and bake its tiles again once the dust hides the change. */
function queueRebake(e) {
  const m = state.map; if (!m) return;
  if (e.kind === 'building' && m.buildings[e.i]) m.buildings[e.i].ruined = true;
  if (e.kind === 'bridge' && m.bridges[e.i]) m.bridges[e.i].broken = true;
  const R = (e.kind === 'bridge' ? e.len / 2 : Math.hypot(e.w, e.h) / 2) + 4;
  const r = state.rebake ? state.rebake.rect : { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 };
  r.x0 = Math.min(r.x0, e.x - R); r.y0 = Math.min(r.y0, e.y - R); r.x1 = Math.max(r.x1, e.x + R); r.y1 = Math.max(r.y1, e.y + R);
  state.rebake = { rect: r, at: performance.now() + 1300 };
}
function runRebake() {
  const job = state.rebake; state.rebake = null; if (!job || !state.terrain) return null;
  const res = rebakeArea(gl, state.terrain, state.map, job.rect);
  state.renderer.setTerrain(state.terrain, state.map);
  console.log('rebaked ' + res.tiles + ' tiles in ' + Math.round(res.ms) + ' ms');
  return res;
}
function frame(t) {
  requestAnimationFrame(frame);
  const dt = state.last ? Math.min((t - state.last) / 1000, 0.25) : 0;
  state.last = t;
  state.input.pollPad();
  if (!state.paused && !state.menu) {
    state.acc += dt;
    let n = 0;
    while (state.acc >= SIM_DT && n < MAX_STEPS) {
      if (state.mode === 'free') updateCamera(SIM_DT);
      else { snapshot(); state.world.step(controls()); }
      state.input.endTick(); state.acc -= SIM_DT; n++;
    }
    if (n === MAX_STEPS) state.acc = 0; // drop time rather than spiral
    if (state.mode === 'fly') afterSim(dt);
  }
  const t0 = performance.now();
  if (state.mode === 'fly') followCamera(dt, state.acc / SIM_DT);
  render(state.acc / SIM_DT);
  state.frameMs = state.frameMs * 0.9 + (performance.now() - t0) * 0.1;
  if (dt > 0) { state.frameTimes.push(dt * 1000); if (state.frameTimes.length > 1200) state.frameTimes.shift(); }
  state.frames++;
  if (t - state.fpsT > 500) { state.fps = (state.frames * 1000) / (t - state.fpsT); state.frames = 0; state.fpsT = t; }
  if (settings.showFps || params.has('fps')) hudText.textContent = state.fps.toFixed(0) + ' fps  ' + state.frameMs.toFixed(2) + ' ms';
}

addEventListener('visibilitychange', () => { if (document.hidden) state.paused = true; });
addEventListener('blur', () => { state.paused = true; });
addEventListener('focus', () => { state.paused = false; state.last = 0; });

// Test hooks (used by tools/shots.mjs).
window.__game = {
  get ready() { return state.ready; },
  info: () => ({ renderer: rendererString(gl), fps: Math.round(state.fps), tick: state.world.tick, canvas: [canvas.width, canvas.height], genMs: Math.round(state.genMs), bakeMs: Math.round(state.bakeMs), bakeTimes: state.terrain && Object.fromEntries(Object.entries(state.terrain.times).map(([k, v]) => [k, Math.round(v)])), seed: state.map && state.map.seed }),
  /** Place the camera: world metres and zoom. */
  camera(x, y, zoom) { Object.assign(state.cam, { x, y }); if (zoom) { state.cam.zoom = state.cam.tz = zoom; } state.camHold = true; clampCamera(); render(0); return true; },
  /** Return the camera to following the gunship. */
  follow() { state.camHold = false; state.cam.zoom = state.cam.tz = CAM.startZoom; return true; },
  grid(on) { state.renderer.showGrid = !!on; render(0); return true; },
  /** Frame-time stats over the last n frames (ms). */
  frameStats(n = 600) { const a = state.frameTimes.slice(-n).sort((x, y) => x - y); const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))]; return { n: a.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: a[a.length - 1] }; },
  /** Pan the camera at a speed (m/s) for testing frame rate while scrolling. */
  pan(vx, vy) { state.pan = { vx, vy }; return true; },
  map: () => state.map,
  /** Colour statistics of the current frame (ART.md 6.2): mean sRGB luminance, mean HSV saturation, share of pure greens. */
  colourStats() {
    render(0);
    const w = canvas.width, h = canvas.height, px = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let n = 0, lum = 0, sat = 0, green = 0;
    for (let i = 0; i < w * h * 4; i += 4 * 7) {
      const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      lum += 0.2126 * r + 0.7152 * g + 0.0722 * b; const s = mx > 0 ? (mx - mn) / mx : 0; sat += s;
      if (g === mx && s > 0.6 && g > 0.35 && g > r * 1.5) green++;
      n++;
    }
    return { lum: +(lum / n).toFixed(3), sat: +(sat / n).toFixed(3), pureGreen: +(green / n).toFixed(4) };
  },
  units: () => state.renderer ? state.renderer.units : [],
  /** Debug: baked coarse ground and total heights (and crown gap) at a world point. */
  probe(x, y) {
    const t = state.terrain, cp = t.coarsePpm, fb = gl.createFramebuffer(), out = {};
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    for (const [k, tex] of [['ground', t.groundH], ['total', t.totalH]]) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const px = new Float32Array(4); gl.readPixels(Math.floor(x * cp), Math.floor(y * cp), 1, 1, gl.RGBA, gl.FLOAT, px);
      out[k] = Array.from(px.slice(0, 2)).map((v) => +v.toFixed(2));
    }
    const tile = t.tiles.find((q) => x >= q.x && x < q.x + q.size && y >= q.y && y < q.y + q.size);
    if (tile) {
      const ppm = t.ppm, tx = Math.floor((x - tile.x) * ppm), ty = Math.floor((y - tile.y) * ppm);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tile.mask, 0);
      const px = new Uint8Array(4); gl.readPixels(tx, ty, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); out.canopy = px[0];
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tile.colour, 0);
      gl.readPixels(tx, ty, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); out.colour = Array.from(px); out.tile = [tile.tx, tile.ty];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return out;
  },
  /** Run the simulation for some seconds (with the scripted controls, if any), feeding effects as the page would. */
  advance(seconds) {
    const n = Math.round(seconds / SIM_DT);
    for (let i = 0; i < n; i++) { snapshot(); state.world.step(controls()); if (i % 2 === 1) afterSim(SIM_DT * 2); }
    afterSim(0); followCamera(1, 1); render(1); return state.world.tick;
  },
  /** Scripted controls: {aim:[x,y], fire, move:[x,y], noseLock, climb, descend, burst, lock}; null returns to input. */
  control(c) { state.scripted = c; return true; },
  player: () => state.world.player,
  world: () => state.world,
  theatre: () => !!state.theatreReady,
  spawn(kind, x, y, heading = 0, opts = {}) { return state.world.addUnit(kind, x, y, heading, opts).id; },
  respawn() { setupScenario(); return true; },
  /** World point under a screen position given as fractions of the canvas. */
  screenToWorld(fx, fy) { return toWorld(canvas.width * fx, canvas.height * fy); },
  /** Put a unit out of action as if the gunship had hit it (shots: move an operation along). */
  knock(id, what = 'destroy') {
    const w = state.world, u = w.unitById(id), g = w.player; if (!u) return false;
    u.pHitT = w.time; u.pHitW = 'ATGM'; u.pHitR = Math.hypot(u.x - g.x, u.y - g.y);
    if (u.inf) { w.killSoldier(u, 'player'); return true; }
    if (what === 'radar') { u.dmg.hp.radar = -1; u.dmg.firepower = true; w.unitEvent(u, 'FIREPOWER'); }
    else { u.dmg.structure = 0; u.dmg.destroyed = true; u.dmg.cause = 'structure'; w.unitEvent(u, 'DESTROYED'); }
    return true;
  },
  /** Stop the page's own clock (shots step time with advance only). */
  pause(on = true) { state.paused = on; return on; },
  /** The effects system (shots: inspect the baked atlases). */
  effects: () => state.effects,
  /** Draw the explosion flipbook atlas into a 2D canvas overlay (shots). */
  /** Bring a structure down at once (kind 'building'|'bridge', index on the map) and bake its tiles now. */
  collapse(kind, i) { const s = state.world.structs; if (!s) return 'no structures'; if (kind === 'bridge') s.dropBridge(s.bridges[i]); else s.level(s.buildings[i]); afterSim(0); const r = runRebake(); return JSON.stringify(r); },
  structs() { const s = state.world.structs; return s ? { bridges: s.bridges.map((b) => ({ i: b.i, x: Math.round(b.x), y: Math.round(b.y), kind: b.kind, down: b.down, hp: Math.round(b.hp) })), down: s.record() } : null; },
  showExplAtlas() {
    const fx = state.effects, W = 128 * 16, H = 128 * 4, fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fx.explTex, 0);
    const px = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.style.cssText = 'position:fixed;left:0;top:0;width:100%;z-index:99;background:#4a5a3a';
    const ctx = c.getContext('2d'), img = ctx.createImageData(W, H);
    const em = [];
    for (let i = 0; i < W * H; i++) { const a = px[i * 4 + 3]; for (let k = 0; k < 3; k++) img.data[i * 4 + k] = Math.min(255, Math.pow(px[i * 4 + k] / Math.max(a, 1e-3) / (1 + px[i * 4 + k] / Math.max(a, 1e-3)), 1 / 2.2) * 255); img.data[i * 4 + 3] = a * 255; }
    for (let f = 0; f < 16; f++) { let s = 0; for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) { const i = (y * W + f * 128 + x) * 4; s += px[i]; } em.push(+(s / 16384).toFixed(3)); }
    ctx.putImageData(img, 0, 0); document.body.appendChild(c);
    return em;
  },
  /** The operation: phase, task, objectives, result (shots and tests). */
  op() { const op = state.world.op; return op ? { id: op.def.id, phase: op.phase, t: +op.t.toFixed(1), task: op.task(), objectives: op.objectives.map((o) => [o.id, o.state]), over: op.over && { why: op.over.why, result: op.over.result } } : null; },
  briefing() { openBriefing(); return true; },
  debrief() { const op = state.world.op; if (!op) return false; if (!op.over) op.finish('landed'); openDebrief(); return true; },
  /** Open the loadout screen (shots and tests). */
  loadout(farp = false) { openLoadout(farp); return true; },
  /** Hold the sensor view on (scripted). */
  sensor(on) { state.sensorOn = !!on; render(1); return true; },
  showAll(on) { state.world.showAll = !!on; return true; },
  /** LOS debug view: transmission from the gunship to a man-height target over a square around it (4 m cells). */
  losView(on, size = 1200) {
    const R = state.renderer, w = state.world, g = w.player;
    if (!on || !g) { R.setOverlay(null); render(1); return true; }
    const n = Math.round(size / 4), x0 = g.x - size / 2, y0 = g.y - size / 2, data = new Uint8Array(n * n), ez = w.groundAt(g.x, g.y) + g.alt;
    const t0 = performance.now();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + 0.5) * 4, y = y0 + (j + 0.5) * 4;
      data[j * n + i] = Math.round(255 * w.los.trace(g.x, g.y, ez, x, y, w.groundAt(x, y) + 1.8, 4, 0.5));
    }
    R.setOverlay({ x: x0, y: y0, size, n, data }); render(1);
    return { ms: Math.round(performance.now() - t0), cells: n * n };
  },
  /** Summary of the battle for tests. */
  battle() { const w = state.world, n = (side) => w.units.filter((u) => u.side === side && !u.dmg.destroyed && !u.offmap && !u.surrendered).length; return { t: +w.time.toFixed(1), red: n('red'), blue: n('blue'), units: w.units.length, contacts: w.spot.table('blue').size, gunship: w.player ? { hp: w.player.dmg.hp, down: w.player.dmg.down } : null }; },
  /** Lead point for the locked target (what the HUD's diamond shows). */
  lead() { const w = state.world, g = w.player, u = g && g.lock >= 0 ? w.unitById(g.lock) : null; return u ? w.leadFor(u) : null; },
  render() { render(1); return true; },
  /** Fire the cannon at a ground point for some seconds (no lock). */
  fireAt(x, y, seconds, burst = 3) {
    const w = state.world, g = w.player; g.burstIdx = burst; g.lock = -1;
    const f0 = w.stats.fired; let t = 0;
    state.scripted = () => { t += SIM_DT; return { aim: [x, y], fire: t > 0.8 }; };
    this.advance(seconds); state.scripted = { aim: [x, y], fire: false };
    return { fired: w.stats.fired - f0 };
  },
  /**
   * Engage a unit for some seconds: lock it, keep the reticle on its lead point (or on the unit), fire.
   * @returns {{hits:number, fired:number, result:string, dmg:any}}
   */
  engage(id, seconds, { lead = true, fire = true, burst = null, aimOffset = [0, 0] } = {}) {
    const w = state.world, g = w.player, u = w.unitById(id); if (!u || !g) return null;
    if (burst !== null) g.burstIdx = burst;
    g.lock = id;
    const h0 = w.stats.hits, f0 = w.stats.fired;
    let t = 0;
    state.scripted = (world) => {
      t += SIM_DT;
      const L = lead ? world.leadFor(u) : null;
      return { aim: L ? [L.x + aimOffset[0], L.y + aimOffset[1]] : [u.x + aimOffset[0], u.y + aimOffset[1]], fire: fire && t > 0.8 };
    };
    this.advance(seconds);
    const last = state.lastAim; state.scripted = { aim: last, fire: false };
    return { hits: w.stats.hits - h0, fired: w.stats.fired - f0, result: u.lastResult, dmg: { ...u.dmg, hp: { ...u.dmg.hp } } };
  },
  state,
};

/** M1 showcase: a column on the main road outside the village, tanks in a field beside it, a gunship overhead. */
function demoUnits(map) {
  const road = map.roads.find((r) => r.kind === 0) || map.roads[0];
  const pts = road.pts, v = map.village;
  // the road point 260-320 m from the village centre and inside the play area
  let best = 0, bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.abs(Math.hypot(pts[i].x - v.x, pts[i].y - v.y) - 290);
    const inPlay = pts[i].x > 150 && pts[i].y > 150 && pts[i].x < map.size - 150 && pts[i].y < map.size - 150;
    if (inPlay && d < bd) { bd = d; best = i; }
  }
  const at = (i) => { i = Math.max(1, Math.min(pts.length - 2, i)); const a = pts[i - 1], b = pts[i + 1]; return { x: pts[i].x, y: pts[i].y, h: Math.atan2(b.x - a.x, -(b.y - a.y)) }; };
  // walk along the road by arc length
  const along = (i0, metres) => { let i = i0, s = 0; const dir = Math.sign(metres); while (s < Math.abs(metres) && i > 1 && i < pts.length - 2) { s += Math.hypot(pts[i + dir].x - pts[i].x, pts[i + dir].y - pts[i].y); i += dir; } return i; };
  const units = [];
  const lead = at(best);
  const kinds = ['ifv', 'truck', 'truck', 'mbt', 'truck'];
  kinds.forEach((k, n) => { const p = at(along(best, -n * 24)); const side = Math.cos(p.h) * 0 ; units.push({ kind: k, x: p.x, y: p.y, heading: p.h, turret: k === 'mbt' ? 0.6 : 0 }); });
  // two tanks deployed off the road, turned towards the village, 40 m to the side
  const nx = Math.cos(lead.h), ny = Math.sin(lead.h); // right-hand normal of the road direction
  const hv = Math.atan2(v.x - lead.x, -(v.y - lead.y));
  units.push({ kind: 'mbt', x: lead.x + nx * 42, y: lead.y + ny * 42, heading: hv + 0.3, turret: -0.25 });
  units.push({ kind: 'mbt', x: lead.x + nx * 60 - Math.sin(lead.h) * 30, y: lead.y + ny * 60 + Math.cos(lead.h) * 30, heading: hv - 0.2, turret: 0.15 });
  units.push({ kind: 'ifv', x: lead.x - nx * 35, y: lead.y - ny * 35, heading: lead.h + 1.2, turret: -0.9 });
  // the gunship at 25 m, 120 m off, nose on the column
  const gx = lead.x - nx * 120 + Math.sin(lead.h) * 60, gy = lead.y - ny * 120 - Math.cos(lead.h) * 60;
  units.push({ kind: 'gunship', x: gx, y: gy, heading: Math.atan2(lead.x - gx, -(lead.y - gy)), alt: 25, rotor: 0.4 });
  return units;
}

/**
 * M2 target range: a stretch of the main road outside the village with two trucks driving up and down it, and
 * parked targets beside it (an MBT nose-on to the gunship, an MBT side-on, an IFV, two trucks). The gunship starts
 * at LOW about 380 m away, facing the road.
 */
/** The scenario: the battle by default; ?range gives the M2 gunnery range. ?scale=N multiplies the forces. */
function setupScenario() {
  const map = state.map, w = state.world = new World({ seed: map.seed, terrain: state.world.terrain });
  w.setAnimals(map.objects); if (state.renderer) state.renderer.animalList = w.animals;
  w.setStructures(map);
  if (state.effects) state.effects.reset();
  state.messages = [];
  let g;
  state.ending = false;
  if (CAMP) { const reg = THEATRES[CAMP.theatre].regions.find((r) => r.seed === String(map.seed)); if (reg) map.town = reg.town; }
  if (OP_ID) { g = startOperation(OP_ID, w, map).ctx.gunship; state.task = ''; if (CAMP) { applySortie(w, g, CAMP); restoreRegion(w, state.effects, CAMP.regions[map.seed]); } }
  else if (params.has('range')) { g = rangeScenario(w, map).gunship; state.task = 'RANGE  ENGAGE THE TARGETS BY THE ROAD'; }
  else { g = setupBattle(w, map, { scale: +(params.get('scale') || 1) }).gunship; state.task = 'HOLD THE VILLAGE  STOP THE ARMOURED COLUMN'; }
  w.arm.equip(g, params.has('shot') ? (OP_ID ? presetLoadout(OPS[OP_ID].preset) : undefined) : OP_ID ? presetLoadout(OPS[OP_ID].preset) : savedLoadout());
  state.look = { x: 0, y: 0 };
  state.cam.x = g.x; state.cam.y = g.y; state.cam.zoom = state.cam.tz = CAM.startZoom;
}
/** A top-down picture of the whole baked map (terrain only) for the briefing and debrief. */
function mapImage(px = 1024) {
  const R = state.renderer, S = state.map.size, gl2 = gl;
  const tex = gl2.createTexture(); gl2.bindTexture(gl2.TEXTURE_2D, tex); gl2.texStorage2D(gl2.TEXTURE_2D, 1, gl2.RGBA8, px, px);
  const fb = gl2.createFramebuffer(); gl2.bindFramebuffer(gl2.FRAMEBUFFER, fb); gl2.framebufferTexture2D(gl2.FRAMEBUFFER, gl2.COLOR_ATTACHMENT0, gl2.TEXTURE_2D, tex, 0);
  const keep = { units: R.units, effects: R.effects, animals: R.animalList, troops: R.troopList };
  R.units = []; R.effects = null; R.animalList = []; R.troopList = [];
  R.render({ x: S / 2, y: S / 2, zoom: px / (S * BASE_PPM) }, px, px, fb);
  const buf = new Uint8Array(px * px * 4); gl2.bindFramebuffer(gl2.FRAMEBUFFER, fb); gl2.readPixels(0, 0, px, px, gl2.RGBA, gl2.UNSIGNED_BYTE, buf);
  R.units = keep.units; R.effects = keep.effects; R.animalList = keep.animals; R.troopList = keep.troops;
  gl2.bindFramebuffer(gl2.FRAMEBUFFER, null); gl2.deleteFramebuffer(fb); gl2.deleteTexture(tex); gl2.viewport(0, 0, canvas.width, canvas.height);
  const c = document.createElement('canvas'); c.width = c.height = px;
  const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d')), img = ctx.createImageData(px, px);
  for (let j = 0; j < px; j++) img.data.set(buf.subarray((px - 1 - j) * px * 4, (px - j) * px * 4), j * px * 4);
  ctx.putImageData(img, 0, 0);
  return c;
}
/** The briefing for the operation, then the loadout. */
async function openBriefing() {
  const op = state.world.op; if (!op) return;
  state.menu = true;
  state.mapImg = state.mapImg || mapImage();
  const a = await showBriefing({ def: op.def, brief: op.def.briefing(op.ctx, state.map), objectives: op.objectives, img: state.mapImg, size: state.map.size, edge: op.ctx.edge });
  state.menu = false;
  if (a === 'menu') { if (CAMP) { CAMP.inOp = null; saveCamp(CAMP); location.search = '?campaign'; } else location.search = ''; return; }
  openLoadout(false);
}
/** The debrief when the operation is over. */
async function openDebrief() {
  const op = state.world.op; if (!op || !op.over) return;
  state.menu = true;
  state.mapImg = state.mapImg || mapImage();
  const a = await showDebrief({ def: op.def, op, img: state.mapImg, size: state.map.size, camp: !!CAMP });
  if (a === 'camp' && CAMP) { const r = applyResult(CAMP, collectOutcome(state.world, op)); saveCamp(CAMP); console.log('campaign', JSON.stringify(r)); location.search = '?campaign'; return; }
  if (a === 'menu') location.search = ''; else { setupScenario(); state.menu = false; state.last = 0; openBriefing(); }
}
/** The loadout screen: before the sortie (re-arms the gunship) or on the FARP pad (the crew swap stores). */
function openLoadout(farp) {
  const g = state.world.player; if (!g || state.menu) return;
  state.menu = true;
  const stocks = CAMP ? Object.fromEntries(Object.entries(CAMP.stocks).map(([k, v]) => [k, Math.max(0, v - ((g.spent && g.spent[k]) || 0))])) : null;
  let cur = farp ? g.loadout : OP_ID ? presetLoadout(OPS[OP_ID].preset) : null;
  if (stocks && !farp) { const d = stockDemand(cur); if (d.atgm > stocks.atgm || d.lg > stocks.lg || d.mines > stocks.mines) cur = presetLoadout('CLOSE SUPPORT'); }
  showLoadout({ current: cur, farp, stocks }).then((lo) => {
    const w = state.world, p = w.player;
    if (p) { if (farp) { p.loadout = lo; } else w.arm.equip(p, lo); }
    state.menu = false; state.last = 0;
  });
}
function setupDev() {
  const el = document.createElement('div'); el.id = 'dev'; el.className = 'hidden';
  el.innerHTML = '<div class="row"><b>DEV</b> <span id="dev-info"></span></div>' +
    '<button data-a="respawn">RESTART</button><button data-a="all">SHOW ALL</button><button data-a="grid">10 M GRID</button><button data-a="ammo">REFILL AMMO</button>' +
    '<button data-a="truck">TRUCK AT AIM</button><button data-a="ifv">IFV AT AIM</button><button data-a="mbt">MBT AT AIM</button><button data-a="free">FREE CAMERA</button>';
  document.body.appendChild(el); state.devEl = el;
  el.addEventListener('mousedown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => {
    const a = /** @type {HTMLElement} */ (e.target).dataset.a; if (!a) return;
    const w = state.world, g = w.player, aim = g && g._aim;
    if (a === 'respawn') setupScenario();
    else if (a === 'grid') state.renderer.showGrid = !state.renderer.showGrid;
    else if (a === 'all') w.showAll = !w.showAll;
    else if (a === 'ammo' && g) w.arm.equip(g, g.loadout);
    else if (a === 'free') { state.mode = state.mode === 'fly' ? 'free' : 'fly'; }
    else if (aim) w.addUnit(a, aim[0], aim[1], g ? bearing(g.x - aim[0], g.y - aim[1]) : 0);
  });
  addEventListener('keydown', (e) => { if (settings.bindings.dev.includes(e.code)) el.classList.toggle('hidden'); });
}
function updateDev() {
  const w = state.world, el = document.getElementById('dev-info'); if (!el) return;
  el.textContent = state.fps.toFixed(0) + ' fps  ' + state.frameMs.toFixed(1) + ' ms  units ' + w.units.length + '  rounds ' + w.projectiles.length + '  particles ' + (state.effects ? state.effects.particles.length : 0) + '  hits ' + w.stats.hits + '/' + w.stats.fired;
}

/** Damage carried on this region (campaign) or given on the URL for tests: ?dmg={"buildings":[..],"bridges":[..]}. */
function regionDamage(seed) {
  if (params.has('dmg')) { try { return JSON.parse(params.get('dmg')); } catch { return null; } }
  if (CAMP) return CAMP.regions[seed] || null;
  return state.regionDamage || null;
}
function generate(seed, damage = null) {
  return new Promise((ok, bad) => {
    const w = new Worker(new URL('./gen/worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { w.terminate(); e.data.error ? bad(new Error(e.data.error)) : ok(e.data.map); };
    w.onerror = (e) => { w.terminate(); bad(new Error(e.message)); };
    w.postMessage({ seed, sector: 'farmland', damage });
  });
}

/** The theatre screen: region maps from the worker (with their damage), offers, requisition. */
async function campaignScreen() {
  let s = loadCamp();
  if (!s) { location.search = ''; return; }
  if (s.inOp) { const r = abandonOp(s); saveCamp(s); console.log('operation abandoned: counted as a failure', JSON.stringify(r)); }
  const maps = {};
  const T = THEATRES[s.theatre];
  const ui = showTheatre(s, maps, saveCamp);
  state.theatreMaps = maps;
  Promise.all(T.regions.map((r) => generate(r.seed, s.regions[r.seed] || null).then((m) => { maps[r.seed] = m; ui.redraw(); }))).then(() => { state.theatreReady = true; });
  const a = await ui.done;
  if (a.fly) { beginOp(s, a.fly); saveCamp(s); location.search = '?op=' + a.fly.op + '&camp=1&seed=' + regionById(s, a.fly.region).seed; return; }
  if (a.loaded) { saveCamp(a.loaded); location.reload(); return; }
  if (a.abandon) { clearCamp(); location.search = ''; return; }
  location.search = '';
}

async function boot() {
  setLoading(0.02, 'checking graphics');
  if (!gl.getExtension('EXT_color_buffer_float')) { fail('This GPU lacks EXT_color_buffer_float, needed for the terrain bake.'); return; }
  await document.fonts.load('12px B612');
  if (params.has('campaign')) { loadingEl.classList.add('hidden'); await campaignScreen(); return; }
  const plain = !OP_ID && !['range', 'battle', 'shot', 'free'].some((k) => params.has(k));
  if (plain) {
    loadingEl.classList.add('hidden');
    const pick = await showMenu(OP_ORDER.map((id) => OPS[id]), loadCamp());
    if (pick === 'camp-new') { const d = await chooseDifficulty(); if (!d) { location.search = ''; return; } saveCamp(newCampaign(d)); location.search = '?campaign'; return; }
    location.search = pick === 'camp' ? '?campaign' : pick === 'battle' ? '?battle' : pick === 'range' ? '?range' : '?op=' + pick;
    return;
  }
  const seed = params.get('seed') || (OP_ID ? OPS[OP_ID].seed : '1');
  setLoading(0.04, 'surveying the ground');
  let t = performance.now();
  state.map = await generate(seed, regionDamage(seed));
  state.genMs = performance.now() - t;
  setLoading(0.1, 'baking terrain');
  t = performance.now();
  state.terrain = await bakeTerrain(gl, state.map, { onProgress: (f, s) => setLoading(0.1 + 0.9 * f, s) });
  state.bakeMs = performance.now() - t;
  console.log('generated in ' + Math.round(state.genMs) + ' ms, baked in ' + Math.round(state.bakeMs) + ' ms', JSON.stringify(state.terrain.times));
  state.renderer = new Renderer(gl);
  state.renderer.setTerrain(state.terrain, state.map);
  // M1: sprites placed statically to judge scale, lighting and shadows against the terrain
  try { await state.renderer.loadSprites('assets/units/'); if (state.mode === 'free') state.renderer.units = demoUnits(state.map); }
  catch (e) { console.warn('no unit sprites: ' + e.message); }
  state.cam.x = state.map.village.x; state.cam.y = state.map.village.y;
  const terrain = new Terrain({ size: state.map.size, hcell: state.map.hcell, heightGrid: state.map.heightGrid, grids: state.map.grids });
  state.world = new World({ seed, terrain });
  state.effects = new Effects(gl, new Rng(seed).fork('effects'));
  state.effects.colourAt = state.renderer.colourSampler();
  state.renderer.effects = state.effects;
  state.renderer.animals = new Animals(gl);
  state.renderer.troops = new Troops(gl); state.renderer.troopList = state.troopList;
  state.world.setAnimals(state.map.objects); state.renderer.animalList = state.world.animals;
  try { await Promise.all([document.fonts.load('bold 40px "B612 Mono"'), document.fonts.load('40px "B612 Mono"')]); } catch (e) { console.warn('HUD font: ' + e.message); }
  state.hud = new HudRenderer(gl);
  if (state.mode === 'fly') setupScenario();
  if (state.mode === 'fly' && !params.has('shot')) { if (OP_ID) openBriefing(); else openLoadout(false); }
  const startAudio = () => state.audio.start(settings.masterVolume);
  addEventListener('mousedown', startAudio); addEventListener('keydown', startAudio);
  setupDev();
  setLoading(1, 'ready');
  loadingEl.classList.add('hidden');
  state.ready = true;
  requestAnimationFrame(frame);
}
boot().catch((e) => fail(String(e && e.stack || e)));
