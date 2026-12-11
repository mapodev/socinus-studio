/**
 * Export of the highlights list as Markdown, CSV or JSON (Accordance-style "export highlights").
 * Rows carry references, colours (with the user's colour names) and styles. Passage text is added
 * only when the user asks for it, and only as `userApi.exportQuotes` returns it: free editions as
 * they are, protected text (works, RNT 1630) as far as the export guard grants it — the rest stays
 * a reference with its citation. Nothing here reads text on its own.
 */
import type { Anchor, ExportedQuote } from '../../ipc/api';
import { csvCell } from '../../core/csv';
import { parseGuardError } from '../../ipc/api';
import type { HighlightRow } from '../../ipc/highlights';
import type { UiLang } from '../../app/i18n';
import { bookLabel, colorName, groupOf, isProtectedAnchor, markdownList, rowRef, type ColorNames } from './model';

type T = (key: string, vars?: Record<string, string | number>) => string;

export type ExportFormat = 'md' | 'csv' | 'json';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['md', 'csv', 'json'];

/** Anchors per `exportQuotes` call (the command accepts at most 50). */
export const QUOTE_BATCH = 50;
/** Most highlights whose text one export resolves (the rest are references only). */
export const EXPORT_TEXT_MAX = 2000;

/** Texts of an export by highlight id, and how many protected texts the guard held back. */
export interface ExportTexts {
  quotes: Map<number, ExportedQuote>;
  /** Highlights left as references: guard pause, budget or the text limit. */
  withheld: number;
}

export interface QuoteIo {
  exportQuotes: (anchors: Anchor[], defaultVersion: string) => Promise<ExportedQuote[]>;
}

/**
 * Resolves the texts of `rows`. Free anchors go in batches (free texts are not counted by the
 * guard). Protected anchors (works, RNT 1630) go in ONE call, because one export is one action of
 * the export rule (ADR 0001: per action at most 40 chapters/sections, 30,000 characters, 25 % of a
 * work); that call takes at most [`QUOTE_BATCH`] of them, the rest stay references. A guard refusal
 * (pause, budget) leaves all protected ones as references; other errors are thrown.
 */
export async function collectTexts(rows: readonly HighlightRow[], defaultVersion: string, io: QuoteIo): Promise<ExportTexts> {
  const quotes = new Map<number, ExportedQuote>();
  const take = rows.slice(0, EXPORT_TEXT_MAX);
  let withheld = rows.length - take.length;
  const free = take.filter((r) => !isProtectedAnchor(r.anchor, defaultVersion));
  const guarded = take.filter((r) => isProtectedAnchor(r.anchor, defaultVersion));
  const ask = async (batch: readonly HighlightRow[]) => {
    const got = await io.exportQuotes(
      batch.map((r) => r.anchor),
      defaultVersion,
    );
    batch.forEach((r, j) => {
      const q = got[j];
      if (q) quotes.set(r.id, q);
      if (q && q.protected && q.text == null) withheld += 1;
    });
  };
  for (let i = 0; i < free.length; i += QUOTE_BATCH) await ask(free.slice(i, i + QUOTE_BATCH));
  if (guarded.length > 0) {
    withheld += Math.max(0, guarded.length - QUOTE_BATCH);
    const once = guarded.slice(0, QUOTE_BATCH);
    try {
      await ask(once);
    } catch (e) {
      if (!parseGuardError(e)) throw e;
      withheld += once.length;
    }
  }
  return { quotes, withheld };
}

const canonParts = (canon: number) => ({ book: Math.floor(canon / 1_000_000), chapter: Math.floor(canon / 1000) % 1000, verse: canon % 1000 });

/** One flat record per highlight (the JSON entries and the CSV rows). */
export interface ExportRecord {
  reference: string;
  kind: 'bible' | 'work';
  book: number | null;
  bookName: string | null;
  chapter: number | null;
  verseFrom: number | null;
  chapterTo: number | null;
  verseTo: number | null;
  canonFrom: number | null;
  canonTo: number | null;
  edition: string | null;
  work: string | null;
  workSlug: string | null;
  workLang: string | null;
  section: string | null;
  color: string;
  colorName: string;
  style: string;
  created: string;
  updated: string;
  text: string | null;
  source: string | null;
  truncated: boolean;
}

const iso = (seconds: number) => (seconds > 0 ? new Date(seconds * (seconds < 1e12 ? 1000 : 1)).toISOString() : '');

export function exportRecords(rows: readonly HighlightRow[], names: ColorNames, lang: UiLang, t: T, texts?: ExportTexts): ExportRecord[] {
  return rows.map((r) => {
    const a = r.anchor;
    const q = texts?.quotes.get(r.id);
    const common = {
      reference: rowRef(r, lang),
      color: r.color,
      colorName: colorName(t, r.color, names),
      style: r.style,
      created: iso(r.createdAt),
      updated: iso(r.updatedAt),
      text: q?.text ?? null,
      source: q ? q.citation || null : null,
      truncated: q?.truncated ?? false,
    };
    if (a.type === 'bible') {
      const from = canonParts(a.canonFrom);
      const to = canonParts(a.canonTo);
      return {
        ...common,
        kind: 'bible',
        book: from.book,
        bookName: bookLabel(from.book, lang),
        chapter: from.chapter,
        verseFrom: from.verse,
        chapterTo: to.chapter,
        verseTo: to.verse,
        canonFrom: a.canonFrom,
        canonTo: a.canonTo,
        edition: a.version ?? null,
        work: null,
        workSlug: null,
        workLang: null,
        section: null,
      };
    }
    return {
      ...common,
      kind: 'work',
      book: null,
      bookName: null,
      chapter: null,
      verseFrom: null,
      chapterTo: null,
      verseTo: null,
      canonFrom: null,
      canonTo: null,
      edition: null,
      work: groupOf(r, lang).label,
      workSlug: a.workSlug,
      workLang: a.lang,
      section: r.place?.sectionTitle ?? null,
    };
  });
}

const CSV_COLUMNS: readonly (keyof ExportRecord)[] = [
  'reference',
  'kind',
  'bookName',
  'chapter',
  'verseFrom',
  'chapterTo',
  'verseTo',
  'edition',
  'work',
  'section',
  'colorName',
  'color',
  'style',
  'created',
  'text',
  'source',
];

/** A CSV field (RFC 4180): quoted when it holds a separator, quote or line break. */
export const csvField = csvCell;

/** CSV with a header row; a byte order mark so spreadsheet apps read the umlauts right. */
export function csvList(records: readonly ExportRecord[]): string {
  const lines = [CSV_COLUMNS.join(','), ...records.map((r) => CSV_COLUMNS.map((c) => csvField(r[c])).join(','))];
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function jsonList(records: readonly ExportRecord[], title: string, withText: boolean): string {
  const items = records.map((r) => {
    const out: Partial<ExportRecord> = { ...r };
    if (!withText) {
      delete out.text;
      delete out.source;
      delete out.truncated;
    }
    return out;
  });
  return `${JSON.stringify({ title, format: 'socinus-studio-highlights', version: 1, count: items.length, highlights: items }, null, 2)}\n`;
}

/** Markdown list; with texts, each granted text follows its line as a quote with its source. */
export function markdownWithTexts(rows: readonly HighlightRow[], names: ColorNames, lang: UiLang, t: T, texts?: ExportTexts): string {
  const md = markdownList(rows, names, lang, t);
  if (!texts || texts.quotes.size === 0) return md;
  // markdownList writes one "- " line per row, in the order of `rows` (`groupRows` only adds headings).
  const order = rows;
  let i = 0;
  const out: string[] = [];
  for (const line of md.split('\n')) {
    out.push(line);
    if (!line.startsWith('- ')) continue;
    const row = order[i++];
    const q = row ? texts.quotes.get(row.id) : undefined;
    if (q?.text) {
      for (const l of q.text.split('\n')) out.push(`  > ${l}`);
      if (q.protected && q.citation) out.push(`  > — ${q.citation}`);
    }
  }
  return out.join('\n');
}

/** The file content of an export. */
export function exportContent(format: ExportFormat, rows: readonly HighlightRow[], names: ColorNames, lang: UiLang, t: T, texts?: ExportTexts): string {
  if (format === 'md') return markdownWithTexts(rows, names, lang, t, texts);
  const records = exportRecords(rows, names, lang, t, texts);
  return format === 'csv' ? csvList(records) : jsonList(records, t('highlights.exportTitle'), texts != null);
}
