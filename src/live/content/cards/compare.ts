/**
 * The `compare` card (docs/livestream/PLAN.md §13.2 item 9, package S6): one passage in two or
 * three free editions, verse by verse (one page per verse, "2/5" in the foot), side by side in a
 * wide box (16:9) and stacked in a tall one (9:16, side slots).
 *
 * - **Free editions only** (E's `isFreeEdition`): the Live Studio reads the verses itself with
 *   `getChapter` (on its allow-list), so no text travels in the entry. Editions that are not
 *   installed or not free are left out; fewer than two left refuses the take with a message.
 * - **Differences** (package CW1a, `src/core/diff/`): the words of every edition that differ from
 *   the first one (the base) are painted in the rubric colour, word by word for editions in the
 *   base's language. Editions in other languages would need the Strong links of the reader, which
 *   the Live Studio cannot read; they stay unmarked, and the legend names only what was compared.
 *
 * The card goes to the full slot; a side slot stacks the editions; a lower third shows one line per
 * edition. Free data: built ahead like any free card.
 */
import { addTexts } from '../../../app/i18n';
import { formatReference } from '../../../core/bibleref';
import { DEFAULT_OPTIONS, markWords, marksAgainstBase, type MarkEdition } from '../../../core/diff';
import { api, type VersionInfo, type VerseRow } from '../../../ipc/api';
import { drawLayout, layoutSpans, type Span, type TextLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import { quoteDirection } from '../../../share/hebrew';
import { chaptersOf } from '../../../panels/slides/deck';
import type { RunCompare } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { isFreeEdition, rangesOfPairs } from '../../verses';
import { provideCard, type CardPage } from '../cards';
import { refLang } from '../from/ids';
import { drawCard, type CardDrawEnv } from './draw';
import { boxOf, clipLayout, detailOf, kickerOf, openPanel } from './panel';

addTexts({
  de: { 'live.content.compareNone': 'Für den Vergleich braucht es mindestens zwei freie Ausgaben, die installiert sind.', 'live.content.compareMarks': 'Abweichungen von {base} markiert' },
  en: { 'live.content.compareNone': 'A comparison needs at least two free editions that are installed.', 'live.content.compareMarks': 'Differences from {base} marked' },
  pl: { 'live.content.compareNone': 'Porównanie wymaga co najmniej dwóch zainstalowanych wolnych wydań.', 'live.content.compareMarks': 'Zaznaczono różnice względem {base}' },
});

/** Pages (verses) of one compare card at most; the rest of a longer passage is left out. */
export const MAX_COMPARE_PAGES = 40;

export interface CompareColumn {
  code: string;
  /** The edition's title as the version list gives it. */
  label: string;
  text: string;
  /** Character ranges `[start, end)` of the words that differ from the base. */
  marks: [number, number][];
}

export interface ComparePage extends CardPage {
  reference: string;
  columns: CompareColumn[];
  /** "Differences from Lutherbibel 1912 marked" when any edition was compared; else ''. */
  legend: string;
  /** "2/5" on passages of several verses, else ''. */
  part: string;
}

/** The marked words of `others` against `base` for one verse (canon id), as character ranges per edition code. */
export function verseMarks(base: { code: string; lang: string; row: VerseRow | undefined }, others: readonly { code: string; lang: string; row: VerseRow | undefined }[]): Map<string, [number, number][]> {
  const edition = (e: (typeof others)[number]): MarkEdition => ({
    code: e.code,
    lang: e.lang,
    verses: e.row ? [{ canonIds: [e.row.canonId], words: markWords(e.row.text, e.row.tokensJson, e.row.canonId) }] : [],
  });
  const b = edition(base);
  const list = others.map(edition);
  const marks = marksAgainstBase(b, list, DEFAULT_OPTIONS);
  const out = new Map<string, [number, number][]>();
  list.forEach((e) => {
    const set = marks.get(e.code)?.marks.get(0);
    const words = e.verses[0]?.words ?? [];
    out.set(e.code, set ? [...set].sort((x, y) => x - y).map((i) => [words[i]!.start, words[i]!.end] as [number, number]) : []);
  });
  return out;
}

/** The verses of a compare entry in its editions, one page per verse (canon id), with the differences. */
export async function comparePages(e: RunCompare, t: (key: string, vars?: Record<string, string | number>) => string, uiLang: string, versions: readonly VersionInfo[]): Promise<ComparePage[]> {
  const editions = e.editions.map((code) => versions.find((v) => v.code === code)).filter((v): v is VersionInfo => v !== undefined && isFreeEdition(v));
  if (editions.length < 2) throw new Error(t('live.content.compareNone'));
  const ranges = rangesOfPairs(e.ranges);
  const inPairs = (id: number) => e.ranges.some(([from, to]) => id >= from && id <= to);
  const rows = await Promise.all(
    editions.map(async (v) => {
      const byCanon = new Map<number, VerseRow>();
      for (const range of ranges) {
        const chapters = await Promise.all(chaptersOf(range).map((c) => api.getChapter(v.code, range.book, c).catch(() => [] as VerseRow[])));
        for (const r of chapters.flat()) if (inPairs(r.canonId) && !byCanon.has(r.canonId)) byCanon.set(r.canonId, r);
      }
      return byCanon;
    }),
  );
  const ids = [...new Set(rows.flatMap((m) => [...m.keys()]))].sort((a, b) => a - b).slice(0, MAX_COMPARE_PAGES);
  if (ids.length === 0) throw new Error(t('live.content.compareNone'));
  const [base, ...others] = editions;
  // A legend only where something was compared (editions in the base's language).
  const compared = others.some((o) => o.lang.split(/[-_]/)[0] === base!.lang.split(/[-_]/)[0]);
  const legend = compared ? t('live.content.compareMarks', { base: base!.title }) : '';
  const lang = refLang(uiLang);
  return ids.map((id, i) => {
    const row = (j: number) => rows[j]!.get(id);
    const marks = verseMarks(
      { code: base!.code, lang: base!.lang, row: row(0) },
      others.map((o, j) => ({ code: o.code, lang: o.lang, row: row(j + 1) })),
    );
    return {
      reference: formatReference(id, id, lang, 'short'),
      columns: editions.map((v, j) => ({ code: v.code, label: v.title, text: row(j)?.text ?? '', marks: marks.get(v.code) ?? [] })),
      legend,
      part: ids.length > 1 ? `${i + 1}/${ids.length}` : '',
    };
  });
}

/** Spans of a verse with its marked words in the rubric colour. */
export function markedSpans(c: CompareColumn, colors: { quote: string; rubric: string }): Span[] {
  const f = font(cardFonts.quote);
  const out: Span[] = [];
  let pos = 0;
  for (const [s, e] of c.marks) {
    if (s < pos || e > c.text.length) continue;
    if (s > pos) out.push({ text: c.text.slice(pos, s), font: f, color: colors.quote });
    out.push({ text: c.text.slice(s, e), font: f, color: colors.rubric });
    pos = e;
  }
  if (pos < c.text.length) out.push({ text: c.text.slice(pos), font: f, color: colors.quote });
  return out.length > 0 ? out : [{ text: c.text, font: f, color: colors.quote }];
}

/** Editions sit side by side when the column is clearly wider than high, else stacked. */
export const sideBySide = (w: number, h: number, n: number): boolean => n > 1 && w > h * 1.2;

/** Running text of the editions: a step smaller than a single verse side by side, up to a verse's size stacked (a tall 9:16 box). */
const TEXT_SCALE = 0.72;
const STACKED_SCALE = 1;

/** A panel: the reference, the editions side by side or stacked (label, verse with marks), legend and part after the rule. */
export function drawComparePanel(ctx: Ctx, page: ComparePage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const kicker = kickerOf(ctx, p, page.reference);
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 1.5 : 0;
  const rule = g.ruleWidth * k;
  const footW = Math.max(1, p.w - rule - g.ruleGap * k);
  const foot = detailOf(ctx, p, [page.legend, page.part].filter(Boolean).join(' · '), footW);
  const footH = foot ? g.citationGap * k + foot.height : 0;
  const n = page.columns.length;
  const room = Math.max(1, p.h - kickerH - footH);
  const wide = sideBySide(p.w, room, n);
  const gutter = g.ruleGap * k * 3;
  const colW = wide ? Math.max(1, (p.w - gutter * (n - 1)) / n) : p.w;
  const labels = page.columns.map((c) => set(ctx, c.label, font(cardFonts.reference), colors.secondary, style(g.detail.fontSize * k, g.detail.lineHeight * k), colW));
  let texts: TextLayout[] = [];
  let gap = 0;
  const heightOf = () => {
    const cols = texts.map((tx, i) => labels[i]!.height + tx.height);
    return wide ? Math.max(0, ...cols) : cols.reduce((sum, h) => sum + h, 0) + gap * (n - 1);
  };
  const scale = wide ? TEXT_SCALE : STACKED_SCALE;
  fit(p.f, room, (s) => {
    gap = s.lineHeight * scale * 0.6;
    const st = style(s.fontSize * scale, s.lineHeight * scale, s.letterSpacing * scale);
    texts = page.columns.map((c) => layoutSpans(c2d(ctx), markedSpans(c, colors), st, colW, quoteDirection(c.text) === 'rtl'));
    return heightOf();
  });
  // Too long even at the smallest step: each edition keeps the lines its share of the room holds.
  if (heightOf() > room) {
    const share = wide ? room : (room - gap * (n - 1)) / n;
    texts = texts.map((tx, i) => clipLayout(tx, Math.max(1, share - labels[i]!.height)));
  }
  const total = kickerH + heightOf() + footH;
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  if (kicker) {
    drawLayout(c2d(ctx), kicker, p.x, y, p.w, 'left');
    boxes.push(boxOf(kicker, p.x, y, p.w));
    y += kickerH;
  }
  const top = y;
  page.columns.forEach((c, i) => {
    const x = wide ? p.x + i * (colW + gutter) : p.x;
    let cy = wide ? top : y;
    const rtl = quoteDirection(c.text) === 'rtl';
    drawLayout(c2d(ctx), labels[i]!, x, cy, colW, 'left');
    boxes.push(boxOf(labels[i]!, x, cy, colW));
    cy += labels[i]!.height;
    drawLayout(c2d(ctx), texts[i]!, x, cy, colW, rtl ? 'right' : 'left');
    boxes.push(boxOf(texts[i]!, x, cy, colW, rtl));
    cy += texts[i]!.height;
    if (!wide) y = cy + gap;
  });
  y = wide ? top + heightOf() : y - gap;
  if (foot) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(p.x, y, rule, foot.height);
    const tx = p.x + rule + g.ruleGap * k;
    drawLayout(c2d(ctx), foot, tx, y, footW, 'left');
    boxes.push(boxOf(foot, tx, y, footW));
  }
  return boxes;
}

/** A lower third: the reference, the editions one after the other, the part in the foot. */
function drawCompareBand(ctx: Ctx, page: ComparePage, env: CardDrawEnv): Rect[] {
  const main = page.columns.map((c) => `${c.code}: ${c.text}`).join('  ·  ');
  return drawCard(ctx, { kicker: page.reference, main, foot: page.part }, env);
}

provideCard('compare', {
  placement: () => 'full',
  pages: async (e, ctx) => comparePages(e, ctx.t, ctx.uiLang, await api.listVersions()),
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawCompareBand(ctx, page as ComparePage, env) : drawComparePanel(ctx, page as ComparePage, env)),
});
