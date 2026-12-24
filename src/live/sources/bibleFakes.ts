/**
 * Test doubles of the Bible layers (package E): a 2D context that records its drawing calls (text
 * is half its font size wide per character, like D's `testFakes.ts`, plus the path calls the cards
 * and the lower third use), canvases that hand out recorded bitmaps, and chapters of a small
 * fake Bible. Used by the `*.test.ts(x)` files of package E only.
 */
import type { VerseRow, VersionInfo } from '../../ipc/api';
import type { LayerDeps } from './verse';

export interface DrawCall {
  op: string;
  args: unknown[];
  fillStyle: unknown;
  strokeStyle: unknown;
  font: string;
}

const pxOf = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);

export function fakeCtx() {
  const calls: DrawCall[] = [];
  const ctx: Record<string, unknown> & { font: string; fillStyle: unknown; strokeStyle: unknown } = {
    font: '10px sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    textAlign: 'start',
    textBaseline: 'alphabetic',
    direction: 'ltr',
    globalAlpha: 1,
  };
  ctx.measureText = (t: string) => ({ width: Array.from(t).length * pxOf(ctx.font) * 0.5 });
  for (const op of ['fillRect', 'clearRect', 'fillText', 'strokeText', 'save', 'restore', 'translate', 'rotate', 'beginPath', 'roundRect', 'fill', 'arc', 'stroke']) {
    ctx[op] = (...args: unknown[]) => void calls.push({ op, args, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, font: ctx.font });
  }
  return { ctx, calls };
}

export interface FakeLayerBitmap {
  width: number;
  height: number;
  calls: DrawCall[];
  closed: boolean;
  close: () => void;
}

/** Painter services whose canvases record what was drawn; every transferred bitmap is in `bitmaps`. */
export function fakeLayerDeps(fontsReady: () => Promise<void> = () => Promise.resolve()) {
  const bitmaps: FakeLayerBitmap[] = [];
  const deps: LayerDeps = {
    canvas: (w, h) => {
      const { ctx, calls } = fakeCtx();
      return {
        width: w,
        height: h,
        getContext: () => ctx,
        transferToImageBitmap: () => {
          const b: FakeLayerBitmap = { width: w, height: h, calls: [...calls], closed: false, close: () => void (b.closed = true) };
          bitmaps.push(b);
          return b;
        },
      } as unknown as OffscreenCanvas;
    },
    fontsReady,
  };
  return { deps, bitmaps };
}

export const EDITIONS: VersionInfo[] = [
  { code: 'LUT1912', lang: 'de', title: 'Lutherbibel 1912', license: 'PD', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
  { code: 'KJV', lang: 'en', title: 'King James Version', license: 'PD', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
  { code: 'U_NIV', lang: 'en', title: 'Imported', license: '?', attribution: '', protected: false, testaments: ['NT'], module: true, short: 'NIV' },
];

/** A verse long enough to be split into two pages (`MAX_SLIDE_CHARS` is 280). */
export const LONG_VERSE = 'Denn Gott hat seinen Sohn nicht gesandt in die Welt, daß er die Welt richte, sondern daß die Welt durch ihn selig werde, und so weiter und so fort, damit der Vers lang genug wird, um geteilt zu werden, weil er mehr als zweihundertachtzig Zeichen hat und deshalb auf zwei Seiten verteilt werden muss.';

/** Chapters of the fake Bible: John 2–4 (3,17 long), Revelation 22; every other chapter is empty. */
export function fakeChapter(version: string, book: number, chapter: number): VerseRow[] {
  const counts: Record<string, number> = { '43:2': 25, '43:3': 36, '43:4': 54, '66:22': 21 };
  const n = counts[`${book}:${chapter}`] ?? 0;
  return Array.from({ length: n }, (_, i) => {
    const verse = i + 1;
    const text = book === 43 && chapter === 3 && verse === 17 ? LONG_VERSE : `${version} ${book}:${chapter}:${verse}`;
    return { book, chapter, verse, canonId: book * 1_000_000 + chapter * 1000 + verse, text, tokensJson: '' };
  });
}
