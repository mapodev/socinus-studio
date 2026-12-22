/**
 * Video filters in the show (package O): defaults, what counts as active, the files a show needs,
 * the pure edits the panel commits, and the cleaning `checkShow` runs (the cases shared with Rust
 * are in `scene/check-show.cases.json`).
 */
import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { checkShow, defaultShow, type ColourSource, type LiveShow, type Source } from '../scene/model';
import {
  addVideoFilter,
  cleanVideoFilters,
  filterActive,
  filterMediaIds,
  filtersOf,
  hasActiveFilters,
  MAX_VIDEO_FILTERS,
  moveVideoFilter,
  newVideoFilter,
  patchVideoFilter,
  removeVideoFilter,
  VIDEO_FILTER_KINDS,
  VIDEO_FILTER_PARAMS,
  type VideoFilter,
} from './model';

const colour = (id: string, filters?: VideoFilter[]): ColourSource => ({ id, kind: 'colour', name: '', colour: '#204060', colour2: null, angle: 0, shape: 'linear', stops: [], ...(filters ? { filters } : {}) });
const showWith = (...sources: Source[]): LiveShow => ({ ...defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait')), sources });

describe('video filter model', () => {
  it('makes every kind with its defaults, switched on', () => {
    for (const kind of VIDEO_FILTER_KINDS) {
      const f = newVideoFilter(kind, `f-${kind}`) as unknown as Record<string, unknown>;
      expect(f).toMatchObject({ id: `f-${kind}`, kind, on: true });
      for (const [p, [, , def]] of Object.entries(VIDEO_FILTER_PARAMS[kind])) expect(f[p], `${kind}.${p}`).toBe(def);
    }
    expect(newVideoFilter('chromaKey', 'k')).toMatchObject({ keyColour: '#00ff00', similarity: 400, smoothness: 80, spill: 100 });
    expect(newVideoFilter('mask', 'm')).toMatchObject({ mediaId: null, mode: 'alpha', stretch: false, opacity: 1 });
    expect(newVideoFilter('scroll', 's')).toMatchObject({ speedX: 100, speedY: 0, loop: true });
    // A new filter is valid as it is.
    expect(cleanVideoFilters([newVideoFilter('lut', 'l')], [], 'x')).toEqual([newVideoFilter('lut', 'l')]);
  });

  it('counts a filter as active when switched on and, for LUTs and masks, with a file', () => {
    expect(filterActive(newVideoFilter('blur', 'b'))).toBe(true);
    expect(filterActive({ ...newVideoFilter('blur', 'b'), on: false })).toBe(false);
    expect(filterActive(newVideoFilter('lut', 'l'))).toBe(false);
    expect(filterActive({ ...(newVideoFilter('lut', 'l') as VideoFilter & { mediaId: string | null }), mediaId: 'a1' } as VideoFilter)).toBe(true);
    expect(hasActiveFilters(colour('c'))).toBe(false);
    expect(hasActiveFilters(colour('c', [{ ...newVideoFilter('sharpen', 's'), on: false }]))).toBe(false);
    expect(hasActiveFilters(colour('c', [newVideoFilter('sharpen', 's')]))).toBe(true);
  });

  it('lists the files of switched-on LUT and mask filters', () => {
    const lut = { ...newVideoFilter('lut', 'l'), mediaId: 'cube-1' } as VideoFilter;
    const off = { ...newVideoFilter('lut', 'l2'), mediaId: 'cube-2', on: false } as VideoFilter;
    const mask = { ...newVideoFilter('mask', 'm'), mediaId: 'pic-1' } as VideoFilter;
    const r = filterMediaIds(showWith(colour('a', [lut, off]), colour('b', [mask, newVideoFilter('mask', 'm2')])));
    expect([...r.luts]).toEqual(['cube-1']);
    expect([...r.masks]).toEqual(['pic-1']);
  });

  it('cleans lists from disk: numbers clamped, unknown kinds and broken entries dropped, limit kept', () => {
    const repairs: string[] = [];
    const raw = [
      { id: 'a', kind: 'correction', hue: 999, gamma: 'x', on: 'yes' },
      { id: 'a', kind: 'blur' },
      { id: 'b', kind: 'mask', mode: 'screen', mediaId: 'NOT valid' },
      { id: 'c', kind: 'colourKey', keyColour: '#FF00FF' },
      { id: 'd', kind: 'glow' },
      'blur',
    ];
    const list = cleanVideoFilters(raw, repairs, 'sources[0].filters');
    expect(list.map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(list[0]).toMatchObject({ hue: 180, gamma: 0, on: true });
    expect(list[1]).toMatchObject({ mode: 'alpha', mediaId: null });
    expect(list[2]).toMatchObject({ keyColour: '#ff00ff' });
    expect(repairs).toEqual(['sources[0].filters[1]: duplicate id dropped', 'sources[0].filters[4]: dropped', 'sources[0].filters[5]: dropped']);
    const many = Array.from({ length: MAX_VIDEO_FILTERS + 2 }, (_, i) => ({ id: `f${i}`, kind: 'sharpen' }));
    const capped: string[] = [];
    expect(cleanVideoFilters(many, capped, 'x')).toHaveLength(MAX_VIDEO_FILTERS);
    expect(capped).toHaveLength(2);
    expect(cleanVideoFilters(undefined, capped, 'x')).toEqual([]);
    expect(cleanVideoFilters({}, capped, 'y')).toEqual([]);
    expect(capped.at(-1)).toBe('y: not a list');
  });

  it('keeps filters through checkShow and leaves the field out when there are none', () => {
    const blur = newVideoFilter('blur', 'b');
    const r = checkShow({ ...showWith(colour('a', [blur]), colour('b', []), colour('c')) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.show.sources[0]!.filters).toEqual([blur]);
    expect('filters' in r.show.sources[1]!).toBe(false);
    expect('filters' in r.show.sources[2]!).toBe(false);
    // (Items of the default scenes lose their sources here; nothing about filters is repaired.)
    expect(r.repairs.filter((x) => x.startsWith('sources'))).toEqual([]);
  });
});

describe('video filter edits', () => {
  const base = showWith(colour('a'), colour('b'));

  it('adds at the end, up to the limit, never twice', () => {
    const one = addVideoFilter(base, 'a', newVideoFilter('blur', 'f1'));
    const two = addVideoFilter(one, 'a', newVideoFilter('sharpen', 'f2'));
    expect(filtersOf(two.sources[0]!).map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(two.sources[1]).toBe(base.sources[1]);
    expect(addVideoFilter(two, 'a', newVideoFilter('blur', 'f1'))).toBe(two);
    expect(addVideoFilter(base, 'missing', newVideoFilter('blur', 'x'))).toBe(base);
    let full = base;
    for (let i = 0; i < MAX_VIDEO_FILTERS; i++) full = addVideoFilter(full, 'a', newVideoFilter('blur', `x${i}`));
    expect(addVideoFilter(full, 'a', newVideoFilter('blur', 'over'))).toBe(full);
  });

  it('patches fields, clamping numbers, keeping id and kind, unchanged when nothing changes', () => {
    const show = addVideoFilter(base, 'a', newVideoFilter('correction', 'c'));
    const next = patchVideoFilter(show, 'a', 'c', { hue: 500, brightness: 0.2, kind: 'blur', id: 'z', unknown: 1 });
    expect(filtersOf(next.sources[0]!)[0]).toMatchObject({ id: 'c', kind: 'correction', hue: 180, brightness: 0.2 });
    expect('unknown' in filtersOf(next.sources[0]!)[0]!).toBe(false);
    expect(patchVideoFilter(next, 'a', 'c', { hue: 180 })).toBe(next);
    expect(patchVideoFilter(next, 'a', 'nope', { hue: 0 })).toBe(next);
    expect(filtersOf(patchVideoFilter(next, 'a', 'c', { on: false }).sources[0]!)[0]!.on).toBe(false);
  });

  it('moves within the list and removes, dropping the field with the last filter', () => {
    let show = base;
    for (const id of ['f1', 'f2', 'f3']) show = addVideoFilter(show, 'a', newVideoFilter('blur', id));
    const ids = (s: LiveShow) => filtersOf(s.sources[0]!).map((f) => f.id);
    expect(ids(moveVideoFilter(show, 'a', 'f3', -1))).toEqual(['f1', 'f3', 'f2']);
    expect(ids(moveVideoFilter(show, 'a', 'f1', 5))).toEqual(['f2', 'f3', 'f1']);
    expect(moveVideoFilter(show, 'a', 'f1', -1)).toBe(show);
    const one = removeVideoFilter(removeVideoFilter(show, 'a', 'f1'), 'a', 'f2');
    expect(ids(one)).toEqual(['f3']);
    const none = removeVideoFilter(one, 'a', 'f3');
    expect('filters' in none.sources[0]!).toBe(false);
    expect(removeVideoFilter(none, 'a', 'f3')).toBe(none);
  });
});
