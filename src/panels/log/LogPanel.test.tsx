// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry, LogPage } from '../../ipc/log';
import type { PanelProps } from '../registry';

const log = vi.hoisted(() => ({
  entries: vi.fn<(after: number, limit?: number) => Promise<LogPage>>(),
  write: vi.fn(() => Promise.resolve(true)),
  clear: vi.fn(() => Promise.resolve()),
  openFolder: vi.fn(() => Promise.resolve()),
  copy: vi.fn((_ctx: unknown, seqs?: number[]) => Promise.resolve(seqs?.length ?? 3)),
  reportIssue: vi.fn(() => Promise.resolve(3)),
}));
vi.mock('../../ipc/log', () => ({ logApi: log, listenLogError: () => Promise.resolve(() => undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve([]) }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));

const { LogPanel } = await import('./LogPanel');
const { useSettings } = await import('../../app/store');
const { useUi } = await import('../../app/ui');

const entry = (seq: number, level: LogEntry['level'], message: string, target = 'studio_lib::user::undo'): LogEntry => ({ seq, rev: seq, time: Date.UTC(2026, 11, 9, 14, 3, 11), level, target, message, repeat: 1 });
const ENTRIES = [entry(1, 'info', 'Socinus Studio 0.3.1 started'), entry(2, 'warn', 'search_works failed: fts5 syntax error near "…"', 'ui:ipc'), entry(3, 'error', 'TypeError: x is undefined', 'ui:react')];

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  log.entries.mockImplementation((after: number) =>
    Promise.resolve({ entries: after === 0 ? ENTRIES : [], rev: 3, errors: 1, generation: 0, more: false }),
  );
  for (const f of [log.write, log.clear, log.openFolder, log.copy, log.reportIssue]) f.mockClear();
});
afterEach(cleanup);

async function renderPanel() {
  const props = { params: {}, api: {} } as unknown as PanelProps;
  render(<LogPanel {...props} />);
  await act(async () => {
    await Promise.resolve();
  });
}

describe('LogPanel', () => {
  it('lists the entries with level, origin and counts', async () => {
    await renderPanel();
    expect(screen.getByText('Socinus Studio 0.3.1 started')).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('button', { name: /Errors\s*1/ })).toBeTruthy();
    expect(screen.getByText('ERROR')).toBeTruthy();
    // The Debug chip appears only when there are debug entries.
    expect(screen.queryByRole('button', { name: /Debug/ })).toBeNull();
  });

  it('filters by level and by text', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /Info\s*1/ }));
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'typeerror' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like it' } });
    expect(screen.getByText('No entries match this filter.')).toBeTruthy();
    // The search text is never sent anywhere.
    expect(log.write).not.toHaveBeenCalled();
  });

  it('copies all, or the selected lines, through Rust', async () => {
    await renderPanel();
    const copySel = screen.getByRole('button', { name: 'Copy Selection' }) as HTMLButtonElement;
    expect(copySel.disabled).toBe(true);
    const rows = screen.getAllByRole('option');
    fireEvent.click(rows[0]!);
    fireEvent.click(rows[2]!, { shiftKey: true });
    expect(screen.getByText('3 selected')).toBeTruthy();
    fireEvent.click(rows[1]!, { metaKey: true });
    await act(async () => {
      fireEvent.click(copySel);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(log.copy).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'en' }), [1, 3]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy All' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(log.copy).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'en' }), undefined);
    expect(useUi.getState().notice?.text).toContain('Copied 3 lines');
  });

  it('report, open folder and clear', async () => {
    await renderPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Report on GitHub/ }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(log.reportIssue).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open Folder' }));
    expect(log.openFolder).toHaveBeenCalledTimes(1);
    log.entries.mockImplementation(() => Promise.resolve({ entries: [], rev: 4, errors: 0, generation: 1, more: false }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(log.clear).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Nothing logged yet/)).toBeTruthy();
  });

  it('shows an empty state with the privacy note', async () => {
    log.entries.mockImplementation(() => Promise.resolve({ entries: [], rev: 0, errors: 0, generation: 0, more: false }));
    await renderPanel();
    expect(screen.getByText(/Nothing logged yet/)).toBeTruthy();
    expect(screen.getByText(/no note, sermon or book text and no search queries/)).toBeTruthy();
  });
});
