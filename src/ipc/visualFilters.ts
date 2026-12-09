/**
 * Typed call of the visual-filter source words (`src-tauri/src/commands/visual_filters.rs`). Part of
 * the IPC layer; only `src/panels/reader/visualFilters/` uses it.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Testament } from './api';

export interface VfSourceWord {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  morph: string | null;
  strong: number | null;
  /** TAGNT witness letters (`N` = NA, `K` = TR/KJV, `O` = other); empty in the OT. */
  witness: string;
}

export interface VfSourceWords {
  words: VfSourceWord[];
  /** The row cap (4,000) cut the list. */
  truncated: boolean;
}

export const vfApi = {
  /** Source words with canon id in [from, to] (canon ids, from ≤ to, at most three chapters), in text order. */
  sourceWords: (canonFrom: number, canonTo: number) => invoke<VfSourceWords>('vf_source_words', { canonFrom, canonTo }),
};
