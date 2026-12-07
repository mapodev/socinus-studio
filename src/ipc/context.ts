/**
 * Typed calls of the context rail commands (src-tauri/src/commands/context.rs). Part of the IPC
 * layer; `api.ts` re-exports `contextApi`, panels never call `invoke` directly.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Excerpt } from './api';

export interface ContextHit {
  refId: number;
  workId: number;
  workTitle: string;
  workAuthor: string | null;
  workLang: string;
  sectionId: number;
  sectionTitle: string;
  blockId: number;
  inFootnote: boolean;
  /** The work cites exactly this verse (not a range containing it). */
  exact: boolean;
  /** In the editors' preface or afterword. */
  editorial: boolean;
  raw: string;
  excerpt: Excerpt;
}

export interface ContextPassages {
  total: number;
  works: number;
  hits: ContextHit[];
}

export interface RntNote {
  chapter: number;
  verse: number;
  letter: string | null;
  kind: string;
  text: string;
  refsJson: string | null;
  spansJson: string | null;
}

export interface CatechismQuestion {
  workId: number;
  sectionId: number;
  sectionTitle: string;
  blockId: number;
  question: Excerpt | null;
  inFootnote: boolean;
}

export interface DossierLink {
  id: string;
  groupTitle: string;
  label: string;
  title: string;
  question: string;
  canonFrom: number;
  canonTo: number;
}

export interface VerseContext {
  canonId: number;
  lang: string;
  langFallback: boolean;
  passages: ContextPassages;
  rntNotes: RntNote[];
  catechism: { total: number; questions: CatechismQuestion[] };
  dossiers: DossierLink[];
  xrefCount: number;
}

export interface HeatVerse {
  verse: number;
  works: number;
  refs: number;
}

export const contextApi = {
  forVerse: (canonId: number, uiLang: string) => invoke<VerseContext>('context_for_verse', { canonId, uiLang }),
  passages: (canonId: number, lang: string, offset: number, limit: number) =>
    invoke<ContextPassages>('context_passages', { canonId, lang, offset, limit }),
  heat: (version: string, book: number, chapter: number) => invoke<HeatVerse[]>('context_heat', { version, book, chapter }),
};
