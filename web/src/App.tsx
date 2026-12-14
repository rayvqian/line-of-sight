import { useEffect, useState, type CSSProperties } from 'react';
import {
  DEFAULT_THEME,
  MEASURE,
  MEASURE_KEY,
  MEASURE_VAR,
  SIZE,
  SIZE_KEY,
  SIZE_VAR,
  THEME_KEY,
  THEMES,
  type Theme,
} from './appearance';
import { SearchBox } from './SearchBox';
import { SessionList } from './SessionList';
import { SessionsPopover } from './SessionsPopover';
import { SessionView } from './SessionView';

export function nav(path: string): void {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

/** Absent, garbage, or a pre-2026-09-04 value (dark/system) means the
 *  default: the reader arrived from a terminal, so it is dark. */
function storedTheme(): Theme {
  const t = localStorage.getItem(THEME_KEY);
  return THEMES.some((x) => x.id === t) ? (t as Theme) : DEFAULT_THEME;
}

function ThemeRow({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <div className="row">
      Theme
      <span className="theme-toggle">
        {THEMES.map((t) => (
          <button key={t.id} className={`chip ${t.id === theme ? 'active' : ''}`}
            style={{ '--sw-bg': t.bg, '--sw-accent': t.accent } as CSSProperties}
            title={t.label} aria-label={t.label} aria-pressed={t.id === theme}
            onClick={() => setTheme(t.id)} />
        ))}
      </span>
    </div>
  );
}

function storedNum(key: string, r: { min: number; max: number; initial: number }): number {
  const n = parseFloat(localStorage.getItem(key) ?? '');
  return Number.isFinite(n) ? Math.min(r.max, Math.max(r.min, n)) : r.initial;
}

function TypeControls() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [size, setSize] = useState(() => storedNum(SIZE_KEY, SIZE));
  const [measure, setMeasure] = useState(() => storedNum(MEASURE_KEY, MEASURE));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.style.setProperty(SIZE_VAR, String(size));
    localStorage.setItem(SIZE_KEY, String(size));
  }, [size]);
  useEffect(() => {
    document.documentElement.style.setProperty(MEASURE_VAR, `${measure}rem`);
    localStorage.setItem(MEASURE_KEY, String(measure));
  }, [measure]);
  return (
    <>
      <button className="chip" title="Appearance" popoverTarget="type-controls">Aa</button>
      <div id="type-controls" className="type-controls" popover="auto">
        <ThemeRow theme={theme} setTheme={setTheme} />
        <label>
          Text size
          <input type="range" min={SIZE.min} max={SIZE.max} step={SIZE.step}
            value={size} onChange={(e) => setSize(e.currentTarget.valueAsNumber)} />
        </label>
        <label>
          Line width
          <input type="range" min={MEASURE.min} max={MEASURE.max} step={MEASURE.step}
            value={measure} onChange={(e) => setMeasure(e.currentTarget.valueAsNumber)} />
        </label>
        <button className="chip"
          onClick={() => { setTheme(DEFAULT_THEME); setSize(SIZE.initial); setMeasure(MEASURE.initial); }}>
          Default
        </button>
      </div>
    </>
  );
}

export function App() {
  const [loc, setLoc] = useState(location.pathname + location.search);
  useEffect(() => {
    const onPop = () => setLoc(location.pathname + location.search);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const path = loc.split('?')[0]!;
  const sessionId = path.startsWith('/s/') ? path.slice(3) : null;
  const params = new URLSearchParams(loc.split('?')[1] ?? '');
  const target = params.get('m');
  const query = params.get('q');
  return (
    <div className="app">
      <header className="topbar">
        <a href="/" className="brand" onClick={(e) => { e.preventDefault(); nav('/'); }}>
          Line of Sight
        </a>
        <SearchBox />
        <span className="topbar-tools">
          <TypeControls />
          {sessionId && <SessionsPopover current={sessionId} />}
        </span>
      </header>
      {sessionId
        ? <SessionView key={`${sessionId}:${target ?? ''}:${query ?? ''}`} id={sessionId}
            targetMessageId={target} highlightQuery={query} />
        : <SessionList />}
    </div>
  );
}
