// @vitest-environment happy-dom
/** `useTypedDocument` and change events: saves of other documents cause no refetch of this one;
 * an edit of a document deleted elsewhere is kept as a new document. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserDataArea, UserDataChange } from '../ipc/api';

const doc = (id: number, text: string, updatedAt: number) => ({ id, title: 'Studie', kind: 'study', folderId: null, doc: { text }, tags: [], createdAt: 0, updatedAt });
const events = vi.hoisted(() => ({ fire: (_area: UserDataArea, _change?: UserDataChange) => undefined as void }));
const api = vi.hoisted(() => ({
  getDocument: vi.fn(async (id: number) => doc(id, 'alt', 100)),
  updateDocument: vi.fn(async (_id: number, _title: string, d: { text: string }) => ({ ...doc(5, d.text, 200), conflictCopy: doc(5, d.text, 200), restored: true })),
}));

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenUserDataChanged: async (cb: (area: UserDataArea, change?: UserDataChange) => void) => {
    events.fire = cb;
    return () => undefined;
  },
  userApi: api,
}));

const { useTypedDocument } = await import('./useDocument');
const { isBusyError } = await import('./userData');
const { translate } = await import('./i18n');
const { useSettings } = await import('./store');

afterEach(() => {
  cleanup();
  api.getDocument.mockClear();
});

describe('useTypedDocument and change events', () => {
  it('refetches only for changes that can concern its document', async () => {
    renderHook(() => useTypedDocument<{ text: string }>(1, (v) => v as { text: string }));
    await act(async () => undefined);
    expect(api.getDocument).toHaveBeenCalledTimes(1);
    // autosave of another editor
    await act(async () => events.fire('documents', { area: 'documents', ids: [2], edit: true }));
    expect(api.getDocument).toHaveBeenCalledTimes(1);
    // this document, a folder change without ids, undo/sync (`all`)
    await act(async () => events.fire('documents', { area: 'documents', ids: [1], edit: true }));
    expect(api.getDocument).toHaveBeenCalledTimes(2);
    await act(async () => events.fire('documents', { area: 'documents' }));
    expect(api.getDocument).toHaveBeenCalledTimes(3);
    await act(async () => events.fire('all', { area: 'all' }));
    expect(api.getDocument).toHaveBeenCalledTimes(4);
    // an old-style payload (area only) still reloads
    await act(async () => events.fire('documents'));
    expect(api.getDocument).toHaveBeenCalledTimes(5);
  });

  it('goes on in the new document when the original was deleted elsewhere', async () => {
    const onRedirect = vi.fn();
    const { result } = renderHook(() => useTypedDocument<{ text: string }>(1, (v) => v as { text: string }, onRedirect));
    await act(async () => undefined);
    await act(async () => {
      result.current.setDoc(() => ({ text: 'ungespeichert' }));
      await result.current.flush();
    });
    expect(onRedirect).toHaveBeenCalledWith(5);
    expect(result.current.docId).toBe(5);
    expect(result.current.error).toBe(translate(useSettings.getState().uiLang, 'notes.savedAsNew'));
  });
  it('tries a save again while another process holds the database', async () => {
    api.updateDocument.mockClear();
    api.updateDocument.mockRejectedValueOnce(new Error('database is locked'));
    api.updateDocument.mockResolvedValueOnce({ ...doc(1, 'meins', 300), conflictCopy: null, restored: false } as never);
    const { result } = renderHook(() => useTypedDocument<{ text: string }>(1, (v) => v as { text: string }));
    await act(async () => undefined);
    await act(async () => {
      result.current.setDoc(() => ({ text: 'meins' }));
      await result.current.flush();
    });
    expect(result.current.status).toBe('saving');
    expect(result.current.error).toBeNull();
    await act(async () => result.current.flush()); // the retry the autosave scheduled
    expect(api.updateDocument).toHaveBeenCalledTimes(2);
    expect(api.updateDocument.mock.calls[1]![2]).toEqual({ text: 'meins' });
    expect(result.current.status).toBe('saved');
    expect(isBusyError(new Error('database is busy'))).toBe(true);
    expect(isBusyError('not found')).toBe(false);
  });
});
