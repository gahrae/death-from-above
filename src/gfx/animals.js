// @ts-check
// Livestock drawn at runtime (not baked), so they can panic, die and lie on their side. One instanced quad per animal:
// its own sun shadow (three heights through the body), then the body lit with the terrain's sun/sky and grade.
import { program } from './gl.js';
import { GLSL_CONST, GLSL_NOISE, GLSL_GRADE } from './bake/common.js';

const HDR = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB; layout(location = 2) in vec4 iC;
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec2 vWp; flat out vec4 vA; flat out vec4 vB; flat out vec4 vC;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  float R = iB.x * 1.6 + iB.z * 1.3 + 0.8;   // body, legs and shadow reach
  vec2 wp = iA.xy + c * R;
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vWp = wp; vA = iA; vB = iB; vC = iC;
}`;
const FS = HDR + GLSL_CONST + GLSL_NOISE + GLSL_GRADE + `
in vec2 vWp; flat in vec4 vA; flat in vec4 vB; flat in vec4 vC; out vec4 o;
// local frame: x along the body (head at +x), y across
vec2 toLocal(vec2 wp) { vec2 d = wp - vA.xy; float c = cos(vA.z), s = sin(vA.z); return vec2(c * d.x + s * d.y, -s * d.x + c * d.y); }
float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h); }
// body footprint (1 inside): body ellipse, head, and for a dead animal the four stiff legs out to one side
float shape(vec2 q, out float k, out vec2 nrm, out float part) {
  float a = vB.x, b = vB.y, dead = vB.w;
  vec2 hb = vec2(a, b * mix(1., 1.4, dead));
  vec2 e = q / hb; float body = dot(e, e);
  vec2 hc = dead > 0.5 ? vec2(a * 1.12, b * 0.9) : vec2(a * 1.18, 0.);
  vec2 hq = (q - hc) / vec2(a * 0.28, b * 0.55); float head = dot(hq, hq);
  float legs = 1e3;
  if (dead > 0.5) {
    float L = vB.z * 0.55, w = vB.x * 0.07 + 0.04;
    for (int i = 0; i < 4; i++) {
      float x = (i < 2 ? 0.55 : -0.5) * a + (i == 1 || i == 3 ? 0.18 : 0.) * a;
      vec2 p0 = vec2(x, -hb.y * 0.7), p1 = p0 + vec2((i < 2 ? 0.25 : -0.2) * L, -L);
      legs = min(legs, seg(q, p0, p1) / w);
    }
  }
  part = 0.;
  if (body <= 1.) { k = sqrt(1. - body); nrm = e / hb * 0.6; return 1.; }
  if (head <= 1.) { k = sqrt(1. - head) * 0.8; nrm = hq * 0.4; part = 1.; return 1.; }
  if (legs <= 1.) { k = 0.25; nrm = vec2(0.); part = 2.; return 1.; }
  k = 0.; nrm = vec2(0.); return 0.;
}
void main() {
  vec2 q = toLocal(vWp);
  float hgt = vB.z * mix(1., 0.5, vB.w);
  vec3 S = normalize(SUN);
  // shadow: the footprint seen from the sun at three heights through the body
  float sh = 0.;
  for (int i = 1; i <= 3; i++) {
    float z = hgt * float(i) / 3.;
    float kk; vec2 nn; float pp;
    sh = max(sh, shape(toLocal(vWp + S.xy / S.z * z), kk, nn, pp));
  }
  float k; vec2 nrm; float part;
  float hit = shape(q, k, nrm, part);
  if (hit < 0.5) { if (sh < 0.5) discard; o = vec4(0., 0., 0., 0.42); return; }
  vec3 alb = vC.rgb;
  float sd = vC.a;
  if (vB.w > 0.5 && part == 2.) alb *= 0.55;
  if (part == 1.) alb *= 0.85;
  // white patches on some cows
  if (vA.w < 0.5 && fract(sd * 7.3) > 0.72) alb = mix(alb, vec3(0.62, 0.6, 0.55), step(0.55, 0.5 + 0.5 * gnoise(q / 0.45 + sd * 40., uint(sd * 1000.))));
  if (vA.w > 0.5) alb *= 0.92 + 0.08 * gnoise(q / 0.08, 3u); // fleece
  vec3 n = normalize(vec3(-nrm.x, -nrm.y, max(k, 0.15)));
  // rotate the normal back to world
  float c = cos(vA.z), s = sin(vA.z); n.xy = vec2(c * n.x - s * n.y, s * n.x + c * n.y);
  vec3 L = alb * (SUNC * max(dot(n, S), 0.) + SKYC * (0.55 + 0.45 * n.z));
  o = vec4(toSRGB(gradeLinear(L)), 1.);
}`;

const toLin = (h) => { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => Math.pow(c / 255, 2.2)); };
const COW = ['#1c1a19', '#1c1a19', '#5a3a26', '#7b4a2e', '#b5a487', '#1c1a19'].map(toLin), SHEEP = toLin('#c5bea9');

export class Animals {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.p = program(gl, VS, FS, 'animals');
    this.buf = gl.createBuffer(); this.data = new Float32Array(12 * 4096);
    this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
  }
  /** @param {{x:number,y:number,rot:number,kind:number,a:number,b:number,h:number,dead:boolean,seed:number}[]} list */
  draw(list, cam, scale, w, h) {
    if (!list || !list.length) return;
    const gl = this.gl, D = this.data, hw = w / 2 / scale + 6, hh = h / 2 / scale + 6;
    let n = 0;
    for (const an of list) {
      if (Math.abs(an.x - cam.x) > hw || Math.abs(an.y - cam.y) > hh || n >= 4096) continue;
      const c = an.kind ? SHEEP : COW[Math.floor(an.seed * 997) % COW.length];
      D.set([an.x, an.y, an.rot, an.kind, an.a, an.b, an.h, an.dead ? 1 : 0, c[0], c[1], c[2], an.seed], n * 12); n++;
    }
    if (!n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D, 0, n * 12);
    const p = this.p; gl.useProgram(p);
    gl.uniform2f(p.u.uCam, cam.x, cam.y); gl.uniform1f(p.u.uScale, scale); gl.uniform2f(p.u.uView, w, h);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.bindVertexArray(null);
  }
}
