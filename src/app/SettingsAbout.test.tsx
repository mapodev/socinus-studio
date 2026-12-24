// @vitest-environment happy-dom
/** Apple 5.1.1(i): the privacy policy is linked inside the app, in Settings › About (where "About Socinus Studio" leads). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve([])));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { About } = await import('./SettingsDialog');
const { useSettings } = await import('./store');

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  invoke.mockClear();
});
afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  useSettings.setState({ uiLang: 'en' });
});

describe('Settings › About', () => {
  it.each([
    ['de', 'Datenschutz'],
    ['en', 'Privacy'],
    ['pl', 'Prywatność'],
  ] as const)('links the privacy policy (%s)', async (lang, label) => {
    useSettings.setState({ uiLang: lang });
    render(<About versions={[]} />);
    expect(screen.getByText(label).tagName).toBe('DT');
    const link = screen.getByTestId('about-privacy');
    expect(link.getAttribute('href')).toBe('https://studio.socinianism.com/privacy/');
    expect(link.textContent).toBe('studio.socinianism.com/privacy');
    await act(async () => fireEvent.click(link));
    // Rust opens its own fixed address; the frontend passes none.
    expect(invoke.mock.calls.filter((c) => c[0] === 'about_open_privacy')).toEqual([['about_open_privacy']]);
  });
});
