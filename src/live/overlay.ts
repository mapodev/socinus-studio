/**
 * Verse lower third of the Live Studio (docs/livestream/PLAN.md §2.1): reference and edition in
 * the top row, the verse text below, on a band inside the title-safe area. Typography and colours
 * of the slides (`--font-*` families via `cssFont`, `SLIDE_COLORS.ink`), so stream and
 * presentation look alike. The text is painted on a canvas, never put into the DOM (PLAN §3 no. 4).
 */
import { wrapText, type FontSpec, type Measure } from '../panels/slides/layout';
import { cssFont } from '../panels/slides/render';
import { SLIDE_COLORS } from '../panels/slides/themes';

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

/** Title-safe margin (5 % of the width, as broadcast safe areas). */
export const SAFE_MARGIN = 0.05;
/** At most this many lines of verse text. */
export const MAX_TEXT_LINES = 3;
/** Text sizes at 1080 px height, largest first (scaled with the frame height). */
const TEXT_STEPS = [46, 42, 38, 34, 31, 28];

function ellipsize(line: string, maxWidth: number, font: FontSpec, measure: Measure): string {
  let s = line;
  while (s.length > 1 && measure(`${s}…`, font) > maxWidth) s = s.slice(0, -1).trimEnd();
  return `${s}…`;
}

/** Places a lower third in a `width` × `height` frame. */
export function layoutLowerThird(lt: LowerThird, width: number, height: number, measure: Measure): LowerThirdLayout {
  const scale = height / 1080;
  const margin = Math.round(Math.min(width, height) * SAFE_MARGIN);
  const pad = Math.round(28 * scale);
  const bandW = width - 2 * margin;
  const inner = bandW - 2 * pad;
  let size = TEXT_STEPS[TEXT_STEPS.length - 1]! * scale;
  let lines: string[] = [];
  for (const step of TEXT_STEPS) {
    const font: FontSpec = { family: 'text', weight: 400, size: step * scale };
    lines = wrapText(lt.text.trim(), inner, font, measure);
    size = step * scale;
    if (lines.length <= MAX_TEXT_LINES) break;
  }
  const textFont: FontSpec = { family: 'text', weight: 400, size };
  if (lines.length > MAX_TEXT_LINES) {
    lines = lines.slice(0, MAX_TEXT_LINES);
    lines[MAX_TEXT_LINES - 1] = ellipsize(lines[MAX_TEXT_LINES - 1]!, inner, textFont, measure);
  }
  const refFont: FontSpec = { family: 'display', weight: 600, size: Math.round(size * 0.82), tracking: 0.01 };
  const edFont: FontSpec = { family: 'small', weight: 600, size: Math.round(size * 0.6), tracking: 0.02 };
  const lineH = size * 1.28;
  const refH = refFont.size * 1.25;
  const bandH = Math.round(pad * 2 + refH + lines.length * lineH);
  const band = { x: margin, y: height - margin - bandH, w: bandW, h: bandH };
  const left = band.x + pad;
  const out: PlacedLine[] = [];
  const refBase = band.y + pad + refFont.size;
  out.push({ text: lt.reference, x: left, y: refBase, font: refFont, color: 'rubric', align: 'left' });
  if (lt.edition) {
    let edition = lt.edition;
    const room = inner - measure(lt.reference, refFont) - pad;
    if (measure(edition, edFont) > room) edition = ellipsize(edition, Math.max(room, edFont.size), edFont, measure);
    out.push({ text: edition, x: band.x + band.w - pad, y: refBase, font: edFont, color: 'secondary', align: 'right' });
  }
  lines.forEach((text, i) => {
    out.push({ text, x: left, y: band.y + pad + refH + size + i * lineH, font: textFont, color: 'text', align: 'left' });
  });
  return { band, lines: out };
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

/** Paints a lower third on a transparent `width` × `height` canvas. */
export function drawLowerThird(ctx: Ctx2D, lt: LowerThird, width: number, height: number): void {
  const colors = SLIDE_COLORS.ink;
  const layout = layoutLowerThird(lt, width, height, measureWith(ctx));
  ctx.clearRect(0, 0, width, height);
  const { band } = layout;
  ctx.save();
  ctx.globalAlpha = BAND_ALPHA;
  ctx.fillStyle = colors.ground;
  const r = Math.round(10 * (height / 1080));
  ctx.beginPath();
  ctx.roundRect(band.x, band.y, band.w, band.h, r);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(band.x, band.y, Math.max(3, Math.round(6 * (height / 1080))), band.h);
  ctx.textBaseline = 'alphabetic';
  for (const line of layout.lines) {
    ctx.font = cssFont(line.font);
    ctx.fillStyle = colors[line.color];
    ctx.textAlign = line.align;
    ctx.fillText(line.text, line.x, line.y);
  }
}
