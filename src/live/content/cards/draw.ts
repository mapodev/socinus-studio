/**
 * The two shapes every studio-content card takes (package S3, docs/livestream/PLAN.md §13.3 "Cards
 * and look"), built on package E's card code so cards, verses and quiz cards look alike:
 *
 * - **Band** (`lowerThird` slots): the verse lower third's band (`overlay.ts`: ground at 90 %, the
 *   rubric bar on the left, rounded corners, type scaled to the 1080p unit), with a kicker line on
 *   top, the main text and a foot line.
 * - **Panel** (`side` and `full` slots): the share-card look of E's verse card (`verseCard.ts`:
 *   ground of the colourway, margin strip with the wordmark, one text column, the type steps of
 *   the nearest share format), with a kicker, the main text and a foot after the rubric rule.
 *
 * Text keeps clear of the parts of the box the vertical-video apps cover (`env.clear`, from
 * `safe.ts`); ground and strip may run underneath. A kicker that is an attribution (a quote's
 * author and work) and a foot that is a licence or credit line (word, picture and person cards)
 * are never cut or shrunk: the main text gives way first (PLAN §13.4 no. 4).
 * Painted on a canvas only, never put into the DOM (PLAN §3 no. 4). Each function returns the
 * boxes of the text it set (box pixels), for the safe-zone tests.
 */
import { drawLayout, drawSingle, singleBaseline, type TextLayout } from '../../../share/canvasText';
import { cardColors, cardFonts } from '../../../share/cardTheme';
import { quoteDirection } from '../../../share/hebrew';
import { wrapText, type FontSpec, type Measure } from '../../../panels/slides/layout';
import { cssFont } from '../../../panels/slides/render';
import { SLIDE_COLORS } from '../../../panels/slides/themes';
import { maxTextLines, measureWith, SAFE_MARGIN } from '../../overlay';
import type { CardPlacement, VerseStyle } from '../../scene/model';
import type { Rect, Size } from '../../scene/transform';
import { BRAND, c2d, cardFrame, fit, font, set, style, type CardFrame, type Ctx } from '../../sources/verseCard';
import type { EdgePixels } from '../safe';

/** Where and how a card is painted. */
export interface CardDrawEnv {
  /** The canvas: the slot's box in output pixels. */
  box: Size;
  /** Output pixels per pixel of a 1080p frame (the output's shorter side / 1080). */
  unit: number;
  style: VerseStyle;
  placement: CardPlacement;
  /** Box pixels per edge the text keeps clear of (platform zones over the box; 0 when clear). */
  clear: EdgePixels;
}

/** The text of a card: a kicker line, the main text and a foot line (each may be ''). */
export interface CardText {
  kicker: string;
  main: string;
  foot: string;
  /** The main text is a title (display type, fewer lines) rather than running text. */
  title?: boolean;
  /** The kicker is an attribution: wrapped, never cut, set before the main text gives way. */
  attribution?: boolean;
  /** The foot is a licence or credit line (S6, S7): wrapped, never cut, set before the main text gives way. */
  footAttribution?: boolean;
}

export const NO_CLEAR: EdgePixels = { top: 0, right: 0, bottom: 0, left: 0 };

/** The box less what is covered. */
export function clearRect(box: Size, clear: EdgePixels): Rect {
  return { x: clear.left, y: clear.top, w: Math.max(1, box.w - clear.left - clear.right), h: Math.max(1, box.h - clear.top - clear.bottom) };
}

/** Paints a card's text in its slot's shape: a band for lower thirds, a panel for side and full slots. */
export function drawCard(ctx: Ctx, card: CardText, env: CardDrawEnv): Rect[] {
  return env.placement === 'lowerThird' ? drawBand(ctx, card, env) : drawPanel(ctx, card, env);
}

// ---------------------------------------------------------------------------------------------
// Band.

/** Main-text sizes at 1080 px, largest first: running text as the verse lower third, titles larger. */
const TEXT_STEPS = [46, 42, 38, 34, 31, 28];
const TITLE_STEPS = [58, 52, 46, 42, 38, 34, 31];
/** Inner padding of the band at 1080 px (the verse lower third's). */
const PAD = 28;
const LINE = 1.28;
const TITLE_LINE = 1.18;
/** Kicker and foot sizes in main-text sizes. */
const KICKER = 0.62;
const KICKER_ATTRIBUTION = 0.7;
const FOOT = 0.6;
/** Titles take at most this many lines in a band. */
const MAX_TITLE_LINES = 3;
/** An attribution wraps onto at most this many lines (it is never cut). */
const MAX_KICKER_LINES = 3;
const BAND_ALPHA = 0.9;

export interface PlacedText {
  text: string;
  x: number;
  /** Top of the line box; the baseline sits at `top + baseline`. */
  top: number;
  /** Line height (the line's box: `top` … `top + height`). */
  height: number;
  baseline: number;
  font: FontSpec;
  color: 'text' | 'rubric' | 'secondary';
}

export interface BandLayout {
  band: Rect;
  lines: PlacedText[];
}

function ellipsize(line: string, maxWidth: number, f: FontSpec, measure: Measure): string {
  let s = line;
  while (s.length > 1 && measure(`${s}…`, f) > maxWidth) s = s.slice(0, -1).trimEnd();
  return `${s}…`;
}

/** Line heights in font sizes: kicker, foot. */
const KICKER_LINE = 1.25;
const FOOT_LINE = 1.4;

/**
 * Places a band card in its box: the band spans the clear width less the margin and sits at the
 * bottom of the clear part; the main text takes the largest step at which it fits its lines and
 * the room, else the smallest, cut with an ellipsis. An attribution kicker keeps all its words.
 */
export function layoutBand(card: CardText, box: Size, clear: EdgePixels, unit: number, measure: Measure): BandLayout {
  const area = clearRect(box, clear);
  const margin = Math.round(Math.min(area.w, area.h) * SAFE_MARGIN);
  const pad = Math.round(PAD * unit);
  const bandW = Math.max(1, area.w - 2 * margin);
  const inner = Math.max(1, bandW - 2 * pad);
  const room = Math.max(1, area.h - 2 * margin);
  const steps = card.title ? TITLE_STEPS : TEXT_STEPS;
  const lineK = card.title ? TITLE_LINE : LINE;
  const maxLines = card.title ? Math.min(MAX_TITLE_LINES, maxTextLines(bandW, unit)) : maxTextLines(bandW, unit);
  const mainFont = (size: number): FontSpec => (card.title ? { family: 'display', weight: 600, size } : { family: 'text', weight: 400, size });
  const kickerFont = (size: number): FontSpec => ({ family: 'display', weight: 600, size: Math.round(size * (card.attribution ? KICKER_ATTRIBUTION : KICKER)), tracking: card.attribution ? 0.01 : 0.06 });
  const footFont = (size: number): FontSpec => ({ family: 'small', weight: 600, size: Math.round(size * FOOT), tracking: 0.02 });
  const kickerLines = (size: number): string[] => {
    if (!card.kicker) return [];
    const f = kickerFont(size);
    if (card.attribution) return wrapText(card.kicker, inner, f, measure).slice(0, MAX_KICKER_LINES);
    return [measure(card.kicker, f) > inner ? ellipsize(card.kicker, inner, f, measure) : card.kicker];
  };
  const footLines = (size: number): string[] => {
    if (!card.foot) return [];
    const f = footFont(size);
    if (card.footAttribution) return wrapText(card.foot, inner, f, measure).slice(0, MAX_KICKER_LINES);
    return [measure(card.foot, f) > inner ? ellipsize(card.foot, inner, f, measure) : card.foot];
  };
  const heightOf = (size: number, kicker: number, lines: number, foot = footLines(size).length) =>
    Math.ceil(2 * pad + kicker * kickerFont(size).size * KICKER_LINE + lines * size * lineK + foot * footFont(size).size * FOOT_LINE);

  let size = steps[steps.length - 1]! * unit;
  let lines: string[] = [];
  let kick: string[] = [];
  for (const step of steps) {
    size = step * unit;
    lines = card.main ? wrapText(card.main.trim(), inner, mainFont(size), measure) : [];
    kick = kickerLines(size);
    if (lines.length <= maxLines && heightOf(size, kick.length, lines.length) <= room) break;
  }
  // What fits: the kicker first, then as many main lines as the room takes (at least one).
  let fitLines = Math.min(lines.length, maxLines);
  while (fitLines > 1 && heightOf(size, kick.length, fitLines) > room) fitLines--;
  if (lines.length > fitLines) {
    lines = lines.slice(0, fitLines);
    lines[fitLines - 1] = ellipsize(lines[fitLines - 1]!, inner, mainFont(size), measure);
  }
  const bandH = heightOf(size, kick.length, lines.length);
  const band = { x: area.x + margin, y: area.y + area.h - margin - bandH, w: bandW, h: bandH };
  const left = band.x + pad;
  const out: PlacedText[] = [];
  let top = band.y + pad;
  const place = (text: string, f: FontSpec, lineHeight: number, color: PlacedText['color']) => {
    const height = f.size * lineHeight;
    // The baseline a little below the middle of the line box, as the share card's text setter does.
    out.push({ text, x: left, top, height, baseline: height / 2 + f.size * 0.33, font: f, color });
    top += height;
  };
  const kf = kickerFont(size);
  for (const k of kick) place(k, kf, KICKER_LINE, 'rubric');
  const mf = mainFont(size);
  for (const l of lines) place(l, mf, lineK, 'text');
  const ff = footFont(size);
  for (const f of footLines(size)) place(f, ff, FOOT_LINE, 'secondary');
  return { band, lines: out };
}

/** Paints a band card on a transparent box-sized canvas. */
export function drawBand(ctx: Ctx, card: CardText, env: CardDrawEnv): Rect[] {
  const colors = SLIDE_COLORS[env.style];
  const measure = measureWith(ctx);
  const layout = layoutBand(card, env.box, env.clear, env.unit, measure);
  ctx.clearRect(0, 0, env.box.w, env.box.h);
  const { band } = layout;
  ctx.save();
  ctx.globalAlpha = BAND_ALPHA;
  ctx.fillStyle = colors.ground;
  ctx.beginPath();
  ctx.roundRect(band.x, band.y, band.w, band.h, Math.round(10 * env.unit));
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(band.x, band.y, Math.max(3, Math.round(6 * env.unit)), band.h);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const boxes: Rect[] = [];
  for (const line of layout.lines) {
    ctx.font = cssFont(line.font);
    ctx.fillStyle = colors[line.color];
    ctx.fillText(line.text, line.x, line.top + line.baseline);
    boxes.push({ x: line.x, y: line.top, w: measure(line.text, line.font), h: line.height });
  }
  return boxes;
}

// ---------------------------------------------------------------------------------------------
// Panel.

/** Ground, margin strip and wordmark over the whole box; the wordmark only where nothing covers the strip. */
export function drawPanelChrome(ctx: Ctx, box: Size, f: CardFrame, verseStyle: VerseStyle, wordmark: boolean): void {
  const colors = cardColors[verseStyle];
  ctx.clearRect(0, 0, box.w, box.h);
  ctx.fillStyle = colors.ground;
  ctx.fillRect(0, 0, box.w, box.h);
  ctx.fillStyle = colors.band;
  ctx.fillRect(box.w - f.band, 0, f.band, box.h);
  const wm = f.g.wordmark;
  const size = wm.fontSize * f.k;
  if (!wordmark || size < 6) return;
  ctx.save();
  ctx.translate(box.w - f.band / 2, box.h - wm.bottom * f.k);
  ctx.rotate(-Math.PI / 2);
  const wmFont = font(cardFonts.wordmark);
  drawSingle(c2d(ctx), BRAND, wmFont, size, wm.letterSpacing * f.k, colors.onBand, 0, singleBaseline(c2d(ctx), wmFont, size));
  ctx.restore();
}

/** The box of a laid-out text drawn at (x, y). */
export const layoutBox = (l: TextLayout, x: number, y: number, w: number, rtl: boolean): Rect => {
  const width = Math.max(0, ...l.lines.map((line) => line.width));
  return { x: rtl ? x + w - width : x, y, w: width, h: l.height };
};

/**
 * Paints a panel card filling its box (opaque): the share-card column inside the clear part of the
 * box, the kicker in the rubric colour on top, the main text at the largest step that fits, the
 * foot after the rubric rule. Returns the text boxes.
 */
export function drawPanel(ctx: Ctx, card: CardText, env: CardDrawEnv): Rect[] {
  const area = clearRect(env.box, env.clear);
  const f = cardFrame({ w: area.w, h: area.h });
  const { g, k } = f;
  const colors = cardColors[env.style];
  // The strip runs along the whole box's right edge; where an app covers it, it keeps its colour
  // but loses the wordmark.
  drawPanelChrome(ctx, env.box, f, env.style, env.clear.right === 0);
  const x0 = area.x + f.x;
  const y0 = area.y + f.y;
  const w = env.clear.right > 0 ? Math.max(1, f.w + f.band) : f.w;
  const kicker = card.kicker ? set(ctx, card.kicker, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), w) : null;
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 1.5 : 0;
  const rule = g.ruleWidth * k;
  const footW = Math.max(1, w - rule - g.ruleGap * k);
  const foot = card.foot ? set(ctx, card.foot, font(cardFonts.detail), colors.secondary, style(g.detail.fontSize * k, g.detail.lineHeight * k), footW) : null;
  const footH = foot ? g.citationGap * k + foot.height : 0;
  const rtl = quoteDirection(card.main) === 'rtl';
  let main: TextLayout | null = null;
  fit(f, f.h, (s) => {
    // Titles a step larger than running text; running text one step smaller than a verse.
    const scale = card.title ? 1 : 0.86;
    main = card.main ? set(ctx, card.main, font(cardFonts.quote), colors.quote, style(s.fontSize * scale, s.lineHeight * scale, s.letterSpacing * scale), w, rtl) : null;
    return kickerH + (main?.height ?? 0) + footH;
  });
  const m = main as TextLayout | null;
  const total = kickerH + (m?.height ?? 0) + footH;
  let y = y0 + Math.max(0, (f.h - total) / 2);
  const boxes: Rect[] = [];
  if (kicker) {
    drawLayout(c2d(ctx), kicker, x0, y, w, 'left');
    boxes.push(layoutBox(kicker, x0, y, w, false));
  }
  y += kickerH;
  if (m) {
    drawLayout(c2d(ctx), m, x0, y, w, rtl ? 'right' : 'left');
    boxes.push(layoutBox(m, x0, y, w, rtl));
    y += m.height;
  }
  if (foot) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(x0, y, rule, foot.height);
    const tx = x0 + rule + g.ruleGap * k;
    drawLayout(c2d(ctx), foot, tx, y, footW, 'left');
    boxes.push(layoutBox(foot, tx, y, footW, false));
  }
  return boxes;
}
