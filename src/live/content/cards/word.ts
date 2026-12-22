/**
 * The `word` card (docs/livestream/PLAN.md §13.2 item 8, package S6): a word study on air. Lemma in
 * its own script and direction (Hebrew right to left in the Hebrew face, Greek in the card's
 * display face), transliteration, Strong number, gloss, a short meaning cut at a sentence boundary,
 * and the lexicon's licence line (STEPBible CC BY 4.0, the open lexica per source, §13.4 no. 4),
 * which is never cut: the meaning gives way first.
 *
 * Free data: the workspace resolves the fields (`panels/wordstudy/live.ts`), the card only paints
 * them, so its pages are built ahead like any free card. Side and full slots get a panel; a lower
 * third the band of S3 with the licence as its never-cut foot.
 */
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import type { RunWord } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import { sentenceCut } from '../from/word';
import { drawCard, type CardDrawEnv } from './draw';
import { boxOf, clipLayout, detailOf, kickerOf, openPanel } from './panel';

/** Characters of the meaning on a card (whole sentences up to this; one long first sentence is cut at a word). */
export const WORD_MEANING_CHARS = 260;

export interface WordPage extends CardPage {
  /** "Word study · G26". */
  kicker: string;
  lemma: string;
  hebrew: boolean;
  translit: string;
  gloss: string;
  meaning: string;
  licence: string;
}

/** The card's page of a word entry (`kind` is the translated name of the kind, "Word study"). */
export function wordPage(e: RunWord, kind: string): WordPage {
  return {
    kicker: [kind, e.strong].filter(Boolean).join(' · '),
    lemma: e.lemma,
    hebrew: e.hebrew,
    translit: e.translit,
    gloss: e.gloss,
    meaning: sentenceCut(e.meaning, WORD_MEANING_CHARS),
    licence: e.licence,
  };
}

/** Sizes in main-text steps: the lemma large, the gloss as a title, the meaning as running text. */
const LEMMA = 1.7;
const TRANSLIT = 0.6;
const GLOSS = 0.82;
const MEANING = 0.56;

/** A panel: kicker, lemma (own script and direction), transliteration, gloss, meaning, licence after the rule. */
export function drawWordPanel(ctx: Ctx, page: WordPage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const kicker = kickerOf(ctx, p, page.kicker);
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 1.5 : 0;
  const rule = g.ruleWidth * k;
  const footW = Math.max(1, p.w - rule - g.ruleGap * k);
  // The licence is set first, at its own size: never cut.
  const licence = detailOf(ctx, p, page.licence, footW);
  const footH = licence ? g.citationGap * k + licence.height : 0;
  const room = Math.max(1, p.h - kickerH - footH);
  // Set in `fit`'s callback (typed with `as`: TypeScript does not follow assignments in callbacks).
  let lemma = null as TextLayout | null;
  let translit = null as TextLayout | null;
  let gloss = null as TextLayout | null;
  let meaning = null as TextLayout | null;
  let gap = 0;
  const heightOf = () => (lemma?.height ?? 0) + (translit?.height ?? 0) + (gloss ? gap + gloss.height : 0) + (meaning ? gap + meaning.height : 0);
  fit(p.f, room, (s) => {
    const st = (scale: number) => style(s.fontSize * scale, s.lineHeight * scale, s.letterSpacing * scale);
    gap = s.lineHeight * 0.3;
    lemma = set(ctx, page.lemma, font(page.hebrew ? cardFonts.hebrew : cardFonts.quote), colors.quote, st(LEMMA), p.w, page.hebrew);
    translit = page.translit ? set(ctx, page.translit, font(cardFonts.subtitle), colors.secondary, st(TRANSLIT), p.w) : null;
    gloss = page.gloss ? set(ctx, page.gloss, font(cardFonts.quote), colors.rubric, st(GLOSS), p.w) : null;
    meaning = page.meaning ? set(ctx, page.meaning, font(cardFonts.body), colors.quote, st(MEANING), p.w) : null;
    return heightOf();
  });
  // Still too long at the smallest step: the meaning gives way.
  if (meaning && heightOf() > room) meaning = clipLayout(meaning, Math.max(0, room - (heightOf() - meaning.height)));
  const total = kickerH + heightOf() + footH;
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  const put = (l: TextLayout | null, rtl = false) => {
    if (!l) return;
    drawLayout(c2d(ctx), l, p.x, y, p.w, rtl ? 'right' : 'left');
    boxes.push(boxOf(l, p.x, y, p.w, rtl));
    y += l.height;
  };
  put(kicker);
  y += kicker ? kickerH - kicker.height : 0;
  put(lemma, page.hebrew);
  put(translit);
  if (gloss) y += gap;
  put(gloss);
  if (meaning) y += gap;
  put(meaning);
  if (licence) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(p.x, y, rule, licence.height);
    const tx = p.x + rule + g.ruleGap * k;
    drawLayout(c2d(ctx), licence, tx, y, footW, 'left');
    boxes.push(boxOf(licence, tx, y, footW));
  }
  return boxes;
}

/** A lower third: Strong number and transliteration, lemma and gloss as the title, the licence as the foot. */
function drawWordBand(ctx: Ctx, page: WordPage, env: CardDrawEnv): Rect[] {
  const kicker = [page.kicker, page.translit].filter(Boolean).join(' · ');
  const main = [page.lemma, page.gloss].filter(Boolean).join(' – ');
  return drawCard(ctx, { kicker, main, foot: page.licence, title: true, footAttribution: true }, env);
}

provideCard('word', {
  placement: () => 'side',
  pages: (e, ctx) => [wordPage(e, ctx.t('live.content.kind.word'))],
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawWordBand(ctx, page as WordPage, env) : drawWordPanel(ctx, page as WordPage, env)),
  mark: (e) => [e.strong, e.lemma].filter(Boolean).join(' '),
});
