// @vitest-environment happy-dom
/**
 * Shared find-on-page host (feature 08): every dock panel gets it through `withBoundary`; ⌘F opens it in
 * a panel that marks a text area with `data-find-root`, falls through (search panel) otherwise, and
 * leaves panels with their own bar alone. Text areas (study, sermon) are searched in their values.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../store';
import { withBoundary } from '../log/PanelBoundary';
import { useFindBar } from './FindBar';
import { FIND_ROOT, locateFindRoot, openFindInActivePanel, registerFind } from './registry';

afterEach(cleanup);

type Props = { api: { id: string } };

const TextPanel = withBoundary(function TextPanel(_: Props) {
  return (
    <div className="panel">
      <header className="panel-header">Kopf Gott</header>
      <div className="body" {...FIND_ROOT} data-testid="root">
        <p>Im Anfang war das Wort, und das Wort war bei Gott.</p>
        <button type="button" className="entry-ref">Joh 1,1</button>
        <button type="button" className="icon-btn" aria-label="x">
          Gott
        </button>
        <input defaultValue="Gott im Filter" />
      </div>
      <button type="button" data-testid="outside">
        outside
      </button>
    </div>
  );
});

const PlainPanel = withBoundary(function PlainPanel(_: Props) {
  return <div className="panel">Gott ohne Textbereich</div>;
});

const StudyLike = withBoundary(function StudyLike(_: Props) {
  const [intro, setIntro] = useState('Einleitung über Łódź und Gott');
  return (
    <div className="panel">
      <section {...FIND_ROOT}>
        <h2>Joh 3,16</h2>
        <textarea data-testid="intro" value={intro} onChange={(e) => setIntro(e.target.value)} />
        <textarea defaultValue="Zweiter Gedanke: gott" />
      </section>
    </div>
  );
});

const OwnBar = withBoundary(function OwnBar(props: Props) {
  const root = useRef<HTMLDivElement>(null);
  const find = useFindBar(props.api.id, root);
  return (
    <div className="panel">
      {find.bar && <div data-testid="own">{find.bar}</div>}
      <div ref={root} {...FIND_ROOT}>
        Gott
      </div>
    </div>
  );
});

const count = () => document.querySelector('.find-count')?.textContent;
async function type(value: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
}

describe('shared find host', () => {
  it('opens in a panel with a text area, searches it only and gives the focus back', async () => {
    useSettings.getState().setUiLang('en');
    render(
      <div className="dv-content">
        <TextPanel api={{ id: 'text-1' }} />
      </div>,
    );
    const outside = screen.getByTestId('outside');
    outside.focus();
    let opened = false;
    act(() => {
      opened = openFindInActivePanel('text-1');
    });
    expect(opened).toBe(true);
    const bar = document.querySelector('.find-bar')!;
    // Beside the text area (not inside it, its own text is not found).
    expect(bar.parentElement).toBe(screen.getByTestId('root').parentElement);
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    // Header, icon buttons and the filter field are not text; the reference button is.
    await type('gott');
    expect(count()).toBe('1 of 1');
    await type('joh 1');
    expect(count()).toBe('1 of 1');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(document.querySelector('.find-bar')).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it('falls through where the panel has no text area', () => {
    render(<PlainPanel api={{ id: 'plain-1' }} />);
    let opened = true;
    act(() => {
      opened = openFindInActivePanel('plain-1');
    });
    expect(opened).toBe(false);
    expect(document.querySelector('.find-bar')).toBeNull();
    expect(locateFindRoot(null)).toBeNull();
  });

  it('leaves a panel with its own bar to that bar', () => {
    render(<OwnBar api={{ id: 'own-1' }} />);
    act(() => void openFindInActivePanel('own-1'));
    expect(document.querySelectorAll('.find-bar')).toHaveLength(1);
    expect(screen.getByTestId('own').querySelector('.find-bar')).not.toBeNull();
  });

  it('searches text areas by value, marks the current one and follows typing', async () => {
    useSettings.getState().setUiLang('de');
    render(<StudyLike api={{ id: 'study-1' }} />);
    act(() => void openFindInActivePanel('study-1'));
    await type('gott');
    expect(count()).toBe('1 von 2');
    const intro = screen.getByTestId('intro') as HTMLTextAreaElement;
    expect(intro.hasAttribute('data-find-current')).toBe(true);
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    expect(count()).toBe('2 von 2');
    expect(intro.hasAttribute('data-find-current')).toBe(false);
    await type('lodz');
    expect(count()).toBe('1 von 1');
    expect(intro.value.slice(intro.selectionStart, intro.selectionEnd)).toBe('Łódź');
    // Typing in the text area counts again.
    fireEvent.change(intro, { target: { value: 'Łódź, Łódź' } });
    fireEvent.input(intro);
    await act(async () => void (await new Promise((r) => setTimeout(r, 260))));
    expect(count()).toBe('1 von 2');
  });

  it('an explicit opener wins over the shared host', () => {
    const own = vi.fn();
    render(<TextPanel api={{ id: 'both-1' }} />);
    const off = registerFind('both-1', own);
    act(() => void openFindInActivePanel('both-1'));
    expect(own).toHaveBeenCalledOnce();
    expect(document.querySelector('.find-bar')).toBeNull();
    off();
  });
});
