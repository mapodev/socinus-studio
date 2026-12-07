/**
 * Helpers of the passage page's original-language section: words grouped by verse, the colour slot
 * of each repeated lemma (B26) and which words a selected repetition or phrase marks.
 */
import type { WordInfo } from '../../ipc/reader';
import type { Phrase, Repetition } from '../../ipc/entity';

/** Number of colour slots for repetitions (the five calm mark colours). */
export const REP_COLORS = 5;

export const lemmaKey = (testament: string, strong: number) => `${testament}${strong}`;

/** Colour slot per repeated lemma, in the order the finder returns them (most frequent first). */
export function repetitionSlots(reps: Repetition[]): Map<string, number> {
  return new Map(reps.map((r, i) => [lemmaKey(r.testament, r.strong), i % REP_COLORS]));
}

/** Words of a passage grouped by verse, in text order. */
export function wordsByVerse(words: WordInfo[]): { canonId: number; words: WordInfo[] }[] {
  const out: { canonId: number; words: WordInfo[] }[] = [];
  for (const w of words) {
    const last = out.at(-1);
    if (last && last.canonId === w.canonId) last.words.push(w);
    else out.push({ canonId: w.canonId, words: [w] });
  }
  return out;
}

export type Selection = { kind: 'lemma'; key: string } | { kind: 'phrase'; index: number } | null;

/** IDs of the words marked by a selection (all forms of a lemma, or every occurrence of a phrase). */
export function markedWords(words: WordInfo[], phrases: Phrase[], sel: Selection): Set<number> {
  const out = new Set<number>();
  if (!sel) return out;
  if (sel.kind === 'lemma') {
    for (const w of words) if (w.strong != null && lemmaKey(w.testament, w.strong) === sel.key) out.add(w.id);
    return out;
  }
  const p = phrases[sel.index];
  if (!p) return out;
  const index = new Map(words.map((w, i) => [w.id, i]));
  for (const start of p.starts) {
    const i = index.get(start);
    if (i == null) continue;
    for (const w of words.slice(i, i + p.strongs.length)) out.add(w.id);
  }
  return out;
}
