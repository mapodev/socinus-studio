/**
 * Typed passages of the preaching log (search, manual entries): "Röm 8; Joh 3,16" → canon spans.
 * German/English tables, Polish short forms ("Rz 8", "J 3,16") in a Polish UI. Pure.
 */
import { parsePolishReferences, parseReferences } from '../../core/bibleref';
import type { UiLang } from '../../app/i18n';
import { PREACHING_MAX_QUERY, type CanonSpan } from '../../ipc/api';

const CHAPTER_END = 999;

/** Canon spans of a typed input; whole chapters end in verse 999. At most `PREACHING_MAX_QUERY`. */
export function parseSpans(text: string, lang: UiLang): CanonSpan[] {
  const input = text.trim();
  if (!input) return [];
  const refs = parseReferences(input, { lang: lang === 'en' ? 'en' : 'de' }).filter((r) => r.confidence >= 0.5);
  const pl = lang === 'pl' ? parsePolishReferences(input) : [];
  const chosen = pl.length > refs.length ? pl : refs.length > 0 ? refs : lang === 'pl' ? [] : parsePolishReferences(input);
  const out: CanonSpan[] = [];
  for (const r of chosen) {
    const to = r.canonTo % 1000 === 0 ? r.canonTo + CHAPTER_END : r.canonTo;
    if (!out.some(([a, b]) => a === r.canonFrom && b === to)) out.push([r.canonFrom, to]);
  }
  return out.slice(0, PREACHING_MAX_QUERY);
}
