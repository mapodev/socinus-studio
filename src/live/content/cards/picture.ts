/**
 * The `picture` card (docs/livestream/PLAN.md §13.3, package S7): a picture of the media library on
 * air with its caption and data credit — the atlas's map snapshot (`panels/atlas/live.tsx`) and the
 * places' credit ("OpenBible.info, CC BY 4.0 …"). The picture is decoded while the pages are built
 * (`images.ts`); one that cannot be loaded refuses the take. Shown whole (never cropped) in the
 * column of the panel, the caption under it, then the credit after the rule, which is never cut:
 * the caption gives way first, then the picture shrinks.
 *
 * Full slot by default; a lower third gets the panel's layout in its band box as well (a picture
 * needs its room).
 */
import { addTexts } from '../../../app/i18n';
import { liveMediaUrl } from '../../../ipc/api';
import { drawLayout, type TextLayout } from '../../../share/canvasText';
import { cardFonts } from '../../../share/cardTheme';
import type { Rect } from '../../scene/transform';
import { c2d, font, set, style, type Ctx } from '../../sources/verseCard';
import { provideCard, type CardPage } from '../cards';
import type { CardDrawEnv } from './draw';
import { containOf, loadPicture, pictureOf } from './images';
import { boxOf, clipLayout, detailOf, openPanel } from './panel';

addTexts({
  de: { 'live.content.pictureMissing': 'Das Bild ist nicht mehr in der Mediathek.' },
  en: { 'live.content.pictureMissing': 'The picture is no longer in the media library.' },
  pl: { 'live.content.pictureMissing': 'Obrazu nie ma już w bibliotece multimediów.' },
});

export interface PicturePage extends CardPage {
  /** URL of the decoded picture. */
  url: string;
  caption: string;
  credit: string;
}

/** Lines of the caption at most (the credit is never cut). */
const CAPTION_LINES = 2;

/** The picture whole in the column, the caption under it, the credit after the rule. */
export function drawPicturePanel(ctx: Ctx, page: PicturePage, env: CardDrawEnv): Rect[] {
  const p = openPanel(ctx, env);
  const { g, k, colors } = p;
  const rule = g.ruleWidth * k;
  const footW = Math.max(1, p.w - rule - g.ruleGap * k);
  // The credit first, at its own size: never cut.
  const credit = detailOf(ctx, p, page.credit, footW);
  const creditH = credit ? g.citationGap * k + credit.height : 0;
  let caption: TextLayout | null = page.caption
    ? set(ctx, page.caption, font(cardFonts.subtitle), colors.quote, style(g.reference.fontSize * k * 1.25, g.reference.lineHeight * k * 1.25), p.w)
    : null;
  if (caption) caption = clipLayout(caption, caption.lineHeight * CAPTION_LINES);
  const gap = g.citationGap * k;
  const captionH = caption ? gap + caption.height : 0;
  const pic = pictureOf(page.url);
  const room = Math.max(1, p.h - captionH - creditH);
  const shown = pic ? containOf(pic, { x: p.x, y: p.y, w: p.w, h: room }) : null;
  const total = (shown ? shown.h : 0) + captionH + creditH;
  let y = p.y + Math.max(0, (p.h - total) / 2);
  const boxes: Rect[] = [];
  if (pic && shown) {
    const box = { x: shown.x, y, w: shown.w, h: shown.h };
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, Math.max(2, g.ruleWidth * k));
    ctx.clip();
    ctx.drawImage(pic, box.x, box.y, box.w, box.h);
    ctx.restore();
    boxes.push(box);
    y += shown.h;
  }
  if (caption) {
    y += pic ? gap : 0;
    drawLayout(c2d(ctx), caption, p.x, y, p.w, 'left');
    boxes.push(boxOf(caption, p.x, y, p.w));
    y += caption.height;
  }
  if (credit) {
    y += g.citationGap * k;
    ctx.fillStyle = colors.rubric;
    ctx.fillRect(p.x, y, rule, credit.height);
    const tx = p.x + rule + g.ruleGap * k;
    drawLayout(c2d(ctx), credit, tx, y, footW, 'left');
    boxes.push(boxOf(credit, tx, y, footW));
  }
  return boxes;
}

provideCard('picture', {
  placement: () => 'full',
  pages: async (e, ctx) => {
    const url = liveMediaUrl(e.mediaId);
    if (!(await loadPicture(url))) throw new Error(ctx.t('live.content.pictureMissing'));
    return [{ url, caption: e.caption, credit: e.credit }];
  },
  draw: (ctx, page, env) => drawPicturePanel(ctx, page as PicturePage, env),
  mark: (e) => e.caption || e.mediaId.slice(0, 12),
});
