/**
 * Key word in context: splits a concordance row into the text before the keyword, the keyword and
 * the text after it. Translations mark the keyword through their tokens (`tokens_json`, the tokens
 * linked to the source word); the source text brings its own highlight range.
 */
import { decodeTokens } from '../../core/tokens';
import type { KwicRow } from '../../ipc/api';

export interface KwicParts {
  before: string;
  keyword: string;
  after: string;
  /** The keyword was found in the verse text. */
  found: boolean;
}

/** Range of the keyword: the first group of linked tokens separated only by whitespace. */
export function keywordRange(row: Pick<KwicRow, 'text' | 'tokensJson' | 'highlight' | 'srcWordId'>): [number, number] | null {
  if (row.highlight) return row.highlight;
  if (!row.tokensJson) return null;
  let tokens;
  try {
    tokens = decodeTokens(row.tokensJson);
  } catch {
    return null;
  }
  let range: [number, number] | null = null;
  for (const token of tokens) {
    if (!token.srcWordIds.includes(row.srcWordId)) continue;
    if (!range) range = [token.start, token.end];
    else if (row.text.slice(range[1], token.start).trim() === '') range[1] = token.end;
    else break;
  }
  return range;
}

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

export function kwicParts(row: Pick<KwicRow, 'text' | 'tokensJson' | 'highlight' | 'srcWordId'>, context = 80): KwicParts {
  const range = keywordRange(row);
  if (!range) return { before: '', keyword: '', after: clip(row.text, context * 2, false), found: false };
  const [a, b] = range;
  return {
    before: clip(row.text.slice(0, a), context, true),
    keyword: row.text.slice(a, b),
    after: clip(row.text.slice(b), context, false),
    found: true,
  };
}
