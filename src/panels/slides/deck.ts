/**
 * Slide decks (PLAN §5.9): pure model and automatic builders, no React, no IPC.
 *
 * Sources become decks:
 * - a passage or section: title slide, one slide per verse, long verses split at sentence
 *   boundaries, optional outline slides from the edition's section headings;
 * - several passages: one title slide, then the verses of each passage;
 * - an outline (typed text): `#` title, `##`/numbered headings become outline slides, plain lines
 *   become point slides, lines that are Bible references become verse slides;
 * - a word study: the original word large, transliteration, Strong number, meaning;
 * - a work quote: stored only as a reference (work, block, char range); its text is fetched by
 *   Rust through the export guard (`slides_quotes`) and never saved.
 */
import { canonId, chapterVerse, formatReference, fromCanonId, parsePolishReferences, parseQuery, parseReferences, type DisplayLang, type Lang, type Ref } from '../../core/bibleref';
import type { ExportSource, SlidesGrant } from '../../ipc/api';
import { isThemeId, type ThemeId } from './themes';

export type SlideKind = 'title' | 'verse' | 'quote' | 'outline' | 'word' | 'blank' | 'compare' | 'section' | 'closing';
export const SLIDE_KINDS: readonly SlideKind[] = ['title', 'verse', 'quote', 'outline', 'word', 'blank', 'compare', 'section', 'closing'];
export type SlideStyle = 'paper' | 'ink' | 'ultramarine' | 'carmine';
export type SlideFormat = '16:9' | '4:3';

export const SLIDE_STYLES: readonly SlideStyle[] = ['paper', 'ink', 'ultramarine', 'carmine'];
export const SLIDE_FORMATS: readonly SlideFormat[] = ['16:9', '4:3'];

/** A verse longer than this (characters) is split into several slides. */
export const MAX_SLIDE_CHARS = 280;
/** Most slides of a deck: Rust saves and exports no more (`commands::slides::MAX_SLIDES`). */
export const MAX_SLIDES = 500;
/** From this many slides on the list shows how many are left. */
export const SLIDES_NEAR_LIMIT = 450;

/** The slides of a deck within `MAX_SLIDES` (later ones are cut off); `cut` says whether any were. */
export function capSlides<T>(slides: readonly T[]): { slides: T[]; cut: boolean } {
  return slides.length > MAX_SLIDES ? { slides: slides.slice(0, MAX_SLIDES), cut: true } : { slides: [...slides], cut: false };
}
/** A word-study meaning is cut to this length at a sentence or word boundary. */
export const MAX_MEANING_CHARS = 260;

interface SlideBase {
  id: string;
  /** Speaker notes, shown only in the presenter view. */
  notes: string;
}

export interface TitleSlide extends SlideBase {
  kind: 'title';
  title: string;
  subtitle: string;
}

export interface VerseSource {
  version: string;
  canonIds: number[];
  /** Local position in the edition (needed to fetch protected text again after loading). */
  book: number;
  chapter: number;
  verse: number;
}

export interface VerseSlide extends SlideBase {
  kind: 'verse';
  text: string;
  /** Short reference of this slide, e.g. „Röm 8,28“. */
  reference: string;
  edition: string;
  /** Verse number shown in the margin („28“, or „8,28“ across chapters). */
  verseLabel: string;
  source: VerseSource;
  /** Part of a split verse (1-based index), null if the verse fits on one slide. */
  part: { index: number; count: number } | null;
  /** Protected edition (backend flag): text is never saved, only the reference. */
  protected: boolean;
  /** Quiet reading slide: the reference goes to the footer instead of below the text. */
  quiet?: boolean;
  /** Character limit the verse was split with (default `MAX_SLIDE_CHARS`). */
  splitAt?: number;
}

export interface WorkQuoteRef {
  workId: number;
  blockId: number;
  start: number | null;
  end: number | null;
}

export interface QuoteSlide extends SlideBase {
  kind: 'quote';
  /** Resolved through the export guard; empty until resolved, never saved. */
  text: string;
  author: string;
  work: string;
  quote: WorkQuoteRef;
}

export interface OutlineSlide extends SlideBase {
  kind: 'outline';
  title: string;
  items: string[];
  /** Highlighted item (current section), null for the overview. */
  active: number | null;
  /** Numbered list (default) or bullets. */
  numbered?: boolean;
}

export interface WordSlide extends SlideBase {
  kind: 'word';
  lemma: string;
  hebrew: boolean;
  translit: string;
  /** Strong label, e.g. „G26“. */
  strong: string;
  gloss: string;
  meaning: string;
  /** Passage the word was chosen from (may be empty). */
  reference: string;
}

export interface BlankSlide extends SlideBase {
  kind: 'blank';
}

/** One edition of a comparison slide. */
export interface CompareColumn {
  version: string;
  /** Display name of the edition. */
  edition: string;
  /** Empty for a protected edition until resolved; never saved for those. */
  text: string;
  protected: boolean;
  source: VerseSource;
}

/** The same verse in two or three editions side by side. */
export interface CompareSlide extends SlideBase {
  kind: 'compare';
  reference: string;
  columns: CompareColumn[];
}

/** Section divider without image: number, heading, optional short paragraph. */
export interface SectionSlide extends SlideBase {
  kind: 'section';
  number: string;
  title: string;
  subtitle: string;
}

/** Closing slide: title, a few lines (references to read again) and an optional QR code. */
export interface ClosingSlide extends SlideBase {
  kind: 'closing';
  title: string;
  /** Lines separated by „\n“. */
  subtitle: string;
  /** Link shown as QR code (http/https), empty for none. */
  url: string;
}

export type Slide =
  | TitleSlide
  | VerseSlide
  | QuoteSlide
  | OutlineSlide
  | WordSlide
  | BlankSlide
  | CompareSlide
  | SectionSlide
  | ClosingSlide;

export interface Deck {
  version: 1;
  id: string;
  title: string;
  /** Colourway of the Socinus theme. */
  style: SlideStyle;
  /** Design of the deck; missing in older decks (= `socinus`). */
  theme?: ThemeId;
  format: SlideFormat;
  slides: Slide[];
  createdAt: number;
  updatedAt: number;
}

/** Id generator; injected so builders stay deterministic in tests. */
export type NewId = () => string;

let counter = 0;
/** Default id generator: time + counter + random, unique within a session. */
export const randomId: NewId = () => {
  counter = (counter + 1) % 1_000_000;
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
};

/** Deck ids are stored as file names: a–z, 0–9 and hyphen (checked again in Rust). */
export function newDeckId(): string {
  return `deck-${randomId()}`;
}

export function newDeck(title: string, slides: Slide[], now: number, id: string = newDeckId()): Deck {
  return { version: 1, id, title, style: 'paper', theme: 'socinus', format: '16:9', slides, createdAt: now, updatedAt: now };
}

// -------------------------------------------------------------------------------------------------
// Splitting long verses
// -------------------------------------------------------------------------------------------------

/** Sentence-like pieces: up to and including . ! ? ; : (with closing quotes) followed by space. */
function pieces(text: string, pattern: RegExp): string[] {
  const out: string[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const end = (m.index ?? 0) + m[0].length;
    out.push(text.slice(last, end).trim());
    last = end;
  }
  const rest = text.slice(last).trim();
  if (rest) out.push(rest);
  return out.filter((p) => p.length > 0);
}

const SENTENCE_END = /[.!?;:][»«“”"'’)\]]*\s+/gu;
const CLAUSE_END = /[,–—][»«“”"'’)\]]*\s+/gu;

/** Packs pieces greedily into chunks of at most `max` characters. */
function pack(parts: string[], max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (!cur) cur = p;
    else if (cur.length + 1 + p.length <= max) cur = `${cur} ${p}`;
    else {
      out.push(cur);
      cur = p;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Splits text for slides: whole if it fits, otherwise at sentence boundaries, then clause
 * boundaries (comma, dash), finally between words. Chunks are balanced: a verse of 300 characters
 * becomes two halves rather than 280 + 20.
 */
export function splitLongText(text: string, max: number = MAX_SLIDE_CHARS): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const count = Math.ceil(clean.length / max);
  const target = Math.min(max, Math.ceil(clean.length / count) + 24);
  const split = (s: string, limit: number): string[] => {
    if (s.length <= limit) return [s];
    for (const pattern of [SENTENCE_END, CLAUSE_END]) {
      const parts = pieces(s, pattern);
      if (parts.length > 1 && parts.every((p) => p.length <= limit)) return pack(parts, limit);
      if (parts.length > 1) return pack(parts.flatMap((p) => split(p, limit)), limit);
    }
    return pack(s.split(' '), limit);
  };
  const chunks = split(clean, target);
  // Balancing may leave a short tail; repack with the hard limit if that saves a slide.
  const hard = split(clean, max);
  return hard.length < chunks.length ? hard : chunks;
}

// -------------------------------------------------------------------------------------------------
// Passages
// -------------------------------------------------------------------------------------------------

/** A passage request as typed: book, first and last chapter/verse in the edition's numbering. */
export interface PassageRange {
  book: number;
  chapterFrom: number;
  verseFrom: number;
  chapterTo: number;
  /** 999 = to the end of the chapter. */
  verseTo: number;
}

const CHAPTER_END = 999;

/** The passage request of a canon id range (a whole chapter may end in verse 0). */
export function rangeFromCanon(from: number, to: number): PassageRange {
  const a = fromCanonId(from);
  const b = fromCanonId(to);
  return {
    book: a.book,
    chapterFrom: a.chapter,
    verseFrom: Math.max(1, a.verse),
    chapterTo: b.book === a.book ? b.chapter : a.chapter,
    verseTo: b.book === a.book ? (b.verse === 0 ? CHAPTER_END : b.verse) : CHAPTER_END,
  };
}

/**
 * Parses „Röm 8,28–39“, „Joh 3“, „Röm 8,28–9,5“ or several passages separated by „;“. Tolerant
 * input („joh 3 16“, English names) falls back to the query parser.
 */
export function parsePassages(input: string, lang: DisplayLang, uiLang: string): PassageRange[] {
  return typedRefs(input, lang, uiLang).map((r) => rangeFromCanon(r.canonFrom, r.canonTo));
}

/** Like `parsePassages`, as canon ID ranges (whole chapters end in verse 999). */
export function parseCanonRanges(input: string, lang: DisplayLang, uiLang: string): { from: number; to: number }[] {
  return typedRefs(input, lang, uiLang).map((r) => ({ from: r.canonFrom, to: r.canonTo % 1000 === 0 ? r.canonTo + CHAPTER_END : r.canonTo }));
}

/** The German/English alias table the parsers read a reference language with (Polish forms: `parsePolishReferences`). */
function parserLang(lang: DisplayLang): Lang {
  return lang === 'en' ? 'en' : 'de'; // parsed back: the alias tables are German and English only
}

/**
 * The passages of a typed input, read in the table of the edition's reference language `lang`.
 * Polish short forms („J 3,16“, „Rz 8“, „So 2“ = Zephaniah) are not in the German/English tables:
 * - Polish UI: the Polish reading first (all parts or nothing, no ambiguous part), then the tables.
 * - German/English UI: the tables decide. The Polish reading is only a last resort when they find
 *   nothing at all, so it never replaces or extends a German/English result („Joh 3,16; So 2“ is
 *   John 3:16 only — „So“ is no German or English book).
 */
function typedRefs(input: string, refLang: DisplayLang, uiLang: string): Ref[] {
  const text = input.trim();
  if (!text) return [];
  if (uiLang === 'pl') {
    const pl = parsePolishReferences(text);
    if (pl.length > 0) return pl;
  }
  const lang = parserLang(refLang);
  const refs = parseReferences(text, { lang }).filter((r) => r.confidence >= 0.5);
  if (refs.length > 0) return refs;
  const single = parseQuery(text, lang, { checkChapterCount: false });
  if (single) return [single];
  return uiLang === 'pl' ? [] : parsePolishReferences(text);
}

/** Chapters a range needs to load (at most 30). */
export function chaptersOf(range: PassageRange): number[] {
  const out: number[] = [];
  for (let c = range.chapterFrom; c <= range.chapterTo && out.length < 30; c++) out.push(c);
  return out;
}

export interface PassageVerse {
  chapter: number;
  verse: number;
  canonId: number;
  text: string;
}

/** Keeps the verses of a range (local numbering), in reading order, without empty verses. */
export function versesInRange<V extends PassageVerse>(verses: readonly V[], range: PassageRange): V[] {
  const key = (c: number, v: number) => c * 1000 + v;
  const lo = key(range.chapterFrom, range.verseFrom);
  const hi = key(range.chapterTo, range.verseTo);
  return verses
    .filter((v) => v.verse > 0 && v.text.trim() !== '' && key(v.chapter, v.verse) >= lo && key(v.chapter, v.verse) <= hi)
    .sort((a, b) => key(a.chapter, a.verse) - key(b.chapter, b.verse));
}

/** Formats a local range as reference („Römer 8,28-39“ long, „Rö 8,28“ short). */
export function formatRange(range: PassageRange, lang: DisplayLang, style: 'short' | 'long'): string {
  const from = canonId({ book: range.book, chapter: range.chapterFrom, verse: range.verseFrom === 1 && range.verseTo === CHAPTER_END ? 0 : range.verseFrom });
  const to = canonId({ book: range.book, chapter: range.chapterTo, verse: range.verseTo });
  return formatReference(from, to, lang, style).replace(/(\d)-(\d)/g, '$1–$2');
}

export interface PassageHeading {
  chapter: number;
  verse: number;
  level: number;
  text: string;
}

export interface PassageInput {
  range: PassageRange;
  /** Reference language of the edition (`refLang`). */
  lang: DisplayLang;
  version: string;
  /** Display name of the edition („Lutherbibel 1912“). */
  edition: string;
  protected: boolean;
  /** Verses of the range (see `versesInRange`). */
  verses: PassageVerse[];
  /** Section headings of the edition inside the range (level 1 only become outline slides). */
  headings?: PassageHeading[];
  /** Split verses longer than this (theme dependent, default `MAX_SLIDE_CHARS`). */
  maxChars?: number;
  /** Quiet reading slides (reference in the footer). */
  quiet?: boolean;
}

/** Slides of one verse (several if it is long). */
function slidesOfVerse(p: PassageInput, v: PassageVerse, newId: NewId): VerseSlide[] {
  const multiChapter = p.range.chapterFrom !== p.range.chapterTo;
  const max = p.maxChars ?? MAX_SLIDE_CHARS;
  const parts = splitLongText(v.text, max);
  const reference = formatRange(
    { book: p.range.book, chapterFrom: v.chapter, verseFrom: v.verse, chapterTo: v.chapter, verseTo: v.verse },
    p.lang,
    'short',
  );
  return parts.map((text, i) => ({
    id: newId(),
    kind: 'verse',
    notes: '',
    text,
    reference,
    edition: p.edition,
    verseLabel: multiChapter ? chapterVerse(v.chapter, v.verse, p.lang) : String(v.verse),
    source: { version: p.version, canonIds: [v.canonId], book: p.range.book, chapter: v.chapter, verse: v.verse },
    part: parts.length > 1 ? { index: i + 1, count: parts.length } : null,
    protected: p.protected,
    ...(p.quiet ? { quiet: true } : {}),
    ...(max !== MAX_SLIDE_CHARS ? { splitAt: max } : {}),
  }));
}

/** Verse slides of a passage, long verses split. */
export function verseSlides(p: PassageInput, newId: NewId = randomId): VerseSlide[] {
  return p.verses.flatMap((v) => slidesOfVerse(p, v, newId));
}

/** Level-1 headings of the passage that start at or after its first verse. */
function sectionHeadings(p: PassageInput): PassageHeading[] {
  const first = p.verses[0];
  if (!first || !p.headings) return [];
  const key = (c: number, v: number) => c * 1000 + v;
  const start = key(first.chapter, first.verse);
  const seen = new Set<string>();
  return p.headings.filter((h) => {
    const k = `${h.chapter}:${h.verse}`;
    if (h.level !== 1 || key(h.chapter, h.verse) < start || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * A deck from one passage: title slide, then the verses. With two or more section headings in the
 * range, an outline overview follows the title and each section opens with its outline slide.
 */
export function slidesFromPassage(p: PassageInput, labels: { outline: string }, newId: NewId = randomId): Slide[] {
  const title: TitleSlide = { id: newId(), kind: 'title', notes: '', title: formatRange(p.range, p.lang, 'long'), subtitle: p.edition };
  const headings = sectionHeadings(p);
  if (headings.length < 2) return [title, ...verseSlides(p, newId)];
  const items = headings.map((h) => h.text);
  const out: Slide[] = [title, { id: newId(), kind: 'outline', notes: '', title: labels.outline, items, active: null }];
  let next = 0;
  for (const v of p.verses) {
    const h = headings[next];
    if (h && h.chapter === v.chapter && h.verse === v.verse) {
      out.push({ id: newId(), kind: 'outline', notes: '', title: labels.outline, items, active: next });
      next++;
    }
    out.push(...slidesOfVerse(p, v, newId));
  }
  return out;
}

/** A deck from several passages: one title slide naming them all, then each passage's verses. */
export function slidesFromPassages(passages: PassageInput[], labels: { outline: string }, newId: NewId = randomId): Slide[] {
  const first = passages[0];
  if (!first) return [];
  if (passages.length === 1) return slidesFromPassage(first, labels, newId);
  const editions = [...new Set(passages.map((p) => p.edition))];
  const title: TitleSlide = {
    id: newId(),
    kind: 'title',
    notes: '',
    title: passages.map((p) => formatRange(p.range, p.lang, 'short')).join(' · '),
    subtitle: editions.join(' · '),
  };
  return [title, ...passages.flatMap((p) => verseSlides(p, newId))];
}

// -------------------------------------------------------------------------------------------------
// Outline (typed text)
// -------------------------------------------------------------------------------------------------

export type OutlineEntry = { kind: 'point'; text: string } | { kind: 'passage'; query: string };

export interface OutlineSection {
  heading: string;
  entries: OutlineEntry[];
}

export interface OutlineDoc {
  title: string;
  sections: OutlineSection[];
}

const HEADING = /^(#{2,3})\s+(.+)$/;
const NUMBERED = /^(?:\d+|[IVX]+)[.)]\s+(.+)$/;
const BULLET = /^[-*•]\s+(.+)$/;

/**
 * Reads an outline: `# Title`, `## Heading` (or „1. Heading“), `- point` or plain lines, and lines
 * that are a Bible reference as a whole („Röm 8,28–39“). Entries before the first heading form a
 * section without heading.
 */
export function parseOutline(text: string, lang: DisplayLang): OutlineDoc {
  const doc: OutlineDoc = { title: '', sections: [] };
  let current: OutlineSection | null = null;
  const section = (heading: string): OutlineSection => {
    const s: OutlineSection = { heading, entries: [] };
    doc.sections.push(s);
    return s;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#\s+/.test(line)) {
      doc.title = line.replace(/^#\s+/, '').trim();
      continue;
    }
    // „1. Kor 13,4“ is a reference, not a numbered heading.
    const heading = HEADING.exec(line) ?? (isReferenceLine(line, lang) ? null : NUMBERED.exec(line));
    if (heading) {
      current = section((heading[2] ?? heading[1] ?? '').trim());
      continue;
    }
    const body = (BULLET.exec(line)?.[1] ?? line).trim();
    const target = current ?? (current = section(''));
    const isRef = isReferenceLine(body, lang);
    target.entries.push(isRef ? { kind: 'passage', query: body } : { kind: 'point', text: body });
  }
  return doc;
}

/** Is the whole line one or more Bible references („Röm 8,28–39“, „Joh 3,16; Röm 5,8“)? */
export function isReferenceLine(line: string, refLang: DisplayLang): boolean {
  if (parseQuery(line, refLang, { checkChapterCount: false }) !== null) return true;
  // Polish forms („J 3,16; Rz 8“): every part a reference, or none.
  if (refLang === 'pl' && parsePolishReferences(line).length > 0) return true;
  const refs = parseReferences(line, { lang: parserLang(refLang) }).filter((r) => r.confidence >= 0.5);
  if (refs.length === 0) return false;
  let rest = line;
  for (const r of [...refs].sort((a, b) => b.start - a.start)) rest = rest.slice(0, r.start) + rest.slice(r.end);
  return /^[\s;,.]*$/.test(rest);
}

/** Passage queries of an outline, to be loaded before `slidesFromOutline`. */
export function outlineQueries(doc: OutlineDoc): string[] {
  return [...new Set(doc.sections.flatMap((s) => s.entries.flatMap((e) => (e.kind === 'passage' ? [e.query] : []))))];
}

/**
 * Slides of an outline: title, overview of the headings, then per section its outline slide (the
 * heading highlighted), point slides and verse slides of loaded passages (`passages` by query;
 * missing ones become point slides showing the reference).
 */
export function slidesFromOutline(
  doc: OutlineDoc,
  passages: ReadonlyMap<string, PassageInput[]>,
  labels: { outline: string },
  newId: NewId = randomId,
): Slide[] {
  const out: Slide[] = [];
  const headings = doc.sections.map((s) => s.heading).filter((h) => h !== '');
  const title = doc.title || headings[0] || '';
  if (title) out.push({ id: newId(), kind: 'title', notes: '', title, subtitle: '' });
  if (headings.length >= 2) out.push({ id: newId(), kind: 'outline', notes: '', title: labels.outline, items: headings, active: null });
  for (const s of doc.sections) {
    const index = headings.indexOf(s.heading);
    if (s.heading && headings.length >= 2) {
      out.push({ id: newId(), kind: 'outline', notes: '', title: labels.outline, items: headings, active: index });
    } else if (s.heading && s.heading !== title) {
      out.push({ id: newId(), kind: 'title', notes: '', title: s.heading, subtitle: '' });
    }
    for (const e of s.entries) {
      if (e.kind === 'point') {
        out.push({ id: newId(), kind: 'title', notes: '', title: e.text, subtitle: s.heading });
        continue;
      }
      const loaded = passages.get(e.query);
      if (loaded && loaded.length > 0) out.push(...loaded.flatMap((p) => verseSlides(p, newId)));
      else out.push({ id: newId(), kind: 'title', notes: '', title: e.query, subtitle: s.heading });
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Word study and work quotes
// -------------------------------------------------------------------------------------------------

export interface WordInput {
  testament: 'OT' | 'NT';
  number: number;
  lemma: string;
  translit: string;
  gloss: string;
  /** Lexicon definition (may contain <b>, <i>, <br>). */
  definition: string;
  reference: string;
}

/** Plain text of a lexicon definition, cut at a sentence or word boundary. */
export function plainMeaning(html: string, max: number = MAX_MEANING_CHARS): string {
  const text = html
    .replace(/<br\s*\/?>|<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const period = cut.lastIndexOf('. ');
  if (period > max * 0.5) return cut.slice(0, period + 1);
  const clause = cut.lastIndexOf('; ');
  if (clause > max * 0.5) return `${cut.slice(0, clause)} …`;
  const word = cut.lastIndexOf(' ');
  return `${cut.slice(0, word > 0 ? word : max).replace(/[,;:]$/, '')} …`;
}

export function wordSlide(w: WordInput, newId: NewId = randomId): WordSlide {
  return {
    id: newId(),
    kind: 'word',
    notes: '',
    lemma: w.lemma,
    hebrew: w.testament === 'OT',
    translit: w.translit,
    strong: `${w.testament === 'OT' ? 'H' : 'G'}${w.number}`,
    gloss: w.gloss,
    meaning: plainMeaning(w.definition),
    reference: w.reference,
  };
}

export function quoteSlide(ref: WorkQuoteRef, author: string, work: string, newId: NewId = randomId): QuoteSlide {
  return { id: newId(), kind: 'quote', notes: '', text: '', author, work, quote: ref };
}

export function blankSlide(newId: NewId = randomId): BlankSlide {
  return { id: newId(), kind: 'blank', notes: '' };
}

export function titleSlide(title: string, subtitle: string, newId: NewId = randomId): TitleSlide {
  return { id: newId(), kind: 'title', notes: '', title, subtitle };
}

export function sectionSlide(number: string, title: string, subtitle = '', newId: NewId = randomId): SectionSlide {
  return { id: newId(), kind: 'section', notes: '', number, title, subtitle };
}

export function closingSlide(title: string, subtitle = '', url = '', newId: NewId = randomId): ClosingSlide {
  return { id: newId(), kind: 'closing', notes: '', title, subtitle, url: safeUrl(url) };
}

// -------------------------------------------------------------------------------------------------
// Editing
// -------------------------------------------------------------------------------------------------

/** Moves the slide at `from` so that it ends up at index `to`. */
export function moveSlide<T>(slides: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= slides.length) return [...slides];
  const out = [...slides];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, item as T);
  return out;
}

export function removeSlide<T>(slides: readonly T[], index: number): T[] {
  return slides.filter((_, i) => i !== index);
}

/** Inserts a copy (new id) right after the slide. */
export function duplicateSlide(slides: readonly Slide[], index: number, newId: NewId = randomId): Slide[] {
  const s = slides[index];
  if (!s) return [...slides];
  const copy = structuredClone(s);
  copy.id = newId();
  return [...slides.slice(0, index + 1), copy, ...slides.slice(index + 1)];
}

/** Applies a partial update to the slide with `id` (kind is kept). */
export function updateSlide(slides: readonly Slide[], id: string, patch: Partial<Slide>): Slide[] {
  return slides.map((s) => (s.id === id ? ({ ...s, ...patch, kind: s.kind, id: s.id } as Slide) : s));
}

/** Can the text of this slide be edited? Protected verse text and work quotes cannot. */
export function textEditable(s: Slide): boolean {
  if (s.kind === 'quote') return false;
  if (s.kind === 'verse') return !s.protected;
  if (s.kind === 'compare') return s.columns.every((c) => !c.protected);
  return s.kind !== 'blank';
}

/**
 * Re-splits verse slides for another character limit (a theme with larger type needs shorter
 * slides). Consecutive parts of one verse are joined first; slides whose text is not loaded yet
 * (protected, unresolved) stay as they are. Notes of joined parts are kept, once each.
 */
export function resplitVerses(slides: readonly Slide[], max: number, newId: NewId = randomId): Slide[] {
  const out: Slide[] = [];
  let i = 0;
  while (i < slides.length) {
    const s = slides[i] as Slide;
    if (s.kind !== 'verse' || !s.text) {
      out.push(s);
      i++;
      continue;
    }
    const group: VerseSlide[] = [s];
    const key = (v: VerseSlide) => `${v.source.version}:${v.source.canonIds.join(',')}`;
    while (s.part && i + group.length < slides.length) {
      const next = slides[i + group.length] as Slide;
      if (next.kind !== 'verse' || !next.part || key(next) !== key(s) || next.part.index !== group.length + 1 || !next.text) break;
      group.push(next);
    }
    const full = group.map((g) => g.text).join(' ');
    const current = s.splitAt ?? MAX_SLIDE_CHARS;
    const parts = splitLongText(full, max);
    if (current === max || (group.length === 1 && !s.part && parts.length <= 1)) {
      out.push(...group);
      i += group.length;
      continue;
    }
    const notes = [...new Set(group.map((g) => g.notes).filter(Boolean))].join('\n');
    parts.forEach((text, k) =>
      out.push({
        ...s,
        id: k === 0 ? s.id : newId(),
        text,
        notes: k === 0 ? notes : '',
        part: parts.length > 1 ? { index: k + 1, count: parts.length } : null,
        splitAt: max,
      }),
    );
    i += group.length;
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Export guard and storage
// -------------------------------------------------------------------------------------------------

export type { ExportSource, SlidesGrant };

/** The protected sources of a deck that need the export guard: protected verses and quotes. */
export function exportSources(slides: readonly Slide[]): ExportSource[] {
  const bible = new Map<string, number[]>();
  const out: ExportSource[] = [];
  const addBible = (src: VerseSource) => {
    const ids = bible.get(src.version) ?? [];
    for (const id of src.canonIds) if (!ids.includes(id)) ids.push(id);
    bible.set(src.version, ids);
  };
  for (const s of slides) {
    if (s.kind === 'verse' && s.protected) {
      addBible(s.source);
    } else if (s.kind === 'compare') {
      for (const c of s.columns) if (c.protected) addBible(c.source);
    } else if (s.kind === 'quote') {
      const range: [number, number] | null = s.quote.start !== null && s.quote.end !== null ? [s.quote.start, s.quote.end] : null;
      out.push({ type: 'work', work_id: s.quote.workId, blocks: [[s.quote.blockId, range]] });
    }
  }
  for (const [version, canon_ids] of bible) out.unshift({ type: 'bible', version, canon_ids });
  return out;
}

/**
 * Keeps the slides the guard granted; unprotected slides always stay. A comparison loses the
 * protected columns that were not granted and is dropped only if no column is left. A quote slide
 * carries exactly the text the guard granted for it (`grant.quotes`, one entry per quote slide in
 * deck order, as `exportSources` asks): a range the rule shortened (section, action or work limit)
 * is exported shortened, a refused one not at all. A granted quote without any source line gets
 * the guard's citation of its section, so every quote stays cited.
 */
export function applyGrant(slides: readonly Slide[], grant: SlidesGrant): Slide[] {
  const verses = new Map<string, Set<number>>();
  const cites = new Map<string, string>();
  for (const src of grant.sources) {
    if (src.type === 'bible') verses.set(src.version, new Set([...(verses.get(src.version) ?? []), ...src.canon_ids]));
  }
  for (const c of grant.citations) if (c.type === 'work') for (const b of c.blockIds) cites.set(`${c.workId}:${b}`, c.citation);
  const granted = (src: VerseSource) => src.canonIds.every((id) => verses.get(src.version)?.has(id));
  const out: Slide[] = [];
  let quote = 0;
  for (const s of slides) {
    if (s.kind === 'verse' && s.protected) {
      if (granted(s.source)) out.push(s);
    } else if (s.kind === 'quote') {
      const text = grant.quotes[quote++]?.text;
      if (!text) continue;
      const cite = cites.get(`${s.quote.workId}:${s.quote.blockId}`);
      out.push({ ...s, text, ...(!s.author.trim() && !s.work.trim() && cite ? { work: cite } : {}) });
    } else if (s.kind === 'compare') {
      const columns = s.columns.filter((c) => !c.protected || granted(c.source));
      if (columns.length > 0) out.push(columns.length === s.columns.length ? s : { ...s, columns });
    } else {
      out.push(s);
    }
  }
  return out;
}

/** The deck as stored: protected text removed (Rust strips it again in `slides_save`). */
export function deckForStorage(deck: Deck): Deck {
  return {
    ...deck,
    slides: deck.slides.map((s) => {
      if (s.kind === 'quote' || (s.kind === 'verse' && s.protected)) {
        const { text: _text, ...rest } = s;
        return rest as Slide;
      }
      if (s.kind === 'compare' && s.columns.some((c) => c.protected)) {
        return { ...s, columns: s.columns.map((c) => (c.protected ? (({ text: _t, ...rest }) => rest as CompareColumn)(c) : c)) };
      }
      return s;
    }),
  };
}

/** Slides whose text must be fetched again after loading. */
export function needsText(s: Slide): boolean {
  if (s.kind === 'compare') return s.columns.some((c) => c.protected && !c.text);
  return (s.kind === 'quote' || (s.kind === 'verse' && s.protected)) && !s.text;
}

/** Restores the text of a stored verse slide from the full verse text (same split as when built). */
export function verseTextForPart(fullText: string, part: VerseSlide['part'], max: number = MAX_SLIDE_CHARS): string {
  const parts = splitLongText(fullText, max);
  return part ? (parts[part.index - 1] ?? '') : parts.join(' ');
}

/** Checks the shape of a loaded deck; fills defaults for missing fields. Returns null if unusable. */
export function parseDeck(value: unknown): Deck | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.slides) || typeof v.id !== 'string') return null;
  const kinds: readonly string[] = SLIDE_KINDS;
  const slides = v.slides.filter(
    (s): s is Slide => typeof s === 'object' && s !== null && kinds.includes(String((s as { kind?: unknown }).kind)) && typeof (s as { id?: unknown }).id === 'string',
  );
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  for (const s of slides) {
    s.notes = typeof s.notes === 'string' ? s.notes : '';
    if ((s.kind === 'quote' || s.kind === 'verse') && typeof s.text !== 'string') s.text = '';
    if (s.kind === 'compare') {
      s.reference = str(s.reference);
      s.columns = (Array.isArray(s.columns) ? s.columns : [])
        .filter((c): c is CompareColumn => typeof c === 'object' && c !== null && typeof (c as CompareColumn).version === 'string' && typeof (c as CompareColumn).source === 'object')
        .slice(0, 3)
        .map((c) => ({ ...c, text: str(c.text), edition: str(c.edition), protected: c.protected === true }));
    }
    if (s.kind === 'section') {
      s.number = str(s.number);
      s.title = str(s.title);
      s.subtitle = str(s.subtitle);
    }
    if (s.kind === 'closing') {
      s.title = str(s.title);
      s.subtitle = str(s.subtitle);
      s.url = safeUrl(str(s.url));
    }
  }
  return {
    version: 1,
    id: v.id,
    title: typeof v.title === 'string' ? v.title : '',
    style: SLIDE_STYLES.includes(v.style as SlideStyle) ? (v.style as SlideStyle) : 'paper',
    theme: isThemeId(v.theme) ? v.theme : 'socinus',
    format: SLIDE_FORMATS.includes(v.format as SlideFormat) ? (v.format as SlideFormat) : '16:9',
    slides,
    createdAt: typeof v.createdAt === 'number' ? v.createdAt : 0,
    updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
  };
}

/** Only http(s) links of reasonable length become QR codes. */
export function safeUrl(url: string): string {
  const u = url.trim();
  return /^https?:\/\/[^\s]{1,200}$/i.test(u) ? u : '';
}
