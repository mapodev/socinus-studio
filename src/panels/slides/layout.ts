/**
 * Slide layout for all deck themes (`themes.ts`). The default theme „Socinus“ is the share card of
 * the Socinus Bible (DESIGN §7 „Teilen-Karten“): a text column and a vertical margin band on the
 * right, main text in Inter Display, the source behind a rubric rule.
 *
 * Pure: `layoutSlide` turns a slide into drawing operations on a base canvas (1920×1080 for 16:9,
 * 1440×1080 for 4:3); text widths come from an injected `measure`, so tests run without a canvas.
 * Text takes the largest size step at which everything fits, below the table in 10 % steps. The
 * same operations are painted on canvas (screen, PNG) and set by Typst (vector PDF).
 */
import type { ClosingSlide, CompareSlide, SectionSlide, Slide, SlideFormat, SlideStyle } from './deck';
import { encodeQr } from './qr';
import {
  BODY_STEPS,
  GLOSS_STEPS,
  MAIN_STEPS,
  SLIDE_COLORS,
  slideTheme,
  type ColorRole,
  type FontFamily,
  type LayoutKind,
  type LayoutTokens,
  type SlideColors,
  type SlideTheme,
} from './themes';

export { MAIN_STEPS, SLIDE_COLORS };
export type { ColorRole, FontFamily, SlideColors };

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

export const FORMAT_SIZE: Readonly<Record<SlideFormat, { width: number; height: number }>> = {
  '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
};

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
  ruleWidth: number;
  ruleGap: number;
  citationGap: number;
}

function geometry(theme: SlideTheme, format: SlideFormat, align: 'left' | 'center'): Geo {
  const { width: W, height: H } = FORMAT_SIZE[format];
  const p = theme.pad[format];
  const left = p.left;
  const right = W - p.right - theme.band;
  const avail = right - left;
  const colW = format === '16:9' ? Math.min(avail, theme.measure) : avail;
  const colX = align === 'center' ? left + (avail - colW) / 2 : left;
  const wide = format === '16:9';
  return { W, H, left, right, top: p.top, bottom: H - p.bottom, colX, colW, align, ruleWidth: 6, ruleGap: wide ? 28 : 26, citationGap: wide ? 60 : 52 };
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

function sourceHeight(theme: SlideTheme, g: Geo, src: Source | null): number {
  if (!src || (!src.first && !src.second)) return 0;
  const lines = (src.first ? theme.reference.line : 0) + (src.second ? theme.detail.line : 0);
  return lines + (sourceMark(theme, g) === 'dash' ? DASH.h + DASH.gap : 0);
}

/** The source behind the theme's mark: first line in the rubric colour, second in secondary. */
/** A single line that must fit `maxW`: smaller down to 70 %, then shortened with an ellipsis. */
function fitLine(text: string, font: FontSpec, maxW: number, measure: Measure): { text: string; font: FontSpec } {
  let f = font;
  const min = Math.round(font.size * 0.7);
  while (measure(text, f) > maxW && f.size > min) f = { ...f, size: f.size - 1 };
  let t = text;
  while (t.length > 1 && measure(t, f) > maxW) t = `${t.slice(0, -2).trimEnd()}…`;
  return { text: t, font: f };
}

function pushSource(ops: DrawOp[], theme: SlideTheme, g: Geo, src: Source, top: number, measure: Measure): void {
  const mark = sourceMark(theme, g);
  const h = sourceHeight(theme, g, src);
  let x = g.colX;
  let y = top;
  if (mark === 'rule') {
    ops.push({ t: 'rect', x: g.colX, y: top + 6, w: g.ruleWidth, h: h - 12, color: 'rubric' });
    x = g.colX + g.ruleWidth + g.ruleGap;
  } else if (mark === 'dash') {
    const dx = g.align === 'center' ? g.colX + g.colW / 2 - DASH.w / 2 : g.colX;
    ops.push({ t: 'rect', x: dx, y, w: DASH.w, h: DASH.h, color: 'rubric' });
    y += DASH.h + DASH.gap;
  }
  const at = g.align === 'center' ? { x: g.colX + g.colW / 2, align: 'center' as const } : { x, align: 'left' as const };
  const maxW = g.align === 'center' ? g.colW : g.colX + g.colW - x;
  if (src.first) {
    const line = fitLine(src.first, { family: 'text', weight: theme.reference.weight, size: theme.reference.size }, maxW, measure);
    ops.push({ t: 'text', x: at.x, y: baseline(y, theme.reference.line, theme.reference.size), text: line.text, font: line.font, color: 'rubric', align: at.align });
    y += theme.reference.line;
  }
  if (src.second) {
    const line = fitLine(src.second, { family: 'text', weight: 400, size: theme.detail.size }, maxW, measure);
    ops.push({ t: 'text', x: at.x, y: baseline(y, theme.detail.line, theme.detail.size), text: line.text, font: line.font, color: 'secondary', align: at.align });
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
  const srcH = sourceHeight(theme, g, src);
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
    const size = Math.max(22, Math.min(40, Math.round(fitted.font.size * 0.4)));
    ops.push({
      t: 'text',
      x: g.colX - Math.round(size * 0.75),
      y: baseline(top, fitted.lineHeight, fitted.font.size) - Math.round((fitted.font.size - size) * CAP),
      text: opts.marginLabel,
      font: { family: 'text', weight: 600, size },
      color: 'rubric',
      align: 'right',
    });
  }
  if (src && srcH > 0) pushSource(ops, theme, g, src, top + fitted.height + gap, measure);
  return { size: fitted.font.size, top: blockTop };
}

// -------------------------------------------------------------------------------------------------
// Chrome
// -------------------------------------------------------------------------------------------------

function footerBaseline(theme: SlideTheme, format: SlideFormat, H: number): number {
  return H - theme.pad[format].bottom * 0.42 + (CAP * FOOTER.size) / 2;
}

const frameInset = (format: SlideFormat) => (format === '16:9' ? 52 : 44);

function frame(ops: DrawOp[], theme: SlideTheme, format: SlideFormat, labels: LayoutLabels, footerRef: string): void {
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
      ops.push({ t: 'rect', x: g.left, y: g.bottom + 52, w: g.right - g.left, h: 2, color: 'rule' });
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
  if (labels.wordmark && theme.wordmark === 'band' && theme.band > 0) {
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
  if (labels.wordmark && theme.wordmark === 'footer') {
    ops.push({ t: 'text', x: g.right, y: fy, text: labels.wordmark, font: { family: 'display', weight: 600, size: WORDMARK.size, tracking: 0.04 }, color: 'secondary', align: 'right' });
  }
  if (footerRef) {
    const centre = theme.layouts.verse.align === 'center';
    const font: FontSpec = { family: 'text', weight: FOOTER.weight, size: FOOTER.size };
    const x = centre ? g.left + (g.right - g.left) / 2 : g.left;
    ops.push({ t: 'text', x, y: fy, text: footerRef, font, color: 'secondary', align: centre ? 'center' : 'left' });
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

function layoutClosing(ops: DrawOp[], theme: SlideTheme, g: Geo, format: SlideFormat, slide: ClosingSlide, measure: Measure): number {
  const tokens = theme.layouts.closing;
  // Only finished http(s) links become a QR code (the editor stores what is typed).
  const hasQr = /^https?:\/\/[^\s/]+\.\S+$/i.test(slide.url) && encodeQr(slide.url) !== null;
  const centre = g.align === 'center';
  const qrSize = hasQr ? (centre ? (format === '16:9' ? 250 : 230) : format === '16:9' ? 360 : 300) : 0;
  const caption: FontSpec = { family: 'text', weight: 500, size: 22 };
  const captionH = hasQr ? 46 : 0;
  const crossH = theme.cross ? 92 + 56 : 0;
  const textW = hasQr && !centre ? g.colW - qrSize - 96 : g.colW;
  const availH = g.bottom - g.top - crossH - (hasQr && centre ? qrSize + captionH + 48 : 0);
  const sub = slide.subtitle.trim();
  const title = fitText(slide.title, textW, sub ? availH * 0.55 : availH, tokens.steps, tokens.main, measure, Infinity, theme);
  const body = sub ? fitText(sub, textW, availH - title.height - 36, BODY_STEPS.map((s) => Math.round(s * 1.1)), { family: 'text', weight: 400 }, measure, Infinity, theme) : null;
  const textH = crossH + title.height + (body ? 36 + body.height : 0);
  const blockH = centre && hasQr ? textH + 48 + qrSize + captionH : Math.max(textH, qrSize + captionH);
  let y = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  const top = y;
  if (!centre && hasQr) y = top + Math.max(0, (blockH - textH) / 2);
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
    const qx = centre ? g.colX + g.colW / 2 - qrSize / 2 : g.colX + g.colW - qrSize;
    const qy = centre ? y + 48 : top + Math.max(0, (blockH - qrSize - captionH) / 2);
    pushQr(ops, theme, slide.url, qx, qy, qrSize);
    let text = slide.url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    while (text.length > 8 && measure(text, caption) > qrSize + 80) text = `${text.slice(0, -2)}…`.replace(/……$/, '…');
    ops.push({ t: 'text', x: qx + qrSize / 2, y: qy + qrSize + 34, text, font: caption, color: 'secondary', align: 'center' });
  }
  return title.font.size;
}

function layoutCompare(ops: DrawOp[], theme: SlideTheme, g0: Geo, slide: CompareSlide, measure: Measure): number {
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
  const availH = g.bottom - g.top - kickerLine - 48;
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
  const blockH = kickerLine + 48 + listH;
  const top = g.top + Math.max(0, (g.bottom - g.top - blockH) * 0.44);
  let kx = g.colX;
  if (theme.sourceMark === 'rule') {
    ops.push({ t: 'rect', x: g.colX, y: top + 8, w: g.ruleWidth, h: kickerLine - 16, color: 'rubric' });
    kx = g.colX + g.ruleWidth + g.ruleGap;
  }
  ops.push({ t: 'text', x: kx, y: baseline(top, kickerLine, kicker.size), text: slide.title.toUpperCase(), font: kicker, color: 'rubric', align: 'left' });
  let y = top + kickerLine + 48;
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
  const lemma = fitText(slide.lemma, g.colW, (g.H) * 0.34, tokens.steps, slide.hebrew ? { family: 'hebrew', weight: 500 } : tokens.main, measure, 1, theme);
  const subFont: FontSpec = { family: 'text', weight: 400, size: 40, italic: true };
  const strongFont: FontSpec = { family: 'text', weight: 600, size: 36 };
  const subLine = 56;
  const src = slide.reference ? { first: slide.reference, second: labels.wordStudy } : null;
  const srcH = sourceHeight(theme, g, src);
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
  const translitW = slide.translit ? measure(slide.translit, subFont) + 28 : 0;
  const lineW = translitW + measure(slide.strong, strongFont);
  let x = centre ? g.colX + g.colW / 2 - lineW / 2 : g.colX;
  if (slide.translit) {
    ops.push({ t: 'text', x, y: subY, text: slide.translit, font: subFont, color: 'secondary', align: 'left' });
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
  if (src) pushSource(ops, theme, g, src, y + g.citationGap, measure);
  return lemma.font.size;
}

/** Converts a legacy call (no theme) to the Socinus theme in its paper colourway. */
function themeOf(theme: SlideTheme | undefined): SlideTheme {
  return theme ?? slideTheme('socinus');
}

export function layoutSlide(slide: Slide, format: SlideFormat, labels: LayoutLabels, measure: Measure, theme?: SlideTheme): SlideLayout {
  const th = themeOf(theme);
  const { width: W, height: H } = FORMAT_SIZE[format];
  const ops: DrawOp[] = [];
  const quietRef = slide.kind === 'verse' && slide.quiet ? [slide.reference + (slide.part ? ` · ${slide.part.index}/${slide.part.count}` : ''), slide.edition].filter(Boolean).join(' · ') : '';
  frame(ops, th, format, labels, quietRef);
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
