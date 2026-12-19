/**
 * The `text` card (package S3): a free text from Studio (an illustration, a note, a book passage of
 * the user's own; PLAN §13.2). Title as the kicker, the text in pages a card can hold, the source
 * line (`source`, the attribution of a personal book) as the foot on every page.
 *
 * Also the plain card of a work quote (`quote`) until package S6 registers its own: its text comes
 * through the guard at take time (`TakeContext.quote`), the attribution from the guard's answer
 * ("author, work"), never from the entry's labels; the pages are kept only while on air.
 */
import { splitLongText } from '../../../panels/slides/deck';
import { provideCard, provideFallbackCard, type CardPage } from '../cards';
import { drawCard, type CardText } from './draw';

/** Characters of one page of a text card (a lower third holds about three lines of this). */
export const TEXT_PAGE_CHARS = 220;
/** Pages of one text card at most (the rest is not shown; the run sheet says it is long). */
export const MAX_TEXT_PAGES = 12;

export interface TextPage extends CardPage {
  kicker: string;
  main: string;
  foot: string;
  /** The kicker is an attribution (never cut). */
  attribution: boolean;
}

/** Pages of a text: whole when it fits, else split at sentences, clauses, words; "(1/3)" in the foot. */
export function textPages(kicker: string, text: string, foot: string, attribution = false, chars = TEXT_PAGE_CHARS): TextPage[] {
  const parts = text.trim() ? splitLongText(text, chars).slice(0, MAX_TEXT_PAGES) : [''];
  return parts.map((main, i) => ({
    kicker,
    main,
    foot: parts.length > 1 ? [foot, `${i + 1}/${parts.length}`].filter(Boolean).join(' · ') : foot,
    attribution,
  }));
}

const drawText = (ctx: Parameters<typeof drawCard>[0], page: CardPage, env: Parameters<typeof drawCard>[2]) => {
  const p = page as TextPage;
  const card: CardText = { kicker: p.kicker, main: p.main, foot: p.foot, attribution: p.attribution, title: !p.main.trim() };
  return drawCard(ctx, card, env);
};

provideCard('text', {
  placement: (e) => (e.text.length > TEXT_PAGE_CHARS * 2 ? 'side' : 'lowerThird'),
  pages: (e) => (e.text.trim() ? textPages(e.title, e.text, e.source) : textPages('', e.title, e.source)),
  draw: drawText,
  mark: (e) => e.title || e.source || e.text.slice(0, 80),
});

/** "author, work" of a quote: the guard's answer, never the entry's labels. */
export const attributionOf = (author: string | null, work: string) => [author?.trim(), work.trim()].filter(Boolean).join(', ');

provideFallbackCard('quote', {
  placement: () => 'lowerThird',
  protected: true,
  pages: async (e, ctx) => {
    const q = await ctx.quote({ workId: e.workId, blockId: e.blockId, start: e.start, end: e.end });
    return textPages(attributionOf(q.author, q.workTitle), q.text, q.truncated ? '…' : '', true);
  },
  draw: drawText,
  // The labels the entry carries; the guard's answer is the same for real references.
  mark: (e) => attributionOf(e.author, e.work),
});
