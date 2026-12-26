// @ts-check
// Bucketed nearest-segment queries over polylines (for distance-to-road/river during layout).

export class PolyIndex {
  /** @param {number} size world size (m) @param {number} cell bucket size (m) */
  constructor(size, cell = 32) {
    this.cell = cell; this.n = Math.ceil(size / cell) + 1;
    /** @type {number[][]} */ this.buckets = Array.from({ length: this.n * this.n }, () => []);
    /** @type {{ax:number,ay:number,bx:number,by:number,line:number,i:number,s0:number,len:number,halfW:number}[]} */ this.segs = [];
    this.stamp = new Uint32Array(0); this.q = 0;
  }
  /** Add a polyline; returns its line id. meta.halfW is used by distEdge. */
  add(pts, line, halfW = 0) {
    let s = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
      const id = this.segs.length;
      this.segs.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, line, i, s0: s, len, halfW });
      s += len;
      const c = this.cell, pad = 1;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) / c) - pad), x1 = Math.min(this.n - 1, Math.floor(Math.max(a.x, b.x) / c) + pad);
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) / c) - pad), y1 = Math.min(this.n - 1, Math.floor(Math.max(a.y, b.y) / c) + pad);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.buckets[y * this.n + x].push(id);
    }
  }
  /**
   * Nearest segment to (x, y) within maxD (searches rings of buckets). Returns {d, seg, t, s} or null.
   * @param {(seg:any)=>boolean} [filter]
   */
  nearest(x, y, maxD = 100, filter) {
    const c = this.cell, r = Math.ceil(maxD / c);
    const cx = Math.floor(x / c), cy = Math.floor(y / c);
    let best = null, bd = maxD;
    if (this.stamp.length < this.segs.length) this.stamp = new Uint32Array(this.segs.length * 2);
    const st = this.stamp, q = ++this.q;
    for (let ring = 0; ring <= r; ring++) {
      if (best && (ring - 1) * c > bd) break;
      for (let by = cy - ring; by <= cy + ring; by++) for (let bx = cx - ring; bx <= cx + ring; bx++) {
      if (Math.max(Math.abs(bx - cx), Math.abs(by - cy)) !== ring || bx < 0 || by < 0 || bx >= this.n || by >= this.n) continue;
      for (const id of this.buckets[by * this.n + bx]) {
        if (st[id] === q) continue; st[id] = q;
        const sg = this.segs[id];
        if (filter && !filter(sg)) continue;
        const ex = sg.bx - sg.ax, ey = sg.by - sg.ay, l2 = ex * ex + ey * ey;
        let t = l2 ? ((x - sg.ax) * ex + (y - sg.ay) * ey) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(x - sg.ax - ex * t, y - sg.ay - ey * t);
        if (d < bd) { bd = d; best = { d, seg: sg, t, s: sg.s0 + sg.len * t, tx: ex / (sg.len || 1), ty: ey / (sg.len || 1) }; }
      }
      }
    }
    return best;
  }
  /** Distance to the nearest segment's edge (d - halfW). */
  distEdge(x, y, maxD = 100, filter) { const n = this.nearest(x, y, maxD, filter); return n ? n.d - n.seg.halfW : maxD; }
}
