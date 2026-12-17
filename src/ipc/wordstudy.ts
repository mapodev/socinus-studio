/**
 * Types of the word study and the open lexica (`commands/wordstudy.rs`, `commands/lexica.rs`).
 * Part of the IPC layer; `api.ts` re-exports everything.
 */
import type { LText, Testament } from './bible';

/** Extended lexicon entry (commands/wordstudy.rs). */
export interface LexiconEntry {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  pronunciation: string | null;
  glossEn: string | null;
  defEn: string | null;
  glossDe: string | null;
  defDe: string | null;
  defDeSource: string | null;
  glossPl: string | null;
  defPl: string | null;
  plSource: string | null;
  headClass: string | null;
  /** Gloss and definition in the requested language, field by field. */
  gloss: LText | null;
  def: LText | null;
}

export interface CountRow {
  key: string;
  n: number;
}

export interface VersionRenderings {
  version: string;
  /** Only the pre-computed word list, no alignment or passages (the Racovian NT is not aligned word by word). */
  wordListOnly: boolean;
  total: number;
  forms: number;
  untranslated: number;
  items: CountRow[];
  align: { sicher: number; kandidat: number; praefix: number } | null;
}

export interface WordStudy {
  testament: Testament;
  number: number;
  total: number;
  verses: number;
  books: { book: number; n: number }[];
  renderings: VersionRenderings[];
  morph: { dim: string; values: CountRow[] }[];
  forms: CountRow[];
  formCount: number;
}

export type AlignKind = 'sicher' | 'kandidat' | 'praefix' | 'ohne';

/** Word-study charts (commands/wordstudy/chart.rs): one dimension of a word's occurrences. */
export type ChartDim = 'sense' | 'rendering' | 'form' | 'corpus';

export interface ChartSlice {
  key: string;
  /** Label: sense in the interface language, rendering in the edition language; form and corpus keys are labelled by the UI. */
  label: LText | null;
  n: number;
  /** Most frequent raw English glosses of a sense. */
  variants: CountRow[];
}

export interface WordChart {
  dim: ChartDim;
  total: number;
  slices: ChartSlice[];
  /** Slices beyond the list and their occurrences. */
  more: number;
  moreN: number;
  /** Slices can filter the concordance (false for the Racovian NT: counts only, no passages). */
  selectable: boolean;
}

/** Restricts the concordance to the occurrences behind chart slices (or cited canon ranges). */
export interface OccFilter {
  dim: ChartDim | 'verses';
  keys?: string[];
  version?: string | null;
  sub?: string | null;
  ranges?: [number, number][];
}

export interface KwicRow {
  canonId: number;
  srcWordId: number;
  morph: string | null;
  book: number;
  chapter: number;
  verse: number;
  text: string;
  /** Keyword in UTF-16 units (`null`: the version does not align this occurrence). */
  highlight: [number, number] | null;
  kind: AlignKind | null;
}

export interface ConcordancePage {
  total: number;
  offset: number;
  rows: KwicRow[];
}

export interface WorkRefSection {
  sectionId: number;
  title: string | null;
  blockId: number;
  refs: number;
  canonIds: number[];
  verseCount: number;
}

export interface WorkRefHit {
  workId: number;
  title: string;
  author: string | null;
  year: number | null;
  refs: number;
  sections: WorkRefSection[];
  moreSections: number;
}

export interface WorksResult {
  lang: string;
  totalRefs: number;
  works: WorkRefHit[];
  moreWorks: number;
}

/** Entry of a full open lexicon (`commands/lexica.rs`); `body` is rich-text JSON (`RichBlock[]`). */
export interface FullLexEntry {
  id: number;
  dataset: string;
  headword: string;
  translit: string | null;
  body: string;
  truncated: boolean;
  /** Only the sub-article of the Strong number (BDB root article); `openLexiconEntry` loads the whole. */
  part: boolean;
}

export interface FullLexDataset {
  dataset: string;
  title: string;
  license: string;
  attribution: string;
  entries: FullLexEntry[];
  more: boolean;
}

export interface FullLexica {
  /** The open data package is installed. */
  available: boolean;
  datasets: FullLexDataset[];
}

export interface FullLexHit {
  id: number;
  dataset: string;
  headword: string;
  translit: string | null;
  strongs: string[];
}

/** A dataset of the open data package with its licence (About). */
export interface OpenDataset {
  dataset: string;
  title: string;
  tables: string;
  source: string;
  license: string;
  licenseUrl: string;
  attribution: string;
  changes: string;
}
