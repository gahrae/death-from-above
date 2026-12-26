// @ts-check
// Player options with defaults, persisted in localStorage.
const KEY = 'dfa.settings.v1';
export const HUD_COLOURS = { amber: '#f0b860', green: '#9fe8a0' };
const DEFAULTS = {
  hudColour: 'amber',       // 'amber' | 'green'
  assist: 'full',           // aiming assist: 'full' | 'partial' | 'off'
  autoCountermeasures: false,
  mapPauses: false,
  masterVolume: 0.8,
  grain: false,
  vignette: true,
  showFps: false,
  bindings: {
    up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'],
    climb: ['KeyR'], descend: ['KeyF'], noseLock: ['ShiftLeft', 'ShiftRight'],
    weapon1: ['Digit1'], weapon2: ['Digit2'], weapon3: ['Digit3'], weapon4: ['Digit4'],
    wing1: ['Digit6'], wing2: ['Digit7'], wing3: ['Digit8'], wing4: ['Digit9'], wing5: ['Digit0'],
    salvo: ['Tab'], lock: ['KeyT'], prevTarget: ['KeyQ'], nextTarget: ['KeyE'],
    countermeasures: ['Space'], loadout: ['KeyL'], mark: ['KeyC'], radio: ['KeyV'], map: ['KeyM'], winch: ['KeyG'],
    pause: ['Escape', 'KeyP'], dev: ['Backquote'], grid: ['F2'],
  },
};
export const settings = load();
function load() {
  let saved = {};
  try { saved = JSON.parse(globalThis.localStorage?.getItem(KEY) || '{}'); } catch {}
  return { ...structuredClone(DEFAULTS), ...saved, bindings: { ...DEFAULTS.bindings, ...(saved.bindings || {}) } };
}
export function saveSettings() { try { globalThis.localStorage?.setItem(KEY, JSON.stringify(settings)); } catch {} }
export function resetSettings() { Object.assign(settings, structuredClone(DEFAULTS)); saveSettings(); }
export const hudColour = () => HUD_COLOURS[settings.hudColour] || HUD_COLOURS.amber;
