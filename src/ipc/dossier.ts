/**
 * Typed calls of the dispute dossier commands (src-tauri/src/commands/dossier.rs) and the
 * objection trainer state (user.db). Part of the IPC layer; `api.ts` re-exports `dossierApi`.
 */
import { invoke } from './invoke';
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

/** A dossier at a passage a document cites: link text only (the badge shows the title). */
export interface CheckDossier {
  id: string;
  label: string;
  title: string;
}

/** A key original-language term of a dossier: the word with free lexicon data, never the note. */
export interface CheckTerm {
  testament: 'OT' | 'NT';
  strong: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
}

/** How the Greek editions differ in the disputed verses (TAGNT; NT only). */
export interface EditionDifferences {
  verses: number;
  /** Words only in the TR/KJV text. */
  tr: number;
  /** Words only in NA. */
  na: number;
  /** NA words where the TR reads differently. */
  diff: number;
  /** At least one difference affects the translation. */
  major: boolean;
}

export interface CheckEntry {
  canonFrom: number;
  canonTo: number;
  dossiers: CheckDossier[];
  moreDossiers: number;
  terms: CheckTerm[];
  differences: EditionDifferences | null;
}

/** "Check my document": the disputed passages among the passages a document cites (bounded). */
export interface DossierCheck {
  /** Distinct passages checked. */
  checked: number;
  /** Passages with a dossier (= `entries.length`). */
  disputed: number;
  entries: CheckEntry[];
  /** More than 200 distinct passages: the rest was not checked. */
  truncated: boolean;
  /** No dossier package: no key terms. */
  dossiersMissing: boolean;
  /**
   * The dossier read pot refused a dossier's key terms (`[read-pause:…]` or the guard lock): the
   * terms of that and every further dossier were left out. Null when all were served.
   */
  termsPaused: string | null;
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
  /** Disputed passages among a document's passages: index data, term identities, edition differences; no dossier text. */
  check: (ranges: CanonRange[], uiLang: string) => invoke<DossierCheck>('dossier_check', { ranges, uiLang }),
  drillCards: () => invoke<DrillCardState[]>('user_drill_cards'),
  drillSave: (card: DrillCardState) => invoke<DrillCardState>('user_drill_save', { card }),
  drillReset: (dossier: string | null) => invoke<number>('user_drill_reset', { dossier }),
};
