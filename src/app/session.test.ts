import { describe, expect, it } from 'vitest';
import type { SerializedDockview } from 'dockview-react';
import { MAX_GRID_DEPTH, sanitizeLayout } from './session';

const known = new Set(['home', 'reader', 'lexicon', 'notes']);

function panel(id: string, component: string, params: Record<string, unknown> = {}) {
  return { id, contentComponent: component, title: id, params };
}

/** reader + gone (tabs) | [lexicon above oldtool] */
function layout(): SerializedDockview {
  return {
    grid: {
      root: {
        type: 'branch',
        data: [
          { type: 'leaf', data: { id: 'g1', views: ['reader-1', 'gone-1'], activeView: 'gone-1' }, size: 600 },
          {
            type: 'branch',
            data: [
              { type: 'leaf', data: { id: 'g2', views: ['lexicon-1'], activeView: 'lexicon-1' }, size: 400 },
              { type: 'leaf', data: { id: 'g3', views: ['old-1'], activeView: 'old-1' }, size: 400 },
            ],
            size: 400,
          },
        ],
        size: 800,
      },
      width: 1000,
      height: 800,
      orientation: 'HORIZONTAL',
    } as SerializedDockview['grid'],
    panels: {
      'reader-1': panel('reader-1', 'reader', { group: 'A', version: 'KJV', mode: 'parallel' }),
      'gone-1': panel('gone-1', 'removedPanel'),
      'lexicon-1': panel('lexicon-1', 'lexicon', { group: 'B' }),
      'old-1': panel('old-1', 'oldTool'),
    },
    activeGroup: 'g3',
    floatingGroups: [
      { data: { id: 'f1', views: ['notes-1', 'gone-2'], activeView: 'gone-2' }, position: { left: 1, top: 1, width: 300, height: 200 } },
      { data: { id: 'f2', views: ['gone-3'], activeView: 'gone-3' }, position: { left: 1, top: 1, width: 300, height: 200 } },
    ] as SerializedDockview['floatingGroups'],
  };
}

function views(json: SerializedDockview): string[] {
  const out: string[] = [];
  const walk = (n: SerializedDockview['grid']['root']) => {
    if (n.type === 'leaf') out.push(...(n.data as { views: string[] }).views);
    else (n.data as SerializedDockview['grid']['root'][]).forEach(walk);
  };
  walk(json.grid.root);
  return out;
}

describe('sanitizeLayout (session restore)', () => {
  it('keeps known panels with their params', () => {
    const out = sanitizeLayout(JSON.parse(JSON.stringify(layout())), new Set([...known, 'removedPanel', 'oldTool']))!;
    expect(Object.keys(out.panels).sort()).toEqual(['gone-1', 'lexicon-1', 'old-1', 'reader-1']);
    expect(out.panels['reader-1']!.params).toEqual({ group: 'A', version: 'KJV', mode: 'parallel' });
    expect(out.activeGroup).toBe('g3');
  });

  it('drops panels whose kind no longer exists, and groups left empty', () => {
    const out = sanitizeLayout(layout(), known)!;
    expect(views(out)).toEqual(['reader-1', 'lexicon-1']);
    expect(Object.keys(out.panels).sort()).toEqual(['lexicon-1', 'reader-1']);
    const g1 = (out.grid.root.data as { data: { activeView: string } }[])[0]!;
    // The active tab was removed: the first remaining one becomes active.
    expect(g1.data.activeView).toBe('reader-1');
    // The active group was removed.
    expect(out.activeGroup).toBeUndefined();
    // Floating groups: one kept with its known panel, one dropped; notes-1 has no panel entry.
    expect(out.floatingGroups).toHaveLength(0);
  });

  it('keeps a floating group whose panel exists', () => {
    const l = layout();
    l.panels['notes-1'] = panel('notes-1', 'notes');
    const out = sanitizeLayout(l, known)!;
    expect(out.floatingGroups).toHaveLength(1);
    expect((out.floatingGroups?.[0]?.data as { views: string[] } | undefined)?.views).toEqual(['notes-1']);
    expect(out.panels['notes-1']).toBeDefined();
  });

  it('wraps a single remaining leaf in a branch', () => {
    const out = sanitizeLayout(layout(), new Set(['lexicon']))!;
    expect(out.grid.root.type).toBe('branch');
    expect(views(out)).toEqual(['lexicon-1']);
  });

  it('returns null for unusable input so the caller falls back to a preset', () => {
    expect(sanitizeLayout(null, known)).toBeNull();
    expect(sanitizeLayout('garbage', known)).toBeNull();
    expect(sanitizeLayout({ grid: {}, panels: {} }, known)).toBeNull();
    expect(sanitizeLayout(layout(), new Set(['nothing']))).toBeNull();
  });

  it('drops floating and popout groups that are no list of objects; refuses a grid nested past the bound', () => {
    for (const junk of ['x', 5, { a: 1 }, [null, 3, 'y']]) {
      const out = sanitizeLayout({ ...layout(), floatingGroups: junk, popoutGroups: junk }, known)!;
      expect(views(out)).toEqual(['reader-1', 'lexicon-1']);
      expect(out.floatingGroups ?? []).toEqual([]);
      expect(out.popoutGroups ?? []).toEqual([]);
    }
    const nest = (depth: number) => {
      let root: unknown = { type: 'leaf', data: { id: 'g1', views: ['reader-1'] }, size: 1 };
      for (let i = 0; i < depth; i++) root = { type: 'branch', data: [root], size: 1 };
      return { ...layout(), grid: { ...layout().grid, root }, floatingGroups: [] };
    };
    expect(sanitizeLayout(nest(MAX_GRID_DEPTH), known)).not.toBeNull();
    expect(sanitizeLayout(nest(MAX_GRID_DEPTH + 1), known)).toBeNull();
    expect(sanitizeLayout(nest(6000), known)).toBeNull();
  });

  it('survives a JSON round trip', () => {
    const once = sanitizeLayout(layout(), known)!;
    expect(sanitizeLayout(JSON.parse(JSON.stringify(once)), known)).toEqual(once);
  });
});
