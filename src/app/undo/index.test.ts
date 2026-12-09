import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { failedEntry, jumpTo, recordInfo, recordSettingsChange, recordUi, registerUndoHandler, setUndoSession, undo, undoEntry, undoHandler, undoView } = await import('./index');
const { useSettings } = await import('../store');
const { useUi } = await import('../ui');

beforeEach(() => {
  invoke.mockReset();
  setUndoSession(null);
  useUi.getState().showNotice(null);
});

describe('undo handler registry', () => {
  it('registers and unregisters a handler', () => {
    const h = { undo: vi.fn(), redo: vi.fn() };
    const off = registerUndoHandler('test.reg', h);
    expect(undoHandler('test.reg')).toBe(h);
    off();
    expect(undoHandler('test.reg')).toBeUndefined();
  });

  it('a stale unregister does not remove a newer handler', () => {
    const offOld = registerUndoHandler('test.twice', { undo() {}, redo() {} });
    const fresh = { undo() {}, redo() {} };
    const offNew = registerUndoHandler('test.twice', fresh);
    offOld();
    expect(undoHandler('test.twice')).toBe(fresh);
    offNew();
  });

  it('applies a UI step with its handler and reverts it when the handler fails', async () => {
    const seen: unknown[] = [];
    const off = registerUndoHandler<{ n: number }>('test.apply', { undo: (p) => void seen.push(p), redo() {} });
    const entry = { id: 7, scope: 'app', kind: 'ui', labelKey: 'undo.test.x', labelArgs: {}, state: 'undone', changes: 0, createdAt: 0, updatedAt: 0 };
    invoke.mockResolvedValueOnce({ entry, direction: 'undo', ui: { type: 'test.apply', payload: { n: 1 } } });
    await undo();
    expect(seen).toEqual([{ n: 1 }]);
    off();

    invoke.mockResolvedValueOnce({ entry, direction: 'undo', ui: { type: 'test.missing', payload: null } }).mockResolvedValueOnce(undefined);
    await undo();
    expect(invoke).toHaveBeenLastCalledWith('undo_mark', { id: 7, state: 'done' });
    // The entry would block ⌘Z for good: the notice offers to skip exactly it.
    const notice = useUi.getState().notice;
    expect(notice?.error).toBe(true);
    invoke.mockResolvedValue(undefined);
    notice?.action?.run();
    expect(invoke).toHaveBeenLastCalledWith('undo_skip', { id: 7 });
  });
});

describe('failures', () => {
  it('reads the entry a failed step names', () => {
    expect(failedEntry('undo.conflict:12')).toEqual({ id: 12, conflict: true });
    expect(failedEntry(new Error('undo.failed:3'))).toEqual({ id: 3, conflict: false });
    expect(failedEntry('no such thing')).toBeNull();
  });

  it('skips the entry the error names, not the one on top', async () => {
    invoke.mockRejectedValueOnce('undo.failed:41');
    await undo();
    invoke.mockResolvedValue(undefined);
    useUi.getState().notice?.action?.run();
    expect(invoke).toHaveBeenLastCalledWith('undo_skip', { id: 41 });
  });

  it('a jump that stopped says where', async () => {
    invoke.mockResolvedValueOnce({ steps: [], failed: { id: 9, conflict: true } });
    await jumpTo(5);
    expect(invoke).toHaveBeenCalledWith('undo_jump', { session: null, targetId: 5 });
    invoke.mockResolvedValue(undefined);
    useUi.getState().notice?.action?.run();
    expect(invoke).toHaveBeenLastCalledWith('undo_skip', { id: 9 });
  });

  it('a toast undoes only its own entry, else says so', async () => {
    invoke.mockResolvedValueOnce(null);
    await expect(undoEntry(4)).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledWith('undo_entry', { session: null, id: 4 });
    expect(useUi.getState().notice?.action).toBeUndefined();
    expect(useUi.getState().notice?.error).toBe(true);
  });
});

describe('recording', () => {
  it('recordUi never throws, also when IPC fails', async () => {
    invoke.mockRejectedValue(new Error('no ipc'));
    expect(() => recordUi({ type: 't', labelKey: 'undo.test.x', scope: 'app', undo: 1, redo: 2 })).not.toThrow();
    invoke.mockImplementation(() => {
      throw new Error('sync failure');
    });
    expect(() => recordUi({ type: 't', labelKey: 'undo.test.x', scope: 'app', undo: 1, redo: 2 })).not.toThrow();
    expect(() => recordInfo('undo.test.info')).not.toThrow();
    await expect(undo()).resolves.toBeUndefined();
    await expect(undoEntry(1)).resolves.toBe(false);
  });

  it('scopes session entries to this window', () => {
    invoke.mockResolvedValue(1);
    setUndoSession('s1');
    recordUi({ type: 't', labelKey: 'undo.test.x', scope: 'session', undo: 1, redo: 2, coalesceKey: 'k' });
    expect(invoke).toHaveBeenCalledWith('undo_record_ui', {
      entry: { type: 't', labelKey: 'undo.test.x', args: {}, scope: 'session:s1', undo: 1, redo: 2, coalesceKey: 'k' },
    });
  });

  it('recordSettingsChange records only the changed settings', () => {
    invoke.mockResolvedValue(1);
    useSettings.setState({ fontSize: 18 });
    recordSettingsChange('undo.settings.fontSize', () => useSettings.getState().setFontSize(20));
    expect(useSettings.getState().fontSize).toBe(20);
    expect(invoke).toHaveBeenCalledWith('undo_record_ui', {
      entry: { type: 'settings.patch', labelKey: 'undo.settings.fontSize', args: {}, scope: 'settings', undo: { fontSize: 18 }, redo: { fontSize: 20 }, coalesceKey: null },
    });
    invoke.mockClear();
    recordSettingsChange('undo.settings.fontSize', () => undefined);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('the view of an empty timeline offers nothing', () => {
    expect(undoView(null, 'en')).toEqual({ canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });
  });
});
