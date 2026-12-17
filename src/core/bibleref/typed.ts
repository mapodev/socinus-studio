/**
 * References a person types into a passage field (preaching log, sermon chips, own cross references,
 * trainer, quiz, reading progress): book names of all three UI languages are accepted, whatever the
 * UI language is, and one part of a list that only another language understands is not dropped
 * („Röm 8; John 3:16“ in an English UI is both passages). Not for free text: there a word like „So“
 * must not become a book, so free-text scanners keep to the UI language's table.
 * Pure.
 */
import { parsePolishReferences, parseReferences } from './parser';
import type { DisplayLang, Lang, Ref } from './types';

const MIN_CONFIDENCE = 0.5;

function strict(text: string, lang: Lang): Ref[] {
  return parseReferences(text, { lang }).filter((r) => r.confidence >= MIN_CONFIDENCE);
}

/**
 * The references of a typed input, in input order. The UI language's reading decides first (in a
 * Polish UI the Polish reading when it understands every part and finds more than the German table,
 * as before); every `;`-separated part it left untouched is read on its own with the other
 * German/English table and then the Polish interpreter (which refuses ambiguous short forms).
 */
export function parseTypedReferences(text: string, uiLang: DisplayLang): Ref[] {
  if (!text.trim()) return [];
  const primaryLang: Lang = uiLang === 'en' ? 'en' : 'de';
  const otherLang: Lang = primaryLang === 'de' ? 'en' : 'de';
  const primary = strict(text, primaryLang);
  if (uiLang === 'pl') {
    // Whole-input Polish reading: every part understood. Its positions are per part, so it is taken as is.
    const pl = parsePolishReferences(text);
    if (pl.length > primary.length) return pl;
  }
  const out = [...primary];
  let offset = 0;
  for (const part of text.split(';')) {
    const start = offset;
    const end = offset + part.length;
    offset = end + 1;
    if (!part.trim() || primary.some((r) => r.start < end && r.end > start)) continue;
    let found = strict(part, otherLang);
    if (found.length === 0) found = parsePolishReferences(part);
    for (const r of found) out.push({ ...r, start: r.start + start, end: r.end + start });
  }
  return out.sort((a, b) => a.start - b.start);
}
