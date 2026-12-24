import { describe, expect, it } from 'vitest';
import {
  buildLayout,
  cleanLayout,
  DEFAULT_PREFS,
  DOCK_IDS,
  DOCK_NEAR,
  LAYOUT_KEY,
  nearDock,
  PRESET_IDS,
  PRESETS,
  PROGRAM,
  readPrefs,
  treeBoxes,
  treeDocks,
  writePrefs,
  type DockId,
} from './layout';

type Grid = { type: 'leaf' | 'branch'; data: unknown; size: number };
type Leaf = { views: string[]; activeView?: string; id: string; locked?: boolean; hideHeader?: boolean };

const leavesOf = (node: Grid): Leaf[] => (node.type === 'leaf' ? [node.data as Leaf] : (node.data as Grid[]).flatMap(leavesOf));
const title = (id: DockId) => `T:${id}`;

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe('studio layout presets', () => {
  it('holds every dock exactly once in every preset', () => {
    for (const id of PRESET_IDS) {
      const docks = treeDocks(PRESETS[id]);
      expect(new Set(docks).size, id).toBe(docks.length);
      expect([...docks].sort(), id).toEqual([...DOCK_IDS].sort());
    }
  });

  it('builds a dockview layout: sizes along each direction, the program alone, locked and without a tab', () => {
    const layout = buildLayout(PRESETS.standard, title, { w: 1280, h: 780 });
    expect(layout.grid.orientation).toBe('HORIZONTAL');
    expect(layout.grid.width).toBe(1280);
    const root = layout.grid.root as Grid;
    const columns = root.data as Grid[];
    // A row: the columns divide the width, each column's children divide the height.
    expect(columns.reduce((a, c) => a + c.size, 0)).toBeCloseTo(1280, -1);
    for (const c of columns) expect((c.data as Grid[]).reduce((a, x) => a + x.size, 0)).toBeCloseTo(780, -1);
    const leaves = leavesOf(root);
    const program = leaves.find((l) => l.views.includes(PROGRAM))!;
    expect(program.views).toEqual([PROGRAM]);
    expect(program.locked).toBe(true);
    expect(program.hideHeader).toBe(true);
    expect(leaves.filter((l) => l.locked)).toHaveLength(1);
    expect(Object.keys(layout.panels).sort()).toEqual([...DOCK_IDS].sort());
    expect(layout.panels.mixer).toEqual({ id: 'mixer', contentComponent: 'mixer', title: 'T:mixer' });
    expect(layout.activeGroup).toBe(leaves[0]!.id);
  });

  it('lays a column preset out top to bottom', () => {
    const layout = buildLayout(PRESETS.production, title, { w: 1000, h: 800 });
    expect(layout.grid.orientation).toBe('VERTICAL');
    const rows = (layout.grid.root as Grid).data as Grid[];
    expect(rows.reduce((a, r) => a + r.size, 0)).toBeCloseTo(800, -1);
  });

  it('draws the presets as boxes covering the window, the program first', () => {
    for (const id of PRESET_IDS) {
      const boxes = treeBoxes(PRESETS[id]);
      expect(boxes.reduce((a, b) => a + b.w * b.h, 0), id).toBeCloseTo(1, 6);
      expect(boxes.find((b) => b.docks.includes(PROGRAM)), id).toMatchObject({ x: 0, y: 0 });
    }
  });
});

describe('restoring a saved layout', () => {
  const saved = () => JSON.parse(JSON.stringify(buildLayout(PRESETS.standard, title))) as Record<string, unknown> & { panels: Record<string, unknown>; grid: { root: Grid } & Record<string, unknown> };

  it('keeps a layout of this version as it is', () => {
    const clean = cleanLayout(saved(), [...DOCK_IDS]);
    expect(clean?.added).toEqual([]);
    expect(Object.keys(clean!.layout.panels).sort()).toEqual([...DOCK_IDS].sort());
  });

  it('drops unknown docks, panels under another id and popouts; never restores a maximized group', () => {
    const raw = saved();
    raw.panels.ghost = { id: 'ghost', contentComponent: 'ghost', title: 'x' };
    raw.panels.stats = { id: 'mixer', contentComponent: 'stats', title: 'x' };
    raw.grid.maximizedNode = { location: [0] };
    raw.popoutGroups = [{ data: { views: ['stats'], id: 'p1' }, position: null }];
    const clean = cleanLayout(raw, [...DOCK_IDS])!;
    expect(clean.layout.panels.ghost).toBeUndefined();
    expect(clean.layout.panels.stats).toBeUndefined();
    expect('maximizedNode' in clean.layout.grid).toBe(false);
    expect(clean.layout.popoutGroups).toBeUndefined();
    expect(leavesOf(clean.layout.grid.root as Grid).flatMap((l) => l.views)).not.toContain('stats');
  });

  it('refuses a layout without the program, with the program among tabs, or with a dock twice', () => {
    const noProgram = saved();
    delete noProgram.panels.program;
    expect(cleanLayout(noProgram, null)).toBeNull();

    const shared = saved();
    const leaves = leavesOf(shared.grid.root);
    const programLeaf = leaves.find((l) => l.views.includes(PROGRAM))!;
    const scenes = leaves.find((l) => l.views.includes('scenes'))!;
    scenes.views = scenes.views.filter((v) => v !== 'scenes');
    programLeaf.views.push('scenes');
    expect(cleanLayout(shared, null)).toBeNull();

    const twice = saved();
    const l2 = leavesOf(twice.grid.root);
    l2.find((l) => l.views.includes('mixer'))!.views.push('stats');
    expect(cleanLayout(twice, null)).toBeNull();

    expect(cleanLayout('nonsense', null)).toBeNull();
    expect(cleanLayout({ grid: 1, panels: {} }, null)).toBeNull();
  });

  it('locks the program group again even if the saved one was not', () => {
    const raw = saved();
    const programLeaf = leavesOf(raw.grid.root).find((l) => l.views.includes(PROGRAM))!;
    delete programLeaf.locked;
    delete programLeaf.hideHeader;
    const clean = cleanLayout(raw, null)!;
    const restored = leavesOf(clean.layout.grid.root as Grid).find((l) => l.views.includes(PROGRAM))!;
    expect(restored).toMatchObject({ locked: true, hideHeader: true, activeView: PROGRAM });
  });

  it('opens docks a newer version added, but keeps docks the operator closed closed', () => {
    const raw = saved();
    for (const leaf of leavesOf(raw.grid.root)) leaf.views = leaf.views.filter((v) => v !== 'stats' && v !== 'hotkeys');
    delete raw.panels.stats;
    delete raw.panels.hotkeys;
    // Saved by a version without the stats dock; hotkeys was closed by the operator.
    const known = DOCK_IDS.filter((id) => id !== 'stats');
    expect(cleanLayout(raw, known)!.added).toEqual(['stats']);
    expect(cleanLayout(raw, [...DOCK_IDS])!.added).toEqual([]);
    expect(cleanLayout(raw, null)!.added).toEqual([]);
  });

  it('never throws on a stale or hostile stored value (QA2 Live #1)', () => {
    // Floating groups that are no list, or a list holding null or numbers.
    for (const floatingGroups of ['x', { 0: 1 }, [null], [7, 'y'], [{ data: null }]]) {
      const raw = { ...saved(), floatingGroups };
      const clean = cleanLayout(raw, null);
      expect(clean, JSON.stringify(floatingGroups)).not.toBeNull();
      expect(clean!.layout.floatingGroups ?? []).toEqual([]);
    }
    // A grid nested far deeper than any real layout (fits the 256 KiB the store accepts). Built as
    // text, as it lies in the store: writing it with JSON.stringify overflows the stack of Node 24.
    const deep = saved();
    const nested = '{"type":"branch","size":1,"data":['.repeat(6000) + JSON.stringify(deep.grid.root) + ']}'.repeat(6000);
    expect(nested.length).toBeLessThan(256 * 1024);
    deep.grid = { ...deep.grid, root: JSON.parse(nested) as Grid };
    expect(cleanLayout(deep, null)).toBeNull();
  });
});

describe('reopening a dock', () => {
  it('goes next to its first open neighbour, or nowhere when none is open', () => {
    expect(nearDock('stats', new Set(DOCK_NEAR.stats))).toBe(DOCK_NEAR.stats[0]);
    expect(nearDock('stats', new Set([DOCK_NEAR.stats[1]!]))).toBe(DOCK_NEAR.stats[1]);
    expect(nearDock('stats', new Set([PROGRAM]))).toBeNull();
    for (const id of DOCK_IDS) expect(DOCK_NEAR[id], id).not.toContain(PROGRAM);
  });
});

describe('saved layout prefs', () => {
  it('reads defaults from empty, broken or oversized storage', () => {
    expect(readPrefs(memoryStore())).toEqual(DEFAULT_PREFS);
    expect(readPrefs(memoryStore({ [LAYOUT_KEY]: '{oops' }))).toEqual(DEFAULT_PREFS);
    expect(readPrefs(memoryStore({ [LAYOUT_KEY]: '[1,2]' }))).toEqual(DEFAULT_PREFS);
    expect(readPrefs(memoryStore({ [LAYOUT_KEY]: JSON.stringify({ locked: true, pad: 'x'.repeat(300_000) }) }))).toEqual(DEFAULT_PREFS);
    expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
  });

  it('writes a patch over what is stored and reads it back', () => {
    const store = memoryStore();
    writePrefs({ locked: true }, store);
    const next = writePrefs({ appearance: 'app', layout: { grid: {}, panels: {} }, known: ['program'] }, store);
    expect(next).toEqual({ locked: true, appearance: 'app', layout: { grid: {}, panels: {} }, known: ['program'] });
    expect(readPrefs(store)).toEqual(next);
    expect(JSON.parse(store.data.get(LAYOUT_KEY)!).v).toBe(1);
  });

  it('cleans what it reads: unknown appearance is dark, a non-object layout is none', () => {
    const store = memoryStore({ [LAYOUT_KEY]: JSON.stringify({ layout: 'x', known: ['a', 3], locked: 'yes', appearance: 'neon' }) });
    expect(readPrefs(store)).toEqual({ layout: null, known: ['a'], locked: false, appearance: 'dark' });
  });

  it('keeps going when the storage refuses to write', () => {
    const store = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(writePrefs({ locked: true }, store)).toMatchObject({ locked: true });
  });
});
