/**
 * The `person` card (docs/livestream/PLAN.md §13.3, package S7): a person of the history panel on
 * air. Portrait (one shipped with the app, `/history/<id>.jpg`, in a ring) or a monogram, the
 * name, the life dates and the role (the app's own summary). Free data, built ahead like any free
 * card; the portrait is loaded while the pages are built (`images.ts`). Under a portrait its
 * credit (Rijksmuseum Amsterdam, public domain) is a never-cut detail line.
 *
 * Side and full slots get a panel: portrait above the text in a tall box, beside it in a wide one.
 * A lower third gets S3's band (dates and role as the kicker, the name as the title).
 */
import { addTexts } from '../../../app/i18n';
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardFonts, type CardColors } from '../../../share/cardTheme';
import type { RunPerson } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { c2d, fit, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import { drawCard, type CardDrawEnv } from './draw';
import { coverOf, loadPicture, pictureOf } from './images';
import { boxOf, clipLayout, detailOf, narrowLayout, openPanel, widestLine } from './panel';

addTexts({
  de: { 'live.content.portraitCredit': 'Bildnis: Rijksmuseum Amsterdam (gemeinfrei)' },
  en: { 'live.content.portraitCredit': 'Portrait: Rijksmuseum Amsterdam (public domain)' },
  pl: { 'live.content.portraitCredit': 'Portret: Rijksmuseum Amsterdam (domena publiczna)' },
});

export interface PersonPage extends CardPage {
  name: string;
  dates: string;
  role: string;
  /** Initials for a person without a portrait ("FS"). */
  monogram: string;
  /** URL of the loaded portrait, or null (then the monogram). */
  portrait: string | null;
  /** The portrait's credit ('' without a portrait). */
  credit: string;
}

/** The portrait file of a person id (`public/history/`). */
export const portraitUrl = (id: string): string => `/history/${id}.jpg`;

/** First letters of the first and the last name ("Fausto Sozzini" → "FS"). */
export function monogramOf(name: string): string {
  const words = name.split(/[\s-]+/).filter((w) => /\p{L}/u.test(w));
  const initial = (w: string | undefined) => w?.match(/\p{L}/u)?.[0] ?? '';
  return (initial(words[0]) + (words.length > 1 ? initial(words.at(-1)) : '')).toUpperCase() || '?';
}

/** Sizes in main-text steps. */
const NAME = 1.15;
const DATES = 0.62;
const ROLE = 0.56;
/** The portrait's share of the column (tall box: width, wide box: height). */
const PORTRAIT_TALL = 0.42;
const PORTRAIT_WIDE = 0.62;

/** Paints the portrait (cover, face towards the top) or the monogram in a ring; returns its box. */
function drawPortrait(ctx: Ctx, page: PersonPage, x: number, y: number, d: number, p: CardColors, ring: number): Rect {
  const r = d / 2;
  const cx = x + r;
  const cy = y + r;
  const pic = pictureOf(page.portrait);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  if (pic) {
    ctx.clip();
    const c = coverOf(pic, { x, y, w: d, h: d }, 0.25);
    ctx.drawImage(pic, c.x, c.y, c.w, c.h);
  } else {
    ctx.fillStyle = p.band;
    ctx.fill();
    ctx.fillStyle = p.onBand;
    ctx.font = `${cardFonts.quote.weight} ${Math.round(d * 0.38)}px "${cardFonts.quote.family}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(page.monogram, cx, cy + d * 0.02);
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, r + ring / 2, 0, Math.PI * 2);
  ctx.lineWidth = ring;
  ctx.strokeStyle = p.rubric;
  ctx.stroke();
  return { x: x - ring, y: y - ring, w: d + ring * 2, h: d + ring * 2 };
}

/** A panel: portrait or monogram, name, dates, role; the credit after the rule when there is a portrait. */
export function drawPersonPanel(ctx: Ctx, page: PersonPage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const ring = Math.max(1, g.ruleWidth * k * 0.6);
  const wide = p.w > p.h * 1.3;
  const d = Math.max(1, Math.round(wide ? Math.min(p.h * PORTRAIT_WIDE, p.w * 0.32) : Math.min(p.w * PORTRAIT_TALL, p.h * 0.36)));
  const gap = g.ruleGap * k * 2;
  const textX = wide ? p.x + d + ring * 2 + gap * 1.5 : p.x;
  const textW = Math.max(1, wide ? p.x + p.w - textX : p.w);
  const rule = g.ruleWidth * k;
  const footW = Math.max(1, textW - rule - g.ruleGap * k);
  // The credit is set first, at its own size: never cut.
  const credit = page.credit ? detailOf(ctx, p, page.credit, footW) : null;
  const footH = credit ? g.citationGap * k + credit.height : 0;
  const portraitH = wide ? 0 : d + ring * 2 + gap;
  const room = Math.max(1, p.h - portraitH - footH);
  let name = null as TextLayout | null;
  let dates = null as TextLayout | null;
  let role = null as TextLayout | null;
  let lineGap = 0;
  const heightOf = () => (name?.height ?? 0) + (dates ? lineGap * 0.5 + dates.height : 0) + (role ? lineGap + role.height : 0);
  fit(p.f, room, (s) => {
    const st = (scale: number) => style(s.fontSize * scale, s.lineHeight * scale, s.letterSpacing * scale);
    lineGap = s.lineHeight * 0.35;
    name = set(ctx, page.name, font(cardFonts.quote), colors.quote, st(NAME), textW);
    dates = page.dates ? set(ctx, page.dates, font(cardFonts.subtitle), colors.rubric, st(DATES), textW) : null;
    role = page.role ? set(ctx, page.role, font(cardFonts.body), colors.secondary, st(ROLE), textW) : null;
    // A word wider than the column (a long name) would run past the panel: such a size does not fit either.
    return widestLine(name, dates, role) > textW ? Infinity : heightOf();
  });
  // Still too wide at the smallest step: the word ends in an ellipsis (QA2 Live #6).
  name = name && narrowLayout(ctx, name, textW);
  dates = dates && narrowLayout(ctx, dates, textW);
  role = role && narrowLayout(ctx, role, textW);
  // Still too long at the smallest step: the role gives way, then the dates, then the name (each
  // first down to the lines that fit), so nothing is drawn past the panel or over the credit.
  const clip = (l: TextLayout) => clipLayout(l, Math.max(0, room - (heightOf() - l.height)));
  if (role && heightOf() > room) role = clip(role);
  if (role && heightOf() > room) role = null;
  if (dates && heightOf() > room) dates = clip(dates);
  if (dates && heightOf() > room) dates = null;
  if (name && heightOf() > room) name = clip(name);
  const textH = heightOf() + footH;
  const boxes: Rect[] = [];
  let y: number;
  if (wide) {
    const top = p.y + Math.max(0, (p.h - Math.max(d + ring * 2, textH)) / 2);
    boxes.push(drawPortrait(ctx, page, p.x + ring, top + ring + Math.max(0, (textH - d - ring * 2) / 2), d, colors, ring));
    y = top + Math.max(0, (d + ring * 2 - textH) / 2);
  } else {
    const top = p.y + Math.max(0, (p.h - portraitH - textH) / 2);
    boxes.push(drawPortrait(ctx, page, p.x + ring, top + ring, d, colors, ring));
    y = top + portraitH;
  }
  const put = (l: TextLayout | null, before = 0) => {
    if (!l) return;
    y += before;
    drawLayout(c2d(ctx), l, textX, y, textW, 'left');
    boxes.push(boxOf(l, textX, y, textW));
    y += l.height;
  };
  put(name);
  put(dates, lineGap * 0.5);
  put(role, lineGap);
  if (credit) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(textX, y, rule, credit.height);
    const tx = textX + rule + g.ruleGap * k;
    drawLayout(c2d(ctx), credit, tx, y, footW, 'left');
    boxes.push(boxOf(credit, tx, y, footW));
  }
  return boxes;
}

/** A lower third: dates and role as the kicker, the name as the title. */
function drawPersonBand(ctx: Ctx, page: PersonPage, env: CardDrawEnv): Rect[] {
  return drawCard(ctx, { kicker: [page.dates, page.role].filter(Boolean).join(' · '), main: page.name, foot: '', title: true }, env);
}

/** The card's page of a person entry (the portrait loaded, or the monogram). */
export async function personPage(e: RunPerson, credit: string): Promise<PersonPage> {
  const url = e.portrait ? portraitUrl(e.portrait) : null;
  const pic = url ? await loadPicture(url) : null;
  return { name: e.name, dates: e.dates, role: e.role, monogram: monogramOf(e.name), portrait: pic ? url : null, credit: pic ? credit : '' };
}

provideCard('person', {
  placement: () => 'side',
  pages: async (e, ctx) => [await personPage(e, ctx.t('live.content.portraitCredit'))],
  draw: (ctx, page, env) => (env.placement === 'lowerThird' ? drawPersonBand(ctx, page as PersonPage, env) : drawPersonPanel(ctx, page as PersonPage, env)),
  mark: (e) => e.name,
});
