/**
 * Test doubles of the painters' browser services (`PaintDeps`): a recording 2D canvas whose text is
 * half its font size wide per character, bitmaps that remember their size and closing, and a
 * decoder that answers when the test says so. Used by the `sources/*.test.ts` files only.
 */
import type { LiveMediaItem } from '../../ipc/api';
import type { PaintDeps, PaintEnv } from './paint';

export interface FakeBitmap {
  width: number;
  height: number;
  /** What the canvas or decoder made it from. */
  tag: string;
  closed: boolean;
  close: () => void;
}

export function fakeBitmap(width: number, height: number, tag = ''): FakeBitmap {
  const b: FakeBitmap = { width, height, tag, closed: false, close: () => void (b.closed = true) };
  return b;
}

export interface Call {
  op: string;
  args: unknown[];
  /** Style state when the call was made. */
  font: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  shadowColor: string;
  textAlign: string;
}

const pxOf = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);

/** A 2D context that records its drawing calls; text is 0.5 × font size wide per character. */
export function fakeContext() {
  const calls: Call[] = [];
  const ctx = {
    calls,
    font: '10px sans-serif',
    fillStyle: '#000' as unknown,
    strokeStyle: '#000' as unknown,
    lineWidth: 1,
    lineJoin: 'miter',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingQuality: 'low',
    measureText: (t: string) => ({ width: Array.from(t).length * pxOf(ctx.font) * 0.5 }),
    createLinearGradient: (...args: number[]) => gradient('linear', args),
    createRadialGradient: (...args: number[]) => gradient('radial', args),
  };
  const record =
    (op: string) =>
    (...args: unknown[]) =>
      void calls.push({ op, args, font: ctx.font, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, shadowColor: ctx.shadowColor, textAlign: ctx.textAlign });
  const gradient = (kind: string, args: number[]) => {
    const g = { kind, args, stops: [] as [number, string][], addColorStop: (at: number, c: string) => void g.stops.push([at, c]) };
    record(`${kind}Gradient`)(...args);
    return g;
  };
  for (const op of ['fillRect', 'clearRect', 'fillText', 'strokeText', 'setTransform', 'drawImage']) (ctx as Record<string, unknown>)[op] = record(op);
  return ctx;
}

export type FakeContext = ReturnType<typeof fakeContext>;

export interface FakeCanvas {
  width: number;
  height: number;
  ctx: FakeContext;
  getContext: () => FakeContext;
  transferToImageBitmap: () => FakeBitmap;
}

/** Canvases made by the fake `PaintDeps.canvas`, newest last; every transfer is in `bitmaps`. */
export function fakeCanvases() {
  const canvases: FakeCanvas[] = [];
  const bitmaps: FakeBitmap[] = [];
  const make = (w: number, h: number): FakeCanvas => {
    const ctx = fakeContext();
    const c: FakeCanvas = {
      width: w,
      height: h,
      ctx,
      getContext: () => ctx,
      transferToImageBitmap: () => {
        const b = fakeBitmap(c.width, c.height, 'canvas');
        bitmaps.push(b);
        return b;
      },
    };
    canvases.push(c);
    return c;
  };
  return { canvases, bitmaps, make };
}

/** A decoder whose answers the test releases (`resolveAll`) or that fails for listed ids. */
export function fakeDecoder() {
  const pending: { item: LiveMediaItem; maxSide: number; resolve: (b: FakeBitmap) => void; reject: (e: unknown) => void }[] = [];
  const decoded: FakeBitmap[] = [];
  const failing = new Set<string>();
  const decode = (item: LiveMediaItem, maxSide: number) =>
    new Promise<ImageBitmap>((resolve, reject) => {
      if (failing.has(item.id)) return reject(new Error('broken picture'));
      pending.push({ item, maxSide, resolve: resolve as unknown as (b: FakeBitmap) => void, reject });
    });
  /** Answers every waiting decode with a bitmap tagged with its media id. */
  const resolveAll = () => {
    for (const p of pending.splice(0)) {
      const b = fakeBitmap(Math.min(p.maxSide, p.item.width ?? 100), 100, p.item.id);
      decoded.push(b);
      p.resolve(b);
    }
  };
  return { decode, pending, decoded, failing, resolveAll };
}

export function deps(patch: Partial<PaintDeps> = {}): PaintDeps {
  const c = fakeCanvases();
  return {
    canvas: c.make as unknown as PaintDeps['canvas'],
    decode: () => Promise.reject(new Error('no decoder')),
    fontReady: () => Promise.resolve(),
    family: (f) => `font-${f}`,
    now: () => 0,
    random: () => 0.5,
    ...patch,
  };
}

export function picture(id: string, patch: Partial<LiveMediaItem> = {}): LiveMediaItem {
  return { id, kind: 'image', format: 'png', name: `${id}.png`, bytes: 1000, width: 1920, height: 1080, durationMs: null, addedAt: 1, thumb: 'jpg', ...patch };
}

export function env(patch: Partial<PaintEnv> = {}): PaintEnv {
  return { box: { w: 1280, h: 720 }, scale: 1, maxSide: 1920, fps: 30, onAir: true, inProgram: true, starts: 0, media: new Map(), ...patch };
}

/** Lets pending promise callbacks run. */
export async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}
