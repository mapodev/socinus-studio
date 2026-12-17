// @vitest-environment happy-dom
/** The export view reads the catalogue once per opening, not again on every re-render. */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const catalog = vi.hoisted(() =>
  vi.fn(async () => ({
    // A new object on every call, as over IPC.
    documents: [{ id: 1, title: 'Studie', kind: 'study', updatedAt: 0 }],
    notes: [],
    highlights: [],
    collections: [],
    decks: [],
  })),
);

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  inTauri: () => true,
  packApi: { catalog },
}));

const { PackDialog } = await import('./PackDialog');
const { usePack } = await import('./store');
const { useSettings } = await import('../store');

afterEach(() => {
  cleanup();
  act(() => usePack.getState().close());
});

describe('study pack export view', () => {
  it('fetches the catalogue once while it stays open', async () => {
    act(() => usePack.getState().openExport());
    render(<PackDialog />);
    for (let i = 0; i < 30; i++) await act(async () => undefined);
    expect(catalog).toHaveBeenCalledTimes(1);
    // A language change re-labels the view without a new fetch.
    act(() => useSettings.getState().setUiLang(useSettings.getState().uiLang === 'de' ? 'en' : 'de'));
    for (let i = 0; i < 5; i++) await act(async () => undefined);
    expect(catalog).toHaveBeenCalledTimes(1);
  });
});
