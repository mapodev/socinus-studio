/**
 * The `outline` card and the recap (docs/livestream/PLAN.md §13.2 item 4, package S4).
 *
 * - **Outline:** the points of a sermon, note or book with the current one highlighted and the
 *   next one hinted. At most `OUTLINE_PAGE` points per page; the page with the current point is
 *   shown (from the 8th point on, the second page). The current point comes from the run: the last
 *   point entry of the same document at or before the run's position whose label is the next one
 *   of the outline (`outlineActive`); an outline without a document uses its own `active`.
 * - **Recap** (an outline entry whose `group.cueId` is `RECAP_CUE`): the points and the passages of
 *   the document that went on air in this window session, in run-sheet order.
 *
 * Own text and free references only. The pages depend on the run, so they are built when taken
 * (`fresh`), never ahead. Side and full slots get a list panel; a lower third shows the current
 * point with the next one in its foot.
 */
import { addTexts } from '../../../app/i18n';
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardColors, cardFonts } from '../../../share/cardTheme';
import type { RunItem, RunOutline } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { cardFrame, c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { passageLabel, rangesOfPairs } from '../../verses';
import { provideCard, type CardPage, type RunView } from '../cards';
import { pointLabel, RECAP_CUE } from '../from/ids';
import { clearRect, drawCard, drawPanelChrome, layoutBox, type CardDrawEnv } from './draw';

addTexts({
  de: { 'live.content.recap': 'Rückblick', 'live.content.read': 'Gelesen', 'live.content.outlineNext': 'Als Nächstes: {label}' },
  en: { 'live.content.recap': 'Recap', 'live.content.read': 'Read', 'live.content.outlineNext': 'Next: {label}' },
  pl: { 'live.content.recap': 'Podsumowanie', 'live.content.read': 'Przeczytane', 'live.content.outlineNext': 'Dalej: {label}' },
});

/** Points per page of an outline or recap. */
export const OUTLINE_PAGE = 7;

export type PointState = 'done' | 'active' | 'next' | 'todo';

export interface OutlinePage extends CardPage {
  kicker: string;
  items: { text: string; state: PointState }[];
  /** Recap: the label over the passages read ('' for none). */
  heading: string;
  passages: string;
  foot: string;
}

/**
 * Index of the point being preached, from the run when the outline belongs to a document: the
 * nearest point entry of the document at or before the position that the outline lists (a label
 * listed twice: its n-th time in the run sheet is the n-th in the outline). An outline without a
 * document keeps its own `active`.
 */
export function outlineActive(entry: RunOutline, run: RunView): number | null {
  const doc = entry.group?.docId;
  if (!doc) return entry.active;
  const upto = run.position ? run.list.findIndex((r) => r.id === run.position) : -1;
  const isPoint = (r: RunItem) => r.kind === 'point' && r.group?.docId === doc;
  for (let i = upto; i >= 0; i--) {
    const r = run.list[i]!;
    if (!isPoint(r)) continue;
    const label = pointLabel(r as Extract<RunItem, { kind: 'point' }>);
    if (!entry.points.includes(label)) continue;
    const nth = run.list.slice(0, i).filter((x) => isPoint(x) && pointLabel(x as Extract<RunItem, { kind: 'point' }>) === label).length;
    const at = entry.points.reduce<number[]>((acc, p, j) => (p === label ? [...acc, j] : acc), []);
    return at[Math.min(nth, at.length - 1)]!;
  }
  return null;
}

/** Labels of the document's verse entries that went on air, in run-sheet order, each once. */
export function passagesRead(doc: string, run: RunView, lang: string): string[] {
  const out: string[] = [];
  for (const r of run.list) {
    if (r.kind !== 'verse' || r.group?.docId !== doc || !run.aired.has(r.id)) continue;
    const label = passageLabel(rangesOfPairs(r.ranges), { lang });
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

const chunk = <T,>(list: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out.length > 0 ? out : [[]];
};

/** The outline's page around the current point (one page: the run decides which). */
export function outlinePages(entry: RunOutline, run: RunView, t: (key: string, vars?: Record<string, string | number>) => string): OutlinePage[] {
  const active = outlineActive(entry, run);
  const next = active === null ? 0 : active + 1;
  const focus = Math.min(entry.points.length - 1, active ?? 0);
  const pages = Math.max(1, Math.ceil(entry.points.length / OUTLINE_PAGE));
  const page = Math.max(0, Math.floor(focus / OUTLINE_PAGE));
  const first = page * OUTLINE_PAGE;
  const items = entry.points.slice(first, first + OUTLINE_PAGE).map((text, j) => {
    const i = first + j;
    const state: PointState = i === active ? 'active' : i === next ? 'next' : active !== null && i < active ? 'done' : 'todo';
    return { text, state };
  });
  const hint = next < entry.points.length && (next < first || next >= first + OUTLINE_PAGE) ? t('live.content.outlineNext', { label: entry.points[next]! }) : '';
  const foot = [hint, pages > 1 ? `${page + 1}/${pages}` : ''].filter(Boolean).join(' · ');
  return [{ kicker: entry.title, items, heading: '', passages: '', foot }];
}

/** Passages read under the last page of points (more get pages of their own). */
export const RECAP_PASSAGES = 6;
/** Passages read on a page of their own. */
export const RECAP_PASSAGES_PAGE = 16;

/** The recap's pages: the points (all done), then the passages read (under the last points when few). */
export function recapPages(entry: RunOutline, run: RunView, t: (key: string) => string, lang: string): OutlinePage[] {
  const read = entry.group ? passagesRead(entry.group.docId, run, lang) : [];
  const kicker = [t('live.content.recap'), entry.title].filter(Boolean).join(' · ');
  type Body = Pick<OutlinePage, 'kicker' | 'items' | 'heading' | 'passages'>;
  const pages: Body[] = chunk(entry.points, OUTLINE_PAGE).map((points) => ({
    kicker,
    items: points.map((text) => ({ text, state: 'done' as const })),
    heading: '',
    passages: '',
  }));
  const heading = t('live.content.read');
  if (read.length > 0 && read.length <= RECAP_PASSAGES && pages.at(-1)!.items.length <= OUTLINE_PAGE - 2) Object.assign(pages.at(-1)!, { heading, passages: read.join(' · ') });
  else if (read.length > 0) for (const part of chunk(read, RECAP_PASSAGES_PAGE)) pages.push({ kicker, items: [], heading, passages: part.join(' · ') });
  return pages.map((p, i) => ({ ...p, foot: pages.length > 1 ? `${i + 1}/${pages.length}` : '' }));
}

const isRecap = (e: RunItem) => e.group?.cueId === RECAP_CUE;

/** A list panel (side and full slots): kicker, the points, the passages read, the foot. Returns the text boxes. */
export function drawOutlinePanel(ctx: Ctx, page: OutlinePage, env: CardDrawEnv): Rect[] {
  const area = clearRect(env.box, env.clear);
  const f = cardFrame({ w: area.w, h: area.h });
  const { g, k } = f;
  const colors = cardColors[env.style];
  drawPanelChrome(ctx, env.box, f, env.style, env.clear.right === 0);
  const x0 = area.x + f.x;
  const y0 = area.y + f.y;
  const w = env.clear.right > 0 ? Math.max(1, f.w + f.band) : f.w;
  const rule = g.ruleWidth * k;
  const indent = rule + g.ruleGap * k;
  const small = (text: string, color: string, width: number) => set(ctx, text, font(cardFonts.detail), color, style(g.detail.fontSize * k, g.detail.lineHeight * k), width);
  const kicker = page.kicker ? set(ctx, page.kicker, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), w) : null;
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 1.5 : 0;
  const heading = page.heading ? set(ctx, page.heading, font(cardFonts.reference), colors.rubric, style(g.reference.fontSize * k, g.reference.lineHeight * k), w) : null;
  const foot = page.foot ? small(page.foot, colors.secondary, w - indent) : null;
  const footH = foot ? g.citationGap * k + foot.height : 0;
  const colorOf = (s: PointState) => (s === 'active' || s === 'next' ? colors.quote : colors.secondary);
  let items: TextLayout[] = [];
  let passages = null as TextLayout | null;
  let gap = 0;
  let tail = 0;
  fit(f, f.h, (s) => {
    const scale = 0.85;
    gap = s.lineHeight * scale * 0.35;
    const st = style(s.fontSize * scale, s.lineHeight * scale, s.letterSpacing * scale);
    items = page.items.map((it) => set(ctx, it.text, font(it.state === 'active' ? cardFonts.reference : cardFonts.quote), colorOf(it.state), st, w - indent));
    // The passages read: smaller than the points, as one wrapped line of references.
    passages = page.passages ? set(ctx, page.passages, font(cardFonts.quote), colors.secondary, style(s.fontSize * scale * 0.7, s.lineHeight * scale * 0.7, s.letterSpacing * scale * 0.7), w) : null;
    tail = heading && passages ? (items.length > 0 ? g.citationGap * k : 0) + heading.height + passages.height : 0;
    return kickerH + items.reduce((sum, l) => sum + l.height + gap, 0) + tail + footH;
  });
  const total = kickerH + items.reduce((sum, l) => sum + l.height + gap, 0) + tail + footH;
  let y = y0 + Math.max(0, (f.h - total) / 2);
  const boxes: Rect[] = [];
  if (kicker) {
    drawLayout(c2d(ctx), kicker, x0, y, w, 'left');
    boxes.push(layoutBox(kicker, x0, y, w, false));
    y += kickerH;
  }
  items.forEach((l, i) => {
    if (page.items[i]!.state === 'active') {
      ctx.fillStyle = colors.rubric;
      ctx.fillRect(x0, y, rule, l.height);
    }
    drawLayout(c2d(ctx), l, x0 + indent, y, w - indent, 'left');
    boxes.push(layoutBox(l, x0 + indent, y, w - indent, false));
    y += l.height + gap;
  });
  if (heading && passages) {
    if (items.length > 0) y += g.citationGap * k;
    drawLayout(c2d(ctx), heading, x0, y, w, 'left');
    boxes.push(layoutBox(heading, x0, y, w, false));
    y += heading.height;
    drawLayout(c2d(ctx), passages, x0, y, w, 'left');
    boxes.push(layoutBox(passages, x0, y, w, false));
    y += passages.height;
  }
  if (foot) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(x0, y, rule, foot.height);
    drawLayout(c2d(ctx), foot, x0 + indent, y, w - indent, 'left');
    boxes.push(layoutBox(foot, x0 + indent, y, w - indent, false));
  }
  return boxes;
}

/** A lower third: the current point (else the next), the following one in the foot. */
function drawOutlineBand(ctx: Ctx, page: OutlinePage, env: CardDrawEnv): Rect[] {
  const at = page.items.findIndex((it) => it.state === 'active');
  const next = page.items.find((it) => it.state === 'next');
  const main = page.items[at]?.text ?? next?.text ?? page.items.map((it) => it.text).join(' · ');
  const foot = at >= 0 && next ? next.text : page.passages || page.foot;
  return drawCard(ctx, { kicker: page.kicker, main, foot, title: true }, env);
}

provideCard('outline', {
  placement: () => 'side',
  fresh: true,
  aside: true,
  pages: (e, ctx) => (isRecap(e) ? recapPages(e, ctx.run, ctx.t, ctx.uiLang) : outlinePages(e, ctx.run, ctx.t)),
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawOutlineBand(ctx, page as OutlinePage, env) : drawOutlinePanel(ctx, page as OutlinePage, env)),
  mark: (e) => e.title || e.points[0] || '',
});
