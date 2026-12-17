// @vitest-environment happy-dom
/** Parallel mode: Strong-tagged words become spans; one grid listener reports hover and click. */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParallelView } from './ParallelView';
import { parallelLemmas, parallelMatches } from './hover';
import type { VersionColumn } from '../../ipc/reader';

afterEach(cleanup);

// "In the beginning was the Word": tokens [gap, length, word-id deltas…].
const KJV: VersionColumn = {
  version: 'KJV',
  title: 'King James',
  lang: 'en',
  protected: false,
  verses: [
    {
      book: 43,
      chapter: 1,
      verse: 1,
      canonIds: [43_001_001],
      text: 'In the beginning was the Word',
      tokensJson: '[[0,2],[1,3],[1,9],[1,3],[1,3],[1,4]]',
      aligns: [],
      strongs: [
        [0, 1722, 0],
        [5, 3056, 0],
      ],
    },
  ],
};
const PLAIN: VersionColumn = { ...KJV, version: 'XYZ', verses: [{ ...KJV.verses[0]!, strongs: undefined, text: 'Im Anfang war das Wort', tokensJson: '[]' }] };

describe('parallel tagged words', () => {
  it('renders tagged words as spans and reports hover and click', () => {
    const onWord = vi.fn();
    const { container } = render(
      <ParallelView panelId="p" columns={[KJV, PLAIN]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} onWord={onWord} />,
    );
    const linked = container.querySelectorAll('.rd-par-cell[data-version="KJV"] .w.linked');
    expect([...linked].map((e) => e.textContent)).toEqual(['In', 'Word']);
    // The untagged edition stays plain text.
    expect(container.querySelectorAll('.rd-par-cell[data-version="XYZ"] .w')).toHaveLength(0);
    fireEvent.mouseOver(linked[1]!);
    expect(onWord).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'KJV', token: 5 }), false);
    // Moving inside the same word reports nothing new.
    fireEvent.mouseOver(linked[1]!);
    expect(onWord).toHaveBeenCalledTimes(1);
    fireEvent.mouseOver(container.querySelector('.rd-par-cell[data-version="XYZ"] [data-ctx="verse"]')!);
    expect(onWord).toHaveBeenLastCalledWith(null, false);
    fireEvent.click(linked[0]!);
    expect(onWord).toHaveBeenLastCalledWith(expect.objectContaining({ token: 0 }), true);
  });

  // Luther 1912 links most words only through their alignment: they are linked too, an uncertain one
  // (below 50 %) set apart; corresponding-word highlighting uses the reliable ones only.
  it('links aligned words, sets uncertain ones apart and highlights reliable ones only', () => {
    const LUT: VersionColumn = {
      ...KJV,
      version: 'LUT1912',
      verses: [{ ...KJV.verses[0]!, text: 'Im Anfang war das Wort', tokensJson: '[[0,2],[1,6],[1,3],[1,3],[1,4]]', strongs: [[1, 746, 0, 999], [3, 3588, 0, 373], [4, 3056, 0, 951]] }],
    };
    const { container } = render(
      <ParallelView panelId="p" columns={[LUT]} chapter={1} selectedCanon={new Set()} focusedCanon={new Set()} onVerse={() => undefined} onWord={() => undefined} />,
    );
    const words = [...container.querySelectorAll('.w.linked')].map((e) => `${e.textContent}${e.classList.contains('cand') ? '?' : ''}`);
    expect(words).toEqual(['Anfang', 'das?', 'Wort']);
    const strongs = LUT.verses[0]!.strongs;
    expect(parallelMatches(strongs, new Set(['NT:3588', 'NT:3056']))).toEqual([4]);
    expect(parallelLemmas(strongs, 3)).toHaveLength(1);
    expect(parallelLemmas(strongs, 3, [], true)).toHaveLength(0);
    // Tagged links carry no confidence and count as reliable.
    expect(parallelMatches(KJV.verses[0]!.strongs, new Set(['NT:3056']))).toEqual([5]);
  });
});
