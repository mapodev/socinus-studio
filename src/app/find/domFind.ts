/**
 * Find on page, DOM part: reads the visible text nodes of a panel's content element as segments
 * for `findModel`, turns matches into DOM ranges and paints them with the CSS Custom Highlight
 * API (`::highlight(sz-find)`), which leaves the React-owned DOM untouched. Where the API is
 * missing, only the current match is shown (as the window selection).
 */
import { findMatches, type FindMatch, type FindOptions, type FindSegment } from './findModel';
import { findItemsOf, ITEM_ATTR, MAX_MODEL_ITEMS, MODEL_ATTR } from './models';

/** Elements whose text is not reading text: verse numbers, note markers, buttons, hidden helpers. */
export const DEFAULT_SKIP = 'button, sup, script, style, input, textarea, select, .sr-only, [aria-hidden="true"], [data-find-skip]';

/**
 * Panels other than the readers (`PanelFindHost`): lists whose rows are buttons (works, passages,
 * dossiers) are text too, and so are text areas (a study's or sermon's own text); icon buttons,
 * hidden helpers and one-line fields (filters, search boxes) are not.
 */
export const PANEL_SKIP = 'sup, script, style, input, select, svg, .icon-btn, .sr-only, [aria-hidden="true"], [data-find-skip]';

const BLOCK = 'p, div, li, h1, h2, h3, h4, h5, h6, td, th, section, article, aside, blockquote, tr, dd, dt, header, footer';

/** One row of a virtualized list (`models.ts`): searched in its model, painted once it is rendered. */
export interface ModelSlot {
  /** The list's container (`data-find-model`). */
  list: Element;
  index: number;
}

/** A text field (a study's or sermon's own text): searched in its value, shown by selecting it. */
export type FormField = HTMLTextAreaElement;

export type FindNode = Text | ModelSlot | FormField;

export interface Collected {
  nodes: FindNode[];
  segments: FindSegment[];
}

const isList = (el: Element): boolean => el.hasAttribute(MODEL_ATTR) && findItemsOf(el.getAttribute(MODEL_ATTR)) !== undefined;

const isSlot = (n: FindNode | undefined): n is ModelSlot => !!n && !(n instanceof Node);
const isField = (n: Node | FindNode | undefined | null): n is FormField => typeof HTMLTextAreaElement !== 'undefined' && n instanceof HTMLTextAreaElement;

/**
 * Text nodes under `root` in reading order (skipped and invisible subtrees left out); a
 * virtualized list contributes the text of all its rows from its model instead of its DOM.
 */
export function collectText(root: HTMLElement, skip: string = DEFAULT_SKIP): Collected {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      const el = node as Element;
      if (el.matches(skip)) return NodeFilter.FILTER_REJECT;
      // Hidden by a reader option (verse numbers, headings …); `checkVisibility` is not in jsdom.
      const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
      if (typeof check === 'function' && !check.call(el)) return NodeFilter.FILTER_REJECT;
      if (isList(el) || isField(el)) return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: FindNode[] = [];
  const segments: FindSegment[] = [];
  /** A virtualized list: every row of its model, each as its own block. */
  const addList = (list: Element) => {
    const items = findItemsOf(list.getAttribute(MODEL_ATTR));
    const count = Math.min(items?.count ?? 0, MAX_MODEL_ITEMS);
    for (let index = 0; index < count; index += 1) {
      segments.push({ text: items!.text(index), breakBefore: true });
      nodes.push({ list, index });
    }
  };
  if (isList(root)) {
    addList(root);
    return { nodes, segments };
  }
  let prevBlock: Element | null = null;
  /** A list or field whose DOM children are not read (its model or value stands for them). */
  let inside: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (inside && inside.contains(n)) continue;
    inside = null;
    if (isField(n)) {
      segments.push({ text: n.value, breakBefore: true });
      nodes.push(n);
      inside = n;
      prevBlock = n;
      continue;
    }
    if (n.nodeType !== Node.TEXT_NODE) {
      addList(n as Element);
      inside = n as Element;
      prevBlock = inside;
      continue;
    }
    const t = n as Text;
    const block = t.parentElement?.closest(BLOCK) ?? null;
    segments.push({ text: t.nodeValue ?? '', breakBefore: nodes.length > 0 && block !== prevBlock });
    nodes.push(t);
    prevBlock = block;
  }
  return { nodes, segments };
}

export function toRange(nodes: readonly FindNode[], m: FindMatch): Range | null {
  const a = nodes[m.startSeg];
  const b = nodes[m.endSeg];
  if (!(a instanceof Text) || !(b instanceof Text) || !a.isConnected || !b.isConnected) return null;
  const r = document.createRange();
  r.setStart(a, Math.min(m.startOff, a.length));
  r.setEnd(b, Math.min(m.endOff, b.length));
  return r;
}

/** The rendered row of a model slot, or null while it is outside the rendered window. */
function rowOf(slot: ModelSlot): HTMLElement | null {
  if (!slot.list.isConnected) return null;
  for (const el of slot.list.querySelectorAll<HTMLElement>(`[${ITEM_ATTR}]`)) {
    if (el.getAttribute(ITEM_ATTR) === String(slot.index) && el.closest(`[${MODEL_ATTR}]`) === slot.list) return el;
  }
  return null;
}

/**
 * DOM ranges of all matches (null where a match is not rendered: a row of a virtualized list
 * outside the window). A match in a model row is found again in the row's DOM: the k-th match of
 * the row in the model is the k-th match in the row's text (or its last one, if the row shows less).
 */
export function matchRanges(c: Collected, matches: readonly FindMatch[], query: string, opts: FindOptions, skip: string = DEFAULT_SKIP): (Range | null)[] {
  const local = new Map<FindNode, { nodes: FindNode[]; ranges: (Range | null)[] } | null>();
  const ordinal = new Map<FindNode, number>();
  return matches.map((m) => {
    const slot = c.nodes[m.startSeg];
    if (!isSlot(slot)) return toRange(c.nodes, m);
    const k = ordinal.get(slot) ?? 0;
    ordinal.set(slot, k + 1);
    if (!local.has(slot)) {
      const row = rowOf(slot);
      if (!row) local.set(slot, null);
      else {
        const inner = collectText(row, skip);
        const found = findMatches(inner.segments, query, opts);
        local.set(slot, { nodes: inner.nodes, ranges: found.map((f) => toRange(inner.nodes, f)) });
      }
    }
    const l = local.get(slot);
    if (!l || l.ranges.length === 0) return null;
    return l.ranges[Math.min(k, l.ranges.length - 1)] ?? null;
  });
}

/** The virtualized list row of a match, if it lies in one (to scroll it into the window first). */
export function slotOf(c: Collected, m: FindMatch): ModelSlot | null {
  const n = c.nodes[m.startSeg];
  return isSlot(n) ? n : null;
}

/** The text field a match starts in, with the matched part of its value. */
export function fieldOf(c: Collected, m: FindMatch): { field: FormField; start: number; end: number } | null {
  const n = c.nodes[m.startSeg];
  if (!isField(n)) return null;
  return { field: n, start: m.startOff, end: m.endSeg === m.startSeg ? m.endOff : n.value.length };
}

const CURRENT_FIELD = 'data-find-current';

/** Marks the field holding the current match (outlined by `find.css`); null clears the mark. */
export function markField(root: HTMLElement | null, field: FormField | null): void {
  root?.querySelectorAll(`[${CURRENT_FIELD}]`).forEach((el) => {
    if (el !== field) el.removeAttribute(CURRENT_FIELD);
  });
  field?.setAttribute(CURRENT_FIELD, '');
}

/** Selects the match inside a field (visible once it has the focus) and scrolls the field into view. */
export function revealField(f: { field: FormField; start: number; end: number }): void {
  try {
    f.field.setSelectionRange(f.start, f.end);
  } catch {
    // Not selectable (detached): nothing to show.
  }
  f.field.scrollIntoView?.({ block: 'center' });
}

/** Scrolls a virtualized row into the window (through its model). */
export function revealSlot(slot: ModelSlot): void {
  findItemsOf(slot.list.getAttribute(MODEL_ATTR))?.reveal(slot.index);
}

// ---------------------------------------------------------------------------------------------
// Highlights, shared by every panel with an open find bar.

interface HighlightLike {
  add(r: Range): void;
}
type HighlightCtor = new (...ranges: Range[]) => HighlightLike;
interface HighlightRegistry {
  set(name: string, h: HighlightLike): void;
  delete(name: string): void;
}

function registry(): { reg: HighlightRegistry; Ctor: HighlightCtor } | null {
  const reg = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return reg && Ctor ? { reg, Ctor } : null;
}

export const canHighlight = (): boolean => registry() !== null;

const painted = new Map<string, { all: Range[]; current: Range | null }>();

function repaint(): void {
  const r = registry();
  if (!r) return;
  const all: Range[] = [];
  const current: Range[] = [];
  for (const p of painted.values()) {
    all.push(...p.all);
    if (p.current) current.push(p.current);
  }
  if (all.length) r.reg.set('sz-find', new r.Ctor(...all));
  else r.reg.delete('sz-find');
  if (current.length) r.reg.set('sz-find-current', new r.Ctor(...current));
  else r.reg.delete('sz-find-current');
}

/** Paints the matches of one panel (`all` may be empty when "highlight all" is off). */
export function paint(owner: string, all: Range[], current: Range | null): void {
  painted.set(owner, { all, current });
  if (registry()) repaint();
  else if (current) {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(current);
  }
}

export function unpaint(owner: string): void {
  if (!painted.delete(owner)) return;
  repaint();
}

/** Scrolls the scroll container of `root` so that the range is in view (centred if it was out). */
export function revealRange(r: Range, scroller: HTMLElement | null): void {
  const el = r.startContainer.parentElement;
  if (!el) return;
  const rect = typeof r.getBoundingClientRect === 'function' ? r.getBoundingClientRect() : null;
  if (scroller && rect && (rect.width > 0 || rect.height > 0)) {
    const box = scroller.getBoundingClientRect();
    const margin = 48;
    if (rect.top < box.top + margin || rect.bottom > box.bottom - margin) {
      scroller.scrollTop += rect.top - box.top - box.height / 2;
    }
    return;
  }
  el.scrollIntoView?.({ block: 'center' });
}
