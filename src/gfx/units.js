// @ts-check
// Unit sprites at runtime: 64-heading atlases (hull, turret, body) and their ground-shadow masks, from assets/units/.
// The nearest frame is drawn and rotated by the residual angle (under 2.9 degrees), so the baked lighting stays right.
import { program } from './gl.js';

const VS = `#version 300 es
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
uniform vec2 uPos; uniform float uRot; uniform float uSizeM;  // world centre, residual rotation (clockwise), frame size in metres (x scale)
uniform vec4 uUV; // atlas rect of the frame: u0, v0, du, dv
out vec2 vUv;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 q = (c - 0.5) * uSizeM;                       // x east, y south
  float cs = cos(uRot), sn = sin(uRot);
  vec2 wp = uPos + vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vUv = uUV.xy + c * uUV.zw;
}`;
const FS = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform int uMode; uniform float uAlpha; // 0 colour (straight alpha, sRGB texture), 1 shadow -> R, 2 shadow -> G
uniform float uBurn; // 0 intact .. 1 burnt-out wreck
in vec2 vUv; out vec4 o;
vec3 toSRGB(vec3 c) { c = clamp(c, 0., 1.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 t = texture(uTex, vUv);
  if (uMode == 0) {
    vec3 c = t.rgb;
    // burnt: paint gone to soot and rust, a little lighter ash on the top surfaces
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 burnt = vec3(0.028, 0.024, 0.021) + vec3(0.05, 0.03, 0.018) * smoothstep(0.02, 0.12, l) + vec3(0.02) * smoothstep(0.1, 0.3, l);
    c = mix(c, burnt, uBurn);
    o = vec4(toSRGB(c), t.a * uAlpha);
  }
  else if (uMode == 1) o = vec4(t.r * uAlpha, 0., 0., 0.);
  else o = vec4(0., t.r * uAlpha, 0., 0.);
}`;

function loadImage(url) { return new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('image ' + url)); i.src = url; }); }

export class UnitSprites {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) { this.gl = gl; this.p = program(gl, VS, FS, 'unit-sprites'); this.sets = {}; this.vao = gl.createVertexArray(); }
  async load(base) {
    const gl = this.gl;
    const man = await (await fetch(base + 'manifest.json')).json();
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    await Promise.all(Object.entries(man.sets).map(async ([name, m]) => {
      const [ci, si] = await Promise.all([loadImage(base + m.colourFile), loadImage(base + m.shadowFile)]);
      const mk = (img, ifmt, fmt) => {
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, fmt, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        return t;
      };
      this.sets[name] = { ...m, colour: mk(ci, gl.SRGB8_ALPHA8, gl.RGBA), shadow: mk(si, gl.R8, gl.RED) };
    }));
    return this;
  }
  /** Frame index and residual rotation for a heading (radians clockwise from north). */
  frameFor(set, heading) {
    const n = set.frames, step = 2 * Math.PI / n;
    let h = heading % (2 * Math.PI); if (h < 0) h += 2 * Math.PI;
    const f = Math.round(h / step) % n;
    return { f, residual: heading - Math.round(heading / step) * step };
  }
  begin(cam, scale, w, h) {
    const gl = this.gl, p = this.p;
    gl.useProgram(p); gl.bindVertexArray(this.vao);
    gl.uniform2f(p.u.uCam, cam.x, cam.y); gl.uniform1f(p.u.uScale, scale); gl.uniform2f(p.u.uView, w, h);
    gl.activeTexture(gl.TEXTURE0); gl.uniform1i(p.u.uTex, 0);
  }
  /** mode 0 colour, 1 ground shadow (R), 2 air shadow (G). */
  draw(name, x, y, heading, mode = 0, alpha = 1, frameOverride = null, scale = 1, burn = 0) {
    const gl = this.gl, p = this.p, s = this.sets[name]; if (!s) return;
    const { f, residual } = frameOverride ?? this.frameFor(s, heading);
    const col = f % s.cols, row = Math.floor(f / s.cols);
    gl.bindTexture(gl.TEXTURE_2D, mode === 0 ? s.colour : s.shadow);
    gl.uniform1i(p.u.uMode, mode); gl.uniform1f(p.u.uAlpha, alpha);
    gl.uniform2f(p.u.uPos, x, y); gl.uniform1f(p.u.uRot, residual); gl.uniform1f(p.u.uSizeM, s.frameM * scale); gl.uniform1f(p.u.uBurn, burn);
    // texture rows are top-down (row 0 = atlas top) and the quad's c.y = 0 is its north edge, so v grows southwards
    gl.uniform4f(p.u.uUV, col * s.framePx / s.atlasW, row * s.framePx / s.atlasH, s.framePx / s.atlasW, s.framePx / s.atlasH);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

/** Draw one unit (hull + turret, or a body). kind: 'mbt' | 'ifv' | 'truck' | 'gunship'. */
export function drawUnit(us, u, mode, alpha = 1) {
  const fwd = [Math.sin(u.heading), -Math.cos(u.heading)], sc = u.scale || 1, burn = u.burn || 0;
  if (us.sets[u.kind + '_hull']) {
    us.draw(u.kind + '_hull', u.x, u.y, u.heading, mode, alpha, null, sc, burn);
    const ring = us.sets[u.kind + '_turret'].ring || [0, 0], toss = u.toss;
    const tx = u.x + fwd[0] * ring[1] + (toss ? toss.dx : 0), ty = u.y + fwd[1] * ring[1] + (toss ? toss.dy : 0);
    us.draw(u.kind + '_turret', tx, ty, u.heading + (u.turret || 0) + (toss ? toss.rot : 0), mode, alpha, null, sc, burn);
  } else if (u.kind === 'gunship') {
    // altitude moves the shadow away from the sun (handled by the caller passing x, y for shadows)
    us.draw('gunship', u.x, u.y, u.heading, mode, alpha, null, sc);
    us.draw('rotor', u.x, u.y, u.rotor || 0, mode, mode === 0 ? 1 : alpha * 0.8, { f: 0, residual: u.rotor || 0 }, sc);
  } else us.draw(u.kind, u.x, u.y, u.heading, mode, alpha, null, sc, burn);
}
