/**
 * State of the slides panel: the open deck, selection, presentation and live history.
 *
 * The open deck survives a restart in local storage, but only as `deckForStorage` (no protected
 * text); missing text is fetched again when the panel mounts. Other panels add work quotes with
 * `addWorkQuoteToSlides` (the library calls it with a block reference, never with text).
 */
import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { api, inTauri } from '../../ipc/api';
import { translate } from '../../app/i18n';
import { errorTextNow } from '../../app/userData';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { addQuitFlush } from '../../app/quitSave';
import './texts';
import {
  capSlides,
  deckForStorage,
  MAX_SLIDES,
  newDeck,
  parseDeck,
  quoteSlide,
  resplitVerses,
  safeUrl,
  type Deck,
  type Slide,
  type SlideFormat,
  type SlideStyle,
  type WorkQuoteRef,
} from './deck';
import type { HandoutLayout } from './pdf';
import { slideTheme, type ThemeId } from './themes';
import { useSlidesPresenting } from './lazy';

export type SlidesMode = 'edit' | 'present' | 'live';

export interface LiveEntry {
  query: string;
  version: string;
  shownAt: number;
}

const MAX_HISTORY = 40;

export interface SlidesState {
  deck: Deck;
  selected: number;
  dirty: boolean;
  mode: SlidesMode;
  /** Presentation window open. */
  presenting: boolean;
  current: number;
  blackout: boolean;
  startedAt: number | null;
  /** Chosen screen index (`slides_monitors`), null = automatic. */
  monitor: number | null;
  /** Slides shown in live mode (separate from the deck). */
  liveSlides: Slide[];
  liveHistory: LiveEntry[];
  /** Link for the QR code of generated closing slides (remembered). */
  closingUrl: string;
  /** Last chosen handout layout for PDF export (0 = slides only). */
  handout: HandoutLayout;

  setDeck: (deck: Deck, dirty?: boolean) => void;
  setSlides: (slides: Slide[], select?: number) => void;
  setTitle: (title: string) => void;
  setStyle: (style: SlideStyle) => void;
  setFormat: (format: SlideFormat) => void;
  /** Switches the design; verses are re-split for the theme's slide length. */
  setTheme: (theme: ThemeId) => void;
  setClosingUrl: (url: string) => void;
  setHandout: (handout: HandoutLayout) => void;
  select: (index: number) => void;
  setMode: (mode: SlidesMode) => void;
  setPresenting: (on: boolean) => void;
  goTo: (index: number) => void;
  step: (delta: 1 | -1) => void;
  toggleBlackout: () => void;
  resetTimer: () => void;
  setMonitor: (m: number | null) => void;
  setLiveSlides: (slides: Slide[], entry: LiveEntry | null) => void;
  clearLiveHistory: () => void;
}

/** Slides currently being presented: the live slides in live mode, the deck otherwise. */
export function shownSlides(s: Pick<SlidesState, 'mode' | 'deck' | 'liveSlides'>): Slide[] {
  return s.mode === 'live' ? s.liveSlides : s.deck.slides;
}

/**
 * A deck with unsaved changes that another deck replaces (New, Open, „Präsentation aus …“, a
 * sermon's slides) is saved first, so no work is lost; the user sees where it went.
 */
function keepUnsaved(deck: Deck): void {
  if (!inTauri() || deck.slides.length === 0) return;
  const lang = useSettings.getState().uiLang;
  const title = deck.title || translate(lang, 'slides.untitled');
  api
    .slidesSave(deck.id, deckForStorage({ ...deck, title, updatedAt: Date.now() }))
    .then(() => useUi.getState().showNotice({ text: translate(lang, 'slides.keptUnsaved', { title }) }))
    .catch((e: unknown) => useUi.getState().showNotice({ text: translate(lang, 'slides.keptUnsavedFailed', { title, error: errorTextNow(e) }), error: true }));
}

/**
 * Keeps a deck within `MAX_SLIDES`, which Rust saves and exports at most: slides past the limit
 * (a generator, „to deck“ from live mode, duplicating) are not added, and the user is told so.
 */
function withinLimit(slides: Slide[]): Slide[] {
  const { slides: kept, cut } = capSlides(slides);
  if (cut) {
    const lang = useSettings.getState().uiLang;
    useUi.getState().showNotice({ text: translate(lang, 'slides.tooMany', { max: MAX_SLIDES }), error: true });
  }
  return kept;
}

/** What survives a restart (`deck` only as `deckForStorage`, see `slidesStorage`). */
type PersistedSlides = Pick<SlidesState, 'deck' | 'monitor' | 'liveHistory' | 'closingUrl' | 'handout'>;

/** Quiet time before the persisted part is written (a presenter's key presses, typing a title). */
export const SLIDES_PERSIST_DELAY_MS = 500;

/**
 * Local storage for the slides store. zustand's persist hands over the state after every `set` —
 * each presenter key press, each typed character — and the default storage strips and serialises
 * the whole deck (up to 500 slides) and writes it synchronously every time; a full storage quota
 * then threw out of `set` itself and stopped presenting. Here a write happens only when a
 * persisted field changed (compared by identity), waits for `SLIDES_PERSIST_DELAY_MS` of quiet
 * (flushed when the page goes away), strips the deck only then, and a failed write is reported
 * once instead of breaking the store.
 */
function slidesStorage(): PersistStorage<PersistedSlides> & { flush: () => void } {
  const storage = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);
  let last: PersistedSlides | null = null;
  let pending: { name: string; value: StorageValue<PersistedSlides> } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failed = false;
  const write = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const job = pending;
    pending = null;
    const store = storage();
    if (!job || !store) return;
    const state = { ...job.value.state, deck: deckForStorage(job.value.state.deck) };
    try {
      store.setItem(job.name, JSON.stringify({ ...job.value, state }));
      failed = false;
    } catch (e) {
      if (failed) return;
      failed = true;
      const lang = useSettings.getState().uiLang;
      useUi.getState().showNotice({ text: translate(lang, 'slides.storageFailed', { error: errorTextNow(e) }), error: true });
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('pagehide', write);
  const unchanged = (a: PersistedSlides, b: PersistedSlides) =>
    a.deck === b.deck && a.monitor === b.monitor && a.liveHistory === b.liveHistory && a.closingUrl === b.closingUrl && a.handout === b.handout;
  return {
    flush: write,
    getItem: (name) => {
      const raw = storage()?.getItem(name);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as StorageValue<PersistedSlides>;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      if (last && unchanged(last, value.state)) return;
      last = value.state;
      pending = { name, value };
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(write, SLIDES_PERSIST_DELAY_MS);
    },
    removeItem: (name) => {
      pending = null;
      last = null;
      storage()?.removeItem(name);
    },
  };
}

const persistedSlides = slidesStorage();
addQuitFlush(flushSlidesStorage);

/**
 * Writes a working-deck change still waiting in the persist debounce now. The quit-save round
 * calls it (registered with `addQuitFlush`), so edits of the last 500 ms survive ⌘Q.
 */
export function flushSlidesStorage(): void {
  persistedSlides.flush();
}

/**
 * Saves the open deck under its id. The store takes the saved title and time only if the deck was
 * not edited during the save (texts resolved meanwhile and edits typed meanwhile stay; an edited
 * deck stays dirty); a deck switched meanwhile is left alone.
 */
export async function saveDeck(untitled: string): Promise<void> {
  const before = useSlides.getState().deck;
  const stamped = { ...before, title: before.title || untitled, updatedAt: Date.now() };
  await api.slidesSave(stamped.id, deckForStorage(stamped));
  useSlides.setState((s) => {
    if (s.deck.id !== stamped.id) return {};
    // Every edit stamps `updatedAt`; resolving texts does not.
    if (s.deck.updatedAt === before.updatedAt) return { deck: { ...s.deck, title: stamped.title, updatedAt: stamped.updatedAt }, dirty: false };
    return s.deck.title ? {} : { deck: { ...s.deck, title: stamped.title } };
  });
}

export const useSlides = create<SlidesState>()(
  persist(
    (set, get) => ({
      deck: newDeck('', [], Date.now()),
      selected: 0,
      dirty: false,
      mode: 'edit',
      presenting: false,
      current: 0,
      blackout: false,
      startedAt: null,
      monitor: null,
      liveSlides: [],
      liveHistory: [],
      closingUrl: '',
      handout: 0,

      setDeck: (deck, dirty = false) => {
        const before = get();
        if (before.dirty && before.deck.id !== deck.id) keepUnsaved(before.deck);
        const slides = withinLimit(deck.slides);
        set({ deck: slides.length === deck.slides.length ? deck : { ...deck, slides }, dirty, selected: 0, current: 0 });
      },
      setSlides: (next, select) => {
        const slides = withinLimit(next);
        set((s) => ({
          deck: { ...s.deck, slides, updatedAt: Date.now() },
          dirty: true,
          selected: Math.max(0, Math.min(slides.length - 1, select ?? s.selected)),
          current: Math.max(0, Math.min(slides.length - 1, s.current)),
        }));
      },
      setTitle: (title) => set((s) => ({ deck: { ...s.deck, title, updatedAt: Date.now() }, dirty: true })),
      setStyle: (style) => set((s) => ({ deck: { ...s.deck, style, updatedAt: Date.now() }, dirty: true })),
      setFormat: (format) => set((s) => ({ deck: { ...s.deck, format, updatedAt: Date.now() }, dirty: true })),
      setTheme: (theme) =>
        set((s) => {
          const slides = withinLimit(resplitVerses(s.deck.slides, slideTheme(theme).maxVerseChars));
          const selectedId = s.deck.slides[s.selected]?.id;
          const index = Math.max(0, slides.findIndex((x) => x.id === selectedId));
          return { deck: { ...s.deck, theme, slides, updatedAt: Date.now() }, dirty: true, selected: index, current: Math.min(s.current, Math.max(0, slides.length - 1)) };
        }),
      setClosingUrl: (url) => set({ closingUrl: url.trim() }),
      setHandout: (handout) => set({ handout }),
      select: (index) => set((s) => ({ selected: Math.max(0, Math.min(s.deck.slides.length - 1, index)) })),
      setMode: (mode) => set({ mode }),
      setPresenting: (on) =>
        set((s) => ({
          presenting: on,
          blackout: false,
          startedAt: on ? (s.startedAt ?? Date.now()) : null,
          current: on && s.mode === 'edit' ? s.selected : s.current,
          mode: on ? (s.mode === 'live' ? 'live' : 'present') : s.mode === 'present' ? 'edit' : s.mode,
        })),
      goTo: (index) => {
        const n = shownSlides(get()).length;
        set({ current: Math.max(0, Math.min(Math.max(0, n - 1), index)), blackout: false });
      },
      step: (delta) => {
        const s = get();
        const n = shownSlides(s).length;
        // One step past the last slide shows the end screen (index n), like PowerPoint.
        const next = Math.max(0, Math.min(n, s.current + delta));
        set({ current: next, blackout: false });
      },
      toggleBlackout: () => set((s) => ({ blackout: !s.blackout })),
      resetTimer: () => set({ startedAt: Date.now() }),
      setMonitor: (monitor) => set({ monitor }),
      setLiveSlides: (liveSlides, entry) =>
        set((s) => ({
          liveSlides,
          current: 0,
          blackout: false,
          liveHistory: entry
            ? [entry, ...s.liveHistory.filter((h) => h.query !== entry.query || h.version !== entry.version)].slice(0, MAX_HISTORY)
            : s.liveHistory,
        })),
      clearLiveHistory: () => set({ liveHistory: [] }),
    }),
    {
      name: 'sozzini.slides',
      version: 1,
      storage: persistedSlides,
      // References only: the deck is stripped (`deckForStorage`) when it is actually written.
      partialize: (s): PersistedSlides => ({ deck: s.deck, monitor: s.monitor, liveHistory: s.liveHistory, closingUrl: s.closingUrl, handout: s.handout }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SlidesState>;
        const deck = parseDeck(p.deck) ?? current.deck;
        return {
          ...current,
          deck,
          monitor: typeof p.monitor === 'number' ? p.monitor : null,
          liveHistory: Array.isArray(p.liveHistory) ? p.liveHistory : [],
          closingUrl: typeof p.closingUrl === 'string' ? safeUrl(p.closingUrl) : '',
          handout: p.handout === 2 || p.handout === 4 || p.handout === 6 ? p.handout : 0,
        };
      },
    },
  ),
);

// The shell reads `presenting` without loading this store at start (`lazy.ts`).
useSlides.subscribe((s) => {
  if (s.presenting !== useSlidesPresenting.getState().presenting) useSlidesPresenting.setState({ presenting: s.presenting });
});

/** Appends a work quote (by reference only) to the open deck and selects it. */
export function addWorkQuoteToSlides(ref: WorkQuoteRef, author: string, work: string): void {
  const s = useSlides.getState();
  const slides = [...s.deck.slides, quoteSlide(ref, author, work)];
  s.setSlides(slides, slides.length - 1);
}
