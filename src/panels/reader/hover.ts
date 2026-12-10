/**
 * The word under the mouse, shared by all readers of the window (V040, Accordance top 12 #8/#9):
 * - `current` drives corresponding-word highlighting ("sympathetic highlighting"): other readers and
 *   the other columns of a parallel reader mark the words with the same Strong number in the same
 *   verse;
 * - `last` (hovered or clicked, kept when the mouse leaves) feeds the Instant Details panel.
 *
 * Hovering is debounced: sweeping the mouse over a line publishes only where it rests, and moving
 * from one word to the next does not flash the highlights off in between. Nothing here touches the
 * DOM or the backend; readers apply the highlight themselves (classes on their own word elements).
 */
import { create } from 'zustand';
import type { Testament } from '../../ipc/api';
import type { WordEntry } from './words';

export interface HoverLemma {
  testament: Testament;
  strong: number;
  /** Source word behind the token (form and parsing in Instant Details); null for own tagging. */
  srcWordId: number | null;
}

export interface HoverWord {
  /** Reader panel id, plus `|<version>` for a column of a parallel reader. */
  source: string;
  version: string;
  /** Canon IDs of the verse the word stands in. */
  canonIds: readonly number[];
  words: HoverLemma[];
  /** The word was clicked (not only hovered). */
  clicked?: boolean;
}

interface HoverState {
  current: HoverWord | null;
  last: HoverWord | null;
}

export const useWordHover = create<HoverState>()(() => ({ current: null, last: null }));

/** Rest time before a hovered word counts. */
export const ENTER_MS = 90;
/** Grace time after leaving a word (the next word usually follows within it). */
export const LEAVE_MS = 140;

let timer: ReturnType<typeof setTimeout> | undefined;

export function hoverWord(w: HoverWord): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const s = useWordHover.getState();
    if (sameWord(s.current, w)) return;
    useWordHover.setState({ current: w, last: w });
  }, ENTER_MS);
}

export function leaveWord(): void {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (useWordHover.getState().current) useWordHover.setState({ current: null });
  }, LEAVE_MS);
}

export function clickWord(w: HoverWord): void {
  clearTimeout(timer);
  useWordHover.setState({ current: w, last: { ...w, clicked: true } });
}

/** Test helper: forget everything and any pending timer. */
export function resetWordHover(): void {
  clearTimeout(timer);
  useWordHover.setState({ current: null, last: null });
}

export function sameWord(a: HoverWord | null, b: HoverWord | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.source === b.source &&
    a.canonIds.join(',') === b.canonIds.join(',') &&
    a.words.length === b.words.length &&
    a.words.every((x, i) => x.testament === b.words[i]!.testament && x.strong === b.words[i]!.strong && x.srcWordId === b.words[i]!.srcWordId)
  );
}

export const lemmaKey = (testament: Testament, strong: number) => `${testament}:${strong}`;

/** The Greek article: KJV tokens like "darkness" carry it next to the noun. */
const ARTICLE = lemmaKey('NT', 3588);

/** Lemmas to light up; the article only when the word is the article alone (else every "the"). */
export function hoverKeys(w: HoverWord): Set<string> {
  const keys = new Set(w.words.map((x) => lemmaKey(x.testament, x.strong)));
  if (keys.size > 1) keys.delete(ARTICLE);
  return keys;
}

export function sharesVerse(a: readonly number[], b: readonly number[]): boolean {
  return a.some((id) => b.includes(id));
}

/**
 * Lemmas of a reader token for highlighting: tagged words and reliable alignments only. Mechanical
 * candidates below 80 % confidence never light up (they would mark wrong words).
 */
export function reliableLemmas(entries: readonly WordEntry[]): HoverLemma[] {
  const out: HoverLemma[] = [];
  for (const e of entries) {
    if (e.strong == null) continue;
    if (e.kind != null && e.kind !== 'sicher' && (e.confidence ?? 0) < 0.8) continue;
    if (out.some((x) => x.testament === e.testament && x.strong === e.strong)) continue;
    out.push({ testament: e.testament, strong: e.strong, srcWordId: e.srcWordId });
  }
  return out;
}

/** Strong numbers of a parallel-column token (`MappedVerse.strongs`, `[token, number, isHebrew]`). */
export function parallelLemmas(strongs: readonly (readonly [number, number, number])[] | undefined, token: number, srcWordIds: readonly number[] = []): HoverLemma[] {
  const own = (strongs ?? []).filter((s) => s[0] === token);
  return own.map((s, i) => ({
    testament: s[2] === 1 ? 'OT' : 'NT',
    strong: s[1],
    // Paired by position where the token links as many source words as it has numbers; the
    // backend checks that the word belongs to the number anyway.
    srcWordId: srcWordIds.length === own.length ? (srcWordIds[i] ?? null) : (srcWordIds[0] ?? null),
  }));
}

/** Token indexes of a parallel verse whose Strong numbers meet `keys`. */
export function parallelMatches(strongs: readonly (readonly [number, number, number])[] | undefined, keys: ReadonlySet<string>): number[] {
  const out: number[] = [];
  for (const [tok, n, ot] of strongs ?? []) {
    if (keys.has(lemmaKey(ot === 1 ? 'OT' : 'NT', n)) && !out.includes(tok)) out.push(tok);
  }
  return out;
}
