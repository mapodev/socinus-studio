/**
 * Sheets of the docks (channel settings, hotkeys, scene templates) and the keyboard behaviour they
 * share with the new-show dialog. A sheet renders into `document.body`: dockview gives a dock
 * `contain: layout paint` and a transform, so a `position: fixed` element inside it is placed in the
 * dock and cut at its edges. The colours (`--c-*`) come from the root element and reach it there.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../app/focusTrap';

/** Focus into the box and back on close, Tab stays inside, Esc closes it and nothing else. */
export function useSheetKeys(ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useDialogFocus(ref, true, { modal: true, autoFocus: false });
  useEffect(() => {
    // The box itself, so that its name is read first.
    ref.current?.focus();
    // On the window: Esc also closes when the focus was lost with a removed row. A field that uses
    // Esc itself (recording a hotkey) stops the event before it gets here.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ref]);
}

interface SheetProps {
  className: string;
  label: string;
  onClose: () => void;
  /** The button that toggles the sheet: a press on it is not "outside", its click closes. */
  opener?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/** Not `aria-modal`: the operator's hotkeys keep working while a sheet is open (`hotkeys.ts`). */
export function Sheet({ className, label, onClose, opener, children }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useSheetKeys(ref, onClose);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || ref.current?.contains(e.target) || opener?.current?.contains(e.target) || e.target.closest('.live-menu')) return;
      // A field that saves when it is left does so before the sheet goes.
      const field = document.activeElement;
      if (field instanceof HTMLElement && field !== ref.current && ref.current?.contains(field)) field.blur();
      close.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [opener]);
  return createPortal(
    <div ref={ref} className={className} role="dialog" aria-label={label} tabIndex={-1}>
      {children}
    </div>,
    document.body,
  );
}
