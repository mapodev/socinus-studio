/**
 * Shell: top bar, first-steps strip, workspace with panels (session restored on start),
 * one box (⌘K), settings (⌘,), keyboard shortcuts and the native menu.
 */
import { useEffect } from 'react';
import type { FunctionComponent } from 'react';
import { DockviewReact, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import { Search, Settings2 } from 'lucide-react';
import { PANELS } from '../panels/registry';
import { CommandPalette } from './CommandPalette';
import { SettingsDialog } from './SettingsDialog';
import { HintStrip } from './HintStrip';
import { ModuleDrop } from '../panels/modules/ModuleDrop';
import { RefHoverHost } from './RefHoverCard';
import { WindowControls, useWindowState } from './WindowControls';
import { PLATFORM } from './platform';
import { useSettings } from './store';
import { useT } from './i18n';
import { useUi } from './ui';
import { applyTheme, resolveScheme } from '../theme/theme';
import { setEditionOrder } from '../ipc/api';
import { ThemeSwitch } from './ThemeSwitch';
import { applyZoom } from './zoom';
import { getDockApi, openPanel, setDockApi } from './workspaceApi';
import { applyPreset, restoreCurrent, saveCurrent } from './layouts';
import { actionForKey, connectNativeMenu, formatKeys, runAction } from './actions';
import { startHistoryRecorder } from './recent';
import './texts';
import './readerOptions.css';

const components = Object.fromEntries(PANELS.map((p) => [p.id, p.component])) as Record<string, FunctionComponent<IDockviewPanelProps>>;
const KNOWN_PANELS: ReadonlySet<string> = new Set(PANELS.map((p) => p.id));

/** Shortcuts that also work while typing in a text field. */
const GLOBAL_IN_INPUTS = new Set(['zoom-in', 'zoom-out', 'zoom-reset', 'close-all', 'palette', 'settings', 'new-note', 'new-deck', 'search', 'shortcuts', 'home', 'close-panel', 'context-rail']);

export function App() {
  const t = useT();
  const scheme = useSettings((s) => s.scheme);
  const themeMode = useSettings((s) => s.themeMode);
  const zoom = useSettings((s) => s.zoom);
  const editionOrder = useSettings((s) => s.editionOrder);
  const uiLang = useSettings((s) => s.uiLang);
  const verseNumbers = useSettings((s) => s.verseNumbers);
  const redLetters = useSettings((s) => s.redLetters);
  const paragraphs = useSettings((s) => s.paragraphs);
  const showHighlights = useSettings((s) => s.showHighlights);
  const openPalette = useUi((s) => s.openPalette);
  const { maximized, fullscreen } = useWindowState();

  useEffect(() => applyTheme(scheme, document.documentElement, true), [scheme]);
  // "Automatic": follow the OS appearance live.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => useSettings.getState().setEffectiveScheme(resolveScheme(themeMode, mq.matches));
    sync();
    if (themeMode !== 'system') return;
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [themeMode]);
  useEffect(() => applyZoom(zoom), [zoom]);
  useEffect(() => setEditionOrder(editionOrder), [editionOrder]);
  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);
  useEffect(() => {
    const c = document.documentElement.classList;
    c.toggle('ro-no-vnum', !verseNumbers);
    c.toggle('ro-no-red', !redLetters);
    c.toggle('ro-paragraphs', paragraphs);
    c.toggle('ro-no-hl', !showHighlights);
  }, [verseNumbers, redLetters, paragraphs, showHighlights]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const id = actionForKey(e);
      if (!id) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing && !GLOBAL_IN_INPUTS.has(id)) return;
      e.preventDefault();
      runAction(id);
    };
    window.addEventListener('keydown', onKey);
    const disconnect = connectNativeMenu();
    const stopHistory = startHistoryRecorder();
    // Save once more when the window goes away (layout changes are saved as they happen).
    const save = () => {
      const d = getDockApi();
      if (d) saveCurrent(d);
    };
    window.addEventListener('beforeunload', save);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', save);
      disconnect();
      stopHistory();
    };
  }, []);

  const onReady = (event: DockviewReadyEvent) => {
    setDockApi(event.api);
    // Zero-config first run (or nothing restorable): the study layout at John 1.
    if (!restoreCurrent(event.api, KNOWN_PANELS)) applyPreset(event.api, 'study');
    event.api.onDidLayoutChange(() => saveCurrent(event.api));
  };

  return (
    <div className="app">
      {/* The whole bar drags the window ("deep"); its buttons stay clickable. Double-click zooms. */}
      <header className={`topbar platform-${PLATFORM}${fullscreen ? ' is-fullscreen' : ''}`} data-tauri-drag-region="deep">
        <button type="button" className="brand" onClick={() => openPanel('home', {}, { reuse: true })} title={t('action.home')}>
          <span className="brand-band" aria-hidden />
          <span className="brand-name">{t('app.name')}</span>
        </button>
        <button type="button" className="search-trigger" onClick={() => openPalette()}>
          <Search size={15} />
          <span>{t('app.search')}</span>
          <kbd>{formatKeys('mod+k')}</kbd>
        </button>
        <div className="topbar-actions">
          <ThemeSwitch />
          <button type="button" className="icon-btn" onClick={() => runAction('settings')} aria-label={t('action.settings')} title={`${t('action.settings')} (${formatKeys('mod+,')})`}>
            <Settings2 size={16} />
          </button>
          {PLATFORM !== 'macos' && <WindowControls maximized={maximized} />}
        </div>
      </header>
      <HintStrip />
      <main className="workspace">
        <DockviewReact className="dockview-theme-light sozzini-dock" components={components} onReady={onReady} />
      </main>
      <CommandPalette />
      <SettingsDialog />
      <ModuleDrop />
      <RefHoverHost />
    </div>
  );
}
