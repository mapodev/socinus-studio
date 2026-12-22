/**
 * QA round 1 of the Live Studio, worker side: a stalled encoder is rebuilt (#8), the audio queue is
 * bounded (#8), a frame that cannot become a bitmap is reported once (#21), a continued session
 * clock goes on where the old engine stopped (#3), and audio blocks held back by a stalled window
 * never overlap the silence that filled their time (#2).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import { ENCODER_STALL_MS } from './outputs';
import type { FromWorker, ToWorker } from './protocol';

const gl = vi.hoisted(() => ({ bitmapFails: false }));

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
    /** Video frames take the bitmap path. */
    upload(_tex: unknown, source: unknown): boolean {
      return !(source instanceof FakeVideoFrame);
    }
    uploadViaBitmap(): Promise<void> {
      return gl.bitmapFails ? Promise.reject(new Error('The object can not be found here.')) : Promise.resolve();
    }
  },
}));

class FakeEncoder {
  static isConfigSupported = () => Promise.resolve({ supported: true });
  state = 'unconfigured';
  encodeQueueSize = 0;
  encoded: { timestamp: number; numberOfFrames?: number }[] = [];
  constructor(readonly init: { output: (chunk: unknown, meta?: unknown) => void; error: (e: Error) => void }) {}
  configure(): void {
    this.state = 'configured';
  }
  close(): void {
    this.state = 'closed';
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  encode(frame: { timestamp: number; numberOfFrames?: number }): void {
    this.encoded.push({ timestamp: frame.timestamp, numberOfFrames: frame.numberOfFrames });
  }
}
const videoEncoders: FakeEncoder[] = [];
const audioEncoders: FakeEncoder[] = [];
class FakeVideoEncoder extends FakeEncoder {
  constructor(init: FakeEncoder['init']) {
    super(init);
    videoEncoders.push(this);
  }
}
class FakeAudioEncoder extends FakeEncoder {
  constructor(init: FakeEncoder['init']) {
    super(init);
    audioEncoders.push(this);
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
  timestamp: number;
  numberOfFrames: number;
  constructor(init: { timestamp: number; numberOfFrames: number }) {
    this.timestamp = init.timestamp;
    this.numberOfFrames = init.numberOfFrames;
  }
  close(): void {}
}
class FakeOffscreen {
  constructor(
    public width = 0,
    public height = 0,
  ) {}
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
const ofType = <T extends FromWorker['type']>(type: T) => posted.filter((m): m is Extract<FromWorker, { type: T }> => m.type === type);
const now = () => performance.timeOrigin + performance.now();
const video = videoSettings('720p30');
const start = (originMs?: number) => send({ type: 'start', video, sampleRate: 48_000, ...(originMs === undefined ? {} : { originMs }) });
const layer = { id: 'item-camera', source: 'camera-1', x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill' as const, opacity: 1 };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('VideoEncoder', FakeVideoEncoder);
  vi.stubGlobal('AudioEncoder', FakeAudioEncoder);
  vi.stubGlobal('VideoFrame', FakeVideoFrame);
  vi.stubGlobal('AudioData', FakeAudioData);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  await import('./worker');
  send({ type: 'init', canvas: new FakeOffscreen() as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
  send({ type: 'canvas', outputs: [{ format: 'landscape', base: { w: 1280, h: 720 }, video, track: 0 }], display: 'landscape' });
  send({ type: 'sources', sources: [{ id: 'camera-1', feed: 'video', mirror: false }] });
  send({ type: 'scene', sceneId: 'scene-1', layers: { landscape: [layer] } });
  await vi.advanceTimersByTimeAsync(100);
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  send({ type: 'microphone', on: false });
  send({ type: 'stop' });
  await vi.advanceTimersByTimeAsync(50);
  posted.length = 0;
  videoEncoders.length = 0;
  audioEncoders.length = 0;
  gl.bitmapFails = false;
});

describe('compositor worker, QA round 1', () => {
  it('a video encoder whose full queue hands out nothing is rebuilt as stalled (QA1 #8)', async () => {
    start();
    await vi.advanceTimersByTimeAsync(100);
    const stuck = videoEncoders[0]!;
    stuck.encodeQueueSize = 10;
    await vi.advanceTimersByTimeAsync(ENCODER_STALL_MS - 500);
    expect(videoEncoders).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ofType('recovered')).toEqual([{ type: 'recovered', message: '[live] video encoder: stalled' }]);
    expect(stuck.state).toBe('closed');
    expect(videoEncoders).toHaveLength(2);
    // The new encoder gets frames again.
    await vi.advanceTimersByTimeAsync(200);
    expect(videoEncoders[1]!.encoded.length).toBeGreaterThan(3);
  });

  it('a full queue that still hands out chunks is not a stall', async () => {
    start();
    await vi.advanceTimersByTimeAsync(100);
    const busy = videoEncoders[0]!;
    busy.encodeQueueSize = 10;
    for (let i = 0; i < 10; i++) {
      busy.init.output({ timestamp: i, byteLength: 1, type: 'delta', copyTo: () => undefined });
      await vi.advanceTimersByTimeAsync(ENCODER_STALL_MS / 4);
    }
    expect(ofType('recovered')).toHaveLength(0);
    expect(videoEncoders).toHaveLength(1);
  });

  it('the audio encoder queue is bounded, and a stalled audio encoder is rebuilt (QA1 #8)', async () => {
    start();
    send({ type: 'microphone', on: true });
    await vi.advanceTimersByTimeAsync(50);
    const audio = audioEncoders[0]!;
    audio.encodeQueueSize = 1000;
    const before = audio.encoded.length;
    for (let i = 0; i < 20; i++) {
      send({ type: 'audio', channels: [new Float32Array(1024), new Float32Array(1024)], sampleRate: 48_000, arrivalMs: now() });
      await vi.advanceTimersByTimeAsync(21);
    }
    expect(audio.encoded.length).toBe(before);
    await vi.advanceTimersByTimeAsync(ENCODER_STALL_MS);
    send({ type: 'audio', channels: [new Float32Array(1024), new Float32Array(1024)], sampleRate: 48_000, arrivalMs: now() });
    expect(ofType('recovered').map((m) => m.message)).toContain('[live] audio encoder: stalled');
    expect(audioEncoders).toHaveLength(2);
  });

  it('a camera frame that cannot become a bitmap is reported once, not every frame (QA1 #21)', async () => {
    gl.bitmapFails = true;
    for (let i = 0; i < 30; i++) {
      send({ type: 'sourceFrame', id: 'camera-1', frame: new FakeVideoFrame(null) as unknown as VideoFrame });
      await vi.advanceTimersByTimeAsync(34);
    }
    expect(ofType('error')).toHaveLength(1);
    expect(ofType('error')[0]!.message).toContain('[live] compositor:');
    // Once frames go through again, a new failure is said again.
    gl.bitmapFails = false;
    send({ type: 'sourceFrame', id: 'camera-1', frame: new FakeVideoFrame(null) as unknown as VideoFrame });
    await vi.advanceTimersByTimeAsync(34);
    gl.bitmapFails = true;
    send({ type: 'sourceFrame', id: 'camera-1', frame: new FakeVideoFrame(null) as unknown as VideoFrame });
    await vi.advanceTimersByTimeAsync(34);
    expect(ofType('error')).toHaveLength(2);
  });

  it('a continued session clock goes on where the old engine stopped (QA1 #3)', async () => {
    const originMs = now() - 120_000;
    start(originMs);
    await vi.advanceTimersByTimeAsync(300);
    expect(ofType('started')[0]).toMatchObject({ ok: true, originMs });
    const stamps = videoEncoders[0]!.encoded.map((f) => f.timestamp);
    expect(stamps.length).toBeGreaterThan(3);
    // Two minutes in, not from 0; no drop counted for the frames before the new engine.
    expect(Math.min(...stamps)).toBeGreaterThanOrEqual(120_000_000);
    await vi.advanceTimersByTimeAsync(1000);
    const stats = ofType('stats').at(-1)!.stats;
    expect(stats.dropped).toBeLessThan(5);
    // Audio (silence without a microphone) starts at the restart, not over the old engine's audio.
    const audio = audioEncoders[0]!.encoded.map((a) => a.timestamp);
    expect(Math.min(...audio)).toBeGreaterThanOrEqual(120_000_000);
  });

  it('microphone blocks held back by a stalled window never overlap the silence that filled their time (QA1 #2)', async () => {
    start();
    send({ type: 'microphone', on: true });
    await vi.advanceTimersByTimeAsync(10);
    const block = () => [new Float32Array(1024), new Float32Array(1024)];
    const blockMs = (1024 * 1000) / 48_000;
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(blockMs);
      send({ type: 'audio', channels: block(), sampleRate: 48_000, arrivalMs: now() });
    }
    // The window stalls for 600 ms: the worker fills silence, then the held-back blocks arrive at once.
    await vi.advanceTimersByTimeAsync(600);
    const held = Math.floor(600 / blockMs);
    for (let i = 0; i < held; i++) send({ type: 'audio', channels: block(), sampleRate: 48_000, arrivalMs: now() });
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(blockMs);
      send({ type: 'audio', channels: block(), sampleRate: 48_000, arrivalMs: now() });
    }
    const spans = audioEncoders[0]!.encoded.map((a) => ({ from: a.timestamp, to: a.timestamp + (a.numberOfFrames! * 1e6) / 48_000 }));
    expect(spans.length).toBeGreaterThan(80);
    for (let i = 1; i < spans.length; i++) {
      // Never backwards, never overlapping (within a sample of rounding).
      expect(spans[i]!.from).toBeGreaterThanOrEqual(spans[i - 1]!.to - 22);
    }
    // And on the wall clock at the end.
    const end = spans.at(-1)!.to;
    const started = ofType('started')[0]!.originMs!;
    expect(Math.abs(end / 1000 - (now() - started))).toBeLessThan(60);
  });
});
