/**
 * Compositor worker when the GPU fails (QA night 2026-12-19): a texture that cannot be made still
 * closes the camera frame (each leaked frame holds a buffer of the camera's pool), and a lost
 * WebGL context is reported once as `lost` (the window replaces the engine) instead of leaving a
 * black or frozen picture on air without a word.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import type { FromWorker, ToWorker } from './protocol';

const gl = vi.hoisted(() => ({ broken: false }));

vi.mock('./gl', () => ({
  Compositor: class {
    createTexture() {
      if (gl.broken) throw new Error('WebGL2: no texture');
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

class FakeFrame {
  closed = false;
  readonly displayWidth = 1280;
  readonly displayHeight = 720;
  close(): void {
    this.closed = true;
  }
}

/** Canvases with no-op 2D contexts; the atlas keeps its event listeners. */
const atlases: FakeOffscreen[] = [];
class FakeOffscreen {
  readonly listeners = new Map<string, ((e: { preventDefault: () => void }) => void)[]>();
  constructor(
    public width = 0,
    public height = 0,
  ) {
    atlases.push(this);
  }
  getContext() {
    return new Proxy({}, { get: (_t, key) => (key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : () => undefined), set: () => true });
  }
  addEventListener(type: string, fn: (e: { preventDefault: () => void }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  fire(type: string): { prevented: boolean } {
    const r = { prevented: false };
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault: () => (r.prevented = true) });
    return r;
  }
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });
const layer = { id: 'a', source: 'cam', x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill' as const, opacity: 1 };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  await import('./worker');
  send({ type: 'init', canvas: new FakeOffscreen() as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
  send({ type: 'sources', sources: [{ id: 'cam', feed: 'video', mirror: false }] });
  send({ type: 'scene', sceneId: 's', layers: {} });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('compositor worker without a GPU', () => {
  it('closes a camera frame whose texture cannot be made', async () => {
    send({ type: 'canvas', outputs: [{ format: 'landscape', base: { w: 1280, h: 720 }, video: videoSettings('720p30'), track: 0 }], display: 'landscape' });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer] } });
    gl.broken = true;
    const frame = new FakeFrame();
    send({ type: 'sourceFrame', id: 'cam', frame: frame as unknown as VideoFrame });
    await vi.advanceTimersByTimeAsync(70);
    expect(frame.closed).toBe(true);
    gl.broken = false;
  });

  it('reports a lost context once and draws nothing more', async () => {
    const atlas = atlases.find((a) => a.listeners.has('webglcontextlost'));
    expect(atlas).toBeTruthy();
    posted.length = 0;
    const event = atlas!.fire('webglcontextlost');
    atlas!.fire('webglcontextlost');
    // Default prevented: the browser may restore the context instead of dropping it for good.
    expect(event.prevented).toBe(true);
    expect(posted.filter((m) => m.type === 'lost')).toEqual([{ type: 'lost', message: '[live] compositor: the graphics context was lost (GPU restarted)' }]);
    // Frames arriving afterwards are let go, not kept for a context that is gone.
    const frame = new FakeFrame();
    send({ type: 'sourceFrame', id: 'cam', frame: frame as unknown as VideoFrame });
    await vi.advanceTimersByTimeAsync(200);
    send({ type: 'sourceFrame', id: 'cam', frame: new FakeFrame() as unknown as VideoFrame });
    expect(frame.closed).toBe(true);
    expect(posted.filter((m) => m.type === 'error')).toEqual([]);
  });
});
