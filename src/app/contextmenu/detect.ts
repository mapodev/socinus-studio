/**
 * Which part of a view was right-clicked. Views mark their parts with `data-ctx`:
 *
 * - `data-ctx="word"` + `data-tok` (token index) on a word, inside
 * - `data-ctx="verse"` + `data-verse` (local verse) + `data-canon` on a verse,
 * - `data-ctx="chapter"` on the chapter page, its title and headings,
 * - `data-ctx="book"` on elements that stand for a whole book;
 * - `data-version` on an ancestor names the edition (parallel columns).
 *
 * The innermost marked element wins, so a word beats its verse and a verse beats the chapter.
 */

export type HitKind = 'word' | 'verse' | 'chapter' | 'book';

export interface DomHit {
  kind: HitKind;
  el: HTMLElement;
  /** The verse element of a word or verse hit. */
  verseEl: HTMLElement | null;
  /** Local verse number. */
  verse: number | null;
  /** First canon ID of the verse. */
  canon: number | null;
  /** Token index of a word hit. */
  token: number | null;
  /** Edition named by an ancestor (`data-version`), if any. */
  version: string | null;
}

const KINDS = new Set<string>(['word', 'verse', 'chapter', 'book']);

function num(v: string | undefined): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Detects the target under `start`, not looking past `boundary` (the view's root). */
export function detectTarget(start: EventTarget | null, boundary?: Element | null): DomHit | null {
  let node = start instanceof Element ? start : start instanceof Node ? start.parentElement : null;
  while (node) {
    if (node instanceof HTMLElement && node.dataset.ctx && KINDS.has(node.dataset.ctx)) break;
    if (node === boundary) return null;
    node = node.parentElement;
  }
  if (!(node instanceof HTMLElement)) return null;
  const kind = node.dataset.ctx as HitKind;
  const verseEl = kind === 'word' ? node.closest<HTMLElement>('[data-ctx="verse"]') : kind === 'verse' ? node : null;
  if (kind === 'word' && !verseEl) return null;
  return {
    kind,
    el: node,
    verseEl,
    verse: num(verseEl?.dataset.verse),
    canon: num(verseEl?.dataset.canon),
    token: kind === 'word' ? num(node.dataset.tok) : null,
    version: node.closest<HTMLElement>('[data-version]')?.dataset.version ?? null,
  };
}

/** Point where a keyboard-opened menu appears: below the start of the element. */
export function anchorPoint(el: Element): { x: number; y: number } {
  const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 2 };
}
