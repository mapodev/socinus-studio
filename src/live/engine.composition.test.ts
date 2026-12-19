/**
 * The engine drives the compositor through protocol v2: outputs, sources and the scene go out
 * once and then only when changed; the camera picker, mirror and verse box keep working on top of
 * the show's camera and verse sources (lower third fades in and out, a new page is a cut); a
 * stream whose size differs from the canvas never starts.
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

  it('mirror changes the camera source only', () => {
    const { e, worker, sent } = engine();
    sent();
    e.setMirror(true);
    expect(sent()).toEqual([]);
    e.setMirror(false);
    expect(worker.posted).toEqual([{ type: 'sources', sources: [{ id: 'camera-1', feed: 'video', mirror: false }] }]);
  });

  it('the lower third fades in, cuts to a new page and fades out', async () => {
    const { e, worker, sent } = engine();
    sent();
    const lt = (text: string) => ({ reference: 'Joh 1,1', text, edition: 'LUT' });
    await e.setLowerThird(lt('a'));
    await e.setLowerThird(lt('b'));
    await e.setLowerThird(null);
    expect(worker.posted.map((m) => [m.type, m.id, m.bitmap === null ? null : 'bitmap', m.fadeMs])).toEqual([
      ['sourceBitmap', 'verse-1', 'bitmap', 250],
      ['sourceBitmap', 'verse-1', 'bitmap', 0],
      ['sourceBitmap', 'verse-1', null, 250],
    ]);
  });

  it('feeds the camera to the camera source and follows it to another source', async () => {
    const { e, worker, reply, sent } = engine();
    sent();
    const track = { clone: () => ({ stop: () => undefined }), stop: vi.fn() };
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }) },
    });
    const camera = e.setCamera('');
    await vi.waitFor(() => expect(worker.posted.map((m) => m.type)).toContain('sourceTrack'));
    expect(worker.posted.map((m) => [m.type, m.id])).toEqual([
      ['sourceRemove', 'camera-1'],
      ['sources', undefined],
      ['sourceTrack', 'camera-1'],
    ]);
    reply({ type: 'sourceTrack', id: 'camera-1', ok: true, error: null });
    await camera;
    sent();
    const other = show();
    other.sources = [{ id: 'camera-2', kind: 'camera', name: '', deviceId: '', mirror: false }, ...other.sources.filter((s) => s.id !== 'camera-1')];
    other.scenes[0]!.items[0]!.sourceId = 'camera-2';
    e.setComposition(compositionOf(other, 'landscape'));
    expect(worker.posted.map((m) => [m.type, m.id])).toEqual([
      ['sourceRemove', 'camera-1'],
      ['sources', undefined],
      ['scene', undefined],
      ['sourceTrack', 'camera-2'],
    ]);
    e.dispose();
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
});
