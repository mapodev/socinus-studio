/**
 * Verse-exact back/forward history of a Bible reader (#7, #8). Every jump to another chapter —
 * own buttons and picker, cross references, search hits, palette, bookmarks or another panel of
 * the link group — stores the place the reader leaves: the selected verse, else the jump target
 * while on screen (both focused and marked on return), else the row at the top of the view
 * (scrolled back to the top, not marked). Moves set with `{ history: false }` — verse steps,
 * read-aloud, back/forward or selections, also in another reader of the group — are no jumps.
 * Right-click, long press, ⌥-click or the menu key on ←/→ (and the ▾ button) list the recent
 * places. Navigation is never journaled for undo.
 */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent, type RefObject } from 'react';
import type { Passage } from '../../app/store';
import { isContextMenuKey, popupMenu } from '../../app/contextmenu/open';
import type { MenuNode } from '../../app/contextmenu/types';
import { goSteps, isPassage, placeOf, pushHistory, recentEntries, restoreHistory, samePassage as sameFull, samePlace, savedHistory, type History, type Place } from './history';

const LONG_PRESS_MS = 450;

/** Canon IDs of the rows on screen, top first, and whether the view is at the chapter start. */
function visibleRows(scroller: HTMLElement | null): { canons: number[]; atStart: boolean } | null {
  if (!scroller) return null;
  const box = scroller.getBoundingClientRect();
  if (box.height === 0) return null;
  const rows = [...scroller.querySelectorAll<HTMLElement>('[data-canon]')];
  const canons: number[] = [];
  let first = -1;
  rows.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    if (r.bottom <= box.top + 4 || r.top >= box.bottom - 4) return;
    if (first < 0) first = i;
    canons.push(Number(el.dataset.canon));
  });
  return canons.length === 0 ? null : { canons, atStart: first === 0 };
}

export interface ReaderHistoryOptions {
  passage: Passage;
  /** History saved in the panel parameters (session layout, other window). */
  saved: unknown;
  save: (h: History<Place>) => void;
  /** Shows a passage (`record` false: without history entries, also in the other readers of the group). */
  apply: (p: Passage, record: boolean) => void;
  /** The passage was set without a history entry by another panel of the link group. */
  isQuiet: (p: Passage) => boolean;
  scrollRef: RefObject<HTMLElement | null>;
  /** Selected verses (canon IDs). */
  selection: ReadonlySet<number>;
  /** Menu label of a place, e.g. "Johannes 3,16". */
  label: (p: Place) => string;
}

export function useReaderHistory({ passage, saved, save, apply, isQuiet, scrollRef, selection, label }: ReaderHistoryOptions) {
  const [history, setHistory] = useState<History<Place>>(() => restoreHistory(saved, isPassage));
  // Handlers (also menu entries run later) read the newest history.
  const historyRef = useRef(history);
  historyRef.current = history;

  const historySaved = useRef(history);
  const saveHistory = useEffectEvent((h: History<Place>) => save(savedHistory(h)));
  useEffect(() => {
    if (historySaved.current === history) return;
    historySaved.current = history;
    saveHistory(history);
  }, [history]);

  const latest = useRef({ selection, passage });
  latest.current = { selection, passage };

  /** The place `p` with where the user is (call while `p`'s chapter is still rendered). */
  const position = (p: Passage): Place => {
    const sel = latest.current.selection;
    return placeOf(p, sel.size > 0 ? Math.min(...sel) : null, visibleRows(scrollRef.current));
  };

  // Record when the passage changes. A layout effect: the rows and the scroll position of the
  // chapter being left are still on screen (the new chapter loads afterwards).
  const shown = useRef(passage);
  /** Set by `expect`: true = own jump (record even within the chapter), false = do not record. */
  const pending = useRef<boolean | null>(null);
  const onPassage = useEffectEvent(() => {
    const prev = shown.current;
    shown.current = passage;
    const record = pending.current;
    pending.current = null;
    if (sameFull(prev, passage) || record === false) return;
    if (record === null) {
      // From outside: verse moves (a click in another panel) and quiet moves are no jumps.
      if (prev.book === passage.book && prev.chapter === passage.chapter) return;
      if (isQuiet(passage)) return;
    }
    const entry = position(prev);
    setHistory((h) => pushHistory(h, entry, samePlace));
  });
  useLayoutEffect(() => onPassage(), [passage.book, passage.chapter, passage.verse, passage.verseTo]);

  /** Announces an own navigation to `p` (record = a jump the user may want to return from). */
  const expect = useCallback((p: Passage, record: boolean) => {
    if (!sameFull(latest.current.passage, p)) pending.current = record;
  }, []);

  // A place kept as its top row: scrolled to the top of the view once its chapter is rendered.
  const pendingTop = useRef<Place | null>(null);
  const scrollToTop = () => {
    const t = pendingTop.current;
    if (!t?.top) return;
    const cur = latest.current.passage;
    if (cur.book !== t.book || cur.chapter !== t.chapter) {
      pendingTop.current = null;
      return;
    }
    const scroller = scrollRef.current;
    const el = scroller?.querySelector(`[data-canon="${t.top}"]`);
    if (!scroller || !el) return;
    pendingTop.current = null;
    // Only the reader scrolls (scrollIntoView would also move the panel and dock containers).
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  };
  // Every render: the awaited chapter may have arrived.
  useEffect(scrollToTop);

  const travel = (steps: number) => {
    const r = goSteps(historyRef.current, position(latest.current.passage), steps);
    if (!r) return;
    setHistory(r.history);
    const { book, chapter, verse, top } = r.value;
    const p: Passage = verse ? { book, chapter, verse } : { book, chapter };
    pendingTop.current = top ? r.value : null;
    const stays = sameFull(latest.current.passage, p);
    expect(p, false);
    apply(p, false);
    // Same passage (no re-render follows): scroll within the chapter on screen now.
    if (stays) scrollToTop();
  };
  const back = () => travel(-1);
  const forward = () => travel(1);

  /** Menu of recent places (`dir` = only the back or forward side), at a point or below a button. */
  const openMenu = (at: { x: number; y: number; keyboard?: boolean }, dir?: 'back' | 'forward') => {
    const entries = recentEntries(historyRef.current, position(latest.current.passage), dir);
    if (entries.length === 0 || (entries.length === 1 && entries[0]!.steps === 0)) return;
    const nodes: MenuNode[] = entries.map((e) => ({
      type: 'item',
      id: `recent.${e.steps}`,
      label: label(e.value),
      enabled: e.steps !== 0,
      checked: e.steps === 0 ? true : undefined,
      run: () => travel(e.steps),
    }));
    void popupMenu(nodes, (n) => void n.run?.(), at);
  };

  // Long press opens the menu instead of stepping (touch screens, trackpads without right-click).
  const press = useRef<{ timer: number; opened: boolean } | null>(null);
  const stopTimer = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  const dropPress = () => {
    stopTimer();
    press.current = null;
  };
  const endLater = () => {
    stopTimer();
    const p = press.current;
    window.setTimeout(() => {
      if (press.current === p) press.current = null;
    }, 0);
  };
  useEffect(() => stopTimer, []);
  /** Below the button; `keyboard` places the native menu there too (else it opens at the pointer). */
  const below = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 4, keyboard: true };
  };

  /** Props of the ← / → buttons: click steps, ⌥-click / right-click / long press / menu key list. */
  const buttonProps = (dir: 'back' | 'forward') => ({
    'aria-haspopup': 'menu' as const,
    onClick: (e: ReactMouseEvent<HTMLButtonElement>) => {
      // The click that ends a long press (not a keyboard click) only closes the gesture.
      if (e.detail !== 0 && press.current?.opened) {
        press.current = null;
        return;
      }
      if (e.altKey) openMenu(below(e.currentTarget), dir);
      else travel(dir === 'back' ? -1 : 1);
    },
    onContextMenu: (e: ReactMouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      // Touch web views also send a contextmenu event for the long press: one menu only.
      if (press.current?.opened) return;
      stopTimer();
      openMenu({ x: e.clientX, y: e.clientY }, dir);
    },
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      // Every press starts fresh (a long press whose pointerup landed in the menu left `opened`).
      dropPress();
      if (e.button !== 0) return;
      const el = e.currentTarget;
      const p = { timer: 0, opened: false };
      p.timer = window.setTimeout(() => {
        p.opened = true;
        openMenu(below(el), dir);
      }, LONG_PRESS_MS);
      press.current = p;
    },
    // After the click that ends the gesture (it still sees `opened`), the press is over.
    onPointerUp: endLater,
    onPointerLeave: dropPress,
    onPointerCancel: endLater,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (!isContextMenuKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      openMenu(below(e.currentTarget), dir);
    },
  });

  /** The ▾ button: both sides around the current place. */
  const openRecent = (e: ReactMouseEvent<HTMLButtonElement>) => openMenu(below(e.currentTarget));

  return { history, expect, back, forward, buttonProps, openRecent };
}
