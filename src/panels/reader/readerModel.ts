/**
 * Constants and pure helpers of the Bible reader panel (`ReaderPanel.tsx`): modes, default
 * parallel editions, canon verses of a passage, the original-language words of a token.
 */
import type { Passage } from '../../app/store';
import type { Testament } from '../../ipc/api';
import type { HeatVerse } from '../../ipc/context';
import type { ChapterData, ReaderVerse, VersionColumn } from '../../ipc/reader';
import type { VerseToken } from '../../core/tokens';
import { safeTokens } from './ChapterView';
import { entriesForToken, type AlignIndex, type WordEntry, type WordLookups } from './words';

export type Mode = 'read' | 'parallel' | 'interlinear';

export const DEFAULT_FONT = 18;
/** Same limit as `MAX_PARALLEL` in src-tauri/src/commands/reader.rs. */
export const MAX_PARALLEL = 6;

export function defaultParallel(version: string): string[] {
  const second = version === 'LUT1912' ? 'RNT1630' : 'LUT1912';
  return [...new Set([version, second, 'KJV'])];
}

/** Canon verses of a passage (`verse`..`verseTo`) in the reader's chapter. */
export function passageCanon(p: Passage): Set<number> {
  const out = new Set<number>();
  if (p.verse == null) return out;
  const base = p.book * 1_000_000 + p.chapter * 1000;
  for (let v = p.verse; v <= Math.max(p.verse, p.verseTo ?? p.verse); v += 1) out.add(base + v);
  return out;
}

export const NO_COLUMNS: VersionColumn[] = [];
export const NO_HEAT: HeatVerse[] = [];
export const NO_LEMMA: ReadonlyMap<number, ReadonlySet<number>> = new Map();

/** Original-language words of a token: own link, own tagging, else its alignment (`aligned`). */
export function tokenEntries(lk: WordLookups, aligned: AlignIndex | null, row: ReaderVerse, token: VerseToken): WordEntry[] {
  return entriesForToken(lk, token, row.canonId, row.verse, aligned ?? lk.aligned);
}

/** Local verse numbers of the chapter whose canon IDs meet `canon`. */
export function localVerses(data: ChapterData | null, canon: ReadonlySet<number>): Set<number> {
  return new Set((data?.verses ?? []).filter((v) => v.canonIds.some((id) => canon.has(id))).map((v) => v.verse));
}

/** Words (verse → token indices) of the lemma highlighted "everywhere"; none in parallel mode. */
export function lemmaTokensOf(
  lemma: { testament: Testament; strong: number } | null,
  mode: Mode,
  data: ChapterData | null,
  lookups: WordLookups,
  ilIndex: AlignIndex | null,
): ReadonlyMap<number, ReadonlySet<number>> {
  if (!lemma || mode === 'parallel' || !data) return NO_LEMMA;
  const out = new Map<number, Set<number>>();
  for (const row of data.verses) {
    for (const token of safeTokens(row.tokensJson)) {
      if (!tokenEntries(lookups, ilIndex, row, token).some((e) => e.testament === lemma.testament && e.strong === lemma.strong)) continue;
      const set = out.get(row.verse);
      if (set) set.add(token.index);
      else out.set(row.verse, new Set([token.index]));
    }
  }
  return out;
}
