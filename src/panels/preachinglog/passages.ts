/**
 * Typed passages of the preaching log (search, manual entries): "Röm 8; Joh 3,16" → canon spans.
 * Book names of all three languages in any UI language (`parseTypedReferences`). Pure.
 */
import { parseTypedReferences } from '../../core/bibleref';
import type { UiLang } from '../../app/i18n';
import { PREACHING_MAX_QUERY, type CanonSpan } from '../../ipc/api';

const CHAPTER_END = 999;

/** Canon spans of a typed input; whole chapters end in verse 999. At most `PREACHING_MAX_QUERY`. */
export function parseSpans(text: string, lang: UiLang): CanonSpan[] {
  const input = text.trim();
  if (!input) return [];
  const chosen = parseTypedReferences(input, lang);
  const out: CanonSpan[] = [];
  for (const r of chosen) {
    const to = r.canonTo % 1000 === 0 ? r.canonTo + CHAPTER_END : r.canonTo;
    if (!out.some(([a, b]) => a === r.canonFrom && b === to)) out.push([r.canonFrom, to]);
  }
  return out.slice(0, PREACHING_MAX_QUERY);
}
