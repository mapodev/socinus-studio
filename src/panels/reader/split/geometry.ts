/**
 * DOM side of the split view's coupler (ADR 0012 point 5): measures where the verses of a pane lie
 * and feeds its scroll and input events to the `Coupler`. The coupler itself only sees scroll offsets
 * and verse tops, so rows, columns and mixed grids are all the same to it.
 *
 * - **Verses:** in read and interlinear mode every `[data-ctx="verse"][data-canon]` element; pieces of
 *   one verse (a verse broken by a heading or paragraph) are consecutive and count once. The aligned
 *   parallel grid (primary pane only) is measured by its rows: the first-column cells
 *   (`id="<panel>-c<canon>"`). The key of a verse is its `data-canon` (first KJV canon id).
 * - **Measured lazily:** a pane is measured when the coupler asks and something changed since the last
 *   measurement: a mutation of its content (chapter loaded, edition switched), a resize (panel, sash,
 *   font size) — one forced layout per change, never per scroll frame.
 * - **Input = leadership:** wheel, pointer, touch and keyboard in a pane call `touch`, and so does a
 *   find match the find bar is about to scroll to (`FIND_REVEAL_EVENT`); scroll events go to
 *   `scrolled`. Listeners are passive and native (no React re-render while scrolling).
 */
import { browserClock, type Coupler, type CouplerPane, type PaneGeometry } from '../../../core/split/coupler';
import { FIND_REVEAL_EVENT } from '../../../app/find/registry';
import type { SyncKey } from '../../../core/split/syncPoints';

/** What one verse row is in the DOM: its key and the elements of its pieces. */
interface Row {
  key: SyncKey;
  first: Element;
  last: Element;
}

/** Verse rows of a scroll container in reading order. */
export function verseRows(root: Element): Row[] {
  const grid = root.querySelector('.rd-parallel');
  if (grid) {
    const rows: Row[] = [];
    for (const cell of grid.querySelectorAll<HTMLElement>(':scope > .rd-par-cell[id]')) {
      const m = /-c(\d+)$/.exec(cell.id);
      rows.push({ key: m ? Number(m[1]) : null, first: cell, last: cell });
    }
    return rows;
  }
  const rows: Row[] = [];
  let prev: Row | null = null;
  let prevVerse: string | null = null;
  let prevSection: Element | null = null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-ctx="verse"][data-canon]')) {
    const verse = el.dataset.verse ?? null;
    // A chapter section of continuous scroll; verse numbers repeat across sections.
    const section = el.closest('[data-cs]');
    if (prev && verse === prevVerse && section === prevSection) {
      prev.last = el;
      continue;
    }
    const canon = Number(el.dataset.canon);
    prev = { key: Number.isFinite(canon) ? canon : null, first: el, last: el };
    prevVerse = verse;
    prevSection = section;
    rows.push(prev);
  }
  return rows;
}

function sameKeys(a: readonly SyncKey[], b: readonly SyncKey[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Measures one scroll container on demand (see the head of this file). */
export class PaneMeasure {
  private dirty = true;
  private keys: SyncKey[] = [];
  private keysVersion = 0;
  private tops = new Float64Array(0);
  private heights = new Float64Array(0);
  private maxOffset = 0;
  private cached: PaneGeometry | null = null;

  constructor(private readonly el: HTMLElement) {}

  invalidate(): void {
    this.dirty = true;
  }

  geometry(): PaneGeometry | null {
    if (!this.dirty) return this.cached;
    this.dirty = false;
    const el = this.el;
    if (!el.isConnected) return (this.cached = null);
    const rows = verseRows(el);
    const keys = rows.map((r) => r.key);
    if (!sameKeys(keys, this.keys)) {
      this.keys = keys;
      this.keysVersion += 1;
    }
    const base = el.getBoundingClientRect().top - el.scrollTop;
    const n = rows.length;
    const tops = new Float64Array(n);
    const heights = new Float64Array(n);
    let floor = 0;
    for (let i = 0; i < n; i += 1) {
      const r = rows[i]!;
      // A verse without boxes (hidden) sits where the previous one does; tops never go back (several
      // verses can start on one line).
      const rect = r.first.getClientRects()[0];
      if (rect) floor = Math.max(floor, rect.top - base);
      tops[i] = floor;
    }
    for (let i = 0; i < n; i += 1) {
      const boxes = i + 1 < n ? null : rows[i]!.last.getClientRects();
      const bottom = boxes && boxes.length > 0 ? boxes[boxes.length - 1]!.bottom - base : tops[i]!;
      const next = i + 1 < n ? tops[i + 1]! : Math.max(tops[i]!, bottom);
      heights[i] = Math.max(0, next - tops[i]!);
    }
    this.tops = tops;
    this.heights = heights;
    this.maxOffset = Math.max(0, el.scrollHeight - el.clientHeight);
    const t = this.tops;
    const h = this.heights;
    this.cached = {
      count: n,
      layoutOf: (i) => ({ y: t[i] ?? 0, height: h[i] ?? 0 }),
      maxOffset: this.maxOffset,
      keys: this.keys,
      keysVersion: this.keysVersion,
    };
    return this.cached;
  }
}

/** Options of `attachPane`. */
export interface AttachOptions {
  coupled: boolean;
  /** Called after the pane's content changed (once per frame at most). */
  onChange?: () => void;
}

/**
 * Registers the scroll container `el` as pane `id` of `coupler`: measurement, observers and input
 * listeners. Returns the function that detaches everything again.
 */
export function attachPane(coupler: Coupler, id: string, el: HTMLElement, opts: AttachOptions): () => void {
  const measure = new PaneMeasure(el);
  const pane: CouplerPane = {
    id,
    geometry: () => measure.geometry(),
    scrollTop: () => el.scrollTop,
    scrollTo: (y) => {
      el.scrollTop = y;
      return el.scrollTop;
    },
  };
  coupler.add(pane, opts.coupled);

  let pending: (() => void) | null = null;
  const changed = () => {
    measure.invalidate();
    if (pending) return;
    pending = browserClock.frame(() => {
      pending = null;
      coupler.changed(id);
      opts.onChange?.();
    });
  };
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(changed);
  const observeChildren = () => {
    if (!resize) return;
    resize.disconnect();
    resize.observe(el);
    for (const c of el.children) resize.observe(c);
  };
  observeChildren();
  // Content (chapters, editions, text) anywhere inside; style and class of the container itself (font
  // size, stale rows). Class changes inside (hover, selection marks) move nothing and are not watched.
  const mutations =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => {
          observeChildren();
          changed();
        });
  mutations?.observe(el, { childList: true, subtree: true, characterData: true });
  const own = typeof MutationObserver === 'undefined' ? null : new MutationObserver(changed);
  own?.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });

  const onScroll = () => coupler.scrolled(id);
  const onInput = () => coupler.touch(id);
  const passive = { passive: true } as const;
  el.addEventListener('scroll', onScroll, passive);
  el.addEventListener('wheel', onInput, passive);
  el.addEventListener('pointerdown', onInput, passive);
  el.addEventListener('touchstart', onInput, passive);
  el.addEventListener('keydown', onInput, passive);
  el.addEventListener(FIND_REVEAL_EVENT, onInput);
  return () => {
    pending?.();
    resize?.disconnect();
    mutations?.disconnect();
    own?.disconnect();
    el.removeEventListener('scroll', onScroll);
    el.removeEventListener('wheel', onInput);
    el.removeEventListener('pointerdown', onInput);
    el.removeEventListener('touchstart', onInput);
    el.removeEventListener('keydown', onInput);
    el.removeEventListener(FIND_REVEAL_EVENT, onInput);
    coupler.remove(id);
  };
}
