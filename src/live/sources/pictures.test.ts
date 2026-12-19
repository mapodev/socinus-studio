// @vitest-environment happy-dom
/** Picture sources (package D): paint sizes and budget, the runner, adding sources. */
import { describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import { checkShow, MAX_ITEMS, type ItemLayout, type LiveShow, type Source, type TextSource } from '../scene/model';
import { fullCanvas } from '../scene/transform';
import { createLiveStore } from '../store';
import { addSourceItem, canAdd, firstLayout, newPictureSource, nextName, PICTURE_KINDS, sourcesNotIn } from './add';
import { capSize, MAX_PAINT_PIXELS, MAX_PAINT_SIDE, paintBox } from './paint';
import { paintEnvs, startPictureSources } from './pictures';
import { deps, fakeCanvases, fakeDecoder, flush, picture, type FakeBitmap } from './testFakes';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const layout = (patch: Partial<ItemLayout> = {}): ItemLayout => ({ ...fullCanvas('fit'), hidden: false, ...patch });

const text = (id: string, patch: Partial<TextSource> = {}): TextSource => ({ ...(newPictureSource('text', id, '', 'Hi') as TextSource), ...patch });

describe('paint sizes', () => {
  it('rounds, keeps the aspect and stays within the budget', () => {
    expect(capSize({ w: 100.4, h: 50.6 })).toEqual({ w: 100, h: 51 });
    const huge = capSize({ w: 38400, h: 21600 });
    expect(huge.w * huge.h).toBeLessThanOrEqual(MAX_PAINT_PIXELS);
    expect(huge.w / huge.h).toBeCloseTo(16 / 9, 2);
    const strip = capSize({ w: 100_000, h: 10 });
    expect(strip.w).toBe(MAX_PAINT_SIDE);
    expect(capSize({ w: 0, h: Number.NaN })).toEqual({ w: 1, h: 1 });
  });

  it('paints a cropped item larger so its visible part maps 1:1 onto the box', () => {
    expect(paintBox(layout({ w: 0.5, h: 0.25 }), { w: 1280, h: 720 })).toEqual({ w: 640, h: 180 });
    expect(paintBox(layout({ w: 0.5, h: 0.5, crop: { l: 0.25, r: 0.25, t: 0, b: 0.5 } }), { w: 1000, h: 1000 })).toEqual({ w: 1000, h: 1000 });
  });
});

function showWith(sources: Source[], items: { id: string; sourceId: string; layout?: ItemLayout; visible?: boolean }[], other: { id: string; sourceId: string }[] = []): LiveShow {
  const store = createLiveStore(settings);
  const base = store.getState().show;
  const item = (i: { id: string; sourceId: string; layout?: ItemLayout; visible?: boolean }) => ({ id: i.id, sourceId: i.sourceId, name: '', visible: i.visible ?? true, locked: false, opacity: 1, layouts: { landscape: i.layout ?? layout() } });
  return {
    ...base,
    sources: [...base.sources, ...sources],
    scenes: [
      { id: 'scene-1', name: '', items: items.map(item) },
      { id: 'scene-2', name: '', items: other.map(item) },
    ],
    programSceneId: 'scene-1',
  };
}

describe('paint surroundings', () => {
  it('takes the box of the item on air in the displayed output, and knows what is on air', () => {
    const show = showWith(
      [text('t1'), text('t2'), text('orphan'), { id: 'c', kind: 'colour', name: '', colour: '#000000', colour2: null, angle: 0, shape: 'linear', stops: [] }],
      [{ id: 'i1', sourceId: 't1', layout: layout({ w: 0.5, h: 0.1 }) }, { id: 'i3', sourceId: 'c' }],
      [{ id: 'i2', sourceId: 't2' }],
    );
    const envs = paintEnvs(show, new Map());
    // The worker draws the solid colour; the orphan is in no scene.
    expect([...envs.keys()]).toEqual(['t1', 't2']);
    const t1 = envs.get('t1')!;
    expect(t1.box).toEqual({ w: 640, h: 72 });
    expect(t1.scale).toBe(1);
    expect(t1.onAir).toBe(true);
    expect(t1.maxSide).toBe(1280);
    expect(envs.get('t2')!.onAir).toBe(false);
  });

  it('studio mode: sources of the preview scene and of the scene going out run as on air (package I)', () => {
    const show = showWith([text('t1'), text('t2')], [{ id: 'i1', sourceId: 't1' }], [{ id: 'i2', sourceId: 't2' }]);
    expect(paintEnvs(show, new Map()).get('t2')!.onAir).toBe(false);
    expect(paintEnvs(show, new Map(), { sceneId: 'scene-2', until: 0 }).get('t2')!.onAir).toBe(true);
    const studio = { ...show, studio: { on: true, previewSceneId: 'scene-2', transition: { kind: 'cut' as const, ms: 300, direction: 'left' as const }, panicSceneId: null } };
    expect(paintEnvs(studio, new Map()).get('t2')!.onAir).toBe(true);
    expect(paintEnvs({ ...studio, studio: { ...studio.studio, on: false } }, new Map()).get('t2')!.onAir).toBe(false);
  });

  it('decodes pictures for the largest active output', () => {
    const show = showWith([text('t1')], [{ id: 'i1', sourceId: 't1' }]);
    const both = { ...show, formats: show.formats.map((f) => ({ ...f, active: true, output: f.id === 'portrait' ? { w: 1080, h: 1920 } : f.output })) };
    expect(paintEnvs(both, new Map()).get('t1')!.maxSide).toBe(1920);
  });
});

describe('picture runner', () => {
  function setup(show: LiveShow) {
    const store = createLiveStore(settings);
    store.setState({ show });
    const sent: { id: string; bitmap: FakeBitmap | null; fade: number }[] = [];
    const engine = { closed: false, sourceBitmap: vi.fn((id: string, bitmap: FakeBitmap | null, fade: number) => void sent.push({ id, bitmap, fade })) };
    const c = fakeCanvases();
    const d = fakeDecoder();
    const errors: string[] = [];
    const runner = startPictureSources(store, (_e, source) => errors.push(source.id), deps({ canvas: c.make as never, decode: d.decode }));
    return { store, sent, engine, c, d, errors, runner };
  }

  it('paints after the other listeners of a change, once per change, into the current engine', async () => {
    const { store, sent, engine, runner } = setup(showWith([text('t1')], [{ id: 'i1', sourceId: 't1' }]));
    store.setState({ engine: engine as unknown as LiveEngine });
    // Nothing is sent synchronously (the engine declares the source first).
    expect(sent).toHaveLength(0);
    await flush();
    expect(sent.map((s) => s.id)).toEqual(['t1']);
    // A change elsewhere in the show paints nothing.
    store.setState((s) => ({ show: { ...s.show, programSceneId: 'scene-1' } }));
    await flush();
    expect(sent).toHaveLength(1);
    store.setState((s) => ({ show: { ...s.show, sources: s.show.sources.map((x) => (x.id === 't1' ? { ...x, text: 'Changed' } : x)) } }));
    await flush();
    expect(sent).toHaveLength(2);
    // A new engine gets every picture again.
    const engine2 = { closed: false, sourceBitmap: vi.fn() };
    store.setState({ engine: engine2 as unknown as LiveEngine });
    await flush();
    expect(engine2.sourceBitmap).toHaveBeenCalledTimes(1);
    runner.dispose();
  });

  it('drops pictures without an engine and closes them', async () => {
    const { c, runner } = setup(showWith([text('t1')], [{ id: 'i1', sourceId: 't1' }]));
    await flush();
    expect(c.bitmaps).toHaveLength(1);
    expect(c.bitmaps[0]!.closed).toBe(true);
    runner.dispose();
  });

  it('forgets painters of removed sources and of colours the worker draws again; steps slideshows', async () => {
    const radial: Source = { id: 'c', kind: 'colour', name: '', colour: '#000000', colour2: '#ffffff', angle: 0, shape: 'radial', stops: [] };
    const slides: Source = { id: 's', kind: 'slideshow', name: '', mediaIds: ['a', 'b'], intervalS: 5, loop: true, order: 'sequence', transition: 'cut', transitionMs: 700 };
    const { store, sent, engine, d, runner } = setup(
      showWith(
        [radial, slides],
        [
          { id: 'i1', sourceId: 'c' },
          { id: 'i2', sourceId: 's' },
        ],
      ),
    );
    store.setState({ engine: engine as unknown as LiveEngine, media: { items: [picture('a'), picture('b')], totalBytes: 0, maxBytes: 1, maxItems: 1 } });
    await flush();
    d.resolveAll();
    await flush();
    expect(sent.map((s) => s.id).sort()).toEqual(['c', 's']);
    expect(runner.step('s', 1)).toBe(true);
    expect(runner.step('c', 1)).toBe(false);
    d.resolveAll();
    await flush();
    expect(sent.filter((s) => s.id === 's').map((s) => s.bitmap?.tag)).toEqual(['a', 'b']);
    // The colour becomes solid: no painter (the worker draws it); a repaint of the engine skips it.
    store.setState((s) => ({ show: { ...s.show, sources: s.show.sources.map((x) => (x.id === 'c' ? { ...radial, colour2: null } : x)) } }));
    await flush();
    store.setState({ engine: { closed: false, sourceBitmap: vi.fn() } as unknown as LiveEngine });
    await flush();
    const latest = store.getState().engine as unknown as { sourceBitmap: ReturnType<typeof vi.fn> };
    expect(latest.sourceBitmap.mock.calls.map((x) => x[0])).not.toContain('c');
    runner.dispose();
    expect(runner.step('s', 1)).toBe(false);
  });
});

describe('adding sources', () => {
  const store = createLiveStore(settings);
  const base = store.getState().show;
  const format = base.formats[0]!;

  it('makes new sources that the show check keeps as they are', () => {
    const sources = PICTURE_KINDS.map((k, i) => newPictureSource(k, `n${i}`, '', 'Title'));
    const r = checkShow({ ...base, sources: [...base.sources, ...sources] });
    if (!r.ok) throw new Error('expected a show');
    expect(r.repairs).toEqual([]);
    expect(r.show.sources.slice(-4)).toEqual(sources);
  });

  it('puts a new item on top, a colour at the bottom, selected format only, within the limits', () => {
    const colour = newPictureSource('colour', 'col', '', '');
    const title = newPictureSource('text', 'txt', '', 'Title');
    let show = addSourceItem(base, 'scene-1', title, format, 'item-t');
    show = addSourceItem(show, 'scene-1', colour, format, 'item-c');
    const items = show.scenes[0]!.items;
    expect(items[0]!.id).toBe('item-c');
    expect(items.at(-1)!.id).toBe('item-t');
    expect(Object.keys(items.at(-1)!.layouts)).toEqual([format.id]);
    expect(show.sources.map((s) => s.id)).toEqual([...base.sources.map((s) => s.id), 'txt', 'col']);
    // A text band across the middle; a colour fills and stretches.
    const band = firstLayout(title, format);
    expect(band.x).toBeCloseTo(0.1);
    expect(band.y + band.h / 2).toBeCloseTo(0.5);
    expect(firstLayout(colour, format).fit).toBe('stretch');
    // An existing source joins another scene without a second copy.
    const two = { ...show, scenes: [...show.scenes, { id: 'scene-2', name: '', items: [] }] };
    expect(sourcesNotIn(two, 'scene-2').map((s) => s.id)).toContain('txt');
    const reused = addSourceItem(two, 'scene-2', title, format, 'item-t2');
    expect(reused.sources).toBe(two.sources);
    expect(sourcesNotIn(reused, 'scene-2').map((s) => s.id)).not.toContain('txt');
    // Full scene, unknown scene: unchanged.
    const full = { ...base, scenes: [{ ...base.scenes[0]!, items: Array.from({ length: MAX_ITEMS }, (_, i) => ({ ...base.scenes[0]!.items[0]!, id: `x${i}` })) }] };
    expect(canAdd(full, 'scene-1', true)).toBe(false);
    expect(addSourceItem(full, 'scene-1', title, format)).toBe(full);
    expect(addSourceItem(base, 'nope', title, format)).toBe(base);
  });

  it('numbers further sources of a kind', () => {
    expect(nextName(base, 'text', 'Text')).toBe('');
    const show = addSourceItem(base, 'scene-1', newPictureSource('text', 'a', '', ''), format);
    expect(nextName(show, 'text', 'Text')).toBe('Text 2');
  });
});
