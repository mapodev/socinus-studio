/**
 * Find on page for every text panel (feature 08 gaps): mounted once beside each dock panel (by
 * `withBoundary`), it registers the shared ⌘F opener under the panel id. A panel takes part by
 * marking its scrolling text area with `data-find-root` (`FIND_ROOT`); virtualized lists inside it
 * add their model (`models.ts`), so their rows are searched in full. Panels with their own bar
 * (reader, work) keep it; their explicit opener wins (`registry.ts`).
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PANEL_SKIP } from './domFind';
import { FindBar } from './FindBar';
import { locateFindRoot, registerAutoFind } from './registry';

interface Open {
  tick: number;
  host: HTMLElement;
  /** Focus before the bar opened (given back on Esc). */
  back: HTMLElement | null;
}

export function PanelFindHost({ panelId }: { panelId: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState<Open | null>(null);

  useEffect(
    () =>
      registerAutoFind(panelId, () => {
        const el = locateFindRoot(marker.current?.parentElement ?? null);
        const host = el?.parentElement;
        if (!el || !host) return false;
        root.current = el;
        const active = document.activeElement;
        setOpen((o) => ({
          tick: (o?.tick ?? 0) + 1,
          host,
          back: o?.back ?? (active instanceof HTMLElement && !active.closest('.find-bar') ? active : null),
        }));
        return true;
      }),
    [panelId],
  );

  // The bar floats over the text area's top right corner: its parent must be positioned.
  useEffect(() => {
    const host = open?.host;
    if (!host || typeof getComputedStyle !== 'function' || getComputedStyle(host).position !== 'static') return;
    const before = host.style.position;
    host.style.position = 'relative';
    return () => {
      host.style.position = before;
    };
  }, [open?.host]);

  // The text area went away (other tab, other mode): close.
  useEffect(() => {
    if (!open || typeof MutationObserver === 'undefined') return;
    const container = marker.current?.parentElement;
    if (!container) return;
    const obs = new MutationObserver(() => {
      if (!root.current?.isConnected) setOpen(null);
    });
    obs.observe(container, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, [open]);

  return (
    <>
      <span ref={marker} hidden data-find-anchor="" />
      {open &&
        createPortal(
          <FindBar
            owner={panelId}
            root={root}
            skip={PANEL_SKIP}
            focusTick={open.tick}
            onClose={() => {
              const back = open.back;
              setOpen(null);
              if (back?.isConnected) back.focus();
              else root.current?.focus();
            }}
          />,
          open.host,
        )}
    </>
  );
}
