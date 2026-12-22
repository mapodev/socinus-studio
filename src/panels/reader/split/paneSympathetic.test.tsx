// @vitest-environment happy-dom
/**
 * Corresponding-word highlighting across split-view panes (plan 1.0.0 PC3): a word hovered in the main
 * pane (or another pane) lights up the same lemma in a companion pane, in the chapter section of the
 * shared verse; the pane's own hovers light up nothing in it (its source is its own).
 */
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '../../../app/store';
import type { ChapterData } from '../../../ipc/reader';
import { resetWordHover, useWordHover, type HoverWord } from '../hover';
import { paneHoverSource, usePaneSympathetic } from '../useSympathetic';

const data = {
  version: 'LUT1912',
  book: 43,
  chapter: 3,
  verses: [{ book: 43, chapter: 3, verse: 16, canonId: 43_003_016, canonIds: [43_003_016], text: 'Also hat Gott', tokensJson: '[[0,4],[1,3],[1,4]]' }],
  tokenStrongs: [{ canonId: 43_003_016, tokenIndex: 2, testament: 'NT', strong: 2316 }],
  words: [],
  strongs: [],
  aligns: [],
  protected: false,
} as unknown as ChapterData;
const sections = [{ ref: { book: 43, chapter: 3 }, data }];
const source = paneHoverSource('r1', 'p2');

function Pane() {
  const ref = useRef<HTMLDivElement>(null);
  usePaneSympathetic({ scrollRef: ref, source, sections, versePerLine: false });
  return (
    <div ref={ref}>
      <section data-cs="43:3">
        <span data-ctx="verse" data-verse="16">
          <span data-ctx="word" className="linked" data-tok="0">Also</span>
          <span data-ctx="word" className="linked" data-tok="2" id="gott">Gott</span>
        </span>
      </section>
    </div>
  );
}

const god = (from: string): HoverWord => ({ source: from, version: 'KJV', canonIds: [43_003_016], words: [{ testament: 'NT', strong: 2316, srcWordId: null }] });

beforeEach(() => {
  resetWordHover();
  useSettings.setState({ sympathetic: true });
});
afterEach(cleanup);

describe('corresponding words in a split-view pane', () => {
  it('lights up the lemma hovered in the main pane and clears it again', () => {
    render(<Pane />);
    act(() => useWordHover.setState({ current: god('r1') }));
    expect(document.getElementById('gott')!.classList.contains('sym-hl')).toBe(true);
    expect(document.querySelector('[data-tok="0"]')!.classList.contains('sym-hl')).toBe(false);
    act(() => useWordHover.setState({ current: null }));
    expect(document.getElementById('gott')!.classList.contains('sym-hl')).toBe(false);
  });

  it('ignores its own hovers and verses it does not share', () => {
    render(<Pane />);
    act(() => useWordHover.setState({ current: god(source) }));
    expect(document.querySelector('.sym-hl')).toBeNull();
    act(() => useWordHover.setState({ current: { ...god('r1'), canonIds: [43_003_017] } }));
    expect(document.querySelector('.sym-hl')).toBeNull();
  });

  it('a hover in another pane of the same reader lights it up too', () => {
    render(<Pane />);
    act(() => useWordHover.setState({ current: god(paneHoverSource('r1', 'p3')) }));
    expect(document.getElementById('gott')!.classList.contains('sym-hl')).toBe(true);
  });

  it('nothing with corresponding-word highlighting off', () => {
    useSettings.setState({ sympathetic: false });
    render(<Pane />);
    act(() => useWordHover.setState({ current: god('r1') }));
    expect(document.querySelector('.sym-hl')).toBeNull();
  });
});
