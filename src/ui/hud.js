// @ts-check
// HUD symbology drawn in WebGL: anti-aliased lines with a 1 px dark halo, and B612 Mono text from a glyph atlas
// rasterised once at load (never per frame). One colour (amber or green), red only for threats and warnings.
import { program } from '../gfx/gl.js';

const HDR = '#version 300 es\nprecision highp float;\n';
const L_VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB; layout(location = 2) in vec4 iC;
uniform vec2 uView;
out vec2 vL; out float vHalf; out float vLen; out vec4 vCol;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 a = iA.xy, b = iA.zw, d = b - a; float len = length(d); vec2 t = len > 1e-4 ? d / len : vec2(1, 0), n = vec2(-t.y, t.x);
  float hw = iB.x * 0.5 + 1.;
  vec2 p = a + t * mix(-hw, len + hw, c.x) + n * mix(-hw, hw, c.y);
  gl_Position = vec4(p.x / uView.x * 2. - 1., 1. - p.y / uView.y * 2., 0., 1.);
  vL = vec2(mix(-hw, len + hw, c.x), mix(-hw, hw, c.y)); vHalf = iB.x * 0.5; vLen = len; vCol = vec4(iB.yzw, iC.x);
}`;
const L_FS = HDR + `
in vec2 vL; in float vHalf; in float vLen; in vec4 vCol; out vec4 o;
void main() {
  float dx = max(max(-vL.x, vL.x - vLen), 0.);
  float d = length(vec2(dx, vL.y)) - vHalf;
  float a = clamp(0.5 - d, 0., 1.);
  o = vec4(vCol.rgb, vCol.a * a);
}`;
const T_VS = HDR + `
layout(location = 0) in vec4 iA; layout(location = 1) in vec4 iB;   // x, y, glyph, size | r, g, b, a
uniform vec2 uView; uniform vec2 uCell; uniform float uCols; uniform vec2 uAtlas;
out vec2 vUv; out vec4 vCol;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  float k = iA.w / uCell.y;
  vec2 p = iA.xy + c * uCell * k;
  gl_Position = vec4(p.x / uView.x * 2. - 1., 1. - p.y / uView.y * 2., 0., 1.);
  float g = iA.z; vec2 cell = vec2(mod(g, uCols), floor(g / uCols));
  vUv = (cell + c) * uCell / uAtlas; vCol = iB;
}`;
const T_FS = HDR + `
uniform sampler2D uTex; in vec2 vUv; in vec4 vCol; out vec4 o;
void main() {
  vec4 t = texture(uTex, vUv);
  float fill = t.r, halo = max(t.g, fill);
  vec3 c = mix(vec3(0.02, 0.025, 0.02), vCol.rgb, fill / max(halo, 1e-3));
  o = vec4(c, vCol.a * max(fill, halo * 0.7));
}`;

const GLYPHS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('') + '°▲▼◆►◄';

export function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }

export class HudRenderer {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.pL = program(gl, L_VS, L_FS, 'hud-lines');
    this.pT = program(gl, T_VS, T_FS, 'hud-text');
    this.lines = []; this.glyphs = [];
    this.lBuf = gl.createBuffer(); this.tBuf = gl.createBuffer();
    this.vaoL = gl.createVertexArray(); gl.bindVertexArray(this.vaoL); gl.bindBuffer(gl.ARRAY_BUFFER, this.lBuf);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16); gl.vertexAttribDivisor(i, 1); }
    this.vaoT = gl.createVertexArray(); gl.bindVertexArray(this.vaoT); gl.bindBuffer(gl.ARRAY_BUFFER, this.tBuf);
    for (let i = 0; i < 2; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
    this.buildAtlas();
  }
  buildAtlas() {
    const gl = this.gl, fpx = 40, cols = 16;
    const cv = document.createElement('canvas'), cx = /** @type {CanvasRenderingContext2D} */ (cv.getContext('2d'));
    cx.font = 'bold ' + fpx + 'px "B612 Mono"';
    const adv = Math.ceil(cx.measureText('M').width);
    if (!document.fonts.check('bold ' + fpx + 'px "B612 Mono"')) console.warn('HUD atlas built before B612 Mono loaded');
    const cw = adv + 10, ch = Math.ceil(fpx * 1.35), rows = Math.ceil(GLYPHS.length / cols);
    cv.width = cw * cols; cv.height = ch * rows;
    cx.font = 'bold ' + fpx + 'px "B612 Mono"'; cx.textBaseline = 'middle'; cx.textAlign = 'center';
    cx.fillStyle = '#000'; cx.fillRect(0, 0, cv.width, cv.height);
    cx.lineJoin = 'round';
    for (let i = 0; i < GLYPHS.length; i++) {
      const x = (i % cols) * cw + cw / 2, y = Math.floor(i / cols) * ch + ch / 2;
      cx.strokeStyle = '#00ff00'; cx.lineWidth = 7; cx.strokeText(GLYPHS[i], x, y);
    }
    cx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < GLYPHS.length; i++) {
      const x = (i % cols) * cw + cw / 2, y = Math.floor(i / cols) * ch + ch / 2;
      cx.fillStyle = '#ff0000'; cx.fillText(GLYPHS[i], x, y);
    }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.atlas = { tex: t, cw, ch, cols, w: cv.width, h: cv.height, fpx, adv };
  }

  line(x0, y0, x1, y1, col, w = 1.5) { this.lines.push(x0, y0, x1, y1, w, col[0], col[1], col[2], col[3] ?? 1, 0, 0, 0); }
  poly(pts, col, w = 1.5, closed = false) { for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; this.line(a[0], a[1], b[0], b[1], col, w); } }
  circle(x, y, r, col, w = 1.5, segs = 0) { segs = segs || Math.max(12, Math.min(64, Math.round(r * 0.8))); const p = []; for (let i = 0; i < segs; i++) { const a = i / segs * Math.PI * 2; p.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); } this.poly(p, col, w, true); }
  rect(x, y, w, h, col, lw = 1.5) { this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], col, lw, true); }
  /** @param {'left'|'right'|'center'} align */
  /** size: font size in px; y: the text's vertical centre. Returns the width. */
  text(str, x, y, size, col, align = 'left') {
    const A = this.atlas, k = size / A.fpx, adv = A.adv * k + size * 0.04, wTot = str.length * adv;
    let px = align === 'left' ? x : align === 'right' ? x - wTot : x - wTot / 2;
    const cellW = A.cw * k, cellH = A.ch * k, pad = (cellW - adv) / 2;
    for (const chr of str) {
      const g = GLYPHS.indexOf(chr);
      if (g > 0) this.glyphs.push(px - pad, y - cellH / 2, g, cellH, col[0], col[1], col[2], col[3] ?? 1);
      px += adv;
    }
    return wTot;
  }
  flush(w, h) {
    const gl = this.gl;
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (this.lines.length) {
      const L = this.lines, n = L.length / 12;
      // halo pass: same lines, wider, dark
      const halo = new Float32Array(L.length * 2);
      for (let i = 0; i < n; i++) { for (let k = 0; k < 12; k++) halo[i * 12 + k] = L[i * 12 + k]; halo[i * 12 + 4] = L[i * 12 + 4] + 2.2; halo[i * 12 + 5] = 0.02; halo[i * 12 + 6] = 0.025; halo[i * 12 + 7] = 0.02; halo[i * 12 + 8] = 0.55 * L[i * 12 + 8]; }
      halo.set(L, L.length);
      gl.useProgram(this.pL); gl.uniform2f(this.pL.u.uView, w, h);
      gl.bindVertexArray(this.vaoL); gl.bindBuffer(gl.ARRAY_BUFFER, this.lBuf); gl.bufferData(gl.ARRAY_BUFFER, halo, gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n * 2);
    }
    if (this.glyphs.length) {
      const p = this.pT; gl.useProgram(p);
      gl.uniform2f(p.u.uView, w, h); gl.uniform2f(p.u.uCell, this.atlas.cw, this.atlas.ch); gl.uniform1f(p.u.uCols, this.atlas.cols); gl.uniform2f(p.u.uAtlas, this.atlas.w, this.atlas.h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas.tex); gl.uniform1i(p.u.uTex, 0);
      gl.bindVertexArray(this.vaoT); gl.bindBuffer(gl.ARRAY_BUFFER, this.tBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this.glyphs), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.glyphs.length / 8);
    }
    gl.bindVertexArray(null); gl.disable(gl.BLEND);
    this.lines = []; this.glyphs = [];
  }
}
