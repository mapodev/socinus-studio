/**
 * Context rail state of a reader panel: remembered open state, the panel width (auto-collapse
 * below `RAIL_MIN_PANEL_WIDTH`), the overlay in narrow panels and the verse peeked with ⌥.
 */
import { useCallback, useEffect, useState, type RefObject } from 'react';
import { RAIL_MIN_PANEL_WIDTH, railMode } from '../context/rail';
import { useRail } from '../context/railStore';

export function useReaderRail(rootRef: RefObject<HTMLDivElement | null>) {
  const railOpen = useRail((s) => s.open);
  const setRailOpen = useRail((s) => s.setOpen);
  // Only the rail breakpoint matters: a sash drag re-renders the reader when it is crossed, not per pixel.
  const [wide, setWide] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [peek, setPeek] = useState<number | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setWide((entries[0]?.contentRect.width ?? el.clientWidth) >= RAIL_MIN_PANEL_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, [rootRef]);
  const rail = railMode(railOpen, wide ? RAIL_MIN_PANEL_WIDTH : 0, narrowOpen);
  const toggleRail = () => {
    if (rail === 'overlay' || (rail === 'hidden' && !wide)) setNarrowOpen((o) => !o);
    else setRailOpen(!railOpen);
  };
  const showRail = () => {
    if (!wide) setNarrowOpen(true);
    else setRailOpen(true);
  };
  // Stable while nothing they depend on changes: the rail is memoised.
  const closeRail = useCallback(() => (rail === 'overlay' ? setNarrowOpen(false) : setRailOpen(false)), [rail, setRailOpen]);

  return { rail, railOpen, wide, narrowOpen, setNarrowOpen, peek, setPeek, toggleRail, showRail, closeRail };
}
