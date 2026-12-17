import { describe, expect, it } from 'vitest';
import { FORMAT_SIZE, layoutSlide } from './layout';
import { deckPdfDocument, pdfOps, type SlidesPdfDoc } from './pdf';
import { encodeQr } from './qr';
import { deckFromRange } from './generators';
import { slideTheme, THEME_IDS } from './themes';
import { ttfMeasure } from './testing/ttfMeasure';
import { ctx, JOHN3_LUT, LABELS, sampleSlides } from './testing/samples';

describe('PDF drawing operations', () => {
  it('resolve colours to hex, angles to degrees and keep text as text', () => {
    const theme = slideTheme('tanne');
    const slides = sampleSlides();
    const ops = pdfOps(layoutSlide(slides[0]!, '16:9', LABELS, ttfMeasure, theme).ops, theme);
    expect(ops[0]).toEqual({ t: 'r', x: 0, y: 0, w: 1920, h: 1080, c: theme.colors.ground });
    for (const op of ops) {
      expect(op.c).toMatch(/^#[0-9A-Fa-f]{6}$/);
      if (op.t === 't') {
        expect(['display', 'text', 'small', 'hebrew']).toContain(op.f);
        expect(op.rot % 90).toBe(0);
      }
    }
    const socinus = slideTheme('socinus');
    const band = pdfOps(layoutSlide(slides[2]!, '16:9', LABELS, ttfMeasure, socinus).ops, socinus);
    expect(band.some((o) => o.t === 't' && o.rot === -90 && o.s === 'Socinus Studio')).toBe(true);
    const word = pdfOps(layoutSlide(slides[9]!, '16:9', LABELS, ttfMeasure, socinus).ops, socinus);
    expect(word.some((o) => o.t === 't' && o.rtl && o.f === 'hebrew' && o.s === 'אָהַב')).toBe(true);
  });

  /**
   * John 3:16–21 as generated deck in every theme (plus 4:3 and handouts in both formats), shared
   * with the Rust test `pdf::slides::tests::john3_in_every_theme`, which typesets each document and
   * checks pages, page size and embedded fonts.
   */
  it('John 3:16–21 in every theme', async () => {
    const docs: { theme: string; doc: SlidesPdfDoc }[] = [];
    const add = (id: (typeof THEME_IDS)[number], format: '16:9' | '4:3', handout: 0 | 2 | 4 | 6) => {
      const theme = slideTheme(id);
      const slides = deckFromRange(JOHN3_LUT, [{ sourceCanon: 43003016, targetFrom: 45005008, targetTo: 45005008 }], ctx(theme.maxVerseChars));
      const doc = deckPdfDocument(slides, { title: 'Johannes 3,16–21', lang: 'de', format, handout, theme, labels: LABELS }, (s) =>
        layoutSlide(s, format, LABELS, ttfMeasure, theme),
      );
      expect(doc.slides).toHaveLength(slides.length);
      const { width, height } = FORMAT_SIZE[format];
      for (const s of doc.slides)
        for (const op of s.ops) {
          expect(op.x).toBeGreaterThanOrEqual(0);
          expect(op.x).toBeLessThanOrEqual(width);
          expect(op.y).toBeGreaterThanOrEqual(0);
          expect(op.y).toBeLessThanOrEqual(height);
        }
      docs.push({ theme: `${id} ${format}${handout ? ` handout ${handout}` : ''}`, doc });
    };
    for (const id of THEME_IDS) add(id, '16:9', 0);
    add('socinus', '4:3', 0);
    add('pergament', '16:9', 2);
    add('nacht', '4:3', 4);
    add('minimal', '16:9', 6);
    add('kontrast', '4:3', 2);
    add('tanne', '4:3', 6);
    const text = docs.flatMap((d) => d.doc.slides.flatMap((s) => s.ops.flatMap((o) => (o.t === 't' ? [o.s] : [])))).join(' ');
    expect(text).toContain('Also hat Gott die Welt');
    await expect(`${docs.map((d) => JSON.stringify(d)).join('\n')}\n`).toMatchFileSnapshot('../../../src-tauri/src/pdf/fixtures/slides-john3.jsonl');
  });
});

describe('QR codes', () => {
  it('encodes links with finder patterns and the right version', () => {
    const qr = encodeQr('https://socinianism.com/')!;
    expect(qr.length).toBe(25); // version 2: 24 bytes, level M
    const finder = (r: number, c: number) => [0, 6].every((d) => qr[r + d]![c] && qr[r]![c + d]) && qr[r + 3]![c + 3] && !qr[r + 1]![c + 1];
    expect(finder(0, 0)).toBe(true);
    expect(finder(0, qr.length - 7)).toBe(true);
    expect(finder(qr.length - 7, 0)).toBe(true);
    expect(encodeQr(`https://socinianism.com/${'a'.repeat(120)}`)!.length).toBeGreaterThanOrEqual(45); // version ≥ 7
    expect(encodeQr('x'.repeat(400))).toBeNull();
  });
});
