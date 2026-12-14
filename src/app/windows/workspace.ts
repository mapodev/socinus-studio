/**
 * Browser-like windows in the shell: one app, several windows, each a full workspace.
 *
 * - Start: a window restores its own layout from the session (Rust, `window_start`), takes panels
 *   moved into it, or starts with the home page; the main window falls back to the layout in the
 *   local storage (older versions) and the study preset.
 * - Moving panels: tab context menu ("Move to new window", "Move to window …"), Window menu, and
 *   dragging a tab (`tabDrag.ts`): out of the window (new window at the drop point) or onto another
 *   window (added where it was dropped). A secondary window closes with its last panel.
 * - Sessions: every window hosts its own session (`../sessions/`): link groups, layout, name.
 * - Shared state: settings everywhere, link groups only between windows linked on purpose
 *   (`sync.ts`); user data already reaches every window (`user-data-changed` is sent to all).
 * - Window titles name the session (or, before it has a name, the panels), so the Window menu,
 *   Dock and taskbar tell windows apart.
 */
import type { BuiltInContextMenuItem, DockviewApi, GetTabContextMenuItemsParams, IDockviewPanel } from 'dockview-react';
import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { inTauri } from '../../ipc/api';
import { trackSave } from '../autosave';
import {
  MERGE_INTO,
  PANEL_ADOPTED,
  PANELS_PLACED,
  RECEIVE_PANELS,
  STATE_SYNC,
  WINDOWS_CHANGED,
  currentLabel,
  emitAll,
  emitToWindow,
  listenAll,
  listenHere,
  windowsApi,
  type PanelTransfer,
  type WindowInfo,
} from '../../ipc/windows';
import { addTexts, translate } from '../i18n';
import { errorTextNow } from '../userData';
import { applyPreset, restoreCurrent, restoreLayout, saveCurrent } from '../layouts';
import { setSettingsStateSync, useLinks, useSettings } from '../store';
import { useUi } from '../ui';
import { getDockApi } from '../workspaceApi';
import { startStateSync, type SyncMessage, type SyncedStore } from './sync';
import { sessionWindowTitle } from '../sessions/model';
import { attachLinkSync, beginSession, currentLinks, initialLinkChannel, newSessionWindow, startSession, useSession } from '../sessions/sessions';
import { addTransfers, allTransfers, panelTransfer, validTransfer } from './transfer';
import { connectTabDrag } from './tabDrag';
import { NEW_PANEL_MIME } from './mime';
import { awaitPlacement, captureTabClose, closePanel, notePlaced, quietly, recordMove, removingQuietly, snapshotPanel } from '../undo/handlers/panels';
import { closeAllRecorded, noteReceived, recordLayoutChange, trackMerge } from '../undo/handlers/layout';
import { knownPanels } from '../undo/handlers/known';
import { closeAllPanels } from '../actions';

addTexts({
  de: {
    'window.moveToNew': 'In neues Fenster verschieben',
    'window.moveTo': 'In Fenster verschieben: {title}',
    'window.closePanel': 'Panel schließen',
    'window.closeOthers': 'Andere Panels in dieser Gruppe schließen',
    'window.closeLeft': 'Panels links schließen',
    'window.closeRight': 'Panels rechts schließen',
    'window.closeGroup': 'Alle Panels dieser Gruppe schließen',
    'window.closeAll': 'Alle Panels im Fenster schließen',
    'window.duplicate': 'Panel duplizieren',
    'window.maximize': 'Gruppe maximieren',
    'window.restore': 'Maximierung aufheben',
    'window.new': 'Neues Fenster',
    'window.mergeAll': 'Alle Fenster zusammenführen',
    'window.moveFailed': 'Das Panel konnte nicht verschoben werden: {error}',
  },
  en: {
    'window.moveToNew': 'Move to New Window',
    'window.moveTo': 'Move to Window: {title}',
    'window.closePanel': 'Close Panel',
    'window.closeOthers': 'Close Other Panels in This Group',
    'window.closeLeft': 'Close Panels to the Left',
    'window.closeRight': 'Close Panels to the Right',
    'window.closeGroup': 'Close All Panels in This Group',
    'window.closeAll': 'Close All Panels in Window',
    'window.duplicate': 'Duplicate Panel',
    'window.maximize': 'Maximize Group',
    'window.restore': 'Restore Group Size',
    'window.new': 'New Window',
    'window.mergeAll': 'Merge All Windows',
    'window.moveFailed': 'The panel could not be moved: {error}',
  },
  pl: {
    'window.moveToNew': 'Przenieś do nowego okna',
    'window.moveTo': 'Przenieś do okna: {title}',
    'window.closePanel': 'Zamknij panel',
    'window.closeOthers': 'Zamknij pozostałe panele w tej grupie',
    'window.closeLeft': 'Zamknij panele po lewej',
    'window.closeRight': 'Zamknij panele po prawej',
    'window.closeGroup': 'Zamknij wszystkie panele w tej grupie',
    'window.closeAll': 'Zamknij wszystkie panele w oknie',
    'window.duplicate': 'Powiel panel',
    'window.maximize': 'Maksymalizuj grupę',
    'window.restore': 'Przywróć rozmiar grupy',
    'window.new': 'Nowe okno',
    'window.mergeAll': 'Scal wszystkie okna',
    'window.moveFailed': 'Nie udało się przenieść panelu: {error}',
  },
});

/** MIME type of a tab dragged to another window (same origin, so WebKit passes it along). */
export const PANEL_MIME = 'application/x-socinus-panel';

/** Adds the panel a `NEW_PANEL_MIME` drag (`mime.ts`) describes where it was dropped. */
export function dropNewPanel(api: DockviewApi, raw: string, known: ReadonlySet<string>, at: Parameters<typeof addTransfers>[3]): string | null {
  try {
    const { from, component, title, params } = JSON.parse(raw) as { from?: unknown; component?: unknown; title?: unknown; params?: unknown };
    // Only from this window: its link groups are not those of another window.
    if (from !== currentLabel() || typeof component !== 'string' || !known.has(component)) return null;
    const p = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
    const transfer: PanelTransfer = { id: `${component}-${Date.now()}`, component, title: typeof title === 'string' ? title : component, params: p };
    if (!validTransfer(transfer, known)) return null;
    return addTransfers(api, [transfer], known, at)[0] ?? null;
  } catch {
    return null;
  }
}

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const fail = (e: unknown) => useUi.getState().showNotice({ text: tr('window.moveFailed', { error: errorTextNow(e) }), error: true });

// --- Window list ----------------------------------------------------------------------------

export const useWindows = create<{ list: WindowInfo[] }>()(() => ({ list: [] }));

export async function refreshWindows(): Promise<void> {
  if (!inTauri()) return;
  try {
    useWindows.setState({ list: await windowsApi.list() });
  } catch {
    // Keep the last list.
  }
}

/** The other workspace windows (move targets). */
export function otherWindows(list: readonly WindowInfo[] = useWindows.getState().list, self = currentLabel()): WindowInfo[] {
  return list.filter((w) => w.label !== self);
}

/** "Socinus Studio — Reader, Lexicon +2": the panels name a window whose session has no name yet. */
export function windowTitle(appName: string, panelTitles: readonly string[], sessionName = ''): string {
  return sessionWindowTitle(appName, sessionName, panelTitles);
}

/** Label of a window in menus (its title without the app name). */
export function windowLabel(w: WindowInfo, appName: string): string {
  const prefix = `${appName} — `;
  return w.title.startsWith(prefix) ? w.title.slice(prefix.length) : w.title || appName;
}

// --- Actions --------------------------------------------------------------------------------

/** New window = new session (clean start page). */
export function newWindow(): void {
  newSessionWindow();
}

/** Moves a panel (default: the active one) into a new window, optionally at the cursor. */
export async function movePanelToNewWindow(panel?: IDockviewPanel | null, atCursor = false): Promise<void> {
  const dock = getDockApi();
  const p = panel ?? dock?.activePanel;
  if (!p || !dock || !inTauri()) return;
  try {
    const snap = snapshotPanel(dock, p);
    // The new window's session starts with this window's link groups, so the panel stays where it is.
    const target = await windowsApi.open([snap.panel], atCursor, { links: currentLinks() });
    quietly(() => p.api.close());
    // A new window starts empty, so the panel keeps its id there.
    recordMove(snap, target, snap.panel.id);
  } catch (e) {
    fail(e);
  }
}

/** Moves a panel (default: the active one) into another window. */
export async function movePanelToWindow(label: string, panel?: IDockviewPanel | null): Promise<void> {
  const dock = getDockApi();
  const p = panel ?? dock?.activePanel;
  if (!p || !dock || !inTauri()) return;
  try {
    const snap = snapshotPanel(dock, p);
    const placed = awaitPlacement(label, snap.panel.id);
    await windowsApi.sendPanels(label, [snap.panel]);
    quietly(() => p.api.close());
    // Undoable only once the other window says which id the panel has there.
    const targetId = await placed;
    if (targetId) recordMove(snap, label, targetId);
  } catch (e) {
    fail(e);
  }
}

/** Gathers the panels of every other window into this one (one undoable step). */
export function mergeAllWindows(): void {
  const dock = getDockApi();
  if (!inTauri() || !dock) return;
  const before = dock.toJSON();
  void windowsApi
    .mergeAll()
    .then((n) => trackMerge(before, n))
    .catch(fail);
}

export function focusWindow(label: string): void {
  if (inTauri()) void windowsApi.focus(label).catch(() => undefined);
}

/** Entries of the tab context menu (built-in ones or labelled actions). */
type TabMenuAction = { label: string; action: () => void; disabled?: boolean };
type TabMenuItem = BuiltInContextMenuItem | TabMenuAction;

/** Which tabs of a group a "close …" entry of the tab menu closes. */
export type CloseScope = 'others' | 'left' | 'right' | 'group';

/** The panels of `group` (in tab order) that `scope` closes, relative to `panel`. */
export function panelsToClose<T>(tabs: readonly T[], panel: T, scope: CloseScope): T[] {
  const at = tabs.indexOf(panel);
  if (at < 0) return [];
  switch (scope) {
    case 'others':
      return tabs.filter((p) => p !== panel);
    case 'left':
      return tabs.slice(0, at);
    case 'right':
      return tabs.slice(at + 1);
    case 'group':
      return [...tabs];
  }
}

const CLOSE_LABEL: Record<CloseScope, string> = {
  others: 'window.closeOthers',
  left: 'window.closeLeft',
  right: 'window.closeRight',
  group: 'window.closeGroup',
};

/** Closes several tabs of a group as one undoable step. */
export function closePanelsOf(api: DockviewApi, panel: IDockviewPanel, scope: CloseScope): void {
  const doomed = panelsToClose(panel.group.panels, panel, scope);
  if (doomed.length === 0) return;
  if (doomed.length === 1) {
    closePanel(doomed[0]);
    return;
  }
  recordLayoutChange('undo.panel.close-some', () => {
    for (const p of doomed) if (api.getPanel(p.id)) p.api.close();
  }, { count: doomed.length });
}

/** Opens a second copy of a panel (same kind, passage and link group) next to it. */
export function duplicatePanel(api: DockviewApi, panel: IDockviewPanel): void {
  const t = panelTransfer(panel);
  addTransfers(api, [{ ...t, id: `${t.component}-${Date.now()}` }], knownPanels(), { group: panel.group, position: 'center', index: panel.group.panels.indexOf(panel) + 1 });
}

/**
 * Tab context menu: close this, others, left, right, the group or the whole window; duplicate;
 * maximize the group; new window, move the panel to a new or another window, merge windows.
 */
export function tabContextMenu({ panel, group, api }: GetTabContextMenuItemsParams): TabMenuItem[] {
  const tabs = group.panels;
  const at = tabs.indexOf(panel);
  const close = (scope: CloseScope): TabMenuAction => ({
    label: tr(CLOSE_LABEL[scope]),
    action: () => closePanelsOf(api, panel, scope),
    disabled: panelsToClose(tabs, panel, scope).length === 0,
  });
  const maximized = api.hasMaximizedGroup();
  const items: TabMenuItem[] = [
    { label: tr('window.closePanel'), action: () => closePanel(panel) },
    close('others'),
    { ...close('left'), disabled: at <= 0 },
    { ...close('right'), disabled: at < 0 || at >= tabs.length - 1 },
    close('group'),
    { label: tr('window.closeAll'), action: () => void closeAllRecorded(closeAllPanels) },
    'separator',
    { label: tr('window.duplicate'), action: () => duplicatePanel(api, panel) },
    {
      label: tr(maximized ? 'window.restore' : 'window.maximize'),
      action: () => (maximized ? api.exitMaximizedGroup() : api.maximizeGroup(panel)),
      disabled: !maximized && api.groups.length < 2,
    },
  ];
  if (!inTauri()) return items;
  const app = tr('app.name');
  const others = otherWindows();
  items.push(
    'separator',
    { label: tr('window.new'), action: newWindow },
    { label: tr('window.moveToNew'), action: () => void movePanelToNewWindow(panel) },
    ...others.map((w) => ({ label: tr('window.moveTo', { title: windowLabel(w, app) }), action: () => void movePanelToWindow(w.label, panel) })),
  );
  if (others.length > 0) items.push({ label: tr('window.mergeAll'), action: mergeAllWindows });
  return items;
}

// --- Start and wiring -----------------------------------------------------------------------

function addHome(api: DockviewApi): void {
  api.addPanel({ id: `home-${Date.now()}`, component: 'home', title: tr('panel.home'), params: {} });
}

/** Builds this window's workspace: saved layout, moved-in panels, or a fresh start. */
export async function restoreWorkspace(api: DockviewApi, known: ReadonlySet<string>): Promise<void> {
  const label = currentLabel();
  const start = inTauri() ? await windowsApi.start().catch(() => null) : null;
  // The session first: its link groups must be in place before panels open.
  if (start?.session) beginSession(start.session, label);
  const moved = start?.panels ?? [];
  let ok = moved.length === 0 && start?.layout != null && restoreLayout(api, start.layout, known);
  if (!ok && label === 'main' && moved.length === 0) ok = restoreCurrent(api, known);
  if (moved.length > 0) ok = addTransfers(api, moved, known).length > 0;
  if (ok) return;
  if (label === 'main') applyPreset(api, 'study');
  else addHome(api);
}

let saveTimer: number | undefined;
let pendingSave: (() => void) | null = null;

/** Saves the layout now (also on unload). */
export function flushLayout(): void {
  window.clearTimeout(saveTimer);
  pendingSave?.();
  pendingSave = null;
}

/**
 * Wires a restored dock to the window system: layout saving, title, receiving and merging
 * panels, tab drags across windows, closing an emptied secondary window. Returns the cleanup.
 */
export function connectWindow(api: DockviewApi, known: ReadonlySet<string>): () => void {
  const label = currentLabel();
  const tauri = inTauri();
  let merging = false;
  const adopted = new Set<string>();

  const save = () => {
    saveCurrent(api);
    if (tauri) void trackSave(windowsApi.saveLayout(api.toJSON())).catch(() => undefined);
  };
  // Only the main window keeps the legacy local-storage copy (all windows share that storage).
  const saveNow = label === 'main' ? save : () => tauri && void windowsApi.saveLayout(api.toJSON()).catch(() => undefined);
  const scheduleSave = () => {
    pendingSave = saveNow;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushLayout, 400);
  };

  let titleTimer: number | undefined;
  let lastTitle = '';
  const updateTitle = () => {
    window.clearTimeout(titleTimer);
    titleTimer = window.setTimeout(() => {
      const title = windowTitle(tr('app.name'), api.panels.map((p) => p.title ?? ''), useSession.getState().name);
      if (title === lastTitle || !tauri) return;
      lastTitle = title;
      void windowsApi.setTitle(title).catch(() => undefined);
    }, 150);
  };

  const stopTabClose = captureTabClose(api);
  const subs = [
    api.onDidLayoutChange(() => {
      scheduleSave();
      updateTitle();
    }),
    api.onDidActivePanelChange(updateTitle),
    // A secondary window closes with its last panel (not while a preset rebuilds the dock).
    api.onDidRemovePanel(() => {
      if (label === 'main' || merging || !tauri) return;
      // Emptied by moving its last panel out or by undo/redo: not a window close the user can undo.
      const quiet = removingQuietly();
      window.setTimeout(() => {
        if (api.panels.length === 0 && !merging) void (quiet ? windowsApi.closeQuiet() : getCurrentWindow().close());
      }, 80);
    }),
  ];
  const unsubName = useSession.subscribe((s, prev) => s.name !== prev.name && updateTitle());
  updateTitle();
  // A new window enters the session right away (not only after its first change).
  scheduleSave();

  // Tab drags: moves inside the window are undoable; a tab released outside the window goes to a
  // new window at the cursor or to the window under it (Rust knows where the cursor is). Another
  // window that took an HTML5 drop itself reports the adoption instead.
  const stopDrag = connectTabDrag(api, {
    onStart: (panel, ev) => {
      if (!tauri || !(ev instanceof DragEvent) || !ev.dataTransfer) return;
      try {
        ev.dataTransfer.setData(PANEL_MIME, JSON.stringify({ from: label, panel: panelTransfer(panel) }));
      } catch {
        // Without the payload only the drop-outside path works.
      }
    },
    onOutside: (id) => {
      if (tauri) window.setTimeout(() => void detach(id), 250);
    },
  });
  subs.push(
    api.onUnhandledDragOver((e) => {
      const ev = e.nativeEvent;
      if (e.getData() || !(ev instanceof DragEvent)) return;
      const types = ev.dataTransfer?.types ?? [];
      // A new panel only from this window (`dropNewPanel`); the types are all a drag-over can read.
      if (types.includes(PANEL_MIME) || types.includes(NEW_PANEL_MIME)) e.accept();
    }),
    api.onDidDrop((e) => {
      const ev = e.nativeEvent;
      if (e.getData() || !(ev instanceof DragEvent)) return;
      const at = { group: e.group, position: e.position, index: e.index };
      const fresh = ev.dataTransfer?.getData(NEW_PANEL_MIME);
      if (fresh) {
        dropNewPanel(api, fresh, known, at);
        return;
      }
      const raw = ev.dataTransfer?.getData(PANEL_MIME);
      if (!raw) return;
      try {
        const { from, panel } = JSON.parse(raw) as { from?: unknown; panel?: unknown };
        if (typeof from !== 'string' || from === label || !validTransfer(panel, known)) return;
        const [id] = addTransfers(api, [panel], known, at);
        // The source closes its copy and records the move (with the id the panel has here).
        void emitToWindow(from, PANEL_ADOPTED, { id: panel.id, by: label, as: id ?? panel.id });
      } catch {
        // Not ours.
      }
    }),
  );

  const detach = async (id: string) => {
    if (adopted.delete(id)) return;
    const panel = api.getPanel(id);
    if (!panel) return;
    try {
      const target = await windowsApi.dropTarget();
      if (target.kind === 'inside' || adopted.delete(id)) return;
      if (target.kind === 'window') await movePanelToWindow(target.label, panel);
      else await movePanelToNewWindow(panel, true);
    } catch (e) {
      fail(e);
    }
  };

  const unlisten: Promise<() => void>[] = [];
  if (tauri) {
    unlisten.push(
      listenHere<{ panels: PanelTransfer[]; from: string }>(RECEIVE_PANELS, (e) => {
        const panels = e.payload.panels ?? [];
        const ids = addTransfers(api, panels, known);
        noteReceived(e.payload.from, panels);
        // Tell the sender which ids the panels got here (a taken id gets a fresh one).
        const sent = panels.filter((t) => validTransfer(t, known));
        const placed = sent.map((t, i) => [t.id, ids[i] ?? t.id] as const);
        if (e.payload.from) void emitToWindow(e.payload.from, PANELS_PLACED, { by: label, placed }).catch(() => undefined);
      }),
      listenHere<{ by: string; placed: [string, string][] }>(PANELS_PLACED, (e) => {
        if (typeof e.payload?.by === 'string' && Array.isArray(e.payload.placed)) notePlaced(e.payload.by, e.payload.placed);
      }),
      // Another window took a panel: undo of a move (the id) or a tab dropped there (`by`, `as`).
      listenHere<string | { id: string; by?: string; as?: string }>(PANEL_ADOPTED, (e) => {
        const msg = typeof e.payload === 'string' ? { id: e.payload } : e.payload;
        if (typeof msg?.id !== 'string') return;
        adopted.add(msg.id);
        const panel = api.getPanel(msg.id);
        if (!panel) return;
        const snap = msg.by ? snapshotPanel(api, panel) : null;
        quietly(() => panel.api.close());
        if (snap && msg.by) recordMove(snap, msg.by, typeof msg.as === 'string' ? msg.as : msg.id);
      }),
      listenHere<string>(MERGE_INTO, async (e) => {
        if (e.payload === label) return;
        merging = true;
        try {
          const transfers = allTransfers(api);
          if (transfers.length > 0) await windowsApi.sendPanels(e.payload, transfers);
          // The merging window records the step; this close is part of it.
          await windowsApi.closeQuiet();
        } catch (err) {
          merging = false;
          fail(err);
        }
      }),
    );
  }

  return () => {
    subs.forEach((s) => s.dispose());
    stopDrag();
    stopTabClose();
    unsubName();
    window.clearTimeout(titleTimer);
    unlisten.forEach((p) => void p.then((u) => u()));
  };
}

/**
 * Shared settings, link groups on the session's channel, the session itself (saving, naming)
 * and the window list. Returns the cleanup.
 */
export function startWindowSync(): () => void {
  const stopSession = startSession();
  if (!inTauri()) return stopSession;
  const label = currentLabel();
  const stopSync = startStateSync(
    label,
    { settings: useSettings as unknown as SyncedStore, links: useLinks as unknown as SyncedStore },
    (msg) => void emitAll(STATE_SYNC, msg).catch(() => undefined),
    (cb) => listenAll<SyncMessage>(STATE_SYNC, (e) => cb(e.payload)),
    { links: initialLinkChannel(label) },
  );
  attachLinkSync(stopSync);
  setSettingsStateSync(true);
  void refreshWindows();
  const stopList = listenAll(WINDOWS_CHANGED, () => void refreshWindows());
  return () => {
    setSettingsStateSync(false);
    attachLinkSync(null);
    stopSync();
    stopSession();
    void stopList.then((u) => u());
  };
}
