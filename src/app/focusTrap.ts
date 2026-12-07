/**
 * Keyboard behaviour of dialogs and popovers (0.8): focus moves into the dialog when it opens, Tab
 * and Shift+Tab cycle inside a modal dialog, Esc closes, and focus returns to where it was before.
 */
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

/** Keyboard-reachable elements inside `root`, in tab order (no positive tabindex in this app). */
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest('[hidden], [inert]') && el.getAttribute('aria-hidden') !== 'true');
}

/** Element that Tab (`dir` 1) or Shift+Tab (`dir` -1) should move to, or null to let the browser move. */
export function trapTarget(items: readonly HTMLElement[], active: Element | null, dir: 1 | -1): HTMLElement | null {
  if (items.length === 0) return null;
  const i = active ? items.indexOf(active as HTMLElement) : -1;
  if (i === -1) return dir === 1 ? items[0]! : items[items.length - 1]!;
  if (dir === 1 && i === items.length - 1) return items[0]!;
  if (dir === -1 && i === 0) return items[items.length - 1]!;
  return null;
}

export interface DialogFocusOptions {
  /** Called on Esc (the event does not reach the panel or app behind the dialog). */
  onClose?: () => void;
  /** Modal dialogs keep Tab inside; popovers let it leave (and close on their own terms). */
  modal?: boolean;
  /** Move focus into the dialog on open (default true; off for hover cards that must not steal focus). */
  autoFocus?: boolean;
  /** Return focus to the previously focused element on close (default true). */
  restoreFocus?: boolean;
}

/** Wires the dialog keyboard behaviour to the element in `ref` while `active` is true. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, active: boolean, opts: DialogFocusOptions = {}): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const before = document.activeElement as HTMLElement | null;
    const { autoFocus = true, restoreFocus = true } = optsRef.current;
    if (autoFocus && !root.contains(document.activeElement)) {
      const first = focusables(root)[0];
      if (first) first.focus();
      else {
        if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
        root.focus();
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && optsRef.current.onClose) {
        e.preventDefault();
        e.stopPropagation();
        optsRef.current.onClose();
      } else if (e.key === 'Tab' && optsRef.current.modal) {
        const next = trapTarget(focusables(root), document.activeElement, e.shiftKey ? -1 : 1);
        if (next) {
          e.preventDefault();
          next.focus();
        }
      }
    };
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      // Only when focus is still in the dialog or was lost with it (not when the user clicked elsewhere).
      const now = document.activeElement;
      const lost = !now || now === document.body || root.contains(now);
      if (restoreFocus && lost && before && before !== document.body && before.isConnected) before.focus();
    };
  }, [ref, active]);
}
