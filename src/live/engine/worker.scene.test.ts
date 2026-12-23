/**
 * Compositor worker v2 against a recording stand-in for WebGL (`gl.ts`): layers drawn bottom first
 * per output region, each new video frame uploaded once however often it is drawn, the source
 * lifecycle (tracks, fallback frames, removal), bitmap fades, the outputs (atlas regions, the
 * displayed one copied to the window's canvas, one encoder per output fed from a copy of its own
 * region, preview-only outputs, frame thinning, the lag fallback) and the GL quads matching
 * `layerQuad`. Package I: transitions (fade through a render target, slide with shifted
 * viewports), the preview region of studio mode and a secondary output whose encoder fails again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeBatch, TRACK_VIDEO_PORTRAIT } from '../batch';
import { videoSettings } from '../encode';
import { layerQuad, QUAD_LENGTH, slideOffsets } from './fit';
import { LAG_GRACE_MS, LAG_SECONDS, MAX_RECOVERIES } from './outputs';
import type { FromWorker, ToWorker, WorkerLayer, WorkerOutput, WorkerSource } from './protocol';

type Call =
  | { op: 'target'; x: number; y: number; w: number; h: number }
  | { op: 'clear' }
  | { op: 'tex'; tex: unknown; alpha: number; q: number[] }
  | { op: 'colour'; rgba: number[]; alpha: number }
  | { op: 'renderTo'; target: unknown }
  | { op: 'drawTarget'; target: unknown; alpha: number }
  | { op: 'shifted'; dx: number; dy: number };

const gl = vi.hoisted(() => ({ calls: [] as Call[], uploads: [] as { tex: unknown; source: unknown }[], deleted: [] as unknown[], textures: 0, targets: [] as { w: number; h: number }[] }));

vi.mock('./gl', () => ({
  Compositor: class {
    createTexture() {
      return { texture: ++gl.textures };
    }
    deleteTexture(tex: unknown) {
      gl.deleted.push(tex);
    }
    target(r: { x: number; y: number; w: number; h: number }) {
      gl.calls.push({ op: 'target', x: r.x, y: r.y, w: r.w, h: r.h });
    }
    clear() {
      gl.calls.push({ op: 'clear' });
    }
    upload(tex: unknown, source: unknown): boolean {
      gl.uploads.push({ tex, source });
      return true;
    }
    uploadViaBitmap(): Promise<void> {
      return Promise.resolve();
    }
    drawTexture(tex: unknown, q: Float32Array, alpha: number) {
      gl.calls.push({ op: 'tex', tex, alpha, q: Array.from(q) });
    }
    drawColour(_q: Float32Array, c1: number[], _c2: number[], _x: number, _y: number, alpha: number) {
      gl.calls.push({ op: 'colour', rgba: c1, alpha });
    }
    createTarget(w: number, h: number) {
      const t = { w, h };
      gl.targets.push(t);
      return t;
    }
    deleteTarget(t: unknown) {
      gl.deleted.push(t);
    }
    renderTo(target: unknown) {
      gl.calls.push({ op: 'renderTo', target });
    }
    drawTarget(target: unknown, alpha: number) {
      gl.calls.push({ op: 'drawTarget', target, alpha });
    }
    targetShifted(_r: unknown, dx: number, dy: number) {
      gl.calls.push({ op: 'shifted', dx, dy });
    }
  },
}));

class FakeFrame {
  closed = false;
  constructor(
    readonly displayWidth: number,
    readonly displayHeight: number,
  ) {}
  close(): void {
    this.closed = true;
  }
}
class FakeBitmap {
  closed = false;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  close(): void {
    this.closed = true;
  }
}
const track = () => ({ stopped: false, stop() { this.stopped = true; } });

/** A track reader the test feeds. */
const readers: { push: (f: FakeFrame) => void; cancelled: boolean }[] = [];
class FakeProcessor {
  readonly readable: { getReader: () => unknown };
  constructor() {
    const queue: ((r: { value: FakeFrame | undefined; done: boolean }) => void)[] = [];
    const reader = {
      cancelled: false,
      push: (f: FakeFrame) => queue.shift()?.({ value: f, done: false }),
      read: () => new Promise((resolve) => queue.push(resolve)),
      cancel: () => {
        reader.cancelled = true;
        queue.shift()?.({ value: undefined, done: true });
        return Promise.resolve();
      },
    };
    readers.push(reader);
    this.readable = { getReader: () => reader };
  }
}

const encoders: { config: VideoEncoderConfig | null; configs: VideoEncoderConfig[]; frames: { init: VideoFrameInit; size: [number, number]; source: unknown }[]; keys: boolean[] }[] = [];
const fakeEncoders: FakeVideoEncoder[] = [];
class FakeVideoEncoder {
  static isConfigSupported = () => Promise.resolve({ supported: true });
  state = 'unconfigured';
  private queue = 0;
  private lagging: ReturnType<typeof setTimeout> | null = null;
  /**
   * A lagging encoder (its queue full) still hands out chunks, only late; one that hands out
   * nothing is stalled and gets rebuilt (QA1 #8). While the queue is set full, a chunk every 500 ms.
   */
  get encodeQueueSize(): number {
    return this.queue;
  }
  set encodeQueueSize(n: number) {
    this.queue = n;
    if (this.lagging) clearTimeout(this.lagging);
    this.lagging = null;
    const deliver = () => {
      if (this.queue === 0 || this.state === 'closed') return;
      this.init?.output({ timestamp: 0, byteLength: 1, type: 'delta', copyTo: () => undefined });
      this.lagging = setTimeout(deliver, 500);
    };
    if (n > 0) this.lagging = setTimeout(deliver, 500);
  }
  readonly rec = { config: null as VideoEncoderConfig | null, configs: [] as VideoEncoderConfig[], frames: [] as { init: VideoFrameInit; size: [number, number]; source: unknown }[], keys: [] as boolean[] };
  constructor(readonly init?: { output: (chunk: unknown, meta?: unknown) => void }) {
    encoders.push(this.rec);
    fakeEncoders.push(this);
  }
  configure(c: VideoEncoderConfig): void {
    this.rec.config = c;
    this.rec.configs.push(c);
    this.state = 'configured';
  }
  encode(frame: { init: VideoFrameInit; size: [number, number]; source: unknown }, opts: { keyFrame: boolean }): void {
    this.rec.frames.push(frame);
    this.rec.keys.push(opts.keyFrame);
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {
    this.state = 'closed';
  }
}
class FakeAudioEncoder {
  static isConfigSupported = () => Promise.resolve({ supported: true });
  state = 'unconfigured';
  configure(): void {
    this.state = 'configured';
  }
  encode(): void {}
  flush(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {
    this.state = 'closed';
  }
}
class FakeVideoFrame {
  readonly init: VideoFrameInit;
  readonly size: [number, number];
  constructor(
    readonly source: { width: number; height: number },
    init: VideoFrameInit,
  ) {
    this.init = { ...init, visibleRect: init.visibleRect ? { ...init.visibleRect } : undefined };
    this.size = [source.width, source.height];
  }
  close(): void {}
}
class FakeAudioData {
  close(): void {}
}
/** `drawImage` copies between canvases (the displayed output, the encoders' copies). */
const copies: { to: FakeOffscreen; from: unknown; rect: number[] }[] = [];
/** Canvases: 2D calls are no-ops, except `drawImage`, which is recorded. */
class FakeOffscreen {
  constructor(
    public width = 0,
    public height = 0,
  ) {}
  /** The atlas listens for a lost GPU context (`webglcontextlost`). */
  addEventListener(): void {}
  getContext() {
    const to = this;
    return new Proxy(
      {},
      {
        get: (_t, key) =>
          key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : key === 'drawImage' ? (from: unknown, ...rect: number[]) => void copies.push({ to, from, rect }) : () => undefined,
        set: () => true,
      },
    );
  }
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });
const canvas = new FakeOffscreen();

/** The hidden GL canvas: the source of the copies to the window's canvas. */
const atlasOf = () => copies.find((c) => c.to === canvas)!.from as FakeOffscreen;
const start = async () => {
  send({ type: 'start', video: L, sampleRate: 48_000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(posted.find((m) => m.type === 'started')).toEqual({ type: 'started', ok: true, error: null, originMs: expect.any(Number) });
};
const stop = async () => {
  send({ type: 'stop' });
  await vi.advanceTimersByTimeAsync(0);
};
const L = videoSettings('720p30');
const P = videoSettings('720p30', 'portrait');
const landscape: WorkerOutput = { format: 'landscape', base: { w: 1280, h: 720 }, video: L, track: 0 };
const portrait: WorkerOutput = { format: 'portrait', base: { w: 720, h: 1280 }, video: P, track: 2 };

const layer = (id: string, source: string, over: Partial<WorkerLayer> = {}): WorkerLayer => ({ id, source, x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill', opacity: 1, ...over });
const CAM: WorkerSource = { id: 'cam', feed: 'video', mirror: false };
const BG: WorkerSource = { id: 'bg', feed: 'colour', colour: [0, 0, 1, 1], colour2: null, angle: 0 };
const LT: WorkerSource = { id: 'lt', feed: 'bitmap' };
const RED: WorkerSource = { id: 'red', feed: 'colour', colour: [1, 0, 0, 1], colour2: null, angle: 0 };

/** Draw calls of the last frame, one list per output region (in the outputs order). */
async function frame(outputs = 1): Promise<Call[][]> {
  gl.calls.length = 0;
  await vi.advanceTimersByTimeAsync(34);
  const starts = gl.calls.flatMap((c, i) => (c.op === 'target' ? [i] : []));
  const last = starts.slice(-outputs);
  return last.map((start, k) => gl.calls.slice(start + 1, last[k + 1] ?? gl.calls.length).filter((c) => c.op !== 'clear'));
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  vi.stubGlobal('VideoEncoder', FakeVideoEncoder);
  vi.stubGlobal('AudioEncoder', FakeAudioEncoder);
  vi.stubGlobal('VideoFrame', FakeVideoFrame);
  vi.stubGlobal('AudioData', FakeAudioData);
  await import('./worker');
  send({ type: 'init', canvas: canvas as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  send({ type: 'stop' });
  for (const id of ['cam', 'bg', 'lt', 'cam2', 'red']) send({ type: 'sourceRemove', id });
  send({ type: 'preview', preview: null });
  send({ type: 'programView', canvas: null });
  send({ type: 'canvas', outputs: [landscape], display: 'landscape' });
  send({ type: 'scene', sceneId: 's', layers: {} });
  await vi.advanceTimersByTimeAsync(40);
  vi.stubGlobal('MediaStreamTrackProcessor', undefined);
  posted.length = 0;
  gl.uploads.length = 0;
  gl.deleted.length = 0;
  encoders.length = 0;
  copies.length = 0;
  for (const e of fakeEncoders) e.encodeQueueSize = 0;
  fakeEncoders.length = 0;
});

describe('compositor worker scenes', () => {
  it('draws the layers bottom first and follows a new order', async () => {
    send({ type: 'sources', sources: [BG, CAM, LT] });
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame(1280, 720) as unknown as VideoFrame });
    send({ type: 'sourceBitmap', id: 'lt', bitmap: new FakeBitmap(1280, 720) as unknown as ImageBitmap, fadeMs: 0 });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'bg'), layer('b', 'cam'), layer('c', 'lt', { fit: 'stretch' })] } });
    const [calls] = await frame();
    const camTex = gl.uploads.find((u) => u.source instanceof FakeFrame)!.tex;
    const ltTex = gl.uploads.find((u) => u.source instanceof FakeBitmap)!.tex;
    expect(calls!.map((c) => (c.op === 'tex' ? c.tex : c.op))).toEqual(['colour', camTex, ltTex]);
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('c', 'lt'), layer('b', 'cam', { opacity: 0.5 })] } });
    const [after] = await frame();
    expect(after!.map((c) => (c.op === 'tex' ? [c.tex, c.alpha] : c.op))).toEqual([
      [ltTex, 1],
      [camTex, 0.5],
    ]);
  });

  it('uploads a new frame once for every layer and output, closes it and reports its size once', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await start();
    send({ type: 'sources', sources: [CAM] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'cam'), layer('b', 'cam', { w: 0.3, h: 0.3 })], portrait: [layer('a', 'cam')] } });
    const f1 = new FakeFrame(1280, 720);
    send({ type: 'sourceFrame', id: 'cam', frame: f1 as unknown as VideoFrame });
    const [land, port] = await frame(2);
    expect(gl.uploads.filter((u) => u.source === f1)).toHaveLength(1);
    expect(f1.closed).toBe(true);
    expect(land!.filter((c) => c.op === 'tex')).toHaveLength(2);
    expect(port!.filter((c) => c.op === 'tex')).toHaveLength(1);
    expect(gl.calls.filter((c) => c.op === 'target').slice(-2)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
    ]);
    // No new frame: drawn again from the texture, nothing uploaded.
    await frame(2);
    expect(gl.uploads.filter((u) => u.source instanceof FakeFrame)).toHaveLength(1);
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame(1280, 720) as unknown as VideoFrame });
    await frame(2);
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame(640, 480) as unknown as VideoFrame });
    await frame(2);
    expect(posted.filter((m) => m.type === 'sourceSize')).toEqual([
      { type: 'sourceSize', id: 'cam', width: 1280, height: 720 },
      { type: 'sourceSize', id: 'cam', width: 640, height: 480 },
    ]);
    await stop();
  });

  it('keeps the frames of a source no layer draws until one does', async () => {
    send({ type: 'sources', sources: [CAM] });
    const f = new FakeFrame(1280, 720);
    send({ type: 'sourceFrame', id: 'cam', frame: f as unknown as VideoFrame });
    await frame();
    expect(gl.uploads).toHaveLength(0);
    expect(f.closed).toBe(false);
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'cam')], portrait: [layer('x', 'cam')] } });
    await frame();
    expect(gl.uploads.map((u) => u.source)).toEqual([f]);
  });

  it('places pictures with the layer geometry, the picture size and the mirror of the source', async () => {
    send({ type: 'sources', sources: [{ id: 'cam', feed: 'video', mirror: true }] });
    const l = layer('a', 'cam', { x: 0.1, y: 0.2, w: 0.5, h: 0.4, rotation: 30, crop: { l: 0.1, t: 0, r: 0, b: 0.2 }, fit: 'fit' });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [l] } });
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame(640, 480) as unknown as VideoFrame });
    const [calls] = await frame();
    const expected = new Float32Array(QUAD_LENGTH);
    layerQuad(expected, l, 1280, 720, 640, 480, true);
    expect(calls).toEqual([expect.objectContaining({ op: 'tex', q: Array.from(expected) })]);
  });

  it('shows the test picture for a video source without frames yet', async () => {
    send({ type: 'sources', sources: [CAM] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'cam')] } });
    const [calls] = await frame();
    const test = gl.uploads.find((u) => u.source instanceof FakeOffscreen);
    expect(test).toBeDefined();
    expect(calls).toEqual([expect.objectContaining({ op: 'tex', tex: test!.tex })]);
  });

  it('reads a transferred track, refuses tracks for unknown sources and stops everything on removal', async () => {
    const stray = track();
    send({ type: 'sourceTrack', id: 'nope', track: stray as unknown as MediaStreamTrack });
    expect(stray.stopped).toBe(true);
    expect(posted.at(-1)).toMatchObject({ type: 'sourceTrack', id: 'nope', ok: false });

    send({ type: 'sources', sources: [CAM] });
    const noProcessor = track();
    send({ type: 'sourceTrack', id: 'cam', track: noProcessor as unknown as MediaStreamTrack });
    expect(noProcessor.stopped).toBe(true);
    expect(posted.at(-1)).toEqual({ type: 'sourceTrack', id: 'cam', ok: false, error: 'MediaStreamTrackProcessor missing' });

    vi.stubGlobal('MediaStreamTrackProcessor', FakeProcessor);
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'cam')] } });
    const t = track();
    send({ type: 'sourceTrack', id: 'cam', track: t as unknown as MediaStreamTrack });
    expect(posted.at(-1)).toEqual({ type: 'sourceTrack', id: 'cam', ok: true, error: null });
    const reader = readers.at(-1)!;
    const f = new FakeFrame(1920, 1080);
    reader.push(f);
    await frame();
    expect(gl.uploads.at(-1)?.source).toBe(f);
    // Fallback frames are ignored while a track feeds the source.
    const late = new FakeFrame(1920, 1080);
    send({ type: 'sourceFrame', id: 'cam', frame: late as unknown as VideoFrame });
    expect(late.closed).toBe(true);
    const camTex = gl.uploads.at(-1)!.tex;
    send({ type: 'sourceRemove', id: 'cam' });
    expect(t.stopped).toBe(true);
    expect(reader.cancelled).toBe(true);
    expect(gl.deleted).toContain(camTex);
    const after = new FakeFrame(1920, 1080);
    send({ type: 'sourceFrame', id: 'cam', frame: after as unknown as VideoFrame });
    expect(after.closed).toBe(true);
    expect(await frame()).toEqual([[]]);
  });

  it('cross-fades bitmaps: in, cut to a new page, out', async () => {
    send({ type: 'sources', sources: [LT] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('c', 'lt', { fit: 'stretch' })] } });
    const b1 = new FakeBitmap(1280, 720);
    send({ type: 'sourceBitmap', id: 'lt', bitmap: b1 as unknown as ImageBitmap, fadeMs: 250 });
    expect(b1.closed).toBe(true);
    const first = gl.uploads.at(-1)!.tex;
    const [fadingIn] = await frame();
    expect(fadingIn).toHaveLength(1);
    const alphaIn = (fadingIn![0] as { alpha: number }).alpha;
    expect(alphaIn).toBeGreaterThan(0);
    expect(alphaIn).toBeLessThan(1);
    await vi.advanceTimersByTimeAsync(300);
    const [full] = await frame();
    expect(full).toEqual([expect.objectContaining({ tex: first, alpha: 1 })]);

    send({ type: 'sourceBitmap', id: 'lt', bitmap: new FakeBitmap(1280, 720) as unknown as ImageBitmap, fadeMs: 0 });
    const second = gl.uploads.at(-1)!.tex;
    expect(second).not.toBe(first);
    const [cut] = await frame();
    expect(cut).toEqual([expect.objectContaining({ tex: second, alpha: 1 })]);

    send({ type: 'sourceBitmap', id: 'lt', bitmap: null, fadeMs: 250 });
    const [fadingOut] = await frame();
    expect(fadingOut).toEqual([expect.objectContaining({ tex: second })]);
    expect((fadingOut![0] as { alpha: number }).alpha).toBeLessThan(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(await frame()).toEqual([[]]);
  });

  it('per-format pictures: each output draws its own format, else the one without a format, else the first format; each fades on its own (package SW)', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await start();
    send({ type: 'sources', sources: [LT] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('c', 'lt', { fit: 'stretch' })], portrait: [layer('c', 'lt', { fit: 'fit' })] } });
    const texOf = (calls: Call[] | undefined) => calls!.map((c) => (c.op === 'tex' ? c.tex : c.op));
    // Only a 16:9 picture: 9:16 shows it too (fitted, as before SW). The receipt names the format.
    send({ type: 'sourceBitmap', id: 'lt', bitmap: new FakeBitmap(1280, 200) as unknown as ImageBitmap, fadeMs: 0, format: 'landscape' });
    const wide = gl.uploads.at(-1)!.tex;
    expect(posted.at(-1)).toEqual({ type: 'sourceTaken', id: 'lt', format: 'landscape' });
    let [a, b] = await frame(2);
    expect([texOf(a), texOf(b)]).toEqual([[wide], [wide]]);
    // 9:16 gets its own, fading in; 16:9 stays as it is.
    send({ type: 'sourceBitmap', id: 'lt', bitmap: new FakeBitmap(720, 400) as unknown as ImageBitmap, fadeMs: 250, format: 'portrait' });
    const tall = gl.uploads.at(-1)!.tex;
    expect(tall).not.toBe(wide);
    [a, b] = await frame(2);
    expect(a).toEqual([expect.objectContaining({ tex: wide, alpha: 1 })]);
    expect(b).toEqual([expect.objectContaining({ tex: tall })]);
    expect((b![0] as { alpha: number }).alpha).toBeLessThan(1);
    // Placed with the 9:16 picture's own size in the 9:16 output.
    const expected = new Float32Array(QUAD_LENGTH);
    layerQuad(expected, layer('c', 'lt', { fit: 'fit' }), P.width, P.height, 720, 400, false);
    expect((b![0] as { q: number[] }).q).toEqual(Array.from(expected));
    await vi.advanceTimersByTimeAsync(300);
    // A picture without a format is the fallback of formats without their own (none here).
    send({ type: 'sourceBitmap', id: 'lt', bitmap: new FakeBitmap(100, 100) as unknown as ImageBitmap, fadeMs: 0 });
    const plain = gl.uploads.at(-1)!.tex;
    expect(posted.at(-1)).toEqual({ type: 'sourceTaken', id: 'lt' });
    [a, b] = await frame(2);
    expect([texOf(a), texOf(b)]).toEqual([[wide], [tall]]);
    // 16:9 is no longer painted: its texture goes and 16:9 falls back to the picture without a format.
    send({ type: 'sourceForget', id: 'lt', format: 'landscape' });
    expect(gl.deleted).toContain(wide);
    [a, b] = await frame(2);
    expect([texOf(a), texOf(b)]).toEqual([[plain], [tall]]);
    // A format emptied shows nothing there (no fallback); the others stay.
    send({ type: 'sourceBitmap', id: 'lt', bitmap: null, fadeMs: 0, format: 'portrait' });
    [a, b] = await frame(2);
    expect([texOf(a), texOf(b)]).toEqual([[plain], []]);
    // Removing the source deletes every picture of it.
    send({ type: 'sourceRemove', id: 'lt' });
    expect(gl.deleted).toEqual(expect.arrayContaining([plain, tall]));
    await stop();
  });

  it('draws colour sources with their colour', async () => {
    send({ type: 'sources', sources: [BG] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('a', 'bg', { opacity: 0.25 })] } });
    expect(await frame()).toEqual([[{ op: 'colour', rgba: [0, 0, 1, 1], alpha: 0.25 }]]);
  });
});

describe('compositor worker outputs', () => {
  it('lays the outputs out in their order and copies the displayed one onto the window canvas', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'portrait' });
    await frame();
    const atlas = atlasOf();
    expect([atlas.width, atlas.height]).toEqual([1280 + 720, 1280]);
    // Off air only the displayed output is drawn; it keeps its place in the atlas.
    expect(gl.calls.filter((c) => c.op === 'target')).toEqual([{ op: 'target', x: 1280, y: 0, w: 720, h: 1280 }]);
    expect([canvas.width, canvas.height]).toEqual([720, 1280]);
    expect(copies.at(-1)!.rect).toEqual([1280, 0, 720, 1280, 0, 0, 720, 1280]);
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await frame();
    expect([canvas.width, canvas.height]).toEqual([1280, 720]);
    expect(copies.at(-1)!.rect).toEqual([0, 0, 1280, 720, 0, 0, 1280, 720]);
  });

  it('encodes every output with its own encoder and track from a copy of its own region; refuses new outputs while live', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'portrait' });
    await start();
    expect(encoders.map((e) => [e.config?.width, e.config?.height])).toEqual([
      [1280, 720],
      [720, 1280],
    ]);
    copies.length = 0;
    await frame(2);
    const atlas = atlasOf();
    // WebKit ignores `visibleRect`: each frame is made from a canvas of exactly the output's size.
    for (const [i, rect] of [
      [0, [0, 0, 1280, 720, 0, 0, 1280, 720]],
      [1, [1280, 0, 720, 1280, 0, 0, 720, 1280]],
    ] as const) {
      const f = encoders[i]!.frames[0]!;
      expect(f.init.visibleRect).toBeUndefined();
      expect(f.size).toEqual(i === 0 ? [1280, 720] : [720, 1280]);
      expect(copies.find((c) => c.to === f.source)).toMatchObject({ from: atlas, rect });
    }
    expect(encoders[0]!.keys[0]).toBe(true);

    send({ type: 'canvas', outputs: [landscape], display: 'landscape' });
    expect(posted.at(-1)).toEqual({ type: 'error', message: '[live] settings: the outputs cannot change while live' });
    expect([atlas.width, atlas.height]).toEqual([2000, 1280]);

    send({ type: 'keyframe' });
    const before = encoders.map((e) => e.keys.length);
    await frame(2);
    expect(encoders.map((e, i) => e.keys[before[i]!])).toEqual([true, true]);

    posted.length = 0;
    await vi.advanceTimersByTimeAsync(1000);
    const stats = posted.filter((m) => m.type === 'stats').at(-1);
    expect(stats?.type === 'stats' && Object.keys(stats.stats.outputs ?? {})).toEqual(['landscape', 'portrait']);
    expect(stats?.type === 'stats' && stats.stats.outputs?.portrait).toMatchObject({ width: 720, height: 1280, state: 'ok' });
    expect(stats?.type === 'stats' && typeof stats.stats.frameMs).toBe('number');
    await stop();
  });

  it('while live the displayed format and preview-only outputs may change; those are never encoded', async () => {
    send({ type: 'canvas', outputs: [landscape], display: 'landscape' });
    await start();
    const square: WorkerOutput = { format: 'square', base: { w: 1080, h: 1080 }, video: { ...L, width: 1080, height: 1080 }, track: -1, encode: false };
    send({ type: 'canvas', outputs: [landscape, square], display: 'square' });
    expect(posted.some((m) => m.type === 'error')).toBe(false);
    await frame(2);
    expect([canvas.width, canvas.height]).toEqual([1080, 1080]);
    expect(gl.calls.filter((c) => c.op === 'target').slice(-2)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 1080, h: 1080 },
    ]);
    expect(encoders).toHaveLength(1);
    const encoded = encoders[0]!.frames.length;
    expect(encoded).toBeGreaterThan(0);
    // Back to the encoded format: the preview-only output goes, the stream is untouched.
    send({ type: 'canvas', outputs: [landscape], display: 'landscape' });
    expect(posted.some((m) => m.type === 'error')).toBe(false);
    await frame();
    expect(encoders[0]!.frames.length).toBeGreaterThan(encoded);
    await stop();
  });

  it('takes every second clock frame for a 30 fps output next to a 60 fps one', async () => {
    const fast: WorkerOutput = { ...landscape, video: { ...L, fps: 60 } };
    send({ type: 'canvas', outputs: [fast, portrait], display: 'landscape' });
    await start();
    await vi.advanceTimersByTimeAsync(1000);
    const [sixty, thirty] = encoders.map((e) => e.frames.length);
    expect(sixty).toBeGreaterThanOrEqual(58);
    expect(Math.abs(thirty! * 2 - sixty!)).toBeLessThanOrEqual(2);
    const ts = encoders[1]!.frames.map((f) => f.init.timestamp!);
    // One frame per 1/30 s of the 60 fps clock (the first one wherever the new clock began).
    for (let i = 2; i < ts.length; i++) expect(Math.abs(ts[i]! - ts[i - 1]! - 33_333)).toBeLessThanOrEqual(1);
    expect(encoders[1]!.frames[0]!.init.duration).toBe(33_333);
    await stop();
  });

  it('reduces a lagging secondary output to 720p, then stops it; the primary goes on', async () => {
    const big: WorkerOutput = { ...portrait, base: { w: 1080, h: 1920 }, video: videoSettings('1080p30', 'portrait') };
    send({ type: 'canvas', outputs: [landscape, big], display: 'landscape' });
    await start();
    // The 9:16 encoder falls behind: every frame finds its queue full.
    fakeEncoders[1]!.encodeQueueSize = 10;
    await vi.advanceTimersByTimeAsync(LAG_GRACE_MS + (LAG_SECONDS + 2) * 1000);
    expect(posted.filter((m) => m.type === 'degraded')).toEqual([{ type: 'degraded', format: 'portrait', action: 'reduced', width: 720, height: 1280 }]);
    expect(encoders[1]!.configs.at(-1)).toMatchObject({ width: 720, height: 1280, codec: 'avc1.4d401f' });
    // The atlas makes room for the smaller picture; the next frames are 720×1280 with a key frame.
    await frame(2);
    expect(atlasOf().width).toBe(1280 + 720);
    const reducedFrames = encoders[1]!.frames.length;
    fakeEncoders[1]!.encodeQueueSize = 0;
    await frame(2);
    expect(encoders[1]!.frames.length).toBe(reducedFrames + 1);
    expect(encoders[1]!.frames.at(-1)!.size).toEqual([720, 1280]);
    expect(encoders[1]!.keys.at(-1)).toBe(true);
    // Still lagging: the output stops; 16:9 keeps encoding.
    fakeEncoders[1]!.encodeQueueSize = 10;
    await vi.advanceTimersByTimeAsync(LAG_GRACE_MS + (LAG_SECONDS + 2) * 1000);
    expect(posted.filter((m) => m.type === 'degraded').at(-1)).toEqual({ type: 'degraded', format: 'portrait', action: 'stopped', width: 720, height: 1280, reason: 'lag' });
    const stopped = encoders[1]!.frames.length;
    const primary = encoders[0]!.frames.length;
    posted.length = 0;
    await vi.advanceTimersByTimeAsync(1000);
    expect(encoders[1]!.frames.length).toBe(stopped);
    expect(encoders[0]!.frames.length).toBeGreaterThan(primary + 25);
    const stats = posted.filter((m) => m.type === 'stats').at(-1);
    expect(stats?.type === 'stats' && stats.stats.outputs?.portrait?.state).toBe('stopped');
    expect(posted.some((m) => m.type === 'failed' || m.type === 'recovered')).toBe(false);
    await stop();
  });

  it('lag while the encoders settle in (the grace after the start) does not count', async () => {
    const big: WorkerOutput = { ...portrait, base: { w: 1080, h: 1920 }, video: videoSettings('1080p30', 'portrait') };
    send({ type: 'canvas', outputs: [landscape, big], display: 'landscape' });
    await start();
    fakeEncoders[1]!.encodeQueueSize = 10;
    await vi.advanceTimersByTimeAsync(LAG_GRACE_MS - 500);
    fakeEncoders[1]!.encodeQueueSize = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect(posted.filter((m) => m.type === 'degraded')).toEqual([]);
    await stop();
  });

  it('a short stall does not degrade anything', async () => {
    const big: WorkerOutput = { ...portrait, base: { w: 1080, h: 1920 }, video: videoSettings('1080p30', 'portrait') };
    send({ type: 'canvas', outputs: [landscape, big], display: 'landscape' });
    await start();
    await vi.advanceTimersByTimeAsync(LAG_GRACE_MS + 1000);
    fakeEncoders[1]!.encodeQueueSize = 10;
    // Two seconds of stall touch at most three seconds of the stats clock.
    await vi.advanceTimersByTimeAsync((LAG_SECONDS - 2) * 1000);
    fakeEncoders[1]!.encodeQueueSize = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect(posted.filter((m) => m.type === 'degraded')).toEqual([]);
    await stop();
  });
});

describe('compositor worker studio mode (package I)', () => {
  /** Draw calls since the last reset, without clears. */
  const drawn = () => gl.calls.filter((c) => c.op !== 'clear');
  const scene = (id: string, source: string, transition?: { kind: 'fade' | 'slide'; ms: number; direction: 'left' | 'right' | 'up' | 'down' }) =>
    send({ type: 'scene', sceneId: id, layers: { landscape: [layer(`${id}-l`, source)], portrait: [layer(`${id}-p`, source)] }, ...(transition ? { transition } : {}) });

  it('fades: the outgoing scene into a render target laid over the incoming one at 1 - e, then the new scene alone', async () => {
    send({ type: 'sources', sources: [BG, RED] });
    scene('a', 'bg');
    await frame();
    scene('b', 'red', { kind: 'fade', ms: 300, direction: 'left' });
    gl.calls.length = 0;
    await vi.advanceTimersByTimeAsync(34);
    const first = drawn();
    expect(first.map((c) => c.op)).toEqual(['renderTo', 'target', 'colour', 'renderTo', 'target', 'colour', 'drawTarget']);
    expect(first[2]).toMatchObject({ rgba: [0, 0, 1, 1] });
    expect(first[5]).toMatchObject({ rgba: [1, 0, 0, 1] });
    expect(first[1]).toMatchObject({ x: 0, y: 0, w: 1280, h: 720 });
    expect(gl.targets.at(-1)).toEqual({ w: 1280, h: 720 });
    const a1 = (first[6] as { alpha: number }).alpha;
    expect(a1).toBeGreaterThan(0.5);
    expect(a1).toBeLessThan(1);
    // Later in the fade the old scene shows less; the target is made once.
    const made = gl.targets.length;
    gl.calls.length = 0;
    await vi.advanceTimersByTimeAsync(170);
    const a2 = (drawn().filter((c) => c.op === 'drawTarget').at(-1) as { alpha: number }).alpha;
    expect(a2).toBeLessThan(a1);
    expect(gl.targets.length).toBe(made);
    // Over: the new scene alone.
    await vi.advanceTimersByTimeAsync(200);
    const [after] = await frame();
    expect(after!.map((c) => c.op)).toEqual(['colour']);
    expect(after![0]).toMatchObject({ rgba: [1, 0, 0, 1] });
  });

  it('slides both scenes by the offsets of `slideOffsets`, clipped to the region', async () => {
    send({ type: 'sources', sources: [BG, RED] });
    scene('a', 'bg');
    await frame();
    scene('b', 'red', { kind: 'slide', ms: 400, direction: 'left' });
    gl.calls.length = 0;
    await vi.advanceTimersByTimeAsync(34);
    const calls = drawn();
    expect(calls.map((c) => c.op)).toEqual(['target', 'shifted', 'colour', 'shifted', 'colour']);
    const out = calls[1] as { dx: number; dy: number };
    const into = calls[3] as { dx: number; dy: number };
    expect(out.dx).toBeLessThanOrEqual(0);
    expect(into.dx - out.dx).toBeCloseTo(1280, 3);
    expect([out.dy, into.dy]).toEqual([0, 0]);
    expect(calls[2]).toMatchObject({ rgba: [0, 0, 1, 1] });
    expect(calls[4]).toMatchObject({ rgba: [1, 0, 0, 1] });
    const offsets = new Float32Array(4);
    slideOffsets(offsets, 'up', 0.25, 720, 1280);
    expect(Array.from(offsets)).toEqual([0, -320, 0, 960]);
    await vi.advanceTimersByTimeAsync(500);
    const [after] = await frame();
    expect(after!.map((c) => c.op)).toEqual(['colour']);
  });

  it('a scene without a transition, or the same scene with one, is a cut', async () => {
    send({ type: 'sources', sources: [BG, RED] });
    scene('a', 'bg');
    await frame();
    scene('b', 'red');
    const [cut] = await frame();
    expect(cut!.map((c) => c.op)).toEqual(['colour']);
    scene('b', 'bg', { kind: 'fade', ms: 300, direction: 'left' });
    const [same] = await frame();
    expect(same!.map((c) => c.op)).toEqual(['colour']);
  });

  it('reports the frame times of transition frames apart', async () => {
    send({ type: 'sources', sources: [BG, RED] });
    scene('a', 'bg');
    // A stats window without transitions first (earlier tests' frames are counted there).
    await vi.advanceTimersByTimeAsync(1100);
    posted.length = 0;
    scene('b', 'red', { kind: 'fade', ms: 500, direction: 'left' });
    await vi.advanceTimersByTimeAsync(1100);
    // Flush the stats window the transition ended in.
    await vi.advanceTimersByTimeAsync(1100);
    const frames = posted.flatMap((m) => (m.type === 'stats' && m.stats.transition ? [m.stats.transition] : []));
    expect(frames.length).toBeGreaterThan(0);
    for (const t of frames) expect(typeof t.frameMs === 'number' && typeof t.frameMsMax === 'number').toBe(true);
    // 500 ms at 30 fps: about 15 frames of transition.
    const total = frames.reduce((n, t) => n + t.frames, 0);
    expect(total).toBeGreaterThanOrEqual(13);
    expect(total).toBeLessThanOrEqual(16);
    posted.length = 0;
    await vi.advanceTimersByTimeAsync(1100);
    expect(posted.filter((m) => m.type === 'stats').every((m) => m.type === 'stats' && !m.stats.transition)).toBe(true);
  });

  it('draws the preview in its own region after the outputs: the window canvas gets the preview, the program view the program; never encoded', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    send({ type: 'sources', sources: [BG, RED] });
    scene('a', 'bg');
    const programCanvas = new FakeOffscreen();
    send({ type: 'programView', canvas: programCanvas as unknown as OffscreenCanvas });
    send({ type: 'preview', preview: { sceneId: 'p', layers: { landscape: [layer('p-l', 'red')] } } });
    await start();
    copies.length = 0;
    const [land, port, prev] = await frame(3);
    expect(gl.calls.filter((c) => c.op === 'target').slice(-3)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
      { op: 'target', x: 2000, y: 0, w: 1280, h: 720 },
    ]);
    expect(land).toEqual([expect.objectContaining({ rgba: [0, 0, 1, 1] })]);
    expect(port).toEqual([expect.objectContaining({ rgba: [0, 0, 1, 1] })]);
    expect(prev).toEqual([expect.objectContaining({ rgba: [1, 0, 0, 1] })]);
    const toWindow = copies.filter((c) => c.to === canvas).at(-1)!;
    const toProgram = copies.filter((c) => c.to === programCanvas).at(-1)!;
    expect(toWindow.rect.slice(0, 4)).toEqual([2000, 0, 1280, 720]);
    expect(toProgram.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);
    expect(encoders).toHaveLength(2);
    // Studio mode off: the region goes, the window canvas shows the program again.
    send({ type: 'preview', preview: null });
    copies.length = 0;
    await frame(2);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);
    expect(copies.some((c) => c.to === programCanvas)).toBe(false);
    await stop();
  });

  it('mirrors a camera only where the operator looks; encoded outputs only with mirrorOutput', async () => {
    const l = layer('a', 'cam');
    const quadOf = (w: number, h: number, mirror: boolean) => {
      const q = new Float32Array(QUAD_LENGTH);
      layerQuad(q, l, w, h, 1280, 720, mirror);
      return Array.from(q);
    };
    const targets = (n: number) => gl.calls.filter((c) => c.op === 'target').slice(-n);
    const mirrored: WorkerSource = { id: 'cam', feed: 'video', mirror: true };
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    send({ type: 'sources', sources: [mirrored, BG] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [l], portrait: [l] } });
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame(1280, 720) as unknown as VideoFrame });
    // Off air the displayed output is seen in the window only: mirrored, in its own region.
    const [off] = await frame();
    expect(off).toEqual([expect.objectContaining({ op: 'tex', q: quadOf(1280, 720, true) })]);
    expect([atlasOf().width, atlasOf().height]).toEqual([2000, 1280]);

    await start();
    copies.length = 0;
    const [land, port, mon] = await frame(3);
    expect(targets(3)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
      { op: 'target', x: 2000, y: 0, w: 1280, h: 720 },
    ]);
    // Encoded the right way round; the window gets its own mirrored picture of the displayed output.
    expect(land).toEqual([expect.objectContaining({ q: quadOf(1280, 720, false) })]);
    expect(port).toEqual([expect.objectContaining({ q: quadOf(720, 1280, false) })]);
    expect(mon).toEqual([expect.objectContaining({ q: quadOf(1280, 720, true) })]);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([2000, 0, 1280, 720]);
    const encodedFrom = encoders.map((e) => copies.find((c) => c.to === e.frames.at(-1)!.source)!.rect.slice(0, 4));
    expect(encodedFrom).toEqual([
      [0, 0, 1280, 720],
      [1280, 0, 720, 1280],
    ]);

    // A scene without the camera: no extra draw, the window shows the output's own region.
    send({ type: 'scene', sceneId: 's2', layers: { landscape: [layer('b', 'bg')], portrait: [layer('b', 'bg')] } });
    copies.length = 0;
    await frame(2);
    expect(targets(2)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
    ]);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);

    // Studio mode with the camera on program: the preview is the operator's (mirrored), the program
    // view copies the encoded region (the true picture); no window region of its own.
    send({ type: 'scene', sceneId: 's', layers: { landscape: [l], portrait: [l] } });
    const programCanvas = new FakeOffscreen();
    send({ type: 'programView', canvas: programCanvas as unknown as OffscreenCanvas });
    send({ type: 'preview', preview: { sceneId: 'p', layers: { landscape: [l] } } });
    copies.length = 0;
    const [sLand, sPort, sPrev] = await frame(3);
    expect(targets(3)).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
      { op: 'target', x: 2000, y: 0, w: 1280, h: 720 },
    ]);
    expect(gl.calls.filter((c) => c.op === 'target')).toHaveLength(3);
    expect(sLand).toEqual([expect.objectContaining({ q: quadOf(1280, 720, false) })]);
    expect(sPort).toEqual([expect.objectContaining({ q: quadOf(720, 1280, false) })]);
    expect(sPrev).toEqual([expect.objectContaining({ q: quadOf(1280, 720, true) })]);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([2000, 0, 1280, 720]);
    expect(copies.filter((c) => c.to === programCanvas).at(-1)!.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);
    send({ type: 'preview', preview: null });
    send({ type: 'programView', canvas: null });

    // A fade from the camera scene to one without: the window's region shows the outgoing camera
    // mirrored; the encoded outputs fade it the right way round. After the fade no extra draw.
    await frame(3);
    send({ type: 'scene', sceneId: 's3', layers: { landscape: [layer('b', 'bg')], portrait: [layer('b', 'bg')] }, transition: { kind: 'fade', ms: 300, direction: 'left' } });
    copies.length = 0;
    gl.calls.length = 0;
    await vi.advanceTimersByTimeAsync(34);
    const quads = gl.calls.filter((c) => c.op === 'tex').map((c) => (c as { q: number[] }).q);
    expect(quads).toEqual([quadOf(1280, 720, false), quadOf(720, 1280, false), quadOf(1280, 720, true)]);
    expect(gl.calls.filter((c) => c.op === 'drawTarget')).toHaveLength(3);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([2000, 0, 1280, 720]);
    await vi.advanceTimersByTimeAsync(400);
    copies.length = 0;
    await frame(2);
    expect(gl.calls.filter((c) => c.op === 'target')).toHaveLength(2);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);

    send({ type: 'scene', sceneId: 's', layers: { landscape: [l], portrait: [l] } });

    // Stopping with the camera mirrored for the operator only: the window's region goes.
    await stop();
    await frame();
    expect([atlasOf().width, atlasOf().height]).toEqual([2000, 1280]);
    await start();
    await frame(3);
    expect([atlasOf().width, atlasOf().height]).toEqual([3280, 1280]);

    // Mirrored on air too (an explicit choice): every output flips it, the window's region goes.
    send({ type: 'sources', sources: [{ id: 'cam', feed: 'video', mirror: true, mirrorOutput: true }] });
    copies.length = 0;
    const [land2, port2] = await frame(2);
    expect(land2).toEqual([expect.objectContaining({ q: quadOf(1280, 720, true) })]);
    expect(port2).toEqual([expect.objectContaining({ q: quadOf(720, 1280, true) })]);
    expect(gl.calls.filter((c) => c.op === 'target')).toEqual([
      { op: 'target', x: 0, y: 0, w: 1280, h: 720 },
      { op: 'target', x: 1280, y: 0, w: 720, h: 1280 },
    ]);
    expect([atlasOf().width, atlasOf().height]).toEqual([2000, 1280]);
    expect(copies.filter((c) => c.to === canvas).at(-1)!.rect.slice(0, 4)).toEqual([0, 0, 1280, 720]);
    // Removing the last camera mirrored for the operator while live also lets the region go.
    send({ type: 'sources', sources: [mirrored, BG] });
    await frame(3);
    expect([atlasOf().width, atlasOf().height]).toEqual([3280, 1280]);
    send({ type: 'sourceRemove', id: 'cam' });
    await frame(2);
    expect([atlasOf().width, atlasOf().height]).toEqual([2000, 1280]);
    await stop();
  });

  it('what a stopped output encoded leaves before it is said to be stopped, nothing of its track after (audit B5)', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await start();
    await vi.advanceTimersByTimeAsync(200);
    for (let i = 0; i < MAX_RECOVERIES; i++) send({ type: 'qaFailOutput', format: 'portrait' });
    posted.length = 0;
    // A chunk of this tick waits in the batch when the encoder fails for good.
    fakeEncoders.at(-1)!.init!.output({ timestamp: 1000, byteLength: 1, type: 'delta', copyTo: () => undefined });
    send({ type: 'qaFailOutput', format: 'portrait' });
    await vi.advanceTimersByTimeAsync(200);
    const order = posted.flatMap((m) => {
      if (m.type === 'degraded') return ['stopped'];
      if (m.type !== 'batch') return [];
      return decodeBatch(new Uint8Array(m.bytes)).some((e) => e.track === TRACK_VIDEO_PORTRAIT) ? ['portrait'] : [];
    });
    expect(order).toEqual(['portrait', 'stopped']);
    await stop();
  });

  it('a secondary encoder failing beyond its budget stops only that output; resuming starts it again from a key frame (QA1 #4)', async () => {
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await start();
    await vi.advanceTimersByTimeAsync(200);
    for (let i = 0; i < MAX_RECOVERIES; i++) {
      send({ type: 'qaFailOutput', format: 'portrait' });
      await vi.advanceTimersByTimeAsync(100);
      expect(encoders.at(-1)!.keys[0]).toBe(true);
    }
    expect(posted.filter((m) => m.type === 'recovered')).toHaveLength(MAX_RECOVERIES);
    expect(encoders).toHaveLength(2 + MAX_RECOVERIES);
    send({ type: 'qaFailOutput', format: 'portrait' });
    expect(posted.filter((m) => m.type === 'degraded')).toEqual([{ type: 'degraded', format: 'portrait', action: 'stopped', width: 720, height: 1280, reason: 'failed' }]);
    expect(posted.some((m) => m.type === 'failed')).toBe(false);
    const last = encoders.at(-1)!;
    const stopped = last.frames.length;
    const primary = encoders[0]!.frames.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(last.frames.length).toBe(stopped);
    expect(encoders[0]!.frames.length).toBeGreaterThan(primary + 25);
    // Resumed: a new encoder, a key frame first, and a fresh budget.
    posted.length = 0;
    send({ type: 'resumeOutput', format: 'portrait' });
    expect(posted.filter((m) => m.type === 'resumed')).toEqual([{ type: 'resumed', format: 'portrait', ok: true, error: null }]);
    expect(encoders).toHaveLength(3 + MAX_RECOVERIES);
    await vi.advanceTimersByTimeAsync(200);
    expect(encoders.at(-1)!.frames.length).toBeGreaterThan(3);
    expect(encoders.at(-1)!.keys[0]).toBe(true);
    send({ type: 'qaFailOutput', format: 'portrait' });
    expect(posted.filter((m) => m.type === 'recovered')).toHaveLength(1);
    // The primary fails the whole broadcast once its own budget is spent.
    for (let i = 0; i < MAX_RECOVERIES; i++) send({ type: 'qaFailOutput', format: 'landscape' });
    expect(posted.some((m) => m.type === 'failed')).toBe(false);
    send({ type: 'qaFailOutput', format: 'landscape' });
    expect(posted.filter((m) => m.type === 'failed')).toHaveLength(1);
    await stop();
  });

  it('resuming an output that runs, an unknown one or while not live says so', async () => {
    send({ type: 'resumeOutput', format: 'portrait' });
    expect(posted.at(-1)).toEqual({ type: 'resumed', format: 'portrait', ok: false, error: 'not live' });
    send({ type: 'canvas', outputs: [landscape, portrait], display: 'landscape' });
    await start();
    send({ type: 'resumeOutput', format: 'portrait' });
    expect(posted.at(-1)).toEqual({ type: 'resumed', format: 'portrait', ok: true, error: null });
    send({ type: 'resumeOutput', format: 'square' });
    expect(posted.at(-1)).toEqual({ type: 'resumed', format: 'square', ok: false, error: 'unknown output' });
    await stop();
  });
});
