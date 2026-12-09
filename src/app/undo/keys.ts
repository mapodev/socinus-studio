/**
 * Where ⌘Z / ⇧⌘Z go (V030-PLAN §3.5 "Editors"): a registered editor (TipTap) undoes its own
 * typing; a focused text field undoes its typing through the web view; everywhere else the app
 * timeline is undone. The Edit menu's Undo/Redo and the shortcuts run `routeUndo`; the toolbar
 * buttons always mean app undo. While a text field has focus the menu says plain "Undo" and stays
 * enabled (`editing` in the menu context), so ⌘Z still reaches the field on macOS, where the
 * native menu item owns the key.
 */
import { useMenuContext } from '../menu/state';
import { inTauri } from '../../ipc/api';
import { listenUndoTooLarge } from '../../ipc/undo';
import { localUndoFor, notifyTooLarge, redo, undo } from './index';
import { startUndoState } from './store';

const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** A focused element that takes typing (and has its own typing undo). */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type) && !el.readOnly && !el.disabled;
  if ((el as HTMLElement).isContentEditable) return true;
  return el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') != null;
}

export type UndoRoute = 'local' | 'field' | 'app';

export function undoRoute(el: Element | null): UndoRoute {
  if (el && localUndoFor(el)) return 'local';
  if (isEditable(el)) return 'field';
  return 'app';
}

/** Undo or redo for the element that has focus. */
export function routeUndo(dir: 'undo' | 'redo', el: Element | null = document.activeElement): void {
  switch (undoRoute(el)) {
    case 'local': {
      const h = localUndoFor(el)!;
      if (dir === 'undo') h.undo();
      else h.redo();
      return;
    }
    case 'field':
      // execCommand is deprecated but the only way to drive a field's own typing undo.
      document.execCommand(dir);
      return;
    case 'app':
      void (dir === 'undo' ? undo() : redo());
  }
}

/** Ctrl+Shift+Z redoes on Windows and Linux too (the model's shortcut there is Ctrl+Y). */
export function isRedoAlias(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, mac: boolean): boolean {
  return !mac && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'z';
}

/** Publishes whether a text field or editor has focus (menu label and enabled state). */
function trackFocus(): () => void {
  const update = () => {
    const el = document.activeElement;
    useMenuContext.getState().patch({ editing: undoRoute(el) !== 'app' });
  };
  // focusout fires before the next element is focused: look once focus has settled.
  const later = () => window.setTimeout(update, 0);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', later);
  update();
  return () => {
    document.removeEventListener('focusin', update);
    document.removeEventListener('focusout', later);
  };
}

/** Starts the undo state of this window and the focus tracking; returns the cleanup. */
export function startUndo(): () => void {
  const stopState = startUndoState();
  const stopFocus = trackFocus();
  let alive = true;
  let stopTooLarge: (() => void) | null = null;
  if (inTauri()) {
    void listenUndoTooLarge(notifyTooLarge).then((u) => {
      if (alive) stopTooLarge = u;
      else u();
    });
  }
  return () => {
    alive = false;
    stopState();
    stopFocus();
    stopTooLarge?.();
  };
}
