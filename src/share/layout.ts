/**
 * Typesetting of cards and verse images: which type step a text gets (model `share/cardLayout.ts`
 * and `verseImage/layout.ts` of the Socinus Bible).
 *
 * 1. **Estimate** from average character widths: the largest step at which everything fits the
 *    column; the card starts one step above it (`initial*`).
 * 2. **Measurement** (`fitStep`): the renderer measures with canvas `measureText` and keeps going
 *    smaller until everything fits. Below the table, `quoteStepAt`/`imageStepAt` compute further
 *    steps (10 % smaller each) so that nothing is ever cut off.
 *
 * What does not fit even at the smallest step after the estimate gets no image (`cardFits`).
 */
import {
  bodyStep,
  cardGeometry,
  columnWidth,
  contentHeight,
  LEMMA_SCALE,
  type CardGeometry,
  type QuoteStep,
  type ShareFormat,
} from './cardTheme';
import { imageColumnHeight, imageColumnWidth, imageGeometry, type ImageGeometry, type ImageStep } from './imageTheme';

/** What is on a card. */
export interface CardText {
  text: string;
  /** A single original-language word: large as a focal point, left-aligned. */
  lemma: boolean;
  subtitle: readonly string[];
  body: string | null;
  reference: string;
  details: readonly string[];
  license: string | null;
}

/**
 * Average advance widths in em (from the Socinus Bible, rounded up slightly so that the estimate
 * tends to choose smaller): Latin in "Inter Display SemiBold", Greek, Hebrew in "Noto Sans Hebrew
 * Medium" (times 19/18) and "Inter Text" for source, lines and paragraph.
 */
export const ADVANCE_EM = { latin: 0.51, space: 0.25, greek: 0.56, hebrew: 0.61, detail: 0.48 } as const;

const WRAP_EFFICIENCY = 0.92;
const FALLBACK_FACTOR = 0.9;

const MARK = /\p{Mn}/u;
const HEBREW_LETTER = /[א-תיִ-ﭏ]/u;
const GREEK_LETTER = /[Ͱ-Ͽἀ-῿]/u;

/** Width of a text in em by the averages; `latin` replaces the width of the other characters. */
export function widthEm(text: string, latin: number | null = null): number {
  let width = 0;
  for (const char of text) {
    if (MARK.test(char)) continue;
    if (HEBREW_LETTER.test(char)) width += ADVANCE_EM.hebrew;
    else if (GREEK_LETTER.test(char)) width += ADVANCE_EM.greek;
    else if (latin !== null) width += latin;
    else width += char === ' ' ? ADVANCE_EM.space : ADVANCE_EM.latin;
  }
  return width;
}

/** Estimated lines of a text at a font size and letter spacing in a column. */
export function estimateLines(text: string, fontSize: number, letterSpacing: number, width: number, latin: number | null = null): number {
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    const lineWidth = widthEm(paragraph, latin) * fontSize + [...paragraph].length * letterSpacing;
    lines += Math.max(1, Math.ceil(lineWidth / (width * WRAP_EFFICIENCY)));
  }
  return lines;
}

function fallbackStep<T extends { fontSize: number; lineHeight: number; letterSpacing: number }>(
  table: readonly T[],
  index: number,
  minFont: number,
  last: T,
): T | { fontSize: number; lineHeight: number; letterSpacing: number } {
  const direct = table[index];
  if (direct !== undefined) return direct;
  const smallest = table[table.length - 1] ?? last;
  const fontSize = Math.max(minFont, Math.round(smallest.fontSize * FALLBACK_FACTOR ** (index - table.length + 1)));
  return {
    fontSize,
    lineHeight: Math.round((fontSize * smallest.lineHeight) / smallest.fontSize),
    letterSpacing: Math.round(((fontSize * smallest.letterSpacing) / smallest.fontSize) * 100) / 100,
  };
}

const CARD_FALLBACK: QuoteStep = { fontSize: 32, lineHeight: 42, letterSpacing: 0 };
const IMAGE_FALLBACK: ImageStep = { fontSize: 30, lineHeight: 41, letterSpacing: 0 };

/** Step `index` of the quotation type; below the table 10 % smaller each, never under 16 pixels. */
export function quoteStepAt(geometry: CardGeometry, index: number): QuoteStep {
  return fallbackStep(geometry.quoteSteps, index, 16, CARD_FALLBACK);
}

/** Step `index` of the verse text; never under 18 pixels. */
export function imageStepAt(geometry: ImageGeometry, index: number): ImageStep {
  return fallbackStep(geometry.steps, index, 18, IMAGE_FALLBACK);
}

/** Step of the main text: enlarged for an original-language word. */
export function mainStep(step: QuoteStep, card: Pick<CardText, 'lemma'>): QuoteStep {
  if (!card.lemma) return step;
  return {
    fontSize: step.fontSize * LEMMA_SCALE,
    lineHeight: step.lineHeight * LEMMA_SCALE,
    letterSpacing: step.letterSpacing * LEMMA_SCALE,
  };
}

/** Estimated height of the source: first line, further lines and license line, each wrapped. */
export function estimateCitationHeight(geometry: CardGeometry, card: Pick<CardText, 'reference' | 'details' | 'license'>): number {
  const width = columnWidth(geometry) - geometry.ruleWidth - geometry.ruleGap;
  const { reference, detail, license } = geometry;
  let height = estimateLines(card.reference, reference.fontSize, 0, width, ADVANCE_EM.detail) * reference.lineHeight;
  for (const line of card.details) height += estimateLines(line, detail.fontSize, 0, width, ADVANCE_EM.detail) * detail.lineHeight;
  if (card.license !== null) height += estimateLines(card.license, license.fontSize, 0, width, ADVANCE_EM.detail) * license.lineHeight;
  return height;
}

/** Estimated height of the text block (main text, lines below, paragraph) at one step. */
export function estimateBlockHeight(geometry: CardGeometry, step: QuoteStep, card: Pick<CardText, 'text' | 'lemma' | 'subtitle' | 'body'>): number {
  const width = columnWidth(geometry);
  const main = mainStep(step, card);
  let height = estimateLines(card.text, main.fontSize, main.letterSpacing, width) * main.lineHeight;
  if (card.subtitle.length > 0) {
    height += geometry.subtitle.gap;
    for (const line of card.subtitle) height += estimateLines(line, geometry.subtitle.fontSize, 0, width, ADVANCE_EM.detail) * geometry.subtitle.lineHeight;
  }
  if (card.body !== null) {
    const body = bodyStep(geometry, step);
    height += geometry.body.gap + estimateLines(card.body, body.fontSize, 0, width, ADVANCE_EM.detail) * body.lineHeight;
  }
  return height;
}

function fitsAtStep(geometry: CardGeometry, step: QuoteStep, card: CardText): boolean {
  const room = contentHeight(geometry) - geometry.citationGap - estimateCitationHeight(geometry, card);
  return estimateBlockHeight(geometry, step, card) <= room;
}

/** Largest step at which everything fits by the estimate; otherwise the smallest of the table. */
export function estimateStepIndex(format: ShareFormat, card: CardText): number {
  const steps = cardGeometry[format].quoteSteps;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (step !== undefined && fitsAtStep(cardGeometry[format], step, card)) return index;
  }
  return steps.length - 1;
}

/** Step the card starts with: one above the estimate. */
export function initialStepIndex(format: ShareFormat, card: CardText): number {
  return Math.max(0, estimateStepIndex(format, card) - 1);
}

/** Whether a selection fits a card of this format (estimate at the smallest step). */
export function cardFits(format: ShareFormat, card: CardText): boolean {
  const geometry = cardGeometry[format];
  const smallest = geometry.quoteSteps[geometry.quoteSteps.length - 1];
  return smallest !== undefined && fitsAtStep(geometry, smallest, card);
}

// --- Verse image ---------------------------------------------------------------------------

/** What the verse image needs for typesetting. */
export interface ImageText {
  /** Verse text in one piece (with verse numbers as digits when they are shown). */
  text: string;
  /** Source line in one piece. */
  citation: string;
  hint: boolean;
}

/** Height the text block (rule, text, source) may have: the column without the app hint. */
export function imageAvailableHeight(geometry: ImageGeometry, hint: boolean): number {
  return imageColumnHeight(geometry) - (hint ? geometry.hint.lineHeight + geometry.hint.gap : 0);
}

export function estimateImageBlockHeight(geometry: ImageGeometry, step: ImageStep, content: ImageText): number {
  const width = imageColumnWidth(geometry);
  const textLines = estimateLines(content.text, step.fontSize, step.letterSpacing, width);
  const citationLines = estimateLines(content.citation, geometry.citation.fontSize, 0, width, ADVANCE_EM.detail);
  return geometry.rule.height + geometry.rule.gap + textLines * step.lineHeight + geometry.citationGap + citationLines * geometry.citation.lineHeight;
}

function imageFitsAt(geometry: ImageGeometry, step: ImageStep, content: ImageText): boolean {
  return estimateImageBlockHeight(geometry, step, content) <= imageAvailableHeight(geometry, content.hint);
}

export function estimateImageStepIndex(format: ShareFormat, content: ImageText): number {
  const geometry = imageGeometry[format];
  for (let index = 0; index < geometry.steps.length; index += 1) {
    const step = geometry.steps[index];
    if (step !== undefined && imageFitsAt(geometry, step, content)) return index;
  }
  return geometry.steps.length - 1;
}

export function initialImageStepIndex(format: ShareFormat, content: ImageText): number {
  return Math.max(0, estimateImageStepIndex(format, content) - 1);
}

export function imageFits(format: ShareFormat, content: ImageText): boolean {
  const geometry = imageGeometry[format];
  const smallest = geometry.steps[geometry.steps.length - 1];
  return smallest !== undefined && imageFitsAt(geometry, smallest, content);
}

// --- Measurement ---------------------------------------------------------------------------

const MAX_STEPS = 80;

/**
 * Starting at `start`, the first step at which the measured height is `<= room`. `measure(index)`
 * returns the space needed, `hasSmaller(index)` whether a smaller step exists below it. `fitted` is
 * false if even the smallest does not fit.
 */
export function fitStep(
  start: number,
  room: number,
  measure: (index: number) => number,
  hasSmaller: (index: number) => boolean,
  tolerance = 0.5,
): { index: number; fitted: boolean } {
  let index = start;
  for (let i = 0; i < MAX_STEPS; i += 1) {
    if (measure(index) <= room + tolerance) return { index, fitted: true };
    if (!hasSmaller(index)) return { index, fitted: false };
    index += 1;
  }
  return { index, fitted: false };
}

export function hasSmallerQuoteStep(geometry: CardGeometry, index: number): boolean {
  return quoteStepAt(geometry, index + 1).fontSize < quoteStepAt(geometry, index).fontSize;
}

export function hasSmallerImageStep(geometry: ImageGeometry, index: number): boolean {
  return imageStepAt(geometry, index + 1).fontSize < imageStepAt(geometry, index).fontSize;
}
