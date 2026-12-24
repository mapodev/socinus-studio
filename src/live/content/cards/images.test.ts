/**
 * Pictures of the reference cards (package S7, QA2 Live #5): decoded no larger than the largest
 * canvas, at most `MAX_PICTURES` kept, and never one the card on air paints.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeBitmap {
  width: number;
  height: number;
  closed: boolean;
  close: () => void;
}

const made: FakeBitmap[] = [];
const bitmap = (width: number, height: number): FakeBitmap => {
  const b: FakeBitmap = { width, height, closed: false, close: () => void (b.closed = true) };
  made.push(b);
  return b;
};

/** `/big/<w>x<h>` decodes at that size; the second call (with resize options) at the size asked for. */
beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => ({ ok: true, blob: async () => ({ url }) }));
  vi.stubGlobal('createImageBitmap', async (source: { url?: string }, options?: { resizeWidth?: number; resizeHeight?: number }) => {
    if (options?.resizeWidth && options.resizeHeight) return bitmap(options.resizeWidth, options.resizeHeight);
    const m = /(\d+)x(\d+)/.exec(source.url ?? '');
    return m ? bitmap(Number(m[1]), Number(m[2])) : bitmap(800, 600);
  });
});

const { holdPictures, loadPicture, MAX_PICTURE_SIDE, MAX_PICTURES, pictureOf } = await import('./images');

let n = 0;
/** Loads `count` new pictures nobody holds. */
async function loadOthers(count: number) {
  for (let i = 0; i < count; i++) await loadPicture(`/other/${n++}.jpg`);
}

beforeEach(() => {
  holdPictures([]);
  made.length = 0;
});

describe('card pictures', () => {
  it('decodes a large picture at most MAX_PICTURE_SIDE on its longer side, aspect kept, and closes the full one', async () => {
    const big = (await loadPicture('/big/6000x4000.jpg'))!;
    expect(big).toMatchObject({ width: MAX_PICTURE_SIDE, height: 1280 });
    expect(made[0]).toMatchObject({ width: 6000, height: 4000, closed: true });
    const tall = (await loadPicture('/big/3000x5000.jpg'))!;
    expect(tall).toMatchObject({ width: 1152, height: MAX_PICTURE_SIDE });
    // Not larger than a canvas: decoded once, as it is.
    made.length = 0;
    const portrait = (await loadPicture('/big/540x720.jpg'))!;
    expect(portrait).toMatchObject({ width: 540, height: 720, closed: false });
    expect(made).toHaveLength(1);
  });

  it('never closes a picture the card on air holds; released, it is closed like any other', async () => {
    const url = '/held/1600x900.jpg';
    const onAir = (await loadPicture(url))!;
    holdPictures([url, 'a caption that is no picture']);
    await loadOthers(MAX_PICTURES * 2);
    expect(pictureOf(url)).toBe(onAir);
    expect((onAir as unknown as FakeBitmap).closed).toBe(false);
    holdPictures([]);
    await loadOthers(MAX_PICTURES);
    expect(pictureOf(url)).toBeNull();
    expect((onAir as unknown as FakeBitmap).closed).toBe(true);
  });

  it('keeps at most MAX_PICTURES, closing the one used longest ago', async () => {
    const first = (await loadPicture('/keep/first.jpg'))!;
    await loadOthers(MAX_PICTURES - 1);
    expect(pictureOf('/keep/first.jpg')).toBe(first);
    // Used again: the next eviction takes another one.
    await loadPicture('/keep/first.jpg');
    await loadOthers(1);
    expect(pictureOf('/keep/first.jpg')).toBe(first);
    await loadOthers(MAX_PICTURES);
    expect((first as unknown as FakeBitmap).closed).toBe(true);
  });
});
