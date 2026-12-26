// @ts-check
// Seeded 2D gradient noise, fbm, ridged and domain-warped variants (CPU side, for layout).
import { Rng } from '../sim/rng.js';

export class Noise2 {
  /** @param {Rng} rng */
  constructor(rng) {
    const p = new Uint16Array(512), g = new Float32Array(512);
    const perm = rng.shuffle([...Array(256).keys()]);
    for (let i = 0; i < 512; i++) { p[i] = perm[i & 255]; g[i] = rng.next() * Math.PI * 2; }
    this.p = p;
    this.gx = new Float32Array(512).map((_, i) => Math.cos(g[i]));
    this.gy = new Float32Array(512).map((_, i) => Math.sin(g[i]));
  }
  /** Gradient noise, roughly in [-1, 1]. */
  n(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const p = this.p, X = xi & 255, Y = yi & 255;
    const a = p[p[X] + Y], b = p[p[X + 1] + Y], c = p[p[X] + Y + 1], d = p[p[X + 1] + Y + 1];
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10), v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const ga = this.gx[a] * xf + this.gy[a] * yf, gb = this.gx[b] * (xf - 1) + this.gy[b] * yf;
    const gc = this.gx[c] * xf + this.gy[c] * (yf - 1), gd = this.gx[d] * (xf - 1) + this.gy[d] * (yf - 1);
    return 1.42 * (ga + u * (gb - ga) + v * (gc - ga) + u * v * (ga - gb - gc + gd));
  }
  fbm(x, y, oct = 4, lac = 2, gain = 0.5) {
    let s = 0, a = 1, t = 0;
    for (let i = 0; i < oct; i++) { s += a * this.n(x + i * 17.3, y - i * 9.1); t += a; a *= gain; x = x * lac + 0.31 * y; y = y * lac - 0.31 * x / lac; }
    return s / t;
  }
  ridged(x, y, oct = 4) {
    let s = 0, a = 1, t = 0;
    for (let i = 0; i < oct; i++) { s += a * (1 - Math.abs(this.n(x, y))); t += a; a *= 0.5; x *= 2.03; y *= 2.03; }
    return s / t;
  }
  /** Domain-warped fbm. */
  warped(x, y, oct = 4, warp = 1) {
    const wx = this.fbm(x + 5.2, y + 1.3, 3), wy = this.fbm(x - 3.7, y + 8.1, 3);
    return this.fbm(x + warp * wx, y + warp * wy, oct);
  }
}
