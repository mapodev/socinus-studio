/** Chapter and verse stepping of the Bible reader (pure, so the boundaries are unit-tested). */

export interface ChapterRef {
  book: number;
  chapter: number;
}

/** The chapter `delta` (±1) away, across book boundaries; null before the first / after the last. */
export function neighborChapter(books: readonly { book: number; chapterCount: number }[], at: ChapterRef, delta: 1 | -1): ChapterRef | null {
  const idx = books.findIndex((b) => b.book === at.book);
  const cur = books[idx];
  if (!cur) return null;
  const ch = at.chapter + delta;
  if (ch < 1) {
    const prev = books[idx - 1];
    return prev ? { book: prev.book, chapter: prev.chapterCount } : null;
  }
  if (ch > cur.chapterCount) {
    const next = books[idx + 1];
    return next ? { book: next.book, chapter: 1 } : null;
  }
  return { book: cur.book, chapter: ch };
}

/**
 * Where ↑/↓ moves the selected verse: another verse of the chapter (`index` into its verse list),
 * or over the edge into the previous chapter (its last verse) / the next chapter (its first verse).
 * `current` = index of the selected verse, -1 when none is selected (then the first verse).
 */
export type VerseStep = { kind: 'verse'; index: number } | { kind: 'chapter'; delta: 1 | -1 };

export function stepVerse(count: number, current: number, delta: 1 | -1): VerseStep {
  // An empty chapter (not in this edition) is passed over.
  if (count === 0) return { kind: 'chapter', delta };
  if (current < 0) return { kind: 'verse', index: 0 };
  const next = current + delta;
  if (next < 0 || next >= count) return { kind: 'chapter', delta };
  return { kind: 'verse', index: next };
}

/**
 * Whether the chapter a verse step went to is on screen. `shown` = book and chapter the displayed
 * rows were loaded for (the edition's own numbering, like the passage), recorded with the load:
 * neither canon IDs (Luther's Joel 3 = canonical Joel 2:28–32) nor the rows of an empty chapter
 * can tell.
 */
export function edgeLoaded(edge: ChapterRef, shown: ChapterRef | null): boolean {
  return shown != null && shown.book === edge.book && shown.chapter === edge.chapter;
}
