/** Hülle: obere Leiste, Arbeitsbereich mit Panels, Befehlspalette, Tastenkürzel. */
import { useEffect, useState } from 'react';
import type { FunctionComponent } from 'react';
import { DockviewReact, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import { Search, Sun, Moon, MoonStar } from 'lucide-react';
import { PANELS } from '../panels/registry';
import { CommandPalette } from './CommandPalette';
import { useSettings } from './store';
import { useT, UI_LANGS, type UiLang } from './i18n';
import { applyTheme } from '../theme/theme';
import { getDockApi, setDockApi } from './workspaceApi';
import { PRESETS, applyPreset, restoreCurrent, saveCurrent } from './layouts';

const components = Object.fromEntries(PANELS.map((p) => [p.id, p.component])) as Record<string, FunctionComponent<IDockviewPanelProps>>;

export function App() {
  const t = useT();
  const scheme = useSettings((s) => s.scheme);
  const setScheme = useSettings((s) => s.setScheme);
  const uiLang = useSettings((s) => s.uiLang);
  const setUiLang = useSettings((s) => s.setUiLang);
  const [palette, setPalette] = useState(false);

  useEffect(() => applyTheme(scheme), [scheme]);
  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onReady = (event: DockviewReadyEvent) => {
    setDockApi(event.api);
    if (!restoreCurrent(event.api)) applyPreset(event.api, 'study');
    event.api.onDidLayoutChange(() => saveCurrent(event.api));
  };

  const nextScheme = scheme === 'light' ? 'dark' : scheme === 'dark' ? 'black' : 'light';
  const SchemeIcon = scheme === 'light' ? Sun : scheme === 'dark' ? Moon : MoonStar;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-band" aria-hidden />
          <span className="brand-name">{t('app.name')}</span>
        </div>
        <button type="button" className="search-trigger" onClick={() => setPalette(true)}>
          <Search size={15} />
          <span>{t('app.search')}</span>
          <kbd>⌘K</kbd>
        </button>
        <div className="topbar-actions">
          <select
            aria-label={t('app.layout')}
            value=""
            onChange={(e) => {
              const d = getDockApi();
              if (d && e.target.value) applyPreset(d, e.target.value);
            }}
          >
            <option value="">{t('app.layout')}</option>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {t(p.titleKey)}
              </option>
            ))}
          </select>
          <select aria-label="Sprache" value={uiLang} onChange={(e) => setUiLang(e.target.value as UiLang)}>
            {UI_LANGS.map((l) => (
              <option key={l} value={l}>
                {l.toUpperCase()}
              </option>
            ))}
          </select>
          <button type="button" className="icon-btn" onClick={() => setScheme(nextScheme)} aria-label={t(`app.theme.${nextScheme}`)} title={t(`app.theme.${nextScheme}`)}>
            <SchemeIcon size={16} />
          </button>
        </div>
      </header>
      <main className="workspace">
        <DockviewReact className="dockview-theme-light sozzini-dock" components={components} onReady={onReady} />
      </main>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
