// @ts-check
// Soldiers drawn at runtime: one instanced quad each, procedural from above (helmet, shoulders and pack, weapon;
// prone: the body along the ground; dead: crumpled at an angle). Each casts its own long sun shadow, which is what
// makes a standing man readable from 100 m up. Colours: Federation olive-grey, coalition tan.
import { program } from './gl.js';
import { GLSL_CONST, GLSL_NOISE, GLSL_GRADE } from './bake/common.js';

const HDR = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB;
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec2 vWp; flat out vec4 vA; flat out vec4 vB;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  vec2 wp = iA.xy + c * 2.6;
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vWp = wp; vA = iA; vB = iB;
}`;
const FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_GRADE + `
in vec2 vWp; flat in vec4 vA; flat in vec4 vB; out vec4 o;
// iA: x, y, heading (clockwise from north), pose (0 stand, 1 prone, 2 dead); iB: side (0 red, 1 blue), seed, flash, role (1 = launcher)
vec2 toLocal(vec2 wp) { vec2 d = wp - vA.xy; float c = cos(vA.z), s = sin(vA.z); return vec2(c * d.x + s * d.y, -s * d.x + c * d.y); } // x right, y back
float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h); }
float ell(vec2 p, vec2 c, vec2 r) { vec2 e = (p - c) / r; return dot(e, e); }
// returns part id: 0 none, 1 helmet, 2 body, 3 pack, 4 weapon, 5 limbs; k = height-ish for shading
float shape(vec2 q, out float k) {
  float pose = vA.w; k = 0.;
  if (pose < 0.5) {
    // standing, seen from above: round helmet over the shoulders, pack behind, arms forward to the weapon
    if (ell(q, vec2(0., -0.03), vec2(0.15, 0.15)) < 1.) { k = 1.; return 1.; }
    if (seg(q, vec2(-0.2, 0.0), vec2(-0.05, -0.32)) < 0.055 || seg(q, vec2(0.2, 0.0), vec2(0.08, -0.3)) < 0.055) { k = 0.7; return 5.; }
    if (ell(q, vec2(0., 0.13), vec2(0.14, 0.1)) < 1.) { k = 0.7; return 3.; }
    if (ell(q, vec2(0., 0.02), vec2(0.24, 0.14)) < 1.) { k = 0.8; return 2.; }
    float wl = vB.w > 0.5 ? 0.55 : 0.75;
    if (seg(q, vec2(0.04, 0.15), vec2(0.02, -wl)) < (vB.w > 0.5 ? 0.07 : 0.05)) { k = 0.85; return 4.; }
    return 0.;
  }
  if (pose < 1.5) {
    // prone: helmet, arms out front holding the weapon, torso with pack, legs together
    if (ell(q, vec2(0., -0.6), vec2(0.15, 0.15)) < 1.) { k = 0.55; return 1.; }
    if (seg(q, vec2(0.03, -0.5), vec2(0.03, -1.5)) < 0.05) { k = 0.35; return 4.; }
    if (seg(q, vec2(-0.21, -0.38), vec2(-0.12, -0.72)) < 0.055 || seg(q, vec2(0.21, -0.38), vec2(0.1, -0.78)) < 0.055) { k = 0.3; return 5.; }
    if (ell(q, vec2(0., -0.2), vec2(0.15, 0.2)) < 1.) { k = 0.45; return 3.; }
    if (ell(q, vec2(0., -0.18), vec2(0.23, 0.34)) < 1.) { k = 0.35; return 2.; }
    if (seg(q, vec2(-0.06, 0.1), vec2(-0.1, 0.95)) < 0.065 || seg(q, vec2(0.06, 0.1), vec2(0.13, 0.93)) < 0.065) { k = 0.2; return 6.; }
    return 0.;
  }
  // dead: on the back or side, twisted, limbs spread, weapon dropped beside
  vec2 r = vec2(q.x * 0.94 + q.y * 0.34, -q.x * 0.34 + q.y * 0.94);
  if (ell(r, vec2(0.04, -0.64), vec2(0.12, 0.12)) < 1.) { k = 0.4; return 1.; }
  if (ell(r, vec2(0., -0.2), vec2(0.23, 0.36)) < 1.) { k = 0.3; return 2.; }
  if (seg(r, vec2(0.2, -0.4), vec2(0.6, -0.55)) < 0.05 || seg(r, vec2(-0.2, -0.4), vec2(-0.45, -0.1)) < 0.05) { k = 0.2; return 5.; }
  if (seg(r, vec2(-0.06, 0.12), vec2(-0.25, 0.9)) < 0.065 || seg(r, vec2(0.06, 0.12), vec2(0.3, 0.85)) < 0.065) { k = 0.2; return 6.; }
  if (seg(q, vec2(-0.75, -0.3), vec2(-0.6, 0.55)) < 0.05) { k = 0.2; return 4.; }
  return 0.;
}
void main() {
  vec2 q = toLocal(vWp);
  float pose = vA.w, H = pose < 0.5 ? 1.75 : pose < 1.5 ? 0.38 : 0.25;
  vec3 S = normalize(SUN);
  float k;
  float part = shape(q, k);
  if (part < 0.5) {
    // shadow: the figure's footprint seen from the sun at several heights (a standing man is a long thin shadow)
    float sh = 0.;
    for (int i = 1; i <= 5; i++) {
      float z = H * float(i) / 5.;
      vec2 p = toLocal(vWp + S.xy / S.z * z);
      float kk; float pp = shape(p, kk);
      if (pose < 0.5) { if (seg(p, vec2(-0.07, 0.), vec2(0.07, 0.)) < 0.12 * (z < 0.9 ? 0.8 : 1.)) pp = 1.; } // legs and torso
      sh = max(sh, step(0.5, pp));
    }
    if (sh < 0.5) discard;
    o = vec4(0., 0., 0., 0.45); return;
  }
  float sd = vB.y;
  // Federation: grey-olive; coalition: khaki-tan camouflage (mottled)
  vec3 uniform_ = vB.x < 0.5 ? vec3(0.15, 0.155, 0.11) : vec3(0.3, 0.27, 0.17);
  float mot = gnoise(q / 0.18 + sd * 17., 9u);
  uniform_ *= mot > 0.25 ? 0.62 : mot < -0.3 ? 1.15 : 1.;
  uniform_ *= 0.85 + 0.3 * fract(sd * 13.7);
  vec3 alb = uniform_;
  if (part == 1.) alb = uniform_ * 0.5;
  if (part == 3.) alb = uniform_ * 0.75;
  if (part == 4.) alb = vec3(0.015);
  if (part == 5.) alb = uniform_ * 0.9;
  if (part == 6.) alb = uniform_ * 0.8;
  alb *= 0.9 + 0.2 * gnoise(q / 0.07 + sd * 30., 5u);
  float light = 0.55 + 0.45 * k;
  vec3 L = alb * (SUNC * max(S.z, 0.) * light + SKYC * 0.6);
  vec3 c = gradeLinear(L);
  if (vB.z > 0. && pose < 1.5) { float d = seg(q, vec2(0.1, -0.9), vec2(0.1, -1.35)); c += vec3(3., 2., 0.9) * vB.z * smoothstep(0.25, 0., d); }
  o = vec4(toSRGB(c), 1.);
}`;

export class Troops {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.p = program(gl, VS, FS, 'troops');
    this.max = 4096; this.buf = gl.createBuffer(); this.data = new Float32Array(8 * this.max);
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
  }
  /** @param {{x:number,y:number,heading:number,pose:number,blue:boolean,seed:number,flash:number,launcher:boolean}[]} list */
  draw(list, cam, scale, w, h) {
    if (!list || !list.length) return;
    const gl = this.gl, D = this.data, hw = w / 2 / scale + 4, hh = h / 2 / scale + 4;
    let n = 0;
    for (const s of list) {
      if (Math.abs(s.x - cam.x) > hw || Math.abs(s.y - cam.y) > hh || n >= this.max) continue;
      D.set([s.x, s.y, s.heading, s.pose, s.blue ? 1 : 0, s.seed, s.flash, s.launcher ? 1 : 0], n * 8); n++;
    }
    if (!n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D, 0, n * 8);
    const p = this.p; gl.useProgram(p);
    gl.uniform2f(p.u.uCam, cam.x, cam.y); gl.uniform1f(p.u.uScale, scale); gl.uniform2f(p.u.uView, w, h);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.bindVertexArray(null);
  }
}
