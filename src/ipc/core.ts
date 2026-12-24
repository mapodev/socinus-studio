/**
 * The content calls (`api`), the day's verse, the native menu, app lifecycle events and guard errors.
 * Part of the IPC layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';
import type { UiLang } from '../app/i18n';
import { editionTitle } from '../core/originalText';
import type { AllSearch, BibleSearchPage, BookInfo, ContentStatus, SaveTarget, SearchQueryDto, SearchScope, ShareProtected, ShareProtectedRequest, SpeechGrant, SrcWord, StrongEntry, StrongHit, Testament, VerseRow, VersionInfo, WorkFacet, WorkFilter, WorkSearchPage } from './bible';
import type { CrossRef, DeckMeta, ExportSource, GuideRefs, HeadingRow, Keyword, MonitorInfo, PassageText, QuoteText, QuoteWindow, SlidesGrant } from './guide';
import type { WorkInfo, WorkRefEntry, WorkSection, WorkToc } from './library';
import type { PdfAnyTemplate, PdfData, PdfOptions, PdfPreview, PdfSaved } from './pdf';
import type { AlignKind, ChartDim, ConcordancePage, FullLexEntry, FullLexHit, FullLexica, LexiconEntry, OccFilter, OpenDataset, WordChart, WordStudy, WorksResult } from './wordstudy';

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
  /** Opens the teleprompter on a second screen (FEATURES A5; like the presentation window). */
  prompterOpen: (monitor: number | null) => invoke<number>('prompter_open', { monitor }),
  prompterClose: () => invoke<void>('prompter_close'),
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
  pickSaveTarget: (kind: 'pdf' | 'md' | 'png' | 'csv' | 'json' | 'epub', defaultName: string) => invoke<SaveTarget | null>('save_target', { kind, name: defaultName }),
  /** Writes a text export to the file of a save ticket of the same kind; resolves to the path. */
  saveTextFile: (ticket: string, kind: 'md' | 'csv' | 'json', content: string) => invoke<string>('save_text_file', { ticket, kind, content }),
  /**
   * The open dialog for a workspace template file (`.json`), shown by Rust; opened at `hint` (the
   * file last exported or imported) when given. The file's text (at most 64 KiB, UTF-8) and its
   * path, or null when cancelled. The frontend checks the text (`src/app/templates/file.ts`).
   */
  pickTemplateFile: (hint?: string | null) => invoke<PickedTemplate | null>('template_pick', { hint: hint ?? null }),
};

/** A template file chosen in the open dialog: its path and text. */
export interface PickedTemplate {
  path: string;
  text: string;
}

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

/** The app's fixed links; Rust resolves each name to its URL (`menu::link_url`), the frontend never passes a URL. */
export type AppLink = 'website-de' | 'website-en' | 'website-pl' | 'report' | 'forum-de' | 'forum-en' | 'forum-pl';

/** The privacy policy (shown in Settings › About; Rust opens the same fixed address). */
export const PRIVACY_POLICY_URL = 'https://studio.socinianism.com/privacy/';

/** Opens the privacy policy in the system browser. */
export function openPrivacyPolicy(): Promise<void> {
  return invoke<void>('about_open_privacy');
}

/** Opens one of the app's fixed links (website, problem report, forum) in the system browser. */
export function openAppLink(link: AppLink): Promise<void> {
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

/** Subscribes to `app-will-quit` (write pending edits, then `quitReady`); resolves to the unsubscribe function. */
export async function listenWillQuit(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('app-will-quit', () => cb());
}

/** This window wrote its pending edits after `app-will-quit`: the app may end. */
export const quitReady = (): Promise<void> => invoke<void>('app_quit_ready');
/** This window asks about unsaved changes: Rust waits for its answer (bounded, `quitsave::HOLD_WAIT`). */
export const quitHold = (): Promise<void> => invoke<void>('app_quit_hold');
/** The user kept the unsaved changes: the quit (or this window's close) is called off. */
export const quitCancel = (): Promise<void> => invoke<void>('app_quit_cancel');

/** Subscribes to `open-data-changed` (the background check of the open data package is done). */
export async function onOpenDataChanged(cb: (available: boolean) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<boolean>('open-data-changed', (e) => cb(e.payload));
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
