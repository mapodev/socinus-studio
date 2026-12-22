/**
 * "Find on page" inside one pane of the split view (plan 1.0.0 PC3): ⌘F / Ctrl+F opens the bar of the
 * active pane (`registerPaneFind`, the split view raises `tick`); it searches only that pane's text,
 * and a match it scrolls to makes the pane the leader (`FIND_REVEAL_EVENT`).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { FindBar } from '../../../app/find/FindBar';

export function usePaneFind(owner: string, root: RefObject<HTMLElement | null>, tick: number) {
  const [open, setOpen] = useState(false);
  const seen = useRef(tick);
  useEffect(() => {
    if (tick === seen.current) return;
    seen.current = tick;
    setOpen(true);
  }, [tick]);
  if (!open) return null;
  return (
    <FindBar
      owner={owner}
      root={root}
      focusTick={tick}
      onClose={() => {
        setOpen(false);
        root.current?.focus();
      }}
    />
  );
}
