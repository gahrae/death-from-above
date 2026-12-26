// @ts-check
// Seeded RNG (sfc32) for all gameplay and generation randomness. No Math.random in src/sim or src/gen.

/** cyrb128: hash a string into four 32-bit seeds. */
export function hash128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067); h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213); h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Rng {
  /** @param {number|string} seed */
  constructor(seed) {
    const [a, b, c, d] = hash128(String(seed));
    this.a = a; this.b = b; this.c = c; this.d = d;
    for (let i = 0; i < 12; i++) this.u32();
    this.seed = String(seed);
  }
  /** Next uint32. */
  u32() {
    let { a, b, c, d } = this;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); c = (c + t) | 0;
    this.a = a; this.b = b; this.c = c; this.d = d;
    return t >>> 0;
  }
  /** Uniform in [0, 1). */
  next() { return this.u32() / 4294967296; }
  /** Uniform in [a, b). */
  range(a, b) { return a + (b - a) * this.next(); }
  /** Integer in [0, n). */
  int(n) { return Math.floor(this.next() * n); }
  /** True with probability p. */
  chance(p) { return this.next() < p; }
  /** @template T @param {T[]} arr @returns {T} */
  pick(arr) { return arr[this.int(arr.length)]; }
  /** Standard normal (Box-Muller). */
  normal() { const u = 1 - this.next(), v = this.next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  /** Log-normal with the given median and spread (sigma of the log). */
  logNormal(median, sigma) { return median * Math.exp(sigma * this.normal()); }
  /** An independent stream named by label: the same parent seed and label always give the same stream. */
  fork(label) { return new Rng(this.seed + '/' + label); }
  /** In-place Fisher-Yates shuffle. @template T @param {T[]} arr */
  shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = this.int(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
}
