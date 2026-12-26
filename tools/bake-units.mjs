// Unit sprites: Blender renders (tools/blender/bake_units.py) -> Chrome finishing pass (bake/units.html) -> assets/units/.
// Usage: node tools/bake-units.mjs [--skip-blender] [--models mbt,ifv,truck,gunship] [--frames 64] [--samples 160]
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../serve.mjs';
import { runChrome, GPU_FLAGS } from './cdp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const BUILD = resolve(ROOT, 'build/units'), OUT = resolve(ROOT, 'assets/units');
const BLENDER = process.env.BLENDER || resolve(process.env.HOME, 'opt/blender-5.3.1-linux-x64/blender');
mkdirSync(BUILD, { recursive: true }); mkdirSync(OUT, { recursive: true });

if (!args.includes('--skip-blender')) {
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '-P', resolve(ROOT, 'tools/blender/bake_units.py'), '--',
    '--models', opt('--models', 'mbt,ifv,truck,gunship'), '--frames', opt('--frames', '64'), '--samples', opt('--samples', '160'), '--paint', opt('--paint', 'fed'), '--out', BUILD], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1 << 28 });
  for (const l of r.stdout.split('\n')) if (/wrote|Error|Traceback/.test(l)) console.log(l);
  if (r.status !== 0) { console.error('blender failed', r.status); process.exit(1); }
}
const sets = readdirSync(BUILD).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const server = await serve(ROOT, 0);
const port = server.address().port;
const steps = [{ waitFor: 'window.__units && window.__units.done', timeout: 300000 }, { eval: 'window.__units.error || "ok"' }];
for (const s of [...sets, 'rotor']) {
  steps.push({ save: { path: resolve(OUT, s + '.png'), eval: 'window.__units.out[' + JSON.stringify(s) + '].colour' } });
  steps.push({ save: { path: resolve(OUT, s + '_shadow.png'), eval: 'window.__units.out[' + JSON.stringify(s) + '].shadow' } });
}
steps.push({ eval: 'JSON.stringify(Object.fromEntries(Object.entries(window.__units.out).map(([k, v]) => [k, v.meta])))' });
const res = await runChrome({ url: 'http://127.0.0.1:' + port + '/bake/units.html?sets=' + sets.join(','), flags: GPU_FLAGS, steps, width: 400, height: 300 });
server.close();
const results = res.results || res;
const metaJson = results[results.length - 1];
let ok = true;
for (const r of results.slice(0, -1)) { if (typeof r === 'string' && /FAILED|ERR|error/i.test(r)) { console.error(r); ok = false; } }
if (typeof metaJson === 'string' && metaJson.startsWith('{')) {
  const meta = JSON.parse(metaJson);
  for (const k of Object.keys(meta)) { meta[k].colourFile = k + '.png'; meta[k].shadowFile = k + '_shadow.png'; }
  writeFileSync(resolve(OUT, 'manifest.json'), JSON.stringify({ generated: 'tools/bake-units.mjs', sets: meta }, null, 1));
  console.log('manifest:', Object.keys(meta).join(', '));
} else { console.error('no manifest', String(metaJson).slice(0, 300)); ok = false; }
process.exit(ok ? 0 : 1);
