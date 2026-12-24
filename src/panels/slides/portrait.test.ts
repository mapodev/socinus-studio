/**
 * Portrait (9:16) layout for the Live Studio (docs/livestream/PLAN.md §13.5, package S2): every
 * slide kind in all eight themes stays on the 1080×1920 canvas, keeps its text out of the parts
 * TikTok and YouTube Shorts cover (`PLATFORM_ZONES`), sets no text over other text and keeps the
 * main text at or above the theme's smallest step; comparisons stack, closing slides put the QR
 * code below the text. Text widths come from the real font files (`ttfMeasure`).
 */
import { describe, expect, it } from 'vitest';
import { insetRect, PLATFORM_ZONES } from '../../live/scene/snap';
import { verseSlides, type Slide } from './deck';
import { FORMAT_SIZE, layoutKindOf, layoutSlide, PORTRAIT_COVERED, type DrawOp } from './layout';
import { slideTheme, THEME_IDS, type SlideTheme } from './themes';
import { fontFile, ttfMeasure } from './testing/ttfMeasure';
import { ESTHER8_9, LABELS, limitSlides, sampleSlides } from './testing/samples';

const { width: W, height: H } = FORMAT_SIZE['9:16'];
type TextOp = Extract<DrawOp, { t: 'text' }>;
interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Bounding box of a text op with real advance widths (ascent 0.75, descent 0.2 of the size). */
function box(op: TextOp): Box {
  const w = ttfMeasure(op.text, op.font);
  const start = op.align === 'left' ? 0 : op.align === 'right' ? -w : -w / 2;
  const asc = op.font.size * 0.75;
  const desc = op.font.size * 0.2;
  return { left: op.x + start, right: op.x + start + w, top: op.y - asc, bottom: op.y + desc };
}

const texts = (ops: DrawOp[]) => ops.filter((o): o is TextOp => o.t === 'text');

const SAFE = PLATFORM_ZONES.map((z) => ({ id: z.id, rect: insetRect({ w: W, h: H }, z.covered) }));
const fixture = sampleSlides();
const limits = limitSlides();

describe('portrait safe region', () => {
  it('covers the zones of every platform', () => {
    for (const z of PLATFORM_ZONES) {
      expect(PORTRAIT_COVERED.top, z.id).toBeGreaterThanOrEqual(z.covered.top * H);
      expect(PORTRAIT_COVERED.right, z.id).toBeGreaterThanOrEqual(z.covered.right * W);
      expect(PORTRAIT_COVERED.bottom, z.id).toBeGreaterThanOrEqual(z.covered.bottom * H);
      expect(PORTRAIT_COVERED.left, z.id).toBeGreaterThanOrEqual(z.covered.left * W);
    }
  });

  for (const id of THEME_IDS) {
    it(`${id}: the text area lies inside it`, () => {
      const theme = slideTheme(id);
      const p = theme.pad['9:16'];
      expect(p.left).toBeGreaterThanOrEqual(PORTRAIT_COVERED.left + 60);
      expect(W - p.right - theme.band).toBeLessThanOrEqual(W - PORTRAIT_COVERED.right);
      expect(p.top).toBeGreaterThanOrEqual(PORTRAIT_COVERED.top + 40);
      // Room for the footer line between the text area and the covered bottom.
      expect(p.bottom).toBeGreaterThanOrEqual(PORTRAIT_COVERED.bottom + 80);
    });
  }
});

function check(theme: SlideTheme, slide: Slide): void {
  const layout = layoutSlide(slide, '9:16', LABELS, ttfMeasure, theme);
  expect(layout.width).toBe(W);
  expect(layout.height).toBe(H);
  const label = `${theme.id} ${slide.kind} ${slide.id}`;
  for (const op of layout.ops) {
    if (op.t !== 'rect') continue;
    expect(op.x, label).toBeGreaterThanOrEqual(0);
    expect(op.y, label).toBeGreaterThanOrEqual(0);
    expect(op.x + op.w, label).toBeLessThanOrEqual(W + 0.01);
    expect(op.y + op.h, label).toBeLessThanOrEqual(H + 0.01);
  }
  const boxes: { op: TextOp; b: Box }[] = [];
  for (const op of texts(layout.ops)) {
    expect(() => fontFile(op.font), `${label} font`).not.toThrow();
    // Nothing is rotated in portrait (the band's wordmark moves to the footer line).
    expect(op.rotate, `${label} „${op.text}“ rotated`).toBeUndefined();
    const b = box(op);
    const what = `${label} „${op.text}“`;
    for (const z of SAFE) {
      expect(b.left, `${what} left of ${z.id}`).toBeGreaterThanOrEqual(z.rect.x - 0.5);
      expect(b.right, `${what} right of ${z.id}`).toBeLessThanOrEqual(z.rect.x + z.rect.w + 0.5);
      expect(b.top, `${what} above ${z.id}`).toBeGreaterThanOrEqual(z.rect.y - 0.5);
      expect(b.bottom, `${what} below ${z.id}`).toBeLessThanOrEqual(z.rect.y + z.rect.h + 0.5);
    }
    boxes.push({ op, b });
  }
  // No text is set over other text.
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const c = boxes[j]!;
      const overlap = a.b.left < c.b.right - 1 && c.b.left < a.b.right - 1 && a.b.top < c.b.bottom - 1 && c.b.top < a.b.bottom - 1;
      expect(overlap, `${label} „${a.op.text}“ over „${c.op.text}“`).toBe(false);
    }
  }
}

describe('portrait layouts stay on the canvas, out of the platform zones and apart', () => {
  for (const id of THEME_IDS) {
    it(`${id}: every slide kind`, () => {
      for (const slide of fixture) check(slideTheme(id), slide);
    });
    it(`${id}: slides at their limits`, () => {
      for (const slide of limits) check(slideTheme(id), slide);
    });
  }

  it('the wordmark of the band sits in the footer line, the band stays', () => {
    const ops = layoutSlide(fixture[0]!, '9:16', LABELS, ttfMeasure, slideTheme('socinus')).ops;
    const theme = slideTheme('socinus');
    expect(ops).toContainEqual(expect.objectContaining({ t: 'rect', x: W - theme.band, w: theme.band, h: H, color: 'band' }));
    const mark = texts(ops).find((o) => o.text === LABELS.wordmark);
    expect(mark).toMatchObject({ align: 'right', x: W - theme.pad['9:16'].right - theme.band });
    expect(mark!.y).toBeGreaterThan(H - theme.pad['9:16'].bottom);
  });

  it('Socinus colourways lay out like the paper one (dark grounds only add the QR panel)', () => {
    for (const style of ['ink', 'ultramarine', 'carmine'] as const) for (const slide of fixture) check(slideTheme('socinus', style), slide);
  });
});

describe('portrait text sizes', () => {
  it('the fixture covers every slide kind', () => {
    expect(new Set(fixture.map((s) => s.kind))).toEqual(new Set(['title', 'verse', 'quote', 'outline', 'word', 'blank', 'compare', 'section', 'closing']));
  });

  for (const id of THEME_IDS) {
    it(`${id}: no main text below the theme's smallest step`, () => {
      const theme = slideTheme(id);
      for (const slide of fixture) {
        const kind = layoutKindOf(slide);
        if (!kind) continue;
        const smallest = theme.layouts[kind].steps.at(-1) ?? 0;
        const { mainSize } = layoutSlide(slide, '9:16', LABELS, ttfMeasure, theme);
        expect(mainSize, `${slide.kind} ${slide.id}`).toBeGreaterThanOrEqual(smallest);
      }
    });

    it(`${id}: the longest verse, split as the theme splits it, fits at a step of its table`, () => {
      const theme = slideTheme(id);
      for (const slide of verseSlides({ ...ESTHER8_9, maxChars: theme.maxVerseChars })) {
        const { mainSize } = layoutSlide(slide, '9:16', LABELS, ttfMeasure, theme);
        expect(theme.layouts.verseRef.steps, `${slide.text.length} chars`).toContain(mainSize);
      }
    });
  }
});

describe('portrait arrangement', () => {
  const compare = fixture.find((s) => s.kind === 'compare')!;
  const closing = fixture.find((s) => s.kind === 'closing' && s.url)!;

  for (const id of THEME_IDS) {
    it(`${id}: comparisons stack their editions`, () => {
      const ops = texts(layoutSlide(compare, '9:16', LABELS, ttfMeasure, slideTheme(id)).ops);
      const labels = ops.filter((o) => o.font.family === 'small');
      expect(labels).toHaveLength(3);
      expect(new Set(labels.map((o) => o.x)).size).toBe(1);
      expect(labels[0]!.y).toBeLessThan(labels[1]!.y);
      expect(labels[1]!.y).toBeLessThan(labels[2]!.y);
    });

    it(`${id}: closing slides put the QR code below the text`, () => {
      const theme = slideTheme(id);
      const ops = layoutSlide(closing, '9:16', LABELS, ttfMeasure, theme).ops;
      // QR modules: runs one module high in the dark colour of the code.
      const dark = theme.tone === 'dark' ? 'ground' : 'text';
      const qr = ops.filter((o): o is Extract<DrawOp, { t: 'rect' }> => o.t === 'rect' && o.color === dark && o.h < 20);
      expect(qr.length).toBeGreaterThan(20);
      const top = Math.min(...qr.map((o) => o.y));
      const bottom = Math.max(...qr.map((o) => o.y + o.h));
      expect(bottom - top).toBeGreaterThan(200);
      const caption = texts(ops).find((o) => o.text.startsWith('socinianism.com'))!;
      expect(caption.y).toBeGreaterThan(bottom);
      const above = texts(ops).filter((o) => o !== caption && o.text !== LABELS.wordmark);
      expect(Math.max(...above.map((o) => box(o).bottom))).toBeLessThan(top);
    });
  }

  it('long sources and headings wrap instead of being cut', () => {
    const title = limits.find((s) => s.kind === 'title')!;
    const quote = limits.find((s) => s.kind === 'quote')!;
    const outline = limits.find((s) => s.kind === 'outline')!;
    for (const id of THEME_IDS) {
      const theme = slideTheme(id);
      for (const slide of [title, quote, outline]) {
        const ops = texts(layoutSlide(slide, '9:16', LABELS, ttfMeasure, theme).ops);
        expect(ops.some((o) => o.text.endsWith('…')), `${id} ${slide.kind}`).toBe(false);
      }
    }
  });
});
