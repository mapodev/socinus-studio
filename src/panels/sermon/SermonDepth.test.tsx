// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { UiLang } from '../../app/i18n';
import type { CanonSpan, EarlierUse, Illustration, IllustrationInput, IllustrationQuery, IllustrationUse } from '../../ipc/api';

const calls: { fn: string; args: unknown[] }[] = [];
let library: Illustration[] = [];
let uses: IllustrationUse[] = [];
let earlier: EarlierUse[] = [];
const opened: unknown[] = [];

function illustration(id: number, title: string, patch: Partial<Illustration> = {}): Illustration {
  return { id, uid: `uid${String(id).padStart(8, '0')}`, kind: 'story', title, body: `${title} body`, source: '', tags: [], passages: [], createdAt: 0, updatedAt: 0, ...patch };
}

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  illustrationApi: {
    search: (q: IllustrationQuery) => {
      calls.push({ fn: 'search', args: [q] });
      return Promise.resolve({ items: library, total: library.length });
    },
    tags: () => Promise.resolve([{ tag: 'Leid', count: 2 }]),
    create: (input: IllustrationInput) => {
      calls.push({ fn: 'create', args: [input] });
      return Promise.resolve(illustration(99, input.title));
    },
    update: (id: number, input: IllustrationInput) => {
      calls.push({ fn: 'update', args: [id, input] });
      return Promise.resolve(illustration(id, input.title));
    },
    delete: (id: number) => {
      calls.push({ fn: 'delete', args: [id] });
      return Promise.resolve();
    },
    uses: (uid: string, exclude: number | null) => {
      calls.push({ fn: 'uses', args: [uid, exclude] });
      return Promise.resolve(uses);
    },
    byUids: () => Promise.resolve([]),
  },
  preachingApi: {
    earlier: (ranges: CanonSpan[]) => {
      calls.push({ fn: 'earlier', args: [ranges] });
      return Promise.resolve(earlier);
    },
  },
}));
vi.mock('../../app/workspaceApi', async (orig) => ({
  ...(await orig<typeof import('../../app/workspaceApi')>()),
  openPanel: (...args: unknown[]) => opened.push(args),
  openDossier: () => undefined,
}));

const { TimingBar } = await import('./TimingBar');
const { PassagePanel } = await import('./PassagePanel');
const { IllustrationLibrary, parsePassageField, parseTags } = await import('./IllustrationLibrary');

const LANGS: UiLang[] = ['de', 'en', 'pl'];
const ROM_8_28 = { canonFrom: 45_008_028, canonTo: 45_008_028 };
const JOHN_3_16 = { canonFrom: 43_003_016, canonTo: 43_003_016 };

beforeEach(() => {
  calls.length = 0;
  opened.length = 0;
  library = [];
  uses = [];
  earlier = [];
});
afterEach(cleanup);

function lang(l: UiLang) {
  useSettings.setState({ uiLang: l });
}

describe('TimingBar (DE/EN/PL)', () => {
  const est = (totalSeconds: number) => ({ wpm: 120, sections: [], totalSeconds, unknown: 0 });
  const texts = {
    de: { total: '≈ 24 Min.', over: 'Etwa 4 Min. länger als das Ziel.', on: 'Passt zum Ziel.', under: 'Noch etwa 10 Min. Luft bis zum Ziel.' },
    en: { total: '≈ 24 min', over: 'About 4 min longer than the target.', on: 'Fits the target.', under: 'About 10 min to spare before the target.' },
    pl: { total: '≈ 24 min', over: 'Ok. 4 min dłużej niż cel.', on: 'Mieści się w celu.', under: 'Zostało jeszcze ok. 10 min do celu.' },
  };
  for (const l of LANGS) {
    it(`shows the total and a gentle note against the target (${l})`, () => {
      lang(l);
      const noop = () => undefined;
      const { rerender } = render(<TimingBar estimate={est(24 * 60)} edition="LUT1912" wpm={undefined} defaultWpm={115} targetMin={20} onWpm={noop} onTarget={noop} />);
      expect(screen.getByText(texts[l].total)).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe(texts[l].over);
      rerender(<TimingBar estimate={est(21 * 60)} edition="LUT1912" wpm={undefined} defaultWpm={115} targetMin={20} onWpm={noop} onTarget={noop} />);
      expect(screen.getByRole('status').textContent).toBe(texts[l].on);
      rerender(<TimingBar estimate={est(10 * 60)} edition="LUT1912" wpm={undefined} defaultWpm={115} targetMin={20} onWpm={noop} onTarget={noop} />);
      expect(screen.getByRole('status').textContent).toBe(texts[l].under);
      rerender(<TimingBar estimate={est(10 * 60)} edition="LUT1912" wpm={undefined} defaultWpm={115} targetMin={undefined} onWpm={noop} onTarget={noop} />);
      expect(screen.queryByRole('status')).toBeNull();
    });
  }

  it('commits whole numbers in bounds and clears with an empty field', () => {
    lang('en');
    const wpm: (number | null)[] = [];
    const target: (number | null)[] = [];
    render(<TimingBar estimate={est(600)} edition="KJV" wpm={130} defaultWpm={135} targetMin={undefined} onWpm={(v) => wpm.push(v)} onTarget={(v) => target.push(v)} />);
    const [rate, goal] = screen.getAllByRole('spinbutton') as HTMLInputElement[];
    expect(rate!.value).toBe('130');
    expect(goal!.placeholder).toBe('–');
    fireEvent.change(rate!, { target: { value: '142.6' } });
    fireEvent.blur(rate!);
    fireEvent.change(rate!, { target: { value: '9999' } });
    fireEvent.blur(rate!);
    expect(rate!.value).toBe('130');
    fireEvent.change(rate!, { target: { value: '' } });
    fireEvent.keyDown(rate!, { key: 'Enter' });
    fireEvent.change(goal!, { target: { value: '25' } });
    fireEvent.blur(goal!);
    expect(wpm).toEqual([143, null]);
    expect(target).toEqual([25]);
  });
});

describe('PassagePanel (DE/EN/PL)', () => {
  const labels = { de: ['Röm 8,28', 'Joh 3,16'], en: ['Rom 8:28', 'John 3:16'], pl: ['Rz 8,28', 'J 3,16'] };
  const heads = { de: 'Zitierte Stellen (2)', en: 'Cited passages (2)', pl: 'Cytowane fragmenty (2)' };
  const aloud = { de: 'wird vorgelesen · 21 Wörter', en: 'read aloud · 21 words', pl: 'odczytywany · słowa: 21' };
  for (const l of LANGS) {
    it(`lists every cited passage with its read-aloud length and opens it in the reader (${l})`, async () => {
      lang(l);
      earlier = [{ entryId: 1, heldAt: new Date(2026, 10, 3, 12).getTime(), title: 'Advent', place: 'Raków', kind: 'manual', range: [45_008_000, 45_008_999], asked: [45_008_028, 45_008_028] }];
      render(<PassagePanel ranges={[ROM_8_28, JOHN_3_16]} readAloud={new Map([['45008028-45008028', 21]])} group="B" onClose={() => undefined} />);
      expect(screen.getByText(heads[l])).toBeTruthy();
      expect(screen.getByText(labels[l][0]!)).toBeTruthy();
      expect(screen.getByText(labels[l][1]!)).toBeTruthy();
      expect(screen.getByText(aloud[l])).toBeTruthy();
      // the preaching-log hint per passage
      await waitFor(() => expect(document.querySelectorAll('.sermon-passage-repeat').length).toBe(2));
      expect(document.querySelector('.sermon-passage-repeat')!.textContent).toContain('Advent');
      const open = screen.getAllByRole('button', { name: new RegExp(labels[l][1]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })[0]!;
      fireEvent.click(open);
      expect(useLinks.getState().passage.B).toMatchObject({ book: 43, chapter: 3, verse: 16 });
      expect(opened).toEqual([['reader', {}, { reuse: true }]]);
    });
  }

  it('says when the sermon cites nothing', () => {
    lang('de');
    render(<PassagePanel ranges={[]} readAloud={new Map()} group={null} onClose={() => undefined} />);
    expect(screen.getByText('Die Predigt zitiert noch keine Stelle.')).toBeTruthy();
  });
});

describe('IllustrationLibrary (DE/EN/PL)', () => {
  const local = {
    de: 'Die Sammlung bleibt auf diesem Gerät (wird nicht synchronisiert) und ist in Sicherungen enthalten.',
    en: 'The library stays on this device (it is not synced) and is included in backups.',
    pl: 'Zbiór zostaje na tym urządzeniu (nie jest synchronizowany) i jest zawarty w kopiach zapasowych.',
  };
  const empty = { de: 'Noch keine Illustrationen gespeichert.', en: 'No illustrations saved yet.', pl: 'Brak zapisanych ilustracji.' };
  const insert = { de: 'Einfügen', en: 'Insert', pl: 'Wstaw' };
  const used = { de: 'Verwendung', en: 'Used', pl: 'Użycie' };
  const usedLine = {
    de: 'in „Advent“ (3.11.2026 in Raków)',
    en: 'in “Advent” (03/11/2026 in Raków)',
    pl: 'w „Advent” (3.11.2026, Raków)',
  };
  for (const l of LANGS) {
    it(`says it is local, lists, inserts and shows where an illustration was used (${l})`, async () => {
      lang(l);
      render(<IllustrationLibrary onInsert={() => undefined} onClose={() => undefined} />);
      expect(screen.getByText(local[l])).toBeTruthy();
      await screen.findByText(empty[l]);
      cleanup();

      library = [illustration(1, 'Der Weber', { tags: ['Leid'], passages: [[45_008_028, 45_008_028]], source: 'Eigene Erfahrung' })];
      uses = [{ documentId: 7, title: 'Advent', updatedAt: 0, held: [{ heldAt: new Date(2026, 10, 3, 12).getTime(), place: 'Raków', title: 'Advent' }] }];
      const inserted: Illustration[] = [];
      render(<IllustrationLibrary onInsert={(it) => inserted.push(it)} onClose={() => undefined} />);
      await screen.findByText('Der Weber');
      expect(screen.getByText('Eigene Erfahrung')).toBeTruthy();
      expect(screen.getByText('Leid')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: new RegExp(insert[l]) }));
      expect(inserted.map((i) => i.uid)).toEqual(['uid00000001']);
      fireEvent.click(screen.getByRole('button', { name: used[l] }));
      await screen.findByText(usedLine[l]);
      expect(calls.find((c) => c.fn === 'uses')!.args).toEqual(['uid00000001', null]);
    });
  }

  it('searches by text, tag and passage', async () => {
    lang('de');
    render(<IllustrationLibrary onInsert={() => undefined} onClose={() => undefined} />);
    await screen.findByText('Noch keine Illustrationen gespeichert.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Suchen (Text, Quelle, Schlagwort)' }), { target: { value: ' Weber ' } });
    await screen.findByRole('option', { name: 'Leid (2)' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Alle Schlagwörter' }), { target: { value: 'Leid' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Stelle' }), { target: { value: 'Röm 8' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(calls.filter((c) => c.fn === 'search').length).toBe(2));
    expect(calls.filter((c) => c.fn === 'search')[1]!.args[0]).toEqual({ text: 'Weber', tag: 'Leid', ranges: [[45_008_000, 45_008_999]] });
    await screen.findByText('Keine Illustration gefunden.');
  });

  it('filters by a passage typed in another language (English UI, German book name)', async () => {
    lang('en');
    render(<IllustrationLibrary onInsert={() => undefined} onClose={() => undefined} />);
    const field = await screen.findByRole('textbox', { name: 'Passage' });
    fireEvent.change(field, { target: { value: 'Rz 8' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(calls.filter((c) => c.fn === 'search').length).toBe(2));
    expect(calls.filter((c) => c.fn === 'search')[1]!.args[0]).toEqual({ text: '', tag: null, ranges: [[45_008_000, 45_008_999]] });
  });

  it('creates an illustration with tags and passages', async () => {
    lang('pl');
    render(<IllustrationLibrary onInsert={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /Nowa ilustracja/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tytuł' }), { target: { value: 'Tkacz' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Własny tekst' }), { target: { value: 'Widzimy tylko spód.' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Tagi (oddzielone przecinkami)' }), { target: { value: 'cierpienie, Cierpienie, nadzieja' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Fragmenty (opcjonalnie)' }), { target: { value: 'Rz 8,28; J 3,16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    await waitFor(() => expect(calls.some((c) => c.fn === 'create')).toBe(true));
    expect(calls.find((c) => c.fn === 'create')!.args[0]).toEqual({
      kind: 'illustration',
      title: 'Tkacz',
      body: 'Widzimy tylko spód.',
      source: '',
      tags: ['cierpienie', 'nadzieja'],
      passages: [
        [45_008_028, 45_008_028],
        [43_003_016, 43_003_016],
      ],
    });
  });

  it('parses passage and tag fields', () => {
    expect(parsePassageField('Röm 8,28; Joh 3,16', 'de')).toEqual({ spans: [[45_008_028, 45_008_028], [43_003_016, 43_003_016]], bad: null });
    expect(parsePassageField('Röm 8,28; Quatsch', 'de').bad).toBe('Quatsch');
    expect(parsePassageField('', 'en')).toEqual({ spans: [], bad: null });
    expect(parseTags(' a, A ,b,, ')).toEqual(['a', 'b']);
  });
});
