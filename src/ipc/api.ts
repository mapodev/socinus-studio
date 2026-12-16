/**
 * Einzige Stelle mit `invoke`: typisierte Aufrufe der Rust-Befehle (src-tauri/src/commands).
 * Neue Befehle hier ergänzen; Panels rufen nie `invoke` direkt auf.
 */
import { invoke } from './invoke';
import type { UiLang } from '../app/i18n';
import { editionTitle } from '../core/originalText';

export type Testament = 'OT' | 'NT';

/**
 * Word information in a known language (`commands/wordstudy/text.rs`): `fallback` is set when the
 * interface language has no text for this field and another language (usually English) stands in.
 */
export interface LText {
  text: string;
  lang: UiLang;
  fallback: boolean;
}

/** A file chosen in the save dialog: `ticket` for the writing command, `path` to show. */
export interface SaveTarget {
  ticket: string;
  path: string;
}

export interface ContentStatus {
  ok: boolean;
  error: string | null;
  buildId: string | null;
  files: string[];
  /** The open data package: being checked, missing or refused (`openDataError`), or not needed. */
  openData: 'available' | 'pending' | 'unavailable' | 'absent';
  openDataError: string | null;
}

/** Verses of a protected chapter that may be read aloud (contiguous from the start verse). */
export interface SpeechGrant {
  verses: number[];
  /** The chapter goes on after them; reading on is a new action. */
  truncated: boolean;
}

export interface VersionInfo {
  code: string;
  lang: string;
  title: string;
  license: string;
  attribution: string;
  protected: boolean;
  testaments: Testament[];
  /** Imported by the user (module manager); `short` is its label in version lists. */
  module: boolean;
  short: string;
}

export interface BookInfo {
  book: number;
  osis: string;
  testament: Testament;
  nameDe: string;
  nameEn: string;
  abbrDe: string;
  abbrEn: string;
  nameLocal: string | null;
  /** The edition's own short form (MyBible `short_name`), if it differs from `nameLocal`. */
  abbrLocal?: string | null;
  chapterCount: number;
}

export interface VerseRow {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  text: string;
  tokensJson: string;
}

export interface StrongEntry {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  pronunciation: string | null;
  glossEn: string | null;
  defEn: string | null;
  glossDe: string | null;
  defDe: string | null;
  statsJson: string | null;
  /** Gloss and definition in the requested language. */
  gloss: LText | null;
  def: LText | null;
}

export interface SrcWord {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  glossEn: string | null;
  /** Context gloss and morphology label in the requested language. */
  gloss: LText | null;
  morphLabel: LText | null;
}

export interface SearchAlt {
  kind: 'term' | 'phrase' | 'prefix' | 'wild';
  text: string;
}
export interface SearchQueryDto {
  all: SearchAlt[][];
  not: SearchAlt[];
  near: { a: SearchAlt; b: SearchAlt; distance: number }[];
}
export interface SearchScope {
  testament?: Testament;
  bookFrom?: number;
  bookTo?: number;
  chapterFrom?: number;
  chapterTo?: number;
  /** Named search range: canon ID spans (inclusive), any of them (0.4.0). */
  ranges?: [number, number][];
}
export interface Seg {
  t: string;
  h: boolean;
}
export interface VerseHit {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  segs: Seg[];
}
export interface BookCount {
  book: number;
  count: number;
}
export interface BibleSearchPage {
  total: number;
  byBook: BookCount[];
  hits: VerseHit[];
  more: boolean;
  protected: boolean;
  ms: number;
}
export interface WorkFilter {
  lang?: string;
  author?: string;
  workId?: number;
}
export interface WorkCount {
  workId: number;
  title: string;
  author: string | null;
  lang: string;
  count: number;
}
export interface WorkHit {
  workId: number;
  workTitle: string;
  sectionId: number;
  sectionTitle: string | null;
  blockId: number;
  kind: 'block' | 'footnote';
  segs: Seg[];
}
export interface WorkSearchPage {
  total: number;
  works: WorkCount[];
  hits: WorkHit[];
  more: boolean;
  ms: number;
}
export interface WorkFacet {
  id: number;
  /** Stable across content updates (with `lang`); `id` is not. `null` if the catalog has none. */
  slug: string | null;
  title: string;
  author: string | null;
  lang: string;
}
export interface StrongHit {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
}
export interface AllSearch {
  bible: BibleSearchPage;
  works: WorkSearchPage;
  lexicon: StrongHit[];
}

export interface ShareVerse {
  chapter: number;
  verse: number;
  text: string;
}

export interface SharePart {
  text: string;
  adjacent: boolean;
}

export interface ShareWorkMeta {
  title: string;
  author: string | null;
  lang: string;
  section: string | null;
}

/** Protected text for share cards, already limited by the guard and the share limits. */
export interface ShareProtected {
  verses: ShareVerse[];
  parts: SharePart[];
  work: ShareWorkMeta | null;
  truncated: boolean;
}

export type ShareProtectedRequest =
  | { kind: 'work'; workId: number; blocks: { blockId: number; start?: number; end?: number }[] };

// --- Library (commands/library.rs) ----------------------------------------------------------

export interface WorkInfo {
  id: number;
  slug: string;
  lang: string;
  title: string;
  author: string | null;
  yearOrig: number | null;
  edition: string | null;
  status: string;
}

export interface TocEntry {
  id: number;
  parentId: number | null;
  ordinal: number;
  level: number;
  title: string;
}

export interface WorkToc {
  work: WorkInfo;
  sections: TocEntry[];
}

/** Inline mark; range [start, end) in UTF-16. */
export interface Mark {
  kind: string;
  start: number;
  end: number;
  key?: string;
  href?: string;
}

export interface RefSpan {
  start: number;
  end: number;
  canonFrom: number;
  canonTo: number;
}

export interface WorkBlock {
  id: number;
  sectionId: number;
  ordinal: number;
  kind: string;
  text: string;
  marks: Mark[];
  level: number | null;
  refs: RefSpan[];
}

export interface WorkFootnote {
  id: number;
  blockId: number;
  ordinal: number;
  text: string;
  marks: Mark[];
  refs: RefSpan[];
}

export interface GlossaryEntry {
  key: string;
  name: string;
  text: string;
  marks: Mark[];
}

export interface WorkSection {
  workId: number;
  section: TocEntry;
  prevId: number | null;
  nextId: number | null;
  blocks: WorkBlock[];
  footnotes: WorkFootnote[];
  glossary: GlossaryEntry[];
}

export interface WorkRefEntry {
  canonFrom: number;
  canonTo: number;
  locations: { sectionId: number; blockId: number }[];
}

// --- Passage guide (commands/guide.rs) ------------------------------------------------------

export interface Excerpt {
  text: string;
  highlightStart: number;
  highlightEnd: number;
  cutStart: boolean;
  cutEnd: boolean;
}

export type HitTier = 'verse' | 'range' | 'chapter';

export interface GuideHit {
  refId: number;
  tier: HitTier;
  workId: number;
  workTitle: string;
  workAuthor: string | null;
  workLang: string;
  sectionId: number;
  sectionTitle: string;
  blockId: number;
  inFootnote: boolean;
  raw: string;
  canonFrom: number;
  canonTo: number;
  excerpt: Excerpt;
}

export interface GuideRefs {
  total: number;
  hits: GuideHit[];
}

export interface PassageVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  text: string;
}

export interface PassageText {
  version: string;
  verses: PassageVerse[];
}

export interface CrossRef {
  sourceCanon: number;
  anchorWord: string;
  targetFrom: number;
  targetTo: number;
  preview: string;
}

export interface Keyword {
  testament: Testament;
  strong: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  total: number;
  inPassage: number;
}

export interface DeckMeta {
  id: string;
  title: string;
  updatedAt: number;
  slideCount: number;
}

export interface QuoteText {
  text: string;
  workTitle: string;
  author: string | null;
  lang: string;
  truncated: boolean;
}

/** Quote range around a work reference (offsets only, no text; `slides_quote_windows`). */
export interface QuoteWindow {
  refId: number;
  workId: number;
  blockId: number;
  sectionId: number;
  start: number;
  end: number;
  author: string | null;
  workTitle: string;
  sectionTitle: string;
}

export interface HeadingRow {
  chapter: number;
  verse: number;
  level: number;
  text: string;
}

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
  current: boolean;
}

/** Mirrors `guard::ExportSource` (serde: tag `type`, snake_case fields). */
export type ExportSource =
  | { type: 'bible'; version: string; canon_ids: number[] }
  | { type: 'work'; work_id: number; blocks: [number, [number, number] | null][] };

/** Mirrors `guard::FrameCitation`: the source line of one granted chapter or section. */
export type FrameCitation =
  | { type: 'work'; workId: number; sectionId: number; blockIds: number[]; citation: string };

/** Mirrors `guard::ExportGrant`. */
export interface ExportGrant {
  sources: ExportSource[];
  truncated: boolean;
  citationRequired: boolean;
  /** All sources joined with "; ". */
  citation: string | null;
  /** One source line per granted protected frame (to print next to each quote). */
  citations: FrameCitation[];
}

/** Mirrors `commands::slides::SlidesGrant`: the grant of a slide export with the granted quote texts. */
export interface SlidesGrant extends ExportGrant {
  /** Per requested work block (one per quote slide, in order): the text the export may carry. */
  quotes: ({ text: string; truncated: boolean } | null)[];
}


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


/** PDF templates (src-tauri/src/pdf/templates). */
export type PdfTemplate = 'studyFolder' | 'comparison' | 'interlinear' | 'wordStudy' | 'handout' | 'sermon' | 'readerEdition';
/** All templates incl. `document` (note documents, used by the export, not offered in the PDF panel). */
export type PdfAnyTemplate = PdfTemplate | 'document';

/** A question of a Bible study for the handout template (work passages by anchor only). */
export interface PdfStudyQuestion {
  text: string;
  answer: string;
  anchor?: Anchor | null;
  label: string;
}

/** Bible study block of the handout template: leader version or participant version. */
export interface PdfStudy {
  leader: boolean;
  intro: string;
  sections: { title: string; questions: PdfStudyQuestion[] }[];
  quotes: { anchor: Anchor; label: string; note: string }[];
}

/** A block of a note document (template `document`). */
export interface PdfDocBlock {
  kind: 'heading' | 'paragraph' | 'bullet' | 'ordered' | 'quote' | 'embed';
  level: number;
  text: string;
  anchor?: Anchor | null;
}

/** Bible passage as canon ID range (`BBCCCVVV`, inclusive; whole chapter ends in 999). */
export interface PdfPassage {
  from: number;
  to: number;
}

/**
 * What a PDF contains — references only. Rust fetches the texts itself and passes them through
 * the export guard; protected text never travels from the UI to Rust.
 */
export interface PdfData {
  title?: string;
  subtitle?: string;
  passages: PdfPassage[];
  versions: string[];
  notes?: { passage: number; text: string }[];
  crossRefs?: boolean;
  workQuotes?: boolean;
  quotes?: { workId: number; blockId: number; start?: number; end?: number }[];
  strong?: { testament: Testament; number: number };
  outline?: { text: string; level: number; refs: PdfPassage[]; kind?: 'point' | 'passage' | 'illustration' | 'note' }[];
  questions?: string[];
  noteLines?: number;
  study?: PdfStudy;
  blocks?: PdfDocBlock[];
  /** Reader's edition (N12): gloss lexemes rarer than `threshold` in their testament. */
  reader?: PdfReaderOptions;
}

export interface PdfReaderOptions {
  threshold: number;
  placement: 'footnote' | 'margin';
  names?: boolean;
  repeat?: boolean;
}

export interface PdfOptions {
  paper: 'a4' | 'a5' | 'letter';
  marginMm: number;
  fontSize: number;
  columns: 1 | 2;
  toc: boolean;
  lang: 'de' | 'en' | 'pl';
}

export interface PdfPreview {
  svgPages: string[];
  pageCount: number;
}

export interface PdfSaved {
  path: string;
  pageCount: number;
}


let editionOrder: readonly string[] = [];
let titleLang: string | null = null;

/** Interface language for the names of the original-language editions in `api.listVersions`. */
export function setEditionTitleLang(lang: string): void {
  titleLang = lang;
}

/** Until the shell has set it: the saved interface language (panels may load before the shell's effects run). */
function currentTitleLang(): string {
  if (titleLang) return titleLang;
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem('sozzini.settings') ?? 'null') as { state?: { uiLang?: string } } | null;
    return saved?.state?.uiLang ?? 'en';
  } catch {
    return 'en';
  }
}

/** Sets the preferred edition order (L30) that `api.listVersions` applies; the shell keeps it in step with the settings. */
export function setEditionOrder(codes: readonly string[]): void {
  editionOrder = codes;
}

/** Editions in the preferred order: listed codes first (in that order), the rest keep their order. Stable, pure. */
export function sortEditions<T extends { code: string }>(versions: readonly T[], order: readonly string[]): T[] {
  const rank = (code: string) => {
    const i = order.indexOf(code);
    return i < 0 ? order.length : i;
  };
  return versions.map((v, i) => ({ v, i })).sort((a, b) => rank(a.v.code) - rank(b.v.code) || a.i - b.i).map((x) => x.v);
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

export const api = {
  contentStatus: () => invoke<ContentStatus>('content_status'),
  listVersions: () =>
    invoke<VersionInfo[]>('list_versions').then((v) =>
      sortEditions(v.map((x) => ({ ...x, title: editionTitle(x.code, x.title, currentTitleLang()) })), editionOrder),
    ),
  listBooks: (version: string) => invoke<BookInfo[]>('list_books', { version }),
  getChapter: (version: string, book: number, chapter: number) =>
    invoke<VerseRow[]>('get_chapter', { version, book, chapter }),
  getStrong: (testament: Testament, number: number, lang: UiLang) =>
    invoke<StrongEntry | null>('get_strong', { testament, number, lang }),
  getSrcWords: (ids: number[], lang: UiLang) => invoke<SrcWord[]>('get_src_words', { ids, lang }),
  searchBible: (version: string, query: SearchQueryDto, scope: SearchScope, offset: number, limit: number, withStats: boolean) =>
    invoke<BibleSearchPage>('search_bible', { version, query, scope, offset, limit, withStats }),
  searchStrong: (version: string, testament: Testament, number: number, scope: SearchScope, offset: number, limit: number, withStats: boolean) =>
    invoke<BibleSearchPage>('search_strong', { version, testament, number, scope, offset, limit, withStats }),
  searchStrongEntries: (text: string, limit: number, lang: UiLang) =>
    invoke<StrongHit[]>('search_strong_entries', { text, limit, lang }),
  searchWorks: (query: SearchQueryDto, filter: WorkFilter, offset: number, limit: number) =>
    invoke<WorkSearchPage>('search_works', { query, filter, offset, limit }),
  searchWorkFacets: () => invoke<WorkFacet[]>('search_work_facets'),
  searchAll: (version: string, query: SearchQueryDto, text: string, limit: number, lang: UiLang) =>
    invoke<AllSearch>('search_all', { version, query, text, limit, lang }),
  shareProtected: (request: ShareProtectedRequest) => invoke<ShareProtected>('share_protected', { request }),
  /** Read aloud of a protected edition: charges the export rule; only the granted verses may be spoken. */
  speechCharge: (version: string, book: number, chapter: number, fromVerse: number) =>
    invoke<SpeechGrant>('speech_charge', { version, book, chapter, fromVerse }),
  /** Writes a finished PNG to `path` (an absolute .png path chosen in the save dialog). */
  /** Writes a PNG to the file of a save ticket (`pickSaveTarget('png', …)`). */
  shareWritePng: (ticket: string, png: Uint8Array) => invoke<number>('share_write_png', png, { headers: { 'x-ticket': ticket } }),
  /** Writes a chart SVG (aggregates only) to `path` (an absolute .svg path chosen in the save dialog). */
  /** Saves a chart SVG; Rust opens the save dialog. The path, or null when cancelled. */
  shareSaveSvg: (name: string, svg: string) => invoke<string | null>('share_save_svg', { name, svg }),
  listWorks: () => invoke<WorkInfo[]>('list_works'),
  getWorkToc: (workId: number) => invoke<WorkToc>('get_work_toc', { workId }),
  getWorkSection: (workId: number, sectionId?: number | null, blockId?: number | null) =>
    invoke<WorkSection>('get_work_section', { workId, sectionId: sectionId ?? null, blockId: blockId ?? null }),
  getWorkRefIndex: (workId: number) => invoke<WorkRefEntry[]>('get_work_ref_index', { workId }),
  guideRefLangs: () => invoke<string[]>('guide_ref_langs'),
  guideWorkRefs: (canonFrom: number, canonTo: number, lang: string, offset = 0, limit = 40) =>
    invoke<GuideRefs>('guide_work_refs', { canonFrom, canonTo, lang, offset, limit }),
  passageText: (versions: string[], canonFrom: number, canonTo: number) =>
    invoke<PassageText[]>('passage_text', { versions, canonFrom, canonTo }),
  guideCrossRefs: (canonFrom: number, canonTo: number, version: string) =>
    invoke<CrossRef[]>('guide_cross_refs', { canonFrom, canonTo, version }),
  guideKeywords: (canonFrom: number, canonTo: number, lang: UiLang) =>
    invoke<Keyword[]>('guide_keywords', { canonFrom, canonTo, lang }),
  slidesList: () => invoke<DeckMeta[]>('slides_list'),
  slidesLoad: (id: string) => invoke<unknown>('slides_load', { id }),
  slidesSave: (id: string, deck: unknown) => invoke<void>('slides_save', { id, deck }),
  slidesDelete: (id: string) => invoke<void>('slides_delete', { id }),
  /**
   * Texts of a deck's quote slides in one call (one guard round for all of them); `null` where a
   * quote is gone or the export rule refused it. At most 500 quotes (`MAX_SLIDES`).
   */
  slidesQuotes: (quotes: { workId: number; blockId: number; start: number | null; end: number | null }[]) =>
    invoke<(QuoteText | null)[]>('slides_quotes', { quotes }),
  slidesHeadings: (version: string, book: number, chapterFrom: number, chapterTo: number) =>
    invoke<HeadingRow[]>('slides_headings', { version, book, chapterFrom, chapterTo }),
  slidesMonitors: () => invoke<MonitorInfo[]>('slides_monitors'),
  slidesPresentOpen: (monitor: number | null) => invoke<number>('slides_present_open', { monitor }),
  slidesPresentClose: () => invoke<void>('slides_present_close'),
  /**
   * Starts a slide export: the target dialog first (`null` when cancelled, nothing counted), then
   * the export guard for the deck's protected `sources`. `files`: files written at most (PNG: the
   * slides, PDF: 1). Export only what the grant carries (`applyGrant`).
   */
  slidesExportTarget: (format: 'pdf' | 'png', name: string, sources: ExportSource[], files: number) =>
    invoke<SlidesGrant | null>('slides_export_target', { format, name, sources, files }),
  /** One PNG of the export (`index` 1-based of `count` slides) into the chosen folder. */
  slidesExportWrite: (bytes: Uint8Array, index: number, count: number) =>
    invoke<string>('slides_export_write', bytes, { headers: { 'x-slide-index': String(index), 'x-slide-count': String(count) } }),
  /** Vector PDF of laid-out slides (Typst) into the target chosen with `slidesExportTarget('pdf')`. */
  slidesExportPdf: (doc: import('../panels/slides/pdf').SlidesPdfDoc) => invoke<string>('slides_export_pdf', { doc }),
  slidesQuoteWindows: (refIds: number[]) => invoke<QuoteWindow[]>('slides_quote_windows', { refIds }),
  lexiconEntry: (testament: Testament, number: number, lang: UiLang) =>
    invoke<LexiconEntry | null>('lexicon_entry', { testament, number, lang }),
  wordStudy: (testament: Testament, number: number) => invoke<WordStudy>('word_study', { testament, number }),
  /** Full open lexica (Abbott-Smith, LSJ, BDB) of one Strong number. */
  openLexica: (testament: Testament, number: number) => invoke<FullLexica>('open_lexica', { testament, number }),
  openLexiconEntry: (id: number) => invoke<FullLexEntry | null>('open_lexicon_entry', { id }),
  openLexicaSearch: (query: string, limit?: number) => invoke<FullLexHit[]>('open_lexica_search', { query, limit: limit ?? null }),
  openDataLicenses: () => invoke<OpenDataset[]>('open_data_licenses'),
  /** `version` is a free Bible version or `SRC` (source text); at most 200 rows per page. */
  wordConcordance: (
    testament: Testament,
    number: number,
    version: string,
    opts: { book?: number | null; kind?: AlignKind | null; filter?: OccFilter | null; offset: number; limit: number },
  ) =>
    invoke<ConcordancePage>('word_concordance', {
      testament,
      number,
      version,
      book: opts.book ?? null,
      kind: opts.kind ?? null,
      filter: opts.filter ?? null,
      offset: opts.offset,
      limit: opts.limit,
    }),
  /** Occurrences in the passages each numbered lexicon sense cites (`senses[i]` = its canon ranges). */
  wordSenseCounts: (testament: Testament, number: number, senses: [number, number][][]) =>
    invoke<number[]>('word_sense_counts', { testament, number, senses }),
  wordWorks: (testament: Testament, number: number, lang: 'de' | 'en') => invoke<WorksResult>('word_works', { testament, number, lang }),
  wordChart: (testament: Testament, number: number, dim: ChartDim, opts: { lang: UiLang; version?: string | null; sub?: string | null; with?: number[] | null }) =>
    invoke<WordChart>('word_chart', { testament, number, dim, lang: opts.lang, version: opts.version ?? null, sub: opts.sub ?? null, with: opts.with ?? null }),
  /**
   * Preview pages; `slot` names the asking panel. `null` when a newer request of the same slot
   * overtook this one while it waited (only the newest is typeset).
   */
  pdfRender: (template: PdfAnyTemplate, data: PdfData, options: PdfOptions, slot: string, maxPages?: number) =>
    invoke<PdfPreview | null>('pdf_render', { template, data, options, slot, maxPages }),
  /** Writes the PDF to the file of a save ticket (`pickSaveTarget('pdf', …)`). */
  pdfSave: (template: PdfAnyTemplate, data: PdfData, options: PdfOptions, ticket: string) =>
    invoke<PdfSaved>('pdf_save', { template, data, options, ticket }),
  pdfOpen: (template: PdfAnyTemplate, data: PdfData, options: PdfOptions) => invoke<PdfSaved>('pdf_open', { template, data, options }),
  /** Native confirmation (`commands/confirm.rs`); use `confirmStep` (`src/app/confirm.ts`). */
  confirmDialog: (message: string, ok: string, cancel: string) => invoke<boolean>('confirm_dialog', { message, ok, cancel }),
  /**
   * The save dialog, shown by Rust: a one-time ticket for the chosen file (the writing commands take
   * only tickets, never paths) and the path for the status line; null when cancelled.
   */
  pickSaveTarget: (kind: 'pdf' | 'md' | 'png' | 'csv' | 'json', defaultName: string) => invoke<SaveTarget | null>('save_target', { kind, name: defaultName }),
  /** Writes a text export to the file of a save ticket of the same kind; resolves to the path. */
  saveTextFile: (ticket: string, kind: 'md' | 'csv' | 'json', content: string) => invoke<string>('save_text_file', { ticket, kind, content }),
};

export interface TodayVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  version: string;
  text: string;
}

export interface TodayExcerpt {
  workId: number;
  workTitle: string;
  workAuthor: string | null;
  workLang: string;
  sectionId: number;
  sectionTitle: string;
  blockId: number;
  /** At most 300 characters; `cutStart`/`cutEnd` ask for an ellipsis. */
  text: string;
  cutStart: boolean;
  cutEnd: boolean;
  /** The excerpt cites the verse of the day (otherwise: paragraph of the day). */
  citesVerse: boolean;
}

export interface Today {
  day: number;
  verse: TodayVerse | null;
  excerpt: TodayExcerpt | null;
  /** Guard message (`[read-pause:…]` …) when the day's excerpt is held back; the verse still comes. */
  excerptPause: string | null;
}

/** Verse and Socinian excerpt of the day (`date` = local "YYYY-MM-DD"). */
export const todayApi = {
  today: (date: string, lang: string, version?: string | null) => invoke<Today>('today', { date, lang, version: version ?? null }),
};

/**
 * Rebuilds the native macOS menu (`src-tauri/menu.json`) in a language with the current state:
 * hidden, disabled and checked entries and the runtime entries of dynamic submenus.
 */
export function menuUpdate(state: import('../app/menu/state').NativeMenuState): Promise<void> {
  return invoke<void>('menu_update', { state });
}

/** Opens one of the app's fixed links (website, problem report) in the system browser. */
export function openAppLink(link: 'website-de' | 'website-en' | 'website-pl' | 'report'): Promise<void> {
  return invoke<void>('menu_open_link', { link });
}

/**
 * Subscribes to native menu items (payload: item id) sent to this window (the focused one);
 * resolves to the unsubscribe function.
 */
export async function listenMenu(cb: (id: string) => void): Promise<() => void> {
  const { listenHere } = await import('./windows');
  return listenHere<string>('menu', (e) => cb(e.payload));
}

/** Läuft die Oberfläche im Tauri-Fenster (und nicht in einem gewöhnlichen Browser)? */
export function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

// ---------------------------------------------------------------------------------------------
// User data (src-tauri/src/commands/user.rs). Work quotes are stored only as anchors; their text
// is shown via `resolveQuotes` (read throttle) and never saved.

export type MarkColor = 'yellow' | 'green' | 'teal' | 'blue' | 'violet';
export const MARK_COLORS: readonly MarkColor[] = ['yellow', 'green', 'teal', 'blue', 'violet'];
export type MarkStyle = 'fill' | 'underline';

/** Reference to a Bible passage (canon IDs, optional edition and word range) or a work passage. */
export type Anchor =
  | { type: 'bible'; version?: string | null; canonFrom: number; canonTo: number; wordFrom?: number | null; wordTo?: number | null }
  | { type: 'work'; workSlug: string; lang: string; blockId: number; charStart: number; charEnd: number };

export interface Highlight {
  id: number;
  anchor: Anchor;
  color: MarkColor;
  style: MarkStyle;
  createdAt: number;
  updatedAt: number;
}

export interface Note {
  id: number;
  anchor: Anchor;
  body: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

/** ProseMirror/TipTap JSON document. */
export interface DocJson {
  type: 'doc';
  content?: unknown[];
}

/** Kind of a note document: rich-text note, Bible study (L63) or sermon outline (L64). */
export type DocumentKind = 'note' | 'study' | 'sermon';

export interface NoteDocument {
  id: number;
  title: string;
  kind: DocumentKind;
  folderId: number | null;
  /** ProseMirror JSON for notes; typed JSON for studies and sermons (`src/panels/study/model.ts`, `src/panels/sermon/model.ts`). */
  doc: DocJson | Record<string, unknown>;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface NoteDocumentSummary {
  id: number;
  title: string;
  kind: DocumentKind;
  folderId: number | null;
  tags: string[];
  snippet: string;
  createdAt: number;
  updatedAt: number;
}

/** Filter of the document list; `folderId: 0` = outside every folder. */
export interface DocumentFilter {
  tag?: string | null;
  folderId?: number | null;
  kind?: DocumentKind | null;
  /** At most this many, the most recently changed first. */
  limit?: number | null;
}

/** A folder ("notebook", L69) of note documents. */
export interface Folder {
  id: number;
  name: string;
  position: number;
  documentCount: number;
  createdAt: number;
  updatedAt: number;
}

/** Text of an anchor for an export file (`null`: the export rule keeps only the reference). */
export interface ExportedQuote {
  text: string | null;
  citation: string;
  protected: boolean;
  truncated: boolean;
}

export interface Tag {
  id: number;
  name: string;
  count: number;
}

export interface SearchHit {
  kind: 'document' | 'note';
  id: number;
  title: string;
  snippet: string;
  anchor: Anchor | null;
  tags: string[];
  updatedAt: number;
}

export interface Collection {
  id: number;
  name: string;
  description: string;
  position: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CollectionItem {
  id: number;
  collectionId: number;
  anchor: Anchor;
  label: string;
  position: number;
  addedAt: number;
}

export interface Bookmark {
  id: number;
  anchor: Anchor;
  label: string;
  createdAt: number;
}

export interface HistoryEntry {
  id: number;
  anchor: Anchor;
  visitedAt: number;
}

export interface QuotePart {
  canonId: number | null;
  text: string;
}

export interface ResolvedQuote {
  parts: QuotePart[];
  /** Edition title or "author, title – section". */
  source: string;
  protected: boolean;
  error: string | null;
}

export interface BackupCounts {
  highlights: number;
  notes: number;
  documents: number;
  collections: number;
  collectionItems: number;
  bookmarks: number;
  history: number;
  plans: number;
  drill?: number;
  bookmarkCategories?: number;
  /** Bookmark categories of the backup not taken over (empty name, limit reached). */
  categoriesSkipped?: number;
  customPlans?: number;
  /** Custom plans of the backup that could not be imported (unreadable or invalid). */
  customPlansSkipped?: number;
  memory?: number;
  /** Colour names taken from the backup (F2). */
  highlightLabels?: number;
  searches?: number;
  /** Saved searches of the backup that could not be imported (unreadable, invalid or no room). */
  searchesSkipped?: number;
  books?: number;
  /** Books of the backup that could not be imported (unreadable or invalid). */
  booksSkipped?: number;
}

/** What a Socinus Bible backup brings that cannot be placed (per reason) or has no counterpart. */
export interface MobileImportReport {
  skipped: Record<string, number>;
  ignored: Record<string, number>;
}

export interface PickedBackup {
  name: string;
  /** Own backup or a backup of the Socinus Bible app. */
  source: 'studio' | 'socinusBible';
  encrypted: boolean;
  counts: BackupCounts | null;
  report: MobileImportReport | null;
}

export interface PlanProgress {
  planId: string;
  /** Calendar day of plan day 1 (days since 1970-01-01). */
  startDay: number;
  active: boolean;
  completed: { day: number; completedAt: number }[];
}

export type ImportMode = 'merge' | 'replace';

/**
 * Payload of `user-data-changed`. Document commands also name the documents (`ids`) and whether
 * it was only an edit of their title, body or tags (`edit`: none created, moved or deleted).
 */
export interface UserDataChange {
  area: UserDataArea;
  ids?: number[];
  edit?: boolean;
}

/** Areas announced by the `user-data-changed` event. */
export type UserDataArea = 'highlights' | 'notes' | 'documents' | 'tags' | 'collections' | 'bookmarks' | 'history' | 'plans' | 'drill' | 'modules' | 'prayer' | 'memory' | 'searches' | 'books' | 'all';

/** State of `user.db`; `recovery` is set when the start found it damaged and repaired it. */
export interface UserStatus {
  ok: boolean;
  error: string | null;
  recovery: { damagedCopy: string; restoredFrom: string | null; restoredAt: number | null } | null;
}

export const userApi = {
  status: () => invoke<UserStatus>('user_status'),

  highlightsBible: (canonFrom: number, canonTo: number, version?: string | null) =>
    invoke<Highlight[]>('user_highlights_bible', { canonFrom, canonTo, version: version ?? null }),
  highlightsWork: (workSlug: string, lang: string) => invoke<Highlight[]>('user_highlights_work', { workSlug, lang }),
  addHighlight: (anchor: Anchor, color: MarkColor, style: MarkStyle = 'fill') => invoke<Highlight>('user_add_highlight', { anchor, color, style }),
  updateHighlight: (id: number, color: MarkColor, style: MarkStyle) => invoke<Highlight>('user_update_highlight', { id, color, style }),
  deleteHighlight: (id: number) => invoke<number | null>('user_delete_highlight', { id }),

  notesBible: (canonFrom: number, canonTo: number, version?: string | null) =>
    invoke<Note[]>('user_notes_bible', { canonFrom, canonTo, version: version ?? null }),
  notesWork: (workSlug: string, lang: string) => invoke<Note[]>('user_notes_work', { workSlug, lang }),
  getNote: (id: number) => invoke<Note>('user_get_note', { id }),
  addNote: (anchor: Anchor, body: string, tags: string[] = []) => invoke<Note>('user_add_note', { anchor, body, tags }),
  updateNote: (id: number, body: string, tags: string[] = []) => invoke<Note>('user_update_note', { id, body, tags }),
  deleteNote: (id: number) => invoke<number | null>('user_delete_note', { id }),

  listDocuments: (filter: DocumentFilter = {}) =>
    invoke<NoteDocumentSummary[]>('user_list_documents', {
      filter: { tag: filter.tag ?? null, folderId: filter.folderId ?? null, kind: filter.kind ?? null },
    }),
  getDocument: (id: number) => invoke<NoteDocument>('user_get_document', { id }),
  createDocument: (title: string, doc: DocJson | object, tags: string[] = [], kind: DocumentKind = 'note', folderId: number | null = null) =>
    invoke<NoteDocument>('user_create_document', { title, doc, tags, kind, folderId }),
  /**
   * Saves an editor's state written on top of the version it loaded (`base` = its `updatedAt`).
   * If the document changed meanwhile (sync, undo, another window), the edit is kept as a
   * conflict copy (`conflictCopy`, holding the edit) and the result is the current document. The
   * editor goes on in the copy, so nothing overwrites the other text. If the document was deleted
   * meanwhile, the edit becomes a new document (`conflictCopy`, `restored: true`).
   */
  updateDocument: (id: number, title: string, doc: DocJson | object, tags: string[], base: number | null = null) =>
    invoke<NoteDocument & { conflictCopy: NoteDocument | null; restored?: boolean }>('user_update_document', { id, title, doc, tags, base }),
  deleteDocument: (id: number) => invoke<number | null>('user_delete_document', { id }),
  moveDocument: (id: number, folderId: number | null) => invoke<void>('user_move_document', { id, folderId }),
  listFolders: () => invoke<Folder[]>('user_list_folders'),
  createFolder: (name: string) => invoke<Folder>('user_create_folder', { name }),
  renameFolder: (id: number, name: string) => invoke<Folder>('user_rename_folder', { id, name }),
  deleteFolder: (id: number) => invoke<number | null>('user_delete_folder', { id }),
  /** Texts for an export file; protected passages only as far as one export check grants them. */
  exportQuotes: (anchors: Anchor[], defaultVersion?: string) =>
    invoke<ExportedQuote[]>('user_export_quotes', { anchors, defaultVersion: defaultVersion ?? null }),
  /** Save dialog for a Markdown file; the path, or `null` if cancelled. */
  saveMarkdown: (title: string, content: string) => invoke<string | null>('user_save_markdown', { title, content }),
  searchNotes: (query: string) => invoke<SearchHit[]>('user_search_notes', { query }),

  listTags: () => invoke<Tag[]>('user_list_tags'),
  renameTag: (id: number, name: string) => invoke<void>('user_rename_tag', { id, name }),
  deleteTag: (id: number) => invoke<number | null>('user_delete_tag', { id }),

  listCollections: () => invoke<Collection[]>('user_list_collections'),
  createCollection: (name: string, description = '') => invoke<Collection>('user_create_collection', { name, description }),
  updateCollection: (id: number, name: string, description: string) => invoke<Collection>('user_update_collection', { id, name, description }),
  deleteCollection: (id: number) => invoke<number | null>('user_delete_collection', { id }),
  reorderCollections: (ids: number[]) => invoke<void>('user_reorder_collections', { ids }),
  collectionItems: (collectionId: number) => invoke<CollectionItem[]>('user_collection_items', { collectionId }),
  addCollectionItem: (collectionId: number, anchor: Anchor, label = '') => invoke<CollectionItem>('user_add_collection_item', { collectionId, anchor, label }),
  updateCollectionItem: (id: number, label: string) => invoke<CollectionItem>('user_update_collection_item', { id, label }),
  removeCollectionItem: (id: number) => invoke<void>('user_remove_collection_item', { id }),
  reorderCollectionItems: (collectionId: number, ids: number[]) => invoke<void>('user_reorder_collection_items', { collectionId, ids }),

  listBookmarks: () => invoke<Bookmark[]>('user_list_bookmarks'),
  addBookmark: (anchor: Anchor, label = '') => invoke<Bookmark>('user_add_bookmark', { anchor, label }),
  deleteBookmark: (id: number) => invoke<number | null>('user_delete_bookmark', { id }),
  listHistory: (limit = 100) => invoke<HistoryEntry[]>('user_list_history', { limit }),
  addHistory: (anchor: Anchor) => invoke<HistoryEntry>('user_add_history', { anchor }),
  clearHistory: () => invoke<void>('user_clear_history'),

  /** Text of anchors for display (max. 50 per call); protected anchors count against the read throttle. */
  resolveQuotes: (anchors: Anchor[], defaultVersion?: string) =>
    invoke<ResolvedQuote[]>('user_resolve_quotes', { anchors, defaultVersion: defaultVersion ?? null }),

  /** Opens the save dialog and writes a backup; `null` if cancelled. */
  exportBackup: (password?: string | null) => invoke<string | null>('user_export_backup', { password: password || null }),
  /** Opens the file dialog; only the chosen file can be imported afterwards. */
  pickBackup: () => invoke<PickedBackup | null>('user_pick_backup'),
  importBackup: (mode: ImportMode, password?: string | null) => invoke<BackupCounts>('user_import_backup', { mode, password: password || null }),

  plans: () => invoke<PlanProgress[]>('user_plans'),
  planStart: (planId: string, startDay: number) => invoke<PlanProgress>('user_plan_start', { planId, startDay }),
  planSetActive: (planId: string, active: boolean) => invoke<PlanProgress>('user_plan_set_active', { planId, active }),
  planMark: (planId: string, day: number, done: boolean) => invoke<PlanProgress>('user_plan_mark', { planId, day, done }),
  planRemove: (planId: string) => invoke<void>('user_plan_remove', { planId }),
};

// --- Work passages named by Socinus Bible (commands/locate.rs) ------------------------------

/** A work passage named by section slug and block ordinal (topic paths). */
export interface WorkLocator {
  slug: string;
  lang: string;
  section: string;
  block: number;
}

export interface LocatedWork {
  workId: number;
  sectionId: number;
  blockId: number;
  workTitle: string;
  workAuthor: string | null;
  sectionTitle: string | null;
}

export const locateApi = {
  /** Titles and IDs of work passages (max. 200 per call); `null` where the package lacks one. */
  works: (passages: WorkLocator[]) => invoke<(LocatedWork | null)[]>('locate_works', { passages }),
};

// ---------------------------------------------------------------------------------------------
// Bible study builder (src-tauri/src/commands/study.rs)

export interface StudyCatechism {
  anchor: Anchor;
  workId: number;
  sectionId: number;
  blockId: number;
  citation: string;
  question: Excerpt;
  inFootnote: boolean;
}

export interface StudyQuoteSource {
  anchor: Anchor;
  workId: number;
  sectionId: number;
  blockId: number;
  workTitle: string;
  workAuthor: string | null;
  citation: string;
  excerpt: Excerpt;
}

export interface StudySources {
  lang: string;
  langFallback: boolean;
  catechism: StudyCatechism[];
  catechismTotal: number;
  /** No question cites the passage itself; these cite other verses of its chapter. */
  catechismFromChapter: boolean;
  quotes: StudyQuoteSource[];
  worksTotal: number;
}

export const studyApi = {
  /** Catechism questions and Socinian quotes for a passage (excerpts count against the read throttle). */
  sources: (canonFrom: number, canonTo: number, uiLang: string) => invoke<StudySources>('study_sources', { canonFrom, canonTo, uiLang }),
};

/** Settings → AI access (MCP); the server runs as `<binary> --mcp` in its own process. */
export interface McpStatus {
  enabled: boolean;
  userData: boolean;
  /** Absolute path of the program; MCP clients start it with `--mcp`. */
  binary: string;
  serverName: string;
  claudeDesktopConfig: string | null;
  claudeDesktopInstalled: boolean;
}

export interface McpLogEntry {
  ts: number;
  tool: string;
  args: string;
  ok: boolean;
  chars: number;
  error?: string;
  client?: string;
}

export interface McpInstallResult {
  path: string;
  backup: string | null;
  replaced: boolean;
}

/** The acting switches of Settings → AI access (`mcp.json`, both off by default). */
export interface McpAccess {
  /** "Allow changes to my data": the write tools (highlights, notes, documents, lists …). */
  allowWrite: boolean;
  /** "Allow controlling the app": `open_in_app` and `export_pdf`. */
  allowControl: boolean;
}

export const mcpApi = {
  status: () => invoke<McpStatus>('mcp_status'),
  set: (enabled: boolean, userData: boolean) => invoke<McpStatus>('mcp_set', { enabled, userData }),
  access: () => invoke<McpAccess>('mcp_access'),
  setAccess: (write: boolean, control: boolean) => invoke<McpAccess>('mcp_set_access', { write, control }),
  log: (limit?: number) => invoke<McpLogEntry[]>('mcp_log', { limit }),
  clearLog: () => invoke<void>('mcp_clear_log'),
  /** Adds or replaces the `socinus-studio` entry in Claude Desktop's configuration (backup first). */
  installClaudeDesktop: () => invoke<McpInstallResult>('mcp_install_claude_desktop'),
};

/** Sync through a `.sscloud` file in a cloud folder (0.4.0, `commands/sync.rs`). */
export type SyncState =
  | 'unlinked' | 'syncing' | 'synced' | 'waiting' | 'missing' | 'key' | 'newer' | 'foreign' | 'otherSet'
  | 'security' | 'tooLarge' | 'removed' | 'readOnly' | 'error'
  /** Writing stopped after repeated write/verify failures or an internal error, until "Sync now". */
  | 'paused';

export interface SyncStatus {
  linked: boolean;
  state: SyncState;
  error: string | null;
  file: string | null;
  deviceName: string;
  deviceId: string;
  encrypted: boolean;
  lastSyncAt: number | null;
  lastCycleMs: number | null;
  rev: number;
  /** Changed entries not yet in the file. */
  pendingChanges: number;
  /** Entries this device keeps but cannot place (missing works, editions). */
  unplaced: number;
  notSynced: number;
  refused: number;
  conflicts: number;
  /** Returning-device prompt: entries that may have been deleted elsewhere. */
  held: number;
  /** Many deletes from the file at once wait for the user (the entries stay meanwhile). */
  heldDeletes: number;
  readOnly: boolean;
  repairOffered: boolean;
  /** A replacing restore waits for the re-join with the sync file (nothing is synced meanwhile). */
  rejoin: boolean;
  warnings: string[];
  /** Newest write of another device: name and time. */
  lastForeign: [string, number] | null;
  /** Conflicted copies of the sync file that wait to be merged (new, incomplete, locked, online only). */
  siblingsWaiting: number;
  /** Conflicted copies that will not merge as they are (another sync file, other encryption, damaged …). */
  siblingsRefused: number;
  /** Up to 10 of them, those that will not merge first, then those whose rename waits. */
  siblingList: SyncSibling[];
  /** Failed cycles in a row (the retries back off from 15 s to 15 min). */
  consecutiveFailures?: number;
}

/** A conflicted copy of the sync file made by the cloud service (spec §9.2). */
export interface SyncSibling {
  name: string;
  /** `retiring`: merged; the rename waits until the cloud service releases the file (or, with
   * `E_NAME_TOO_LONG`, cannot happen while the sync file's name is that long). */
  state: 'waiting' | 'refused' | 'retiring';
  code: string | null;
}

export interface SyncTarget {
  name: string;
  path: string;
  /** A sync file already in that folder. */
  existing: string | null;
}

export interface SyncPreview {
  toFile: Record<string, number>;
  toHere: Record<string, number>;
  matched: Record<string, number>;
}

export interface SyncInspect {
  valid: boolean;
  error: string | null;
  encrypted: boolean;
  devices: string[];
  preview: SyncPreview | null;
}

export interface SyncDevice {
  id: string;
  name: string;
  platform: string;
  app: string;
  appVersion: string;
  lastSyncAt: number;
  own: boolean;
  clockAhead: boolean;
}

export interface SyncConflict {
  entity: string;
  id: string;
  title: string;
  createdAt: number;
}

/** "Connect a phone": the join link for Socinus Bible and its QR code (no passphrase, no path). */
export interface SyncPhoneLink {
  link: string;
  provider: 'icloud' | 'dropbox' | 'onedrive' | 'gdrive' | 'nextcloud' | 'other';
  /** File name the phone looks for (`null` when the name cannot be carried). */
  fileName: string | null;
  /** Modules per side; `modules` holds `width * width` characters, `1` = dark, row by row. */
  width: number;
  modules: string;
}

export const syncApi = {
  status: () => invoke<SyncStatus>('sync_status'),
  targets: () => invoke<SyncTarget[]>('sync_targets'),
  /** Native folder dialog, opened by the user's click; `null` if cancelled. */
  pickFolder: () => invoke<string | null>('sync_pick_folder'),
  pickFile: () => invoke<string | null>('sync_pick_file'),
  inspect: (file: string, passphrase?: string | null) => invoke<SyncInspect>('sync_inspect', { file, passphrase: passphrase || null }),
  create: (folder: string, deviceName: string, passphrase?: string | null) => invoke<SyncStatus>('sync_create', { folder, deviceName, passphrase: passphrase || null }),
  join: (file: string, deviceName: string, passphrase?: string | null) => invoke<SyncStatus>('sync_join', { file, deviceName, passphrase: passphrase || null }),
  unlink: () => invoke<SyncStatus>('sync_unlink'),
  now: () => invoke<void>('sync_now'),
  renameDevice: (name: string) => invoke<void>('sync_rename_device', { name }),
  devices: () => invoke<SyncDevice[]>('sync_devices'),
  forgetDevice: (deviceId: string) => invoke<void>('sync_forget_device', { deviceId }),
  resolveHeld: (keep: boolean) => invoke<void>('sync_resolve_held', { keep }),
  /** Many deletes arrived at once: apply them here too, or keep the entries everywhere. */
  resolveDeletes: (apply: boolean) => invoke<void>('sync_resolve_deletes', { apply }),
  /** `titles: false`: only entity and id (titles stay empty), for lists that mark their own entries. */
  conflicts: (limit?: number, titles = true) => invoke<SyncConflict[]>('sync_conflicts', { limit, titles }),
  keepConflict: (entity: string, id: string) => invoke<boolean>('sync_conflict_dismiss', { entity, id }),
  repair: () => invoke<SyncStatus>('sync_repair'),
  startOver: (passphrase?: string | null) => invoke<SyncStatus>('sync_start_over', { passphrase: passphrase || null }),
  setPassphrase: (passphrase: string) => invoke<void>('sync_set_passphrase', { passphrase }),
  phoneLink: () => invoke<SyncPhoneLink>('sync_phone_link'),
  /** Where this device reads now (spec §7.6); ignored while not linked. */
  setPlace: (anchor: Anchor) => invoke<void>('sync_set_place', { anchor }),
  /** Where another device offers to continue reading; `null` when there is nothing to offer. */
  placeOffer: () => invoke<PlaceOffer | null>('sync_place_offer'),
  /** Synced preferences Studio applies (spec §7.4); `null` when not linked. */
  prefs: () => invoke<Record<string, unknown> | null>('sync_prefs'),
  /** Records local preference values; `onlyMissing`: only keys the sync file does not hold yet. */
  putPrefs: (values: Record<string, unknown>, onlyMissing: boolean) => invoke<number>('sync_put_prefs', { values, onlyMissing }),
};

/** A reading place of another device (spec §7.6). */
export interface PlaceOffer {
  /** Record id and newest stamp: together they name one offer (a dismissal is kept per offer). */
  id: string;
  stamp: string;
  deviceName: string;
  platform: string;
  app: string;
  updatedAt: number;
  /** Verse place: canon id and the edition read there (`null`: unknown edition). */
  canonId: number | null;
  edition: string | null;
  /** Work place, placed in this device's content. */
  workSlug: string | null;
  lang: string | null;
  blockId: number | null;
}

/** Preferences or reading places of other devices arrived (spec §7.4, §7.6). */
export interface SyncShared {
  prefs: boolean;
  places: boolean;
  /** Sent once after linking (create or join). */
  linked?: boolean;
  /** A pull gave up while a sync cycle held the engine: pull again and fill what the file lacks. */
  fill?: boolean;
}

/** Subscribes to `app-will-quit` (write pending edits, then `quitReady`); resolves to the unsubscribe function. */
export async function listenWillQuit(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('app-will-quit', () => cb());
}

/** This window wrote its pending edits after `app-will-quit`: the app may end. */
export const quitReady = (): Promise<void> => invoke<void>('app_quit_ready');

/** Subscribes to `sync-shared-changed`; resolves to the unsubscribe function. */
export async function listenSyncShared(cb: (s: SyncShared) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SyncShared>('sync-shared-changed', (e) => cb(e.payload));
}

/** Subscribes to `sync-status-changed`; resolves to the unsubscribe function. */
export async function listenSyncStatus(cb: (s: SyncStatus) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SyncStatus>('sync-status-changed', (e) => cb(e.payload));
}

/** Subscribes to `open-data-changed` (the background check of the open data package is done). */
export async function onOpenDataChanged(cb: (available: boolean) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<boolean>('open-data-changed', (e) => cb(e.payload));
}

/** Subscribes to `user-data-changed`; resolves to the unsubscribe function. */
export async function listenUserDataChanged(cb: (area: UserDataArea, change: UserDataChange) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<UserDataChange>('user-data-changed', (e) => cb(e.payload.area, e.payload));
}

/** Parsed guard error (read/export pause, locked content); `null` for other errors. */
export type GuardError = { kind: 'readPause' | 'exportPause'; minutes: number } | { kind: 'blocked' } | { kind: 'unsaved' };

export function parseGuardError(error: unknown): GuardError | null {
  const msg = String(error);
  const pause = /\[(read|export)-pause:(\d+)\]/.exec(msg);
  if (pause) return { kind: pause[1] === 'read' ? 'readPause' : 'exportPause', minutes: Number(pause[2]) };
  if (msg.includes('[guard-blocked]')) return { kind: 'blocked' };
  if (msg.includes('[guard-unsaved]')) return { kind: 'unsaved' };
  return null;
}
export { readerApi } from './reader';
export { contextApi } from './context';
export { timelineApi } from './timeline';
export { dossierApi } from './dossier';
export { prayerApi } from './prayer';
export { entityApi } from './entity';
export { semanticApi } from './semantic';
export { markStartup } from './perf';
export { windowsApi, sessionsApi, listenHere, listenAll, emitAll, emitToWindow, currentLabel } from './windows';
export type { PanelTransfer, WindowInfo, WindowStart, DropTarget, SessionStart, SessionSeed, SessionPatch, SessionSummary } from './windows';
export { quickApi, QUICK_OPEN, QUICK_SETTINGS, QUICK_SHOWN } from './quick';
export type { QuickTarget, LookupRequest, QuickPreview, QuickStatus, QuickSettings, TrayModel, TrayEntry } from './quick';
export { liveApi, LIVE_CUE, LIVE_KEYFRAME, LIVE_CLOSE_REQUESTED } from './live';
export type {
  LiveConfig,
  LiveCue,
  LiveDestination,
  LiveDestState,
  LiveDestStatus,
  LiveOutputFormat,
  LiveOutputRequest,
  LivePlatform,
  LivePreset,
  LiveQuote,
  LiveSessionStatus,
  LiveSettings,
  LiveStartRequest,
  LiveVideoPreset,
} from './live';
export { linksApi, packApi, DEEPLINK_OPEN } from './links';
export type { Incoming, PackApplied, PackCatalog, PackChoice, PackEntry, PackPreview, PackSection, PackSelection, PackStatus } from './links';
export { citeApi } from './cite';
export type { CiteWorkQuote, ErrataContext, CiteAnchor } from './cite';
