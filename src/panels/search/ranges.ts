/**
 * Named search ranges (V040-ACCORDANCE #4, Accordance "Range"): built-in ranges (OT, NT, Torah,
 * Gospels, Pauline letters …) and the user's own, written as text ("Röm; 1 Kor 1–4; Gal",
 * "Evangelien; -Mk 16,9-20"). The text is parsed here into canon ID spans; the backend stores the
 * text and the spans (`user::ranges`) and filters by the spans. Pure functions, no I/O.
 */
import { parseReferenceHits, resolveBooks, foldKey, type QueryLang } from '../../core/bibleref/query';

export type Span = [number, number];

const BOOK = 1_000_000;

export function bookSpan(book: number): Span {
  return [book * BOOK, book * BOOK + 999_999];
}

function books(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

export type BuiltinRangeId =
  | 'ot'
  | 'nt'
  | 'law'
  | 'history'
  | 'poetry'
  | 'prophets'
  | 'majorProphets'
  | 'minorProphets'
  | 'gospels'
  | 'synoptics'
  | 'lukeActs'
  | 'pauline'
  | 'generalEpistles'
  | 'johannine'
  | 'revelation';

export interface BuiltinRange {
  id: BuiltinRangeId;
  books: readonly number[];
  /** DE, EN, PL names (also accepted in a range text). */
  names: readonly [string, string, string];
}

/** Built-in ranges, Bible order. The Letter to the Hebrews counts with the general letters (as in `bookGroups.ts`). */
export const BUILTIN_RANGES: readonly BuiltinRange[] = [
  { id: 'ot', books: books(1, 39), names: ['Altes Testament', 'Old Testament', 'Stary Testament'] },
  { id: 'nt', books: books(40, 66), names: ['Neues Testament', 'New Testament', 'Nowy Testament'] },
  { id: 'law', books: books(1, 5), names: ['Pentateuch (Tora)', 'Pentateuch (Torah)', 'Pięcioksiąg (Tora)'] },
  { id: 'history', books: books(6, 17), names: ['Geschichtsbücher', 'Historical books', 'Księgi historyczne'] },
  { id: 'poetry', books: books(18, 22), names: ['Poetische Bücher', 'Poetic books', 'Księgi poetyckie'] },
  { id: 'prophets', books: books(23, 39), names: ['Propheten', 'Prophets', 'Prorocy'] },
  { id: 'majorProphets', books: books(23, 27), names: ['Große Propheten', 'Major prophets', 'Prorocy więksi'] },
  { id: 'minorProphets', books: books(28, 39), names: ['Kleine Propheten', 'Minor prophets', 'Prorocy mniejsi'] },
  { id: 'gospels', books: books(40, 43), names: ['Evangelien', 'Gospels', 'Ewangelie'] },
  { id: 'synoptics', books: books(40, 42), names: ['Synoptiker', 'Synoptic Gospels', 'Ewangelie synoptyczne'] },
  { id: 'lukeActs', books: [42, 44], names: ['Lukas und Apostelgeschichte', 'Luke–Acts', 'Łukasz i Dzieje'] },
  { id: 'pauline', books: books(45, 57), names: ['Paulusbriefe', 'Pauline letters', 'Listy Pawła'] },
  { id: 'generalEpistles', books: books(58, 65), names: ['Allgemeine Briefe', 'General letters', 'Listy powszechne'] },
  { id: 'johannine', books: [43, 62, 63, 64, 66], names: ['Johanneische Schriften', 'Johannine writings', 'Pisma Janowe'] },
  { id: 'revelation', books: [66], names: ['Offenbarung', 'Revelation', 'Apokalipsa'] },
];

const LANG_INDEX: Record<QueryLang, 0 | 1 | 2> = { de: 0, en: 1, pl: 2 };

export function builtinName(r: BuiltinRange, lang: QueryLang): string {
  return r.names[LANG_INDEX[lang]];
}

export function builtinSpans(id: BuiltinRangeId): Span[] {
  const r = BUILTIN_RANGES.find((x) => x.id === id);
  return r ? normalizeSpans(r.books.map(bookSpan)) : [];
}

/** Sorted, overlapping and adjacent spans merged. */
export function normalizeSpans(spans: readonly Span[]): Span[] {
  const sorted = spans.filter(([a, b]) => a <= b).map(([a, b]) => [a, b] as Span).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Span[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** `spans` without `minus`. */
export function subtractSpans(spans: readonly Span[], minus: readonly Span[]): Span[] {
  let cur = normalizeSpans(spans);
  for (const [ma, mb] of normalizeSpans(minus)) {
    const next: Span[] = [];
    for (const [a, b] of cur) {
      if (mb < a || ma > b) {
        next.push([a, b]);
        continue;
      }
      if (a < ma) next.push([a, ma - 1]);
      if (b > mb) next.push([mb + 1, b]);
    }
    cur = next;
  }
  return cur;
}

const BOOK_ONLY = /^(?:([1-3])\s*\.?\s*)?([\p{L}][\p{L}.\s]*?)\.?$/u;
const DASH = /\s*[-–—]\s*/u;
const EXCLUDE = /^(?:[-−–]\s*|(?:ohne|without|bez)\s+)/iu;

/** Book numbers of a bare book name ("Röm", "1 Kor", "Rz"); empty if it is not one book. */
function bookOnly(text: string, lang: QueryLang): number | null {
  const m = BOOK_ONLY.exec(text.trim());
  if (!m) return null;
  const found = resolveBooks(m[1], m[2]!.trim(), lang);
  return found.length === 1 ? found[0]! : null;
}

/** "Pentateuch (Tora)" answers to the whole name, "Pentateuch" and "Tora". */
function nameKeys(name: string): string[] {
  const inner = /\(([^)]+)\)/u.exec(name)?.[1];
  return [name, name.replace(/\s*\([^)]*\)/u, ''), ...(inner ? [inner] : [])].map(foldKey);
}

function builtinByName(text: string): BuiltinRange | undefined {
  const k = foldKey(text);
  return BUILTIN_RANGES.find((r) => r.names.some((n) => nameKeys(n).includes(k)) || foldKey(r.id) === k);
}

/** Spans of one part of a range text, or `null` if it is not understood. */
function partSpans(part: string, lang: QueryLang): Span[] | null {
  const named = builtinByName(part);
  if (named) return named.books.map(bookSpan);
  const single = bookOnly(part, lang);
  if (single != null) return [bookSpan(single)];
  // Book to book: "Röm–Phlm", "Gen - Dtn".
  const sides = part.split(DASH);
  if (sides.length === 2) {
    const a = bookOnly(sides[0]!, lang);
    const b = bookOnly(sides[1]!, lang);
    if (a != null && b != null && a <= b) return [[a * BOOK, b * BOOK + 999_999]];
  }
  const hit = parseReferenceHits(part, lang)[0];
  if (!hit) return null;
  const r = hit.ref;
  // Whole chapters: up to the end of the last chapter (verse numbers of other versifications included).
  if (r.kind === 'chapter' || r.kind === 'chapter-range') {
    const last = r.chapterTo ?? r.chapter;
    return [[r.book * BOOK + r.chapter * 1000, r.book * BOOK + last * 1000 + 999]];
  }
  return hit.spans.map((s) => [s.from, s.to] as Span);
}

export interface ParsedRange {
  spans: Span[];
  /** Parts that were not understood (shown to the user). */
  unknown: string[];
}

/**
 * Parses a range text: parts separated by `;` or new lines; a part is a built-in range name, a
 * book, a book-to-book range or a passage; a leading `-` (or "ohne"/"without"/"bez") excludes it.
 */
export function parseRangeSpec(text: string, lang: QueryLang): ParsedRange {
  const plus: Span[] = [];
  const minus: Span[] = [];
  const unknown: string[] = [];
  for (const raw of text.split(/[;\n]/u)) {
    let part = raw.trim();
    if (!part) continue;
    const ex = EXCLUDE.exec(part);
    if (ex) part = part.slice(ex[0].length).trim();
    const spans = part ? partSpans(part, lang) : null;
    if (!spans) {
      unknown.push(raw.trim());
      continue;
    }
    (ex ? minus : plus).push(...spans);
  }
  return { spans: subtractSpans(plus, minus), unknown };
}

/** How a scope names its range: a built-in id or a saved range id. */
export type RangeRef = { kind: 'builtin'; id: BuiltinRangeId } | { kind: 'saved'; id: number };

export function rangeKey(r: RangeRef | null): string {
  return r ? `${r.kind}:${r.id}` : '';
}

export function parseRangeKey(key: string): RangeRef | null {
  const [kind, id] = key.split(':');
  if (kind === 'builtin' && BUILTIN_RANGES.some((b) => b.id === id)) return { kind, id: id as BuiltinRangeId };
  if (kind === 'saved' && id && /^\d+$/.test(id)) return { kind, id: Number(id) };
  return null;
}

/** Books covered (partly) by the spans: for "OT/NT only" decisions of the grammar search. */
export function testamentsOf(spans: readonly Span[]): { ot: boolean; nt: boolean } {
  return {
    ot: spans.some(([a]) => a < 40 * BOOK),
    nt: spans.some(([, b]) => b >= 40 * BOOK),
  };
}
