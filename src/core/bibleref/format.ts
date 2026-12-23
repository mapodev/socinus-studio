/**
 * Ausgabe von Stellenangaben aus Kanon-IDs.
 *
 * Deutsch trennt Kapitel und Vers mit Komma („Joh 3,16"), Englisch mit
 * Doppelpunkt („John 3:16"), Polnisch mit Komma („J 3,16"). `style: 'short'` nutzt die Kurzformen,
 * `style: 'long'` den Vollnamen.
 */
import { bookAbbr, bookName, chapterCount } from './books';
import { fromCanonId } from './canon';
import type { DisplayLang, FormatStyle, VerseRef } from './types';

const CHAPTER_END_VERSE = 999;

/** Is `lang` a language with its own book forms (German, English, Polish)? */
export function isDisplayLang(lang: string | undefined): lang is DisplayLang {
  return lang === 'de' || lang === 'en' || lang === 'pl';
}

/**
 * Reference language for verses of an edition (or a text) in `textLang`: German, English and Polish
 * editions get their own book forms ("Joh 3,16", "John 3:16", "J 3,16"), any other edition (Greek,
 * Hebrew, Latin, French …) those of the UI language `uiLang`. Never narrow `uiLang` to German or
 * English before calling this: Polish has its own forms.
 */
export function referenceLang(textLang: string | undefined, uiLang: DisplayLang): DisplayLang {
  return isDisplayLang(textLang) ? textLang : uiLang;
}

function label(book: number, lang: DisplayLang, style: FormatStyle): string {
  const value = style === 'short' ? bookAbbr(book, lang) : bookName(book, lang);
  if (value === undefined) {
    throw new RangeError(`Unbekanntes Buch: ${book}`);
  }
  return value;
}

/** Kapitel und Vers in der Schreibweise der Sprache: ‚3,16‘, englisch ‚3:16‘. */
export function chapterVerse(chapter: number, verse: number, lang: string): string {
  return `${chapter}${lang === 'en' ? ':' : ','}${verse}`;
}

function isWholeChapter(from: VerseRef, to: VerseRef): boolean {
  return from.verse === 0 && to.verse >= CHAPTER_END_VERSE;
}

function formatSingleBook(
  from: VerseRef,
  to: VerseRef,
  lang: DisplayLang,
  style: FormatStyle,
): string {
  const name = label(from.book, lang, style);
  const sep = lang === 'en' ? ':' : ',';
  const single = chapterCount(from.book) === 1;

  if (isWholeChapter(from, to)) {
    if (from.chapter === to.chapter) {
      return single ? name : `${name} ${from.chapter}`;
    }
    return `${name} ${from.chapter}-${to.chapter}`;
  }

  if (from.chapter === to.chapter) {
    const prefix = single ? `${name} ` : `${name} ${from.chapter}${sep}`;
    if (from.verse === to.verse) {
      return `${prefix}${from.verse}`;
    }
    return `${prefix}${from.verse}-${to.verse}`;
  }

  const start = `${name} ${from.chapter}${sep}${from.verse}`;
  const endVerse = to.verse >= CHAPTER_END_VERSE ? '' : `${sep}${to.verse}`;
  return `${start}-${to.chapter}${endVerse}`;
}

/**
 * Formatiert einen Kanon-Bereich als Stellenangabe.
 * `canonTo` darf entfallen oder gleich `canonFrom` sein (Einzelvers).
 */
export function formatReference(
  canonFrom: number,
  canonTo: number | undefined,
  lang: DisplayLang,
  style: FormatStyle,
): string {
  const from = fromCanonId(canonFrom);
  const to = canonTo === undefined ? from : fromCanonId(canonTo);

  if (from.book !== to.book) {
    const left =
      from.verse === 0
        ? formatSingleBook(from, { ...from, verse: CHAPTER_END_VERSE }, lang, style)
        : formatSingleBook(from, from, lang, style);
    const right =
      to.verse >= CHAPTER_END_VERSE
        ? formatSingleBook({ ...to, verse: 0 }, to, lang, style)
        : formatSingleBook(to, to, lang, style);
    return `${left}-${right}`;
  }
  return formatSingleBook(from, to, lang, style);
}
