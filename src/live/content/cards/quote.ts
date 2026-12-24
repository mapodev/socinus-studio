/**
 * The `quote` card (docs/livestream/PLAN.md §13.2 item 7, §13.4, package S6): a work quote on air.
 *
 * - **Text through the guard only.** The entry holds its reference; the text and the attribution
 *   come from `TakeContext.quote` (`live_quote`, `ExportKind::Stream`) when it is taken: one export
 *   action on the first take in a window session, nothing more for a re-take, paging or a
 *   recording (the window's quote cache). A refusal throws the guard's reason: nothing goes on air.
 *   The card is `protected`: never built ahead, its pages are kept only while it is on air, and its
 *   session-log mark is "author, work" from the entry's labels, never the text.
 * - **Attribution first** (§13.4 no. 4): author and work from the guard's answer, never from the
 *   entry's labels, with "…" when the guard cut the text. The painter sets this block before the
 *   quote and shrinks the quote, never the attribution; nothing in the source properties hides it.
 * - **Long quotes page** at sentence boundaries, at most `MAX_SLIDE_CHARS` per page (as slides and
 *   verses), "2/3" under the attribution.
 *
 * Side and full slots get a panel with a hanging quotation mark; a lower third the band of S3 with
 * the attribution as its never-cut kicker. Replaces S3's plain quote card (`text.ts`).
 */
import { drawLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import { quoteDirection } from '../../../share/hebrew';
import { MAX_SLIDE_CHARS, splitLongText } from '../../../panels/slides/deck';
import type { RunQuote } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import { drawCard, type CardDrawEnv } from './draw';
import { boxOf, clipLayout, detailOf, openPanel } from './panel';
import { attributionOf, MAX_TEXT_PAGES, TEXT_PAGE_CHARS } from './text';

export interface QuotePage extends CardPage {
  /** Author and work title from the guard's answer. */
  author: string;
  work: string;
  /** This page's part of the quote ("…" at the end of the last page when the guard cut it). */
  text: string;
  /** "2/3" on paged quotes, else ''. */
  part: string;
}

/** The guard's quote in pages of at most `MAX_SLIDE_CHARS` at sentence boundaries. */
export function quotePages(q: { text: string; workTitle: string; author: string | null; truncated: boolean }, chars = MAX_SLIDE_CHARS): QuotePage[] {
  const parts = q.text.trim() ? splitLongText(q.text, chars).slice(0, MAX_TEXT_PAGES) : [''];
  const last = parts.length - 1;
  return parts.map((text, i) => ({
    author: (q.author ?? '').trim(),
    work: q.workTitle.trim(),
    text: i === last && q.truncated ? `${text} …` : text,
    part: parts.length > 1 ? `${i + 1}/${parts.length}` : '',
  }));
}

/** Side slot for long quotes (a whole paragraph, or more than a lower third holds), else a lower third. */
export function quotePlacement(e: Pick<RunQuote, 'start' | 'end'>): 'side' | 'lowerThird' {
  return e.start === null || e.end === null || e.end - e.start > TEXT_PAGE_CHARS ? 'side' : 'lowerThird';
}

/** The quotation mark hanging over the quote, in sizes of the share card's reference type. */
const MARK_SCALE = 3.2;
/** Height the mark takes in the column, in its font size (the glyph sits high in its em box). */
const MARK_ROOM = 0.42;
/** Running text of a quote: a step smaller than a verse, as `drawPanel` sets running text. */
const QUOTE_SCALE = 0.86;

/** A panel (side and full slots): quotation mark, the quote, then the rule with author, work and part. */
export function drawQuotePanel(ctx: Ctx, page: QuotePage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const rule = g.ruleWidth * k;
  const attW = Math.max(1, p.w - rule - g.ruleGap * k);
  // The attribution block is set first, at its own size: the quote takes what is left.
  const author = page.author ? set(ctx, page.author, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), attW) : null;
  const work = detailOf(ctx, p, page.work, attW, author ? colors.secondary : colors.rubric);
  const part = detailOf(ctx, p, page.part, attW);
  const attH = (author?.height ?? 0) + (work?.height ?? 0) + (part?.height ?? 0);
  const gap = g.citationGap * k;
  const markSize = g.reference.fontSize * k * MARK_SCALE;
  const markH = markSize * MARK_ROOM;
  const room = Math.max(1, p.h - markH - gap - attH);
  const rtl = quoteDirection(page.text) === 'rtl';
  let main = set(ctx, page.text, font(cardFonts.quote), colors.quote, style(1, 1), p.w, rtl);
  fit(p.f, room, (s) => {
    main = set(ctx, page.text, font(cardFonts.quote), colors.quote, style(s.fontSize * QUOTE_SCALE, s.lineHeight * QUOTE_SCALE, s.letterSpacing * QUOTE_SCALE), p.w, rtl);
    return main.height;
  });
  main = clipLayout(main, room);
  const total = markH + main.height + gap + attH;
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  ctx.font = `${cardFonts.quote.weight} ${markSize}px "${cardFonts.quote.family}"`;
  ctx.fillStyle = colors.rubric;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const markW = ctx.measureText('“').width;
  const markX = rtl ? p.x + p.w - markW : p.x;
  ctx.fillText('“', markX, y + markSize * 0.74);
  boxes.push({ x: markX, y, w: markW, h: markH });
  y += markH;
  drawLayout(c2d(ctx), main, p.x, y, p.w, rtl ? 'right' : 'left');
  boxes.push(boxOf(main, p.x, y, p.w, rtl));
  y += main.height + gap;
  ctx.fillStyle = colors.rubric;
  ctx.fillRect(p.x, y, rule, attH);
  const tx = p.x + rule + g.ruleGap * k;
  for (const l of [author, work, part]) {
    if (!l) continue;
    drawLayout(c2d(ctx), l, tx, y, attW, 'left');
    boxes.push(boxOf(l, tx, y, attW));
    y += l.height;
  }
  return boxes;
}

/** A lower third: "author, work" as the never-cut kicker, the quote, the part in the foot. */
function drawQuoteBand(ctx: Ctx, page: QuotePage, env: CardDrawEnv): Rect[] {
  return drawCard(ctx, { kicker: attributionOf(page.author, page.work), main: page.text, foot: page.part, attribution: true }, env);
}

provideCard('quote', {
  placement: quotePlacement,
  protected: true,
  pages: async (e, ctx) => quotePages(await ctx.quote({ workId: e.workId, blockId: e.blockId, start: e.start, end: e.end })),
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawQuoteBand(ctx, page as QuotePage, env) : drawQuotePanel(ctx, page as QuotePage, env)),
  // The entry's labels: the quote text never goes into the session log.
  mark: (e) => attributionOf(e.author, e.work),
});
