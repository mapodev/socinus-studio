// @vitest-environment happy-dom
/** A range typed into the search field (`in:…`) narrows the Bible search and is shown next to the filters. */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const h = vi.hoisted(() => ({ calls: [] as { cmd: string; args: Record<string, unknown> }[] }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    h.calls.push({ cmd, args });
    if (cmd === 'search_bible') return { total: 1, byBook: [], hits: [], more: false, protected: false, ms: 1 };
    if (cmd.startsWith('list_') || cmd === 'search_ranges' || cmd === 'saved_searches' || cmd === 'search_strong_entries') return [];
    return null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { SearchPanel } = await import('./SearchPanel');
const props = (params: Record<string, unknown>) => ({ params, api: { id: 's', title: 's', updateParameters: vi.fn(), onDidParametersChange: () => ({ dispose() {} }) } }) as unknown as PanelProps;
const bibleCalls = () => h.calls.filter((c) => c.cmd === 'search_bible');

beforeEach(() => {
  h.calls = [];
  useSettings.setState({ uiLang: 'de' });
});
afterEach(() => cleanup());

describe('range typed into the search field', () => {
  it('searches the rest of the query in the range and names it', async () => {
    render(<SearchPanel {...props({ tab: 'bible', query: 'Gnade in:Paulus' })} />);
    await waitFor(() => expect(bibleCalls().length).toBeGreaterThan(0));
    const { query, scope } = bibleCalls().at(-1)!.args as { query: { all: { text: string }[][] }; scope: { ranges: number[][] } };
    expect(query.all.flat().map((a) => a.text)).toEqual(['Gnade']);
    expect(scope.ranges).toEqual([[45_000_000, 57_999_999]]);
    expect(screen.getByText('Bereich aus der Eingabe: Paulusbriefe')).toBeTruthy();
  });

  it('does not search when the range is not understood and says so', async () => {
    render(<SearchPanel {...props({ tab: 'bible', query: 'Gnade in:Xyzbuch' })} />);
    expect(await screen.findByText(/Bereich nicht erkannt: Xyzbuch/)).toBeTruthy();
    expect(bibleCalls()).toHaveLength(0);
  });
});
