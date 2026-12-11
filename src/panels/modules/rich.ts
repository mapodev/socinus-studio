/**
 * Pure helpers for module bodies: verse references found in plain text (books, commentaries,
 * devotionals) become links, so a sentence like "wie Joh 3,16 lehrt" opens the reader.
 */
import { bookAbbr, parseReferences } from '../../core/bibleref';
import { parseReferenceHits } from '../../core/bibleref/query';
import { refLabel } from '../work/refs';
import type { RichBlock, RichSpan } from '../../ipc/modules';

/** Only references the parser is sure about become links (same threshold as the app). */
export const REF_MIN_CONFIDENCE = 0.9;

export interface TextPart {
  text: string;
  /** Canon range of a detected reference. */
  ref?: [number, number];
}

/**
 * A book word with chapter and verse in Polish running text ("J 3,16", "Jana 1,1-3",
 * "1 Kor 13,4", "Rz 3,23; 6,23" gives its first part): candidates for the reference interpreter.
 */
const PL_CANDIDATE = /(?<![\p{L}\d])(?:[1-3]\s?)?\p{Lu}[\p{L}]*\.?\s?\d{1,3},\s?\d{1,3}(?:\s?[-–]\s?\d{1,3})?(?![\d\p{L}])/gu;

/** Polish references: candidates confirmed by the shared interpreter (`parseReferenceHits`, F11). */
function linkRefsPl(text: string): TextPart[] {
  const out: TextPart[] = [];
  let at = 0;
  for (const m of text.matchAll(PL_CANDIDATE)) {
    const hits = parseReferenceHits(m[0], 'pl');
    // Only an unambiguous reading becomes a link ("J" alone could be several books).
    if (hits.length !== 1 || m.index == null) continue;
    const r = hits[0]!.ref;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], ref: [r.canonFrom, r.canonTo] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out.length > 0 ? out : [{ text }];
}

/**
 * Splits plain text into text and reference parts (books imported before references were linked
 * at import, commentaries, devotionals). `lang` picks the alias table: Polish texts use the
 * multilingual interpreter, German texts German book names, everything else the English table
 * (it also covers Latin-style forms).
 */
export function linkRefs(text: string, lang: string): TextPart[] {
  if (!/\d/.test(text)) return [{ text }];
  if (lang === 'pl') return linkRefsPl(text);
  let refs: ReturnType<typeof parseReferences> = [];
  try {
    refs = parseReferences(text, { lang: lang === 'de' ? 'de' : 'en', minConfidence: REF_MIN_CONFIDENCE });
  } catch {
    return [{ text }];
  }
  const out: TextPart[] = [];
  let at = 0;
  for (const r of refs) {
    if (r.start < at) continue;
    if (r.start > at) out.push({ text: text.slice(at, r.start) });
    out.push({ text: text.slice(r.start, r.end), ref: [r.canonFrom, r.canonTo] });
    at = r.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Plain text of spans (search snippets, titles). */
export function spansText(spans: RichSpan[]): string {
  return spans.map((s) => s.t).join('');
}

/** `H1234` / `G3056` → testament and number. */
export function parseStrongLabel(label: string): { testament: 'OT' | 'NT'; number: number } | null {
  const m = /^([HG])0*(\d{1,5})[a-z]?$/i.exec(label.trim());
  if (!m) return null;
  const number = Number(m[2]);
  if (number < 1) return null;
  return { testament: m[1]?.toUpperCase() === 'H' ? 'OT' : 'NT', number };
}

/** Day of the year (1–366) of a local date. */
export function dayOfYear(d: Date): number {
  const start = new Date(d.getFullYear(), 0, 1);
  return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(start.getFullYear(), 0, 1)) / 86_400_000) + 1;
}

/** File size for the module manager (KB/MB/GB, one decimal). */
export function formatSize(bytes: number, lang: string): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  const n = u === 0 ? String(v) : v.toLocaleString(lang === 'en' ? 'en-US' : lang === 'pl' ? 'pl-PL' : 'de-DE', { maximumFractionDigits: 1 });
  return `${n} ${units[u]}`;
}

/**
 * Label of a commentary range. Commentaries key whole books as `book·10⁶` and whole chapters as
 * `…·10³ + 0`; verse ranges get the normal reference label.
 */
export function commentaryRange(from: number, to: number, lang: string, bookWord: string): string {
  const book = Math.floor(from / 1_000_000);
  const abbr = bookAbbr(book, lang === 'de' || lang === 'pl' ? lang : 'en') ?? String(book);
  if (from % 1_000_000 === 0) return `${abbr} – ${bookWord}`;
  if (from % 1000 === 0) return `${abbr} ${Math.floor(from / 1000) % 1000}`;
  return refLabel(from, to, lang);
}

/** Passage a commentary entry opens: the first verse of a book or chapter entry, else its range. */
export function commentaryTarget(from: number, to: number): [number, number] {
  if (from % 1_000_000 === 0) return [from + 1001, from + 1001];
  if (from % 1000 === 0) return [from + 1, from + 1];
  return [from, to];
}

/**
 * A footnote or endnote marker, as the importer reads it (`rich.rs` › `is_note_marker`):
 * superscript and short, made of digits or note signs ("1", "12", "*", "†", "1,2") or one letter.
 */
export function isNoteMarker(s: RichSpan): boolean {
  const t = s.t.trim();
  const n = [...t].length;
  return !!s.sup && n >= 1 && n <= 6 && (/^[0-9*†‡,\-–[\]()]+$/u.test(t) || (n === 1 && /^\p{L}$/u.test(t)));
}

/**
 * Whether a rich body already opens with `title` as its heading (EPUB chapters, devotionals,
 * personal books), so the panel does not print the title twice. A note marker in the heading
 * ("Einleitung¹", linked or not) is not part of the title, as the importer leaves it out.
 */
export function opensWithTitle(blocks: readonly RichBlock[], title: string): boolean {
  const first = blocks[0];
  if (!first || !/^h[1-6]$/.test(first.k)) return false;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const text = (first.s ?? []).filter((s) => !(s.sup && s.a) && !isNoteMarker(s));
  return norm(spansText(first.s ?? [])) === norm(title) || norm(spansText(text)) === norm(title);
}
