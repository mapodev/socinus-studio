// @vitest-environment happy-dom
/**
 * The mark style of the selection toolbar: the underline button switches the colour buttons
 * between highlighting and underlining, the choice is kept (`sozzini.markStyle`) and announced to
 * the synced preference bridge (`shared.markStyle`).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, MarkColor, MarkStyle } from '../../ipc/api';

const added: { anchor: Anchor; color: MarkColor; style: MarkStyle }[] = [];
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ userApi: object }>();
  return {
    ...real,
    inTauri: () => false,
    userApi: {
      ...real.userApi,
      addHighlight: (anchor: Anchor, color: MarkColor, style: MarkStyle) => (added.push({ anchor, color, style }), Promise.resolve({ id: 1 })),
      deleteHighlight: () => Promise.resolve(),
    },
  };
});

const { MarkToolbar } = await import('./MarkToolbar');
const { MARK_STYLE_KEY, MARK_COLOR_EVENT, markStyleNow } = await import('../../app/sync/markColor');
const { useSettings } = await import('../../app/store');

function toolbar() {
  return render(
    <MarkToolbar
      selection={new Set([43_003_016])}
      verses={[{ verse: 16, canonId: 43_003_016, text: 'For God so loved' }] as never}
      book={43}
      chapter={3}
      version="KJV"
      highlights={[]}
      onClear={() => undefined}
      onMessage={() => undefined}
    />,
  );
}

beforeEach(() => {
  localStorage.clear();
  added.length = 0;
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('mark style', () => {
  it('colours highlight by default and underline once the style is switched; the choice is kept', async () => {
    const heard = vi.fn();
    window.addEventListener(MARK_COLOR_EVENT, heard);
    toolbar();
    const style = screen.getByTestId('mark-style');
    expect(style.getAttribute('aria-pressed')).toBe('false');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /green/i })));
    expect(added.at(-1)).toMatchObject({ color: 'green', style: 'fill' });

    cleanup();
    toolbar();
    fireEvent.click(screen.getByTestId('mark-style'));
    expect(screen.getByTestId('mark-style').getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem(MARK_STYLE_KEY)).toBe('underline');
    expect(markStyleNow()).toBe('underline');
    expect(heard).toHaveBeenCalled();
    const blue = screen.getByRole('button', { name: /underline.*blue|blue.*underline/i });
    expect(blue.getAttribute('aria-keyshortcuts')).toBeNull();
    await act(async () => void fireEvent.click(blue));
    expect(added.at(-1)).toMatchObject({ color: 'blue', style: 'underline' });
    window.removeEventListener(MARK_COLOR_EVENT, heard);

    // a new toolbar (the next selection) starts in the kept style
    cleanup();
    toolbar();
    expect(screen.getByTestId('mark-style').getAttribute('aria-pressed')).toBe('true');
  });

  it('falls back to highlighting for an unknown stored style', () => {
    localStorage.setItem(MARK_STYLE_KEY, 'zigzag');
    expect(markStyleNow()).toBe('fill');
  });
});
