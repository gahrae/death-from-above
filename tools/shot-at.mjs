// One-off GPU screenshot at a place: node tools/shot-at.mjs <seed> <x|v+dx> <y|v+dy> <zoom> <name> [grid]
// x/y may be 'v+N' or 'v-N' for an offset from the village centre.
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { serve } from '../serve.mjs';
import { runChrome, GPU_FLAGS } from './cdp.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [seed = '1', xs = 'v+0', ys = 'v+0', zoom = '1', name = 'at', grid] = process.argv.slice(2);
const expr = (s, k) => s.startsWith('v') ? 'm.village.' + k + (s.slice(1) || '+0') : s;
const out = resolve(ROOT, 'docs/shots/at'); mkdirSync(out, { recursive: true });
const server = await serve(ROOT, 0);
const res = await runChrome({ url: 'http://127.0.0.1:' + server.address().port + '/index.html?shot&seed=' + seed, outDir: out, flags: GPU_FLAGS, width: 1920, height: 1080, steps: [
  { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
  { eval: 'const m = window.__game.map(); window.__game.camera(' + expr(xs, 'x') + ', ' + expr(ys, 'y') + ', ' + zoom + '); window.__game.grid(' + (grid ? 1 : 0) + '); window.__game.failed || "ok"' },
  { shot: name },
] });
server.close();
console.log(res.results.join('\n'), '\n' + resolve(out, name + '.png'));
