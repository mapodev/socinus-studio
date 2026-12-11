/**
 * Text differences report (Accordance "Compare Texts" / "List Text Differences"): two editions of
 * a chapter compared verse by verse, word by word (longest common subsequence). Options: ignore
 * case, punctuation and accents (diacritics, Hebrew points), and compare by lemma (Strong number of
 * the linked original-language word) instead of by word form, where the edition has that data.
 *
 * Pure functions; the panel loads the chapters (`readerApi.chapter`, read guard) and exports
 * protected text only as far as the export guard grants it (`DiffReport.tsx`).
 */
import { csvCell } from '../../core/csv';
import { decodeTokens } from '../../core/tokens';

export interface DiffOptions {
  ignoreCase: boolean;
  ignorePunct: boolean;
  ignoreAccents: boolean;
  byLemma: boolean;
}

export const DEFAULT_OPTIONS: DiffOptions = { ignoreCase: true, ignorePunct: true, ignoreAccents: false, byLemma: false };

/** A word of a verse: its span in the text and, if known, the lemma key of its original word. */
export interface Word {
  start: number;
  end: number;
  form: string;
  lemma: string | null;
}

export interface ReportVerse {
  canonId: number;
  chapter: number;
  verse: number;
  text: string;
  words: Word[];
}

/** Lemma key of a token (`${testament}${strong}`), or null. */
export type LemmaOf = (canonId: number, token: { index: number; srcWordIds: readonly number[] }) => string | null;

/**
 * Words of a verse: whitespace-separated pieces (punctuation stays with its word). The lemma of a
 * word is that of the first token overlapping it that has one.
 */
export function wordsOf(text: string, tokensJson: string, canonId: number, lemmaOf?: LemmaOf): Word[] {
  let tokens: ReturnType<typeof decodeTokens> = [];
  if (lemmaOf) {
    try {
      tokens = decodeTokens(tokensJson);
    } catch {
      tokens = [];
    }
  }
  const out: Word[] = [];
  for (const m of text.matchAll(/\S+/gu)) {
    const start = m.index;
    const end = start + m[0].length;
    let lemma: string | null = null;
    for (const t of tokens) {
      if (t.end <= start || t.start >= end) continue;
      lemma = lemmaOf!(canonId, t);
      if (lemma) break;
    }
    out.push({ start, end, form: m[0], lemma });
  }
  return out;
}

/** Comparison form of a word under the options ('' = ignored, e.g. a lone dash). */
export function normalize(form: string, o: Pick<DiffOptions, 'ignoreCase' | 'ignorePunct' | 'ignoreAccents'>): string {
  let s = form.normalize('NFC');
  if (o.ignorePunct) s = s.replace(/[\p{P}\p{S}]/gu, '');
  if (o.ignoreAccents) s = s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
  if (o.ignoreCase) s = s.toLocaleLowerCase();
  return s;
}

export function keyOf(w: Word, o: DiffOptions): string {
  if (o.byLemma && w.lemma) return `\u0001${w.lemma}`;
  return normalize(w.form, o);
}

/** Longest common subsequence of two key lists: which positions of each side are unmatched. */
export function lcsDiff(a: readonly string[], b: readonly string[]): { a: boolean[]; b: boolean[] } {
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const da = new Array<boolean>(n).fill(true);
  const db = new Array<boolean>(m).fill(true);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      da[i] = false;
      db[j] = false;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return { a: da, b: db };
}

/** Longest verse compared word by word (longer ones are marked as one difference if unequal). */
const MAX_WORDS = 600;

export interface VerseDiff {
  canonId: number;
  a: ReportVerse | null;
  b: ReportVerse | null;
  /** Indexes of the differing words of each side. */
  marksA: Set<number>;
  marksB: Set<number>;
}

export type DiffKind = 'changed' | 'onlyA' | 'onlyB';

export function kindOf(d: VerseDiff): DiffKind {
  return !d.b ? 'onlyA' : !d.a ? 'onlyB' : 'changed';
}

function sideDiff(a: ReportVerse, b: ReportVerse, o: DiffOptions): { a: Set<number>; b: Set<number> } {
  const ka = a.words.map((w) => keyOf(w, o));
  const kb = b.words.map((w) => keyOf(w, o));
  const ia = ka.flatMap((k, i) => (k ? [i] : []));
  const ib = kb.flatMap((k, i) => (k ? [i] : []));
  if (ia.length > MAX_WORDS || ib.length > MAX_WORDS) {
    const same = ia.map((i) => ka[i]).join(' ') === ib.map((i) => kb[i]).join(' ');
    return same ? { a: new Set(), b: new Set() } : { a: new Set(ia), b: new Set(ib) };
  }
  const d = lcsDiff(
    ia.map((i) => ka[i]!),
    ib.map((i) => kb[i]!),
  );
  return { a: new Set(ia.filter((_, x) => d.a[x])), b: new Set(ib.filter((_, x) => d.b[x])) };
}

/**
 * The differing verses of two editions, in canon order: verses paired by canon id; a verse only one
 * edition has is listed as such. Verses without any difference are left out.
 */
export function compareVerses(a: readonly ReportVerse[], b: readonly ReportVerse[], o: DiffOptions): VerseDiff[] {
  const byB = new Map(b.map((v) => [v.canonId, v]));
  const ids = [...new Set([...a.map((v) => v.canonId), ...b.map((v) => v.canonId)])].sort((x, y) => x - y);
  const byA = new Map(a.map((v) => [v.canonId, v]));
  const out: VerseDiff[] = [];
  for (const id of ids) {
    const va = byA.get(id) ?? null;
    const vb = byB.get(id) ?? null;
    if (va && vb) {
      const d = sideDiff(va, vb, o);
      if (d.a.size + d.b.size > 0) out.push({ canonId: id, a: va, b: vb, marksA: d.a, marksB: d.b });
    } else if (va && va.words.length > 0) out.push({ canonId: id, a: va, b: null, marksA: new Set(va.words.map((_, i) => i)), marksB: new Set() });
    else if (vb && vb.words.length > 0) out.push({ canonId: id, a: null, b: vb, marksA: new Set(), marksB: new Set(vb.words.map((_, i) => i)) });
  }
  return out;
}

/** Text of a verse in pieces, marked words flagged (adjacent marked words form one piece). */
export function pieces(v: ReportVerse, marks: ReadonlySet<number>): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let pos = 0;
  const push = (text: string, mark: boolean) => {
    if (!text) return;
    const last = out.at(-1);
    if (last && last.mark === mark) last.text += text;
    else out.push({ text, mark });
  };
  v.words.forEach((w, i) => {
    const mark = marks.has(i);
    const gap = v.text.slice(pos, w.start);
    // A space between two marked words belongs to the marked run.
    push(gap, mark && i > 0 && marks.has(i - 1));
    push(v.text.slice(w.start, w.end), mark);
    pos = w.end;
  });
  push(v.text.slice(pos), false);
  return out;
}

/** Verse text with the differing words between markers (Markdown: ~~A~~ / **B**). */
export function markedText(v: ReportVerse, marks: ReadonlySet<number>, open: string, close = open): string {
  return pieces(v, marks)
    .map((p) => (p.mark ? `${open}${p.text}${close}` : p.text))
    .join('');
}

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
