// @vitest-environment happy-dom
/**
 * Reader navigation (#7, #8): verse-exact history, quiet moves of linked readers, the
 * recent-places menu and verse stepping over chapter and book edges.
 */
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLinks, type Passage } from '../../app/store';
import { closeHtmlMenu } from '../../app/contextmenu/HtmlMenu';
import { emptyHistory, goSteps, isPassage, placeOf, pushHistory, recentEntries, restoreHistory, samePassage, samePlace, type Place } from './history';
import { edgeLoaded, neighborChapter, stepVerse } from './navigate';
import { useReaderHistory } from './useReaderHistory';

afterEach(() => {
  act(() => closeHtmlMenu());
  cleanup();
});

describe('history entries with verses', () => {
  it('does not stack the same place twice', () => {
    let h = pushHistory(emptyHistory<Place>(), { book: 43, chapter: 3, verse: 16 }, samePlace);
    h = pushHistory(h, { book: 43, chapter: 3, verse: 16 }, samePlace);
    expect(h.past).toHaveLength(1);
    h = pushHistory(h, { book: 43, chapter: 3, verse: 17 }, samePlace);
    h = pushHistory(h, { book: 43, chapter: 3, top: 43_003_020 }, samePlace);
    expect(h.past).toHaveLength(3);
  });

  it('keeps saved entries without a verse and drops damaged ones', () => {
    const h = restoreHistory(
      { past: [{ book: 1, chapter: 1 }, { book: 43, chapter: 3, verse: 16 }, { book: 43, chapter: 3, top: 43_003_005 }, { bad: 1 }, { book: 2, chapter: 1, verse: 1.5 }, { book: 2, chapter: 1, top: -3 }], future: [] },
      isPassage,
    );
    expect(h.past).toEqual([{ book: 1, chapter: 1 }, { book: 43, chapter: 3, verse: 16 }, { book: 43, chapter: 3, top: 43_003_005 }]);
  });

  it('keeps the selected verse, else the jump target on screen, else the top row', () => {
    const john3 = { book: 43, chapter: 3, verse: 16 };
    const rows = (from: number, to: number, atStart = false) => ({ canons: Array.from({ length: to - from + 1 }, (_, i) => 43_003_000 + from + i), atStart });
    expect(placeOf(john3, 43_003_020, rows(10, 30))).toEqual({ book: 43, chapter: 3, verse: 20 });
    expect(placeOf(john3, null, rows(10, 30))).toEqual({ book: 43, chapter: 3, verse: 16 });
    // Scrolled away from the jump target: the top row, restored at the top and not marked.
    expect(placeOf(john3, null, rows(25, 36))).toEqual({ book: 43, chapter: 3, top: 43_003_025 });
    expect(placeOf({ book: 43, chapter: 3 }, null, rows(1, 12, true))).toEqual({ book: 43, chapter: 3 });
    expect(placeOf(john3, null, null)).toEqual(john3);
    // Luther's Joel 3 carries the canon IDs of Joel 2:28–32: rows are kept as rendered, also a selected one.
    expect(placeOf({ book: 29, chapter: 3 }, null, { canons: [29_002_030, 29_002_031], atStart: false })).toEqual({ book: 29, chapter: 3, top: 29_002_030 });
    expect(placeOf({ book: 29, chapter: 3 }, 29_002_028, null)).toEqual({ book: 29, chapter: 3, top: 29_002_028 });
  });

  it('jumps several steps at once', () => {
    let h = emptyHistory<number>();
    for (const n of [1, 2, 3]) h = pushHistory(h, n);
    const r = goSteps(h, 4, -3)!;
    expect(r.value).toBe(1);
    expect(r.history).toEqual({ past: [], future: [2, 3, 4] });
    const f = goSteps(r.history, 1, 2)!;
    expect(f.value).toBe(3);
    expect(f.history).toEqual({ past: [1, 2], future: [4] });
    expect(goSteps(h, 4, -4)).toBeNull();
    expect(goSteps(h, 4, 0)).toBeNull();
  });

  it('lists recent places around the current one', () => {
    const h = { past: [1, 2, 3], future: [5, 6] };
    expect(recentEntries(h, 4).map((e) => [e.value, e.steps])).toEqual([[6, 2], [5, 1], [4, 0], [3, -1], [2, -2], [1, -3]]);
    expect(recentEntries(h, 4, 'back').map((e) => e.steps)).toEqual([-1, -2, -3]);
    expect(recentEntries(h, 4, 'forward').map((e) => e.value)).toEqual([5, 6]);
    const long = { past: Array.from({ length: 40 }, (_, i) => i), future: [] };
    expect(recentEntries(long, 99)).toHaveLength(15);
  });
});

describe('verse stepping', () => {
  const books = [
    { book: 40, chapterCount: 28 },
    { book: 41, chapterCount: 16 },
  ];

  it('steps chapters over book edges', () => {
    expect(neighborChapter(books, { book: 40, chapter: 28 }, 1)).toEqual({ book: 41, chapter: 1 });
    expect(neighborChapter(books, { book: 41, chapter: 1 }, -1)).toEqual({ book: 40, chapter: 28 });
    expect(neighborChapter(books, { book: 41, chapter: 5 }, 1)).toEqual({ book: 41, chapter: 6 });
    expect(neighborChapter(books, { book: 41, chapter: 16 }, 1)).toBeNull();
    expect(neighborChapter(books, { book: 40, chapter: 1 }, -1)).toBeNull();
  });

  it('moves within the chapter, over its edges and past empty chapters', () => {
    expect(stepVerse(10, 4, 1)).toEqual({ kind: 'verse', index: 5 });
    expect(stepVerse(10, 9, 1)).toEqual({ kind: 'chapter', delta: 1 });
    expect(stepVerse(10, 0, -1)).toEqual({ kind: 'chapter', delta: -1 });
    expect(stepVerse(10, -1, 1)).toEqual({ kind: 'verse', index: 0 });
    expect(stepVerse(0, -1, 1)).toEqual({ kind: 'chapter', delta: 1 });
  });

  it('knows the neighbouring chapter is loaded by the chapter the rows were loaded for', () => {
    // Luther 1912: Joel 3 carries the canon IDs of Joel 2:28–32; what counts is the loaded chapter.
    expect(edgeLoaded({ book: 29, chapter: 3 }, { book: 29, chapter: 3 })).toBe(true);
    expect(edgeLoaded({ book: 29, chapter: 3 }, { book: 29, chapter: 4 })).toBe(false);
    expect(edgeLoaded({ book: 29, chapter: 4 }, null)).toBe(false);
  });
});

describe('useReaderHistory', () => {
  function setup(start: Passage, isQuiet: (p: Passage) => boolean = () => false) {
    const apply = vi.fn();
    const save = vi.fn();
    const scrollRef = createRef<HTMLElement>();
    const hook = renderHook(
      ({ passage, selection }: { passage: Passage; selection: Set<number> }) =>
        useReaderHistory({ passage, saved: undefined, save, apply, isQuiet, scrollRef, selection, label: (p) => `${p.book} ${p.chapter}${p.verse ? `,${p.verse}` : ''}` }),
      { initialProps: { passage: start, selection: new Set<number>() } },
    );
    return { apply, hook };
  }

  it('records the place left with the selected verse, also for jumps from other panels', () => {
    const { hook, apply } = setup({ book: 43, chapter: 3 });
    // The user selected John 3:16, then a search hit (another panel) moves the group to Rom 5.
    hook.rerender({ passage: { book: 43, chapter: 3, verse: 16 }, selection: new Set([43_003_016]) });
    hook.rerender({ passage: { book: 45, chapter: 5, verse: 8 }, selection: new Set([43_003_016]) });
    expect(hook.result.current.history.past).toEqual([{ book: 43, chapter: 3, verse: 16 }]);
    // The reader clears the selection of the chapter it left.
    hook.rerender({ passage: { book: 45, chapter: 5, verse: 8 }, selection: new Set() });
    // Back returns to the verse without a new entry and keeps Rom 5:8 for Forward.
    act(() => hook.result.current.back());
    expect(apply).toHaveBeenLastCalledWith({ book: 43, chapter: 3, verse: 16 }, false);
    hook.rerender({ passage: { book: 43, chapter: 3, verse: 16 }, selection: new Set() });
    expect(hook.result.current.history).toEqual({ past: [], future: [{ book: 45, chapter: 5, verse: 8 }] });
  });

  it('does not record verse moves within the chapter from outside, but own jumps', () => {
    const { hook } = setup({ book: 43, chapter: 3, verse: 1 });
    hook.rerender({ passage: { book: 43, chapter: 3, verse: 5 }, selection: new Set() });
    expect(hook.result.current.history.past).toEqual([]);
    act(() => hook.result.current.expect({ book: 43, chapter: 3, verse: 30 }, true));
    hook.rerender({ passage: { book: 43, chapter: 3, verse: 30 }, selection: new Set() });
    expect(hook.result.current.history.past).toEqual([{ book: 43, chapter: 3, verse: 5 }]);
    act(() => hook.result.current.expect({ book: 44, chapter: 1 }, false));
    hook.rerender({ passage: { book: 44, chapter: 1 }, selection: new Set() });
    expect(hook.result.current.history.past).toHaveLength(1);
  });

  it('linked readers do not record quiet moves of a neighbour and keep their forward list', () => {
    useLinks.setState({ passage: { ...useLinks.getState().passage, A: { book: 43, chapter: 3 } }, quiet: { A: null, B: null, C: null } });
    const isQuiet = (p: Passage) => {
      const q = useLinks.getState().quiet.A;
      return q != null && samePassage(q, p);
    };
    const { hook } = setup({ book: 43, chapter: 3 }, isQuiet);
    // A jump in the group (palette) is recorded …
    act(() => useLinks.getState().setPassage('A', { book: 45, chapter: 5 }));
    hook.rerender({ passage: useLinks.getState().passage.A, selection: new Set() });
    act(() => hook.result.current.back());
    act(() => useLinks.getState().setPassage('A', { book: 43, chapter: 3 }, { history: false }));
    hook.rerender({ passage: useLinks.getState().passage.A, selection: new Set() });
    expect(hook.result.current.history).toEqual({ past: [], future: [{ book: 45, chapter: 5 }] });
    // … the neighbour's verse step into the next chapter, read-aloud or its back/forward are not.
    act(() => useLinks.getState().setPassage('A', { book: 43, chapter: 4 }, { history: false }));
    hook.rerender({ passage: useLinks.getState().passage.A, selection: new Set() });
    expect(hook.result.current.history).toEqual({ past: [], future: [{ book: 45, chapter: 5 }] });
    // The next normal jump clears the quiet mark and is recorded again.
    act(() => useLinks.getState().setPassage('A', { book: 1, chapter: 1 }));
    expect(useLinks.getState().quiet.A).toBeNull();
    hook.rerender({ passage: useLinks.getState().passage.A, selection: new Set() });
    expect(hook.result.current.history.past).toEqual([{ book: 43, chapter: 4 }]);
  });

  it('a long press opens the menu; a later right-click still works', () => {
    vi.useFakeTimers();
    try {
      const { hook } = setup({ book: 1, chapter: 1 });
      hook.rerender({ passage: { book: 2, chapter: 1 }, selection: new Set() });
      const { getByRole } = render(<button type="button" {...hook.result.current.buttonProps('back')}>back</button>);
      const btn = getByRole('button');
      const menuItems = () => document.querySelectorAll('[role="menuitem"]').length;
      act(() => {
        btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        vi.advanceTimersByTime(500);
      });
      expect(menuItems()).toBe(1);
      // The pointer is released inside the menu (no pointerup on the button); the menu closes.
      act(() => closeHtmlMenu());
      act(() => {
        btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
        btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
      });
      expect(menuItems()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the recent places as a menu on right-click and jumps there', () => {
    const { hook, apply } = setup({ book: 1, chapter: 1 });
    for (const p of [{ book: 2, chapter: 1 }, { book: 3, chapter: 1 }, { book: 4, chapter: 1 }]) hook.rerender({ passage: p, selection: new Set() });
    const props = hook.result.current.buttonProps('back');
    const { getByRole } = render(<button type="button" {...props}>back</button>);
    expect(getByRole('button').getAttribute('aria-haspopup')).toBe('menu');
    act(() => {
      getByRole('button').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
    });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items).toEqual(['3 1', '2 1', '1 1']);
    act(() => document.querySelectorAll<HTMLElement>('[role="menuitem"]')[1]!.click());
    expect(apply).toHaveBeenLastCalledWith({ book: 2, chapter: 1 }, false);
  });
});
