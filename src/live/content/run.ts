/**
 * The run sheet's content controller of one Live Studio window (docs/livestream/PLAN.md §13.3
 * "Take", package S3). E's run sheet (`sources/bible.ts`) keeps the list and puts verses and quiz
 * cards on its layers; everything else comes here through `goRun` → `takeContent`:
 *
 * - **take**: builds the entry's pages (a protected quote through the guard, `quotes.ts`), finds or
 *   makes its slot in the scene on air (`slots.ts`), puts the card on air and takes the verse and
 *   quiz layers off. One session-log mark per take ("author, work" for quotes). A failed or
 *   refused take changes nothing on air.
 * - **next / prev**: the next or previous page of the card or verse on air, else the next or
 *   previous entry (a cued entry first, `cue`).
 * - **take (control)**: the cued entry; else the entry of the run sheet's position again after a
 *   clear; else the next one.
 * - **clear**: takes cards, verse and quiz off with their fade and keeps the position.
 * - **look**: lower-third cards hide themselves after `show.look.lowerThirdS` seconds (0 = never).
 *
 * Free entries next in line get their pages built ahead, so a take only paints; protected ones are
 * never fetched ahead (PLAN §13.4). Nothing here is saved: the show keeps the run sheet, the card
 * on air lives in `contentStateOf(live)` until the window closes.
 */
import type { LiveShow, RunItem } from '../scene/model';
import { lookOf, newId } from '../scene/model';
import { bibleLayersOf, runSheetOf, type BibleLayers } from '../sources/bible';
import type { LiveStore } from '../store';
import { cardDefOf, contentStateOf, provideContentTake, takerOf, type CardDef, type CardKind, type CardOnAir, type CardPage, type ContentKind, type TakeContext } from './cards';
import { holdPictures } from './cards/images';
import { contentLabel } from './labels';
import { dossierCache, quoteCacheOf, type DossierCache, type QuoteCache } from './quotes';
import { ensureSlot, slotSceneId } from './slots';

/** Messages for the window's message line: a text key with values, or the error of a refusal. */
export interface ContentSpeech {
  say: (key: string, vars?: Record<string, string | number>) => void;
  fail: (e: unknown) => void;
  t: TakeContext['t'];
  uiLang: () => string;
}

export interface ContentController {
  /** Puts a content entry on air (E's `goRun` calls it through `takeContent`). */
  take: (item: RunItem) => Promise<boolean>;
  /** Next page, else the next entry (the cued one first). */
  next: () => Promise<boolean>;
  /** Previous page, else the previous entry. */
  prev: () => Promise<boolean>;
  /** The cued entry; else the current entry again after a clear; else the next one. */
  takeNext: () => Promise<boolean>;
  /** Takes cards, verse and quiz off air; the position stays. */
  clear: () => void;
  /** Makes an entry the next one in line (null: the one after the position again). */
  cue: (id: string | null) => void;
  /** The entry the next take puts on air. */
  nextId: () => string | null;
  /** The entry on air, or null when nothing of the run sheet is. */
  onAirId: () => string | null;
  /**
   * What of the content is on air or on its way (a card, an aside card too, a slide, the verse or
   * quiz layers, a take still waiting), with its run-sheet entry (null: a verse from the Verse
   * panel); null when nothing is (the presenter's blank, S8).
   */
  showing: () => { entryId: string | null } | null;
  /**
   * Entries replaced by a re-sent document (old id → new id, before the new run sheet is set): the
   * position, the cue and the card on air follow them. The card keeps its pages until the next take.
   */
  follow: (moved: ReadonlyMap<string, string>) => void;
  dispose: () => void;
}

/** Whether a kind is shown as a card (not E's layers, not another source). */
const isCardKind = (kind: ContentKind): kind is CardKind => kind !== 'slide';

export interface ControllerOptions {
  quotes?: QuoteCache;
  dossiers?: DossierCache;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

const controllers = new WeakMap<LiveStore, ContentController>();

/** Entries remembered as aired per window session (the oldest forgotten first). */
const MAX_AIRED = 1000;

/** The content controller running in a Live Studio window (its hotkeys drive it, package L); null without one. */
export function contentControllerOf(live: LiveStore): ContentController | null {
  return controllers.get(live) ?? null;
}

export function startContent(live: LiveStore, speech: ContentSpeech, opts: ControllerOptions = {}): ContentController {
  const state = contentStateOf(live);
  const quotes = opts.quotes ?? quoteCacheOf(live);
  const dossiers = opts.dossiers ?? dossierCache();
  /** Entries that went on air in this window session (the recap's passages read). */
  const aired = new Set<string>();
  const air = (id: string) => {
    aired.delete(id);
    aired.add(id);
    if (aired.size > MAX_AIRED) aired.delete(aired.values().next().value as string);
  };
  const now = opts.now ?? Date.now;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  /** Bumped by every take: a slower, older one never puts its card on air after a newer one. */
  let seq = 0;
  /** The card or slide take still waiting (for the guard, for the deck): its `seq` and entry. */
  let waiting: { seq: number; entryId: string } | null = null;
  let hideTimer: unknown = null;
  let disposed = false;
  /** Pages of free entries built ahead, by entry id (with the entry they were built from). */
  const ahead = new Map<string, { entry: RunItem; pages: CardPage[] }>();
  const offs: (() => void)[] = [];

  const bible = (): BibleLayers | null => bibleLayersOf(live);
  const list = () => runSheetOf(live.getState().show);
  const position = () => bible()?.state.getState().runItem ?? null;
  /** The entry a taker put on air (S5's slides): on air until a clear or the next take of any kind. */
  let other: string | null = null;

  const ctx = (show: LiveShow): TakeContext => {
    const uiLang = speech.uiLang();
    return { quote: quotes.get, dossier: (id) => dossiers.get(id, uiLang === 'de' || uiLang === 'pl' ? uiLang : 'en'), run: { list: runSheetOf(show), position: position(), aired }, t: speech.t, uiLang, show };
  };

  const stopHide = () => {
    if (hideTimer !== null) clearTimer(hideTimer);
    hideTimer = null;
  };
  /** Lower-third cards hide themselves after the look's time. */
  const planHide = () => {
    stopHide();
    const card = state.getState().card;
    const s = lookOf(live.getState().show).lowerThirdS;
    if (!card || s <= 0) return;
    const source = live.getState().show.sources.find((x) => x.id === card.sourceId);
    if (source?.kind !== 'card' || source.placement !== 'lowerThird') return;
    hideTimer = setTimer(() => {
      hideTimer = null;
      if (state.getState().card === card) state.setState({ card: null });
    }, s * 1000);
  };

  const mark = (label: string) => {
    const l = live.getState();
    if (l.phase === 'live' && label) l.recorder?.mark(now(), { label });
  };

  const pagesOf = async <K extends CardKind>(def: CardDef<K>, item: RunItem, show: LiveShow): Promise<CardPage[]> => {
    const ready = ahead.get(item.id);
    if (ready && !def.protected && !def.fresh && JSON.stringify(ready.entry) === JSON.stringify(item)) return ready.pages;
    return await def.pages(item as never, ctx(show));
  };

  /** Builds the pages of the next free entry ahead (never protected ones). */
  const prepare = () => {
    const id = controller.nextId();
    const item = id ? list().find((r) => r.id === id) : undefined;
    if (!item || item.kind === 'verse' || item.kind === 'quiz' || !isCardKind(item.kind)) return;
    const def = cardDefOf(item.kind);
    if (!def || def.protected || def.fresh || ahead.get(item.id)?.entry === item) return;
    try {
      const built = def.pages(item as never, ctx(live.getState().show));
      void Promise.resolve(built).then(
        (pages) => {
          if (!disposed && pages.length > 0) ahead.set(item.id, { entry: item, pages });
        },
        () => undefined,
      );
    } catch {
      // Built again (and its error shown) when it is taken.
    }
  };

  const takeCard = async (item: Extract<RunItem, { kind: CardKind }>): Promise<boolean> => {
    const def = cardDefOf(item.kind);
    if (!def) {
      speech.say('live.content.noCard', { kind: speech.t(`live.content.kind.${item.kind}`) });
      return false;
    }
    const my = ++seq;
    waiting = { seq: my, entryId: item.id };
    const show = live.getState().show;
    let pages: CardPage[];
    try {
      pages = await pagesOf(def as CardDef<CardKind>, item, show);
    } catch (e) {
      if (my === seq) speech.fail(e);
      return false;
    } finally {
      if (waiting?.seq === my) waiting = null;
    }
    if (my !== seq || disposed) return false;
    if (pages.length === 0) return false;
    const current = live.getState().show;
    const slot = ensureSlot(current, {
      placement: (def as CardDef<CardKind>).placement(item as never),
      sceneId: slotSceneId(current),
      style: lookOf(current).style,
      name: '',
      destinations: live.getState().settings.config.destinations,
      newId,
    });
    if (!slot) {
      speech.say('live.content.noSlot');
      return false;
    }
    if (slot.show !== current) live.setState({ show: slot.show });
    ahead.delete(item.id);
    const { cued, clears } = state.getState();
    // A card takes a slide off (S5), as a verse does (below).
    other = null;
    state.setState({ card: { entryId: item.id, kind: item.kind, sourceId: slot.sourceId, pages, page: 0 }, cued: cued === item.id ? null : cued, clears: clears + 1 });
    // The Bible layers go off (a passage still loading too); the run sheet's position moves here,
    // unless the card is shown aside from a position further on.
    const b = bible();
    const d = def as CardDef<CardKind>;
    const sheet = runSheetOf(current);
    const position = b?.state.getState().runItem ?? null;
    const back = position !== null && sheet.findIndex((r) => r.id === position) > sheet.findIndex((r) => r.id === item.id);
    b?.cancelPending();
    b?.state.setState({ shown: false, auto: false, quiz: null, runItem: d.aside && back ? position : item.id });
    air(item.id);
    mark(d.mark?.(item as never, d.protected ? null : pages) ?? contentLabel(item, speech.t).text);
    planHide();
    prepare();
    return true;
  };

  const take = async (item: RunItem): Promise<boolean> => {
    if (item.kind === 'verse' || item.kind === 'quiz') return (await bible()?.goRun(item.id)) ?? false;
    if (isCardKind(item.kind)) return takeCard(item as Extract<RunItem, { kind: CardKind }>);
    const taker = takerOf(item.kind);
    if (!taker) {
      speech.say('live.content.noCard', { kind: speech.t(`live.content.kind.${item.kind}`) });
      return false;
    }
    const my = ++seq;
    const superseded = () => my !== seq || disposed;
    waiting = { seq: my, entryId: item.id };
    let ok: boolean;
    try {
      ok = await taker(item as never, { ...ctx(live.getState().show), live, superseded });
    } finally {
      if (waiting?.seq === my) waiting = null;
    }
    if (superseded()) return false;
    if (ok) {
      other = item.id;
      const { cued } = state.getState();
      state.setState({ card: null, cued: cued === item.id ? null : cued });
      bible()?.cancelPending();
      bible()?.state.setState({ shown: false, auto: false, quiz: null, runItem: item.id });
      air(item.id);
      mark(contentLabel(item, speech.t).text);
      prepare();
    }
    return ok;
  };

  const goTo = async (id: string | null): Promise<boolean> => {
    const b = bible();
    if (!id || !b) return false;
    if (state.getState().cued === id) state.setState({ cued: null });
    return b.goRun(id);
  };

  /** The card's or the verse's next page; true when there was one. */
  const page = (delta: 1 | -1): boolean => {
    const card = state.getState().card;
    if (card) {
      const to = card.page + delta;
      if (to < 0 || to >= card.pages.length) return false;
      state.setState({ card: { ...card, page: to } });
      planHide();
      return true;
    }
    const b = bible();
    const bs = b?.state.getState();
    if (b && bs?.shown && bs.verse) {
      const to = bs.verse.page + delta;
      if (to >= 0 && to < bs.verse.pages.length) return b.page(delta);
    }
    return false;
  };

  const controller: ContentController = {
    take,
    async next() {
      if (page(1)) return true;
      return goTo(controller.nextId());
    },
    async prev() {
      if (page(-1)) return true;
      const l = list();
      const at = l.findIndex((r) => r.id === position());
      const item = at < 0 ? l.at(-1) : at > 0 ? l[at - 1] : undefined;
      return goTo(item?.id ?? null);
    },
    async takeNext() {
      const { cued } = state.getState();
      if (cued && list().some((r) => r.id === cued)) return goTo(cued);
      const pos = position();
      if (pos && controller.onAirId() === null && list().some((r) => r.id === pos)) return goTo(pos);
      return goTo(controller.nextId());
    },
    clear() {
      ++seq;
      other = null;
      stopHide();
      if (state.getState().card) state.setState({ card: null, clears: state.getState().clears + 1 });
      else state.setState({ clears: state.getState().clears + 1 });
      const b = bible();
      if (b) {
        // A passage still loading would appear after the clear.
        b.cancelPending();
        b.setShown(false);
        b.hideQuiz();
      }
    },
    cue(id) {
      state.setState({ cued: id && list().some((r) => r.id === id) ? id : null });
      prepare();
    },
    nextId() {
      const l = list();
      const { cued } = state.getState();
      if (cued && l.some((r) => r.id === cued)) return cued;
      const at = l.findIndex((r) => r.id === position());
      return l[at + 1]?.id ?? null;
    },
    onAirId() {
      const pos = position();
      if (!pos) return null;
      if (pos === other) return pos;
      const card = state.getState().card;
      if (card) return card.entryId === pos ? pos : null;
      const bs = bible()?.state.getState();
      if (bs && (bs.shown || bs.quiz)) return pos;
      return null;
    },
    showing() {
      const card = state.getState().card;
      if (card) return { entryId: card.entryId };
      if (other) return { entryId: other };
      // A newer take (a verse, a clear) bumped `seq`: the waiting one never goes on air.
      if (waiting && waiting.seq === seq && !disposed) return { entryId: waiting.entryId };
      const bs = bible()?.state.getState();
      if (bs && (bs.shown || bs.quiz || bs.loading)) {
        // E's layers name the run-sheet entry they show (a verse from the Verse panel has none; a
        // passage still loading has not set its entry yet).
        const id = (bs.shown || bs.quiz) && bs.runItem && list().some((r) => r.id === bs.runItem) ? bs.runItem : null;
        return { entryId: id };
      }
      return null;
    },
    follow(moved) {
      if (moved.size === 0) return;
      const { card, cued } = state.getState();
      const toCard = card ? moved.get(card.entryId) : undefined;
      const toCue = cued ? moved.get(cued) : undefined;
      if (card && toCard) state.setState({ card: { ...card, entryId: toCard } });
      if (toCue) state.setState({ cued: toCue });
      const b = bible();
      const pos = b?.state.getState().runItem;
      const toPos = pos ? moved.get(pos) : undefined;
      if (b && toPos) b.state.setState({ runItem: toPos });
      // The recap's passages read: the entries keep counting as aired under their new ids.
      for (const [from, to] of moved) if (aired.has(from)) air(to);
    },
    dispose() {
      disposed = true;
      ++seq;
      stopHide();
      offs.forEach((off) => off());
      withdraw();
      state.setState({ card: null, cued: null });
      ahead.clear();
      quotes.clear();
      dossiers.clear();
      aired.clear();
    },
  };

  const withdraw = provideContentTake(live, take);
  controllers.set(live, controller);
  offs.push(() => {
    if (controllers.get(live) === controller) controllers.delete(live);
  });

  // The pictures of the card on air stay decoded while it shows (QA2 Live #5): other cards loading
  // theirs meanwhile must not close one a repaint (a new size, style or page) still needs.
  const picturesOf = (card: CardOnAir | null) => (card ? card.pages.flatMap((p) => Object.values(p).filter((v): v is string => typeof v === 'string')) : []);
  holdPictures(picturesOf(state.getState().card));
  offs.push(
    state.subscribe((s, prev) => {
      if (s.card !== prev.card) holdPictures(picturesOf(s.card));
    }),
  );
  offs.push(() => holdPictures([]));

  // A verse or a quiz card going on air takes the card off.
  let watched: BibleLayers | null = null;
  let offBible: (() => void) | null = null;
  const watchBible = () => {
    const b = bible();
    if (b === watched) return;
    offBible?.();
    watched = b;
    offBible =
      b?.state.subscribe((s, prev) => {
        // A verse take that starts loading, or a quiz going on air, is newer than a card or slide
        // take still waiting (for the guard, for the deck).
        if ((s.loading && !prev.loading) || (s.quiz && !prev.quiz)) ++seq;
        // A verse or quiz card of the run sheet went on air (the recap lists the passages read).
        if (s.runItem && (s.shown || s.quiz) && (s.runItem !== prev.runItem || !(prev.shown || prev.quiz))) air(s.runItem);
        if ((s.shown && !prev.shown) || (s.quiz && !prev.quiz) || (s.shown && s.verse !== prev.verse)) {
          if (state.getState().card) stopHide();
          // The card and a slide (S5) go off.
          other = null;
          state.setState({ card: null, clears: state.getState().clears + 1 });
        }
        if (s.runItem !== prev.runItem) {
          // The cued entry went on air (E's run sheet, a step): it is no longer next.
          if (s.runItem !== null && state.getState().cued === s.runItem) state.setState({ cued: null });
          prepare();
        }
      }) ?? null;
  };
  watchBible();
  offs.push(() => offBible?.());
  offs.push(
    live.subscribe((s, prev) => {
      watchBible();
      if (s.show === prev.show) return;
      const card = state.getState().card;
      // The card's slot or entry is gone (undo, another show), or the program went to a scene
      // without its slot (a scene switch or a studio-mode take): nothing of it stays on air.
      const program = s.show.scenes.find((x) => x.id === s.show.programSceneId);
      const offProgram = s.show.programSceneId !== prev.show.programSceneId && !program?.items.some((i) => i.sourceId === card?.sourceId && i.visible);
      if (card && (offProgram || !s.show.sources.some((x) => x.id === card.sourceId) || !runSheetOf(s.show).some((r) => r.id === card.entryId))) {
        stopHide();
        state.setState({ card: null });
      }
      if (runSheetOf(s.show) !== runSheetOf(prev.show)) {
        const ids = new Set(runSheetOf(s.show).map((r) => r.id));
        for (const id of ahead.keys()) if (!ids.has(id)) ahead.delete(id);
        prepare();
      }
      if (lookOf(s.show).lowerThirdS !== lookOf(prev.show).lowerThirdS) planHide();
    }),
  );
  prepare();
  return controller;
}
