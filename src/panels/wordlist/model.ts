/**
 * Pure logic of the word list manager: the canon range of a scope, sorting, the Markdown and CSV
 * export (lexicon data and counts only, no passage text) and the verses of a memory deck.
 */
import { csvCell } from '../../core/csv';
import type { Anchor } from '../../ipc/api';
import type { WordListEntry } from '../../ipc/wordlist';

export type Scope = 'passage' | 'chapter' | 'book' | 'custom';
export const SCOPES: readonly Scope[] = ['passage', 'chapter', 'book', 'custom'];

export interface Passage {
  book: number;
  chapter: number;
  verse?: number | null;
  verseTo?: number | null;
}

/** Canon range of a scope around the linked passage; `custom` uses the parsed range. */
export function scopeRange(scope: Scope, p: Passage, custom: { canonFrom: number; canonTo: number } | null): { canonFrom: number; canonTo: number } | null {
  const book = p.book * 1_000_000;
  const chapter = book + p.chapter * 1000;
  switch (scope) {
    case 'book':
      return { canonFrom: book + 1000, canonTo: book + 999_999 };
    case 'chapter':
      return { canonFrom: chapter + 1, canonTo: chapter + 999 };
    case 'passage': {
      const v = p.verse ?? 1;
      return { canonFrom: chapter + v, canonTo: chapter + Math.max(p.verseTo ?? v, v) };
    }
    case 'custom':
      return custom;
  }
}

/**
 * Range bounds for the label: a whole chapter (verse 1 … 999) as verse 0 … 999, which
 * `formatReference` writes as "Joh 1" instead of "Joh 1,1-999".
 */
export function labelBounds(r: { canonFrom: number; canonTo: number }): [number, number] {
  const wholeChapter = r.canonFrom % 1000 === 1 && r.canonTo % 1000 === 999;
  return [wholeChapter ? r.canonFrom - 1 : r.canonFrom, r.canonTo];
}

export type SortKey = 'count' | 'total' | 'lemma' | 'first' | 'strong';
export const SORT_KEYS: readonly SortKey[] = ['count', 'total', 'lemma', 'first', 'strong'];

/** Strong label: G3056 / H430. */
export const strongLabel = (e: Pick<WordListEntry, 'testament' | 'strong'>) => `${e.testament === 'NT' ? 'G' : 'H'}${e.strong}`;

/** Lemma without accents and points, for an alphabetical order. */
const plain = (s: string | null) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Sorted copy: counts and totals descending, lemma alphabetically, first occurrence and Strong ascending. */
export function sortEntries(entries: readonly WordListEntry[], key: SortKey): WordListEntry[] {
  const out = [...entries];
  const tie = (a: WordListEntry, b: WordListEntry) => a.first - b.first || a.strong - b.strong;
  switch (key) {
    case 'count':
      return out.sort((a, b) => b.count - a.count || tie(a, b));
    case 'total':
      return out.sort((a, b) => b.total - a.total || tie(a, b));
    case 'lemma':
      return out.sort((a, b) => plain(a.lemma).localeCompare(plain(b.lemma)) || tie(a, b));
    case 'first':
      return out.sort(tie);
    case 'strong':
      return out.sort((a, b) => a.testament.localeCompare(b.testament) || a.strong - b.strong);
  }
}

export interface ExportLabels {
  title: string;
  /** "Joh 1 · ≤ 10× im NT". */
  subtitle: string;
  ref: (canonId: number) => string;
  head: { lemma: string; translit: string; gloss: string; strong: string; count: string; total: string; first: string };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

export function markdownTable(entries: readonly WordListEntry[], l: ExportLabels): string {
  const h = l.head;
  const lines = [
    `# ${l.title}`,
    '',
    l.subtitle,
    '',
    `| ${h.lemma} | ${h.translit} | ${h.gloss} | ${h.strong} | ${h.count} | ${h.total} | ${h.first} |`,
    '|---|---|---|---|---:|---:|---|',
    ...entries.map((e) => `| ${cell(e.lemma ?? '')} | ${cell(e.translit ?? '')} | ${cell(e.gloss?.text ?? '')} | ${strongLabel(e)} | ${e.count} | ${e.total} | ${l.ref(e.first)} |`),
  ];
  return `${lines.join('\n')}\n`;
}

const csvField = csvCell;

export function csvTable(entries: readonly WordListEntry[], l: Pick<ExportLabels, 'ref'>): string {
  const head = ['lemma', 'translit', 'gloss', 'strong', 'count', 'total', 'first', 'first_canon_id'];
  const rows = entries.map((e) => [e.lemma, e.translit, e.gloss?.text, strongLabel(e), e.count, e.total, l.ref(e.first), e.first].map(csvField).join(','));
  return `﻿${[head.join(','), ...rows].join('\r\n')}\r\n`;
}

/** Most verses a memory deck from a word list gets. */
export const DECK_MAX = 50;

/** One verse per word (its first occurrence in the range), each verse once, in canon order. */
export function deckAnchors(entries: readonly WordListEntry[], max = DECK_MAX): Anchor[] {
  const verses: number[] = [];
  for (const e of entries) {
    if (!verses.includes(e.first)) verses.push(e.first);
    if (verses.length >= max) break;
  }
  return verses.sort((a, b) => a - b).map((id) => ({ type: 'bible', canonFrom: id, canonTo: id }));
}

/** Edition of the deck: the original text of the testament if installed, else the default edition. */
export function deckVersion(entries: readonly WordListEntry[], installed: readonly string[], fallback: string): string {
  const nt = entries.filter((e) => e.testament === 'NT').length;
  const want = nt * 2 >= entries.length ? ['SCR1894', 'TR1550', 'ELZ1624', 'RP2018'] : ['WLC'];
  return want.find((c) => installed.includes(c)) ?? fallback;
}

/**
 * A filter field ("at most n× in the NT", "at least n× here"): empty = no filter; anything but a
 * whole number from 1 is reported (it used to be ignored without a word).
 */
export function filterNumber(raw: string): { value: number | null; invalid: boolean } {
  const s = raw.trim();
  if (s === '') return { value: null, invalid: false };
  if (!/^\d{1,7}$/.test(s) || Number(s) < 1) return { value: null, invalid: true };
  return { value: Number(s), invalid: false };
}
