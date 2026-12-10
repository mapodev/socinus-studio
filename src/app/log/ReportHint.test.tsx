// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({
  entries: vi.fn(() => Promise.resolve({ entries: [], rev: 0, errors: 0, generation: 0, more: false })),
  reportIssue: vi.fn(() => Promise.resolve(2)),
  copy: vi.fn(),
  write: vi.fn(),
  clear: vi.fn(),
  openFolder: vi.fn(),
}));
vi.mock('../../ipc/log', () => ({ logApi: log, listenLogError: () => Promise.resolve(() => undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve([]) }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));

const { ReportHint } = await import('./ReportHint');
const { REPORT_HINT_KEY, useReportHint } = await import('./hintState');
const { useFocusMode } = await import('../appearance/focusMode');
const { useSettings } = await import('../store');

beforeEach(() => {
  localStorage.clear();
  useSettings.setState({ uiLang: 'en' });
  useReportHint.setState({ pending: false });
  useFocusMode.setState({ active: false });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TEXT = /Something not working\? Report it on GitHub/;

describe('ReportHint', () => {
  it('appears once after an error, is marked at once and closes with ×', async () => {
    render(<ReportHint />);
    expect(screen.queryByText(TEXT)).toBeNull();
    act(() => useReportHint.getState().setPending(true));
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(localStorage.getItem(REPORT_HINT_KEY)).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Close hint' }));
    expect(screen.queryByText(TEXT)).toBeNull();
    // Never again, not even in a new window.
    cleanup();
    render(<ReportHint />);
    act(() => useReportHint.getState().setPending(true));
    expect(screen.queryByText(TEXT)).toBeNull();
  });

  it('waits while focus mode is on', () => {
    useFocusMode.setState({ active: true });
    render(<ReportHint />);
    act(() => useReportHint.getState().setPending(true));
    expect(screen.queryByText(TEXT)).toBeNull();
    expect(localStorage.getItem(REPORT_HINT_KEY)).toBeNull();
    act(() => useFocusMode.setState({ active: false }));
    expect(screen.getByText(TEXT)).toBeTruthy();
  });

  it('“Report” copies the diagnostics and opens the form', async () => {
    render(<ReportHint />);
    act(() => useReportHint.getState().setPending(true));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Report' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(log.reportIssue).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en' }));
    expect(screen.queryByText(TEXT)).toBeNull();
  });
});
