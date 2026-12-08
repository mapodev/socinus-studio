/**
 * Renders a verse image as a canvas (DESIGN §7 "Verse images"): short rule in the rubric color, the
 * verse text in "Inter Display SemiBold" with superscript verse numbers in the rubric color and gaps
 * "…" in the secondary color, below it the source, and at the bottom of the column the switchable
 * app hint. Text block vertically in the middle, left-aligned or (glaze, evening) centered.
 */
import { drawLayout, drawSingle, layoutSpans, singleBaseline, singleWidth, type Align, type FontDef, type Span } from './canvasText';
import { ensureFonts } from './fonts';
import { fitStep, hasSmallerImageStep, imageAvailableHeight, imageStepAt, initialImageStepIndex } from './layout';
import { imageColumnHeight, imageColumnWidth, imageFonts, imageGeometry, type ImageTemplate } from './imageTheme';
import type { ShareFormat } from './cardTheme';
import { makeCanvas, type Rendered } from './renderCard';
import { superscriptNumber } from './passage';

export interface ImageSegment {
  /** Verse number; null for the psalm title. */
  verse: number | null;
  text: string;
  /** A gap in the selection lies before this verse. */
  gap: boolean;
}

export interface ImageContent {
  segments: readonly ImageSegment[];
  /** Verse reference ("Johannes 17,3") and edition ("Lutherbibel 1912"; null: omit). */
  reference: string;
  edition: string | null;
}

export const CITATION_SEPARATOR = ' · ';

const font = (f: { family: string; weight: number }): FontDef => ({ family: f.family, weight: f.weight });

/** Verse text in one piece (for the estimate): numbers as digits, gaps "…". */
export function segmentsText(segments: readonly ImageSegment[], numbers: boolean): string {
  return segments
    .map((s) => `${s.gap ? '… ' : ''}${numbers && s.verse !== null ? `${s.verse} ` : ''}${s.text}`)
    .join(' ');
}

export function citationText(content: Pick<ImageContent, 'reference' | 'edition'>): string {
  return content.edition === null ? content.reference : `${content.reference}${CITATION_SEPARATOR}${content.edition}`;
}

export function canNumber(segments: readonly ImageSegment[]): boolean {
  return segments.length > 1;
}

export async function renderVerseImage(
  content: ImageContent,
  template: ImageTemplate,
  format: ShareFormat,
  options: { numbers: boolean; hint: boolean; brand: string },
): Promise<Rendered> {
  await ensureFonts();
  const g = imageGeometry[format];
  const { canvas, ctx } = makeCanvas(g.width, g.height);
  const colW = imageColumnWidth(g);
  const colH = imageColumnHeight(g);
  const center = template.align === 'center';
  const align: Align = center ? 'center' : 'left';
  const numbers = options.numbers && canNumber(content.segments);

  const spans: Span[] = [];
  content.segments.forEach((s, i) => {
    if (i > 0) spans.push({ text: ' ', font: font(imageFonts.text), color: template.text });
    if (s.gap) spans.push({ text: '… ', font: font(imageFonts.text), color: template.secondary });
    if (numbers && s.verse !== null) spans.push({ text: `${superscriptNumber(s.verse)} `, font: font(imageFonts.number), color: template.rubric });
    spans.push({ text: s.text, font: font(imageFonts.text), color: template.text });
  });

  const citeSpans: Span[] = [{ text: content.reference, font: font(imageFonts.reference), color: template.rubric }];
  if (content.edition !== null) citeSpans.push({ text: `${CITATION_SEPARATOR}${content.edition}`, font: font(imageFonts.edition), color: template.secondary });
  const citeLayout = layoutSpans(
    ctx,
    citeSpans,
    { fontSize: g.citation.fontSize, lineHeight: g.citation.lineHeight, letterSpacing: 0, hebrew: font(imageFonts.hebrew) },
    colW,
    false,
  );

  const layoutAt = (index: number) => {
    const step = imageStepAt(g, index);
    return layoutSpans(ctx, spans, { fontSize: step.fontSize, lineHeight: step.lineHeight, letterSpacing: step.letterSpacing, hebrew: font(imageFonts.hebrew) }, colW, false);
  };
  const textLines = new Map<number, ReturnType<typeof layoutAt>>();
  const textAt = (index: number) => {
    let l = textLines.get(index);
    if (l === undefined) {
      l = layoutAt(index);
      textLines.set(index, l);
    }
    return l;
  };
  const roomH = imageAvailableHeight(g, options.hint);
  const blockHeight = (index: number) => g.rule.height + g.rule.gap + textAt(index).height + g.citationGap + citeLayout.height;
  const startText = { text: segmentsText(content.segments, numbers), citation: citationText(content), hint: options.hint };
  const fit = fitStep(initialImageStepIndex(format, startText), roomH, blockHeight, (i) => hasSmallerImageStep(g, i));
  const text = textAt(fit.index);

  // Ground: flat or gradient like SVG (x1=0,y1=0 → x2=1|0,y2=1 in bounding-box units).
  if (template.from === template.to) {
    ctx.fillStyle = template.from;
    ctx.fillRect(0, 0, g.width, g.height);
  } else {
    ctx.save();
    ctx.scale(g.width, g.height);
    const gradient = ctx.createLinearGradient(0, 0, template.direction === 'diagonal' ? 1 : 0, 1);
    gradient.addColorStop(0, template.from);
    gradient.addColorStop(1, template.to);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1, 1);
    ctx.restore();
  }

  const x = g.padX;
  const total = blockHeight(fit.index);
  let y = g.padTop + Math.max(0, (roomH - total) / 2);
  // Rule.
  const ruleX = center ? x + (colW - g.rule.width) / 2 : x;
  ctx.fillStyle = template.rubric;
  ctx.beginPath();
  ctx.roundRect(ruleX, y, g.rule.width, g.rule.height, g.rule.height / 2);
  ctx.fill();
  y += g.rule.height + g.rule.gap;
  drawLayout(ctx, text, x, y, colW, align);
  y += text.height + g.citationGap;
  drawLayout(ctx, citeLayout, x, y, colW, align);

  if (options.hint) {
    const hintFont = font(imageFonts.hint);
    const w = singleWidth(ctx, options.brand, hintFont, g.hint.fontSize, g.hint.letterSpacing);
    const hx = center ? x + (colW - w) / 2 : x;
    const baseline = g.padTop + colH - g.hint.lineHeight / 2 + singleBaseline(ctx, hintFont, g.hint.fontSize);
    drawSingle(ctx, options.brand, hintFont, g.hint.fontSize, g.hint.letterSpacing, template.secondary, hx, baseline);
  }
  return { canvas, fitted: fit.fitted, stepIndex: fit.index };
}
