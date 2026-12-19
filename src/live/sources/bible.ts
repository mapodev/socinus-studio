/**
 * What the Bible layers show (package E): one controller per Live Studio window holds the verse on
 * air (passage, pages, page, shown), the quiz card on air, a running workspace quiz's card, the
 * run-sheet entry on air and the recent verses, and offers the actions of the verse box, the quiz
 * card and the run sheet. The painters (`verse.ts`) draw from its state; `VersePanel` is its UI;
 * hotkeys (package L) find it with `bibleLayersOf(store)`.
 *
 * One Bible item is on air at a time: showing a verse takes the studio's quiz card off and the
 * other way round. A workspace quiz that streams wins over both (as in 0.4.x).
 *
 * Only references are kept: the run sheet (saved with the show) holds canon ranges and edition
 * codes, the recent verses the same in `localStorage`; the verse text is loaded when it goes on air.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useSettings } from '../../app/store';
import { api, type LiveCue, type VersionInfo } from '../../ipc/api';
import { spanOf } from '../../panels/preachinglog/recorder';
import { refLang } from '../../panels/slides/build';
import { parsePassages, type PassageRange } from '../../panels/slides/deck';
import type { LowerThird } from '../overlay';
import { takeContent } from '../content/cards';
import { MAX_RUN_ITEMS, newId, type LiveShow, type RunItem } from '../scene/model';
import type { LiveStore } from '../store';
import {
  canonPairs,
  cueRanges,
  isFreeEdition,
  loadPages,
  loadRecent,
  neighbourVerse,
  passageLabel,
  rangesOfPairs,
  readingMs,
  saveRecent,
  withRecent,
  type LivePage,
  type RecentVerse,
  type StudioQuiz,
} from '../verses';

/** The verse on air (or ready to go on air) and its pages. */
export interface VerseOnAir {
  edition: VersionInfo;
  ranges: PassageRange[];
  pages: LivePage[];
  page: number;
}

export interface BibleState {
  /** Free editions, in the order of the version list (`isFreeEdition`). */
  editions: VersionInfo[];
  /** Installed editions that may not go on air (imported modules): they get their own message. */
  notFree: string[];
  /** Edition of the verse box. */
  edition: string;
  verse: VerseOnAir | null;
  /** The verse layers show `verse` (off: they are empty, the verse stays ready). */
  shown: boolean;
  /** Pages turn by themselves (`readingMs`) until the last one. */
  auto: boolean;
  /** The studio's quiz card on air. */
  quiz: StudioQuiz | null;
  /** Card of a quiz streaming from a workspace window (`LIVE_QUIZ`). */
  external: LowerThird | null;
  /** The run-sheet entry on air. */
  runItem: string | null;
  recent: RecentVerse[];
  /** A passage is loading. */
  loading: boolean;
}

/** A question with its options, as the quiz form and the run sheet hold it. */
export type QuizDraft = Pick<StudioQuiz, 'question' | 'options' | 'answer'>;

/** Messages of the actions for the message line: a text key with values, or null to clear it. */
export interface BibleSpeech {
  say: (key: string | null, vars?: Record<string, string | number>) => void;
  fail: (e: unknown) => void;
}

const NO_RUN_ITEMS: RunItem[] = [];

/** The studio's run sheet (the same empty list each time when it has none, for store selectors). */
export function runSheetOf(show: LiveShow): RunItem[] {
  return show.runSheet ?? NO_RUN_ITEMS;
}

/** `show` with `list` as its run sheet (missing when empty, as `checkShow` writes it). */
export function withRunSheet(show: LiveShow, list: RunItem[]): LiveShow {
  if (list.length > 0) return { ...show, runSheet: list };
  const { runSheet: _gone, ...rest } = show;
  return rest;
}

/** `list` with the entry `id` moved to index `to` (clamped); unchanged when it is not there. */
export function moveRunItem(list: readonly RunItem[], id: string, to: number): RunItem[] {
  const from = list.findIndex((r) => r.id === id);
  if (from < 0) return [...list];
  const out = list.filter((r) => r.id !== id);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, list[from]!);
  return out;
}

const controllers = new WeakMap<LiveStore, BibleLayers>();

/** The Bible layers of a studio window (null before its verse box is mounted). */
export function bibleLayersOf(store: LiveStore): BibleLayers | null {
  return controllers.get(store) ?? null;
}

export class BibleLayers {
  readonly state: StoreApi<BibleState>;
  /** Bumped by every load: a slower, older one never overwrites a newer one. */
  private seq = 0;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly offs: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly live: LiveStore,
    private readonly speech: BibleSpeech,
    private readonly storage: Storage | null = typeof localStorage === 'undefined' ? null : localStorage,
  ) {
    this.state = createStore<BibleState>()(() => ({
      editions: [],
      notFree: [],
      edition: '',
      verse: null,
      shown: false,
      auto: false,
      quiz: null,
      external: null,
      runItem: null,
      recent: loadRecent(storage),
      loading: false,
    }));
    this.offs.push(this.state.subscribe((s, prev) => this.onChange(s, prev)));
    // Session log (A4): a verse shown while live is one time mark (parts of a verse are one mark;
    // the recorder drops repeats).
    this.offs.push(this.live.subscribe((s, prev) => s.phase !== prev.phase && this.mark()));
  }

  /** Makes this the controller `bibleLayersOf` finds for its studio window (until `dispose`). */
  register(): void {
    controllers.set(this.live, this);
  }

  dispose(): void {
    this.disposed = true;
    this.seq++;
    this.stopAuto();
    this.offs.forEach((off) => off());
    if (controllers.get(this.live) === this) controllers.delete(this.live);
  }

  private set(patch: Partial<BibleState>): void {
    if (!this.disposed) this.state.setState(patch);
  }

  /** The page on air (or ready): null without a verse. */
  current(): LivePage | null {
    const v = this.state.getState().verse;
    return v?.pages[v.page] ?? null;
  }

  // -------------------------------------------------------------------------------------------
  // Editions.

  /** Loads the free editions; the verse box starts with the app's Bible if it is one of them. */
  async loadEditions(): Promise<void> {
    const all = await api.listVersions();
    const editions = all.filter(isFreeEdition);
    const preferred = useSettings.getState().defaultVersion;
    const cur = this.state.getState().edition;
    this.set({ editions, notFree: all.filter((v) => !isFreeEdition(v)).map((v) => v.code), edition: cur && editions.some((e) => e.code === cur) ? cur : editions.some((e) => e.code === preferred) ? preferred : (editions[0]?.code ?? '') });
  }

  private editionOf(code: string): VersionInfo | null {
    return this.state.getState().editions.find((e) => e.code === code) ?? null;
  }

  /**
   * Picks the verse box's edition. A loaded verse follows: the same passage in the new edition,
   * on the same page where it exists, shown or not as before.
   */
  async setEdition(code: string): Promise<void> {
    if (!this.editionOf(code)) return;
    this.set({ edition: code });
    const { verse, shown, runItem } = this.state.getState();
    if (verse && verse.edition.code !== code) await this.showRanges(verse.ranges, code, { page: verse.page, shown, runItem, recent: false });
  }

  // -------------------------------------------------------------------------------------------
  // Verses.

  /**
   * Loads a passage in an edition and puts it on the verse layers. False (with a message) when the
   * edition is not free or not installed, or there are no such verses.
   */
  async showRanges(ranges: readonly PassageRange[], code: string, opts: { page?: number; shown?: boolean; runItem?: string | null; recent?: boolean } = {}): Promise<boolean> {
    const edition = this.editionOf(code);
    if (!edition) {
      this.speech.say(this.state.getState().notFree.includes(code) ? 'live.bible.notFree' : 'live.editionMissing', { code });
      return false;
    }
    const seq = ++this.seq;
    this.set({ loading: true });
    let pages: LivePage[];
    try {
      pages = await loadPages(ranges, edition);
    } catch (e) {
      if (seq === this.seq) this.set({ loading: false });
      this.speech.fail(e);
      return false;
    }
    if (seq !== this.seq || this.disposed) return false;
    if (pages.length === 0) {
      this.set({ loading: false });
      this.speech.say('live.noVerses');
      return false;
    }
    this.speech.say(null);
    const page = Math.max(0, Math.min(pages.length - 1, opts.page ?? 0));
    const shown = opts.shown ?? true;
    this.set({
      loading: false,
      edition: code,
      verse: { edition, ranges: [...ranges], pages, page },
      shown,
      runItem: opts.runItem ?? null,
      ...(shown ? { quiz: null } : {}),
    });
    if (opts.recent !== false) this.remember({ ranges: canonPairs(ranges), edition: code, label: passageLabel(ranges, edition) });
    return true;
  }

  /** Shows a typed passage („Joh 3,16“, „John 3:16“, „J 3,16-18“, several with „;“) in the verse box's edition. */
  async showText(input: string, uiLang: string): Promise<boolean> {
    const { edition: code } = this.state.getState();
    const edition = this.editionOf(code);
    if (!edition) {
      this.speech.say('live.editionMissing', { code });
      return false;
    }
    const ranges = parsePassages(input, refLang(edition), uiLang);
    if (ranges.length === 0) {
      this.speech.say('live.badPassage');
      return false;
    }
    return this.showRanges(ranges, code);
  }

  /** Verses from "Show on stream" in a workspace window. */
  async showCue(cue: LiveCue): Promise<boolean> {
    if (this.state.getState().editions.length === 0) await this.loadEditions();
    return this.showRanges(cueRanges(cue.canonIds), cue.version);
  }

  /** A recent verse again. */
  showRecent(entry: RecentVerse): Promise<boolean> {
    return this.showRanges(rangesOfPairs(entry.ranges), entry.edition);
  }

  private remember(entry: RecentVerse): void {
    const recent = withRecent(this.state.getState().recent, entry);
    this.set({ recent });
    saveRecent(recent, this.storage);
  }

  /** Next (+1) or previous (−1) page: the next part of a long verse, or the next verse of the passage. */
  page(delta: 1 | -1): boolean {
    const v = this.state.getState().verse;
    if (!v) return false;
    const page = v.page + delta;
    if (page < 0 || page >= v.pages.length) return false;
    this.set({ verse: { ...v, page } });
    return true;
  }

  /**
   * The verse after (+1) or before (−1) the current one: within the passage its first part, else
   * that verse alone (the next chapter's first verse at a chapter's end). False at a book's end.
   */
  async verseStep(delta: 1 | -1): Promise<boolean> {
    const v = this.state.getState().verse;
    const cur = v?.pages[v.page];
    if (!v || !cur) return false;
    const same = (p: LivePage) => p.at.chapter === cur.at.chapter && p.at.verse === cur.at.verse;
    // The first page of the neighbouring verse within the loaded pages.
    let i = v.page;
    while (i >= 0 && i < v.pages.length && same(v.pages[i]!)) i += delta;
    if (i >= 0 && i < v.pages.length) {
      const at = v.pages[i]!.at;
      while (i > 0 && v.pages[i - 1]!.at.chapter === at.chapter && v.pages[i - 1]!.at.verse === at.verse) i--;
      this.set({ verse: { ...v, page: i }, shown: true, quiz: null });
      return true;
    }
    const seq = this.seq;
    const range = await neighbourVerse(v.edition, cur.at, delta).catch(() => null);
    if (seq !== this.seq || this.disposed) return false;
    if (!range) {
      this.speech.say('live.bible.bookEnd');
      return false;
    }
    return this.showRanges([range], v.edition.code);
  }

  /** Abandons a passage that is still loading: a newer take of another layer, or a clear (package S3). */
  cancelPending(): void {
    this.seq++;
    if (this.state.getState().loading) this.set({ loading: false });
  }

  setShown(shown: boolean): void {
    const { verse } = this.state.getState();
    if (shown && !verse) return;
    this.set(shown ? { shown, quiz: null } : { shown, auto: false });
  }

  setAuto(auto: boolean): void {
    this.set({ auto });
  }

  // -------------------------------------------------------------------------------------------
  // Quiz cards.

  /** Puts a quiz card on air, answer hidden (the verse layers go empty). */
  showQuiz(draft: QuizDraft, runItem: string | null = null): boolean {
    const options = draft.options.map((o) => o.trim()).filter(Boolean);
    if (options.length < 2) {
      this.speech.say('live.bible.quizOptions');
      return false;
    }
    const answer = Math.max(0, Math.min(options.length - 1, draft.answer));
    this.speech.say(null);
    this.set({ quiz: { question: draft.question.trim(), options, answer, revealed: false }, shown: false, auto: false, runItem });
    return true;
  }

  /** Shows (or hides again) the right answer of the quiz card on air. */
  reveal(revealed = true): void {
    const q = this.state.getState().quiz;
    if (q && q.revealed !== revealed) this.set({ quiz: { ...q, revealed } });
  }

  hideQuiz(): void {
    if (this.state.getState().quiz) this.set({ quiz: null });
  }

  /** The card of a workspace quiz (null takes it off); an unchanged card keeps its object. */
  setExternal(card: LowerThird | null): void {
    const prev = this.state.getState().external;
    if (prev && card && prev.reference === card.reference && prev.text === card.text && prev.edition === card.edition) return;
    if (prev !== card) this.set({ external: card });
  }

  // -------------------------------------------------------------------------------------------
  // Run sheet (saved with the show).

  runSheet(): RunItem[] {
    return runSheetOf(this.live.getState().show);
  }

  private setRunSheet(list: RunItem[]): void {
    this.live.setState((s) => ({ show: withRunSheet(s.show, list) }));
  }

  private append(item: RunItem): boolean {
    const list = this.runSheet();
    if (list.length >= MAX_RUN_ITEMS) {
      this.speech.say('live.bible.runFull', { max: MAX_RUN_ITEMS });
      return false;
    }
    this.setRunSheet([...list, item]);
    return true;
  }

  /** Adds the verse box's passage (not its text) to the end of the run sheet. */
  addVerse(): boolean {
    const v = this.state.getState().verse;
    if (!v) return false;
    return this.append({ id: newId(), kind: 'verse', ranges: canonPairs(v.ranges), edition: v.edition.code });
  }

  /** Adds a quiz card to the end of the run sheet (at least two options). */
  addQuiz(draft: QuizDraft): boolean {
    const options = draft.options.map((o) => o.trim()).filter(Boolean);
    if (options.length < 2) {
      this.speech.say('live.bible.quizOptions');
      return false;
    }
    return this.append({ id: newId(), kind: 'quiz', question: draft.question.trim(), options, answer: Math.max(0, Math.min(options.length - 1, draft.answer)) });
  }

  removeRun(id: string): void {
    const list = this.runSheet();
    if (list.some((r) => r.id === id)) this.setRunSheet(list.filter((r) => r.id !== id));
    if (this.state.getState().runItem === id) this.set({ runItem: null });
  }

  moveRun(id: string, to: number): void {
    const list = this.runSheet();
    const next = moveRunItem(list, id, to);
    if (next.some((r, i) => r !== list[i])) this.setRunSheet(next);
  }

  /** Puts a run-sheet entry on air: its verses (loaded now) or its quiz card. */
  async goRun(id: string): Promise<boolean> {
    const item = this.runSheet().find((r) => r.id === id);
    if (!item) return false;
    // One branch per run-sheet kind (a new kind in `model.ts` fails to compile here until handled).
    switch (item.kind) {
      case 'quiz':
        return this.showQuiz(item, id);
      case 'verse':
        if (this.state.getState().editions.length === 0) await this.loadEditions();
        return this.showRanges(rangesOfPairs(item.ranges), item.edition, { runItem: id });
      default:
        // Studio content (PLAN §13.3, package S3): `src/live/content/` puts it into its slot.
        return takeContent(this.live, item);
    }
  }

  /** The next (+1) or previous (−1) entry of the run sheet; from nothing, the first or the last. */
  async stepRun(delta: 1 | -1): Promise<boolean> {
    const list = this.runSheet();
    if (list.length === 0) return false;
    const at = list.findIndex((r) => r.id === this.state.getState().runItem);
    const next = at < 0 ? (delta > 0 ? 0 : list.length - 1) : at + delta;
    const item = list[next];
    return item ? this.goRun(item.id) : false;
  }

  // -------------------------------------------------------------------------------------------
  // Auto paging and the session log.

  private onChange(s: BibleState, prev: BibleState): void {
    if (s.verse !== prev.verse || s.shown !== prev.shown) this.mark();
    if (s.auto !== prev.auto || s.verse !== prev.verse || s.shown !== prev.shown) this.planAuto();
  }

  private stopAuto(): void {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    this.autoTimer = null;
  }

  /** Turns the page after its reading time while auto paging runs; stops after the last page. */
  private planAuto(): void {
    this.stopAuto();
    const { auto, shown, verse } = this.state.getState();
    const page = verse?.pages[verse.page];
    if (!auto || !shown || !verse || !page) return;
    if (verse.page >= verse.pages.length - 1) {
      this.set({ auto: false });
      return;
    }
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      this.page(1);
    }, readingMs(page.text));
  }

  private mark(): void {
    const live = this.live.getState();
    const { shown } = this.state.getState();
    const page = this.current();
    if (live.phase !== 'live' || !shown || !page) return;
    const range = spanOf(page.canonIds);
    live.recorder?.mark(Date.now(), range ? { range } : { label: page.reference });
  }
}
