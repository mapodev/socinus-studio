/**
 * Pure helpers of the own cross references and chains (feature A1): passages as canon pairs, the
 * other end of a link seen from a passage, reader markers per verse, chain steps and reordering.
 */
import type { CanonPair, ChainHit, ChainMember, CrossLink } from '../../ipc/api';
import type { Passage } from '../store';
import type { UiLang } from '../i18n';
import { parseSpans } from '../../panels/preachinglog/passages';

const bookOf = (id: number) => Math.floor(id / 1_000_000);
const chapterOf = (id: number) => Math.floor((id % 1_000_000) / 1000);

/** A valid passage of one book (canon ids of books 1–66, chapter 1–150, end not before start). */
export function isPair(r: readonly number[]): r is CanonPair {
  if (r.length !== 2) return false;
  const [a, b] = r as [number, number];
  const ok = (id: number) => Number.isInteger(id) && bookOf(id) >= 1 && bookOf(id) <= 66 && chapterOf(id) >= 1 && chapterOf(id) <= 150;
  return ok(a) && ok(b) && a <= b && bookOf(a) === bookOf(b);
}

/** The passage of a link group as canon pair (a verse range, or the whole chapter `…000`–`…999`). */
export function pairOfPassage(p: Passage): CanonPair {
  const base = p.book * 1_000_000 + p.chapter * 1000;
  if (p.verse == null) return [base, base + 999];
  return [base + p.verse, base + Math.max(p.verse, p.verseTo ?? p.verse)];
}

/** The passage to show for a canon pair (a whole chapter has no verse). */
export function passageOfPair([from, to]: CanonPair): Passage {
  const book = bookOf(from);
  const chapter = chapterOf(from);
  const v = from % 1000;
  if (v === 0) return { book, chapter };
  const sameChapter = Math.floor(to / 1000) === Math.floor(from / 1000);
  const vt = to % 1000;
  return sameChapter && vt > v && vt !== 999 ? { book, chapter, verse: v, verseTo: vt } : { book, chapter, verse: v };
}

/** Selected verses (sorted canon ids) as one passage: first to last verse when they are in one book, else the first verse. */
export function pairOfIds(canonIds: readonly number[]): CanonPair | null {
  const ids = [...canonIds].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  if (ids.length === 0) return null;
  const first = ids[0]!;
  const last = ids.at(-1)!;
  const pair: CanonPair = bookOf(first) === bookOf(last) ? [first, last] : [first, first];
  return isPair(pair) ? pair : null;
}

/** The first passage typed in `text` ("Joh 1,1-3", "John 1:1", "J 1,1"), if it lies in one book. */
export function parseTarget(text: string, lang: UiLang): CanonPair | null {
  const span = parseSpans(text, lang)[0];
  return span && isPair(span) ? [span[0], span[1]] : null;
}

/** Whether passage `r` touches `[lo, hi]`. */
export function touches(r: CanonPair, lo: number, hi: number): boolean {
  return r[0] <= hi && r[1] >= lo;
}

/** The other end of a link seen from `[lo, hi]`: the target of an outgoing link, else the start. */
export function otherEnd(link: CrossLink, lo: number, hi: number): { range: CanonPair; incoming: boolean } {
  return touches(link.from, lo, hi) ? { range: link.to, incoming: false } : { range: link.from, incoming: true };
}

export interface VerseMarks {
  links: number;
  chains: number;
}

/**
 * Markers per local verse of a chapter: how many own links and chain places touch each verse row
 * (`canonIds` of the row; a verse can map to more than one canon id).
 */
export function marksByVerse(rows: readonly { verse: number; canonIds: readonly number[] }[], links: readonly CrossLink[], hits: readonly ChainHit[]): Map<number, VerseMarks> {
  const out = new Map<number, VerseMarks>();
  if (links.length === 0 && hits.length === 0) return out;
  for (const row of rows) {
    if (row.canonIds.length === 0) continue;
    const lo = Math.min(...row.canonIds);
    const hi = Math.max(...row.canonIds);
    // a whole-chapter link (verse 0 … 999) is marked at the chapter heading, not on every verse
    const at = (r: CanonPair) => r[0] % 1000 !== 0 && touches(r, lo, hi);
    const n = links.filter((l) => at(l.from) || at(l.to)).length;
    const c = new Set(hits.filter((h) => at(h.range)).map((h) => h.chainId)).size;
    if (n > 0 || c > 0) out.set(row.verse, { links: n, chains: c });
  }
  return out;
}

/** The member before (`-1`) or after (`+1`) `memberId`, or `null` at the ends. */
export function chainStep(members: readonly ChainMember[], memberId: number, dir: -1 | 1): ChainMember | null {
  const i = members.findIndex((m) => m.id === memberId);
  if (i < 0) return null;
  return members[i + dir] ?? null;
}

/** `ids` with the item at `index` moved by `delta` (unchanged at the edges). */
export function moved(ids: readonly number[], index: number, delta: -1 | 1): number[] {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return [...ids];
  const out = [...ids];
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}

/** The chain place to show for a passage: the one of the chain being walked, else the first. */
export function activeHit(hits: readonly ChainHit[], chainId: number | null): ChainHit | null {
  return hits.find((h) => h.chainId === chainId) ?? hits[0] ?? null;
}
