/**
 * "Find this lemma (with the same form)" from a word of the reader: the grammar search prefilled
 * with the word's Strong number and, for the same form, the decoded morphology of the word
 * (`lexicon/morph.ts`, the same rules the backend index uses). Pure.
 */
import type { GrammarDim } from '../../../ipc/grammar';
import { mainSegment, parseMorph } from '../../lexicon/morph';
import { DIMS, stateForWord, type GrammarState } from './model';

export interface WordLike {
  testament: 'OT' | 'NT';
  strong: number;
  lemma?: string | null;
  morph?: string | null;
}

/** Morphology of a code as grammar slot values (only dimensions the code fills). */
export function formOf(code: string, testament: 'OT' | 'NT'): Partial<Record<GrammarDim, string>> | null {
  const seg = mainSegment(parseMorph(code, testament));
  if (seg.pos === 'unknown') return null;
  const out: Partial<Record<GrammarDim, string>> = {};
  for (const d of DIMS) {
    const v = (seg as unknown as Record<string, unknown>)[d];
    if (typeof v === 'string' && v) out[d] = v;
    else if (typeof v === 'number') out[d] = String(v);
  }
  return out;
}

export function grammarFromWord(w: WordLike, sameForm: boolean): GrammarState {
  const form = sameForm && w.morph ? formOf(w.morph, w.testament) : null;
  return stateForWord({ testament: w.testament, strong: w.strong, lemma: w.lemma }, form);
}
