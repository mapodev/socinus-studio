/**
 * Passage of a reader that follows no link group. It lives in the panel parameters (`passage`), so
 * the saved layout carries it and closing and reopening the app restores it (exit criterion 0.2);
 * linked readers keep theirs in the persisted link groups (`useLinks`).
 */
import type { Passage } from '../../app/store';

export const DEFAULT_PASSAGE: Passage = { book: 43, chapter: 1 };

const posInt = (v: unknown, max: number): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : undefined;

/** The stored passage of the panel parameters, or John 1 when it is missing or unusable. */
export function ownPassageOf(params: Record<string, unknown>): Passage {
  const p = params.passage;
  if (!p || typeof p !== 'object') return DEFAULT_PASSAGE;
  const r = p as Record<string, unknown>;
  const book = posInt(r.book, 99);
  const chapter = posInt(r.chapter, 200);
  if (!book || !chapter) return DEFAULT_PASSAGE;
  const out: Passage = { book, chapter };
  const verse = posInt(r.verse, 999);
  if (verse) {
    out.verse = verse;
    const verseTo = posInt(r.verseTo, 999);
    if (verseTo && verseTo >= verse) out.verseTo = verseTo;
  }
  return out;
}
