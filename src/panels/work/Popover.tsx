/** Plain popover anchored at an element; Escape or a click outside closes it. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useDialogFocus } from '../../app/focusTrap';

export interface PopoverAnchor {
  /** Rectangle of the triggering element (viewport coordinates). */
  rect: DOMRect;
}

export function Popover({ anchor, onClose, children, label }: { anchor: PopoverAnchor; onClose: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useDialogFocus(ref, true, { onClose });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const margin = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = Math.min(Math.max(margin, anchor.rect.left), window.innerWidth - w - margin);
    let top = anchor.rect.bottom + 6;
    if (top + h > window.innerHeight - margin) top = Math.max(margin, anchor.rect.top - h - 6);
    left = Math.max(margin, left);
    setPos({ top, left });
  }, [anchor]);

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
    <div
      ref={ref}
      className="work-popover"
      role="dialog"
      aria-label={label}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
    >
      {children}
    </div>
  );
}
