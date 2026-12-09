import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { undoHandler } = await import('../../../app/undo');
const { useSettings } = await import('../../../app/store');
const { setVisualFilter } = await import('./store');

const current = () => (useSettings.getState() as { visualFilter?: unknown }).visualFilter ?? null;

beforeEach(() => invoke.mockReset().mockResolvedValue(1));

describe('visual filter setting', () => {
  it('records each change as one undoable settings step (undo → redo roundtrip)', () => {
    setVisualFilter('tense');
    expect(current()).toBe('tense');
    const call = invoke.mock.calls.find((c) => c[0] === 'undo_record_ui');
    const entry = (call?.[1] as { entry: { type: string; labelKey: string; scope: string; undo: unknown; redo: unknown } }).entry;
    expect(entry).toMatchObject({ type: 'settings.patch', labelKey: 'undo.vfilter.set', scope: 'settings', undo: { visualFilter: null }, redo: { visualFilter: 'tense' } });
    // The payload crosses IPC as JSON: the "off" value must survive serialisation.
    const undo = JSON.parse(JSON.stringify(entry.undo)) as Record<string, unknown>;
    const redo = JSON.parse(JSON.stringify(entry.redo)) as Record<string, unknown>;

    const h = undoHandler('settings.patch')!;
    void h.undo(undo);
    expect(current()).toBeNull();
    void h.redo(redo);
    expect(current()).toBe('tense');
  });

  it('records nothing when the preset does not change', () => {
    setVisualFilter('case');
    invoke.mockClear();
    setVisualFilter('case');
    expect(invoke).not.toHaveBeenCalled();
  });
});
