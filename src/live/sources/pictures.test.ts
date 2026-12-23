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
import { formatEnvs, paintEnvs, paintsPerFormat, startPictureSources } from './pictures';
import { paintedFormats } from './verse';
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
  /** Surroundings of the sources painted per format, in format `id`. */
  const inFormat = (show: LiveShow, id = 'landscape', outgoing: Parameters<typeof formatEnvs>[3] = null) =>
    new Map([...formatEnvs(show, new Map(), paintedFormats(show, id), outgoing)].map(([source, per]) => [source, per.get(id)!]));

  it('takes the box of the item on air in each painted output, and knows what is on air', () => {
    const show = showWith(
      [text('t1'), text('t2'), text('orphan'), { id: 'c', kind: 'colour', name: '', colour: '#000000', colour2: null, angle: 0, shape: 'linear', stops: [] }],
      [{ id: 'i1', sourceId: 't1', layout: layout({ w: 0.5, h: 0.1 }) }, { id: 'i3', sourceId: 'c' }],
      [{ id: 'i2', sourceId: 't2' }],
    );
    const envs = inFormat(show);
    // The worker draws the solid colour; the orphan is in no scene.
    expect([...envs.keys()]).toEqual(['t1', 't2']);
    const t1 = envs.get('t1')!;
    expect(t1.box).toEqual({ w: 640, h: 72 });
    expect(t1.scale).toBe(1);
    expect(t1.onAir).toBe(true);
    expect(t1.maxSide).toBe(1280);
    expect(t1.format.id).toBe('landscape');
    expect(envs.get('t2')!.onAir).toBe(false);
  });

  it('studio mode: sources of the preview scene and of the scene going out run as on air (package I)', () => {
    const show = showWith([text('t1'), text('t2')], [{ id: 'i1', sourceId: 't1' }], [{ id: 'i2', sourceId: 't2' }]);
    expect(inFormat(show).get('t2')!.onAir).toBe(false);
    expect(inFormat(show, 'landscape', { sceneId: 'scene-2', until: 0 }).get('t2')!.onAir).toBe(true);
    const studio = { ...show, studio: { on: true, previewSceneId: 'scene-2', transition: { kind: 'cut' as const, ms: 300, direction: 'left' as const }, panicSceneId: null } };
    expect(inFormat(studio).get('t2')!.onAir).toBe(true);
    expect(inFormat({ ...studio, studio: { ...studio.studio, on: false } }).get('t2')!.onAir).toBe(false);
  });

  it('knows what is in the program, not only in the preview of studio mode (audit B2, B3)', () => {
    const image = newPictureSource('image', 'img', '', '');
    const show = showWith(
      [text('t1'), text('t2'), image],
      [{ id: 'i1', sourceId: 't1' }],
      [
        { id: 'i2', sourceId: 't2' },
        { id: 'i3', sourceId: 'img' },
      ],
    );
    const studio = { ...show, studio: { on: true, previewSceneId: 'scene-2', transition: { kind: 'cut' as const, ms: 300, direction: 'left' as const }, panicSceneId: null } };
    const cued = inFormat(studio).get('t2')!;
    expect([cued.onAir, cued.inProgram]).toEqual([true, false]);
    expect(inFormat(studio).get('t1')!.inProgram).toBe(true);
    const once = paintEnvs(studio, new Map()).get('img')!;
    expect([once.onAir, once.inProgram]).toEqual([true, false]);
    // Going out in a transition, it is still in the program.
    expect(inFormat(studio, 'landscape', { sceneId: 'scene-2', until: 0 }).get('t2')!.inProgram).toBe(true);
  });

  it('decodes pictures once, for the largest active output; text, painted colours and provided kinds per format (package SW)', () => {
    const image = newPictureSource('image', 'img', '', '');
    const radial: Source = { id: 'r', kind: 'colour', name: '', colour: '#000000', colour2: '#ffffff', angle: 0, shape: 'radial', stops: [] };
    const show = showWith([text('t1'), image, radial], [{ id: 'i1', sourceId: 't1', layout: layout({ x: 0, y: 0.8, w: 1, h: 0.2 }) }, { id: 'i2', sourceId: 'img' }, { id: 'i3', sourceId: 'r' }]);
    const both = { ...show, formats: show.formats.map((f) => ({ ...f, active: true, output: f.id === 'portrait' ? { w: 1080, h: 1920 } : f.output })) };
    expect([text('t'), radial, image].map(paintsPerFormat)).toEqual([true, true, false]);
    const once = paintEnvs(both, new Map());
    expect([...once.keys()]).toEqual(['img']);
    expect(once.get('img')!.maxSide).toBe(1920);
    const per = formatEnvs(both, new Map(), paintedFormats(both, 'landscape'));
    expect([...per.keys()]).toEqual(['t1', 'r']);
    // Each format gets the item's box in its own output (9:16 derives its layout from 16:9 here).
    const t1 = per.get('t1')!;
    expect([...t1.keys()]).toEqual(['landscape', 'portrait']);
    expect(t1.get('landscape')!.box).toEqual({ w: 1280, h: 144 });
    expect(t1.get('portrait')!.format.id).toBe('portrait');
    expect(t1.get('portrait')!.box.w).toBe(1080);
    expect(t1.get('portrait')!.unit).toBe(1);
    expect(formatEnvs(both, new Map(), []).size).toBe(0);
  });
});

describe('picture runner', () => {
  function setup(show: LiveShow) {
    const store = createLiveStore(settings);
    store.setState({ show });
    const sent: { id: string; bitmap: FakeBitmap | null; fade: number; format?: string }[] = [];
    const engine = {
      closed: false,
      sourceBitmap: vi.fn((id: string, bitmap: FakeBitmap | null, fade: number, format?: string) => void sent.push({ id, bitmap, fade, format })),
      sourceForget: vi.fn(),
    };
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

  it('paints text per painted format with its format, pictures once without one; forgets a format no longer painted (package SW)', async () => {
    const image = { ...newPictureSource('image', 'img', '', ''), mediaId: 'a' } as Source;
    const { store, sent, engine, d, runner } = setup(showWith([text('t1'), image], [{ id: 'i1', sourceId: 't1', layout: layout({ x: 0, y: 0.8, w: 1, h: 0.2 }) }, { id: 'i2', sourceId: 'img' }]));
    store.setState({ engine: engine as unknown as LiveEngine, media: { items: [picture('a')], totalBytes: 0, maxBytes: 1, maxItems: 1 } });
    await flush();
    d.resolveAll();
    await flush();
    expect(sent.map((s) => [s.id, s.format]).sort()).toEqual([
      ['img', undefined],
      ['t1', 'landscape'],
    ]);
    // 9:16 goes on: the text gets a picture of its own, laid out for 9:16; the picture is not decoded again.
    store.setState((s) => ({ show: { ...s.show, formats: s.show.formats.map((f) => ({ ...f, active: true })) } }));
    await flush();
    d.resolveAll();
    await flush();
    const portrait = store.getState().show.formats.find((f) => f.id === 'portrait')!;
    expect(sent.slice(2).map((s) => [s.id, s.format])).toEqual([['t1', 'portrait']]);
    expect(sent[2]!.bitmap!.width).toBe(portrait.output.w);
    // A text change paints both formats.
    store.setState((s) => ({ show: { ...s.show, sources: s.show.sources.map((x) => (x.id === 't1' ? { ...x, text: 'Neu' } : x)) } }));
    await flush();
    expect(sent.slice(3).map((s) => s.format).sort()).toEqual(['landscape', 'portrait']);
    // 9:16 off again (the editor shows 16:9): the worker drops the 9:16 picture.
    expect(engine.sourceForget).not.toHaveBeenCalled();
    store.setState((s) => ({ show: { ...s.show, formats: s.show.formats.map((f) => ({ ...f, active: f.id === 'landscape' })) } }));
    await flush();
    expect(engine.sourceForget.mock.calls).toEqual([['t1', 'portrait']]);
    runner.dispose();
  });

  it('starts countdowns again when the broadcast or a recording alone starts, not when the engine restarts on air (audit B2)', async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const cd = text('t1', { text: '{time}', countdown: { mode: 'duration', seconds: 300, at: '10:00' } });
      const store = createLiveStore(settings);
      store.setState({ show: showWith([cd], [{ id: 'i1', sourceId: 't1' }]) });
      const c = fakeCanvases();
      const runner = startPictureSources(store, () => undefined, deps({ canvas: c.make as never, now: () => now }));
      const engine = () => store.setState({ engine: { closed: false, sourceBitmap: vi.fn(), sourceForget: vi.fn() } as unknown as LiveEngine });
      const after = async (ms: number) => {
        now += ms;
        await vi.advanceTimersByTimeAsync(300);
        return c.canvases.at(-1)!.ctx.calls.filter((k) => k.op === 'fillText').at(-1)!.args[0];
      };
      engine();
      await flush();
      expect(await after(290_000)).toBe('0:10');
      store.setState({ phase: 'starting' });
      expect(await after(5000)).toBe('0:05');
      store.setState({ phase: 'live' });
      expect(await after(0)).toBe('5:00');
      expect(await after(10_000)).toBe('4:50');
      // The engine fails on air and is made again: the time goes on.
      engine();
      expect(await after(10_000)).toBe('4:40');
      // A recording joins the broadcast, the stream ends and the recording goes on: still the same run.
      store.setState({ recording: { step: 'starting', status: null, formats: ['landscape'] } });
      store.setState({ recording: { step: 'on', status: null, formats: ['landscape'] } });
      store.setState({ phase: 'stopping' });
      store.setState({ phase: 'recording' });
      expect(await after(10_000)).toBe('4:30');
      store.setState({ phase: 'off', recording: null });
      expect(await after(0)).toBe('4:30');
      // A recording alone: from the full time once it runs.
      store.setState({ phase: 'recording', recording: { step: 'starting', status: null, formats: ['landscape'] } });
      expect(await after(0)).toBe('4:30');
      store.setState({ recording: { step: 'on', status: null, formats: ['landscape'] } });
      expect(await after(0)).toBe('5:00');
      runner.dispose();
    } finally {
      vi.useRealTimers();
    }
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
