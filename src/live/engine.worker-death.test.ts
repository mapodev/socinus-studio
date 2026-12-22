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
  terminated: boolean;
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
    terminated = false;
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
    expect(events.failed).toHaveBeenCalledWith('[live] compositor: GL context lost', 'worker');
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

  it('a lost GPU context ends the engine like a dead worker, and the worker is terminated', async () => {
    const { e, events, worker } = engine();
    const start = e.startEncoding({} as never);
    worker.onmessage!({ data: { type: 'lost', message: '[live] compositor: the graphics context was lost (GPU restarted)' } } as MessageEvent);
    await expect(start).rejects.toThrow('graphics context was lost');
    expect(events.failed).toHaveBeenCalledWith('[live] compositor: the graphics context was lost (GPU restarted)', 'worker');
    expect(e.closed).toBe(true);
    expect(worker.terminated).toBe(true);
  });

  it('a disposed engine refuses a start at once instead of timing out', async () => {
    vi.useFakeTimers();
    try {
      const { e, worker } = engine();
      e.dispose();
      const sent = worker.posted.length;
      const start = e.startEncoding({} as never);
      await expect(start).rejects.toThrow('engine closed');
      expect(worker.posted.length).toBe(sent);
      await expect(e.stopEncoding()).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second stop while one runs waits for the same one (one stop message)', async () => {
    const { e, worker } = engine();
    const stops = () => worker.posted.filter((m) => (m as { type: string }).type === 'stop').length;
    const first = e.stopEncoding();
    const second = e.stopEncoding();
    expect(stops()).toBe(1);
    worker.onmessage!({ data: { type: 'stopped' } } as MessageEvent);
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    // Afterwards a new stop is a new one.
    void e.stopEncoding();
    expect(stops()).toBe(2);
  });
});
