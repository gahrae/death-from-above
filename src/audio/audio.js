// @ts-check
// Synthesised sound (AUDIO.md): rotor blade slap and turbine, wind by speed, cannon thump and rattle, impacts and
// explosions delayed by distance (speed of sound), panned by screen position, with air absorption, a crunch bus for
// blasts and a limiter on the master; radio squelch and ducking, caution chimes and short alarms, SAM roar, fire
// crackle and birds while it is quiet. A soft clip after the limiter keeps the output under full scale.
// The context starts on the first user gesture.
import { TUNING } from '../data/tuning.js';

export class Audio {
  constructor() { this.ctx = null; this.ready = false; this.volume = 0.8; }
  /** Call from a user gesture. */
  /** Call from a user gesture. ctx: an OfflineAudioContext for tests; opts.rotor false leaves the engine sounds out. */
  start(volume = 0.8, ctx = null, opts = {}) {
    if (this.ctx) { if (this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume(); return; }
    const AC = globalThis.AudioContext || /** @type {any} */ (globalThis).webkitAudioContext; if (!AC && !ctx) return;
    ctx = this.ctx = ctx || new AC();
    this.volume = volume;
    // mix: world sounds -> duck (radio and warnings pull the world down) -> bus; warnings and radio -> bus;
    // bus -> compressor -> limiter -> soft clip (a hard ceiling: never past full scale) -> volume -> out
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.2;
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -6; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
    const clip = ctx.createWaveShaper(), cc = new Float32Array(2048);
    for (let i = 0; i < 2048; i++) { const x = (i / 1023.5 - 1) * 1.5; cc[i] = Math.abs(x) < 0.6 ? x : Math.sign(x) * (0.6 + 0.38 * Math.tanh((Math.abs(x) - 0.6) / 0.38)); }
    clip.curve = cc; clip.oversample = '2x';
    this.out = ctx.createGain(); this.out.gain.value = volume;
    this.bus = ctx.createGain(); this.duck = ctx.createGain(); this.master = ctx.createGain(); this.ui = ctx.createGain(); this.ui.gain.value = 0.9;
    this.master.connect(this.duck); this.duck.connect(this.bus); this.ui.connect(this.bus);
    this.bus.connect(comp); comp.connect(lim); lim.connect(clip); clip.connect(this.out); this.out.connect(ctx.destination);
    this.lastLoud = -999; this.fireAlarmT = -999; this.cautionT = -999; this.band = -1; this.birdT = 0; this.crackle = 0;
    // crunch bus for blasts (tanh)
    const sh = ctx.createWaveShaper(); const curve = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2); } sh.curve = curve;
    this.crunch = ctx.createGain(); this.crunch.gain.value = 0.9; this.crunch.connect(sh); sh.connect(this.master);
    // noise buffer
    const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = nb.getChannelData(0);
    let s = 12345; for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) >>> 0; d[i] = (s / 4294967296) * 2 - 1; }
    this.noise = nb;
    if (opts.rotor !== false) this.buildRotor(); else this.rotor = null;
    this.ready = true;
  }
  loopNoise() { const n = this.ctx.createBufferSource(); n.buffer = this.noise; n.loop = true; n.start(); return n; }
  buildRotor() {
    const ctx = this.ctx;
    // blade slap: low-passed noise amplitude-modulated by a sharp pulse train at the blade passage frequency
    const n = this.loopNoise(), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.7;
    const vca = ctx.createGain(); vca.gain.value = 0;
    const lfo = ctx.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 19.2;
    const shape = ctx.createWaveShaper(); const c = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 127.5 - 1; c[i] = Math.pow(Math.max(0, x), 6); } shape.curve = c;
    lfo.connect(shape); shape.connect(vca.gain); lfo.start();
    const rotorGain = ctx.createGain(); rotorGain.gain.value = 0.9;
    n.connect(lp); lp.connect(vca); vca.connect(rotorGain); rotorGain.connect(this.master);
    // body thump under it
    const th = ctx.createOscillator(); th.type = 'sine'; th.frequency.value = 38.4; const thg = ctx.createGain(); thg.gain.value = 0;
    const thAmp = ctx.createGain(); thAmp.gain.value = 0.35; shape.connect(thAmp); thAmp.connect(thg.gain); th.connect(thg); thg.connect(rotorGain); th.start();
    // turbine: a soft band of noise (no pure tones: a steady sine whine reads as an annoying hum)
    const tn = this.loopNoise(), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.8;
    const tlp = ctx.createBiquadFilter(); tlp.type = 'lowpass'; tlp.frequency.value = 2200;
    const tg = ctx.createGain(); tg.gain.value = 0.018; tn.connect(bp); bp.connect(tlp); tlp.connect(tg); tg.connect(this.master);
    // wind by airspeed
    const wn = this.loopNoise(), hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 900; hp.Q.value = 0.5; const wg = ctx.createGain(); wg.gain.value = 0;
    wn.connect(hp); hp.connect(wg); wg.connect(this.master);
    this.rotor = { lfo, th, rotorGain, lp, wg, tg, bp };
  }
  /** Per frame: speed (m/s), climb (m/s), yaw rate. */
  update(g, world) {
    if (!this.ready || !g) return;
    const ctx = this.ctx, t = ctx.currentTime, r = this.rotor;
    this.ambience(g, world, t);
    if (!r) return;
    const sp = Math.hypot(g.vx, g.vy), load = Math.min(1, Math.hypot(g.ax, g.ay) / 9 + Math.abs(g.vz) / 60 + Math.abs(g.yawRate) * 0.4);
    r.rotorGain.gain.setTargetAtTime(0.55 + 0.32 * load, t, 0.15); // the slap is spiky: more than this and its peaks clip
    // the thump runs at exactly twice the blade rate with the same glide, so its phase against the slap never drifts
    // (left to drift, the two lined up about once a second under load and the peaks hit the limiter and soft clip)
    const bpf = 19.2 * (1 + 0.03 * load); r.lfo.frequency.setTargetAtTime(bpf, t, 0.3); r.th.frequency.setTargetAtTime(2 * bpf, t, 0.3);
    r.lp.frequency.setTargetAtTime(380 + 240 * load, t, 0.2);
    r.wg.gain.setTargetAtTime(Math.min(0.12, sp / 42 * 0.1), t, 0.3);
    r.bp.frequency.setTargetAtTime(1400 * (1 + 0.1 * load), t, 0.4); r.tg.gain.setTargetAtTime(0.014 + 0.012 * load, t, 0.3);
  }
  /** Positional source: delay by distance, pan by screen x, distance gain and air absorption. */
  place(dx, dy, scaleM = 250) {
    const ctx = this.ctx, d = Math.hypot(dx, dy);
    const pan = ctx.createStereoPanner(); pan.pan.value = Math.max(-0.9, Math.min(0.9, dx / scaleM));
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600 + 17000 * Math.exp(-d / 350);
    const g = ctx.createGain(); g.gain.value = 1 / (1 + d / 70);
    lp.connect(g); g.connect(pan);
    return { input: lp, output: pan, delay: d / TUNING.soundSpeed };
  }
  burst(t, dur, freq, q, gain, dest, type = 'bandpass') {
    const ctx = this.ctx, n = ctx.createBufferSource(); n.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = /** @type {BiquadFilterType} */ (type); f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    n.connect(f); f.connect(g); g.connect(dest); n.start(t, Math.random() * 1.5); n.stop(t + dur + 0.05);
  }
  thump(t, f0, f1, dur, gain, dest) {
    const ctx = this.ctx, o = ctx.createOscillator(); o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
  }
  /** Simulation events -> sounds. listener: the gunship position. */
  consume(events, listener) {
    if (!this.ready || !listener) return;
    const ctx = this.ctx, now = ctx.currentTime;
    let shots = 0, impacts = 0;
    for (const e of events) {
      if (e.t === 'explode' || (e.t === 'fire' && e.calibre >= 12) || e.t === 'impact') this.lastLoud = now;
      if (e.t === 'radio') { this.radio(now); continue; }
      if (e.t === 'objective' && (e.state === 'done' || e.state === 'failed')) { this.radio(now); continue; }
      if (e.t === 'gunship' && /DESTROYED|FAILURE|FIRE|OUT|LEAK/.test(String(e.what)) && now - this.cautionT > 2) { this.cautionT = now; this.chime(now + 0.05); }
      if (e.t === 'fire' && e.calibre) {
        // other weapons on the battlefield: delayed by distance; small arms a crack, cannons a thud, tank guns a boom
        if (++shots > 10) continue;
        const d = Math.hypot(e.x - listener.x, e.y - listener.y), c = e.calibre;
        const p = this.place(e.x - listener.x, e.y - listener.y, c >= 100 ? 400 : 120), t = now + p.delay;
        p.output.connect(c >= 100 ? this.crunch : this.master);
        const near = Math.exp(-d / 900);
        if (c >= 100) { this.thump(t, 60, 24, 0.7, 0.9, p.input); this.burst(t, 0.9, 300, 0.6, 0.6, p.input, 'lowpass'); }
        else if (c >= 12 && c < 20) { this.thump(t, 150, 60, 0.06, 0.25 * near + 0.05, p.input); this.burst(t, 0.04, 900, 0.9, 0.12 * near + 0.03, p.input); }
        else if (c >= 20) { this.thump(t, 110, 45, 0.1, 0.35 * near + 0.08, p.input); this.burst(t, 0.06, 1100, 0.8, 0.2 * near + 0.05, p.input); }
        else this.burst(t, 0.03, 2000, 1.2, 0.12 * near + 0.02, p.input);
        continue;
      }
      if (e.t === 'launch') {
        const p = this.place(e.x - listener.x, e.y - listener.y, 300), t = now + p.delay; p.output.connect(this.master);
        if (e.kind === 'radar') { // SAM: a long, heavy roar; the warning is faster and comes first
          this.tone(now, [1100, 0, 1100, 0, 1100, 0, 1100, 0, 1100], 0.05, 0.035);
          this.burst(t, 3.2, 420, 0.5, 0.9, p.input, 'lowpass'); this.burst(t, 0.5, 1400, 0.6, 0.4, p.input); this.thump(t, 70, 30, 0.5, 0.8, p.input);
        } else {
          this.burst(t, 1.6, 700, 0.5, 0.5, p.input, 'lowpass'); this.thump(t, 90, 40, 0.2, 0.5, p.input);
          this.tone(now, [1000, 0, 1000, 0, 1000, 0, 1000], 0.07, 0.03); // launch warning: four short pulses
        }
        this.duckFor(now, 0.8);
        continue;
      }
      if (e.t === 'rocket' || e.t === 'plaunch') { // our launches: a rushing whoosh, no warning tone
        const big = e.t === 'plaunch';
        this.burst(now, big ? 1.2 : 0.6, 900, 0.5, big ? 0.45 : 0.3, this.master, 'lowpass'); this.thump(now, 120, 50, 0.12, 0.3, this.master);
        continue;
      }
      if (e.t === 'rwr') { this.tone(now, e.what === 'track' ? [700, 0, 700] : [600], 0.09, 0.02); continue; }
      if (e.t === 'gunship') { if (++impacts > 4) continue; this.burst(now, 0.06, 2400, 3, 0.55, this.master); this.thump(now, 160, 60, 0.12, 0.6, this.master); continue; }
      if (e.t === 'cm') { this.burst(now, 0.08, 1500, 1, 0.25, this.master); this.burst(now + 0.12, 0.08, 1500, 1, 0.2, this.master); continue; }
      if (e.t === 'fire') {
        // the gun is on our own airframe: no delay, a sharp thump plus the mechanism
        const t = now + shots * 0.002; shots++;
        this.thump(t, 140, 48, 0.09, 0.55, this.master);
        this.burst(t, 0.05, 1600, 0.8, 0.35, this.master);
        this.burst(t + 0.012, 0.03, 4200, 3, 0.08, this.master);
      } else if (e.t === 'impact') {
        if (++impacts > 6) continue; // a burst arrives as a ripple, not 50 voices
        const p = this.place(e.x - listener.x, e.y - listener.y), t = now + p.delay;
        p.output.connect(this.master);
        if (e.mat === 'metal') { this.burst(t, 0.05, 2800, 4, e.pen ? 0.5 : 0.35, p.input); this.burst(t, 0.12, 900, 1, 0.25, p.input); }
        else if (e.mat === 'water') this.burst(t, 0.25, 1200, 0.6, 0.3, p.input);
        else { this.burst(t, 0.07, 1800, 0.9, 0.45, p.input); this.thump(t, 90, 40, 0.12, 0.3, p.input); }
      } else if (e.t === 'explode') {
        const p = this.place(e.x - listener.x, e.y - listener.y, 300), t = now + p.delay, s = e.size || 1;
        p.output.connect(this.crunch);
        this.burst(t, 0.08, 2500, 0.7, 0.9, p.input);
        this.burst(t, 1.4 * s, 260, 0.6, 0.9, p.input, 'lowpass');
        this.thump(t, 70, 28, 0.9 * s, 1.0, p.input);
        this.thump(t + 0.01, 45, 22, 1.2 * s, 0.7, p.input); // sub-bass
        if (!e.air) for (let i = 0; i < 10; i++) this.burst(t + 0.15 + Math.random() * 1.2, 0.03, 2000 + Math.random() * 3000, 2, 0.12, p.input);
        if (e.fuel) this.burst(t + 0.05, 2.5, 180, 0.5, 0.6, p.input, 'lowpass');
      } else if (e.t === 'collapse') { // masonry coming down: a long low rumble with clatter through it
        const p = this.place(e.x - listener.x, e.y - listener.y, 300), t = now + p.delay;
        p.output.connect(this.crunch);
        this.burst(t, 2.8, 180, 0.5, 0.8, p.input, 'lowpass'); this.thump(t, 55, 25, 1.4, 0.7, p.input);
        for (let i = 0; i < 16; i++) this.burst(t + 0.2 + Math.random() * 2, 0.04, 900 + Math.random() * 2200, 1.5, 0.12, p.input);
        this.lastLoud = now;
      } else if (e.t === 'result' && (e.what === 'COOKOFF')) {
        const p = this.place(e.x - listener.x, e.y - listener.y, 300); p.output.connect(this.crunch);
        for (let i = 0; i < 8; i++) { const t = now + p.delay + 0.3 + i * (0.25 + Math.random() * 0.5); this.burst(t, 0.12, 700, 0.8, 0.5, p.input); this.thump(t, 80, 35, 0.25, 0.4, p.input); }
      } else if (e.t === 'ui') {
        const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = e.what === 'lock' ? 1320 : 880; o.type = 'square';
        g.gain.setValueAtTime(0.03, now); g.gain.exponentialRampToValueAtTime(0.0005, now + 0.08); o.connect(g); g.connect(this.ui); o.start(now); o.stop(now + 0.1);
      }
    }
  }
  /** A short sequence of soft square pulses (0 = gap), each len seconds: warnings that never drone. */
  tone(t0, freqs, len, gain) {
    const ctx = this.ctx;
    freqs.forEach((f, i) => {
      if (!f) return;
      const t = t0 + i * len, o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
      o.type = 'square'; o.frequency.value = f; lp.type = 'lowpass'; lp.frequency.value = 1800;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.008); g.gain.setValueAtTime(gain, t + len * 0.8); g.gain.linearRampToValueAtTime(0, t + len * 0.95);
      o.connect(lp); lp.connect(g); g.connect(this.ui); o.start(t); o.stop(t + len);
    });
  }
  setVolume(v) { this.volume = v; if (this.out) this.out.gain.value = v; }
  /** Pull the world mix down under radio and warnings (about 5 dB), then let it back. */
  duckFor(t, dur) { const d = this.duck.gain; d.cancelScheduledValues(t); d.setTargetAtTime(0.56, t, 0.03); d.setTargetAtTime(1, t + dur, 0.25); }
  /** Radio: a squelch click, a short burst of band-limited static, a tail click. No voice. */
  radio(t) {
    this.burst(t, 0.012, 3200, 2, 0.12, this.ui);
    this.burst(t + 0.015, 0.22, 1600, 1.4, 0.05, this.ui);
    this.burst(t + 0.25, 0.02, 2600, 2, 0.08, this.ui);
    this.duckFor(t, 1.4);
  }
  /** Soft two-note chime (sine, not square): master caution. */
  chime(t, a = 660, b = 880) {
    for (const [f, dt] of [[a, 0], [b, 0.16]]) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain(); o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + dt); g.gain.linearRampToValueAtTime(0.07, t + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, t + dt + 0.35);
      o.connect(g); g.connect(this.ui); o.start(t + dt); o.stop(t + dt + 0.4);
    }
    this.duckFor(t, 0.6);
  }
  /** Ambience: wind gusts, birds while it is quiet, crackle near fires, engine-fire alarm, band-change click. */
  ambience(g, world, t) {
    // engine fire alarm: three short pulses every 4 s while burning (never a continuous tone)
    if (g.dmg && g.dmg.fire > 0 && !g.dmg.down && t - this.fireAlarmT > 4) { this.fireAlarmT = t; this.tone(t, [520, 0, 520, 0, 520], 0.09, 0.03); this.duckFor(t, 0.5); }
    if (g.band !== undefined && this.band >= 0 && g.band !== this.band) this.burst(t, 0.012, 3500, 3, 0.05, this.ui);
    this.band = g.band ?? -1;
    if (!world) return;
    // fire crackle from the nearest burning wreck within 350 m
    let near = 1e9, fx = 0, fy = 0;
    for (const u of world.units) if (u._glow && u._glow.a > 0.05) { const d = Math.hypot(u.x - g.x, u.y - g.y); if (d < near) { near = d; fx = u.x; fy = u.y; } }
    const dt = Math.min(0.1, t - (this.ambT || t)); this.ambT = t;
    if (near < 350) {
      this.crackle += dt * 14 * (1 - near / 350);
      while (this.crackle > 1) { this.crackle -= 1; const p = this.place(fx - g.x, fy - g.y, 200); p.output.connect(this.master); this.burst(t + Math.random() * 0.05, 0.015 + Math.random() * 0.03, 1500 + Math.random() * 3500, 1.5, 0.06 + Math.random() * 0.08, p.input); }
    }
    // birds: only after a minute without gunfire or blasts nearby; short chirps, quiet, from somewhere off to the side
    if (t - this.lastLoud > 60 && (g.alt ?? 30) < 60) {
      this.birdT -= dt;
      if (this.birdT <= 0) {
        this.birdT = 2 + Math.random() * 6;
        const pan = this.ctx.createStereoPanner(); pan.pan.value = Math.random() * 1.6 - 0.8; pan.connect(this.master);
        const n = 2 + (Math.random() * 4 | 0), f0 = 2400 + Math.random() * 1800;
        for (let i = 0; i < n; i++) {
          const s = t + i * (0.09 + Math.random() * 0.05), o = this.ctx.createOscillator(), gg = this.ctx.createGain(); o.type = 'sine';
          o.frequency.setValueAtTime(f0 * (1 + 0.15 * Math.random()), s); o.frequency.exponentialRampToValueAtTime(f0 * (0.7 + 0.5 * Math.random()), s + 0.05);
          gg.gain.setValueAtTime(0, s); gg.gain.linearRampToValueAtTime(0.008, s + 0.008); gg.gain.exponentialRampToValueAtTime(0.0003, s + 0.06);
          o.connect(gg); gg.connect(pan); o.start(s); o.stop(s + 0.07);
        }
      }
    }
  }
}
