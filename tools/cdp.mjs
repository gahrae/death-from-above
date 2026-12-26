// Minimal Chrome DevTools Protocol driver (Node built-ins only).
// CLI:    node tools/cdp.mjs <chrome> <url> <outdir> <steps.json>
// Module: import { runChrome } from './cdp.mjs'
// Env:    CHROME_FLAGS (space-separated; replaces the SwiftShader default), CHROME_EXTRA (extra flags), CDP_W / CDP_H (viewport)
// Steps (run in order; a step may combine keys):
//   {"wait": ms}
//   {"waitFor": "js expression", "timeout": ms}         poll until truthy (default 60 s)
//   {"eval": "js expression"}                           awaited; value printed in results
//   {"shot": "name", "clip": {x,y,width,height}}        PNG to outdir/name.png
//   {"save": {"path": "/abs/file", "eval": "expr returning a data: URL"}}
//   {"key": "w", "code": "KeyW", "type": "down"|"up"|"press"}
//   {"mouse": {"x":..,"y":..,"type":"move"|"down"|"up"|"wheel","button":"left","deltaY":..}}
//   {"viewport": {"width":..,"height":..}}
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GPU_FLAGS = ['--use-angle=vulkan', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan'];
export const SWIFTSHADER_FLAGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const HOME = process.env.HOME;
export const CHROME = {
  shell: HOME + '/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',
  full: HOME + '/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runChrome({ chrome = CHROME.shell, url, outDir = '.', steps = [], flags, width = 1280, height = 960, onResult }) {
  mkdirSync(outDir, { recursive: true });
  const port = 9333 + Math.floor(Math.random() * 500);
  const proc = spawn(chrome, ['--no-sandbox', '--headless', '--hide-scrollbars', '--remote-debugging-port=' + port, '--window-size=' + width + ',' + height,
    ...(process.env.CHROME_EXTRA ? process.env.CHROME_EXTRA.split(' ') : []),
    ...(flags || (process.env.CHROME_FLAGS ? process.env.CHROME_FLAGS.split(' ') : SWIFTSHADER_FLAGS)),
    '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let ws;
  const logs = [], results = [];
  try {
    let targets;
    for (let i = 0; i < 75; i++) { try { targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json(); if (targets.length) break; } catch {} await sleep(200); }
    const page = targets && targets.find((t) => t.type === 'page');
    if (!page) throw new Error('Chrome did not start (no page target)');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let id = 0; const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
      else if (m.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    });
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
      return { value: r.result?.result?.value };
    };
    await send('Runtime.enable'); await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    for (const s of steps) {
      if (s.viewport) await send('Emulation.setDeviceMetricsOverride', { width: s.viewport.width, height: s.viewport.height, deviceScaleFactor: 1, mobile: false });
      if (s.wait) await sleep(s.wait);
      if (s.waitFor) {
        const t0 = Date.now(); let v;
        while (Date.now() - t0 < (s.timeout || 60000)) { v = await evaluate(s.waitFor); if (v.value) break; await sleep(100); }
        results.push(v && v.value ? 'ready ' + s.waitFor + ' after ' + (Date.now() - t0) + ' ms' : 'TIMEOUT ' + s.waitFor + ' ' + JSON.stringify(v));
      }
      if (s.key) {
        const base = { key: s.key, code: s.code || s.key, windowsVirtualKeyCode: s.vk || 0 };
        const types = s.type === 'press' || !s.type ? ['keyDown', 'keyUp'] : [s.type === 'down' ? 'keyDown' : 'keyUp'];
        for (const type of types) await send('Input.dispatchKeyEvent', { type, ...base });
      }
      if (s.mouse) {
        const m = s.mouse, type = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' }[m.type || 'move'];
        await send('Input.dispatchMouseEvent', { type, x: m.x, y: m.y, button: m.button || (type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left'), clickCount: 1, deltaX: m.deltaX || 0, deltaY: m.deltaY || 0 });
      }
      if (s.eval) { const v = await evaluate(s.eval); results.push(v.error ? 'ERR ' + v.error : v.value); onResult && onResult(s, v); }
      if (s.save) {
        const v = await evaluate(s.save.eval);
        if (typeof v.value === 'string' && v.value.startsWith('data:')) { writeFileSync(s.save.path, Buffer.from(v.value.slice(v.value.indexOf(',') + 1), 'base64')); results.push('saved ' + s.save.path); }
        else results.push('SAVE FAILED ' + s.save.path + ' ' + JSON.stringify(v.error || v.value).slice(0, 300));
      }
      if (s.shot) {
        await sleep(s.settle ?? 120);
        const p = { format: 'png' };
        if (s.clip) p.clip = { ...s.clip, scale: s.clip.scale || 1 };
        const r = await send('Page.captureScreenshot', p);
        writeFileSync(resolve(outDir, s.shot + '.png'), Buffer.from(r.result.data, 'base64'));
        results.push('shot ' + s.shot);
      }
    }
  } finally {
    try { ws && ws.close(); } catch {}
    proc.kill();
  }
  return { results, logs };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [chrome, url, out, stepsFile] = process.argv.slice(2);
  const steps = JSON.parse(readFileSync(stepsFile, 'utf8'));
  const r = await runChrome({ chrome, url, outDir: out, steps, width: Number(process.env.CDP_W || 1280), height: Number(process.env.CDP_H || 960) });
  console.log(JSON.stringify({ results: r.results, logs: r.logs.slice(0, 60) }, null, 1));
  process.exit(0);
}
