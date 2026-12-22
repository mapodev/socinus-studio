/**
 * Shell: top bar (with the in-app menu bar on Windows/Linux), first-steps strip, workspace with
 * panels (session restored on start, one window of several — see `windows/workspace.ts`), one box (⌘K), settings (⌘,), keyboard shortcuts and the
 * native macOS menu.
 */
import { lazy, Suspense, useEffect, useRef } from 'react';
import type { FunctionComponent } from 'react';
import { DockviewReact, type DockviewReadyEvent, type IDockviewPanelProps } from 'dockview-react';
import { Search, Settings2 } from 'lucide-react';
import { PANELS } from '../panels/registry';
import { CommandPalette } from './CommandPalette';
import { HintStrip } from './HintStrip';
import { RecoveryNotice } from './RecoveryNotice';
import { FolderAccessNotice } from './FolderAccessNotice';
import { ModuleDrop } from '../panels/modules/ModuleDrop';
import { RefHoverHost } from './RefHoverCard';
import { WindowControls, useWindowState } from './WindowControls';
import { PLATFORM } from './platform';
import { useSettings } from './store';
import { useT } from './i18n';
import { useUi } from './ui';
import { applyTheme, msUntilEveningSwitch, resolveScheme } from '../theme/theme';
import { markStartup, setEditionOrder, setEditionTitleLang } from '../ipc/api';
import { ThemeSwitch } from './ThemeSwitch';
import { applyZoom } from './zoom';
import { getDockApi, openPanel, retitlePanels, setDockApi } from './workspaceApi';
import { connectWindow, flushLayout, restoreWorkspace, startWindowSync } from './windows/workspace';
import { connectTabMenus, tabContextMenu } from './windows/tabMenu';
import { DOCK_THEME, dndStrategyFor } from './windows/tabDrag';
import { actionForKey, formatKeys, IS_MAC, runAction } from './actions';
import { AppMenuBar, MenuDialogs } from './menu/AppMenu';
import { installMenuActions } from './menu/menuActions';
import { connectDockContext, connectNativeMenu } from './menu/native';
import { startHistoryRecorder } from './recent';
import { startLookupRecorder } from '../panels/trainer/lookups';
import { startPlaceRecorder } from './sync/place';
import { startPrefsSync } from './sync/prefs';
import { startQuitSave } from './quitSave';
import { SessionChip } from './sessions/SessionChip';
import { TaskChecklist } from './tasks/TaskChecklist';
import { connectTasks } from './tasks/tasks';
import './sessions/contextMenu';
import { startQuickBridge } from '../quick/bridge';
import { startDeepLinks } from './deeplinks';
import { UndoButtons } from './undo/UndoButtons';
import { isRedoAlias, startUndo, undoRoute } from './undo/keys';
import { UpdateDialog } from './updates/UpdateDialog';
import './texts';
import './readerOptions.css';
// The settings styles also dress the update notes, the focus bar and settings parts inside panels.
import './settings.css';
import { connectFocusMode, useFocusMode } from './appearance/focusMode';
import { FocusBar } from './appearance/FocusBar';
import { useFocusTypography } from './appearance/focusReading';
import { useReadingVars } from './appearance/ReadingAppearance';
import { withBoundary } from './log/PanelBoundary';
import { OPEN_DATA_PANELS } from './openData';
import { ReportHint } from './log/ReportHint';
import { ForumHint } from './forum/ForumHint';
import { SyncIndicator } from './sync/SyncIndicator';
import { NowPlaying } from './audio/NowPlaying';
import { startLiveEndedNotice } from './liveEnded';
import { CrashHost } from './crash/CrashReportDialog';
import { CrashNotice } from './crash/CrashNotice';
import { pinDockViews } from './dockScroll';

// Every panel behind an error boundary: a failing panel shows a notice and logs, the window stays.
const components = Object.fromEntries(PANELS.map((p) => [p.id, withBoundary(p.component, OPEN_DATA_PANELS.has(p.id))])) as Record<
  string,
  FunctionComponent<IDockviewPanelProps>
>;
const KNOWN_PANELS: ReadonlySet<string> = new Set(PANELS.map((p) => p.id));

installMenuActions();

/** Shortcuts that also work while typing in a text field. */
const GLOBAL_IN_INPUTS = new Set([
  'zoom-in', 'zoom-out', 'zoom-reset', 'close-all', 'palette', 'settings', 'new-note', 'new-deck', 'search', 'shortcuts', 'home', 'close-panel', 'context-rail',
  'find-everywhere', 'find-in-panel', 'goto-passage', 'fullscreen', 'next-panel', 'prev-panel', 'print', 'ask', 'notes', 'new-window',
  // audiobook transport (function keys type nothing): notes can be taken while listening
  'audiobook-play-pause', 'audiobook-skip-back', 'audiobook-skip-forward', 'audiobook-prev-chapter', 'audiobook-next-chapter',
]);

/** Settings (⌘,) load on first open: their code (MCP, sync, backup, licences) is not part of the start chunk. */
const SettingsDialog = lazy(() => import('./SettingsDialog').then((m) => ({ default: m.SettingsDialog })));

function SettingsHost() {
  const open = useUi((s) => s.settings !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <SettingsDialog />
    </Suspense>
  );
}

export function App() {
  const t = useT();
  const scheme = useSettings((s) => s.scheme);
  const themeMode = useSettings((s) => s.themeMode);
  const eveningStart = useSettings((s) => s.evening.start);
  const eveningEnd = useSettings((s) => s.evening.end);
  const eveningScheme = useSettings((s) => s.evening.scheme);
  const zoom = useSettings((s) => s.zoom);
  const editionOrder = useSettings((s) => s.editionOrder);
  const uiLang = useSettings((s) => s.uiLang);
  const verseNumbers = useSettings((s) => s.verseNumbers);
  const redLetters = useSettings((s) => s.redLetters);
  const paragraphs = useSettings((s) => s.paragraphs);
  const showHighlights = useSettings((s) => s.showHighlights);
  const headings = useSettings((s) => s.headings);
  const notes = useSettings((s) => s.notes);
  const openPalette = useUi((s) => s.openPalette);
  const focusMode = useFocusMode((s) => s.active);
  const focusStyle = useFocusTypography(focusMode);
  const { maximized, fullscreen } = useWindowState();
  const workspace = useRef<HTMLElement>(null);
  useEffect(() => (workspace.current ? pinDockViews(workspace.current) : undefined), []);
  useEffect(() => startLiveEndedNotice(), []);

  useEffect(() => applyTheme(scheme, document.documentElement, true), [scheme]);
  // "Automatic (System)" follows the OS appearance live; "Automatic (time of day)" the local clock:
  // a timer for the next switch, re-checked when the window comes back (timers sleep with the Mac).
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const evening = { start: eveningStart, end: eveningEnd, scheme: eveningScheme };
    let timer: number | undefined;
    const sync = () => {
      useSettings.getState().setEffectiveScheme(resolveScheme(themeMode, mq.matches, evening));
      if (themeMode !== 'evening') return;
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, msUntilEveningSwitch(new Date(), evening));
    };
    sync();
    if (themeMode === 'system') {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    if (themeMode !== 'evening') return;
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [themeMode, eveningStart, eveningEnd, eveningScheme]);
  useEffect(() => applyZoom(zoom), [zoom]);
  useReadingVars();
  useEffect(() => setEditionOrder(editionOrder), [editionOrder]);
  const prevLang = useRef(uiLang);
  useEffect(() => {
    document.documentElement.lang = uiLang;
    setEditionTitleLang(uiLang);
    const dock = getDockApi();
    if (dock && prevLang.current !== uiLang) retitlePanels(dock, prevLang.current, uiLang);
    prevLang.current = uiLang;
  }, [uiLang]);
  useEffect(() => {
    const c = document.documentElement.classList;
    c.toggle('ro-no-vnum', !verseNumbers);
    c.toggle('ro-no-red', !redLetters);
    c.toggle('ro-paragraphs', paragraphs);
    c.toggle('ro-no-hl', !showHighlights);
    c.toggle('ro-no-head', !headings);
    c.toggle('ro-no-notes', !notes);
  }, [verseNumbers, redLetters, paragraphs, showHighlights, headings, notes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Shortcuts need a modifier (or are function keys); keys a panel already used are left alone.
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey || e.altKey || /^F\d+$/.test(e.key))) return;
      const id = actionForKey(e) ?? (isRedoAlias(e, IS_MAC) ? 'edit-redo' : null);
      if (!id) return;
      const target = e.target as HTMLElement | null;
      // Undo/redo stay with a field only if it has its own typing undo; on a checkbox, slider or
      // select they are app undo (Windows/Linux: no native menu item takes the key).
      const typing =
        id === 'edit-undo' || id === 'edit-redo'
          ? undoRoute(target) !== 'app'
          : !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing && !GLOBAL_IN_INPUTS.has(id)) return;
      e.preventDefault();
      runAction(id);
    };
    window.addEventListener('keydown', onKey);
    const disconnect = connectNativeMenu();
    // Undo state of this window, ⌘Z routing between text fields and the app timeline.
    const stopUndo = startUndo();
    const stopHistory = startHistoryRecorder();
    // Looked-up words for the trainer's deck source (N13).
    const stopLookups = startLookupRecorder();
    // Reading place and shared preferences for the other devices of the sync file (spec §7.4, §7.6).
    const stopPlace = startPlaceRecorder();
    const stopPrefs = startPrefsSync();
    // Quitting writes the edits the editors still hold first (Rust waits for the answer).
    const stopQuitSave = startQuitSave();
    // Quick lookup (N44): open what the popup/tray left here; keep the tray menu current.
    const stopQuick = startQuickBridge();
    // Settings and link groups shared with the other windows; the window list for the menus.
    const stopWindows = startWindowSync();
    // socinusstudio:// links and opened study packs (N45, N53).
    const stopLinks = startDeepLinks();
    // Save once more when the window goes away (layout changes are saved shortly after they happen).
    window.addEventListener('beforeunload', flushLayout);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', flushLayout);
      disconnect();
      stopUndo();
      stopHistory();
      stopLookups();
      stopPlace();
      stopPrefs();
      stopQuitSave();
      stopQuick();
      stopWindows();
      stopLinks();
    };
  }, []);

  const onReady = (event: DockviewReadyEvent) => {
    setDockApi(event.api);
    connectDockContext(event.api);
    connectFocusMode(event.api);
    // Menus of the tab strip: tabs (through `getTabContextMenuItems`) and its empty part.
    connectTabMenus(event.api);
    // Task checklists (FEATURES L05) tick from the window's panels, link groups and actions.
    connectTasks(event.api);
    // This window's layout from the session; zero-config first run: the study layout at John 1.
    void restoreWorkspace(event.api, KNOWN_PANELS).then(() => {
      markStartup('workspace-restored');
      connectWindow(event.api, KNOWN_PANELS);
    });
  };

  return (
    <div className={`app${focusMode ? ' focus-mode' : ''}`} style={focusStyle}>
      <FocusBar macWindowed={PLATFORM === 'macos' && !fullscreen} controls={PLATFORM !== 'macos' && <WindowControls maximized={maximized} />} />
      {/* The whole bar drags the window ("deep"); its buttons stay clickable. Double-click zooms. */}
      <header className={`topbar platform-${PLATFORM}${fullscreen ? ' is-fullscreen' : ''}`} data-tauri-drag-region="deep">
        <div className="topbar-left">
          <button type="button" className={`brand${PLATFORM === 'macos' ? '' : ' compact'}`} onClick={() => openPanel('home', {}, { reuse: true })} title={t('action.home')} aria-label={t('app.name')}>
            <span className="brand-band" aria-hidden />
            <span className="brand-name">{t('app.name')}</span>
          </button>
          <AppMenuBar />
          <SessionChip />
        </div>
        <button type="button" className="search-trigger" onClick={() => openPalette()}>
          <Search size={15} />
          <span>{t('app.search')}</span>
          <kbd>{formatKeys('mod+k')}</kbd>
        </button>
        <div className="topbar-actions">
          <NowPlaying />
          <UndoButtons />
          <SyncIndicator />
          <ThemeSwitch />
          <button type="button" className="icon-btn" onClick={() => runAction('settings')} aria-label={t('action.settings')} title={`${t('action.settings')} (${formatKeys('mod+,')})`}>
            <Settings2 size={16} />
          </button>
          {PLATFORM !== 'macos' && <WindowControls maximized={maximized} />}
        </div>
      </header>
      <RecoveryNotice />
      <FolderAccessNotice />
      <CrashNotice />
      <HintStrip />
      <main className="workspace" ref={workspace}>
        <DockviewReact
          className="dockview-theme-light sozzini-dock"
          theme={DOCK_THEME}
          dndStrategy={dndStrategyFor(PLATFORM)}
          components={components}
          onReady={onReady}
          getTabContextMenuItems={tabContextMenu}
        />
      </main>
      <CommandPalette />
      <MenuDialogs />
      <SettingsHost />
      <ModuleDrop />
      <RefHoverHost />
      <UpdateDialog />
      <ReportHint />
      <ForumHint />
      <TaskChecklist />
      <CrashHost />
    </div>
  );
}
