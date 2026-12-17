// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockviewApi, SerializedDockview } from 'dockview-react';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { undoHandler, recordSettingsChange } = await import('../index');
const { setDockApi } = await import('../../workspaceApi');
const { awaitPlacement, closePanel, neighbourOf, notePlaced, quietly, recordGroupChange, removingQuietly } = await import('./panels');
const { changeSaved, closeAllRecorded, recordLayoutChange } = await import('./layout');
const { clearSearchHistory } = await import('./search');
const { diffSettings, narrowedMcp } = await import('./settings');
const { loadHistory, pushHistory } = await import('../../../panels/search/history');
const { listSaved } = await import('../../layouts');
const { useSettings } = await import('../../store');
const { useCiteSettings } = await import('../../cite/settings');
const { registerUnsaved } = await import('../../unsaved');

/** The recorded UI entries (`undo_record_ui`). */
function recorded(): { type: string; labelKey: string; scope: string; undo: unknown; redo: unknown; coalesceKey: string | null; args: Record<string, unknown> }[] {
  return invoke.mock.calls.filter((c) => c[0] === 'undo_record_ui').map((c) => (c[1] as { entry: never }).entry);
}

interface FakePanel {
  id: string;
  title: string;
  params: Record<string, unknown>;
  group: FakeGroup;
  api: { component: string; close: () => void; setActive: () => void; updateParameters: (p: Record<string, unknown>) => void };
  view: { content: { element: HTMLElement }; tab: { element: HTMLElement } };
}
interface FakeGroup {
  id: string;
  panels: FakePanel[];
}

/** A dock of groups side by side (horizontal root), enough for snapshots and restores. */
function fakeDock(spec: Record<string, { id: string; component: string; params?: Record<string, unknown> }[]>) {
  const groups: FakeGroup[] = [];
  const added: { id: string; component: string; params: unknown; position?: unknown }[] = [];
  let json: SerializedDockview | null = null;
  const remove = (p: FakePanel) => {
    p.group.panels.splice(p.group.panels.indexOf(p), 1);
    if (p.group.panels.length === 0) groups.splice(groups.indexOf(p.group), 1);
  };
  const make = (g: FakeGroup, id: string, component: string, params: Record<string, unknown> = {}): FakePanel => {
    const p: FakePanel = {
      id,
      title: id,
      params,
      group: g,
      api: {
        component,
        close: () => remove(p),
        setActive: () => undefined,
        updateParameters: (next) => {
          p.params = next;
        },
      },
      view: { content: { element: document.createElement('div') }, tab: { element: document.createElement('div') } },
    };
    return p;
  };
  for (const [gid, panels] of Object.entries(spec)) {
    const g: FakeGroup = { id: gid, panels: [] };
    for (const p of panels) g.panels.push(make(g, p.id, p.component, p.params));
    groups.push(g);
  }
  const api = {
    get panels() {
      return groups.flatMap((g) => g.panels);
    },
    get groups() {
      return groups;
    },
    get activePanel() {
      return groups[0]?.panels[0];
    },
    get activeGroup() {
      return groups[0];
    },
    getPanel: (id: string) => groups.flatMap((g) => g.panels).find((p) => p.id === id),
    getGroup: (id: string) => groups.find((g) => g.id === id),
    addPanel: (o: { id: string; component: string; params?: Record<string, unknown>; position?: { referenceGroup?: FakeGroup; direction?: string; index?: number } }) => {
      added.push({ id: o.id, component: o.component, params: o.params, position: o.position });
      const ref = o.position?.referenceGroup;
      let g = ref && o.position?.direction === 'within' ? ref : undefined;
      if (!g) {
        g = { id: `g-new-${added.length}`, panels: [] };
        groups.push(g);
      }
      g.panels.splice(o.position?.index ?? g.panels.length, 0, make(g, o.id, o.component, o.params));
    },
    toJSON: () => ({
      grid: { orientation: 'HORIZONTAL', root: { type: 'branch', data: groups.map((g) => ({ type: 'leaf', data: { id: g.id, views: g.panels.map((p) => p.id) } })) } },
      panels: Object.fromEntries(groups.flatMap((g) => g.panels).map((p) => [p.id, { id: p.id, contentComponent: p.api.component, params: p.params }])),
    }),
    fromJSON: (j: SerializedDockview) => {
      json = j;
      groups.splice(0, groups.length);
      for (const leaf of (j.grid.root as unknown as { data: { data: { id: string; views: string[] } }[] }).data) {
        const g: FakeGroup = { id: leaf.data.id, panels: [] };
        for (const v of leaf.data.views) g.panels.push(make(g, v, j.panels[v]!.contentComponent ?? '', (j.panels[v]!.params ?? {}) as Record<string, unknown>));
        groups.push(g);
      }
    },
    clear: () => groups.splice(0, groups.length),
  };
  return { api: api as unknown as DockviewApi, added, groups, json: () => json };
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(1);
});
afterEach(() => {
  setDockApi(null);
  localStorage.clear();
});

describe('panel steps', () => {
  it('finds the neighbouring group and the side a group was on', () => {
    const grid = {
      orientation: 'HORIZONTAL',
      root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'a' } }, { type: 'branch', data: [{ type: 'leaf', data: { id: 'b' } }, { type: 'leaf', data: { id: 'c' } }] }] },
    } as unknown as SerializedDockview['grid'];
    expect(neighbourOf(grid, 'a')).toEqual({ group: 'b', side: 'left' });
    // b and c are stacked (the inner branch is vertical).
    expect(neighbourOf(grid, 'c')).toEqual({ group: 'b', side: 'below' });
    expect(neighbourOf(grid, 'b')).toEqual({ group: 'c', side: 'above' });
    expect(neighbourOf({ orientation: 'HORIZONTAL', root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'x' } }] } } as never, 'x')).toBeNull();
  });

  it('⌘W on a reader and undo: same id, params, link group, group and tab position', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }, { id: 'reader-1', component: 'reader', params: { group: 'A', version: 'LUT1912' } }, { id: 'lex', component: 'lexicon' }] });
    setDockApi(dock.api);
    closePanel(dock.api.getPanel('reader-1'));
    expect(dock.api.getPanel('reader-1')).toBeUndefined();
    const [entry] = recorded();
    expect(entry).toMatchObject({ type: 'panel.close', labelKey: 'undo.panel.close', scope: 'session:local', args: { title: 'reader-1' } });

    await undoHandler('panel.close')!.undo(entry!.undo);
    const back = dock.api.getPanel('reader-1') as unknown as FakePanel;
    expect(back.params).toEqual({ group: 'A', version: 'LUT1912' });
    expect(back.group.id).toBe('g1');
    expect(dock.groups[0]!.panels.map((p) => p.id)).toEqual(['home', 'reader-1', 'lex']);

    await undoHandler('panel.close')!.redo(entry!.redo);
    expect(dock.api.getPanel('reader-1')).toBeUndefined();
  });

  // Owner decision 2026-12-17 (quiz builder, no autosave): a panel with unsaved changes asks
  // before it closes; "Cancel" keeps it, nothing is recorded.
  it('a panel with unsaved changes closes only after the user agrees', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }, { id: 'quiz-1', component: 'quiz' }] });
    setDockApi(dock.api);
    const stop = registerUnsaved(() => ({ title: 'Quiz „Römer 8“', panelId: 'quiz-1' }));
    const answers = [false, true];
    const asked: string[] = [];
    window.confirm = (m?: string) => {
      asked.push(String(m));
      return answers.shift()!;
    };
    closePanel(dock.api.getPanel('home'));
    expect(dock.api.getPanel('home')).toBeUndefined();
    expect(asked).toEqual([]);
    closePanel(dock.api.getPanel('quiz-1'));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toContain('Quiz „Römer 8“');
    expect(dock.api.getPanel('quiz-1')).toBeDefined();
    expect(recorded().filter((e) => e.args.title === 'quiz-1')).toHaveLength(0);
    closePanel(dock.api.getPanel('quiz-1'));
    await vi.waitFor(() => expect(dock.api.getPanel('quiz-1')).toBeUndefined());
    expect(recorded().filter((e) => e.args.title === 'quiz-1')).toHaveLength(1);
    stop();
  });

  it('a panel that was alone in its group comes back beside the neighbour', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }], g2: [{ id: 'reader-2', component: 'reader', params: { group: 'B' } }] });
    setDockApi(dock.api);
    closePanel(dock.api.getPanel('reader-2'));
    expect(dock.groups.map((g) => g.id)).toEqual(['g1']);
    await undoHandler('panel.close')!.undo(recorded()[0]!.undo);
    expect(dock.added.at(-1)).toMatchObject({ id: 'reader-2', params: { group: 'B' }, position: { direction: 'right' } });
  });

  it('link group changes of a panel are undoable', async () => {
    const dock = fakeDock({ g1: [{ id: 'r', component: 'reader', params: { group: 'A' } }] });
    setDockApi(dock.api);
    recordGroupChange('r', 'Reader', 'A', 'B');
    recordGroupChange('r', 'Reader', 'B', 'B');
    expect(recorded()).toHaveLength(1);
    await undoHandler('panel.group')!.undo(recorded()[0]!.undo);
    expect((dock.api.getPanel('r') as unknown as FakePanel).params.group).toBe('A');
    await undoHandler('panel.group')!.redo(recorded()[0]!.redo);
    expect((dock.api.getPanel('r') as unknown as FakePanel).params.group).toBe('B');
  });

  it('a panel whose id another panel took meanwhile comes back beside it; redo closes the right one', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }, { id: 'reader-main', component: 'reader', params: { version: 'LUT1912' } }] });
    setDockApi(dock.api);
    closePanel(dock.api.getPanel('reader-main'));
    // A preset adds its own reader with the same id.
    dock.api.addPanel({ id: 'reader-main', component: 'reader', params: { version: 'KJV' }, position: { referenceGroup: dock.groups[0] as never, direction: 'within' } });
    const [entry] = recorded();
    await undoHandler('panel.close')!.undo(entry!.undo);
    const readers = dock.api.panels.filter((p) => p.api.component === 'reader') as unknown as FakePanel[];
    expect(readers.map((p) => p.params.version).sort()).toEqual(['KJV', 'LUT1912']);
    expect((dock.api.getPanel('reader-main') as unknown as FakePanel).params.version).toBe('KJV');
    await undoHandler('panel.close')!.redo(entry!.redo);
    expect((dock.api.panels as unknown as FakePanel[]).filter((p) => p.api.component === 'reader').map((p) => p.params.version)).toEqual(['KJV']);
  });

  it('a move learns the id the other window gave the panel; no answer, no id', async () => {
    const placed = awaitPlacement('w2', 'reader-main');
    notePlaced('w2', [['reader-main', 'reader-1765-1']]);
    await expect(placed).resolves.toBe('reader-1765-1');
    await expect(awaitPlacement('w3', 'reader-main', 10)).resolves.toBeNull();
  });

  it('quiet removals hold only while they run', () => {
    expect(removingQuietly()).toBe(false);
    expect(quietly(() => removingQuietly())).toBe(true);
    expect(() =>
      quietly(() => {
        throw new Error('x');
      }),
    ).toThrow();
    expect(removingQuietly()).toBe(false);
  });
});

describe('layout steps', () => {
  it('a layout that cannot be restored leaves the current one in place', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }, { id: 'reader-1', component: 'reader' }] });
    setDockApi(dock.api);
    const broken = { grid: { orientation: 'HORIZONTAL', root: { type: 'branch', data: [] } }, panels: { x: { id: 'x', contentComponent: 'no-such-panel' } } };
    await expect(Promise.resolve().then(() => undoHandler('layout.snapshot')!.undo({ layout: broken }))).rejects.toThrow();
    expect(dock.api.panels.map((p) => p.id)).toEqual(['home', 'reader-1']);
  });

  it('Close All Panels from the menu is one layout step in the main window', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }] });
    setDockApi(dock.api);
    await closeAllRecorded(() => dock.api.clear());
    expect(recorded().map((e) => e.labelKey)).toEqual(['undo.panel.close-all']);
  });

  it('Close All keeps the layout before and restores it', async () => {
    const dock = fakeDock({ g1: [{ id: 'home', component: 'home' }, { id: 'reader-1', component: 'reader' }] });
    setDockApi(dock.api);
    recordLayoutChange('undo.panel.close-all', (api) => api.clear());
    const [entry] = recorded();
    expect(entry).toMatchObject({ type: 'layout.snapshot', labelKey: 'undo.panel.close-all', scope: 'session:local', redo: { layout: null } });
    expect(Object.keys((entry!.undo as { layout: SerializedDockview }).layout.panels)).toEqual(['home', 'reader-1']);
    await undoHandler('layout.snapshot')!.undo(entry!.undo);
    expect(Object.keys(dock.json()!.panels)).toEqual(['home', 'reader-1']);
  });

  it('nothing changed: nothing recorded', () => {
    setDockApi(fakeDock({ g1: [{ id: 'home', component: 'home' }] }).api);
    recordLayoutChange('undo.layout.reset', () => undefined);
    expect(recorded()).toHaveLength(0);
  });

  it('saving and deleting a named layout are undoable', async () => {
    changeSaved('Römer', { name: 'Römer', json: { n: 1 } as never });
    changeSaved('Römer', null);
    expect(listSaved()).toEqual([]);
    const [save, del] = recorded();
    expect(save).toMatchObject({ labelKey: 'undo.layout.save', scope: 'app', undo: { name: 'Römer', layout: null } });
    await undoHandler('layout.saved')!.undo(del!.undo);
    expect(listSaved()).toEqual([{ name: 'Römer', json: { n: 1 } }]);
    await undoHandler('layout.saved')!.undo(save!.undo);
    expect(listSaved()).toEqual([]);
  });
});

describe('search history', () => {
  it('clearing is undoable', async () => {
    pushHistory('Logos');
    pushHistory('Römer 8');
    clearSearchHistory();
    expect(loadHistory()).toEqual([]);
    const [entry] = recorded();
    expect(entry).toMatchObject({ type: 'search.history', labelKey: 'undo.search.clear-history', scope: 'app', args: { n: 2 } });
    await undoHandler('search.history')!.undo(entry!.undo);
    expect(loadHistory()).toEqual(['Römer 8', 'Logos']);
    await undoHandler('search.history')!.redo(entry!.redo);
    expect(loadHistory()).toEqual([]);
  });
});

describe('settings', () => {
  it('the theme from the menu or the switch: undo brings dark back', async () => {
    useSettings.getState().setScheme('dark');
    invoke.mockClear();
    useSettings.getState().setScheme('light');
    const [entry] = recorded();
    expect(entry).toMatchObject({ type: 'settings.patch', labelKey: 'undo.settings.theme', scope: 'settings', undo: { scheme: 'dark', themeMode: 'dark' }, redo: { scheme: 'light', themeMode: 'light' } });
    await undoHandler('settings.patch')!.undo(entry!.undo);
    expect(useSettings.getState().scheme).toBe('dark');
    await undoHandler('settings.patch')!.redo(entry!.redo);
    expect(useSettings.getState().scheme).toBe('light');
  });

  it('automatic theme switches, undo steps and other windows are not recorded', () => {
    useSettings.getState().setEffectiveScheme('black');
    useSettings.setState({ zoom: 1.3 });
    expect(recorded()).toHaveLength(0);
  });

  it('sliders coalesce; a caller of recordSettingsChange gets one entry', () => {
    useSettings.getState().setZoom(1.1);
    expect(recorded()[0]).toMatchObject({ labelKey: 'undo.settings.zoom', coalesceKey: 'setting:setZoom' });
    invoke.mockClear();
    recordSettingsChange('undo.settings.font-size', () => useSettings.getState().setFontSize(24));
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({ labelKey: 'undo.settings.font-size', redo: { fontSize: 24 } });
  });

  it('citation settings have their own entries', async () => {
    useCiteSettings.getState().setStyle('sbl' as never);
    const [entry] = recorded();
    expect(entry).toMatchObject({ type: 'settings.cite', labelKey: 'undo.settings.citation', undo: { style: 'plain' }, redo: { style: 'sbl' } });
    await undoHandler('settings.cite')!.undo(entry!.undo);
    expect(useCiteSettings.getState().style).toBe('plain');
  });

  it('undo and redo only ever narrow MCP access', () => {
    expect(narrowedMcp({ enabled: false, userData: false }, { enabled: true, userData: true })).toEqual({ next: { enabled: false, userData: false }, skipped: true });
    expect(narrowedMcp({ enabled: true, userData: true }, { enabled: true, userData: false })).toEqual({ next: { enabled: true, userData: false }, skipped: false });
    expect(narrowedMcp({ enabled: true, userData: false }, { enabled: true, userData: true })).toEqual({ next: { enabled: true, userData: false }, skipped: true });
  });

  it('diffs only changed keys', () => {
    expect(diffSettings({ a: 1, b: [1] }, { a: 1, b: [2] })).toEqual({ undo: { b: [1] }, redo: { b: [2] } });
    expect(diffSettings({ a: 1 }, { a: 1 })).toBeNull();
  });
});
