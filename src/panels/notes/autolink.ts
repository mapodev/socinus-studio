/**
 * Finds Bible references in a text block ("Joh 3,16", "John 3:16-18", "Röm 8") for the automatic
 * passage links of the note editor. Pure function with a small cache, so typing in one paragraph
 * only re-parses that paragraph.
 */
import { parseReferences, type Lang } from '../../core/bibleref';

export interface PassageSpan {
  start: number;
  end: number;
  canonFrom: number;
  canonTo: number;
}

/** Only confident hits become links (the app shows references from 0.9 on). */
export const LINK_MIN_CONFIDENCE = 0.9;

const cache = new Map<string, PassageSpan[]>();
const CACHE_MAX = 500;

export function findPassageSpans(text: string, lang: Lang): PassageSpan[] {
  if (!/\d/.test(text)) return [];
  const key = `${lang}\u0000${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let spans: PassageSpan[];
  try {
    spans = parseReferences(text, { lang, minConfidence: LINK_MIN_CONFIDENCE }).map((r) => ({
      start: r.start,
      end: r.end,
      canonFrom: r.canonFrom,
      canonTo: r.canonTo,
    }));
  } catch {
    spans = [];
  }
  if (cache.size >= CACHE_MAX) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, spans);
  return spans;
}

/** Whether two span lists are the same (used to skip no-op mark updates). */
export function sameSpans(a: readonly PassageSpan[], b: readonly PassageSpan[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => {
      const o = b[i];
      return o !== undefined && s.start === o.start && s.end === o.end && s.canonFrom === o.canonFrom && s.canonTo === o.canonTo;
    })
  );
}
