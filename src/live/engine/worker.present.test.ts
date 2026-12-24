/**
 * The worker presents on the window's canvas only as fast as the window takes pictures (QA night
 * 2026-12-19): once the window sends `presentToken`s (one per animation frame), a tick without a
 * token draws the outputs but leaves the window's canvas alone, and unused tokens do not pile up.
 * Without tokens (hosts without animation frames) every tick presents, as before.
 *
 * Also the receipts of the window's flow control (`sources/feed.ts`): every frame and picture a
 * source sends is answered with `sourceTaken`, used or dropped.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import type { FromWorker, ToWorker } from './protocol';

vi.mock('./gl', () => ({
  Compositor: class {
    createTexture() {
      return {};
    }
    deleteTexture() {}
    target() {}
    clear() {}
    upload() {
      return true;
    }
    uploadViaBitmap() {
      return Promise.resolve();
    }
    drawTexture() {}
    drawColour() {}
    createTarget() {
      return {};
    }
    deleteTarget() {}
    renderTo() {}
    drawTarget() {}
    targetShifted() {}
    qaLoseContext() {}
  },
}));

/** Canvases whose 2D `drawImage` calls are counted per canvas. */
class FakeOffscreen {
  draws = 0;
  constructor(
    public width = 0,
    public height = 0,
  ) {}
  getContext() {
    return new Proxy(
      {},
      {
        get: (_t, key) => (key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : key === 'drawImage' ? () => void (this.draws += 1) : () => undefined),
        set: () => true,
      },
    );
  }
  addEventListener(): void {}
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });
const windowCanvas = new FakeOffscreen();

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  await import('./worker');
  send({ type: 'init', canvas: windowCanvas as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
  send({ type: 'canvas', outputs: [{ format: 'landscape', base: { w: 1280, h: 720 }, video: videoSettings('720p30'), track: 0 }], display: 'landscape' });
  send({ type: 'scene', sceneId: 's', layers: {} });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('presenting on the window canvas', () => {
  it('presents every frame until the window sends tokens, then one per token, two at most', async () => {
    await vi.advanceTimersByTimeAsync(200);
    const ungated = windowCanvas.draws;
    expect(ungated).toBeGreaterThanOrEqual(5);
    // The window's first animation frame: from now on one present per token.
    send({ type: 'presentToken' });
    await vi.advanceTimersByTimeAsync(300);
    expect(windowCanvas.draws - ungated).toBe(1);
    // A window that drew many frames while the worker was busy: two presents, not five.
    for (let i = 0; i < 5; i++) send({ type: 'presentToken' });
    await vi.advanceTimersByTimeAsync(300);
    expect(windowCanvas.draws - ungated).toBe(3);
    expect(posted.filter((m) => m.type === 'error')).toEqual([]);
  });

  it('answers every source frame and picture with a receipt, also for an unknown source', () => {
    posted.length = 0;
    send({ type: 'sources', sources: [{ id: 'pic', feed: 'bitmap' }, { id: 'cam', feed: 'video', mirror: false }] });
    const bitmap = { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap;
    send({ type: 'sourceBitmap', id: 'pic', bitmap, fadeMs: 0 });
    send({ type: 'sourceBitmap', id: 'nowhere', bitmap: null, fadeMs: 0 });
    const frame = { close: vi.fn() } as unknown as VideoFrame;
    send({ type: 'sourceFrame', id: 'cam', frame });
    send({ type: 'sourceFrame', id: 'nowhere', frame: { close: vi.fn() } as unknown as VideoFrame });
    expect(posted.filter((m) => m.type === 'sourceTaken').map((m) => (m.type === 'sourceTaken' ? m.id : ''))).toEqual(['pic', 'nowhere', 'cam', 'nowhere']);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
