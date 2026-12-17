/**
 * Original-language words of a chapter for tooltip, interlinear and word choice: lookup tables from
 * the bulk commands (`reader_chapter`/`reader_interlinear`), no per-word queries on hover. Glosses and
 * morphology labels arrive in the interface language (fallback flagged per field).
 */
import type { LText, Testament } from '../../ipc/api';
import type { AlignKind, Alignment, ChapterAlign, StrongBrief, TokenStrong, WordInfo } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';

export interface WordLookups {
  words: Map<number, WordInfo>;
  strongs: Map<string, StrongBrief>;
  /** Own numbers of tagged versions per `canonId:tokenIndex`. */
  tokenStrongs: Map<string, TokenStrong[]>;
  /** Alignments of tokens without a link of their own, per `verse:tokenIndex` (`alignKey`). */
  aligned: AlignIndex;
}

/** One alignment of a token: source word, kind, confidence 0..1. */
export interface AlignLink {
  id: number;
  kind: AlignKind;
  confidence: number;
}
export type AlignIndex = ReadonlyMap<string, readonly AlignLink[]>;

/**
 * Below this confidence a candidate alignment is uncertain: the word is still linked (tooltip,
 * word study) but set apart, and it marks no text witness. Same floor as the backend (`LIKELY_PM`).
 */
export const LIKELY_CONFIDENCE = 0.5;

export const alignKey = (verse: number, tokenIndex: number) => `${verse}:${tokenIndex}`;

const ALIGN_KINDS: readonly AlignKind[] = ['sicher', 'kandidat', 'praefix'];

/** Index of the compact chapter alignments (`ChapterData.aligns`). */
export function chapterAlignIndex(aligns: readonly ChapterAlign[] = []): AlignIndex {
  const out = new Map<string, AlignLink[]>();
  for (const [verse, tok, id, kind, pm] of aligns) push(out, alignKey(verse, tok), { id, kind: ALIGN_KINDS[kind] ?? 'kandidat', confidence: pm / 1000 });
  return out;
}

/** Index of the interlinear alignments (every ordinal), shared by the reader and the interlinear view. */
export function alignmentIndex(alignments: readonly Alignment[] = []): AlignIndex {
  const out = new Map<string, AlignLink[]>();
  for (const a of alignments) push(out, alignKey(a.verse, a.tokenIndex), { id: a.srcWordId, kind: a.kind, confidence: a.confidence / 1000 });
  return out;
}

function push(map: Map<string, AlignLink[]>, key: string, link: AlignLink) {
  const list = map.get(key);
  if (list) list.push(link);
  else map.set(key, [link]);
}

/** A reliable alignment or a candidate at or above `LIKELY_CONFIDENCE`. */
export const isLikely = (a: AlignLink) => a.kind === 'sicher' || a.confidence >= LIKELY_CONFIDENCE;

export const strongKey = (testament: Testament, n: number) => `${testament}:${n}`;
export const strongLabel = (testament: Testament, n: number) => `${testament === 'OT' ? 'H' : 'G'}${n}`;

export function buildLookups(
  words: readonly WordInfo[],
  strongs: readonly StrongBrief[],
  tokenStrongs: readonly TokenStrong[] = [],
  aligns: readonly ChapterAlign[] = [],
): WordLookups {
  const ts = new Map<string, TokenStrong[]>();
  for (const t of tokenStrongs) {
    const k = `${t.canonId}:${t.tokenIndex}`;
    const list = ts.get(k);
    if (list) list.push(t);
    else ts.set(k, [t]);
  }
  return {
    words: new Map(words.map((w) => [w.id, w])),
    strongs: new Map(strongs.map((s) => [strongKey(s.testament, s.number), s])),
    tokenStrongs: ts,
    aligned: chapterAlignIndex(aligns),
  };
}

export function mergeLookups(a: WordLookups, b: WordLookups): WordLookups {
  return {
    words: new Map([...a.words, ...b.words]),
    strongs: new Map([...a.strongs, ...b.strongs]),
    tokenStrongs: new Map([...a.tokenStrongs, ...b.tokenStrongs]),
    aligned: b.aligned.size === 0 ? a.aligned : new Map([...a.aligned, ...b.aligned]),
  };
}

/** One entry in the tooltip or interlinear. */
export interface WordEntry {
  testament: Testament;
  strong: number | null;
  srcWordId: number | null;
  canonId: number | null;
  surface: string | null;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  morph: string | null;
  morphLabel: LText | null;
  /** Alignment kind; `null` = tagged/reliable from the tokens. */
  kind: AlignKind | null;
  /** Confidence 0..1 of a mechanical alignment. */
  confidence: number | null;
}

/** Original-language form without punctuation and morpheme separators. */
export function cleanSurface(surface: string): string {
  return surface.replace(/\//g, '').replace(/^[\s.,;:·;'’"“”()[\]⸂⸃]+|[\s.,;:·;'’"“”()[\]⸂⸃]+$/gu, '');
}

export function entryForWord(
  lk: WordLookups,
  id: number,
  kind: AlignKind | null = null,
  confidence: number | null = null,
): WordEntry | null {
  const w = lk.words.get(id);
  if (!w) return null;
  const s = w.strong != null ? lk.strongs.get(strongKey(w.testament, w.strong)) : undefined;
  return {
    testament: w.testament,
    strong: w.strong,
    srcWordId: w.id,
    canonId: w.canonId,
    surface: cleanSurface(w.surface),
    lemma: s?.lemma ?? null,
    translit: s?.translit ?? null,
    gloss: w.gloss ?? s?.gloss ?? null,
    morph: w.morph,
    morphLabel: w.morphLabel,
    kind,
    confidence,
  };
}

/** Entries of the alignments of a token (reliable ones count as tagged). */
export function entriesForAligns(lk: WordLookups, links: readonly AlignLink[]): WordEntry[] {
  const out: WordEntry[] = [];
  for (const a of links) {
    const e = entryForWord(lk, a.id, a.kind === 'sicher' ? null : a.kind, a.kind === 'sicher' ? null : a.confidence);
    if (e) out.push(e);
  }
  return out;
}

/**
 * Entries of a token: linked original-language words, else the version's own numbers (KJV/BSB),
 * else its alignments (`aligned`, keyed by `verse`; pass `verse` to use them).
 */
export function entriesForToken(lk: WordLookups, token: VerseToken, canonId: number, verse?: number, aligned: AlignIndex = lk.aligned): WordEntry[] {
  const out: WordEntry[] = [];
  for (const id of new Set(token.srcWordIds)) {
    const e = entryForWord(lk, id, null, token.confidence);
    if (e) out.push(e);
  }
  if (out.length > 0) return out;
  for (const t of lk.tokenStrongs.get(`${canonId}:${token.index}`) ?? []) {
    const s = lk.strongs.get(strongKey(t.testament, t.strong));
    out.push({
      testament: t.testament,
      strong: t.strong,
      srcWordId: null,
      canonId,
      surface: null,
      lemma: s?.lemma ?? null,
      translit: s?.translit ?? null,
      gloss: s?.gloss ?? null,
      morph: null,
      morphLabel: null,
      kind: null,
      confidence: null,
    });
  }
  if (out.length > 0 || verse == null) return out;
  return entriesForAligns(lk, aligned.get(alignKey(verse, token.index)) ?? []);
}

/** How a token is linked: `linked`, `cand` (only an uncertain alignment) or not at all. */
export type LinkKind = 'linked' | 'cand' | null;

export function linkOf(lk: WordLookups, token: VerseToken, canonId: number, verse: number): LinkKind {
  if (token.srcWordIds.length > 0 || lk.tokenStrongs.has(`${canonId}:${token.index}`)) return 'linked';
  const links = lk.aligned.get(alignKey(verse, token.index));
  if (!links?.some((a) => lk.words.has(a.id))) return null;
  return links.some(isLikely) ? 'linked' : 'cand';
}
