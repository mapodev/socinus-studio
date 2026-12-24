/**
 * Plain logic of the audiobooks panel (plan 1.0.0 AB3): chapters on the book's timeline, the
 * shelf's filter and order, the library's numbers, the catalogue by work, bookmarks in order and
 * the import preview's default choices. No React, no IPC.
 */
import type {
  AudiobookBookmark,
  AudiobookCatalogItem,
  AudiobookChapter,
  AudiobookChoice,
  AudiobookCommit,
  AudiobookDetail,
  AudiobookItem,
  AudiobookStage,
  AudiobookStagedBook,
} from '../../ipc/api';
import { fold } from '../../app/palette/intents';

// ---- chapters ------------------------------------------------------------------------------------

/** A chapter on the book's timeline: from its start to the next chapter's start (the last to the end). */
export interface ChapterSpan {
  index: number;
  title: string;
  startMs: number;
  endMs: number;
}

/** The chapters of a book as spans, in their stored order (the player's chapter indexes). */
export function chapterSpans(chapters: readonly AudiobookChapter[], totalMs: number): ChapterSpan[] {
  return chapters.map((c, i) => ({
    index: i,
    title: c.title,
    startMs: c.globalStartMs,
    endMs: Math.max(c.globalStartMs, chapters[i + 1]?.globalStartMs ?? totalMs),
  }));
}

/** Index of the chapter at `positionMs` (time before the first mark belongs to the first), or -1. */
export function chapterAt(spans: readonly ChapterSpan[], positionMs: number): number {
  if (spans.length === 0) return -1;
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]!.startMs <= positionMs) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/** How far a chapter is heard at `positionMs`: 1 before it was passed, the share inside it, else 0. */
export function chapterHeard(span: ChapterSpan, positionMs: number): number {
  if (positionMs >= span.endMs) return 1;
  if (positionMs <= span.startMs) return 0;
  const len = span.endMs - span.startMs;
  return len > 0 ? (positionMs - span.startMs) / len : 0;
}

// ---- books ---------------------------------------------------------------------------------------

export type BookState = 'new' | 'listening' | 'finished';

/** Whether a book is untouched, being listened to or finished. */
export function bookState(b: Pick<AudiobookItem, 'finishedAt' | 'positionMs' | 'lastPlayedAt'>): BookState {
  if (b.finishedAt != null) return 'finished';
  return b.positionMs > 0 || b.lastPlayedAt != null ? 'listening' : 'new';
}

export type ShelfOrder = 'recent' | 'title' | 'author' | 'added';
export const SHELF_ORDERS: readonly ShelfOrder[] = ['recent', 'title', 'author', 'added'];

/** Books whose title or author hold every word of `query` (accents and case ignored). */
export function filterBooks<B extends Pick<AudiobookItem, 'title' | 'author'>>(books: readonly B[], query: string): B[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...books];
  return books.filter((b) => {
    const hay = fold(`${b.title} ${b.author ?? ''}`);
    return words.every((w) => hay.includes(w));
  });
}

/** The shelf in the chosen order (recent: last played first, then the newest additions). */
export function sortBooks(books: readonly AudiobookItem[], order: ShelfOrder, lang: string): AudiobookItem[] {
  const coll = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });
  const out = [...books];
  switch (order) {
    case 'title':
      return out.sort((a, b) => coll.compare(a.title, b.title));
    case 'author':
      return out.sort((a, b) => coll.compare(a.author ?? '￿', b.author ?? '￿') || coll.compare(a.title, b.title));
    case 'added':
      return out.sort((a, b) => b.createdAt - a.createdAt);
    default:
      return out.sort((a, b) => (b.lastPlayedAt ?? -1) - (a.lastPlayedAt ?? -1) || b.createdAt - a.createdAt);
  }
}

/** The book to go on with: the last played that is neither finished nor missing files. */
export function continueBook(books: readonly AudiobookItem[]): AudiobookItem | null {
  let best: AudiobookItem | null = null;
  for (const b of books) {
    if (b.missing || bookState(b) !== 'listening' || b.lastPlayedAt == null) continue;
    if (!best || b.lastPlayedAt > (best.lastPlayedAt ?? 0)) best = b;
  }
  return best;
}

// ---- statistics of the library -------------------------------------------------------------------

export interface LibraryStats {
  books: number;
  totalMs: number;
  /** Content heard so far (the positions; finished books count whole). */
  heardMs: number;
  finished: number;
  listening: number;
  untouched: number;
  /** Content still ahead in the books being listened to. */
  aheadMs: number;
}

export function libraryStats(books: readonly AudiobookItem[]): LibraryStats {
  const s: LibraryStats = { books: books.length, totalMs: 0, heardMs: 0, finished: 0, listening: 0, untouched: 0, aheadMs: 0 };
  for (const b of books) {
    s.totalMs += b.totalMs;
    const state = bookState(b);
    if (state === 'finished') {
      s.finished += 1;
      s.heardMs += b.totalMs;
    } else if (state === 'listening') {
      s.listening += 1;
      const at = Math.min(b.positionMs, b.totalMs);
      s.heardMs += at;
      s.aheadMs += b.totalMs - at;
    } else s.untouched += 1;
  }
  return s;
}

/** Files of a book: how much the app's folder holds, and whether some stay where they were. */
export interface BookStorage {
  storedBytes: number;
  inPlaceBytes: number;
}

export function bookStorage(d: Pick<AudiobookDetail, 'parts'>): BookStorage {
  let storedBytes = 0;
  let inPlaceBytes = 0;
  for (const p of d.parts) {
    if (p.stored) storedBytes += p.sizeBytes;
    else inPlaceBytes += p.sizeBytes;
  }
  return { storedBytes, inPlaceBytes };
}

// ---- catalogue -----------------------------------------------------------------------------------

export interface CatalogWork {
  workId: string;
  rank: number;
  /** Title and author of the edition in the UI language (else the first edition's). */
  title: string;
  author: string;
  cover: string;
  editions: AudiobookCatalogItem[];
}

export const CATALOG_LANGS = ['de', 'en', 'pl'] as const;

/** The catalogue by work (in the catalogue's rank), editions in the order de, en, pl. */
export function catalogWorks(items: readonly AudiobookCatalogItem[], uiLang: string, filter: { lang?: string | null; query?: string } = {}): CatalogWork[] {
  const words = fold(filter.query ?? '').split(/\s+/).filter(Boolean);
  const byWork = new Map<string, AudiobookCatalogItem[]>();
  for (const it of items) byWork.set(it.workId, [...(byWork.get(it.workId) ?? []), it]);
  const out: CatalogWork[] = [];
  for (const [workId, all] of byWork) {
    const editions = [...all].sort((a, b) => CATALOG_LANGS.indexOf(a.lang) - CATALOG_LANGS.indexOf(b.lang));
    const shown = filter.lang ? editions.filter((e) => e.lang === filter.lang) : editions;
    if (shown.length === 0) continue;
    if (words.length > 0) {
      const hay = fold(editions.map((e) => `${e.title} ${e.author}`).join(' '));
      if (!words.every((w) => hay.includes(w))) continue;
    }
    const head = editions.find((e) => e.lang === uiLang) ?? editions[0]!;
    out.push({ workId, rank: Math.min(...editions.map((e) => e.rank)), title: head.title, author: head.author, cover: (shown.find((e) => e.lang === uiLang) ?? shown[0]!).cover, editions: shown });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// ---- bookmarks -----------------------------------------------------------------------------------

/** Bookmarks in the order of the book (two at one place: the older first). */
export function sortedBookmarks(list: readonly AudiobookBookmark[]): AudiobookBookmark[] {
  return [...list].sort((a, b) => a.positionMs - b.positionMs || a.createdAt - b.createdAt);
}

// ---- import --------------------------------------------------------------------------------------

/** What the preview proposes for a staged book: new ones are added, known editions replaced, duplicates skipped. */
export function defaultAction(b: AudiobookStagedBook): AudiobookChoice['action'] {
  return b.plan.kind === 'add' ? 'add' : b.plan.kind === 'replace' ? 'replace' : 'skip';
}

/** The choices of a preview (the first delivery; "keep in place" where the book allows it). */
export function defaultChoices(stage: AudiobookStage, keepInPlace: boolean): AudiobookChoice[] {
  return stage.books.map((b) => ({ index: b.index, action: defaultAction(b), delivery: 0, keepInPlace: keepInPlace && b.canKeepInPlace }));
}

/** Total size of the chosen deliveries of the books that are imported (what the copy needs). */
export function importBytes(stage: AudiobookStage, choices: readonly AudiobookChoice[]): number {
  let n = 0;
  for (const c of choices) {
    if (c.action === 'skip' || c.keepInPlace) continue;
    const b = stage.books.find((x) => x.index === c.index);
    n += b?.deliveries[c.delivery ?? 0]?.sizeBytes ?? 0;
  }
  return n;
}

// ---- opened files (plan 1.0.0 AB5) -------------------------------------------------------------------

/** The one book of a preview that the library holds already: "Open with" or the Downloads watch
 * just opens it (nothing to import). */
export function knownBook(stage: AudiobookStage): string | null {
  const [book, ...more] = stage.books;
  return book && more.length === 0 && stage.rejected.length === 0 && book.plan.kind === 'duplicate' ? book.plan.id : null;
}

/** The book an import of opened files shows afterwards: the only one it added or replaced. */
export function importedBook(result: AudiobookCommit): string | null {
  const done = [...result.added, ...result.replaced];
  return done.length === 1 && result.failed.length === 0 ? (done[0] ?? null) : null;
}
