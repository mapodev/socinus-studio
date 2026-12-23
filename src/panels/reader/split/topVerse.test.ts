// @vitest-environment happy-dom
/** The verse at the top of a companion pane, saved for a decoupled pane (QA round 1, finding 17). */
import { describe, expect, it } from 'vitest';
import { topVerse } from './CompanionPane';

const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

describe('top verse of a pane', () => {
  it('is the first verse not scrolled away, with the chapter of its section', () => {
    const sc = document.createElement('div');
    sc.innerHTML = '<section data-cs="43:3"><span data-verse="15"></span><span data-verse="16"></span></section><section data-cs="43:4"><span data-verse="1"></span></section>';
    sc.getBoundingClientRect = rect(100, 500);
    const verses = [...sc.querySelectorAll<HTMLElement>('[data-verse]')];
    verses[0]!.getBoundingClientRect = rect(60, 100);
    verses[1]!.getBoundingClientRect = rect(100, 140);
    verses[2]!.getBoundingClientRect = rect(140, 180);
    expect(topVerse(sc)).toEqual({ book: 43, chapter: 3, verse: 16 });
    verses[1]!.getBoundingClientRect = rect(70, 101);
    expect(topVerse(sc)).toEqual({ book: 43, chapter: 4, verse: 1 });
    expect(topVerse(null)).toBeNull();
  });

  /** Running text, 30 px a line (boxes 24 px high): each verse as the line boxes it takes, in page coordinates. */
  function page(html: string, lines: [number, number][]) {
    const sc = document.createElement('div');
    sc.innerHTML = html;
    sc.getBoundingClientRect = rect(0, 400);
    const els = [...sc.querySelectorAll<HTMLElement>('[data-verse]')];
    els.forEach((el, i) => {
      const [first, last] = lines[i]!;
      const box = (line: number) => rect(line * 30 - sc.scrollTop, line * 30 + 24 - sc.scrollTop)();
      el.getBoundingClientRect = () => rect(box(first).top, box(last).bottom)();
      el.getClientRects = () => Array.from({ length: last - first + 1 }, (_, k) => box(first + k)) as unknown as DOMRectList;
    });
    /** What a jump does: the first line of the verse 8 px below the top (`CompanionPane`). */
    const jump = (verse: number) => (sc.scrollTop += sc.querySelector<HTMLElement>(`[data-verse="${verse}"]`)!.getClientRects()[0]!.top - 8);
    return { sc, jump };
  }

  it('is the verse a jump went to, also when it starts in the middle of a line: reopening does not move the pane up', () => {
    // Verse 4 ends on the line verse 5 starts on, verse 5 on the line of verse 6.
    const { sc, jump } = page('<section data-cs="43:3"><span data-verse="4"></span><span data-verse="5"></span><span data-verse="6"></span><span data-verse="7"></span></section>', [[0, 3], [3, 6], [6, 9], [10, 40]]);
    for (const verse of [6, 5, 7]) {
      jump(verse);
      expect(topVerse(sc)?.verse).toBe(verse);
    }
    // Rested in the middle of a verse: that verse, although the next one starts further down.
    sc.scrollTop = 7 * 30;
    expect(topVerse(sc)?.verse).toBe(6);
  });

  it('a verse in several pieces (poetry) counts where it starts', () => {
    // Verse 1 goes on in a second piece on line 2, where verse 2 starts.
    const { sc, jump } = page('<section data-cs="19:3"><span data-verse="1"></span><span data-verse="1"></span><span data-verse="2"></span></section>', [[0, 1], [2, 2], [2, 9]]);
    jump(2);
    expect(topVerse(sc)?.verse).toBe(2);
  });
});
