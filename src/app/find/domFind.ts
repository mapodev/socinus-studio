/**
 * Find on page, DOM part: reads the visible text nodes of a panel's content element as segments
 * for `findModel`, turns matches into DOM ranges and paints them with the CSS Custom Highlight
 * API (`::highlight(sz-find)`), which leaves the React-owned DOM untouched. Where the API is
 * missing, only the current match is shown (as the window selection).
 */
import type { FindMatch, FindSegment } from './findModel';

/** Elements whose text is not reading text: verse numbers, note markers, buttons, hidden helpers. */
export const DEFAULT_SKIP = 'button, sup, script, style, input, textarea, select, .sr-only, [aria-hidden="true"], [data-find-skip]';

const BLOCK = 'p, div, li, h1, h2, h3, h4, h5, h6, td, th, section, article, aside, blockquote, tr, dd, dt, header, footer';

export interface Collected {
  nodes: Text[];
  segments: FindSegment[];
}

/** Text nodes under `root` in reading order (skipped and invisible subtrees left out). */
export function collectText(root: HTMLElement, skip: string = DEFAULT_SKIP): Collected {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      const el = node as Element;
      if (el.matches(skip)) return NodeFilter.FILTER_REJECT;
      // Hidden by a reader option (verse numbers, headings …); `checkVisibility` is not in jsdom.
      const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
      if (typeof check === 'function' && !check.call(el)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  const segments: FindSegment[] = [];
  let prevBlock: Element | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    const block = t.parentElement?.closest(BLOCK) ?? null;
    segments.push({ text: t.nodeValue ?? '', breakBefore: nodes.length > 0 && block !== prevBlock });
    nodes.push(t);
    prevBlock = block;
  }
  return { nodes, segments };
}

export function toRange(nodes: readonly Text[], m: FindMatch): Range | null {
  const a = nodes[m.startSeg];
  const b = nodes[m.endSeg];
  if (!a || !b || !a.isConnected || !b.isConnected) return null;
  const r = document.createRange();
  r.setStart(a, Math.min(m.startOff, a.length));
  r.setEnd(b, Math.min(m.endOff, b.length));
  return r;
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
