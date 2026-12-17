/**
 * The engine never waits for its worker forever: a start or stop the worker does not answer ends
 * after `WORKER_REPLY_MS`, and `live_push` failing again and again ends the broadcast instead of
 * being counted silently.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workers = vi.hoisted(() => [] as FakeWorker[]);
const push = vi.hoisted(() => ({ fail: false }));
interface FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  posted: { type: string }[];
  terminated: boolean;
}

vi.mock('./engine/worker.ts?worker', () => ({
  default: class {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    posted: unknown[] = [];
    terminated = false;
    constructor() {
      workers.push(this as unknown as FakeWorker);
    }
    postMessage(m: unknown) {
      this.posted.push(m);
    }
    terminate() {
      this.terminated = true;
    }
  },
}));
vi.mock('./capture-worklet.ts?worker&url', () => ({ default: 'worklet.js' }));
vi.mock('../panels/slides/render', () => ({ slideFontsReady: async () => undefined }));
vi.mock('./overlay', () => ({ drawLowerThird: () => undefined }));
vi.mock('../ipc/api', () => ({
  liveApi: { push: async () => (push.fail ? Promise.reject(new Error('[live] not live')) : undefined) },
}));

const { LiveEngine, PUSH_FAIL_LIMIT, WORKER_REPLY_MS } = await import('./engine');

function engine() {
  const events = { stats: vi.fn(), error: vi.fn(), recovered: vi.fn(), failed: vi.fn() };
  const canvas = { transferControlToOffscreen: () => ({}) } as unknown as HTMLCanvasElement;
  const e = new LiveEngine(canvas, { width: 1280, height: 720, fps: 30 }, 'Test', events);
  const worker = workers[workers.length - 1]!;
  const reply = (data: unknown) => worker.onmessage!({ data } as MessageEvent);
  return { e, events, worker, reply };
}

/** One batch with a key frame (format of `batch.ts`), so the backlog gate admits it. */
function keyBatch(): ArrayBuffer {
  const b = new Uint8Array(14 + 1);
  b[0] = 0; // landscape video
  b[1] = 1; // key frame
  new DataView(b.buffer).setUint32(10, 1, true);
  return b.buffer;
}

beforeEach(() => {
  vi.useFakeTimers();
  push.fail = false;
});
afterEach(() => vi.useRealTimers());

describe('live engine timeouts', () => {
  it('a stop the worker never confirms disposes the engine and rejects', async () => {
    const { e, worker } = engine();
    const stop = e.stopEncoding();
    const caught = stop.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(WORKER_REPLY_MS + 10);
    expect(String(await caught)).toContain('[live] engine timeout: stop');
    expect(worker.terminated).toBe(true);
    expect(e.closed).toBe(true);
  });

  it('a confirmed stop resolves and leaves the engine usable', async () => {
    const { e, reply } = engine();
    const stop = e.stopEncoding();
    reply({ type: 'stopped' });
    await expect(stop).resolves.toBeUndefined();
    expect(e.closed).toBe(false);
  });

  it('a start the worker never answers rejects and cancels it in the worker', async () => {
    const { e, worker } = engine();
    const start = e.startEncoding({} as never).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(WORKER_REPLY_MS + 10);
    expect(String(await start)).toContain('[live] engine timeout: start');
    expect(worker.posted.map((m) => m.type)).toContain('stop');
  });

  it('dispose settles a pending camera track hand-over', async () => {
    const { e } = engine();
    const track = { clone: () => ({ stop: () => undefined }), stop: () => undefined };
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }) },
    });
    const camera = e.setCamera('');
    await vi.advanceTimersByTimeAsync(0);
    e.dispose();
    await expect(camera).resolves.toBeUndefined();
  });

  it('frames sent to a dead worker are closed', async () => {
    const { e, worker } = engine();
    worker.onerror!({ message: 'gone', preventDefault: () => undefined } as unknown as ErrorEvent);
    const bitmap = { close: vi.fn() };
    const canvas = { getContext: () => ({}), transferToImageBitmap: () => bitmap };
    vi.stubGlobal('OffscreenCanvas', function () {
      return canvas;
    });
    await e.setLowerThird({ reference: 'Joh 1,1', text: 'x', edition: 'LUT' } as never);
    vi.unstubAllGlobals();
    expect(bitmap.close).toHaveBeenCalled();
  });

  it('push failures in a row end the broadcast with a coded error', async () => {
    const { e, events, reply } = engine();
    const start = e.startEncoding({} as never);
    reply({ type: 'started', ok: true, error: null });
    await start;
    push.fail = true;
    for (let i = 0; i < PUSH_FAIL_LIMIT - 1; i++) reply({ type: 'batch', bytes: keyBatch() });
    await vi.advanceTimersByTimeAsync(0);
    expect(e.pushErrors).toBe(PUSH_FAIL_LIMIT - 1);
    expect(events.failed).not.toHaveBeenCalled();
    reply({ type: 'batch', bytes: keyBatch() });
    await vi.advanceTimersByTimeAsync(0);
    expect(events.failed).toHaveBeenCalledTimes(1);
    expect(events.failed).toHaveBeenCalledWith('[live] push: not live');
  });
});
