/**
 * Shared geometry of the panel cards of packages S6 and S7 (quote, word, compare, person,
 * timeline, picture, plan): the share-card column of E's verse card inside the clear part of the
 * slot's box (`draw.ts` `drawPanel` does the same for plain cards), and two small helpers the
 * painters use to set lines that are never cut (attributions, licence and credit lines) and to keep
 * running text inside the room that is left.
 *
 * Painted on a canvas only (PLAN §3 no. 4); every painter returns the boxes of the text it set.
 */
import type { TextLayout } from '../../../share/canvasText';
import { cardColors, cardFonts, type CardColors, type CardGeometry } from '../../../share/cardTheme';
import type { Rect } from '../../scene/transform';
import { cardFrame, font, set, style, type CardFrame, type Ctx } from '../../sources/verseCard';
import { clearRect, drawPanelChrome, type CardDrawEnv } from './draw';

/** The text column of a panel card, after its ground, margin strip and wordmark are painted. */
export interface PanelColumn {
  f: CardFrame;
  g: CardGeometry;
  /** Box pixels per pixel of the share format. */
  k: number;
  colors: CardColors;
  /** Left, top, width and height of the text column (box pixels). */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Paints the panel's chrome (ground, strip, wordmark where nothing covers it) and returns its column. */
export function openPanel(ctx: Ctx, env: CardDrawEnv): PanelColumn {
  const area = clearRect(env.box, env.clear);
  const f = cardFrame({ w: area.w, h: area.h });
  drawPanelChrome(ctx, env.box, f, env.style, env.clear.right === 0);
  // Where an app covers the strip, the column may use the strip's width (as `drawPanel`).
  const w = env.clear.right > 0 ? Math.max(1, f.w + f.band) : f.w;
  return { f, g: f.g, k: f.k, colors: cardColors[env.style], x: area.x + f.x, y: area.y + f.y, w, h: f.h };
}

/** The kicker line of a panel (rubric colour, the share card's reference type), wrapped to the column. */
export function kickerOf(ctx: Ctx, p: PanelColumn, text: string): TextLayout | null {
  return text ? set(ctx, text, font(cardFonts.reference), p.colors.rubric, style(p.g.reference.fontSize * p.k, p.g.reference.lineHeight * p.k), p.w) : null;
}

/** A detail line (secondary colour, the share card's detail type), wrapped to `width`. */
export function detailOf(ctx: Ctx, p: PanelColumn, text: string, width: number, color = p.colors.secondary): TextLayout | null {
  return text ? set(ctx, text, font(cardFonts.detail), color, style(p.g.detail.fontSize * p.k, p.g.detail.lineHeight * p.k), width) : null;
}

/** The first lines of a layout that fit `room` (at least one); the layout itself when it fits. */
export function clipLayout(l: TextLayout, room: number): TextLayout {
  if (l.height <= room + 0.5 || l.lines.length <= 1) return l;
  const n = Math.max(1, Math.floor((room + 0.5) / l.lineHeight));
  return { ...l, lines: l.lines.slice(0, n), height: n * l.lineHeight };
}

/** The box of a laid-out text drawn at (x, y) in a column of width `w` (right-aligned for RTL). */
export function boxOf(l: TextLayout, x: number, y: number, w: number, rtl = false): Rect {
  const width = Math.max(0, ...l.lines.map((line) => line.width));
  return { x: rtl ? x + w - width : x, y, w: width, h: l.height };
}
