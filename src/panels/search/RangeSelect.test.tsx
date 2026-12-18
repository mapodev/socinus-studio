// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { timingScale } from '../../testing/budget';

const h = vi.hoisted(() => ({
  ranges: [{ id: 1, name: 'Paulus', spec: 'Röm', spans: [[45_000_000, 45_999_999]] }] as unknown[],
  changed: [] as ((e: { payload: { area: string } }) => void)[],
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => (cmd === 'search_ranges' ? h.ranges : null),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, cb: (e: { payload: { area: string } }) => void) => {
    h.changed.push(cb);
    return () => undefined;
  },
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

import { RangeSelect, useSavedRanges } from './RangeSelect';

function Names() {
  const [list] = useSavedRanges();
  return <p data-testid="names">{list.map((r) => r.name).join(',')}</p>;
}

describe('useSavedRanges', () => {
  it('shows a range brought back by Undo (user-data-changed for searches)', async () => {
    render(<Names />);
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe('Paulus'));
    h.ranges = [...h.ranges, { id: 2, name: 'Evangelien', spec: 'Mt–Joh', spans: [[40_000_000, 43_999_999]] }];
    await act(async () => {
      for (const cb of h.changed) cb({ payload: { area: 'searches' } });
    });
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe('Paulus,Evangelien'));
  });
});

describe('range manager', () => {
  it('does not save a range with a part it did not understand', async () => {
    render(<RangeSelect value="" onChange={() => undefined} />);
    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: '__manage' } });
    fireEvent.change(await screen.findByLabelText('Name', {}, { timeout: 2000 * timingScale() }), { target: { value: 'Test' } });
    const spec = screen.getByLabelText(/^(Stellen|Passages)$/);
    fireEvent.change(spec, { target: { value: 'Röm; Xyzbuch 4' } });
    expect((screen.getByText(/^(Speichern|Save)$/).closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(spec, { target: { value: 'Röm; Gal' } });
    expect((screen.getByText(/^(Speichern|Save)$/).closest('button') as HTMLButtonElement).disabled).toBe(false);
  });
});
