// @ts-check
// Battle effects: volumetric smoke puffs (ray-marched once at load into an atlas, lit by the terrain's sun and sky,
// self-shadowed), particles (smoke, dust, fire, sparks, debris, flashes, ground light), tracers, and decals
// (craters, scorch, hit marks). Smoke also casts shadows: puffs are drawn into the shadow buffer offset by height.
import { program, FULLSCREEN_VS, texture, framebuffer } from './gl.js';
import { GLSL_CONST, GLSL_NOISE, GLSL_GRADE, SUN } from './bake/common.js';
import { MAT } from '../sim/terrain.js';

const VARIANTS = 8, PUFF = 128, EXF = 16, EXV = 4, EXS = 128;
const HDR = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

// ---------------------------------------------------------------- smoke puff bake (top-down, sun-lit, self-shadowed)
const PUFF_FS = HDR + GLSL_CONST + `
out vec4 o;
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm3(vec3 p) { float a = 0.5, s = 0.; for (int i = 0; i < 5; i++) { s += a * n3(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
float seedF;
float density(vec3 p) {
  vec3 q = p + 0.42 * (vec3(fbm3(p * 1.7 + seedF), fbm3(p * 1.7 + seedF + 7.3), fbm3(p * 1.7 + seedF + 13.1)) - 0.5);
  float r = length(q * vec3(1., 1., 1.3));
  float d = 0.78 - r + 0.55 * (fbm3(q * 3.2 + seedF * 1.3) - 0.5) + 0.22 * (fbm3(q * 7.5 + seedF) - 0.5);
  return clamp(d * 4.5, 0., 1.);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  int v = px.x / ${PUFF};
  seedF = float(v) * 3.71 + 1.3;
  vec2 uv = (vec2(px - ivec2(v * ${PUFF}, 0)) + 0.5) / float(${PUFF});
  vec2 xy = (uv * 2. - 1.) * 1.15;                     // x east, y south (row 0 = north)
  vec3 sunD = normalize(SUN);
  float T = 1.; vec3 col = vec3(0.);
  const int N = 40; float dl = 2. / float(N), sigma = 5.5;
  for (int i = 0; i < N; i++) {
    vec3 p = vec3(xy, 1. - (float(i) + 0.5) * dl);
    float d = density(p);
    if (d < 0.01) continue;
    // transmittance towards the sun
    float s = 0.;
    for (int k = 1; k <= 6; k++) s += density(p + sunD * float(k) * 0.16);
    float Ts = exp(-s * 0.16 * sigma);
    float amb = 0.55 + 0.45 * clamp(p.z * 0.5 + 0.5, 0., 1.);
    vec3 L = SUNC * Ts * 0.85 + SKYC * amb * 1.1;
    float a = 1. - exp(-d * sigma * dl);
    col += T * a * L; T *= 1. - a;
    if (T < 0.01) break;
  }
  o = vec4(col, 1. - T);  // premultiplied radiance for albedo 1, and coverage
}`;

// ---------------------------------------------------------------- explosion flipbook bake (top-down, ray-marched)
// ${EXF} frames across x, ${EXV} variants down y. Each frame: a lobed, turbulent fireball that grows, rises and cools
// (blackbody emission) while soot takes over; lit by the shared SUN with self-shadowing. Output: premultiplied linear
// radiance (emission + scattered light) and coverage.
const EXPL_FS = HDR + GLSL_CONST + `
out vec4 o;
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm3(vec3 p) { float a = 0.5, s = 0.; for (int i = 0; i < 4; i++) { s += a * n3(p); p = p * 2.07 + 5.3; a *= 0.5; } return s; }
float sd; float T; vec3 C[5]; float Rr[5];
// density and heat at p (units: the final fireball radius ~1)
vec2 field(vec3 p) {
  float grow = 1. - exp(-T * 7.);
  vec3 q = p + 0.35 * (vec3(fbm3(p * 2.1 + sd), fbm3(p * 2.1 + sd + 4.1), fbm3(p * 2.1 + sd + 9.7)) - 0.5) * (0.6 + T);
  float d = -9.;
  for (int i = 0; i < 5; i++) d = max(d, Rr[i] * (0.3 + 0.7 * grow) - length(q - C[i] * (0.25 + 0.75 * grow) - vec3(0., 0., T * 0.55)));
  d += 0.28 * (fbm3(q * 4.3 + sd * 1.7 - vec3(0., 0., T * 2.)) - 0.5) + 0.12 * (fbm3(q * 9. + sd) - 0.5);
  float dens = clamp(d * 5., 0., 1.) * (1. - 0.55 * smoothstep(0.45, 1., T));
  // heat: hot core early, cooling outward and with time; turbulent hot pockets
  float core = clamp(d * 2.2, 0., 1.);
  // early on the whole ball burns; as it grows the outside cools first and soot rolls over the hot core
  float heat = mix(1., pow(core, 0.7), smoothstep(0.0, 0.2, T)) * (1. - smoothstep(0.06, 0.45, T)) * (0.1 + 1.0 * fbm3(q * 5.5 + sd + T * 3.));
  return vec2(dens, clamp(heat, 0., 1.));
}
vec3 blackbody(float t) {
  return mix(mix(vec3(0.5, 0.04, 0.0), vec3(1.0, 0.28, 0.02), smoothstep(0.0, 0.5, t)), vec3(1.0, 0.72, 0.32), smoothstep(0.5, 1.0, t));
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  int f = px.x / ${EXS}, v = px.y / ${EXS};
  T = float(f) / float(${EXF} - 1);
  sd = float(v) * 5.13 + 2.7;
  for (int i = 0; i < 5; i++) {
    float a = float(i) * 2.399 + sd, e = h3(vec3(sd, float(i), 1.));
    C[i] = i == 0 ? vec3(0.) : vec3(cos(a), sin(a), e - 0.3) * (0.32 + 0.25 * e);
    Rr[i] = i == 0 ? 0.62 : 0.34 + 0.2 * h3(vec3(float(i), sd, 3.));
  }
  vec2 uv = (vec2(px - ivec2(f, v) * ${EXS}) + 0.5) / float(${EXS});
  vec2 xy = (uv * 2. - 1.) * 1.3;
  vec3 sunD = normalize(SUN);
  float Tr = 1.; vec3 col = vec3(0.);
  const int N = 36; float dl = 2.4 / float(N), sigma = 7.;
  // soot albedo: dark brown-grey core
  vec3 alb = vec3(0.085, 0.075, 0.065);
  for (int i = 0; i < N; i++) {
    vec3 p = vec3(xy, 1.5 - (float(i) + 0.5) * dl);
    vec2 fh = field(p);
    if (fh.x < 0.01) continue;
    float s = 0.;
    for (int k = 1; k <= 4; k++) s += field(p + sunD * float(k) * 0.18).x;
    float Ts = exp(-s * 0.18 * sigma);
    float amb = 0.45 + 0.55 * clamp(p.z * 0.4 + 0.5, 0., 1.);
    vec3 L = alb * (SUNC * Ts * 0.9 + SKYC * amb);
    vec3 E = blackbody(fh.y) * pow(fh.y, 1.8) * 9.;
    float a = 1. - exp(-fh.x * sigma * dl);
    col += Tr * a * (L + E); Tr *= 1. - a;
    if (Tr < 0.01) break;
  }
  o = vec4(col, 1. - Tr);
}`;

// ---------------------------------------------------------------- particles (instanced quads)
// per instance: pos.xy, z, size | rot, alpha, mode, variant | colour.rgb, stretch | vel.xy (streaks), heat, pad
const P_VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB; layout(location = 2) in vec4 iC; layout(location = 3) in vec4 iD;
uniform vec2 uCam; uniform float uScale; uniform vec2 uView; uniform vec2 uShadowOff; // per metre of height (shadow pass)
uniform int uPass; // 0 colour, 1 shadow
out vec2 vUv; out float vAlpha; flat out int vMode; out vec3 vCol; out float vHeat; out vec2 vQ;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 q = c * 2. - 1.;
  vec2 pos = iA.xy; float size = iA.w;
  if (uPass == 1) pos += uShadowOff * iA.z;
  int mode = int(iB.z);
  vec2 wp;
  if (mode == 3) { // streak along velocity (sparks, tracers)
    vec2 v = iD.xy; float l = length(v); vec2 dir = l > 1e-4 ? v / l : vec2(1, 0); vec2 nrm = vec2(-dir.y, dir.x);
    wp = pos + dir * q.x * max(iC.w, size) * 0.5 + nrm * q.y * size * 0.5;
  } else {
    float rot = (mode == 0 || mode == 1 || mode == 5) ? 0. : iB.x; // sun-lit puffs keep their lit side to the sun
    float cs = cos(rot), sn = sin(rot);
    wp = pos + vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y) * size * 0.5;
  }
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vUv = vec2((float(int(iB.w)) + c.x) / ${VARIANTS}., c.y);
  vAlpha = iB.y; vMode = mode; vCol = iC.rgb; vHeat = iD.z; vQ = q;
}`;
const P_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_GRADE + `
uniform sampler2D uPuff; uniform sampler2D uExpl; uniform int uPass; uniform float uLumRef;
in vec2 vUv; in float vAlpha; flat in int vMode; in vec3 vCol; in float vHeat; in vec2 vQ; out vec4 o;
vec3 blackbody(float t) { // 0 cold .. 1 white hot, display colours
  return mix(mix(vec3(0.5, 0.06, 0.01), vec3(1.0, 0.35, 0.05), smoothstep(0.0, 0.45, t)), vec3(1.0, 0.85, 0.55), smoothstep(0.45, 1.0, t));
}
void main() {
  if (vMode == 3) { // streak: bright core, soft glow (additive)
    float d = abs(vQ.y), e = 1. - smoothstep(0.6, 1.0, abs(vQ.x));
    float core = exp(-d * d * 18.), glow = exp(-d * d * 3.);
    o = vec4(vCol * (core * 1.4 + glow * 0.35) * e * vAlpha, 0.); return;
  }
  if (vMode == 4) { // round soft glow / flash (additive)
    float r = length(vQ); float g = exp(-r * r * 4.) * (1. - smoothstep(0.8, 1., r));
    o = vec4(vCol * g * vAlpha, 0.); return;
  }
  if (vMode == 5) { // explosion flipbook: vHeat = frame position (0..1); two frames blended; premultiplied output
    float fr = clamp(vHeat, 0., 0.999) * float(${EXF} - 1), f0 = floor(fr), k = fr - f0;
    vec2 cu = vQ * 0.5 + 0.5; float row = (vCol.r + cu.y) / float(${EXV});
    vec4 a0 = texture(uExpl, vec2((f0 + cu.x) / float(${EXF}), row)), a1 = texture(uExpl, vec2((min(f0 + 1., float(${EXF} - 1)) + cu.x) / float(${EXF}), row));
    vec4 t = mix(a0, a1, k); float a = t.a * vAlpha;
    if (uPass == 1) { o = vec4(0., a, 0., 0.); return; }
    vec3 c = toSRGB(gradeLinear(t.rgb / max(t.a, 1e-3)));
    o = vec4(c * a, a); return;
  }
  // smoke and dust: cross-fade from one baked variant to the next over the puff's life (billowing, not a frozen sprite)
  vec4 t = mix(texture(uPuff, vUv), texture(uPuff, vec2(fract(vUv.x + 1. / ${VARIANTS}.), vUv.y)), clamp(vHeat, 0., 1.) * float(vMode == 0 || vMode == 1));
  float a = t.a * vAlpha;
  if (uPass == 1) { o = vec4(0., a, 0., 0.); return; }
  if (vMode == 2) { // fire: turbulent flame cells (noise advected by the particle's own clock), blackbody colour, additive
    float heat = vHeat - floor(vHeat); // vHeat = heat + floor(seed * 8)
    float sd = floor(vHeat) * 1.7;
    vec2 q = vQ * 1.6 + vec2(sd, sd * 0.37) + vec2(0., heat * 1.4);
    float n = 0.5 + 0.5 * fbm(q, 4, 7u);
    float r = length(vQ);
    float m = smoothstep(0.42, 0.75, n + 0.45 * (1. - r) - 0.25) * (1. - smoothstep(0.7, 1., r));
    float core = smoothstep(0.62, 0.9, n + 0.5 * (1. - r) - 0.2);
    o = vec4(blackbody(heat * (0.55 + 0.45 * core)) * m * vAlpha * 1.1, 0.); return;
  }
  vec3 L = t.rgb / max(t.a, 1e-3);           // light at the puff surface (albedo 1)
  if (vMode == 1) { // dust: the ground's own display colour, shaded by the puff's lighting
    float sh = clamp(dot(L, vec3(0.2126, 0.7152, 0.0722)) / uLumRef, 0.45, 1.25);
    o = vec4(clamp(vCol * 1.12 * sh + 0.03, 0., 1.), a); return;
  }
  o = vec4(toSRGB(gradeLinear(L * vCol)), a); // smoke: linear albedo x light, graded like the terrain
}`;

// ---------------------------------------------------------------- decals (craters, scorch, hit marks)
// per instance: pos.xy, radius, rot | type, seed, alpha, pad
const D_VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB;
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec2 vQ; flat out vec4 vB;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1), q = c * 2. - 1.;
  float ext = iB.x == 0. ? 1.6 : 1.0;          // craters draw their ejecta beyond the rim
  float cs = cos(iA.w), sn = sin(iA.w);
  vec2 wp = iA.xy + vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y) * iA.z * ext;
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vQ = q * ext; vB = iB;
}`;
const D_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_GRADE + `
in vec2 vQ; flat in vec4 vB; out vec4 o;
float f01(vec2 p, int o, uint s) { return clamp(0.5 + 0.5 * fbm(p, o, s), 0., 1.); } // fbm is signed
void main() {
  int type = int(vB.x); uint sd = uint(vB.y * 65535.); float alpha = vB.z;
  float ang = atan(vQ.y, vQ.x);
  float wob = 0.12 * (f01(vec2(cos(ang), sin(ang)) * 1.7 + vB.y * 31., 3, sd) - 0.5);
  float r = length(vQ) * (1. + wob);
  if (type == 0) { // crater: bowl, raised rim, ejecta rays; lit by the sun
    float h, dh;
    if (r < 1.) { h = -0.55 * (1. - r * r) + 0.25 * smoothstep(0.6, 1., r); dh = 1.1 * r + 0.25 * 2.5 * (r > 0.6 ? (1. - r) : 0.); }
    else { h = 0.25 * exp(-(r - 1.) * 5.); dh = -1.25 * exp(-(r - 1.) * 5.); }
    vec2 g = r > 1e-3 ? vQ / length(vQ) * dh : vec2(0.);
    vec3 n = normalize(vec3(-g * 0.9, 1.));
    vec3 sunL = normalize(SUN);
    float lit = max(dot(n, sunL), 0.) / max(sunL.z, 0.2);
    vec3 soil = vec3(0.05, 0.038, 0.026) * (0.8 + 0.4 * f01(vQ * 3. + vB.y * 9., 3, sd + 3u));
    vec3 c = soil * (SUNC * sunL.z * lit + SKYC * 0.9) * (r < 0.75 ? 0.7 : 1.);
    float rays = smoothstep(0.55, 0.85, f01(vec2(ang * 3.0, r * 0.8) + vB.y * 5., 3, sd + 7u));
    float a = r < 1.05 ? 0.62 + 0.2 * (1. - smoothstep(0.0, 0.9, r)) : clamp((1.6 - r) / 0.6, 0., 1.) * (0.2 + 0.45 * rays);
    a *= 0.85 + 0.15 * f01(vQ * 6. + vB.y * 3., 3, sd + 5u);
    a *= smoothstep(1.62, 1.45, length(vQ));
    o = vec4(toSRGB(gradeLinear(c)), a * alpha); return;
  }
  if (type == 1) { // scorch: irregular dark blotch, soot streaks
    float n = f01(vQ * 2.2 + vB.y * 17., 4, sd);
    float a = smoothstep(1.0, 0.35, r + (n - 0.5) * 0.7) * (0.55 + 0.35 * n);
    o = vec4(vec3(0.045, 0.04, 0.035), a * alpha); return;
  }
  if (type == 3) { // blood: a small irregular dark-red patch with splashes, soaked into the grass
    float n = f01(vQ * 3.1 + vB.y * 13., 4, sd);
    float pool = smoothstep(0.75, 0.45, r + (n - 0.5) * 0.6);
    float sp = step(0.8, f01(vQ * 9. + vB.y * 5., 2, sd + 11u)) * smoothstep(1., 0.6, r);
    vec3 c = mix(vec3(0.40, 0.05, 0.035), vec3(0.24, 0.025, 0.02), n);
    o = vec4(c, max(pool * (0.75 + 0.2 * n), sp * 0.7) * alpha); return;
  }
  // hit mark: small dark spot with a lighter thrown-soil ring
  float a = smoothstep(1., 0.5, r);
  vec3 c = mix(vec3(0.07, 0.06, 0.05), vec3(0.16, 0.13, 0.1), smoothstep(0.35, 0.8, r));
  o = vec4(c, a * alpha * 0.8);
}`;

const rand = (r, a, b) => a + (b - a) * r.next();

export class Effects {
  /** @param {WebGL2RenderingContext} gl @param {{next:()=>number}} rng  (looks only) */
  constructor(gl, rng) {
    this.gl = gl; this.rng = rng;
    this.pPuff = program(gl, FULLSCREEN_VS, PUFF_FS, 'puff-bake');
    this.pPart = program(gl, P_VS, P_FS, 'particles');
    this.pDecal = program(gl, D_VS, D_FS, 'decals');
    this.pExpl = program(gl, FULLSCREEN_VS, EXPL_FS, 'explosion-bake');
    this.particles = [];   // {x,y,z,vx,vy,vz,size,grow,rot,vrot,life,age,mode,variant,col,alpha0,heat,drag,rise}
    this.decals = [];      // {x,y,r,rot,type,seed,alpha}
    this.marks = []; this.maxMarks = 1500;
    this.emitters = [];    // {x,y,kind,until,acc}
    this.lumRef = 1;
    this.colourAt = null;  // (x, y) -> [r, g, b] display colour (0..1)
    this.bakePuffs(); this.bakeExplosions();
    this.pBuf = gl.createBuffer(); this.dBuf = gl.createBuffer();
    this.pData = new Float32Array(16 * 4000); this.dData = new Float32Array(8 * 4000);
    this.vaoP = gl.createVertexArray(); gl.bindVertexArray(this.vaoP); gl.bindBuffer(gl.ARRAY_BUFFER, this.pBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.pData.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 4; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, i * 16); gl.vertexAttribDivisor(i, 1); }
    this.vaoD = gl.createVertexArray(); gl.bindVertexArray(this.vaoD); gl.bindBuffer(gl.ARRAY_BUFFER, this.dBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.dData.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
    const k = 1 / Math.tan(Math.asin(SUN[2])), l = Math.hypot(SUN[0], SUN[1]);
    this.shadowOff = [-SUN[0] / l * k, -SUN[1] / l * k];
  }
  bakePuffs() {
    const gl = this.gl;
    this.puffTex = texture(gl, { w: PUFF * VARIANTS, h: PUFF, ifmt: gl.RGBA16F, fmt: gl.RGBA, type: gl.HALF_FLOAT, filter: gl.LINEAR });
    const fb = framebuffer(gl, [this.puffTex]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, PUFF * VARIANTS, PUFF);
    gl.useProgram(this.pPuff); gl.disable(gl.BLEND); gl.drawArrays(gl.TRIANGLES, 0, 3);
    // reference brightness (for dust shading): the light on a fully lit, unshadowed top surface
    const px = new Float32Array(4); gl.readPixels(Math.floor(PUFF * 0.35), Math.floor(PUFF * 0.35), 1, 1, gl.RGBA, gl.FLOAT, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D, this.puffTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_2D);
    const L = px[3] > 0.05 ? (0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]) / px[3] : 2;
    this.lumRef = Math.max(0.5, L);
  }
  /** The explosion flipbook atlas: ${EXF} frames x ${EXV} variants, ray-marched once at load. */
  bakeExplosions() {
    const gl = this.gl, t0 = performance.now();
    this.explTex = texture(gl, { w: EXS * EXF, h: EXS * EXV, ifmt: gl.RGBA16F, fmt: gl.RGBA, type: gl.HALF_FLOAT, filter: gl.LINEAR });
    const fb = framebuffer(gl, [this.explTex]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, EXS * EXF, EXS * EXV);
    gl.useProgram(this.pExpl); gl.disable(gl.BLEND); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D, this.explTex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.explMs = performance.now() - t0;
  }
  // ------------------------------------------------------------ spawning
  add(p) { if (this.particles.length < 3800) this.particles.push(Object.assign({ seed: this.rng.next(), z: 0, vx: 0, vy: 0, vz: 0, grow: 0, rot: this.rng.next() * 6.283, vrot: 0, age: 0, variant: (this.rng.next() * VARIANTS) | 0, alpha0: 1, heat: 0, drag: 0, rise: 0, fadeIn: 0.08, stretch: 0, wind: 0 }, p)); }
  groundCol(x, y) { return this.colourAt ? this.colourAt(x, y) : [0.35, 0.33, 0.25]; }
  decal(x, y, r, type, alpha = 1) {
    const d = { x, y, r, rot: this.rng.next() * 6.283, type, seed: this.rng.next(), alpha };
    if (type === 2) { this.marks.push(d); if (this.marks.length > this.maxMarks) this.marks.shift(); } else this.decals.push(d);
  }
  /** Turn simulation events into effects. */
  consume(events, world, listener) {
    const r = this.rng;
    for (const e of events) {
      if (e.t === 'animal') { this.decal(e.x + rand(r, -0.5, 0.5), e.y + rand(r, -0.5, 0.5), e.kind ? 1.2 : 1.9, 3, 0.95); continue; }
      if (e.t === 'killed') { this.decal(e.x + rand(r, -0.3, 0.3), e.y + rand(r, -0.3, 0.3), rand(r, 0.5, 0.8), 3, 0.9); continue; }
      if (e.t === 'launch') {
        for (let i = 0; i < 8; i++) { const a = r.next() * 6.283, s = rand(r, 1, 4); this.add({ x: e.x, y: e.y, z: 1, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: rand(r, 1.2, 2), grow: 2.5, life: rand(r, 2, 4), mode: 0, col: [0.62, 0.6, 0.57], alpha0: 0.7, rise: 1, wind: 1, drag: 1 }); }
        this.add({ x: e.x, y: e.y, z: e.z, size: 5, life: 0.12, mode: 4, col: [1, 0.8, 0.5], alpha0: 1.4 });
        continue;
      }
      if (e.t === 'rocket' || e.t === 'plaunch') { // our launches: a flash and a puff of motor smoke at the pod
        const big = e.t === 'plaunch';
        this.add({ x: e.x + e.dir[0] * 1.5, y: e.y + e.dir[1] * 1.5, z: e.z, size: big ? 4 : 3, life: 0.08, mode: 4, col: [1, 0.82, 0.55], alpha0: 1.4 });
        for (let i = 0; i < (big ? 6 : 3); i++) this.add({ x: e.x - e.dir[0] * rand(r, 1, 4), y: e.y - e.dir[1] * rand(r, 1, 4), z: e.z, vx: -e.dir[0] * rand(r, 4, 10) + rand(r, -2, 2), vy: -e.dir[1] * rand(r, 4, 10) + rand(r, -2, 2), size: rand(r, 1, 1.8), grow: 2.5, life: rand(r, 1.5, 3), mode: 0, col: [0.8, 0.79, 0.77], alpha0: 0.5, drag: 1.5, wind: 1 });
        continue;
      }
      if (e.t === 'flechette') { // darts beating the ground: a long ellipse of small dust spurts
        const [dx, dy] = e.dir;
        this.add({ x: e.bx, y: e.by, z: e.bz, size: 3, life: 0.06, mode: 4, col: [1, 0.85, 0.6], alpha0: 1.2 });
        for (let i = 0; i < 70; i++) { const a = rand(r, -1, 1) * e.L / 2, b = rand(r, -1, 1) * e.W / 2 * Math.sqrt(1 - (2 * a / e.L) ** 2), x = e.x + dx * a - dy * b, y = e.y + dy * a + dx * b; this.add({ x, y, z: 0.4, size: rand(r, 0.4, 0.8), grow: 1.5, life: rand(r, 0.8, 1.6), mode: 1, col: this.groundCol(x, y), alpha0: 0.7, rise: 0.5, wind: 0.5, fadeIn: rand(r, 0, 0.15) }); }
        continue;
      }
      if (e.t === 'smoke') { for (let i = 0; i < 6; i++) { const a = r.next() * 6.283, s = rand(r, 1, 4); this.add({ x: e.x, y: e.y, z: 1, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: rand(r, 2, 3), grow: 2.5, life: rand(r, 4, 7), mode: 0, col: [0.86, 0.86, 0.84], alpha0: 0.8, rise: 1, wind: 1, drag: 0.6 }); } continue; }
      if (e.t === 'collapse') { this.collapse(e); continue; }
      if (e.t === 'mine') { this.add({ x: e.x, y: e.y, z: 0.3, size: 0.8, grow: 2, life: 0.8, mode: 1, col: this.groundCol(e.x, e.y), alpha0: 0.6 }); continue; }
      if (e.t === 'cm') {
        for (let i = 0; i < 14; i++) { const a = r.next() * 6.283, s = rand(r, 2, 8); this.add({ x: e.x, y: e.y, z: e.z, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: rand(r, -2, 1), size: rand(r, 0.8, 1.6), grow: 3, life: rand(r, 2.5, 4), mode: 0, col: [0.68, 0.68, 0.7], alpha0: 0.35, drag: 1.5, wind: 1 }); }
        continue;
      }
      if (e.t === 'fire' && e.calibre) { // ground units' weapons: flash and blast dust scaled by calibre
        const c = e.calibre, fl = c >= 100 ? 6 : c >= 20 ? 2.2 : 0.9;
        this.add({ x: e.x + e.dir[0] * 1.5, y: e.y + e.dir[1] * 1.5, z: e.z, size: fl, life: c >= 100 ? 0.09 : 0.04, mode: 4, col: [1.0, 0.75, 0.4], alpha0: 1.3 });
        if (c >= 20) this.add({ x: e.x + e.dir[0] * 3, y: e.y + e.dir[1] * 3, z: e.z, size: c >= 100 ? 3 : 1.1, grow: c >= 100 ? 6 : 2.5, life: c >= 100 ? 2.5 : 0.7, mode: 0, col: [0.55, 0.53, 0.5], alpha0: c >= 100 ? 0.6 : 0.3, vx: e.dir[0] * 5, vy: e.dir[1] * 5, wind: 0.5 });
        if (c >= 100) for (let i = 0; i < 6; i++) { const a = r.next() * 6.283; this.add({ x: e.x + Math.cos(a) * 2, y: e.y + Math.sin(a) * 2, z: 0.5, vx: Math.cos(a) * 6, vy: Math.sin(a) * 6, size: 2, grow: 3, life: rand(r, 1.5, 2.5), mode: 1, col: this.groundCol(e.x, e.y), alpha0: 0.6, drag: 2 }); }
        continue;
      }
      if (e.t === 'fire') {
        this.add({ x: e.x + e.dir[0] * 1.2, y: e.y + e.dir[1] * 1.2, z: e.z, size: 2.0, life: 0.05, mode: 4, col: [1.0, 0.75, 0.4], alpha0: 1.3 });
        this.add({ x: e.x + e.dir[0] * 2.2, y: e.y + e.dir[1] * 2.2, z: e.z, vx: e.dir[0], vy: e.dir[1], size: 0.7, life: 0.04, mode: 3, col: [1.0, 0.8, 0.45], stretch: 2.6 });
        this.add({ x: e.x + e.dir[0] * 2, y: e.y + e.dir[1] * 2, z: e.z, size: 0.9, grow: 3.5, life: 0.5, mode: 0, col: [0.5, 0.5, 0.48], alpha0: 0.35, vx: e.dir[0] * 6, vy: e.dir[1] * 6 });
      } else if (e.t === 'impact') this.impact(e, world);
      else if (e.t === 'explode') this.explosion(e.x, e.y, e.size, e.fuel, e.air);
      else if (e.t === 'cookoff') this.emitters.push({ x: e.x, y: e.y, kind: 'pops', until: world.time + 6, acc: 0, unit: e.unit });
    }
  }
  impact(e, world) {
    const r = this.rng, x = e.x, y = e.y, z = e.z;
    // HE detonation flash
    this.add({ x, y, z, size: e.mat === 'metal' ? 3.2 : 2.4, life: 0.07, mode: 4, col: [1.0, 0.7, 0.35], alpha0: 1.2 });
    if (e.mat === 'water') {
      for (let i = 0; i < 3; i++) this.add({ x: x + rand(r, -0.6, 0.6), y: y + rand(r, -0.6, 0.6), z: z + 1, size: rand(r, 1.0, 1.8), grow: 2.2, life: rand(r, 0.8, 1.3), mode: 0, col: [0.75, 0.78, 0.8], alpha0: 0.75, rise: 1 });
      return;
    }
    if (e.mat === 'metal') {
      const n = e.pen ? 6 : 10;
      for (let i = 0; i < n; i++) { const a = r.next() * 6.283, s = rand(r, 15, 45); this.add({ x, y, z, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: 0.12, life: rand(r, 0.12, 0.3), mode: 3, col: [1.0, 0.72, 0.38], stretch: 1, drag: 4 }); }
      this.add({ x, y, z: z + 0.5, size: 1.0, grow: 3, life: rand(r, 1.2, 2.0), mode: 0, col: [0.18, 0.17, 0.16], alpha0: 0.6, rise: 1.5 });
      return;
    }
    const tree = e.mat === 'tree', bld = e.mat === 'building';
    const gc = this.groundCol(x, y);
    const col = tree ? [gc[0] * 0.9 + 0.08, gc[1] * 0.9 + 0.07, gc[2] * 0.8 + 0.04] : bld ? [0.55, 0.53, 0.5] : gc;
    const n = 2 + (r.next() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) this.add({ x: x + rand(r, -0.7, 0.7), y: y + rand(r, -0.7, 0.7), z: z + 0.6, size: rand(r, 1.3, 2.2), grow: rand(r, 1.4, 2.4), life: rand(r, 1.6, 2.8), mode: 1, col, alpha0: tree ? 0.55 : 0.8, rise: 0.8, wind: 0.6 });
    for (let i = 0; i < 4; i++) { const a = r.next() * 6.283, s = rand(r, 3, 9); this.add({ x, y, z, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: rand(r, 4, 9), size: rand(r, 0.18, 0.35), life: rand(r, 0.5, 0.9), mode: 1, col: [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55], alpha0: 1, gravity: true, fadeIn: 0 }); }
    if (!tree) this.decal(x, y, rand(r, 0.35, 0.6), 2, 0.9);
  }
  /** A building comes down (dust rolls out of the footprint, a few tiles fly) or a bridge's spans drop (spray, dust). */
  collapse(e) {
    const r = this.rng, bridge = e.kind === 'bridge';
    const ca = Math.cos(bridge ? e.ang : e.rot), sa = Math.sin(bridge ? e.ang : e.rot), L = bridge ? e.len * 0.42 : e.w, W = bridge ? e.w : e.h;
    const n = bridge ? 26 : Math.min(40, 14 + Math.round(e.w * e.h / 10));
    for (let i = 0; i < n; i++) {
      const u = (r.next() - 0.5) * L, v = (r.next() - 0.5) * W, x = e.x + ca * u - sa * v, y = e.y + sa * u + ca * v;
      const a = Math.atan2(y - e.y, x - e.x) + rand(r, -0.5, 0.5), s = rand(r, 1.5, 5);
      const water = bridge && r.next() < 0.5;
      this.add({ x, y, z: rand(r, 0.5, 3), vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: water ? rand(r, 4, 9) : rand(r, 0.5, 2), size: rand(r, 2.5, 4.5), grow: water ? 3 : 4.5,
        life: water ? rand(r, 1.2, 2.2) : rand(r, 5, 10), mode: water ? 1 : 0, col: water ? [0.78, 0.8, 0.8] : [0.47, 0.44, 0.39], alpha0: water ? 0.5 : 0.7, drag: 1.2, rise: water ? 0 : 0.6, wind: 0.8, delay: r.next() * 0.6, fadeIn: 0.15 });
    }
    for (let i = 0; i < (bridge ? 10 : 14); i++) { // chunks thrown out
      const a = r.next() * 6.283, s = rand(r, 3, 9);
      this.add({ x: e.x, y: e.y, z: 2, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: rand(r, 3, 8), size: rand(r, 0.25, 0.5), life: rand(r, 0.8, 1.6), mode: 1, col: [0.2, 0.18, 0.16], alpha0: 1, gravity: true, fadeIn: 0, vrot: rand(r, -8, 8) });
    }
  }
  explosion(x, y, size = 1, fuel = false, air = false) {
    const r = this.rng, s = size, sq = Math.sqrt(size);
    // the flash and the light it throws on the ground
    this.add({ x, y, z: 2, size: 14 * s, life: 0.1, mode: 4, col: [1.0, 0.8, 0.55], alpha0: 1.8 });
    this.add({ x, y, z: 0, size: 46 * s, life: 0.55, mode: 4, col: [1.0, 0.5, 0.18], alpha0: 0.55 });
    // the fireball: a main flipbook and offset lobes starting a moment later (never symmetric)
    const life = (fuel ? 3.6 : 2.6) * Math.pow(s, 0.35);
    this.add({ x, y, z: 2, size: (fuel ? 20 : 15) * s, grow: 1.5 * s, life, mode: 5, variant: (r.next() * EXV) | 0, alpha0: 1, rise: 2, wind: 0.6, fadeIn: 0.03 });
    const lobes = fuel ? 3 : 1 + (r.next() < 0.6 ? 1 : 0);
    for (let i = 0; i < lobes; i++) { const a = r.next() * 6.283, d = rand(r, 2, 4.5) * sq; this.add({ x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, z: 3, vx: Math.cos(a) * 2, vy: Math.sin(a) * 2, size: rand(r, 8, 12) * s, grow: s, life: life * rand(r, 0.7, 0.95), mode: 5, variant: (r.next() * EXV) | 0, alpha0: 0.95, rise: 3, wind: 0.7, fadeIn: 0.05, delay: rand(r, 0.03, 0.15) }); }
    // the smoke that the fireball leaves: dark at the base, rising and spreading, taking over as the fire dies
    for (let i = 0; i < 10; i++) { const a = r.next() * 6.283, v = rand(r, 0.5, 3) * s; this.add({ x: x + Math.cos(a) * 2 * sq, y: y + Math.sin(a) * 2 * sq, z: 3, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: rand(r, 4, 6.5) * s, grow: rand(r, 1.2, 2.2) * s, life: rand(r, 8, 14), mode: 0, col: fuel ? [0.04, 0.036, 0.032] : [0.08, 0.075, 0.07], col1: fuel ? [0.13, 0.12, 0.11] : [0.26, 0.25, 0.235], alpha0: 0.85, drag: 0.6, rise: rand(r, 2.5, 4), wind: 1, fadeIn: 0.6, delay: rand(r, 0.5, 1.4) }); }
    // sparks and fragments
    for (let i = 0; i < 24; i++) { const a = r.next() * 6.283, v = rand(r, 15, 55); this.add({ x, y, z: 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: 0.2, life: rand(r, 0.2, 0.6), mode: 3, col: [1.0, 0.6, 0.25], stretch: 1, drag: 2 }); }
    // debris: dark chunks on ballistic arcs; the bigger ones burn and trail smoke
    if (!air) for (let i = 0; i < 12 + 6 * s; i++) { const a = r.next() * 6.283, v = rand(r, 4, 16) * sq, big = i < 2 * s && r.next() < 0.7; this.add({ x, y, z: 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: rand(r, 6, big ? 22 : 15), size: big ? rand(r, 0.6, 1.0) : rand(r, 0.25, 0.55), life: rand(r, 1.2, 2.4), mode: 1, col: [0.06, 0.055, 0.05], alpha0: 1, gravity: true, fadeIn: 0, trail: big ? 1 : 0, vrot: rand(r, -8, 8) }); }
    if (!air) for (let i = 0; i < 8; i++) { const a = r.next() * 6.283, v = rand(r, 3, 9) * sq; this.add({ x, y, z: 0.6, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: rand(r, 2, 3.5) * sq, grow: 2.5 * sq, life: rand(r, 1.5, 3), mode: 1, col: this.groundCol(x, y), alpha0: 0.7, drag: 2.2, wind: 0.6 }); }
    if (!air) { this.decal(x, y, rand(r, 2.2, 3.2) * size, 0); this.decal(x + rand(r, -1, 1), y + rand(r, -1, 1), rand(r, 6, 9) * size, 1, 0.85); }
  }
  // ------------------------------------------------------------ per frame
  /** Emit from burning units and wrecks; move particles. */
  update(dt, world) {
    const r = this.rng, W = world.wind;
    // missiles: motor glow while boosting, a white smoke trail that lingers; flares: hot white points with thin trails
    // our rockets: motor glow and a short white trail while burning, a thin trail after; missiles: a steady trail
    for (const p of world.projectiles) {
      if (!p.rocket) continue;
      const burn = p.t < 0.6;
      p._fx = (p._fx || 0) + dt;
      while (p._fx > 0.025) { p._fx -= 0.025; this.add({ x: p.x + rand(r, -0.2, 0.2), y: p.y + rand(r, -0.2, 0.2), z: p.z, size: burn ? 0.8 : 0.45, grow: 1.4, life: rand(r, burn ? 1.5 : 0.8, burn ? 2.5 : 1.4), mode: 0, col: [0.82, 0.81, 0.79], alpha0: burn ? 0.5 : 0.18, wind: 1, drag: 0.5, fadeIn: 0.02 }); }
      if (burn) this.add({ x: p.x, y: p.y, z: p.z, size: 1.4, life: 0.03, mode: 4, col: [1.0, 0.82, 0.55], alpha0: 1.5 });
    }
    if (world.arm) {
      for (const m of world.arm.atgms) {
        m._fx = (m._fx || 0) + dt;
        while (m._fx > 0.03) { m._fx -= 0.03; this.add({ x: m.x, y: m.y, z: m.z, size: 0.6, grow: 1.4, life: rand(r, 2, 3.5), mode: 0, col: [0.8, 0.79, 0.77], alpha0: 0.35, wind: 1, drag: 0.5, fadeIn: 0.02 }); }
        this.add({ x: m.x, y: m.y, z: m.z, size: 1.2, life: 0.03, mode: 4, col: [1.0, 0.85, 0.6], alpha0: 1.3 });
      }
      // smoke screens: big soft white-grey puffs filling each cloud while it lasts
      for (const s of world.arm.smokes) {
        s._fx = (s._fx || 0) + dt * s.dens;
        while (s._fx > 0.12) { s._fx -= 0.12; const a = r.next() * 6.283, d = Math.sqrt(r.next()) * s.r * 0.8; this.add({ x: s.x + Math.cos(a) * d, y: s.y + Math.sin(a) * d, z: rand(r, 1, s.h * 0.6), size: rand(r, 5, 8), grow: rand(r, 0.8, 1.5), life: rand(r, 5, 8), mode: 0, col: s.col || [0.8, 0.8, 0.78], col1: s.col ? s.col.map((c) => c * 0.85) : [0.7, 0.7, 0.69], alpha0: s.mark ? 0.7 : 0.55, rise: 0.6, wind: 1, drag: 0.3, fadeIn: 0.8 }); }
      }
      for (const f of world.arm.illums) this.add({ x: f.x, y: f.y, z: f.z, size: 3, life: 0.03, mode: 4, col: [1, 0.97, 0.9], alpha0: 1.6 });
    }
    if (world.missiles) {
      for (const m of world.missiles.list) {
        m._fx = (m._fx || 0) + dt;
        const boost = m.t < 2.4;
        while (m._fx > 0.02) {
          m._fx -= 0.02;
          this.add({ x: m.x + rand(r, -0.2, 0.2), y: m.y + rand(r, -0.2, 0.2), z: m.z, size: boost ? 0.9 : 0.6, grow: 1.6, life: rand(r, 3, 5), mode: 0, col: [0.78, 0.77, 0.75], alpha0: boost ? 0.55 : 0.25, wind: 1, drag: 0.5, fadeIn: 0.02 });
        }
        if (boost) this.add({ x: m.x, y: m.y, z: m.z, size: 1.6, life: 0.03, mode: 4, col: [1.0, 0.8, 0.55], alpha0: 1.5 });
      }
      for (const f of world.missiles.flares) {
        this.add({ x: f.x, y: f.y, z: f.z, size: 2.2, life: 0.03, mode: 4, col: [1.0, 0.95, 0.85], alpha0: 1.6 });
        if (r.next() < 0.5) this.add({ x: f.x, y: f.y, z: f.z, size: 0.5, grow: 1.5, life: rand(r, 1.5, 2.5), mode: 0, col: [0.85, 0.85, 0.83], alpha0: 0.3, wind: 1 });
      }
    }
    for (const u of world.units) {
      const d = u.dmg, wreck = u.wreck;
      let fire = 0, smoke = 0;
      if (wreck) { const age = world.time - wreck.t, left = wreck.burn - age; if (left > 0) { fire = Math.min(1, left / 20) * (age < 30 ? 1 : 0.6); smoke = Math.min(1, left / 25) * (age < 40 ? 1 : 0.7); } else smoke = Math.max(0, 1 - (age - wreck.burn) / 60) * 0.25; }
      else if (d.burning > 0) { fire = 0.5; smoke = 0.6; }
      else if (d.mobility && d.hp.engine !== undefined && d.hp.engine <= 0) smoke = 0.2;
      if (!fire && !smoke) continue;
      u._fxAcc = (u._fxAcc || 0) + dt;
      const black = u.kind === 'truck' || (wreck && wreck.cause === 'fire');
      const tp = u.wreck && u.wreck.turretToss;
      while (u._fxAcc > 0.06) {
        u._fxAcc -= 0.06;
        // smoke: dense and near-black where it leaves the fire, spreading and turning brown-grey as it rises and cools
        if (smoke && r.next() < smoke * 0.5) {
          const base = black ? [0.03, 0.028, 0.026] : [0.07, 0.066, 0.06], top = black ? [0.16, 0.15, 0.135] : [0.3, 0.29, 0.27];
          this.add({ x: u.x + rand(r, -1, 1), y: u.y + rand(r, -1, 1), z: 2, size: rand(r, 1.8, 2.8), grow: rand(r, 2.2, 3.4), life: rand(r, 12, 20), mode: 0, col: base, col1: top, alpha0: rand(r, 0.7, 0.9), rise: rand(r, 3.5, 5), vx: rand(r, -0.4, 0.4), vy: rand(r, -0.4, 0.4), drag: 0.1, wind: 1, vrot: rand(r, -0.3, 0.3), fadeIn: 0.4 });
        }
        // flames: many small, short-lived tongues that cool from yellow-white to dark red
        if (fire) for (let k = 0; k < 2; k++) if (r.next() < fire) {
          const a = r.next() * 6.283, rr = Math.sqrt(r.next()) * 1.6;
          this.add({ x: u.x + Math.cos(a) * rr, y: u.y + Math.sin(a) * rr * 0.7, z: 1.2, size: rand(r, 0.7, 1.6), grow: rand(r, 0.8, 1.6), life: rand(r, 0.25, 0.55), mode: 2, heat: rand(r, 0.7, 1), alpha0: fire, rise: 3, wind: 0.7, fadeIn: 0.04 });
        }
        // embers drifting up and downwind
        if (fire && r.next() < 0.05 * fire) this.add({ x: u.x + rand(r, -1, 1), y: u.y + rand(r, -1, 1), z: 2, vx: rand(r, -1.5, 1.5), vy: rand(r, -1.5, 1.5), size: 0.09, life: rand(r, 0.8, 1.8), mode: 3, col: [1.0, 0.45, 0.12], wind: 1, rise: 4, drag: 0.5 });
      }
      if (fire) { const fl = 0.75 + 0.25 * Math.sin(world.time * 23 + u.id) * Math.sin(world.time * 7.1 + u.id * 3); u._glow = { x: u.x, y: u.y, a: fire * fl }; } else u._glow = null;
      if (tp && !u._tossDecal) { u._tossDecal = true; this.decal(u.x + tp.dx, u.y + tp.dy, 2.2, 1, 0.7); }
    }
    for (const em of this.emitters) {
      if (world.time > em.until) continue;
      em.acc += dt;
      if (em.acc > 0.25 && r.next() < 0.35) { em.acc = 0; this.add({ x: em.x, y: em.y, z: 2, size: rand(r, 6, 12), life: 0.12, mode: 4, col: [1.0, 0.7, 0.35], alpha0: 1.2 }); for (let i = 0; i < 8; i++) { const a = r.next() * 6.283, s = rand(r, 10, 35); this.add({ x: em.x, y: em.y, z: 2, vx: Math.cos(a) * s, vy: Math.sin(a) * s, size: 0.16, life: rand(r, 0.2, 0.5), mode: 3, col: [1.0, 0.65, 0.3], stretch: 1, drag: 2 }); } }
    }
    this.emitters = this.emitters.filter((e) => world.time <= e.until);
    const live = [], live0 = live, spawn = [];
    // rotor wash: below ~30 m the downwash throws a ring of dust (or spray over water) out from under the gunship
    const g = world.player;
    if (g && !g.dmg.down) {
      const gz = world.groundAt ? world.groundAt(g.x, g.y) : 0, h = (g.alt ?? g.z - gz), k = Math.max(0, 1 - h / 40);
      if (k > 0) {
        const water = world.terrain && world.terrain.matAt && world.terrain.matAt(g.x, g.y) === MAT.water;
        this._wash = (this._wash || 0) + dt * (water ? 70 : 45) * k;
        while (this._wash > 1) {
          this._wash -= 1;
          const a = r.next() * 6.283, d = rand(r, 4, 9), v = rand(r, 8, 16) * (0.5 + k), x = g.x + Math.cos(a) * d, y = g.y + Math.sin(a) * d;
          const gc = this.groundCol(x, y), dust = water ? [0.72, 0.75, 0.76] : [Math.min(1, gc[0] * 1.12 + 0.05), Math.min(1, gc[1] * 1.1 + 0.045), Math.min(1, gc[2] * 1.08 + 0.04)];
          this.add({ x, y, z: 0.3, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: rand(r, 2, 3.2), grow: water ? 3.5 : 2.6, life: rand(r, 0.8, 1.5), mode: 1, col: dust, alpha0: (water ? 0.16 : 0.45) * k, drag: 1.4, wind: 0.4, fadeIn: 0.12 });
        }
      }
    }
    for (const p of this.particles) {
      if (p.delay > 0) { p.delay -= dt; live0.push(p); continue; }
      p.age += dt; if (p.age >= p.life) continue;
      if (p.trail && p.z > 0.3 && (p._tr = (p._tr || 0) + dt) > 0.05) { p._tr = 0; spawn.push({ x: p.x + rand(r, -0.3, 0.3), y: p.y + rand(r, -0.3, 0.3), z: p.z, size: rand(r, 0.35, 0.6), grow: rand(r, 0.8, 1.6), life: rand(r, 0.8, 1.6), mode: 0, col: [0.1, 0.095, 0.09], col1: [0.3, 0.29, 0.28], alpha0: rand(r, 0.25, 0.45), wind: 1, rise: 0.5, fadeIn: 0.02 }); }
      if (p.trail && p.z <= 0.05 && p.vz === 0) p.trail = 0;
      const hk = Math.min(1, p.z / 40);
      const wf = p.wind * (0.5 + hk * 1.2);
      if (p.drag) { const f = Math.exp(-p.drag * dt); p.vx *= f; p.vy *= f; p.vz *= f; }
      if (p.gravity) { p.vz -= 9.81 * dt; if (p.z <= 0 && p.vz < 0) { p.vz = 0; p.vx *= 0.6; p.vy *= 0.6; } }
      p.x += (p.vx + W.x * wf) * dt; p.y += (p.vy + W.y * wf) * dt;
      p.z = Math.max(0, p.z + (p.vz + p.rise * Math.exp(-p.age * 0.12)) * dt);
      p.size += p.grow * dt * Math.exp(-p.age * 0.15);
      p.rot += p.vrot * dt;
      live.push(p);
    }
    this.particles = live;
    for (const s of spawn) this.add(s);
  }
  // ------------------------------------------------------------ drawing
  begin(p, cam, scale, w, h) {
    const gl = this.gl; gl.useProgram(p);
    gl.uniform2f(p.u.uCam, cam.x, cam.y); gl.uniform1f(p.u.uScale, scale); gl.uniform2f(p.u.uView, w, h);
  }
  /** Decals on the ground (before units). */
  drawDecals(cam, scale, w, h) {
    const all = this.marks.length ? this.decals.concat(this.marks) : this.decals;
    if (!all.length) return;
    const gl = this.gl, D = this.dData, hw = w / 2 / scale + 20, hh = h / 2 / scale + 20;
    let n = 0;
    for (const d of all) {
      if (Math.abs(d.x - cam.x) > hw + d.r * 1.6 || Math.abs(d.y - cam.y) > hh + d.r * 1.6 || n >= 4000) continue;
      D.set([d.x, d.y, d.r, d.rot, d.type, d.seed, d.alpha, 0], n * 8); n++;
    }
    if (!n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D, 0, n * 8);
    this.begin(this.pDecal, cam, scale, w, h); gl.bindVertexArray(this.vaoD);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
  }
  /** Fill the instance buffer with particles of the chosen modes; returns the count. */
  fill(modes, cam, hw, hh, extra) {
    const P = this.pData; let n = 0;
    const put = (x, y, z, size, rot, alpha, mode, variant, c0, c1, c2, stretch, vx, vy, heat) => {
      if (n >= 4000) return;
      const o = n * 16;
      P[o] = x; P[o + 1] = y; P[o + 2] = z; P[o + 3] = size; P[o + 4] = rot; P[o + 5] = alpha; P[o + 6] = mode; P[o + 7] = variant;
      P[o + 8] = c0; P[o + 9] = c1; P[o + 10] = c2; P[o + 11] = stretch; P[o + 12] = vx; P[o + 13] = vy; P[o + 14] = heat; P[o + 15] = 0; n++;
    };
    for (const p of this.particles) {
      if (!modes.includes(p.mode) || p.delay > 0) continue;
      if (Math.abs(p.x - cam.x) > hw + p.size + 60 || Math.abs(p.y - cam.y) > hh + p.size + 60) continue;
      const t = p.age / p.life;
      let a = p.alpha0 * Math.min(1, p.fadeIn > 0 ? p.age / p.fadeIn : 1) * (p.mode === 4 ? 1 - t : 1 - smooth(0.45, 1, t));
      const heat = p.heat * (1 - t);
      if (p.mode === 0) a *= 1 - 0.55 * smooth(0.1, 0.7, t); // puffs thin out as they spread
      const col = p.col1 && p.col ? [p.col[0] + (p.col1[0] - p.col[0]) * smooth(0, 0.6, t), p.col[1] + (p.col1[1] - p.col[1]) * smooth(0, 0.6, t), p.col[2] + (p.col1[2] - p.col[2]) * smooth(0, 0.6, t)] : p.col;
      if (p.mode === 5) { put(p.x, p.y, p.z, p.size, 0, p.alpha0 * Math.min(1, p.fadeIn > 0 ? p.age / p.fadeIn : 1) * (1 - smooth(0.75, 1, t)), 5, 0, p.variant % EXV, 0, 0, 0, 0, 0, t); continue; }
      if (p.mode === 0 || p.mode === 1) { put(p.x, p.y, p.z, p.size, 0, a, p.mode, p.variant, col ? col[0] : 1, col ? col[1] : 1, col ? col[2] : 1, 0, 0, 0, t); continue; }
      if (p.mode === 3) put(p.x, p.y, p.z, p.size, 0, a, 3, 0, p.col[0], p.col[1], p.col[2], Math.hypot(p.vx, p.vy) * 0.045 + p.size, p.vx, p.vy, 0);
      else put(p.x, p.y, p.z, p.size, p.rot, a, p.mode, p.variant, col ? col[0] : 1, col ? col[1] : 1, col ? col[2] : 1, 0, 0, 0, p.mode === 2 ? Math.min(heat, 0.999) + Math.floor(p.seed * 8) : heat);
    }
    if (extra) extra(put);
    return n;
  }
  draw(n, pass, cam, scale, w, h) {
    if (!n) return;
    const gl = this.gl, p = this.pPart;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pData, 0, n * 16);
    this.begin(p, cam, scale, w, h); gl.bindVertexArray(this.vaoP);
    gl.uniform1i(p.u.uPass, pass); gl.uniform2f(p.u.uShadowOff, this.shadowOff[0], this.shadowOff[1]); gl.uniform1f(p.u.uLumRef, this.lumRef);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.explTex); gl.uniform1i(p.u.uExpl, 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.puffTex); gl.uniform1i(p.u.uPuff, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
  }
  /** Smoke and dust shadows into the shadow buffer's G channel (MAX blending set by the caller). */
  drawShadows(cam, scale, w, h) {
    const hw = w / 2 / scale, hh = h / 2 / scale;
    // shadows come from puffs up to ~60 m away along the sun line
    const n = this.fill([0, 1, 5], cam, hw + 80, hh + 80);
    this.draw(n, 1, cam, scale, w, h);
  }
  /** Alpha-blended smoke and dust, then additive fire, flashes, sparks, tracers and ground light. */
  drawAir(cam, scale, w, h, world, alphaT) {
    const gl = this.gl, hw = w / 2 / scale, hh = h / 2 / scale;
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // smoke in age order: older (higher, bigger) puffs drawn first
    this.draw(this.fill([1, 0], cam, hw, hh), 0, cam, scale, w, h);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // fireballs: premultiplied (emission and soot in one)
    this.draw(this.fill([5], cam, hw, hh), 0, cam, scale, w, h);
    gl.blendFunc(gl.ONE, gl.ONE);
    const n = this.fill([2, 4, 3], cam, hw, hh, (put) => {
      for (const u of world.units) if (u._glow && u._glow.a > 0.01) put(u._glow.x, u._glow.y, 0, 16, 0, u._glow.a * 0.16, 4, 0, 1.0, 0.45, 0.15, 0, 0, 0, 0);
      for (const p of world.projectiles) {
        if (!p.tracer) continue;
        const sp = Math.hypot(p.vx, p.vy), x = p.x - p.vx * (1 - alphaT) / 120, y = p.y - p.vy * (1 - alphaT) / 120;
        // coalition tracers red-orange, Federation green-white; bigger rounds brighter
        const big = p.w && p.w.calibre >= 20 ? 1 : p.w && p.w.calibre < 10 ? 0.55 : 0.8, red = p.side === 'red';
        put(x - p.vx * 0.022, y - p.vy * 0.022, p.z, 0.55 * big / Math.max(0.5, scale / 4), 0, 1.3, 3, 0, red ? 0.55 : 1.0, red ? 1.0 : 0.45, red ? 0.45 : 0.2, sp * 0.045 * big, p.vx, p.vy, 0);
      }
    });
    this.draw(n, 0, cam, scale, w, h);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
  reset() { this.particles = []; this.decals = []; this.marks = []; this.emitters = []; }
}
function smooth(a, b, x) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
