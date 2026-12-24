// @vitest-environment happy-dom
/**
 * The RNT 1630 reading edition dialog: book list and scope limit, options per format, the request
 * sent to Rust (books and options only), progress and cancel, in German, English and Polish.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RntEditionInfo, RntEditionProgress } from '../../ipc/api';

const books = [
  { id: 43, name: 'Johannes', verses: 879, notes: 300 },
  { id: 44, name: 'Apostelgeschichte', verses: 1007, notes: 200 },
  { id: 42, name: 'Lukas', verses: 1151, notes: 250 },
  { id: 62, name: '1. Johannes', verses: 105, notes: 20 },
];

const ipc = vi.hoisted(() => ({
  info: vi.fn(),
  exportEdition: vi.fn(),
  cancel: vi.fn(async () => undefined),
  onProgress: vi.fn(),
  pickSaveTarget: vi.fn(),
}));

vi.mock('../../ipc/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../ipc/api')>();
  return {
    ...orig,
    inTauri: () => true,
    api: { ...orig.api, pickSaveTarget: ipc.pickSaveTarget },
    rntEditionApi: { info: ipc.info, exportEdition: ipc.exportEdition, cancel: ipc.cancel, onProgress: ipc.onProgress },
  };
});

const { RntEditionDialog } = await import('./RntEditionDialog');
const { openRntEdition, useRntEdition } = await import('./store');
const { useSettings } = await import('../store');
const { buildRequest, fileStem, scopeProblem, toggleBook, DEFAULT_LAYOUT } = await import('./model');

const info = (lang: string): RntEditionInfo => ({
  meta: { title: 'Das Neue Testament (Raków 1630)', textLang: 'de', license: 'Alle Rechte vorbehalten', attribution: `Transkription (${lang})` },
  books,
  maxVerses: 2600,
  hasNotes: true,
  hasHeadings: true,
  hasParagraphs: true,
  hasIntros: false,
  hasPreface: false,
  wholeNt: false,
});

let progressCb: ((p: RntEditionProgress) => void) | null = null;

beforeEach(() => {
  ipc.info.mockImplementation(async (lang: string) => info(lang));
  ipc.onProgress.mockImplementation(async (cb: (p: RntEditionProgress) => void) => {
    progressCb = cb;
    return () => {
      progressCb = null;
    };
  });
  ipc.pickSaveTarget.mockResolvedValue({ ticket: 't-1', path: '/tmp/RNT.pdf' });
});

afterEach(() => {
  cleanup();
  act(() => {
    useRntEdition.setState({ open: false, books: [], format: 'pdf', layout: DEFAULT_LAYOUT });
    useSettings.getState().setUiLang('de');
  });
  vi.clearAllMocks();
});

const TEXTS = {
  de: { title: 'Rakówer NT 1630 als Leseausgabe', save: 'Speichern …', tooLarge: 'höchstens 2600 Verse', saved: 'Gespeichert (42 Seiten)', cancelled: 'Abgebrochen', twoColumns: 'Zwei Spalten', endnotes: 'Als Anmerkungen nach jedem Buch' , all: 'Ganzes Neues Testament' },
  en: { title: 'RNT 1630 Reading Edition', save: 'Save…', tooLarge: 'at most 2600 verses', saved: 'Saved (42 pages)', cancelled: 'Cancelled', twoColumns: 'Two columns', endnotes: 'As notes after each book' , all: 'Whole New Testament' },
  pl: { title: 'NT Rakowski 1630 jako wydanie do czytania', save: 'Zapisz…', tooLarge: 'najwyżej 2600 wersetów', saved: 'Zapisano (42 strony)', cancelled: 'Anulowano', twoColumns: 'Dwie kolumny', endnotes: 'Jako przypisy po każdej księdze' , all: 'Cały Nowy Testament' },
} as const;

async function openDialog(lang: 'de' | 'en' | 'pl', chosen: number[] = []) {
  act(() => useSettings.getState().setUiLang(lang));
  act(() => openRntEdition(chosen));
  render(<RntEditionDialog />);
  await screen.findByText('Johannes');
}

const box = (id: number) => document.querySelector<HTMLInputElement>(`input[data-book="${id}"]`)!;
const saveButton = (lang: 'de' | 'en' | 'pl') => screen.getByRole('button', { name: TEXTS[lang].save });

describe.each(['de', 'en', 'pl'] as const)('RNT reading edition dialog (%s)', (lang) => {
  it('lists the books in the UI language and saves a PDF with the chosen options', async () => {
    let finish: (v: unknown) => void = () => undefined;
    ipc.exportEdition.mockImplementation(() => new Promise((r) => (finish = r)));
    await openDialog(lang);
    expect(screen.getByRole('dialog', { name: TEXTS[lang].title })).toBeTruthy();
    expect(ipc.info).toHaveBeenCalledWith(lang);
    expect((saveButton(lang) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box(62));
    fireEvent.click(box(43));
    expect(box(43).checked && box(62).checked).toBe(true);
    // PDF options: two columns and endnotes.
    fireEvent.change(screen.getByDisplayValue(lang === 'de' ? 'Eine Spalte' : lang === 'en' ? 'One column' : 'Jedna kolumna'), { target: { value: '2' } });
    expect(screen.getByDisplayValue(TEXTS[lang].twoColumns)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(TEXTS[lang].endnotes));
    fireEvent.click(saveButton(lang));
    await waitFor(() => expect(ipc.exportEdition).toHaveBeenCalledTimes(1));
    expect(ipc.pickSaveTarget).toHaveBeenCalledWith('pdf', 'RNT 1630 – Johannes, 1. Johannes');
    const [request, ticket] = ipc.exportEdition.mock.calls[0]!;
    expect(ticket).toBe('t-1');
    expect(request).toEqual({ books: [43, 62], format: 'pdf', lang, layout: { ...DEFAULT_LAYOUT, columns: 2, notes: 'endnotes' } });
    // Only books and options travel, never text.
    expect(JSON.stringify(request)).not.toMatch(/Johannes/);
    // Progress shows while it runs; the buttons lock.
    act(() => progressCb?.({ phase: 'load', done: 3, total: 26 }));
    expect(screen.getByRole('status').textContent).toContain('3/26');
    expect((saveButton(lang) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish({ path: '/tmp/RNT.pdf', format: 'pdf', pages: 42, books: 2, verses: 984, bytes: 1000 }));
    await waitFor(() => expect(document.querySelector('.rne-success')?.textContent).toContain(TEXTS[lang].saved));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('refuses more verses than one export may hold', async () => {
    await openDialog(lang, [42, 44]);
    expect((saveButton(lang) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(box(43));
    expect(document.querySelector('.rne-too-large')?.textContent).toContain(TEXTS[lang].tooLarge);
    expect((saveButton(lang) as HTMLButtonElement).disabled).toBe(true);
  });

  it('EPUB hides the PDF options and a cancelled export says nothing was saved', async () => {
    ipc.pickSaveTarget.mockResolvedValue({ ticket: 't-2', path: '/tmp/RNT.epub' });
    let fail: (e: unknown) => void = () => undefined;
    ipc.exportEdition.mockImplementation(() => new Promise((_, rej) => (fail = rej)));
    await openDialog(lang, [43]);
    fireEvent.click(screen.getByLabelText(/EPUB 3/));
    expect(screen.queryByDisplayValue(lang === 'de' ? 'Eine Spalte' : lang === 'en' ? 'One column' : 'Jedna kolumna')).toBeNull();
    fireEvent.click(saveButton(lang));
    await waitFor(() => expect(ipc.exportEdition).toHaveBeenCalledTimes(1));
    expect(ipc.pickSaveTarget).toHaveBeenCalledWith('epub', 'RNT 1630 – Johannes');
    expect(ipc.exportEdition.mock.calls[0]![0].format).toBe('epub');
    const cancel = await screen.findByRole('button', { name: lang === 'de' ? 'Abbrechen' : lang === 'en' ? 'Cancel' : 'Anuluj' });
    fireEvent.click(cancel);
    expect(ipc.cancel).toHaveBeenCalled();
    await act(async () => fail(new Error('[rnt-edition-cancelled]')));
    expect(await screen.findByText(new RegExp(TEXTS[lang].cancelled))).toBeTruthy();
  });

  it('offers the whole NT in one file and the edition preface (owner decision 2026-12-17)', async () => {
    ipc.info.mockImplementation(async (l: string) => ({ ...info(l), maxVerses: 8000, wholeNt: true, hasPreface: true }));
    ipc.exportEdition.mockResolvedValue({ path: '/tmp/RNT.pdf', format: 'pdf', pages: 900, books: 4, verses: 3142, bytes: 1000 });
    await openDialog(lang);
    fireEvent.click(screen.getByRole('button', { name: TEXTS[lang].all }));
    expect(books.every((b) => box(b.id).checked)).toBe(true);
    expect(document.querySelector('.rne-too-large')).toBeNull();
    const preface = document.querySelector<HTMLInputElement>('input.rne-preface')!;
    expect(preface.checked).toBe(true);
    fireEvent.click(preface);
    fireEvent.click(saveButton(lang));
    await waitFor(() => expect(ipc.exportEdition).toHaveBeenCalledTimes(1));
    const [request] = ipc.exportEdition.mock.calls[0]!;
    expect(request.books).toEqual([42, 43, 44, 62]);
    expect(request.layout.preface).toBe(false);
  });

  it('without a whole-NT bound or preface data neither choice is shown', async () => {
    await openDialog(lang);
    expect(screen.queryByRole('button', { name: TEXTS[lang].all })).toBeNull();
    expect(document.querySelector('input.rne-preface')).toBeNull();
  });

  it('a cancelled save dialog exports nothing', async () => {
    ipc.pickSaveTarget.mockResolvedValue(null);
    await openDialog(lang, [62]);
    fireEvent.click(saveButton(lang));
    await waitFor(() => expect(ipc.pickSaveTarget).toHaveBeenCalled());
    await act(async () => undefined);
    expect(ipc.exportEdition).not.toHaveBeenCalled();
  });
});

describe('reading edition model', () => {
  it('keeps the scope in canonical order and bounded', () => {
    expect(toggleBook([62], 43)).toEqual([43, 62]);
    expect(toggleBook([43, 62], 43)).toEqual([62]);
    expect(scopeProblem(books, [], 2600)).toBe('empty');
    expect(scopeProblem(books, [43, 62], 2600)).toBeNull();
    expect(scopeProblem(books, [42, 43, 44], 2600)).toBe('tooLarge');
  });

  it('EPUB requests drop the PDF-only options', () => {
    const r = buildRequest([62, 43], 'epub', 'pl', { ...DEFAULT_LAYOUT, columns: 2, paper: 'a5' });
    expect(r).toEqual({ books: [43, 62], format: 'epub', lang: 'pl', layout: { ...DEFAULT_LAYOUT, columns: 1, paper: 'a4' } });
  });

  it('names the file after the books', () => {
    expect(fileStem(books, [43])).toBe('RNT 1630 – Johannes');
    expect(fileStem(books, [42, 43, 44, 62])).toBe('RNT 1630 – Johannes – 1. Johannes');
  });
});
