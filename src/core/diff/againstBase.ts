/**
 * Differences of any number of editions against one base edition (PLAN-1.0.0 §5.2 CW1a), for the
 * compare panel and the reader's panes:
 *
 * - same language as the base: word by word, longest common subsequence under the options of the
 *   differences report (ignore case, punctuation, accents; by lemma where both carry Strong links);
 * - another language: by lemma when both editions carry Strong links — a word is marked when none
 *   of its original-language words (Strong numbers) is matched by an occurrence left in the base's
 *   verse (occurrences counted as runs of adjacent words, so word order, which differs between
 *   languages, does not count);
 * - another language without Strong links on either side: no marks (`none`; the UI says why).
 *
 * Verses are paired by canon id (an edition's verse may cover several canon ids). Only the other
 * editions are marked; the base is the reference. Pure functions.
 */
import { decodeTokens } from '../tokens';
import { LIKELY_PM, likelyLemma, type LemmaLink, type LemmaLinks } from './lemmas';
import { diffWords, keyOf, wordsOf, type DiffOptions, type Word } from './words';

/** How an edition is compared with the base. */
export type PairMode = 'base' | 'word' | 'lemma' | 'none';

/** A word with every original word its tokens link to (`lemma`: the first likely one). */
export interface MarkWord extends Word {
  links: readonly LemmaLink[];
}

export interface MarkVerse {
  canonIds: readonly number[];
  words: readonly MarkWord[];
}

export interface MarkEdition {
  code: string;
  /** Language code ("de", "en", "grc", …); only the primary subtag counts. */
  lang: string;
  verses: readonly MarkVerse[];
}

export interface EditionMarks {
  mode: PairMode;
  /** Indexes of the marked words, per verse index of the edition. */
  marks: Map<number, Set<number>>;
  /** Marked words in all. */
  count: number;
}

const primary = (lang: string) => lang.split(/[-_]/)[0]!.toLowerCase();

/** The two editions are in one language (word comparison). */
export function sameLanguage(a: string, b: string): boolean {
  return primary(a) === primary(b);
}

/** Words of a verse with their links (none without `links`). */
export function markWords(text: string, tokensJson: string, canonId: number, links?: LemmaLinks | null): MarkWord[] {
  if (!links) return wordsOf(text, tokensJson, canonId).map((w) => ({ ...w, links: [] }));
  const words = wordsOf(text, tokensJson, canonId, likelyLemma(links));
  let tokens: ReturnType<typeof decodeTokens> = [];
  try {
    tokens = decodeTokens(tokensJson);
  } catch {
    tokens = [];
  }
  return words.map((w) => {
    const seen = new Map<string, number>();
    for (const t of tokens) {
      if (t.end <= w.start || t.start >= w.end) continue;
      for (const l of links(canonId, t)) seen.set(l.key, Math.max(seen.get(l.key) ?? 0, l.confidence));
    }
    return { ...w, links: [...seen].map(([key, confidence]) => ({ key, confidence })) };
  });
}

/** The edition links at least one of its words to an original-language word. */
export function hasLemmas(e: Pick<MarkEdition, 'verses'>): boolean {
  return e.verses.some((v) => v.words.some((w) => w.links.length > 0));
}

/** How `other` is compared with `base`. */
export function pairMode(base: MarkEdition, other: MarkEdition): PairMode {
  if (other.code === base.code) return 'base';
  if (sameLanguage(base.lang, other.lang)) return 'word';
  return hasLemmas(base) && hasLemmas(other) ? 'lemma' : 'none';
}

/** Editions whose words need link data for a comparison against `base` (other languages, and every one by lemma); the base first. */
export function needsLemmas(base: Pick<MarkEdition, 'code' | 'lang'>, editions: readonly Pick<MarkEdition, 'code' | 'lang'>[], o: Pick<DiffOptions, 'byLemma'>): string[] {
  const cross = editions.filter((e) => e.code !== base.code && (o.byLemma || !sameLanguage(base.lang, e.lang)));
  return cross.length > 0 ? [base.code, ...cross.map((e) => e.code)] : [];
}

/** Base verse indexes by canon id. */
function indexByCanon(base: MarkEdition): Map<number, number[]> {
  const map = new Map<number, number[]>();
  base.verses.forEach((v, i) => {
    for (const id of v.canonIds) map.set(id, [...(map.get(id) ?? []), i]);
  });
  return map;
}

/** The base's words of the verses covering `canonIds`, in order; null if the base has none of them. */
function baseWords(base: MarkEdition, byCanon: Map<number, number[]>, canonIds: readonly number[]): MarkWord[] | null {
  const idx = [...new Set(canonIds.flatMap((id) => byCanon.get(id) ?? []))].sort((a, b) => a - b);
  return idx.length === 0 ? null : idx.flatMap((i) => base.verses[i]!.words);
}

function wordMarks(v: MarkVerse, against: readonly MarkWord[] | null, o: DiffOptions): Set<number> {
  if (!against) return new Set(v.words.flatMap((w, i) => (keyOf(w, o) ? [i] : [])));
  return diffWords(v, { words: against }, o).a;
}

/**
 * Occurrences of each lemma in a verse: maximal runs of consecutive words linked to it, so a
 * phrase tagged to one original word ("the beginning" → ἀρχή) counts once. Adjacent repeats
 * ("holy, holy") count once too, on both sides alike.
 */
function lemmaRuns(words: readonly (readonly string[])[]): Map<string, [number, number][]> {
  const runs = new Map<string, [number, number][]>();
  words.forEach((keys, i) => {
    for (const k of new Set(keys)) {
      const list = runs.get(k) ?? [];
      const last = list.at(-1);
      if (last && last[1] === i - 1) last[1] = i;
      else list.push([i, i]);
      runs.set(k, list);
    }
  });
  return runs;
}

/**
 * Words of `v` that render an original word the base's verse does not have: per lemma, the
 * occurrences beyond the base's count (in reading order) are unmatched, and a word is marked when
 * none of its likely lemmas is matched. A word linked to several original words ("the Word" →
 * article and noun) uses up an occurrence of each, as the base renders them as separate words. The
 * base counts with every link, also uncertain ones, so a weak link there never marks a word here.
 * A verse the base has but links nothing in is not compared.
 */
function lemmaMarks(v: MarkVerse, against: readonly MarkWord[] | null): Set<number> {
  if (against && !against.some((w) => w.links.length > 0)) return new Set();
  const left = new Map<string, number>();
  for (const [k, runs] of lemmaRuns((against ?? []).map((w) => w.links.map((l) => l.key)))) left.set(k, runs.length);
  const likely = v.words.map((w) => w.links.filter((l) => l.confidence >= LIKELY_PM).map((l) => l.key));
  const covered = new Set<number>();
  for (const [k, runs] of lemmaRuns(likely)) {
    for (const [from, to] of runs) {
      const n = left.get(k) ?? 0;
      if (n === 0) continue;
      left.set(k, n - 1);
      for (let i = from; i <= to; i++) covered.add(i);
    }
  }
  const marks = new Set<number>();
  likely.forEach((keys, i) => {
    if (keys.length > 0 && !covered.has(i)) marks.add(i);
  });
  return marks;
}

/** Marks of every edition against `base` (the base itself and `none` pairs carry no marks). */
export function marksAgainstBase(base: MarkEdition, editions: readonly MarkEdition[], o: DiffOptions): Map<string, EditionMarks> {
  const byCanon = indexByCanon(base);
  const baseLinked = hasLemmas(base);
  const out = new Map<string, EditionMarks>();
  for (const e of editions) {
    const mode = pairMode(base, e);
    // "By lemma" only where both sides link: a linked word never equals an unlinked one.
    const po: DiffOptions = { ...o, byLemma: o.byLemma && baseLinked && hasLemmas(e) };
    const marks = new Map<number, Set<number>>();
    let count = 0;
    if (mode === 'word' || mode === 'lemma') {
      e.verses.forEach((v, i) => {
        const against = baseWords(base, byCanon, v.canonIds);
        const m = mode === 'word' ? wordMarks(v, against, po) : lemmaMarks(v, against);
        if (m.size > 0) {
          marks.set(i, m);
          count += m.size;
        }
      });
    }
    out.set(e.code, { mode, marks, count });
  }
  return out;
}
