/**
 * Reads the passages out of a pasted opponent's text (FEATURES N02): verse lists from a tract, a
 * debate slide or an e-mail, in German, English or Polish notation, in any mix.
 *
 * - The strict free-text parser (`parseReferences`) runs in the interface language first, then in
 *   the other one (English lists in a German UI, and the reverse); continuations such as
 *   "John 1:1; 10:30" keep their book.
 * - Polish abbreviations (`J 1,1`, `Rz 9,5`, `Flp 2,6-11`) come from the one-box interpreter, run on
 *   each "book chapter,verse" token the strict parser left alone.
 * - Overlapping finds: the earlier language wins, then the higher confidence, then the longer one.
 * - Numbers are kept as written; `numbering` names the edition whose numbering they follow (German
 *   Luther 1912, Polish Gdańska, English KJV), Rust converts them to canon IDs (Isa 9:5 Luther =
 *   9:6 KJV).
 * - The same passage twice is listed once; at most `MAX_PASSAGES` (export rule v2: 40 frames).
 */
import { parseReferences, type Lang } from '../../core/bibleref';
import { parseReferenceHits } from '../../core/bibleref/query';
import type { UiLang } from '../../app/i18n';

export const MAX_PASSAGES = 40;
/** Lower than the note editor's 0.9: a pasted list is meant to be references. */
export const MIN_CONFIDENCE = 0.6;

export type Numbering = 'KJV' | 'LUT1912' | 'PLBG';

export interface ParsedPassage {
  raw: string;
  start: number;
  end: number;
  canonFrom: number;
  canonTo: number;
  numbering: Numbering;
}

interface Candidate extends ParsedPassage {
  rank: number;
  confidence: number;
}

const NUMBERING: Record<Lang | 'pl', Numbering> = { de: 'LUT1912', en: 'KJV', pl: 'PLBG' };

/** "Book chapter,verse(-verse)" tokens, for the Polish interpreter (book may start with 1–3 or I–III). */
const TOKEN = /(?:\b(?:[123]|I{1,3})\s?)?\b\p{L}{1,12}\.?\s?\d{1,3}(?:\s?[,:]\s?\d{1,3}(?:\s?[-–]\s?\d{1,3})?)?/gu;

function strict(text: string, lang: Lang, rank: number): Candidate[] {
  try {
    return parseReferences(text, { lang, minConfidence: MIN_CONFIDENCE }).map((r) => ({
      raw: r.raw,
      start: r.start,
      end: r.end,
      canonFrom: r.canonFrom,
      canonTo: r.canonTo,
      numbering: NUMBERING[lang],
      rank,
      confidence: r.confidence,
    }));
  } catch {
    return [];
  }
}

function polish(text: string, rank: number): Candidate[] {
  const out: Candidate[] = [];
  for (const m of text.matchAll(TOKEN)) {
    if (!/\d/.test(m[0])) continue;
    const hit = parseReferenceHits(m[0].trim(), 'pl')[0];
    if (!hit || hit.kind !== 'reference') continue;
    const start = m.index + (m[0].length - m[0].trimStart().length);
    for (const span of hit.spans) {
      out.push({ raw: m[0].trim(), start, end: start + m[0].trim().length, canonFrom: span.from, canonTo: span.to, numbering: 'PLBG', rank, confidence: 0.7 });
    }
  }
  return out;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

export function parseVerseList(text: string, uiLang: UiLang): { passages: ParsedPassage[]; truncated: boolean } {
  if (!/\d/.test(text)) return { passages: [], truncated: false };
  const order: Lang[] = uiLang === 'en' ? ['en', 'de'] : ['de', 'en'];
  const candidates: Candidate[] = [];
  if (uiLang === 'pl') candidates.push(...polish(text, 0));
  order.forEach((lang, i) => candidates.push(...strict(text, lang, i + 1)));
  if (uiLang !== 'pl') candidates.push(...polish(text, 3));
  candidates.sort((a, b) => a.rank - b.rank || b.confidence - a.confidence || b.end - b.start - (a.end - a.start) || a.start - b.start);
  const chosen: Candidate[] = [];
  for (const c of candidates) {
    // Spans of one Polish token share its position: accept them together.
    if (chosen.some((k) => overlaps(k, c) && !(k.start === c.start && k.end === c.end && k.rank === c.rank && k.numbering === 'PLBG'))) continue;
    chosen.push(c);
  }
  chosen.sort((a, b) => a.start - b.start || a.canonFrom - b.canonFrom);
  const seen = new Set<string>();
  const passages: ParsedPassage[] = [];
  for (const c of chosen) {
    const key = `${c.numbering}:${c.canonFrom}-${c.canonTo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    passages.push({ raw: c.raw, start: c.start, end: c.end, canonFrom: c.canonFrom, canonTo: c.canonTo, numbering: c.numbering });
  }
  return { passages: passages.slice(0, MAX_PASSAGES), truncated: passages.length > MAX_PASSAGES };
}
