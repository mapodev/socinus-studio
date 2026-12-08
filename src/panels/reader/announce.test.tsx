// @vitest-environment happy-dom
/**
 * Screen-reader output of the reader (0.8 exit criterion "VoiceOver reads a chapter verse by verse
 * with verse numbers"): the accessible text of a chapter starts every verse with "Verse n", and
 * the keyboard announcement reads number and text.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettings } from '../../app/store';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';
import { ChapterView, type VerseHandlers } from './ChapterView';
import { verseAnnouncement } from './announce';
import './texts';
import '../context/texts';

afterEach(cleanup);

const verse = (n: number, text: string): ReaderVerse => ({ book: 43, chapter: 1, verse: n, canonId: 43001000 + n, canonIds: [43001000 + n], text, tokensJson: '[]' });

const DATA: ChapterData = {
  version: 'KJV',
  protected: false,
  verses: [verse(1, 'In the beginning was the Word,'), verse(2, 'The same was in the beginning with God.')],
  headings: [],
  layout: [],
  redLetters: [],
  notes: [],
  styles: [],
  xrefs: [{ canonId: 43001001, count: 3 }],
  tokenStrongs: [],
  words: [],
  strongs: [],
} as unknown as ChapterData;

const noop = () => undefined;
const HANDLERS: VerseHandlers = {
  onVerseNumber: noop,
  onWordEnter: noop,
  onWordLeave: noop,
  onWordClick: noop,
  onNote: noop,
  onXref: noop,
  onRef: noop,
  onHeat: noop,
  onMark: noop,
  isLinked: () => false,
};

/** Text as a screen reader walks it: aria-label replaces the content of an element. */
function spoken(el: Element): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const s = n.textContent?.trim();
      if (s) out.push(s);
      return;
    }
    if (!(n instanceof Element) || n.getAttribute('aria-hidden') === 'true') return;
    const label = n.getAttribute('aria-label');
    if (label && n.tagName !== 'ARTICLE') {
      out.push(label);
      return;
    }
    n.childNodes.forEach(walk);
  };
  walk(el);
  return out;
}

describe('reader for screen readers', () => {
  it.each([
    ['de', 'Vers'],
    ['en', 'Verse'],
    ['pl', 'Werset'],
  ] as const)('starts every verse with its number (%s)', (lang, word) => {
    useSettings.setState({ uiLang: lang });
    const heat = new Map([[1, { verse: 1, works: 4 }]]) as never;
    const { container } = render(
      <ChapterView panelId="p" data={DATA} title="John 1" selected={new Set()} focused={new Set()} margin={false} heat={heat} handlers={HANDLERS} />,
    );
    const words = spoken(container);
    expect(words[0]).toBe('John 1');
    expect(words[1]).toBe(`${word} 1`);
    const v2 = words.indexOf(`${word} 2`);
    expect(v2).toBeGreaterThan(1);
    expect(words[v2 + 1]).toBe('The same was in the beginning with God.');
    // Heat, dispute-dossier (John 1:1) and cross-reference marks come after the number, never before it.
    expect(words.slice(2, words.indexOf('In the beginning was the Word,')).length).toBe(3);
  });

  it('announces number and text when the keyboard moves', () => {
    expect(verseAnnouncement('Verse 16', ' For God so loved\n the world ')).toBe('Verse 16: For God so loved the world');
    expect(verseAnnouncement('Verse 3', '')).toBe('Verse 3');
  });
});
