/**
 * Copy with citation (L17) and footnote-ready copy (N32) for the three kinds of source:
 *
 * - Bible verses: free editions straight from the reader's text; the Racovian NT through the guard
 *   (`shareProtected`);
 * - work quotes: always through the guard (`citeApi.workQuote`, export kind Copy, ≤ 1,200 chars);
 * - lexicon entries (free).
 *
 * Each loader yields a `Quotable` (source, text, language); `copyQuotable` formats it in the
 * chosen style and format (`core/cite`) and writes all clipboard flavours from Rust.
 */
import { api, citeApi, type LexiconEntry, type VersionInfo } from '../../ipc/api';
import { cite, citeLangOf, type CiteLang, type CiteSource, type CiteStyleId } from '../../core/cite/styles';
import { renderCopy, type CopyFormat } from '../../core/cite/formats';
import { bibEntry } from '../../core/cite/bib';
import { bibKey } from '../../core/cite/styles';
import { definitionRuns } from '../../panels/lexicon/lexiconMarkup';
import { nextFootnoteNumber, useCiteSettings } from './settings';
import type { UiLang } from '../i18n';

export interface Quotable {
  source: CiteSource;
  text: string;
  /** Quotation marks around the text (quotes yes, lexicon entries no). */
  quoted: boolean;
  /** Language of the text (for the `auto` citation language). */
  textLang: string;
  /** The guard shortened the text. */
  truncated: boolean;
}

/** Citation language from the settings: `auto` follows the text. */
export function citeLangFor(textLang: string): CiteLang {
  const setting = useCiteSettings.getState().citeLang;
  return setting === 'auto' ? citeLangOf(textLang) : setting;
}

export interface CopyResult {
  flavours: string[];
  truncated: boolean;
}

/** Formats a quotable in a format (default style from the settings) and puts it on the clipboard. */
export async function copyQuotable(q: Quotable, format: CopyFormat, style?: CiteStyleId): Promise<CopyResult> {
  const lang = citeLangFor(q.textLang);
  const citation = cite(q.source, style ?? useCiteSettings.getState().style, lang);
  const n = format === 'markdown' || format === 'word' ? nextFootnoteNumber() : undefined;
  const data = renderCopy(format, { text: q.text, quoted: q.quoted, citation, source: q.source, n });
  const flavours = await citeApi.clipboardWrite(data);
  return { flavours, truncated: q.truncated };
}

/** Saves the `.bib` entry of a source; resolves to the path or `null` if cancelled. */
export async function saveBib(q: Quotable): Promise<string | null> {
  const lang = citeLangFor(q.textLang);
  const entry = bibEntry(q.source, lang);
  const key = /^@\w+\{([^,]+),/.exec(entry)?.[1] ?? bibKey('source');
  return citeApi.saveFile('bib', key, entry);
}

// --- Loaders --------------------------------------------------------------------------------

let versions: Promise<VersionInfo[]> | null = null;
/** Edition titles and languages (loaded once). */
async function editionOf(code: string): Promise<{ title: string; lang: string }> {
  versions ??= api.listVersions().catch(() => [] as VersionInfo[]);
  const v = (await versions).find((x) => x.code === code);
  return { title: v?.title ?? code, lang: v?.lang ?? 'en' };
}

export interface VerseSelection {
  /** Verse texts in order (free editions) – ignored for protected editions. */
  verses: readonly { verse: number; canonIds: readonly number[]; text: string }[];
  book: number;
  chapter: number;
  version: string;
  protectedEdition: boolean;
}

/** Selected verses of one edition; the Racovian NT goes through the export guard first. */
export async function verseQuotable(sel: VerseSelection): Promise<Quotable> {
  const ids = sel.verses.flatMap((v) => v.canonIds);
  const canonFrom = Math.min(...ids);
  const canonTo = Math.max(...ids);
  const edition = await editionOf(sel.version);
  let text: string;
  let truncated = false;
  if (sel.protectedEdition) {
    const shared = await api.shareProtected({ kind: 'rnt', book: sel.book, chapter: sel.chapter, verses: sel.verses.map((v) => v.verse) });
    text = shared.verses.map((v) => v.text).join(' ');
    truncated = shared.truncated;
  } else {
    text = sel.verses.map((v) => v.text).join(' ');
  }
  return {
    source: { type: 'verse', canonFrom, canonTo, edition: { code: sel.version, title: edition.title, lang: edition.lang } },
    text,
    quoted: true,
    textLang: edition.lang,
    truncated,
  };
}

/** One block of a work (or a range of it), granted by the guard. */
export async function workQuotable(workId: number, blockId: number, start?: number, end?: number): Promise<Quotable> {
  const q = await citeApi.workQuote(workId, blockId, start, end);
  return {
    source: {
      type: 'work',
      slug: q.work.slug,
      lang: q.work.lang,
      title: q.work.title,
      author: q.work.author,
      section: q.section.title,
      yearOrig: q.work.yearOrig,
      revision: q.work.sourceCommit,
    },
    text: q.text,
    quoted: true,
    textLang: q.work.lang,
    truncated: q.truncated,
  };
}

/** A lexicon entry: lemma line, gloss and the definition as plain text. */
export function lexiconQuotable(entry: LexiconEntry, uiLang: UiLang): Quotable {
  const label = `${entry.testament === 'NT' ? 'G' : 'H'}${entry.number}`;
  const head = `${entry.lemma ?? label}${entry.translit ? ` (${entry.translit})` : ''}, ${label}`;
  const gloss = entry.gloss?.text.trim();
  const def = entry.def ? definitionRuns(entry.def.text, entry.testament).map((r) => r.text).join('').replace(/\s+/g, ' ').trim() : '';
  const text = [gloss ? `${head}: ${gloss}` : head, def].filter((p) => p !== '').join('\n');
  return {
    source: { type: 'lexicon', testament: entry.testament, number: entry.number, lemma: entry.lemma, translit: entry.translit },
    text,
    quoted: false,
    textLang: entry.def?.lang ?? entry.gloss?.lang ?? uiLang,
    truncated: false,
  };
}
