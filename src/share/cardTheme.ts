/**
 * Share cards (model: Socinus Bible, docs/DESIGN.md §7 "Share cards", `theme/shareCard.ts`):
 * colors, type and dimensions of the image cards for verses, quotations and original-language words.
 *
 * The card is a small page of the app: one text column and, on the right, the margin column as a
 * color strip over the full height, like the "margin strip" app icon. The wordmark runs vertically in
 * the strip. Dimensions are in pixels of the finished image. Square and story are the app's sizes;
 * landscape (1920×1080) and banner (1640×856) are desktop formats with the same logic.
 * Colors come only from the palettes (`src/theme/colors.ts`).
 */
import { palettes } from '../theme/colors';

export type CardStyle = 'paper' | 'ink' | 'ultramarine' | 'carmine';
export type ShareFormat = 'square' | 'story' | 'landscape' | 'banner';

/** Styles in selection order; the first is the default. */
export const CARD_STYLES: readonly CardStyle[] = ['paper', 'ink', 'ultramarine', 'carmine'];
export const SHARE_FORMATS: readonly ShareFormat[] = ['square', 'story', 'landscape', 'banner'];

/** Product name on cards and images: German "Sozzini Studio", international "Socinus Studio". */
export type Brand = 'Sozzini Studio' | 'Socinus Studio';

/** Brand by UI language: German UI uses "Sozzini Studio", English and Polish "Socinus Studio". */
export function brandFor(uiLang: string): Brand {
  return uiLang === 'de' ? 'Sozzini Studio' : 'Socinus Studio';
}

export interface CardColors {
  /** Card ground. */
  ground: string;
  /** Main text. */
  quote: string;
  /** First line of the source and the rubric rule before it. */
  rubric: string;
  /** Further source lines. */
  secondary: string;
  /** Margin strip. */
  band: string;
  /** Wordmark in the margin strip. */
  onBand: string;
}

const light = palettes.light;
const dark = palettes.dark;

/**
 * Four styles from the four base colors: paper white with carmine, the ink surface with carmine like
 * the app icon, ultramarine and carmine as full surfaces. On a neutral ground the margin strip is
 * carmine, on a colored ground ink.
 */
export const cardColors: Readonly<Record<CardStyle, CardColors>> = {
  paper: {
    ground: light.background,
    quote: light.text,
    rubric: light.reference,
    secondary: light.textSecondary,
    band: light.reference,
    onBand: light.onSelection,
  },
  ink: {
    ground: light.selection,
    quote: light.onSelection,
    rubric: dark.reference,
    secondary: dark.textSecondary,
    band: light.reference,
    onBand: light.onSelection,
  },
  ultramarine: {
    ground: light.accent,
    quote: light.onAccent,
    rubric: light.onAccent,
    secondary: light.accentSurface,
    band: light.selection,
    onBand: light.onSelection,
  },
  carmine: {
    ground: light.reference,
    quote: light.onSelection,
    rubric: light.onSelection,
    secondary: light.highlight,
    band: light.selection,
    onBand: light.onSelection,
  },
};

/** One step of the quotation type: size, line height and letter spacing in pixels. */
export interface QuoteStep {
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
}

export interface CardGeometry {
  width: number;
  height: number;
  padLeft: number;
  padTop: number;
  padBottom: number;
  padRight: number;
  /** Width of the margin strip. */
  band: number;
  /** Gap between quotation and source. */
  citationGap: number;
  /** Rubric rule before the source: width and gap to the text. */
  ruleWidth: number;
  ruleGap: number;
  /** Quotation type, from large to small. */
  quoteSteps: readonly QuoteStep[];
  reference: { fontSize: number; lineHeight: number };
  detail: { fontSize: number; lineHeight: number };
  license: { fontSize: number; lineHeight: number };
  /** Lines below the main text (transliteration, number, grammar) and their gap. */
  subtitle: { fontSize: number; lineHeight: number; gap: number };
  /** Paragraph below the main text: share of the quotation size, smallest size, line factor, gap. */
  body: { scale: number; minFontSize: number; lineFactor: number; gap: number };
  /** Wordmark in the margin strip and its distance from the bottom edge. */
  wordmark: { fontSize: number; lineHeight: number; letterSpacing: number; bottom: number };
}

function step(fontSize: number, lineFactor: number, trackingEm: number): QuoteStep {
  return {
    fontSize,
    lineHeight: Math.round(fontSize * lineFactor),
    letterSpacing: Math.round(fontSize * trackingEm * 100) / 100,
  };
}

/** Large steps tight (line height 1.14, −0.022 em), small ones more open (1.30, −0.006 em). */
function steps(sizes: readonly number[]): QuoteStep[] {
  const largest = sizes[0] ?? 1;
  const smallest = sizes.at(-1) ?? 1;
  return sizes.map((size) => {
    const share = largest === smallest ? 0 : (largest - size) / (largest - smallest);
    return step(size, 1.14 + 0.16 * share, -0.022 + 0.016 * share);
  });
}

export const cardGeometry: Readonly<Record<ShareFormat, CardGeometry>> = {
  square: {
    width: 1080,
    height: 1080,
    padLeft: 104,
    padTop: 96,
    padBottom: 88,
    padRight: 88,
    band: 84,
    citationGap: 56,
    ruleWidth: 6,
    ruleGap: 28,
    quoteSteps: steps([96, 84, 74, 66, 58, 52, 46, 41, 37, 34, 32, 30]),
    reference: { fontSize: 32, lineHeight: 42 },
    detail: { fontSize: 27, lineHeight: 36 },
    license: { fontSize: 21, lineHeight: 28 },
    subtitle: { fontSize: 30, lineHeight: 40, gap: 20 },
    body: { scale: 0.42, minFontSize: 27, lineFactor: 1.36, gap: 32 },
    wordmark: { fontSize: 26, lineHeight: 32, letterSpacing: 0.3, bottom: 88 },
  },
  story: {
    width: 1080,
    height: 1920,
    padLeft: 104,
    padTop: 260,
    padBottom: 360,
    padRight: 88,
    band: 84,
    citationGap: 72,
    ruleWidth: 6,
    ruleGap: 30,
    quoteSteps: steps([112, 98, 86, 76, 68, 60, 54, 48, 44, 40, 37, 35]),
    reference: { fontSize: 36, lineHeight: 47 },
    detail: { fontSize: 30, lineHeight: 40 },
    license: { fontSize: 23, lineHeight: 30 },
    subtitle: { fontSize: 34, lineHeight: 45, gap: 24 },
    body: { scale: 0.42, minFontSize: 30, lineFactor: 1.36, gap: 40 },
    wordmark: { fontSize: 28, lineHeight: 34, letterSpacing: 0.3, bottom: 360 },
  },
  landscape: {
    width: 1920,
    height: 1080,
    padLeft: 144,
    padTop: 96,
    padBottom: 96,
    padRight: 112,
    band: 96,
    citationGap: 52,
    ruleWidth: 6,
    ruleGap: 28,
    quoteSteps: steps([104, 92, 82, 72, 64, 57, 51, 46, 41, 37, 34, 31, 28]),
    reference: { fontSize: 34, lineHeight: 44 },
    detail: { fontSize: 28, lineHeight: 37 },
    license: { fontSize: 22, lineHeight: 29 },
    subtitle: { fontSize: 32, lineHeight: 42, gap: 20 },
    body: { scale: 0.42, minFontSize: 28, lineFactor: 1.36, gap: 30 },
    wordmark: { fontSize: 28, lineHeight: 34, letterSpacing: 0.3, bottom: 96 },
  },
  banner: {
    width: 1640,
    height: 856,
    padLeft: 120,
    padTop: 72,
    padBottom: 72,
    padRight: 96,
    band: 84,
    citationGap: 44,
    ruleWidth: 6,
    ruleGap: 26,
    quoteSteps: steps([84, 74, 66, 58, 52, 46, 41, 37, 34, 31, 28, 26]),
    reference: { fontSize: 30, lineHeight: 40 },
    detail: { fontSize: 25, lineHeight: 34 },
    license: { fontSize: 20, lineHeight: 26 },
    subtitle: { fontSize: 28, lineHeight: 37, gap: 16 },
    body: { scale: 0.42, minFontSize: 25, lineFactor: 1.36, gap: 26 },
    wordmark: { fontSize: 26, lineHeight: 32, letterSpacing: 0.3, bottom: 72 },
  },
};

/** Card fonts (families from `src/theme/fonts.css`). */
export const FONT = {
  display: 'Inter Display',
  text: 'Inter Text',
  small: 'Inter Small',
  hebrew: 'Noto Sans Hebrew',
} as const;

export const cardFonts = {
  quote: { family: FONT.display, weight: 600 },
  hebrew: { family: FONT.hebrew, weight: 500 },
  subtitle: { family: FONT.text, weight: 400 },
  body: { family: FONT.text, weight: 400 },
  reference: { family: FONT.text, weight: 600 },
  detail: { family: FONT.text, weight: 400 },
  license: { family: FONT.small, weight: 400 },
  wordmark: { family: FONT.display, weight: 600 },
} as const;

/** Length of the box of the vertical wordmark in pixels. */
export const WORDMARK_LENGTH = 560;

/** Hebrew is set 19/18 the size of the surrounding text, also as the whole main text. */
export const HEBREW_SCALE = 19 / 18;

/** A single original-language word is set as a focal point at 1.6 times the quotation step. */
export const LEMMA_SCALE = 1.6;

/** Paragraph type for a quotation step: a good two fifths of the size, never smaller than the source. */
export function bodyStep(geometry: CardGeometry, quoteStep: QuoteStep): { fontSize: number; lineHeight: number } {
  const fontSize = Math.max(geometry.body.minFontSize, Math.round(quoteStep.fontSize * geometry.body.scale));
  return { fontSize, lineHeight: Math.round(fontSize * geometry.body.lineFactor) };
}

/** Width of the text column in pixels. */
export function columnWidth(geometry: CardGeometry): number {
  return geometry.width - geometry.padLeft - geometry.padRight - geometry.band;
}

/** Height that quotation and source may take together. */
export function contentHeight(geometry: CardGeometry): number {
  return geometry.height - geometry.padTop - geometry.padBottom;
}

export const FORMAT_SIZE: Readonly<Record<ShareFormat, { width: number; height: number }>> = {
  square: { width: 1080, height: 1080 },
  story: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
  banner: { width: 1640, height: 856 },
};
