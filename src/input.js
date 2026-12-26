// @ts-check
// Keyboard, mouse and gamepad. Actions come from settings.bindings; edge-triggered "pressed" is cleared each sim tick.
import { settings } from './settings.js';

export class Input {
  /** @param {HTMLElement} el */
  constructor(el) {
    this.el = el;
    this.down = new Set();      // KeyboardEvent.code values held
    this.pressedCodes = new Set();
    this.mouse = { x: 0, y: 0, buttons: 0, pressed: 0, wheel: 0, inside: false };
    this.pad = null;
    const prevent = new Set(['Tab', 'Space', 'F2', 'Backquote']);
    addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (prevent.has(e.code)) e.preventDefault();
      if (!e.repeat) this.pressedCodes.add(e.code);
      this.down.add(e.code);
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => { this.down.clear(); this.mouse.buttons = 0; });
    el.addEventListener('mousemove', (e) => { const r = el.getBoundingClientRect(); this.mouse.x = (e.clientX - r.left) * (el.clientWidth ? /** @type {any} */ (el).width / el.clientWidth : 1); this.mouse.y = (e.clientY - r.top) * (el.clientHeight ? /** @type {any} */ (el).height / el.clientHeight : 1); this.mouse.inside = true; });
    el.addEventListener('mouseleave', () => { this.mouse.inside = false; });
    el.addEventListener('mousedown', (e) => { this.mouse.buttons |= 1 << e.button; this.mouse.pressed |= 1 << e.button; e.preventDefault(); });
    addEventListener('mouseup', (e) => { this.mouse.buttons &= ~(1 << e.button); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => { this.mouse.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
  }
  /** Is a bound action held? */
  held(action) { const b = settings.bindings[action]; return !!b && b.some((c) => this.down.has(c)); }
  /** Was a bound action pressed since the last endTick()? */
  pressed(action) { const b = settings.bindings[action]; return !!b && b.some((c) => this.pressedCodes.has(c)); }
  /** Poll the first connected gamepad (call once per frame). */
  pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    this.pad = null;
    for (const p of pads) if (p && p.connected) { this.pad = p; break; }
  }
  /** Consume wheel steps accumulated since the last call. */
  takeWheel() { const w = this.mouse.wheel; this.mouse.wheel = 0; return w; }
  endTick() { this.pressedCodes.clear(); this.mouse.pressed = 0; }
}
