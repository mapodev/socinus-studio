// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, ResolvedQuote } from '../../ipc/api';
import type { MemoryReview, MemoryVerse } from '../../ipc/memory';
import type { PanelProps } from '../registry';
import { timingScale } from '../../testing/budget';
import { dayNumber } from '../plans/plans';

const today = dayNumber(new Date());
const grades: { id: number; review: MemoryReview; session: string }[] = [];
const resolved: Anchor[][] = [];
let verses: MemoryVerse[] = [];

function verse(id: number, verseNo: number, over: Partial<MemoryVerse> = {}): MemoryVerse {
  return {
    id,
    version: 'KJV',
    canonFrom: 43_011_000 + verseNo,
    canonTo: 43_011_000 + verseNo,
    deck: 'John',
    ease: 2.5,
    interval: 0,
    reps: 0,
    lapses: 0,
    dueDay: today,
    lastDay: null,
    lastGrade: null,
    createdAt: id,
    updatedAt: id,
    ...over,
  };
}

/** Texts by canon ID, as `user_resolve_quotes` finds them (the edition's own chapter numbers do not matter). */
const TEXTS: Record<string, string> = {
  'KJV:43011025': 'Jesus said unto her, I am the resurrection, and the life.',
  'KJV:43011035': 'Jesus wept.',
  // Luther 1912 numbers Mal 4:1 as Mal 3:19; the canon ID is the same.
  'LUT1912:39004001': 'Denn siehe, es kommt ein Tag, der brennen soll wie ein Ofen.',
};

vi.mock('../../ipc/memory', () => ({
  memoryApi: {
    list: () => Promise.resolve(verses),
    grade: (id: number, review: MemoryReview, session: string) => {
      grades.push({ id, review, session });
      return Promise.resolve({ ...verse(id, 35), ...review });
    },
    add: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  },
}));

vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    api: {
      ...real.api,
      listVersions: () =>
        Promise.resolve([
          { code: 'KJV', short: 'KJV', title: 'King James', lang: 'en', protected: false },
          { code: 'LUT1912', short: 'LUT', title: 'Luther 1912', lang: 'de', protected: false },
        ]),
    },
    userApi: {
      ...real.userApi,
      resolveQuotes: (anchors: Anchor[]) => {
        resolved.push(anchors);
        return Promise.resolve(
          anchors.map((a): ResolvedQuote => {
            const text = a.type === 'bible' ? TEXTS[`${a.version}:${a.canonFrom}`] : undefined;
            return text && a.type === 'bible'
              ? { parts: [{ canonId: a.canonFrom, text }], source: String(a.version), protected: false, error: null }
              : { parts: [], source: '', protected: false, error: 'not in this edition' };
          }),
        );
      },
    },
  };
});

const { MemoryPanel } = await import('./MemoryPanel');

function props(): PanelProps {
  return { params: {}, api: { updateParameters: vi.fn() } } as unknown as PanelProps;
}

beforeEach(() => {
  grades.length = 0;
  resolved.length = 0;
  verses = [verse(1, 35), verse(2, 25)];
});
afterEach(cleanup);

describe('MemoryPanel', () => {
  it('practises with "type it": diff, suggested grade, SM-2 state sent per verse', async () => {
    render(<MemoryPanel {...props()} />);
    await screen.findAllByText(/John/);
    fireEvent.click(screen.getByRole('button', { name: /Eintippen|Type it|Wpisz/ }));
    const start = screen.getByRole('button', { name: /\(2\)/ });
    fireEvent.click(start);

    // First new verse (added first): John 11:35.
    const box = await screen.findByPlaceholderText(/Gedächtnis|memory|pamięci/);
    fireEvent.change(box, { target: { value: 'jesus WEPT' } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    // After checking, the card has the focus: 1–4 grade.
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('.mm-card')));
    const good = screen.getAllByRole('button').find((b) => b.classList.contains('g2'))!;
    expect(good.classList.contains('suggested')).toBe(true);
    await act(async () => fireEvent.click(good));
    expect(grades[0]).toEqual({
      id: 1,
      review: expect.objectContaining({ interval: 1, reps: 1, dueDay: today + 1, lastDay: today, lastGrade: 2 }),
      session: expect.any(String),
    });

    // Second verse: half typed, "again" suggested; grading ends the round after the repeat.
    const box2 = await screen.findByPlaceholderText(/Gedächtnis|memory|pamięci/);
    fireEvent.change(box2, { target: { value: 'Jesus said unto her' } });
    fireEvent.click(screen.getByRole('button', { name: /Prüfen|Check|Sprawdź/ }));
    expect(document.querySelectorAll('.mm-missing').length).toBeGreaterThan(0);
    const again = screen.getAllByRole('button').find((b) => b.classList.contains('g0'))!;
    expect(again.classList.contains('suggested')).toBe(true);
    await act(async () => fireEvent.click(again));
    expect(grades[1]!.review).toMatchObject({ reps: 0, interval: 1 });
    // The forgotten verse comes once more.
    await screen.findByPlaceholderText(/Gedächtnis|memory|pamięci/);
    fireEvent.click(screen.getByRole('button', { name: /Prüfen|Check|Sprawdź/ }));
    const easy = screen.getAllByRole('button').find((b) => b.classList.contains('g3'))!;
    await act(async () => fireEvent.click(easy));
    await waitFor(() => expect(document.querySelector('.mm-notice')?.textContent).toMatch(/3/));
    // Both texts in one call, by canon ID with the edition; every grade in one undo session.
    expect(resolved).toEqual([
      [
        { type: 'bible', version: 'KJV', canonFrom: 43_011_035, canonTo: 43_011_035 },
        { type: 'bible', version: 'KJV', canonFrom: 43_011_025, canonTo: 43_011_025 },
      ],
    ]);
    expect(grades.map((g) => g.session)).toEqual(Array(3).fill(grades[0]!.session));
    expect(grades[0]!.session).toMatch(/^practice:memory:\d+$/);
  });

  it('finds verses of editions with their own versification and skips missing texts', async () => {
    verses = [
      verse(3, 0, { version: 'LUT1912', canonFrom: 39_004_001, canonTo: 39_004_001, deck: 'Maleachi' }),
      verse(4, 0, { version: 'LUT1912', canonFrom: 39_004_007, canonTo: 39_004_007, deck: 'Maleachi' }),
    ];
    render(<MemoryPanel {...props()} />);
    await screen.findAllByText(/Maleachi/);
    fireEvent.click(screen.getByRole('button', { name: /\(2\)/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Aufdecken|Reveal|Odsłoń/ }));
    expect(screen.getByText(/es kommt ein Tag/)).toBeTruthy();
    expect(document.querySelector('.mm-verse')?.getAttribute('lang')).toBe('de');
    fireEvent.click(screen.getByRole('button', { name: /Überspringen|Skip|Pomiń/ }));
    // Not in this edition: no grading possible, but the card has the focus and can be skipped.
    await screen.findByText(/nicht verfügbar|not available|nie jest dostępny/);
    expect(document.activeElement).toBe(document.querySelector('.mm-card'));
    fireEvent.click(screen.getByRole('button', { name: /Überspringen|Skip|Pomiń/ }));
    await waitFor(() => expect(document.querySelector('.mm-notice')?.textContent).toMatch(/0/));
    expect(grades).toEqual([]);
  });

  it('cloze hides words until revealed', async () => {
    render(<MemoryPanel {...props()} />);
    await screen.findAllByText(/John/);
    fireEvent.click(screen.getByRole('button', { name: /Lückentext|Cloze|Luki/ }));
    fireEvent.click(screen.getByRole('button', { name: /\(2\)/ }));
    await waitFor(() => expect(document.querySelectorAll('.mm-gap').length).toBe(1), { timeout: 2000 * timingScale() });
    fireEvent.keyDown(document.querySelector('.mm-card')!, { key: ' ' });
    expect(screen.getByText('Jesus wept.')).toBeTruthy();
  });
});
