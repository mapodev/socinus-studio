// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: { id: number; doc: unknown; base: number | null }[] = [];
const doc = (id: number, text: string, updatedAt: number) => ({ id, title: 'Studie', kind: 'study', folderId: null, doc: { text }, tags: [], createdAt: 0, updatedAt });

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  userApi: {
    getDocument: async (id: number) => doc(id, 'alt', 100),
    updateDocument: async (id: number, _title: string, d: { text: string }, _tags: string[], base: number | null) => {
      calls.push({ id, doc: d, base });
      // the original changed on the phone after the editor loaded it
      if (id === 1) return { ...doc(1, 'vom Handy', 150), conflictCopy: doc(9, d.text, 160) };
      return { ...doc(id, d.text, 170), conflictCopy: null };
    },
  },
}));

const { useTypedDocument } = await import('./useDocument');

afterEach(cleanup);

describe('useTypedDocument after a conflict copy', () => {
  it('goes on in the copy and never writes over the other text', async () => {
    const { result } = renderHook(() => useTypedDocument<{ text: string }>(1, (v) => v as { text: string }));
    await act(async () => undefined);
    await act(async () => {
      result.current.setDoc(() => ({ text: 'meins' }));
      await result.current.flush();
    });
    expect(calls[0]).toEqual({ id: 1, doc: { text: 'meins' }, base: 100 });
    await act(async () => {
      result.current.setDoc(() => ({ text: 'meins, weiter' }));
      await result.current.flush();
    });
    expect(calls[1]).toEqual({ id: 9, doc: { text: 'meins, weiter' }, base: 160 });
    expect(calls.some((c) => c.id === 1 && c.base !== 100)).toBe(false);
  });
});
