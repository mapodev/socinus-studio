/**
 * Typed calls of the echo commands (src-tauri/src/commands/echoes.rs): paragraphs of other works
 * similar to a paragraph being read, or to a passage selected in a note. Part of the IPC layer;
 * `api.ts` re-exports it, panels never call `invoke` directly. Every echo is an existing paragraph
 * shown as a short excerpt (bounds and read throttle of the cited answers, checked in Rust).
 */
import { invoke } from './invoke';
import type { Excerpt } from './guide';
import type { AnswerScope } from './semantic';

/** Echoes per call (Rust `ECHO_PAGE`) and at most (`ECHO_MAX_PAGE`). */
export const ECHO_PAGE = 10;
export const ECHO_MAX_PAGE = 20;
/** Most echoes of one source over all pages (Rust `ECHO_MAX_SHOWN`). */
export const ECHO_MAX_SHOWN = 30;
/** Longest note selection that may be looked up, in characters (Rust `SELECTION_MAX_CHARS`). */
export const SELECTION_MAX_CHARS = 2000;

export interface EchoSource {
  workId: number;
  workTitle: string;
  author: string | null;
  year: number | null;
  sectionId: number;
  blockId: number;
}

export interface SharedRef {
  canonFrom: number;
  canonTo: number;
}

export interface Echo {
  workId: number;
  workTitle: string;
  author: string | null;
  /** Year of the original work. */
  year: number | null;
  lang: string;
  sectionId: number;
  sectionTitle: string | null;
  blockId: number;
  excerpt: Excerpt;
  /** Similarity to the source (0 … 1). */
  score: number;
  /** Bible references both paragraphs cite. */
  sharedRefs: SharedRef[];
  /** Key words both paragraphs use. */
  sharedTerms: string[];
}

export interface EchoResult {
  /** The source paragraph (null for a note selection). */
  source: EchoSource | null;
  lang: string;
  /** Number of works in the scope; null for the whole library. */
  scopeWorks: number | null;
  noMeaning: boolean;
  echoes: Echo[];
  /** Cursor for "more"; null when nothing more may be shown. */
  next: number | null;
  ms: number;
}

export const echoesApi = {
  /** Echoes of a paragraph of a work; other works of the same author only with `sameAuthor`. */
  workEchoes: (workId: number, blockId: number, opts: { scope?: AnswerScope; sameAuthor?: boolean; cursor?: number; limit?: number } = {}) =>
    invoke<EchoResult>('work_echoes', {
      workId,
      blockId,
      scope: opts.scope ?? { kind: 'all' },
      sameAuthor: opts.sameAuthor ?? false,
      cursor: opts.cursor ?? 0,
      limit: opts.limit ?? ECHO_PAGE,
    }),
  /** Echoes of a passage selected in a note (at most `SELECTION_MAX_CHARS` characters). */
  textEchoes: (text: string, lang: string, opts: { scope?: AnswerScope; cursor?: number; limit?: number } = {}) =>
    invoke<EchoResult>('text_echoes', { text, lang, scope: opts.scope ?? { kind: 'all' }, cursor: opts.cursor ?? 0, limit: opts.limit ?? ECHO_PAGE }),
};
