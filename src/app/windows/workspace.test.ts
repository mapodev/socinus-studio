// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import type { PanelTransfer, WindowInfo } from '../../ipc/windows';
import { presentOwner } from '../../panels/slides/sync';
import { addTransfers, allTransfers, panelTransfer, uniqueId, validTransfer } from './transfer';
import { otherWindows, panelsToClose, restoreWorkspace, tabContextMenu, windowLabel, windowTitle } from './workspace';

const known = new Set(['home', 'reader', 'lexicon', 'notes']);

interface FakePanel {
  id: string;
  title?: string;
  params: Record<string, unknown>;
  api: { component: string; close: () => void };
  view: { content: { element: HTMLElement } };
}

/** The part of DockviewApi the window code uses, backed by a plain list of tab groups. */
function fakeDock(groups: FakePanel[][] = [[]]) {
  const added: { id: string; component: string; params: unknown; position?: unknown }[] = [];
  let fromJson: unknown = null;
  const api = {
    get panels() {
      return groups.flat();
    },
    get groups() {
      return groups.map((panels, i) => ({ id: `g${i}`, panels }));
    },
    activeGroup: { id: 'g0' },
    getPanel: (id: string) => groups.flat().find((p) => p.id === id),
    addPanel: (o: { id: string; component: string; title?: string; params?: Record<string, unknown>; position?: unknown }) => {
      added.push({ id: o.id, component: o.component, params: o.params, position: o.position });
      groups[0]!.push(panel(o.id, o.component, o.params ?? {}, o.title));
    },
    fromJSON: (json: unknown) => {
      fromJson = json;
      groups.splice(0, groups.length, [panel('reader-x', 'reader', { group: 'B' })]);
    },
    clear: () => groups.splice(0, groups.length, []),
  };
  return { api: api as unknown as DockviewApi, added, fromJson: () => fromJson };
}

function panel(id: string, component: string, params: Record<string, unknown> = {}, title?: string): FakePanel {
  return { id, title: title ?? id, params, api: { component, close: () => undefined }, view: { content: { element: document.createElement('div') } } };
}

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

describe('window titles and lists', () => {
  it('names a window after its panels', () => {
    expect(windowTitle('Socinus Studio', [])).toBe('Socinus Studio');
    expect(windowTitle('Socinus Studio', ['Reader', 'Lexicon'])).toBe('Socinus Studio — Reader, Lexicon');
    expect(windowTitle('Socinus Studio', ['A', '', 'B', 'C', 'D', 'E'])).toBe('Socinus Studio — A, B, C +2');
    const w: WindowInfo = { label: 'win-2', title: 'Socinus Studio — Reader', focused: false };
    expect(windowLabel(w, 'Socinus Studio')).toBe('Reader');
    expect(windowLabel({ ...w, title: '' }, 'Socinus Studio')).toBe('Socinus Studio');
  });

  it('offers the other windows as move targets', () => {
    const list: WindowInfo[] = [
      { label: 'main', title: 'a', focused: true },
      { label: 'win-2', title: 'b', focused: false },
    ];
    expect(otherWindows(list, 'main').map((w) => w.label)).toEqual(['win-2']);
    expect(otherWindows(list, 'win-2').map((w) => w.label)).toEqual(['main']);
  });

  it('presentation keys go to the window that opened it', () => {
    expect(presentOwner('?owner=win-4')).toBe('win-4');
    expect(presentOwner('')).toBe('main');
    expect(presentOwner('?owner=evil')).toBe('main');
  });
});

describe('panel transfer', () => {
  it('carries kind, title and parameters (passage, edition, link group)', () => {
    const p = panel('reader-1', 'reader', { group: 'B', version: 'KJV', mode: 'read' }, 'Reader');
    const t = panelTransfer(p as unknown as IDockviewPanel);
    expect(t).toEqual({ id: 'reader-1', component: 'reader', title: 'Reader', params: { group: 'B', version: 'KJV', mode: 'read' } });
    expect(t.params).not.toBe(p.params);
    const dock = fakeDock([[p], [panel('lexicon-1', 'lexicon')]]);
    expect(allTransfers(dock.api).map((x) => x.id)).toEqual(['reader-1', 'lexicon-1']);
  });

  it('accepts only known panel kinds with parameter objects', () => {
    expect(validTransfer({ id: 'a', component: 'reader', params: {} }, known)).toBe(true);
    expect(validTransfer({ id: 'a', component: 'devtools', params: {} }, known)).toBe(false);
    expect(validTransfer({ id: 'a', component: 'reader', params: [] }, known)).toBe(false);
    expect(validTransfer(null, known)).toBe(false);
  });

  it('keeps ids unique in the receiving window', () => {
    expect(uniqueId('reader-main', 'reader', () => false)).toBe('reader-main');
    const taken = new Set(['reader-main', 'reader-5-1']);
    expect(uniqueId('reader-main', 'reader', (id) => taken.has(id), 5)).toBe('reader-5-2');
  });

  it('adds moved panels as tabs, the first at the drop position', () => {
    const dock = fakeDock([[panel('reader-main', 'reader')]]);
    const moved: PanelTransfer[] = [
      { id: 'reader-main', component: 'reader', params: { group: 'A' } },
      { id: 'lexicon-1', component: 'lexicon', params: { group: 'A' } },
      { id: 'x', component: 'unknown', params: {} },
    ];
    const ids = addTransfers(dock.api, moved, known);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe('reader-main');
    expect(dock.added[0]!.position).toEqual({ referenceGroup: { id: 'g0' }, direction: 'within' });
    expect(dock.added[1]!.position).toEqual({ referencePanel: ids[0], direction: 'within' });

    const group = { id: 'g7' } as never;
    const right = fakeDock([[]]);
    addTransfers(right.api, [moved[1]!], known, { group, position: 'right' });
    expect(right.added[0]!.position).toEqual({ referenceGroup: group, direction: 'right' });
    const tab = fakeDock([[]]);
    addTransfers(tab.api, [moved[1]!], known, { group, position: 'center', index: 2 });
    expect(tab.added[0]!.position).toEqual({ referenceGroup: group, direction: 'within', index: 2 });
  });
});

describe('restoreWorkspace', () => {
  it('outside Tauri: the main window builds the study preset', async () => {
    const dock = fakeDock();
    await restoreWorkspace(dock.api, known);
    expect(dock.added.map((a) => a.component)).toEqual(['home', 'reader', 'lexicon']);
  });

  it('a secondary window restores its saved layout', async () => {
    mockWindows('win-3');
    const layout = { grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'g1', views: ['reader-x'] } }] }, width: 1, height: 1, orientation: 'HORIZONTAL' }, panels: { 'reader-x': { id: 'reader-x', contentComponent: 'reader', params: {} } } };
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      if (cmd === 'window_start') return { label: 'win-3', layout, panels: [] };
      return null;
    });
    const dock = fakeDock();
    await restoreWorkspace(dock.api, known);
    expect(calls).toEqual(['window_start']);
    expect(dock.fromJson()).not.toBeNull();
    expect(dock.api.panels.map((p) => p.id)).toEqual(['reader-x']);
  });

  it('a window opened for moved panels starts with them only', async () => {
    mockWindows('win-4');
    mockIPC((cmd) => (cmd === 'window_start' ? { label: 'win-4', layout: null, panels: [{ id: 'lexicon-1', component: 'lexicon', params: { group: 'B' } }] } : null));
    const dock = fakeDock();
    await restoreWorkspace(dock.api, known);
    expect(dock.added.map((a) => [a.component, a.params])).toEqual([['lexicon', { group: 'B' }]]);
  });

  it('a new empty window shows the home page; the main window falls back to its stored layout', async () => {
    mockWindows('win-5');
    mockIPC((cmd) => (cmd === 'window_start' ? { label: 'win-5', layout: null, panels: [] } : null));
    const empty = fakeDock();
    await restoreWorkspace(empty.api, known);
    expect(empty.added.map((a) => a.component)).toEqual(['home']);

    clearMocks();
    mockWindows('main');
    mockIPC((cmd) => (cmd === 'window_start' ? { label: 'main', layout: null, panels: [] } : null));
    localStorage.setItem('sozzini.layout.current', JSON.stringify({ grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'g1', views: ['r'] } }] } }, panels: { r: { id: 'r', contentComponent: 'reader' } } }));
    const main = fakeDock();
    await restoreWorkspace(main.api, known);
    expect(main.fromJson()).not.toBeNull();
    expect(main.added).toEqual([]);
  });
});

describe('tab context menu', () => {
  const dock = (groups = 2, maximized = false) => ({ groups: Array.from({ length: groups }), hasMaximizedGroup: () => maximized }) as never;

  it('offers closing, duplicating, maximizing, windows and moving to the other windows', async () => {
    mockWindows('main');
    mockIPC(() => null);
    const { useWindows } = await import('./workspace');
    useWindows.setState({ list: [{ label: 'main', title: 'x', focused: true }, { label: 'win-2', title: 'Socinus Studio — Lexikon', focused: false }] });
    const a = panel('reader-1', 'reader');
    const b = panel('lexicon-1', 'lexicon');
    const items = tabContextMenu({ panel: a, group: { panels: [a, b] }, api: dock(), event: new MouseEvent('contextmenu') } as never);
    const actions = items.filter((i) => typeof i !== 'string');
    const labels = items.map((i) => (typeof i === 'string' ? i : i.label));
    expect(labels.filter((l) => l === 'separator')).toHaveLength(2);
    expect(labels.some((l) => String(l).includes('Lexikon'))).toBe(true);
    // First tab: nothing to its left, one to its right.
    const byLabel = (key: string) => actions.find((i) => i.label === key);
    expect(byLabel('Close Panels to the Left')?.disabled).toBe(true);
    expect(byLabel('Close Panels to the Right')?.disabled).toBe(false);
    expect(byLabel('Merge All Windows')).toBeDefined();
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
