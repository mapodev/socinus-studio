// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { ChapterRef, Coverage, CoverageQuery, PlanDayChapters } from '../../ipc/api';
import type { PanelProps } from '../registry';
import { timingScale } from '../../testing/budget';

const calls: { fn: string; args: unknown[] }[] = [];
let coverage: Coverage;
const opened: unknown[][] = [];

function empty(): Coverage {
  return { chapters: [], works: [], readings: 0, activeDays: 0, streak: { current: 0, longest: 0 }, editions: [], total: 0 };
}

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => false,
  userApi: {
    plans: () => {
      calls.push({ fn: 'plans', args: [] });
      return Promise.resolve([{ planId: 'nt-90', startDay: 20_000, active: true, completed: [{ day: 1, completedAt: 5 }] }]);
    },
  },
  readingApi: {
    coverage: (q: CoverageQuery) => {
      calls.push({ fn: 'coverage', args: [q] });
      return Promise.resolve(coverage);
    },
    mark: (chapters: ChapterRef[], version: string | null) => {
      calls.push({ fn: 'mark', args: [chapters, version] });
      return Promise.resolve(chapters.length);
    },
    unmark: (chapters: ChapterRef[]) => {
      calls.push({ fn: 'unmark', args: [chapters] });
      return Promise.resolve(chapters.length);
    },
    countPlans: (days: PlanDayChapters[]) => {
      calls.push({ fn: 'countPlans', args: [days] });
      return Promise.resolve(3);
    },
    unmarkWork: (work: string, lang: string) => {
      calls.push({ fn: 'unmarkWork', args: [work, lang] });
      return Promise.resolve(2);
    },
    reset: () => {
      calls.push({ fn: 'reset', args: [] });
      return Promise.resolve(4);
    },
  },
}));

vi.mock('../../app/workspaceApi', async (orig) => ({
  ...(await orig<typeof import('../../app/workspaceApi')>()),
  openPanel: (...args: unknown[]) => opened.push(args),
}));

const { ProgressPanel } = await import('./ProgressPanel');

function props(): PanelProps {
  return { params: {}, api: { updateParameters: vi.fn(), id: 'p', title: 'x' } } as unknown as PanelProps;
}

beforeEach(() => {
  calls.length = 0;
  opened.length = 0;
  coverage = {
    ...empty(),
    chapters: [
      { book: 1, chapter: 1, count: 3, lastAt: Date.UTC(2026, 11, 1) },
      { book: 43, chapter: 3, count: 1, lastAt: Date.UTC(2026, 11, 2) },
    ],
    works: [{ work: 'rakower-katechismus', lang: 'de', sections: 2, count: 2, lastAt: Date.UTC(2026, 11, 3), workId: 7, title: 'Rakower Katechismus' }],
    readings: 6,
    activeDays: 3,
    streak: { current: 2, longest: 5 },
    editions: ['KJV', 'LUT1912'],
    total: 6,
  };
  useSettings.setState({ uiLang: 'de' });
});
afterEach(cleanup);

// Every test renders the whole grid (1,189 chapter cells) several times: about 1 s alone on a desktop,
// over 5 s measured in the parallel full run beside a build; the limit leaves room for the slowest
// runner (× the timing scale, the load-tolerant 4 in the release runs).
describe('reading progress panel', { timeout: 10_000 * timingScale() }, () => {
  it.each([
    ['de', 'Lesefortschritt', '1 von 929 Kapiteln gelesen (0 %)', 'Serie: 2 Tage in Folge', 'Johannes 3: 1× gelesen'],
    ['en', 'Reading Progress', '1 of 929 chapters read (0 %)', 'Streak: 2 days in a row', 'John 3: read 1×'],
    ['pl', 'Postęp czytania', 'Przeczytano 1 z 929 rozdziałów (0 %)', 'Seria: 2 dni z rzędu', 'przeczytany 1×'],
  ] as const)('shows totals, streaks and labelled cells in %s', async (lang, title, ot, streak, cell) => {
    useSettings.setState({ uiLang: lang });
    render(<ProgressPanel {...props()} />);
    expect(screen.getByText(title)).toBeTruthy();
    await screen.findByText(streak);
    expect(screen.getAllByText(ot).length).toBeGreaterThan(0);
    const john3 = document.querySelector('[data-book="43"] [data-chapter="3"]')!;
    expect(john3.getAttribute('aria-label')).toContain(cell);
    expect(john3.getAttribute('data-level')).toBe('1');
    const gen1 = document.querySelector('[data-book="1"] [data-chapter="1"]')!;
    expect(gen1.getAttribute('data-count')).toBe('3');
    expect(gen1.textContent).toBe('13');
    expect(document.querySelectorAll('.progress-cell[data-chapter]').length).toBe(1189);
  });

  it('opens a chapter, and marks or unmarks it in marking mode', async () => {
    render(<ProgressPanel {...props()} />);
    await screen.findByText('Serie: 2 Tage in Folge');
    const cell = (b: number, c: number) => document.querySelector<HTMLButtonElement>(`[data-book="${b}"] [data-chapter="${c}"]`)!;
    fireEvent.click(cell(45, 8));
    expect(useLinks.getState().passage.A).toMatchObject({ book: 45, chapter: 8 });
    expect(opened[0]?.[0]).toBe('reader');
    fireEvent.click(screen.getByRole('button', { name: 'Markiermodus' }));
    expect(cell(45, 8).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(cell(45, 8));
    await waitFor(() => expect(calls.find((c) => c.fn === 'mark')?.args).toEqual([[{ book: 45, chapter: 8 }], null]));
    fireEvent.click(cell(1, 1));
    await waitFor(() => expect(calls.find((c) => c.fn === 'unmark')?.args).toEqual([[{ book: 1, chapter: 1 }]]));
    await screen.findByText('1Mo 1: als ungelesen markiert.');
  });

  it('marks typed passages and whole books, with the edition of the filter', async () => {
    render(<ProgressPanel {...props()} />);
    await screen.findByText('Serie: 2 Tage in Folge');
    fireEvent.change(screen.getByRole('combobox', { name: 'Ausgabe' }), { target: { value: 'KJV' } });
    await waitFor(() => expect((calls.filter((c) => c.fn === 'coverage').at(-1)!.args[0] as CoverageQuery).version).toBe('KJV'));
    const input = screen.getByPlaceholderText('z. B. 1Mo 1-11; Ps; Röm');
    fireEvent.change(input, { target: { value: '1Mo 1-3; Ps 23' } });
    fireEvent.click(screen.getByRole('button', { name: 'Als gelesen markieren' }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'mark')).toBeTruthy());
    expect(calls.find((c) => c.fn === 'mark')!.args).toEqual([[{ book: 1, chapter: 1 }, { book: 1, chapter: 2 }, { book: 1, chapter: 3 }, { book: 19, chapter: 23 }], 'KJV']);
    fireEvent.change(input, { target: { value: 'kein Text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Als gelesen markieren' }));
    await screen.findByText('Diese Stellen konnten nicht gelesen werden.');
    fireEvent.click(screen.getByRole('button', { name: 'Judas als gelesen markieren' }));
    await waitFor(() => expect(calls.filter((c) => c.fn === 'mark').at(-1)!.args[0]).toEqual([{ book: 65, chapter: 1 }]));
  });

  it('filters by period', async () => {
    render(<ProgressPanel {...props()} />);
    await screen.findByText('Serie: 2 Tage in Folge');
    expect((calls[0]!.args[0] as CoverageQuery).from).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Zeitraum' }), { target: { value: 'days30' } });
    await waitFor(() => expect((calls.filter((c) => c.fn === 'coverage').at(-1)!.args[0] as CoverageQuery).from).toBeGreaterThan(Date.now() - 31 * 86_400_000));
  });

  it('lists works, counts reading plans, takes the phone progress over and resets after asking', async () => {
    render(<ProgressPanel {...props()} />);
    await screen.findByText('Serie: 2 Tage in Folge');
    const work = document.querySelector('[data-work="rakower-katechismus"]') as HTMLElement;
    expect(within(work).getByText(/Rakower Katechismus: 2 Abschnitte gelesen/)).toBeTruthy();
    fireEvent.click(within(work).getByText(/Rakower Katechismus/));
    expect(opened.at(-1)).toEqual(['work', { workId: 7 }, { reuse: true }]);
    fireEvent.click(within(work).getByRole('button', { name: 'Gelesene Abschnitte entfernen' }));
    await waitFor(() => expect(calls.find((c) => c.fn === 'unmarkWork')?.args).toEqual(['rakower-katechismus', 'de']));

    fireEvent.click(screen.getByRole('button', { name: 'Abgehakte Lesetage übernehmen' }));
    await screen.findByText('Lesepläne übernommen: 3 Kapitel neu.');
    const days = calls.find((c) => c.fn === 'countPlans')!.args[0] as PlanDayChapters[];
    expect(days[0]).toMatchObject({ planId: 'nt-90', day: 1 });
    expect(days[0]!.chapters.length).toBeGreaterThan(0);

    // the phone's readings arrive through sync (format 1.2): no import offer any more
    expect(screen.queryByRole('button', { name: /vom Handy/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Lesefortschritt zurücksetzen …' }));
    expect(screen.getByText(/Den gesamten Lesefortschritt \(6 Lesungen\) löschen\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(calls.some((c) => c.fn === 'reset')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Lesefortschritt zurücksetzen …' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zurücksetzen' }));
    await screen.findByText('Lesefortschritt zurückgesetzt.');
    expect(calls.filter((c) => c.fn === 'reset')).toHaveLength(1);
  });

  it('shows the empty hint and no reset without readings', async () => {
    coverage = empty();
    render(<ProgressPanel {...props()} />);
    await screen.findByText(/Noch nichts gelesen in diesem Zeitraum/);
    expect(screen.queryByRole('button', { name: /vom Handy/ })).toBeNull();
    expect((screen.getByRole('button', { name: 'Lesefortschritt zurücksetzen …' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('switches the automatic marks', async () => {
    const { useReadSettings } = await import('./settings');
    render(<ProgressPanel {...props()} />);
    const box = screen.getByRole('checkbox', { name: 'Kapitel und Abschnitte automatisch als gelesen markieren' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(useReadSettings.getState().auto).toBe(false);
    expect((screen.getByRole('spinbutton', { name: 'Mindestens offen (Sekunden)' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(box);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Mindestens offen (Sekunden)' }), { target: { value: '90' } });
    expect(useReadSettings.getState().seconds).toBe(90);
  });
});
