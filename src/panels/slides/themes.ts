/**
 * Deck themes: calm, typographic designs for presentations. Every theme defines a palette, a type
 * scale and how each layout sets its text; the drawing code in `layout.ts` is shared.
 *
 * - „Socinus“ is the share card of the Socinus Bible (white with carmine margin band and vertical
 *   wordmark) and keeps the four colourways of the card (`SlideStyle`).
 * - The others are fixed designs: Pergament, Nacht, Minimal, Schiefer, Tannengrün/Altgold (the
 *   colours of the owner's Bible covers), Kontrast (accessibility) and Manuskript.
 *
 * Only the bundled fonts are used (Inter Display 600/700, Inter Text 400/500/600 and italics,
 * Noto Sans Hebrew), so screen, PNG and the Typst PDF set the same glyphs. No gradients, images or
 * ornaments; decoration is limited to rules, a band, a frame line and (Tannengrün only, like the
 * covers) a plain straight cross on title and closing slides.
 */
import { palettes } from '../../theme/colors';
import type { SlideFormat, SlideStyle } from './deck';

/**
 * Formats a slide is laid out in: the two deck formats and the portrait 9:16 (1080×1920) of the
 * Live Studio. Portrait is a render target only: decks, their Rust checks and the PDF keep
 * `SlideFormat` (docs/adr/0013-studio-content-on-air.md).
 */
export type LayoutFormat = SlideFormat | '9:16';
export const LAYOUT_FORMATS: readonly LayoutFormat[] = ['16:9', '4:3', '9:16'];

/**
 * Edges of a 9:16 frame that vertical-video apps cover with their own buttons, captions and tabs,
 * in base pixels of 1080×1920: the union of the TikTok and YouTube Shorts zones of the Live Studio
 * (`PLATFORM_ZONES` in src/live/scene/snap.ts, 2026-12: top 7 %, right 15 %, bottom 26 %, left 4 %
 * of the frame), rounded up. Every text of the portrait layout stays inside (the band's wordmark
 * moves to the footer line); the ground, the margin band, the frame and the ruled margin may run
 * underneath (portrait.test.ts checks both against `PLATFORM_ZONES`).
 */
export const PORTRAIT_COVERED: Readonly<Padding> = { top: 135, right: 162, bottom: 500, left: 44 };

export type FontFamily = 'display' | 'text' | 'small' | 'hebrew';

export type ColorRole = 'ground' | 'text' | 'rubric' | 'secondary' | 'band' | 'onBand' | 'rule';
export type SlideColors = Record<ColorRole, string>;
export const COLOR_ROLES: readonly ColorRole[] = ['ground', 'text', 'rubric', 'secondary', 'band', 'onBand', 'rule'];

export type ThemeId = 'socinus' | 'pergament' | 'nacht' | 'minimal' | 'schiefer' | 'tanne' | 'kontrast' | 'manuskript';
export const THEME_IDS: readonly ThemeId[] = ['socinus', 'pergament', 'nacht', 'minimal', 'schiefer', 'tanne', 'kontrast', 'manuskript'];

/** The layouts every theme must define. `verse` is the quiet reading slide, `verseRef` carries the source. */
export type LayoutKind = 'title' | 'verse' | 'verseRef' | 'quote' | 'compare' | 'word' | 'outline' | 'section' | 'closing';
export const LAYOUT_KINDS: readonly LayoutKind[] = ['title', 'verse', 'verseRef', 'quote', 'compare', 'word', 'outline', 'section', 'closing'];

/** Font faces that exist in `public/fonts` (and in the Typst world). */
export const FONT_WEIGHTS: Readonly<Record<FontFamily, readonly number[]>> = {
  display: [600, 700],
  text: [400, 500, 600],
  small: [400, 500, 600],
  hebrew: [400, 500],
};

export interface TypeRole {
  family: FontFamily;
  weight: number;
  italic?: boolean;
}

export interface LayoutTokens {
  /** The dominant text of the layout (title, verse, quote, list items, lemma, heading). */
  main: TypeRole;
  /** Size steps of the main text, large to small (base pixels at 1080 height). */
  steps: readonly number[];
  align: 'left' | 'center';
  color: ColorRole;
}

/**
 * Decoration drawn behind every slide:
 * - `band`: margin band on the right (share card);
 * - `topRule`: hairline above the text area;
 * - `footer`: hairline above the footer line;
 * - `frame`: thin inset frame line;
 * - `margin`: two ruled margin lines left of the text, like a ruled manuscript;
 * - `none`.
 */
export type Chrome = 'band' | 'topRule' | 'footer' | 'frame' | 'margin' | 'none';

export interface Padding {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SlideTheme {
  id: ThemeId;
  /** Dark themes put QR codes on a light panel. */
  tone: 'light' | 'dark';
  colors: SlideColors;
  chrome: Chrome;
  /** Width of the margin band (chrome `band`). */
  band: number;
  wordmark: 'band' | 'footer' | 'none';
  /** Text area per format; in 9:16 it lies inside the platform-safe region (`PORTRAIT_COVERED`). */
  pad: Readonly<Record<LayoutFormat, Padding>>;
  /** Longest text line in base pixels (16:9); 4:3 and 9:16 use the column width. */
  measure: number;
  /** How the source (reference, edition, author) is set off: vertical rule, short dash or nothing. */
  sourceMark: 'rule' | 'dash' | 'none';
  /** Verse numbers in the left margin (left-aligned themes only). */
  marginNumbers: boolean;
  /** A short accent bar above the main text of verse, quote and title slides. */
  accentBar: boolean;
  /** Plain straight cross on title and closing slides. */
  cross: boolean;
  /** Generators split verses longer than this many characters. */
  maxVerseChars: number;
  /** Line height and tracking (em) at the largest and the smallest step. */
  leading: readonly [number, number];
  tracking: readonly [number, number];
  reference: { size: number; line: number; weight: number };
  detail: { size: number; line: number };
  kicker: { size: number; tracking: number; weight: number };
  layouts: Readonly<Record<LayoutKind, LayoutTokens>>;
}

// -------------------------------------------------------------------------------------------------
// Size tables (base pixels at 1080 height)
// -------------------------------------------------------------------------------------------------

export const MAIN_STEPS: readonly number[] = [112, 100, 90, 82, 74, 67, 61, 56, 51, 47, 43, 40, 37, 34];
export const TITLE_STEPS: readonly number[] = [136, 120, 106, 94, 84, 75, 67, 60, 54, 48];
export const OUTLINE_STEPS: readonly number[] = [76, 68, 61, 55, 50, 45, 41, 37, 34, 31];
export const LEMMA_STEPS: readonly number[] = [280, 240, 210, 180, 156, 136, 118, 100, 88];
export const GLOSS_STEPS: readonly number[] = [76, 66, 58, 51, 45, 40];
export const BODY_STEPS: readonly number[] = [38, 35, 32, 29, 27, 25];
const QUOTE_STEPS: readonly number[] = [92, 84, 76, 69, 63, 58, 53, 49, 45, 41, 38, 35];
const COMPARE_STEPS: readonly number[] = [64, 58, 53, 48, 44, 40, 37, 34, 31, 28];
const SECTION_STEPS: readonly number[] = [112, 100, 90, 80, 72, 64, 57, 51];
const CLOSING_STEPS: readonly number[] = [120, 106, 94, 84, 75, 67, 60];

/** Larger steps for the high-contrast theme. */
const BIG_MAIN: readonly number[] = [128, 116, 106, 96, 88, 80, 74, 68, 62, 58];
const BIG_TITLE: readonly number[] = [150, 134, 120, 108, 96, 86, 78, 70];
const BIG_COMPARE: readonly number[] = [76, 68, 62, 56, 50, 46, 42, 38];
const BIG_OUTLINE: readonly number[] = [88, 80, 72, 64, 58, 52, 46, 42];

const display600: TypeRole = { family: 'display', weight: 600 };
const display700: TypeRole = { family: 'display', weight: 700 };
const text400: TypeRole = { family: 'text', weight: 400 };

function layouts(
  align: 'left' | 'center',
  roles: { main: TypeRole; title: TypeRole; quote?: TypeRole; list?: TypeRole },
  steps: Partial<Record<LayoutKind, readonly number[]>> = {},
): Record<LayoutKind, LayoutTokens> {
  const t = (main: TypeRole, s: readonly number[], color: ColorRole = 'text', a = align): LayoutTokens => ({ main, steps: s, align: a, color });
  return {
    title: t(roles.title, steps.title ?? TITLE_STEPS),
    verse: t(roles.main, steps.verse ?? MAIN_STEPS),
    verseRef: t(roles.main, steps.verseRef ?? MAIN_STEPS),
    quote: t(roles.quote ?? roles.main, steps.quote ?? QUOTE_STEPS),
    compare: t(roles.list ?? roles.main, steps.compare ?? COMPARE_STEPS, 'text', 'left'),
    word: t(roles.main, steps.word ?? LEMMA_STEPS),
    outline: t(roles.list ?? roles.main, steps.outline ?? OUTLINE_STEPS, 'text', 'left'),
    section: t(roles.title, steps.section ?? SECTION_STEPS),
    closing: t(roles.title, steps.closing ?? CLOSING_STEPS),
  };
}

/**
 * Portrait padding: the text column ends left of the covered right strip (x ≤ 918 incl. band), the
 * text area ends ~100 px above the covered bottom so the footer line fits in between, and the left
 * margin leaves room for verse numbers in the margin.
 */
const SHARE_PAD: Readonly<Record<LayoutFormat, Padding>> = {
  '16:9': { left: 176, right: 128, top: 112, bottom: 104 },
  '4:3': { left: 128, right: 96, top: 104, bottom: 96 },
  '9:16': { left: 140, right: 96, top: 220, bottom: 600 },
};

function pad(left: number, right: number, top: number, bottom: number, portrait: Padding): Readonly<Record<LayoutFormat, Padding>> {
  return {
    '16:9': { left, right, top, bottom },
    '4:3': { left: Math.round(left * 0.74), right: Math.round(right * 0.74), top, bottom },
    '9:16': portrait,
  };
}

const light = palettes.light;
const dark = palettes.dark;

/**
 * Colourways of the share card: paper white with carmine like the reader, the ink ground with
 * carmine like the app icon, ultramarine and carmine as full grounds. On a neutral ground the band
 * is carmine, on a coloured ground ink.
 */
export const SLIDE_COLORS: Readonly<Record<SlideStyle, SlideColors>> = {
  paper: { ground: light.background, text: light.text, rubric: light.reference, secondary: light.textSecondary, band: light.reference, onBand: light.onSelection, rule: light.separator },
  ink: { ground: light.selection, text: light.onSelection, rubric: dark.reference, secondary: dark.textSecondary, band: light.reference, onBand: light.onSelection, rule: dark.separator },
  ultramarine: { ground: light.accent, text: light.onAccent, rubric: light.onAccent, secondary: light.accentSurface, band: light.selection, onBand: light.onSelection, rule: light.accentSurface },
  carmine: { ground: light.reference, text: light.onSelection, rubric: light.onSelection, secondary: light.highlight, band: light.selection, onBand: light.onSelection, rule: light.highlight },
};

const SOCINUS: SlideTheme = {
  id: 'socinus',
  tone: 'light',
  colors: SLIDE_COLORS.paper,
  chrome: 'band',
  band: 72,
  wordmark: 'band',
  pad: SHARE_PAD,
  measure: 1544,
  sourceMark: 'rule',
  marginNumbers: true,
  accentBar: false,
  cross: false,
  maxVerseChars: 280,
  leading: [1.14, 1.32],
  tracking: [-0.022, -0.006],
  reference: { size: 38, line: 50, weight: 600 },
  detail: { size: 31, line: 42 },
  kicker: { size: 30, tracking: 0.08, weight: 600 },
  layouts: layouts('left', { main: display600, title: display700 }, { quote: MAIN_STEPS }),
};

const THEMES: Readonly<Record<ThemeId, SlideTheme>> = {
  socinus: SOCINUS,
  // Warm paper, quiet sepia-carmine, a hairline above the text and the wordmark in the footer.
  pergament: {
    ...SOCINUS,
    id: 'pergament',
    colors: { ground: '#F6F0E4', text: '#2A2420', rubric: '#8F2D26', secondary: '#6B6157', band: '#F6F0E4', onBand: '#6B6157', rule: '#D8CCB8' },
    chrome: 'topRule',
    band: 0,
    wordmark: 'footer',
    pad: pad(200, 200, 150, 140, { left: 148, right: 168, top: 270, bottom: 600 }),
    measure: 1400,
    sourceMark: 'dash',
    layouts: layouts('left', { main: display600, title: display700 }),
  },
  // Black for dark rooms: white type, carmine accent, everything centred.
  nacht: {
    ...SOCINUS,
    id: 'nacht',
    tone: 'dark',
    colors: { ground: '#08080A', text: '#F3F1EC', rubric: '#F0607A', secondary: '#A09D98', band: '#08080A', onBand: '#A09D98', rule: '#2A2A2E' },
    chrome: 'none',
    band: 0,
    wordmark: 'none',
    pad: pad(200, 200, 140, 130, { left: 120, right: 168, top: 230, bottom: 600 }),
    measure: 1440,
    sourceMark: 'none',
    marginNumbers: false,
    accentBar: true,
    layouts: layouts('center', { main: display600, title: display700 }),
  },
  // Much white, large type set in Inter Text, no decoration at all.
  minimal: {
    ...SOCINUS,
    id: 'minimal',
    colors: { ground: '#FFFFFF', text: '#111111', rubric: '#111111', secondary: '#6E6E6E', band: '#FFFFFF', onBand: '#6E6E6E', rule: '#E5E5E5' },
    chrome: 'none',
    band: 0,
    wordmark: 'none',
    pad: pad(260, 260, 170, 160, { left: 150, right: 190, top: 270, bottom: 620 }),
    measure: 1300,
    sourceMark: 'none',
    marginNumbers: false,
    maxVerseChars: 240,
    leading: [1.12, 1.3],
    tracking: [-0.03, -0.01],
    reference: { size: 34, line: 46, weight: 500 },
    detail: { size: 30, line: 42 },
    kicker: { size: 26, tracking: 0.12, weight: 500 },
    layouts: layouts('left', { main: text400, title: display700, list: text400 }, { verse: [124, 112, 100, 90, 82, 74, 67, 61, 56, 51, 47, 43], verseRef: [124, 112, 100, 90, 82, 74, 67, 61, 56, 51, 47, 43] }),
  },
  // Slate ground, steel-blue rubric, footer line with the wordmark.
  schiefer: {
    ...SOCINUS,
    id: 'schiefer',
    tone: 'dark',
    colors: { ground: '#2C3238', text: '#EEF1F4', rubric: '#A9C3DC', secondary: '#A9B2BC', band: '#2C3238', onBand: '#A9B2BC', rule: '#46505A' },
    chrome: 'footer',
    band: 0,
    wordmark: 'footer',
    pad: pad(190, 190, 130, 170, { left: 140, right: 168, top: 230, bottom: 640 }),
    measure: 1480,
    layouts: layouts('left', { main: display600, title: display700 }),
  },
  // Deep fir green, old gold and cream like the Bible covers; centred, a thin gold frame line.
  tanne: {
    ...SOCINUS,
    id: 'tanne',
    tone: 'dark',
    colors: { ground: '#1D3A2E', text: '#F3EBD6', rubric: '#CDA94F', secondary: '#C3C9B6', band: '#1D3A2E', onBand: '#C3C9B6', rule: '#CDA94F' },
    chrome: 'frame',
    band: 0,
    wordmark: 'none',
    pad: pad(220, 220, 150, 140, { left: 136, right: 176, top: 260, bottom: 610 }),
    measure: 1360,
    sourceMark: 'dash',
    marginNumbers: false,
    cross: true,
    layouts: layouts('center', { main: display600, title: display600 }),
  },
  // Accessibility: black on white, bold and very large, shorter slides, deep blue rubric.
  kontrast: {
    ...SOCINUS,
    id: 'kontrast',
    colors: { ground: '#FFFFFF', text: '#000000', rubric: '#002E9E', secondary: '#1F1F1F', band: '#000000', onBand: '#FFFFFF', rule: '#000000' },
    chrome: 'none',
    band: 0,
    wordmark: 'none',
    pad: pad(120, 120, 90, 90, { left: 124, right: 164, top: 180, bottom: 580 }),
    measure: 1680,
    maxVerseChars: 170,
    leading: [1.16, 1.28],
    tracking: [-0.012, 0],
    reference: { size: 52, line: 66, weight: 600 },
    detail: { size: 42, line: 56 },
    kicker: { size: 40, tracking: 0.06, weight: 600 },
    layouts: layouts(
      'left',
      { main: display700, title: display700, list: display700 },
      { title: BIG_TITLE, verse: BIG_MAIN, verseRef: BIG_MAIN, quote: BIG_MAIN, compare: BIG_COMPARE, outline: BIG_OUTLINE, section: BIG_TITLE, closing: BIG_TITLE },
    ),
  },
  // Paper tone of an old print, iron-gall ink, carmine rubrication and ruled margin lines.
  manuskript: {
    ...SOCINUS,
    id: 'manuskript',
    colors: { ground: '#ECE4D2', text: '#22222D', rubric: '#9C1F2C', secondary: '#5A564E', band: '#ECE4D2', onBand: '#5A564E', rule: '#CFA59C' },
    chrome: 'margin',
    band: 0,
    wordmark: 'footer',
    pad: pad(230, 180, 130, 140, { left: 168, right: 168, top: 230, bottom: 610 }),
    measure: 1420,
    sourceMark: 'none',
    layouts: layouts('left', { main: display600, title: display700 }),
  },
};

/** A theme with its colours; the Socinus theme takes the colourway of `style`. */
export function slideTheme(id: ThemeId | undefined, style: SlideStyle = 'paper'): SlideTheme {
  const theme = THEMES[id ?? 'socinus'] ?? SOCINUS;
  if (theme.id !== 'socinus') return theme;
  return { ...theme, colors: SLIDE_COLORS[style], tone: style === 'paper' ? 'light' : 'dark' };
}

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

// -------------------------------------------------------------------------------------------------
// Contrast (WCAG 2.2)
// -------------------------------------------------------------------------------------------------

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * channel(r ?? 0) + 0.7152 * channel(g ?? 0) + 0.0722 * channel(b ?? 0);
}

export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
