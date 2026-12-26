// @ts-check
// Instanced splats for the terrain bake: ground-layer objects (roofs, bales, animals, vehicles, bridges...) and tree crowns (canopy layer).
// Each writes albedo + height (and depth = height, so the tallest surface wins).
import { lin } from './common.js';
import { GAP } from '../../sim/structures.js';

// Instance layout (3 x vec4): a0 = (x, y, rot, type), a1 = (w, h, height, sub), a2 = (mat, seed, pitch, flags)
export const OBJ_TYPES = { building: 0, bale: 1, cow: 2, sheep: 3, car: 4, tractor: 5, trailer: 6, silage: 7, slurry: 8, tunnel: 9, bridge: 10, wrapBale: 11 };
export const ROOF = { gable: 0, hip: 1, pyramid: 2, flat: 3, shed: 4, rubble: 5 };
export const ROOF_MAT = { tileRed: 0, tileBrown: 1, tileOld: 2, slate: 3, metal: 4, metalRust: 5, fibreCement: 6, felt: 7 };

export const SPLAT_VS = `#version 300 es
layout(location = 0) in vec4 a0; layout(location = 1) in vec4 a1; layout(location = 2) in vec4 a2;
uniform vec2 uOrigin; uniform vec2 uExtent; uniform float uPad;
out vec2 vWp; flat out vec4 v0; flat out vec4 v1; flat out vec4 v2;
void main() {
  vec2 corner = vec2((gl_VertexID & 1) == 1 ? 1. : -1., (gl_VertexID & 2) == 2 ? 1. : -1.);
  float R = (a0.w < 0. ? a1.x * 1.6 : 0.5 * length(a1.xy)) + uPad; // trees (type < 0) use crown radius
  vec2 wp = a0.xy + corner * R;
  gl_Position = vec4((wp - uOrigin) / uExtent * 2. - 1., 0., 1.);
  vWp = wp; v0 = a0; v1 = a1; v2 = a2;
}`;

export const GLSL_OBJECTS = `
uniform highp sampler2D uGround; uniform vec2 uGroundRes; uniform float uGroundPpm; // coarse ground height (whole map)
float groundH(vec2 wp) { return texture(uGround, (wp * uGroundPpm) / uGroundRes).r; }
const vec3 TILE_RED = ${lin('#9a5239')}, TILE_BROWN = ${lin('#7c5442')}, TILE_OLD = ${lin('#86604c')}, SLATE = ${lin('#545a60')}, METAL = ${lin('#8a8d89')}, RUST = ${lin('#7a4b33')}, FIBRE = ${lin('#9b9990')}, FELT = ${lin('#3d3e3f')};
struct O { vec3 alb; float h; float mat; float wet; bool hit; };

O roof(vec2 q, vec2 hb, int rtype, int rmat, float eave, float pitch, uint us, float flags) {
  O o; o.hit = true; o.wet = 0.; o.mat = 3.;
  bool ridgeX = hb.x >= hb.y; if (flags > 0.5) ridgeX = !ridgeX;
  float a = ridgeX ? q.x : q.y, b = ridgeX ? q.y : q.x, ha = ridgeX ? hb.x : hb.y, hbb = ridgeX ? hb.y : hb.x;
  float t = tan(radians(pitch));
  float rise, slopeCoord; // slopeCoord: distance down the slope from the ridge
  if (rtype == 0) { rise = t * (hbb - abs(b)); slopeCoord = abs(b); }
  else if (rtype == 1 || rtype == 2) { float m = min(hbb - abs(b), ha - abs(a)); rise = t * m; slopeCoord = hbb - m; }
  else if (rtype == 3) { rise = 0.25; slopeCoord = 0.; }
  else { rise = t * (b + hbb); slopeCoord = hbb - b; }
  o.h = eave + rise;
  float hs = hash(ivec2(int(us), 3), 9u);
  vec3 base; float spec = 0.;
  if (rmat <= 2) {
    base = rmat == 0 ? TILE_RED : rmat == 1 ? TILE_BROWN : TILE_OLD;
    base *= 0.88 + 0.2 * hs;
    // tile courses parallel to the ridge, staggered tiles along them
    float course = slopeCoord / 0.32; float cf = fract(course);
    float tileId = hash(ivec2(int(floor(a / 0.27 + 0.5 * mod(floor(course), 2.))), int(floor(course)) + (b < 0. ? 999 : 0)), us);
    base *= (0.86 + 0.22 * tileId) * (1. - 0.22 * smoothstep(0.75, 1., cf));
    o.h += 0.035 * cf;
  } else if (rmat == 3) {
    base = SLATE * (0.85 + 0.25 * hs);
    float course = slopeCoord / 0.25; float cf = fract(course);
    float tileId = hash(ivec2(int(floor(a / 0.4 + 0.5 * mod(floor(course), 2.))), int(floor(course))), us);
    base *= (0.9 + 0.16 * tileId) * (1. - 0.18 * smoothstep(0.8, 1., cf));
    o.h += 0.02 * cf;
  } else if (rmat == 7) {
    base = FELT * (0.9 + 0.2 * fbm(q / 2., 2, us)); o.mat = 5.;
    base = mix(base, ${lin('#5d5b55')}, 0.3 * smoothstep(0.3, 0.8, fbm(q / 1.3, 3, us + 1u)));
  } else { // corrugated sheet: ribs run down the slope
    base = rmat == 4 ? METAL : rmat == 5 ? mix(METAL, RUST, 0.55) : FIBRE;
    base *= 0.9 + 0.15 * hs;
    float rib = 0.5 + 0.5 * sin(a * TAU / 0.2);
    o.h += 0.03 * rib; base *= 0.95 + 0.06 * rib;
    if (rmat == 5) base = mix(base, RUST * 0.9, smoothstep(0.2, 0.7, fbm(vec2(a / 0.6, slopeCoord / 3.), 3, us + 2u)) * 0.8);
    // translucent roof-light strips (barns)
    float light = step(0.5, hash(ivec2(int(floor(a / 4.5)), 1), us)) * (1. - smoothstep(0.4, 0.5, abs(fract(a / 4.5) - 0.5) * 4.5 - 0.1)) * step(abs(b), hbb - 0.8);
    base = mix(base, ${lin('#b9b8a6')}, light * 0.75 * step(0.5, fract(hs * 7.)));
    o.mat = 4.; spec = 1.;
  }
  // lichen and moss (more on the shaded, north-facing pitch), dirt streaks down the slope
  float shadeSide = (ridgeX ? -sign(b) : -sign(b)) * 0.5 + 0.5;
  float moss = smoothstep(0.45, 0.85, fbm(q / 1.1 + hs * 9., 4, us + 3u)) * (0.3 + 0.7 * shadeSide) * (rmat == 2 ? 1.4 : rmat <= 3 ? 0.6 : 0.3);
  base = mix(base, ${lin('#6f7046')}, clamp(moss, 0., 0.7));
  base *= 1. - 0.12 * smoothstep(0.4, 0.9, fbm(vec2(a / 0.5, slopeCoord / 4.), 2, us + 4u)) * (rtype == 3 ? 0. : 1.);
  // ridge cap and hip lines
  if (rtype == 0 && abs(b) < 0.16) { base = (rmat <= 2 ? TILE_RED * 0.75 : base * 0.8); o.h += 0.06; }
  if (rtype == 1 || rtype == 2) { float hipL = abs((hbb - abs(b)) - (ha - abs(a))); if (hipL < 0.14) { base *= 0.82; o.h += 0.04; } }
  // eaves: gutter and overhang shadow line
  float eaveD = rtype == 4 ? min(hbb - abs(b), ha - abs(a)) : min(hbb - abs(b), (rtype == 0 ? 9. : ha - abs(a)));
  if (rtype != 3 && min(hbb - abs(b), ha - abs(a)) < 0.12) base *= 0.6;
  if (rtype == 3) { float par = min(hbb - abs(b), ha - abs(a)); if (par < 0.3) { o.h += 0.35; base = ${lin('#7c7a74')}; } else { vec3 st = worley(q / 0.12, us); base = mix(base, ${lin('#6a6760')}, 0.4 * st.z); } }
  // chimney
  if (flags < 0.5 && rmat <= 3 && rtype != 3) {
    float ca = (hs - 0.5) * ha * 1.2, cb = (fract(hs * 13.) > 0.5 ? 1. : -1.) * 0.35;
    if (abs(a - ca) < 0.45 && abs(b - cb) < 0.32 && hs > 0.25) { o.h = eave + t * hbb + 1.0; base = ${lin('#7a4a38')} * (0.9 + 0.1 * hs); if (length(vec2(a - ca, b - cb)) < 0.13) base = ${lin('#2a2420')}; o.mat = 0.; }
  }
  // skylights and solar panels on some house roofs
  if (rmat <= 3 && rtype != 3) {
    float sk = hash(ivec2(int(us), 7), 11u);
    if (sk > 0.8) { float sa = (sk - 0.9) * ha * 6.; if (abs(a - sa) < 0.45 && abs(slopeCoord - hbb * 0.45) < 0.55 && b < 0.) { base = ${lin('#2c3438')}; o.mat = 8.; } }
    if (sk < 0.08 && b > 0.2 && abs(a) < ha * 0.6 && slopeCoord > 0.6 && slopeCoord < hbb - 0.4) { vec2 cell = fract(vec2(a / 1.0, slopeCoord / 1.65)); base = mix(${lin('#2a3442')}, ${lin('#545c66')}, step(0.94, max(cell.x, cell.y))); o.mat = 8.; }
  }
  o.alb = base;
  return o;
}

// A levelled building: a heap of broken roof, brick and timber over the footprint (spilling a little past it),
// scorched in places, with stubs of the outer walls standing here and there. top: the heap's height.
O rubble(vec2 q, vec2 hb, int rmat, float top, uint us) {
  O o; o.hit = false; o.wet = 0.; o.mat = 0.; o.alb = vec3(0.); o.h = 0.;
  vec2 dq = abs(q) - hb; float outD = max(dq.x, dq.y);               // > 0 outside the footprint
  float spill = 1.6 * (0.5 + 0.8 * fbm(q / 2.2, 2, us + 5u));
  if (outD > spill) return o;
  o.hit = true;
  float inside = -outD;                                              // depth into the footprint
  vec3 c = worley(q / 0.45, us + 9u);                                // chunks
  float ch = hash(ivec2(floor(q / 0.45 + c.xy)), us + 3u);
  float heap = top * (0.45 + 0.75 * fbm(q / 2.4, 3, us)) * smoothstep(-spill, 2.2, inside);
  heap += 0.25 * (1. - c.z) * smoothstep(-spill, 0.5, inside);
  vec3 roofC = rmat == 0 ? TILE_RED : rmat == 1 ? TILE_BROWN : rmat == 2 ? TILE_OLD : rmat == 3 ? SLATE : rmat <= 5 ? mix(METAL, RUST, 0.6) : rmat == 6 ? FIBRE : FELT;
  vec3 brick = ${lin('#8b6f5a')}, stone = ${lin('#9a9184')}, timber = ${lin('#4a3b2e')}, dust = ${lin('#8d877b')}, soot = ${lin('#2a2521')};
  vec3 alb = ch < 0.3 ? roofC * (0.75 + 0.3 * fract(ch * 17.)) : ch < 0.55 ? brick * (0.8 + 0.3 * fract(ch * 23.)) : ch < 0.75 ? stone * (0.85 + 0.2 * fract(ch * 31.)) : ch < 0.85 ? timber : dust;
  alb *= 0.75 + 0.35 * (1. - c.z);                                   // chunk edges darker
  alb = mix(alb, dust, 0.35 * smoothstep(-spill, 0., -inside));       // dust settles at the edges
  float scorch = smoothstep(0.45, 0.75, fbm(q / 3.0, 3, us + 11u));
  alb = mix(alb, soot, scorch * 0.8);
  // wall stubs: short runs of the outer walls still standing (0.4 m thick), broken off at uneven heights
  if (inside > 0. && inside < 0.4) {
    float along = dq.x > dq.y ? q.y : q.x;                           // position along the nearest wall
    float seg = hash(ivec2(int(floor(along / 2.2)), int(sign(q.x) + 2. * sign(q.y)) + 4), us + 13u);
    float wallH = seg > 0.5 ? 0.8 + 2.4 * (seg - 0.5) * 2. : 0.;
    if (wallH > heap) { heap = wallH; alb = mix(brick, stone, step(0.5, fract(seg * 7.))) * (0.8 + 0.2 * gnoise(q / 0.3, us)); alb = mix(alb, soot, scorch * 0.6); }
  }
  o.h = heap; o.alb = alb;
  return o;
}

O object(vec2 wp, vec4 a0, vec4 a1, vec4 a2) {
  O o; o.hit = false; o.mat = 0.; o.wet = 0.; o.alb = vec3(0.); o.h = 0.;
  vec2 p = wp - a0.xy; float cs = cos(a0.z), sn = sin(a0.z);
  vec2 q = vec2(cs * p.x + sn * p.y, -sn * p.x + cs * p.y);
  int type = int(a0.w + 0.5); vec2 hb = a1.xy * 0.5; uint us = uint(a2.y * 65535.);
  float g = groundH(a0.xy);
  if (type == 0 && int(a1.w + 0.5) == 5) { o = rubble(q, hb, int(a2.x), a1.z, us); o.h += g; return o; }
  if (type == 0) {
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    o = roof(q, hb, int(a1.w), int(a2.x), a1.z, a2.z, us, a2.w);
    o.h += g; return o;
  }
  if (type == 1 || type == 11) { // round bale lying on its side; axis along q.x
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    float r = hb.y; float y = q.y / r;
    o.h = g + r + r * sqrt(max(0., 1. - y * y)); o.hit = true;
    if (type == 1) { o.alb = ${lin('#c0ae7a')} * (0.85 + 0.2 * gnoise(vec2(q.x / 0.05, q.y / 0.4), us)) * (0.95 + 0.1 * hash(ivec2(int(us), 1), 2u)); float tw = 1. - smoothstep(0.01, 0.025, abs(fract(q.x / 0.22) - 0.5) * 0.22); o.alb *= 1. - 0.15 * tw; o.mat = 6.; }
    else { o.alb = mix(${lin('#2f3a2c')}, ${lin('#1d1f1d')}, step(0.5, fract(a2.y * 5.))); o.mat = 7.; }
    if (abs(q.x) > hb.x - 0.06) o.h -= 0.15;
    return o;
  }
  if (type == 2 || type == 3) { // cow / sheep: body ellipse plus head
    vec2 e = q / hb; float body = dot(e, e);
    vec2 hq = (q - vec2(hb.x + 0.18 * hb.x, 0.)) / vec2(hb.x * 0.28, hb.y * 0.55); float head = dot(hq, hq);
    if (body > 1. && head > 1.) return o;
    o.hit = true;
    float k = body <= 1. ? sqrt(1. - body) : sqrt(max(0., 1. - head)) * 0.8;
    o.h = g + a1.z * (0.55 + 0.45 * k);
    float pick = hash(ivec2(int(us), 2), 3u);
    if (type == 3) o.alb = ${lin('#c5bea9')} * (0.92 + 0.08 * gnoise(q / 0.08, us));
    else {
      vec3 c = pick < 0.35 ? ${lin('#1c1a19')} : pick < 0.55 ? ${lin('#5a3a26')} : pick < 0.7 ? ${lin('#7b4a2e')} : pick < 0.8 ? ${lin('#b5a487')} : ${lin('#1c1a19')};
      if (pick > 0.8) { float w = step(0.5, worley(q / 0.45 + a2.y * 9., us).z); c = mix(c, ${lin('#d8d4c8')}, w); }
      o.alb = c;
    }
    return o;
  }
  if (type == 4) { // car
    vec2 d = abs(q) - hb + 0.25; float sd = length(max(d, 0.)) + min(max(d.x, d.y), 0.) - 0.25;
    if (sd > 0.) return o;
    o.hit = true;
    float pick = hash(ivec2(int(us), 4), 5u);
    vec3 paint = pick < 0.25 ? ${lin('#b8bbbd')} : pick < 0.45 ? ${lin('#d8d8d4')} : pick < 0.6 ? ${lin('#1e2024')} : pick < 0.72 ? ${lin('#2a3550')} : pick < 0.82 ? ${lin('#6b6e70')} : pick < 0.9 ? ${lin('#7a1f1f')} : ${lin('#3c4a3a')};
    float cab = step(-hb.x * 0.45, q.x) * step(q.x, hb.x * 0.25) * step(abs(q.y), hb.y - 0.18);
    float glass = cab * (1. - step(-hb.x * 0.3, q.x) * step(q.x, hb.x * 0.12) * step(abs(q.y), hb.y - 0.3));
    o.alb = mix(paint, ${lin('#1b2126')}, glass);
    o.h = g + mix(0.95, 1.45, cab) - 0.15 * smoothstep(-0.3, 0., sd);
    o.mat = glass > 0.5 ? 8. : 7.;
    return o;
  }
  if (type == 5 || type == 6) { // tractor / trailer
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    o.hit = true;
    float pick = hash(ivec2(int(us), 5), 6u);
    if (type == 5) {
      vec3 body = pick < 0.4 ? ${lin('#3b6a2c')} : pick < 0.7 ? ${lin('#8c2a22')} : ${lin('#2b4a7a')};
      float wheel = step(abs(q.y), hb.y) * step(hb.y - 0.45, abs(q.y)) * step(-hb.x, q.x) * step(q.x, -hb.x * 0.1);
      float cabin = step(-hb.x * 0.35, q.x) * step(q.x, hb.x * 0.1) * step(abs(q.y), hb.y - 0.4);
      o.alb = mix(body, ${lin('#1a1a1a')}, wheel); o.alb = mix(o.alb, ${lin('#2a3036')}, cabin * 0.8);
      o.h = g + (cabin > 0.5 ? 2.8 : wheel > 0.5 ? 1.7 : 1.4); o.mat = cabin > 0.5 ? 8. : 7.;
    } else {
      o.alb = pick < 0.5 ? ${lin('#7a2a24')} : ${lin('#6c6e6a')}; o.h = g + 1.6;
      if (abs(q.x) < hb.x - 0.12 && abs(q.y) < hb.y - 0.12) { o.h = g + 1.1; o.alb *= 0.7; }
      o.mat = 4.;
    }
    return o;
  }
  if (type == 7) { // silage clamp: concrete walls, black sheet held down by tyres
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    o.hit = true;
    bool wall = abs(q.y) > hb.y - 0.35 || q.x < -hb.x + 0.35;
    if (wall) { o.alb = ${lin('#8e8b83')}; o.h = g + 2.6; o.mat = 5.; return o; }
    float open = smoothstep(hb.x - 2.5, hb.x - 1.5, q.x);
    vec2 tq = fract(q / 1.4) - 0.5; float tyre = 1. - smoothstep(0.22, 0.3, abs(length(tq) - 0.22));
    o.alb = mix(${lin('#1a1b1a')} * (0.9 + 0.2 * gnoise(q / 0.8, us)), ${lin('#2c2c2a')}, tyre * (1. - open));
    o.alb = mix(o.alb, ${lin('#6a6238')}, open);
    o.h = g + 2.2 + 0.12 * tyre * (1. - open) - 0.6 * open; o.mat = open > 0.5 ? 0. : 7.;
    return o;
  }
  if (type == 8) { // slurry store: round concrete wall, crusted surface
    float r = length(q); if (r > hb.x) return o;
    o.hit = true;
    if (r > hb.x - 0.3) { o.alb = ${lin('#8a877e')}; o.h = g + a1.z; o.mat = 5.; }
    else { o.alb = mix(${lin('#4a4335')}, ${lin('#6a5d42')}, smoothstep(0.2, 0.8, fbm(q / 1.5, 3, us))); o.h = g + a1.z - 0.6 + 0.08 * worley(q / 0.8, us).x; o.wet = 0.3; }
    return o;
  }
  if (type == 9) { // polytunnel
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    o.hit = true; float y = q.y / hb.y;
    o.h = g + a1.z * sqrt(max(0., 1. - y * y));
    float hoop = 1. - smoothstep(0.03, 0.07, abs(fract(q.x / 1.6) - 0.5) * 1.6);
    o.alb = mix(${lin('#d6dad4')}, ${lin('#9fa49c')}, hoop * 0.5) * (0.92 + 0.08 * gnoise(q / vec2(3., 1.), us));
    if (abs(q.x) > hb.x - 0.2) o.alb *= 0.8;
    o.mat = 7.;
    return o;
  }
  if (type == 10) { // bridge deck: concrete with parapets; road or rail on top
    if (abs(q.x) > hb.x || abs(q.y) > hb.y) return o;
    o.hit = true;
    float e1 = groundH(a0.xy + vec2(cs, sn) * (hb.x + 3.)), e2 = groundH(a0.xy - vec2(cs, sn) * (hb.x + 3.));
    float deck = max(max(e1, e2), g) + 0.2;
    bool rail = a2.x > 3.5;
    // a dropped bridge: its middle spans are gone (the river shows through), the broken ends ragged and scorched
    if (a2.w > 0.5) {
      float gap = hb.x * ${GAP.toFixed(3)} + 0.9 * (gnoise(vec2(q.y / 1.3, 3.), us) - 0.5) + 0.6 * hash(ivec2(int(floor(q.y / 0.7)), 5), us);
      if (abs(q.x) < gap) {
        vec3 c = worley(q / 1.4, us + 21u); // slabs of deck lying in the water near the ends
        if (abs(q.x) > gap - 4. && c.z < 0.42 && hash(ivec2(floor(q / 1.4 + c.xy)), us + 2u) > 0.45) { o.hit = true; o.alb = ${lin('#7d7a72')} * (0.6 + 0.4 * c.z); o.h = g + 0.4; o.mat = 5.; return o; }
        return o;
      }
      if (abs(q.x) < gap + 1.6) { o.hit = true; o.alb = mix(${lin('#4a4743')}, ${lin('#2a2622')}, gnoise(q / 0.4, us)); o.h = max(max(groundH(a0.xy + vec2(cs, sn) * (hb.x + 3.)), groundH(a0.xy - vec2(cs, sn) * (hb.x + 3.))), g) + 0.1; o.mat = 5.; return o; }
    }
    float par = hb.y - abs(q.y);
    if (par < 0.35) { o.alb = ${lin('#a29e93')} * (0.85 + 0.15 * gnoise(q / 0.8, us)); o.h = deck + 1.0; o.mat = 5.; return o; }
    if (rail) {
      vec3 st = worley(q / 0.12, us);
      o.alb = mix(${lin('#6f6a62')}, ${lin('#8a857c')}, st.z); float sl = 1. - smoothstep(0.1, 0.14, abs(mod(q.x, 0.65) - 0.325)); if (abs(q.y) < 1.3) o.alb = mix(o.alb, ${lin('#3e342b')}, sl);
      float rl = 1. - smoothstep(0.03, 0.06, abs(abs(q.y) - 0.7175)); o.alb = mix(o.alb, ${lin('#9a9690')}, rl); o.h = deck + 0.4 + 0.18 * rl; o.mat = 5.;
    } else {
      o.alb = ${lin('#4d4d4b')} * (0.88 + 0.15 * fbm(q / 3., 2, us));
      float dash = (1. - smoothstep(0.06, 0.1, abs(q.y))) * step(mod(q.x + 50., 9.), 3.) * step(1., a2.x < 1.5 ? 1. : 0.);
      o.alb = mix(o.alb, ${lin('#cfcab4')}, dash * 0.8);
      float joint = 1. - smoothstep(0.03, 0.06, abs(abs(q.x) - hb.x + 1.5)); o.alb *= 1. - 0.4 * joint;
      o.h = deck; o.mat = 2.;
    }
    return o;
  }
  return o;
}
`;

// Tree crowns. Instance: a0 = (x, y, -1 - species, 0), a1 = (r, h, lobes, lean), a2 = (seed, 0, 0, 0)
export const GLSL_TREES = `
uniform highp sampler2D uGround; uniform vec2 uGroundRes; uniform float uGroundPpm;
float groundH(vec2 wp) { return texture(uGround, (wp * uGroundPpm) / uGroundRes).r; }
struct Crown { vec3 alb; float h; bool hit; float sp; float lo; }; // lo: underside of the crown (sun passes below it)
const vec3 OAK = ${lin('#4a5a30')}, BEECH = ${lin('#57642f')}, WILLOW = ${lin('#7a8660')}, CONIFER = ${lin('#2c3a28')}, POPLAR = ${lin('#3f4f27')}, DEAD = ${lin('#6c645a')}, BUSH = ${lin('#46572c')}, FRUIT = ${lin('#5b6e36')}, YEW = ${lin('#2a3622')}, ALDER = ${lin('#3d4d2c')};
Crown crown(vec2 wp, vec4 a0, vec4 a1, vec4 a2) {
  Crown c; c.hit = false; c.h = 0.; c.alb = vec3(0.); c.lo = -1000.;
  int sp = int(-a0.z - 1. + 0.5); c.sp = float(sp);
  float R = a1.x, H = a1.y; uint us = uint(a2.x * 1048575.);
  vec2 p = wp - a0.xy; float d = length(p), ang = atan(p.y, p.x);
  float g = groundH(a0.xy);
  float hs = hash(ivec2(int(us), 1), 21u);
  if (sp == 3 || sp == 8) { // conifer / yew: star of branches round a peak
    // seen from above a conifer is a dense, slightly ragged disc rising to a peak: branch tiers give a soft whorl, not spokes
    float n = 7. + floor(hs * 5.);
    float br = 0.5 + 0.5 * cos(ang * n + hs * 20. + d * 2.3 + 1.5 * gnoise(vec2(ang * 1.5, d), us + 3u));
    float rag = 0.07 * gnoise(vec2(ang * 4., d * 2.), us) + 0.05 * gnoise(p / 0.5, us + 4u);
    float lim = R * (sp == 8 ? 0.95 + 0.1 * gnoise(p / 0.7, us) : 0.86 + 0.1 * br + rag);
    if (d > lim) return c;
    float dn = d / lim;
    vec3 w = worley(p / 0.32 + hs * 13., us + 5u);
    float tuft = 1. - smoothstep(0., 0.9, w.x);
    c.h = g + H * (1. - 0.5 * pow(dn, 1.2)) + 0.12 * br * (1. - dn) + 0.15 * tuft;
    c.lo = g + H * (sp == 8 ? 0.05 : 0.22) * (1. - 0.5 * dn);
    vec3 base = sp == 8 ? YEW : CONIFER * (0.9 + 0.2 * hs);
    c.alb = base * (0.78 + 0.18 * tuft * (0.6 + 0.4 * w.z) + 0.1 * br) * (1. - 0.3 * smoothstep(0.1, 0., w.y - w.x));
    c.hit = true; return c;
  }
  if (sp == 5) { // dead tree: grey branch star with gaps
    float n = 6. + floor(hs * 4.);
    float br = pow(0.5 + 0.5 * cos(ang * n + hs * 11. + 2.5 * gnoise(vec2(d * 0.7, hs), us)), 6.);
    float twig = pow(0.5 + 0.5 * cos(ang * n * 3. + d * 4. + hs * 5.), 8.) * smoothstep(0.3, 0.9, d / R);
    float cov = max(br, twig * 0.8) * (1. - smoothstep(R * 0.85, R, d));
    if (d < 0.35) cov = 1.;
    if (cov < 0.35) return c;
    c.h = g + H * (1. - 0.5 * d / R); c.lo = g + H * 0.3; c.alb = DEAD * (0.8 + 0.3 * cov); c.hit = true; return c;
  }
  // broadleaf and bushes: union of lobes, each an ellipsoid cap, with leaf-clump relief
  int nl = int(a1.z);
  float best = -1e9, bestLo = 0.; vec3 alb;
  vec3 base = sp == 0 ? OAK : sp == 1 ? BEECH : sp == 2 ? WILLOW : sp == 4 ? POPLAR : sp == 6 ? BUSH : sp == 7 ? FRUIT : ALDER;
  base *= 0.86 + 0.26 * hs;
  base = mix(base, base * vec3(1.06, 1.02, 0.9), hash(ivec2(int(us), 9), 22u)); // hue drift between trees
  if (sp == 6) base = mix(base, ${lin('#5a6838')}, step(0.7, hs) * 0.6);
  float flat_ = sp == 4 ? 0.95 : sp == 2 ? 0.55 : sp == 6 ? 0.6 : 0.7;
  for (int i = 0; i <= 9; i++) {
    if (i > nl) break;
    float la = hash(ivec2(int(us), i + 10), 23u) * TAU;
    float lr = i == 0 ? R * 0.62 : R * (0.42 + 0.22 * hash(ivec2(int(us), i + 30), 24u));
    float lo = i == 0 ? 0. : (R - lr) * (0.55 + 0.45 * hash(ivec2(int(us), i + 50), 25u));
    vec2 lc = vec2(cos(la), sin(la)) * lo;
    float ld = length(p - lc);
    float edge = lr * (1. + 0.16 * gnoise(vec2(atan(p.y - lc.y, p.x - lc.x) * 2.2, float(i)), us + uint(i)) + 0.08 * gnoise((p - lc) / 0.6, us + 40u));
    if (ld > edge) continue;
    float top = H * (i == 0 ? 1. : 0.86 + 0.14 * hash(ivec2(int(us), i + 70), 26u));
    float rz = lr * flat_ * (sp == 4 ? 2.5 : 1.);
    float z = top - rz + rz * sqrt(max(0., 1. - (ld * ld) / (edge * edge)));
    if (z > best) { best = z; bestLo = top - rz - rz * sqrt(max(0., 1. - (ld * ld) / (edge * edge))); }
  }
  if (best < -1e8) return c;
  // leaf clumps: cells of foliage with deep gaps between them
  float cs = sp == 2 ? 0.35 : sp == 6 ? 0.32 : 0.5;
  vec3 w = worley(p / cs + hs * 31., us + 7u);
  float clump = 1. - smoothstep(0.0, 0.9, w.x);
  vec3 w2 = worley(p / (cs * 2.6) + hs * 17., us + 8u);
  float big = 1. - smoothstep(0.1, 1.0, w2.x);
  float gap = smoothstep(0.09, 0.0, w.y - w.x) * (0.6 + 0.4 * big);
  c.h = g + best + 0.32 * clump * cs * 2. + 0.5 * big * cs * 2. - 0.25 * gap;
  c.lo = sp == 6 || sp == 7 ? g - 1000. : g + max(bestLo, H * (sp == 2 ? 0.12 : 0.3));
  c.alb = base * (0.82 + 0.25 * clump * (0.7 + 0.3 * w.z) + 0.12 * big) * (1. - 0.28 * gap);
  if (sp == 7) { float fruit = step(0.985, hash(ivec2(floor(p / 0.25)), us + 9u)); c.alb = mix(c.alb, ${lin('#8a5a2a')}, fruit * 0.6); }
  c.hit = true; return c;
}
`;
