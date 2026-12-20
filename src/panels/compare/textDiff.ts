/**
 * Text differences report (Accordance "Compare Texts" / "List Text Differences"): two editions of
 * a chapter compared verse by verse, word by word (longest common subsequence). Options: ignore
 * case, punctuation and accents (diacritics, Hebrew points), and compare by lemma (Strong number of
 * the linked original-language word) instead of by word form, where the edition has that data.
 *
 * The report files (Markdown, CSV); the comparison is in `src/core/diff/words.ts`. The panel loads
 * the chapters (`readerApi.chapter`, read guard) and exports protected text only as far as the
 * export guard grants it (`DiffReport.tsx`).
 */
import { csvCell } from '../../core/csv';
import { kindOf, markedText, type DiffKind, type ReportVerse, type VerseDiff } from '../../core/diff/words';

// The comparison itself lives in `src/core/diff/` (shared with the panel's marking and the reader).
export {
  compareVerses,
  DEFAULT_OPTIONS,
  diffWords,
  keyOf,
  kindOf,
  lcsDiff,
  markedText,
  normalize,
  pieces,
  wordsOf,
  type DiffKind,
  type DiffOptions,
  type LemmaOf,
  type ReportVerse,
  type VerseDiff,
  type Word,
} from '../../core/diff/words';

export interface ReportMeta {
  title: string;
  /** "Joh 3" and the editions with their titles. */
  scope: string;
  a: { code: string; title: string };
  b: { code: string; title: string };
  options: string;
  /** Reference of a canon id ("Joh 3,16"). */
  ref: (canonId: number) => string;
  /** Verse texts that may be written (free, or granted by the export guard), per edition code. */
  allowed: (code: string, canonId: number) => boolean;
  /** Label of a difference kind. */
  kind: (k: DiffKind) => string;
  /** Shown instead of a withheld text. */
  withheld: string;
}

export function reportMarkdown(rows: readonly VerseDiff[], meta: ReportMeta): string {
  const lines = [`# ${meta.title}`, '', `${meta.scope} · **${meta.a.code}** (${meta.a.title}) ↔ **${meta.b.code}** (${meta.b.title})`, '', `_${meta.options}_`, ''];
  for (const d of rows) {
    lines.push(`## ${meta.ref(d.canonId)} — ${meta.kind(kindOf(d))}`, '');
    if (d.a) lines.push(`- **${meta.a.code}:** ${meta.allowed(meta.a.code, d.canonId) ? markedText(d.a, d.marksA, '~~') : meta.withheld}`);
    if (d.b) lines.push(`- **${meta.b.code}:** ${meta.allowed(meta.b.code, d.canonId) ? markedText(d.b, d.marksB, '**') : meta.withheld}`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

const csv = csvCell;

/** CSV: one row per differing verse with the differing words of each side. */
export function reportCsv(rows: readonly VerseDiff[], meta: ReportMeta): string {
  const words = (v: ReportVerse | null, marks: ReadonlySet<number>, code: string, id: number) =>
    !v ? '' : meta.allowed(code, id) ? [...marks].sort((x, y) => x - y).map((i) => v.words[i]!.form).join(' ') : meta.withheld;
  const text = (v: ReportVerse | null, code: string, id: number) => (!v ? '' : meta.allowed(code, id) ? v.text : meta.withheld);
  const head = ['reference', 'canon_id', 'kind', `only_${meta.a.code}`, `only_${meta.b.code}`, `text_${meta.a.code}`, `text_${meta.b.code}`];
  const body = rows.map((d) =>
    [meta.ref(d.canonId), d.canonId, kindOf(d), words(d.a, d.marksA, meta.a.code, d.canonId), words(d.b, d.marksB, meta.b.code, d.canonId), text(d.a, meta.a.code, d.canonId), text(d.b, meta.b.code, d.canonId)]
      .map(csv)
      .join(','),
  );
  return `﻿${[head.join(','), ...body].join('\r\n')}\r\n`;
}
