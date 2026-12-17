// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { Quiz, QuizGenRequest, QuizInput, QuizQuestion } from '../../ipc/api';
import type { PanelProps } from '../registry';

const calls: { fn: string; args: unknown[] }[] = [];
let stored: Quiz[] = [];

const gap: QuizQuestion = {
  id: 'g1',
  kind: 'gap',
  prompt: 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum _____ dienen (Römer 8,28)',
  options: ['Besten', 'Leiden', 'Frieden'],
  answer: 0,
  range: [45008028, 45008028],
  verse: 'Wir wissen aber, daß denen, die Gott lieben, alle Dinge zum Besten dienen.',
  points: 1,
  note: '',
};

function quiz(id: number, title: string, patch: Partial<Quiz['body']> = {}): Quiz {
  return { id, uid: `uid-${id}-abcdef`, title, body: { version: '', lang: 'de', seconds: 20, teams: [], questions: [], ...patch }, createdAt: 0, updatedAt: id };
}

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => false,
  api: {
    listVersions: () =>
      Promise.resolve([
        { code: 'LUT1912', lang: 'de', title: 'Luther 1912', license: '', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
        { code: 'KJV', lang: 'en', title: 'King James', license: '', attribution: '', protected: false, testaments: ['OT', 'NT'], module: false, short: '' },
        { code: 'M_LXXG', lang: 'grc', title: 'LXX', license: '', attribution: '', protected: false, testaments: ['OT'], module: false, short: '' },
      ]),
    pdfOpen: (...args: unknown[]) => {
      calls.push({ fn: 'pdfOpen', args });
      return Promise.resolve({ path: '/tmp/x.pdf' });
    },
  },
  userApi: {
    listCollections: () => Promise.resolve([]),
    collectionItems: () => Promise.resolve([]),
  },
  quizApi: {
    list: () => Promise.resolve(stored.map((q) => ({ id: q.id, title: q.title, questions: q.body.questions.length, updatedAt: q.updatedAt }))),
    get: (id: number) => {
      const q = stored.find((x) => x.id === id);
      return q ? Promise.resolve(q) : Promise.reject(new Error('not found'));
    },
    create: (input: QuizInput) => {
      calls.push({ fn: 'create', args: [input] });
      const q = { ...quiz(9, input.title), body: input.body };
      stored.push(q);
      return Promise.resolve(q);
    },
    update: (id: number, input: QuizInput) => {
      calls.push({ fn: 'update', args: [id, input] });
      const q = { ...quiz(id, input.title), body: input.body };
      stored = stored.map((x) => (x.id === id ? q : x));
      return Promise.resolve(q);
    },
    delete: (id: number) => {
      calls.push({ fn: 'delete', args: [id] });
      stored = stored.filter((x) => x.id !== id);
      return Promise.resolve();
    },
    generate: (request: QuizGenRequest) => {
      calls.push({ fn: 'generate', args: [request] });
      return Promise.resolve([gap]);
    },
  },
}));

vi.mock('../slides/SlideCanvas', () => ({
  SlideCanvas: ({ label }: { label?: string }) => <div className="slide-canvas-mock" aria-label={label} />,
}));

const { QuizPanel, quizEditions } = await import('./QuizPanel');
const { unsavedWork } = await import('../../app/unsaved');
const { useQuizSession } = await import('./session');

function props(params: Record<string, unknown> = {}): PanelProps {
  return { params, api: { updateParameters: vi.fn(), id: 'p', title: 'x' } } as unknown as PanelProps;
}

beforeEach(() => {
  calls.length = 0;
  stored = [quiz(1, 'Römer 8')];
  useSettings.setState({ uiLang: 'de', defaultVersion: 'LUT1912' });
  useQuizSession.setState({ quiz: null, state: null, presenting: false, streaming: false });
});
afterEach(cleanup);

describe('quiz panel', () => {
  it.each([
    ['de', 'Bibelquiz', 'Neues Quiz', 'Fragen: 0'],
    ['en', 'Bible Quiz', 'New Quiz', 'Questions: 0'],
    ['pl', 'Quiz biblijny', 'Nowy quiz', 'Pytania: 0'],
  ] as const)('lists the quizzes in %s', async (lang, title, add, count) => {
    useSettings.setState({ uiLang: lang });
    render(<QuizPanel {...props()} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByRole('button', { name: add })).toBeTruthy();
    await screen.findByText('Römer 8');
    expect(screen.getByText(count)).toBeTruthy();
  });

  it('offers only full free Bibles as editions', () => {
    const v = (code: string, module = false) => ({ code, lang: 'de', title: code, license: '', attribution: '', protected: false, testaments: [], module, short: '' });
    expect(quizEditions([v('LUT1912'), v('M_LXXG'), v('U_MINE', true), v('KJV')]).map((e) => e.code)).toEqual(['LUT1912', 'KJV']);
  });

  it('creates a quiz and deletes one after asking', async () => {
    render(<QuizPanel {...props()} />);
    await screen.findByText('Römer 8');
    fireEvent.click(screen.getByText('Löschen'));
    expect(screen.getByText('Quiz „Römer 8“ löschen?')).toBeTruthy();
    fireEvent.click(screen.getAllByText('Löschen').at(-1)!);
    await waitFor(() => expect(calls.some((c) => c.fn === 'delete')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Neues Quiz' }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'create')?.args[0]).toMatchObject({ title: 'Neues Quiz', body: { lang: 'de', questions: [] } }));
    await screen.findByText('Entwürfe aus der Bibel erzeugen');
  });

  it('generates drafts from a passage and saves them into the quiz', async () => {
    render(<QuizPanel {...props({ quizId: 1 })} />);
    const passage = await screen.findByLabelText('Bibelstelle(n), z. B. Röm 8; Joh 3,16-21');
    await waitFor(() => expect(screen.getAllByRole('option', { name: 'Luther 1912' }).length).toBeGreaterThan(0));
    expect(screen.queryByRole('option', { name: 'LXX' })).toBeNull();
    fireEvent.change(passage, { target: { value: 'Röm 8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Erzeugen' }));
    await waitFor(() => expect(calls.some((c) => c.fn === 'update')).toBe(true));
    const req = calls.find((c) => c.fn === 'generate')!.args[0] as QuizGenRequest;
    expect(req).toMatchObject({ version: 'LUT1912', ranges: [[45008000, 45008999]], kinds: ['gap', 'trueFalse', 'reference', 'book'], count: 10, lang: 'de' });
    const [, saved] = calls.find((c) => c.fn === 'update')!.args as [number, QuizInput];
    expect(saved.body.version).toBe('LUT1912');
    expect(saved.body.questions).toEqual([{ ...gap, id: 'q1' }]);
    await screen.findByText('1 Fragen hinzugefügt – bitte prüfen und bearbeiten.');
    expect(screen.getByDisplayValue(gap.prompt)).toBeTruthy();
  });

  it('says what is wrong instead of generating', async () => {
    render(<QuizPanel {...props({ quizId: 1 })} />);
    await screen.findByLabelText('Bibelstelle(n), z. B. Röm 8; Joh 3,16-21');
    fireEvent.click(screen.getByRole('button', { name: 'Erzeugen' }));
    await screen.findByText('Bitte eine Bibelstelle eingeben oder eine Versliste wählen.');
    expect(calls.some((c) => c.fn === 'generate')).toBe(false);
  });

  it('edits questions by hand and refuses to save an incomplete one', async () => {
    render(<QuizPanel {...props({ quizId: 1 })} />);
    await screen.findByText('Frage hinzufügen');
    fireEvent.click(screen.getByText('Frage hinzufügen'));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await screen.findByText('Frage 1: Der Fragetext fehlt.');
    expect(calls.some((c) => c.fn === 'update')).toBe(false);
    fireEvent.change(screen.getByLabelText('Frage'), { target: { value: 'Wer baute die Arche?' } });
    fireEvent.change(screen.getByLabelText('Antwort A'), { target: { value: 'Noah' } });
    fireEvent.change(screen.getByLabelText('Antwort B'), { target: { value: 'Mose' } });
    fireEvent.change(screen.getByLabelText('Teams (eins pro Zeile)'), { target: { value: 'Rot\n\nBlau ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(calls.some((c) => c.fn === 'update')).toBe(true));
    const [, saved] = calls.find((c) => c.fn === 'update')!.args as [number, QuizInput];
    expect(saved.body.teams).toEqual(['Rot', 'Blau']);
    expect(saved.body.questions[0]).toMatchObject({ kind: 'choice', prompt: 'Wer baute die Arche?', options: ['Noah', 'Mose'], answer: 0 });
  });

  it.each([
    ['de', 'Vorführen', 'Lösung zeigen', 'Weiter', '+1 für Rot'],
    ['en', 'Present', 'Reveal answer', 'Next', '+1 for Rot'],
    ['pl', 'Prezentuj', 'Pokaż odpowiedź', 'Dalej', '+1 dla: Rot'],
  ] as const)('presents a quiz with countdown, reveal and points in %s', async (lang, presentLabel, reveal, nextLabel, plus) => {
    useSettings.setState({ uiLang: lang });
    stored = [quiz(1, 'Römer 8', { version: 'LUT1912', teams: ['Rot', 'Blau'], questions: [gap] })];
    const { container } = render(<QuizPanel {...props({ quizId: 1 })} />);
    fireEvent.click(await screen.findByRole('button', { name: presentLabel }));
    await waitFor(() => expect(container.querySelector('.quiz-presenter')).toBeTruthy());
    const root = () => container.querySelector('.quiz-presenter')!;
    expect(root().getAttribute('data-phase')).toBe('title');
    fireEvent.click(screen.getByRole('button', { name: nextLabel }));
    expect(root().getAttribute('data-phase')).toBe('question');
    expect(screen.getByRole('timer').textContent).toBe('0:20');
    fireEvent.click(screen.getByRole('button', { name: reveal }));
    expect(root().getAttribute('data-phase')).toBe('answer');
    fireEvent.click(container.querySelector(`button.quiz-plus[aria-label="${plus}"]`)!);
    // keys while focus is in the presenter: 2 awards the question's points to team 2, → goes on
    (root() as HTMLElement).focus();
    act(() => {
      fireEvent.keyDown(window, { key: '2' });
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(useQuizSession.getState().state).toMatchObject({ phase: 'verse', scores: [1, 1] });
    expect(container.querySelectorAll('.quiz-score')[0]!.textContent).toBe('1');
  });

  it('prints the quiz sheet and the answer key through the document template', async () => {
    stored = [quiz(1, 'Römer 8', { version: 'LUT1912', questions: [gap, { ...gap, id: 'g2', kind: 'trueFalse', options: [], answer: 1 }] })];
    render(<QuizPanel {...props({ quizId: 1 })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quizblatt drucken' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lösungsblatt drucken' }));
    await waitFor(() => expect(calls.filter((c) => c.fn === 'pdfOpen')).toHaveLength(2));
    const [sheet, key] = calls.filter((c) => c.fn === 'pdfOpen').map((c) => c.args);
    expect(sheet![0]).toBe('document');
    const sheetBlocks = (sheet![1] as { blocks: { kind: string; text: string }[] }).blocks;
    expect(sheetBlocks.map((b) => b.text)).toEqual([
      'Name, Gruppe: ________________________',
      `1. Welches Wort fehlt? ${gap.prompt}`,
      '☐ A) Besten',
      '☐ B) Leiden',
      '☐ C) Frieden',
      `2. Wahr oder falsch? ${gap.prompt}`,
      '☐ Wahr',
      '☐ Falsch',
    ]);
    // the sheet never carries the verse text; the key embeds the verse by reference only
    expect(JSON.stringify(sheet)).not.toContain(gap.verse);
    expect(key![1]).toMatchObject({ title: 'Römer 8 – Lösungen', versions: ['LUT1912'] });
    const keyBlocks = (key![1] as { blocks: unknown[] }).blocks;
    expect(keyBlocks).toEqual([
      { kind: 'ordered', level: 1, text: '1. A) Besten' },
      { kind: 'embed', level: 0, text: '', anchor: { type: 'bible', version: 'LUT1912', canonFrom: 45008028, canonTo: 45008028 } },
      { kind: 'ordered', level: 1, text: '2. Falsch' },
      { kind: 'embed', level: 0, text: '', anchor: { type: 'bible', version: 'LUT1912', canonFrom: 45008028, canonTo: 45008028 } },
    ]);
    expect(JSON.stringify(key)).not.toContain(gap.verse);
  });

  // Owner decision 2026-12-17: no autosave; unsaved changes are announced to quit, window and
  // panel close, and going back to the list asks first.
  it('announces unsaved changes and asks before leaving them', async () => {
    const confirm = vi.fn((_message?: string) => true);
    window.confirm = confirm;
    render(<QuizPanel {...props({ quizId: 1 })} />);
    const title = await screen.findByDisplayValue('Römer 8');
    expect(unsavedWork()).toEqual([]);
    fireEvent.change(title, { target: { value: 'Römer 8 neu' } });
    expect(unsavedWork()).toEqual([{ title: 'Quiz „Römer 8 neu“', panelId: 'p' }]);
    expect(unsavedWork('p')).toHaveLength(1);
    expect(unsavedWork('other')).toHaveLength(0);
    // Back: "Cancel" keeps the editor and the changes.
    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByText(/Alle Quiz/));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(String(confirm.mock.calls[0]![0])).toContain('Nicht gespeicherte Änderungen: Quiz „Römer 8 neu“.');
    expect(screen.getByDisplayValue('Römer 8 neu')).toBeTruthy();
    // Saved: nothing is announced, Back does not ask.
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(unsavedWork()).toEqual([]));
    fireEvent.click(screen.getByText(/Alle Quiz/));
    await screen.findByText('Neues Quiz');
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('drops the changes on Back only when the user agrees, and unregisters on unmount', async () => {
    const confirm = vi.fn((_message?: string) => true);
    window.confirm = confirm;
    const { unmount } = render(<QuizPanel {...props({ quizId: 1 })} />);
    fireEvent.change(await screen.findByDisplayValue('Römer 8'), { target: { value: 'Entwurf' } });
    fireEvent.click(screen.getByText(/Alle Quiz/));
    await screen.findByText('Neues Quiz');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.fn === 'update')).toBe(false);
    expect(unsavedWork()).toEqual([]);
    render(<QuizPanel {...props({ quizId: 1 })} />);
    fireEvent.change((await screen.findAllByDisplayValue('Römer 8'))[0]!, { target: { value: 'Entwurf 2' } });
    expect(unsavedWork()).toHaveLength(1);
    cleanup();
    unmount();
    expect(unsavedWork()).toEqual([]);
  });
});
