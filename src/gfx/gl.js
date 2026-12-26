// @ts-check
// WebGL2 helpers: programs with readable errors, textures, framebuffers, a fullscreen triangle.

export const FULLSCREEN_VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

/** @param {WebGL2RenderingContext} gl */
export function rendererString(gl) {
  const e = gl.getExtension('WEBGL_debug_renderer_info');
  return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

/** @param {WebGL2RenderingContext} gl @param {number} type @param {string} src @param {string} name */
function compile(gl, type, src, name) {
  const s = /** @type {WebGLShader} */ (gl.createShader(type));
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(s) || '';
    const m = /0:(\d+)/.exec(log), n = m ? +m[1] : 0, lines = src.split('\n');
    const ctx = lines.slice(Math.max(0, n - 4), n + 2).map((l, i) => (Math.max(0, n - 4) + i + 1) + ': ' + l).join('\n');
    throw new Error('[' + name + '] ' + log + '\n' + ctx);
  }
  return s;
}

/**
 * Compile and link; returns the program with .u (uniform locations by name, array suffix stripped).
 * @param {WebGL2RenderingContext} gl @param {string} vs @param {string} fs @param {string} [name]
 */
export function program(gl, vs, fs, name = 'program') {
  const p = /** @type {WebGLProgram & {u: Record<string, WebGLUniformLocation>}} */ (gl.createProgram());
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs, name + '.vs'));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs, name + '.fs'));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('[' + name + '] link: ' + gl.getProgramInfoLog(p));
  p.u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = /** @type {WebGLActiveInfo} */ (gl.getActiveUniform(p, i));
    p.u[info.name.replace(/\[0\]$/, '')] = /** @type {WebGLUniformLocation} */ (gl.getUniformLocation(p, info.name));
  }
  return p;
}

/**
 * @param {WebGL2RenderingContext} gl
 * @param {{w:number,h:number,ifmt?:number,fmt?:number,type?:number,filter?:number,minFilter?:number,wrap?:number,data?:ArrayBufferView|null,mips?:boolean}} o
 */
export function texture(gl, o) {
  const t = /** @type {WebGLTexture & {w:number,h:number}} */ (gl.createTexture());
  gl.bindTexture(gl.TEXTURE_2D, t);
  const filter = o.filter ?? gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.minFilter ?? filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, o.wrap ?? gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, o.wrap ?? gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, o.ifmt ?? gl.RGBA8, o.w, o.h, 0, o.fmt ?? gl.RGBA, o.type ?? gl.UNSIGNED_BYTE, o.data ?? null);
  if (o.mips) gl.generateMipmap(gl.TEXTURE_2D);
  t.w = o.w; t.h = o.h;
  return t;
}

/** @param {WebGL2RenderingContext} gl @param {(WebGLTexture & {w:number,h:number})[]} colors */
export function framebuffer(gl, colors, depth = false) {
  const f = /** @type {WebGLFramebuffer & {w:number,h:number}} */ (gl.createFramebuffer());
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  colors.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  if (depth) {
    const rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, colors[0].w, colors[0].h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
  }
  gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete 0x' + st.toString(16));
  f.w = colors[0].w; f.h = colors[0].h;
  return f;
}

/** Yield to the browser (between bake strips). */
export const yieldFrame = () => new Promise((r) => setTimeout(r, 0));
