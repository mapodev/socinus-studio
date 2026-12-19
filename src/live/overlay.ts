/**
 * Verse lower third of the Live Studio (docs/livestream/PLAN.md §2.1): reference and edition in
 * the top row, the verse text below, on a band at the bottom of its box. Typography and colours of
 * the slides and share cards (`--font-*` families via `cssFont`, the four share-card colourways of
 * `SLIDE_COLORS`), so stream, presentation and share card look alike. The text is painted on a
 * canvas, never put into the DOM (PLAN §3 no. 4).
 *
 * Package E paints it into the box of a verse layer (`sources/verse.ts`).
 */
import { wrapText, type FontSpec, type Measure } from '../panels/slides/layout';
import { cssFont } from '../panels/slides/render';
import { SLIDE_COLORS } from '../panels/slides/themes';
import { defaultZones, safeEdges } from './content/safe';
import type { VerseStyle } from './scene/model';
import type { PlatformZone } from './scene/snap';
import type { Size } from './scene/transform';

export interface LowerThird {
  reference: string;
  text: string;
  edition: string;
}

export interface PlacedLine {
  text: string;
  x: number;
  /** Baseline. */
  y: number;
  font: FontSpec;
  color: 'text' | 'rubric' | 'secondary';
  align: 'left' | 'right';
}

export interface LowerThirdLayout {
  band: { x: number; y: number; w: number; h: number };
  lines: PlacedLine[];
}

export interface LowerThirdOptions {
  /** Share-card colourway (default `ink`, the 0.4.x look). */
  style?: VerseStyle;
  /**
   * Output pixels per pixel of a 1080p frame: type, padding and corners scale with it. Default:
   * the shorter side / 1080 (the box is the whole frame, as in 0.4.x).
   */
  unit?: number;
}

/** Inner margin of the box (5 % of its shorter side: the title-safe area when the box is the frame). */
export const SAFE_MARGIN = 0.05;
/** At most this many lines of verse text in a band as wide as a 16:9 frame. */
export const MAX_TEXT_LINES = 3;
/** At most this many lines in a narrow band (9:16): the same text needs more of them there. */
export const MAX_NARROW_LINES = 6;
/** Band width (pixels at 1080p) for which `MAX_TEXT_LINES` lines are made. */
const WIDE_BAND = 1800;

/** Lines of verse text a band of `bandW` pixels may take: three in 16:9, up to six when narrower. */
export function maxTextLines(bandW: number, unit: number): number {
  return Math.min(MAX_NARROW_LINES, Math.max(MAX_TEXT_LINES, Math.round((MAX_TEXT_LINES * WIDE_BAND * unit) / Math.max(1, bandW))));
}
/** Text sizes at 1080 px, largest first (scaled with `unit`). */
const TEXT_STEPS = [46, 42, 38, 34, 31, 28];
/** Inner padding of the band at 1080 px. */
const PAD = 28;
/** Line height of the verse text in font sizes. */
const LINE = 1.28;
/** Reference size in verse-text sizes, and its line height. */
const REF = 0.82;
const REF_LINE = 1.25;

function ellipsize(line: string, maxWidth: number, font: FontSpec, measure: Measure): string {
  let s = line;
  while (s.length > 1 && measure(`${s}…`, font) > maxWidth) s = s.slice(0, -1).trimEnd();
  return `${s}…`;
}

/** Height of a band with `lines` lines of verse text at `size` (pixels of the box). */
function bandHeight(size: number, lines: number, pad: number): number {
  return Math.round(pad * 2 + Math.round(size * REF) * REF_LINE + lines * size * LINE);
}

/**
 * Places a lower third in a `width` × `height` box: the band spans the box's width less the margin
 * and sits at its bottom; the verse text takes the largest step at which it fits in its lines
 * (`maxTextLines`: three in 16:9, more in a narrow band) and the box's height, else the smallest
 * step, cut with an ellipsis.
 */
export function layoutLowerThird(lt: LowerThird, width: number, height: number, measure: Measure, opts: LowerThirdOptions = {}): LowerThirdLayout {
  const unit = opts.unit ?? Math.min(width, height) / 1080;
  const margin = Math.round(Math.min(width, height) * SAFE_MARGIN);
  const pad = Math.round(PAD * unit);
  const bandW = Math.max(1, width - 2 * margin);
  const maxLines = maxTextLines(bandW, unit);
  const inner = Math.max(1, bandW - 2 * pad);
  const room = Math.max(1, height - 2 * margin);
  let size = TEXT_STEPS[TEXT_STEPS.length - 1]! * unit;
  let lines: string[] = [];
  for (const step of TEXT_STEPS) {
    size = step * unit;
    lines = wrapText(lt.text.trim(), inner, { family: 'text', weight: 400, size }, measure);
    if (lines.length <= maxLines && bandHeight(size, lines.length, pad) <= room) break;
  }
  const textFont: FontSpec = { family: 'text', weight: 400, size };
  // What fits: at most three lines, and no more than the box's height takes (at least one).
  let fit = Math.min(lines.length, maxLines);
  while (fit > 1 && bandHeight(size, fit, pad) > room) fit--;
  if (lines.length > fit) {
    lines = lines.slice(0, fit);
    lines[fit - 1] = ellipsize(lines[fit - 1]!, inner, textFont, measure);
  }
  const refFont: FontSpec = { family: 'display', weight: 600, size: Math.round(size * REF), tracking: 0.01 };
  const edFont: FontSpec = { family: 'small', weight: 600, size: Math.round(size * 0.6), tracking: 0.02 };
  const lineH = size * LINE;
  const refH = refFont.size * REF_LINE;
  const bandH = bandHeight(size, lines.length, pad);
  const band = { x: margin, y: height - margin - bandH, w: bandW, h: bandH };
  const left = band.x + pad;
  const out: PlacedLine[] = [];
  const refBase = band.y + pad + refFont.size;
  let reference = lt.reference;
  if (measure(reference, refFont) > inner) reference = ellipsize(reference, inner, refFont, measure);
  out.push({ text: reference, x: left, y: refBase, font: refFont, color: 'rubric', align: 'left' });
  if (lt.edition) {
    let edition = lt.edition;
    const edRoom = inner - measure(reference, refFont) - pad;
    if (measure(edition, edFont) > edRoom) edition = ellipsize(edition, Math.max(edRoom, edFont.size), edFont, measure);
    out.push({ text: edition, x: band.x + band.w - pad, y: refBase, font: edFont, color: 'secondary', align: 'right' });
  }
  lines.forEach((text, i) => {
    out.push({ text, x: left, y: band.y + pad + refH + size + i * lineH, font: textFont, color: 'text', align: 'left' });
  });
  return { band, lines: out };
}

/**
 * Natural box of a new lower-third layer in a canvas of `base` pixels, in fractions of the canvas:
 * inside the safe area at the bottom (`content/safe.ts`: title-safe, and in portrait formats above
 * and beside what the vertical-video apps cover, `zones` defaulting to all of them), as high as a
 * band with its lines (`maxTextLines`) at the largest step (the painted band keeps a small margin
 * inside it). Saved layouts keep where they are; this places new layers only.
 */
export function lowerThirdBox(base: Size, zones: readonly PlatformZone[] = defaultZones(base)): { x: number; y: number; w: number; h: number } {
  const unit = Math.min(base.w, base.h) / 1080;
  const safe = safeEdges(base, zones);
  const w = base.w - safe.left - safe.right;
  const band = bandHeight(TEXT_STEPS[0]! * unit, maxTextLines(w, unit), Math.round(PAD * unit));
  // Two pixels to spare: the box's own margin is rounded and fractions do not map back exactly.
  const h = Math.min(base.h - safe.top - safe.bottom, Math.ceil(band / (1 - 2 * SAFE_MARGIN)) + 2);
  return { x: safe.left / base.w, y: (base.h - safe.bottom - h) / base.h, w: w / base.w, h: h / base.h };
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Measures with the context's own fonts. */
export function measureWith(ctx: Ctx2D): Measure {
  return (text, font) => {
    ctx.font = cssFont(font);
    return ctx.measureText(text).width;
  };
}

/** Band opacity over the camera picture. */
const BAND_ALPHA = 0.9;

/** Paints a lower third on a transparent `width` × `height` canvas (a layer's box, or the whole frame). */
export function drawLowerThird(ctx: Ctx2D, lt: LowerThird, width: number, height: number, opts: LowerThirdOptions = {}): void {
  const colors = SLIDE_COLORS[opts.style ?? 'ink'];
  const unit = opts.unit ?? Math.min(width, height) / 1080;
  const layout = layoutLowerThird(lt, width, height, measureWith(ctx), opts);
  ctx.clearRect(0, 0, width, height);
  const { band } = layout;
  ctx.save();
  ctx.globalAlpha = BAND_ALPHA;
  ctx.fillStyle = colors.ground;
  const r = Math.round(10 * unit);
  ctx.beginPath();
  ctx.roundRect(band.x, band.y, band.w, band.h, r);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(band.x, band.y, Math.max(3, Math.round(6 * unit)), band.h);
  ctx.textBaseline = 'alphabetic';
  for (const line of layout.lines) {
    ctx.font = cssFont(line.font);
    ctx.fillStyle = colors[line.color];
    ctx.textAlign = line.align;
    ctx.fillText(line.text, line.x, line.y);
  }
}
