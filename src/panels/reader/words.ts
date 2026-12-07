/**
 * Original-language words of a chapter for tooltip, interlinear and word choice: lookup tables from
 * the bulk commands (`reader_chapter`/`reader_interlinear`), no per-word queries on hover. Glosses and
 * morphology labels arrive in the interface language (fallback flagged per field).
 */
import type { LText, Testament } from '../../ipc/api';
import type { AlignKind, StrongBrief, TokenStrong, WordInfo } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';

export interface WordLookups {
  words: Map<number, WordInfo>;
  strongs: Map<string, StrongBrief>;
  /** Own numbers of tagged versions per `canonId:tokenIndex`. */
  tokenStrongs: Map<string, TokenStrong[]>;
}

export const strongKey = (testament: Testament, n: number) => `${testament}:${n}`;
export const strongLabel = (testament: Testament, n: number) => `${testament === 'OT' ? 'H' : 'G'}${n}`;

export function buildLookups(words: readonly WordInfo[], strongs: readonly StrongBrief[], tokenStrongs: readonly TokenStrong[] = []): WordLookups {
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
  };
}

export function mergeLookups(a: WordLookups, b: WordLookups): WordLookups {
  return {
    words: new Map([...a.words, ...b.words]),
    strongs: new Map([...a.strongs, ...b.strongs]),
    tokenStrongs: new Map([...a.tokenStrongs, ...b.tokenStrongs]),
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

/** Entries of a token: linked original-language words, else the version's own numbers (KJV/BSB). */
export function entriesForToken(lk: WordLookups, token: VerseToken, canonId: number): WordEntry[] {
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
  return out;
}
