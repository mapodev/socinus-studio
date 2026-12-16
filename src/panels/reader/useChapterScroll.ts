/**
 * Scroll position of the reader across navigation. The scroll box is one element for every
 * chapter, so without care a new chapter kept the previous chapter's offset: it opened in the
 * middle, or — after a longer chapter — on the blank padding below a shorter one.
 *
 * - A chapter shown anew starts at its top. This runs as a layout effect, before the history's
 *   top-row restore (`useReaderHistory`, a passive effect), which then scrolls on from there.
 * - The focused passage is centred when it or the rows change, except right after the user's own
 *   selection (`keep`): the verse clicked is on screen already. `keep` names the passage it is
 *   for, so a selection that does not change the passage cannot swallow the next jump's scroll.
 */
import { useCallback, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Passage } from '../../app/store';
import { samePassage } from './history';

export interface ChapterScrollOptions {
  scrollRef: RefObject<HTMLElement | null>;
  /** Book and chapter of the rows on screen (set together with them). */
  shown: { book: number; chapter: number } | null;
  /** The rows on screen (chapter data or parallel columns); a new value is a new render. */
  rows: unknown;
  mode: string;
  passage: Passage;
  /** Element id of the first focused row, or null when the rows on screen hold none. */
  focusId: string | null;
  /**
   * Continuous scroll: the scroll offset of the chapter's top among the chapters on screen, or
   * null to stay where the view is (the user scrolled into the chapter). Default: 0.
   */
  chapterTop?: () => number | null;
}

export function useChapterScroll({ scrollRef, shown, rows, mode, passage, focusId, chapterTop }: ChapterScrollOptions) {
  /** The chapter last scrolled to its top. */
  const topOf = useRef<string | null>(null);
  /** Set by `keep`: no centring for this passage while these rows are on screen. */
  const kept = useRef<{ passage: Passage; rows: unknown } | null>(null);
  const latest = useRef({ rows, focusId });
  latest.current = { rows, focusId };

  const key = shown ? `${shown.book}:${shown.chapter}` : null;
  const onShown = useEffectEvent(() => {
    if (key !== null && key !== topOf.current) {
      topOf.current = key;
      kept.current = null;
      const top = chapterTop ? chapterTop() : 0;
      if (scrollRef.current && top != null) scrollRef.current.scrollTop = top;
    }
    const k = kept.current;
    kept.current = null;
    if (k && k.rows === rows && samePassage(k.passage, passage)) return;
    if (passage.verse == null || !focusId) return;
    document.getElementById(focusId)?.scrollIntoView({ block: 'center' });
  });
  // Runs on these changes only (not when just the focused row's id changes).
  useLayoutEffect(() => onShown(), [key, rows, mode, passage.book, passage.chapter, passage.verse, passage.verseTo]);

  /** The user selected `p` on screen: do not scroll to it. */
  const keep = useCallback((p: Passage) => {
    kept.current = { passage: p, rows: latest.current.rows };
  }, []);
  return { keep };
}
