// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const listeners = new Map<string, ((e: { payload: unknown }) => void)[]>();
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), cb]);
    return Promise.resolve(() => undefined);
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { startModuleRefresh } = await import('./modules');
const { useModuleImport } = await import('../../../panels/modules/importStore');

function fire(name: string, payload: unknown = null) {
  for (const cb of listeners.get(name) ?? []) cb({ payload });
}

describe('module lists reload', () => {
  it('after a personal book changed (the reader finds a book compiled a moment ago)', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    startModuleRefresh();
    await vi.waitFor(() => expect(listeners.has('books-changed')).toBe(true));
    const before = useModuleImport.getState().revision;
    fire('books-changed');
    expect(useModuleImport.getState().revision).toBe(before + 1);
    fire('user-data-changed', { area: 'modules' });
    expect(useModuleImport.getState().revision).toBe(before + 2);
    fire('user-data-changed', { area: 'notes' });
    expect(useModuleImport.getState().revision).toBe(before + 2);
  });
});
