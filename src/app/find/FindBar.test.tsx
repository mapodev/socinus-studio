// @vitest-environment happy-dom
/**
 * Find bar (find on page): live "n of m" over the panel's text (verse numbers and buttons left
 * out), Enter / Shift+Enter step with wrap-around, options, Esc closes; the ⌘F registry opens the
 * bar of the active panel only.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../store';
import { useFindBar } from './FindBar';
import { openFindInActivePanel, registerFind } from './registry';

afterEach(cleanup);

function Panel({ id = 'p1' }: { id?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const find = useFindBar(id, root);
  return (
    <div>
      {find.bar}
      <div ref={root} tabIndex={0} data-testid="text">
        <p>
          <button type="button">1</button> Im Anfang war das <span className="w">Wort</span>, und das Wort war bei Gott.
        </p>
        <p>
          <button type="button">2</button> Ἐν ἀρχῇ ἦν ὁ λόγος, und Gott war das <span>Wort</span>.
        </p>
      </div>
    </div>
  );
}

const count = () => document.querySelector('.find-count')?.textContent;

async function typeQuery(value: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });
}

describe('find bar', () => {
  it('opens through the registry, counts, steps and closes', async () => {
    useSettings.getState().setUiLang('en');
    render(<Panel />);
    expect(screen.queryByRole('search')).toBeNull();
    act(() => {
      expect(openFindInActivePanel('p1')).toBe(true);
    });
    expect(openFindInActivePanel('other')).toBe(false);
    const input = screen.getByRole('searchbox');
    expect(document.activeElement).toBe(input);

    await typeQuery('wort');
    expect(count()).toBe('1 of 3');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(count()).toBe('2 of 3');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(count()).toBe('3 of 3');

    // Greek without accents and breathings; verse numbers (buttons) are not text.
    await typeQuery('αρχη ην');
    expect(count()).toBe('1 of 1');
    await typeQuery('1 im');
    expect(count()).toBe('No matches');

    // Whole words / match case.
    await typeQuery('Gott');
    expect(count()).toBe('1 of 2');
    fireEvent.click(screen.getByRole('button', { name: 'Match case' }));
    await typeQuery('gott');
    expect(count()).toBe('No matches');
    fireEvent.click(screen.getByRole('button', { name: 'Match case' }));

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('text'));
  });

  it('follows content changes', async () => {
    useSettings.getState().setUiLang('de');
    const { rerender } = render(<Panel id="p2" />);
    act(() => void openFindInActivePanel('p2'));
    await typeQuery('Anfang');
    expect(count()).toBe('1 von 1');
    const p = document.createElement('p');
    p.textContent = 'Noch ein Anfang.';
    screen.getByTestId('text').appendChild(p);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 260));
    });
    rerender(<Panel id="p2" />);
    expect(count()).toBe('1 von 2');
  });

  it('unregisters on unmount and only removes its own opener', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = registerFind('x', a);
    const offB = registerFind('x', b);
    offA();
    expect(openFindInActivePanel('x')).toBe(true);
    expect(b).toHaveBeenCalledOnce();
    offB();
    expect(openFindInActivePanel('x')).toBe(false);
    expect(openFindInActivePanel(null)).toBe(false);
  });
});
