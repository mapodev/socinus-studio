/**
 * Continuous scroll window model (FEATURES C6): which chapters load and unload, book boundaries,
 * the chapter at the reading line, and — for protected editions — exactly the chapter loads of
 * chapter-by-chapter reading.
 */
import { describe, expect, it } from 'vitest';
import { ChapterWindow, chapterAtLine, edgesReached, parseKey, refKey, wanted, windowOf, type Edge } from './continuous';
import { neighborChapter, type ChapterRef } from './navigate';

// Malachi (4 chapters), Matthew (28), Mark (16): a testament boundary; Genesis first, Revelation last.
const BOOKS = [
  { book: 1, chapterCount: 50 },
  { book: 39, chapterCount: 4 },
  { book: 40, chapterCount: 28 },
  { book: 41, chapterCount: 16 },
  { book: 66, chapterCount: 22 },
];
const r = (book: number, chapter: number): ChapterRef => ({ book, chapter });
const none = new Set<Edge>();

interface Ch {
  protected: boolean;
  id: string;
}

/** A window with a counting loader: every `take` is one `reader_chapter` call (one guard read). */
function harness(protectedText: boolean) {
  const win = new ChapterWindow<Ch>();
  win.setBooks(BOOKS);
  const loads: string[] = [];
  const pump = () => {
    // Loads answer at once; an answer may make the window want more (free editions).
    for (let i = 0; i < 10; i += 1) {
      const todo = win.take();
      if (todo.length === 0) return;
      for (const ref of todo) {
        loads.push(refKey(ref));
        win.receive(ref, { protected: protectedText, id: refKey(ref) });
      }
    }
  };
  return { win, loads, pump };
}

describe('windowOf / wanted', () => {
  it('is the chapter with its previous and next one, across book boundaries', () => {
    expect(windowOf(BOOKS, r(40, 5))).toEqual({ before: r(40, 4), center: r(40, 5), after: r(40, 6) });
    expect(windowOf(BOOKS, r(39, 4))).toEqual({ before: r(39, 3), center: r(39, 4), after: r(40, 1) });
    expect(windowOf(BOOKS, r(40, 1))).toEqual({ before: r(39, 4), center: r(40, 1), after: r(40, 2) });
  });

  it('stops at the first and the last chapter of the edition', () => {
    expect(windowOf(BOOKS, r(1, 1)).before).toBeNull();
    expect(windowOf(BOOKS, r(66, 22)).after).toBeNull();
    expect(windowOf([], r(40, 1))).toEqual({ before: null, center: r(40, 1), after: null });
  });

  it('loads only the center until it tells whether the edition is protected', () => {
    expect(wanted(BOOKS, r(40, 5), null, new Set(['before', 'after']))).toEqual([r(40, 5)]);
  });

  it('loads the whole window of a free edition and only reached edges of a protected one', () => {
    expect(wanted(BOOKS, r(40, 5), false, none)).toEqual([r(40, 5), r(40, 4), r(40, 6)]);
    expect(wanted(BOOKS, r(40, 5), true, none)).toEqual([r(40, 5)]);
    expect(wanted(BOOKS, r(40, 5), true, new Set<Edge>(['after']))).toEqual([r(40, 5), r(40, 6)]);
    expect(wanted(BOOKS, r(1, 1), true, new Set<Edge>(['before']))).toEqual([r(1, 1)]);
  });
});

describe('ChapterWindow', () => {
  it('prefetches the neighbours of a free edition and drops chapters that leave the window', () => {
    const h = harness(false);
    h.win.setCenter(r(40, 5));
    h.pump();
    expect(h.loads).toEqual(['40:5', '40:4', '40:6']);
    expect(h.win.sections().map((s) => refKey(s.ref))).toEqual(['40:4', '40:5', '40:6']);
    // Scrolled into chapter 6: 4 unloads, 7 loads; 5 and 6 are not loaded again.
    h.win.setCenter(r(40, 6));
    h.pump();
    expect(h.loads).toEqual(['40:5', '40:4', '40:6', '40:7']);
    expect(h.win.sections().map((s) => refKey(s.ref))).toEqual(['40:5', '40:6', '40:7']);
    expect(h.win.get(r(40, 4))).toBeUndefined();
  });

  it('keeps at most three chapters however far the reader scrolls', () => {
    const h = harness(false);
    for (let c = 1; c <= 28; c += 1) {
      h.win.setCenter(r(40, c));
      h.pump();
      expect(h.win.sections().length).toBeLessThanOrEqual(3);
    }
    // Every chapter of Matthew once, plus Malachi 4 before it and Mark 1 after it.
    expect(new Set(h.loads).size).toBe(h.loads.length);
    expect(h.loads[1]).toBe('39:4');
    expect(h.loads.at(-1)).toBe('41:1');
  });

  it('crosses book boundaries with the chapter headings of both books', () => {
    const h = harness(false);
    h.win.setCenter(r(39, 4));
    h.pump();
    expect(h.win.sections().map((s) => refKey(s.ref))).toEqual(['39:3', '39:4', '40:1']);
  });

  it('asks for a chapter once while its answer is outstanding', () => {
    const win = new ChapterWindow<Ch>();
    win.setBooks(BOOKS);
    win.setCenter(r(40, 1));
    expect(win.take()).toEqual([r(40, 1)]);
    expect(win.take()).toEqual([]);
    win.fail(r(40, 1));
    expect(win.take()).toEqual([r(40, 1)]);
  });

  it('drops an answer that arrives after its chapter left the window', () => {
    const win = new ChapterWindow<Ch>();
    win.setBooks(BOOKS);
    win.setCenter(r(40, 1));
    const [first] = win.take();
    win.setCenter(r(41, 10)); // a jump while Matthew 1 was loading
    expect(win.receive(first!, { protected: false, id: '40:1' })).toBe(false);
    expect(win.sections()).toEqual([]);
  });

  it('takes the chapter the reader already shows without loading it again', () => {
    const h = harness(true);
    h.win.setCenter(r(40, 3));
    expect(h.win.seed(r(40, 3), { protected: true, id: '40:3' })).toBe(true);
    h.pump();
    expect(h.loads).toEqual([]);
    // Not for a chapter outside the window.
    expect(h.win.seed(r(41, 1), { protected: true, id: '41:1' })).toBe(false);
  });

  it('remembers a reached edge once per chapter', () => {
    const win = new ChapterWindow<Ch>();
    win.setCenter(r(40, 2));
    expect(win.reach('after')).toBe(true);
    expect(win.reach('after')).toBe(false);
    win.setCenter(r(40, 3));
    expect(win.reach('after')).toBe(true);
  });
});

describe('protected editions: the same reads as chapter-by-chapter reading', () => {
  /** Chapter by chapter: the reader loads each chapter it shows (→ button). */
  function chapterByChapter(from: ChapterRef, steps: number): string[] {
    const out = [refKey(from)];
    let at: ChapterRef | null = from;
    for (let i = 0; i < steps && at; i += 1) {
      at = neighborChapter(BOOKS, at, 1);
      if (at) out.push(refKey(at));
    }
    return out;
  }

  it('loads nothing ahead: a neighbour loads when the user reaches the end of the text', () => {
    const h = harness(true);
    h.win.setCenter(r(40, 1));
    h.pump();
    expect(h.loads).toEqual(['40:1']);
    h.win.reach('after');
    h.pump();
    expect(h.loads).toEqual(['40:1', '40:2']);
    // Scrolled into chapter 2: chapter 3 waits until its edge is reached again.
    h.win.setCenter(r(40, 2));
    h.pump();
    expect(h.loads).toEqual(['40:1', '40:2']);
  });

  it('reads Malachi 3 to Matthew 3 with exactly the loads of the → button', () => {
    const h = harness(true);
    let at: ChapterRef = r(39, 3);
    h.win.setCenter(at);
    h.pump();
    for (let i = 0; i < 4; i += 1) {
      h.win.reach('after'); // scrolled to the end of the text
      h.pump();
      at = neighborChapter(BOOKS, at, 1)!;
      h.win.setCenter(at); // the next chapter reaches the reading line
      h.pump();
    }
    expect(h.loads).toEqual(chapterByChapter(r(39, 3), 4));
    expect(h.loads).toEqual(['39:3', '39:4', '40:1', '40:2', '40:3']);
  });

  it('scrolling back loads a dropped chapter again, as stepping back (←) would', () => {
    const h = harness(true);
    h.win.setCenter(r(40, 1));
    h.pump();
    for (const c of [2, 3]) {
      h.win.reach('after');
      h.pump();
      h.win.setCenter(r(40, c));
    }
    expect(h.loads).toEqual(['40:1', '40:2', '40:3']);
    // Window 2..4: chapter 1 was dropped. Back up into 2, then to the top of the text.
    h.win.setCenter(r(40, 2));
    h.pump();
    expect(h.loads).toEqual(['40:1', '40:2', '40:3']);
    h.win.reach('before');
    h.pump();
    expect(h.loads).toEqual(['40:1', '40:2', '40:3', '40:1']);
  });
});

describe('reading line and edges', () => {
  const boxes = [
    { key: '40:4', top: -900, bottom: -20 },
    { key: '40:5', top: -20, bottom: 1400 },
    { key: '40:6', top: 1400, bottom: 2600 },
  ];

  it('names the chapter that holds the reading line', () => {
    expect(chapterAtLine(boxes, 200)).toBe('40:5');
    expect(chapterAtLine(boxes, 1400)).toBe('40:6');
    expect(chapterAtLine(boxes, -500)).toBe('40:4');
  });

  it('falls back to the last chapter above the line, else the first', () => {
    expect(chapterAtLine(boxes, 5000)).toBe('40:6');
    expect(chapterAtLine(boxes, -5000)).toBe('40:4');
    expect(chapterAtLine([], 10)).toBeNull();
  });

  it('reports the edges the view touches', () => {
    expect(edgesReached(0, 800, 3000)).toEqual(['before']);
    expect(edgesReached(2200, 800, 3000)).toEqual(['after']);
    expect(edgesReached(1000, 800, 3000)).toEqual([]);
    expect(edgesReached(0, 800, 600)).toEqual(['before', 'after']);
  });

  it('parses section keys', () => {
    expect(parseKey('40:5')).toEqual(r(40, 5));
    expect(parseKey('x')).toBeNull();
  });
});
