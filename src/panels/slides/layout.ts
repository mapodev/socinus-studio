/**
 * Slide layout in the manner of the Socinus Bible share cards (DESIGN §7 „Teilen-Karten“): a text
 * column and a vertical margin band on the right, main text in Inter Display, the source behind a
 * rubric rule. Four styles from the four base colours of the palettes (`src/theme/colors.ts`).
 *
 * Pure: `layoutSlide` turns a slide into drawing operations on a base canvas (1920×1080 for 16:9,
 * 1440×1080 for 4:3); text widths come from an injected `measure`, so tests run without a canvas.
 * Text takes the largest size step at which everything fits, below the table in 10 % steps.
 */
import { palettes } from '../../theme/colors';
import type { Slide, SlideFormat, SlideStyle } from './deck';

export type FontFamily = 'display' | 'text' | 'small' | 'hebrew';

export interface FontSpec {
  family: FontFamily;
  weight: number;
  size: number;
  italic?: boolean;
  /** Letter spacing in em. */
  tracking?: number;
}

/** Width of `text` in base pixels when set in `font`. */
export type Measure = (text: string, font: FontSpec) => number;

export type ColorRole = 'ground' | 'text' | 'rubric' | 'secondary' | 'band' | 'onBand';

export type DrawOp =
  | { t: 'rect'; x: number; y: number; w: number; h: number; color: ColorRole }
  | {
      t: 'text';
      x: number;
      /** Baseline. */
      y: number;
      text: string;
      font: FontSpec;
      color: ColorRole;
      align: 'left' | 'right';
      rtl?: boolean;
      /** Rotation in radians around (x, y). */
      rotate?: number;
    };

export interface SlideLayout {
  width: number;
  height: number;
  ops: DrawOp[];
  /** Size of the main text (for tests and the editor hint). */
  mainSize: number;
}

export type SlideColors = Record<ColorRole, string>;

const light = palettes.light;
const dark = palettes.dark;

/**
 * The share-card styles: paper white with carmine like the reader, the ink ground with carmine like
 * the app icon, ultramarine and carmine as full grounds. On a neutral ground the band is carmine,
 * on a coloured ground ink.
 */
export const SLIDE_COLORS: Readonly<Record<SlideStyle, SlideColors>> = {
  paper: { ground: light.background, text: light.text, rubric: light.reference, secondary: light.textSecondary, band: light.reference, onBand: light.onSelection },
  ink: { ground: light.selection, text: light.onSelection, rubric: dark.reference, secondary: dark.textSecondary, band: light.reference, onBand: light.onSelection },
  ultramarine: { ground: light.accent, text: light.onAccent, rubric: light.onAccent, secondary: light.accentSurface, band: light.selection, onBand: light.onSelection },
  carmine: { ground: light.reference, text: light.onSelection, rubric: light.onSelection, secondary: light.highlight, band: light.selection, onBand: light.onSelection },
};

/** Black screen (key B) in every style: the ground of the „black“ palette. */
export const BLACKOUT_COLOR = palettes.black.background;

export const FORMAT_SIZE: Readonly<Record<SlideFormat, { width: number; height: number }>> = {
  '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
};

interface Geometry {
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  band: number;
  ruleWidth: number;
  ruleGap: number;
  citationGap: number;
}

/** Margins keep about 6 % free for projectors with overscan. */
const GEOMETRY: Readonly<Record<SlideFormat, Geometry>> = {
  '16:9': { padLeft: 176, padRight: 128, padTop: 112, padBottom: 104, band: 72, ruleWidth: 6, ruleGap: 28, citationGap: 60 },
  '4:3': { padLeft: 128, padRight: 96, padTop: 104, padBottom: 96, band: 64, ruleWidth: 6, ruleGap: 26, citationGap: 52 },
};

/** Size steps of the main text, large to small (base pixels at 1080 height). */
export const MAIN_STEPS: readonly number[] = [112, 100, 90, 82, 74, 67, 61, 56, 51, 47, 43, 40, 37, 34];
const TITLE_STEPS: readonly number[] = [136, 120, 106, 94, 84, 75, 67, 60, 54, 48];
const OUTLINE_STEPS: readonly number[] = [76, 68, 61, 55, 50, 45, 41, 37, 34, 31];
const LEMMA_STEPS: readonly number[] = [280, 240, 210, 180, 156, 136, 118, 100, 88];
const GLOSS_STEPS: readonly number[] = [76, 66, 58, 51, 45, 40];
const BODY_STEPS: readonly number[] = [38, 35, 32, 29, 27, 25];
const MIN_FALLBACK = 20;

const REFERENCE = { size: 38, line: 50 };
const DETAIL = { size: 31, line: 42 };
const WORDMARK = { size: 22, tracking: 0.02 };
/** Cap height of Inter as share of the size; centres glyphs in their line box. */
const CAP = 0.727;

/** Large sizes set tight (line 1.14, tracking −0.022 em), small ones more open (1.32, −0.006 em). */
function lineFactor(size: number, steps: readonly number[]): { line: number; tracking: number } {
  const largest = steps[0] ?? size;
  const smallest = steps.at(-1) ?? size;
  const share = largest === smallest ? 0 : Math.min(1, Math.max(0, (largest - size) / (largest - smallest)));
  return { line: 1.14 + 0.18 * share, tracking: -0.022 + 0.016 * share };
}

/** Greedy line breaking; explicit line breaks are kept. A word wider than the line stays alone. */
export function wrapText(text: string, maxWidth: number, font: FontSpec, measure: Measure): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let cur = '';
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (!cur || measure(next, font) <= maxWidth) cur = next;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);
  }
  return lines;
}

export interface FittedText {
  font: FontSpec;
  lines: string[];
  lineHeight: number;
  height: number;
}

/**
 * The largest step at which `text` fits into `maxWidth` × `maxHeight` (every line no wider than the
 * column, total height within); below the table 10 % smaller each time down to 20 px.
 */
export function fitText(
  text: string,
  maxWidth: number,
  maxHeight: number,
  steps: readonly number[],
  base: Omit<FontSpec, 'size' | 'tracking'>,
  measure: Measure,
  maxLines = Infinity,
): FittedText {
  const sizes = [...steps];
  let last = steps.at(-1) ?? 24;
  while (last * 0.9 >= MIN_FALLBACK) {
    last = Math.round(last * 0.9);
    sizes.push(last);
  }
  let fitted: FittedText | null = null;
  for (const size of sizes) {
    const f = lineFactor(size, steps);
    const font: FontSpec = { ...base, size, tracking: base.family === 'hebrew' ? 0 : f.tracking };
    const lines = wrapText(text, maxWidth, font, measure);
    const lineHeight = Math.round(size * f.line);
    fitted = { font, lines, lineHeight, height: lines.length * lineHeight };
    const fitsWidth = lines.every((l) => measure(l, font) <= maxWidth);
    if (fitted.height <= maxHeight && lines.length <= maxLines && fitsWidth) return fitted;
  }
  return fitted as FittedText;
}

/** Baseline of a line whose box starts at `top`. */
function baseline(top: number, lineHeight: number, size: number): number {
  return top + lineHeight / 2 + (CAP * size) / 2;
}

function pushLines(ops: DrawOp[], f: FittedText, x: number, top: number, color: ColorRole, rtl = false, width = 0): void {
  f.lines.forEach((line, i) => {
    ops.push({
      t: 'text',
      x: rtl ? x + width : x,
      y: baseline(top + i * f.lineHeight, f.lineHeight, f.font.size),
      text: line,
      font: f.font,
      color,
      align: rtl ? 'right' : 'left',
      rtl,
    });
  });
}

export interface LayoutLabels {
  /** Vertical wordmark in the band; empty for none. */
  wordmark: string;
  /** Second source line of a word slide („Wortstudie“). */
  wordStudy: string;
  /** Shown while a quote's text is not yet resolved. */
  quotePending: string;
}

interface Source {
  first: string;
  second: string;
}

function sourceHeight(src: Source | null): number {
  if (!src) return 0;
  return (src.first ? REFERENCE.line : 0) + (src.second ? DETAIL.line : 0);
}

/** The source behind the rubric rule: first line in the rubric colour, second in secondary. */
function pushSource(ops: DrawOp[], g: Geometry, src: Source, top: number): void {
  const h = sourceHeight(src);
  ops.push({ t: 'rect', x: g.padLeft, y: top + 6, w: g.ruleWidth, h: h - 12, color: 'rubric' });
  const x = g.padLeft + g.ruleWidth + g.ruleGap;
  let y = top;
  if (src.first) {
    ops.push({ t: 'text', x, y: baseline(y, REFERENCE.line, REFERENCE.size), text: src.first, font: { family: 'text', weight: 600, size: REFERENCE.size }, color: 'rubric', align: 'left' });
    y += REFERENCE.line;
  }
  if (src.second) {
    ops.push({ t: 'text', x, y: baseline(y, DETAIL.line, DETAIL.size), text: src.second, font: { family: 'text', weight: 400, size: DETAIL.size }, color: 'secondary', align: 'left' });
  }
}

/** Main text plus source, vertically centred a little above the middle. */
function textWithSource(
  ops: DrawOp[],
  g: Geometry,
  W: number,
  H: number,
  text: string,
  src: Source | null,
  measure: Measure,
  opts: { steps: readonly number[]; family: FontFamily; weight: number; color?: ColorRole; marginLabel?: string },
): number {
  const colW = W - g.padLeft - g.padRight - g.band;
  const srcH = sourceHeight(src);
  const gap = srcH > 0 ? g.citationGap : 0;
  const availH = H - g.padTop - g.padBottom - srcH - gap;
  const rtl = opts.family === 'hebrew';
  const fitted = fitText(text, colW, availH, opts.steps, { family: opts.family, weight: opts.weight }, measure);
  const blockH = fitted.height + gap + srcH;
  const top = g.padTop + Math.max(0, (H - g.padTop - g.padBottom - blockH) * 0.44);
  pushLines(ops, fitted, g.padLeft, top, opts.color ?? 'text', rtl, colW);
  if (opts.marginLabel) {
    const size = Math.max(22, Math.min(40, Math.round(fitted.font.size * 0.4)));
    ops.push({
      t: 'text',
      x: g.padLeft - Math.round(size * 0.75),
      y: baseline(top, fitted.lineHeight, fitted.font.size) - Math.round((fitted.font.size - size) * CAP),
      text: opts.marginLabel,
      font: { family: 'text', weight: 600, size },
      color: 'rubric',
      align: 'right',
    });
  }
  if (src && srcH > 0) pushSource(ops, g, src, top + fitted.height + gap);
  return fitted.font.size;
}

function frame(ops: DrawOp[], g: Geometry, W: number, H: number, labels: LayoutLabels): void {
  ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, color: 'ground' });
  ops.push({ t: 'rect', x: W - g.band, y: 0, w: g.band, h: H, color: 'band' });
  if (labels.wordmark) {
    const font: FontSpec = { family: 'display', weight: 600, size: WORDMARK.size, tracking: WORDMARK.tracking };
    ops.push({
      t: 'text',
      x: W - g.band / 2 + (CAP * WORDMARK.size) / 2,
      y: H - g.padBottom,
      text: labels.wordmark,
      font,
      color: 'onBand',
      align: 'left',
      rotate: -Math.PI / 2,
    });
  }
}

const HEBREW = /[֐-׿]/u;

export function layoutSlide(slide: Slide, format: SlideFormat, labels: LayoutLabels, measure: Measure): SlideLayout {
  const { width: W, height: H } = FORMAT_SIZE[format];
  const g = GEOMETRY[format];
  const ops: DrawOp[] = [];
  frame(ops, g, W, H, labels);
  const colW = W - g.padLeft - g.padRight - g.band;
  let mainSize = 0;

  switch (slide.kind) {
    case 'blank':
      break;
    case 'verse': {
      const part = slide.part ? ` · ${slide.part.index}/${slide.part.count}` : '';
      mainSize = textWithSource(ops, g, W, H, slide.text, { first: `${slide.reference}${part}`, second: slide.edition }, measure, {
        steps: MAIN_STEPS,
        family: HEBREW.test(slide.text) ? 'hebrew' : 'display',
        weight: 600,
        marginLabel: slide.part && slide.part.index > 1 ? '' : slide.verseLabel,
      });
      break;
    }
    case 'quote': {
      const text = slide.text || labels.quotePending;
      mainSize = textWithSource(ops, g, W, H, text, { first: slide.author, second: slide.work }, measure, {
        steps: MAIN_STEPS,
        family: 'display',
        weight: 600,
        color: slide.text ? 'text' : 'secondary',
      });
      break;
    }
    case 'title': {
      const src = slide.subtitle ? { first: slide.subtitle, second: '' } : null;
      mainSize = textWithSource(ops, g, W, H, slide.title, src, measure, { steps: TITLE_STEPS, family: 'display', weight: 700 });
      break;
    }
    case 'outline': {
      const kicker: FontSpec = { family: 'text', weight: 600, size: 30, tracking: 0.08 };
      const kickerLine = 44;
      const availH = H - g.padTop - g.padBottom - kickerLine - 48;
      const numberW = (size: number) => Math.round(size * 1.3);
      // Fit all items together: one size for the whole list.
      let chosen: { size: number; items: FittedText[]; gap: number } | null = null;
      const sizes = [...OUTLINE_STEPS, 28, 25, 22];
      for (const size of sizes) {
        const items = slide.items.map((it) => fitText(it, colW - numberW(size), Infinity, [size], { family: 'display', weight: 600 }, measure));
        const gap = Math.round(size * 0.55);
        const total = items.reduce((a, f) => a + f.height, 0) + gap * Math.max(0, items.length - 1);
        chosen = { size, items, gap };
        if (total <= availH) break;
      }
      const list = chosen ?? { size: 30, items: [], gap: 16 };
      const listH = list.items.reduce((a, f) => a + f.height, 0) + list.gap * Math.max(0, list.items.length - 1);
      const blockH = kickerLine + 48 + listH;
      const top = g.padTop + Math.max(0, (H - g.padTop - g.padBottom - blockH) * 0.44);
      ops.push({ t: 'rect', x: g.padLeft, y: top + 8, w: g.ruleWidth, h: kickerLine - 16, color: 'rubric' });
      ops.push({ t: 'text', x: g.padLeft + g.ruleWidth + g.ruleGap, y: baseline(top, kickerLine, kicker.size), text: slide.title.toUpperCase(), font: kicker, color: 'rubric', align: 'left' });
      let y = top + kickerLine + 48;
      list.items.forEach((f, i) => {
        const dim = slide.active !== null && slide.active !== i;
        const numFont: FontSpec = { family: 'text', weight: 600, size: Math.round(list.size * 0.62) };
        ops.push({ t: 'text', x: g.padLeft, y: baseline(y, f.lineHeight, f.font.size), text: String(i + 1), font: numFont, color: dim ? 'secondary' : 'rubric', align: 'left' });
        pushLines(ops, f, g.padLeft + numberW(list.size), y, dim ? 'secondary' : 'text');
        y += f.height + list.gap;
      });
      mainSize = list.size;
      break;
    }
    case 'word': {
      const lemmaFamily: FontFamily = slide.hebrew ? 'hebrew' : 'display';
      const lemma = fitText(slide.lemma, colW, H * 0.34, LEMMA_STEPS, { family: lemmaFamily, weight: slide.hebrew ? 500 : 600 }, measure, 1);
      const subFont: FontSpec = { family: 'text', weight: 400, size: 40, italic: true };
      const strongFont: FontSpec = { family: 'text', weight: 600, size: 36 };
      const subLine = 56;
      const src = slide.reference ? { first: slide.reference, second: labels.wordStudy } : null;
      const srcH = sourceHeight(src);
      const restH = H - g.padTop - g.padBottom - lemma.height - subLine - 40 - (src ? srcH + g.citationGap : 0);
      const gloss = slide.gloss ? fitText(slide.gloss, colW, restH * 0.45, GLOSS_STEPS, { family: 'display', weight: 600 }, measure) : null;
      const bodyH = restH - (gloss ? gloss.height + 28 : 0);
      const body = slide.meaning ? fitText(slide.meaning, colW, bodyH, BODY_STEPS, { family: 'text', weight: 400 }, measure) : null;
      const blockH = lemma.height + subLine + 40 + (gloss ? gloss.height + 28 : 0) + (body ? body.height : 0) + (src ? g.citationGap + srcH : 0);
      let y = g.padTop + Math.max(0, (H - g.padTop - g.padBottom - blockH) * 0.44);
      pushLines(ops, lemma, g.padLeft, y, 'text', slide.hebrew, colW);
      y += lemma.height;
      const subY = baseline(y, subLine, subFont.size);
      let x = g.padLeft;
      if (slide.translit) {
        ops.push({ t: 'text', x, y: subY, text: slide.translit, font: subFont, color: 'secondary', align: 'left' });
        x += measure(slide.translit, subFont) + 28;
      }
      ops.push({ t: 'text', x, y: subY, text: slide.strong, font: strongFont, color: 'rubric', align: 'left' });
      y += subLine + 40;
      if (gloss) {
        pushLines(ops, gloss, g.padLeft, y, 'text');
        y += gloss.height + 28;
      }
      if (body) {
        pushLines(ops, body, g.padLeft, y, 'secondary');
        y += body.height;
      }
      if (src) pushSource(ops, g, src, y + g.citationGap);
      mainSize = lemma.font.size;
      break;
    }
  }
  return { width: W, height: H, ops, mainSize };
}
