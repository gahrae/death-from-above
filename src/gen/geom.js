// @ts-check
// Small 2D geometry helpers for layout: polylines, smoothing, resampling, distances, rectangles.

/** @typedef {{x:number,y:number}} P */
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Chaikin corner cutting, keeping the end points. @param {P[]} pts */
export function chaikin(pts, iters = 2) {
  for (let k = 0; k < iters; k++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

/** Resample a polyline at a fixed spacing. @param {P[]} pts */
export function resample(pts, step) {
  const out = [{ ...pts[0] }];
  let carry = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a, b);
    let t = step - carry;
    while (t <= L) { out.push({ x: lerp(a.x, b.x, t / L), y: lerp(a.y, b.y, t / L) }); t += step; }
    carry = L - (t - step);
  }
  const last = pts[pts.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.3) out.push({ ...last });
  return out;
}

/** Ramer-Douglas-Peucker simplification. @param {P[]} pts */
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const a = pts[0], b = pts[pts.length - 1];
  let md = -1, mi = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = segDist(pts[i], a, b); if (d > md) { md = d; mi = i; } }
  if (md <= eps) return [a, b];
  const l = simplify(pts.slice(0, mi + 1), eps), r = simplify(pts.slice(mi), eps);
  return l.slice(0, -1).concat(r);
}

/** Distance from p to segment ab. */
export function segDist(p, a, b) {
  const bx = b.x - a.x, by = b.y - a.y, l2 = bx * bx + by * by;
  const t = l2 ? clamp(((p.x - a.x) * bx + (p.y - a.y) * by) / l2, 0, 1) : 0;
  return Math.hypot(p.x - a.x - bx * t, p.y - a.y - by * t);
}

/** Nearest point on a polyline: {d, i (segment), t, x, y, tx, ty (unit tangent), s (arc length)}. @param {P[]} pts */
export function nearestOnPolyline(p, pts) {
  let best = { d: Infinity, i: 0, t: 0, x: 0, y: 0, tx: 1, ty: 0, s: 0 };
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], bx = b.x - a.x, by = b.y - a.y, l2 = bx * bx + by * by, L = Math.sqrt(l2);
    const t = l2 ? clamp(((p.x - a.x) * bx + (p.y - a.y) * by) / l2, 0, 1) : 0;
    const x = a.x + bx * t, y = a.y + by * t, d = Math.hypot(p.x - x, p.y - y);
    if (d < best.d) best = { d, i, t, x, y, tx: bx / (L || 1), ty: by / (L || 1), s: s + L * t };
    s += L;
  }
  return best;
}

export function polylineLength(pts) { let s = 0; for (let i = 0; i < pts.length - 1; i++) s += dist(pts[i], pts[i + 1]); return s; }

/** Point and unit tangent at arc length s. @param {P[]} pts */
export function pointAt(pts, s) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a, b);
    if (s <= L || i === pts.length - 2) { const t = L ? clamp(s / L, 0, 1) : 0; return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), tx: (b.x - a.x) / (L || 1), ty: (b.y - a.y) / (L || 1) }; }
    s -= L;
  }
  return { x: pts[0].x, y: pts[0].y, tx: 1, ty: 0 };
}

/** Segment-segment intersection: returns {t, u, x, y} or null. */
export function segIntersect(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y, den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den, u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, x: a.x + rx * t, y: a.y + ry * t };
}

/** Oriented rectangle overlap (separating axis). r: {x,y,w,h,rot} (w along rot direction). */
export function obbOverlap(r1, r2, pad = 0) {
  const axes = [r1.rot, r1.rot + Math.PI / 2, r2.rot, r2.rot + Math.PI / 2];
  for (const a of axes) {
    const ax = Math.cos(a), ay = Math.sin(a);
    const proj = (r) => {
      const c = r.x * ax + r.y * ay;
      const e = Math.abs(Math.cos(r.rot - a)) * r.w / 2 + Math.abs(Math.sin(r.rot - a)) * r.h / 2;
      return [c - e, c + e];
    };
    const [a0, a1] = proj(r1), [b0, b1] = proj(r2);
    if (a1 + pad < b0 || b1 + pad < a0) return false;
  }
  return true;
}
/** Corners of an oriented rectangle. */
export function obbCorners(r) {
  const c = Math.cos(r.rot), s = Math.sin(r.rot), hw = r.w / 2, hh = r.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([u, v]) => ({ x: r.x + u * c - v * s, y: r.y + u * s + v * c }));
}
