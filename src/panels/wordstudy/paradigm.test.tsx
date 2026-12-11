// @vitest-environment happy-dom
/** Paradigm explorer section: tables from the command's cells, click opens the grammar search. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { ParadigmDto } from '../../ipc/grammar';

const openPanel = vi.fn();
const paradigm = vi.fn();
vi.mock('../../app/workspaceApi', () => ({ openPanel: (...a: unknown[]) => openPanel(...a) }));
vi.mock('../../ipc/grammar', async (orig) => ({ ...(await orig<object>()), grammarApi: { paradigm: (...a: unknown[]) => paradigm(...a) } }));

const { default: Paradigm } = await import('./Paradigm');

afterEach(cleanup);

const DATA: ParadigmDto = {
  testament: 'NT',
  strong: 3056,
  total: 12,
  formCount: 3,
  truncated: false,
  cells: [
    { feats: [['pos', 'noun'], ['case', 'nominative'], ['number', 'singular'], ['gender', 'masculine']], count: 7, forms: [['λόγος', 7]], moreForms: 0 },
    { feats: [['pos', 'noun'], ['case', 'genitive'], ['number', 'singular'], ['gender', 'masculine']], count: 4, forms: [['λόγου', 4]], moreForms: 0 },
    { feats: [['pos', 'noun'], ['case', 'nominative'], ['number', 'plural'], ['gender', 'masculine']], count: 1, forms: [['λόγοι', 1]], moreForms: 0 },
  ],
};

describe('paradigm section', () => {
  it('shows the declension table and opens the grammar search for a cell', async () => {
    useSettings.getState().setUiLang('en');
    paradigm.mockResolvedValue(DATA);
    render(<Paradigm testament="NT" strong={3056} lemma="λόγος" />);
    await waitFor(() => expect(screen.getByText('λόγου')).toBeTruthy());
    expect(paradigm).toHaveBeenCalledWith('NT', 3056, 'tr');
    expect(screen.getByText(/12 occurrences · 3 distinct forms · 3 parsings/)).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'm. sg.' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'genitive' })).toBeTruthy();
    fireEvent.click(screen.getByText('λόγου').closest('button')!);
    const [kind, params] = openPanel.mock.calls[0]!;
    expect(kind).toBe('search');
    expect(params.tab).toBe('grammar');
    expect(params.grammar.slots[0]).toMatchObject({ strongs: [3056], lemmaLabel: 'λόγος', morph: { case: ['genitive'], number: ['singular'], pos: ['noun'] } });
    // NA basis reloads.
    fireEvent.click(screen.getByRole('button', { name: 'NA' }));
    await waitFor(() => expect(paradigm).toHaveBeenLastCalledWith('NT', 3056, 'na'));
  });

  it('reports an empty paradigm and errors', async () => {
    useSettings.getState().setUiLang('de');
    paradigm.mockResolvedValueOnce({ ...DATA, total: 0, formCount: 0, cells: [] });
    render(<Paradigm testament="OT" strong={1} />);
    await waitFor(() => expect(screen.getByText('Für dieses Wort sind keine getaggten Formen vorhanden.')).toBeTruthy());
    expect(paradigm).toHaveBeenLastCalledWith('OT', 1, 'all');
    cleanup();
    paradigm.mockRejectedValueOnce('boom');
    render(<Paradigm testament="OT" strong={2} />);
    await waitFor(() => expect(screen.getByText('Paradigma nicht verfügbar: boom')).toBeTruthy());
  });
});
