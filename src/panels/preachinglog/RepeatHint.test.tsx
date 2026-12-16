// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { CanonSpan, EarlierUse } from '../../ipc/api';

const asked: { ranges: CanonSpan[]; exclude: number | null }[] = [];
let answer: EarlierUse[] = [];

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  preachingApi: {
    earlier: (ranges: CanonSpan[], exclude: number | null) => {
      asked.push({ ranges, exclude });
      return Promise.resolve(answer);
    },
  },
}));

const { RepeatHint } = await import('./RepeatHint');

const ROM_8: CanonSpan = [45_008_000, 45_008_999];
function use(id: number, day: number, title: string, place = ''): EarlierUse {
  return { entryId: id, heldAt: new Date(2026, 10, day, 12).getTime(), title, place, kind: 'manual', range: ROM_8, asked: ROM_8 };
}

beforeEach(() => {
  asked.length = 0;
  answer = [];
  useSettings.setState({ uiLang: 'de' });
});
afterEach(cleanup);

describe('RepeatHint (duplicate passage warning)', () => {
  it('says when a passage was already used, with date, place and title', async () => {
    answer = [use(2, 3, 'Advent', 'Raków'), use(1, 1, 'Allerheiligen')];
    render(<RepeatHint ranges={[ROM_8]} />);
    await screen.findByText('Römer 8 wurde schon am 3.11.2026 in Raków verwendet: „Advent“.');
    expect(screen.getByText('Römer 8 wurde schon am 1.11.2026 verwendet: „Allerheiligen“.')).toBeTruthy();
    expect(screen.getByRole('note')).toBeTruthy();
    expect(asked).toEqual([{ ranges: [ROM_8], exclude: null }]);
  });

  it('counts the older uses beyond two', async () => {
    answer = [use(4, 4, 'D'), use(3, 3, 'C'), use(2, 2, 'B'), use(1, 1, 'A')];
    render(<RepeatHint ranges={[ROM_8]} />);
    await screen.findByText('Und 2-mal davor.');
    expect(screen.queryByText(/„B“/)).toBeNull();
  });

  it('shows nothing when the passage is new or no passage is given', async () => {
    const { container, rerender } = render(<RepeatHint ranges={[ROM_8]} />);
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(container.innerHTML).toBe('');
    rerender(<RepeatHint ranges={[]} />);
    expect(asked).toHaveLength(1);
  });

  it('asks once for the same passages and reads a chapter ending in verse 0 as the whole chapter', async () => {
    const { rerender } = render(<RepeatHint ranges={[[45_008_000, 45_008_000]]} exclude={5} />);
    rerender(<RepeatHint ranges={[[45_008_000, 45_008_000]]} exclude={5} />);
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual({ ranges: [ROM_8], exclude: 5 });
  });

  it('reads in English and Polish', async () => {
    answer = [use(2, 3, 'Advent', 'Kraków')];
    useSettings.setState({ uiLang: 'en' });
    const { unmount } = render(<RepeatHint ranges={[ROM_8]} />);
    await screen.findByText('Romans 8 was already used on 03/11/2026 in Kraków: “Advent”.');
    unmount();
    useSettings.setState({ uiLang: 'pl' });
    render(<RepeatHint ranges={[ROM_8]} />);
    await screen.findByText('Fragment List do Rzymian 8 był już użyty 3.11.2026 (Kraków): „Advent”.');
  });
});
