/**
 * Key word in context: splits a concordance row into the text before the keyword, the keyword and
 * the text after it. The backend brings the keyword range with each row (source text: the word;
 * translations: the tokens linked to it), so rows render without decoding token arrays.
 */
import type { KwicRow } from '../../ipc/api';

export interface KwicParts {
  before: string;
  keyword: string;
  after: string;
  /** The keyword was found in the verse text. */
  found: boolean;
}

type KwicInput = Pick<KwicRow, 'text' | 'highlight'>;

/** Shortens context at a word boundary; `fromEnd` keeps the end (text before the keyword). */
export function clip(text: string, max: number, fromEnd: boolean): string {
  if (text.length <= max) return text;
  if (fromEnd) {
    const cut = text.slice(text.length - max);
    const space = cut.indexOf(' ');
    return `…${space >= 0 && space < max / 3 ? cut.slice(space) : cut}`;
  }
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${space > (max * 2) / 3 ? cut.slice(0, space) : cut}…`;
}

function split(row: KwicInput, context: number): KwicParts {
  const range = row.highlight;
  if (!range || range[0] > row.text.length) return { before: '', keyword: '', after: clip(row.text, context * 2, false), found: false };
  const [a, b] = range;
  return {
    before: clip(row.text.slice(0, a), context, true),
    keyword: row.text.slice(a, b),
    after: clip(row.text.slice(b), context, false),
    found: true,
  };
}

/** Parts per row object: a row keeps its parts while the list re-renders on every scroll frame. */
const memo = new WeakMap<object, KwicParts>();

export function kwicParts(row: KwicInput, context = 80): KwicParts {
  if (context !== 80) return split(row, context);
  let parts = memo.get(row);
  if (!parts) {
    parts = split(row, context);
    memo.set(row, parts);
  }
  return parts;
}
