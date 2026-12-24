/**
 * Full-screen cards of the Bible layers (package E): the verse card and the quiz card, in the
 * design of the share cards (docs/DESIGN.md §7, `src/share/cardTheme.ts`, `renderCard.ts`): ground
 * of the colourway, the margin strip on the right with the vertical wordmark, one text column with
 * the main text in Inter Display and the source after the rubric rule.
 *
 * Unlike a share card, a layer's box has any size and aspect: the geometry of the share format with
 * the nearest aspect (landscape, square or story) is scaled to the box, the column takes the box's
 * width, and the type steps go down until everything fits. Painted on a canvas only (PLAN §3 no. 4).
 */
import { drawLayout, drawSingle, layoutSpans, singleBaseline, type FontDef, type Span, type TextLayout, type TextStyle } from '../../share/canvasText';
import { cardColors, cardFonts, cardGeometry, type CardColors, type CardGeometry, type QuoteStep, type ShareFormat } from '../../share/cardTheme';
import { quoteDirection } from '../../share/hebrew';
import { quoteStepAt } from '../../share/layout';
import type { VerseStyle } from '../scene/model';
import type { Size } from '../scene/transform';
import { optionLetter, type StudioQuiz } from '../verses';

/** Product name in the margin strip: "Socinus Studio" in every language (`brandFor`). */
export const BRAND = 'Socinus Studio';

export type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
/** The share-card text setter takes a 2D context of either kind (it only measures and fills text). */
export const c2d = (ctx: Ctx) => ctx as CanvasRenderingContext2D;
export const font = (f: { family: string; weight: number }): FontDef => ({ family: f.family, weight: f.weight });

/** Share format whose geometry suits a box: landscape from 5:4 on, story up to 4:5, else square. */
export function cardFormatFor(box: Size): ShareFormat {
  const a = box.w / Math.max(1, box.h);
  return a >= 1.25 ? 'landscape' : a <= 0.8 ? 'story' : 'square';
}

/** The share-card geometry scaled to a box: margins, strip and type in box pixels. */
export interface CardFrame {
  g: CardGeometry;
  /** Box pixels per pixel of the share format. */
  k: number;
  box: Size;
  /** Text column: left edge, top, width, height. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Width of the margin strip. */
  band: number;
}

export function cardFrame(box: Size): CardFrame {
  const g = cardGeometry[cardFormatFor(box)];
  const k = Math.min(box.w / g.width, box.h / g.height);
  const band = Math.max(2, Math.round(g.band * k));
  const x = g.padLeft * k;
  const y = g.padTop * k;
  return { g, k, box, x, y, w: Math.max(1, box.w - x - g.padRight * k - band), h: Math.max(1, box.h - y - g.padBottom * k), band };
}

/** Ground, margin strip and the vertical wordmark (reads from bottom to top, like the share card). */
export function drawChrome(ctx: Ctx, f: CardFrame, colors: CardColors): void {
  ctx.clearRect(0, 0, f.box.w, f.box.h);
  ctx.fillStyle = colors.ground;
  ctx.fillRect(0, 0, f.box.w, f.box.h);
  ctx.fillStyle = colors.band;
  ctx.fillRect(f.box.w - f.band, 0, f.band, f.box.h);
  const wm = f.g.wordmark;
  const size = wm.fontSize * f.k;
  if (size < 6) return;
  ctx.save();
  ctx.translate(f.box.w - f.band / 2, f.box.h - wm.bottom * f.k);
  ctx.rotate(-Math.PI / 2);
  const wmFont = font(cardFonts.wordmark);
  drawSingle(c2d(ctx), BRAND, wmFont, size, wm.letterSpacing * f.k, colors.onBand, 0, singleBaseline(c2d(ctx), wmFont, size));
  ctx.restore();
}

export const style = (fontSize: number, lineHeight: number, letterSpacing = 0): TextStyle => ({ fontSize, lineHeight, letterSpacing, hebrew: font(cardFonts.hebrew) });

export function set(ctx: Ctx, text: string, f: FontDef, color: string, s: TextStyle, width: number, rtl = false): TextLayout {
  const spans: Span[] = [{ text, font: f, color }];
  return layoutSpans(c2d(ctx), spans, s, width, rtl);
}

/** Main-text step `i` scaled to the box (below the table 10 % smaller each). */
export function stepAt(f: CardFrame, i: number): QuoteStep {
  const s = quoteStepAt(f.g, i);
  return { fontSize: s.fontSize * f.k, lineHeight: s.lineHeight * f.k, letterSpacing: s.letterSpacing * f.k };
}

/** Steps tried before giving up: the table and a few more, never under 10 box pixels. */
const MAX_STEPS = 24;

/** The first step `i` at which `height(i)` fits `room`, else the last one tried. */
export function fit(f: CardFrame, room: number, height: (s: QuoteStep) => number): { step: QuoteStep; fitted: boolean } {
  let step = stepAt(f, 0);
  for (let i = 0; i < MAX_STEPS; i++) {
    step = stepAt(f, i);
    if (height(step) <= room) return { step, fitted: true };
    if (step.fontSize < 10) break;
  }
  return { step, fitted: false };
}

// ---------------------------------------------------------------------------------------------
// Verse card.

export interface VerseCardText {
  text: string;
  /** Reference with the part of a split verse („Joh 3,16 (1/2)“). */
  reference: string;
  edition: string;
}

/** Paints a full-screen verse card filling `box` (opaque). Returns whether the text fitted. */
export function drawVerseCard(ctx: Ctx, card: VerseCardText, verseStyle: VerseStyle, box: Size): boolean {
  const f = cardFrame(box);
  const colors = cardColors[verseStyle];
  const { g, k } = f;
  drawChrome(ctx, f, colors);
  const rule = g.ruleWidth * k;
  const citeW = Math.max(1, f.w - rule - g.ruleGap * k);
  const ref = set(ctx, card.reference, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), citeW);
  const ed = card.edition ? set(ctx, card.edition, font(cardFonts.detail), colors.secondary, style(g.detail.fontSize * k, g.detail.lineHeight * k), citeW) : null;
  const citeH = ref.height + (ed?.height ?? 0);
  const gap = g.citationGap * k;
  const rtl = quoteDirection(card.text) === 'rtl';
  let main: TextLayout | null = null;
  const result = fit(f, f.h, (s) => {
    main = set(ctx, card.text, font(cardFonts.quote), colors.quote, style(s.fontSize, s.lineHeight, s.letterSpacing), f.w, rtl);
    return main.height + gap + citeH;
  });
  const m = main as TextLayout | null;
  if (!m) return false;
  const total = m.height + gap + citeH;
  let y = f.y + Math.max(0, (f.h - total) / 2);
  drawLayout(c2d(ctx), m, f.x, y, f.w, rtl ? 'right' : 'left');
  y += m.height + gap;
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(f.x, y, rule, citeH);
  const tx = f.x + rule + g.ruleGap * k;
  drawLayout(c2d(ctx), ref, tx, y, citeW, 'left');
  if (ed) drawLayout(c2d(ctx), ed, tx, y + ref.height, citeW, 'left');
  return result.fitted;
}

// ---------------------------------------------------------------------------------------------
// Quiz card.

/** What a quiz layer shows: a card of the Live Studio, or the text card of a running workspace quiz. */
export type QuizPicture =
  | { kind: 'studio'; quiz: StudioQuiz; title: string }
  /** `reference` heads the card (question number, timer), `text` is the body, `edition` the foot. */
  | { kind: 'text'; reference: string; text: string; edition: string };

/** Options in two columns from this many on, when the box is landscape. */
const TWO_COLUMNS_FROM = 3;

interface OptionBox {
  layout: TextLayout;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Paints a quiz card filling `box` (opaque): the title as kicker, the question large, the options
 * as rows with their letter; revealed, the right option is filled in the rubric colour and marked,
 * the others dimmed. A workspace quiz's text card is set like a verse card with its head on top.
 * Returns whether everything fitted.
 */
export function drawQuizCard(ctx: Ctx, picture: QuizPicture, verseStyle: VerseStyle, box: Size): boolean {
  const f = cardFrame(box);
  const colors = cardColors[verseStyle];
  const { g, k } = f;
  drawChrome(ctx, f, colors);
  const kickerText = picture.kind === 'studio' ? picture.title : picture.reference;
  const kicker = kickerText ? set(ctx, kickerText, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), f.w) : null;
  const kickerGap = kicker ? g.subtitle.gap * k * 1.5 : 0;
  const kickerH = (kicker?.height ?? 0) + kickerGap;

  if (picture.kind === 'text') {
    const foot = picture.edition ? set(ctx, picture.edition, font(cardFonts.detail), colors.secondary, style(g.detail.fontSize * k, g.detail.lineHeight * k), f.w) : null;
    const footH = foot ? g.citationGap * k + foot.height : 0;
    const rtl = quoteDirection(picture.text) === 'rtl';
    let main: TextLayout | null = null;
    const r = fit(f, f.h, (s) => {
      main = set(ctx, picture.text, font(cardFonts.quote), colors.quote, style(s.fontSize, s.lineHeight, s.letterSpacing), f.w, rtl);
      return kickerH + main.height + footH;
    });
    const m = main as TextLayout | null;
    if (!m) return false;
    let y = f.y + Math.max(0, (f.h - (kickerH + m.height + footH)) / 2);
    if (kicker) drawLayout(c2d(ctx), kicker, f.x, y, f.w, 'left');
    y += kickerH;
    drawLayout(c2d(ctx), m, f.x, y, f.w, rtl ? 'right' : 'left');
    if (foot) drawLayout(c2d(ctx), foot, f.x, y + m.height + g.citationGap * k, f.w, 'left');
    return r.fitted;
  }

  const q = picture.quiz;
  const columns = box.w / box.h >= 1.25 && q.options.length >= TWO_COLUMNS_FROM ? 2 : 1;
  const colGap = g.ruleGap * k * 1.5;
  const optW = (f.w - (columns - 1) * colGap) / columns;
  let question: TextLayout | null = null;
  let options: OptionBox[] = [];
  /** Option type size and the letter badge's diameter of the last layout. */
  let size = 0;
  let badge = 0;
  const build = (s: QuoteStep): number => {
    // Question one step smaller than a verse; options about half its size.
    const qs = { fontSize: s.fontSize * 0.86, lineHeight: s.lineHeight * 0.86, letterSpacing: s.letterSpacing * 0.86 };
    question = q.question.trim() ? set(ctx, q.question, font(cardFonts.quote), colors.quote, style(qs.fontSize, qs.lineHeight, qs.letterSpacing), f.w, quoteDirection(q.question) === 'rtl') : null;
    size = Math.max(g.detail.fontSize * k, qs.fontSize * 0.55);
    const line = size * 1.3;
    const padY = size * 0.45;
    badge = size * 1.9;
    const rowGap = size * 0.5;
    const textW = Math.max(1, optW - badge - size * 0.8);
    options = q.options.map((o) => {
      const layout = set(ctx, o, font(cardFonts.body), colors.quote, style(size, line), textW);
      return { layout, x: 0, y: 0, w: optW, h: Math.max(badge, layout.height + 2 * padY) };
    });
    // Rows of the grid: options fill the columns row by row.
    let y = 0;
    for (let i = 0; i < options.length; i += columns) {
      const row = options.slice(i, i + columns);
      const h = Math.max(...row.map((o) => o.h));
      row.forEach((o, j) => Object.assign(o, { x: j * (optW + colGap), y, h }));
      y += h + rowGap;
    }
    const optH = Math.max(0, y - rowGap);
    const qH = question ? (question as TextLayout).height + g.citationGap * k : 0;
    return kickerH + qH + optH;
  };
  const r = fit(f, f.h, build);
  const total = build(r.step);
  const qLayout = question as TextLayout | null;
  let y = f.y + Math.max(0, (f.h - total) / 2);
  if (kicker) drawLayout(c2d(ctx), kicker, f.x, y, f.w, 'left');
  y += kickerH;
  if (qLayout) {
    drawLayout(c2d(ctx), qLayout, f.x, y, f.w, 'left');
    y += qLayout.height + g.citationGap * k;
  }
  const radius = Math.max(2, size * 0.35);
  options.forEach((o, i) => {
    const right = q.revealed && i === q.answer;
    const dim = q.revealed && !right;
    const ox = f.x + o.x;
    const oy = y + o.y;
    if (right) {
      ctx.fillStyle = colors.rubric;
      ctx.beginPath();
      ctx.roundRect(ox - size * 0.3, oy, o.w + size * 0.3, o.h, radius);
      ctx.fill();
    }
    // Letter badge: a ring in the rubric colour (filled with the ground colour on the right answer).
    const cx = ox + badge / 2;
    const cy = oy + o.h / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, badge * 0.42, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, size * 0.09);
    ctx.strokeStyle = right ? colors.ground : dim ? colors.secondary : colors.rubric;
    ctx.stroke();
    ctx.fillStyle = right ? colors.ground : dim ? colors.secondary : colors.rubric;
    ctx.font = `${cardFonts.reference.weight} ${(size * 0.9).toFixed(2)}px "${cardFonts.reference.family}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(right ? '✓' : optionLetter(i), cx, cy);
    const tint = right ? colors.ground : dim ? colors.secondary : colors.quote;
    const layout = { ...o.layout, lines: o.layout.lines.map((l) => ({ ...l, pieces: l.pieces.map((p) => ({ ...p, color: tint })) })) };
    drawLayout(c2d(ctx), layout, ox + badge + size * 0.6, oy + (o.h - o.layout.height) / 2, o.w - badge - size * 0.8, 'left');
  });
  return r.fitted;
}
