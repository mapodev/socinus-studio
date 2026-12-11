/**
 * Instant Details: request keys and a small cache, so hovering back and forth over the same words
 * asks the backend once per word (and never on every mouse move: the reader debounces, `hover.ts`).
 */
import type { HoverLemma } from '../reader/hover';

/** Words shown at once (a token may stand for several source words). */
export const MAX_WORDS = 3;

/** The verse matters only for Old Testament words (Septuagint at the verse). */
export function requestKey(w: HoverLemma, canonId: number | null, lang: string): string {
  return `${lang}|${w.testament}:${w.strong}|${w.srcWordId ?? ''}|${w.testament === 'OT' ? (canonId ?? '') : ''}`;
}

/** Least recently used values, at most `cap`. */
export class Recent<V> {
  private items = new Map<string, V>();
  constructor(private readonly cap: number) {}
  get(k: string): V | undefined {
    const v = this.items.get(k);
    if (v !== undefined) {
      this.items.delete(k);
      this.items.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.items.delete(k);
    this.items.set(k, v);
    while (this.items.size > this.cap) this.items.delete(this.items.keys().next().value!);
  }
  get size(): number {
    return this.items.size;
  }
}

/** Two glosses that say the same ("Wort," / "Wort", "der" / "der, die, das"). */
export function sameGloss(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s.,;:]+$/u, '').trim();
  const x = norm(a);
  const y = norm(b);
  return x === y || y.split(/[,;]\s*/u).includes(x) || x.split(/[,;]\s*/u).includes(y);
}

/** Loaded words, rarest lemma first (unknown counts keep their place at the end). */
export function sortByRarity<T extends { word: { occurrences: number | null } | null } | undefined>(rows: T[]): T[] {
  const rank = (r: T) => r?.word?.occurrences ?? Number.MAX_SAFE_INTEGER;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}
