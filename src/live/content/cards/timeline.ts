/**
 * The `timeline` card (docs/livestream/PLAN.md §13.3, package S7): a segment of a timeline around
 * its focus, 3–7 events (as many as the entry has, at most `TIMELINE_SHOWN`). Horizontal in a wide
 * box (16:9), vertical in a tall one (9:16): years on a ruled axis, a dot per event, the focus
 * larger and in the rubric colour, labels wrapped to their share and cut only when nothing smaller
 * fits. Free data (years and labels of the app's own timelines), built ahead like any free card.
 *
 * Full slot by default; a lower third gets S3's band (the title, the focus event, its neighbours).
 */
import { addTexts } from '../../../app/i18n';
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import type { RunTimeline } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import { drawCard, type CardDrawEnv } from './draw';
import { boxOf, clipLayout, kickerOf, narrowLayout, openPanel, widestLine } from './panel';

addTexts({
  de: { 'live.content.yearBC': '{year} v. Chr.' },
  en: { 'live.content.yearBC': '{year} BC' },
  pl: { 'live.content.yearBC': '{year} p.n.e.' },
});

/** Most events a card shows (the entry may hold up to 12; the card shows those around the focus). */
export const TIMELINE_SHOWN = 7;

export interface TimelinePage extends CardPage {
  title: string;
  events: { year: string; label: string }[];
  /** Index of the focus in `events`. */
  focus: number;
}

/** First and last (exclusive) index of at most `max` events around `focus`, kept inside the list. */
export function timelineWindow(n: number, focus: number, max = TIMELINE_SHOWN): [number, number] {
  const count = Math.min(n, max);
  const f = Math.min(Math.max(0, focus), Math.max(0, n - 1));
  const start = Math.min(Math.max(0, f - Math.floor((count - 1) / 2)), Math.max(0, n - count));
  return [start, start + count];
}

/** The card's page of a timeline entry: the events around the focus, years as written in `bc`'s language. */
export function timelinePage(e: RunTimeline, bc: (year: number) => string): TimelinePage {
  const [a, b] = timelineWindow(e.events.length, e.focus);
  return {
    title: e.title,
    events: e.events.slice(a, b).map((ev) => ({ year: ev.year < 0 ? bc(-ev.year) : String(ev.year), label: ev.label })),
    focus: Math.min(Math.max(0, e.focus), e.events.length - 1) - a,
  };
}

/** The axis lies along the events in a box clearly wider than high. */
export const horizontal = (w: number, h: number): boolean => w > h * 1.15;

/** Sizes in main-text steps. */
const YEAR = 0.62;
const LABEL = 0.42;

interface Placed {
  year: TextLayout;
  label: TextLayout | null;
}

/** A panel: the title, then the axis with years, dots and labels. */
export function drawTimelinePanel(ctx: Ctx, page: TimelinePage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const kicker = kickerOf(ctx, p, page.title);
  const kickerH = kicker ? kicker.height + g.subtitle.gap * k * 2 : 0;
  const room = Math.max(1, p.h - kickerH);
  const n = Math.max(1, page.events.length);
  const across = horizontal(p.w, room);
  const dot = Math.max(3, g.ruleWidth * k * 1.6);
  const axis = Math.max(1, g.ruleWidth * k * 0.35);
  const gap = g.ruleGap * k * 1.5;
  // Horizontal: one column per event; vertical: the text right of the axis.
  const colW = across ? p.w / n : Math.max(1, p.w - dot * 4 - gap);
  const textW = across ? Math.max(1, colW - gap) : colW;
  let placed: Placed[] = [];
  let rowGap = 0;
  const layout = (scale: (v: number) => ReturnType<typeof style>, i: number, ev: TimelinePage['events'][number]): Placed => {
    const focus = i === page.focus;
    return {
      year: set(ctx, ev.year, font(cardFonts.reference), focus ? colors.rubric : colors.secondary, scale(YEAR), textW),
      label: ev.label ? set(ctx, ev.label, font(focus ? cardFonts.quote : cardFonts.body), focus ? colors.quote : colors.secondary, scale(LABEL), textW) : null,
    };
  };
  const heightOf = () =>
    across
      ? Math.max(0, ...placed.map((x) => x.year.height)) + gap + dot * 4 + gap + Math.max(0, ...placed.map((x) => x.label?.height ?? 0))
      : placed.reduce((sum, x) => sum + x.year.height + (x.label?.height ?? 0), 0) + rowGap * (n - 1);
  // A word wider than its column would run into the next one: such a size does not fit either.
  const widest = () => widestLine(...placed.flatMap((x) => [x.year, x.label]));
  fit(p.f, room, (s) => {
    const st = (v: number) => style(s.fontSize * v, s.lineHeight * v, s.letterSpacing * v);
    rowGap = s.lineHeight * 0.45;
    placed = page.events.map((ev, i) => layout(st, i, ev));
    return widest() > textW ? Infinity : heightOf();
  });
  // Still wider at the smallest step (a URL-like label): the word ends in an ellipsis (QA2 Live #6).
  placed = placed.map((x) => ({ year: narrowLayout(ctx, x.year, textW), label: x.label ? narrowLayout(ctx, x.label, textW) : null }));
  // Still too long at the smallest step: the labels give way, each to its share.
  if (heightOf() > room) {
    if (across) {
      const yearH = Math.max(0, ...placed.map((x) => x.year.height));
      const share = Math.max(0, room - yearH - gap * 2 - dot * 4);
      placed = placed.map((x) => ({ ...x, label: x.label ? clipLayout(x.label, share) : null }));
    } else {
      const share = Math.max(0, (room - rowGap * (n - 1)) / n);
      placed = placed.map((x) => ({ ...x, label: x.label ? clipLayout(x.label, Math.max(0, share - x.year.height)) : null }));
    }
  }
  const total = kickerH + heightOf();
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  if (kicker) {
    drawLayout(c2d(ctx), kicker, p.x, y, p.w, 'left');
    boxes.push(boxOf(kicker, p.x, y, p.w));
    y += kickerH;
  }
  const dotAt = (cx: number, cy: number, focus: boolean) => {
    ctx.beginPath();
    ctx.arc(cx, cy, focus ? dot * 1.6 : dot, 0, Math.PI * 2);
    ctx.fillStyle = focus ? colors.rubric : colors.secondary;
    ctx.fill();
    if (focus) {
      ctx.beginPath();
      ctx.arc(cx, cy, dot * 2.4, 0, Math.PI * 2);
      ctx.lineWidth = axis;
      ctx.strokeStyle = colors.rubric;
      ctx.stroke();
    }
  };
  if (across) {
    const yearH = Math.max(0, ...placed.map((x) => x.year.height));
    const axisY = y + yearH + gap + dot * 2;
    const first = p.x + colW / 2;
    ctx.fillStyle = colors.secondary;
    ctx.fillRect(n > 1 ? first : p.x, axisY - axis / 2, n > 1 ? colW * (n - 1) : p.w, axis);
    placed.forEach((x, i) => {
      const cx = p.x + colW * i + colW / 2;
      const left = cx - textW / 2;
      dotAt(cx, axisY, i === page.focus);
      drawLayout(c2d(ctx), x.year, left, axisY - dot * 2 - gap - x.year.height, textW, 'center');
      boxes.push(centred(x.year, left, axisY - dot * 2 - gap - x.year.height, textW));
      if (x.label) {
        const ly = axisY + dot * 2 + gap;
        drawLayout(c2d(ctx), x.label, left, ly, textW, 'center');
        boxes.push(centred(x.label, left, ly, textW));
      }
    });
  } else {
    const axisX = p.x + dot * 2;
    const textX = axisX + dot * 2 + gap;
    const rows: number[] = [];
    placed.forEach((x) => {
      rows.push(y + x.year.height / 2);
      drawLayout(c2d(ctx), x.year, textX, y, textW, 'left');
      boxes.push(boxOf(x.year, textX, y, textW));
      y += x.year.height;
      if (x.label) {
        drawLayout(c2d(ctx), x.label, textX, y, textW, 'left');
        boxes.push(boxOf(x.label, textX, y, textW));
        y += x.label.height;
      }
      y += rowGap;
    });
    if (rows.length > 1) {
      ctx.fillStyle = colors.secondary;
      ctx.fillRect(axisX - axis / 2, rows[0]!, axis, rows.at(-1)! - rows[0]!);
    }
    rows.forEach((cy, i) => dotAt(axisX, cy, i === page.focus));
  }
  return boxes;
}

/** The box of a centred layout. */
function centred(l: TextLayout, x: number, y: number, w: number): Rect {
  const width = Math.max(0, ...l.lines.map((line) => line.width));
  return { x: x + (w - width) / 2, y, w: width, h: l.height };
}

/** A lower third: the title, the focus event as the title line, its neighbours below. */
function drawTimelineBand(ctx: Ctx, page: TimelinePage, env: CardDrawEnv): Rect[] {
  const at = (i: number) => (page.events[i] ? `${page.events[i]!.year} ${page.events[i]!.label}`.trim() : '');
  const focus = at(page.focus);
  const around = [at(page.focus - 1), at(page.focus + 1)].filter(Boolean).join(' · ');
  return drawCard(ctx, { kicker: page.title, main: focus, foot: around, title: true }, env);
}

provideCard('timeline', {
  placement: () => 'full',
  pages: (e, ctx) => [timelinePage(e, (year) => ctx.t('live.content.yearBC', { year }))],
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawTimelineBand(ctx, page as TimelinePage, env) : drawTimelinePanel(ctx, page as TimelinePage, env)),
  mark: (e) => e.title,
});
