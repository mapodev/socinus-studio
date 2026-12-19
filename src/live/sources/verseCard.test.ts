/** Full-screen verse and quiz cards, and the lower third in a layer's box (package E). */
import { describe, expect, it } from 'vitest';
import { cardColors } from '../../share/cardTheme';
import { SLIDE_COLORS } from '../../panels/slides/themes';
import type { Measure } from '../../panels/slides/layout';
import { drawLowerThird, layoutLowerThird, lowerThirdBox, MAX_NARROW_LINES, MAX_TEXT_LINES, maxTextLines, SAFE_MARGIN } from '../overlay';
import { fakeCtx } from './bibleFakes';
import { BRAND, cardFormatFor, cardFrame, drawQuizCard, drawVerseCard } from './verseCard';

const measure: Measure = (text, font) => text.length * font.size * 0.5;
const card = { text: 'Also hat Gott die Welt geliebt, daß er seinen eingeborenen Sohn gab.', reference: 'Joh 3,16', edition: 'Lutherbibel 1912' };
const texts = (calls: ReturnType<typeof fakeCtx>['calls']) => calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
/** All painted text without spaces (letter-spaced text is painted glyph by glyph). */
const flat = (calls: ReturnType<typeof fakeCtx>['calls']) => texts(calls).join('').replace(/\s+/g, '');

describe('lower third in a layer box', () => {
  it('keeps type at the frame scale in a smaller box and fills the box from the bottom', () => {
    const frame = layoutLowerThird(card, 1920, 1080, measure);
    const inBox = layoutLowerThird(card, 1728, 300, measure, { unit: 1 });
    const size = (l: typeof frame) => l.lines.find((x) => x.color === 'text')!.font.size;
    expect(size(inBox)).toBe(size(frame));
    const m = Math.round(300 * SAFE_MARGIN);
    expect(inBox.band.y + inBox.band.h).toBe(300 - m);
    expect(inBox.band.y).toBeGreaterThanOrEqual(m);
  });

  it('shrinks the type in a box too low for three lines at full size', () => {
    const roomy = layoutLowerThird({ ...card, text: card.text.repeat(3) }, 1728, 400, measure, { unit: 1 });
    const flat = layoutLowerThird({ ...card, text: card.text.repeat(3) }, 1728, 150, measure, { unit: 1 });
    const size = (l: typeof roomy) => l.lines.find((x) => x.color === 'text')!.font.size;
    expect(size(flat)).toBeLessThan(size(roomy));
    expect(flat.band.h).toBeLessThanOrEqual(150 - 2 * Math.round(150 * SAFE_MARGIN));
  });

  it('a new lower-third box holds three lines at the largest size', () => {
    const box = lowerThirdBox({ w: 1920, h: 1080 });
    const px = { w: box.w * 1920, h: box.h * 1080 };
    const l = layoutLowerThird({ ...card, text: 'Wort '.repeat(40).trim() }, px.w, px.h, measure, { unit: 1 });
    expect(l.lines.filter((x) => x.color === 'text')).toHaveLength(3);
    expect(l.lines.find((x) => x.color === 'text')!.font.size).toBe(46);
    // Portrait canvas: title-safe on the left, clear of the vertical-video apps' buttons on the
    // right and their captions at the bottom (`content/safe.ts`), taller for the narrower band.
    const tall = lowerThirdBox({ w: 1080, h: 1920 });
    expect(tall.x).toBeCloseTo(54 / 1080);
    expect((tall.x + tall.w) * 1080).toBeCloseTo(1080 - 162);
    expect(tall.y + tall.h).toBeCloseTo(1 - 500 / 1920);
    expect(tall.h * 1920).toBeGreaterThan(box.h * 1080 * 1.4);
  });

  it('gives a narrow 9:16 band more lines, so a long part keeps a readable size and is not cut', () => {
    expect(maxTextLines(1812, 1)).toBe(MAX_TEXT_LINES);
    expect(maxTextLines(1400, 1)).toBe(4);
    expect(maxTextLines(972, 1)).toBe(MAX_NARROW_LINES);
    expect(maxTextLines(300, 1)).toBe(MAX_NARROW_LINES);
    const part = 'Da wurden berufen des Königs Schreiber zu der Zeit im dritten Monat, das ist der Monat Sivan, am dreiundzwanzigsten Tage, und wurde geschrieben, wie Mardochai gebot, an die Juden und an die Fürsten, Landpfleger und Hauptleute in den Landen von Indien bis an das Mohrenland,';
    const box = lowerThirdBox({ w: 1080, h: 1920 });
    const l = layoutLowerThird({ ...card, text: part }, box.w * 1080, box.h * 1920, measure, { unit: 1 });
    const lines = l.lines.filter((x) => x.color === 'text');
    expect(lines.map((x) => x.text).join(' ')).toBe(part);
    // The band keeps clear of the apps' buttons on the right, so one of the longest parts takes
    // the second-smallest step (31 px at 1080 wide).
    expect(lines[0]!.font.size).toBeGreaterThanOrEqual(31);
  });

  it('paints in the chosen share-card colours', () => {
    const { ctx, calls } = fakeCtx();
    drawLowerThird(ctx as never, card, 1728, 300, { style: 'paper', unit: 1 });
    expect(calls.find((c) => c.op === 'fill')!.fillStyle).toBe(SLIDE_COLORS.paper.ground);
    expect(calls.find((c) => c.op === 'fillText' && c.args[0] === 'Joh 3,16')!.fillStyle).toBe(SLIDE_COLORS.paper.rubric);
    expect(texts(calls)).toContain('Lutherbibel 1912');
  });
});

describe('verse card', () => {
  it('picks the share format nearest to the box', () => {
    expect(cardFormatFor({ w: 1920, h: 1080 })).toBe('landscape');
    expect(cardFormatFor({ w: 1080, h: 1920 })).toBe('story');
    expect(cardFormatFor({ w: 1000, h: 900 })).toBe('square');
  });

  it('scales the share geometry into the box and keeps the column inside it', () => {
    for (const box of [
      { w: 1920, h: 1080 },
      { w: 1280, h: 720 },
      { w: 1080, h: 1920 },
      { w: 700, h: 700 },
    ]) {
      const f = cardFrame(box);
      expect(f.x).toBeGreaterThan(0);
      expect(f.y).toBeGreaterThan(0);
      expect(f.x + f.w).toBeLessThan(box.w);
      expect(f.y + f.h).toBeLessThan(box.h);
    }
  });

  it('shows the text, reference with part, edition and the wordmark in the style colours', () => {
    const { ctx, calls } = fakeCtx();
    expect(drawVerseCard(ctx as never, { ...card, reference: 'Joh 3,17 (1/2)' }, 'carmine', { w: 1920, h: 1080 })).toBe(true);
    const all = flat(calls);
    expect(all).toContain('Joh3,17(1/2)');
    expect(all).toContain('Lutherbibel1912');
    expect(all).toContain('AlsohatGottdieWelt');
    expect(all).toContain(BRAND.replace(' ', ''));
    expect(calls.find((c) => c.op === 'fillRect')).toMatchObject({ args: [0, 0, 1920, 1080], fillStyle: cardColors.carmine.ground });
  });

  it('says when even the smallest step does not fit', () => {
    const { ctx } = fakeCtx();
    expect(drawVerseCard(ctx as never, { ...card, text: card.text.repeat(40) }, 'ink', { w: 400, h: 225 })).toBe(false);
  });
});

describe('quiz card', () => {
  const quiz = { question: 'Wer baute die Arche?', options: ['Noah', 'Mose', 'Abraham'], answer: 0, revealed: false };

  it('shows question, lettered options and the title', () => {
    const { ctx, calls } = fakeCtx();
    expect(drawQuizCard(ctx as never, { kind: 'studio', quiz, title: 'Bibelquiz' }, 'ink', { w: 1920, h: 1080 })).toBe(true);
    const all = texts(calls);
    expect(flat(calls)).toContain('WerbautedieArche?');
    for (const t of ['A', 'B', 'C', 'Noah', 'Mose', 'Abraham']) expect(all).toContain(t);
    expect(flat(calls)).toContain('Bibelquiz');
    expect(all).not.toContain('✓');
  });

  it('marks the right answer when revealed and dims the others', () => {
    const { ctx, calls } = fakeCtx();
    drawQuizCard(ctx as never, { kind: 'studio', quiz: { ...quiz, revealed: true }, title: 'Bibelquiz' }, 'ink', { w: 1080, h: 1920 });
    expect(texts(calls)).toContain('✓');
    const colour = (t: string) => calls.find((c) => c.op === 'fillText' && c.args[0] === t)!.fillStyle;
    expect(colour('Mose')).toBe(cardColors.ink.secondary);
    expect(colour('Noah')).not.toBe(cardColors.ink.secondary);
  });

  it("sets a workspace quiz's text card", () => {
    const { ctx, calls } = fakeCtx();
    drawQuizCard(ctx as never, { kind: 'text', reference: 'Frage 2 von 5 · 0:12', text: 'Wer?\nA) Noah\nB) Mose', edition: 'Auswahl' }, 'paper', { w: 1280, h: 720 });
    const all = flat(calls);
    expect(all).toContain('Frage2von5');
    expect(all).toContain('A)NoahB)Mose');
    expect(all).toContain('Auswahl');
  });
});
