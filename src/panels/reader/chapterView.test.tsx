// @vitest-environment happy-dom
/**
 * Read mode rendering: words linked through their alignment, uncertain links set apart, the lemma
 * highlight rendered with the words (a class set from outside was lost when React rewrote a word's
 * class), and a selection step re-rendering only the verses it touches.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterData, ReaderVerse } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import './texts';
import '../context/texts';

const inlineCalls = vi.hoisted(() => ({ n: 0, words: 0 }));
vi.mock('./layout', async (orig) => {
  const real = await orig<typeof import('./layout')>();
  return {
    ...real,
    buildInlines: (...args: Parameters<typeof real.buildInlines>) => {
      inlineCalls.n += 1;
      return real.buildInlines(...args);
    },
  };
});

const { ChapterView } = await import('./ChapterView');
type Handlers = Parameters<typeof ChapterView>[0]['handlers'];

afterEach(cleanup);
beforeEach(() => {
  inlineCalls.n = 0;
  inlineCalls.words = 0;
});

// "Im Anfang war" per verse: three tokens, none linked in `tokensJson`.
const verse = (n: number): ReaderVerse => ({ book: 43, chapter: 1, verse: n, canonId: 43001000 + n, canonIds: [43001000 + n], text: 'Im Anfang war', tokensJson: '[[0,2],[1,6],[1,3]]' });
const DATA = {
  version: 'LUT1912',
  protected: false,
  verses: [verse(1), verse(2), verse(3)],
  headings: [],
  layout: [],
  redLetters: [],
  notes: [],
  styles: [],
  xrefs: [],
  tokenStrongs: [],
  words: [],
  strongs: [],
} as unknown as ChapterData;

const noop = () => undefined;
const HANDLERS: Handlers = { onVerseNumber: noop, onWordEnter: noop, onWordLeave: noop, onWordClick: noop, onNote: noop, onXref: noop, onRef: noop, onHeat: noop, onMark: noop };
/** Token 1 ("Anfang") a likely link, token 2 ("war") an uncertain one, token 0 none. */
const linkOf = (_row: ReaderVerse, token: VerseToken) => {
  inlineCalls.words += 1;
  return token.index === 1 ? 'linked' : token.index === 2 ? 'cand' : null;
};

const view = (p: Partial<Parameters<typeof ChapterView>[0]> = {}) => (
  <ChapterView panelId="p" data={DATA} title="Johannes 1" selected={new Set()} focused={new Set()} margin={false} handlers={HANDLERS} linkOf={linkOf} {...p} />
);

describe('ChapterView', () => {
  it('links aligned words and sets uncertain ones apart', () => {
    const { container } = render(view());
    const v1 = container.querySelector('[data-verse="1"]')!;
    expect([...v1.querySelectorAll('.w')].map((w) => w.className)).toEqual(['w', 'w linked', 'w linked cand']);
  });

  it('renders the lemma highlight with the words, so a class change keeps it', () => {
    const lemma = new Map([[2, new Set([1])]]);
    const { container, rerender } = render(view({ lemma }));
    const hl = () => [...container.querySelectorAll('.lemma-hl')].map((w) => `${w.closest('[data-verse]')!.getAttribute('data-verse')}:${w.textContent}`);
    expect(hl()).toEqual(['2:Anfang']);
    // Witness marks switched on: React rewrites the word classes; the highlight stays.
    rerender(view({ lemma, wordClass: () => 'tc-x' }));
    expect(hl()).toEqual(['2:Anfang']);
    expect(container.querySelector('.lemma-hl')!.classList.contains('tc-x')).toBe(true);
  });

  it('a selection step re-renders only the verses it touches', () => {
    const { container, rerender } = render(view({ selected: new Set([1]) }));
    const built = inlineCalls.n;
    expect(built).toBe(3);
    inlineCalls.words = 0;
    rerender(view({ selected: new Set([2]), focused: new Set([2]) }));
    // Inlines are built once per chapter, not per render; only verses 1 and 2 (3 words each) render again.
    expect(inlineCalls.n).toBe(built);
    expect(inlineCalls.words).toBe(6);
    expect(container.querySelector('[data-verse="2"]')!.className).toContain('selected');
    expect(container.querySelector('[data-verse="1"]')!.className).not.toContain('selected');
  });
});
