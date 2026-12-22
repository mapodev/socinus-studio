// @vitest-environment happy-dom
/** Video sources (package F): surroundings, part and size rules, the player and the runner. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaItem, LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import { checkShow, type ItemLayout, type LiveShow, type Source, type VideoSource } from '../scene/model';
import { fullCanvas } from '../scene/transform';
import { createLiveStore } from '../store';
import { MAX_PAINT_SIDE } from './paint';
import { fakeCanvases, flush, picture, type FakeBitmap } from './testFakes';
import {
  EPS,
  frameSize,
  HIDE_FADE_MS,
  isPlayable,
  loopsNatively,
  MAX_WEBM_BYTES,
  partOf,
  MAX_IDLE_PLAYERS, PREROLL_SOURCES,
  provideVideoAudio,
  startVideoSources,
  VideoPlayer,
  videoAudioRouted,
  videoEnvs,
  WATCHDOG_MS,
  webmTooLarge,
  webmType,
  type DriverEvent,
  type MediaDriver,
  type VideoDeps,
  type VideoEnv,
} from './video';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const layout = (patch: Partial<ItemLayout> = {}): ItemLayout => ({ ...fullCanvas('fit'), hidden: false, ...patch });

const clip = (id: string, patch: Partial<LiveMediaItem> = {}): LiveMediaItem => picture(id, { kind: 'video', format: 'mp4', name: `${id}.mp4`, durationMs: 10_000, thumb: null, ...patch });

const video = (id: string, patch: Partial<VideoSource> = {}): VideoSource => ({
  id,
  kind: 'video',
  name: '',
  mediaId: 'clip-1',
  loop: true,
  restart: true,
  inS: 0,
  outS: null,
  end: 'hold',
  muted: false,
  volume: 1,
  ...patch,
});

function showWith(sources: Source[], items: { id: string; sourceId: string; visible?: boolean; layout?: ItemLayout }[], other: { id: string; sourceId: string }[] = []): LiveShow {
  const base = createLiveStore(settings).getState().show;
  const item = (i: { id: string; sourceId: string; visible?: boolean; layout?: ItemLayout }) => ({ id: i.id, sourceId: i.sourceId, name: '', visible: i.visible ?? true, locked: false, opacity: 1, layouts: { landscape: i.layout ?? layout() } });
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

// ---------------------------------------------------------------------------------------------
// A media driver the test plays by hand.

interface FakeDriver extends MediaDriver {
  width: number;
  height: number;
  duration: number;
  currentTime: number;
  paused: boolean;
  ready: boolean;
  element: HTMLMediaElement | null;
  loop: boolean;
  seeks: number[];
  plays: number;
  disposed: boolean;
  frameCb: ((t: number) => void) | null;
  emit: (e: DriverEvent, error?: unknown) => void;
  /** The file's metadata arrived (length, size, first frame). */
  load: (duration?: number) => void;
  /** The last seek landed. */
  land: () => void;
  /** A new frame at `t` is shown. */
  show: (t: number) => void;
}

function fakeDriver(item: LiveMediaItem, withElement: boolean): FakeDriver {
  const listeners = new Map<DriverEvent, ((e?: unknown) => void)[]>();
  const d: FakeDriver = {
    width: 0,
    height: 0,
    duration: NaN,
    currentTime: 0,
    paused: true,
    ready: false,
    element: withElement ? document.createElement('video') : null,
    loop: false,
    seeks: [],
    plays: 0,
    disposed: false,
    frameCb: null,
    play() {
      d.paused = false;
      d.plays += 1;
      return Promise.resolve();
    },
    pause() {
      d.paused = true;
    },
    seek(s) {
      d.seeks.push(s);
      d.currentTime = s;
    },
    setLoop(l) {
      d.loop = l;
    },
    draw(ctx, w, h) {
      ctx.drawImage(`${item.id}@${d.currentTime}` as never, 0, 0, w, h);
    },
    onFrame(cb) {
      d.frameCb = cb;
      return () => {
        if (d.frameCb === cb) d.frameCb = null;
      };
    },
    on(e, cb) {
      listeners.set(e, [...(listeners.get(e) ?? []), cb]);
    },
    dispose() {
      d.disposed = true;
      d.frameCb = null;
    },
    emit(e, error) {
      for (const cb of listeners.get(e) ?? []) cb(error);
    },
    load(duration = (item.durationMs ?? 10_000) / 1000) {
      d.duration = duration;
      d.width = item.width ?? 1920;
      d.height = item.height ?? 1080;
      d.ready = true;
      d.emit('loaded');
    },
    land() {
      d.emit('seeked');
    },
    show(t) {
      d.currentTime = t;
      d.frameCb?.(t);
    },
  };
  return d;
}

function harness(opts: { gif?: boolean } = {}) {
  const drivers: FakeDriver[] = [];
  const c = fakeCanvases();
  let now = 0;
  const timers: (() => void)[] = [];
  const deps: VideoDeps = {
    open: (item) => {
      const d = fakeDriver(item, item.kind === 'video');
      drivers.push(d);
      return d;
    },
    canvas: c.make as never,
    now: () => now,
    every: (_ms, fn) => {
      timers.push(fn);
      return () => void timers.splice(timers.indexOf(fn), 1);
    },
    gif: opts.gif ?? false,
  };
  const sent: { bitmap: FakeBitmap | null; fade: number; tag: string }[] = [];
  const sink = (bitmap: ImageBitmap | null, fade: number) => {
    const b = bitmap as unknown as FakeBitmap | null;
    const drawn = c.canvases.at(-1)?.ctx.calls.at(-1)?.args[0];
    sent.push({ bitmap: b, fade, tag: b ? String(drawn) : 'empty' });
  };
  const errors: unknown[] = [];
  const changed = vi.fn();
  const player = new VideoPlayer('v', sink, deps, (e) => errors.push(e), changed);
  return {
    player,
    drivers,
    sent,
    errors,
    changed,
    canvases: c,
    timers,
    advance: (ms: number) => void (now += ms),
    tick: () => timers.slice().forEach((fn) => fn()),
    last: () => drivers.at(-1)!,
  };
}

const env = (patch: Partial<VideoEnv> = {}): VideoEnv => ({ onAir: true, fps: 30, maxSide: 1920, media: clip('clip-1'), ...patch });

afterEach(() => provideVideoAudio(null));

// ---------------------------------------------------------------------------------------------

describe('WebM through Media Source', () => {
  const head = (...ids: string[]) => new TextEncoder().encode(`\x1aE\xdf\xa3webm...${ids.map((id) => `\x86${String.fromCharCode(id.length + 0x80)}${id}`).join('..')}`);

  it('names the codecs of the tracks, so the file can go into a Media Source (QA 2026-12-20)', () => {
    expect(webmType(head('V_VP9', 'A_OPUS'))).toBe('video/webm; codecs="vp9,opus"');
    expect(webmType(head('V_VP8', 'A_VORBIS'))).toBe('video/webm; codecs="vp8,vorbis"');
    expect(webmType(head('V_VP9'))).toBe('video/webm; codecs="vp9"');
  });

  it('leaves AV1 and files without a known video track to the blob path', () => {
    expect(webmType(head('V_AV1', 'A_OPUS'))).toBeNull();
    expect(webmType(head('A_OPUS'))).toBeNull();
    expect(webmType(new Uint8Array(0))).toBeNull();
  });
});

describe('video rules', () => {
  it('plays videos, and GIFs only where they animate', () => {
    expect(isPlayable(clip('a'), false)).toBe(true);
    expect(isPlayable(picture('g', { format: 'gif' }), false)).toBe(false);
    expect(isPlayable(picture('g', { format: 'gif' }), true)).toBe(true);
    expect(isPlayable(picture('p', { format: 'png' }), true)).toBe(false);
    expect(isPlayable(clip('s', { kind: 'audio', format: 'mp3' }), true)).toBe(false);
  });

  it('plays the part between in and out within the file', () => {
    expect(partOf({ inS: 2, outS: 5 }, 10)).toEqual({ start: 2, end: 5 });
    expect(partOf({ inS: 2, outS: null }, 10)).toEqual({ start: 2, end: 10 });
    // An out point past the end ends at the end; an in point past it starts just before it.
    expect(partOf({ inS: 2, outS: 30 }, 10)).toEqual({ start: 2, end: 10 });
    expect(partOf({ inS: 30, outS: null }, 10)).toEqual({ start: 10 - EPS, end: 10 });
    // Not known yet: as set; an out point at the in point plays to the end.
    expect(partOf({ inS: 2, outS: 5 }, NaN)).toEqual({ start: 2, end: 5 });
    expect(partOf({ inS: 4, outS: 4 }, 10)).toEqual({ start: 4, end: 10 });
  });

  it('loops a whole file natively and a part by seeking', () => {
    expect(loopsNatively({ loop: true, inS: 0, outS: null })).toBe(true);
    expect(loopsNatively({ loop: true, inS: 1, outS: null })).toBe(false);
    expect(loopsNatively({ loop: true, inS: 0, outS: 5 })).toBe(false);
    expect(loopsNatively({ loop: false, inS: 0, outS: null })).toBe(false);
  });

  it('sends frames at most at the largest output side, never enlarged', () => {
    expect(frameSize(3840, 2160, 1920)).toEqual({ w: 1920, h: 1080 });
    expect(frameSize(640, 360, 1920)).toEqual({ w: 640, h: 360 });
    expect(frameSize(1080, 1920, 1280)).toEqual({ w: 720, h: 1280 });
    expect(frameSize(9000, 100, 99_999).w).toBe(MAX_PAINT_SIDE);
  });

  it('refuses only WebM files too large to read into memory', () => {
    expect(webmTooLarge({ format: 'webm', bytes: MAX_WEBM_BYTES })).toBe(false);
    expect(webmTooLarge({ format: 'webm', bytes: MAX_WEBM_BYTES + 1 })).toBe(true);
    expect(webmTooLarge({ format: 'mp4', bytes: MAX_WEBM_BYTES * 8 })).toBe(false);
  });
});

describe('video surroundings', () => {
  it('is on air only when drawn in the program scene; sources in no scene have no player', () => {
    const show = showWith([video('on'), video('hidden'), video('other'), video('orphan')], [{ id: 'i1', sourceId: 'on' }, { id: 'i2', sourceId: 'hidden', visible: false }], [{ id: 'i3', sourceId: 'other' }]);
    const envs = videoEnvs(show, new Map([['clip-1', clip('clip-1')]]), false);
    expect([...envs.keys()]).toEqual(['on', 'hidden', 'other']);
    expect(envs.get('on')).toMatchObject({ onAir: true, fps: 30, maxSide: 1280 });
    expect(envs.get('on')!.media?.id).toBe('clip-1');
    expect(envs.get('hidden')!.onAir).toBe(false);
    expect(envs.get('other')!.onAir).toBe(false);
  });

  it('studio mode: cued in the preview scene, on air while its scene goes out (package I)', () => {
    const show = showWith([video('on'), video('other')], [{ id: 'i1', sourceId: 'on' }], [{ id: 'i3', sourceId: 'other' }]);
    expect(videoEnvs(show, new Map(), false).get('other')).toMatchObject({ onAir: false });
    expect(videoEnvs(show, new Map(), false, { sceneId: 'scene-2', until: 0 }).get('other')!.onAir).toBe(true);
    const studio: LiveShow = { ...show, studio: { on: true, previewSceneId: 'scene-2', transition: { kind: 'cut', ms: 300, direction: 'left' }, panicSceneId: null } };
    expect(videoEnvs(studio, new Map(), false).get('other')).toMatchObject({ onAir: false, cued: true });
    // On program and in the preview: it plays.
    const both: LiveShow = { ...studio, studio: { ...studio.studio!, previewSceneId: 'scene-1' } };
    expect(videoEnvs(both, new Map(), false).get('on')).toMatchObject({ onAir: true });
    expect(videoEnvs(both, new Map(), false).get('on')!.cued).toBeUndefined();
  });

  it('pre-rolls videos of scenes off air in quick mode too, the next scenes first and bounded (QA 2026-12-19)', () => {
    // Without it, the first cut to a video scene showed its other layers on black for ~200 ms.
    const show = showWith([video('on'), video('other')], [{ id: 'i1', sourceId: 'on' }], [{ id: 'i3', sourceId: 'other' }]);
    expect(videoEnvs(show, new Map(), false).get('other')).toMatchObject({ onAir: false, cued: true });
    expect(videoEnvs(show, new Map(), false).get('on')!.cued).toBeUndefined();
    // Seven scenes with one video each, the program in the middle: the four after it (wrapping).
    const base = showWith([], []);
    const ids = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'];
    const many: LiveShow = {
      ...base,
      sources: [...base.sources, ...ids.map((id) => video(id))],
      scenes: ids.map((id, n) => ({ id: `s${n + 1}`, name: '', items: [{ id: `i-${id}`, sourceId: id, name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: layout() } }] })),
      programSceneId: 's4',
    };
    const envs = videoEnvs(many, new Map(), false);
    expect(ids.filter((id) => envs.get(id)!.cued)).toEqual(['v1', 'v5', 'v6', 'v7']);
    expect(ids.filter((id) => envs.get(id)!.cued).length).toBe(PREROLL_SOURCES);
    // A video hidden in every active format is not pre-rolled.
    const hidden = showWith([video('on'), video('h')], [{ id: 'i1', sourceId: 'on' }], [{ id: 'i3', sourceId: 'h' }]);
    hidden.scenes[1]!.items[0]!.layouts.landscape = layout({ hidden: true });
    expect(videoEnvs(hidden, new Map(), false).get('h')!.cued).toBeUndefined();
  });

  it('is not on air when hidden in every active format', () => {
    const show = showWith([video('v')], [{ id: 'i', sourceId: 'v', layout: layout({ hidden: true }) }]);
    expect(videoEnvs(show, new Map(), false).get('v')!.onAir).toBe(false);
  });

  it('takes the highest frame rate and largest side of the active outputs', () => {
    const show = showWith([video('v')], [{ id: 'i', sourceId: 'v' }]);
    const both: LiveShow = { ...show, formats: show.formats.map((f) => ({ ...f, active: true, fps: f.id === 'portrait' ? 60 : 30, output: f.id === 'portrait' ? { w: 1080, h: 1920 } : f.output })) };
    expect(videoEnvs(both, new Map(), false).get('v')).toMatchObject({ fps: 60, maxSide: 1920 });
  });

  it('has no media for a missing file, a picture, or a GIF where GIFs do not animate', () => {
    const show = showWith([video('a', { mediaId: 'gone' }), video('b', { mediaId: 'pic' }), video('c', { mediaId: 'gif' })], [
      { id: 'i1', sourceId: 'a' },
      { id: 'i2', sourceId: 'b' },
      { id: 'i3', sourceId: 'c' },
    ]);
    const media = new Map([
      ['pic', picture('pic')],
      ['gif', picture('gif', { format: 'gif' })],
    ]);
    const off = videoEnvs(show, media, false);
    expect([off.get('a')!.media, off.get('b')!.media, off.get('c')!.media]).toEqual([null, null, null]);
    expect(videoEnvs(show, media, true).get('c')!.media?.id).toBe('gif');
  });
});

describe('video player', () => {
  it('opens its file only once on air, starts at the in point and plays', async () => {
    const h = harness();
    h.player.update(video('v', { inS: 2 }), env({ onAir: false }));
    expect(h.drivers).toHaveLength(0);
    expect(h.player.status().state).toBe('waiting');
    h.player.update(video('v', { inS: 2 }), env());
    expect(h.drivers).toHaveLength(1);
    const d = h.last();
    d.load();
    expect(d.seeks).toEqual([2]);
    d.land();
    expect(h.sent.map((s) => [s.tag, s.fade])).toEqual([['clip-1@2', 0]]);
    expect(d.paused).toBe(false);
    expect(d.loop).toBe(false);
    await flush();
    expect(h.player.status()).toMatchObject({ state: 'playing', onAir: true, time: 2, duration: 10 });
  });

  it('sends new frames at most at the output frame rate', () => {
    const h = harness();
    h.player.update(video('v'), env({ fps: 30 }));
    const d = h.last();
    d.load();
    d.land();
    h.sent.length = 0;
    // 60 frames a second for half a second.
    for (let i = 1; i <= 30; i++) {
      h.advance(1000 / 60);
      d.show(i / 60);
    }
    expect(h.sent.length).toBeGreaterThanOrEqual(14);
    expect(h.sent.length).toBeLessThanOrEqual(16);
    expect(h.sent.every((s) => s.fade === 0)).toBe(true);
  });

  it('sends every frame of a file at the output rate however the callbacks jitter', () => {
    const h = harness();
    h.player.update(video('v'), env({ fps: 30 }));
    const d = h.last();
    d.load();
    d.land();
    h.sent.length = 0;
    // Display-aligned callbacks as WebKit delivers them for a 30 fps file.
    const gaps = [33, 33, 17, 50, 33, 34, 33, 33, 17, 50, 33, 33];
    gaps.forEach((gap, i) => {
      h.advance(gap);
      d.show((i + 1) / 30);
    });
    expect(h.sent).toHaveLength(gaps.length);
  });

  it('keeps the output rate below the frame rate of the file', () => {
    const h = harness();
    h.player.update(video('v'), env({ fps: 25 }));
    const d = h.last();
    d.load();
    d.land();
    h.sent.length = 0;
    for (let i = 1; i <= 60; i++) {
      h.advance(1000 / 30);
      d.show(i / 30);
    }
    // Two seconds of a 30 fps file at 25 frames a second.
    expect(h.sent.length).toBeGreaterThanOrEqual(48);
    expect(h.sent.length).toBeLessThanOrEqual(52);
  });

  it('draws frames at the largest output side and reuses its canvas', () => {
    const h = harness();
    h.player.update(video('v'), env({ maxSide: 1280, media: clip('clip-1', { width: 3840, height: 2160 }) }));
    const d = h.last();
    d.load();
    d.land();
    h.advance(100);
    d.show(0.1);
    expect(h.canvases.canvases).toHaveLength(1);
    expect(h.canvases.canvases[0]).toMatchObject({ width: 1280, height: 720 });
    expect(h.sent.map((s) => [s.bitmap?.width, s.bitmap?.height])).toEqual([
      [1280, 720],
      [1280, 720],
    ]);
  });

  it('loops a part by seeking back to its in point at the out point', () => {
    const h = harness();
    h.player.update(video('v', { inS: 1, outS: 3 }), env());
    const d = h.last();
    d.load();
    d.land();
    h.advance(100);
    d.show(2.99);
    expect(d.seeks).toEqual([1, 1]);
    // Frames until the seek lands are from before it.
    h.advance(100);
    const before = h.sent.length;
    d.frameCb?.(3.05);
    expect(h.sent.length).toBe(before);
    d.land();
    expect(h.sent.at(-1)!.tag).toBe('clip-1@1');
    expect(d.paused).toBe(false);
    expect(h.player.status().state).toBe('playing');
  });

  it('holds the last frame at the end of a part that does not loop', () => {
    const h = harness();
    h.player.update(video('v', { loop: false, outS: 4 }), env());
    const d = h.last();
    d.load();
    d.land();
    h.advance(100);
    d.show(4);
    expect(d.paused).toBe(true);
    expect(h.sent.at(-1)!.tag).toBe('clip-1@4');
    expect(h.sent.some((s) => s.bitmap === null)).toBe(false);
    expect(h.player.status().state).toBe('ended');
  });

  it('fades out at the natural end with "hide", and fades in again on restart', () => {
    const h = harness();
    h.player.update(video('v', { loop: false, end: 'hide' }), env());
    const d = h.last();
    expect(d.loop).toBe(false);
    d.load();
    d.land();
    d.paused = true;
    d.emit('ended');
    expect(h.sent.at(-1)).toMatchObject({ bitmap: null, fade: HIDE_FADE_MS });
    expect(h.player.status().state).toBe('ended');
    h.player.command('restart');
    expect(d.seeks.at(-1)).toBe(0);
    d.land();
    expect(h.sent.at(-1)).toMatchObject({ tag: 'clip-1@0', fade: HIDE_FADE_MS });
    expect(d.paused).toBe(false);
  });

  it('switching "hide" on after the end empties the picture; "hold" shows it again', () => {
    const h = harness();
    h.player.update(video('v', { loop: false }), env());
    const d = h.last();
    d.load();
    d.land();
    d.emit('ended');
    h.player.update(video('v', { loop: false, end: 'hide' }), env());
    expect(h.sent.at(-1)!.bitmap).toBeNull();
    h.player.update(video('v', { loop: false, end: 'hold' }), env());
    expect(h.sent.at(-1)!.bitmap).not.toBeNull();
  });

  it('cued in the preview: opens paused on its first frame and plays once on program', async () => {
    const h = harness();
    h.player.update(video('v', { inS: 2 }), env({ onAir: false, cued: true }));
    expect(h.drivers).toHaveLength(1);
    const d = h.last();
    d.load();
    expect(d.seeks).toEqual([2]);
    d.land();
    expect(h.sent.map((s) => s.tag)).toEqual(['clip-1@2']);
    expect(d.paused).toBe(true);
    await flush();
    expect(h.player.status()).toMatchObject({ onAir: false, time: 2 });
    h.player.update(video('v', { inS: 2 }), env());
    expect(d.paused).toBe(false);
    expect(d.seeks).toEqual([2]);
    expect(h.drivers).toHaveLength(1);
  });

  it('cued: a seek that lands before the first frame is decoded still gets that frame out before the cut (QA 2026-12-20)', () => {
    // WebKit: loadedmetadata, the seek lands with metadata only (readyState 1), loadeddata 17 ms
    // later; a paused element gets no frame callbacks, so without `data` the cut showed ~0.6 s of black.
    const h = harness();
    h.player.update(video('v'), env({ onAir: false, cued: true }));
    const d = h.last();
    d.load();
    d.ready = false;
    d.land();
    expect(h.sent).toEqual([]);
    d.ready = true;
    d.emit('data');
    expect(h.sent.map((s) => s.tag)).toEqual(['clip-1@0']);
    // Once only: a later `data` (after a seek or a stall) sends nothing more while paused.
    d.emit('data');
    expect(h.sent).toHaveLength(1);
    expect(d.paused).toBe(true);
  });

  it('pauses off air and is ready at its in point when the scene comes back (restart on)', () => {
    const h = harness();
    h.player.update(video('v', { inS: 1 }), env());
    const d = h.last();
    d.load();
    d.land();
    h.advance(100);
    d.show(5);
    h.player.update(video('v', { inS: 1 }), env({ onAir: false }));
    expect(d.paused).toBe(true);
    expect(d.frameCb).toBeNull();
    expect(d.seeks.at(-1)).toBe(1);
    d.land();
    expect(h.sent.at(-1)!.tag).toBe('clip-1@1');
    const seeks = d.seeks.length;
    h.player.update(video('v', { inS: 1 }), env());
    expect(d.seeks).toHaveLength(seeks);
    expect(d.paused).toBe(false);
    // One element for the whole time.
    expect(h.drivers).toHaveLength(1);
  });

  it('continues where it stopped when "restart" is off', () => {
    const h = harness();
    h.player.update(video('v', { restart: false }), env());
    const d = h.last();
    d.load();
    d.land();
    d.show(5);
    h.player.update(video('v', { restart: false }), env({ onAir: false }));
    h.player.update(video('v', { restart: false }), env());
    expect(d.seeks).toEqual([0]);
    expect(d.currentTime).toBe(5);
    expect(d.paused).toBe(false);
  });

  it('pauses, plays and restarts by command; a scene coming on air with "restart" plays again', () => {
    const h = harness();
    h.player.update(video('v', { inS: 2 }), env());
    const d = h.last();
    d.load();
    d.land();
    h.player.command('pause');
    expect(d.paused).toBe(true);
    expect(h.player.status()).toMatchObject({ state: 'paused', wanted: false });
    h.player.command('play');
    expect(d.paused).toBe(false);
    d.show(6);
    h.player.command('restart');
    expect(d.seeks.at(-1)).toBe(2);
    h.player.command('pause');
    h.player.update(video('v', { inS: 2 }), env({ onAir: false }));
    h.player.update(video('v', { inS: 2 }), env());
    expect(h.player.status().wanted).toBe(true);
    expect(d.paused).toBe(false);
  });

  it('moves into a changed part when the position lies outside it', () => {
    const h = harness();
    h.player.update(video('v'), env());
    const d = h.last();
    d.load();
    d.land();
    d.show(8);
    h.player.update(video('v', { inS: 1, outS: 4 }), env());
    expect(d.seeks.at(-1)).toBe(1);
    h.player.update(video('v', { inS: 1, outS: 9 }), env());
    expect(d.seeks).toHaveLength(2);
  });

  it('closes the element for another file and empties the picture', () => {
    const h = harness();
    h.player.update(video('v'), env());
    const first = h.last();
    first.load();
    first.land();
    h.player.update(video('v', { mediaId: 'clip-2' }), env({ media: clip('clip-2') }));
    expect(first.disposed).toBe(true);
    expect(h.sent.at(-1)!.bitmap).toBeNull();
    expect(h.drivers).toHaveLength(2);
    h.player.update(video('v', { mediaId: null }), env({ media: null }));
    expect(h.last().disposed).toBe(true);
    expect(h.player.status().state).toBe('none');
  });

  it('reports a file that cannot be played once and shows nothing', () => {
    const h = harness();
    h.player.update(video('v'), env());
    const d = h.last();
    d.load();
    d.land();
    d.emit('error', new Error('decode'));
    expect(h.errors).toHaveLength(1);
    expect(d.disposed).toBe(true);
    expect(h.sent.at(-1)!.bitmap).toBeNull();
    expect(h.player.status().state).toBe('error');
    // Not opened again by every show change; "play" tries again.
    h.player.update(video('v'), env());
    expect(h.drivers).toHaveLength(1);
    h.player.command('play');
    expect(h.drivers).toHaveLength(2);
  });

  it('sends frames from a watchdog when frame callbacks stop (hidden window)', () => {
    const h = harness();
    h.player.update(video('v', { outS: 5 }), env());
    const d = h.last();
    d.load();
    d.land();
    const before = h.sent.length;
    d.currentTime = 1;
    h.advance(WATCHDOG_MS);
    h.tick();
    expect(h.sent.length).toBe(before + 1);
    // Same position: nothing new.
    h.advance(WATCHDOG_MS);
    h.tick();
    expect(h.sent.length).toBe(before + 1);
    // The out point is checked there too.
    d.currentTime = 5.1;
    h.tick();
    expect(d.seeks.at(-1)).toBe(0);
  });

  it('draws the current frame again into a new engine', () => {
    const h = harness();
    h.player.update(video('v'), env());
    const d = h.last();
    d.load();
    d.land();
    const before = h.sent.length;
    h.player.repaint();
    expect(h.sent).toHaveLength(before + 1);
  });

  it('keeps every element muted without the audio mixer', () => {
    const h = harness();
    h.player.update(video('v'), env());
    expect(h.last().element!.muted).toBe(true);
    expect(videoAudioRouted()).toBe(false);
  });

  it('hands the element to the audio mixer with mute and volume', () => {
    const attach = vi.fn(() => true);
    const level = vi.fn();
    const detach = vi.fn();
    provideVideoAudio({ attach, level, detach });
    expect(videoAudioRouted()).toBe(true);
    const h = harness();
    h.player.update(video('v', { volume: 0.5 }), env());
    const d = h.last();
    expect(attach).toHaveBeenCalledWith('v', d.element);
    expect(d.element!.muted).toBe(false);
    expect(level).toHaveBeenLastCalledWith('v', false, 0.5);
    h.player.update(video('v', { muted: true, volume: 0.5 }), env());
    expect(level).toHaveBeenLastCalledWith('v', true, 0.5);
    expect(attach).toHaveBeenCalledTimes(1);
    // An element is routed once: a withdrawn mixer gets the element back, a new one is opened muted.
    d.show(3);
    h.player.reopen();
    expect(detach).toHaveBeenCalledWith('v');
    expect(d.disposed).toBe(true);
    provideVideoAudio(null);
    h.player.update(video('v'), env());
    const next = h.last();
    expect(next).not.toBe(d);
    next.load();
    expect(next.seeks).toEqual([3]);
  });

  it('a refused element (mixer says no) stays muted', () => {
    provideVideoAudio({ attach: () => false, level: vi.fn(), detach: vi.fn() });
    const h = harness();
    h.player.update(video('v'), env());
    expect(h.last().element!.muted).toBe(true);
  });
});

describe('video runner', () => {
  function setup(show: LiveShow, gif = false) {
    const store = createLiveStore(settings);
    store.setState({ show, media: { items: [clip('clip-1'), clip('clip-2'), picture('gif', { format: 'gif' })], totalBytes: 0, maxBytes: 1, maxItems: 1 } });
    const sent: { id: string; bitmap: FakeBitmap | null; fade: number }[] = [];
    const engine = { closed: false, sourceBitmap: vi.fn((id: string, bitmap: FakeBitmap | null, fade: number) => void sent.push({ id, bitmap, fade })) };
    const drivers: FakeDriver[] = [];
    const c = fakeCanvases();
    const errors: string[] = [];
    const deps: VideoDeps = {
      open: (item) => {
        const d = fakeDriver(item, item.kind === 'video');
        drivers.push(d);
        return d;
      },
      canvas: c.make as never,
      now: () => 0,
      every: () => () => undefined,
      gif,
    };
    const runner = startVideoSources(store, (_e, source) => errors.push(source.id), deps);
    return { store, sent, engine, drivers, errors, runner };
  }

  it('plays the sources on air into the current engine and stops the rest', async () => {
    const { store, sent, engine, drivers, runner } = setup(showWith([video('a'), video('b', { mediaId: 'clip-2' })], [{ id: 'i1', sourceId: 'a' }], [{ id: 'i2', sourceId: 'b' }]));
    store.setState({ engine: engine as unknown as LiveEngine });
    await flush();
    // b, in the other scene, is pre-rolled: open and paused on its first frame (in the engine already).
    expect(drivers).toHaveLength(2);
    drivers[0]!.load();
    drivers[0]!.land();
    drivers[1]!.load();
    drivers[1]!.land();
    expect(sent.map((s) => s.id)).toEqual(['a', 'b']);
    expect(runner.status('a').state).toBe('playing');
    expect(runner.status('b').state).toBe('paused');
    // The other scene goes on air: a pauses (and is ready at its start), b plays at once.
    store.setState((s) => ({ show: { ...s.show, programSceneId: 'scene-2' } }));
    await flush();
    expect(drivers[0]!.paused).toBe(true);
    expect(drivers[1]!.paused).toBe(false);
    expect(drivers).toHaveLength(2);
    // A source no scene uses any more is closed.
    store.setState((s) => ({ show: { ...s.show, scenes: s.show.scenes.map((sc) => ({ ...sc, items: sc.items.filter((i) => i.sourceId !== 'a') })) } }));
    await flush();
    expect(drivers[0]!.disposed).toBe(true);
    expect(runner.status('a').state).toBe('none');
    runner.dispose();
    expect(drivers[1]!.disposed).toBe(true);
  });

  it('keeps at most MAX_IDLE_PLAYERS idle elements open beyond those on air, cued and pre-rolled; a closed one opens again where it stood (QA1 #9)', async () => {
    const base = showWith([], []);
    const ids = Array.from({ length: 12 }, (_, n) => `v${n + 1}`);
    const show: LiveShow = {
      ...base,
      sources: [...base.sources, ...ids.map((id) => video(id, { restart: false }))],
      scenes: ids.map((id, n) => ({ id: `s${n + 1}`, name: '', items: [{ id: `i-${id}`, sourceId: id, name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: layout() } }] })),
      programSceneId: 's1',
    };
    const { store, drivers, runner } = setup(show);
    await flush();
    // Every scene goes on air once, one after the other; v6 plays up to 4.2 s.
    for (let n = 2; n <= ids.length; n++) {
      store.setState((s) => ({ show: { ...s.show, programSceneId: `s${n}` } }));
      await flush();
      for (const d of drivers) if (!d.ready && !d.disposed) d.load();
      if (n === 6) drivers.find((d) => !d.disposed && !d.paused)!.show(4.2);
    }
    const open = drivers.filter((d) => !d.disposed).length;
    // On air 1, pre-rolled PREROLL_SOURCES, idle at most MAX_IDLE_PLAYERS.
    expect(open).toBeLessThanOrEqual(1 + PREROLL_SOURCES + MAX_IDLE_PLAYERS);
    // v1–v4 are pre-rolled again (the scenes after s12), v10 and v11 the last idle ones; v6 was closed.
    expect(runner.status('v6').state).toBe('waiting');
    expect(runner.status('v11').state).toBe('paused');
    // On air again it opens anew and continues where it stood.
    const before = drivers.length;
    store.setState((s) => ({ show: { ...s.show, programSceneId: 's6' } }));
    await flush();
    // v6 and the pre-rolled scenes after it that had been closed (v7–v9) open again.
    const reopened = drivers.slice(before);
    expect(reopened).toHaveLength(4);
    for (const d of reopened) d.load();
    expect(reopened.map((d) => d.seeks.at(-1)).sort()).toEqual([0, 0, 0, 4.2]);
    runner.dispose();
  });

  it('sends nothing without an engine and repaints into a new one', async () => {
    const { store, sent, engine, drivers, runner } = setup(showWith([video('a')], [{ id: 'i1', sourceId: 'a' }]));
    await flush();
    drivers[0]!.load();
    drivers[0]!.land();
    expect(sent).toHaveLength(0);
    store.setState({ engine: engine as unknown as LiveEngine });
    await flush();
    expect(sent.map((s) => s.id)).toEqual(['a']);
    runner.dispose();
  });

  it('commands reach the player; listeners hear about changes', async () => {
    const { store, engine, drivers, runner } = setup(showWith([video('a')], [{ id: 'i1', sourceId: 'a' }]));
    store.setState({ engine: engine as unknown as LiveEngine });
    const heard = vi.fn();
    runner.subscribe(heard);
    await flush();
    drivers[0]!.load();
    runner.command('a', 'pause');
    await flush();
    expect(drivers[0]!.paused).toBe(true);
    expect(heard).toHaveBeenCalled();
    runner.dispose();
  });

  it('plays GIFs only where they animate', async () => {
    const off = setup(showWith([video('g', { mediaId: 'gif' })], [{ id: 'i1', sourceId: 'g' }]));
    await flush();
    expect(off.drivers).toHaveLength(0);
    expect(off.runner.status('g').state).toBe('none');
    off.runner.dispose();
    const on = setup(showWith([video('g', { mediaId: 'gif' })], [{ id: 'i1', sourceId: 'g' }]), true);
    await flush();
    expect(on.drivers).toHaveLength(1);
    expect(on.drivers[0]!.element).toBeNull();
    on.runner.dispose();
  });

  it('reopens the elements when the audio mixer comes', async () => {
    const { store, engine, drivers, runner } = setup(showWith([video('a')], [{ id: 'i1', sourceId: 'a' }]));
    store.setState({ engine: engine as unknown as LiveEngine });
    await flush();
    drivers[0]!.load();
    provideVideoAudio({ attach: () => true, level: vi.fn(), detach: vi.fn() });
    expect(drivers[0]!.disposed).toBe(true);
    expect(drivers).toHaveLength(2);
    expect(drivers[1]!.element!.muted).toBe(false);
    runner.dispose();
  });
});

describe('video sources in shows', () => {
  it('keeps their options through checkShow and repairs bad ones', () => {
    const show = showWith([video('v', { loop: false, restart: false, inS: 1.5, outS: 4, end: 'hide', muted: true, volume: 0.25 })], [{ id: 'i', sourceId: 'v' }]);
    const r = checkShow(show);
    expect(r.ok && r.show.sources.find((s) => s.id === 'v')).toEqual(video('v', { loop: false, restart: false, inS: 1.5, outS: 4, end: 'hide', muted: true, volume: 0.25 }));
    const bad = checkShow({ ...show, sources: [{ id: 'v', kind: 'video', inS: 9, outS: 3, volume: 4, end: 'x' }] });
    expect(bad.ok && bad.show.sources[0]).toMatchObject({ inS: 9, outS: null, volume: 1, end: 'hold', loop: true, restart: true, muted: false, mediaId: null });
  });
});
