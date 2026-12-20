/**
 * Registry of studio content on air (docs/livestream/PLAN.md §13.3, package S3): what each
 * run-sheet kind shows when it is taken, and the per-window state the take path and the card
 * painters share. Light on purpose: `sources/bible.ts` (E's `goRun`) imports it to hand content
 * kinds over, and later packages register into it.
 *
 * - **Cards** (`provideCard`): every kind but `verse`, `quiz` and `slide` is shown as a card in a
 *   `card` source (a "slot": lower third, side or full frame). A card definition says which slot
 *   the entry takes, builds its pages when it is taken (protected text only through
 *   `TakeContext.quote`, the guard), and paints a page. S3 registers `point` and `text`
 *   (`cards/point.ts`, `cards/text.ts`) and a plain quote card until S6 registers its own; S4
 *   `outline` (with the recap) and `dossier`; S6 `quote`, `word`, `compare`; S7 `person`,
 *   `timeline`, `picture`, `plan`.
 * - **Takers** (`provideTaker`): kinds that go to another source than a card, i.e. `slide` (S5).
 * - **Window state** (`contentStateOf`): the card on air, per Live Studio window, read by the card
 *   painters (`cardPainter.ts`) and written by the take path (`run.ts`).
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { LiveDossier, LiveQuote } from '../../ipc/api';
import type { CardPlacement, LiveShow, RunItem, RunItemOf, RunKind } from '../scene/model';
import type { Rect } from '../scene/transform';
import type { Ctx } from '../sources/verseCard';
import type { LiveStore } from '../store';
import type { CardDrawEnv } from './cards/draw';

/** Kinds shown as cards. */
export type CardKind = Exclude<RunKind, 'verse' | 'quiz' | 'slide'>;
/** Kinds handed to `src/live/content/` by E's `goRun`. */
export type ContentKind = Exclude<RunKind, 'verse' | 'quiz'>;

/** A work quote by reference (`RunQuote` without its labels). */
export interface QuoteRef {
  workId: number;
  blockId: number;
  start: number | null;
  end: number | null;
}

/** What a card's pages are built with when it is taken. */
export interface TakeContext {
  /**
   * A work quote through the guard (`live_quote`, `ExportKind::Stream`): the first take of a
   * reference in this window session is one export action; again, paged or recorded it costs
   * nothing (kept in the window's memory only). Rejects with the guard's reason.
   */
  quote: (ref: QuoteRef) => Promise<LiveQuote>;
  /**
   * A dispute dossier with a short excerpt of its answer through the guard (`live_dossier`, O9):
   * counted on its first take in this window session, then from memory. Rejects with the reason.
   */
  dossier: (id: string) => Promise<LiveDossier>;
  /**
   * The run sheet as the entry is taken: its entries, the position (the entry on air or taken
   * last) and the entries that went on air in this window session (S4's outline and recap).
   */
  run: RunView;
  /** Translated text in the UI language. */
  t: (key: string, vars?: Record<string, string | number>) => string;
  uiLang: string;
  show: LiveShow;
}

/** The run sheet seen from a take (`TakeContext.run`). */
export interface RunView {
  list: readonly RunItem[];
  position: string | null;
  aired: ReadonlySet<string>;
}

/** One page of a card: plain data (no functions), compared as JSON to decide a repaint. */
export type CardPage = Record<string, unknown>;

export interface CardDef<K extends CardKind = CardKind> {
  /** The slot the entry goes to (a scene without one gets it, laid out per format: `slots.ts`). */
  placement: (entry: RunItemOf<K>) => CardPlacement;
  /**
   * The card's pages (at least one), built when the entry is taken; free kinds also ahead of time.
   * Throw (an `Error` whose message is shown) to refuse the take: nothing on air changes then.
   */
  pages: (entry: RunItemOf<K>, ctx: TakeContext) => CardPage[] | Promise<CardPage[]>;
  /** Paints one page on a transparent canvas of the slot's box; returns the text boxes (for tests). */
  draw: (ctx: Ctx, page: CardPage, env: CardDrawEnv) => Rect[] | void;
  /** The pages hold protected text: never built ahead, kept only while on air. */
  protected?: boolean;
  /** The pages depend on the run (`TakeContext.run`): built when taken, never ahead. */
  fresh?: boolean;
  /**
   * Shown beside the run: a take never moves the run-sheet position back to it (an outline taken
   * in the middle of a sermon), so "next" goes on from where the preacher is.
   */
  aside?: boolean;
  /**
   * The session-log mark of a take (default: the entry's run-sheet label). `pages` is null for
   * protected cards: their text never goes into the log.
   */
  mark?: (entry: RunItemOf<K>, pages: CardPage[] | null) => string;
}

const cards = new Map<CardKind, CardDef<never>>();
const fallbacks = new Map<CardKind, CardDef<never>>();

/** Registers (or replaces) the card of a kind; call at module load of the package's own module. */
export function provideCard<K extends CardKind>(kind: K, def: CardDef<K>): void {
  cards.set(kind, def as unknown as CardDef<never>);
}

/** A plain card used only while no package provides the kind's own (S3's quote card until S6). */
export function provideFallbackCard<K extends CardKind>(kind: K, def: CardDef<K>): void {
  fallbacks.set(kind, def as unknown as CardDef<never>);
}

/** The card of a kind, or null while no package provides one. */
export function cardDefOf<K extends CardKind>(kind: K): CardDef<K> | null {
  return ((cards.get(kind) ?? fallbacks.get(kind)) as unknown as CardDef<K> | undefined) ?? null;
}

/** Puts an entry of a non-card kind on air (S5: `slide`); resolves false when it could not. */
export type Taker<K extends ContentKind = ContentKind> = (entry: RunItemOf<K>, ctx: TakeContext & { live: LiveStore; /** A later take, a clear or the window closing came first: change nothing. */ superseded: () => boolean }) => Promise<boolean>;
const takers = new Map<ContentKind, Taker<never>>();

export function provideTaker<K extends Exclude<ContentKind, CardKind>>(kind: K, take: Taker<K>): void {
  takers.set(kind, take as unknown as Taker<never>);
}

export function takerOf<K extends ContentKind>(kind: K): Taker<K> | null {
  return (takers.get(kind) as unknown as Taker<K> | undefined) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Per-window state.

/** The card on air: which entry, in which slot, its pages and the page shown. */
export interface CardOnAir {
  entryId: string;
  kind: CardKind;
  /** The `card` source (slot) showing it. */
  sourceId: string;
  pages: CardPage[];
  page: number;
}

export interface ContentState {
  card: CardOnAir | null;
  /** The entry made next in line (verb `next`, S4's "Follow the sermon"); null: the one after the position. */
  cued: string | null;
  /** Counts what takes sources of other kinds (S5's slides) off: a clear, or a card, verse or quiz going on air. */
  clears: number;
}

const states = new WeakMap<LiveStore, StoreApi<ContentState>>();

/** The content state of a Live Studio window (created on first use, so painter and take path share it). */
export function contentStateOf(live: LiveStore): StoreApi<ContentState> {
  let s = states.get(live);
  if (!s) {
    s = createStore<ContentState>()(() => ({ card: null, cued: null, clears: 0 }));
    states.set(live, s);
  }
  return s;
}

/** Takes a content entry (set by the window's controller, `run.ts`); E's `goRun` calls it. */
type ContentTake = (item: RunItem) => Promise<boolean>;
const takes = new WeakMap<LiveStore, ContentTake>();

/** Makes `take` the window's content take; returns its remover (which leaves a newer one alone). */
export function provideContentTake(live: LiveStore, take: ContentTake): () => void {
  takes.set(live, take);
  return () => {
    if (takes.get(live) === take) takes.delete(live);
  };
}

/** Puts a content entry on air through the window's controller; false without one. */
export function takeContent(live: LiveStore, item: RunItem): Promise<boolean> {
  return takes.get(live)?.(item) ?? Promise.resolve(false);
}
