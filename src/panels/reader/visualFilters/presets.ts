/**
 * Visual filters (FEATURES N18, Logos "Visual Filters"): presets that colour the words of a Greek or
 * Hebrew text by their morphology. A preset lists its categories per testament; a category's place
 * in that list is its style slot (1–6). Every slot has a colour **and** its own underline style, so
 * the categories stay apart without colour vision (N56). `filters.css` paints the slots; the test
 * checks that CSS and `SLOTS` agree and that every colour reaches WCAG AA on every ground.
 */
import type { Testament } from '../../../ipc/api';

export type PresetId = 'tense' | 'case' | 'imperative' | 'participle' | 'theos';

export const PRESET_IDS: readonly PresetId[] = ['tense', 'case', 'imperative', 'participle', 'theos'];

export interface Preset {
  id: PresetId;
  /** Category keys per testament (labels `vf.cat.<key>`); empty = not available there. */
  categories: Readonly<Record<Testament, readonly string[]>>;
}

export const PRESETS: Readonly<Record<PresetId, Preset>> = {
  tense: {
    id: 'tense',
    categories: {
      NT: ['present', 'imperfect', 'future', 'aorist', 'perfect', 'pluperfect'],
      OT: ['qatal', 'weqatal', 'yiqtol', 'wayyiqtol', 'volitive', 'nonfinite'],
    },
  },
  // Hebrew has no cases.
  case: { id: 'case', categories: { NT: ['nominative', 'genitive', 'dative', 'accusative', 'vocative'], OT: [] } },
  imperative: { id: 'imperative', categories: { NT: ['imperative'], OT: ['imperative', 'jussive'] } },
  participle: {
    id: 'participle',
    categories: { NT: ['ptc-present', 'ptc-aorist', 'ptc-perfect', 'ptc-future'], OT: ['ptc', 'ptc-passive'] },
  },
  theos: { id: 'theos', categories: { NT: ['article', 'theos-art', 'theos'], OT: ['article', 'theos-art', 'theos', 'theos-bound'] } },
};

/** CSS colour token (`--c-<token>`) and underline style of a slot. */
export interface SlotStyle {
  token: 'accent' | 'redLetter' | 'strongMechanical' | 'difference' | 'sourceBracket' | 'reference';
  line: 'solid' | 'double' | 'dotted' | 'dashed' | 'wavy';
  /** Thick line (slot 6 repeats solid, so it is told apart by thickness). */
  thick?: boolean;
}

/** Slot 1 … 6. Text tokens only: each is ≥ 4.5:1 as text on every ground of every palette. */
export const SLOTS: readonly SlotStyle[] = [
  { token: 'accent', line: 'solid' },
  { token: 'redLetter', line: 'double' },
  { token: 'strongMechanical', line: 'dotted' },
  { token: 'difference', line: 'dashed' },
  { token: 'sourceBracket', line: 'wavy' },
  { token: 'reference', line: 'solid', thick: true },
];

/** Normalises a stored value (old or foreign settings) to a preset or null. */
export function presetOf(v: unknown): PresetId | null {
  return typeof v === 'string' && (PRESET_IDS as readonly string[]).includes(v) ? (v as PresetId) : null;
}

/** Is the preset meaningful for this testament? */
export function presetAvailable(id: PresetId, testament: Testament): boolean {
  return PRESETS[id].categories[testament].length > 0;
}

/** Slot (1-based) of a category in a preset, or null. */
export function slotOf(id: PresetId, testament: Testament, category: string): number | null {
  const i = PRESETS[id].categories[testament].indexOf(category);
  return i < 0 ? null : i + 1;
}
