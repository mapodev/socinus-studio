/**
 * Video filters in the compositor worker (package O) against a recording stand-in for `gl.ts`: a
 * source's chain runs once per new picture however many regions draw it (output and studio-mode
 * preview), again for a new picture, another chain or an arriving LUT, every frame only for a
 * scroll; the filtered texture is what gets drawn; a chain that goes frees its targets; a failing
 * chain is reported once and the picture drawn as it is; the test picture is never filtered.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { videoSettings } from '../encode';
import type { FromWorker, ToWorker, WorkerFilter, WorkerLayer } from './protocol';

type Call = { op: 'run'; tex: unknown; w: number; h: number; chain: WorkerFilter[]; seconds: number } | { op: 'tex'; tex: unknown } | { op: 'lut'; id: string; size: number; data: Uint8Array | null } | { op: 'image'; id: string; bitmap: unknown } | { op: 'dispose'; state: unknown };

const gl = vi.hoisted(() => ({ calls: [] as Call[], textures: 0, failing: false }));

vi.mock('./gl', () => ({
  Compositor: class {
    createTexture() {
      return { texture: ++gl.textures };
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
    drawTexture(tex: unknown) {
      gl.calls.push({ op: 'tex', tex });
    }
    drawColour() {}
    createTarget(w: number, h: number) {
      return { w, h };
    }
    deleteTarget() {}
    renderTo() {}
    drawTarget() {}
    targetShifted() {}
    createFilterState() {
      return { a: null, b: null };
    }
    deleteFilterState(state: unknown) {
      gl.calls.push({ op: 'dispose', state });
    }
    runFilters(_state: unknown, tex: unknown, w: number, h: number, chain: WorkerFilter[], seconds: number) {
      gl.calls.push({ op: 'run', tex, w, h, chain, seconds });
      if (gl.failing) throw new Error('WebGL2: filter blur: no program');
      return { filtered: tex };
    }
    setFilterLut(id: string, size: number, data: Uint8Array | null) {
      gl.calls.push({ op: 'lut', id, size, data });
    }
    setFilterImage(id: string, bitmap: unknown) {
      gl.calls.push({ op: 'image', id, bitmap });
    }
    readPixel(x: number, y: number) {
      return [x % 256, y % 256, 0, 255];
    }
  },
}));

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

class FakeOffscreen {
  constructor(
    public width = 0,
    public height = 0,
  ) {}
  getContext() {
    return new Proxy({}, { get: (_t, key) => (key === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : () => undefined), set: () => true });
  }
  addEventListener(): void {}
}

const posted: FromWorker[] = [];
const scope: { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => void) | null } = {
  postMessage: (m) => posted.push(m),
  onmessage: null,
};
const send = (m: ToWorker) => scope.onmessage!({ data: m });
const layer = (source: string): WorkerLayer => ({ id: `l-${source}`, source, x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: 'fill', opacity: 1 });
const blur: WorkerFilter = { kind: 'blur', radius: 8 };
const runs = () => gl.calls.filter((c): c is Extract<Call, { op: 'run' }> => c.op === 'run');
const draws = () => gl.calls.filter((c): c is Extract<Call, { op: 'tex' }> => c.op === 'tex');
/** About one frame at 30 fps. */
const frame = () => vi.advanceTimersByTimeAsync(34);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('self', scope);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
  await import('./worker');
  send({ type: 'init', canvas: new FakeOffscreen() as unknown as OffscreenCanvas, width: 1280, height: 720, fps: 30, testLabel: 'Test' });
  send({ type: 'canvas', outputs: [{ format: 'landscape', base: { w: 1280, h: 720 }, video: videoSettings('720p30'), track: 0 }], display: 'landscape' });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  gl.calls.length = 0;
  gl.failing = false;
  posted.length = 0;
});

describe('video filters in the compositor worker', () => {
  it('runs a chain once per new picture for every region that draws it, and draws the result', async () => {
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [blur] }] });
    send({ type: 'scene', sceneId: 's', layers: { landscape: [layer('img')] } });
    // Studio mode: the preview region draws the same picture in the same frame.
    send({ type: 'preview', preview: { sceneId: 'p', layers: { landscape: [layer('img')] } } });
    const bitmap = new FakeBitmap(640, 360);
    send({ type: 'sourceBitmap', id: 'img', bitmap: bitmap as unknown as ImageBitmap, fadeMs: 0 });
    expect(bitmap.closed).toBe(true);
    await frame();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ w: 640, h: 360, chain: [blur] });
    const raw = runs()[0]!.tex;
    expect(draws().length).toBeGreaterThanOrEqual(2);
    expect(draws().every((d) => (d.tex as { filtered?: unknown }).filtered === raw)).toBe(true);
    // Nothing new: the filtered picture is reused frame after frame.
    gl.calls.length = 0;
    await frame();
    await frame();
    expect(runs()).toHaveLength(0);
    expect(draws().length).toBeGreaterThanOrEqual(4);
    // A new picture runs the chain again.
    send({ type: 'sourceBitmap', id: 'img', bitmap: new FakeBitmap(320, 180) as unknown as ImageBitmap, fadeMs: 0 });
    await frame();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ w: 320, h: 180 });
    send({ type: 'preview', preview: null });
  });

  it('runs again for another chain, and frees the targets when the chain goes', async () => {
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [{ kind: 'sharpen', amount: 0.5 }] }] });
    await frame();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]!.chain).toEqual([{ kind: 'sharpen', amount: 0.5 }]);
    // The same chain sent again changes nothing.
    gl.calls.length = 0;
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [{ kind: 'sharpen', amount: 0.5 }] }] });
    await frame();
    expect(runs()).toHaveLength(0);
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap' }] });
    expect(gl.calls.some((c) => c.op === 'dispose')).toBe(true);
    gl.calls.length = 0;
    await frame();
    expect(runs()).toHaveLength(0);
    expect(draws().length).toBeGreaterThan(0);
    expect(draws().every((d) => (d.tex as { filtered?: unknown }).filtered === undefined)).toBe(true);
  });

  it('runs a scroll every frame with the time since the chain was set', async () => {
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [{ kind: 'scroll', speedX: 100, speedY: 0, loop: true }] }] });
    await frame();
    await frame();
    await frame();
    const r = runs();
    expect(r.length).toBeGreaterThanOrEqual(3);
    expect(r[r.length - 1]!.seconds).toBeGreaterThan(r[0]!.seconds);
  });

  it('hands LUTs and mask pictures to the compositor and filters again when one arrives', async () => {
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [{ kind: 'lut', lut: 'cube-1', amount: 1 }] }] });
    await frame();
    gl.calls.length = 0;
    const data = new Uint8Array(2 * 2 * 2 * 4);
    send({ type: 'filterLut', id: 'cube-1', size: 2, data });
    expect(gl.calls[0]).toEqual({ op: 'lut', id: 'cube-1', size: 2, data });
    await frame();
    expect(runs()).toHaveLength(1);
    const bitmap = new FakeBitmap(100, 100);
    send({ type: 'filterImage', id: 'mask-1', bitmap: bitmap as unknown as ImageBitmap });
    expect(gl.calls.some((c) => c.op === 'image' && c.id === 'mask-1')).toBe(true);
    // The worker owns transferred bitmaps: closed once uploaded.
    expect(bitmap.closed).toBe(true);
    send({ type: 'filterImage', id: 'mask-1', bitmap: null });
    send({ type: 'filterLut', id: 'cube-1', size: 0, data: null });
    expect(gl.calls.filter((c) => (c.op === 'lut' || c.op === 'image') && (c.op === 'lut' ? c.data === null : c.bitmap === null))).toHaveLength(2);
  });

  it('reports a failing chain once and draws the picture as it is', async () => {
    gl.failing = true;
    send({ type: 'sources', sources: [{ id: 'img', feed: 'bitmap', filters: [blur] }] });
    await frame();
    await frame();
    await frame();
    // Tried once for this picture, said once.
    expect(runs()).toHaveLength(1);
    const errors = posted.filter((m) => m.type === 'error');
    expect(errors).toEqual([{ type: 'error', message: '[live] compositor: filters of img: WebGL2: filter blur: no program' }]);
    expect(draws().every((d) => (d.tex as { filtered?: unknown }).filtered === undefined)).toBe(true);
    // The next picture tries again, but says nothing new.
    send({ type: 'sourceBitmap', id: 'img', bitmap: new FakeBitmap(64, 64) as unknown as ImageBitmap, fadeMs: 0 });
    await frame();
    expect(runs()).toHaveLength(2);
    expect(posted.filter((m) => m.type === 'error')).toHaveLength(1);
  });

  it('never filters the test picture of a camera without frames', async () => {
    send({ type: 'sources', sources: [{ id: 'cam', feed: 'video', mirror: false, filters: [blur] }] });
    send({ type: 'scene', sceneId: 's2', layers: { landscape: [layer('cam')] } });
    await frame();
    expect(draws().length).toBeGreaterThan(0);
    expect(runs()).toHaveLength(0);
  });

  it('answers pixel reads of an output region and of a missing preview', async () => {
    send({ type: 'qaPixels', format: 'landscape', points: [[10, 20], [5000, -3]] });
    expect(posted.at(-1)).toEqual({ type: 'qaPixels', format: 'landscape', pixels: [[10, 20, 0, 255], [1279 % 256, 0, 0, 255]] });
    send({ type: 'qaPixels', format: null, points: [[0, 0]] });
    expect(posted.at(-1)).toEqual({ type: 'qaPixels', format: null, pixels: null });
  });
});
