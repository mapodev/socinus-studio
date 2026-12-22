/**
 * The `plan` card (docs/livestream/PLAN.md §13.3, package S7): a reading plan's day on air — the
 * plan and its day ("Gospels in 90 days, day 12") and the day's readings as references in the
 * interface language. Free data, built ahead like any free card.
 *
 * Up to three readings sit in a lower third (S3's band: the plan and day as the kicker, the
 * readings as the title); more get a panel in the side slot, one reading per line with a rubric dot.
 */
import { formatReference } from '../../../core/bibleref';
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import type { RunPlan } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import { refLang } from '../from/ids';
import { drawCard, type CardDrawEnv } from './draw';
import { boxOf, kickerOf, openPanel } from './panel';

/** Readings that still fit a lower third. */
export const PLAN_BAND_READINGS = 3;

export interface PlanPage extends CardPage {
  /** "Reading plan". */
  kicker: string;
  /** "Gospels in 90 days, day 12". */
  title: string;
  readings: string[];
}

/** The card's page of a plan entry: `kind` is the kind's name, `title` the plan-and-day line. */
export function planPage(e: RunPlan, kind: string, title: string, uiLang: string): PlanPage {
  const lang = refLang(uiLang);
  return { kicker: kind, title, readings: e.readings.map(([from, to]) => formatReference(from, to, lang, 'short')) };
}

/** Sizes in main-text steps. */
const TITLE = 0.95;
const READING = 0.8;

/** A panel: kicker, plan and day, the readings one per line with a rubric dot. */
export function drawPlanPanel(ctx: Ctx, page: PlanPage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const kicker = kickerOf(ctx, p, page.kicker);
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 1.5 : 0;
  const room = Math.max(1, p.h - kickerH);
  let title = null as TextLayout | null;
  let lines: TextLayout[] = [];
  let gap = 0;
  let indent = 0;
  const heightOf = () => (title?.height ?? 0) + lines.reduce((sum, l) => sum + gap + l.height, 0);
  fit(p.f, room, (s) => {
    const st = (v: number) => style(s.fontSize * v, s.lineHeight * v, s.letterSpacing * v);
    gap = s.lineHeight * 0.25;
    indent = s.fontSize * READING * 0.9;
    title = set(ctx, page.title, font(cardFonts.quote), colors.quote, st(TITLE), p.w);
    lines = page.readings.map((r) => set(ctx, r, font(cardFonts.subtitle), colors.quote, st(READING), Math.max(1, p.w - indent)));
    return heightOf();
  });
  // Too many readings even at the smallest step: the last ones give way (the run sheet lists them all).
  while (lines.length > 1 && heightOf() > room) lines = lines.slice(0, -1);
  const total = kickerH + heightOf();
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  const put = (l: TextLayout | null, x: number, w: number) => {
    if (!l) return;
    drawLayout(c2d(ctx), l, x, y, w, 'left');
    boxes.push(boxOf(l, x, y, w));
    y += l.height;
  };
  put(kicker, p.x, p.w);
  y += kicker ? kickerH - kicker.height : 0;
  put(title, p.x, p.w);
  for (const l of lines) {
    y += gap;
    ctx.beginPath();
    ctx.arc(p.x + indent * 0.3, y + l.lineHeight / 2, Math.max(2, indent * 0.14), 0, Math.PI * 2);
    ctx.fillStyle = colors.rubric;
    ctx.fill();
    put(l, p.x + indent, Math.max(1, p.w - indent));
  }
  return boxes;
}

/** A lower third: the plan and day as the kicker, the readings as the title. */
function drawPlanBand(ctx: Ctx, page: PlanPage, env: CardDrawEnv): Rect[] {
  return drawCard(ctx, { kicker: [page.kicker, page.title].filter(Boolean).join(' · '), main: page.readings.join(' · '), foot: '', title: true }, env);
}

provideCard('plan', {
  placement: (e) => (e.readings.length <= PLAN_BAND_READINGS ? 'lowerThird' : 'side'),
  pages: (e, ctx) => [planPage(e, ctx.t('live.content.kind.plan'), ctx.t('live.content.planDay', { plan: e.plan, day: e.day }), ctx.uiLang)],
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawPlanBand(ctx, page as PlanPage, env) : drawPlanPanel(ctx, page as PlanPage, env)),
});
