/**
 * Painter of `card` sources (package S3), provided to D's picture runner (`pictures.ts`
 * `providePainter`): shows the page of the card on air in its slot, else nothing. Paints on change
 * only; a card that appears or goes fades over E's `APPEAR_MS`, a new page or card cross-fades over
 * `CHANGE_MS`, a new size or style is a cut (as E's Bible layers do). Text keeps clear of the parts
 * of the canvas the vertical-video apps cover (`safe.ts`), where the slot reaches into them.
 *
 * The page is painted on a canvas and sent as a bitmap: no text reaches the worker or the DOM.
 */
import type { CardSource, Source } from '../scene/model';
import { providePainter, type PainterContext, type ProvidedPaintEnv, type ProvidedPainter } from '../sources/pictures';
import { serial } from '../sources/paint';
import { APPEAR_MS, browserLayerDeps, CHANGE_MS } from '../sources/verse';
import { cardDefOf, contentStateOf, type CardOnAir } from './cards';
import type { CardDrawEnv } from './cards/draw';
import { coveredInBox, zonesFor, type EdgePixels } from './safe';

/** Box pixels of a slot's paint box that its canvas's platform zones cover. */
export function clearOf(env: ProvidedPaintEnv, zones: ReturnType<typeof zonesFor>): EdgePixels {
  const base = env.format.base;
  const item = { x: env.layout.x * base.w, y: env.layout.y * base.h, w: env.layout.w * base.w, h: env.layout.h * base.h };
  const c = coveredInBox(item, base, zones);
  const kx = item.w > 0 ? env.box.w / item.w : 0;
  const ky = item.h > 0 ? env.box.h / item.h : 0;
  return { top: Math.ceil(c.top * ky), right: Math.ceil(c.right * kx), bottom: Math.ceil(c.bottom * ky), left: Math.ceil(c.left * kx) };
}

const pageOf = (card: CardOnAir | null, sourceId: string) => (card && card.sourceId === sourceId ? (card.pages[card.page] ?? null) : null);

export function cardPainter(ctx: PainterContext, fontsReady: () => Promise<void> = () => browserLayerDeps().fontsReady()): ProvidedPainter {
  const content = contentStateOf(ctx.store);
  let source: CardSource | null = null;
  let env: ProvidedPaintEnv | null = null;
  let want: { kind: CardOnAir['kind']; page: Record<string, unknown>; draw: CardDrawEnv } | null = null;
  let key = '';
  let contentKey = 'null';
  let fade = 0;
  let has = false;
  let disposed = false;

  const paint = serial(async () => {
    const w = want;
    if (disposed) return;
    const ms = fade;
    fade = 0;
    try {
      if (!w) {
        if (has) ctx.sink(null, ms);
        has = false;
        return;
      }
      await fontsReady();
      if (disposed || want !== w) {
        fade = Math.max(fade, ms);
        return;
      }
      const def = cardDefOf(w.kind);
      if (!def) return;
      const canvas = ctx.deps.canvas(w.draw.box.w, w.draw.box.h);
      const c2d = canvas.getContext('2d');
      if (!c2d) throw new Error('no 2D canvas');
      def.draw(c2d, w.page, w.draw);
      ctx.sink(canvas.transferToImageBitmap(), ms);
      has = true;
    } catch (e) {
      ctx.onError(e);
    }
  });

  const refresh = () => {
    if (!source || !env || disposed) return;
    const card = content.getState().card;
    const page = pageOf(card, source.id);
    const destinations = ctx.store.getState().settings.config.destinations;
    const draw: CardDrawEnv = { box: env.box, unit: env.unit, style: source.style, placement: source.placement, clear: clearOf(env, zonesFor(env.format, destinations)) };
    const shown = JSON.stringify(page && card ? [card.entryId, card.kind, page] : null);
    const next = JSON.stringify([shown, draw]);
    // Unchanged: a paint still waiting for the fonts goes on with what it has (a new `want` would
    // make it give up, with no paint after it).
    if (next === key) return;
    key = next;
    want = page && card ? { kind: card.kind, page, draw } : null;
    if (shown !== contentKey) {
      fade = (contentKey === 'null') !== (shown === 'null') ? APPEAR_MS : CHANGE_MS;
      contentKey = shown;
    }
    paint();
  };
  const off = content.subscribe(refresh);

  return {
    update(s: Source, e: ProvidedPaintEnv) {
      if (s.kind !== 'card') return;
      source = s;
      env = e;
      refresh();
    },
    repaint() {
      has = false;
      fade = 0;
      paint();
    },
    dispose() {
      disposed = true;
      want = null;
      off();
    },
  };
}

providePainter('card', (ctx) => cardPainter(ctx));
