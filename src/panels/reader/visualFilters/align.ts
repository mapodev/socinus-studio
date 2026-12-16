/**
 * Morphology for the original-language editions of `bibles.szdb` (Robinson-Pierpont, Textus
 * Receptus, Westminster Leningrad Codex …). Their verses carry no word tokens, so the words of each
 * verse are paired with the tagged source words (TAGNT/TAHOT via `vf_source_words`) of the same canon
 * verses by a longest common subsequence over letter-only keys. In the NT only the words of the
 * edition's text family take part (TR/Byzantine editions the `K` words, critical editions the `N`
 * words), so variants of the other family cannot steal a pairing. Words without a partner (textual
 * variants, ketiv/qere) stay uncoloured. Only while a filter is on, the verses get plain word tokens
 * (no Strong links) so the reader can put the slot on each word.
 *
 * Homographs: keys drop accents and breathings, so `ἤ`/`ἡ` or `ὅ`/`ὁ` share a key. The pairing
 * still runs in verse order, so a homograph is only mispaired where the edition and the tagged text
 * differ right there; the article check for unpaired words compares exact forms (classify.ts).
 */
import type { Testament } from '../../../ipc/api';
import type { ChapterData, ReaderVerse } from '../../../ipc/reader';
import { greekKey, sameGreekWord } from '../../../core/originalText';
import { classifyVerse, type VfWord } from './classify';
import type { PresetId } from './presets';

/** A tagged source word (`vf_source_words`, or a word of the interlinear lookups without witness). */
export interface SourceWord {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  morph: string | null;
  strong: number | null;
  /** TAGNT witness letters (`N`, `K`, `O`); empty or absent = every text. */
  witness?: string;
}

/** NT text family of an edition: `N` (critical text) or `K` (TR, Byzantine). */
export type Basis = 'N' | 'K';
const CRITICAL = new Set(['TISCH8', 'WH1881', 'NES1904']);
export const basisOf = (version: string): Basis => (CRITICAL.has(version) ? 'N' : 'K');

const inBasis = (w: SourceWord, basis: Basis | null) => basis == null || !w.witness || w.witness.includes(basis);

export interface EditionWord {
  start: number;
  end: number;
  key: string;
}

/** Comparison key: Greek without marks and case; Hebrew consonants only (no points, maqqef, `/`). */
export function wordKey(text: string, testament: Testament): string {
  return testament === 'NT' ? greekKey(text) : text.replace(/[^א-ת]/g, '');
}

/** Words of a verse with their offsets (letters and their marks; maqqef and punctuation split). */
export function editionWords(text: string, testament: Testament): EditionWord[] {
  const out: EditionWord[] = [];
  for (const m of text.matchAll(/[\p{L}\p{M}]+(?:[᾽’ʼ'][\p{L}\p{M}]*)?/gu)) {
    const key = wordKey(m[0], testament);
    if (key !== '') out.push({ start: m.index, end: m.index + m[0].length, key });
  }
  return out;
}

/** For every key of `a` the index of its partner in `b` (longest common subsequence), else -1. */
export function pairWords(a: readonly string[], b: readonly string[], same: (x: string, y: string) => boolean): number[] {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = same(a[i]!, b[j]!) ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const out = new Array<number>(n).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(a[i]!, b[j]!) && dp[i * w + j] === dp[(i + 1) * w + j + 1]! + 1) {
      out[i] = j;
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i += 1;
    else j += 1;
  }
  return out;
}

/** `tokens_json` of plain word tokens (`[gap, length]`, no word ids; core/tokens.ts). */
export function plainTokensJson(words: readonly EditionWord[]): string {
  let cursor = 0;
  const rows = words.map((w) => {
    const row = [w.start - cursor, w.end - w.start];
    cursor = w.end;
    return row;
  });
  return JSON.stringify(rows);
}

export interface FilteredChapter {
  data: ChapterData;
  /** Slot per `verse:tokenIndex` of the plain tokens. */
  slots: Map<string, number>;
}

/** Source words of a verse in text order. */
function sourceOf(row: ReaderVerse, byCanon: ReadonlyMap<number, SourceWord[]>): SourceWord[] {
  return row.canonIds.flatMap((id) => byCanon.get(id) ?? []);
}

/** One verse without tokens of its own: its words, the source words and the partner of each word (-1 = none). */
interface PairedVerse {
  row: ReaderVerse;
  words: EditionWord[];
  src: SourceWord[];
  pairs: number[];
}

/**
 * The chapter with plain word tokens on every verse that has none; `visit` sees each such verse
 * with its pairing. Verses that already carry tokens are left as they are.
 */
function pairVerses(data: ChapterData, source: readonly SourceWord[], testament: Testament, basis: Basis | null, visit: (v: PairedVerse) => void): ChapterData {
  const byCanon = new Map<number, SourceWord[]>();
  for (const w of [...source].sort((x, y) => x.canonId - y.canonId || x.ordinal - y.ordinal)) {
    if (w.testament !== testament || !inBasis(w, testament === 'NT' ? basis : null)) continue;
    const list = byCanon.get(w.canonId);
    if (list) list.push(w);
    else byCanon.set(w.canonId, [w]);
  }
  const same = testament === 'NT' ? sameGreekWord : (x: string, y: string) => x === y;
  const verses = data.verses.map((row) => {
    if (row.tokensJson.trim() !== '[]' && row.tokensJson.trim() !== '') return row;
    const words = editionWords(row.text, testament);
    const src = sourceOf(row, byCanon);
    const pairs = pairWords(
      words.map((w) => w.key),
      src.map((s) => wordKey(s.surface, testament)),
      same,
    );
    visit({ row, words, src, pairs });
    return { ...row, tokensJson: plainTokensJson(words) };
  });
  return { ...data, verses };
}

/**
 * The chapter with plain word tokens on every verse that has none, and the slot of each such word
 * under `preset`. Verses that already carry tokens are left as they are.
 */
export function filterChapter(data: ChapterData, source: readonly SourceWord[], testament: Testament, preset: PresetId, basis: Basis | null = null): FilteredChapter {
  const slots = new Map<string, number>();
  const out = pairVerses(data, source, testament, basis, ({ row, words, src, pairs }) => {
    // Unpaired words keep their form for the article check (classify.ts); the θεός neighbourhood is
    // the displayed edition's own word order.
    const seq: VfWord[] = pairs.map((j, i) =>
      j < 0 ? { morph: null, strong: null, surface: row.text.slice(words[i]!.start, words[i]!.end) } : { morph: src[j]!.morph, strong: src[j]!.strong },
    );
    classifyVerse(seq, testament, preset).forEach((slot, i) => {
      if (slot != null) slots.set(`${row.verse}:${i}`, slot);
    });
  });
  return { data: out, slots };
}

export interface PairedChapter {
  data: ChapterData;
  /** `src_word.id` of the partner per `verse:tokenIndex` of the plain tokens. */
  ids: Map<string, number>;
}

/**
 * The chapter with plain word tokens on every verse that has none (the same tokens as
 * `filterChapter`), and the tagged partner of each such word (grammar filters).
 */
export function pairChapter(data: ChapterData, source: readonly SourceWord[], testament: Testament, basis: Basis | null = null): PairedChapter {
  const ids = new Map<string, number>();
  const out = pairVerses(data, source, testament, basis, ({ row, src, pairs }) => {
    pairs.forEach((j, i) => {
      if (j >= 0) ids.set(`${row.verse}:${i}`, src[j]!.id);
    });
  });
  return { data: out, ids };
}

/**
 * Slot per `src_word.id`, classified verse by verse in source order (interlinear, tagged tokens).
 * NT neighbours are taken within one text family: the TR sequence first, then the NA sequence for
 * the words only it has, so an article of one family never governs a θεός of the other. Earlier
 * entries win for the same id (pass the full source words before the lookups).
 */
export function sourceSlots(words: readonly SourceWord[], testament: Testament, preset: PresetId): Map<number, number> {
  const byCanon = new Map<number, SourceWord[]>();
  const seen = new Set<number>();
  for (const w of words) {
    if (w.testament !== testament || seen.has(w.id)) continue;
    seen.add(w.id);
    const list = byCanon.get(w.canonId);
    if (list) list.push(w);
    else byCanon.set(w.canonId, [w]);
  }
  const out = new Map<number, number>();
  const bases: (Basis | null)[] = testament === 'NT' ? ['K', 'N'] : [null];
  for (const all of byCanon.values()) {
    all.sort((x, y) => x.ordinal - y.ordinal);
    for (const basis of bases) {
      const list = all.filter((w) => inBasis(w, basis));
      classifyVerse(list, testament, preset).forEach((slot, i) => {
        const id = list[i]!.id;
        if (slot != null && !out.has(id)) out.set(id, slot);
      });
    }
  }
  return out;
}
