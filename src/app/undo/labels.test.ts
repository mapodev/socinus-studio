import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const { entryLabel, menuLabel, undoMenuLabels } = await import('./index');
const { EMPTY_CONTEXT, isEnabled, nativeState, resolveMenus } = await import('../menu/state');
import type { UndoEntry, UndoState } from '../../ipc/undo';
import type { MenuEnv } from '../menu/state';

const entry = (labelKey: string, labelArgs: Record<string, unknown> = {}): UndoEntry => ({
  id: 3,
  scope: 'data',
  kind: 'db',
  labelKey,
  labelArgs,
  state: 'done',
  changes: 1,
  createdAt: 0,
  updatedAt: 0,
});

const STATE: UndoState = { canUndo: true, canRedo: true, undo: entry('undo.highlight.delete'), redo: entry('undo.doc.edit', { title: 'Romans notes' }) };

describe('undo labels', () => {
  it('names the action in all three languages', () => {
    const del = entry('undo.highlight.delete');
    expect(menuLabel('undo', del, 'en')).toBe('Undo Delete Highlight');
    expect(menuLabel('undo', del, 'de')).toBe('Rückgängig: Markierung löschen');
    expect(menuLabel('undo', del, 'pl')).toBe('Cofnij: usuń zakreślenie');
    const edit = entry('undo.doc.edit', { title: 'Romans notes' });
    expect(menuLabel('redo', edit, 'en')).toBe('Redo Edit “Romans notes”');
    expect(menuLabel('redo', edit, 'de')).toBe('Wiederholen: „Romans notes“ bearbeiten');
    expect(menuLabel('redo', edit, 'pl')).toBe('Ponów: edytuj „Romans notes”');
  });

  it('formats anchors, shortens long titles and survives unknown keys', () => {
    expect(entryLabel(entry('undo.doc.delete', { title: 'x'.repeat(80) }), 'en')).toMatch(/^Delete “x{39}…”$/);
    expect(entryLabel(entry('undo.feature.unknown-verb'), 'de')).toBe('Aktion');
    const anchored = entry('undo.bookmark.add', { anchor: { type: 'bible', canonFrom: 45008028, canonTo: 45008028 } });
    expect(entryLabel(anchored, 'en')).toBe('Add Bookmark');
  });

  it('overrides the Edit menu, except while a text field has focus', () => {
    expect(undoMenuLabels(STATE, 'en', false)).toEqual({ undo: 'Undo Delete Highlight', redo: 'Redo Edit “Romans notes”' });
    expect(undoMenuLabels(STATE, 'en', true)).toEqual({});
    expect(undoMenuLabels(null, 'en', false)).toEqual({});
  });
});

describe('Edit menu state', () => {
  const env = (ctx: Partial<typeof EMPTY_CONTEXT>, labels: Record<string, string> = {}): MenuEnv => ({
    ctx: { ...EMPTY_CONTEXT, ...ctx },
    checked: new Set(),
    hasWord: false,
    isPanel: () => false,
    hasAction: () => true,
    dynamic: () => [],
    labels,
  });

  it('enables Undo when there is something to undo or a field has focus', () => {
    expect(isEnabled('undo', env({}))).toBe(false);
    expect(isEnabled('undo', env({ canUndo: true }))).toBe(true);
    expect(isEnabled('undo', env({ editing: true }))).toBe(true);
    expect(isEnabled('redo', env({ canRedo: true }))).toBe(true);
    expect(isEnabled('redo', env({ canUndo: true }))).toBe(false);
  });

  it('sends the label overrides to the native menu', () => {
    const e = env({ canUndo: true }, undoMenuLabels(STATE, 'de', false));
    const native = JSON.parse(JSON.stringify(nativeState('de', e))) as { labels: Record<string, string>; disabled: string[] };
    expect(native.labels.undo).toBe('Rückgängig: Markierung löschen');
    expect(native.disabled).not.toContain('undo');
    expect(nativeState('de', env({})).disabled).toEqual(expect.arrayContaining(['undo', 'redo']));
  });

  it('shows the override in the in-app menu bar', () => {
    const menus = resolveMenus('other', 'en', env({ canUndo: true }, { undo: 'Undo Delete Highlight' }));
    const edit = menus.find((m) => m.id === 'edit')!;
    const undo = edit.items.find((n) => n.kind === 'item' && n.id === 'undo');
    expect(undo).toMatchObject({ label: 'Undo Delete Highlight', enabled: true, action: 'edit-undo', keys: 'mod+z' });
    const redo = edit.items.find((n) => n.kind === 'item' && n.id === 'redo');
    expect(redo).toMatchObject({ label: 'Redo', enabled: false, keys: 'mod+y' });
  });
});
