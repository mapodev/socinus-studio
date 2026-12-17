// @vitest-environment happy-dom
/**
 * Find on page in virtualized lists (feature 08): the model of every row is searched, not only the rows
 * in the DOM; a match outside the rendered window scrolls its row in (through the model) and is
 * painted there. VirtualList and MeasuredList register their model through `findText`.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../store';
import { VirtualList } from '../virtual/VirtualList';
import { MeasuredList } from '../virtual/MeasuredList';
import { collectText, matchRanges } from './domFind';
import { useFindBar } from './FindBar';
import { findMatches } from './findModel';
import { findItemsOf, ITEM_ATTR, MODEL_ATTR, useFindItems } from './models';
import { openFindInActivePanel } from './registry';

afterEach(cleanup);

const ROWS = Array.from({ length: 100 }, (_, i) => (i % 10 === 7 ? `Zeile ${i} mit Łódź` : `Zeile ${i}`));

/** A list that renders a window of three rows; `reveal` moves the window. */
function FakeList({ onReveal }: { onReveal?: (i: number) => void }) {
  const [first, setFirst] = useState(0);
  const attrs = useFindItems({
    count: ROWS.length,
    text: (i) => ROWS[i]!,
    reveal: (i) => {
      onReveal?.(i);
      setFirst(Math.max(0, i - 1));
    },
  });
  return (
    <div {...attrs} data-testid="list">
      {[first, first + 1, first + 2].map((i) => (
        <div key={i} {...{ [ITEM_ATTR]: String(i) }}>
          {ROWS[i]}
        </div>
      ))}
    </div>
  );
}

function Panel({ id, onReveal }: { id: string; onReveal?: (i: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const find = useFindBar(id, root);
  return (
    <div>
      {find.bar}
      <div ref={root} tabIndex={0}>
        <p>Kopf mit Lodz</p>
        <FakeList onReveal={onReveal} />
      </div>
    </div>
  );
}

const count = () => document.querySelector('.find-count')?.textContent;
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

describe('find on page: virtualized lists search the model', () => {
  it('collects every row of the model, not only the rendered ones', () => {
    render(<Panel id="m0" />);
    const root = screen.getByTestId('list').parentElement!;
    const c = collectText(root);
    // The heading's text node plus one segment per model row.
    expect(c.segments).toHaveLength(1 + ROWS.length);
    const m = findMatches(c.segments, 'lodz');
    expect(m).toHaveLength(1 + 10);
    const ranges = matchRanges(c, m, 'lodz', {});
    // The heading and none of the rows 7, 17, … (rows 0–2 are rendered) are in the DOM.
    expect(ranges.filter(Boolean)).toHaveLength(1);
    expect(ranges[0]!.toString()).toBe('Lodz');
  });

  it('counts all rows, steps to an unrendered row by revealing it and paints it there', async () => {
    useSettings.getState().setUiLang('en');
    const reveal = vi.fn();
    render(<Panel id="m1" onReveal={reveal} />);
    act(() => void openFindInActivePanel('m1'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'łódź' } });
    await wait(120);
    expect(count()).toBe('1 of 11');
    // Next: the first row match (row 7) is outside the window.
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    await wait(20);
    expect(reveal).toHaveBeenCalledWith(7);
    expect(count()).toBe('2 of 11');
    // The list re-rendered rows 6–8: the content observer paints the match in row 7.
    await wait(260);
    expect(document.querySelector(`[${ITEM_ATTR}="7"]`)).not.toBeNull();
    expect(window.getSelection()?.toString()).toBe('Łódź');
    // Wrap backwards from the first match to the last row (97).
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter', shiftKey: true });
    await wait(20);
    expect(count()).toBe('11 of 11');
    expect(reveal).toHaveBeenLastCalledWith(97);
  });

  it('registers the model only while mounted', () => {
    const { unmount } = render(<FakeList />);
    const id = screen.getByTestId('list').getAttribute(MODEL_ATTR);
    expect(findItemsOf(id)?.count).toBe(100);
    unmount();
    expect(findItemsOf(id)).toBeUndefined();
  });

  it('VirtualList and MeasuredList register their rows through findText', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const texts = Array.from({ length: 500 }, (_, i) => `Eintrag ${i}${i === 420 ? ' Ἠσαΐας' : ''}`);
    render(
      <div data-testid="root">
        <VirtualList count={texts.length} rowHeight={20} render={(i) => <span>{texts[i]}</span>} findText={(i) => texts[i]!} />
        <MeasuredList count={texts.length} estimate={20} itemKey={(i) => i} render={(i) => <span>{texts[i]}</span>} findText={(i) => texts[i]!} findRoot />
      </div>,
    );
    const c = collectText(screen.getByTestId('root'));
    expect(c.segments).toHaveLength(1000);
    expect(findMatches(c.segments, 'ησαιας')).toHaveLength(2);
    expect(document.querySelectorAll('[data-find-root]')).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});
