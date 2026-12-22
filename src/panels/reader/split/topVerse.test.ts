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
});
