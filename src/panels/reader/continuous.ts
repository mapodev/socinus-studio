/**
 * Continuous scroll of the Bible reader (FEATURES C6), pure window model. Read mode shows a bounded
 * window of chapters: the current one (the passage, with every reader feature) and at most its
 * previous and next chapter (across book boundaries, within the edition's books). Chapters outside
 * the window are dropped; the visible chapter becomes the current one as the user scrolls.
 *
 * Content protection: every chapter comes from the same command as chapter-by-chapter reading
 * (`reader_chapter`), once per stay in the window. A protected edition never loads ahead: a
 * neighbour loads only when the user reaches that edge of the text, i.e. exactly when reading on
 * chapter by chapter would load it. Free editions load the whole window at once.
 */
import { neighborChapter, type ChapterRef } from './navigate';

export type Books = readonly { book: number; chapterCount: number }[];
export type Edge = 'before' | 'after';

export const refKey = (r: ChapterRef): string => `${r.book}:${r.chapter}`;
export const sameRef = (a: ChapterRef | null, b: ChapterRef | null): boolean => a?.book === b?.book && a?.chapter === b?.chapter;

export interface ChapterWindowRefs {
  before: ChapterRef | null;
  center: ChapterRef;
  after: ChapterRef | null;
}

/** The window around `center`: its previous and next chapter, where the edition has them. */
export function windowOf(books: Books, center: ChapterRef): ChapterWindowRefs {
  return { before: neighborChapter(books, center, -1), center, after: neighborChapter(books, center, 1) };
}

/**
 * The chapters to have loaded now: the center; for a free edition its neighbours too; for a
 * protected one only the neighbours whose edge the user reached. `protectedText` null = the center
 * has not arrived yet (nothing else loads before it tells whether the edition is protected).
 */
export function wanted(books: Books, center: ChapterRef, protectedText: boolean | null, reached: ReadonlySet<Edge>): ChapterRef[] {
  const w = windowOf(books, center);
  const out: ChapterRef[] = [center];
  if (protectedText === null) return out;
  if (w.before && (!protectedText || reached.has('before'))) out.push(w.before);
  if (w.after && (!protectedText || reached.has('after'))) out.push(w.after);
  return out;
}

/**
 * The chapter window as a small state machine (no React): which chapters to fetch, which to keep,
 * what to draw. `T` is the loaded chapter (it tells whether the edition is protected).
 */
export class ChapterWindow<T extends { protected: boolean }> {
  private books: Books = [];
  private center: ChapterRef | null = null;
  private reached = new Set<Edge>();
  private cache = new Map<string, T>();
  private pending = new Set<string>();

  setBooks(books: Books): void {
    this.books = books;
  }

  getCenter(): ChapterRef | null {
    return this.center;
  }

  /** Moves the window; chapters that fall out of it are dropped, reached edges start afresh. */
  setCenter(c: ChapterRef): boolean {
    if (sameRef(this.center, c)) return false;
    this.center = { book: c.book, chapter: c.chapter };
    this.reached.clear();
    this.evict();
    return true;
  }

  private keys(): Set<string> {
    if (!this.center) return new Set();
    const w = windowOf(this.books, this.center);
    return new Set([w.before, w.center, w.after].flatMap((r) => (r ? [refKey(r)] : [])));
  }

  private evict(): void {
    const keep = this.keys();
    for (const k of [...this.cache.keys()]) if (!keep.has(k)) this.cache.delete(k);
  }

  /** The user reached an edge of the text; true when that may load a chapter. */
  reach(edge: Edge): boolean {
    if (this.reached.has(edge)) return false;
    this.reached.add(edge);
    return true;
  }

  /** A chapter already loaded elsewhere (the reader had it on screen): no second load. */
  seed(ref: ChapterRef, data: T): boolean {
    const k = refKey(ref);
    if (this.cache.has(k) || !this.keys().has(k)) return false;
    this.cache.set(k, data);
    return true;
  }

  get(ref: ChapterRef): T | undefined {
    return this.cache.get(refKey(ref));
  }

  /** Chapters to fetch now (marked as pending: each is asked for once). */
  take(): ChapterRef[] {
    if (!this.center) return [];
    const prot = this.cache.get(refKey(this.center))?.protected ?? null;
    const out = wanted(this.books, this.center, prot, this.reached).filter((r) => !this.cache.has(refKey(r)) && !this.pending.has(refKey(r)));
    for (const r of out) this.pending.add(refKey(r));
    return out;
  }

  /** A fetched chapter arrived; kept only while it is in the window. True when it changes the view. */
  receive(ref: ChapterRef, data: T): boolean {
    const k = refKey(ref);
    this.pending.delete(k);
    if (!this.keys().has(k)) return false;
    this.cache.set(k, data);
    return true;
  }

  /** A fetch failed: it may be asked for again later. */
  fail(ref: ChapterRef): void {
    this.pending.delete(refKey(ref));
  }

  /** The loaded chapters of the window, top to bottom. */
  sections(): { ref: ChapterRef; data: T }[] {
    if (!this.center) return [];
    const w = windowOf(this.books, this.center);
    return [w.before, w.center, w.after].flatMap((r) => {
      const d = r ? this.cache.get(refKey(r)) : undefined;
      return r && d ? [{ ref: r, data: d }] : [];
    });
  }
}

export interface SectionBox {
  key: string;
  top: number;
  bottom: number;
}

/**
 * The chapter at the reading line (`line`, same coordinates as the boxes): the section that holds
 * it, else the last one above it, else the first.
 */
export function chapterAtLine(sections: readonly SectionBox[], line: number): string | null {
  let last: string | null = null;
  for (const s of sections) {
    if (line >= s.top && line < s.bottom) return s.key;
    if (s.top <= line) last = s.key;
  }
  return last ?? sections[0]?.key ?? null;
}

/** Where the reading line sits in the view (a third down: the line the reader is on). */
export const READING_LINE = 1 / 3;

/** Edges of the text the view touches (scroll offsets in pixels). */
export function edgesReached(scrollTop: number, clientHeight: number, scrollHeight: number, slack = 2): Edge[] {
  const out: Edge[] = [];
  if (scrollTop <= slack) out.push('before');
  if (scrollTop + clientHeight >= scrollHeight - slack) out.push('after');
  return out;
}

export function parseKey(key: string): ChapterRef | null {
  const m = /^(\d+):(\d+)$/.exec(key);
  return m ? { book: Number(m[1]), chapter: Number(m[2]) } : null;
}
