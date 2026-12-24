/**
 * Word differences between editions (Accordance "Compare Texts"), shared by the compare panel's
 * marking (`./againstBase.ts`), the differences report (`src/panels/compare/DiffReport.tsx`) and
 * the reader's marking (CW1b): words of a verse, their comparison keys under the options (ignore
 * case, punctuation, accents; by lemma = the Strong number of the linked original word), and the
 * longest common subsequence of two key lists. Pure functions.
 */
import { decodeTokens } from '../tokens';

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

/** The differing words of two verses (indexes per side), by longest common subsequence under `o`. */
export function diffWords(a: { readonly words: readonly Word[] }, b: { readonly words: readonly Word[] }, o: DiffOptions): { a: Set<number>; b: Set<number> } {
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
      const d = diffWords(va, vb, o);
      if (d.a.size + d.b.size > 0) out.push({ canonId: id, a: va, b: vb, marksA: d.a, marksB: d.b });
    } else if (va && va.words.length > 0) out.push({ canonId: id, a: va, b: null, marksA: new Set(va.words.map((_, i) => i)), marksB: new Set() });
    else if (vb && vb.words.length > 0) out.push({ canonId: id, a: null, b: vb, marksA: new Set(), marksB: new Set(vb.words.map((_, i) => i)) });
  }
  return out;
}

/** Text of a verse in pieces, marked words flagged (adjacent marked words form one piece). */
export function pieces(v: { readonly text: string; readonly words: readonly Word[] }, marks: ReadonlySet<number>): { text: string; mark: boolean }[] {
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
export function markedText(v: { readonly text: string; readonly words: readonly Word[] }, marks: ReadonlySet<number>, open: string, close = open): string {
  return pieces(v, marks)
    .map((p) => (p.mark ? `${open}${p.text}${close}` : p.text))
    .join('');
}
