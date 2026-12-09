/**
 * Practice logic of the memory verses (V030-PLAN F5). Pure functions:
 *
 * - `tokenize` splits a verse into words and the text between them (punctuation, spaces).
 * - `firstLetters` shows only the first letter of each word (with its accents or vowel points).
 * - `clozeHidden` picks the words a cloze level hides: deterministic per verse (seeded hash), and
 *   progressive, so the words hidden at 25 % stay hidden at 50 %, 75 % and 100 %.
 * - `normalizeWord` / `diffWords` compare a typed verse with the text, ignoring punctuation, case and
 *   accents (German umlauts, Polish diacritics, Greek accents and breathings, Hebrew points).
 * - `toReview` grades a verse through the trainer's SM-2 (`../drill/sm2`).
 */
import type { MemoryReview, MemoryVerse } from '../../ipc/memory';
import type { DrillCardState } from '../../ipc/dossier';
import { review, type Grade } from '../drill/sm2';

export type Mode = 'reveal' | 'letters' | 'cloze' | 'type';
export const MODES: readonly Mode[] = ['reveal', 'letters', 'cloze', 'type'];
export type ClozeLevel = 25 | 50 | 75 | 100;
export const CLOZE_LEVELS: readonly ClozeLevel[] = [25, 50, 75, 100];

export interface Token {
  text: string;
  /** A word (letters, marks, digits); otherwise the text between words. */
  word: boolean;
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), word: false });
    out.push({ text: m[0], word: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), word: false });
  return out;
}

export function wordsOf(text: string): string[] {
  return tokenize(text)
    .filter((t) => t.word)
    .map((t) => t.text);
}

/** The first letter of a word with the marks that belong to it (accents, vowel points). */
export function firstLetter(word: string): string {
  const m = /^[\p{L}\p{N}][\p{M}]*/u.exec(word);
  return m ? m[0] : word.slice(0, 1);
}

/** The verse with every word cut to its first letter; punctuation and spaces stay. */
export function firstLetters(text: string): string {
  return tokenize(text)
    .map((t) => (t.word ? firstLetter(t.text) : t.text))
    .join('');
}

/** 32-bit FNV-1a with the murmur3 finalizer (FNV alone keeps neighbouring indexes in order). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Indexes (into the words) hidden at `level` percent. The order in which words disappear depends
 * only on `seed` (verse id + edition) and the word index, so it is the same every time and each
 * level hides a superset of the lower one.
 */
export function clozeHidden(seed: string, wordCount: number, level: ClozeLevel): Set<number> {
  const order = Array.from({ length: wordCount }, (_, i) => i).sort((a, b) => hash(`${seed}:${a}`) - hash(`${seed}:${b}`) || a - b);
  const n = level >= 100 ? wordCount : Math.max(wordCount > 0 ? 1 : 0, Math.round((wordCount * level) / 100));
  return new Set(order.slice(0, n));
}

const FOLD: Record<string, string> = {
  ł: 'l', // Polish ł has no decomposition
  ß: 'ss',
  ς: 'σ', // Greek final and lunate sigma
  ϲ: 'σ',
  ך: 'כ', // Hebrew final forms
  ם: 'מ',
  ן: 'נ',
  ף: 'פ',
  ץ: 'צ',
  æ: 'ae',
  œ: 'oe',
};

/** A word for comparison: lower case, without accents, points and punctuation. */
export function normalizeWord(word: string): string {
  return word
    .normalize('NFKD')
    .replace(/[\p{M}]/gu, '')
    .toLowerCase()
    .replace(/[łßςϲךםןףץæœ]/g, (c) => FOLD[c] ?? c)
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export type DiffPart =
  | { kind: 'ok'; expected: string; typed: string }
  | { kind: 'missing'; expected: string }
  | { kind: 'extra'; typed: string }
  | { kind: 'wrong'; expected: string; typed: string };

export interface Diff {
  parts: DiffPart[];
  /** Words of the verse typed correctly. */
  correct: number;
  /** Words of the verse. */
  total: number;
}

/** Word diff of a typed verse against the text (longest common subsequence of normalized words). */
export function diffWords(expectedText: string, typedText: string): Diff {
  const exp = wordsOf(expectedText);
  const typ = wordsOf(typedText);
  const a = exp.map(normalizeWord);
  const b = typ.map(normalizeWord);
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const raw: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      raw.push({ kind: 'ok', expected: exp[i]!, typed: typ[j]! });
      i++;
      j++;
    } else if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      raw.push({ kind: 'missing', expected: exp[i++]! });
    } else {
      raw.push({ kind: 'extra', typed: typ[j++]! });
    }
  }
  // A missing word next to an extra one is one wrong word.
  const parts: DiffPart[] = [];
  for (const p of raw) {
    const prev = parts[parts.length - 1];
    if (prev && ((prev.kind === 'extra' && p.kind === 'missing') || (prev.kind === 'missing' && p.kind === 'extra'))) {
      parts[parts.length - 1] = {
        kind: 'wrong',
        expected: prev.kind === 'missing' ? prev.expected : (p as { expected: string }).expected,
        typed: prev.kind === 'extra' ? prev.typed : (p as { typed: string }).typed,
      };
    } else parts.push(p);
  }
  return { parts, correct: lcs[0]?.[0] ?? 0, total: n };
}

/** Grade the "type it" result suggests: all words right = good, at least 80 % = hard, else again. */
export function suggestedGrade(d: Diff): Grade {
  const typedWrong = d.parts.some((p) => p.kind !== 'ok');
  if (d.total > 0 && d.correct === d.total && !typedWrong) return 2;
  return d.total > 0 && d.correct / d.total >= 0.8 ? 1 : 0;
}

/** The trainer's card state of a verse (`null` = new). */
export function memoryCardState(v: MemoryVerse): DrillCardState | null {
  if (v.lastDay == null) return null;
  return {
    cardId: String(v.id),
    ease: v.ease,
    interval: v.interval,
    reps: v.reps,
    lapses: v.lapses,
    dueDay: v.dueDay,
    lastDay: v.lastDay,
    lastGrade: v.lastGrade ?? 0,
  };
}

/** The state of a verse after a review with `grade` on calendar day `today` (SM-2 of the trainer). */
export function toReview(v: MemoryVerse, grade: Grade, today: number): MemoryReview {
  const s = review(memoryCardState(v), String(v.id), grade, today);
  return { ease: s.ease, interval: s.interval, reps: s.reps, lapses: s.lapses, dueDay: s.dueDay, lastDay: s.lastDay, lastGrade: s.lastGrade };
}

export type VerseStatus = 'new' | 'due' | 'learning' | 'learned';

/** New (never practised), due today, scheduled (learning), or learned (interval of 21 days or more). */
export function statusOf(v: MemoryVerse, today: number): VerseStatus {
  if (v.lastDay == null) return 'new';
  if (v.dueDay <= today) return 'due';
  return v.interval >= 21 ? 'learned' : 'learning';
}

export interface DeckCounts {
  total: number;
  due: number;
  fresh: number;
  learned: number;
}

/** Counts per deck name ('' = no deck). */
export function deckCounts(verses: readonly MemoryVerse[], today: number): Map<string, DeckCounts> {
  const out = new Map<string, DeckCounts>();
  for (const v of verses) {
    const c = out.get(v.deck) ?? { total: 0, due: 0, fresh: 0, learned: 0 };
    const s = statusOf(v, today);
    c.total++;
    if (s === 'due') c.due++;
    else if (s === 'new') c.fresh++;
    else if (s === 'learned') c.learned++;
    out.set(v.deck, c);
  }
  return out;
}

/** New verses per session unless the user asks for more. */
export const NEW_PER_SESSION = 10;

/** Ids to practise now: due verses (most overdue first), then up to `newLimit` new ones in the order added. */
export function sessionQueue(verses: readonly MemoryVerse[], today: number, newLimit: number): number[] {
  const due = verses.filter((v) => v.lastDay != null && v.dueDay <= today).sort((a, b) => a.dueDay - b.dueDay || a.canonFrom - b.canonFrom);
  const fresh = verses.filter((v) => v.lastDay == null).sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  return [...due, ...fresh.slice(0, Math.max(0, newLimit))].map((v) => v.id);
}
