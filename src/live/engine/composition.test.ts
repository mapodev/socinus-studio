import { describe, expect, it } from 'vitest';
import { videoSettings } from '../encode';
import { canvasFormat, defaultShow, type LiveShow } from '../scene/model';
import { rgbaOf, workerSourceOf } from '../sources/feed';
import { codecFor, compositionOf, primaryVideo, startOutputs } from './composition';

const show = (): LiveShow => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

describe('composition of a show', () => {
  it('the fresh studio: camera full frame and the verse lower third, in 16:9', () => {
    const c = compositionOf(show(), 'landscape');
    expect(c.outputs).toEqual([{ format: 'landscape', base: { w: 1280, h: 720 }, video: videoSettings('720p30'), track: 0 }]);
    expect(c.display).toBe('landscape');
    expect(c.sources).toEqual([
      { id: 'camera-1', feed: 'video', mirror: true },
      { id: 'verse-1', feed: 'bitmap' },
    ]);
    expect(c.sceneId).toBe('scene-1');
    expect(c.layers.landscape?.map((l) => [l.source, l.fit])).toEqual([
      ['camera-1', 'fill'],
      ['verse-1', 'stretch'],
    ]);
  });

  it('every active format is an encoded output with its own track; the primary is the first', () => {
    const s = show();
    s.formats = s.formats.map((f) => ({ ...f, active: true, output: f.id === 'portrait' ? { w: 1080, h: 1920 } : f.output, videoKbps: f.id === 'portrait' ? 8000 : f.videoKbps }));
    const c = compositionOf(s, 'landscape');
    expect(c.outputs.map((o) => [o.format, o.track, o.video.width, o.video.height, o.encode])).toEqual([
      ['landscape', 0, 1280, 720, undefined],
      ['portrait', 2, 1080, 1920, undefined],
    ]);
    expect(c.outputs[1]!.video).toMatchObject({ kbps: 8000, codec: 'avc1.640028' });
    expect(Object.keys(c.layers)).toEqual(['landscape', 'portrait']);
    expect(primaryVideo(s)).toMatchObject({ width: 1280, height: 720 });
    expect(startOutputs(s)).toEqual([
      { format: 'landscape', track: 0, width: 1280, height: 720, fps: 30, videoKbps: 4500 },
      { format: 'portrait', track: 2, width: 1080, height: 1920, fps: 30, videoKbps: 8000 },
    ]);
    // Showing the 9:16 format changes nothing but the display.
    const p = compositionOf(s, 'portrait');
    expect([p.display, p.outputs.length]).toEqual(['portrait', 2]);
  });

  it('a format that is off is drawn for the preview only while it is open in the editor', () => {
    const c = compositionOf(show(), 'portrait');
    expect(c.display).toBe('portrait');
    expect(c.outputs.map((o) => [o.format, o.track, o.encode ?? true])).toEqual([
      ['landscape', 0, true],
      ['portrait', -1, false],
    ]);
    // Its layers derive from 16:9 like those of an active format.
    expect(c.layers.portrait?.map((l) => l.source)).toEqual(['camera-1', 'verse-1']);
    expect(startOutputs(show())).toHaveLength(1);
    // An unknown editor format shows the first format.
    expect(compositionOf(show(), 'gone').display).toBe('landscape');
  });

  it('other formats encode their own output size, rate and bitrate', () => {
    const s = show();
    s.formats = [canvasFormat('square', { w: 1080, h: 1080 }, { fps: 30, kbps: 6000 }, true), ...s.formats.map((f) => ({ ...f, active: false }))];
    const c = compositionOf(s, 'square');
    expect(c.outputs).toEqual([{ format: 'square', base: { w: 1080, h: 1080 }, video: { width: 1080, height: 1080, fps: 30, kbps: 6000, codec: 'avc1.640028' }, track: 3 }]);
  });

  it('without a camera source, no video source is declared', () => {
    const s = show();
    s.sources = [{ id: 'verse-1', kind: 'verse', name: '', layout: 'fullScreen' }];
    s.scenes[0]!.items = s.scenes[0]!.items.filter((i) => i.sourceId === 'verse-1');
    const c = compositionOf(s, 'landscape');
    expect(c.sources).toEqual([{ id: 'verse-1', feed: 'bitmap' }]);
  });

  it('H.264 level fits the frame size and rate', () => {
    expect(codecFor(1280, 720, 30)).toBe('avc1.4d401f');
    expect(codecFor(720, 1280, 30)).toBe('avc1.4d401f');
    expect(codecFor(1920, 1080, 30)).toBe('avc1.640028');
    expect(codecFor(1080, 1080, 30)).toBe('avc1.640028');
    expect(codecFor(1920, 1080, 60)).toBe('avc1.64002a');
    expect(codecFor(2560, 1440, 30)).toBe('avc1.640033');
  });
});

describe('worker sources of show sources', () => {
  it('video, colour and painted sources', () => {
    expect(workerSourceOf({ id: 's', kind: 'screen', name: '', cursor: true, surface: 'any', fps: 30, maxHeight: 1080 })).toEqual({ id: 's', feed: 'video', mirror: false });
    // A camera mirrored for the operator only, or on air too (which mirrors the operator's views as well).
    expect(workerSourceOf({ id: 'k', kind: 'camera', name: '', deviceId: '', mirror: true })).toEqual({ id: 'k', feed: 'video', mirror: true });
    expect(workerSourceOf({ id: 'k', kind: 'camera', name: '', deviceId: '', mirror: false, mirrorOutput: true })).toEqual({ id: 'k', feed: 'video', mirror: true, mirrorOutput: true });
    expect(workerSourceOf({ id: 'i', kind: 'image', name: '', mediaId: null })).toEqual({ id: 'i', feed: 'bitmap' });
    expect(workerSourceOf({ id: 'c', kind: 'colour', name: '', colour: '#ff000080', colour2: '#00ff00', angle: 90, shape: 'linear', stops: [] })).toEqual({
      id: 'c',
      feed: 'colour',
      colour: [1, 0, 0, 128 / 255],
      colour2: [0, 1, 0, 1],
      angle: 90,
    });
    expect(rgbaOf('red')).toEqual([0, 0, 0, 1]);
  });
});

describe('studio mode in the composition (package I)', () => {
  const studioShow = (): LiveShow => {
    const s = show();
    const b = { id: 'b', name: 'B', items: s.scenes[0]!.items.slice(0, 1) };
    return { ...s, scenes: [...s.scenes, b], studio: { on: true, previewSceneId: 'b', transition: { kind: 'fade', ms: 400, direction: 'left' }, panicSceneId: null } };
  };

  it("the preview scene's layers for the displayed format; none when studio mode is off", () => {
    const c = compositionOf(studioShow(), 'landscape');
    expect(c.preview?.sceneId).toBe('b');
    expect(Object.keys(c.preview!.layers)).toEqual(['landscape']);
    expect(c.preview!.layers.landscape!.map((l) => l.source)).toEqual(['camera-1']);
    expect(c.layers.landscape!.map((l) => l.source)).toEqual(['camera-1', 'verse-1']);
    // The editor shows 9:16 (drawn for the preview only): the preview follows it.
    expect(Object.keys(compositionOf(studioShow(), 'portrait').preview!.layers)).toEqual(['portrait']);
    const off = studioShow();
    off.studio!.on = false;
    expect(compositionOf(off, 'landscape').preview).toBeNull();
  });

  it("carries a take's transition only for the scene it took, and never for a cut", () => {
    const s = { ...studioShow(), programSceneId: 'b' };
    const fade = { kind: 'fade' as const, ms: 400, direction: 'left' as const };
    expect(compositionOf(s, 'landscape', { sceneId: 'b', transition: fade, seq: 3 }).transition).toEqual({ ...fade, seq: 3 });
    expect(compositionOf(s, 'landscape', { sceneId: 'scene-1', transition: fade, seq: 3 }).transition).toBeNull();
    expect(compositionOf(s, 'landscape', { sceneId: 'b', transition: { ...fade, kind: 'cut' }, seq: 4 }).transition).toBeNull();
    expect(compositionOf(s, 'landscape').transition).toBeNull();
  });
});

