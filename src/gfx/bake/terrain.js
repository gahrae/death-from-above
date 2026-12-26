// @ts-check
// Terrain bake (WebGL2, on the player's GPU at map load). Layout -> lit, graded tiles + canopy mask + unit sun mask.
// Passes: coarse ground height (0.5 m) -> coarse total height with objects and crowns -> per tile at 2x supersampling:
// ground materials, ground objects, canopy crowns -> lighting (ray-marched sun shadows, horizon sky occlusion) -> Lanczos downsample + grade.
import { program, texture, framebuffer, FULLSCREEN_VS, yieldFrame } from '../gl.js';
import { GLSL_CONST, GLSL_NOISE, GLSL_GRADE, SUN } from './common.js';
import { GLSL_MATERIAL } from './material.glsl.js';
import { GLSL_GROUND } from './ground.glsl.js';
import { SPLAT_VS, GLSL_OBJECTS, GLSL_TREES, OBJ_TYPES, ROOF, ROOF_MAT } from './objects.glsl.js';
import { RUBBLE_H, GAP } from '../../sim/structures.js';

const HDR = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;\n';

// ------------------------------------------------------------------------------------------------ shaders
const GROUND_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_MATERIAL + GLSL_GROUND + `
uniform vec2 uOrigin; uniform float uPpm; uniform int uCoarse;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main() {
  vec2 wp = uOrigin + gl_FragCoord.xy / uPpm;
  G g = groundAt(wp);
  o0 = vec4(sqrt(clamp(g.alb, 0., 1.)), g.mat / 16.);
  o1 = vec4(g.h, g.wet, g.crop, 1.);
  gl_FragDepth = clamp(0.5 - g.h / 400., 0., 1.);
}`;
// writes the coarse ground height into the total-height target (and its depth) before objects are splatted on top
const COPY_FS = HDR + `uniform sampler2D uSrc; layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o; void main() { o0 = vec4(0.); float h = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).r; o = vec4(h, 0., 0, 1); gl_FragDepth = clamp(0.5 - h / 400., 0., 1.); }`;
const OBJ_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_OBJECTS + `
uniform int uCoarse;
in vec2 vWp; flat in vec4 v0; flat in vec4 v1; flat in vec4 v2;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main() {
  O ob = object(vWp, v0, v1, v2);
  if (!ob.hit) discard;
  o0 = vec4(sqrt(clamp(ob.alb, 0., 1.)), ob.mat / 16.);
  o1 = uCoarse == 1 ? vec4(ob.h, 0., 0., 1.) : vec4(ob.h, ob.wet, 0., 1.);
  gl_FragDepth = clamp(0.5 - ob.h / 400., 0., 1.);
}`;
const TREE_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_TREES + `
uniform int uCoarse;
in vec2 vWp; flat in vec4 v0; flat in vec4 v1; flat in vec4 v2;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main() {
  Crown c = crown(vWp, v0, v1, v2);
  if (!c.hit) discard;
  o0 = vec4(sqrt(clamp(c.alb, 0., 1.)), 1.);
  // coarse map: the trunk is a solid column (gap marker -1) so the shadow joins the tree; elsewhere the clear gap under the crown
  float trunk = step(length(vWp - v0.xy), max(0.42, v1.x * 0.08));
  o1 = uCoarse == 1 ? vec4(c.h, trunk > 0.5 ? -1. : max(c.lo - groundH(v0.xy), 0.), 0., 1.) : vec4(c.h, c.sp, 0., 1.);
  gl_FragDepth = clamp(0.5 - c.h / 400., 0., 1.);
}`;
// Lighting of the supersampled tile. Ground and canopy are lit separately and composited.
const LIGHT_FS = HDR + GLSL_CONST + GLSL_NOISE + `
uniform sampler2D uG0, uG1, uC0, uC1; // tile: ground albedo/mat, ground height/wet/crop, canopy albedo/cover, canopy height/species
uniform sampler2D uTotal; uniform vec2 uTotalRes; uniform float uTotalPpm; // coarse total height (whole map)
uniform vec2 uOrigin; uniform float uPpm; uniform vec2 uRes;
layout(location = 0) out vec4 oCol; layout(location = 1) out vec4 oAux;
float T(vec2 wp) { return texture(uTotal, wp * uTotalPpm / uTotalRes).r; }
uniform sampler2D uGroundC; // coarse ground height: the total-height G channel is the clear gap above it
// Visibility of a ray point against the coarse occluders: each of the 4 nearest texels is tested on its own (its
// span [ground + gap, top]) and the results are blended, so crown edges never invent occluders (no hatching).
// solidToo = false skips gap-free texels (ground, buildings): the fine near field already covers them.
float visTex(ivec2 i, float rayH, float k, bool solidToo) {
  vec2 tg = texelFetch(uTotal, i, 0).rg;
  if (tg.y < -0.5) return clamp((rayH - tg.x) / k, 0., 1.); // tree trunk: always solid
  if (tg.y > 0.3) { float lo = texelFetch(uGroundC, i, 0).r + tg.y; return max(clamp((rayH - tg.x) / k, 0., 1.), clamp((lo - rayH) / k, 0., 1.)); }
  return solidToo ? clamp((rayH - tg.x) / k, 0., 1.) : 1.;
}
float visCoarse(vec2 wp, float rayH, float k, bool solidToo) {
  vec2 t = wp * uTotalPpm - 0.5; ivec2 i = ivec2(floor(t)); vec2 f = t - vec2(i);
  float a = visTex(i, rayH, k, solidToo), b = visTex(i + ivec2(1, 0), rayH, k, solidToo);
  float c = visTex(i + ivec2(0, 1), rayH, k, solidToo), d = visTex(i + ivec2(1, 1), rayH, k, solidToo);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// visibility of a ray point against an occluder spanning [lo, hi], with a soft margin k
float vis2(float rayH, vec2 hl, float k) { return max(clamp((rayH - hl.x) / k, 0., 1.), clamp((hl.y - rayH) / k, 0., 1.)); }
float Hg(ivec2 c) { return texelFetch(uG1, clamp(c, ivec2(0), ivec2(uRes) - 1), 0).r; }
float Hc(ivec2 c, float fallback) { vec4 a = texelFetch(uC0, clamp(c, ivec2(0), ivec2(uRes) - 1), 0); return a.a > 0.5 ? texelFetch(uC1, clamp(c, ivec2(0), ivec2(uRes) - 1), 0).r : fallback; }
vec3 normalG(ivec2 c) {
  float m = 1. / uPpm;
  float l = Hg(c + ivec2(-1, 0)), r = Hg(c + ivec2(1, 0)), d = Hg(c + ivec2(0, -1)), u = Hg(c + ivec2(0, 1));
  float l2 = Hg(c + ivec2(-2, 0)), r2 = Hg(c + ivec2(2, 0)), d2 = Hg(c + ivec2(0, -2)), u2 = Hg(c + ivec2(0, 2));
  vec2 gr = vec2((r - l) * 0.65 + (r2 - l2) * 0.175, (u - d) * 0.65 + (u2 - d2) * 0.175) / (2. * m);
  return normalize(vec3(-gr, 1.));
}
vec3 normalC(ivec2 c, float h0) {
  float m = 1. / uPpm, f = h0 - 0.6;
  float l = Hc(c + ivec2(-1, 0), f), r = Hc(c + ivec2(1, 0), f), d = Hc(c + ivec2(0, -1), f), u = Hc(c + ivec2(0, 1), f);
  vec2 gr = vec2(r - l, u - d) / (2. * m);
  return normalize(vec3(-gr * 0.8, 1.));
}
// Soft sun shadow: march the coarse total height towards the sun; near field uses the fine tile height.
float sunShadow(vec2 wp, ivec2 c, float h0, bool canopy) {
  vec2 sd = normalize(SUN.xy); float tanE = SUN.z / length(SUN.xy);
  float res = 1.;
  // near field on the fine tile, up to 14 m: ground relief and objects (buildings, walls, bales) at full resolution,
  // so their shadow edges are clean. Trees come from the coarse map (their crowns have a gap underneath).
  float rNear = 0.;
  if (!canopy) {
    float r = 0.1;
    for (int i = 0; i < 220; i++) {
      ivec2 cc = c + ivec2(round(sd * r * uPpm));
      if (any(lessThan(cc, ivec2(0))) || any(greaterThanEqual(cc, ivec2(uRes)))) break;
      float rayH = h0 + r * tanE + 0.03;
      res = min(res, clamp((rayH - Hg(cc)) / (0.03 + 0.03 * r), 0., 1.));
      rNear = r;
      if (res < 0.005 || r > 14.) break;
      r += 0.05 + r * 0.012; // fine steps (≤ 0.22 m at 14 m) so thin roof edges are never stepped over
    }
  }
  // far field on the coarse total height (solid texels only beyond the near field)
  float r = canopy ? 0.7 : 1.2;
  for (int i = 0; i < 160; i++) {
    float rayH = h0 + r * tanE + (canopy ? 0.3 : 0.22);
    res = min(res, visCoarse(wp + sd * r, rayH, 0.05 + 0.03 * r, canopy || r > rNear));
    if (res < 0.005 || r * tanE > 40.) break;
    r = r * 1.03 + 0.12; // ≤ ~1 m steps out to 30 m (coarser steps quantised long building shadows into stairs)
  }
  return smoothstep(0., 1., res);
}
// Sky visibility: horizon-based, 10 directions x 6 distances on the coarse total height.
float skyVis(vec2 wp, float h0) {
  float vis = 0.;
  for (int k = 0; k < 10; k++) {
    float a = float(k) * TAU / 10. + 0.31; vec2 d = vec2(cos(a), sin(a));
    float mx = 0.;
    float r = 0.6;
    for (int i = 0; i < 6; i++) { float t = (T(wp + d * r) - h0) / r; mx = max(mx, t); r *= 2.05; }
    float s = mx / sqrt(1. + mx * mx); // sin of the horizon angle
    vis += 1. - s;
  }
  return vis / 10.;
}
float contactAO(ivec2 c, float h0) {
  float occ = 0.;
  for (int k = 0; k < 8; k++) {
    float a = float(k) * TAU / 8.; vec2 d = vec2(cos(a), sin(a));
    for (int i = 1; i <= 3; i++) { float r = float(i) * 0.25; float hh = max(Hg(c + ivec2(round(d * r * uPpm))), Hc(c + ivec2(round(d * r * uPpm)), -1e3)); occ += clamp((hh - h0) / r, 0., 1.) / float(i); }
  }
  return clamp(1. - occ / 14., 0.6, 1.);
}
vec3 light(vec3 alb, vec3 n, float sh, float sky, float ao, int mat, float wet, float crop, vec2 wp, bool foliage) {
  float ndl = max(dot(n, SUN), 0.);
  vec3 col;
  if (mat == 1) { // water: dark body, sky fill, sun glint on ripples
    vec2 e = vec2(0.3, 0.);
    float r0 = fbm(wp / 2.2, 3, 801u) + 0.4 * fbm(wp / 0.6, 2, 802u);
    vec2 gr = vec2(fbm((wp + e.xy) / 2.2, 3, 801u) + 0.4 * fbm((wp + e.xy) / 0.6, 2, 802u) - r0, fbm((wp + e.yx) / 2.2, 3, 801u) + 0.4 * fbm((wp + e.yx) / 0.6, 2, 802u) - r0) / 0.3;
    vec3 nw = normalize(vec3(-gr * 0.12, 1.));
    vec3 rv = reflect(vec3(0, 0, -1), nw);
    col = alb * (SKYC * 0.9 * sky + SUNC * 0.22 * mix(0.4, 1., sh));
    col += SKYC * 0.35 * (0.04 + 0.5 * pow(1. - rv.z, 3.)) * sky;
    col += SUNC * pow(max(dot(rv, SUN), 0.), 180.) * 1.6 * sh;
    return col;
  }
  float bounce = 0.12 * (1. - n.z * 0.6);
  col = alb * (SUNC * ndl * sh + SKYC * sky * ao * (0.6 + 0.4 * n.z) + vec3(0.48, 0.44, 0.34) * bounce * sky);
  if (foliage) col += alb * SUNC * 0.14 * sh * (0.6 + 0.4 * (1. - ndl)); // light through the leaves at the crown edge
  else col += alb * SUNC * 0.05 * crop * sh;                              // crop canopies scatter a little
  vec3 hv = normalize(SUN + vec3(0, 0, 1));
  float spec = 0., pw = 20.;
  if (mat == 2) { spec = 0.03; pw = 12.; }
  else if (mat == 4) { spec = 0.16; pw = 26.; }
  else if (mat == 5) { spec = 0.02; pw = 8.; }
  else if (mat == 7) { spec = 0.12; pw = 40.; }
  else if (mat == 8) { spec = 0.6; pw = 160.; col = mix(col, SKYC * 0.35 * sky, 0.6); }
  spec += wet * 0.25;
  col += SUNC * pow(max(dot(n, hv), 0.), pw + wet * 80.) * spec * sh;
  return col;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 wp = uOrigin + (vec2(c) + 0.5) / uPpm;
  vec4 g0 = texelFetch(uG0, c, 0), g1 = texelFetch(uG1, c, 0), c0 = texelFetch(uC0, c, 0), c1 = texelFetch(uC1, c, 0);
  vec3 alb = g0.rgb * g0.rgb; int mat = int(g0.a * 16. + 0.5); float hg = g1.r;
  vec3 ng = normalG(c);
  float shG = sunShadow(wp, c, hg, false);
  float skyG = skyVis(wp, hg);
  float aoG = contactAO(c, hg);
  vec3 colG = light(alb, ng, shG, skyG, aoG, mat, g1.g, g1.b, wp, false);
  vec3 col = colG;
  float cover = c0.a;
  if (cover > 0.5) {
    float hc = c1.r; vec3 ac = c0.rgb * c0.rgb;
    vec3 nc = normalC(c, hc);
    float shC = sunShadow(wp, c, hc, true);
    float skyC = skyVis(wp, hc + 0.3);
    col = light(ac, nc, shC, skyC, 1., 0, 0., 0., wp, true);
  }
  oCol = vec4(col, shG);
  oAux = vec4(cover, 0., 0., 1.);
}`;
// Lanczos-2 2:1 downsample, then the shared grade. Out: graded colour (hardware sRGB encode), alpha = ground sun visibility; canopy mask.
const DOWN_FS = HDR + GLSL_CONST + GLSL_GRADE + `
uniform sampler2D uSrc, uAux; uniform int uApron;
layout(location = 0) out vec4 oCol; layout(location = 1) out vec4 oMask;
float lz(float x) { x = abs(x); if (x < 1e-4) return 1.; if (x >= 2.) return 0.; float px = PI * x; return 2. * sin(px) * sin(px / 2.) / (px * px); }
void main() {
  ivec2 o = ivec2(gl_FragCoord.xy);
  ivec2 base = o * 2 + uApron;
  vec4 acc = vec4(0.); float wsum = 0., m = 0., mw = 0.;
  for (int j = -3; j <= 4; j++) for (int i = -3; i <= 4; i++) {
    float w = lz((float(i) - 0.5) / 2.) * lz((float(j) - 0.5) / 2.);
    acc += w * texelFetch(uSrc, base + ivec2(i, j), 0); wsum += w;
    if (i >= 0 && i <= 1 && j >= 0 && j <= 1) { m += texelFetch(uAux, base + ivec2(i, j), 0).r; mw += 1.; }
  }
  acc /= wsum;
  oCol = vec4(gradeLinear(max(acc.rgb, 0.)), clamp(acc.a, 0., 1.));
  oMask = vec4(m / mw, 0., 0., 1.);
}`;
// Sun visibility for units (at 2.2 m above ground), 1 px per metre, from the coarse total height.
const SUNMASK_FS = HDR + GLSL_CONST + `
uniform sampler2D uTotal, uGround; uniform vec2 uTotalRes; uniform float uTotalPpm; uniform float uPpm;
out vec4 o;
float T(vec2 wp) { return texture(uTotal, wp * uTotalPpm / uTotalRes).r; }
void main() {
  vec2 wp = gl_FragCoord.xy / uPpm;
  float h0 = texture(uGround, wp * uTotalPpm / uTotalRes).r + 2.2;
  vec2 sd = normalize(SUN.xy); float tanE = SUN.z / length(SUN.xy);
  float res = 1., r = 0.8;
  for (int i = 0; i < 48; i++) { vec2 uv2 = (wp + sd * r) * uTotalPpm / uTotalRes; vec2 hl = texture(uTotal, uv2).rg; hl.y = hl.y > 0.3 ? texture(uGround, uv2).r + hl.y : -1000.; float rh = h0 + r * tanE; res = min(res, max(clamp((rh - hl.x) / (0.1 + 0.04 * r), 0., 1.), clamp((hl.y - rh) / (0.1 + 0.04 * r), 0., 1.))); if (res < 0.01 || r * tanE > 40.) break; r = r * 1.08 + 0.3; }
  o = vec4(smoothstep(0., 1., res), 0, 0, 1);
}`;

// ------------------------------------------------------------------------------------------------ data packing
const OBB_TYPE = { concrete: 0, gravel: 1, farmyard: 2, garden: 3, churchyard: 4 };
const ROOF_TYPES = { gable: ROOF.gable, hip: ROOF.hip, pyramid: ROOF.pyramid, flat: ROOF.flat, shed: ROOF.shed };
const ROOF_MATS = { tileRed: ROOF_MAT.tileRed, tileBrown: ROOF_MAT.tileBrown, tileOld: ROOF_MAT.tileOld, slate: ROOF_MAT.slate, metal: ROOF_MAT.metal, metalRust: ROOF_MAT.metalRust, fibreCement: ROOF_MAT.fibreCement, felt: ROOF_MAT.felt };

function packGlobal(map) {
  const W = 1024;
  const rowsFor = (n) => Math.max(1, Math.ceil(n / W));
  // BSP nodes: 2 texels each
  const nodes = new Float32Array(rowsFor(map.nodes.length * 2) * W * 4);
  map.nodes.forEach((n, i) => { nodes.set([n.nx, n.ny, n.c, n.edge], i * 8); nodes.set([n.l, n.r, n.track ? 1 : 0, 0], i * 8 + 4); });
  const maxId = map.blocks.reduce((m, b) => b ? Math.max(m, b.id) : m, 0);
  const roots = new Float32Array(rowsFor(maxId + 1) * W * 4).fill(-1);
  for (const b of map.blocks) if (b) roots[b.id * 4] = b.root;
  const fields = new Float32Array(rowsFor(map.fields.length * 2) * W * 4);
  map.fields.forEach((f, i) => { fields.set([f.lu, f.rowAng, f.seed, f.growth], i * 8); fields.set([f.cx, f.cy, 6 + f.seed * 6, 0], i * 8 + 4); });
  const block = new Uint16Array(map.blockRaster.length);
  for (let i = 0; i < block.length; i++) block[i] = Math.max(0, map.blockRaster[i]);
  return { W, nodes, roots, fields, block };
}
/** Segments (roads, tracks, rail, river) and boxes (yards, lots) near a rectangle: 3 texels each. */
function packTile(map, x0, y0, x1, y1, margin) {
  const segs = [], obbs = [];
  const near = (ax, ay, bx, by, pad) => Math.max(ax, bx) > x0 - margin - pad && Math.min(ax, bx) < x1 + margin + pad && Math.max(ay, by) > y0 - margin - pad && Math.min(ay, by) < y1 + margin + pad;
  const addLine = (pts, kind, halfW, levelAt, widthAt) => {
    let s = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
      if (near(a.x, a.y, b.x, b.y, halfW + 10)) segs.push([a.x, a.y, b.x, b.y, levelAt ? levelAt(i) : halfW, kind, widthAt ? widthAt(i) : 0, widthAt ? widthAt(i + 1) : 0, s, 0, 0, 0]);
      s += len;
    }
  };
  for (const r of map.roads) addLine(r.pts, r.kind, r.halfW);
  for (const t of map.tracks) addLine(t.pts, t.kind, t.halfW);
  const rv = map.river; addLine(rv.pts, 5, 12, (i) => (rv.level[i] + rv.level[i + 1]) / 2, (i) => rv.w[i]);
  const addObb = (o, type, seed, extra = 0) => { const R = Math.hypot(o.w, o.h) / 2 + 2; if (near(o.x, o.y, o.x, o.y, R)) obbs.push([o.x, o.y, o.w, o.h, o.rot, type, seed, extra, 0, 0, 0, 0]); };
  for (const l of map.lots) {
    const fs = Math.sign(l.front.x * -Math.sin(l.rot) + l.front.y * Math.cos(l.rot)) || 1;
    addObb(l, l.churchyard ? OBB_TYPE.churchyard : OBB_TYPE.garden, l.seed, fs);
  }
  for (const y of map.yards) addObb(y, OBB_TYPE[y.surf] ?? 0, (Math.abs(y.x * 7.13 + y.y * 3.7) % 1));
  const data = new Float32Array(Math.max(1, Math.ceil((segs.length + obbs.length) * 3 / 1024)) * 1024 * 4);
  segs.forEach((s, i) => data.set(s, i * 12));
  obbs.forEach((o, i) => data.set(o, (segs.length + i) * 12));
  return { data, nSeg: segs.length, nObb: obbs.length, obbStart: segs.length };
}
function packObjects(map) {
  const out = [];
  // a levelled building is splatted as rubble (roof type 5) of its footprint; a dropped bridge has flags 1 (gap)
  for (const b of map.buildings) out.push(b.x, b.y, b.rot, OBJ_TYPES.building, b.w, b.h, b.ruined ? RUBBLE_H : b.eave, b.ruined ? ROOF.rubble : ROOF_TYPES[b.roof] ?? 0, ROOF_MATS[b.mat] ?? 0, b.seed, b.pitch, (b.ridgeAcross ? 1 : 0) + (b.chimney === false || !b.chimney ? 2 : 0));
  for (const br of map.bridges) out.push(br.x, br.y, br.ang, OBJ_TYPES.bridge, br.len, br.w, 0, 0, br.kind, 0.5, 0, br.broken ? 1 : 0);
  const T = { bale: OBJ_TYPES.bale, cow: OBJ_TYPES.cow, sheep: OBJ_TYPES.sheep, car: OBJ_TYPES.car, tractor: OBJ_TYPES.tractor, trailer: OBJ_TYPES.trailer, silage: OBJ_TYPES.silage, slurry: OBJ_TYPES.slurry, tunnel: OBJ_TYPES.tunnel };
  for (const o of map.objects) if (o.type !== 'cow' && o.type !== 'sheep') out.push(o.x, o.y, o.rot || 0, T[o.type], o.a * 2, o.b * 2, o.h, 0, 0, o.seed, 0, 0);
  return new Float32Array(out);
}
function packTrees(map) {
  const n = map.treeCount, T = map.trees, out = new Float32Array(n * 12);
  for (let i = 0; i < n; i++) {
    const k = i * 8;
    out.set([T[k], T[k + 1], -1 - T[k + 4], -1, T[k + 2], T[k + 3], T[k + 6], T[k + 7], T[k + 5], 0, 0, 0], i * 12);
  }
  return out;
}
/** Instances whose bounds touch a rectangle. stride 12 floats; radius from the instance. */
function cull(inst, x0, y0, x1, y1, tree) {
  const out = [];
  for (let i = 0; i < inst.length; i += 12) {
    const R = tree ? inst[i + 4] * 1.7 : Math.hypot(inst[i + 4], inst[i + 5]) / 2 + 1;
    if (inst[i] + R > x0 && inst[i] - R < x1 && inst[i + 1] + R > y0 && inst[i + 1] - R < y1) for (let k = 0; k < 12; k++) out.push(inst[i + k]);
  }
  return new Float32Array(out);
}

// ------------------------------------------------------------------------------------------------ bake
/**
 * @param {WebGL2RenderingContext} gl
 * @param {any} map from generateFarmland
 * @param {{ppm?:number, ss?:number, tileM?:number, onProgress?:(f:number,s:string)=>void, only?:number[]}} [opt]
 */
export async function bakeTerrain(gl, map, opt = {}) {
  const t0 = performance.now(), times = {};
  const progress = opt.onProgress || (() => {});
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float missing');
  gl.getExtension('OES_texture_float_linear');
  const B = openBake(gl, map, opt);
  times.compile = performance.now() - t0;
  // ---- 1. coarse ground height (0.5 m) over the whole map, tile by tile
  coarseGround(B);
  gl.finish(); await yieldFrame();
  times.coarseGround = performance.now() - t0; progress(0.08, 'terrain height');
  // ---- 2. coarse total height: ground + objects + crowns (depth keeps the tallest); 3. unit sun mask (1 m)
  coarseTotal(B);
  gl.finish(); await yieldFrame();
  times.coarseTotal = performance.now() - t0; progress(0.14, 'objects');
  // ---- 4. tiles
  const tiles = [], list = opt.only || [...Array(B.nT * B.nT).keys()];
  let done = 0;
  for (const ti of list) {
    tiles.push(bakeTile(B, ti));
    done++;
    gl.finish();
    progress(0.15 + 0.85 * done / list.length, 'baking tiles ' + done + '/' + list.length);
    await yieldFrame();
  }
  times.tiles = performance.now() - t0;
  closeBake(B);
  return { tiles, nT: B.nT, tileM: B.tileM, ppm: B.ppm, size: B.size, sunMask: B.tSun, groundH: B.tGround, totalH: B.tTotal, heightGrid: B.tex.height, coarsePpm: B.CP, ms: performance.now() - t0, times, opt: { ppm: B.ppm, ss: B.ss, tileM: B.tileM } };
}

/**
 * Bake again the tiles a change touches (a levelled building, a dropped bridge), in place on a baked terrain: the
 * coarse total height and sun mask are redone (objects changed), the coarse ground height is kept. Synchronous: call
 * it when a short hitch is acceptable (under the dust of the collapse). rect: world-space box that changed.
 */
export function rebakeArea(gl, terrain, map, rect) {
  const t0 = performance.now();
  const B = openBake(gl, map, terrain.opt || {}, terrain);
  coarseTotal(B);
  const list = [];
  for (const t of terrain.tiles) {
    const pad = 3; // the lit apron: shadows and occlusion reach a little past the tile
    if (t.x - pad > rect.x1 || t.x + t.size + pad < rect.x0 || t.y - pad > rect.y1 || t.y + t.size + pad < rect.y0) continue;
    list.push(t);
  }
  for (const t of list) {
    const nt = bakeTile(B, t.ty * B.nT + t.tx);
    gl.deleteTexture(t.colour); gl.deleteTexture(t.mask);
    t.colour = nt.colour; t.mask = nt.mask;
  }
  closeBake(B);
  return { tiles: list.length, ms: performance.now() - t0 };
}

const PROGRAMS = new WeakMap();
/** Programs, data textures and targets for a bake (or a rebake on an existing terrain: keep its height textures). */
function openBake(gl, map, opt, keep = null) {
  const ppm = opt.ppm ?? 5, ss = opt.ss ?? 2, tileM = opt.tileM ?? 200;
  const size = map.size, nT = Math.ceil(size / tileM), tilePx = tileM * ppm, apron = 24, rtPx = tilePx * ss + apron * 2;
  let P = PROGRAMS.get(gl);
  if (!P) {
    P = {
      ground: program(gl, FULLSCREEN_VS, GROUND_FS, 'ground'),
      copy: program(gl, FULLSCREEN_VS, COPY_FS, 'copy'),
      obj: program(gl, SPLAT_VS, OBJ_FS, 'objects'),
      tree: program(gl, SPLAT_VS, TREE_FS, 'trees'),
      light: program(gl, FULLSCREEN_VS, LIGHT_FS, 'light'),
      down: program(gl, FULLSCREEN_VS, DOWN_FS, 'down'),
      sunmask: program(gl, FULLSCREEN_VS, SUNMASK_FS, 'sunmask'),
    };
    PROGRAMS.set(gl, P);
  }
  // the page's renderer may have left blending, culling or a scissor on
  gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.depthMask(true);
  const vao0 = gl.createVertexArray();
  const pk = packGlobal(map);
  const tex = {
    height: keep ? keep.heightGrid : texture(gl, { w: map.hn, h: map.hn, ifmt: gl.R32F, fmt: gl.RED, type: gl.FLOAT, filter: gl.NEAREST, data: map.heightGrid }),
    block: texture(gl, { w: size, h: size, ifmt: gl.R16UI, fmt: gl.RED_INTEGER, type: gl.UNSIGNED_SHORT, filter: gl.NEAREST, data: pk.block }),
    nodes: texture(gl, { w: 1024, h: pk.nodes.length / 4096, ifmt: gl.RGBA32F, fmt: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST, data: pk.nodes }),
    roots: texture(gl, { w: 1024, h: pk.roots.length / 4096, ifmt: gl.RGBA32F, fmt: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST, data: pk.roots }),
    fields: texture(gl, { w: 1024, h: pk.fields.length / 4096, ifmt: gl.RGBA32F, fmt: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST, data: pk.fields }),
  };
  const CP = 2, cRes = size * CP;
  const tGround = keep ? keep.groundH : texture(gl, { w: cRes, h: cRes, ifmt: gl.R32F, fmt: gl.RED, type: gl.FLOAT, filter: gl.LINEAR });
  const tScratch = texture(gl, { w: cRes, h: cRes, ifmt: gl.RGBA8, filter: gl.NEAREST });
  const tTotal = keep ? keep.totalH : texture(gl, { w: cRes, h: cRes, ifmt: gl.RG32F, fmt: gl.RG, type: gl.FLOAT, filter: gl.LINEAR });
  const tSun = keep ? keep.sunMask : texture(gl, { w: size, h: size, ifmt: gl.R8, fmt: gl.RED, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR });
  const B = { gl, map, P, vao0, tex, ppm, ss, tileM, size, nT, tilePx, apron, rtPx, CP, cRes, tGround, tScratch, tTotal, tSun, segTex: null, fbs: [], texs: [] };
  B.objInst = packObjects(map); B.treeInst = packTrees(map);
  B.instBuf = gl.createBuffer(); B.instVao = gl.createVertexArray();
  gl.bindVertexArray(B.instVao); gl.bindBuffer(gl.ARRAY_BUFFER, B.instBuf);
  for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); gl.vertexAttribDivisor(i, 1); }
  return B;
}
function setGroundUniforms(B, p, x0, y0, x1, y1, pxPerM, coarse) {
  const { gl, map, tex } = B;
  const t = packTile(map, x0, y0, x1, y1, 40);
  if (B.segTex) gl.deleteTexture(B.segTex);
  B.segTex = texture(gl, { w: 1024, h: t.data.length / 4096, ifmt: gl.RGBA32F, fmt: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST, data: t.data });
  const units = [['uHeight', tex.height], ['uBlock', tex.block], ['uNodes', tex.nodes], ['uRoots', tex.roots], ['uFields', tex.fields], ['uSeg', B.segTex]];
  units.forEach(([n, tx], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tx); gl.uniform1i(p.u[n], i); });
  gl.uniform1i(p.u.uHN, map.hn); gl.uniform1f(p.u.uHCell, map.hcell); gl.uniform1f(p.u.uSize, B.size);
  gl.uniform1i(p.u.uNSeg, t.nSeg); gl.uniform1i(p.u.uNObb, t.nObb); gl.uniform1i(p.u.uObbStart, t.obbStart);
  gl.uniform1f(p.u.uPix, 1 / pxPerM); gl.uniform1f(p.u.uPpm, pxPerM); gl.uniform1i(p.u.uCoarse, coarse ? 1 : 0);
}
function drawSplats(B, p, inst, origin, extent, pad, coarse = false) {
  const gl = B.gl;
  if (!inst.length) return;
  gl.useProgram(p); gl.bindVertexArray(B.instVao); gl.bindBuffer(gl.ARRAY_BUFFER, B.instBuf); gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STREAM_DRAW);
  gl.uniform2f(p.u.uOrigin, origin[0], origin[1]); gl.uniform2f(p.u.uExtent, extent[0], extent[1]); gl.uniform1f(p.u.uPad, pad);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, B.tGround); gl.uniform1i(p.u.uGround, 0);
  gl.uniform2f(p.u.uGroundRes, B.cRes, B.cRes); gl.uniform1f(p.u.uGroundPpm, B.CP);
  gl.uniform1i(p.u.uCoarse, coarse ? 1 : 0);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, inst.length / 12);
}
function coarseGround(B) {
  const { gl, P, nT, tileM, CP, cRes } = B;
  const fbGround = framebuffer(gl, [B.tScratch, B.tGround], true); B.fbs.push(fbGround);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbGround); gl.viewport(0, 0, cRes, cRes);
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.useProgram(P.ground); gl.bindVertexArray(B.vao0);
  gl.enable(gl.SCISSOR_TEST);
  for (let ty = 0; ty < nT; ty++) for (let tx = 0; tx < nT; tx++) {
    const x0 = tx * tileM, y0 = ty * tileM;
    setGroundUniforms(B, P.ground, x0, y0, x0 + tileM, y0 + tileM, CP, true);
    gl.uniform2f(P.ground.u.uOrigin, 0, 0);
    gl.scissor(x0 * CP, y0 * CP, tileM * CP, tileM * CP);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.disable(gl.SCISSOR_TEST);
}
function coarseTotal(B) {
  const { gl, P, cRes, CP, size } = B;
  const fbTotal = framebuffer(gl, [B.tScratch, B.tTotal], true); B.fbs.push(fbTotal);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbTotal); gl.viewport(0, 0, cRes, cRes);
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
  gl.useProgram(P.copy); gl.bindVertexArray(B.vao0); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, B.tGround); gl.uniform1i(P.copy.u.uSrc, 0);
  gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  drawSplats(B, P.obj, B.objInst, [0, 0], [size, size], 0.5, true);
  drawSplats(B, P.tree, B.treeInst, [0, 0], [size, size], 0.5, true);
  gl.disable(gl.DEPTH_TEST);
  const fbSun = framebuffer(gl, [B.tSun]); B.fbs.push(fbSun);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbSun); gl.viewport(0, 0, size, size); gl.useProgram(P.sunmask); gl.bindVertexArray(B.vao0);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, B.tTotal); gl.uniform1i(P.sunmask.u.uTotal, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, B.tGround); gl.uniform1i(P.sunmask.u.uGround, 1);
  gl.uniform2f(P.sunmask.u.uTotalRes, cRes, cRes); gl.uniform1f(P.sunmask.u.uTotalPpm, CP); gl.uniform1f(P.sunmask.u.uPpm, 1);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
/** One tile: ground materials, objects, canopy, lighting, downsample + grade. Returns {tx, ty, x, y, size, colour, mask}. */
function bakeTile(B, ti) {
  const { gl, P, nT, tileM, ppm, ss, apron, rtPx, tilePx, cRes, CP } = B;
  if (!B.rt) {
    const rt = (ifmt, fmt, type) => { const t = texture(gl, { w: rtPx, h: rtPx, ifmt, fmt, type, filter: gl.NEAREST }); B.texs.push(t); return t; };
    const G0 = rt(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), G1 = rt(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
    const C0 = rt(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), C1 = rt(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
    const L0 = rt(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), L1 = rt(gl.R8, gl.RED, gl.UNSIGNED_BYTE);
    B.rt = { G0, G1, C0, C1, L0, L1, fbG: framebuffer(gl, [G0, G1], true), fbC: framebuffer(gl, [C0, C1], true), fbL: framebuffer(gl, [L0, L1]) };
    B.fbs.push(B.rt.fbG, B.rt.fbC, B.rt.fbL);
  }
  const { G0, G1, C0, C1, L0, L1, fbG, fbC, fbL } = B.rt;
  const tx = ti % nT, ty = Math.floor(ti / nT);
  const x0 = tx * tileM, y0 = ty * tileM, rpm = ppm * ss;
  const ox = x0 - apron / rpm, oy = y0 - apron / rpm, ext = rtPx / rpm;
  // ground materials
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbG); gl.viewport(0, 0, rtPx, rtPx);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.ALWAYS);
  gl.useProgram(P.ground); gl.bindVertexArray(B.vao0);
  setGroundUniforms(B, P.ground, ox, oy, ox + ext, oy + ext, rpm, false);
  gl.uniform2f(P.ground.u.uOrigin, ox, oy);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.depthFunc(gl.LESS);
  drawSplats(B, P.obj, cull(B.objInst, ox, oy, ox + ext, oy + ext, false), [ox, oy], [ext, ext], 0.3);
  // canopy
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbC);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  drawSplats(B, P.tree, cull(B.treeInst, ox, oy, ox + ext, oy + ext, true), [ox, oy], [ext, ext], 0.3);
  gl.disable(gl.DEPTH_TEST);
  // lighting
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbL); gl.viewport(0, 0, rtPx, rtPx);
  gl.useProgram(P.light); gl.bindVertexArray(B.vao0);
  [['uG0', G0], ['uG1', G1], ['uC0', C0], ['uC1', C1], ['uTotal', B.tTotal], ['uGroundC', B.tGround]].forEach(([n, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.light.u[n], i); });
  gl.uniform2f(P.light.u.uTotalRes, cRes, cRes); gl.uniform1f(P.light.u.uTotalPpm, CP);
  gl.uniform2f(P.light.u.uOrigin, ox, oy); gl.uniform1f(P.light.u.uPpm, rpm); gl.uniform2f(P.light.u.uRes, rtPx, rtPx);
  gl.enable(gl.SCISSOR_TEST);
  for (let y = 0; y < rtPx; y += 256) { gl.scissor(0, y, rtPx, 256); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  gl.disable(gl.SCISSOR_TEST);
  // downsample + grade into the final tile
  const colour = texture(gl, { w: tilePx, h: tilePx, ifmt: gl.SRGB8_ALPHA8, fmt: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR, minFilter: gl.LINEAR_MIPMAP_LINEAR });
  const mask = texture(gl, { w: tilePx, h: tilePx, ifmt: gl.R8, fmt: gl.RED, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR, minFilter: gl.LINEAR_MIPMAP_LINEAR });
  const fbO = framebuffer(gl, [colour, mask]);
  gl.viewport(0, 0, tilePx, tilePx); gl.useProgram(P.down);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, L0); gl.uniform1i(P.down.u.uSrc, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, L1); gl.uniform1i(P.down.u.uAux, 1);
  gl.uniform1i(P.down.u.uApron, apron);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fbO);
  gl.bindTexture(gl.TEXTURE_2D, colour); gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, mask); gl.generateMipmap(gl.TEXTURE_2D);
  return { tx, ty, x: x0, y: y0, size: tileM, colour, mask };
}
/** Free temporaries (the coarse height textures and the unit sun mask stay: gameplay, rendering and rebakes use them). */
function closeBake(B) {
  const gl = B.gl;
  for (const t of [...B.texs, B.tScratch, B.segTex, B.tex.block, B.tex.nodes, B.tex.roots, B.tex.fields]) if (t) gl.deleteTexture(t);
  for (const f of B.fbs) gl.deleteFramebuffer(f);
  gl.deleteBuffer(B.instBuf); gl.deleteVertexArray(B.instVao); gl.deleteVertexArray(B.vao0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.drawBuffers([gl.BACK]);
}
