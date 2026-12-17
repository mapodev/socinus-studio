/**
 * Continuous scroll of the Bible reader (FEATURES C6): the chapter window (`continuous.ts`) in a
 * reader. Loads through `readerApi.chapter` like chapter-by-chapter reading, keeps the scroll
 * position steady when chapters are added or dropped above the view, and reports which chapter is
 * at the reading line and which edge of the text the user reached.
 */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react';
import { readerApi, type ChapterData } from '../../ipc/reader';
import type { UiLang } from '../../app/i18n';
import { ChapterWindow, READING_LINE, chapterAtLine, edgesReached, parseKey, refKey, sameRef, windowOf, type Books, type Edge } from './continuous';
import type { ChapterRef } from './navigate';

export interface ContinuousOptions {
  enabled: boolean;
  version: string;
  lang: UiLang;
  books: Books;
  center: ChapterRef;
  /** The center chapter as the reader loaded it already (no second load), else null. */
  have: ChapterData | null;
  scrollRef: RefObject<HTMLElement | null>;
  onError: (e: unknown) => void;
  /** The chapter at the reading line changed by scrolling. */
  onVisible: (r: ChapterRef) => void;
  /** Loads a chapter (tests pass a fake). */
  load?: (version: string, book: number, chapter: number, lang: UiLang) => Promise<ChapterData>;
}

/** Attribute naming a chapter section (`book:chapter`). */
export const SECTION_ATTR = 'data-cs';

export function useContinuous({ enabled, version, lang, books, center, have, scrollRef, onError, onVisible, load = readerApi.chapter }: ContinuousOptions) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  // A new window for every edition and language: their chapters differ.
  const winKey = enabled ? `${version}|${lang}` : null;
  const win = useMemo(() => (winKey == null ? null : new ChapterWindow<ChapterData>()), [winKey]);
  if (win) {
    win.setBooks(books);
    win.setCenter(center);
    if (have) win.seed(center, have);
  }
  const latest = useRef({ onError, onVisible, load, version, lang });
  latest.current = { onError, onVisible, load, version, lang };

  const fetchNow = useCallback(() => {
    if (!win) return;
    for (const ref of win.take()) {
      const { load: ld, version: v, lang: l } = latest.current;
      ld(v, ref.book, ref.chapter, l)
        .then((d) => {
          if (win.receive(ref, d)) bump();
        })
        .catch((e: unknown) => {
          win.fail(ref);
          if (refKey(ref) === refKey(win.getCenter() ?? ref)) latest.current.onError(e);
        });
    }
  }, [win]);
  // After every render: the center or the books may have changed what the window wants.
  useEffect(fetchNow);

  const reach = useCallback(
    (edge: Edge) => {
      if (win?.reach(edge)) fetchNow();
    },
    [win, fetchNow],
  );

  const sections = win ? win.sections() : [];
  const signature = sections.map((s) => refKey(s.ref)).join(',');

  // Scroll anchoring: the section at the reading line keeps its place when sections come and go.
  const anchor = useRef<{ key: string; offset: number } | null>(null);
  const sectionBoxes = () => {
    const sc = scrollRef.current;
    if (!sc) return null;
    const top = sc.getBoundingClientRect().top;
    const els = [...sc.querySelectorAll<HTMLElement>(`[${SECTION_ATTR}]`)];
    return { sc, top, boxes: els.map((el) => { const r = el.getBoundingClientRect(); return { key: el.getAttribute(SECTION_ATTR)!, top: r.top - top, bottom: r.bottom - top, el }; }) };
  };
  const capture = () => {
    const s = sectionBoxes();
    if (!s || s.boxes.length === 0) return;
    const key = chapterAtLine(s.boxes, s.sc.clientHeight * READING_LINE);
    const box = s.boxes.find((b) => b.key === key);
    anchor.current = box ? { key: box.key, offset: box.top } : null;
  };
  const onSections = useEffectEvent(() => {
    const a = anchor.current;
    const s = sectionBoxes();
    if (a && s) {
      const box = s.boxes.find((b) => b.key === a.key);
      if (box && box.top !== a.offset) s.sc.scrollTop += box.top - a.offset;
    }
    capture();
  });
  // Only when the drawn sections change.
  useLayoutEffect(() => onSections(), [signature]);

  /** Scroll handler: keeps the anchor, follows the visible chapter, notes reached edges. */
  const onScroll = () => {
    if (!win) return;
    capture();
    const s = sectionBoxes();
    if (!s) return;
    const key = chapterAtLine(s.boxes, s.sc.clientHeight * READING_LINE);
    const ref = key ? parseKey(key) : null;
    const c = win.getCenter();
    if (ref && c && refKey(ref) !== refKey(c)) latest.current.onVisible(ref);
    for (const e of edgesReached(s.sc.scrollTop, s.sc.clientHeight, s.sc.scrollHeight)) reach(e);
  };
  /** Wheel at an edge that cannot scroll further (a short chapter, the very top). */
  const onWheel = (dy: number) => {
    const sc = scrollRef.current;
    if (!win || !sc || dy === 0) return;
    const at = edgesReached(sc.scrollTop, sc.clientHeight, sc.scrollHeight);
    if (dy < 0 && at.includes('before')) reach('before');
    if (dy > 0 && at.includes('after')) reach('after');
  };

  /** The scroll offset of a chapter's section (its top at the top of the view), or null. */
  const topOf = (r: ChapterRef): number | null => {
    const s = sectionBoxes();
    const box = s?.boxes.find((b) => b.key === refKey(r));
    return s && box ? s.sc.scrollTop + box.top : null;
  };

  // Neighbours are drawn only around a loaded center.
  const hasCenter = sections.some((s) => sameRef(s.ref, center));
  const w = windowOf(books, center);
  const before = (hasCenter && sections.find((s) => sameRef(s.ref, w.before))) || null;
  const after = (hasCenter && sections.find((s) => sameRef(s.ref, w.after))) || null;
  return {
    active: win != null,
    cached: (r: ChapterRef) => win?.get(r) ?? null,
    before,
    after,
    onScroll,
    onWheel,
    topOf,
    reach,
  };
}
