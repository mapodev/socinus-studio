/**
 * The engine's start/stop/ready promises are answered by worker messages. A worker that dies
 * (uncaught error, failed module load, unreadable message) must settle them all and report the
 * failure once, or the studio hangs in "starting"/"stopping".
 */
import { describe, expect, it, vi } from 'vitest';

const workers = vi.hoisted(() => [] as FakeWorker[]);
interface FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  onmessageerror: ((e: MessageEvent) => void) | null;
  posted: unknown[];
  postMessage: (m: unknown) => void;
  terminate: () => void;
}

vi.mock('./engine/worker.ts?worker', () => ({
  default: class {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    posted: unknown[] = [];
    constructor() {
      workers.push(this as unknown as FakeWorker);
    }
    postMessage(m: unknown) {
      this.posted.push(m);
    }
    terminate() {}
  },
}));
vi.mock('./capture-worklet.ts?worker&url', () => ({ default: 'worklet.js' }));
vi.mock('../panels/slides/render', () => ({ slideFontsReady: async () => undefined }));
vi.mock('../ipc/api', () => ({ liveApi: { push: async () => undefined } }));

const { LiveEngine } = await import('./engine');

function engine() {
  const events = { stats: vi.fn(), error: vi.fn(), recovered: vi.fn(), failed: vi.fn() };
  const canvas = { transferControlToOffscreen: () => ({}) } as unknown as HTMLCanvasElement;
  const e = new LiveEngine(canvas, { width: 1280, height: 720, fps: 30 }, 'Test', events);
  return { e, events, worker: workers[workers.length - 1]! };
}

const errorEvent = (message: string) => ({ message, preventDefault: () => undefined }) as unknown as ErrorEvent;

describe('live engine when its worker dies', () => {
  it('settles ready, a pending start and a pending stop, and reports once', async () => {
    const { e, events, worker } = engine();
    const ready = e.whenReady();
    const start = e.startEncoding({ width: 1280, height: 720, fps: 30, kbps: 3000 } as never);
    const stop = e.stopEncoding();
    worker.onerror!(errorEvent('GL context lost'));
    await expect(ready).resolves.toBe(false);
    await expect(start).rejects.toThrow('GL context lost');
    await expect(stop).resolves.toBeUndefined();
    worker.onmessageerror!({} as MessageEvent);
    expect(events.failed).toHaveBeenCalledTimes(1);
    expect(events.failed).toHaveBeenCalledWith('[live] compositor: GL context lost');
    // Later calls answer at once instead of waiting for a worker that is gone.
    await expect(e.startEncoding({} as never)).rejects.toThrow('GL context lost');
    await expect(e.stopEncoding()).resolves.toBeUndefined();
  });

  it('a failed module load (no message) still ends the wait', async () => {
    const { e, events, worker } = engine();
    const start = e.startEncoding({} as never);
    worker.onerror!(errorEvent(''));
    await expect(start).rejects.toThrow();
    expect(events.failed).toHaveBeenCalledTimes(1);
  });
});
