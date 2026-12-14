/**
 * dockview wraps every group in a view box (`.dv-view`, absolutely positioned and `overflow: auto`)
 * that is exactly as large as the group. Anything that scrolls such a box (an absolutely positioned
 * descendant that escaped its panel, `scrollIntoView`, focus moving to an element below the fold)
 * slides the whole group, tab strip included, and leaves empty space below it that stays until the
 * layout changes. View boxes are kept at their origin instead.
 */
export function pinDockViews(root: HTMLElement): () => void {
  const onScroll = (e: Event) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !el.classList.contains('dv-view')) return;
    if (el.scrollTop !== 0) el.scrollTop = 0;
    if (el.scrollLeft !== 0) el.scrollLeft = 0;
  };
  // `scroll` does not bubble: listen in the capture phase to see every view box below `root`.
  root.addEventListener('scroll', onScroll, true);
  return () => root.removeEventListener('scroll', onScroll, true);
}
