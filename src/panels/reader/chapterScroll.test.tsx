// @vitest-environment happy-dom
/**
 * Reader scroll position across navigation: a new chapter opens at its top (it used to keep the
 * last chapter's offset and open in the middle or on the blank padding below a shorter chapter),
 * the focused verse is centred, and the user's own selection does not swallow the next jump.
 */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Passage } from '../../app/store';
import { useChapterScroll, type ChapterScrollOptions } from './useChapterScroll';

const scrolled: string[] = [];
let box: { scrollTop: number };

beforeEach(() => {
  scrolled.length = 0;
  box = { scrollTop: 0 };
  document.body.innerHTML = '';
  for (let v = 1; v <= 40; v += 1) {
    const el = document.createElement('div');
    el.id = `r1-v${v}`;
    document.body.appendChild(el);
  }
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    scrolled.push(this.id);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Props = Omit<ChapterScrollOptions, 'scrollRef'>;
const chapter = (book: number, ch: number) => ({ rows: { book, ch }, shown: { book, chapter: ch } });

function setup(initial: Props) {
  const scrollRef = { current: box as unknown as HTMLElement };
  return renderHook((p: Props) => useChapterScroll({ ...p, scrollRef }), { initialProps: initial });
}

describe('useChapterScroll', () => {
  it('opens a chapter reached without a verse at its top (next chapter, book, picker)', () => {
    const john3 = chapter(43, 3);
    const p3: Passage = { book: 43, chapter: 3 };
    const { rerender } = setup({ ...john3, mode: 'read', passage: p3, focusId: null });
    box.scrollTop = 4200; // read to the end of John 3
    // → : the passage moves first, the rows of John 4 arrive afterwards.
    const p4: Passage = { book: 43, chapter: 4 };
    rerender({ ...john3, mode: 'read', passage: p4, focusId: null });
    expect(box.scrollTop).toBe(4200);
    rerender({ ...chapter(43, 4), mode: 'read', passage: p4, focusId: null });
    expect(box.scrollTop).toBe(0);
    // Reloads of the same chapter (another edition, the UI language) keep the place.
    box.scrollTop = 900;
    rerender({ rows: { other: true }, shown: { book: 43, chapter: 4 }, mode: 'parallel', passage: p4, focusId: null });
    expect(box.scrollTop).toBe(900);
    expect(scrolled).toEqual([]);
  });

  it('centres the focused verse of a jump once its chapter is on screen', () => {
    const { rerender } = setup({ ...chapter(43, 3), mode: 'read', passage: { book: 43, chapter: 3 }, focusId: null });
    box.scrollTop = 3000;
    const rom = { book: 45, chapter: 5, verse: 8 };
    rerender({ ...chapter(43, 3), mode: 'read', passage: rom, focusId: null });
    rerender({ ...chapter(45, 5), mode: 'read', passage: rom, focusId: 'r1-v8' });
    expect(box.scrollTop).toBe(0);
    expect(scrolled).toEqual(['r1-v8']);
  });

  it('does not scroll to a verse the user selected on screen', () => {
    const rows = chapter(43, 3);
    const { result, rerender } = setup({ ...rows, mode: 'read', passage: { book: 43, chapter: 3, verse: 16 }, focusId: 'r1-v16' });
    scrolled.length = 0;
    const sel = { book: 43, chapter: 3, verse: 20 };
    result.current.keep(sel);
    rerender({ ...rows, mode: 'read', passage: sel, focusId: 'r1-v20' });
    expect(scrolled).toEqual([]);
  });

  it('a selection that leaves the passage unchanged does not swallow the next jump', () => {
    const rows = chapter(43, 3);
    const at16 = { book: 43, chapter: 3, verse: 16 };
    const { result, rerender } = setup({ ...rows, mode: 'read', passage: at16, focusId: 'r1-v16' });
    scrolled.length = 0;
    // Clicking verse 16 again (arrived from search): the passage stays John 3:16, nothing re-renders.
    result.current.keep(at16);
    // A later jump within the chapter must still scroll to its verse …
    rerender({ ...rows, mode: 'read', passage: { book: 43, chapter: 3, verse: 36 }, focusId: 'r1-v36' });
    expect(scrolled).toEqual(['r1-v36']);
    // … and so must a jump to the same verse number in another chapter.
    result.current.keep({ book: 43, chapter: 3, verse: 36 });
    const rom = { book: 45, chapter: 5, verse: 36 };
    rerender({ ...rows, mode: 'read', passage: rom, focusId: null });
    rerender({ ...chapter(45, 5), mode: 'read', passage: rom, focusId: 'r1-v36' });
    expect(scrolled).toEqual(['r1-v36', 'r1-v36']);
  });

  it('centres again when the rows change under a kept selection (another edition)', () => {
    const at16 = { book: 43, chapter: 3, verse: 16 };
    const { result, rerender } = setup({ ...chapter(43, 3), mode: 'read', passage: at16, focusId: 'r1-v16' });
    scrolled.length = 0;
    result.current.keep(at16);
    rerender({ rows: { edition: 'KJV' }, shown: { book: 43, chapter: 3 }, mode: 'read', passage: at16, focusId: 'r1-v16' });
    expect(scrolled).toEqual(['r1-v16']);
  });
});
