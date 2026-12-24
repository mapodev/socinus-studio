/**
 * Navigation coupling of the split view (ADR 0012 point 6): the chapter of one edition in the numbering
 * of another. Uses the existing aligned parallel read (`reader_parallel`, the canon range of the
 * leader's chapter through `verse_map`), so no new command is needed: the follower's verses in that
 * range carry their own book and chapter. Examples: Luther Malachi 3 = KJV Malachi 3 (+ 4), KJV Psalm 10
 * = Septuagint Psalm 9, Hebrew Joel 4 = KJV Joel 3. Empty = the follower lacks the passage ("Not in
 * this edition").
 */
import { readerApi } from '../../../ipc/reader';
import type { ChapterRef } from '../navigate';

const CACHE_MAX = 400;
const cache = new Map<string, Promise<ChapterRef | null>>();

/** Loads the follower's verses of a chapter range (tests pass a fake). */
export type ParallelLoader = (versions: string[], book: number, chapter: number) => Promise<{ verses: { book: number; chapter: number; canonIds?: number[] }[] }[]>;

/**
 * The chapter of `to` that holds the start of chapter `book`/`chapter` of `from`, or null when `to` has
 * none of its verses. Same edition: unchanged. Answers are cached (they never change while the app runs);
 * a failed read rejects and is not cached.
 */
export function translateChapter(from: string, at: ChapterRef, to: string, load: ParallelLoader = readerApi.parallel): Promise<ChapterRef | null> {
  if (from === to) return Promise.resolve({ book: at.book, chapter: at.chapter });
  const key = `${from}|${to}|${at.book}|${at.chapter}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = load([from, to], at.book, at.chapter)
    .then((cols) => {
      const first = cols[1]?.verses[0];
      return first ? { book: first.book, chapter: first.chapter } : null;
    })
    .catch((e: unknown) => {
      // A failed read is not a missing passage: forget it (the next try asks again) and pass it on.
      cache.delete(key);
      throw e;
    });
  cache.set(key, p);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return p;
}

/**
 * The chapter of `to` that holds the verse with KJV canon id `key` (the split view's sync key), or null
 * when `to` lacks that verse. Read like `translateChapter`, from the KJV chapter of the key (canon ids
 * count in its numbering): KJV Joel 2:30 is Hebrew Joel 3:3. Cached the same way.
 */
export function chapterOfKey(to: string, key: number, load: ParallelLoader = readerApi.parallel): Promise<ChapterRef | null> {
  const book = Math.floor(key / 1_000_000);
  const chapter = Math.floor(key / 1000) % 1000;
  if (to === 'KJV') return Promise.resolve({ book, chapter });
  const id = `#${to}|${key}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const p = load(['KJV', to], book, chapter)
    .then((cols) => {
      const v = cols[1]?.verses.find((x) => x.canonIds?.includes(key));
      return v ? { book: v.book, chapter: v.chapter } : null;
    })
    .catch((e: unknown) => {
      cache.delete(id);
      throw e;
    });
  cache.set(id, p);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return p;
}

/** Test hook: forget every cached answer. */
export function clearTranslations(): void {
  cache.clear();
}
