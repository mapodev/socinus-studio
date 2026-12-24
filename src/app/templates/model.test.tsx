// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { DockviewReact, type DockviewApi } from 'dockview-react';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSplit } from '../../panels/reader/split/state';
import { applyPreset } from '../layouts';
import { TEMPLATES, builtinTemplate } from './builtins';
import { column, countGroups, fromSerialized, group, groupBoxes, normalizeTree, panel, row, templatePanels, toSerialized, type TemplateNode } from './model';

afterEach(cleanup);

const title = (c: string) => `T:${c}`;

/** The tree without sizes (dockview in a test page has no size, so it reports none). */
function shape(n: TemplateNode | null): unknown {
  if (!n) return null;
  if (n.kind === 'group') return { g: n.panels.map((p) => p.component), a: n.active ?? 0 };
  return { [n.dir]: n.children.map(shape) };
}

async function startDock(): Promise<DockviewApi> {
  let api: DockviewApi | null = null;
  const Stub = () => <div>panel</div>;
  const kinds = new Set(TEMPLATES.flatMap((t) => templatePanels(t.tree).map((p) => p.component)));
  render(
    <div style={{ width: 1200, height: 800 }}>
      <DockviewReact components={Object.fromEntries([...kinds].map((k) => [k, Stub]))} onReady={(e) => (api = e.api)} />
    </div>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  if (!api) throw new Error('dockview did not start');
  return api;
}

describe('template tree', () => {
  it('normalises: merges same-direction splits, collapses single children, drops empty groups', () => {
    const t = row([group([panel('a')]), row([group([panel('b')]), group([panel('c')])], [0.5, 0.5]), group([])], [0.5, 0.5, 0]);
    const n = normalizeTree(t)!;
    expect(shape(n)).toEqual({ row: [{ g: ['a'], a: 0 }, { g: ['b'], a: 0 }, { g: ['c'], a: 0 }] });
    expect(n.kind === 'split' && n.sizes.map((s) => Math.round(s * 100))).toEqual([50, 25, 25]);
    expect(normalizeTree(column([group([panel('x')])]))).toEqual(group([panel('x')]));
    expect(normalizeTree(row([group([])]))).toBeNull();
    // Broken sizes become equal shares; the front tab stays inside its group.
    const bad = normalizeTree(row([group([panel('a')], 7), group([panel('b')])], [Number.NaN, -1]))!;
    expect(bad.kind === 'split' && bad.sizes).toEqual([0.5, 0.5]);
    expect(bad.kind === 'split' && bad.children[0]).toEqual(group([panel('a')]));
  });

  it('lays groups out in boxes that fill the frame', () => {
    const t = row([group([panel('a')]), column([group([panel('b')]), group([panel('c')])], [0.25, 0.75])], [0.6, 0.4]);
    const boxes = groupBoxes(t, { x: 0, y: 0, w: 102, h: 52 }, 2);
    expect(boxes.map((b) => b.group.panels[0]!.component)).toEqual(['a', 'b', 'c']);
    expect(boxes[0]!.box.w).toBeCloseTo(60);
    expect(boxes[1]!.box).toMatchObject({ x: 62, y: 0 });
    expect(boxes[1]!.box.h + boxes[2]!.box.h + 2).toBeCloseTo(52);
    expect(boxes[2]!.box.h / boxes[1]!.box.h).toBeCloseTo(3);
  });

  it('round-trips every built-in through the dockview layout format, sizes included', () => {
    for (const t of TEMPLATES) {
      const json = toSerialized(t.tree, { width: 1200, height: 800, stamp: 7, title, focus: t.focus });
      const back = fromSerialized(json)!;
      expect(shape(back), t.id).toEqual(shape(normalizeTree(t.tree)));
      const sizes = (n: TemplateNode): number[] => (n.kind === 'group' ? [] : [...n.sizes.map((s) => Math.round(s * 100)), ...n.children.flatMap(sizes)]);
      expect(sizes(back), t.id).toEqual(sizes(normalizeTree(t.tree)!));
      expect(templatePanels(back).map((p) => p.params ?? {}), t.id).toEqual(templatePanels(t.tree).map((p) => p.params ?? {}));
      // Ids are unique; titles come from the caller; the focus panel's group is active.
      const ids = Object.keys(json.panels);
      expect(new Set(ids).size).toBe(templatePanels(t.tree).length);
      expect(Object.values(json.panels).every((p) => p.title === `T:${p.contentComponent}`)).toBe(true);
      expect(json.activeGroup).toMatch(/^t7-g\d+$/);
    }
  });

  it('keeps the dock size: children sum to their branch', () => {
    const json = toSerialized(builtinTemplate('sermon')!.tree, { width: 1001, height: 777, stamp: 1, title });
    expect(json.grid).toMatchObject({ width: 1001, height: 777, orientation: 'HORIZONTAL' });
    const root = json.grid.root as { size: number; data: { size: number }[] };
    expect(root.size).toBe(777);
    expect(root.data.reduce((a, c) => a + c.size, 0)).toBe(1001);
    const stacked = toSerialized(column([group([panel('a')]), group([panel('b')])], [0.3, 0.7]), { width: 900, height: 600, stamp: 1, title });
    expect(stacked.grid.orientation).toBe('VERTICAL');
    expect((stacked.grid.root as { data: { size: number }[] }).data.map((c) => c.size)).toEqual([180, 420]);
  });

  it('reads no tree from anything that is not a layout', () => {
    expect(fromSerialized(null)).toBeNull();
    expect(fromSerialized({ grid: {}, panels: {} })).toBeNull();
    expect(fromSerialized({ grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ['x'] } }] } }, panels: {} })).toBeNull();
  });
});

describe('built-in templates in a real dock', () => {
  it('has the seven templates of the plan, Study first (⌘1) and Parallel second (⌘2)', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['study', 'parallel', 'exegesis', 'wordstudy', 'works', 'sermon', 'live']);
    expect(TEMPLATES.every((t) => t.titleKey === `template.${t.id}.title` && t.textKey === `template.${t.id}.text`)).toBe(true);
  });

  it('builds each template as its tree says, and reads it back as the same tree', async () => {
    const api = await startDock();
    for (const t of TEMPLATES) {
      act(() => applyPreset(api, t.id));
      expect(api.panels.map((p) => p.api.component).sort(), t.id).toEqual(templatePanels(t.tree).map((p) => p.component).sort());
      expect(shape(fromSerialized(api.toJSON())), t.id).toEqual(shape(normalizeTree(t.tree)));
      expect(api.activePanel?.api.component, t.id).toBe(templatePanels(t.tree)[t.focus]!.component);
      expect(countGroups(t.tree)).toBe(api.groups.length);
    }
  });

  it('Sermon preparation links every linkable panel in group A', async () => {
    const api = await startDock();
    act(() => applyPreset(api, 'sermon'));
    const kinds = api.panels.map((p) => [p.api.component, (p.params as { group?: string }).group]);
    expect(kinds.sort()).toEqual([['guide', 'A'], ['notes', 'A'], ['reader', 'A'], ['sermon', 'A'], ['slides', 'A']]);
  });

  it('Parallel is one reader with three synchronised panes: Luther 1912 · RNT 1630 · KJV', async () => {
    const api = await startDock();
    act(() => applyPreset(api, 'parallel'));
    expect(api.panels).toHaveLength(1);
    const params = api.panels[0]!.params as { version?: string; split?: unknown; group?: string };
    expect(params).toMatchObject({ version: 'LUT1912', group: 'A' });
    const split = parseSplit(params.split)!;
    expect(split.tree).toMatchObject({ kind: 'split', dir: 'row' });
    expect(Object.values(split.panes).map((p) => [p.source, p.mode, p.coupled])).toEqual([
      ['RNT1630', 'read', true],
      ['KJV', 'read', true],
    ]);
  });

  it('Live opens reader, prompter, slides, preaching log and verse lists and offers the Live Studio', () => {
    const live = builtinTemplate('live')!;
    expect(templatePanels(live.tree).map((p) => p.component).sort()).toEqual(['collections', 'preachinglog', 'prompter', 'reader', 'slides']);
    expect(live.extra).toEqual({ labelKey: 'templates.openLiveStudio', action: 'live-studio', noticeKey: 'templates.liveReady' });
  });

  it('Exegesis is a reader with split panes beside lexicon, passage guide and context', () => {
    const ex = builtinTemplate('exegesis')!;
    expect(templatePanels(ex.tree).map((p) => p.component)).toEqual(['reader', 'lexicon', 'guide', 'context']);
    const split = parseSplit(templatePanels(ex.tree)[0]!.params!.split)!;
    expect(Object.values(split.panes).map((p) => p.mode)).toEqual(['interlinear']);
  });
});
