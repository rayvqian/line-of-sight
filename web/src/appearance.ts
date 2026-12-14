// DEFAULT_THEME is THEMES[0] (bare :root). Order is load-bearing; do not reorder casually.
export const THEMES = [
  { id: 'gruvbox', label: 'Gruvbox Dark Hard', bg: '#1d2021', accent: '#83a598' },
  { id: 'catppuccin', label: 'Catppuccin Mocha', bg: '#1e1e2e', accent: '#89b4fa' },
  { id: 'tokyo-night', label: 'Tokyo Night', bg: '#1a1b26', accent: '#7aa2f7' },
  { id: 'dracula', label: 'Dracula', bg: '#282a36', accent: '#bd93f9' },
  { id: 'light', label: 'Light', bg: '#fbfaf8', accent: '#0969da' },
] as const;

export type Theme = (typeof THEMES)[number]['id'];
export const DEFAULT_THEME: Theme = THEMES[0].id;
export const NON_DEFAULT_THEMES: readonly Theme[] = THEMES.slice(1).map((t) => t.id);

export const THEME_KEY = 'sight:theme';
export const SIZE_KEY = 'sight:font-scale';
export const MEASURE_KEY = 'sight:measure';

export const SIZE_VAR = '--font-scale';
export const MEASURE_VAR = '--measure';

// Size x0.85-1.3 covers 16-21.5px across macOS scaling tiers; measure 30-60rem = 66-133 latin chars.
export const SIZE = { min: 0.85, max: 1.3, step: 0.05, initial: 1 } as const;
export const MEASURE = { min: 30, max: 60, step: 1, initial: 45 } as const;

/** Vite injects this string as a classic <head> script in index.html. It has no
 *  module scope: interpolate values here, and do not emit imports. React mounts
 *  only after the first paint, so without it a dark theme flashes white and a
 *  changed font size or line width jumps layout. */
export function prePaintScript(): string {
  const nonDefault = JSON.stringify(NON_DEFAULT_THEMES);
  return `(function(){try{` +
    `var d=document.documentElement;` +
    `var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});` +
    `if(${nonDefault}.indexOf(t)!==-1)d.dataset.theme=t;` +
    `var s=parseFloat(localStorage.getItem(${JSON.stringify(SIZE_KEY)}));` +
    `var m=parseFloat(localStorage.getItem(${JSON.stringify(MEASURE_KEY)}));` +
    // Out-of-range stored values are skipped, not clamped; CSS defaults apply until TypeControls mounts.
    `if(s>=${SIZE.min}&&s<=${SIZE.max})d.style.setProperty(${JSON.stringify(SIZE_VAR)},String(s));` +
    `if(m>=${MEASURE.min}&&m<=${MEASURE.max})d.style.setProperty(${JSON.stringify(MEASURE_VAR)},m+'rem');` +
    `}catch(e){}})();`;
}
