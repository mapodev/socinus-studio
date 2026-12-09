/**
 * Plain popover anchored at an element; Escape or a click outside closes it. Floats in the window
 * layer (F14): rendered inside the panel, `position: fixed` would follow a transformed dock
 * container and the panel would clip it.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Floating } from '../../app/floating';
import { useDialogFocus } from '../../app/focusTrap';

export interface PopoverAnchor {
  /** Rectangle of the triggering element (viewport coordinates). */
  rect: DOMRect;
}

export function Popover({ anchor, onClose, children, label }: { anchor: PopoverAnchor; onClose: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, true, { onClose });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [onClose]);

  return (
    <Floating anchor={anchor.rect} floatingRef={ref} className="work-popover" role="dialog" aria-label={label}>
      {children}
    </Floating>
  );
}
