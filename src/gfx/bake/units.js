// @ts-check
// Sprite atlas finishing pass: the Blender renders (linear, premultiplied, 2x) to graded, downsampled 8-bit atlases.
// Lanczos-2 filter on premultiplied colour within each frame, then unpremultiply, the shared grade, sRGB encode.
// Also generates the main rotor disc (motion-blurred blades) procedurally.
import { program, texture, framebuffer, FULLSCREEN_VS } from '../gl.js';
import { GLSL_CONST, GLSL_GRADE, GLSL_NOISE } from './common.js';
import { encodePNG } from '../png.js';

const HDR = '#version 300 es\nprecision highp float; precision highp int;\n';
const DOWN_FS = HDR + GLSL_CONST + GLSL_GRADE + `
uniform sampler2D uCol, uSh; uniform int uFrame; // source frame size in px (2x)
layout(location = 0) out vec4 oCol; layout(location = 1) out vec4 oSh;
float lz(float x) { x = abs(x); if (x < 1e-4) return 1.; if (x >= 2.) return 0.; float px = PI * x; return 2. * sin(px) * sin(px / 2.) / (px * px); }
vec3 toSRGBc(vec3 c) { c = clamp(c, 0., 1.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  ivec2 o = ivec2(gl_FragCoord.xy);
  // output pixel o covers source pixels 2o, 2o+1; stay inside the frame so neighbours never bleed in
  ivec2 fr = (o * 2) / uFrame, f0 = fr * uFrame, f1 = f0 + uFrame - 1;
  vec4 acc = vec4(0.); float sh = 0., ws = 0.;
  for (int j = -3; j <= 4; j++) for (int i = -3; i <= 4; i++) {
    float w = lz((float(i) - 0.5) / 2.) * lz((float(j) - 0.5) / 2.);
    ivec2 p = clamp(o * 2 + ivec2(i, j), f0, f1);
    acc += w * texelFetch(uCol, p, 0); sh += w * texelFetch(uSh, p, 0).r; ws += w;
  }
  acc /= ws; sh /= ws;
  float a = clamp(acc.a, 0., 1.);
  vec3 c = a > 0.02 ? max(acc.rgb, 0.) / acc.a : vec3(0.);
  if (a <= 0.02) { // straight-alpha atlases need valid colour around the silhouette, or mipmaps grow dark fringes
    vec4 wide = vec4(0.);
    for (int j = -8; j <= 8; j += 2) for (int i = -8; i <= 8; i += 2) wide += texelFetch(uCol, clamp(o * 2 + ivec2(i, j) * 2, f0, f1), 0);
    c = wide.a > 1e-3 ? max(wide.rgb, 0.) / wide.a : vec3(0.06, 0.065, 0.04);
  }
  oCol = vec4(toSRGBc(gradeLinear(c)), a);
  oSh = vec4(vec3(clamp(sh, 0., 1.)), 1.);
}`;
// Main rotor seen from above at speed: a faint disc (blade density falls with radius), four blurred blade wedges,
// a darker tip path and the hub. Linear colour lit like the terrain, then graded.
const ROTOR_FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_GRADE + `
uniform float uR; uniform float uPpm; uniform vec2 uSize;
layout(location = 0) out vec4 oCol; layout(location = 1) out vec4 oSh;
vec3 toSRGBc(vec3 c) { c = clamp(c, 0., 1.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec2 p = (gl_FragCoord.xy - uSize * 0.5) / uPpm; float r = length(p), a = atan(p.y, p.x);
  float disc = smoothstep(uR, uR - 0.15, r) * smoothstep(0.35, 0.6, r);
  float dens = 0.07 + 0.1 * (1. - r / uR);
  float wedge = 0.;
  for (int k = 0; k < 4; k++) {
    float ph = mod(a - float(k) * TAU / 4. + TAU, TAU);           // blade sweeps from ph = 0 backwards over ~35 degrees
    wedge = max(wedge, exp(-ph / 0.25) * step(0., ph));
  }
  float tip = smoothstep(0.35, 0., abs(r - uR + 0.25)) * 0.08;
  float alpha = disc * clamp(dens + 0.32 * wedge * (0.4 + 0.6 * r / uR) + tip, 0., 0.6);
  float hub = smoothstep(0.55, 0.45, r);
  alpha = max(alpha, hub);
  vec3 alb = vec3(0.03, 0.032, 0.028);
  vec3 col = alb * (SUNC * SUN.z + SKYC) * (hub > 0.5 ? 0.9 : 1.);
  oCol = vec4(toSRGBc(gradeLinear(col)), alpha);
  oSh = vec4(vec3(disc * clamp(dens * 1.6 + 0.2 * wedge, 0., 0.45) + hub * 0.9), 1.);
}`;

function f16tex(gl, w, h, data, ch) {
  return texture(gl, { w, h, ifmt: ch === 4 ? gl.RGBA16F : gl.R16F, fmt: ch === 4 ? gl.RGBA : gl.RED, type: gl.HALF_FLOAT, filter: gl.NEAREST, data });
}
function readRGBA(gl, att, w, h) {
  const px = new Uint8Array(w * h * 4);
  gl.readBuffer(gl.COLOR_ATTACHMENT0 + att); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  // flip to rows top-down (GL rows are bottom-up; the source atlas was uploaded top-down so row 0 is the top already)
  return px;
}

/** @param {WebGL2RenderingContext} gl @param {string} base URL of build/units/ @param {string[]} names */
export async function bakeUnitAtlases(gl, base, names, log = console.log) {
  gl.getExtension('EXT_color_buffer_float');
  const pDown = program(gl, FULLSCREEN_VS, DOWN_FS, 'units-down'), pRotor = program(gl, FULLSCREEN_VS, ROTOR_FS, 'rotor');
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const out = {};
  for (const name of names) {
    const t0 = performance.now();
    const meta = await (await fetch(base + name + '.json')).json();
    const [cb, sb] = await Promise.all([fetch(base + name + '.rgba.f16').then((r) => r.arrayBuffer()), fetch(base + name + '.shadow.f16').then((r) => r.arrayBuffer())]);
    const W = meta.atlasW, H = meta.atlasH, w = W / meta.ss, h = H / meta.ss;
    const tc = f16tex(gl, W, H, new Uint16Array(cb), 4), ts = f16tex(gl, W, H, new Uint16Array(sb), 1);
    const oc = texture(gl, { w, h, ifmt: gl.RGBA8, filter: gl.NEAREST }), os = texture(gl, { w, h, ifmt: gl.RGBA8, filter: gl.NEAREST });
    const fb = framebuffer(gl, [oc, os]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, w, h); gl.useProgram(pDown);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tc); gl.uniform1i(pDown.u.uCol, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ts); gl.uniform1i(pDown.u.uSh, 1);
    gl.uniform1i(pDown.u.uFrame, meta.framePx);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const col = readRGBA(gl, 0, w, h), shRGBA = readRGBA(gl, 1, w, h);
    const sh = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) sh[i] = shRGBA[i * 4];
    out[name] = { meta: { ...meta, framePx: meta.framePx / meta.ss, atlasW: w, atlasH: h, ss: 1 }, colour: await encodePNG(w, h, col, 4), shadow: await encodePNG(w, h, sh, 1) };
    for (const t of [tc, ts, oc, os]) gl.deleteTexture(t); gl.deleteFramebuffer(fb);
    log(name + ' ' + w + 'x' + h + ' in ' + Math.round(performance.now() - t0) + ' ms');
  }
  // rotor disc: 14.6 m diameter at 10 px/m, rendered at 1x (it is analytic and already smooth)
  {
    const R = 7.3, ppm = 10, S = 2 * Math.ceil(R * ppm + 4);
    const oc = texture(gl, { w: S, h: S, ifmt: gl.RGBA8, filter: gl.NEAREST }), os = texture(gl, { w: S, h: S, ifmt: gl.RGBA8, filter: gl.NEAREST });
    const fb = framebuffer(gl, [oc, os]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, S, S); gl.useProgram(pRotor);
    gl.uniform1f(pRotor.u.uR, R); gl.uniform1f(pRotor.u.uPpm, ppm); gl.uniform2f(pRotor.u.uSize, S, S);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const col = readRGBA(gl, 0, S, S), shRGBA = readRGBA(gl, 1, S, S);
    const sh = new Uint8Array(S * S); for (let i = 0; i < S * S; i++) sh[i] = shRGBA[i * 4];
    out.rotor = { meta: { name: 'rotor', frames: 1, cols: 1, rows: 1, framePx: S, atlasW: S, atlasH: S, ppm, frameM: S / ppm, radiusM: R, note: 'spin at runtime; shadow offset by altitude like the airframe' }, colour: await encodePNG(S, S, col, 4), shadow: await encodePNG(S, S, sh, 1) };
    gl.deleteTexture(oc); gl.deleteTexture(os); gl.deleteFramebuffer(fb);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return out;
}
