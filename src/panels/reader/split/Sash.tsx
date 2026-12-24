/**
 * A sash between two panes of the split view: dragged with the mouse (pointer capture, the tree is
 * previewed while dragging and saved on release) or moved with the keyboard when focused (arrow keys
 * 5 % steps, Home = equal sizes). Labelled as a separator with its position in percent.
 */
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useT } from '../../../app/i18n';
import { SASH_STEP, type SashRect } from '../../../core/split/layoutTree';

interface Props {
  sash: SashRect;
  /** Share of the child before the sash, 0..100 (for screen readers). */
  percent: number;
  /** Preview a move by `delta` (fraction of the split) from where the drag started. */
  onDrag: (sash: SashRect, delta: number) => void;
  /** Keep the previewed move (`commit`) or drop it. */
  onDragEnd: (commit: boolean) => void;
  /** Keyboard: move by `delta` now, or equal sizes (`null`). */
  onStep: (sash: SashRect, delta: number | null) => void;
}

export function Sash({ sash, percent, onDrag, onDragEnd, onStep }: Props) {
  const t = useT();
  const start = useRef<number | null>(null);
  // A sash that goes in the middle of a drag (a pane maximised or closed by key, the layout changed)
  // drops its preview; no release would ever end it.
  const end = useRef(onDragEnd);
  end.current = onDragEnd;
  useEffect(
    () => () => {
      if (start.current == null) return;
      start.current = null;
      end.current(false);
    },
    [],
  );
  const row = sash.dir === 'row';
  const style = row
    ? { left: sash.at - 4, top: sash.from, width: 8, height: sash.to - sash.from }
    : { top: sash.at - 4, left: sash.from, height: 8, width: sash.to - sash.from };
  const pos = (e: PointerEvent) => (row ? e.clientX : e.clientY);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const back = row ? 'ArrowLeft' : 'ArrowUp';
    const fwd = row ? 'ArrowRight' : 'ArrowDown';
    if (e.key === back) onStep(sash, -SASH_STEP);
    else if (e.key === fwd) onStep(sash, SASH_STEP);
    else if (e.key === 'Home') onStep(sash, null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      className={`sv-sash ${row ? 'sv-sash-v' : 'sv-sash-h'}`}
      style={style}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(percent)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={t('split.sash')}
      title={t('split.sash')}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onStep(sash, null)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = pos(e);
      }}
      onPointerMove={(e) => {
        if (start.current == null || sash.length <= 0) return;
        // The button went up outside the window (focus lost mid-drag): the drag ends there.
        if (e.buttons === 0) {
          start.current = null;
          onDragEnd(true);
          return;
        }
        onDrag(sash, (pos(e) - start.current) / sash.length);
      }}
      onPointerUp={(e) => {
        if (start.current == null) return;
        start.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
        onDragEnd(true);
      }}
      onLostPointerCapture={() => {
        if (start.current == null) return;
        start.current = null;
        onDragEnd(true);
      }}
      onPointerCancel={() => {
        start.current = null;
        onDragEnd(false);
      }}
    />
  );
}
