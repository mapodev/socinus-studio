import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import {
  assignTracks,
  canvasFormat,
  checkShow,
  CANVAS_PRESETS,
  defaultShow,
  evenSize,
  layoutFor,
  orientationOf,
  presetOf,
  scaledOutput,
  validId,
  withLayout,
  withoutLayout,
  workerLayers,
  MAX_ACTIVE_FORMATS,
  SHOW_SCHEMA,
  type ItemLayout,
  type LiveShow,
} from './model';
import { fullCanvas } from './transform';

const show = (): LiveShow => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

describe('canvas presets and sizes', () => {
  it('has the five presets with even sizes', () => {
    expect(CANVAS_PRESETS.map((p) => `${p.size.w}x${p.size.h}`)).toEqual(['1920x1080', '1280x720', '1080x1920', '720x1280', '1080x1080']);
    expect(presetOf({ w: 1080, h: 1920 })?.orientation).toBe('portrait');
    expect(presetOf({ w: 1000, h: 1000 })).toBeNull();
    expect(orientationOf({ w: 1080, h: 1080 })).toBe('square');
  });

  it('makes custom sizes even and within what the encoder accepts', () => {
    expect(evenSize({ w: 1001, h: 99 })).toEqual({ w: 1002, h: 160 });
    expect(evenSize({ w: 99999, h: Number.NaN })).toEqual({ w: 3840, h: 160 });
  });

  it('scales an output to a shorter side with the base aspect', () => {
    expect(scaledOutput({ w: 1920, h: 1080 }, 720)).toEqual({ w: 1280, h: 720 });
    expect(scaledOutput({ w: 1080, h: 1920 }, 720)).toEqual({ w: 720, h: 1280 });
    expect(scaledOutput({ w: 1080, h: 1080 }, 720)).toEqual({ w: 720, h: 720 });
  });
});

describe('default show', () => {
  it('is the 0.4.x scene: camera full frame, verse on top, 16:9 on air, 9:16 prepared', () => {
    const s = show();
    expect(s.formats.map((f) => [f.id, f.base.w, f.base.h, f.active])).toEqual([
      ['landscape', 1280, 720, true],
      ['portrait', 720, 1280, false],
    ]);
    const items = s.scenes[0]!.items;
    expect(items.map((i) => s.sources.find((x) => x.id === i.sourceId)?.kind)).toEqual(['camera', 'verse']);
    expect(items[0]!.layouts.landscape).toMatchObject({ x: 0, y: 0, w: 1, h: 1, fit: 'fill' });
    expect(checkShow(s)).toEqual({ ok: true, show: s, repairs: [] });
  });
});

describe('layouts per format', () => {
  const s = show();
  const [landscape, portrait] = s.formats as [typeof s.formats[0], typeof s.formats[0]];
  const camera = s.scenes[0]!.items[0]!;

  it('derives a missing layout from the nearest format and stores an explicit one when edited', () => {
    expect(layoutFor(camera, portrait, s.formats)).toMatchObject({ x: 0, y: 0, w: 1, h: 1, fit: 'fill', hidden: false });
    const own: ItemLayout = { ...fullCanvas('fit'), x: 0.1, y: 0.3, w: 0.8, h: 0.3, hidden: false };
    const edited = withLayout(camera, 'portrait', own);
    expect(layoutFor(edited, portrait, s.formats)).toBe(own);
    // The 16:9 layout is untouched; removing the 9:16 one links it again.
    expect(layoutFor(edited, landscape, s.formats)).toBe(camera.layouts.landscape);
    expect(layoutFor(withoutLayout(edited, 'portrait'), portrait, s.formats).fit).toBe('fill');
  });

  it('prefers the format with the nearest aspect', () => {
    const square = canvasFormat('square', { w: 1080, h: 1080 }, { fps: 30, kbps: 6000 }, false);
    const tall = canvasFormat('tall', { w: 1080, h: 1350 }, { fps: 30, kbps: 6000 }, false);
    const formats = [landscape, square, tall];
    const item = {
      ...camera,
      layouts: { landscape: { ...fullCanvas('fit'), w: 0.5, hidden: false }, square: { ...fullCanvas('fit'), x: 0.2, y: 0.2, w: 0.3, h: 0.3, hidden: false } },
    };
    // 4:5 is nearer to 1:1 than to 16:9.
    const d = layoutFor(item, tall, formats);
    expect(d.w).toBeCloseTo(0.3, 6);
  });

  it('falls back to the whole canvas without any layout', () => {
    expect(layoutFor({ ...camera, layouts: {} }, landscape, s.formats)).toMatchObject({ x: 0, y: 0, w: 1, h: 1, fit: 'fit' });
  });

  it('gives every active format its own video track', () => {
    const formats = [
      { ...portrait, active: true },
      { ...landscape, active: true },
      canvasFormat('square', { w: 1080, h: 1080 }, { fps: 30, kbps: 6000 }, true),
      canvasFormat('off', { w: 1080, h: 1080 }, { fps: 30, kbps: 6000 }, false),
    ];
    expect([...assignTracks(formats)]).toEqual([
      ['portrait', 2],
      ['landscape', 0],
      ['square', 3],
    ]);
  });
});

describe('compositor layers (protocol v2)', () => {
  it('resolves the scene per active format and leaves hidden items out', () => {
    const s = show();
    s.formats[1]!.active = true;
    const scene = s.scenes[0]!;
    const verse = scene.items[1]!;
    scene.items[1] = withLayout(verse, 'portrait', { ...fullCanvas('stretch'), hidden: true });
    const layers = workerLayers(s, scene);
    expect(Object.keys(layers)).toEqual(['landscape', 'portrait']);
    expect(layers.landscape!.map((l) => [l.id, l.source, l.fit])).toEqual([
      ['item-camera', 'camera-1', 'fill'],
      ['item-verse', 'verse-1', 'stretch'],
    ]);
    // 9:16: the camera derives its full-frame layout, the verse is hidden there.
    expect(layers.portrait).toEqual([{ id: 'item-camera', source: 'camera-1', x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill', opacity: 1 }]);
  });
});

describe('checkShow', () => {
  it('refuses what is not a show and keeps shows of newer apps untouched', () => {
    expect(checkShow(null)).toEqual({ ok: false, reason: 'notAShow' });
    expect(checkShow({ schema: '1' })).toEqual({ ok: false, reason: 'notAShow' });
    expect(checkShow({ schema: SHOW_SCHEMA + 1 })).toEqual({ ok: false, reason: 'newerSchema' });
  });

  it('repairs an empty show into a usable one', () => {
    const r = checkShow({ schema: 1 });
    if (!r.ok) throw new Error('expected a show');
    expect(r.show.formats).toHaveLength(1);
    expect(r.show.formats[0]!.active).toBe(true);
    expect(r.show.scenes).toHaveLength(1);
    expect(r.show.programSceneId).toBe(r.show.scenes[0]!.id);
    expect(r.repairs.length).toBeGreaterThan(0);
  });

  it('drops broken entries, dangling references and layouts of unknown formats', () => {
    const raw = {
      schema: 1,
      formats: [
        { id: 'landscape', base: { w: 1921, h: 1080 }, output: { w: 1000, h: 700 }, fps: 90, videoKbps: 10, active: true },
        { id: 'landscape', base: { w: 1280, h: 720 }, active: true },
        { id: 'BAD ID', base: { w: 1280, h: 720 } },
      ],
      sources: [
        { id: 'cam', kind: 'camera', deviceId: 'abc', mirror: 'yes' },
        { id: 'cam', kind: 'image' },
        { id: 'x', kind: 'hologram' },
        { id: 'txt', kind: 'text', text: 'Hallo', colour: '#ABCDEF', font: 'comic' },
      ],
      scenes: [
        {
          id: 's1',
          name: 'Main',
          items: [
            { id: 'i1', sourceId: 'cam', opacity: 3, layouts: { landscape: { x: 0, y: 0, w: 1, h: 1, rotation: -90, fit: 'zoom', crop: { l: 0.7, r: 0.7 } }, portrait: { x: 0, y: 0, w: 1, h: 1 } } },
            { id: 'i2', sourceId: 'gone', layouts: {} },
            { id: 'i3', sourceId: 'txt', layouts: { landscape: { x: 0, y: 0, w: 0 } } },
          ],
        },
      ],
      programSceneId: 'nope',
    };
    const r = checkShow(raw);
    if (!r.ok) throw new Error('expected a show');
    const f = r.show.formats;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ id: 'landscape', base: { w: 1922, h: 1080 }, output: { w: 1246, h: 700 }, fps: 60, videoKbps: 300, active: true });
    expect(r.show.sources).toEqual([
      { id: 'cam', kind: 'camera', name: '', deviceId: 'abc', mirror: true },
      {
        id: 'txt',
        kind: 'text',
        name: '',
        text: 'Hallo',
        font: 'text',
        colour: '#abcdef',
        background: null,
        align: 'start',
        size: 64,
        bold: false,
        outline: null,
        outlineWidth: 4,
        shadow: null,
        wrap: true,
        ticker: false,
        tickerSpeed: 150,
      },
    ]);
    const items = r.show.scenes[0]!.items;
    expect(items.map((i) => i.id)).toEqual(['i1', 'i3']);
    expect(items[0]!.opacity).toBe(1);
    expect(Object.keys(items[0]!.layouts)).toEqual(['landscape']);
    expect(items[0]!.layouts.landscape).toMatchObject({ rotation: 270, fit: 'fit', crop: { l: 0.49, t: 0, r: 0.49, b: 0 } });
    expect(items[1]!.layouts).toEqual({});
    expect(r.show.programSceneId).toBe('s1');
  });

  it(`keeps at most ${MAX_ACTIVE_FORMATS} formats on air and turns one on when none is`, () => {
    const fmt = (id: string, active: boolean) => ({ id, base: { w: 1080, h: 1080 }, active });
    const many = checkShow({ schema: 1, formats: [fmt('a', true), fmt('b', true), fmt('c', true)] });
    const none = checkShow({ schema: 1, formats: [fmt('a', false), fmt('b', false)] });
    if (!many.ok || !none.ok) throw new Error('expected shows');
    expect(many.show.formats.map((x) => x.active)).toEqual([true, true, false]);
    expect(none.show.formats.map((x) => x.active)).toEqual([true, false]);
  });

  it('accepts only lowercase ids of 1–64 letters, digits and dashes', () => {
    expect(validId('scene-1')).toBe(true);
    expect(validId(crypto.randomUUID())).toBe(true);
    expect(validId('Scene')).toBe(false);
    expect(validId('a'.repeat(65))).toBe(false);
    expect(validId('../x')).toBe(false);
  });
});
