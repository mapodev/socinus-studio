/**
 * Source offsets → DOM ranges over rendered text (plan 1.0.0 AB8, CW1b). A view renders a source text
 * (a verse, a dossier paragraph) as text nodes mixed with things that are not that text (verse
 * numbers, note marks, labels, the original-language rows of the interlinear) and with whitespace
 * added or dropped (a space after each verse piece, trimmed gaps between interlinear cells). The
 * characters of the source are matched to the rendered text in order, whitespace on either side is
 * passed over, and the elements of `skip` are left out. Used to paint with the CSS Custom Highlight
 * API, which leaves the React-owned DOM untouched.
 */

/** Elements whose text is not the source text: verse numbers, note marks, labels, interlinear originals. */
export const TEXT_SKIP = 'button, sup, script, style, .sr-only, [aria-hidden="true"], .rd-il-src';

const isSpace = (c: string | undefined): boolean => c != null && /\s/.test(c);

/**
 * The DOM ranges of `spans` (`[from, to)` in `source`) in the text nodes under `roots` (in order),
 * in one pass. A span that cannot be matched (or is out of bounds) gets null.
 */
export function textRanges(roots: readonly Element[], source: string, spans: readonly (readonly [number, number])[], skip: string = TEXT_SKIP): (Range | null)[] {
  const valid = ([from, to]: readonly [number, number]) => from >= 0 && to > from && to <= source.length;
  const need = new Set<number>();
  for (const s of spans) if (valid(s)) need.add(s[0]).add(s[1] - 1);
  const at = new Map<number, { node: Text; offset: number }>();
  if (need.size > 0 && typeof document !== 'undefined') {
    const last = Math.max(...need);
    let i = 0;
    walk: for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : (n as Element).matches(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP),
      });
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const node = n as Text;
        const s = node.data;
        for (let j = 0; j < s.length; j += 1) {
          while (i < source.length && source[i] !== s[j] && isSpace(source[i])) i += 1;
          if (i > last) break walk;
          if (source[i] !== s[j]) continue; // a character only the DOM has (a space between pieces)
          if (need.has(i)) at.set(i, { node, offset: j });
          if (i === last) break walk;
          i += 1;
        }
      }
    }
  }
  return spans.map((s) => {
    const a = valid(s) ? at.get(s[0]) : undefined;
    const b = valid(s) ? at.get(s[1] - 1) : undefined;
    if (!a || !b) return null;
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset + 1);
    return r;
  });
}

/** The DOM range of `source[from, to)` (see `textRanges`), or null. */
export function textRange(roots: readonly Element[], source: string, from: number, to: number, skip: string = TEXT_SKIP): Range | null {
  return textRanges(roots, source, [[from, to]], skip)[0] ?? null;
}
