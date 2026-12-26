// @ts-check
// Ground materials: field crops and patterns, edges, roads, tracks, rail, river, lots and yards. Needs GLSL_MATERIAL first.
import { lin } from './common.js';

export const GLSL_GROUND = `
const vec3 SOIL = ${lin('#6b5843')}, SOIL_D = ${lin('#4c3d2c')}, SOIL_L = ${lin('#8a7558')};
const vec3 GRASS = ${lin('#5f6b3a')}, GRASS_L = ${lin('#77804a')}, GRASS_D = ${lin('#46542b')}, GRASS_DRY = ${lin('#8a8454')};
const vec3 WHEAT = ${lin('#ad9a5f')}, WHEAT_L = ${lin('#c2ad72')}, BARLEY = ${lin('#bcae80')}, STUBBLE = ${lin('#a6976a')}, STRAW = ${lin('#bcab7c')};
const vec3 MAIZE = ${lin('#3c5328')}, MAIZE_L = ${lin('#53683a')}, YOUNG = ${lin('#5f7a35')}, RAPE = ${lin('#8f8f44')}, FALLOW = ${lin('#6e6a48')};
const vec3 FOREST_FLOOR = ${lin('#3b3527')}, ASPHALT = ${lin('#4a4b4b')}, ASPHALT_L = ${lin('#5c5c59')}, GRAVEL = ${lin('#8d877a')}, CONCRETE = ${lin('#8e8b83')};
const vec3 DIRT = ${lin('#7a6a50')}, DIRT_D = ${lin('#5b4c39')}, MUD = ${lin('#4a3f31')}, BALLAST = ${lin('#6f6a62')}, SLEEPER = ${lin('#3e342b')};
const vec3 WATER_SH = ${lin('#4a5a48')}, WATER_DP = ${lin('#26332f')}, REED = ${lin('#7d7a4c')}, NETTLE = ${lin('#3e4a2a')};

struct G { vec3 alb; float h; float mat; float wet; float crop; };

float aaFade(float period) { return smoothstep(uPix * 2.2, uPix * 4.5, period); }
float tramline(float u, float fseed) {
  float tp = 20. + floor(fseed * 4.) * 2.;
  float tu = mod(u + fseed * tp, tp);
  return clamp((1. - smoothstep(0.22, 0.35, abs(tu - 1.))) + (1. - smoothstep(0.22, 0.35, abs(tu - 2.8))), 0., 1.);
}

G groundAt(vec2 wp) {
  G g; g.mat = 0.; g.wet = 0.; g.crop = 0.;
  float fp = uPix;
  float hg = hGrid(wp);
  float curv = (hGrid(wp + vec2(6, 0)) + hGrid(wp - vec2(6, 0)) + hGrid(wp + vec2(0, 6)) + hGrid(wp - vec2(0, 6)) - 4. * hg) / 36.;
  float moist = clamp(curv * 18. + 0.25 * fbm(wp / 180., 3, 11u), -1., 1.);
  float macro = fbm(warp(wp / 260., 0.8, 12u), 4, 13u);
  float meso = fbmAA(wp, 18., 4, 14u, fp);
  float micro = fbmAA(wp, 1.6, 4, 15u, fp);
  float grain = (hash(ivec2(floor(wp / max(fp, 0.05))), 16u) - 0.5) * smoothstep(0.3, 0.05, fp);
  g.h = hg;

  vec3 grass = mix(GRASS_D, GRASS, 0.55 + 0.45 * meso);
  grass = mix(grass, GRASS_DRY, clamp(0.35 * macro - 0.3 * moist + 0.15, 0., 0.6));
  float tuft = worley(wp / 0.9, 17u).x;
  grass *= 0.86 + 0.16 * smoothstep(0.1, 0.7, tuft) * aaFade(0.9) + 0.12 * micro + 0.08 * grain;
  g.alb = grass; g.crop = 0.15;
  g.h += 0.05 * micro + 0.08 * smoothstep(0.6, 0.2, tuft) * aaFade(0.9);

  SegHit road = nearestSeg(wp, 0, 4);
  float roadEdge = road.d - road.halfW;
  SegHit riv = nearestSeg(wp, 5, 5);
  float rivEdge = riv.d - riv.w * 0.5;
  FieldHit fh = fieldAt(wp);
  // The block raster (1 m) marks roads and the river as barriers. Near them, take the field from just beyond the
  // barrier instead, so the field runs right up to the smooth analytic verge (no 1 m staircase along the edge).
  if (fh.field < 0) {
    bool nearRoad = road.idx >= 0 && roadEdge > 0. && roadEdge < 8.;
    bool nearRiv = riv.idx >= 0 && rivEdge > 0. && rivEdge < 10.;
    if (nearRoad || nearRiv) {
      vec2 away = nearRoad && (!nearRiv || roadEdge < rivEdge) ? normalize(wp - road.closest) : normalize(wp - riv.closest);
      for (int k = 1; k <= 4; k++) {
        FieldHit f2 = fieldAt(wp + away * (1.5 * float(k)));
        if (f2.field >= 0) { fh = f2; fh.edgeD = 0.; break; }
      }
    }
  }
  float blockEdge = min(roadEdge - 1.2, rivEdge - 2.5);
  float edgeD = fh.edgeD; vec2 edgeDir = fh.edgeDir; float edgeType = fh.edgeType;
  if (blockEdge < edgeD) { edgeD = max(blockEdge, 0.); edgeDir = roadEdge < rivEdge ? road.dir : riv.dir; edgeType = 0.; }

  if (fh.field >= 0) {
    vec4 F0 = texel1D(uFields, fh.field * 2), F1 = texel1D(uFields, fh.field * 2 + 1);
    int lu = int(F0.x); float ang = F0.y, fseed = F0.z, growth = F0.w;
    uint us = uint(fseed * 65535.);
    vec2 dir = vec2(cos(ang), sin(ang));
    float headW = F1.z;
    bool head = edgeD < headW && lu != 11 && lu != 12 && lu != 2 && lu != 1 && lu != 14 && lu != 15 && lu != 0;
    vec2 rdir = head ? edgeDir : dir, rperp = vec2(-rdir.y, rdir.x);
    float u = dot(wp, rperp), v = dot(wp, rdir);
    float within = 0.5 + 0.5 * fbm(wp / 45. + fseed * 31., 3, us);
    float patchy = smoothstep(0.15, 0.75, fbm(warp(wp / 22. + fseed * 7., 0.7, us + 3u), 3, us + 5u));
    vec3 c = grass; float hh = 0.; float crop = 0.3;
    if (lu == 3 || lu == 4) {
      vec3 base = lu == 3 ? mix(WHEAT, WHEAT_L, within * 0.6 + 0.2 * meso) : mix(BARLEY * 0.94, BARLEY * 1.05, within);
      float ears = gnoise(vec2(u / 0.18, v / 0.9) + fseed * 50., us + 7u) * aaFade(0.18);
      base *= 0.93 + 0.08 * ears + 0.05 * micro;
      base *= 1. + 0.05 * sin(dot(wp, vec2(0.6, 0.8)) / 3.5 + 3. * fbm(wp / 30., 2, us + 9u));
      base = mix(base, mix(GRASS, WHEAT, 0.4), clamp(moist * 0.5 - 0.1, 0., 0.45) * patchy);
      float lodge = smoothstep(0.55, 0.75, fbm(warp(wp / 14. + fseed * 3., 1.2, us + 11u), 3, us + 12u));
      base = mix(base, base * 1.12 + vec3(0.015, 0.012, 0.), lodge * 0.8);
      float tram = head ? 0. : tramline(u, fseed);
      c = mix(base, mix(base, mix(SOIL_L, GRASS_DRY, 0.5), 0.6), tram);
      hh = (lu == 3 ? 0.85 : 0.7) * (1. - 0.35 * tram) * (1. - 0.6 * lodge) + 0.04 * ears;
      crop = 0.8;
    } else if (lu == 5) {
      float st = gnoise(vec2(u / 0.15, v / 0.6), us + 21u) * aaFade(0.15);
      c = mix(STUBBLE * 0.92, STUBBLE * 1.04, within) * (0.93 + 0.07 * st + 0.05 * micro);
      float hw = 6. + floor(fseed * 3.) * 1.5;
      float row = 1. - smoothstep(0.45, 0.95, abs(mod(u + fseed * hw, hw) - hw * 0.5));
      row *= smoothstep(0.1, 0.4, 0.5 + 0.5 * gnoise(vec2(v / 6., u / hw), us + 22u));
      c = mix(c, STRAW * (0.95 + 0.1 * gnoise(vec2(u / 0.3, v / 1.2), us + 23u)), row * 0.85);
      c = mix(c, mix(GRASS_DRY, YOUNG, 0.3), 0.3 * patchy * smoothstep(0., 0.6, moist + 0.3));
      c = mix(c, SOIL_L, 0.12 * (1. - within));
      c = mix(c, SOIL_L * 0.9, (head ? 0. : tramline(u, fseed)) * 0.45);
      hh = 0.12 + 0.18 * row + 0.02 * st;
      crop = 0.3;
    } else if (lu == 6) {
      float ph = fract(u / 0.38);
      float trough = smoothstep(0.0, 0.5, ph) * smoothstep(1.0, 0.5, ph);
      vec3 clod = worley(wp / 0.35, us + 31u);
      float wetS = clamp(0.4 + 0.5 * moist + 0.25 * fbm(wp / 35., 3, us + 32u), 0., 1.);
      c = mix(SOIL_L, SOIL_D, wetS) * (0.88 + 0.2 * clod.z * aaFade(0.35) + 0.08 * micro);
      c = mix(c, SOIL_D * 0.9, (1. - trough) * 0.35 * aaFade(0.38));
      c = mix(c, mix(SOIL_L, STRAW, 0.4), 0.15 * smoothstep(0.5, 0.9, gnoise(wp / 3. + fseed, us + 33u)));
      hh = 0.11 * trough * aaFade(0.38) + 0.03 * (1. - clod.x) * aaFade(0.35);
      g.wet = wetS * 0.2; crop = 0.;
    } else if (lu == 7) {
      float row = 0.5 + 0.5 * cos(u * TAU / 0.75);
      float plant = smoothstep(0.2, 0.75, row + 0.35 * gnoise(vec2(u / 0.75, v / 0.35), us + 41u));
      plant = mix(0.85, plant, aaFade(0.75));
      c = mix(MAIZE * 0.6, mix(MAIZE, MAIZE_L, within + 0.3 * micro), plant);
      c *= 0.92 + 0.12 * gnoise(vec2(u / 0.4, v / 0.4), us + 42u) * aaFade(0.4);
      c = mix(c, MAIZE_L * 1.1, 0.2 * patchy);
      hh = 2.4 + 0.25 * plant + 0.15 * within;
      crop = 1.;
    } else if (lu == 8) {
      float sp = 0.5;
      float row = 0.5 + 0.5 * cos(u * TAU / sp);
      float cover = 0.35 + 0.45 * growth + 0.2 * within;
      float plants = smoothstep(1. - cover, 1. - cover + 0.25, row + 0.35 * gnoise(vec2(u / sp, v / 0.25), us + 51u));
      plants = mix(cover, plants, aaFade(sp));
      c = mix(mix(SOIL, SOIL_L, within), YOUNG * (0.85 + 0.25 * micro), plants);
      hh = 0.25 * plants; crop = 0.6;
    } else if (lu == 9) {
      c = mix(RAPE * 0.9, RAPE * 1.08, within) * (0.92 + 0.1 * gnoise(wp / 0.25, us + 61u) * aaFade(0.25) + 0.05 * micro);
      hh = 1.2 + 0.1 * within; crop = 0.9;
    } else if (lu == 1 || lu == 15) {
      bool mown = fseed > 0.45 || lu == 15;
      vec3 m = mix(GRASS, GRASS_L, within * 0.7 + 0.3 * meso);
      if (lu == 15) m = mix(m, ${lin('#6f8442')}, 0.5);
      m *= 0.9 + 0.1 * micro + 0.08 * smoothstep(0.1, 0.7, tuft) * aaFade(0.9);
      if (mown) {
        float sw = 2.8; float k = mod(floor(u / sw), 2.);
        m *= 0.95 + 0.07 * k;
        float wr = 1. - smoothstep(0.35, 0.8, abs(mod(u + fseed * 11., sw * 4.) - sw * 2.));
        m = mix(m, GRASS_DRY * 1.05, wr * 0.55 * step(0.6, fseed));
        hh = 0.08 + 0.15 * wr * step(0.6, fseed);
      } else {
        m = mix(m, GRASS_DRY, 0.25 * patchy);
        float fl = step(0.996, hash(ivec2(floor(wp / 0.4)), us + 71u)) * aaFade(0.4) * smoothstep(0.3, 0.7, fbm(wp / 20., 2, us + 72u) + 0.4);
        m = mix(m, ${lin('#cfc79a')}, fl * 0.35);
        hh = 0.45 + 0.1 * meso;
      }
      c = m; crop = 0.5;
    } else if (lu == 2 || lu == 14) {
      vec3 m = mix(GRASS_D, GRASS, 0.4 + 0.6 * within) * (0.9 + 0.12 * micro);
      vec3 tus = worley(wp / 2.2, us + 81u);
      // tussocks cluster in rank patches (dung, wet spots) rather than spreading evenly
      float rank = smoothstep(0.1, 0.6, fbm(wp / 14. + fseed * 9., 3, us + 88u) + 0.15);
      float tussock = smoothstep(0.38, 0.12, tus.x) * step(0.4, tus.z) * rank;
      m = mix(m, GRASS_D * 0.8, tussock * 0.6 * aaFade(2.2));
      if (lu == 14) { m = mix(m, ${lin('#3f5235')}, 0.4); float rush = smoothstep(0.3, 0.05, worley(wp / 1.1, us + 82u).x) * step(0.5, fbm(wp / 9., 2, us + 83u)); m = mix(m, ${lin('#4a5530')} * 0.8, rush * 0.7 * aaFade(1.1)); g.wet = 0.2; }
      // stock paths: a few long, gently curving trails (low-frequency noise zero-set), faint
      float path = abs(gnoise(warp(wp / 90. + fseed * 5., 0.35, us + 84u), us + 85u));
      float worn = (1. - smoothstep(0.004, 0.011, path)) * step(0.55, fseed) * smoothstep(0.2, 0.6, gnoise(wp / 50., us + 87u) + 0.5);
      m = mix(m, mix(GRASS_DRY, DIRT, 0.35), worn * 0.45);
      vec3 pw = worley(wp / 0.9, us + 86u);
      float pat = step(0.93, pw.z) * smoothstep(0.3, 0.2, pw.x) * aaFade(0.6);
      m = mix(m, GRASS_D * 0.7, pat);
      c = m; hh = 0.1 + 0.25 * tussock; crop = 0.3;
    } else if (lu == 10) {
      c = mix(FALLOW, mix(GRASS_DRY, GRASS_D, patchy), 0.5 + 0.3 * meso) * (0.88 + 0.15 * micro);
      float weeds = smoothstep(0.3, 0.05, worley(wp / 1.4, us + 91u).x);
      c = mix(c, ${lin('#5a6234')}, weeds * 0.5 * aaFade(1.4));
      hh = 0.4 + 0.3 * weeds; crop = 0.5;
    } else if (lu == 11) {
      c = mix(FOREST_FLOOR, ${lin('#4a4630')}, 0.5 + 0.5 * meso) * (0.85 + 0.2 * micro);
      crop = 0.;
    } else if (lu == 12) {
      float row = 0.5 + 0.5 * cos(u * TAU / 7.2);
      c = mix(GRASS_L * 0.95, GRASS * 0.9, smoothstep(0.3, 0.8, row)) * (0.92 + 0.1 * micro);
      crop = 0.3; hh = 0.1;
    } else {
      c = mix(grass, GRASS_DRY, 0.3 * patchy);
      float bramble = smoothstep(0.35, 0.1, worley(wp / 3., us + 95u).x) * step(0.6, fbm(wp / 15., 2, us + 96u));
      c = mix(c, ${lin('#3b4527')}, bramble * 0.7);
      hh = 0.3 + 0.6 * bramble;
    }
    if (head) { float hk = 1. - smoothstep(headW - 1.5, headW, edgeD); c = mix(c, mix(c, GRASS_DRY, 0.25) * 0.97, hk * 0.6); }
    float marginW = edgeType == 1. || edgeType == 2. ? 2.6 : edgeType == 4. ? 2.2 : edgeType == 3. ? 1.2 : 0.7;
    marginW += 0.5 * fbm(wp / 6. + fseed, 2, us + 97u);
    if (lu != 2 && lu != 1 && lu != 14 && lu != 15 && lu != 11) {
      float mk = 1. - smoothstep(marginW - 0.4, marginW + 0.2, edgeD);
      vec3 mg = mix(GRASS, GRASS_DRY, 0.45 + 0.3 * meso) * (0.88 + 0.2 * micro);
      c = mix(c, mg, mk); hh = mix(hh, 0.45, mk); crop = mix(crop, 0.5, mk);
    }
    // every field has its own tone (sowing date, variety, soil) and a slow drift across it (soil zones, drainage)
    if (lu != 11) c *= (0.9 + 0.18 * hash(ivec2(int(us), 3), 98u)) * (1. + 0.12 * fbm(wp / 95. + fseed * 13., 3, us + 99u));
    g.alb = c; g.h += hh; g.crop = crop;
  }

  if (fh.field >= 0 && fh.edgeType > 0.5) {
    float d = fh.edgeD; float et = fh.edgeType;
    if (et == 1. || et == 2.) {
      float k = 1. - smoothstep(1.4, 2.4, d);
      g.alb = mix(g.alb, mix(NETTLE, SOIL_D, 0.4 + 0.3 * micro), k * 0.85); g.h += 0.3 * k;
    } else if (et == 4.) {
      float k = 1. - smoothstep(0.5, 1.1, d);
      g.alb = mix(g.alb, mix(MUD, ${lin('#3f4a30')}, 0.5 + 0.4 * gnoise(wp / 0.7, 401u)), k); g.h -= 0.5 * k; g.wet = max(g.wet, k * 0.5);
    } else if (et == 3.) {
      float k = 1. - smoothstep(0.15, 0.3, d);
      float along = dot(wp, fh.edgeDir); float post = (1. - smoothstep(0.04, 0.08, abs(mod(along, 3.) - 1.5))) * (1. - smoothstep(0.04, 0.08, d));
      g.alb = mix(g.alb, g.alb * 0.88, k * 0.5); g.alb = mix(g.alb, ${lin('#857a66')}, post * 0.8); g.h += 0.9 * post + 0.08 * k;
    }
  }

  bool overWater = rivEdge < 0.5;
  if (road.idx >= 0 && roadEdge < 9. && !overWater) {
    float d = road.d, hw = road.halfW + 0.25 * gnoise(vec2(road.along / 23., road.kind), 501u);
    float hc = hGrid(road.closest);
    if (road.kind < 2.5) {
      float dd = d - hw;
      g.h = mix(g.h, hc + 0.1, 1. - smoothstep(0., 2.5, dd));
      if (dd < 0.) {
        vec3 a = mix(ASPHALT, ASPHALT_L, 0.35 + 0.35 * fbm(wp / 9., 3, 502u)) * (0.9 + 0.1 * micro + 0.12 * grain);
        float side = sign(dot(wp - road.closest, vec2(-road.dir.y, road.dir.x)));
        vec2 lp = vec2(road.along, d * side);
        vec2 cell = floor(vec2(lp.x / 7., lp.y / 2.2));
        float ph = hash(ivec2(cell) + ivec2(int(road.kind) * 777, 0), 503u);
        vec2 pf = fract(vec2(lp.x / 7., lp.y / 2.2));
        float patchR = step(0.82, ph) * step(0.12, pf.x) * step(pf.x, 0.88) * step(0.1, pf.y) * step(pf.y, 0.9);
        a = mix(a, ASPHALT * (ph > 0.9 ? 0.78 : 1.15), patchR * 0.8);
        float lane = abs(abs(lp.y) - hw * 0.5);
        a *= 1. - 0.08 * (1. - smoothstep(0.2, 0.6, lane));
        a *= 1. + 0.05 * (1. - smoothstep(0.3, 0.8, abs(lane - 0.9)));
        float cr = smoothstep(0.03, 0., abs(gnoise(wp / 1.7, 504u)) * (0.6 + 0.4 * gnoise(wp / 13., 505u))) * smoothstep(0.2, 0.7, gnoise(wp / 21., 506u));
        a *= 1. - 0.25 * cr * aaFade(0.3);
        float fade = 0.55 + 0.35 * smoothstep(-0.4, 0.5, gnoise(wp / 5., 507u));
        float dash = road.kind < 1.5 ? (1. - smoothstep(0.06, 0.1, abs(lp.y))) * step(mod(road.along, 9.), 3.) : 0.;
        float edgeL = road.kind < 0.5 ? 1. - smoothstep(0.05, 0.09, abs(d - hw + 0.35)) : 0.;
        a = mix(a, ${lin('#cfcab4')}, max(dash, edgeL) * fade);
        float crumble = smoothstep(-0.5, 0., dd + 0.35 * gnoise(wp / 0.6, 508u));
        a = mix(a, mix(GRAVEL, DIRT, 0.4), crumble * 0.6);
        g.alb = a; g.mat = 2.; g.crop = 0.; g.h = hc + 0.1 + 0.01 * micro;
      } else if (dd < 0.6) {
        g.alb = mix(GRAVEL, DIRT, 0.4 + 0.3 * micro) * (0.85 + 0.2 * grain); g.crop = 0.;
      } else if (dd < 3.2 + 0.6 * gnoise(wp / 8., 509u)) {
        vec3 vg = mix(GRASS_L, GRASS, 0.5 + 0.4 * meso) * (0.92 + 0.12 * micro);
        vg = mix(vg, GRASS_DRY, 0.3 * smoothstep(2.5, 0.6, dd));
        g.alb = mix(g.alb, vg, smoothstep(3.6, 2.8, dd)); g.crop = 0.2;
        g.h = min(g.h, hg + 0.15);
      }
    } else if (road.kind < 3.5) {
      float dd = d - hw;
      if (dd < 0.6) {
        float rut = 1. - smoothstep(0.25, 0.5, abs(d - 0.85));
        float median = 1. - smoothstep(0.25, 0.5, d);
        vec3 t = mix(DIRT, DIRT_D, 0.3 + 0.4 * micro) * (0.9 + 0.15 * grain);
        t = mix(t, GRAVEL * 0.9, 0.3 * fbm(wp / 4., 2, 511u));
        t = mix(t, mix(GRASS, GRASS_DRY, 0.5), max(median * 0.85, smoothstep(-0.4, 0.4, dd) * 0.7));
        float puddle = step(0.68, gnoise(wp / 3.5, 512u)) * rut;
        t = mix(t, ${lin('#3a3a33')}, puddle * 0.8);
        float k = 1. - smoothstep(0.2, 0.6, dd);
        g.alb = mix(g.alb, t, k); g.h = mix(g.h, hg - 0.06 * rut, k); g.wet = max(g.wet, puddle * k); g.crop *= 1. - k;
        if (puddle * k > 0.5) g.mat = 1.;
      }
    } else {
      float top = hc + 0.75;
      g.h = mix(g.h, top - 0.15 * smoothstep(1.6, 2.6, d), 1. - smoothstep(2.6, 6.5, d));
      if (d < 2.6) {
        vec3 st = worley(wp / 0.12, 521u);
        vec3 b = mix(BALLAST, BALLAST * 1.25, st.z * aaFade(0.12)) * (0.85 + 0.15 * micro);
        b = mix(b, ${lin('#5b4a3c')}, 0.25 * smoothstep(0.8, 0., d));
        float sl = (1. - smoothstep(0.1, 0.14, abs(mod(road.along, 0.65) - 0.325))) * (1. - smoothstep(1.25, 1.35, d));
        b = mix(b, SLEEPER, sl * aaFade(0.3));
        float rail = 1. - smoothstep(0.03, 0.06, abs(d - 0.7175));
        b = mix(b, ${lin('#9a9690')}, rail * 0.9);
        g.alb = b; g.h = top + 0.12 * sl + 0.18 * rail; g.mat = rail > 0.5 ? 4. : 5.; g.crop = 0.;
      } else if (d < 6.5) {
        g.alb = mix(mix(GRASS_DRY, GRASS_D, 0.4 + 0.4 * meso), g.alb, smoothstep(5., 6.5, d));
      }
    }
  }

  if (riv.idx >= 0 && rivEdge < 14.) {
    float lv = riv.level;
    float e = rivEdge + 0.9 * gnoise(wp / 7., 601u) + 0.4 * gnoise(wp / 2., 602u);
    if (e < 0.) {
      float depth = clamp(-e / (riv.w * 0.5), 0., 1.);
      vec3 w = mix(WATER_SH, WATER_DP, smoothstep(0., 0.8, depth));
      w *= 0.94 + 0.1 * fbm(vec2(dot(wp, riv.dir) / 14., dot(wp, vec2(-riv.dir.y, riv.dir.x)) / 3.), 3, 603u);
      w = mix(w, ${lin('#5b5a45')}, 0.25 * (1. - smoothstep(0., 0.3, depth)));
      g.alb = w; g.mat = 1.; g.h = lv; g.wet = 1.; g.crop = 0.;
    } else {
      float bank = 1. - smoothstep(0., 1.6, e);
      float reeds = smoothstep(0.2, 0.6, fbm(wp / 9., 3, 604u) + 0.3 * gnoise(wp / 3., 605u)) * (1. - smoothstep(2., 6., e));
      vec3 mud = mix(MUD, ${lin('#6a5d48')}, smoothstep(0., 1.6, e)) * (0.85 + 0.2 * micro);
      vec3 rd = REED * (0.8 + 0.3 * gnoise(vec2(dot(wp, riv.dir) / 0.2, dot(wp, vec2(-riv.dir.y, riv.dir.x)) / 0.9), 606u) * aaFade(0.2));
      vec3 bankGrass = mix(GRASS_D, ${lin('#5a6a3a')}, 0.5 + 0.4 * meso) * (0.88 + 0.15 * micro);
      vec3 cc = mix(bankGrass, mud, bank);
      cc = mix(cc, rd, reeds * 0.85);
      g.alb = mix(cc, g.alb, smoothstep(6., 14., e));
      g.h = mix(min(g.h, lv + 0.25 + 1.2 * smoothstep(0., 7., e)), g.h, smoothstep(7., 14., e)) + reeds * 0.9;
      g.wet = max(g.wet, bank * 0.6); g.crop = max(g.crop, reeds);
    }
  }

  for (int i = 0; i < 512; i++) {
    if (i >= uNObb) break;
    vec4 A = texel1D(uSeg, (uObbStart + i) * 3), B = texel1D(uSeg, (uObbStart + i) * 3 + 1);
    vec2 p = wp - A.xy; float cs = cos(B.x), sn = sin(B.x);
    vec2 q = vec2(cs * p.x + sn * p.y, -sn * p.x + cs * p.y);
    vec2 hb = A.zw * 0.5;
    float type = B.y; uint os = uint(B.z * 65535.);
    float wob = 0.35 * gnoise(wp / 3., os);
    vec2 dq = abs(q) - hb; float sd = max(dq.x, dq.y) + (type < 2.5 ? wob : 0.);
    if (sd > 1.5) continue;
    if (type < 0.5) {
      float k = 1. - smoothstep(-0.3, 0.3, sd);
      vec2 j = abs(fract(q / 3.5) - 0.5) * 3.5; float joint = 1. - smoothstep(0.02, 0.06, min(j.x, j.y));
      vec3 cc = CONCRETE * (0.86 + 0.14 * fbm(wp / 5., 2, os) + 0.06 * grain) * (1. - 0.18 * joint * aaFade(0.2));
      cc = mix(cc, MUD * 1.3, 0.25 * smoothstep(0.3, 0.8, fbm(wp / 6., 3, os + 1u)));
      g.alb = mix(g.alb, cc, k); if (k > 0.5) g.mat = 5.; g.crop *= 1. - k; g.h = mix(g.h, hg + 0.05, k);
    } else if (type < 1.5) {
      float k = 1. - smoothstep(-0.3, 0.2, sd);
      vec3 st = worley(wp / 0.09, os);
      vec3 gc = mix(GRAVEL, GRAVEL * 1.18, st.z * aaFade(0.09)) * (0.9 + 0.1 * micro);
      g.alb = mix(g.alb, gc, k); g.crop *= 1. - k; g.h = mix(g.h, hg + 0.03, k);
    } else if (type < 2.5) {
      float k = 1. - smoothstep(-1., 1., sd);
      vec3 fy = mix(CONCRETE * 0.85, MUD * 1.2, smoothstep(0.1, 0.7, fbm(warp(wp / 9., 0.8, os), 3, os + 2u)));
      fy = mix(fy, STRAW * 0.9, 0.3 * smoothstep(0.5, 0.9, fbm(wp / 3., 3, os + 3u)));
      fy *= 0.9 + 0.15 * micro;
      g.alb = mix(g.alb, fy, k); if (k > 0.5) g.mat = 5.; g.crop *= 1. - k; g.h = mix(g.h, hg + 0.05, k);
    } else if (type < 3.5) {
      float k = 1. - smoothstep(-0.2, 0.2, sd);
      if (k <= 0.) continue;
      vec3 lawn = mix(${lin('#617238')}, ${lin('#71803f')}, 0.5 + 0.5 * fbm(wp / 4., 2, os)) * (0.92 + 0.1 * micro);
      lawn *= 0.96 + 0.06 * step(0.5, fract(q.x / 1.1)) * aaFade(1.1);
      float bed = step(0.4, fract(B.z * 7.)) * step(0.35, abs(q.y) / hb.y) * step(q.y * B.w, 0.) * step(abs(q.x), hb.x * 0.6);
      vec3 beds = mix(SOIL_D, YOUNG * 0.9, step(0.5, fract(q.x / 0.6)) * aaFade(0.6));
      vec3 cc = mix(lawn, beds, bed * 0.9);
      float edgeLine = 1. - smoothstep(0.05, 0.15, abs(sd + 0.1));
      cc = mix(cc, ${lin('#4c4535')}, edgeLine * 0.6);
      g.alb = mix(g.alb, cc, k); g.crop = mix(g.crop, 0.2, k); g.h = mix(g.h, hg + 0.05, k);
    } else {
      float k = 1. - smoothstep(-0.2, 0.2, sd);
      if (k <= 0.) continue;
      vec3 cc = mix(${lin('#5c6c38')}, ${lin('#6d7a42')}, 0.5 + 0.5 * fbm(wp / 5., 2, os)) * (0.92 + 0.1 * micro);
      vec2 cell = floor(q / vec2(1.6, 2.4)); vec2 f = fract(q / vec2(1.6, 2.4));
      float stone = step(0.3, hash(ivec2(cell), os + 5u)) * step(0.3, f.x) * step(f.x, 0.62) * step(0.3, f.y) * step(f.y, 0.48);
      stone *= step(abs(q.x), hb.x - 3.) * step(abs(q.y), hb.y - 3.) * step(3., abs(q.x + 12.));
      float path = 1. - smoothstep(0.7, 0.9, abs(q.x + 12.));
      cc = mix(cc, GRAVEL * 1.05, path);
      cc = mix(cc, ${lin('#9a978c')} * (0.85 + 0.3 * hash(ivec2(cell), os + 6u)), stone);
      g.alb = mix(g.alb, cc, k); g.h = mix(g.h, hg + 0.05 + 0.7 * stone, k); g.crop *= 1. - k;
    }
  }
  return g;
}
`;
