// @ts-check
// Frame composition (TECH 4): shadow buffer -> terrain tiles (with ground-unit shadows) -> decals -> ground units ->
// canopy -> air and smoke shadows -> smoke, fire, sparks, tracers -> aircraft -> grid. The HUD is drawn by the caller.
import { program, FULLSCREEN_VS, texture, framebuffer } from './gl.js';
import { UnitSprites, drawUnit } from './units.js';
import { SUN } from './bake/common.js';

export const BASE_PPM = 4; // screen px per metre at zoom 1

const TILE_VS = `#version 300 es
uniform vec4 uRect; // world x, y, w, h
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec2 vUv; out vec2 vWp;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 wp = uRect.xy + c * uRect.zw;
  vec2 s = (wp - uCam) * uScale / (uView * 0.5);
  gl_Position = vec4(s.x, -s.y, 0., 1.);
  vUv = c; vWp = wp;
}`;
const TILE_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform float uPlay0, uPlay1; uniform float uDimOut;
uniform sampler2D uShadow; uniform sampler2D uMask; uniform int uPass; // 0 ground (with unit shadows), 1 canopy overdraw
in vec2 vUv; in vec2 vWp; out vec4 o;
vec3 toSRGB(vec3 c) { c = clamp(c, 0., 1.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 t = texture(uTex, vUv);
  vec3 c = t.rgb;
  if (uPass == 0) {
    // ground-unit shadows: only where the ground is sunlit (alpha = baked sun visibility), so they never double-darken
    float s = texelFetch(uShadow, ivec2(gl_FragCoord.xy), 0).r;
    c *= 1. - 0.72 * s * t.a;
  }
  // out-of-bounds border: slightly darkened and desaturated
  float out_ = max(max(uPlay0 - vWp.x, vWp.x - uPlay1), max(uPlay0 - vWp.y, vWp.y - uPlay1));
  float k = smoothstep(0., 30., out_) * uDimOut;
  c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))) * 0.8, k * 0.4);
  float a = 1.;
  if (uPass == 1) { a = texture(uMask, vUv).r; if (a < 0.004) discard; }
  o = vec4(toSRGB(c), a);
}`;
// darken everything under air shadows (G); blend: dst * (1 - src)
const AIRSH_FS = `#version 300 es
precision highp float;
uniform sampler2D uShadow; out vec4 o;
void main() { float s = texelFetch(uShadow, ivec2(gl_FragCoord.xy), 0).g; o = vec4(vec3(1. - pow(1. - 0.72 * s, 1. / 2.2)), 1.); }
`;
const GRID_FS = `#version 300 es
precision highp float;
uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec4 o;
void main() {
  vec2 sp = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
  vec2 wp = uCam + (sp - uView * 0.5) / uScale;
  vec2 g10 = abs(fract(wp / 10. + 0.5) - 0.5) * 10. * uScale;
  vec2 g50 = abs(fract(wp / 50. + 0.5) - 0.5) * 50. * uScale;
  float l10 = 1. - smoothstep(0.5, 1.2, min(g10.x, g10.y));
  float l50 = 1. - smoothstep(0.7, 1.6, min(g50.x, g50.y));
  o = vec4(vec3(1.0, 0.85, 0.55), max(l10 * 0.28, l50 * 0.55));
}`;

// LOS debug overlay: an R8 grid of transmission from the observer; hidden ground tinted red, partial amber, seen clear
const OVL_FS = `#version 300 es
precision highp float;
uniform sampler2D uOvl; uniform vec4 uRect; uniform vec2 uCam; uniform float uScale; uniform vec2 uView;
out vec4 o;
void main() {
  vec2 sp = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
  vec2 wp = uCam + (sp - uView * 0.5) / uScale;
  vec2 uv = (wp - uRect.xy) / uRect.zw;
  if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) discard;
  float t = texture(uOvl, uv).r;
  vec3 c = t < 0.25 ? vec3(0.85, 0.12, 0.08) : vec3(1.0, 0.7, 0.2);
  float a = t < 0.25 ? 0.38 : t < 0.9 ? 0.22 * (1. - t) + 0.05 : 0.;
  o = vec4(c, a);
}`;

export class Renderer {
  /** @param {WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.pTile = program(gl, TILE_VS, TILE_FS, 'tile');
    this.pGrid = program(gl, FULLSCREEN_VS, GRID_FS, 'grid');
    this.pAirSh = program(gl, FULLSCREEN_VS, AIRSH_FS, 'air-shadow');
    this.pOvl = program(gl, FULLSCREEN_VS, OVL_FS, 'los-overlay'); this.overlay = null;
    this.units = []; this.sprites = null; this.shadowRT = null; this.effects = null; this.world = null; this.alphaT = 1;
    this.vao = gl.createVertexArray();
    this.terrain = null; this.map = null;
    this.showGrid = false;
    const af = gl.getExtension('EXT_texture_filter_anisotropic');
    this.aniso = af ? { ext: af, max: gl.getParameter(af.MAX_TEXTURE_MAX_ANISOTROPY_EXT) } : null;
  }
  setTerrain(terrain, map) {
    this.terrain = terrain; this.map = map;
    const gl = this.gl;
    if (this.aniso) for (const t of terrain.tiles) { gl.bindTexture(gl.TEXTURE_2D, t.colour); gl.texParameterf(gl.TEXTURE_2D, this.aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, this.aniso.max)); }
  }
  /**
   * A small CPU copy of the baked terrain colour (display sRGB, ~1.6 m per texel) for tinting dust by the ground.
   * @returns {(x:number, y:number) => number[]}
   */
  colourSampler() {
    const gl = this.gl, T = this.terrain, lvl = 3;
    const tpx = Math.max(1, Math.round(T.tileM * T.ppm) >> lvl), n = Math.round(T.size / T.tileM) * tpx, mpp = T.tileM / tpx;
    const data = new Uint8Array(n * n * 4), fb = gl.createFramebuffer(), buf = new Uint8Array(tpx * tpx * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    for (const t of T.tiles) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.colour, lvl);
      gl.readPixels(0, 0, tpx, tpx, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      const ox = Math.round(t.x / T.tileM) * tpx, oy = Math.round(t.y / T.tileM) * tpx;
      for (let j = 0; j < tpx; j++) data.set(buf.subarray(j * tpx * 4, (j + 1) * tpx * 4), ((oy + j) * n + ox) * 4);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return (x, y) => {
      const i = Math.max(0, Math.min(n - 1, Math.floor(x / mpp))), j = Math.max(0, Math.min(n - 1, Math.floor(y / mpp))), k = (j * n + i) * 4;
      return [data[k] / 255, data[k + 1] / 255, data[k + 2] / 255];
    };
  }
  /** @param {{x:number,y:number,size:number,n:number,data:Uint8Array}|null} o */
  setOverlay(o) {
    const gl = this.gl;
    if (this.overlay) gl.deleteTexture(this.overlay.tex);
    if (!o) { this.overlay = null; return; }
    const tex = texture(gl, { w: o.n, h: o.n, ifmt: gl.R8, fmt: gl.RED, filter: gl.LINEAR });
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, o.n, o.n, gl.RED, gl.UNSIGNED_BYTE, o.data);
    this.overlay = { ...o, tex };
  }
  async loadSprites(base) { this.sprites = await new UnitSprites(this.gl).load(base); }
  /** One shadow buffer per view size (the main view and the sensor inset). */
  ensureShadowRT(w, h) {
    const gl = this.gl, key = w + 'x' + h;
    this.shadowRTs = this.shadowRTs || new Map();
    let rt = this.shadowRTs.get(key);
    if (!rt) {
      if (this.shadowRTs.size >= 3) { for (const v of this.shadowRTs.values()) { gl.deleteTexture(v.tex); gl.deleteFramebuffer(v.fb); } this.shadowRTs.clear(); }
      const tex = texture(gl, { w, h, ifmt: gl.RG8, fmt: gl.RG, filter: gl.NEAREST });
      rt = { w, h, tex, fb: framebuffer(gl, [tex]) }; this.shadowRTs.set(key, rt);
    }
    this.shadowRT = rt;
  }
  /** @param {{x:number,y:number,zoom:number}} cam */
  render(cam, w, h, target = null) {
    const gl = this.gl;
    this.target = target;
    if (!this.terrain) { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); gl.clearColor(0.06, 0.065, 0.06, 1); gl.clear(gl.COLOR_BUFFER_BIT); return; }
    const scale = BASE_PPM * cam.zoom;
    const hw = w / 2 / scale, hh = h / 2 / scale;
    const us = this.sprites, units = us ? this.units : [];
    gl.bindVertexArray(this.vao);
    const air = (u) => (u.alt || 0) > 0.5;
    // 1. shadow buffer: R ground-unit shadows, G air shadows (offset away from the sun by altitude); MAX so overlaps never double
    this.ensureShadowRT(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowRT.fb); gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (units.length) {
      gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
      us.begin(cam, scale, w, h);
      const k = 1 / Math.tan(Math.asin(SUN[2])), sx = -SUN[0] / Math.hypot(SUN[0], SUN[1]), sy = -SUN[1] / Math.hypot(SUN[0], SUN[1]);
      for (const u of units) {
        const sa = u.shadowAlt ?? u.alt;
        if (air(u)) drawUnit(us, { ...u, x: u.x + sx * sa * k, y: u.y + sy * sa * k }, 2, 1);
        else drawUnit(us, u, 1, 1);
      }
      gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
    }
    if (this.effects) {
      gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
      if (!this.noFxShadow) this.effects.drawShadows(cam, scale, w, h);
      gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.06, 0.065, 0.06, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(this.vao);
    const p = this.pTile; gl.useProgram(p);
    gl.uniform2f(p.u.uCam, cam.x, cam.y); gl.uniform1f(p.u.uScale, scale); gl.uniform2f(p.u.uView, w, h);
    gl.uniform1f(p.u.uPlay0, this.map.playMargin); gl.uniform1f(p.u.uPlay1, this.map.size - this.map.playMargin); gl.uniform1f(p.u.uDimOut, 1);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.shadowRT.tex); gl.uniform1i(p.u.uShadow, 1);
    gl.uniform1i(p.u.uTex, 0); gl.uniform1i(p.u.uMask, 2);
    const visible = this.terrain.tiles.filter((t) => !(t.x > cam.x + hw || t.x + t.size < cam.x - hw || t.y > cam.y + hh || t.y + t.size < cam.y - hh));
    const drawTiles = (pass) => {
      gl.useProgram(p); gl.bindVertexArray(this.vao); gl.uniform1i(p.u.uPass, pass);
      for (const t of visible) {
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.colour);
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, t.mask);
        gl.uniform4f(p.u.uRect, t.x, t.y, t.size, t.size);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    };
    // 2. terrain with ground-unit shadows, then decals (craters, scorch, hit marks)
    drawTiles(0);
    if (this.effects) this.effects.drawDecals(cam, scale, w, h);
    if (this.animals && this.animalList) this.animals.draw(this.animalList, cam, scale, w, h);
    if (this.troops && this.troopList) this.troops.draw(this.troopList, cam, scale, w, h);
    if (units.length || this.effects) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      // 3. ground units, 4. canopy drawn again over them (units under trees are hidden by the crowns)
      if (us) { us.begin(cam, scale, w, h); for (const u of units) if (!air(u)) drawUnit(us, u, 0); }
      drawTiles(1);
      // sensor view: vehicles under the canopy show faintly through it (heat through the gaps in the leaves)
      if (us && this.xray) { us.begin(cam, scale, w, h); for (const u of units) if (!air(u)) drawUnit(us, u, 0, 0.4); }
      // 5. air shadows darken everything below them, canopy included; 6. aircraft
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      gl.useProgram(this.pAirSh); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.shadowRT.tex); gl.uniform1i(this.pAirSh.u.uShadow, 0);
      gl.bindVertexArray(this.vao); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      // 6. smoke, dust, fire, sparks and tracers, then 7. aircraft
      if (this.effects && this.world) this.effects.drawAir(cam, scale, w, h, this.world, this.alphaT);
      if (us) { us.begin(cam, scale, w, h); for (const u of units) if (air(u)) drawUnit(us, u, 0); }
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(this.vao);
    if (this.overlay) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const q = this.pOvl, O = this.overlay; gl.useProgram(q);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, O.tex); gl.uniform1i(q.u.uOvl, 0);
      gl.uniform4f(q.u.uRect, O.x, O.y, O.size, O.size); gl.uniform2f(q.u.uCam, cam.x, cam.y); gl.uniform1f(q.u.uScale, scale); gl.uniform2f(q.u.uView, w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND);
    }
    if (this.showGrid) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const g = this.pGrid; gl.useProgram(g);
      gl.uniform2f(g.u.uCam, cam.x, cam.y); gl.uniform1f(g.u.uScale, scale); gl.uniform2f(g.u.uView, w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }
  }
}
