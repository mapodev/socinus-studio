import { describe, expect, it } from 'vitest';
import { SLIDE_FORMATS, SLIDE_STYLES, type Slide } from './deck';
import { FORMAT_SIZE, layoutKindOf, layoutSlide, type DrawOp } from './layout';
import { COLOR_ROLES, contrast, FONT_WEIGHTS, LAYOUT_FORMATS, LAYOUT_KINDS, slideTheme, THEME_IDS, isThemeId } from './themes';
import { fontFile, ttfMeasure } from './testing/ttfMeasure';
import { LABELS, sampleSlides } from './testing/samples';

const HEX = /^#[0-9A-Fa-f]{6}$/;

describe('theme tokens', () => {
  it('has eight themes including the Socinus share-card look', () => {
    expect(THEME_IDS).toHaveLength(8);
    expect(THEME_IDS).toEqual(['socinus', 'pergament', 'nacht', 'minimal', 'schiefer', 'tanne', 'kontrast', 'manuskript']);
    expect(isThemeId('nacht')).toBe(true);
    expect(isThemeId('comic')).toBe(false);
  });

  for (const id of THEME_IDS) {
    const theme = slideTheme(id);
    it(`${id}: every layout has complete tokens with fonts that exist`, () => {
      expect(theme.id).toBe(id);
      for (const kind of LAYOUT_KINDS) {
        const t = theme.layouts[kind];
        expect(t, kind).toBeDefined();
        expect(FONT_WEIGHTS[t.main.family], `${kind} family`).toContain(t.main.weight);
        expect(() => fontFile(t.main), `${kind} font file`).not.toThrow();
        expect(t.steps.length, `${kind} steps`).toBeGreaterThan(2);
        expect([...t.steps].sort((a, b) => b - a), `${kind} steps descending`).toEqual([...t.steps]);
        expect(['left', 'center']).toContain(t.align);
        expect(COLOR_ROLES).toContain(t.color);
      }
      for (const f of LAYOUT_FORMATS) {
        const p = theme.pad[f];
        expect(p.left + p.right).toBeLessThan(FORMAT_SIZE[f].width / 2);
        expect(p.top + p.bottom).toBeLessThan(FORMAT_SIZE[f].height / 2);
      }
      expect(theme.maxVerseChars).toBeGreaterThanOrEqual(140);
      expect(theme.maxVerseChars).toBeLessThanOrEqual(320);
    });

    it(`${id}: colours are complete and readable`, () => {
      const styles = id === 'socinus' ? SLIDE_STYLES : (['paper'] as const);
      for (const style of styles) {
        const c = slideTheme(id, style).colors;
        for (const role of COLOR_ROLES) expect(c[role], `${style} ${role}`).toMatch(HEX);
        expect(contrast(c.text, c.ground), `${style} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(c.rubric, c.ground), `${style} rubric`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.secondary, c.ground), `${style} secondary`).toBeGreaterThanOrEqual(4.5);
        if (slideTheme(id, style).chrome === 'band') expect(contrast(c.onBand, c.band), `${style} band`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

/** Bounding box of a text op with real font metrics (rotation by multiples of 90°). */
function box(op: Extract<DrawOp, { t: 'text' }>): { left: number; right: number; top: number; bottom: number } {
  const w = ttfMeasure(op.text, op.font);
  const start = op.align === 'left' ? 0 : op.align === 'right' ? -w : -w / 2;
  const asc = op.font.size * 0.75;
  const desc = op.font.size * 0.2;
  const rot = Math.round(((op.rotate ?? 0) / (Math.PI / 2)) % 4);
  if (rot === 0) return { left: op.x + start, right: op.x + start + w, top: op.y - asc, bottom: op.y + desc };
  // -90°: the text runs upwards from (x, y).
  if (rot === -1 || rot === 3) return { left: op.x - asc, right: op.x + desc, top: op.y - start - w, bottom: op.y - start };
  return { left: op.x - desc, right: op.x + asc, top: op.y + start, bottom: op.y + start + w };
}

describe('layouts in every theme stay on the slide', () => {
  const slides = sampleSlides();
  for (const id of THEME_IDS) {
    for (const format of SLIDE_FORMATS) {
      it(`${id} ${format}`, () => {
        const theme = slideTheme(id);
        const { width: W, height: H } = FORMAT_SIZE[format];
        for (const slide of slides) {
          const layout = layoutSlide(slide, format, LABELS, ttfMeasure, theme);
          expect(layout.width).toBe(W);
          const label = `${slide.kind} ${slide.id}`;
          for (const op of layout.ops) {
            if (op.t === 'rect') {
              expect(op.x, label).toBeGreaterThanOrEqual(0);
              expect(op.y, label).toBeGreaterThanOrEqual(0);
              expect(op.x + op.w, label).toBeLessThanOrEqual(W + 0.01);
              expect(op.y + op.h, label).toBeLessThanOrEqual(H + 0.01);
              continue;
            }
            expect(() => fontFile(op.font), `${label} font`).not.toThrow();
            const b = box(op);
            expect(b.left, `${label} „${op.text}“ left`).toBeGreaterThanOrEqual(-0.5);
            expect(b.right, `${label} „${op.text}“ right`).toBeLessThanOrEqual(W + 0.5);
            expect(b.top, `${label} „${op.text}“ top`).toBeGreaterThanOrEqual(-0.5);
            expect(b.bottom, `${label} „${op.text}“ bottom`).toBeLessThanOrEqual(H + 0.5);
          }
          if (slide.kind !== 'blank') expect(layout.mainSize, label).toBeGreaterThan(0);
        }
      });
    }
  }

  it('maps every slide kind to a layout (verse with reference for short passages)', () => {
    const kinds = new Set(sampleSlides().map((s: Slide) => layoutKindOf(s)).filter(Boolean));
    for (const k of LAYOUT_KINDS) expect(kinds, k).toContain(k);
  });

  it('switching the theme changes colours and type, not the slide', () => {
    const verse = sampleSlides()[2]!;
    const a = layoutSlide(verse, '16:9', LABELS, ttfMeasure, slideTheme('socinus'));
    const b = layoutSlide(verse, '16:9', LABELS, ttfMeasure, slideTheme('kontrast'));
    const text = (ops: DrawOp[]) => ops.flatMap((o) => (o.t === 'text' ? [o.text] : [])).join(' ');
    expect(text(a.ops)).toContain('Also hat Gott');
    expect(text(b.ops)).toContain('Also hat Gott');
    expect(a.mainSize).not.toBe(b.mainSize);
  });
});
