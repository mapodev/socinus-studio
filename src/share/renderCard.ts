/**
 * Renders a share card as a canvas (1080 pixels wide, or the desktop format).
 * Layout per DESIGN §7: on the right the margin strip with the vertical wordmark, on the left the
 * text column with main text, lines below, paragraph and the source after the rubric rule; all in
 * the middle of the column.
 */
import { drawLayout, drawSingle, layoutSpans, singleBaseline, type FontDef, type TextLayout } from './canvasText';
import {
  bodyStep,
  cardColors,
  cardFonts,
  cardGeometry,
  columnWidth,
  contentHeight,
  type CardStyle,
  type ShareFormat,
} from './cardTheme';
import { ensureFonts } from './fonts';
import { quoteDirection } from './hebrew';
import { fitStep, hasSmallerQuoteStep, initialStepIndex, mainStep, quoteStepAt, type CardText } from './layout';

export interface Rendered {
  canvas: HTMLCanvasElement;
  /** Whether everything fits the card completely. */
  fitted: boolean;
  /** Chosen step of the quotation type. */
  stepIndex: number;
}

const font = (f: { family: string; weight: number }): FontDef => ({ family: f.family, weight: f.weight });

export function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Canvas 2D nicht verfügbar');
  return { canvas, ctx };
}

export async function renderCard(card: CardText, cardStyle: CardStyle, format: ShareFormat, brand: string): Promise<Rendered> {
  await ensureFonts();
  const g = cardGeometry[format];
  const colors = cardColors[cardStyle];
  const { canvas, ctx } = makeCanvas(g.width, g.height);
  const colW = columnWidth(g);
  const roomH = contentHeight(g);
  const rtlMain = !card.lemma && quoteDirection(card.text) === 'rtl';
  const rtlBody = card.body !== null && quoteDirection(card.body) === 'rtl';

  // Source (independent of the step).
  const citeW = colW - g.ruleWidth - g.ruleGap;
  const refLayout = layoutSpans(
    ctx,
    [{ text: card.reference, font: font(cardFonts.reference), color: colors.rubric }],
    { fontSize: g.reference.fontSize, lineHeight: g.reference.lineHeight, letterSpacing: 0, hebrew: font(cardFonts.hebrew) },
    citeW,
    false,
  );
  const detailLayouts = card.details.map((line) =>
    layoutSpans(
      ctx,
      [{ text: line, font: font(cardFonts.detail), color: colors.secondary }],
      { fontSize: g.detail.fontSize, lineHeight: g.detail.lineHeight, letterSpacing: 0, hebrew: font(cardFonts.hebrew) },
      citeW,
      false,
    ),
  );
  const licenseLayout =
    card.license === null
      ? null
      : layoutSpans(
          ctx,
          [{ text: card.license, font: font(cardFonts.license), color: colors.secondary }],
          { fontSize: g.license.fontSize, lineHeight: g.license.lineHeight, letterSpacing: 0, hebrew: font(cardFonts.hebrew) },
          citeW,
          false,
        );
  const licenseGap = g.license.lineHeight - g.license.fontSize;
  const citeH =
    refLayout.height + detailLayouts.reduce((s, l) => s + l.height, 0) + (licenseLayout === null ? 0 : licenseGap + licenseLayout.height);

  interface Built {
    main: TextLayout;
    subtitles: TextLayout[];
    body: TextLayout | null;
    bodyFont: { fontSize: number; lineHeight: number };
    height: number;
  }
  const build = (index: number): Built => {
    const step = quoteStepAt(g, index);
    const main = mainStep(step, card);
    const mainLayout = layoutSpans(
      ctx,
      [{ text: card.text, font: font(cardFonts.quote), color: colors.quote }],
      { fontSize: main.fontSize, lineHeight: main.lineHeight, letterSpacing: main.letterSpacing, hebrew: font(cardFonts.hebrew) },
      colW,
      rtlMain,
    );
    const subtitles = card.subtitle.map((line, i) =>
      layoutSpans(
        ctx,
        [{ text: line, font: font(cardFonts.subtitle), color: i === 0 ? colors.rubric : colors.secondary }],
        { fontSize: g.subtitle.fontSize, lineHeight: g.subtitle.lineHeight, letterSpacing: 0, hebrew: font(cardFonts.hebrew) },
        colW,
        false,
      ),
    );
    const bodyFont = bodyStep(g, step);
    const body =
      card.body === null
        ? null
        : layoutSpans(
            ctx,
            [{ text: card.body, font: font(cardFonts.body), color: colors.quote }],
            { fontSize: bodyFont.fontSize, lineHeight: bodyFont.lineHeight, letterSpacing: 0, hebrew: font(cardFonts.hebrew) },
            colW,
            rtlBody,
          );
    let height = mainLayout.height;
    if (subtitles.length > 0) height += g.subtitle.gap + subtitles.reduce((s, l) => s + l.height, 0);
    if (body !== null) height += g.body.gap + body.height;
    return { main: mainLayout, subtitles, body, bodyFont, height };
  };

  const cache = new Map<number, Built>();
  const built = (index: number): Built => {
    let b = cache.get(index);
    if (b === undefined) {
      b = build(index);
      cache.set(index, b);
    }
    return b;
  };
  const fit = fitStep(initialStepIndex(format, card), roomH, (i) => built(i).height + g.citationGap + citeH, (i) => hasSmallerQuoteStep(g, i));
  const b = built(fit.index);

  // Ground and margin strip.
  ctx.fillStyle = colors.ground;
  ctx.fillRect(0, 0, g.width, g.height);
  ctx.fillStyle = colors.band;
  ctx.fillRect(g.width - g.band, 0, g.band, g.height);

  // Wordmark: vertical, reads from bottom to top, ends at the height of the bottom edge.
  const wm = g.wordmark;
  ctx.save();
  ctx.translate(g.width - g.band / 2, g.height - wm.bottom);
  ctx.rotate(-Math.PI / 2);
  const wmFont = font(cardFonts.wordmark);
  drawSingle(ctx, brand, wmFont, wm.fontSize, wm.letterSpacing, colors.onBand, 0, singleBaseline(ctx, wmFont, wm.fontSize));
  ctx.restore();

  // Text column, vertically centered.
  const total = b.height + g.citationGap + citeH;
  let y = g.padTop + Math.max(0, (roomH - total) / 2);
  const x = g.padLeft;
  drawLayout(ctx, b.main, x, y, colW, rtlMain ? 'right' : 'left');
  y += b.main.height;
  if (b.subtitles.length > 0) {
    y += g.subtitle.gap;
    for (const sub of b.subtitles) {
      drawLayout(ctx, sub, x, y, colW, 'left');
      y += sub.height;
    }
  }
  if (b.body !== null) {
    y += g.body.gap;
    drawLayout(ctx, b.body, x, y, colW, rtlBody ? 'right' : 'left');
    y += b.body.height;
  }
  y += g.citationGap;
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(x, y, g.ruleWidth, citeH);
  const tx = x + g.ruleWidth + g.ruleGap;
  drawLayout(ctx, refLayout, tx, y, citeW, 'left');
  let cy = y + refLayout.height;
  for (const d of detailLayouts) {
    drawLayout(ctx, d, tx, cy, citeW, 'left');
    cy += d.height;
  }
  if (licenseLayout !== null) drawLayout(ctx, licenseLayout, tx, cy + licenseGap, citeW, 'left');

  return { canvas, fitted: fit.fitted, stepIndex: fit.index };
}
