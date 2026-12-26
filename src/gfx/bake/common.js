// @ts-check
// Shared lighting constants and GLSL used by every bake (terrain, sprites, effects): one sun, one sky, one grade.

const deg = Math.PI / 180;
export const SUN_AZIMUTH = 305;   // compass degrees the sun is in (from the upper left of the map: cartographic convention)
export const SUN_ELEVATION = 47;  // degrees above the horizon (late afternoon; keeps the gunship shadow on screen at Low)
/** Unit vector towards the sun in world axes: x east, y south (down the screen), z up. */
export const SUN = (() => {
  const a = SUN_AZIMUTH * deg, e = SUN_ELEVATION * deg;
  return [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)];
})();
export const SUN_COLOUR = [1.0, 0.9, 0.76];   // ~5,200 K, warm late-afternoon key
export const SUN_INTENSITY = 2.55;
export const SKY_COLOUR = [0.5, 0.6, 0.78];   // cool blue-grey fill
export const SKY_INTENSITY = 0.62;

/** sRGB hex → GLSL vec3 literal of linear values. */
export function lin(hex) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 'vec3(' + c.map((v) => v.toFixed(5)).join(',') + ')';
}
const v3 = (a, k = 1) => 'vec3(' + a.map((x) => (x * k).toFixed(5)).join(',') + ')';

export const GLSL_CONST = `
const float PI = 3.14159265, TAU = 6.2831853;
const vec3 SUN = ${v3(SUN)};
const vec3 SUNC = ${v3(SUN_COLOUR, SUN_INTENSITY)};
const vec3 SKYC = ${v3(SKY_COLOUR, SKY_INTENSITY)};
`;

// Hashes and noise. All noise is gradient noise in about [-1, 1] unless stated.
export const GLSL_NOISE = `
uint pcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float hash(ivec2 c, uint seed) { return float(pcg(uint(c.x + 32768) * 65599u ^ pcg(uint(c.y + 32768) + seed * 7919u))) * (1.0 / 4294967295.0); }
float hash1(float x, uint seed) { return float(pcg(uint(int(floor(x)) + 1000000) ^ (seed * 2654435761u))) * (1.0 / 4294967295.0); }
vec2 hash2(ivec2 c, uint seed) { return vec2(hash(c, seed), hash(c, seed + 101u)); }
float gnoise(vec2 p, uint seed) {
  ivec2 i = ivec2(floor(p)); vec2 f = p - vec2(i); vec2 u = f * f * f * (f * (f * 6. - 15.) + 10.);
  float a0 = hash(i, seed) * TAU, a1 = hash(i + ivec2(1, 0), seed) * TAU, a2 = hash(i + ivec2(0, 1), seed) * TAU, a3 = hash(i + ivec2(1, 1), seed) * TAU;
  float a = dot(vec2(cos(a0), sin(a0)), f), b = dot(vec2(cos(a1), sin(a1)), f - vec2(1, 0));
  float c = dot(vec2(cos(a2), sin(a2)), f - vec2(0, 1)), d = dot(vec2(cos(a3), sin(a3)), f - vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.42;
}
float vnoise(vec2 p, uint seed) {
  ivec2 i = ivec2(floor(p)); vec2 f = p - vec2(i); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash(i, seed), hash(i + ivec2(1, 0), seed), u.x), mix(hash(i + ivec2(0, 1), seed), hash(i + ivec2(1, 1), seed), u.x), u.y);
}
float fbm(vec2 p, int oct, uint seed) {
  float s = 0., a = 0.5, t = 0.;
  for (int k = 0; k < 8; k++) { if (k >= oct) break; s += a * gnoise(p, seed + uint(k) * 31u); t += a; a *= 0.5; p = mat2(1.62, 1.18, -1.18, 1.62) * p; }
  return s / t;
}
// fbm whose octaves fade out below the pixel footprint (fp = metres per pixel, p in metres / scale)
float fbmAA(vec2 p, float scale, int oct, uint seed, float fp) {
  float s = 0., a = 0.5, t = 0., wl = scale;
  vec2 q = p / scale;
  for (int k = 0; k < 8; k++) { if (k >= oct) break; float w = smoothstep(fp * 1.5, fp * 4., wl); s += a * w * gnoise(q, seed + uint(k) * 31u); t += a; a *= 0.5; wl *= 0.5; q = mat2(1.62, 1.18, -1.18, 1.62) * q; }
  return s / t;
}
float ridged(vec2 p, int oct, uint seed) { float s = 0., a = 0.5, t = 0.; for (int k = 0; k < 6; k++) { if (k >= oct) break; s += a * (1. - abs(gnoise(p, seed + uint(k) * 17u))); t += a; a *= 0.5; p *= 2.03; } return s / t; }
vec2 warp(vec2 p, float k, uint seed) { return p + k * vec2(fbm(p + 3.1, 3, seed), fbm(p - 7.4, 3, seed + 9u)); }
// Worley: x = F1, y = F2, z = cell hash
vec3 worley(vec2 p, uint seed) {
  ivec2 i = ivec2(floor(p)); vec2 f = p - vec2(i); float f1 = 9., f2 = 9., id = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = ivec2(x, y); vec2 o = vec2(c) + hash2(i + c, seed) - f; float d = dot(o, o);
    if (d < f1) { f2 = f1; f1 = d; id = hash(i + c, seed + 7u); } else if (d < f2) f2 = d;
  }
  return vec3(sqrt(f1), sqrt(f2), id);
}
`;

// Filmic grade shared by all bakes: exposure, ACES fit, saturation, split toning, a touch of aerial haze. In: linear. Out: display sRGB.
export const GLSL_GRADE = `
vec3 acesFit(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0., 1.); }
vec3 toSRGB(vec3 c) { c = clamp(c, 0., 1.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 gradeLinear(vec3 c) {
  c *= 0.40;                                     // exposure: puts the mean lit-terrain luminance at ~0.38 sRGB (ART.md 6.2)
  c = acesFit(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 0.8);                      // global desaturation
  vec3 warm = vec3(1.035, 1.0, 0.95), cool = vec3(0.96, 0.99, 1.05);
  c *= mix(cool, warm, smoothstep(0.08, 0.5, l)); // split toning: cool shadows, warm highlights
  c = mix(c, vec3(0.62, 0.66, 0.7), 0.025);      // aerial haze
  return c;                                      // display-referred but still linear-encoded
}
vec3 grade(vec3 c) { return toSRGB(gradeLinear(c)); }
`;
