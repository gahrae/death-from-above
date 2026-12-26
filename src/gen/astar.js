// @ts-check
// A* over a cost grid with 16-direction moves (smoother angles than 8), binary heap.
const DIRS = [[1,0],[0,1],[-1,0],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1],[2,1],[1,2],[-1,2],[-2,1],[-2,-1],[-1,-2],[1,-2],[2,-1]];

/**
 * @param {number} w @param {number} h grid size
 * @param {(x:number,y:number)=>number} cost per-cell cost (Infinity = blocked); a move pays the mean of the cells it crosses × length
 * @param {[number,number]} start @param {[number,number]} goal
 * @returns {[number,number][]|null}
 */
export function astar(w, h, cost, start, goal, heuristicScale = 1) {
  const N = w * h, g = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
  const cc = new Float32Array(N).fill(NaN);
  const C = (x, y) => { const i = y * w + x; let v = cc[i]; if (v !== v) { v = cost(x, y); cc[i] = v; } return v; };
  const heap = [], hk = [];
  const push = (i, k) => { heap.push(i); hk.push(k); let j = heap.length - 1; while (j > 0) { const p = (j - 1) >> 1; if (hk[p] <= hk[j]) break; [heap[p], heap[j]] = [heap[j], heap[p]]; [hk[p], hk[j]] = [hk[j], hk[p]]; j = p; } };
  const pop = () => { const top = heap[0]; const li = heap.pop(), lk = hk.pop(); if (heap.length) { heap[0] = li; hk[0] = lk; let j = 0; for (;;) { const l = 2 * j + 1, r = l + 1; let m = j; if (l < heap.length && hk[l] < hk[m]) m = l; if (r < heap.length && hk[r] < hk[m]) m = r; if (m === j) break; [heap[m], heap[j]] = [heap[j], heap[m]]; [hk[m], hk[j]] = [hk[j], hk[m]]; j = m; } } return top; };
  const [sx, sy] = start, [gx, gy] = goal, s = sy * w + sx, goalI = gy * w + gx;
  const hfun = (x, y) => Math.hypot(x - gx, y - gy) * heuristicScale;
  g[s] = 0; push(s, hfun(sx, sy));
  while (heap.length) {
    const i = pop();
    if (closed[i]) continue;
    closed[i] = 1;
    if (i === goalI) break;
    const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (closed[j]) continue;
      let c = C(nx, ny);
      if (Math.abs(dx) + Math.abs(dy) === 3) { c = (c + C(x + Math.sign(dx) * (Math.abs(dx) > 1 ? 1 : 0), y + Math.sign(dy) * (Math.abs(dy) > 1 ? 1 : 0))) / 2; }
      if (!isFinite(c)) continue;
      const ng = g[i] + c * Math.hypot(dx, dy);
      if (ng < g[j]) { g[j] = ng; from[j] = i; push(j, ng + hfun(nx, ny)); }
    }
  }
  if (from[goalI] < 0 && goalI !== s) return null;
  const path = [];
  for (let i = goalI; i >= 0; i = from[i]) { path.push([i % w, (i / w) | 0]); if (i === s) break; }
  return path.reverse();
}
