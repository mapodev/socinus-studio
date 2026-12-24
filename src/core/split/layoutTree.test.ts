import { describe, expect, it } from 'vitest';
import {
  MAX_PANES,
  MIN_FRACTION,
  closePane,
  countPanes,
  drawnDir,
  equalize,
  layoutRects,
  minSize,
  moveSash,
  normalize,
  pane,
  paneIds,
  parentPath,
  parseLayout,
  preset,
  rotateSplit,
  split,
  splitPane,
  type LayoutNode,
  type SplitNode,
} from './layoutTree';

const MIN = { w: 200, h: 120 };
const sizes = (n: LayoutNode) => (n as SplitNode).sizes.map((s) => Math.round(s * 1000) / 1000);

describe('splitPane', () => {
  it('nests a new split when the orientation differs', () => {
    const t = splitPane(pane('main'), 'main', 'row', 'p2');
    expect(t).toEqual(split('row', [pane('main'), pane('p2')], [0.5, 0.5]));
    const t2 = splitPane(t, 'p2', 'column', 'p3');
    expect(t2).toEqual(split('row', [pane('main'), split('column', [pane('p2'), pane('p3')])], [0.5, 0.5]));
  });

  it('adds a sibling sharing the target size in a split of the same orientation', () => {
    const t = splitPane(splitPane(pane('main'), 'main', 'row', 'p2'), 'main', 'row', 'p3');
    expect(paneIds(t)).toEqual(['main', 'p3', 'p2']);
    expect(sizes(t)).toEqual([0.25, 0.25, 0.5]);
  });

  it('stops at the pane limit and ignores unknown targets or duplicate ids', () => {
    let t: LayoutNode = pane('main');
    for (let i = 2; i <= 8; i += 1) t = splitPane(t, 'main', i % 2 ? 'row' : 'column', `p${i}`);
    expect(countPanes(t)).toBe(MAX_PANES);
    expect(splitPane(pane('main'), 'x', 'row', 'p2')).toEqual(pane('main'));
    const two = splitPane(pane('main'), 'main', 'row', 'p2');
    expect(splitPane(two, 'main', 'row', 'p2')).toBe(two);
  });
});

describe('closePane, rotate, resize', () => {
  const t = preset('oneTwo', ['main', 'p2', 'p3']);

  it('closes a pane and collapses single-child splits', () => {
    expect(closePane(t, 'p3')).toEqual(split('row', [pane('main'), pane('p2')], [0.5, 0.5]));
    expect(closePane(pane('main'), 'main')).toBeNull();
  });

  it('merges a split into its parent when it takes the same orientation', () => {
    const rotated = rotateSplit(t, [1]);
    expect(rotated.kind).toBe('split');
    expect((rotated as SplitNode).dir).toBe('row');
    expect(paneIds(rotated)).toEqual(['main', 'p2', 'p3']);
    expect(sizes(rotated)).toEqual([0.5, 0.25, 0.25]);
  });

  it('rotates the root between row and column', () => {
    expect((rotateSplit(preset('row2', ['main', 'p2']), []) as SplitNode).dir).toBe('column');
  });

  it('moves a sash and keeps the minimum share on both sides', () => {
    const r = preset('row2', ['main', 'p2']);
    expect(sizes(moveSash(r, [], 0, 0.2))).toEqual([0.7, 0.3]);
    expect(sizes(moveSash(r, [], 0, 0.9))).toEqual([1 - MIN_FRACTION, MIN_FRACTION]);
    expect(sizes(moveSash(r, [], 0, -0.9))).toEqual([MIN_FRACTION, 1 - MIN_FRACTION]);
    expect(moveSash(r, [], 5, 0.1)).toBe(r);
    expect(sizes(equalize(moveSash(r, [], 0, 0.2), []))).toEqual([0.5, 0.5]);
  });

  it('two panes smaller than the minimum together share what they have instead of snapping', () => {
    // [0.6, 0.2, 0.2] with a minimum of 0.35 (a large minimum pane size in a small window): the sash
    // between the two small panes cannot move, and no drag shrinks one of them to a sliver.
    const r = split('row', [pane('a'), pane('b'), pane('c')], [0.6, 0.2, 0.2]);
    for (const delta of [-0.3, -0.01, 0.01, 0.3]) expect(moveSash(r, [], 1, delta, 0.35)).toBe(r);
    // [0.6, 0.3, 0.1]: they end up equal at most, never crossed.
    const s = split('row', [pane('a'), pane('b'), pane('c')], [0.6, 0.3, 0.1]);
    expect(sizes(moveSash(s, [], 1, 0.1, 0.35)).map((x) => Number(x.toFixed(6)))).toEqual([0.6, 0.2, 0.2]);
  });

  it('finds the split holding a pane', () => {
    expect(parentPath(t, 'p3')).toEqual([1]);
    expect(parentPath(t, 'main')).toEqual([]);
    expect(parentPath(pane('main'), 'main')).toBeNull();
  });
});

describe('presets', () => {
  it('builds the five arrangements', () => {
    expect(preset('row2', ['a', 'b'])).toEqual(split('row', [pane('a'), pane('b')]));
    expect(paneIds(preset('row3', ['a', 'b', 'c']))).toEqual(['a', 'b', 'c']);
    expect((preset('column2', ['a', 'b']) as SplitNode).dir).toBe('column');
    expect(preset('grid4', ['a', 'b', 'c', 'd'])).toEqual(split('column', [split('row', [pane('a'), pane('b')]), split('row', [pane('c'), pane('d')])]));
    expect(preset('oneTwo', ['a', 'b', 'c'])).toEqual(split('row', [pane('a'), split('column', [pane('b'), pane('c')])]));
  });
});

describe('normalize and parseLayout', () => {
  it('normalises sizes and nested same-orientation splits', () => {
    const n = normalize({ kind: 'split', dir: 'row', children: [pane('a'), { kind: 'split', dir: 'row', children: [pane('b'), pane('c')], sizes: [1, 3] }], sizes: [2, 2] });
    expect(paneIds(n)).toEqual(['a', 'b', 'c']);
    expect(sizes(n)).toEqual([0.5, 0.125, 0.375]);
  });

  it('accepts saved trees and refuses broken ones', () => {
    const saved = JSON.parse(JSON.stringify(preset('grid4', ['main', 'p2', 'p3', 'p4']))) as unknown;
    expect(parseLayout(saved)).toEqual(preset('grid4', ['main', 'p2', 'p3', 'p4']));
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout({ kind: 'split', dir: 'diagonal', children: [pane('a'), pane('b')] })).toBeNull();
    expect(parseLayout(split('row', [pane('a'), pane('a')]))).toBeNull();
    expect(parseLayout(split('row', ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(pane)))).toBeNull();
    expect(parseLayout({ kind: 'split', dir: 'row', children: [pane('a'), pane('b')], sizes: ['x', -1] })).toEqual(split('row', [pane('a'), pane('b')], [0.5, 0.5]));
    expect(parseLayout({ kind: 'split', dir: 'row', children: [pane('a'), pane('b')], sizes: [1e308, 1e308] })).toEqual(split('row', [pane('a'), pane('b')], [0.5, 0.5]));
    expect(parseLayout(split('row', [pane('a'), pane('__proto__')]))).toBeNull();
    expect(parseLayout(split('row', [pane('a'), pane('b c')]))).toBeNull();
  });
});

describe('layoutRects', () => {
  it('lays out rows, columns and mixed grids with sashes', () => {
    const l = layoutRects(preset('oneTwo', ['main', 'p2', 'p3']), { x: 0, y: 0, w: 800, h: 600 }, MIN);
    expect(l.panes.get('main')).toEqual({ x: 0, y: 0, w: 400, h: 600 });
    expect(l.panes.get('p2')).toEqual({ x: 400, y: 0, w: 400, h: 300 });
    expect(l.panes.get('p3')).toEqual({ x: 400, y: 300, w: 400, h: 300 });
    expect(l.sashes).toHaveLength(2);
    expect(l.sashes[0]).toMatchObject({ dir: 'row', at: 400, from: 0, to: 600, length: 800 });
    expect(l.sashes[1]).toMatchObject({ dir: 'column', at: 300, from: 400, to: 800, path: [1] });
  });

  it('stacks a row that is too narrow and puts a short column side by side, without changing the tree', () => {
    const row = preset('row3', ['a', 'b', 'c']);
    expect(minSize(row, MIN)).toEqual({ w: 600, h: 120 });
    const narrow = layoutRects(row, { x: 0, y: 0, w: 500, h: 900 }, MIN);
    expect(narrow.panes.get('b')).toEqual({ x: 0, y: 300, w: 500, h: 300 });
    expect(narrow.sashes[0]).toMatchObject({ dir: 'column', savedDir: 'row' });
    expect((row as SplitNode).dir).toBe('row');
    const column = preset('column2', ['a', 'b']);
    expect(drawnDir(column as SplitNode, { w: 800, h: 200 }, MIN)).toBe('row');
    expect(drawnDir(column as SplitNode, { w: 800, h: 400 }, MIN)).toBe('column');
    // Neither fits: the saved orientation stays.
    expect(drawnDir(row as SplitNode, { w: 300, h: 200 }, MIN)).toBe('row');
  });
});
