/**
 * Lexicon suggestions of the one-box when the input is a Bible reference. "Joh 1,1" names a
 * passage; the lexicon search behind it matches "joh" anywhere (Jona, Johanna) and would crowd
 * the passage. Then only entries whose headword really begins with the typed name stay, at most
 * `PASSAGE_LEXICON_MAX`; a short abbreviation (under four letters) must be the whole headword.
 */
import type { StrongHit } from '../../ipc/api';
import { foldKey, interpretQuery, type QueryLang } from '../../core/bibleref/query';

export const PASSAGE_LEXICON_MAX = 2;

/** The input reads as a passage with chapter or verse ("Joh 1,1", "Rom 8"), not a name alone. */
export function isPassageInput(input: string, lang: QueryLang): boolean {
  return /\d/.test(input.replace(/^\s*[1-3]\s*\.?\s*(?=\p{L})/u, '')) && interpretQuery(input, lang).some((h) => h.kind === 'reference');
}

/** Headwords of an entry: the first word of the gloss, the transliteration, the lemma (folded). */
function headwords(hit: StrongHit): string[] {
  const gloss = hit.gloss?.text.trim().split(/[\s,;()/]+/)[0] ?? '';
  return [gloss, hit.translit ?? '', hit.lemma ?? ''].map(foldKey).filter((w) => w.length > 0);
}

/** Lexicon hits worth showing for `input`; unchanged unless the input is a passage. */
export function lexiconSuggestions(hits: readonly StrongHit[], input: string, lang: QueryLang): StrongHit[] {
  if (!isPassageInput(input, lang)) return [...hits];
  const word = foldKey(/\p{L}[\p{L}.]*/u.exec(input)?.[0] ?? '');
  if (!word) return [];
  return hits
    .filter((h) => headwords(h).some((w) => (word.length < 4 ? w === word : w.startsWith(word))))
    .slice(0, PASSAGE_LEXICON_MAX);
}
