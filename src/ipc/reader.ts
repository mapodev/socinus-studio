/**
 * Typisierte Aufrufe der Leser-Befehle (src-tauri/src/commands/reader.rs). Teil der IPC-Schicht;
 * `api.ts` reicht `readerApi` weiter, Panels rufen nie `invoke` direkt auf.
 */
import { invoke } from './invoke';
import type { UiLang } from '../app/i18n';
import type { LText, Testament } from './api';

export interface ReaderVerse {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  canonIds: number[];
  text: string;
  tokensJson: string;
}

export type HeadingKind = 'ms' | 'd' | 's1' | 's2' | 'qa' | 'r';

export interface Heading {
  verse: number;
  ordinal: number;
  kind: HeadingKind;
  offset: number;
  text: string;
  refsJson: string | null;
}

export type LayoutStyle = 'p' | 'pmo' | 'pc' | 'q1' | 'q2' | 'qr' | 'li1' | 'li2' | 'd' | 'mr';

export interface LayoutLine {
  verse: number;
  offset: number;
  style: LayoutStyle;
  starts: boolean;
  stanzaBefore: boolean;
}

export interface RedLetter {
  canonId: number;
  start: number;
  end: number;
}

export interface VerseNote {
  verse: number;
  ordinal: number;
  letter: string | null;
  anchor: number | null;
  kind: string;
  text: string;
  refsJson: string | null;
  spansJson: string | null;
}

export interface StyleSpan {
  verse: number;
  kind: 'i' | 'e' | 'v';
  start: number;
  end: number;
  label: string | null;
}

export interface XrefCount {
  canonId: number;
  count: number;
}

export interface TokenStrong {
  canonId: number;
  tokenIndex: number;
  testament: Testament;
  strong: number;
}

export interface WordInfo {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  glossEn: string | null;
  /** Context gloss in the interface language (fallback flagged). */
  gloss: LText | null;
  /** Compact morphology label in the interface language. */
  morphLabel: LText | null;
}

export interface StrongBrief {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  /** Lexicon gloss in the interface language (fallback flagged). */
  gloss: LText | null;
}

export interface ChapterData {
  version: string;
  protected: boolean;
  verses: ReaderVerse[];
  headings: Heading[];
  layout: LayoutLine[];
  redLetters: RedLetter[];
  notes: VerseNote[];
  styles: StyleSpan[];
  xrefs: XrefCount[];
  tokenStrongs: TokenStrong[];
  /**
   * Links of tokens without one in `tokensJson` (`word_align`): `[verse, tokenIndex, srcWordId,
   * kind (0 reliable, 1 candidate, 2 prefix), confidence 0..1000]`. Absent for tagged editions.
   */
  aligns?: ChapterAlign[];
  words: WordInfo[];
  strongs: StrongBrief[];
}

export type ChapterAlign = [verse: number, tokenIndex: number, srcWordId: number, kind: number, confidencePm: number];

export type AlignKind = 'sicher' | 'kandidat' | 'praefix';

export interface Alignment {
  verse: number;
  tokenIndex: number;
  ordinal: number;
  kind: AlignKind;
  srcWordId: number;
  /** Konfidenz 0..1000. */
  confidence: number;
}

export interface InterlinearData {
  hasAlignments: boolean;
  alignments: Alignment[];
  words: WordInfo[];
  strongs: StrongBrief[];
}

export interface MappedVerse {
  book: number;
  chapter: number;
  verse: number;
  canonIds: number[];
  text: string;
  tokensJson: string;
  /** `[tokenIndex, srcWordId]`, nur im Vergleich für RNT1630/LUT1912. */
  aligns: [number, number][];
  /**
   * Parallel mode: `[tokenIndex, strong, 1 = Hebrew / 0 = Greek, confidence 0..1000]` per linked
   * token (1000: tagged or reliable; less: the token's candidate alignment).
   */
  strongs?: ParallelStrong[];
}

export type ParallelStrong = readonly [token: number, strong: number, hebrew: number, confidencePm?: number];

export interface VersionColumn {
  version: string;
  title: string;
  lang: string;
  protected: boolean;
  verses: MappedVerse[];
}

export interface Crossref {
  anchorOrdinal: number;
  /** English TSK anchor (KJV word); groups the references. */
  anchorWord: string;
  /** Anchor in the language of the linked edition or the UI language. */
  anchorLocal: string;
  /** `en`: no localization possible, the English anchor stays (mark it). */
  anchorKind: 'source' | 'edition' | 'gloss' | 'en';
  targetFrom: number;
  targetTo: number;
  preview: string;
  previewVersion: string;
  /** Imported cross-reference module (short label); null for the built-in references. */
  source: string | null;
}

export const readerApi = {
  chapter: (version: string, book: number, chapter: number, lang: UiLang) =>
    invoke<ChapterData>('reader_chapter', { version, book, chapter, lang }),
  interlinear: (version: string, book: number, chapter: number, lang: UiLang) =>
    invoke<InterlinearData>('reader_interlinear', { version, book, chapter, lang }),
  parallel: (versions: string[], book: number, chapter: number) =>
    invoke<VersionColumn[]>('reader_parallel', { versions, book, chapter }),
  compare: (canonFrom: number, canonTo: number) => invoke<VersionColumn[]>('reader_compare', { canonFrom, canonTo }),
  crossrefs: (canonId: number, version: string, lang: string) =>
    invoke<Crossref[]>('reader_crossrefs', { canonId, version, lang }),
};
