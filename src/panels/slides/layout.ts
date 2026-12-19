/**
 * Slide layout for all deck themes (`themes.ts`). The default theme „Socinus“ is the share card of
 * the Socinus Bible (DESIGN §7 „Teilen-Karten“): a text column and a vertical margin band on the
 * right, main text in Inter Display, the source behind a rubric rule.
 *
 * Pure: `layoutSlide` turns a slide into drawing operations on a base canvas (1920×1080 for 16:9,
 * 1440×1080 for 4:3, 1080×1920 for the Live Studio's portrait 9:16); text widths come from an
 * injected `measure`, so tests run without a canvas.
 * Text takes the largest size step at which everything fits, below the table in 10 % steps. The
 * same operations are painted on canvas (screen, PNG) and set by Typst (vector PDF).
 *
 * Portrait (9:16) is a layout of its own, not a crop: every text stays inside the region vertical-
 * video apps leave free (`PORTRAIT_COVERED`), sources and headings wrap instead of being cut,
 * comparisons stack their editions, closing slides put the QR code below the text, and the footer
 * line sits above the apps' caption area. Decks never use it; the PDF stays 16:9 or 4:3.
 */
import type { ClosingSlide, CompareSlide, SectionSlide, Slide, SlideStyle } from './deck';
import { encodeQr } from './qr';
import {
  BODY_STEPS,
  GLOSS_STEPS,
  LAYOUT_FORMATS,
  MAIN_STEPS,
  PORTRAIT_COVERED,
  SLIDE_COLORS,
  slideTheme,
  type ColorRole,
  type FontFamily,
  type LayoutFormat,
  type LayoutKind,
  type LayoutTokens,
  type SlideColors,
  type SlideTheme,
} from './themes';

export { LAYOUT_FORMATS, MAIN_STEPS, PORTRAIT_COVERED, SLIDE_COLORS };
export type { ColorRole, FontFamily, LayoutFormat, SlideColors };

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
      align: 'left' | 'right' | 'center';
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

/** Black screen (key B) in every theme. */
export const BLACKOUT_COLOR = '#000000';

export const FORMAT_SIZE: Readonly<Record<LayoutFormat, { width: number; height: number }>> = {
  '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
};

/** Baseline of the portrait footer line: above the covered bottom, below every theme's text area. */
const PORTRAIT_FOOTER = FORMAT_SIZE['9:16'].height - PORTRAIT_COVERED.bottom - 30;

const MIN_FALLBACK = 20;
const WORDMARK = { size: 22, tracking: 0.02 };
const FOOTER = { size: 24, weight: 500 };
/** Cap height of Inter as share of the size; centres glyphs in their line box. */
const CAP = 0.727;

interface Metrics {
  leading: readonly [number, number];
  tracking: readonly [number, number];
}

const SHARE_METRICS: Metrics = { leading: [1.14, 1.32], tracking: [-0.022, -0.006] };

/** Large sizes set tight, small ones more open (interpolated over the step table). */
function lineFactor(size: number, steps: readonly number[], m: Metrics): { line: number; tracking: number } {
  const largest = steps[0] ?? size;
  const smallest = steps.at(-1) ?? size;
  const share = largest === smallest ? 0 : Math.min(1, Math.max(0, (largest - size) / (largest - smallest)));
  return { line: m.leading[0] + (m.leading[1] - m.leading[0]) * share, tracking: m.tracking[0] + (m.tracking[1] - m.tracking[0]) * share };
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
  metrics: Metrics = SHARE_METRICS,
): FittedText {
  const sizes = [...steps];
  let last = steps.at(-1) ?? 24;
  while (last * 0.9 >= MIN_FALLBACK) {
    last = Math.round(last * 0.9);
    sizes.push(last);
  }
  let fitted: FittedText | null = null;
  for (const size of sizes) {
    const f = lineFactor(size, steps, metrics);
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

export interface LayoutLabels {
  /** Wordmark in the band or footer; empty for none. */
  wordmark: string;
  /** Second source line of a word slide („Wortstudie“). */
  wordStudy: string;
  /** Shown while a quote's text is not yet resolved. */
  quotePending: string;
}

// -------------------------------------------------------------------------------------------------
// Geometry
// -------------------------------------------------------------------------------------------------

interface Geo {
  W: number;
  H: number;
  /** Text area without band: left and right edge. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Text column (limited by the theme's measure, centred for centred layouts). */
  colX: number;
  colW: number;
  align: 'left' | 'center';
  portrait: boolean;
  /** Leftmost x any text may reach (margin numbers): the canvas edge, in 9:16 the covered strip. */
  minX: number;
  ruleWidth: number;
  ruleGap: number;
  citationGap: number;
}

function geometry(theme: SlideTheme, format: LayoutFormat, align: 'left' | 'center'): Geo {
  const { width: W, height: H } = FORMAT_SIZE[format];
  const p = theme.pad[format];
  const left = p.left;
  const right = W - p.right - theme.band;
  const avail = right - left;
  const colW = format === '16:9' ? Math.min(avail, theme.measure) : avail;
  const colX = align === 'center' ? left + (avail - colW) / 2 : left;
  const wide = format === '16:9';
  const portrait = format === '9:16';
  return {
    W,
    H,
    left,
    right,
    top: p.top,
    bottom: H - p.bottom,
    colX,
    colW,
    align,
    portrait,
    minX: portrait ? PORTRAIT_COVERED.left : 0,
    ruleWidth: 6,
    ruleGap: wide ? 28 : 26,
    citationGap: wide ? 60 : portrait ? 56 : 52,
  };
}

/** Anchor x of a line in the column for an alignment. */
function anchorX(g: Geo, align: 'left' | 'center', rtl = false, x = g.colX, w = g.colW): { x: number; align: 'left' | 'right' | 'center' } {
  if (align === 'center') return { x: x + w / 2, align: 'center' };
  return rtl ? { x: x + w, align: 'right' } : { x, align: 'left' };
}

function pushLines(ops: DrawOp[], f: FittedText, top: number, color: ColorRole, at: { x: number; align: 'left' | 'right' | 'center' }, rtl = false): void {
  f.lines.forEach((line, i) => {
    ops.push({ t: 'text', x: at.x, y: baseline(top + i * f.lineHeight, f.lineHeight, f.font.size), text: line, font: f.font, color, align: at.align, ...(rtl ? { rtl } : {}) });
  });
}

// -------------------------------------------------------------------------------------------------
// Source block (reference + edition, author + work)
// -------------------------------------------------------------------------------------------------

interface Source {
  first: string;
  second: string;
}

const DASH = { w: 56, h: 4, gap: 26 };

function sourceMark(theme: SlideTheme, g: Geo): 'rule' | 'dash' | 'none' {
  if (theme.sourceMark === 'rule' && g.align === 'center') return 'dash';
  return theme.sourceMark;
}

/** `text` shortened with an ellipsis until it fits `maxW`. */
function shorten(text: string, font: FontSpec, maxW: number, measure: Measure): string {
  let t = text;
  while (t.length > 1 && measure(t, font) > maxW) t = `${t.slice(0, -2).trimEnd()}…`;
  return t;
}

/** A single line that must fit `maxW`: smaller down to 70 %, then shortened with an ellipsis. */
function fitLine(text: string, font: FontSpec, maxW: number, measure: Measure): { text: string; font: FontSpec } {
  let f = font;
  const min = Math.round(font.size * 0.7);
  while (measure(text, f) > maxW && f.size > min) f = { ...f, size: f.size - 1 };
  return { text: shorten(text, f, maxW, measure), font: f };
}

/**
 * A label line (source, heading) within `maxW`: in the deck formats one line, set smaller and then
 * shortened; in portrait wrapped at full size to at most `most` lines, the last one shortened.
 */
function labelLines(text: string, font: FontSpec, maxW: number, most: number, g: Geo, measure: Measure): { text: string; font: FontSpec }[] {
  if (!g.portrait) return [fitLine(text, font, maxW, measure)];
  const lines = wrapText(text, maxW, font, measure);
  const kept = lines.length > most ? [...lines.slice(0, most - 1), lines.slice(most - 1).join(' ')] : lines;
  return kept.map((t) => ({ text: shorten(t, font, maxW, measure), font }));
}

interface SourceLine {
  text: string;
  font: FontSpec;
  color: ColorRole;
  /** Line box height and the size its baseline is placed for (the theme's, also when set smaller). */
  line: number;
  size: number;
}

interface SourceBlock {
  lines: SourceLine[];
  height: number;
}

/** The source set for the column: first part in the rubric colour, second in secondary. */
function sourceBlock(theme: SlideTheme, g: Geo, src: Source | null, measure: Measure): SourceBlock | null {
  if (!src || (!src.first && !src.second)) return null;
  const mark = sourceMark(theme, g);
  const maxW = g.align === 'center' || mark !== 'rule' ? g.colW : g.colW - g.ruleWidth - g.ruleGap;
  const lines: SourceLine[] = [];
  const add = (text: string, font: FontSpec, color: ColorRole, box: { line: number; size: number }, most: number) => {
    if (text) for (const l of labelLines(text, font, maxW, most, g, measure)) lines.push({ ...l, color, line: box.line, size: box.size });
  };
  add(src.first, { family: 'text', weight: theme.reference.weight, size: theme.reference.size }, 'rubric', theme.reference, 4);
  add(src.second, { family: 'text', weight: 400, size: theme.detail.size }, 'secondary', theme.detail, 4);
  const height = lines.reduce((a, l) => a + l.line, 0) + (mark === 'dash' ? DASH.h + DASH.gap : 0);
  return { lines, height };
}

function pushSource(ops: DrawOp[], theme: SlideTheme, g: Geo, block: SourceBlock, top: number): void {
  const mark = sourceMark(theme, g);
  let x = g.colX;
  let y = top;
  if (mark === 'rule') {
    ops.push({ t: 'rect', x: g.colX, y: top + 6, w: g.ruleWidth, h: block.height - 12, color: 'rubric' });
    x = g.colX + g.ruleWidth + g.ruleGap;
  } else if (mark === 'dash') {
    const dx = g.align === 'center' ? g.colX + g.colW / 2 - DASH.w / 2 : g.colX;
    ops.push({ t: 'rect', x: dx, y, w: DASH.w, h: DASH.h, color: 'rubric' });
    y += DASH.h + DASH.gap;
  }
  const at = g.align === 'center' ? { x: g.colX + g.colW / 2, align: 'center' as const } : { x, align: 'left' as const };
  for (const l of block.lines) {
    ops.push({ t: 'text', x: at.x, y: baseline(y, l.line, l.size), text: l.text, font: l.font, color: l.color, align: at.align });
    y += l.line;
  }
}

const BAR = { w: 72, h: 6, gap: 40 };

/** Main text plus source, vertically centred a little above the middle. Returns the main size. */
function textWithSource(
  ops: DrawOp[],
  theme: SlideTheme,
  g: Geo,
  text: string,
  src: Source | null,
  measure: Measure,
  tokens: LayoutTokens,
  opts: { color?: ColorRole; marginLabel?: string; bar?: boolean; lead?: number } = {},
): { size: number; top: number } {
  const source = sourceBlock(theme, g, src, measure);
  const srcH = source?.height ?? 0;
  const gap = srcH > 0 ? g.citationGap : 0;
  const barH = (opts.bar ? BAR.h + BAR.gap : 0) + (opts.lead ?? 0);
  const availH = g.bottom - g.top - srcH - gap - barH;
  const rtl = HEBREW.test(text) || tokens.main.family === 'hebrew';
  const family: FontFamily = rtl ? 'hebrew' : tokens.main.family;
  const weight = rtl ? 500 : tokens.main.weight;
  const fitted = fitText(text, g.colW, availH, tokens.steps, { family, weight, ...(tokens.main.italic ? { italic: true } : {}) }, measure, Infinity, theme);
  const blockH = barH + fitted.height + gap + srcH;
  const blockTop = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  let top = blockTop + (opts.lead ?? 0);
  if (opts.bar) {
    const x = g.align === 'center' ? g.colX + g.colW / 2 - BAR.w / 2 : g.colX;
    ops.push({ t: 'rect', x, y: top, w: BAR.w, h: BAR.h, color: 'rubric' });
    top += BAR.h + BAR.gap;
  }
  pushLines(ops, fitted, top, opts.color ?? tokens.color, anchorX(g, g.align, rtl), rtl);
  if (opts.marginLabel && g.align === 'left' && theme.marginNumbers) {
    const label = opts.marginLabel;
    let size = Math.max(22, Math.min(40, Math.round(fitted.font.size * 0.4)));
    // Portrait: a long label („8,28“, „119“) in the narrow margin is set smaller instead of
    // reaching into the covered strip.
    while (g.portrait && size > 16 && g.colX - Math.round(size * 0.75) - measure(label, { family: 'text', weight: 600, size }) < g.minX) size--;
    ops.push({
      t: 'text',
      x: g.colX - Math.round(size * 0.75),
      y: baseline(top, fitted.lineHeight, fitted.font.size) - Math.round((fitted.font.size - size) * CAP),
      text: label,
      font: { family: 'text', weight: 600, size },
      color: 'rubric',
      align: 'right',
    });
  }
  if (source) pushSource(ops, theme, g, source, top + fitted.height + gap);
  return { size: fitted.font.size, top: blockTop };
}

// -------------------------------------------------------------------------------------------------
// Chrome
// -------------------------------------------------------------------------------------------------

function footerBaseline(theme: SlideTheme, format: LayoutFormat, H: number): number {
  if (format === '9:16') return PORTRAIT_FOOTER;
  return H - theme.pad[format].bottom * 0.42 + (CAP * FOOTER.size) / 2;
}

const frameInset = (format: LayoutFormat) => (format === '16:9' ? 52 : 44);

function frame(ops: DrawOp[], theme: SlideTheme, format: LayoutFormat, labels: LayoutLabels, footerRef: string, measure: Measure): void {
  const g = geometry(theme, format, 'left');
  const { W, H } = g;
  ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, color: 'ground' });
  switch (theme.chrome) {
    case 'band':
      ops.push({ t: 'rect', x: W - theme.band, y: 0, w: theme.band, h: H, color: 'band' });
      break;
    case 'topRule':
      ops.push({ t: 'rect', x: g.left, y: g.top - 64, w: g.right - g.left, h: 2, color: 'rule' });
      break;
    case 'footer':
      // Portrait: the same distance to the footer line as in 16:9, above the covered bottom.
      ops.push({ t: 'rect', x: g.left, y: g.portrait ? PORTRAIT_FOOTER - 56 : g.bottom + 52, w: g.right - g.left, h: 2, color: 'rule' });
      break;
    case 'frame': {
      const inset = frameInset(format);
      const t = 3;
      ops.push({ t: 'rect', x: inset, y: inset, w: W - 2 * inset, h: t, color: 'rule' });
      ops.push({ t: 'rect', x: inset, y: H - inset - t, w: W - 2 * inset, h: t, color: 'rule' });
      ops.push({ t: 'rect', x: inset, y: inset, w: t, h: H - 2 * inset, color: 'rule' });
      ops.push({ t: 'rect', x: W - inset - t, y: inset, w: t, h: H - 2 * inset, color: 'rule' });
      break;
    }
    case 'margin':
      ops.push({ t: 'rect', x: g.left - 60, y: 0, w: 2, h: H, color: 'rule' });
      ops.push({ t: 'rect', x: g.left - 50, y: 0, w: 2, h: H, color: 'rule' });
      break;
    case 'none':
      break;
  }
  // Portrait: the band lies in the strip the apps cover, so its wordmark moves to the footer line.
  const bandMark = labels.wordmark && theme.wordmark === 'band' && theme.band > 0;
  if (bandMark && !g.portrait) {
    const font: FontSpec = { family: 'display', weight: 600, size: WORDMARK.size, tracking: WORDMARK.tracking };
    ops.push({
      t: 'text',
      x: W - theme.band / 2 + (CAP * WORDMARK.size) / 2,
      y: H - theme.pad[format].bottom,
      text: labels.wordmark,
      font,
      color: 'onBand',
      align: 'left',
      rotate: -Math.PI / 2,
    });
  }
  // Inside a frame the footer line sits above the bottom frame line.
  const fy = theme.chrome === 'frame' ? Math.min(footerBaseline(theme, format, H), H - frameInset(format) - 3 - 30) : footerBaseline(theme, format, H);
  const markFont: FontSpec = { family: 'display', weight: 600, size: WORDMARK.size, tracking: 0.04 };
  const footerMark = labels.wordmark && (theme.wordmark === 'footer' || (bandMark && g.portrait));
  if (footerMark) ops.push({ t: 'text', x: g.right, y: fy, text: labels.wordmark, font: markFont, color: 'secondary', align: 'right' });
  if (footerRef) {
    const centre = theme.layouts.verse.align === 'center';
    const x = centre ? g.left + (g.right - g.left) / 2 : g.left;
    const font: FontSpec = { family: 'text', weight: FOOTER.weight, size: FOOTER.size };
    // Portrait: a long reference is set smaller (or shortened) rather than run into the wordmark.
    const maxW = g.right - g.left - (footerMark ? measure(labels.wordmark, markFont) + 48 : 0);
    const line = g.portrait ? fitLine(footerRef, font, maxW, measure) : { text: footerRef, font };
    ops.push({ t: 'text', x, y: fy, text: line.text, font: line.font, color: 'secondary', align: centre ? 'center' : 'left' });
  }
}

// -------------------------------------------------------------------------------------------------
// Layout kinds
// -------------------------------------------------------------------------------------------------

const HEBREW = /[֐-׿]/u;

/** The layout a slide uses (`null` for blank slides). */
export function layoutKindOf(slide: Slide): LayoutKind | null {
  switch (slide.kind) {
    case 'verse':
      return slide.quiet ? 'verse' : 'verseRef';
    case 'blank':
      return null;
    default:
      return slide.kind;
  }
}

/** A plain straight cross (Tannengrün theme), its top at `top`; returns its height. */
function pushCross(ops: DrawOp[], cx: number, top: number): number {
  const h = 92;
  const w = 58;
  const t = 7;
  ops.push({ t: 'rect', x: cx - t / 2, y: top, w: t, h, color: 'rubric' });
  ops.push({ t: 'rect', x: cx - w / 2, y: top + 26, w, h: t, color: 'rubric' });
  return h;
}

function layoutTitle(ops: DrawOp[], theme: SlideTheme, g: Geo, slide: { title: string; subtitle: string }, measure: Measure): number {
  const src = slide.subtitle ? { first: slide.subtitle, second: '' } : null;
  const crossH = theme.cross ? 92 + 64 : 0;
  const r = textWithSource(ops, theme, g, slide.title, src, measure, theme.layouts.title, { bar: theme.accentBar, lead: crossH });
  if (theme.cross) pushCross(ops, g.align === 'center' ? g.colX + g.colW / 2 : g.colX + 29, r.top);
  return r.size;
}

function layoutSection(ops: DrawOp[], theme: SlideTheme, g: Geo, slide: SectionSlide, measure: Measure): number {
  const tokens = theme.layouts.section;
  const at = anchorX(g, g.align);
  const numSize = Math.round((tokens.steps[0] ?? 112) * 1.55);
  const numLine = Math.round(numSize * 1.02);
  const hasNum = slide.number.trim() !== '';
  const sub = slide.subtitle.trim();
  const availH = g.bottom - g.top - (hasNum ? numLine + 28 : 0);
  const title = fitText(slide.title, g.colW, sub ? availH * 0.5 : availH, tokens.steps, tokens.main, measure, Infinity, theme);
  const body = sub
    ? fitText(sub, g.colW, availH - title.height - 40, BODY_STEPS.map((s) => Math.round(s * 1.15)), { family: 'text', weight: 400 }, measure, Infinity, theme)
    : null;
  const blockH = (hasNum ? numLine + 28 : 0) + title.height + (body ? 40 + body.height : 0);
  let y = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  if (hasNum) {
    const font: FontSpec = { family: 'display', weight: 700, size: numSize, tracking: -0.03 };
    ops.push({ t: 'text', x: at.x, y: baseline(y, numLine, numSize), text: slide.number, font, color: 'rubric', align: at.align });
    y += numLine + 28;
  }
  pushLines(ops, title, y, tokens.color, at);
  y += title.height;
  if (body) pushLines(ops, body, y + 40, 'secondary', at);
  return title.font.size;
}

/** QR modules as rectangles (runs per row); dark themes get a light panel. */
function pushQr(ops: DrawOp[], theme: SlideTheme, url: string, x: number, y: number, size: number): boolean {
  const qr = encodeQr(url);
  if (!qr) return false;
  const quiet = 3;
  const n = qr.length;
  const m = size / (n + 2 * quiet);
  const dark: ColorRole = theme.tone === 'dark' ? 'ground' : 'text';
  if (theme.tone === 'dark') ops.push({ t: 'rect', x, y, w: size, h: size, color: 'text' });
  for (let r = 0; r < n; r++) {
    const row = qr[r] as boolean[];
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && row[c]) c++;
      // A hair of overlap hides seams between rows when the canvas is scaled.
      ops.push({ t: 'rect', x: x + (quiet + start) * m, y: y + (quiet + r) * m, w: (c - start) * m, h: m + 0.6, color: dark });
    }
  }
  return true;
}

function layoutClosing(ops: DrawOp[], theme: SlideTheme, g: Geo, format: LayoutFormat, slide: ClosingSlide, measure: Measure): number {
  const tokens = theme.layouts.closing;
  // Only finished http(s) links become a QR code (the editor stores what is typed).
  const hasQr = /^https?:\/\/[^\s/]+\.\S+$/i.test(slide.url) && encodeQr(slide.url) !== null;
  const centre = g.align === 'center';
  // Centred layouts and portrait put the QR code below the text, the others beside it.
  const stacked = centre || g.portrait;
  const qrSize = hasQr ? (g.portrait ? 280 : centre ? (format === '16:9' ? 250 : 230) : format === '16:9' ? 360 : 300) : 0;
  const caption: FontSpec = { family: 'text', weight: 500, size: 22 };
  const captionH = hasQr ? 46 : 0;
  const crossH = theme.cross ? 92 + 56 : 0;
  const textW = hasQr && !stacked ? g.colW - qrSize - 96 : g.colW;
  const availH = g.bottom - g.top - crossH - (hasQr && stacked ? qrSize + captionH + 48 : 0);
  const sub = slide.subtitle.trim();
  const title = fitText(slide.title, textW, sub ? availH * 0.55 : availH, tokens.steps, tokens.main, measure, Infinity, theme);
  const body = sub ? fitText(sub, textW, availH - title.height - 36, BODY_STEPS.map((s) => Math.round(s * 1.1)), { family: 'text', weight: 400 }, measure, Infinity, theme) : null;
  const textH = crossH + title.height + (body ? 36 + body.height : 0);
  const blockH = stacked && hasQr ? textH + 48 + qrSize + captionH : Math.max(textH, qrSize + captionH);
  let y = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  const top = y;
  if (!stacked && hasQr) y = top + Math.max(0, (blockH - textH) / 2);
  const at = anchorX(g, g.align, false, g.colX, textW);
  if (theme.cross) {
    pushCross(ops, centre ? g.colX + g.colW / 2 : g.colX + 29, y);
    y += crossH;
  }
  pushLines(ops, title, y, tokens.color, at);
  y += title.height;
  if (body) {
    pushLines(ops, body, y + 36, 'secondary', at);
    y += 36 + body.height;
  }
  if (hasQr) {
    const qx = centre ? g.colX + g.colW / 2 - qrSize / 2 : stacked ? g.colX : g.colX + g.colW - qrSize;
    const qy = stacked ? y + 48 : top + Math.max(0, (blockH - qrSize - captionH) / 2);
    pushQr(ops, theme, slide.url, qx, qy, qrSize);
    let text = slide.url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    while (text.length > 8 && measure(text, caption) > qrSize + 80) text = `${text.slice(0, -2)}…`.replace(/……$/, '…');
    ops.push({ t: 'text', x: qx + qrSize / 2, y: qy + qrSize + 34, text, font: caption, color: 'secondary', align: 'center' });
  }
  return title.font.size;
}

/** Portrait comparison: the editions one below the other, each with its label and rule, one size for all. */
function layoutCompareStacked(ops: DrawOp[], theme: SlideTheme, g0: Geo, slide: CompareSlide, measure: Measure): number {
  const tokens = theme.layouts.compare;
  const g: Geo = { ...g0, colX: g0.left, colW: g0.right - g0.left };
  const cols = slide.columns.slice(0, 3);
  const head = { size: Math.round(theme.reference.size * 1.1), line: Math.round(theme.reference.line * 1.1) };
  const label: FontSpec = { family: 'small', weight: 600, size: Math.round(theme.kicker.size * 0.82), tracking: 0.06 };
  const labelLine = Math.round(label.size * 1.5);
  const headerH = slide.reference ? head.line + 44 : 0;
  const columnTop = labelLine + 18 + 26;
  const blockGap = 52;
  const chromeH = headerH + cols.length * columnTop + Math.max(0, cols.length - 1) * blockGap;
  const availH = g.bottom - g.top - chromeH;
  const sizes = [...tokens.steps];
  for (let s = (tokens.steps.at(-1) ?? 28) * 0.9; s >= MIN_FALLBACK; s *= 0.9) sizes.push(Math.round(s));
  let fitted: FittedText[] = [];
  for (const size of sizes) {
    fitted = cols.map((c) => fitText(c.text || '…', g.colW, Infinity, [size], HEBREW.test(c.text) ? { family: 'hebrew', weight: 500 } : tokens.main, measure, Infinity, theme));
    if (fitted.reduce((a, f) => a + f.height, 0) <= availH) break;
  }
  const blockH = chromeH + fitted.reduce((a, f) => a + f.height, 0);
  let y = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.4);
  if (slide.reference) {
    const at = g0.align === 'center' ? { x: g.colX + g.colW / 2, align: 'center' as const } : { x: g.colX, align: 'left' as const };
    const ref = fitLine(slide.reference, { family: 'display', weight: 600, size: head.size }, g.colW, measure);
    ops.push({ t: 'text', x: at.x, y: baseline(y, head.line, head.size), text: ref.text, font: ref.font, color: 'rubric', align: at.align });
    y += headerH;
  }
  cols.forEach((c, i) => {
    const f = fitted[i];
    if (!f) return;
    const name = fitLine(c.edition.toUpperCase(), label, g.colW, measure);
    ops.push({ t: 'text', x: g.colX, y: baseline(y, labelLine, label.size), text: name.text, font: name.font, color: 'secondary', align: 'left' });
    ops.push({ t: 'rect', x: g.colX, y: y + labelLine + 16, w: g.colW, h: 2, color: 'rule' });
    const rtl = HEBREW.test(c.text);
    pushLines(ops, f, y + columnTop, c.text ? tokens.color : 'secondary', rtl ? { x: g.colX + g.colW, align: 'right' } : { x: g.colX, align: 'left' }, rtl);
    y += columnTop + f.height + blockGap;
  });
  return fitted[0]?.font.size ?? 0;
}

function layoutCompare(ops: DrawOp[], theme: SlideTheme, g0: Geo, slide: CompareSlide, measure: Measure): number {
  if (g0.portrait) return layoutCompareStacked(ops, theme, g0, slide, measure);
  const tokens = theme.layouts.compare;
  // Comparisons use the whole text area, whatever the measure.
  const g: Geo = { ...g0, colX: g0.left, colW: g0.right - g0.left };
  const n = Math.max(1, Math.min(3, slide.columns.length));
  const gutter = g.W > 1600 ? 72 : 56;
  const colW = (g.colW - gutter * (n - 1)) / n;
  const head = { size: Math.round(theme.reference.size * 1.1), line: Math.round(theme.reference.line * 1.1) };
  const label: FontSpec = { family: 'small', weight: 600, size: Math.round(theme.kicker.size * 0.82), tracking: 0.06 };
  const labelLine = Math.round(label.size * 1.5);
  const headerH = slide.reference ? head.line + 44 : 0;
  const columnTop = labelLine + 18 + 30;
  const availH = g.bottom - g.top - headerH - columnTop;
  const sizes = [...tokens.steps];
  for (let s = (tokens.steps.at(-1) ?? 28) * 0.9; s >= MIN_FALLBACK; s *= 0.9) sizes.push(Math.round(s));
  let fitted: FittedText[] = [];
  for (const size of sizes) {
    fitted = slide.columns.slice(0, n).map((c) => {
      const rtl = HEBREW.test(c.text);
      return fitText(c.text || '…', colW, Infinity, [size], rtl ? { family: 'hebrew', weight: 500 } : tokens.main, measure, Infinity, theme);
    });
    if (fitted.every((f) => f.height <= availH)) break;
  }
  const textH = Math.max(0, ...fitted.map((f) => f.height));
  const blockH = headerH + columnTop + textH;
  let y = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.4);
  if (slide.reference) {
    const at = g0.align === 'center' ? { x: g.colX + g.colW / 2, align: 'center' as const } : { x: g.colX, align: 'left' as const };
    ops.push({ t: 'text', x: at.x, y: baseline(y, head.line, head.size), text: slide.reference, font: { family: 'display', weight: 600, size: head.size }, color: 'rubric', align: at.align });
    y += headerH;
  }
  slide.columns.slice(0, n).forEach((c, i) => {
    const x = g.colX + i * (colW + gutter);
    let name = c.edition.toUpperCase();
    while (name.length > 4 && measure(name, label) > colW) name = `${name.slice(0, -2)}…`.replace(/……$/, '…');
    ops.push({ t: 'text', x, y: baseline(y, labelLine, label.size), text: name, font: label, color: 'secondary', align: 'left' });
    ops.push({ t: 'rect', x, y: y + labelLine + 16, w: colW, h: 2, color: 'rule' });
    const f = fitted[i];
    if (f) {
      const rtl = HEBREW.test(c.text);
      pushLines(ops, f, y + columnTop, c.text ? tokens.color : 'secondary', rtl ? { x: x + colW, align: 'right' } : { x, align: 'left' }, rtl);
    }
  });
  return fitted[0]?.font.size ?? 0;
}

function layoutOutline(ops: DrawOp[], theme: SlideTheme, g: Geo, slide: Extract<Slide, { kind: 'outline' }>, measure: Measure): number {
  const tokens = theme.layouts.outline;
  const kicker: FontSpec = { family: 'text', weight: theme.kicker.weight, size: theme.kicker.size, tracking: theme.kicker.tracking };
  const kickerLine = Math.round(theme.kicker.size * 1.47);
  const kx = theme.sourceMark === 'rule' ? g.colX + g.ruleWidth + g.ruleGap : g.colX;
  const heading = slide.title.toUpperCase();
  const heads = g.portrait ? labelLines(heading, kicker, g.colX + g.colW - kx, 2, g, measure) : [{ text: heading, font: kicker }];
  const kickerH = heads.length * kickerLine;
  const availH = g.bottom - g.top - kickerH - 48;
  const numbered = slide.numbered !== false;
  const lead = (size: number) => Math.round(size * (numbered ? 1.3 : 1.0));
  // Fit all items together: one size for the whole list.
  let chosen: { size: number; items: FittedText[]; gap: number } | null = null;
  const sizes = [...tokens.steps, 28, 25, 22];
  for (const size of sizes) {
    const items = slide.items.map((it) => fitText(it, g.colW - lead(size), Infinity, [size], tokens.main, measure, Infinity, theme));
    const gap = Math.round(size * 0.55);
    const total = items.reduce((a, f) => a + f.height, 0) + gap * Math.max(0, items.length - 1);
    chosen = { size, items, gap };
    if (total <= availH) break;
  }
  const list = chosen ?? { size: 30, items: [], gap: 16 };
  const listH = list.items.reduce((a, f) => a + f.height, 0) + list.gap * Math.max(0, list.items.length - 1);
  const blockH = kickerH + 48 + listH;
  const top = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  if (theme.sourceMark === 'rule') ops.push({ t: 'rect', x: g.colX, y: top + 8, w: g.ruleWidth, h: kickerH - 16, color: 'rubric' });
  heads.forEach((head, i) => {
    ops.push({ t: 'text', x: kx, y: baseline(top + i * kickerLine, kickerLine, kicker.size), text: head.text, font: head.font, color: 'rubric', align: 'left' });
  });
  let y = top + kickerH + 48;
  list.items.forEach((f, i) => {
    const dim = slide.active !== null && slide.active !== i;
    const by = baseline(y, f.lineHeight, f.font.size);
    if (numbered) {
      const numFont: FontSpec = { family: 'text', weight: 600, size: Math.round(list.size * 0.62) };
      ops.push({ t: 'text', x: g.colX, y: by, text: String(i + 1), font: numFont, color: dim ? 'secondary' : 'rubric', align: 'left' });
    } else {
      const b = Math.max(8, Math.round(list.size * 0.2));
      ops.push({ t: 'rect', x: g.colX + 2, y: by - (CAP * f.font.size) / 2 - b / 2, w: b, h: b, color: dim ? 'secondary' : 'rubric' });
    }
    pushLines(ops, f, y, dim ? 'secondary' : tokens.color, { x: g.colX + lead(list.size), align: 'left' });
    y += f.height + list.gap;
  });
  return list.size;
}

function layoutWord(ops: DrawOp[], theme: SlideTheme, g: Geo, slide: Extract<Slide, { kind: 'word' }>, labels: LayoutLabels, measure: Measure): number {
  const tokens = theme.layouts.word;
  const H = g.bottom - g.top;
  const centre = g.align === 'center';
  const lemma = fitText(slide.lemma, g.colW, Math.min(g.W, g.H) * 0.34, tokens.steps, slide.hebrew ? { family: 'hebrew', weight: 500 } : tokens.main, measure, 1, theme);
  const subFont: FontSpec = { family: 'text', weight: 400, size: 40, italic: true };
  const strongFont: FontSpec = { family: 'text', weight: 600, size: 36 };
  const subLine = 56;
  const src = slide.reference ? { first: slide.reference, second: labels.wordStudy } : null;
  const source = sourceBlock(theme, g, src, measure);
  const srcH = source?.height ?? 0;
  const restH = H - lemma.height - subLine - 40 - (src ? srcH + g.citationGap : 0);
  const glossRole = theme.layouts.verseRef.main;
  const gloss = slide.gloss ? fitText(slide.gloss, g.colW, restH * 0.45, GLOSS_STEPS, glossRole, measure, Infinity, theme) : null;
  const bodyH = restH - (gloss ? gloss.height + 28 : 0);
  const body = slide.meaning ? fitText(slide.meaning, g.colW, bodyH, BODY_STEPS, { family: 'text', weight: 400 }, measure, Infinity, theme) : null;
  const blockH = lemma.height + subLine + 40 + (gloss ? gloss.height + 28 : 0) + (body ? body.height : 0) + (src ? g.citationGap + srcH : 0);
  let y = g.top + Math.max(0, (H - blockH) * 0.44);
  pushLines(ops, lemma, y, tokens.color, anchorX(g, g.align, slide.hebrew), slide.hebrew);
  y += lemma.height;
  const subY = baseline(y, subLine, subFont.size);
  const strongW = measure(slide.strong, strongFont);
  // Portrait: a long transliteration in the narrow column is set smaller instead of pushing the
  // number out.
  const translit = !slide.translit ? null : g.portrait ? fitLine(slide.translit, subFont, g.colW - strongW - 28, measure) : { text: slide.translit, font: subFont };
  const translitW = translit ? measure(translit.text, translit.font) + 28 : 0;
  const lineW = translitW + strongW;
  let x = centre ? g.colX + g.colW / 2 - lineW / 2 : g.colX;
  if (translit) {
    ops.push({ t: 'text', x, y: subY, text: translit.text, font: translit.font, color: 'secondary', align: 'left' });
    x += translitW;
  }
  ops.push({ t: 'text', x, y: subY, text: slide.strong, font: strongFont, color: 'rubric', align: 'left' });
  y += subLine + 40;
  if (gloss) {
    pushLines(ops, gloss, y, tokens.color, anchorX(g, g.align));
    y += gloss.height + 28;
  }
  if (body) {
    pushLines(ops, body, y, 'secondary', anchorX(g, g.align));
    y += body.height;
  }
  if (source) pushSource(ops, theme, g, source, y + g.citationGap);
  return lemma.font.size;
}

/** Converts a legacy call (no theme) to the Socinus theme in its paper colourway. */
function themeOf(theme: SlideTheme | undefined): SlideTheme {
  return theme ?? slideTheme('socinus');
}

export function layoutSlide(slide: Slide, format: LayoutFormat, labels: LayoutLabels, measure: Measure, theme?: SlideTheme): SlideLayout {
  const th = themeOf(theme);
  const { width: W, height: H } = FORMAT_SIZE[format];
  const ops: DrawOp[] = [];
  const quietRef = slide.kind === 'verse' && slide.quiet ? [slide.reference + (slide.part ? ` · ${slide.part.index}/${slide.part.count}` : ''), slide.edition].filter(Boolean).join(' · ') : '';
  frame(ops, th, format, labels, quietRef, measure);
  const kind = layoutKindOf(slide);
  const g = geometry(th, format, kind ? th.layouts[kind].align : 'left');
  let mainSize = 0;

  switch (slide.kind) {
    case 'blank':
      break;
    case 'verse': {
      const tokens = th.layouts[slide.quiet ? 'verse' : 'verseRef'];
      const part = slide.part ? ` · ${slide.part.index}/${slide.part.count}` : '';
      const src = slide.quiet ? null : { first: `${slide.reference}${part}`, second: slide.edition };
      mainSize = textWithSource(ops, th, g, slide.text, src, measure, tokens, {
        marginLabel: slide.part && slide.part.index > 1 ? '' : slide.verseLabel,
        bar: th.accentBar && !slide.quiet,
      }).size;
      break;
    }
    case 'quote': {
      const text = slide.text || labels.quotePending;
      mainSize = textWithSource(ops, th, g, text, { first: slide.author, second: slide.work }, measure, th.layouts.quote, {
        color: slide.text ? th.layouts.quote.color : 'secondary',
        bar: th.accentBar,
      }).size;
      break;
    }
    case 'title':
      mainSize = layoutTitle(ops, th, g, slide, measure);
      break;
    case 'outline':
      mainSize = layoutOutline(ops, th, g, slide, measure);
      break;
    case 'word':
      mainSize = layoutWord(ops, th, g, slide, labels, measure);
      break;
    case 'compare':
      mainSize = layoutCompare(ops, th, g, slide, measure);
      break;
    case 'section':
      mainSize = layoutSection(ops, th, g, slide, measure);
      break;
    case 'closing':
      mainSize = layoutClosing(ops, th, g, format, slide, measure);
      break;
  }
  return { width: W, height: H, ops, mainSize };
}

/** Colours of a deck's theme (Socinus: colourway `style`). */
export function deckColors(theme: SlideTheme | undefined, style: SlideStyle = 'paper'): SlideColors {
  return theme?.colors ?? SLIDE_COLORS[style];
}
