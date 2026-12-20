/**
 * The engine drives the compositor through protocol v2: outputs, sources and the scene go out
 * once and then only when changed (a camera's mirror is its source's); a stream whose size
 * differs from the canvas never starts. Package I: a take's
 * transition goes out once, the preview only when it changed, a stopped output resumes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const workers = vi.hoisted(() => [] as { onmessage: ((e: MessageEvent) => void) | null; posted: { type: string; [k: string]: unknown }[] }[]);

vi.mock('./engine/worker.ts?worker', () => ({
  default: class {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    posted: unknown[] = [];
    constructor() {
      workers.push(this as never);
    }
    postMessage(m: unknown) {
      this.posted.push(m);
    }
    terminate() {}
  },
}));
vi.mock('./capture-worklet.ts?worker&url', () => ({ default: 'worklet.js' }));
vi.mock('../panels/slides/render', () => ({ slideFontsReady: async () => undefined }));
vi.mock('./overlay', () => ({ drawLowerThird: () => undefined }));
vi.mock('../ipc/api', () => ({ liveApi: { push: async () => undefined } }));

const { LiveEngine } = await import('./engine');
const { compositionOf } = await import('./engine/composition');
const { videoSettings } = await import('./encode');
const { defaultShow } = await import('./scene/model');

const show = () => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

function engine() {
  const events = { stats: vi.fn(), error: vi.fn(), recovered: vi.fn(), failed: vi.fn() };
  const canvas = { transferControlToOffscreen: () => ({}) } as unknown as HTMLCanvasElement;
  const e = new LiveEngine(canvas, { width: 1280, height: 720, fps: 30 }, 'Test', events, compositionOf(show(), 'landscape'));
  const worker = workers[workers.length - 1]!;
  const reply = (data: unknown) => worker.onmessage!({ data } as MessageEvent);
  const sent = () => worker.posted.splice(0).map((m) => m.type);
  return { e, worker, reply, sent, events };
}

class FakeBitmap {
  close = vi.fn();
}

beforeEach(() => {
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return {};
      }
      transferToImageBitmap() {
        return new FakeBitmap();
      }
    },
  );
});

describe('live engine on protocol v2', () => {
  it('sends outputs, sources and scene at the start, then only what changed', () => {
    const { e, worker, sent } = engine();
    expect(worker.posted.map((m) => m.type)).toEqual(['init', 'canvas', 'sources', 'scene']);
    expect(worker.posted[1]).toMatchObject({ display: 'landscape', outputs: [{ format: 'landscape', track: 0, video: { width: 1280, height: 720 } }] });
    sent();
    e.setComposition(compositionOf(show(), 'landscape'));
    expect(sent()).toEqual([]);
    const moved = show();
    moved.scenes[0]!.items[1]!.layouts.landscape!.y = 0.5;
    e.setComposition(compositionOf(moved, 'landscape'));
    expect(sent()).toEqual(['scene']);
    const fewer = show();
    fewer.sources = fewer.sources.filter((s) => s.kind !== 'verse');
    fewer.scenes[0]!.items = fewer.scenes[0]!.items.filter((i) => i.sourceId !== 'verse-1');
    e.setComposition(compositionOf(fewer, 'landscape'));
    expect(worker.posted.map((m) => [m.type, m.id])).toEqual([
      ['sourceRemove', 'verse-1'],
      ['scene', undefined],
    ]);
  });

  it("a camera source's mirror reaches the worker from the show (cameras: sources/camera.ts)", () => {
    const { e, worker, sent } = engine();
    sent();
    const s = show();
    s.sources = s.sources.map((x) => (x.kind === 'camera' ? { ...x, mirror: false } : x));
    e.setComposition(compositionOf(s, 'landscape'));
    expect(worker.posted).toEqual([{ type: 'sources', sources: [{ id: 'camera-1', feed: 'video', mirror: false }] }]);
  });

  it("routes the worker's receipts to the feed, so a held-back picture goes when one is taken (QA 2026-12-19)", () => {
    const { e, worker, reply } = engine();
    const pics = () => worker.posted.filter((m) => m.type === 'sourceBitmap').length;
    const bmp = () => ({ width: 2, height: 2, close: vi.fn() }) as unknown as ImageBitmap;
    for (let i = 0; i < 4; i++) e.sourceBitmap('vid', bmp(), 0);
    expect(pics()).toBe(2);
    reply({ type: 'sourceTaken', id: 'vid' });
    expect(pics()).toBe(3);
  });

  it('hands the worker a present token at once and one per animation frame of the window, none after dispose (QA 2026-12-19)', () => {
    const frames: FrameRequestCallback[] = [];
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', cancel);
    try {
      const { e, worker } = engine();
      const tokens = () => worker.posted.filter((m) => m.type === 'presentToken').length;
      // One at once: the worker is gated before the window's first animation frame.
      expect(tokens()).toBe(1);
      frames.shift()!(0);
      frames.shift()!(16);
      expect(tokens()).toBe(3);
      e.dispose();
      expect(cancel).toHaveBeenCalledTimes(1);
      frames.shift()?.(33);
      expect(tokens()).toBe(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a stream whose outputs differ from what the canvas encodes', async () => {
    const { e, sent } = engine();
    sent();
    const landscape = { format: 'landscape', track: 0, width: 1280, height: 720, fps: 30, videoKbps: 4500 };
    await expect(e.startEncoding([{ ...landscape, width: 1920, height: 1080 }])).rejects.toThrow('[live] settings:');
    await expect(e.startEncoding([landscape, { format: 'portrait', track: 2, width: 720, height: 1280, fps: 30, videoKbps: 4500 }])).rejects.toThrow('[live] settings: the stream is landscape+portrait, the canvas landscape');
    expect(sent()).toEqual([]);
  });

  it('shows the format open in the editor; an off format is drawn for the preview only, never encoded', () => {
    const { e, sent } = engine();
    sent();
    e.setComposition(compositionOf(show(), 'portrait'));
    const msg = workers.at(-1)!.posted.find((m) => m.type === 'canvas');
    expect(msg).toMatchObject({
      type: 'canvas',
      display: 'portrait',
      outputs: [
        { format: 'landscape', track: 0 },
        { format: 'portrait', track: -1, encode: false, video: { width: 720, height: 1280 } },
      ],
    });
  });

  it("sends a take's transition once with its scene; the same take again, or an edit, is no transition", async () => {
    const { addScene, setProgramScene, setStudio } = await import('./scene/edit');
    const { e, worker, sent } = engine();
    sent();
    const fade = { kind: 'fade' as const, ms: 300, direction: 'left' as const };
    const two = setStudio(addScene(show(), 'B', 'b'), { transition: fade });
    const onB = setProgramScene(two, 'b');
    const take = { sceneId: 'b', transition: fade, seq: 1 };
    e.setComposition(compositionOf(onB, 'landscape', take));
    expect(worker.posted.filter((m) => m.type === 'scene').at(-1)).toMatchObject({ sceneId: 'b', transition: { kind: 'fade', ms: 300, direction: 'left' } });
    // The same take with an edit of the scene: layers only.
    const edited = { ...onB, scenes: onB.scenes.map((sc) => (sc.id === 'b' ? { ...sc, name: 'B2' } : sc)) };
    sent();
    e.setComposition(compositionOf(setProgramScene(edited, 'scene-1'), 'landscape', take));
    e.setComposition(compositionOf(edited, 'landscape', take));
    const scenes = worker.posted.filter((m) => m.type === 'scene');
    expect(scenes.map((m) => [m.sceneId, 'transition' in m])).toEqual([
      ['scene-1', false],
      ['b', false],
    ]);
    // A new take of the same scene plays again.
    worker.posted.length = 0;
    e.setComposition(compositionOf(setProgramScene(edited, 'scene-1'), 'landscape', { sceneId: 'scene-1', transition: fade, seq: 2 }));
    expect(worker.posted.filter((m) => m.type === 'scene').at(-1)).toMatchObject({ sceneId: 'scene-1', transition: { kind: 'fade' } });
  });

  it('sends the preview of studio mode when it changed; the program view gets a canvas of its own', async () => {
    const { setStudio, addScene } = await import('./scene/edit');
    const { e, worker, sent } = engine();
    sent();
    const studio = setStudio(addScene(show(), 'B', 'b'), { on: true, previewSceneId: 'b' });
    e.setComposition(compositionOf(studio, 'landscape'));
    expect(worker.posted.filter((m) => m.type === 'preview')).toEqual([{ type: 'preview', preview: { sceneId: 'b', layers: { landscape: [] } } }]);
    worker.posted.length = 0;
    e.setComposition(compositionOf(studio, 'landscape'));
    expect(sent()).toEqual([]);
    e.setComposition(compositionOf(show(), 'landscape'));
    expect(worker.posted.find((m) => m.type === 'preview')).toEqual({ type: 'preview', preview: null });
    const offscreen = { offscreen: true };
    e.setProgramView({ transferControlToOffscreen: () => offscreen } as unknown as HTMLCanvasElement);
    expect(worker.posted.at(-1)).toEqual({ type: 'programView', canvas: offscreen });
    e.setProgramView(null);
    expect(worker.posted.at(-1)).toEqual({ type: 'programView', canvas: null });
  });

  it("resumes a stopped output with the worker's answer; a dead worker answers no", async () => {
    const { e, worker, reply } = engine();
    const resumed = e.resumeOutput('portrait');
    expect(worker.posted.at(-1)).toEqual({ type: 'resumeOutput', format: 'portrait' });
    reply({ type: 'resumed', format: 'portrait', ok: true, error: null });
    await expect(resumed).resolves.toEqual({ ok: true, error: null });
    const pending = e.resumeOutput('portrait');
    e.dispose();
    await expect(pending).resolves.toMatchObject({ ok: false });
    await expect(e.resumeOutput('portrait')).resolves.toMatchObject({ ok: false });
  });
});
