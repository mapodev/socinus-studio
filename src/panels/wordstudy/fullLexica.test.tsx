// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullLexica as Data } from '../../ipc/api';

const body = (text: string) => JSON.stringify([{ k: 'p', s: [{ t: text }, { t: 'Jn 3:16', r: [43003016, 43003016] }] }]);

const data: Data = {
  available: true,
  datasets: [
    {
      dataset: 'abbott-smith',
      title: 'G. Abbott-Smith, A Manual Greek Lexicon',
      license: 'Public domain',
      attribution: 'Abbott-Smith 1922.',
      entries: [{ id: 1, dataset: 'abbott-smith', headword: 'ἀγαπάω', translit: null, body: body('to love, '), truncated: false, part: false }],
      more: false,
    },
    {
      dataset: 'lsj',
      title: 'Liddell–Scott–Jones',
      license: 'CC BY-SA 4.0',
      attribution: 'Liddell–Scott–Jones, Perseus Digital Library, CC BY-SA 4.0.',
      entries: [{ id: 2, dataset: 'lsj', headword: 'ἀγαπάω', translit: 'agapaō', body: body('greet with affection, '), truncated: false, part: false }],
      more: false,
    },
  ],
};

const api = vi.hoisted(() => ({
  openLexica: vi.fn(),
  openLexiconEntry: vi.fn(),
  openLexicaSearch: vi.fn(),
  openDataLicenses: vi.fn(() => Promise.resolve([])),
}));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), api }));

const { default: FullLexica } = await import('./FullLexica');
const { useSettings } = await import('../../app/store');
const { coverageNote, firstTab, parseStrong } = await import('./fullLexicaModel');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  api.openLexica.mockResolvedValue(data);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('full lexica model', () => {
  it('opens the first dataset with entries and names coverage', () => {
    expect(firstTab([{ ...data.datasets[0]!, entries: [] }, data.datasets[1]!])).toBe('lsj');
    expect(firstTab([])).toBeNull();
    expect(coverageNote('bdb', 'OT')).toEqual({ key: 'wordstudy.lexica.cover.bdb', pct: '85.6' });
    expect(coverageNote('abbott-smith', 'NT').pct).toBe('99.1');
    expect(parseStrong('H430')).toEqual({ testament: 'OT', number: 430 });
    expect(parseStrong('G0')).toBeNull();
    expect(parseStrong('X1')).toBeNull();
  });
});

describe('FullLexica', () => {
  it('shows each lexicon in a tab with its licence next to the entry', async () => {
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={() => undefined} />);
    await screen.findByText('to love,', { exact: false });
    expect(screen.getByText(/Public domain/)).toBeTruthy();
    expect(screen.getByText(/covers 99\.1 % of the Greek Strong numbers/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /LSJ/ }));
    expect(screen.getByText('greet with affection,', { exact: false })).toBeTruthy();
    expect(screen.getByText(/Licence CC BY-SA 4\.0:/).textContent).toContain('Perseus Digital Library');
    // References are links (rich text), never HTML.
    expect(screen.getByRole('button', { name: 'Jn 3:16' })).toBeTruthy();
    expect(api.openLexica).toHaveBeenCalledWith('NT', 25);
  });

  it('says so when the open data package is missing', async () => {
    api.openLexica.mockResolvedValue({ available: false, datasets: [] });
    render(<FullLexica testament="OT" strong={430} group={null} onStudy={() => undefined} />);
    await screen.findByText(/open data package open\.sqlite missing/);
  });

  it('searches the lexica and studies a hit', async () => {
    const onStudy = vi.fn();
    api.openLexicaSearch.mockResolvedValue([{ id: 7, dataset: 'bdb', headword: 'אֱלֹהִים', translit: null, strongs: ['H430'] }]);
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={onStudy} />);
    await screen.findByText('to love,', { exact: false });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'elohim' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(api.openLexicaSearch).toHaveBeenCalledWith('elohim', 30));
    fireEvent.click(await screen.findByRole('button', { name: 'H430' }));
    expect(onStudy).toHaveBeenCalledWith('OT', 430);
  });

  it('tells a failed search from a search without hits', async () => {
    api.openLexicaSearch.mockRejectedValue(new Error('database is locked'));
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={() => undefined} />);
    await screen.findByText('to love,', { exact: false });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'agape' } });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText(/lexicon search failed/);
    expect(screen.queryByText('No hits.')).toBeNull();
  });

  // QA 0.4.0 R2b-N8: a slow answer to an older search never replaces the newer one.
  it('ignores the answer of an older search that arrives late', async () => {
    let slow: (h: unknown) => void = () => undefined;
    api.openLexicaSearch
      .mockImplementationOnce(() => new Promise((r) => (slow = r)))
      .mockResolvedValueOnce([{ id: 8, dataset: 'lsj', headword: 'ἀγάπη', translit: null, strongs: ['G26'] }]);
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={() => undefined} />);
    await screen.findByText('to love,', { exact: false });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'old' } });
    fireEvent.submit(screen.getByRole('search'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'agape' } });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText('ἀγάπη');
    slow([{ id: 9, dataset: 'bdb', headword: 'אֱלֹהִים', translit: null, strongs: ['H430'] }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('אֱלֹהִים')).toBeNull();
    expect(screen.getByText('ἀγάπη')).toBeTruthy();
  });

  it('ignores an entry that arrives after a newer one was opened', async () => {
    api.openLexicaSearch.mockResolvedValue([
      { id: 7, dataset: 'bdb', headword: 'אֱלֹהִים', translit: null, strongs: ['H430'] },
      { id: 8, dataset: 'lsj', headword: 'ἀγάπη', translit: null, strongs: ['G26'] },
    ]);
    let slow: (e: unknown) => void = () => undefined;
    api.openLexiconEntry
      .mockImplementationOnce(() => new Promise((r) => (slow = r)))
      .mockResolvedValueOnce({ id: 8, dataset: 'lsj', headword: 'ἀγάπη', translit: null, body: body('love, '), truncated: false, part: false });
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={() => undefined} />);
    await screen.findByText('to love,', { exact: false });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
    fireEvent.submit(screen.getByRole('search'));
    fireEvent.click(await screen.findByText('אֱלֹהִים'));
    fireEvent.click(screen.getByText('ἀγάπη'));
    await screen.findByText('love,', { exact: false });
    slow({ id: 7, dataset: 'bdb', headword: 'אֱלֹהִים', translit: null, body: body('god, '), truncated: false, part: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('god,', { exact: false })).toBeNull();
  });

  it('moves between the lexicon tabs with the arrow keys', async () => {
    render(<FullLexica testament="NT" strong={25} group="A" onStudy={() => undefined} />);
    await screen.findByText('to love,', { exact: false });
    const [first, second] = screen.getAllByRole('tab');
    expect(first!.tabIndex).toBe(0);
    expect(second!.tabIndex).toBe(-1);
    fireEvent.keyDown(first!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { selected: true })).toBe(second);
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: 'Home' });
    expect(screen.getByRole('tab', { selected: true })).toBe(first);
  });
});

