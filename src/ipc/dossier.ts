/**
 * Typed calls of the dispute dossier commands (src-tauri/src/commands/dossier.rs) and the
 * objection trainer state (user.db). Part of the IPC layer; `api.ts` re-exports `dossierApi`.
 */
import { invoke } from '@tauri-apps/api/core';
import type { ContextPassages, DossierLink } from './context';

export type ArgumentKind = 'grammar' | 'context' | 'parallel' | 'text';

export interface DossierArgument {
  kind: ArgumentKind;
  text: string;
}

export interface DossierReading {
  summary: string;
  arguments: DossierArgument[];
}

export interface LText {
  text: string;
  lang: string;
  fallback: boolean;
}

export interface DossierKeyTerm {
  testament: 'OT' | 'NT';
  strong: number;
  note: string;
  lemma?: string | null;
  translit?: string | null;
  gloss?: LText | null;
}

export interface CanonRange {
  canonFrom: number;
  canonTo: number;
}

/** One dossier in one language (full texts from `dossiers.szdb`). */
export interface Dossier {
  id: string;
  group: string;
  groupTitle: string;
  lang: string;
  label: string;
  canonFrom: number;
  canonTo: number;
  focus: number;
  title: string;
  question: string;
  keyTerms: DossierKeyTerm[];
  textNote: string | null;
  common: DossierReading;
  socinian: DossierReading;
  background: string | null;
  compare: CanonRange[];
  related: string[];
}

export interface DossierPage {
  dossier: Dossier;
  related: DossierLink[];
}

export interface DossierStatus {
  /** Full texts installed (`dossiers.szdb`). */
  full: boolean;
  count: number;
}

/** Reference of a shown excerpt (character range in its block), for note documents. */
export interface WorkAnchor {
  type: 'work';
  workSlug: string;
  lang: string;
  blockId: number;
  charStart: number;
  charEnd: number;
}

export interface PassagePage {
  lang: string;
  langFallback: boolean;
  offset: number;
  passages: ContextPassages;
  /** Per hit; `null` for citations in footnotes. */
  anchors: (WorkAnchor | null)[];
}

/** A pasted passage: numbers as written in `numbering` (edition code; KJV = canon numbering). */
export interface RebuttalRange extends CanonRange {
  numbering?: string | null;
}

export interface RebuttalDossier {
  id: string;
  label: string;
  title: string;
  question: string;
  common: string | null;
  socinian: DossierReading | null;
  others: string[];
}

export interface RebuttalTerm {
  testament: 'OT' | 'NT';
  strong: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  note: string | null;
}

export interface PassageVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  text: string;
}

export interface RebuttalEntry {
  canonFrom: number;
  canonTo: number;
  dossier: RebuttalDossier | null;
  terms: RebuttalTerm[];
  renderings: { version: string; verses: PassageVerse[] }[];
}

export interface Rebuttal {
  entries: RebuttalEntry[];
  truncated: boolean;
  budgetExhausted: boolean;
  dossiersMissing: boolean;
  /** The dossier read throttle paused; further dossiers are links only. */
  paused: boolean;
}

/** A dossier embedded in a note document (`dossierEmbed` node): reference only, never text. */
export interface DossierRef {
  id: string;
  lang: string;
}

/** The rebuttal form of an embedded dossier, resolved through the guard. */
export interface DossierEmbed {
  id: string;
  lang: string;
  label: string;
  title: string;
  question: string;
  common: string | null;
  socinian: DossierReading | null;
  terms: RebuttalTerm[];
  /** `missing`, `budget` (export cap reached) or the guard's pause message; null = text given. */
  error: string | null;
}

/** Stored SM-2 state of a trainer card (`user::drill`). */
export interface DrillCardState {
  cardId: string;
  ease: number;
  interval: number;
  reps: number;
  lapses: number;
  dueDay: number;
  lastDay: number;
  lastGrade: number;
  updatedAt?: number;
}

export const dossierApi = {
  status: () => invoke<DossierStatus>('dossier_status'),
  get: (id: string, uiLang: string) => invoke<DossierPage>('dossier_get', { id, uiLang }),
  /** Work passages citing the range, three per call (FEATURES D3). */
  passages: (canonFrom: number, canonTo: number, uiLang: string, offset: number) =>
    invoke<PassagePage>('dossier_passages', { canonFrom, canonTo, uiLang, offset }),
  rebuttal: (ranges: RebuttalRange[], uiLang: string, versions: string[]) => invoke<Rebuttal>('rebuttal_build', { ranges, uiLang, versions }),
  /** Text of dossiers embedded in a note: `display` (read throttle) or `export` (cap + export pot). */
  embeds: (refs: DossierRef[], purpose: 'display' | 'export') => invoke<DossierEmbed[]>('dossier_embeds', { refs, purpose }),
  drillCards: () => invoke<DrillCardState[]>('user_drill_cards'),
  drillSave: (card: DrillCardState) => invoke<DrillCardState>('user_drill_save', { card }),
  drillReset: (dossier: string | null) => invoke<number>('user_drill_reset', { dossier }),
};
