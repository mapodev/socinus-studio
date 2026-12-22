import { describe, expect, it } from 'vitest';
import { paneIds, preset, split, pane, type SplitNode } from '../../../core/split/layoutTree';
import { MAIN, addPane, applyPreset, coupleAll, newPaneId, nextSource, parseSplit, removePane, rotateAround, setPane, type SplitState } from './state';
import { minPaneSize, sourceCandidates } from './model';
import { applySplitAction } from './SplitView';

const two = (): SplitState => addPane(null, MAIN, 'row', 'KJV')!;

describe('split state', () => {
  it('splits the primary pane into a new coupled companion', () => {
    const s = two();
    expect(s.tree).toEqual(split('row', [pane(MAIN), pane('p2')]));
    expect(s.panes).toEqual({ p2: { source: 'KJV', mode: 'read', coupled: true } });
    const s3 = addPane(s, 'p2', 'column', 'LUT1912')!;
    expect(paneIds(s3.tree)).toEqual([MAIN, 'p2', 'p3']);
    expect(newPaneId(s3)).toBe('p4');
  });

  it('survives a round trip through JSON and drops broken panes', () => {
    const s = setPane(addPane(two(), 'p2', 'column', 'NA1904')!, 'p3', { coupled: false, place: { book: 43, chapter: 3 } });
    expect(parseSplit(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const broken = { tree: s.tree, panes: { p2: s.panes.p2 } };
    expect(paneIds(parseSplit(broken)!.tree)).toEqual([MAIN, 'p2']);
    expect(parseSplit({ tree: preset('row2', ['a', 'b']), panes: {} })).toBeNull();
    expect(parseSplit({ tree: preset('row2', [MAIN, 'p2']), panes: { p2: { source: '' } } })).toBeNull();
    expect(parseSplit(undefined)).toBeNull();
    expect(parseSplit({ tree: preset('row2', [MAIN, 'p2']), panes: { p2: { source: 'KJV', place: { book: 'x' } } } })?.panes.p2).toEqual({ source: 'KJV', mode: 'read', coupled: true });
    expect(parseSplit({ tree: preset('row2', [MAIN, 'p2']), panes: { p2: { source: 'KJV', coupled: false, place: { book: 43, chapter: 0 } } } })?.panes.p2).toEqual({ source: 'KJV', mode: 'read', coupled: false });
    // Only ids this view makes, and only the object's own entries.
    expect(parseSplit({ tree: preset('row2', [MAIN, 'x']), panes: { x: { source: 'KJV' } } })).toBeNull();
    expect(parseSplit({ tree: preset('row2', [MAIN, 'p2']), panes: Object.create({ p2: { source: 'KJV' } }) as object })).toBeNull();
  });

  it('forgets the own place when a pane is coupled again or changes its source', () => {
    const free = setPane(two(), 'p2', { coupled: false, place: { book: 1, chapter: 2 } });
    expect(free.panes.p2!.place).toEqual({ book: 1, chapter: 2 });
    expect(setPane(free, 'p2', { coupled: true }).panes.p2!.place).toBeUndefined();
    expect(coupleAll(free).panes.p2).toEqual({ source: 'KJV', mode: 'read', coupled: true });
  });

  it('closing the last companion ends the split view', () => {
    const s3 = addPane(two(), MAIN, 'column', 'LUT1912')!;
    const s2 = removePane(s3, 'p2')!;
    expect(paneIds(s2.tree)).toEqual([MAIN, 'p3']);
    expect(removePane(s2, 'p3')).toBeNull();
    expect(removePane(s2, MAIN)).toBe(s2);
  });

  it('applies presets, keeping the panes shown and adding or closing others', () => {
    const fill = (taken: readonly string[]) => ['KJV', 'LUT1912', 'NA1904', 'LXX'].find((c) => !taken.includes(c))!;
    const g = applyPreset(two(), 'grid4', fill);
    expect(paneIds(g.tree)).toEqual([MAIN, 'p2', 'p3', 'p4']);
    expect(Object.values(g.panes).map((p) => p.source)).toEqual(['KJV', 'LUT1912', 'NA1904']);
    const back = applyPreset(g, 'column2', fill);
    expect(back.tree).toEqual(split('column', [pane(MAIN), pane('p2')]));
    expect(Object.keys(back.panes)).toEqual(['p2']);
    expect(applyPreset(null, 'row3', fill).panes).toEqual({ p2: { source: 'KJV', mode: 'read', coupled: true }, p3: { source: 'LUT1912', mode: 'read', coupled: true } });
  });

  it('rotates the split around a pane', () => {
    expect((rotateAround(two(), 'p2').tree as SplitNode).dir).toBe('column');
  });

  it('offers new sources: preferred editions first, never the primary one', () => {
    const versions = ['LUT1912', 'KJV', 'NA1904', 'RNT1630'].map((code) => ({ code }));
    expect(sourceCandidates(versions, 'LUT1912')).toEqual(['KJV', 'RNT1630', 'NA1904']);
    expect(nextSource(two(), 'LUT1912', ['KJV', 'RNT1630'])).toBe('RNT1630');
    expect(nextSource(two(), 'LUT1912', ['KJV'])).toBe('KJV');
  });

  it('applies the menu actions', () => {
    const c = ['KJV', 'RNT1630'];
    expect(applySplitAction(null, { kind: 'split', pane: MAIN, dir: 'column' }, c, 'LUT1912')?.tree).toEqual(split('column', [pane(MAIN), pane('p2')]));
    expect(applySplitAction(two(), { kind: 'closeAll' }, c, 'LUT1912')).toBeNull();
    expect(applySplitAction(null, { kind: 'syncAll' }, c, 'LUT1912')).toBeUndefined();
    expect(applySplitAction(two(), { kind: 'mode', pane: 'p2', mode: 'interlinear' }, c, 'LUT1912')?.panes.p2!.mode).toBe('interlinear');
  });

  it('keeps the own section of a work pane read freely and forgets it when the pane follows again (PC4)', () => {
    const free = setPane(setPane(two(), 'p2', { source: 'work:12' }), 'p2', { coupled: false, section: 345 });
    expect(free.panes.p2).toEqual({ source: 'work:12', mode: 'read', coupled: false, section: 345 });
    expect(parseSplit(JSON.parse(JSON.stringify(free)))).toEqual(free);
    expect(setPane(free, 'p2', { coupled: true }).panes.p2).toEqual({ source: 'work:12', mode: 'read', coupled: true });
    expect(setPane(free, 'p2', { source: 'work:13' }).panes.p2!.section).toBeUndefined();
    expect(coupleAll(free).panes.p2!.section).toBeUndefined();
    for (const section of [0, -3, 1.5, '7', 1e12]) expect(parseSplit({ tree: free.tree, panes: { p2: { source: 'work:12', section } } })?.panes.p2!.section).toBeUndefined();
  });

  it('sizes panes: 14 em wide, the bar plus three text lines high', () => {
    expect(minPaneSize(13, 18)).toEqual({ w: 182, h: 123 });
  });
});
