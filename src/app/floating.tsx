/**
 * One positioning primitive for everything that floats over the UI: tooltips, hover cards,
 * popovers, dropdowns and chart tips (F14). `Floating` renders into `document.body` (a portal), so
 * no panel `overflow`, dockview container, `container-type` or transform can clip it or turn its
 * `position: fixed` into panel coordinates; `placeFloating` keeps it inside the window: flip to the
 * other side when there is no room, shift along the edge, and cap width/height (the box then
 * scrolls). The web view's own zoom (⌘+, up to 200 %) scales the viewport and the rectangles alike.
 */
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { focusables } from './focusTrap';

export type Side = 'top' | 'bottom' | 'left' | 'right';
export type Align = 'start' | 'center' | 'end';

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface PlaceOptions {
  /** Preferred side of the anchor (default `bottom`); flips to the opposite side when that fits better. */
  side?: Side;
  /** Alignment along the anchor edge (default `start`; mirrored in right-to-left layouts). */
  align?: Align;
  /** Distance between anchor and box (default 6). */
  gap?: number;
  /** Minimum distance to the window edges (default 8). */
  margin?: number;
  /** Right-to-left layout: `start` means the right edge. */
  rtl?: boolean;
}

export interface Placement {
  left: number;
  top: number;
  /** Side actually used (after flipping). */
  side: Side;
  /** Set only when the box must be narrower / lower than its natural size to stay inside the window. */
  maxWidth?: number;
  maxHeight?: number;
}

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi));
}

/**
 * Where a box of `size` goes next to `anchor` inside `viewport` (all in viewport pixels).
 * Pure, so the geometry is unit-tested without a browser.
 */
export function placeFloating(anchor: RectLike, size: Size, viewport: Size, opts: PlaceOptions = {}): Placement {
  const { side: want = 'bottom', align = 'start', gap = 6, margin = 8, rtl = false } = opts;
  const vertical = want === 'top' || want === 'bottom';
  // Main axis: the one the box is offset along (y for top/bottom); cross axis: the other one.
  const mainSize = vertical ? size.height : size.width;
  const crossSize = vertical ? size.width : size.height;
  const mainView = vertical ? viewport.height : viewport.width;
  const crossView = vertical ? viewport.width : viewport.height;
  const [aMainStart, aMainEnd, aCrossStart, aCrossEnd] = vertical
    ? [anchor.top, anchor.bottom, anchor.left, anchor.right]
    : [anchor.left, anchor.right, anchor.top, anchor.bottom];

  const room = (s: Side) => (s === 'bottom' || s === 'right' ? mainView - margin - (aMainEnd + gap) : aMainStart - gap - margin);
  let side = want;
  if (room(want) < mainSize && room(OPPOSITE[want]) > room(want)) side = OPPOSITE[want];
  const after = side === 'bottom' || side === 'right';

  const maxMain = Math.max(0, mainView - 2 * margin);
  // Too little room on both sides (huge box, anchor at the edge or off screen): overlap the anchor
  // rather than shrink to nothing.
  const usable = room(side) >= Math.min(mainSize, 80) ? room(side) : maxMain;
  const main = Math.min(mainSize, usable, maxMain);
  let mainPos = after ? aMainEnd + gap : aMainStart - gap - main;
  mainPos = clamp(mainPos, margin, mainView - margin - main);

  const maxCross = Math.max(0, crossView - 2 * margin);
  const cross = Math.min(crossSize, maxCross);
  // In RTL only the horizontal cross axis is mirrored.
  const flipAlign = rtl && vertical ? (align === 'start' ? 'end' : align === 'end' ? 'start' : align) : align;
  let crossPos = flipAlign === 'start' ? aCrossStart : flipAlign === 'end' ? aCrossEnd - cross : (aCrossStart + aCrossEnd) / 2 - cross / 2;
  crossPos = clamp(crossPos, margin, crossView - margin - cross);

  const out: Placement = vertical ? { left: crossPos, top: mainPos, side } : { left: mainPos, top: crossPos, side };
  const w = vertical ? cross : main;
  const h = vertical ? main : cross;
  if (w < size.width) out.maxWidth = w;
  if (h < size.height) out.maxHeight = h;
  return out;
}

/**
 * What a floating box is anchored to: an element or a ref to one (followed while it moves), a
 * fixed rectangle, or a getter (virtual anchors such as a point on a chart).
 */
export type AnchorSource = Element | RefObject<Element | null> | RectLike | (() => RectLike | null) | null | undefined;

/** The anchor element (element and ref anchors), else null. */
function elementOf(a: AnchorSource): Element | null {
  if (!a || typeof a !== 'object') return null;
  if ('current' in a) return a.current;
  return typeof (a as Element).getBoundingClientRect === 'function' ? (a as Element) : null;
}

/** Ancestors that clip their content (overflow other than visible), cached per anchor element. */
const clipCache = new WeakMap<Element, Element[]>();
function clippers(el: Element): Element[] {
  let list = clipCache.get(el);
  if (!list) {
    list = [];
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/(hidden|clip|auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY} ${cs.overflow}`)) list.push(p);
    }
    clipCache.set(el, list);
  }
  return list;
}

/**
 * Current anchor rectangle, or null when there is nothing visible to point at: a detached or
 * `display: none` element (inactive dock tab, layout change) or one scrolled out of a clipping
 * ancestor (the box would otherwise hang over the top bar or a neighbouring panel).
 */
function resolveAnchor(a: AnchorSource): RectLike | null {
  if (!a) return null;
  if (typeof a === 'function') return a();
  const el = elementOf(a);
  if (!el) return 'current' in a ? null : (a as RectLike);
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  for (const c of clippers(el)) {
    const b = c.getBoundingClientRect();
    if (r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) return null;
  }
  return r;
}

/** A point (e.g. a pointer position or a spot on a chart) as an anchor rectangle. */
export function pointRect(x: number, y: number): RectLike {
  return { left: x, right: x, top: y, bottom: y };
}

function viewportSize(): Size {
  return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * Positions the element in `ref` (which must be `position: fixed`) next to `anchor`: measures its
 * natural size, places it, and caps width/height only when the window is too small. Placement runs
 * when the anchor or the options change, when the box resizes (late-loading text) and, like
 * floating-ui's `autoUpdate`, whenever the anchor rectangle or the window size changes (scrolling,
 * sash drag, tab switch, layout change): one cheap rectangle comparison per frame while open.
 */
export function useFloatingPosition(ref: RefObject<HTMLElement | null>, anchor: AnchorSource, opts: PlaceOptions & { matchWidth?: boolean } = {}): void {
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const apply = useRef((a: RectLike | null) => {
    const el = ref.current;
    if (!el) return;
    const st = el.style;
    if (!a) {
      st.visibility = 'hidden';
      return;
    }
    const { matchWidth, ...place } = optsRef.current;
    st.maxWidth = '';
    st.maxHeight = '';
    if (el.dataset.capped) {
      st.overflowY = '';
      delete el.dataset.capped;
    }
    if (matchWidth) st.width = `${Math.max(0, a.right - a.left)}px`;
    // Direction of the anchor's text, not of the box (a portal in body is always ltr).
    const dirOf = elementOf(anchorRef.current) ?? document.documentElement;
    const rtl = place.rtl ?? getComputedStyle(dirOf).direction === 'rtl';
    const view = viewportSize();
    let size = { width: el.offsetWidth, height: el.offsetHeight };
    let p = placeFloating(a, size, view, { ...place, rtl });
    if (p.maxWidth !== undefined) {
      // Narrower means taller (text wraps): measure again before placing on the main axis.
      st.maxWidth = `${p.maxWidth}px`;
      size = { width: p.maxWidth, height: el.offsetHeight };
      p = placeFloating(a, size, view, { ...place, rtl });
    }
    if (p.maxHeight !== undefined) {
      st.maxHeight = `${p.maxHeight}px`;
      st.overflowY = 'auto';
      el.dataset.capped = '1';
    }
    st.left = `${Math.round(p.left)}px`;
    st.top = `${Math.round(p.top)}px`;
    st.visibility = '';
    el.dataset.side = p.side;
  }).current;

  // Input of the last placement; the frame loop re-places only when it changes.
  const lastKey = useRef('');
  const sync = useRef((force: boolean) => {
    const a = resolveAnchor(anchorRef.current);
    const v = viewportSize();
    const key = a ? `${a.left},${a.top},${a.right},${a.bottom},${v.width},${v.height}` : 'none';
    if (!force && key === lastKey.current) return;
    lastKey.current = key;
    apply(a);
  }).current;

  // On open and when the anchor or the options change (no layout reads on other renders).
  const { side, align, gap, margin, rtl, matchWidth } = opts;
  useLayoutEffect(() => sync(true), [sync, anchor, side, align, gap, margin, rtl, matchWidth]);

  useEffect(() => {
    const el = ref.current;
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(() => sync(true)) : null;
    if (ro && el) ro.observe(el);
    let frame = 0;
    const tick = () => {
      sync(false);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [ref, sync]);
}

/**
 * Tab order of a box that lives at the end of `document.body`: Tab after its last item continues
 * behind the anchor, Shift+Tab before its first item returns to the anchor (the trigger), as if
 * the box sat right after the anchor in the page. Returns the element to focus, or null.
 */
export function tabExit(box: HTMLElement, anchor: Element, active: Element | null, back: boolean): HTMLElement | null {
  const items = focusables(box);
  if (items.length === 0 || !active) return null;
  if (back ? active !== items[0] : active !== items[items.length - 1]) return null;
  const page = focusables(document.body).filter((x) => !box.contains(x));
  if (back) {
    const inside = page.filter((x) => anchor.contains(x));
    if (inside.length > 0) return inside[inside.length - 1]!;
    const before = page.filter((x) => anchor.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING);
    return before[before.length - 1] ?? null;
  }
  return page.find((x) => !anchor.contains(x) && anchor.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING) ?? null;
}

/** z-index of tooltips and hover cards: above modal dialogs, below the context menu (2000). */
export const FLOAT_TIP = 1500;

export interface FloatingProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'>, PlaceOptions {
  anchor: AnchorSource;
  children?: ReactNode;
  /** Make the box exactly as wide as the anchor (dropdowns under an input). */
  matchWidth?: boolean;
  /**
   * Stacking order. Default 998: popovers and dropdowns sit above panels and floating dock groups
   * (997) but below modal dialogs (palette 1000, settings 1100) and toasts (1200). Tooltips and
   * hover cards pass `FLOAT_TIP`.
   */
  zIndex?: number;
  /** For callers that need the element (focus handling, click-outside checks). */
  floatingRef?: RefObject<HTMLDivElement | null>;
}

/** A floating box in `document.body`, positioned by `useFloatingPosition`. */
export function Floating({ anchor, side, align, gap, margin, rtl, matchWidth, zIndex = 998, floatingRef, style, children, onKeyDown, ...rest }: FloatingProps) {
  const own = useRef<HTMLDivElement>(null);
  const ref = floatingRef ?? own;
  useFloatingPosition(ref, anchor, { side, align, gap, margin, rtl, matchWidth });
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    const a = elementOf(anchor);
    if (e.defaultPrevented || e.key !== 'Tab' || !a || !ref.current) return;
    const next = tabExit(ref.current, a, document.activeElement, e.shiftKey);
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  // Hidden until the first placement so it never flashes at the top-left corner.
  const base: CSSProperties = { position: 'fixed', left: 0, top: 0, zIndex, visibility: 'hidden', ...style };
  return createPortal(
    <div ref={ref} {...rest} onKeyDown={keyDown} style={base}>
      {children}
    </div>,
    document.body,
  );
}

/** True when `target` lies inside any of the given elements (click-outside checks across portals). */
export function insideAny(target: EventTarget | null, ...els: (Element | null | undefined)[]): boolean {
  return target instanceof Node && els.some((el) => !!el && el.contains(target));
}
