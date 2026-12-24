// @vitest-environment happy-dom
/** Trainer panel (N13) in DE, EN and PL: deck creation, a vocabulary round by keyboard, a parsing item with feedback. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { setDockApi } from '../../app/workspaceApi';
import type { DeckWords, ParseSet, TrainerState, VocabCard } from '../../ipc/api';
import type { PanelProps } from '../registry';
import './texts';

const h = vi.hoisted(() => ({
  state: vi.fn(),
  deckWords: vi.fn(),
  deckSave: vi.fn(),
  cardSave: vi.fn(),
  parseItems: vi.fn(),
  parseRecord: vi.fn(),
}));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    trainerApi: { ...h, deckDelete: vi.fn(), goalSet: vi.fn(), reset: vi.fn(), lookupAdd: vi.fn() },
    userApi: { ...real.userApi, listCollections: async () => [], collectionItems: async () => [] },
  };
});

const { TrainerPanel } = await import('./TrainerPanel');
const props = (params: PanelProps['params'] = {}) => ({ params, api: { id: 'tr', updateParameters: vi.fn() } }) as unknown as PanelProps;
const deck = { id: 1, name: 'NT ≥ 50×', spec: { kind: 'frequency', testament: 'NT', minTotal: 50 }, position: 0, createdAt: 1, updatedAt: 1 } as const;
const empty: TrainerState = { decks: [], cards: [], days: [], parse: [], goal: 20, lookups: 3 };
const words: DeckWords = {
  truncated: false,
  words: [
    { testament: 'NT', strong: 3056, lemma: 'λόγος', translit: 'logos', gloss: { text: 'word', lang: 'en', fallback: false }, count: 330, total: 330, first: 0 },
    { testament: 'NT', strong: 2316, lemma: 'θεός', translit: 'theos', gloss: { text: 'God', lang: 'en', fallback: false }, count: 1317, total: 1317, first: 0 },
  ],
};
const parseSet: ParseSet = {
  candidates: 4321,
  choices: { verb: { tense: ['aorist', 'imperfect', 'present'], voice: ['active', 'passive'], mood: ['indicative', 'subjunctive'], person: ['1', '3'], number: ['plural', 'singular'] } },
  items: [
    {
      canonId: 43_001_001,
      testament: 'NT',
      strong: 1510,
      surface: 'ἦν',
      lemma: 'εἰμί',
      translit: 'eimi',
      gloss: { text: 'to be', lang: 'en', fallback: false },
      category: 'verb',
      pos: 'verb',
      dims: ['tense', 'voice', 'mood', 'person', 'number'],
      answer: { tense: 'imperfect', voice: 'active', mood: 'indicative', person: '3', number: 'singular' },
      segs: [
        { t: 'Ἐν ἀρχῇ ', h: false },
        { t: 'ἦν', h: true },
        { t: ' ὁ λόγος', h: false },
      ],
      translation: { version: 'KJV', text: 'In the beginning was the Word' },
    },
  ],
};

beforeEach(() => {
  h.state.mockResolvedValue(empty);
  h.deckWords.mockResolvedValue(words);
  h.deckSave.mockImplementation(async (name: string, spec: unknown) => ({ ...deck, name, spec }));
  h.cardSave.mockImplementation(async (c: VocabCard) => ({ ...c, updatedAt: 5 }));
  h.parseItems.mockResolvedValue(parseSet);
  h.parseRecord.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each(['de', 'en', 'pl'] as UiLang[])('TrainerPanel (%s)', (lang) => {
  const T = (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);
  beforeEach(() => useSettings.setState({ uiLang: lang }));

  it('creates a frequency deck from the default form', async () => {
    render(<TrainerPanel {...props()} />);
    expect(await screen.findByText(T('trainer.noDecks'))).toBeTruthy();
    expect(screen.getByRole('tab', { name: T('trainer.tab.vocab') }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: T('trainer.create') }));
    await waitFor(() => expect(h.deckSave).toHaveBeenCalledTimes(1));
    expect(h.deckSave.mock.calls[0]).toEqual(['NT ≥ 50×', { kind: 'frequency', testament: 'NT', minTotal: 50, maxTotal: null }]);
    // An invalid number is refused with a message, nothing is saved.
    fireEvent.change(screen.getByLabelText(T('trainer.minTotal')), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: T('trainer.create') }));
    expect(await screen.findByText(T('trainer.badNumber'))).toBeTruthy();
    expect(h.deckSave).toHaveBeenCalledTimes(1);
  });

  it('runs a vocabulary round by keyboard', async () => {
    h.state.mockResolvedValue({ ...empty, decks: [deck] });
    render(<TrainerPanel {...props()} />);
    const start = await screen.findByRole('button', { name: T('trainer.start') });
    expect(screen.getByText(T('trainer.new', { n: 2 }))).toBeTruthy();
    fireEvent.click(start);
    expect(await screen.findByText('λόγος')).toBeTruthy();
    expect(screen.queryByText('word')).toBeNull();
    const card = document.querySelector('.tr-card')!;
    fireEvent.keyDown(card, { key: ' ' });
    expect(screen.getByText('word')).toBeTruthy();
    await act(async () => fireEvent.keyDown(card, { key: '3' }));
    expect(h.cardSave).toHaveBeenCalledTimes(1);
    expect(h.cardSave.mock.calls[0]![0]).toMatchObject({ testament: 'NT', strong: 3056, reps: 1, interval: 1, lastGrade: 2 });
    // Second card: "again" brings it back once at the end of the round.
    expect(await screen.findByText('θεός')).toBeTruthy();
    fireEvent.keyDown(document.querySelector('.tr-card')!, { key: ' ' });
    await act(async () => fireEvent.keyDown(document.querySelector('.tr-card')!, { key: '1' }));
    expect(screen.getByText(T('trainer.card', { i: 3, n: 3 }), { selector: '.tr-progress > span:first-child' })).toBeTruthy();
    fireEvent.keyDown(document.querySelector('.tr-card')!, { key: ' ' });
    await act(async () => fireEvent.keyDown(document.querySelector('.tr-card')!, { key: '4' }));
    expect(h.cardSave).toHaveBeenCalledTimes(3);
    expect(await screen.findByText(T('trainer.done', { n: 3 }))).toBeTruthy();
  });

  it('parses a form: choices, check, feedback with the verse', async () => {
    render(<TrainerPanel {...props()} />);
    const vocab = await screen.findByRole('tab', { name: T('trainer.tab.vocab') });
    fireEvent.keyDown(vocab, { key: 'ArrowRight' });
    const parseTab = screen.getByRole('tab', { name: T('trainer.tab.parse') });
    expect(parseTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(parseTab);
    fireEvent.click(screen.getByRole('button', { name: T('trainer.parse.start') }));
    expect(await screen.findByText('ἦν', { selector: '.tr-lemma' })).toBeTruthy();
    expect(h.parseItems.mock.calls[0]![0]).toMatchObject({ testament: 'NT', categories: ['verb'], minTotal: 50, count: 10, lang });
    // Incomplete: asked to choose everything.
    const form = document.querySelector('form.tr-parse') as HTMLFormElement;
    fireEvent.submit(form);
    expect(await screen.findByText(T('trainer.parse.missing'))).toBeTruthy();
    const pick = (dim: string, value: string) => fireEvent.click(form.querySelector(`input[name="0-${dim}"][value="${value}"]`)!);
    pick('tense', 'aorist');
    pick('voice', 'active');
    pick('mood', 'indicative');
    pick('person', '3');
    pick('number', 'singular');
    await act(async () => fireEvent.submit(form));
    const feedback = await waitFor(() => document.querySelector('.tr-feedback') as HTMLElement);
    expect(within(feedback).getByText(T('trainer.parse.wrong'))).toBeTruthy();
    expect(document.querySelector('.tr-verse mark')?.textContent).toBe('ἦν');
    expect(screen.getByText('In the beginning was the Word')).toBeTruthy();
    expect(document.querySelectorAll('.tr-dim.wrong')).toHaveLength(1);
    expect(h.parseRecord).toHaveBeenCalledWith('NT', 'verb', false, expect.any(Number));
    // Enter on "Next" ends the one-item round.
    fireEvent.click(screen.getByRole('button', { name: T('trainer.parse.next') }));
    expect(await screen.findByText(T('trainer.parse.finished', { right: 0, n: 1 }))).toBeTruthy();
  });

  it('shows progress with the local-only note', async () => {
    h.state.mockResolvedValue({ ...empty, days: [{ day: 1, kind: 'vocab', reviews: 3, correct: 2 }], parse: [{ testament: 'NT', category: 'participle', attempts: 4, correct: 3 }] });
    render(<TrainerPanel {...props()} />);
    fireEvent.click(await screen.findByRole('tab', { name: T('trainer.tab.progress') }));
    expect(screen.getByText(T('trainer.local'))).toBeTruthy();
    expect(screen.getByText(T('trainer.stats.parseRow', { right: 3, n: 4, p: 75 }))).toBeTruthy();
  });
});

describe('the word study of a vocabulary card', () => {
  it.each([
    ['C', 'C'],
    [null, 'A'],
  ] as const)('opens from a trainer in group %s in group %s', async (own, shown) => {
    useSettings.setState({ uiLang: 'en' });
    h.state.mockResolvedValue({ ...empty, decks: [deck] });
    const panel = { params: { group: 'B' } as Record<string, unknown>, api: { component: 'wordstudy', updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => {} } };
    setDockApi({ panels: [panel] } as never);
    render(<TrainerPanel {...props({ group: own })} />);
    fireEvent.click(await screen.findByRole('button', { name: translate('en', 'trainer.start') }));
    fireEvent.click(await screen.findByRole('button', { name: translate('en', 'trainer.show') }));
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'trainer.wordStudy') }));
    setDockApi(null);
    expect(useLinks.getState().word[shown]).toEqual({ testament: 'NT', strong: 3056 });
    expect(panel.params.group).toBe(shown);
  });
});
