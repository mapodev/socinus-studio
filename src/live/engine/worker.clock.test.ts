/**
 * Frame clock across Go live: a tick that is still rendering (a camera frame taking the slow bitmap
 * upload) when encoding starts computed its frame on the old clock. It must neither encode that
 * frame nor move `next`, or the next tick is scheduled about the preview's length away and the
 * stream's video stalls.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import type { FromWorker, ToWorker } from './protocol';

const uploads = vi.hoisted(() => ({ hold: null as null | { promise: Promise<void>; release: () => void } }));

vi.mock('./gl', () => ({
  Compositor: class {
    createTexture() {
      return {};
    }
    deleteTexture() {}
    target() {}
    clear() {}
    drawTexture() {}
    drawColour() {}
    /** A held upload takes the asynchronous bitmap path. */
    upload(): boolean {
      return !uploads.hold;
    }
    uploadViaBitmap(): Promise<void> {
      return uploads.hold ? uploads.hold.promise : Promise.resolve();
    }
  },
}));

const encodedUs: number[] = [];
class FakeEncoder {
  state = 'unconfigured';
  encodeQueueSize = 0;
  static isConfigSupported = () => Promise.resolve({ supported: true });
  configure(): void {
    this.state = 'configured';
  }
  close(): void {
    this.state = 'closed';
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  encode(frame: { timestamp: number }): void {
    if ('timestamp' in frame) encodedUs.push(frame.timestamp);
  }
}
class FakeVideoFrame {
  timestamp: number;
  displayWidth = 1280;
  displayHeight = 720;
  constructor(_source: unknown, init?: { timestamp?: number }) {
    this.timestamp = init?.timestamp ?? 0;
  }
  close(): void {}
}
class FakeAudioData {
  close(): void {}
}
/** Canvases (the window's, the atlas, the encoders' copies): every 2D call is a no-op. */
class FakeOffscreen {
  constructor(
    public width = 0,
    public height = 0,
  ) {}
  /** The atlas listens for a lost GPU context (`webglcontextlost`). */
  addEventListener(): void {}
  getContext() {
    return new Proxy({}, { get: (_t, key) => (key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : () => undefined), set: () => true });
  }
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('VideoEncoder', FakeEncoder);
  vi.stubGlobal('AudioEncoder', FakeEncoder);
  vi.stubGlobal('VideoFrame', FakeVideoFrame);
  vi.stubGlobal('AudioData', FakeAudioData);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  await import('./worker');
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('compositor frame clock', () => {
  it('a render spanning Go live does not stall the new clock', async () => {
    send({ type: 'init', canvas: new FakeOffscreen() as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
    const video = videoSettings('720p30');
    send({ type: 'canvas', outputs: [{ format: 'landscape', base: { w: 1280, h: 720 }, video, track: 0 }], display: 'landscape' });
    send({ type: 'sources', sources: [{ id: 'camera-1', feed: 'video', mirror: true }] });
    const layer = { id: 'item-camera', source: 'camera-1', x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill' as const, opacity: 1 };
    send({ type: 'scene', sceneId: 'scene-1', layers: { landscape: [layer] } });
    // Ten seconds of preview: the clock is at frame ~300.
    await vi.advanceTimersByTimeAsync(10_000);
    // A camera frame whose upload hangs until Go live has restarted the clock.
    let release!: () => void;
    const promise = new Promise<void>((r) => (release = () => r()));
    uploads.hold = { promise, release };
    send({ type: 'sourceFrame', id: 'camera-1', frame: new FakeVideoFrame(null) as unknown as VideoFrame });
    await vi.advanceTimersByTimeAsync(40);
    send({ type: 'start', video: videoSettings('720p30'), sampleRate: 48_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(posted.some((m) => m.type === 'started' && m.ok)).toBe(true);
    uploads.hold = null;
    release();
    await vi.advanceTimersByTimeAsync(500);
    // The old clock's frame (~10 s) never reaches the encoder; the new clock runs from 0.
    expect(encodedUs.length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...encodedUs)).toBeLessThan(1_000_000);
    expect(encodedUs[0]).toBeLessThan(100_000);
  });
});
