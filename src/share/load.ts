/**
 * Loads what a share card needs: Bible verses (free editions through `get_chapter`, the Racovian NT
 * only through the guarded `share_protected`), work passages (guarded) and Strong words.
 * The UI sends references only; protected text never comes from anywhere else.
 */
import { api, type BookInfo, type VersionInfo } from '../ipc/api';
import { formatReference } from '../core/bibleref';
import { IMAGE_MAX_CHARS, IMAGE_MAX_VERSES } from './imageTheme';
import { nonEmpty, refLangOf, verseSegments, type BookNames, type PassageVerse } from './passage';
import { bibleQuote, composeParts, editionInfo, wordQuote, workLanguage, workQuote, type Quote, type ShareLang } from './quote';
import type { ImageContent } from './renderImage';

export type ShareParams =
  | { kind: 'bible'; version: string; book: number; chapter: number; verses: number[] }
  | { kind: 'work'; workId: number; blocks: { blockId: number; start?: number; end?: number }[] }
  | { kind: 'word'; testament: 'OT' | 'NT'; strong: number; srcWordId?: number; canonId?: number };

/** What a share request points at that does not exist (any more): shown translated by the panel. */
export type ShareMissing = 'version' | 'book' | 'work' | 'word';

export class ShareMissingError extends Error {
  constructor(readonly missing: ShareMissing) {
    super(`share source missing: ${missing}`);
  }
}

/** Why there is no verse image. */
export type ImageDenial = 'notVerses' | 'protected' | 'empty' | 'tooManyVerses' | 'tooLong';

export interface LoadedShare {
  quote: Quote;
  /** Verse image content, or the reason there is none. */
  image: { content: ImageContent } | { denied: ImageDenial };
  /** File name stem for saved images. */
  fileStem: string;
}

/** Whether a selection of Bible verses may become a verse image (free editions only, few verses). */
export function imageDenial(verses: readonly PassageVerse[], isProtected: boolean): ImageDenial | null {
  if (isProtected) return 'protected';
  const filled = nonEmpty(verses);
  if (filled.length === 0) return 'empty';
  if (filled.length > IMAGE_MAX_VERSES) return 'tooManyVerses';
  if (filled.reduce((sum, v) => sum + v.text.trim().length, 0) > IMAGE_MAX_CHARS) return 'tooLong';
  return null;
}

function namesOf(book: BookInfo): BookNames {
  return { nameDe: book.nameDe, nameEn: book.nameEn, abbrDe: book.abbrDe, abbrEn: book.abbrEn, nameLocal: book.nameLocal };
}

async function loadBible(params: Extract<ShareParams, { kind: 'bible' }>): Promise<LoadedShare> {
  const versions: VersionInfo[] = await api.listVersions();
  const version = versions.find((v) => v.code === params.version);
  if (version === undefined) throw new ShareMissingError('version');
  const books = await api.listBooks(params.version);
  const book = books.find((b) => b.book === params.book);
  if (book === undefined) throw new ShareMissingError('book');
  const lang = refLangOf(version.lang);
  const chapter = await api.getChapter(params.version, params.book, params.chapter);
  let verses: PassageVerse[];
  let truncated = false;
  if (version.protected) {
    const got = await api.shareProtected({ kind: 'rnt', book: params.book, chapter: params.chapter, verses: params.verses });
    verses = got.verses.map((v) => ({ book: params.book, chapter: v.chapter, verse: v.verse, text: v.text }));
    truncated = got.truncated;
  } else {
    const wanted = new Set(params.verses);
    verses = chapter.filter((r) => wanted.has(r.verse)).map((r) => ({ book: r.book, chapter: r.chapter, verse: r.verse, text: r.text }));
  }
  const chapterEnds = new Map<number, number>();
  const last = chapter.at(-1);
  if (last !== undefined) chapterEnds.set(params.chapter, last.verse);
  const quote = bibleQuote({ names: namesOf(book), verses, edition: editionInfo(version.code, version.title, lang), lang, chapterEnds });
  quote.truncated = truncated;
  const denied = imageDenial(verses, version.protected);
  const image: LoadedShare['image'] = denied
    ? { denied }
    : { content: { segments: verseSegments(verses, chapterEnds), reference: quote.reference, edition: quote.details[0] ?? null } };
  return { quote, image, fileStem: quote.reference };
}

async function loadWork(params: Extract<ShareParams, { kind: 'work' }>): Promise<LoadedShare> {
  const got = await api.shareProtected({ kind: 'work', workId: params.workId, blocks: params.blocks });
  if (got.work === null) throw new ShareMissingError('work');
  const lang: ShareLang = workLanguage(got.work.lang);
  const quote = workQuote(
    { author: got.work.author, title: got.work.title, section: got.work.section, lang },
    composeParts(got.parts),
    got.truncated,
  );
  return { quote, image: { denied: 'notVerses' }, fileStem: got.work.author ?? got.work.title };
}

/** Source note for a definition that was machine-translated from the English lexicon. */
const TRANSLATED_DEF: Partial<Record<ShareLang, string[]>> = {
  de: ['deutsche Erklärung maschinell übersetzt'],
  pl: ['objaśnienie polskie przetłumaczone maszynowo'],
};

async function loadWord(params: Extract<ShareParams, { kind: 'word' }>, uiLang: ShareLang): Promise<LoadedShare> {
  const entry = await api.getStrong(params.testament, params.strong, uiLang);
  if (entry === null) throw new ShareMissingError('word');
  const word = params.srcWordId === undefined ? undefined : (await api.getSrcWords([params.srcWordId], uiLang))[0];
  const reference = params.canonId === undefined ? null : formatReference(params.canonId, undefined, uiLang, 'long');
  const quote = wordQuote({
    lang: uiLang,
    testament: params.testament,
    strong: params.strong,
    lemma: entry.lemma ?? '',
    translit: entry.translit,
    gloss: entry.gloss?.text ?? null,
    definition: entry.def?.text ?? null,
    surface: word?.surface ?? null,
    morph: word?.morph ?? null,
    reference,
    sources: ["Strong's Dictionary", ...(entry.def ? (TRANSLATED_DEF[entry.def.lang] ?? []) : [])],
  });
  return { quote, image: { denied: 'notVerses' }, fileStem: quote.reference };
}

export function loadShare(params: ShareParams, uiLang: ShareLang): Promise<LoadedShare> {
  switch (params.kind) {
    case 'bible':
      return loadBible(params);
    case 'work':
      return loadWork(params);
    case 'word':
      return loadWord(params, uiLang);
  }
}
