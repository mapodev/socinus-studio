// @vitest-environment happy-dom
/** Parallel mode: Strong-tagged words become spans; one grid listener reports hover and click. */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParallelView } from './ParallelView';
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
});
