// @ts-check
// Ground material shader: the layout (fields, edges, roads, river, rail, lots, yards) to albedo, detail height, material, wetness.
import { lin } from './common.js';

export const LANDUSE = { rough: 0, meadow: 1, pasture: 2, wheat: 3, barley: 4, stubble: 5, ploughed: 6, maize: 7, youngCrop: 8, rapeseed: 9, fallow: 10, forest: 11, orchard: 12, garden: 13, wetMeadow: 14, ley: 15 };

// Uniforms expected: uHeight (R32F height grid), uHN, uHCell, uBlock (R16UI), uRoots, uNodes, uFields, uSeg, uNSeg, uNObb, uObbStart, uPix.
export const GLSL_MATERIAL = `
uniform highp sampler2D uHeight; uniform int uHN; uniform float uHCell;
uniform highp usampler2D uBlock; uniform highp sampler2D uRoots; uniform highp sampler2D uNodes; uniform highp sampler2D uFields;
uniform highp sampler2D uSeg; uniform int uNSeg; uniform int uNObb; uniform int uObbStart;
uniform float uPix; uniform float uSize;

// ---- height grid: Catmull-Rom bicubic (smooth normals; bilinear shows the 2 m grid in the lighting)
float hTex(ivec2 c) { c = clamp(c, ivec2(0), ivec2(uHN - 1)); return texelFetch(uHeight, c, 0).r; }
vec4 cr(float t) { float t2 = t * t, t3 = t2 * t; return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1., -1.5 * t3 + 2. * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2); }
float hGrid(vec2 wp) {
  vec2 g = wp / uHCell; ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  vec4 wx = cr(f.x), wy = cr(f.y); float s = 0.;
  for (int y = -1; y <= 2; y++) { float r = 0.; for (int x = -1; x <= 2; x++) r += wx[x + 1] * hTex(i + ivec2(x, y)); s += wy[y + 1] * r; }
  return s;
}
// ---- field lookup through the block raster and the per-block BSP
vec4 texel1D(highp sampler2D t, int i) { return texelFetch(t, ivec2(i & 1023, i >> 10), 0); }
struct FieldHit { int field; float edgeD; float edgeType; vec2 edgeDir; float track; };
FieldHit fieldAt(vec2 wp) {
  FieldHit r; r.field = -1; r.edgeD = 1e4; r.edgeType = 0.; r.edgeDir = vec2(1, 0); r.track = 0.;
  ivec2 c = ivec2(floor(wp));
  if (c.x < 0 || c.y < 0 || c.x >= int(uSize) || c.y >= int(uSize)) return r;
  int b = int(texelFetch(uBlock, c, 0).r);
  if (b <= 0) return r;
  int n = int(texel1D(uRoots, b).r);
  if (n == -1) return r;
  for (int k = 0; k < 24; k++) {
    if (n < 0) break;
    vec4 a = texel1D(uNodes, n * 2), bb = texel1D(uNodes, n * 2 + 1);
    float s = dot(a.xy, wp) - a.z;
    vec2 dir = vec2(-a.y, a.x);
    float along = dot(dir, wp);
    float sw = s + 0.45 * gnoise(vec2(along / 11., float(n)), 401u) + 0.15 * gnoise(vec2(along / 2.7, float(n)), 402u);
    if (abs(sw) < r.edgeD) { r.edgeD = abs(sw); r.edgeType = a.w; r.edgeDir = dir; r.track = bb.z; }
    n = int(s < 0. ? bb.x : bb.y);
  }
  r.field = -n - 1;
  return r;
}
// ---- per-tile line segments and oriented boxes
struct SegHit { float d; float halfW; float kind; vec2 dir; vec2 closest; float along; float w; float level; int idx; };
SegHit nearestSeg(vec2 wp, int kindMin, int kindMax) {
  SegHit h; h.d = 1e4; h.halfW = 0.; h.kind = -1.; h.dir = vec2(1, 0); h.closest = wp; h.along = 0.; h.w = 0.; h.level = 0.; h.idx = -1;
  float best = 1e9;
  for (int i = 0; i < 4096; i++) {
    if (i >= uNSeg) break;
    vec4 A = texel1D(uSeg, i * 3), B = texel1D(uSeg, i * 3 + 1);
    int kind = int(B.y);
    if (kind < kindMin || kind > kindMax) continue;
    vec2 a = A.xy, e = A.zw - A.xy; float l2 = max(dot(e, e), 1e-6);
    // cheap reject: bounding distance
    vec2 bmin = min(A.xy, A.zw), bmax = max(A.xy, A.zw);
    vec2 dq = max(max(bmin - wp, wp - bmax), 0.);
    if (length(dq) - (kind == 5 ? max(B.z, B.w) * 0.5 : B.x) > best) continue;
    float t = clamp(dot(wp - a, e) / l2, 0., 1.);
    vec2 p = a + e * t; float d = length(wp - p);
    float hw = kind == 5 ? mix(B.z, B.w, t) * 0.5 : B.x;
    if (d - hw < best) {
      best = d - hw;
      h.d = d; h.halfW = hw; h.kind = float(kind); h.dir = e * inversesqrt(l2); h.closest = p; h.along = texel1D(uSeg, i * 3 + 2).x + t * sqrt(l2); h.w = hw * 2.; h.level = B.x; h.idx = i;
    }
  }
  return h;
}

`;
