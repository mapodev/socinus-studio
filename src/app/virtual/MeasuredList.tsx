/**
 * Virtualised list with variable row heights (FEATURES 0.7). Rows stay in normal flow between two
 * spacers, so list semantics (`ul > li`) and ordinary CSS keep working; each rendered row is
 * measured (layout effect + ResizeObserver) and unmeasured rows count as the average measured
 * height (`estimate` until the first row is measured). A change of the list's width forgets every
 * measured height (rows wrap differently). When heights above the view change, the first visible
 * row keeps its place on screen (own scroll anchoring; the browser's is switched off, WebKit has
 * none), and `scrollToIndex` corrects its jump once the rows around the target are measured.
 *
 * `scroll="self"`: the list is its own scroll container (give it a height, e.g. `flex: 1; min-height: 0`).
 * `scroll="parent"`: the list sits inside a larger scrolling page; the nearest scrolling ancestor
 * decides which rows are visible.
 *
 * Row wrappers (`rowClassName`) must not have vertical margins (use padding): those are not
 * measured. Margins of the row's content are (rows are `display: flow-root`).
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { HeightCache, rowAt, rowOffsets, sameKeys, scrollToReveal, variableWindow } from './windowing';
import { ITEM_ATTR, useFindItems } from '../find/models';

export interface MeasuredListHandle {
  /** Scrolls so that row `index` is visible (`nearest`) or at the top (`start`). */
  scrollToIndex: (index: number, align?: 'nearest' | 'start') => void;
}

interface Props {
  count: number;
  /** Assumed height of a row that has not been rendered yet. */
  estimate: number;
  /** Stable key of row `i` (measured heights follow the key, not the position). */
  itemKey: (index: number) => string | number;
  /** Content of row `i`; it is wrapped in an `li` (for `ul`/`ol`) or a `div`. */
  render: (index: number) => ReactNode;
  as?: 'div' | 'ul' | 'ol';
  className?: string;
  rowClassName?: string | ((index: number) => string | undefined);
  scroll?: 'self' | 'parent';
  /** Extra rows rendered above and below the visible ones. */
  overscan?: number;
  /** Changing it scrolls a self-scrolling list back to the top and forgets measured heights. */
  resetKey?: unknown;
  onNearEnd?: () => void;
  /** Rendered range `[first, last)` after every change (e.g. to load data for the visible rows). */
  onRange?: (first: number, last: number) => void;
  handle?: Ref<MeasuredListHandle>;
  role?: string;
  'aria-label'?: string;
  /** For `role="listbox"` with several selectable rows. */
  'aria-multiselectable'?: boolean;
  /**
   * Text of row `index` as shown: makes the whole list searchable with find on page (the model is
   * searched, not only the rendered rows; `find/models.ts`).
   */
  findText?: (index: number) => string;
  /** The list is the panel's find-on-page text area (`data-find-root`). */
  findRoot?: boolean;
}

interface View {
  /** Pixels of the list scrolled above the visible area (list coordinates). */
  top: number;
  height: number;
}

const DEFAULT_VIEW: View = { top: 0, height: 800 };
const ROW_STYLE: CSSProperties = { display: 'flow-root' };
// The list anchors its rows itself; the browser's scroll anchoring (Chromium) would move them twice.
const SELF_STYLE: CSSProperties = { overflowY: 'auto', overflowAnchor: 'none' };
const PARENT_STYLE: CSSProperties = { overflowAnchor: 'none' };
/** Measuring re-renders before the browser may paint (heights normally settle in two or three). */
const MAX_LAYOUT_PASSES = 20;
/** Corrections of a `scrollToIndex` jump after the rows around the target were measured. */
const MAX_SCROLL_FIXES = 6;

type Key = string | number;

function isScroller(el: Element): boolean {
  const s = getComputedStyle(el);
  return /(auto|scroll|overlay)/.test(`${s.overflowY}`);
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (isScroller(p)) return p;
  }
  return null;
}

export function MeasuredList({
  count,
  estimate,
  itemKey,
  render,
  as = 'div',
  className,
  rowClassName,
  scroll = 'self',
  overscan = 4,
  resetKey,
  onNearEnd,
  onRange,
  handle,
  role,
  'aria-label': ariaLabel,
  'aria-multiselectable': multiselectable,
  findText,
  findRoot,
}: Props) {
  const box = useRef<HTMLElement | null>(null);
  const heights = useRef(new HeightCache());
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<View>(DEFAULT_VIEW);

  const scroller = useCallback((): HTMLElement | null => {
    const el = box.current;
    if (!el) return null;
    return scroll === 'self' ? el : scrollParentOf(el);
  }, [scroll]);

  /** The visible part of the list as it is in the DOM now (list coordinates). */
  const measureView = useCallback((): View | null => {
    const el = box.current;
    if (!el) return null;
    if (scroll === 'self') return { top: el.scrollTop, height: el.clientHeight };
    const sc = scrollParentOf(el);
    const listTop = el.getBoundingClientRect().top;
    if (sc) return { top: sc.getBoundingClientRect().top - listTop, height: sc.clientHeight };
    return { top: -listTop, height: window.innerHeight };
  }, [scroll]);

  /** Reads the visible part of the list from the DOM; sets state only when it changed. */
  const readView = useCallback(() => {
    const next = measureView();
    if (next) setView((v) => (Math.abs(v.top - next.top) < 0.5 && v.height === next.height ? v : next));
  }, [measureView]);

  /** Scrolls so that the view starts `top` pixels into the list. */
  const scrollListTo = useCallback(
    (top: number) => {
      const el = box.current;
      const now = measureView();
      if (!el || !now) return;
      const target = Math.max(0, top);
      if (scroll === 'self') {
        el.scrollTop = target;
        return;
      }
      const sc = scrollParentOf(el);
      if (sc) sc.scrollTop += target - now.top;
      else window.scrollTo({ top: window.scrollY + target - now.top });
    },
    [scroll, measureView],
  );

  // Scroll and resize of the scrolling element.
  useEffect(() => {
    const sc = scroller();
    const target: HTMLElement | Window = sc ?? window;
    const onScroll = () => readView();
    target.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' && sc ? new ResizeObserver(onScroll) : null;
    if (ro && sc) ro.observe(sc);
    readView();
    return () => {
      target.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [scroller, readView]);

  const itemKeys = useMemo(() => Array.from({ length: count }, (_, i) => itemKey(i)), [count, itemKey]);
  // Callers often pass `itemKey` inline: the same keys keep the same array (and offsets).
  const lastKeys = useRef<readonly Key[] | null>(null);
  const keys = sameKeys(lastKeys.current, itemKeys);
  lastKeys.current = keys;
  const offsets = useMemo(
    () => rowOffsets(keys.map((k) => heights.current.get(k)), heights.current.estimate(estimate)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` changes whenever a measured height (in a ref) does
    [keys, estimate, version],
  );
  const { first, last } = variableWindow(offsets, view.top, view.height, overscan);
  const latest = useRef({ keys, offsets });
  latest.current = { keys, offsets };

  /** The first visible row and its distance from the top of the view, kept while heights change. */
  const anchor = useRef<{ key: Key; delta: number } | null>(null);
  const holdAnchor = useCallback(() => {
    if (anchor.current) return;
    const { keys: k, offsets: o } = latest.current;
    const now = measureView();
    if (!now || k.length === 0) return;
    const i = rowAt(o, now.top);
    anchor.current = { key: k[i]!, delta: o[i]! - now.top };
  }, [measureView]);

  // Later size changes of rendered rows (fonts, images, wrapping after a width change).
  const rowObserver = useRef<ResizeObserver | null>(null);
  if (rowObserver.current === null && typeof ResizeObserver !== 'undefined') {
    rowObserver.current = new ResizeObserver((entries) => {
      const sizes: [Key, number][] = [];
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const key = el.dataset.vk;
        if (key === undefined) continue;
        const k = el.dataset.vkn === '1' ? Number(key) : key;
        const h = el.offsetHeight;
        if (h > 0 && heights.current.get(k) !== h) sizes.push([k, h]);
      }
      if (sizes.length === 0) return;
      holdAnchor();
      for (const [k, h] of sizes) heights.current.set(k, h);
      setVersion((v) => v + 1);
    });
  }
  useEffect(() => () => rowObserver.current?.disconnect(), []);
  /** One ref callback for every row: React observes a row once, not again on every render. */
  const observeRow = useCallback((node: HTMLElement | null) => {
    const ro = rowObserver.current;
    if (!node || !ro) return;
    ro.observe(node);
    return () => ro.unobserve(node);
  }, []);

  // The list's width: rows wrap differently at another width, so every measured height is stale
  // (not only those of the rows on screen, which their own observer re-measures).
  const width = useRef(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    width.current = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      // 0: a hidden dock tab; its rows keep their heights for when it is shown again.
      if (w === 0 || Math.abs(w - width.current) < 1) return;
      const known = width.current > 0;
      width.current = w;
      if (!known || heights.current.size === 0) return;
      holdAnchor();
      heights.current.clear();
      setVersion((v) => v + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [as, holdAnchor]);

  /** A `scrollToIndex` target, corrected once the rows around it are measured. */
  const pendingScroll = useRef<{ key: Key; align: 'nearest' | 'start'; fixes: number } | null>(null);

  useEffect(() => {
    heights.current.clear();
    anchor.current = null;
    pendingScroll.current = null;
    if (scroll === 'self' && box.current) box.current.scrollTop = 0;
    setVersion((v) => v + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resets only for a new `resetKey`, not when `scroll` changes
  }, [resetKey]);

  /**
   * Layout-effect passes since the last task (reset by a timer, which a synchronous re-render loop
   * never reaches). Bounded: rows whose heights or scroll position flip between two states would
   * otherwise re-render forever (React error #185, seen in 0.4.0).
   */
  const passes = useRef(0);

  // Measure what was just rendered before the browser paints; repeat until heights are stable,
  // then put the anchored row back in place and finish a pending jump.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- measures after every render; bounded by MAX_LAYOUT_PASSES
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (passes.current >= MAX_LAYOUT_PASSES) {
      anchor.current = null;
      pendingScroll.current = null;
      return;
    }
    if (passes.current++ === 0) setTimeout(() => (passes.current = 0), 0);
    // rows sharing a key (a caller bug) count with the tallest, instead of flipping on each pass
    const measured = new Map<Key, number>();
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const key = child.dataset.vk;
      if (key === undefined) continue;
      const k = child.dataset.vkn === '1' ? Number(key) : key;
      measured.set(k, Math.max(child.offsetHeight, measured.get(k) ?? 0));
    }
    const changes = [...measured].filter(([k, h]) => h > 0 && heights.current.get(k) !== h);
    if (changes.length > 0) {
      holdAnchor();
      for (const [k, h] of changes) heights.current.set(k, h);
      setVersion((v) => v + 1);
      return;
    }
    const now = measureView();
    const a = anchor.current;
    anchor.current = null;
    if (a && now) {
      const i = keys.indexOf(a.key);
      const top = i >= 0 ? offsets[i]! - a.delta : now.top;
      if (Math.abs(top - now.top) >= 1) scrollListTo(top);
    }
    const p = pendingScroll.current;
    if (p) {
      const i = keys.indexOf(p.key);
      const at = measureView();
      if (i < 0 || !at || p.fixes >= MAX_SCROLL_FIXES) {
        pendingScroll.current = null;
      } else {
        const top = scrollToReveal(offsets[i]!, offsets[i + 1]! - offsets[i]!, at.top, at.height, p.align);
        if (Math.abs(top - at.top) < 1) pendingScroll.current = null;
        else {
          p.fixes += 1;
          scrollListTo(top);
        }
      }
    }
    readView();
  });

  const nearEnd = count > 0 && last >= count - 3;
  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, count, onNearEnd]);

  useEffect(() => {
    onRange?.(first, last);
  }, [first, last, onRange]);

  const scrollToIndex = (index: number, align: 'nearest' | 'start' = 'nearest') => {
    const now = measureView();
    if (!now || index < 0 || index >= count) return;
    const rowTop = offsets[index]!;
    anchor.current = null;
    // Offsets above an unmeasured target are estimates: corrected after the next measurement.
    pendingScroll.current = { key: keys[index]!, align, fixes: 0 };
    scrollListTo(scrollToReveal(rowTop, offsets[index + 1]! - rowTop, now.top, now.height, align));
    readView();
    // A layout pass settles the correction now, even when the view did not move.
    setVersion((v) => v + 1);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `scrollToIndex` reads the values listed
  useImperativeHandle(handle, () => ({ scrollToIndex }), [count, keys, offsets, measureView, scrollListTo, readView]);
  const findAttrs = useFindItems(findText ? { count, text: findText, reveal: (i) => scrollToIndex(i, 'nearest') } : null);

  const Tag = as;
  const Row = as === 'div' ? 'div' : 'li';
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i += 1) {
    const key = keys[i]!;
    const cls = typeof rowClassName === 'function' ? rowClassName(i) : rowClassName;
    rows.push(
      <Row
        key={key}
        className={cls}
        data-vk={String(key)}
        data-vkn={typeof key === 'number' ? '1' : undefined}
        data-vi={i}
        {...(findText ? { [ITEM_ATTR]: String(i) } : {})}
        // flow-root: margins of the row's content stay inside the row and are measured.
        style={ROW_STYLE}
        ref={observeRow}
      >
        {render(i)}
      </Row>,
    );
  }
  const spacer = (h: number, k: string) => {
    const style: CSSProperties = { height: h, padding: 0, margin: 0, border: 0, listStyle: 'none' };
    return h > 0 ? <Row key={k} aria-hidden="true" style={style} /> : null;
  };
  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        box.current = node;
      }}
      className={className}
      style={scroll === 'self' ? SELF_STYLE : PARENT_STYLE}
      role={role}
      aria-label={ariaLabel}
      aria-multiselectable={multiselectable}
      {...findAttrs}
      {...(findRoot ? { 'data-find-root': '' } : {})}
    >
      {spacer(offsets[first] ?? 0, '__top')}
      {rows}
      {spacer((offsets[count] ?? 0) - (offsets[last] ?? 0), '__bottom')}
    </Tag>
  );
}
