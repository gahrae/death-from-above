// Audio checks (M6): render the real mixer offline in headless Chrome.
// 1. Twenty fuel explosions at once, 20-60 m away, with the rotor running: the output must never reach full scale.
// 2. One blast 600 m to the east with nothing else playing: its onset must arrive distance / speed of sound late,
//    and louder in the right channel.
// Usage: node tools/audiotest.mjs  (writes docs/shots/m6/audio.json)
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { serve } from '../serve.mjs';
import { runChrome, GPU_FLAGS } from './cdp.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const server = await serve(ROOT, 0);
const page = 'http://127.0.0.1:' + server.address().port + '/index.html?range&shot&nohud';
const probe = `(async () => {
  const { Audio } = await import('/src/audio/audio.js');
  const { TUNING } = await import('/src/data/tuning.js');
  const sr = 48000, out = {};
  const stats = (buf) => { let peak = 0, over = 0, sum = 0, n = 0; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; if (a >= 0.999) over++; sum += a * a; n++; } } return { peak: +peak.toFixed(4), samplesAtFullScale: over, rms: +Math.sqrt(sum / n).toFixed(4) }; };
  { // 1: twenty at once
    const oc = new OfflineAudioContext(2, sr * 5, sr), a = new Audio(); a.start(1.0, oc);
    a.update({ vx: 30, vy: 0, vz: 0, ax: 8, ay: 0, yawRate: 0.5, dmg: {}, band: 1, alt: 30 }, null);
    const ev = []; for (let i = 0; i < 20; i++) { const ang = i * 0.7, d = 20 + i * 2; ev.push({ t: 'explode', x: Math.cos(ang) * d, y: Math.sin(ang) * d, z: 0, size: 2, fuel: true }); }
    a.consume(ev, { x: 0, y: 0 });
    out.twenty = stats(await oc.startRendering());
  }
  { // 2: one distant blast
    const oc = new OfflineAudioContext(2, sr * 4, sr), a = new Audio(); a.start(1.0, oc, { rotor: false });
    a.consume([{ t: 'explode', x: 600, y: 0, z: 0, size: 1 }], { x: 0, y: 0 });
    const buf = await oc.startRendering(), L = buf.getChannelData(0), R = buf.getChannelData(1);
    let onset = -1; for (let i = 0; i < L.length; i++) if (Math.abs(L[i]) > 0.002 || Math.abs(R[i]) > 0.002) { onset = i / sr; break; }
    let eL = 0, eR = 0; for (let i = 0; i < L.length; i++) { eL += L[i] * L[i]; eR += R[i] * R[i]; }
    out.distant = { distance: 600, expected: +(600 / TUNING.soundSpeed).toFixed(3), onset: +onset.toFixed(3), rightOverLeft: +(Math.sqrt(eR / Math.max(eL, 1e-12))).toFixed(2) };
  }
  return JSON.stringify(out);
})()`;
const res = await runChrome({ url: page, outDir: resolve(ROOT, 'docs/shots/m6'), flags: GPU_FLAGS, width: 800, height: 600, steps: [
  { waitFor: 'window.__game && (window.__game.ready || window.__game.failed)', timeout: 120000 },
  { eval: probe },
] });
server.close();
const line = res.results.find((l) => l.trim().startsWith('{"twenty"')) || '';
const r = line ? JSON.parse(line.trim()) : null;
mkdirSync(resolve(ROOT, 'docs/shots/m6'), { recursive: true });
if (r) writeFileSync(resolve(ROOT, 'docs/shots/m6/audio.json'), JSON.stringify(r, null, 1) + '\n');
const ok = r && r.twenty.samplesAtFullScale === 0 && r.twenty.peak < 1 && Math.abs(r.distant.onset - r.distant.expected) < 0.03 && r.distant.rightOverLeft > 1.5;
console.log(res.results.join('\n'));
console.log(ok ? 'PASS' : 'FAIL', JSON.stringify(r));
process.exit(ok ? 0 : 1);
