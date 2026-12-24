/**
 * Links of an edition's tokens to original-language words (Strong numbers), as lemma keys
 * (`NT3056`, `OT430`) with a confidence: one policy for the differences report, the compare panel
 * and the reader's panes. A token's links are, in this order of preference (as `fill_strongs` in
 * `src-tauri/src/commands/reader.rs` ranks them): its tagged source words, the edition's own Strong
 * numbers, else its word alignment (reliable = 1000 ‰, a candidate its own confidence).
 */
import type { LemmaOf } from './words';

/** Below this confidence (‰) a candidate link does not count as the word's lemma; the floor of `LIKELY_CONFIDENCE` (`panels/reader/words.ts`) and the backend's `LIKELY_PM`. */
export const LIKELY_PM = 500;

export interface LemmaLink {
  key: string;
  /** 0..1000 ‰. */
  confidence: number;
}

/** Links of one token, keyed by the verse's first canon id and the token's index. */
export type LemmaLinks = (canonId: number, token: { index: number; srcWordIds: readonly number[] }) => readonly LemmaLink[];

const NONE: readonly LemmaLink[] = [];

/** One token's Strong links as the parallel reader sends them: `[token, strong, hebrew 1/0, confidence ‰]`. */
export type TokenStrongRow = readonly [token: number, strong: number, hebrew: number, confidencePm?: number];

/** Links from the parallel reader's per-token Strong rows (`MappedVerse.strongs`), added to `into`. */
export function collectStrongLinks(verses: readonly { canonIds: readonly number[]; strongs?: readonly TokenStrongRow[] }[], into = new Map<string, LemmaLink[]>()): Map<string, LemmaLink[]> {
  for (const v of verses) {
    const canon = v.canonIds[0];
    if (canon === undefined) continue;
    for (const [token, strong, hebrew, confidence] of v.strongs ?? []) {
      const k = `${canon}:${token}`;
      const list = into.get(k) ?? [];
      const key = `${hebrew ? 'OT' : 'NT'}${strong}`;
      if (!list.some((l) => l.key === key)) list.push({ key, confidence: confidence ?? 1000 });
      into.set(k, list);
    }
  }
  return into;
}

/** Lookup over links collected by `collectStrongLinks`. */
export function strongLinks(map: ReadonlyMap<string, readonly LemmaLink[]>): LemmaLinks {
  return (canonId, token) => map.get(`${canonId}:${token.index}`) ?? NONE;
}

/** The parts of a chapter (`readerApi.chapter`) that carry links. */
export interface ChapterLinkData {
  verses?: readonly { canonId: number; verse: number }[];
  words: readonly { id: number; testament: string; strong: number | null }[];
  tokenStrongs: readonly { canonId: number; tokenIndex: number; testament: string; strong: number }[];
  /** `[verse, tokenIndex, srcWordId, kind (0 reliable), confidence ‰]`. */
  aligns?: readonly (readonly [number, number, number, number, number])[];
}

/** Links of a chapter's tokens (null: the chapter links nothing). */
export function chapterLinks(data: ChapterLinkData): LemmaLinks | null {
  if (data.words.length === 0 && data.tokenStrongs.length === 0) return null;
  const word = new Map(data.words.filter((w) => w.strong != null).map((w) => [w.id, `${w.testament}${w.strong}`]));
  const own = new Map<string, LemmaLink[]>();
  for (const t of data.tokenStrongs) {
    const k = `${t.canonId}:${t.tokenIndex}`;
    own.set(k, [...(own.get(k) ?? []), { key: `${t.testament}${t.strong}`, confidence: 1000 }]);
  }
  const canonOf = new Map((data.verses ?? []).map((v) => [v.verse, v.canonId]));
  const aligned = new Map<string, LemmaLink[]>();
  for (const [verse, tokenIndex, srcWordId, kind, pm] of data.aligns ?? []) {
    const canon = canonOf.get(verse);
    const key = word.get(srcWordId);
    if (canon === undefined || !key) continue;
    // One alignment per token, the most confident (as `column_links` keeps the best row).
    const k = `${canon}:${tokenIndex}`;
    const confidence = kind === 0 ? 1000 : pm;
    if ((aligned.get(k)?.[0]?.confidence ?? -1) < confidence) aligned.set(k, [{ key, confidence }]);
  }
  return (canonId, token) => {
    const tagged = token.srcWordIds.flatMap((id) => {
      const key = word.get(id);
      return key ? [{ key, confidence: 1000 }] : [];
    });
    if (tagged.length > 0) return tagged;
    return own.get(`${canonId}:${token.index}`) ?? aligned.get(`${canonId}:${token.index}`) ?? NONE;
  };
}

/** The lemma of a token: its first link with at least `LIKELY_PM`. */
export function likelyLemma(links: LemmaLinks): LemmaOf {
  return (canonId, token) => links(canonId, token).find((l) => l.confidence >= LIKELY_PM)?.key ?? null;
}
