/**
 * Typed call of the interpretation timeline (src-tauri/src/commands/timeline.rs, V040 feature 3).
 * Part of the IPC layer; `api.ts` re-exports `timelineApi`, panels never call `invoke` directly.
 */
import { invoke } from './invoke';
import type { Excerpt } from './api';
import type { DossierLink } from './context';

export type FatherMatch = 'quote' | 'partial' | 'allusion';

export interface FatherCite {
  author: string;
  authorDates: string;
  /** Approximate year of writing (sort key). */
  year: number;
  work: string;
  locus: string;
  quote: string;
  /** The 19th-century editors' footnote naming the verse. */
  footnote: string;
  matched: FatherMatch;
  workNote: string;
  volume: number;
  source: string;
  dateSource: string;
}

export interface SocinianVoice {
  author: string;
  year: number | null;
  workId: number;
  slug: string;
  workTitle: string;
  workLang: string;
  sectionTitle: string;
  blockId: number;
  inFootnote: boolean;
  excerpt: Excerpt;
  passages: number;
}

export interface VerseTimeline {
  canonId: number;
  fathersAvailable: boolean;
  fathers: FatherCite[];
  fathersTotal: number;
  lang: string;
  langFallback: boolean;
  voices: SocinianVoice[];
  voicesTotal: number;
  dossiers: DossierLink[];
}

export const timelineApi = {
  forVerse: (canonId: number, uiLang: string) => invoke<VerseTimeline>('verse_timeline', { canonId, uiLang }),
};
