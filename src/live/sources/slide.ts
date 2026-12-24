/**
 * Slide sources (docs/livestream/PLAN.md §13.3 "Decks", package S5): a deck of the slides panel on
 * air, painted with the slides' own renderer (`drawSlide`), so the stream shows what the
 * presentation window shows.
 *
 * - **Follow** (`follow: true`): the slide the workspace presents. Every change arrives as a
 *   `slide` frame on the bridge (sent by `panels/slides/presentation.ts` with
 *   `content/from/slides.ts`; the sender, Rust and `frameOf` empty the text of quote slides and
 *   protected Bible text); the newest frame is kept per window.
 * - **Own cursor** (`follow: false`): a saved deck (`slides_load`, deck files hold no quote text)
 *   at the slide a run-sheet `slide` entry put on air (`provideTaker('slide')`). A clear, or a card,
 *   verse or quiz going on air, takes it off until the next slide take (`ContentState.clears`).
 * - **Quote slides** get their text through the guard while their source is in the program
 *   (`live_quote`, the window's quote cache shared with the run sheet: one charge per quote and
 *   window session), with author and work from the guard's answer and "…" when it was cut. A
 *   refusal is asked again only when the slide comes back. Protected Bible text (module editions)
 *   never comes back: such slides show the "text not loaded" line.
 * - **Design:** the deck's own, or the Socinus theme in the show look's colourway
 *   (`design: 'theme'`). **Portrait formats:** the slides' portrait layout, or the deck's format
 *   whole with black bars (`portrait: 'letterbox'`).
 *
 * The slide is painted on a canvas and sent as a bitmap; no text reaches the worker or the DOM.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { addTexts, translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { api, type LiveMessage, type LiveQuote } from '../../ipc/api';
import { parseDeck, SLIDE_FORMATS, SLIDE_STYLES, type Deck, type Slide, type SlideFormat, type SlideStyle } from '../../panels/slides/deck';
import type { LayoutFormat, LayoutLabels } from '../../panels/slides/layout';
import { drawSlide, slideFontsReady } from '../../panels/slides/render';
import { isThemeId, type ThemeId } from '../../panels/slides/themes';
import '../../panels/slides/texts';
import { contentStateOf, provideTaker } from '../content/cards';
import { withoutProtectedText } from '../content/from/slides';
import { quoteCacheOf } from '../content/quotes';
import { provideMessageHandler } from '../content/receiver';
import { slotSceneId } from '../content/slots';
import { lookOf, MAX_SLIDE_INDEX, newId, validId, type LiveShow, type SlideSource, type Source } from '../scene/model';
import type { LiveStore } from '../store';
import { addSourceItem } from './add';
import { serial } from './paint';
import { providePainter, type PainterContext, type ProvidedPaintEnv, type ProvidedPainter } from './pictures';
import { APPEAR_MS, CHANGE_MS } from './verse';

/** The presented slide as the workspace last sent it. */
export interface SlideFrame {
  deckId: string | null;
  index: number;
  count: number;
  style: SlideStyle;
  theme: ThemeId;
  format: SlideFormat;
  /** null: the black end screen or a blackout. */
  slide: Slide | null;
}

/** Where a source in own-cursor mode stands, and the run sheet's clear count when it got there. */
export interface SlideCursor {
  deckId: string;
  index: number;
  clears: number;
}

export interface SlideState {
  frame: SlideFrame | null;
  /** By source id. */
  cursors: Record<string, SlideCursor>;
  /** Saved decks loaded in this window, by id (read again on every take). */
  decks: Record<string, Deck>;
}

const states = new WeakMap<LiveStore, StoreApi<SlideState>>();

/** The slide state of a Live Studio window (memory only). */
export function slideStateOf(live: LiveStore): StoreApi<SlideState> {
  let s = states.get(live);
  if (!s) states.set(live, (s = createStore<SlideState>()(() => ({ frame: null, cursors: {}, decks: {} }))));
  return s;
}

addTexts({
  de: { 'live.slide.missing': 'Folie {n} fehlt in „{title}“ (Folien wurden geändert).' },
  en: { 'live.slide.missing': 'Slide {n} is missing from “{title}” (the deck has changed).' },
  pl: { 'live.slide.missing': 'Brak slajdu {n} w „{title}” (prezentacja została zmieniona).' },
});


/**
 * Checks a `slide` message of the bridge (from a workspace window): the frame, null when no
 * presentation runs (`count: 0`), undefined when unusable. Protected text is emptied again.
 */
export function frameOf(m: LiveMessage): SlideFrame | null | undefined {
  if (m.type !== 'slide') return undefined;
  const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0);
  const count = int(m.count, MAX_SLIDE_INDEX + 1);
  if (count === 0) return null;
  const d: Record<string, unknown> = typeof m.design === 'object' && m.design !== null ? m.design : {};
  const style = SLIDE_STYLES.includes(d.style as SlideStyle) ? (d.style as SlideStyle) : 'paper';
  const format = SLIDE_FORMATS.includes(d.format as SlideFormat) ? (d.format as SlideFormat) : '16:9';
  const parsed = m.slide == null ? null : (parseDeck({ id: 'frame', slides: [m.slide] })?.slides[0] ?? null);
  if (m.slide != null && !parsed) return undefined;
  if (parsed?.kind === 'quote' && !(typeof parsed.quote === 'object' && parsed.quote !== null && Number.isInteger(parsed.quote.workId) && Number.isInteger(parsed.quote.blockId))) return undefined;
  return {
    deckId: validId(m.deckId) ? m.deckId : null,
    index: int(m.index, MAX_SLIDE_INDEX),
    count,
    style,
    theme: isThemeId(d.theme) ? d.theme : 'socinus',
    format,
    // Speaker notes stay in the workspace (the sender empties them too).
    slide: parsed && { ...withoutProtectedText(parsed), notes: '' },
  };
}

provideMessageHandler('slide', (message, live) => {
  const frame = frameOf(message);
  if (frame !== undefined) slideStateOf(live).setState({ frame });
});

/** A saved deck, read again (the user may have saved it since). */
export async function loadDeck(live: LiveStore, deckId: string, load: (id: string) => Promise<unknown> = api.slidesLoad): Promise<Deck> {
  const deck = parseDeck(await load(deckId));
  if (!deck) throw new Error(`[live] deck ${deckId} unreadable`);
  slideStateOf(live).setState((s) => ({ decks: { ...s.decks, [deckId]: deck } }));
  return deck;
}

/** What a slide source shows now, before quote text: the slide and its design, or null. */
export function shownSlide(source: SlideSource, state: SlideState, clears: number): { slide: Slide | null; style: SlideStyle; theme: ThemeId; format: SlideFormat } | null {
  if (source.follow) {
    const f = state.frame;
    return f ? { slide: f.slide, style: f.style, theme: f.theme, format: f.format } : null;
  }
  const c = state.cursors[source.id];
  const deck = c ? state.decks[c.deckId] : undefined;
  // Another deck chosen in the properties: the old deck's slide goes off.
  if (!c || !deck || c.clears !== clears || c.deckId !== source.deckId) return null;
  return { slide: deck.slides[c.index] ?? null, style: deck.style, theme: deck.theme ?? 'socinus', format: deck.format };
}

/** The layout format a slide source paints in a canvas of `base` size. */
export function paintFormat(source: SlideSource, deckFormat: SlideFormat, base: { w: number; h: number }): LayoutFormat {
  return base.h > base.w && source.portrait !== 'letterbox' ? '9:16' : deckFormat;
}

const labels = (): LayoutLabels => {
  const lang = useSettings.getState().uiLang;
  return { wordmark: translate(lang, 'slides.wordmark'), wordStudy: translate(lang, 'slides.wordStudy'), quotePending: translate(lang, 'slides.quotePending') };
};

const quoteKey = (s: Slide) => (s.kind === 'quote' ? `${s.quote.workId}:${s.quote.blockId}:${s.quote.start ?? ''}:${s.quote.end ?? ''}` : '');

export function slidePainter(ctx: PainterContext, fontsReady: () => Promise<void> = slideFontsReady): ProvidedPainter {
  const state = slideStateOf(ctx.store);
  const content = contentStateOf(ctx.store);
  const quotes = quoteCacheOf(ctx.store);
  /** Quotes this painter has from the guard (memory only). */
  const got = new Map<string, LiveQuote>();
  const asked = new Set<string>();
  /** The quote the guard refused last: asked again only after another slide was shown. */
  let refused = '';
  let source: SlideSource | null = null;
  let env: ProvidedPaintEnv | null = null;
  /** `lang`: the labels' language (a change repaints). */
  let want: { slide: Slide | null; style: SlideStyle; theme: ThemeId; format: LayoutFormat; w: number; h: number; lang: string } | null = null;
  let key = '';
  let shownKey = 'null';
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
      const canvas = ctx.deps.canvas(w.w, w.h);
      const c2d = canvas.getContext('2d');
      if (!c2d) throw new Error('no 2D canvas');
      drawSlide(c2d, w.slide, { style: w.style, theme: w.theme, format: w.format, labels: labels(), blackout: w.slide === null }, w.w, w.h);
      ctx.sink(canvas.transferToImageBitmap(), ms);
      has = true;
    } catch (e) {
      ctx.onError(e);
    }
  });

  const refresh = () => {
    if (!source || !env || disposed) return;
    const shown = shownSlide(source, state.getState(), content.getState().clears);
    let next: typeof want = null;
    if (shown) {
      let slide = shown.slide;
      const qk = slide ? quoteKey(slide) : '';
      if (qk !== refused) refused = '';
      if (slide?.kind === 'quote' && qk) {
        const q = got.get(qk);
        // Attribution from the guard's answer (the slide's labels are editable).
        if (q) slide = { ...slide, text: q.truncated ? `${q.text} …` : q.text, author: q.author ?? slide.author, work: q.workTitle || slide.work };
        else if (env.inProgram && !asked.has(qk) && qk !== refused) {
          // Only for the program: a deck rehearsed in the preview charges nothing.
          asked.add(qk);
          const ref = slide.quote;
          quotes
            .get({ workId: ref.workId, blockId: ref.blockId, start: ref.start, end: ref.end })
            .then((answer) => {
              got.set(qk, answer);
              key = '';
              refresh();
            })
            .catch((e: unknown) => {
              // Refused (the guard's limit): the slide keeps its "not loaded" line.
              asked.delete(qk);
              refused = qk;
              ctx.onError(e);
            });
        }
      }
      const theme = source.design === 'theme';
      next = {
        slide,
        style: theme ? lookOf(ctx.store.getState().show).style : shown.style,
        theme: theme ? 'socinus' : shown.theme,
        format: paintFormat(source, shown.format, env.format.base),
        w: env.box.w,
        h: env.box.h,
        lang: useSettings.getState().uiLang,
      };
    }
    // The slide object changes with every frame; its content decides.
    const k = JSON.stringify(next);
    if (k === key) return;
    key = k;
    const content2 = JSON.stringify(next && [next.slide, next.style, next.theme]);
    if (content2 !== shownKey) {
      fade = (shownKey === 'null') !== (content2 === 'null') ? APPEAR_MS : CHANGE_MS;
      shownKey = content2;
    }
    want = next;
    paint();
  };
  const offState = state.subscribe(refresh);
  const offContent = content.subscribe((c, prev) => c.clears !== prev.clears && refresh());
  const offShow = ctx.store.subscribe((s, prev) => s.show.look !== prev.show.look && refresh());
  const offLang = useSettings.subscribe((s, prev) => s.uiLang !== prev.uiLang && refresh());

  return {
    update(s: Source, e: ProvidedPaintEnv) {
      if (s.kind !== 'slide') return;
      source = s;
      env = e;
      refresh();
    },
    repaint() {
      has = false;
      fade = 0;
      key = '';
      refresh();
    },
    dispose() {
      disposed = true;
      want = null;
      offState();
      offContent();
      offShow();
      offLang();
    },
  };
}

providePainter('slide', (ctx) => slidePainter(ctx));

/**
 * The slide source a run-sheet `slide` entry goes to: one in own-cursor mode in the program scene
 * (of this deck first), else one of the show's added to that scene, else a new one filling the
 * canvas in every format. Returns the show (changed or not) and the source id, or null when the
 * scene is full.
 */
export function slideSlot(show: LiveShow, deckId: string, name: string, makeId: () => string = newId): { show: LiveShow; sourceId: string } | null {
  const sceneId = slotSceneId(show);
  const scene = show.scenes.find((s) => s.id === sceneId);
  if (!scene) return null;
  const own = (s: Source): s is SlideSource => s.kind === 'slide' && !s.follow;
  const inScene = show.sources.filter((s): s is SlideSource => own(s) && scene.items.some((i) => i.sourceId === s.id));
  const pick = inScene.find((s) => s.deckId === deckId) ?? inScene[0];
  if (pick) {
    const sources = show.sources.map((s) => (s.id === pick.id ? { ...pick, deckId } : s));
    const scenes = show.scenes.map((sc) => (sc.id === sceneId ? { ...sc, items: sc.items.map((i) => (i.sourceId === pick.id ? { ...i, visible: true } : i)) } : sc));
    return { show: { ...show, sources, scenes }, sourceId: pick.id };
  }
  const existing = show.sources.find((s): s is SlideSource => own(s) && s.deckId === deckId);
  const source: SlideSource = existing ?? { id: makeId(), name, kind: 'slide', deckId, follow: false };
  const format = show.formats.find((f) => f.active) ?? show.formats[0];
  if (!format) return null;
  const next = addSourceItem(show, sceneId, source, format);
  return next === show ? null : { show: next, sourceId: source.id };
}

provideTaker('slide', async (entry, ctx) => {
  const deck = await loadDeck(ctx.live, entry.deckId);
  if (ctx.superseded()) return false;
  const slide = deck.slides[entry.index];
  if (!slide) throw new Error(ctx.t('live.slide.missing', { n: entry.index + 1, title: deck.title }));
  // A quote slide goes on air with its text: through the guard now (a refusal changes nothing).
  if (slide.kind === 'quote') await ctx.quote({ workId: slide.quote.workId, blockId: slide.quote.blockId, start: slide.quote.start, end: slide.quote.end });
  if (ctx.superseded()) return false;
  const slot = slideSlot(ctx.live.getState().show, entry.deckId, '');
  if (!slot) throw new Error(ctx.t('live.content.noSlot'));
  if (slot.show !== ctx.live.getState().show) ctx.live.setState({ show: slot.show });
  const clears = contentStateOf(ctx.live).getState().clears;
  slideStateOf(ctx.live).setState((s) => ({ cursors: { ...s.cursors, [slot.sourceId]: { deckId: entry.deckId, index: entry.index, clears } } }));
  return true;
});

/** Moves a source's own cursor by `delta` within its deck (the properties' Back and Next). */
export function stepCursor(live: LiveStore, source: SlideSource, delta: number): boolean {
  const state = slideStateOf(live);
  const deck = source.deckId ? state.getState().decks[source.deckId] : undefined;
  const c = state.getState().cursors[source.id];
  if (!deck || !source.deckId) return false;
  const index = Math.max(0, Math.min(deck.slides.length - 1, (c && c.deckId === source.deckId ? c.index : -1) + delta));
  if (c && c.deckId === source.deckId && c.index === index && c.clears === contentStateOf(live).getState().clears) return false;
  state.setState((s) => ({ cursors: { ...s.cursors, [source.id]: { deckId: source.deckId!, index, clears: contentStateOf(live).getState().clears } } }));
  return true;
}
