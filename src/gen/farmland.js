// @ts-check
// Temperate farmland layout: height, river, roads, rail, blocks, field BSP, land use, village, farms, tracks, trees, scatter.
// Pure data (no DOM, no WebGL): runs in a worker at load and in Node for tests. Same seed = same map.
import { Rng } from '../sim/rng.js';
import { Noise2 } from './noise.js';
import { astar } from './astar.js';
import { PolyIndex } from './polyindex.js';
import { chaikin, resample, simplify, dist, clamp, smoothstep, pointAt, polylineLength, obbOverlap, segIntersect, nearestOnPolyline } from './geom.js';

export const SIZE = 1600;          // map extent (m), square
export const PLAY_MARGIN = 100;    // out-of-bounds border inside the extent
export const HCELL = 2;            // height grid cell (m)
export const HN = SIZE / HCELL + 1;
export const BCELL = 1;            // block raster cell (m)
export const BN = SIZE / BCELL;

// Land use ids (shared with the bake shaders: keep in sync with LANDUSE in src/gfx/bake/terrain.js)
export const LU = { rough: 0, meadow: 1, pasture: 2, wheat: 3, barley: 4, stubble: 5, ploughed: 6, maize: 7, youngCrop: 8, rapeseed: 9, fallow: 10, forest: 11, orchard: 12, garden: 13, wetMeadow: 14, ley: 15 };
// Edge types for field boundaries (BSP split lines)
export const EDGE = { open: 0, hedge: 1, hedgeTrees: 2, fence: 3, ditch: 4 };
// Road kinds
export const ROAD = { main: 0, secondary: 1, minor: 2, track: 3, rail: 4 };
export const ROAD_HALF_W = [3.6, 3.0, 2.6, 1.7, 2.0];
// Tree species
export const SP = { oak: 0, beech: 1, willow: 2, conifer: 3, poplar: 4, dead: 5, bush: 6, fruit: 7, yew: 8, alder: 9 };

export function generateFarmland(seed, opts = {}) {
  const t0 = Date.now();
  const R = new Rng('farmland/' + seed);
  const N = new Noise2(R.fork('noise'));
  const N2 = new Noise2(R.fork('noise2'));
  const map = { seed, size: SIZE, playMargin: PLAY_MARGIN, hcell: HCELL, hn: HN, times: {} };
  const mark = (k) => { map.times[k] = Date.now() - t0; };

  // ------------------------------------------------------------- height
  const H = new Float32Array(HN * HN);
  const tilt = R.range(0, Math.PI * 2), tiltK = R.range(0.002, 0.005);
  for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) {
    const x = i * HCELL, y = j * HCELL;
    let h = 11 + 9 * N.warped(x / 650, y / 650, 4, 1.2) + 3.2 * N.fbm(x / 210 + 7, y / 210 - 3, 3) + 0.9 * N2.fbm(x / 60, y / 60, 2);
    h += ((x - SIZE / 2) * Math.cos(tilt) + (y - SIZE / 2) * Math.sin(tilt)) * tiltK;
    H[j * HN + i] = h;
  }
  const hAt = (x, y) => {
    const fx = clamp(x / HCELL, 0, HN - 1.001), fy = clamp(y / HCELL, 0, HN - 1.001), i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    const a = H[j * HN + i], b = H[j * HN + i + 1], c = H[(j + 1) * HN + i], d = H[(j + 1) * HN + i + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const slopeAt = (x, y) => Math.hypot(hAt(x + 4, y) - hAt(x - 4, y), hAt(x, y + 4) - hAt(x, y - 4)) / 8;
  map.hAt = hAt; map.heightGrid = H;
  mark('height');

  // ------------------------------------------------------------- river
  const G = 8, GN = SIZE / G + 1;
  let hmin = Infinity, hmax = -Infinity; for (const v of H) { if (v < hmin) hmin = v; if (v > hmax) hmax = v; }
  const vertical = R.chance(0.5);
  const edgePt = (side, f) => side === 0 ? [Math.round(f * (GN - 1)), 0] : side === 1 ? [GN - 1, Math.round(f * (GN - 1))] : side === 2 ? [Math.round(f * (GN - 1)), GN - 1] : [0, Math.round(f * (GN - 1))];
  const [rs, re] = vertical ? [0, 2] : [3, 1];
  const rStart = edgePt(rs, R.range(0.2, 0.8)), rEnd = edgePt(re, R.range(0.2, 0.8));
  const rnoise = (x, y) => 0.5 + 0.5 * N2.fbm(x / 300, y / 300, 2);
  let rPath = astar(GN, GN, (gx, gy) => { const h = (hAt(gx * G, gy * G) - hmin) / (hmax - hmin); return 1 + 30 * h * h + 3 * rnoise(gx * G, gy * G); }, rStart, rEnd, 1);
  let rPts = rPath.map(([gx, gy]) => ({ x: gx * G, y: gy * G }));
  rPts = simplify(rPts, 10);
  // extend beyond the map so the river has no visible ends
  const ext = (a, b, k) => ({ x: a.x + (a.x - b.x) / dist(a, b) * k, y: a.y + (a.y - b.y) / dist(a, b) * k });
  rPts.unshift(ext(rPts[0], rPts[1], 80)); rPts.push(ext(rPts[rPts.length - 1], rPts[rPts.length - 2], 80));
  rPts = resample(chaikin(rPts, 3), 6);
  // meander: offset perpendicular by low-frequency noise (stronger in the middle of the map)
  {
    const amp = R.range(18, 34), wl = R.range(260, 420);
    const out = [];
    let s = 0;
    for (let i = 0; i < rPts.length; i++) {
      const a = rPts[Math.max(0, i - 1)], b = rPts[Math.min(rPts.length - 1, i + 1)], tl = dist(a, b) || 1;
      const nx = -(b.y - a.y) / tl, ny = (b.x - a.x) / tl;
      if (i > 0) s += dist(rPts[i - 1], rPts[i]);
      const o = amp * N.fbm(s / wl, 3.3, 2);
      out.push({ x: rPts[i].x + nx * o, y: rPts[i].y + ny * o });
    }
    rPts = resample(chaikin(out, 2), 4);
  }
  // width and water level along the river
  const river = { pts: rPts, w: [], level: [], s: [] };
  {
    let s = 0, run = Infinity;
    for (let i = 0; i < rPts.length; i++) {
      if (i) s += dist(rPts[i - 1], rPts[i]);
      river.s.push(s);
      river.w.push(15 + 6 * (0.5 + 0.5 * N2.fbm(s / 260, 9.1, 2)));
      run = Math.min(run, hAt(rPts[i].x, rPts[i].y) - 2.2);
      river.level.push(run);
    }
    // smooth the level (monotone stays monotone under a box filter of a monotone sequence)
    const L = river.level.slice();
    for (let i = 0; i < L.length; i++) { let a = 0, n = 0; for (let k = -15; k <= 15; k++) { const j = clamp(i + k, 0, L.length - 1); a += L[j]; n++; } river.level[i] = a / n; }
  }
  map.river = river;
  const riverIdx = new PolyIndex(SIZE, 32); riverIdx.add(rPts, 0, 0);
  let coarseRiverD = null;
  const riverAt = (x, y, maxD = 250) => {
    if (coarseRiverD) { const cd = coarseRiverD(x, y); if (cd - 12 > maxD) return null; maxD = Math.min(maxD, cd + 12); }
    const n = riverIdx.nearest(x, y, maxD);
    if (!n) return null;
    const i = n.seg.i, t = n.t, w = river.w[i] + (river.w[i + 1] - river.w[i]) * t, lv = river.level[i] + (river.level[i + 1] - river.level[i]) * t;
    return { d: n.d, edge: n.d - w / 2, w, level: lv, s: n.s, tx: n.tx, ty: n.ty };
  };
  map.riverAt = riverAt;
  // carve the valley: floodplain flattening, banks and channel
  const fpW = R.range(70, 150);
  const CG = 16, CGN = SIZE / CG + 1, cgd = new Float32Array(CGN * CGN);
  for (let j = 0; j < CGN; j++) for (let i = 0; i < CGN; i++) { const n = riverIdx.nearest(i * CG, j * CG, 4000); cgd[j * CGN + i] = n ? n.d : 4000; }
  coarseRiverD = (x, y) => cgd[Math.min(CGN - 1, Math.round(y / CG)) * CGN + Math.min(CGN - 1, Math.round(x / CG))];
  const reach = fpW * 1.6 + 40;
  // coarse pass (8 m) for the broad floodplain, exact queries only near the channel
  const QG = 8, QN = SIZE / QG + 1, qEdge = new Float32Array(QN * QN), qLevel = new Float32Array(QN * QN), qW = new Float32Array(QN * QN);
  for (let j = 0; j < QN; j++) for (let i = 0; i < QN; i++) {
    const r = riverAt(i * QG, j * QG, reach + 30);
    qEdge[j * QN + i] = r ? r.edge : 1e4; qLevel[j * QN + i] = r ? r.level : 0; qW[j * QN + i] = r ? r.w : 0;
  }
  const qi = (arr, x, y) => { const fx = clamp(x / QG, 0, QN - 1.001), fy = clamp(y / QG, 0, QN - 1.001), i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j; const a = arr[j * QN + i], b = arr[j * QN + i + 1], c = arr[(j + 1) * QN + i], d = arr[(j + 1) * QN + i + 1]; return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; };
  for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) {
    const x = i * HCELL, y = j * HCELL;
    let edge = qi(qEdge, x, y);
    if (edge > reach + 10) continue;
    let r;
    if (edge < 26) { r = riverAt(x, y, 60); if (!r) continue; }
    else r = { edge, level: qi(qLevel, x, y), w: qi(qW, x, y) };
    const h0 = H[j * HN + i];
    let h;
    if (r.edge < 0) h = r.level - 0.4 - 1.8 * (1 - Math.pow(clamp(-r.edge / (r.w / 2), 0, 1) - 1, 2));
    else {
      const bank = r.level + 0.35 + 1.2 * smoothstep(0, 7, r.edge);
      const plain = r.level + 1.6 + 0.6 * N2.fbm(x / 90, y / 90, 2);
      const k = smoothstep(8, fpW * (0.8 + 0.5 * (0.5 + 0.5 * N.fbm(x / 400, y / 400, 2))), r.edge);
      h = Math.min(h0, r.edge < 8 ? bank : plain * (1 - k) + h0 * k);
      h = Math.max(h, r.level + 0.3 * smoothstep(0, 3, r.edge));
    }
    H[j * HN + i] = h;
  }
  mark('river');

  // ------------------------------------------------------------- village site
  const inPlay = (x, y, m = 0) => x > PLAY_MARGIN + m && y > PLAY_MARGIN + m && x < SIZE - PLAY_MARGIN - m && y < SIZE - PLAY_MARGIN - m;
  let village = null;
  {
    const cands = [];
    for (let y = 350; y <= SIZE - 350; y += 25) for (let x = 350; x <= SIZE - 350; x += 25) {
      const r = riverAt(x, y, 600), rd = r ? r.edge : 600;
      if (rd < 170) continue;
      const score = -Math.abs(rd - 300) / 100 - slopeAt(x, y) * 40 + R.next() * 1.5;
      cands.push({ x, y, score });
    }
    cands.sort((a, b) => b.score - a.score);
    village = cands[0] || { x: SIZE / 2, y: SIZE / 2 };
  }
  map.village = village;

  // ------------------------------------------------------------- roads
  const roads = []; // {pts, kind, halfW, name}
  const roadIdx = new PolyIndex(SIZE, 32);
  const roadCost = (kind) => (gx, gy) => {
    const x = gx * G, y = gy * G;
    if (x < 0 || y < 0 || x > SIZE || y > SIZE) return Infinity;
    const r = riverAt(x, y, 40);
    let c = 1 + 900 * Math.pow(slopeAt(x, y), 2);
    if (r && r.edge < 3) c += kind === ROAD.rail ? 40 : 30;
    else if (r && r.edge < 25) c += 3;
    if (kind !== ROAD.main && roadIdx.segs.length) { const d = roadIdx.distEdge(x, y, 30); if (d < 4) c *= 0.35; else if (d < 20) c += 2; }
    if (kind === ROAD.rail) { const vd = Math.hypot(x - village.x, y - village.y); if (vd < 160) c += 50; }
    return c;
  };
  // Straighten the crossing: replace the path near the river with a line perpendicular to the river.
  const straightenCrossing = (pts, half = 45) => {
    for (let i = 0; i < pts.length - 1; i++) {
      for (let k = 0; k < rPts.length - 1; k++) {
        const hit = segIntersect(pts[i], pts[i + 1], rPts[k], rPts[k + 1]);
        if (!hit) continue;
        const tx = rPts[k + 1].x - rPts[k].x, ty = rPts[k + 1].y - rPts[k].y, tl = Math.hypot(tx, ty);
        let nx = -ty / tl, ny = tx / tl;
        if (nx * (pts[i + 1].x - pts[i].x) + ny * (pts[i + 1].y - pts[i].y) < 0) { nx = -nx; ny = -ny; }
        const A = { x: hit.x - nx * half, y: hit.y - ny * half }, B = { x: hit.x + nx * half, y: hit.y + ny * half };
        const before = pts.slice(0, i + 1).filter((p) => dist(p, hit) > half + 8), after = pts.slice(i + 1).filter((p) => dist(p, hit) > half + 8);
        return { pts: [...before, A, { x: hit.x, y: hit.y }, B, ...after], crossing: { x: hit.x, y: hit.y, ang: Math.atan2(ny, nx) } };
      }
    }
    return { pts, crossing: null };
  };
  const bridges = [];
  const route = (wps, kind, name) => {
    let all = [];
    for (let k = 0; k < wps.length - 1; k++) {
      const a = [Math.round(clamp(wps[k].x, 0, SIZE) / G), Math.round(clamp(wps[k].y, 0, SIZE) / G)], b = [Math.round(clamp(wps[k + 1].x, 0, SIZE) / G), Math.round(clamp(wps[k + 1].y, 0, SIZE) / G)];
      const p = astar(GN, GN, roadCost(kind), a, b, 1) || [a, b];
      const seg = p.map(([gx, gy]) => ({ x: gx * G, y: gy * G }));
      all = all.length ? all.concat(seg.slice(1)) : seg;
    }
    all[0] = { ...wps[0] }; all[all.length - 1] = { ...wps[wps.length - 1] };
    let pts = simplify(all, kind === ROAD.rail ? 14 : 7);
    const crossings = [];
    for (let guard = 0; guard < 3; guard++) {
      const r = straightenCrossing(pts, kind === ROAD.rail ? 60 : 42);
      if (!r.crossing || crossings.some((c) => dist(c, r.crossing) < 30)) break;
      pts = r.pts; crossings.push(r.crossing);
    }
    pts = resample(chaikin(pts, kind === ROAD.rail ? 4 : 3), kind === ROAD.rail ? 6 : 5);
    // where this road runs along an existing road (the router is told to share), keep only the stretches off it and
    // end each at a clean junction on the other road, so two carriageways never overlap
    let pieces = [pts];
    if (kind !== ROAD.rail && kind !== ROAD.main && roadIdx.segs.length) {
      const notRail = (s) => roads[s.line].kind !== ROAD.rail;
      const band = pts.map((p) => roadIdx.distEdge(p.x, p.y, 30, notRail) < 7);
      // junction point: the other road's centreline nearest to p
      const snap = (p) => { const n = roadIdx.nearest(p.x, p.y, 30, notRail); return n ? { x: n.seg.ax + (n.seg.bx - n.seg.ax) * n.t, y: n.seg.ay + (n.seg.by - n.seg.ay) * n.t } : p; };
      pieces = [];
      let run = null;
      for (let i = 0; i <= pts.length; i++) {
        if (i < pts.length && !band[i]) { if (!run) run = i > 0 ? [snap(pts[i - 1])] : []; run.push(pts[i]); }
        else if (run) { if (i < pts.length) run.push(snap(pts[i])); if (polylineLength(run) > 30) pieces.push(run); run = null; }
      }
      if (!pieces.length) pieces = [pts];
    }
    pts = pieces[0];
    for (let k = 1; k < pieces.length; k++) { const extra = { pts: pieces[k], kind, halfW: ROAD_HALF_W[kind], name }; roads.push(extra); roadIdx.add(extra.pts, roads.length - 1, extra.halfW); }
    const road = { pts, kind, halfW: ROAD_HALF_W[kind], name };
    const onPiece = (c) => pieces.some((pc) => pc.some((p) => dist(p, c) < 12));
    for (const c of crossings) {
      if (!onPiece(c)) continue;
      const r = riverAt(c.x, c.y, 40);
      bridges.push({ x: c.x, y: c.y, ang: c.ang, len: (r ? r.w : 18) + 18, w: ROAD_HALF_W[kind] * 2 + (kind === ROAD.rail ? 2.5 : 2.2), kind, road: roads.length });
    }
    roads.push(road); roadIdx.add(pts, roads.length - 1, road.halfW);
    return road;
  };
  const edgeWp = (side, f) => side === 0 ? { x: f * SIZE, y: -30 } : side === 1 ? { x: SIZE + 30, y: f * SIZE } : side === 2 ? { x: f * SIZE, y: SIZE + 30 } : { x: -30, y: f * SIZE };
  // main road crosses the river: enters on one side, through the village, exits on the other
  const mainSides = vertical ? [3, 1] : [0, 2];
  const r1 = route([edgeWp(mainSides[0], R.range(0.25, 0.75)), village, edgeWp(mainSides[1], R.range(0.25, 0.75))], ROAD.main, 'main');
  // secondary road from the village to one of the other edges
  const secSide = vertical ? (R.chance(0.5) ? 0 : 2) : (R.chance(0.5) ? 1 : 3);
  const r2 = route([village, edgeWp(secSide, R.range(0.25, 0.75))], ROAD.secondary, 'secondary');
  // minor road: from a point on the main road beyond the river to the remaining edge
  {
    const L1 = polylineLength(r1.pts);
    const vS = nearestOnPolyline(village, r1.pts).s;
    let best = null;
    for (const f of [0.15, 0.25, 0.75, 0.85]) {
      const p = pointAt(r1.pts, L1 * f), rr = riverAt(p.x, p.y, 2000) || { edge: 2000 };
      if (Math.abs(L1 * f - vS) < 300 || !rr || rr.edge < 120 || !inPlay(p.x, p.y, 60)) continue;
      if (!best || R.chance(0.5)) best = p;
    }
    const other = vertical ? (secSide === 0 ? 2 : 0) : (secSide === 1 ? 3 : 1);
    if (best) route([best, edgeWp(other, R.range(0.2, 0.8))], ROAD.minor, 'minor');
  }
  // railway: edge to edge, gentle, avoiding the village
  if (opts.rail !== false) {
    const sides = vertical ? (R.chance(0.5) ? [0, 2] : [3, 1]) : (R.chance(0.5) ? [3, 1] : [0, 2]);
    route([edgeWp(sides[0], R.range(0.15, 0.85)), edgeWp(sides[1], R.range(0.15, 0.85))], ROAD.rail, 'rail');
  }
  map.roads = roads; map.bridges = bridges;
  mark('roads');

  // ------------------------------------------------------------- blocks (areas between roads, river and rail)
  const B = new Int32Array(BN * BN); // -1 barrier, 0 unassigned, >0 block id
  const stampCapsule = (a, b, r) => {
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - r)), x1 = Math.min(BN - 1, Math.ceil(Math.max(a.x, b.x) + r));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - r)), y1 = Math.min(BN - 1, Math.ceil(Math.max(a.y, b.y) + r));
    const ex = b.x - a.x, ey = b.y - a.y, l2 = ex * ex + ey * ey;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let t = l2 ? ((px - a.x) * ex + (py - a.y) * ey) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (Math.hypot(px - a.x - ex * t, py - a.y - ey * t) <= r) B[y * BN + x] = -1;
    }
  };
  for (const rd of roads) for (let i = 0; i < rd.pts.length - 1; i++) stampCapsule(rd.pts[i], rd.pts[i + 1], rd.halfW + 1.2);
  for (let i = 0; i < rPts.length - 1; i++) stampCapsule(rPts[i], rPts[i + 1], river.w[i] / 2 + 2.5);
  const blocks = [null];
  {
    const stack = new Int32Array(BN * BN);
    for (let s = 0; s < BN * BN; s++) {
      if (B[s] !== 0) continue;
      const id = blocks.length; let sp = 0, n = 0, sx = 0, sy = 0, minx = 1e9, miny = 1e9, maxx = -1, maxy = -1;
      stack[sp++] = s; B[s] = id;
      while (sp) {
        const c = stack[--sp], x = c % BN, y = (c / BN) | 0; n++; sx += x; sy += y;
        if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (x > 0 && B[c - 1] === 0) { B[c - 1] = id; stack[sp++] = c - 1; }
        if (x < BN - 1 && B[c + 1] === 0) { B[c + 1] = id; stack[sp++] = c + 1; }
        if (y > 0 && B[c - BN] === 0) { B[c - BN] = id; stack[sp++] = c - BN; }
        if (y < BN - 1 && B[c + BN] === 0) { B[c + BN] = id; stack[sp++] = c + BN; }
      }
      blocks.push({ id, area: n * BCELL * BCELL, cx: sx / n, cy: sy / n, minx, miny, maxx, maxy, root: -1 });
    }
  }
  mark('blocks');

  // ------------------------------------------------------------- field BSP per block
  // nodes: {nx, ny, c, edge, l, r, ax, ay, bx, by} (l/r: node index >= 0, or -(fieldId+1) for leaves)
  const nodes = [], fields = [];
  const vDist = (x, y) => Math.hypot(x - village.x, y - village.y);
  const SPACING = 4;
  for (const blk of blocks) {
    if (!blk) continue;
    const pts = [];
    for (let y = blk.miny + 2; y <= blk.maxy; y += SPACING) for (let x = blk.minx + 2; x <= blk.maxx; x += SPACING) if (B[y * BN + x] === blk.id) pts.push(x + 0.5, y + 0.5);
    if (pts.length < 6) { blk.root = -1; continue; }
    const rng = R.fork('block' + blk.id);
    // base orientation for the whole block: the nearest road's direction at its centroid (fields align to roads and each other)
    const nb = roadIdx.nearest(blk.cx, blk.cy, 800);
    const baseAng = nb ? Math.atan2(nb.ty, nb.tx) : rng.range(0, Math.PI);
    const build = (P, depth, drift) => {
      const n = P.length / 2, area = n * SPACING * SPACING;
      let cx = 0, cy = 0; for (let i = 0; i < P.length; i += 2) { cx += P[i]; cy += P[i + 1]; } cx /= n; cy /= n;
      const vd = vDist(cx, cy);
      const target = (vd < 320 ? rng.range(0.4, 1.4) : rng.range(1.0, 4.2)) * 10000;
      if (area < target * 1.5 || depth > 12) return leaf(P, cx, cy, area);
      // split across the longer extent, in the block's frame (two orthogonal directions, slowly drifting with depth)
      const fa = baseAng + drift;
      let e0 = [Infinity, -Infinity], e1 = [Infinity, -Infinity];
      const c0 = Math.cos(fa), s0 = Math.sin(fa);
      for (let i = 0; i < P.length; i += 2) { const u = P[i] * c0 + P[i + 1] * s0, v = -P[i] * s0 + P[i + 1] * c0; if (u < e0[0]) e0[0] = u; if (u > e0[1]) e0[1] = u; if (v < e1[0]) e1[0] = v; if (v > e1[1]) e1[1] = v; }
      const lu = e0[1] - e0[0], lv = e1[1] - e1[0];
      let ang = lu >= lv ? fa : fa + Math.PI / 2;
      if (Math.max(lu, lv) < 2.2 * Math.min(lu, lv) && rng.chance(0.18)) ang += Math.PI / 2; // occasional strip fields
      ang += rng.range(-0.035, 0.035);
      const nx = Math.cos(ang), ny = Math.sin(ang); // the split line's normal points along the long axis
      const proj = []; for (let i = 0; i < P.length; i += 2) proj.push(P[i] * nx + P[i + 1] * ny);
      const sorted = proj.slice().sort((a, b) => a - b);
      const c = sorted[Math.floor(sorted.length * rng.range(0.38, 0.62))];
      const L = [], Rr = [];
      for (let i = 0, k = 0; i < P.length; i += 2, k++) (proj[k] < c ? L : Rr).push(P[i], P[i + 1]);
      if (L.length / 2 * SPACING * SPACING < target * 0.3 || Rr.length / 2 * SPACING * SPACING < target * 0.3) return leaf(P, cx, cy, area);
      // extent of the split line inside this cell
      let tmin = Infinity, tmax = -Infinity; const tx = -ny, ty = nx;
      for (let i = 0, k = 0; i < P.length; i += 2, k++) if (Math.abs(proj[k] - c) < SPACING * 0.75) { const t = P[i] * tx + P[i + 1] * ty; if (t < tmin) tmin = t; if (t > tmax) tmax = t; }
      const node = { nx, ny, c, edge: 0, l: 0, r: 0, ax: nx * c + tx * tmin, ay: ny * c + ty * tmin, bx: nx * c + tx * tmax, by: ny * c + ty * tmax, depth };
      const e = rng.next(), nearV = vd < 400;
      node.edge = e < (nearV ? 0.4 : 0.3) ? EDGE.hedge : e < (nearV ? 0.6 : 0.5) ? EDGE.hedgeTrees : e < 0.62 ? EDGE.fence : e < 0.72 ? EDGE.ditch : EDGE.open;
      const id = nodes.length; nodes.push(node);
      node.l = build(L, depth + 1, drift + rng.range(-0.06, 0.06)); node.r = build(Rr, depth + 1, drift + rng.range(-0.06, 0.06));
      return id;
    };
    const leaf = (P, cx, cy, area) => {
      let sxx = 0, syy = 0, sxy = 0; const n = P.length / 2;
      for (let i = 0; i < P.length; i += 2) { const dx = P[i] - cx, dy = P[i + 1] - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      const axis = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const f = { id: fields.length, block: blk.id, cx, cy, area, axis, lu: LU.meadow, rowAng: axis, slope: slopeAt(cx, cy), h: hAt(cx, cy), pts: P, seed: R.next(), growth: R.next() };
      fields.push(f);
      return -(f.id + 1);
    };
    blk.root = build(pts, 0, 0);
  }
  map.nodes = nodes; map.fields = fields; map.blocks = blocks; map.blockRaster = B;
  mark('fields');

  // ------------------------------------------------------------- land use
  {
    const forestSeeds = [];
    const nF = R.int(2) + 2;
    for (let k = 0; k < 60 && forestSeeds.length < nF; k++) {
      const x = R.range(0, SIZE), y = R.range(0, SIZE);
      if (vDist(x, y) < 450) continue;
      const r = riverAt(x, y, 300); if (r && r.edge < 60) continue;
      if (forestSeeds.some((s) => Math.hypot(s.x - x, s.y - y) < 500)) continue;
      forestSeeds.push({ x, y, r: R.range(110, 220) });
    }
    map.forestSeeds = forestSeeds;
    const arable = [[LU.wheat, 24], [LU.stubble, 15], [LU.ploughed, 11], [LU.maize, 11], [LU.barley, 9], [LU.youngCrop, 8], [LU.ley, 8], [LU.rapeseed, 4], [LU.fallow, 5], [LU.meadow, 5]];
    const pickW = (list, rng) => { let t = 0; for (const [, w] of list) t += w; let v = rng.next() * t; for (const [k, w] of list) { if ((v -= w) < 0) return k; } return list[0][0]; };
    let orchards = 0;
    for (const f of fields) {
      const rng = R.fork('lu' + f.id);
      const vd = vDist(f.cx, f.cy), rr = riverAt(f.cx, f.cy, 400), rd = rr ? rr.edge : 400;
      const fn = N.fbm(f.cx / 300 + 40, f.cy / 300, 2) * 60;
      const inForest = forestSeeds.some((s) => Math.hypot(s.x - f.cx, s.y - f.cy) < s.r + fn);
      if (f.area < 2500) f.lu = LU.rough;
      else if (inForest || f.slope > 0.13 || (f.area < 9000 && vd > 350 && rng.chance(0.12))) f.lu = LU.forest;
      else if (rd < 50 && rng.chance(0.6)) f.lu = rng.chance(0.4) ? LU.wetMeadow : LU.pasture;
      else if (rd < 140 && rng.chance(0.5)) f.lu = rng.chance(0.65) ? LU.pasture : LU.meadow;
      else if (vd < 260) { const v = rng.next(); f.lu = v < 0.45 ? LU.pasture : v < 0.62 && orchards < 3 ? (orchards++, LU.orchard) : v < 0.8 ? LU.meadow : pickW(arable, rng); }
      else f.lu = rng.chance(0.14) ? LU.pasture : pickW(arable, rng);
      f.rowAng = f.axis + (rng.chance(0.2) ? Math.PI / 2 : 0) + rng.range(-0.02, 0.02);
      f.stand = f.lu === LU.forest ? (rng.chance(0.2) ? 'conifer' : rng.chance(0.3) ? 'mixed' : 'broadleaf') : null;
    }
  }
  mark('landuse');

  // field lookup (CPU mirror of the shader's BSP traversal)
  const fieldAt = (x, y) => {
    const xi = Math.floor(x / BCELL), yi = Math.floor(y / BCELL);
    if (xi < 0 || yi < 0 || xi >= BN || yi >= BN) return null;
    const b = B[yi * BN + xi]; if (b <= 0) return null;
    let n = blocks[b].root; if (n === -1) return null;
    let minD = Infinity, minNode = -1;
    while (n >= 0) { const nd = nodes[n]; const s = x * nd.nx + y * nd.ny - nd.c; if (Math.abs(s) < minD) { minD = Math.abs(s); minNode = n; } n = s < 0 ? nd.l : nd.r; }
    return { f: fields[-n - 1], edgeD: minD, node: minNode };
  };
  map.fieldAt = fieldAt;

  // ------------------------------------------------------------- settlements
  const buildings = [], yards = [], lots = [];
  const occupied = []; // OBBs to avoid
  const clearOfRoads = (r, pad) => {
    // sample the outline every ~6 m and a grid inside, so a road crossing between the corners is caught
    const pts = [];
    const nu = Math.max(2, Math.ceil(r.w / 6)), nv = Math.max(2, Math.ceil(r.h / 6));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) if (i === 0 || j === 0 || i === nu || j === nv || (i % 2 === 0 && j % 2 === 0)) pts.push([i / nu - 0.5, j / nv - 0.5]);
    for (const c of pts) {
      const cs = Math.cos(r.rot), sn = Math.sin(r.rot);
      const x = r.x + c[0] * r.w * cs - c[1] * r.h * sn, y = r.y + c[0] * r.w * sn + c[1] * r.h * cs;
      if (roadIdx.distEdge(x, y, 30) < pad) return false;
      const rv = riverAt(x, y, 60); if (rv && rv.edge < pad + 6) return false;
      if (!inPlay(x, y, -PLAY_MARGIN + 10)) return false;
    }
    for (const b of bridges) if (Math.hypot(b.x - r.x, b.y - r.y) < b.len / 2 + Math.max(r.w, r.h) / 2 + 10) return false;
    return true;
  };
  const free = (r, pad = 1) => !occupied.some((o) => obbOverlap(o, r, pad));
  const roofMats = ['tileRed', 'tileRed', 'tileBrown', 'slate', 'tileRed', 'slate', 'tileOld'];
  const addHouse = (lot, rng, front) => {
    // front: unit normal pointing to the road
    const along = lot.rot, gableToRoad = rng.chance(0.3);
    let w = rng.range(8.5, 13), d = rng.range(7, 9.5);
    if (gableToRoad) [w, d] = [d + 1, w - 1];
    const set = rng.range(3, 7);
    const cx = lot.x + front.x * (lot.h / 2 - set - d / 2), cy = lot.y + front.y * (lot.h / 2 - set - d / 2);
    const two = rng.chance(0.7);
    const mat = rng.pick(roofMats);
    const house = { x: cx, y: cy, w, h: d, rot: along, roof: rng.chance(0.7) ? 'gable' : 'hip', mat, eave: two ? 5.6 : 3.1, pitch: rng.range(35, 45), chimney: rng.chance(0.75), kind: 'house', seed: rng.next() };
    buildings.push(house);
    if (rng.chance(0.3)) { // rear wing (L-shape)
      const side = rng.chance(0.5) ? -1 : 1, ww = rng.range(4.5, 6.5), wd = rng.range(5, 8);
      const ax = Math.cos(along), ay = Math.sin(along);
      buildings.push({ x: cx + ax * side * (w / 2 - ww / 2) - front.x * (d / 2 + wd / 2 - 0.3), y: cy + ay * side * (w / 2 - ww / 2) - front.y * (d / 2 + wd / 2 - 0.3), w: ww, h: wd, rot: along, roof: 'gable', ridgeAcross: true, mat, eave: two ? 5.2 : 3.0, pitch: house.pitch, kind: 'wing', seed: rng.next() });
    }
    if (rng.chance(0.55)) { // garage or shed behind
      const ww = rng.range(3.5, 6.5), wd = rng.range(3.5, 6);
      const side = rng.chance(0.5) ? -1 : 1, ax = Math.cos(along), ay = Math.sin(along);
      const ox = side * rng.range(0.15, 0.38) * lot.w, back = -rng.range(0.05, 0.25) * lot.h;
      const g = { x: lot.x + ax * ox + front.x * back, y: lot.y + ay * ox + front.y * back, w: ww, h: wd, rot: along + rng.range(-0.05, 0.05), roof: rng.chance(0.6) ? 'flat' : 'shed', mat: rng.chance(0.5) ? 'felt' : rng.chance(0.5) ? 'metal' : 'tileRed', eave: 2.6, pitch: 12, kind: 'shed', seed: rng.next() };
      if (!buildings.some((b) => obbOverlap(b, g, 1.5))) buildings.push(g);
    }
    // driveway/yard by the house
    { // driveway beside the house, from the front of the house to the lot's road edge (never onto the road)
      const ds = rng.chance(0.5) ? 1 : -1, dw = rng.range(3, 4.5), off = ds * (w / 2 + dw / 2 + 0.6);
      yards.push({ x: lot.x + front.x * (lot.h / 2 - set / 2) + Math.cos(along) * off, y: lot.y + front.y * (lot.h / 2 - set / 2) + Math.sin(along) * off, w: dw, h: set, rot: along, surf: rng.chance(0.6) ? 'gravel' : 'concrete' });
    }
  };
  // village lots along every road near the centre
  {
    const rng = R.fork('village');
    const VR = rng.range(190, 250);
    // church on a large plot near the centre
    const r1n = nearestOnPolyline(village, r1.pts);
    for (let tries = 0; tries < 120 && !map.church; tries++) {
      const side = tries % 2 ? 1 : -1, off = rng.range(-90, 90), rdC = tries % 3 === 2 ? r2 : r1;
      const p = pointAt(rdC.pts, nearestOnPolyline(village, rdC.pts).s + off);
      const nx = -p.ty * side, ny = p.tx * side, rot = Math.atan2(p.ty, p.tx);
      const plot = { x: p.x + nx * (rdC.halfW + 3 + 22), y: p.y + ny * (rdC.halfW + 3 + 22), w: 46, h: 40, rot };
      if (!clearOfRoads(plot, 1) || !free({ ...plot, w: plot.w - 4, h: plot.h - 4 }, 0)) continue;
      // remove lots/buildings it overlaps (it takes precedence near the centre)
      occupied.push(plot);
      const ax = Math.cos(rot), ay = Math.sin(rot);
      buildings.push({ x: plot.x + nx * 2, y: plot.y + ny * 2, w: 24, h: 10, rot, roof: 'gable', mat: 'slate', eave: 8, pitch: 48, kind: 'church', seed: rng.next() });
      buildings.push({ x: plot.x + nx * 2 + ax * 15.5, y: plot.y + ny * 2 + ay * 15.5, w: 7, h: 7, rot, roof: 'pyramid', mat: 'slate', eave: 19, pitch: 62, kind: 'tower', seed: rng.next() });
      buildings.push({ x: plot.x + nx * 2 - ax * 15, y: plot.y + ny * 2 - ay * 15, w: 7, h: 7.5, rot, roof: 'gable', mat: 'slate', eave: 6.5, pitch: 48, kind: 'chancel', ridgeAcross: false, seed: rng.next() });
      map.church = { ...plot };
      lots.push({ ...plot, front: { x: -nx, y: -ny }, churchyard: true, seed: rng.next() });
    }
    for (const rd of roads) {
      if (rd.kind === ROAD.rail) continue;
      const L = polylineLength(rd.pts);
      const c = nearestOnPolyline(village, rd.pts);
      if (c.d > VR) continue;
      for (const dir of [-1, 1]) for (const side of [-1, 1]) {
        let s = c.s + dir * rng.range(8, 20);
        while (s > 0 && s < L) {
          const p = pointAt(rd.pts, s), vd = Math.hypot(p.x - village.x, p.y - village.y);
          if (vd > VR) break;
          const fw = rng.range(17, 27), depth = rng.range(28, 44);
          const nx = -p.ty * side, ny = p.tx * side; // outward normal from the road
          const lot = { x: p.x + nx * (rd.halfW + 2.5 + depth / 2), y: p.y + ny * (rd.halfW + 2.5 + depth / 2), w: fw - 1.5, h: depth, rot: Math.atan2(p.ty, p.tx) };
          const prob = 0.95 - 0.7 * smoothstep(VR * 0.5, VR, vd);
          if (rng.chance(prob) && clearOfRoads(lot, 1.5) && free(lot, 0.5)) {
            occupied.push(lot); lots.push({ ...lot, front: { x: -nx, y: -ny }, seed: rng.next() });
            addHouse(lot, rng, { x: -nx, y: -ny });
          }
          s += dir * fw;
        }
      }
    }
    map.villageRadius = VR;
  }
  // farmsteads
  {
    const rng = R.fork('farms');
    const nFarms = rng.int(3) + 3;
    map.farms = [];
    for (let tries = 0; tries < 300 && map.farms.length < nFarms; tries++) {
      const rd = roads[rng.int(roads.length)]; if (rd.kind === ROAD.rail) continue;
      const L = polylineLength(rd.pts), s = rng.range(0.08, 0.92) * L, p = pointAt(rd.pts, s);
      if (!inPlay(p.x, p.y, 40) || vDist(p.x, p.y) < map.villageRadius + 120) continue;
      if (map.farms.some((f) => Math.hypot(f.x - p.x, f.y - p.y) < 300)) continue;
      const side = rng.chance(0.5) ? 1 : -1, nx = -p.ty * side, ny = p.tx * side, rot = Math.atan2(p.ty, p.tx) + rng.range(-0.08, 0.08);
      const W = rng.range(55, 80), D = rng.range(45, 65), back = rng.range(25, 70);
      const yard = { x: p.x + nx * (rd.halfW + back + D / 2), y: p.y + ny * (rd.halfW + back + D / 2), w: W, h: D, rot };
      const rv = riverAt(yard.x, yard.y, 200); if (rv && rv.edge < 70) continue;
      if (!clearOfRoads(yard, 3) || !free(yard, 6)) continue;
      occupied.push(yard);
      const farm = { x: yard.x, y: yard.y, yard, road: roads.indexOf(rd), access: { a: { x: p.x + nx * rd.halfW, y: p.y + ny * rd.halfW }, b: { x: yard.x - nx * D * 0.3, y: yard.y - ny * D * 0.3 } } };
      map.farms.push(farm);
      yards.push({ ...yard, w: W * 0.62, h: D * 0.55, surf: rng.chance(0.5) ? 'concrete' : 'farmyard' });
      const ax = Math.cos(rot), ay = Math.sin(rot);
      const at = (u, v) => ({ x: yard.x + ax * u * W - nx * v * D, y: yard.y + ay * u * W - ny * v * D });
      // farmhouse near the road side corner, barns round the back of the yard
      const hp = at(-0.3, 0.32);
      const fh = { ...hp, w: rng.range(10, 13), h: rng.range(7.5, 9), rot, roof: rng.chance(0.6) ? 'gable' : 'hip', mat: rng.pick(['tileRed', 'slate', 'tileBrown']), eave: 5.6, pitch: 40, chimney: true, kind: 'farmhouse', seed: rng.next() };
      if (clearOfRoads(fh, 2)) buildings.push(fh);
      const nb = rng.int(3) + 2;
      const slots = [[0.18, -0.36, 0], [-0.25, -0.36, 0], [0.4, 0.05, 1], [0.15, 0.36, 0], [-0.42, -0.05, 1]];
      for (let k = 0; k < nb; k++) {
        const [u, v, turn] = slots[k];
        const bw = rng.range(18, 32), bd = rng.range(9, 14);
        const b = { ...at(u, v), w: turn ? bd : bw, h: turn ? bw * 0.8 : bd, rot, roof: rng.chance(0.75) ? 'gable' : 'shed', mat: rng.pick(['metal', 'metal', 'metalRust', 'fibreCement', 'tileOld']), eave: rng.range(4.5, 6.5), pitch: rng.range(12, 22), kind: 'barn', seed: rng.next() };
        if (!buildings.some((o) => obbOverlap(o, b, 1.5)) && clearOfRoads(b, 2)) buildings.push(b);
      }
      farm.silage = rng.chance(0.6) ? { ...at(0.38, 0.34), w: 22, h: 9, rot } : null;
      farm.slurry = rng.chance(0.5) ? { ...at(-0.44, -0.4), r: rng.range(6, 9) } : null;
    }
  }
  map.buildings = buildings; map.yards = yards; map.lots = lots;
  mark('settlements');

  // ------------------------------------------------------------- tracks (farm access along field edges) and the ford
  const tracks = [];
  {
    const rng = R.fork('tracks');
    for (const f of map.farms) tracks.push({ pts: resample([f.access.a, f.access.b], 5), kind: ROAD.track, halfW: ROAD_HALF_W[ROAD.track], name: 'farm' });
    const cand = nodes.filter((n) => Math.hypot(n.bx - n.ax, n.by - n.ay) > 120);
    rng.shuffle(cand);
    let made = 0;
    for (const n of cand) {
      if (made >= 9) break;
      const a = { x: n.ax, y: n.ay }, b = { x: n.bx, y: n.by };
      const da = roadIdx.distEdge(a.x, a.y, 40), db = roadIdx.distEdge(b.x, b.y, 40);
      if (Math.min(da, db) > 14) continue;
      if (!inPlay(a.x, a.y, -80) || !inPlay(b.x, b.y, -80)) continue;
      const [s, e] = da < db ? [a, b] : [b, a];
      const len = dist(s, e) * rng.range(0.55, 1);
      const ux = (e.x - s.x) / dist(s, e), uy = (e.y - s.y) / dist(s, e);
      const pts = resample([s, { x: s.x + ux * len, y: s.y + uy * len }], 5);
      n.track = true; tracks.push({ pts, kind: ROAD.track, halfW: ROAD_HALF_W[ROAD.track], name: 'field', node: nodes.indexOf(n) });
      made++;
    }
    // a ford: a track crossing the river well away from the bridges
    const L = river.s[river.s.length - 1];
    for (let tries = 0; tries < 40; tries++) {
      const s = rng.range(0.25, 0.75) * L, p = pointAt(rPts, s);
      if (!inPlay(p.x, p.y, 30) || bridges.some((b) => Math.hypot(b.x - p.x, b.y - p.y) < 220)) continue;
      const nx = -p.ty, ny = p.tx;
      const ends = [-1, 1].map((sg) => {
        for (let k = 40; k < 500; k += 10) { const x = p.x + nx * sg * k, y = p.y + ny * sg * k; if (roadIdx.distEdge(x, y, 20) < 3) return { x, y, k }; }
        return { x: p.x + nx * sg * 140, y: p.y + ny * sg * 140, k: 140 };
      });
      const pts = resample(chaikin([ends[0], { x: p.x - nx * 30, y: p.y - ny * 30 }, { x: p.x + nx * 30, y: p.y + ny * 30 }, ends[1]], 2), 5);
      tracks.push({ pts, kind: ROAD.track, halfW: ROAD_HALF_W[ROAD.track], name: 'ford' });
      map.ford = { x: p.x, y: p.y, ang: Math.atan2(ny, nx) };
      break;
    }
  }
  map.tracks = tracks;
  const trackIdx = new PolyIndex(SIZE, 32); tracks.forEach((t, i) => trackIdx.add(t.pts, i, t.halfW));
  mark('tracks');

  // ------------------------------------------------------------- trees
  // packed: x, y, r (crown radius), h (height), species, seed, lobes, lean
  const T = [];
  const OC = 2, ON = SIZE / OC; const occ = new Uint8Array(ON * ON); // coarse occupancy for buildings/yards/roads
  const markRect = (r, pad) => {
    const cs = Math.cos(r.rot), sn = Math.sin(r.rot), ext = (Math.hypot(r.w, r.h) / 2 + pad);
    for (let y = Math.max(0, Math.floor((r.y - ext) / OC)); y <= Math.min(ON - 1, Math.floor((r.y + ext) / OC)); y++) for (let x = Math.max(0, Math.floor((r.x - ext) / OC)); x <= Math.min(ON - 1, Math.floor((r.x + ext) / OC)); x++) {
      const dx = x * OC + 1 - r.x, dy = y * OC + 1 - r.y, u = dx * cs + dy * sn, v = -dx * sn + dy * cs;
      if (Math.abs(u) < r.w / 2 + pad && Math.abs(v) < r.h / 2 + pad) occ[y * ON + x] = 1;
    }
  };
  for (const b of buildings) markRect(b, 1.5);
  for (const y of yards) markRect(y, 0.5);
  const clearAt = (x, y, r, kind = 0) => {
    if (x < -20 || y < -20 || x > SIZE + 20 || y > SIZE + 20) return false;
    const xi = Math.floor(x / OC), yi = Math.floor(y / OC);
    if (xi >= 0 && yi >= 0 && xi < ON && yi < ON && occ[yi * ON + xi]) return false;
    if (roadIdx.distEdge(x, y, 30, (s) => roads[s.line].kind !== ROAD.rail) < r * 0.45 + 0.6) return false;
    if (roadIdx.distEdge(x, y, 30, (s) => roads[s.line].kind === ROAD.rail) < r + 3) return false;
    if (trackIdx.distEdge(x, y, 30) < r * 0.4 + 0.4) return false;
    const rv = riverAt(x, y, 40); if (rv && rv.edge < (kind === SP.willow ? -0.5 : 1.5)) return false;
    for (const b of bridges) if (Math.hypot(b.x - x, b.y - y) < b.len / 2 + r) return false;
    return true;
  };
  // spatial hash to avoid crown overlap
  const TH = new Map(), THC = 8;
  const thKey = (x, y) => (Math.floor(x / THC) + 1000) * 4096 + Math.floor(y / THC) + 1000;
  const tooClose = (x, y, r, k = 0.8) => {
    const cx = Math.floor(x / THC), cy = Math.floor(y / THC);
    for (let j = cy - 2; j <= cy + 2; j++) for (let i = cx - 2; i <= cx + 2; i++) { const l = TH.get((i + 1000) * 4096 + j + 1000); if (!l) continue; for (const t of l) if (Math.hypot(t[0] - x, t[1] - y) < (t[2] + r) * k) return true; }
    return false;
  };
  const addTree = (x, y, r, h, sp, rng, check = true, k = 0.8) => {
    if (check && (!clearAt(x, y, r, sp) || tooClose(x, y, r, k))) return false;
    const t = [x, y, r, h, sp, rng.next(), 3 + rng.int(6), rng.range(-1, 1)];
    T.push(t); const key = thKey(x, y); let l = TH.get(key); if (!l) TH.set(key, (l = [])); l.push(t);
    return true;
  };
  const trng = R.fork('trees');
  // forests: broadleaf, mixed, conifer plantations
  for (const f of fields) {
    if (f.lu !== LU.forest) continue;
    const rng = R.fork('forest' + f.id);
    const P = f.pts; const plantation = f.stand === 'conifer';
    const ca = Math.cos(f.rowAng), sa = Math.sin(f.rowAng);
    const cand = [];
    if (plantation) {
      const sp = rng.range(4.2, 5.2);
      let minu = Infinity, maxu = -Infinity, minv = Infinity, maxv = -Infinity;
      for (let i = 0; i < P.length; i += 2) { const u = P[i] * ca + P[i + 1] * sa, v = -P[i] * sa + P[i + 1] * ca; minu = Math.min(minu, u); maxu = Math.max(maxu, u); minv = Math.min(minv, v); maxv = Math.max(maxv, v); }
      for (let v = minv; v < maxv; v += sp) for (let u = minu; u < maxu; u += sp * rng.range(0.9, 1.1)) cand.push([u * ca - v * sa + rng.range(-0.6, 0.6), u * sa + v * ca + rng.range(-0.6, 0.6), 1]);
    } else {
      for (let i = 0; i < P.length; i += 2) for (let k = 0; k < 2; k++) cand.push([P[i] + rng.range(-2, 2), P[i + 1] + rng.range(-2, 2), 0]);
      rng.shuffle(cand);
    }
    const clearing = (x, y) => N2.fbm(x / 70 + f.id, y / 70, 2) > 0.42;
    for (const [x, y, pl] of cand) {
      const fa = fieldAt(x, y); if (!fa || fa.f !== f) continue;
      const edge = fa.edgeD;
      if (edge < 1.5) continue;
      if (!pl && clearing(x, y)) continue;
      let sp, r, h;
      if (pl) { sp = SP.conifer; r = rng.logNormal(2.3, 0.12); h = rng.range(15, 19); }
      else {
        const v = rng.next();
        sp = f.stand === 'mixed' ? (v < 0.35 ? SP.conifer : v < 0.75 ? SP.oak : SP.beech) : (v < 0.55 ? SP.oak : v < 0.9 ? SP.beech : SP.conifer);
        r = sp === SP.conifer ? rng.logNormal(2.4, 0.2) : rng.logNormal(3.4, 0.28);
        if (edge < 7) r *= 1.25;
        h = sp === SP.conifer ? rng.range(14, 22) : r * rng.range(3.2, 4.4);
        if (rng.chance(0.006)) { sp = SP.dead; r *= 0.8; }
      }
      addTree(x, y, r, h, sp, rng, true, pl ? 0.7 : 0.6);
    }
    // understorey: small trees and holly/hazel in the gaps so woodland reads as a closed canopy from above
    if (!plantation) for (const [x, y] of cand) {
      const fa = fieldAt(x, y); if (!fa || fa.f !== f || fa.edgeD < 1.2 || clearing(x, y)) continue;
      addTree(x, y, rng.range(1.8, 2.8), rng.range(5, 9), rng.chance(0.5) ? SP.bush : SP.alder, rng, true, 0.55);
    }
  }
  // hedgerows along field edges (bush chains plus standard trees)
  const hedges = []; // segments: ax, ay, bx, by (for the bake: dark hedge base)
  const hedgeLine = (a, b, withTrees, rng, gapK = 1) => {
    const L = dist(a, b); if (L < 6) return;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    let s = rng.range(0, 3), seg = null;
    while (s < L) {
      const x = a.x + ux * s, y = a.y + uy * s;
      const gap = N2.n(x / 23 + rng.next() * 0.01, y / 23) * gapK > 0.55 || trackIdx.distEdge(x, y, 20) < 4 || roadIdx.distEdge(x, y, 20) < 2.4;
      if (!gap) {
        const off = rng.range(-0.5, 0.5);
        if (addTree(x - uy * off, y + ux * off, rng.range(1.3, 2.3), rng.range(2.2, 3.6), SP.bush, rng, true, 0.35)) { if (!seg) seg = { ax: x, ay: y }; seg.bx = x; seg.by = y; }
        if (withTrees && rng.chance(0.07)) addTree(x + rng.range(-1, 1), y + rng.range(-1, 1), rng.logNormal(3.8, 0.25), rng.range(13, 20), rng.chance(0.85) ? SP.oak : SP.beech, rng, true, 0.5);
      } else if (seg) { hedges.push(seg); seg = null; }
      s += rng.range(1.3, 2.0);
    }
    if (seg) hedges.push(seg);
  };
  for (const n of nodes) {
    if (n.edge !== EDGE.hedge && n.edge !== EDGE.hedgeTrees) continue;
    const rng = R.fork('hedge' + nodes.indexOf(n));
    const off = n.track ? 3.5 : 0; // hedge beside a track, not on it
    hedgeLine({ x: n.ax + n.nx * off, y: n.ay + n.ny * off }, { x: n.bx + n.nx * off, y: n.by + n.ny * off }, n.edge === EDGE.hedgeTrees, rng);
  }
  // roadside hedges and avenues (poplars)
  for (const rd of roads) {
    if (rd.kind === ROAD.rail) continue;
    const rng = R.fork('roadside' + roads.indexOf(rd));
    for (const side of [-1, 1]) {
      let s = 0; const L = polylineLength(rd.pts);
      while (s < L) {
        const run = rng.range(60, 260), kind = rng.next();
        const p0 = pointAt(rd.pts, s);
        const vd = vDist(p0.x, p0.y);
        if (kind < 0.42 && vd > (map.villageRadius || 200)) {
          for (let t = s; t < Math.min(L, s + run); t += 15) {
            const p = pointAt(rd.pts, t), q = pointAt(rd.pts, Math.min(L, t + 15));
            const o = rd.halfW + 3.6;
            hedgeLine({ x: p.x - p.ty * o * side, y: p.y + p.tx * o * side }, { x: q.x - q.ty * o * side, y: q.y + q.tx * o * side }, rng.chance(0.4), rng, 0.8);
          }
        } else if (kind < 0.5 && vd > 150) {
          for (let t = s; t < Math.min(L, s + run); t += rng.range(9, 12)) {
            const p = pointAt(rd.pts, t), o = rd.halfW + 4.5;
            addTree(p.x - p.ty * o * side, p.y + p.tx * o * side, rng.range(1.8, 2.4), rng.range(20, 26), SP.poplar, rng, true, 0.5);
          }
        }
        s += run;
      }
    }
  }
  // riverbank trees: willows and alders in irregular clusters
  {
    const rng = R.fork('riparian');
    for (let i = 0; i < rPts.length; i += 2) for (const side of [-1, 1]) {
      const p = rPts[i], nx = -(rPts[Math.min(i + 1, rPts.length - 1)].y - rPts[Math.max(0, i - 1)].y), ny = rPts[Math.min(i + 1, rPts.length - 1)].x - rPts[Math.max(0, i - 1)].x, nl = Math.hypot(nx, ny);
      if (N.fbm(p.x / 140 + side * 13, p.y / 140, 2) < -0.05) continue;
      if (!rng.chance(0.35)) continue;
      const o = river.w[i] / 2 + rng.range(0.5, 7);
      const sp = rng.chance(0.55) ? SP.willow : SP.alder;
      addTree(p.x + nx / nl * o * side, p.y + ny / nl * o * side, sp === SP.willow ? rng.logNormal(3.6, 0.25) : rng.logNormal(2.8, 0.2), rng.range(8, 15), sp, rng, true, 0.75);
    }
  }
  // orchards, lone trees in pasture, gardens, churchyard, farm shelter belts
  for (const f of fields) {
    const rng = R.fork('ft' + f.id);
    if (f.lu === LU.orchard) {
      const sp = rng.range(6.5, 8), ca = Math.cos(f.rowAng), sa = Math.sin(f.rowAng);
      for (let v = -300; v < 300; v += sp) for (let u = -300; u < 300; u += sp) {
        const x = f.cx + u * ca - v * sa + rng.range(-0.4, 0.4), y = f.cy + u * sa + v * ca + rng.range(-0.4, 0.4);
        const fa = fieldAt(x, y); if (!fa || fa.f !== f || fa.edgeD < 4) continue;
        if (rng.chance(0.08)) continue;
        addTree(x, y, rng.range(1.8, 2.7), rng.range(4, 6), SP.fruit, rng, true, 0.6);
      }
    } else if (f.lu === LU.pasture || f.lu === LU.meadow) {
      const n = rng.int(f.lu === LU.pasture ? 4 : 2);
      for (let k = 0; k < n; k++) { const i = rng.int(f.pts.length / 2) * 2; addTree(f.pts[i], f.pts[i + 1], rng.logNormal(5.2, 0.2), rng.range(14, 20), SP.oak, rng); }
    }
  }
  for (const lot of lots) {
    const rng = R.fork('lot' + lots.indexOf(lot));
    const n = lot.churchyard ? 6 : rng.int(4);
    for (let k = 0; k < n; k++) {
      const u = rng.range(-0.42, 0.42) * lot.w, v = rng.range(-0.45, lot.churchyard ? 0.45 : -0.05) * lot.h;
      const x = lot.x + Math.cos(lot.rot) * u + lot.front.x * v, y = lot.y + Math.sin(lot.rot) * u + lot.front.y * v;
      const sp = lot.churchyard ? (rng.chance(0.7) ? SP.yew : SP.oak) : rng.pick([SP.fruit, SP.fruit, SP.oak, SP.conifer, SP.beech]);
      addTree(x, y, sp === SP.fruit ? rng.range(1.8, 2.6) : sp === SP.yew ? rng.range(2.2, 3.2) : rng.logNormal(3.0, 0.25), sp === SP.fruit ? 5 : rng.range(7, 14), sp, rng, true, 0.7);
    }
    // garden hedges on the sides and back of some lots
    if (!lot.churchyard && rng.chance(0.5)) {
      const cs = Math.cos(lot.rot), sn = Math.sin(lot.rot), hw = lot.w / 2, hh = lot.h / 2, f = lot.front;
      const P = (u, v) => ({ x: lot.x + cs * u - f.x * v, y: lot.y + sn * u - f.y * v });
      hedgeLine(P(-hw, -hh + 4), P(-hw, hh), false, rng, 0.6);
      if (rng.chance(0.6)) hedgeLine(P(-hw, hh), P(hw, hh), false, rng, 0.6);
    }
  }
  for (const fm of map.farms) {
    const rng = R.fork('farmtrees' + map.farms.indexOf(fm));
    const y = fm.yard, cs = Math.cos(y.rot), sn = Math.sin(y.rot);
    const side = rng.chance(0.5) ? 1 : -1;
    for (let u = -y.w / 2; u < y.w / 2; u += rng.range(5, 8)) {
      const v = side * (y.h / 2 + rng.range(4, 9));
      addTree(y.x + cs * u - sn * v, y.y + sn * u + cs * v, rng.logNormal(3.6, 0.2), rng.range(12, 18), rng.chance(0.3) ? SP.conifer : SP.beech, rng, true, 0.6);
    }
  }
  const trees = new Float32Array(T.length * 8); T.forEach((t, i) => trees.set(t, i * 8));
  map.trees = trees; map.treeCount = T.length; map.hedges = hedges;
  mark('trees');

  // ------------------------------------------------------------- scatter: bales, cattle, sheep, cars, silage, tunnels
  const objs = []; // {type, x, y, rot, a, b, h, col, seed}
  {
    const rng = R.fork('scatter');
    for (const f of fields) {
      const fr = R.fork('sc' + f.id);
      if (f.lu === LU.stubble && fr.chance(0.6)) {
        const ca = Math.cos(f.rowAng), sa = Math.sin(f.rowAng), sp = fr.range(26, 40), step = fr.range(14, 24);
        for (let v = -400; v < 400; v += sp) for (let u = -400 + fr.range(0, step); u < 400; u += step * fr.range(0.7, 1.4)) {
          const x = f.cx + u * ca - v * sa, y = f.cy + u * sa + v * ca;
          const fa = fieldAt(x, y); if (!fa || fa.f !== f || fa.edgeD < 6) continue;
          objs.push({ type: 'bale', x, y, rot: f.rowAng + fr.range(-0.4, 0.4), a: 0.75, b: 0.62, h: 1.5, seed: fr.next() });
        }
      }
      if (f.lu === LU.pasture && fr.chance(0.7)) {
        const herd = fr.int(16) + 6, sheep = fr.chance(0.3);
        // herd centre between a corner and the middle of the field (cattle bunch near a gate or hedge, not in the very corner)
        const i0 = fr.int(f.pts.length / 2) * 2, t = fr.range(0.3, 0.6), hx = f.pts[i0] + (f.cx - f.pts[i0]) * t, hy = f.pts[i0 + 1] + (f.cy - f.pts[i0 + 1]) * t, dir = fr.range(0, Math.PI * 2);
        for (let k = 0; k < herd * (sheep ? 2 : 1); k++) {
          const x = hx + fr.normal() * 14, y = hy + fr.normal() * 14;
          const fa = fieldAt(x, y); if (!fa || fa.f !== f || fa.edgeD < 3) continue;
          // fields keep their polygons when a lot, yard or the churchyard is cut out of them: keep animals off those and the roads
          const box = { x, y, w: 3, h: 3, rot: 0 };
          if (!free(box, 1) || !clearOfRoads(box, 2)) continue;
          objs.push(sheep ? { type: 'sheep', x, y, rot: dir + fr.normal() * 0.8, a: 0.62, b: 0.36, h: 0.9, seed: fr.next() } : { type: 'cow', x, y, rot: dir + fr.normal() * 0.7, a: 1.2, b: 0.42, h: 1.4, seed: fr.next() });
        }
      }
    }
    for (const y of yards) {
      if (y.surf === 'farmyard' || rng.chance(0.4)) continue;
      objs.push({ type: 'car', x: y.x, y: y.y, rot: y.rot + Math.PI / 2 + (rng.chance(0.5) ? Math.PI : 0), a: 2.2, b: 0.9, h: 1.5, seed: rng.next() });
    }
    for (const fm of map.farms) {
      if (fm.silage) objs.push({ type: 'silage', ...fm.silage, a: fm.silage.w / 2, b: fm.silage.h / 2, h: 2.4, seed: rng.next() });
      if (fm.slurry) objs.push({ type: 'slurry', x: fm.slurry.x, y: fm.slurry.y, rot: 0, a: fm.slurry.r, b: fm.slurry.r, h: 2.5, seed: rng.next() });
      const y = fm.yard, cs = Math.cos(y.rot), sn = Math.sin(y.rot);
      const n = rng.int(3) + 1;
      for (let k = 0; k < n; k++) { const u = rng.range(-0.2, 0.2) * y.w, v = rng.range(-0.15, 0.15) * y.h; objs.push({ type: rng.chance(0.5) ? 'tractor' : 'trailer', x: y.x + cs * u - sn * v, y: y.y + sn * u + cs * v, rot: y.rot + rng.range(-0.3, 0.3) + (rng.chance(0.5) ? Math.PI / 2 : 0), a: 2.2, b: 1.2, h: 2.8, seed: rng.next() }); }
      if (rng.chance(0.6)) { const u = rng.range(-0.3, 0.3) * y.w, v = rng.range(0.2, 0.3) * y.h; for (let k = 0; k < 6; k++) objs.push({ type: 'bale', x: y.x + cs * (u + (k % 3) * 1.6) - sn * (v + Math.floor(k / 3) * 1.3), y: y.y + sn * (u + (k % 3) * 1.6) + cs * (v + Math.floor(k / 3) * 1.3), rot: y.rot, a: 0.75, b: 0.62, h: 1.5, seed: rng.next() }); }
    }
    // polytunnels in one field near a farm
    const ptField = fields.filter((f) => f.lu !== LU.forest && f.area > 8000 && f.area < 40000 && map.farms.some((fm) => Math.hypot(fm.x - f.cx, fm.y - f.cy) < 260))[0];
    if (ptField && rng.chance(0.7)) {
      ptField.lu = LU.fallow; ptField.tunnels = true;
      const ca = Math.cos(ptField.rowAng), sa = Math.sin(ptField.rowAng);
      for (let k = -3; k <= 3; k++) {
        const x = ptField.cx - sa * k * 10, y = ptField.cy + ca * k * 10;
        objs.push({ type: 'tunnel', x, y, rot: ptField.rowAng, a: 24, b: 3.8, h: 3.2, seed: rng.next() });
      }
      for (let i = objs.length - 7; i < objs.length; i++) { const o = objs[i]; const ends = [-1, 1].map((s) => fieldAt(o.x + ca * o.a * s, o.y + sa * o.a * s)); if (ends.some((e) => !e || e.f !== ptField)) objs[i] = null; }
    }
  }
  map.objects = objs.filter(Boolean);
  mark('scatter');
  map.ms = Date.now() - t0;
  // drop helpers that can't be transferred from a worker
  return map;
}
