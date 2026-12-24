// @vitest-environment happy-dom
/** Audit C11: the third-party licence notices open from Settings › About, in every UI language. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve([])));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { About } = await import('./SettingsDialog');
const { useSettings } = await import('./store');

afterEach(() => {
  cleanup();
  useSettings.setState({ uiLang: 'en' });
});

describe('Settings › About: third-party notices', () => {
  it.each([
    ['de', 'Lizenztexte anzeigen', 'Lizenztexte ausblenden'],
    ['en', 'Show licence texts', 'Hide licence texts'],
    ['pl', 'Pokaż teksty licencji', 'Ukryj teksty licencji'],
  ] as const)('shows and hides the notices file (%s)', async (lang, show, hide) => {
    useSettings.setState({ uiLang: lang });
    render(<About versions={[]} />);
    expect(screen.queryByTestId('about-notices-text')).toBeNull();
    const button = screen.getByTestId('about-notices');
    expect(button.textContent).toBe(show);
    await act(async () => fireEvent.click(button));
    const text = await waitFor(() => screen.getByTestId('about-notices-text'));
    expect(text.textContent).toMatch(/^# Third-party notices/);
    expect(text.textContent).toMatch(/Mozilla Public License Version 2\.0/);
    expect(screen.getByTestId('about-notices').textContent).toBe(hide);
    await act(async () => fireEvent.click(screen.getByTestId('about-notices')));
    expect(screen.queryByTestId('about-notices-text')).toBeNull();
  });

  it('uses no IPC command', async () => {
    invoke.mockClear();
    render(<About versions={[]} />);
    await act(async () => fireEvent.click(screen.getByTestId('about-notices')));
    await waitFor(() => screen.getByTestId('about-notices-text'));
    expect(invoke).not.toHaveBeenCalled();
  });
});
