/**
 * Parsing drill of the trainer (FEATURES N13): categories per testament, the order of the choices
 * and the answer check. Pure; the items come from `trainer_parse_items` (real forms of TAGNT/TAHOT).
 */
import type { ParseCategory, ParseItem, ParseSet, Testament } from '../../ipc/api';

export const CATEGORIES: Record<Testament, readonly ParseCategory[]> = {
  NT: ['verb', 'participle', 'infinitive', 'noun', 'adjective', 'pronoun'],
  OT: ['verb', 'noun', 'adjective'],
};

/** Textbook order of the values; values not listed follow alphabetically. */
const ORDER: Record<string, readonly string[]> = {
  tense: ['present', 'imperfect', 'future', 'aorist', 'perfect', 'pluperfect'],
  voice: ['active', 'middle', 'passive', 'middle-passive', 'middle-deponent', 'passive-deponent', 'middle-passive-deponent', 'impersonal-active', 'none'],
  mood: ['indicative', 'subjunctive', 'optative', 'imperative', 'infinitive', 'participle', 'imperative-participle'],
  case: ['nominative', 'genitive', 'dative', 'accusative', 'vocative'],
  number: ['singular', 'dual', 'plural'],
  gender: ['masculine', 'feminine', 'neuter', 'common', 'both'],
  person: ['1', '2', '3'],
  state: ['absolute', 'construct', 'determined'],
  stem: ['qal', 'niphal', 'piel', 'pual', 'hiphil', 'hophal', 'hithpael'],
  form: ['perfect', 'imperfect', 'wayyiqtol', 'weqatal', 'conjunctive-imperfect', 'jussive', 'cohortative', 'imperative', 'infinitive-construct', 'infinitive-absolute', 'participle', 'participle-passive'],
};

export function ordered(dim: string, values: readonly string[]): string[] {
  const rank = ORDER[dim] ?? [];
  const pos = (v: string) => {
    const i = rank.indexOf(v);
    return i < 0 ? rank.length : i;
  };
  return [...values].sort((a, b) => pos(a) - pos(b) || a.localeCompare(b));
}

/** Choices for each asked dimension of an item; the correct value is always among them. */
export function choicesFor(set: Pick<ParseSet, 'choices'>, item: ParseItem): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const dim of item.dims) {
    const values = new Set(set.choices[item.category]?.[dim] ?? []);
    const right = item.answer[dim];
    if (right) values.add(right);
    out[dim] = ordered(dim, [...values]);
  }
  return out;
}

export interface Checked {
  correct: boolean;
  /** Asked dimensions answered wrongly. */
  wrong: string[];
  /** Asked dimensions not answered. */
  missing: string[];
}

/** Compares the picks with the item's parse; every asked dimension must be right. */
export function checkAnswer(item: Pick<ParseItem, 'dims' | 'answer'>, picks: Readonly<Record<string, string | undefined>>): Checked {
  const wrong: string[] = [];
  const missing: string[] = [];
  for (const dim of item.dims) {
    const pick = picks[dim];
    if (!pick) missing.push(dim);
    else if (pick !== item.answer[dim]) wrong.push(dim);
  }
  return { correct: wrong.length === 0 && missing.length === 0, wrong, missing };
}

/** Seed of a parsing round (a new set of forms each time). */
export function newSeed(): number {
  return Math.floor(Math.random() * 2 ** 48);
}
