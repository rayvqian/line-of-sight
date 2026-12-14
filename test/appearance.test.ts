import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME,
  MEASURE,
  MEASURE_KEY,
  MEASURE_VAR,
  NON_DEFAULT_THEMES,
  SIZE,
  SIZE_KEY,
  SIZE_VAR,
  THEME_KEY,
  THEMES,
  prePaintScript,
} from '../web/src/appearance.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function runPrePaint(storage: Record<string, string | null>, throwOnRead = false) {
  const dataset: Record<string, string> = {};
  const props: Record<string, string> = {};
  vm.runInNewContext(prePaintScript(), {
    document: {
      documentElement: {
        dataset,
        style: { setProperty: (k: string, v: string) => { props[k] = v; } },
      },
    },
    localStorage: {
      getItem: (k: string) => {
        if (throwOnRead) throw new Error('SecurityError');
        return storage[k] ?? null;
      },
    },
  });
  return { dataset, props };
}

describe('appearance single source of truth', () => {
  it('DEFAULT_THEME is THEMES[0] and gruvbox; theme order is load-bearing', () => {
    expect(DEFAULT_THEME).toBe(THEMES[0].id);
    expect(DEFAULT_THEME).toBe('gruvbox');
  });

  it('styles.css :root[data-theme] selectors are exactly the non-default themes, ignoring order', () => {
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
    const cssThemes = [...css.matchAll(/:root\[data-theme="([^"]+)"\]/g)].map((m) => m[1]!);
    expect([...cssThemes].sort()).toEqual([...NON_DEFAULT_THEMES].sort());
  });

  it('styles.css falls back to the SIZE and MEASURE initials', () => {
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
    expect(css).toContain(`var(${SIZE_VAR}, ${SIZE.initial})`);
    expect(css).toContain(`var(${MEASURE_VAR}, ${MEASURE.initial}rem)`);
  });

  it('web/index.html source does not duplicate appearance storage keys', () => {
    const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
    expect(html).not.toContain(THEME_KEY);
    expect(html).not.toContain(SIZE_KEY);
    expect(html).not.toContain(MEASURE_KEY);
  });

  it('prePaintScript emits a classic script: document and localStorage only, no imports', () => {
    const src = prePaintScript();
    expect(src).toContain('document.documentElement');
    expect(src).toContain('localStorage.getItem');
    expect(src).not.toMatch(/\bimport\b|\brequire\s*\(/);
  });

  it('prePaintScript applies every non-default theme and ignores default/unknown values', () => {
    for (const id of NON_DEFAULT_THEMES) {
      expect(runPrePaint({ [THEME_KEY]: id }).dataset.theme).toBe(id);
    }
    for (const ignored of [DEFAULT_THEME, 'dark', 'system', '', null]) {
      expect(runPrePaint({ [THEME_KEY]: ignored }).dataset.theme).toBeUndefined();
    }
  });

  it('prePaintScript applies in-range size/measure and skips out-of-range or broken storage', () => {
    expect(runPrePaint({ [SIZE_KEY]: String(SIZE.min), [MEASURE_KEY]: String(MEASURE.min) }).props)
      .toEqual({ [SIZE_VAR]: String(SIZE.min), [MEASURE_VAR]: `${MEASURE.min}rem` });
    expect(runPrePaint({ [SIZE_KEY]: String(SIZE.max), [MEASURE_KEY]: String(MEASURE.max) }).props)
      .toEqual({ [SIZE_VAR]: String(SIZE.max), [MEASURE_VAR]: `${MEASURE.max}rem` });
    expect(runPrePaint({ [SIZE_KEY]: String(SIZE.min - 0.01), [MEASURE_KEY]: String(MEASURE.max + 1) }).props)
      .toEqual({});
    expect(runPrePaint({}, true)).toEqual({ dataset: {}, props: {} });
  });
});
