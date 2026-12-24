// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from 'dockview-react';
import type { MenuNode } from '../contextmenu/types';
import { closeHtmlMenu } from '../contextmenu/HtmlMenu';
import { setDockApi } from '../workspaceApi';
import { useSettings } from '../store';
import { noteClosed, snapshotPanel } from '../undo/handlers/panels';
import { registerUnsaved } from '../unsaved';
import { connectTabMenus, panelsToClose, stripMenuNodes, tabMenuNodes, type MenuEnv } from './tabMenu';

interface FakePanel {
  id: string;
  title: string;
  params: Record<string, unknown>;
  api: { component: string; close: () => void; setActive: () => void };
  view: { content: { element: HTMLElement }; tab: { element: HTMLElement } };
  group: FakeGroup;
}

interface FakeGroup {
  id: string;
  panels: FakePanel[];
  activePanel: FakePanel | undefined;
  element: HTMLElement;
  api: { maximize: () => void };
}

type Added = { id: string; component: string; params?: unknown; position?: unknown };

/** A dock of tab groups (each a list of panel kinds) with the part of DockviewApi the menus use. */
function fakeDock(layout: string[][], opts: { maximized?: boolean } = {}) {
  const added: Added[] = [];
  const calls: string[] = [];
  const groups: FakeGroup[] = [];
  const api = {
    get groups() {
      return groups;
    },
    get panels() {
      return groups.flatMap((g) => g.panels);
    },
    get activeGroup() {
      return groups[0];
    },
    hasMaximizedGroup: () => opts.maximized ?? false,
    exitMaximizedGroup: () => calls.push('exitMaximized'),
    getPanel: (id: string) => groups.flatMap((g) => g.panels).find((p) => p.id === id),
    getGroup: (id: string) => groups.find((g) => g.id === id),
    addPanel: (o: Added & { title?: string }) => {
      added.push({ id: o.id, component: o.component, params: o.params, position: o.position });
    },
    toJSON: () => ({ grid: { root: { type: 'branch', data: groups.map((g) => ({ type: 'leaf', data: { id: g.id } })) }, orientation: 'HORIZONTAL' }, panels: Object.fromEntries(groups.flatMap((g) => g.panels.map((p) => [p.id, { id: p.id }]))) }),
  };
  layout.forEach((kinds, gi) => {
    const group: FakeGroup = { id: `g${gi}`, panels: [], activePanel: undefined, element: document.createElement('div'), api: { maximize: () => calls.push(`maximize g${gi}`) } };
    for (const [pi, kind] of kinds.entries()) {
      const panel: FakePanel = {
        id: `${kind}-${gi}-${pi}`,
        title: `${kind} ${gi}.${pi}`,
        params: { group: 'A' },
        api: {
          component: kind,
          close: () => {
            group.panels = group.panels.filter((p) => p !== panel);
            calls.push(`close ${panel.id}`);
          },
          setActive: () => calls.push(`activate ${panel.id}`),
        },
        view: { content: { element: document.createElement('div') }, tab: { element: document.createElement('div') } },
        group,
      };
      group.panels.push(panel);
    }
    group.activePanel = group.panels.at(-1);
    groups.push(group);
  });
  return { api: api as unknown as DockviewApi, groups, added, calls };
}

const asGroup = (g: FakeGroup) => g as unknown as DockviewGroupPanel;
const asPanel = (p: FakePanel) => p as unknown as IDockviewPanel;

type Item = Extract<MenuNode, { type: 'item' }>;
const items = (nodes: readonly MenuNode[]) => nodes.filter((n): n is Item => n.type === 'item');
const labels = (nodes: readonly MenuNode[]) => nodes.map((n) => (n.type === 'separator' ? '—' : n.label));
const byLabel = (nodes: readonly MenuNode[], label: string) => items(nodes).find((n) => n.label === label);

const browser: MenuEnv = { lang: 'en', windows: false, others: [] };
const app: MenuEnv = { lang: 'en', windows: true, others: [{ label: 'win-2', title: 'Socinus Studio — Lexicon', focused: false }] };

afterEach(() => {
  clearMocks();
  setDockApi(null);
  closeHtmlMenu();
  for (const el of document.querySelectorAll('.test-group')) el.remove();
});

describe('tab menu', () => {
  it('lists close, layout and window entries in VS Code order', () => {
    const { api, groups } = fakeDock([['reader', 'lexicon', 'notes'], ['search']]);
    const g = groups[0]!;
    expect(labels(tabMenuNodes(api, asGroup(g), asPanel(g.panels[1]!), browser))).toEqual([
      'Close',
      'Close Others',
      'Close to the Left',
      'Close to the Right',
      'Close All in This Group',
      'Close All',
      '—',
      'Duplicate',
      'Split Right',
      'Split Down',
      'Maximize Group',
    ]);
    expect(labels(tabMenuNodes(api, asGroup(g), asPanel(g.panels[1]!), app)).slice(11)).toEqual(['—', 'New Window', 'Move to New Window', 'Move to Window', 'Merge All Windows']);
  });

  it('disables close entries with nothing to close', () => {
    const { api, groups } = fakeDock([['reader', 'lexicon']]);
    const g = groups[0]!;
    const first = tabMenuNodes(api, asGroup(g), asPanel(g.panels[0]!), browser);
    expect(byLabel(first, 'Close to the Left')?.enabled).toBe(false);
    expect(byLabel(first, 'Close to the Right')?.enabled).toBe(true);
    expect(byLabel(first, 'Close Others')?.enabled).toBe(true);
    const last = tabMenuNodes(api, asGroup(g), asPanel(g.panels[1]!), browser);
    expect(byLabel(last, 'Close to the Left')?.enabled).toBe(true);
    expect(byLabel(last, 'Close to the Right')?.enabled).toBe(false);
    const alone = fakeDock([['reader']]);
    const only = tabMenuNodes(alone.api, asGroup(alone.groups[0]!), asPanel(alone.groups[0]!.panels[0]!), browser);
    expect(byLabel(only, 'Close Others')?.enabled).toBe(false);
    // A single group cannot be maximized.
    expect(byLabel(only, 'Maximize Group')?.enabled).toBe(false);
  });

  it('moves to the other windows through a submenu; no window entries outside the app', () => {
    const { api, groups } = fakeDock([['reader']]);
    const g = groups[0]!;
    const nodes = tabMenuNodes(api, asGroup(g), asPanel(g.panels[0]!), app);
    expect(byLabel(nodes, 'Move to Window')?.children?.map((c) => (c.type === 'item' ? c.label : '—'))).toEqual(['Lexicon']);
    const alone = tabMenuNodes(api, asGroup(g), asPanel(g.panels[0]!), { ...app, others: [] });
    expect(byLabel(alone, 'Move to Window')).toBeUndefined();
    expect(byLabel(alone, 'Merge All Windows')).toBeUndefined();
    expect(byLabel(alone, 'New Window')).toBeDefined();
  });

  it('closes the tabs to the right as one undoable step', async () => {
    const undo: string[] = [];
    mockIPC((cmd, args) => {
      if (cmd === 'undo_record_ui') undo.push((args as { entry: { labelKey: string } }).entry.labelKey);
      return null;
    });
    const dock = fakeDock([['reader', 'lexicon', 'notes', 'search']]);
    setDockApi(dock.api);
    const g = dock.groups[0]!;
    byLabel(tabMenuNodes(dock.api, asGroup(g), asPanel(g.panels[1]!), browser), 'Close to the Right')!.run!();
    expect(g.panels.map((p) => p.api.component)).toEqual(['reader', 'lexicon']);
    await vi.waitFor(() => expect(undo).toEqual(['undo.panel.close-some']));
  });

  it('asks before closing tabs with unsaved changes', async () => {
    const asked: string[] = [];
    const answers = [false, true];
    mockIPC((cmd, args) => {
      if (cmd !== 'confirm_dialog') return null;
      asked.push((args as { message: string }).message);
      return answers.shift();
    });
    const dock = fakeDock([['reader', 'quiz', 'notes']]);
    setDockApi(dock.api);
    const g = dock.groups[0]!;
    const stop = registerUnsaved(() => ({ title: 'Quiz', panelId: 'quiz-0-1' }));
    const closeOthers = () => byLabel(tabMenuNodes(dock.api, asGroup(g), asPanel(g.panels[0]!), browser), 'Close Others')!.run!();
    closeOthers();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(g.panels).toHaveLength(3);
    closeOthers();
    await vi.waitFor(() => expect(g.panels.map((p) => p.api.component)).toEqual(['reader']));
    expect(asked[0]).toContain('Quiz');
    stop();
  });

  it('asks before Close All drops an editor with unsaved changes', async () => {
    const asked: string[] = [];
    const answers = [false, true];
    mockIPC((cmd, args) => {
      if (cmd !== 'confirm_dialog') return null;
      asked.push((args as { message: string }).message);
      return answers.shift();
    });
    const dock = fakeDock([['reader', 'quiz'], ['notes']]);
    setDockApi(dock.api);
    const stop = registerUnsaved(() => ({ title: 'Quiz', panelId: 'quiz-0-1' }));
    try {
      const closeAll = () => byLabel(stripMenuNodes(dock.api, asGroup(dock.groups[1]!), browser), 'Close All')!.run!();
      closeAll();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 0));
      expect(dock.api.panels).toHaveLength(3);
      closeAll();
      await vi.waitFor(() => expect(dock.api.panels).toHaveLength(0));
      expect(asked[0]).toContain('Quiz');
    } finally {
      stop();
    }
  });

  it('splits a copy of the tab to the right or below, duplicates it as the next tab', () => {
    const { api, groups, added } = fakeDock([['reader', 'lexicon']]);
    const g = groups[0]!;
    const nodes = tabMenuNodes(api, asGroup(g), asPanel(g.panels[0]!), browser);
    byLabel(nodes, 'Split Right')!.run!();
    byLabel(nodes, 'Split Down')!.run!();
    byLabel(nodes, 'Duplicate')!.run!();
    expect(added.map((a) => [a.component, a.params, a.position])).toEqual([
      ['reader', { group: 'A' }, { referenceGroup: g, direction: 'right' }],
      ['reader', { group: 'A' }, { referenceGroup: g, direction: 'below' }],
      ['reader', { group: 'A' }, { referenceGroup: g, direction: 'within', index: 1 }],
    ]);
    expect(new Set(added.map((a) => a.id)).has('reader-0-0')).toBe(false);
  });

  it('restores a maximized group', () => {
    const { api, groups, calls } = fakeDock([['reader'], ['lexicon']], { maximized: true });
    const g = groups[0]!;
    const entry = byLabel(tabMenuNodes(api, asGroup(g), asPanel(g.panels[0]!), browser), 'Restore Group Size');
    expect(entry?.enabled).toBe(true);
    entry!.run!();
    expect(calls).toEqual(['exitMaximized']);
  });

  it('picks the tabs each close entry closes', () => {
    const tabs = ['a', 'b', 'c', 'd'];
    expect(panelsToClose(tabs, 'b', 'others')).toEqual(['a', 'c', 'd']);
    expect(panelsToClose(tabs, 'b', 'left')).toEqual(['a']);
    expect(panelsToClose(tabs, 'b', 'right')).toEqual(['c', 'd']);
    expect(panelsToClose(tabs, 'b', 'group')).toEqual(tabs);
    expect(panelsToClose(tabs, 'x', 'group')).toEqual([]);
  });
});

describe('tab strip menu', () => {
  it('offers new tab, reopen, split, maximize, close and window entries', () => {
    const { api, groups } = fakeDock([['reader', 'lexicon'], ['search']]);
    expect(labels(stripMenuNodes(api, asGroup(groups[0]!), app))).toEqual([
      'New Tab',
      'Reopen Closed Tab',
      '—',
      'Split Right',
      'Split Down',
      'Maximize Group',
      '—',
      'Close All in This Group',
      'Close All',
      '—',
      'New Window',
      'Merge All Windows',
    ]);
    expect(labels(stripMenuNodes(api, asGroup(groups[0]!), browser)).at(-1)).toBe('Close All');
  });

  it('opens a new tab of any panel kind in this group', () => {
    const dock = fakeDock([['reader'], ['search']]);
    setDockApi(dock.api);
    const g = dock.groups[1]!;
    const kinds = byLabel(stripMenuNodes(dock.api, asGroup(g), browser), 'New Tab')!.children!.filter((c): c is Item => c.type === 'item');
    expect(kinds.length).toBeGreaterThan(20);
    expect(kinds.some((k) => k.id === 'strip.new-tab.share')).toBe(false);
    // Sorted like Window › Open Panel.
    const names = kinds.map((k) => k.label);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
    kinds.find((k) => k.id === 'strip.new-tab.lexicon')!.run!();
    expect(dock.added).toHaveLength(1);
    expect(dock.added[0]).toMatchObject({ component: 'lexicon', params: { group: 'A' }, position: { referenceGroup: g, direction: 'within' } });
  });

  it('splits the group’s active tab and closes the whole group as one step', async () => {
    const undo: string[] = [];
    mockIPC((cmd, args) => {
      if (cmd === 'undo_record_ui') undo.push((args as { entry: { labelKey: string } }).entry.labelKey);
      return null;
    });
    const dock = fakeDock([['reader', 'lexicon'], ['search']]);
    setDockApi(dock.api);
    const g = dock.groups[0]!;
    const nodes = stripMenuNodes(dock.api, asGroup(g), browser);
    byLabel(nodes, 'Split Down')!.run!();
    expect(dock.added[0]).toMatchObject({ component: 'lexicon', position: { referenceGroup: g, direction: 'below' } });
    byLabel(nodes, 'Close All in This Group')!.run!();
    expect(g.panels).toEqual([]);
    await vi.waitFor(() => expect(undo).toEqual(['undo.panel.close-some']));
  });

  it('reopens the panel closed last where it was', () => {
    const dock = fakeDock([['reader', 'lexicon', 'notes']]);
    setDockApi(dock.api);
    const g = dock.groups[0]!;
    // Nothing closed yet in this window (the history is module state, so drain it first).
    const reopen = () => byLabel(stripMenuNodes(dock.api, asGroup(g), browser), 'Reopen Closed Tab')!;
    while (reopen().enabled) reopen().run!();
    dock.added.length = 0;
    expect(reopen().enabled).toBe(false);
    const lexicon = g.panels[1]!;
    noteClosed(snapshotPanel(dock.api, asPanel(lexicon)));
    lexicon.api.close();
    expect(reopen().enabled).toBe(true);
    reopen().run!();
    expect(dock.added).toEqual([{ id: 'lexicon-0-1', component: 'lexicon', params: { group: 'A' }, position: { referenceGroup: g, direction: 'within', index: 1 } }]);
    expect(reopen().enabled).toBe(false);
  });
});

describe('wiring', () => {
  /** A group element with a tab strip: two tabs and the empty part. */
  function strip() {
    const dock = fakeDock([['reader', 'lexicon']]);
    const g = dock.groups[0]!;
    g.element.className = 'test-group';
    const header = document.createElement('div');
    header.className = 'dv-tabs-and-actions-container';
    const tabs = g.panels.map((p) => {
      const tab = document.createElement('div');
      tab.className = 'dv-tab';
      tab.tabIndex = 0;
      tab.appendChild(p.view.tab.element);
      header.appendChild(tab);
      return tab;
    });
    const empty = document.createElement('div');
    empty.className = 'dv-void-container';
    header.appendChild(empty);
    g.element.appendChild(header);
    document.body.appendChild(g.element);
    return { dock, tabs, empty };
  }

  const menuText = () => document.querySelector('.ctxm')?.textContent ?? '';

  beforeEach(() => useSettings.setState({ uiLang: 'en' }));

  it('right-click on the empty part of the strip opens the strip menu', async () => {
    const { dock, empty } = strip();
    const stop = connectTabMenus(dock.api);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 10 });
    empty.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(menuText()).toContain('New Tab'));
    expect(menuText()).toContain('Close All in This Group');
    stop();
  });

  it('leaves a right-click on a tab to the tab menu', async () => {
    const { dock, tabs } = strip();
    const stop = connectTabMenus(dock.api);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    tabs[0]!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('.ctxm')).toBeNull();
    stop();
  });

  it('Shift+F10 on a focused tab opens its tab menu', async () => {
    const { dock, tabs } = strip();
    const stop = connectTabMenus(dock.api);
    const ev = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true });
    tabs[1]!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(menuText()).toContain('Close Others'));
    expect(menuText()).not.toContain('New Tab');
    stop();
  });
});
