import { describe, expect, it } from 'vitest';
import { palettes } from '../../theme/colors';
import { fitText, FORMAT_SIZE, layoutSlide, MAIN_STEPS, SLIDE_COLORS, wrapText, type DrawOp, type Measure } from './layout';
import type { Slide } from './deck';

/** Monospace stand-in: every character half an em wide. */
const measure: Measure = (text, font) => text.length * font.size * 0.5;
const LABELS = { wordmark: 'Socinus Studio', wordStudy: 'Wortstudie', quotePending: '…' };

function texts(ops: DrawOp[]) {
  return ops.filter((o): o is Extract<DrawOp, { t: 'text' }> => o.t === 'text');
}

describe('wrap and fit', () => {
  it('wraps greedily and keeps explicit breaks', () => {
    const font = { family: 'text' as const, weight: 400, size: 10 };
    expect(wrapText('aa bb cc', 25, font, measure)).toEqual(['aa bb', 'cc']);
    expect(wrapText('aa\nbb', 1000, font, measure)).toEqual(['aa', 'bb']);
  });

  it('takes the largest step that fits and goes below the table for long text', () => {
    const short = fitText('Gott ist Liebe', 1500, 700, MAIN_STEPS, { family: 'display', weight: 600 }, measure);
    expect(short.font.size).toBe(MAIN_STEPS[0]);
    const long = fitText('Wort '.repeat(400), 1500, 700, MAIN_STEPS, { family: 'display', weight: 600 }, measure);
    expect(long.font.size).toBeLessThan(MAIN_STEPS.at(-1) ?? 0);
    expect(long.height).toBeLessThanOrEqual(700);
  });
});

describe('layoutSlide', () => {
  const verse: Slide = {
    id: 'v',
    kind: 'verse',
    notes: '',
    text: 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen.',
    reference: 'Rö 8,28',
    edition: 'Lutherbibel 1912',
    verseLabel: '28',
    source: { version: 'LUT1912', canonIds: [45008028], book: 45, chapter: 8, verse: 28 },
    part: null,
    protected: false,
  };

  it('keeps all text inside the slide and left of the band', () => {
    for (const format of ['16:9', '4:3'] as const) {
      const { width, height } = FORMAT_SIZE[format];
      const l = layoutSlide(verse, format, LABELS, measure);
      for (const op of texts(l.ops)) {
        if (op.rotate) continue;
        const w = measure(op.text, op.font);
        const left = op.align === 'right' ? op.x - w : op.x;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left + w).toBeLessThanOrEqual(width - 64);
        expect(op.y).toBeLessThanOrEqual(height);
        expect(op.y - op.font.size).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('draws ground, band, verse number, rubric rule and the source', () => {
    const l = layoutSlide(verse, '16:9', LABELS, measure);
    expect(l.ops[0]).toMatchObject({ t: 'rect', x: 0, y: 0, w: 1920, h: 1080, color: 'ground' });
    expect(l.ops[1]).toMatchObject({ t: 'rect', color: 'band' });
    const t = texts(l.ops);
    expect(t.find((o) => o.text === '28')).toMatchObject({ color: 'rubric', align: 'right' });
    expect(t.find((o) => o.text === 'Rö 8,28')).toMatchObject({ color: 'rubric' });
    expect(t.find((o) => o.text === 'Lutherbibel 1912')).toMatchObject({ color: 'secondary' });
    expect(t.find((o) => o.text === 'Socinus Studio')?.rotate).toBeCloseTo(-Math.PI / 2);
    expect(l.ops.filter((o) => o.t === 'rect' && o.color === 'rubric')).toHaveLength(1);
  });

  it('shrinks long text and marks split parts', () => {
    const short = layoutSlide(verse, '16:9', LABELS, measure).mainSize;
    const long = layoutSlide({ ...verse, text: verse.text.repeat(4), part: { index: 2, count: 2 } }, '16:9', LABELS, measure);
    expect(long.mainSize).toBeLessThan(short);
    expect(texts(long.ops).some((o) => o.text === 'Rö 8,28 · 2/2')).toBe(true);
    expect(texts(long.ops).some((o) => o.text === '28')).toBe(false);
  });

  it('dims the other items of an outline slide', () => {
    const l = layoutSlide({ id: 'o', kind: 'outline', notes: '', title: 'Gliederung', items: ['Eins', 'Zwei'], active: 1 }, '16:9', LABELS, measure);
    const t = texts(l.ops);
    expect(t.find((o) => o.text === 'GLIEDERUNG')?.color).toBe('rubric');
    expect(t.find((o) => o.text === 'Eins')?.color).toBe('secondary');
    expect(t.find((o) => o.text === 'Zwei')?.color).toBe('text');
  });

  it('sets a Hebrew lemma right to left in Noto Sans Hebrew', () => {
    const l = layoutSlide(
      { id: 'w', kind: 'word', notes: '', lemma: 'אָהַב', hebrew: true, translit: 'ʾāhab', strong: 'H157', gloss: 'lieben', meaning: 'lieben, gern haben', reference: '5. Mose 6,5' },
      '16:9',
      LABELS,
      measure,
    );
    const lemma = texts(l.ops).find((o) => o.text === 'אָהַב');
    expect(lemma).toMatchObject({ rtl: true, align: 'right' });
    expect(lemma?.font.family).toBe('hebrew');
    expect(texts(l.ops).find((o) => o.text === 'H157')?.color).toBe('rubric');
  });

  it('uses only palette colours', () => {
    const all = new Set<string>([...Object.values(palettes.light), ...Object.values(palettes.dark), ...Object.values(palettes.black)]);
    for (const style of Object.values(SLIDE_COLORS)) for (const c of Object.values(style)) expect(all.has(c)).toBe(true);
  });
});
