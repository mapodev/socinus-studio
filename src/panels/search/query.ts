/**
 * Sucheingabe → gegliederte Abfrage (an Rust; dort entsteht der sichere FTS-Ausdruck).
 *
 * Syntax: Wörter (UND), „Phrase“, a ODER b / a OR b / a|b, NICHT x / NOT x / -x, Platzhalter wort*, und
 * mitten im Wort *heit, gl?ube (`*` beliebig viele Buchstaben, `?` genau einer; ein `?` am Wortende ohne
 * weiteren Platzhalter ist ein Fragezeichen),
 * a NEAR b bzw. a NEAR/5 b (höchstens 5 Wörter dazwischen; Standard 10). ODER/NICHT/NEAR nur in
 * Großbuchstaben; klein geschrieben bleiben es Suchwörter.
 */
export type AltKind = 'term' | 'phrase' | 'prefix' | 'wild';
export interface Alt {
  kind: AltKind;
  text: string;
}
export interface Near {
  a: Alt;
  b: Alt;
  distance: number;
}
export interface SearchQuery {
  all: Alt[][];
  not: Alt[];
  near: Near[];
}

export interface ParsedQuery {
  query: SearchQuery;
  /** Fataler Fehler: es wird nicht gesucht (i18n `search.err.<Schlüssel>`). */
  error: 'empty' | 'onlyNot' | null;
  /** Hinweise (i18n `search.warn.<Schlüssel>`); die Suche läuft trotzdem. */
  warnings: string[];
  /** Erstes Suchwort (für das Lexikon). */
  firstWord: string;
}

const QUOTES = new Set(['"', '„', '“', '”', '«', '»', '‹', '›']);
const MINUS = new Set(['-', '−']);
const OR_WORDS = new Set(['ODER', 'OR']);
const NOT_WORDS = new Set(['NICHT', 'NOT']);
const WORD = /[\p{L}\p{N}]+/gu;
const NEAR = /^NEAR(?:\/(\d{1,3}))?$/;
export const DEFAULT_NEAR = 10;

type Item = { k: 'alt'; alt: Alt; neg: boolean } | { k: 'or' } | { k: 'not' } | { k: 'near'; d: number };

/** One word with `*`/`?` wildcards anywhere (letters, digits, marks and wildcards only). */
const WILD_WORD = /^[\p{L}\p{N}\p{M}*?]+$/u;

function wildOf(raw: string): Alt | null {
  // Punctuation around the word does not count; a lone trailing "?" is a question mark.
  let w = raw.replace(/^[^\p{L}\p{N}*?]+/u, '').replace(/[^\p{L}\p{N}\p{M}*?]+$/u, '');
  if (w.endsWith('?') && !/[*?]/u.test(w.slice(0, -1))) w = w.slice(0, -1);
  if (!WILD_WORD.test(w) || !/[*?]/u.test(w) || !/[\p{L}\p{N}]/u.test(w)) return null;
  // `wort*` stays the plain prefix search.
  if (/^[^*?]+\*$/u.test(w)) return null;
  return { kind: 'wild', text: w };
}

function altOf(raw: string): Alt | null {
  const wild = wildOf(raw);
  if (wild) return wild;
  const words = raw.match(WORD) ?? [];
  if (words.length === 0) return null;
  if (words.length > 1) return { kind: 'phrase', text: words.join(' ') };
  return { kind: raw.endsWith('*') ? 'prefix' : 'term', text: words[0]! };
}

function lex(input: string, warnings: string[]): Item[] {
  const items: Item[] = [];
  let i = 0;
  let negNext = false;
  const n = input.length;
  while (i < n) {
    const ch = input[i]!;
    if (/\s/u.test(ch)) {
      i++;
      continue;
    }
    if (ch === '|') {
      items.push({ k: 'or' });
      i++;
      continue;
    }
    if (QUOTES.has(ch)) {
      let j = i + 1;
      while (j < n && !QUOTES.has(input[j]!)) j++;
      if (j >= n) warnings.push('quoteOpen');
      const words = input.slice(i + 1, j).match(WORD) ?? [];
      if (words.length > 0) {
        items.push({ k: 'alt', alt: { kind: words.length > 1 ? 'phrase' : 'term', text: words.join(' ') }, neg: negNext });
      }
      negNext = false;
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < n && !/\s/u.test(input[j]!) && input[j] !== '|' && !QUOTES.has(input[j]!)) j++;
    let chunk = input.slice(i, j);
    i = j;
    if (OR_WORDS.has(chunk)) {
      items.push({ k: 'or' });
      continue;
    }
    if (NOT_WORDS.has(chunk)) {
      items.push({ k: 'not' });
      continue;
    }
    const near = NEAR.exec(chunk);
    if (near) {
      items.push({ k: 'near', d: near[1] ? Number(near[1]) : DEFAULT_NEAR });
      continue;
    }
    let neg = false;
    while (chunk.length > 0 && MINUS.has(chunk[0]!)) {
      neg = true;
      chunk = chunk.slice(1);
    }
    if (chunk === '') {
      negNext = neg;
      continue;
    }
    const alt = altOf(chunk);
    if (alt) items.push({ k: 'alt', alt, neg });
  }
  return items;
}

export function parseQuery(input: string): ParsedQuery {
  const warnings: string[] = [];
  const items = lex(input, warnings);
  const all: Alt[][] = [];
  const not: Alt[] = [];
  const near: Near[] = [];
  let pendingOr = false;
  let pendingNot = false;
  let pendingNear: { a: Alt; d: number } | null = null;
  let lastPositive = false;
  for (const it of items) {
    if (it.k === 'or') {
      if (lastPositive) pendingOr = true;
      else warnings.push('opDangling');
      continue;
    }
    if (it.k === 'not') {
      pendingNot = true;
      continue;
    }
    if (it.k === 'near') {
      const last = all[all.length - 1];
      if (lastPositive && last && last.length === 1 && !pendingOr) {
        pendingNear = { a: all.pop()![0]!, d: it.d };
      } else warnings.push('nearBad');
      lastPositive = false;
      continue;
    }
    if (it.neg || pendingNot) {
      not.push(it.alt);
      lastPositive = false;
    } else if (pendingNear) {
      near.push({ a: pendingNear.a, b: it.alt, distance: pendingNear.d });
      pendingNear = null;
      lastPositive = false;
    } else {
      const last = all[all.length - 1];
      if (pendingOr && last) last.push(it.alt);
      else all.push([it.alt]);
      lastPositive = true;
    }
    pendingOr = false;
    pendingNot = false;
  }
  if (pendingOr || pendingNot) warnings.push('opDangling');
  if (pendingNear) {
    all.push([pendingNear.a]);
    warnings.push('nearBad');
  }
  const error = all.length + near.length > 0 ? null : not.length > 0 ? 'onlyNot' : 'empty';
  const firstAlt = all[0]?.[0] ?? near[0]?.a;
  return { query: { all, not, near }, error, warnings, firstWord: firstAlt?.text ?? '' };
}

/** „G26“, „H430“, „g 3056“ → Strong-Nummer; sonst null. */
export function parseStrong(input: string): { testament: 'OT' | 'NT'; number: number } | null {
  const m = /^\s*([GHgh])\s?0*(\d{1,5})\s*$/.exec(input);
  if (!m) return null;
  const number = Number(m[2]);
  if (number < 1) return null;
  return { testament: m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT', number };
}
