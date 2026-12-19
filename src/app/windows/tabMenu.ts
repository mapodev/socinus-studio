/**
 * Context menus of the tab strip, modelled on VS Code's editor tabs and editor groups:
 *
 * - Tab menu (right-click or long press on a tab, Shift+F10 / context-menu key on a focused tab):
 *   close this, others, left, right, the group or everything; duplicate, split right/down,
 *   maximize the group; new window, move the panel to a new or another window, merge windows.
 * - Strip menu (the empty part of a group's tab strip): new tab of any panel kind in this group,
 *   reopen the panel closed last, split, maximize, close the group or everything, new window,
 *   merge windows.
 *
 * Both are shown by the app's context menu system (`../contextmenu/open.ts`): native menus in the
 * app (like every other context menu of Studio, with submenus and keyboard navigation), the HTML
 * menu in the browser preview and screenshot mode. Dockview's own tab menu is not used: its hook
 * only reports the right-clicked tab. Every close entry is one undoable step.
 */
import type { BuiltInContextMenuItem, DockviewApi, DockviewGroupPanel, GetTabContextMenuItemsParams, IDockviewPanel } from 'dockview-react';
import { inTauri } from '../../ipc/api';
import type { WindowInfo } from '../../ipc/windows';
import { actionDef, closeAllPanels } from '../actions';
import { isContextMenuKey, popupMenu } from '../contextmenu/open';
import { tidy } from '../contextmenu/registry';
import type { MenuNode, Tr } from '../contextmenu/types';
import { addTexts, translate, type UiLang } from '../i18n';
import { dynamicEntries } from '../menu/dynamic';
import { useSettings } from '../store';
import { closeAllRecorded, recordLayoutChange } from '../undo/handlers/layout';
import { closePanel, hasClosedPanel, noteClosed, reopenClosedPanel, snapshotPanel } from '../undo/handlers/panels';
import { knownPanels } from '../undo/handlers/known';
import { confirmDiscard, unsavedWork } from '../unsaved';
import { openPanel } from '../workspaceApi';
import { addTransfers, panelTransfer } from './transfer';
import { mergeAllWindows, movePanelToNewWindow, movePanelToWindow, newWindow, otherWindows, windowLabel } from './workspace';

addTexts({
  de: {
    'window.closePanel': 'Schließen',
    'window.closeOthers': 'Andere schließen',
    'window.closeLeft': 'Links schließen',
    'window.closeRight': 'Rechts schließen',
    'window.closeGroup': 'Alle in dieser Gruppe schließen',
    'window.closeAll': 'Alle schließen',
    'window.duplicate': 'Duplizieren',
    'window.splitRight': 'Nach rechts teilen',
    'window.splitDown': 'Nach unten teilen',
    'window.maximizeGroup': 'Gruppe maximieren',
    'window.restoreGroup': 'Maximierung aufheben',
    'window.newTab': 'Neuer Tab',
    'window.reopenClosed': 'Geschlossenen Tab wieder öffnen',
    'window.new': 'Neues Fenster',
    'window.moveToNew': 'In neues Fenster verschieben',
    'window.moveToWindow': 'In Fenster verschieben',
    'window.mergeAll': 'Alle Fenster zusammenführen',
  },
  en: {
    'window.closePanel': 'Close',
    'window.closeOthers': 'Close Others',
    'window.closeLeft': 'Close to the Left',
    'window.closeRight': 'Close to the Right',
    'window.closeGroup': 'Close All in This Group',
    'window.closeAll': 'Close All',
    'window.duplicate': 'Duplicate',
    'window.splitRight': 'Split Right',
    'window.splitDown': 'Split Down',
    'window.maximizeGroup': 'Maximize Group',
    'window.restoreGroup': 'Restore Group Size',
    'window.newTab': 'New Tab',
    'window.reopenClosed': 'Reopen Closed Tab',
    'window.new': 'New Window',
    'window.moveToNew': 'Move to New Window',
    'window.moveToWindow': 'Move to Window',
    'window.mergeAll': 'Merge All Windows',
  },
  pl: {
    'window.closePanel': 'Zamknij',
    'window.closeOthers': 'Zamknij pozostałe',
    'window.closeLeft': 'Zamknij po lewej',
    'window.closeRight': 'Zamknij po prawej',
    'window.closeGroup': 'Zamknij wszystkie w tej grupie',
    'window.closeAll': 'Zamknij wszystkie',
    'window.duplicate': 'Powiel',
    'window.splitRight': 'Podziel w prawo',
    'window.splitDown': 'Podziel w dół',
    'window.maximizeGroup': 'Maksymalizuj grupę',
    'window.restoreGroup': 'Przywróć rozmiar grupy',
    'window.newTab': 'Nowa karta',
    'window.reopenClosed': 'Otwórz ponownie zamkniętą kartę',
    'window.new': 'Nowe okno',
    'window.moveToNew': 'Przenieś do nowego okna',
    'window.moveToWindow': 'Przenieś do okna',
    'window.mergeAll': 'Scal wszystkie okna',
  },
});

// --- Actions --------------------------------------------------------------------------------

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

/**
 * Closes several tabs of a group as one undoable step ("Reopen Closed Tab" knows them too). An
 * editor among them with unsaved changes (`unsaved.ts`) asks first, as closing it alone does.
 */
export function closePanelsOf(api: DockviewApi, panel: IDockviewPanel, scope: CloseScope): void {
  const doomed = panelsToClose(panel.group.panels, panel, scope);
  if (doomed.length === 0) return;
  if (doomed.length === 1) {
    closePanel(doomed[0]);
    return;
  }
  const closeAll = () =>
    recordLayoutChange('undo.panel.close-some', () => {
      for (const p of doomed) {
        if (!api.getPanel(p.id)) continue;
        noteClosed(snapshotPanel(api, p));
        p.api.close();
      }
    }, { count: doomed.length });
  const work = doomed.flatMap((p) => unsavedWork(p.id));
  if (work.length === 0) closeAll();
  else void confirmDiscard(work, 'closePanel').then((ok) => ok && closeAll());
}

/**
 * Opens a second copy of a panel (same kind, passage and link group): as the next tab, or in a
 * new group to the right or below (VS Code "Split Right/Down").
 */
export function copyPanel(api: DockviewApi, panel: IDockviewPanel, side?: 'right' | 'bottom'): void {
  const t = panelTransfer(panel);
  const at = side ? { group: panel.group, position: side } : { group: panel.group, position: 'center' as const, index: panel.group.panels.indexOf(panel) + 1 };
  addTransfers(api, [{ ...t, id: `${t.component}-${Date.now()}` }], knownPanels(), at);
}

// --- Menu entries ---------------------------------------------------------------------------

type ItemNode = Extract<MenuNode, { type: 'item' }>;

/** What the menus depend on besides the dock. */
export interface MenuEnv {
  lang: UiLang;
  /** Several windows are possible (the app; not the browser preview). */
  windows: boolean;
  /** The other windows (move and merge targets). */
  others: readonly WindowInfo[];
}

function currentEnv(): MenuEnv {
  return { lang: useSettings.getState().uiLang, windows: inTauri(), others: otherWindows() };
}

const trIn = (lang: UiLang): Tr => (key, vars) => translate(lang, key, vars);

const SEP: MenuNode = { type: 'separator' };

function item(id: string, label: string, run: () => unknown, opts: { enabled?: boolean; action?: string } = {}): ItemNode {
  // The shortcut of the matching app action, shown as a hint (`actions.ts` owns the key).
  const accel = opts.action ? actionDef(opts.action)?.keys : undefined;
  return { type: 'item', id, label, enabled: opts.enabled ?? true, run, ...(accel ? { accel } : {}) };
}

function closeAllItem(id: string, tr: Tr): ItemNode {
  return item(id, tr('window.closeAll'), () => closeAllRecorded(closeAllPanels), { action: 'close-all' });
}

function splitItems(prefix: string, api: DockviewApi, panel: IDockviewPanel | undefined, tr: Tr): ItemNode[] {
  return [
    item(`${prefix}.split-right`, tr('window.splitRight'), () => panel && copyPanel(api, panel, 'right'), { enabled: panel != null }),
    item(`${prefix}.split-down`, tr('window.splitDown'), () => panel && copyPanel(api, panel, 'bottom'), { enabled: panel != null }),
  ];
}

/** Maximize the group, or restore it (only one group is maximized at a time). */
function maximizeItem(prefix: string, api: DockviewApi, group: DockviewGroupPanel, tr: Tr): ItemNode {
  const maximized = api.hasMaximizedGroup();
  return item(`${prefix}.maximize`, tr(maximized ? 'window.restoreGroup' : 'window.maximizeGroup'), () => (maximized ? api.exitMaximizedGroup() : group.api.maximize()), {
    enabled: maximized || api.groups.length > 1,
  });
}

/**
 * Tab menu of `panel` in `group`, VS Code's order: close entries, layout entries (duplicate,
 * split, maximize), window entries (app only).
 */
export function tabMenuNodes(api: DockviewApi, group: DockviewGroupPanel, panel: IDockviewPanel, env: MenuEnv = currentEnv()): MenuNode[] {
  const tr = trIn(env.lang);
  const close = (scope: CloseScope): ItemNode =>
    item(`tab.close-${scope}`, tr(CLOSE_LABEL[scope]), () => closePanelsOf(api, panel, scope), { enabled: panelsToClose(group.panels, panel, scope).length > 0 });
  const nodes: MenuNode[] = [
    item('tab.close', tr('window.closePanel'), () => closePanel(panel), { action: 'close-panel' }),
    close('others'),
    close('left'),
    close('right'),
    close('group'),
    closeAllItem('tab.close-all', tr),
    SEP,
    item('tab.duplicate', tr('window.duplicate'), () => copyPanel(api, panel)),
    ...splitItems('tab', api, panel, tr),
    maximizeItem('tab', api, group, tr),
  ];
  if (env.windows) {
    const app = tr('app.name');
    nodes.push(SEP, item('tab.new-window', tr('window.new'), newWindow, { action: 'new-window' }), item('tab.move-new', tr('window.moveToNew'), () => movePanelToNewWindow(panel)));
    if (env.others.length > 0) {
      const targets = env.others.map((w) => item(`tab.move-to.${w.label}`, windowLabel(w, app), () => movePanelToWindow(w.label, panel)));
      nodes.push({ type: 'item', id: 'tab.move-to', label: tr('window.moveToWindow'), enabled: true, children: targets }, item('tab.merge', tr('window.mergeAll'), mergeAllWindows));
    }
  }
  return tidy(nodes);
}

/**
 * Menu of the empty part of `group`'s tab strip: new tab (the panels of Window › Open Panel) and
 * reopen closed tab, split the group's active panel, maximize, close entries, window entries.
 */
export function stripMenuNodes(api: DockviewApi, group: DockviewGroupPanel, env: MenuEnv = currentEnv()): MenuNode[] {
  const tr = trIn(env.lang);
  const kinds = dynamicEntries('allPanels', env.lang).flatMap((e) => (e.id.startsWith('open:') ? [{ kind: e.id.slice('open:'.length), label: e.label }] : []));
  const active = group.activePanel;
  const nodes: MenuNode[] = [
    { type: 'item', id: 'strip.new-tab', label: tr('window.newTab'), enabled: kinds.length > 0, children: kinds.map((k) => item(`strip.new-tab.${k.kind}`, k.label, () => openPanel(k.kind, {}, { group }))) },
    item('strip.reopen', tr('window.reopenClosed'), () => reopenClosedPanel(api), { enabled: hasClosedPanel() }),
    SEP,
    ...splitItems('strip', api, active, tr),
    maximizeItem('strip', api, group, tr),
    SEP,
    item('strip.close-group', tr('window.closeGroup'), () => active && closePanelsOf(api, active, 'group'), { enabled: active != null }),
    closeAllItem('strip.close-all', tr),
  ];
  if (env.windows) {
    nodes.push(SEP, item('strip.new-window', tr('window.new'), newWindow, { action: 'new-window' }));
    if (env.others.length > 0) nodes.push(item('strip.merge', tr('window.mergeAll'), mergeAllWindows));
  }
  return tidy(nodes);
}

// --- Showing the menus ----------------------------------------------------------------------

function runNode(n: ItemNode): void {
  try {
    void Promise.resolve(n.run?.()).catch((e: unknown) => console.error('tab menu', e));
  } catch (e) {
    console.error('tab menu', e);
  }
}

/**
 * Dockview's tab menu hook: shows the app's tab menu for the right-clicked (or long-pressed) tab
 * and hands dockview no entries, so it shows none of its own.
 */
export function tabContextMenu({ panel, group, api, event }: GetTabContextMenuItemsParams): BuiltInContextMenuItem[] {
  event.preventDefault();
  void popupMenu(tabMenuNodes(api, group, panel), runNode, { x: event.clientX, y: event.clientY });
  return [];
}

const STRIP = '.dv-tabs-and-actions-container';

/**
 * Wires the strip menu (right-click on the empty part of a tab strip) and the keyboard (Shift+F10
 * or the context-menu key on a focused tab or in a strip). Returns the cleanup.
 */
export function connectTabMenus(api: DockviewApi, root: Document | HTMLElement = document): () => void {
  const groupOf = (strip: Element) => api.groups.find((g) => g.element.contains(strip));
  const onMenu = (e: Event) => {
    // A tab's own menu (`tabContextMenu`) has already taken the event.
    if (e.defaultPrevented || !(e instanceof MouseEvent)) return;
    const target = e.target as Element | null;
    const strip = target?.closest?.(STRIP);
    if (!strip || target?.closest('.dv-tab')) return;
    const group = groupOf(strip);
    if (!group) return;
    e.preventDefault();
    void popupMenu(stripMenuNodes(api, group), runNode, { x: e.clientX, y: e.clientY });
  };
  const onKey = (e: Event) => {
    if (!(e instanceof KeyboardEvent) || !isContextMenuKey(e)) return;
    const target = e.target as Element | null;
    const strip = target?.closest?.(STRIP);
    const group = strip ? groupOf(strip) : undefined;
    if (!strip || !group) return;
    const tab = target?.closest('.dv-tab');
    const panel = tab ? group.panels.find((p) => tab.contains(p.view.tab.element)) : undefined;
    e.preventDefault();
    e.stopPropagation();
    const r = (tab ?? strip).getBoundingClientRect();
    void popupMenu(panel ? tabMenuNodes(api, group, panel) : stripMenuNodes(api, group), runNode, { x: r.left, y: r.bottom, keyboard: true });
  };
  root.addEventListener('contextmenu', onMenu);
  root.addEventListener('keydown', onKey);
  return () => {
    root.removeEventListener('contextmenu', onMenu);
    root.removeEventListener('keydown', onKey);
  };
}
