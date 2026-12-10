/**
 * Hit analysis (V040-ACCORDANCE #6), pure parts: distribution per book and chapter (absolute and
 * per 1,000 words), filters by chapter and word form, set operations on verse sets (canon IDs),
 * verse list anchors and the keyword-in-context lines. No IPC, no React.
 */
import type { Anchor } from '../../../ipc/api';
import type { FormCount, HitAnalysis, VerseRef } from '../../../ipc/hits';

export type Measure = 'abs' | 'rate';
export type SetOp = 'union' | 'and' | 'minus';
export const SET_OPS: readonly SetOp[] = ['union', 'and', 'minus'];

export interface Bar {
  /** Book or chapter number. */
  key: number;
  count: number;
  words: number;
  /** Shown value: `count` or hits per 1,000 words. */
  value: number;
}

/** Hits per 1,000 words (0 without words). */
export function rate(count: number, words: number): number {
  return words > 0 ? (count * 1000) / words : 0;
}

/** Words per book and per chapter (`book * 1000 + chapter`). */
export function wordIndex(words: HitAnalysis['words']): { books: Map<number, number>; chapters: Map<number, number> } {
  const books = new Map<number, number>();
  const chapters = new Map<number, number>();
  for (const [b, c, n] of words) {
    books.set(b, (books.get(b) ?? 0) + n);
    chapters.set(b * 1000 + c, (chapters.get(b * 1000 + c) ?? 0) + n);
  }
  return { books, chapters };
}

const value = (count: number, words: number, m: Measure) => (m === 'abs' ? count : rate(count, words));

/** Bars per book that has hits, in book order. */
export function bookBars(refs: readonly VerseRef[], words: HitAnalysis['words'], m: Measure): Bar[] {
  const ix = wordIndex(words);
  const counts = new Map<number, number>();
  for (const [, b] of refs) counts.set(b, (counts.get(b) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, count]) => {
      const w = ix.books.get(key) ?? 0;
      return { key, count, words: w, value: value(count, w, m) };
    });
}

/** Bars per chapter of `book`: every chapter of the text (also those without hits). */
export function chapterBars(refs: readonly VerseRef[], words: HitAnalysis['words'], book: number, m: Measure): Bar[] {
  const counts = new Map<number, number>();
  for (const [, b, c] of refs) if (b === book) counts.set(c, (counts.get(c) ?? 0) + 1);
  const chapters = new Map<number, number>();
  for (const [b, c, n] of words) if (b === book) chapters.set(c, (chapters.get(c) ?? 0) + n);
  for (const c of counts.keys()) if (!chapters.has(c)) chapters.set(c, 0);
  return [...chapters.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, w]) => {
      const count = counts.get(key) ?? 0;
      return { key, count, words: w, value: value(count, w, m) };
    });
}

/** Rounded display of a bar value. */
export function formatValue(v: number, m: Measure, lang: string): string {
  return m === 'abs' ? v.toLocaleString(lang) : v.toLocaleString(lang, { maximumFractionDigits: v >= 10 ? 1 : 2 });
}

export interface Selection {
  book: number | null;
  chapter: number | null;
  /** Picked form: table and index into it. */
  form: { table: 'forms' | 'originals'; index: number } | null;
}

export const NO_SELECTION: Selection = { book: null, chapter: null, form: null };

/** Indices of the hit verses inside the selection, in hit order. */
export function selectedIndices(a: Pick<HitAnalysis, 'refs' | 'forms' | 'originals'>, s: Selection): number[] {
  const form: FormCount | undefined = s.form ? a[s.form.table][s.form.index] : undefined;
  const pool = form ? form.verses : a.refs.map((_, i) => i);
  return pool.filter((i) => {
    const r = a.refs[i];
    return r != null && (s.book == null || r[1] === s.book) && (s.chapter == null || r[2] === s.chapter);
  });
}

/** Canon IDs ascending, without repeats. */
export function canonSet(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** `a ∪ b`, `a ∩ b` or `a \ b` of two verse sets (canon IDs), ascending. */
export function combine(a: readonly number[], b: readonly number[], op: SetOp): number[] {
  const bs = new Set(b);
  switch (op) {
    case 'union':
      return canonSet([...a, ...b]);
    case 'and':
      return canonSet(a.filter((x) => bs.has(x)));
    case 'minus':
      return canonSet(a.filter((x) => !bs.has(x)));
  }
}

/** Verse list anchors: consecutive verses of one chapter become one passage. */
export function toAnchors(ids: readonly number[]): Anchor[] {
  const spans: [number, number][] = [];
  for (const id of canonSet(ids)) {
    const last = spans.at(-1);
    if (last && id === last[1] + 1 && Math.floor(id / 1000) === Math.floor(last[1] / 1000)) last[1] = id;
    else spans.push([id, id]);
  }
  return spans.map(([canonFrom, canonTo]) => ({ type: 'bible', version: null, canonFrom, canonTo }));
}

/** Canon IDs of verse list anchors (Bible passages only), at most `max`; `expand` turns one range into verses. */
export function anchorIds(anchors: readonly Anchor[], expand: (from: number, to: number) => number[], max: number): number[] {
  const out: number[] = [];
  for (const a of anchors) {
    if (a.type !== 'bible') continue;
    for (const id of expand(Math.min(a.canonFrom, a.canonTo), Math.max(a.canonFrom, a.canonTo))) {
      if (out.length >= max) return canonSet(out);
      out.push(id);
    }
  }
  return canonSet(out);
}

/** Name of a combined list: "A ∩ B", shortened. */
export function combinedName(a: string, b: string, op: SetOp, max = 120): string {
  const sign = op === 'union' ? '∪' : op === 'and' ? '∩' : '−';
  const s = `${a} ${sign} ${b}`;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// --- KWIC ------------------------------------------------------------------------------------

export interface KwicLine {
  /** Index of the hit in the list. */
  index: number;
  left: string;
  key: string;
  right: string;
}

interface Seg {
  t: string;
  h: boolean;
}

/** One line per hit: the first marked run as keyword, the text around it (whitespace collapsed). */
export function kwicLine(index: number, segs: readonly Seg[]): KwicLine | null {
  const k = segs.findIndex((s) => s.h);
  if (k < 0) return null;
  let end = k;
  // Marked words separated only by spaces form one keyword ("Sohn Gottes").
  while (end + 2 < segs.length && segs[end + 2]!.h && segs[end + 1]!.t.trim() === '') end += 2;
  const clean = (s: string) => s.replace(/\s+/g, ' ');
  return {
    index,
    left: clean(segs.slice(0, k).map((s) => s.t).join('')),
    key: clean(segs.slice(k, end + 1).map((s) => s.t).join('')),
    right: clean(segs.slice(end + 1).map((s) => s.t).join('')),
  };
}

export type KwicSort = 'order' | 'left' | 'key' | 'right';

const words = (s: string) => s.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Sorted copy: by the words left of the keyword (nearest first), the keyword, or the words to its right. */
export function sortKwic(lines: readonly KwicLine[], by: KwicSort, lang: string): KwicLine[] {
  if (by === 'order') return [...lines];
  const coll = new Intl.Collator(lang, { sensitivity: 'base' });
  const key = (l: KwicLine): string[] => (by === 'left' ? words(l.left).reverse() : by === 'right' ? words(l.right) : [...words(l.key), ...words(l.right)]);
  const keys = new Map(lines.map((l) => [l, key(l)]));
  return [...lines].sort((a, b) => {
    const x = keys.get(a)!;
    const y = keys.get(b)!;
    for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
      const c = coll.compare(x[i]!, y[i]!);
      if (c !== 0) return c;
    }
    return x.length - y.length || a.index - b.index;
  });
}

/** The end of `s` at most `n` characters long (cut at a word start, with an ellipsis). */
export function tail(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(s.length - n);
  if (s[s.length - n - 1] === ' ') return `…${cut}`;
  const sp = cut.indexOf(' ');
  return `…${sp >= 0 && sp < n / 2 ? cut.slice(sp) : cut}`;
}

/** The start of `s` at most `n` characters long (cut at a word end, with an ellipsis). */
export function head(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return `${sp > n / 2 ? cut.slice(0, sp) : cut}…`;
}
