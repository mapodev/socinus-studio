// @vitest-environment happy-dom
/**
 * Instant details cards for words, authors, works, Bible books and dispute dossiers (feature 08): shown by
 * the one host after the shared delay, in DE/EN/PL, keyboard accessible (Alt+Enter, Esc), and only
 * with bounded reference data (no verse lists or contents of a work).
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefHoverHost } from './RefHoverCard';
import { instantAttrs, INSTANT_SHOW_DELAY, wordAttrs } from './instantTargets';
import { useSettings } from './store';
import type { UiLang } from './i18n';

const word = vi.fn(async (testament: string, n: number) => ({
  testament,
  number: n,
  lemma: 'λόγος',
  translit: 'logos',
  pronunciation: null,
  gloss: { text: 'word', lang: 'en' },
  def: null,
  surface: null,
  morph: null,
  morphLabel: null,
  wordGloss: null,
  occurrences: 330,
  lexicon: null,
  lxx: null,
}));
const author = vi.fn(async (name: string) => ({ name, works: [{ id: 1 }, { id: 2 }], yearFrom: 1539, yearTo: 1604, books: [], totalRefs: 1234 }));
const work = vi.fn(async (id: number) => ({
  work: { id, slug: 'w', lang: 'la', title: 'De Jesu Christo Servatore', author: 'Faustus Socinus', yearOrig: 1594, edition: null, status: 'ok' },
  sectionCount: 42,
  toc: [{ id: 1, parentId: null, ordinal: 1, level: 1, title: 'PROTECTED HEADING' }],
  books: [],
  totalRefs: 77,
  topVerses: [{ canonId: 43001001, refs: 3, works: 1, text: 'PROTECTED VERSE LIST' }],
  editions: [],
}));

vi.mock('../ipc/api', async (orig) => {
  const real = await orig<typeof import('../ipc/api')>();
  return {
    ...real,
    api: { ...real.api, passageText: vi.fn(async () => []) },
    instantApi: { word: (t: string, n: number) => word(t, n) },
    entityApi: { ...real.entityApi, author: (n: string) => author(n), work: (id: number) => work(id) },
  };
});

const opened: unknown[][] = [];
vi.mock('./workspaceApi', async (orig) => {
  const real = await orig<typeof import('./workspaceApi')>();
  return {
    ...real,
    openEntity: (...a: unknown[]) => opened.push(['entity', ...a]),
    openWork: (...a: unknown[]) => opened.push(['work', ...a]),
    openDossier: (...a: unknown[]) => opened.push(['dossier', ...a]),
    openPanel: (...a: unknown[]) => opened.push(['panel', ...a]),
  };
});

const card = () => document.querySelector<HTMLElement>('.rh-card');

describe('instant details cards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    opened.length = 0;
  });
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function target(attrs: Record<string, string>, text = 'x') {
    const b = document.createElement('button');
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    b.textContent = text;
    document.body.appendChild(b);
    return b;
  }

  /** Hover, wait the shared delay, let the data load. */
  async function hover(el: HTMLElement) {
    await act(async () => {
      fireEvent.pointerOver(el);
      vi.advanceTimersByTime(INSTANT_SHOW_DELAY + 10);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  const LANGS: [UiLang, Record<string, RegExp>][] = [
    ['de', { word: /Wort/, count: /330× in der Bibel/, author: /Autor/, works: /Werke: 2/, work: /Abschnitte: 42/, book: /Johannes/, chapters: /Kapitel: 21/, dossier: /Streitstelle/, q: /War das Wort/ }],
    ['en', { word: /Word/, count: /330× in the Bible/, author: /Author/, works: /Works: 2/, work: /Sections: 42/, book: /John/, chapters: /Chapters: 21/, dossier: /Dispute dossier/, q: /Was the Word/ }],
    ['pl', { word: /Słowo/, count: /330× w Biblii/, author: /Autor/, works: /Dzieła: 2/, work: /Sekcje: 42/, book: /Jana/, chapters: /Rozdziały: 21/, dossier: /Miejsce sporne/, q: /Czy Słowo/ }],
  ];

  it.each(LANGS)('%s: word, author, work, book and dossier cards', async (lang, re) => {
    useSettings.getState().setUiLang(lang);
    render(<RefHoverHost />);

    await hover(target(wordAttrs('NT', 3056)));
    expect(card()!.className).toContain('rh-word');
    expect(card()!.textContent).toMatch(re.word!);
    expect(card()!.textContent).toContain('λόγος');
    expect(card()!.textContent).toContain('G3056');
    expect(card()!.textContent).toMatch(re.count!);
    expect(card()!.querySelector('.rh-ref')!.getAttribute('lang')).toBe('grc');

    await hover(target(instantAttrs('author', 'Faustus Socinus')));
    expect(card()!.className).toContain('rh-author');
    expect(card()!.textContent).toMatch(re.author!);
    expect(card()!.textContent).toContain('1539–1604');
    expect(card()!.textContent).toMatch(re.works!);

    await hover(target(instantAttrs('work', 7)));
    expect(card()!.className).toContain('rh-work');
    expect(card()!.textContent).toContain('De Jesu Christo Servatore');
    expect(card()!.textContent).toMatch(re.work!);
    // Metadata only: the work's contents and verse list stay on its page.
    expect(card()!.textContent).not.toMatch(/PROTECTED/);

    await hover(target(instantAttrs('book', 43)));
    expect(card()!.className).toContain('rh-book');
    expect(card()!.textContent).toMatch(re.book!);
    expect(card()!.textContent).toMatch(re.chapters!);

    await hover(target(instantAttrs('dossier', 'joh-1-1')));
    expect(card()!.className).toContain('rh-dossier');
    expect(card()!.textContent).toMatch(re.dossier!);
    expect(card()!.textContent).toMatch(re.q!);
    // The question is cut to a short excerpt.
    expect(card()!.querySelector('.rh-text p')!.textContent!.length).toBeLessThanOrEqual(240);
  });

  it('Hebrew words get the Hebrew font and the OT lemma', async () => {
    useSettings.getState().setUiLang('en');
    render(<RefHoverHost />);
    await hover(target(wordAttrs('OT', 430)));
    expect(word).toHaveBeenLastCalledWith('OT', 430);
    expect(card()!.querySelector('.rh-ref')!.className).toContain('hebrew');
    expect(card()!.textContent).toContain('H430');
  });

  it('Alt+Enter opens the card of the focused element at once, focus moves in, Esc gives it back', async () => {
    useSettings.getState().setUiLang('en');
    render(<RefHoverHost />);
    const b = target(instantAttrs('dossier', 'joh-1-1'), 'related');
    b.focus();
    await act(async () => {
      fireEvent.keyDown(b, { key: 'Enter', altKey: true });
    });
    expect(card()).not.toBeNull();
    await act(async () => void vi.advanceTimersByTime(5));
    expect(card()!.contains(document.activeElement)).toBe(true);
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    });
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(b);
    // Getting the focus back does not open the card again.
    await act(async () => void vi.advanceTimersByTime(INSTANT_SHOW_DELAY + 50));
    expect(card()).toBeNull();
  });

  it('a plain Enter or an element without details does nothing', async () => {
    render(<RefHoverHost />);
    const b = target(instantAttrs('book', 1));
    b.focus();
    await act(async () => void fireEvent.keyDown(b, { key: 'Enter' }));
    expect(card()).toBeNull();
    const plain = target({});
    plain.focus();
    await act(async () => void fireEvent.keyDown(plain, { key: 'Enter', altKey: true }));
    expect(card()).toBeNull();
  });

  it('card actions open the page and close the card', async () => {
    useSettings.getState().setUiLang('en');
    render(<RefHoverHost />);
    await hover(target(instantAttrs('work', 7)));
    await act(async () => void fireEvent.click([...card()!.querySelectorAll('button')].find((x) => /Open work/.test(x.textContent ?? ''))!));
    expect(opened).toContainEqual(['work', 7]);
    expect(card()).toBeNull();
    await hover(target(instantAttrs('dossier', 'joh-1-1')));
    await act(async () => void fireEvent.click(card()!.querySelector('button')!));
    expect(opened).toContainEqual(['dossier', 'joh-1-1']);
  });
});
