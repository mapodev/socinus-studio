/**
 * Last-read place per book (FEATURES L36): the reader records the topmost visible verse while
 * reading; the passage grid and the scrollbar strip show it as "last read" mark. Kept locally
 * (it is a reading position, not user content that needs a backup).
 */

export interface Spot {
  chapter: number;
  verse: number;
  at: number;
}

/** book → last spot */
export type Spots = Record<number, Spot>;

const KEY = 'sozzini.lastRead';

export function loadSpots(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): Spots {
  try {
    const raw = storage?.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Spots) : {};
  } catch {
    return {};
  }
}

/** The spots with `book` set to chapter/verse; unchanged object if nothing changed. */
export function withSpot(spots: Spots, book: number, chapter: number, verse: number, now: number): Spots {
  const cur = spots[book];
  if (cur && cur.chapter === chapter && cur.verse === verse) return spots;
  return { ...spots, [book]: { chapter, verse, at: now } };
}

export function recordSpot(book: number, chapter: number, verse: number, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage): void {
  if (!storage || verse < 1) return;
  const spots = loadSpots(storage);
  const next = withSpot(spots, book, chapter, verse, Date.now());
  if (next !== spots) storage.setItem(KEY, JSON.stringify(next));
}

/** Chapters of a book with favourites ("book:chapter" keys of bookmark anchors). */
export function favouriteChapters(anchors: readonly { canonFrom: number; canonTo: number }[]): Set<string> {
  const out = new Set<string>();
  for (const a of anchors) {
    const book = Math.floor(a.canonFrom / 1_000_000);
    const from = Math.floor((a.canonFrom % 1_000_000) / 1000);
    const to = Math.min(from + 150, Math.floor((a.canonTo % 1_000_000) / 1000));
    for (let c = from; c <= Math.max(from, to); c += 1) out.add(`${book}:${c}`);
  }
  return out;
}
