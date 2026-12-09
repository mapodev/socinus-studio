// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { isEditable, isRedoAlias, routeUndo, undoRoute } = await import('./keys');
const { registerLocalUndo } = await import('./index');

afterEach(() => {
  document.body.innerHTML = '';
  invoke.mockReset();
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  document.body.append(e);
  return e;
}

describe('⌘Z routing', () => {
  it('sends text fields to their own typing undo', () => {
    expect(undoRoute(el('input'))).toBe('field');
    expect(undoRoute(el('input', { type: 'search' }))).toBe('field');
    expect(undoRoute(el('textarea'))).toBe('field');
    expect(undoRoute(el('div', { contenteditable: 'true' }))).toBe('field');
  });

  it('a child of a contenteditable is editable too', () => {
    const box = el('div', { contenteditable: '' });
    const p = document.createElement('p');
    box.append(p);
    expect(isEditable(p)).toBe(true);
  });

  it('buttons, checkboxes and read-only fields leave ⌘Z to the app', () => {
    expect(undoRoute(el('button'))).toBe('app');
    expect(undoRoute(el('input', { type: 'checkbox' }))).toBe('app');
    expect(undoRoute(el('input', { readonly: '' }))).toBe('app');
    expect(undoRoute(el('div'))).toBe('app');
    expect(undoRoute(null)).toBe('app');
  });

  it('a registered editor gets ⌘Z and ⇧⌘Z itself', () => {
    const host = el('div');
    const inner = document.createElement('div');
    inner.setAttribute('contenteditable', 'true');
    host.append(inner);
    const h = { undo: vi.fn(), redo: vi.fn() };
    const off = registerLocalUndo(host, h);
    expect(undoRoute(inner)).toBe('local');
    routeUndo('undo', inner);
    routeUndo('redo', inner);
    expect(h.undo).toHaveBeenCalledTimes(1);
    expect(h.redo).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    off();
    expect(undoRoute(inner)).toBe('field');
  });

  it('outside fields the app timeline is undone', async () => {
    invoke.mockResolvedValue(null);
    routeUndo('undo', el('div'));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('undo_step', { session: null }));
    routeUndo('redo', null);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('redo_step', { session: null }));
  });

  it('Ctrl+Shift+Z redoes on Windows and Linux only', () => {
    const e = { key: 'Z', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false };
    expect(isRedoAlias(e, false)).toBe(true);
    expect(isRedoAlias(e, true)).toBe(false);
    expect(isRedoAlias({ ...e, shiftKey: false }, false)).toBe(false);
  });
});
