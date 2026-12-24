import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { checkShow, defaultShow, MAX_FORMATS, type LiveShow } from '../scene/model';
import { addFormat, defaultKbps, newFormatId, removeFormat, withFormat, withFormatSize } from './FormatsPanel';

const show = (): LiveShow => defaultShow(videoSettings('1080p30'), videoSettings('1080p30', 'portrait'));

describe('formats panel edits', () => {
  it('a size of the same aspect changes the output only; another aspect moves the base and the own layouts', () => {
    const s = show();
    const smaller = withFormatSize(s, 'landscape', { w: 1280, h: 720 });
    expect(smaller.formats[0]).toMatchObject({ base: s.formats[0]!.base, output: { w: 1280, h: 720 }, videoKbps: 4500 });
    expect(smaller.scenes).toBe(s.scenes);
    // An item with its own 16:9 box keeps the box's shape on a square canvas (not stretched).
    const verse = s.scenes[0]!.items.find((i) => i.sourceId === 'verse-1')!;
    verse.layouts.landscape = { ...verse.layouts.landscape!, x: 0.1, y: 0.7, w: 0.5, h: 0.2 };
    const b = s.formats[0]!.base;
    const square = withFormatSize(s, 'landscape', { w: 1081, h: 1080 });
    expect(square.formats[0]).toMatchObject({ base: { w: 1082, h: 1080 }, output: { w: 1082, h: 1080 } });
    const moved = square.scenes[0]!.items.find((i) => i.id === verse.id)!.layouts.landscape!;
    expect((moved.w * 1082) / (moved.h * 1080)).toBeCloseTo((0.5 * b.w) / (0.2 * b.h), 3);
    expect(moved.hidden).toBe(verse.layouts.landscape.hidden);
    // The result is a valid show that needs no repair.
    expect(checkShow(square)).toMatchObject({ ok: true, repairs: [] });
    expect(withFormatSize(s, 'landscape', { w: 1920, h: 1080 })).toBe(s);
  });

  it('frame rate and bitrate', () => {
    const s = withFormat(show(), 'portrait', { fps: 60, videoKbps: 12_000 });
    expect(s.formats[1]).toMatchObject({ fps: 60, videoKbps: 12_000 });
    expect(defaultKbps({ w: 1080, h: 1920 }, 30)).toBe(8000);
    expect(defaultKbps({ w: 1920, h: 1080 }, 60)).toBe(12_000);
    expect(defaultKbps({ w: 1280, h: 720 }, 30)).toBe(4500);
    expect(defaultKbps({ w: 640, h: 360 }, 30)).toBe(2500);
  });

  it('adds formats with free ids up to the limit and removes them with their layouts', () => {
    let s = show();
    expect(newFormatId(s, { w: 1920, h: 1080 })).toBe('landscape-2');
    const added = addFormat(s, { w: 720, h: 1280 })!;
    expect(added.id).toBe('portrait-2');
    expect(added.show.formats.at(-1)).toMatchObject({ output: { w: 720, h: 1280 }, fps: 30, videoKbps: 4500, active: false });
    s = added.show;
    while (s.formats.length < MAX_FORMATS) s = addFormat(s, { w: 1080, h: 1080 })!.show;
    expect(addFormat(s, { w: 1080, h: 1080 })).toBeNull();

    const withOwn = show();
    withOwn.scenes[0]!.items[0]!.layouts.portrait = { ...withOwn.scenes[0]!.items[0]!.layouts.landscape! };
    const removed = removeFormat(withOwn, 'portrait')!;
    expect(removed.formats.map((f) => f.id)).toEqual(['landscape']);
    expect(removed.scenes[0]!.items.every((i) => !i.layouts.portrait)).toBe(true);
    expect(removeFormat(removed, 'landscape')).toBeNull();
    // The only format on air gone: the first other one takes its place.
    expect(removeFormat(show(), 'landscape')!.formats.map((f) => [f.id, f.active])).toEqual([['portrait', true]]);
    const dual: LiveShow = { ...show(), formats: show().formats.map((f) => ({ ...f, active: true })) };
    expect(removeFormat(dual, 'landscape')!.formats.map((f) => [f.id, f.active])).toEqual([['portrait', true]]);
    expect(checkShow(removeFormat(show(), 'landscape')!)).toMatchObject({ ok: true });
  });
});
