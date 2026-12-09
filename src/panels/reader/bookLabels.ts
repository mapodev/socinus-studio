/**
 * Book labels of the passage picker and the reader title (F11). The grid shows short forms that
 * fit a cell, never cut-off names: the edition's own short form (MyBible `short_name`) if it is
 * short, otherwise the abbreviation table of the edition's language (Polish, German Loccum,
 * English SBL), otherwise that of the UI language. The full name is the tooltip and accessible label.
 */
import type { BookInfo } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { bookAbbr, bookName } from '../../core/bibleref';
import { foldKey } from '../../core/bibleref/nativeNames';

export type TableLang = 'de' | 'en' | 'pl';

/** Longest own short form shown as is (a grid cell holds about six letters). */
export const MAX_OWN_ABBR = 6;

/** The abbreviation table for an edition language, or null if there is none. */
export function tableLang(lang: string | undefined): TableLang | null {
  return lang === 'de' || lang === 'en' || lang === 'pl' ? lang : null;
}

/** Short form for a grid cell. */
export function bookAbbrLabel(b: BookInfo, editionLang: string | undefined, uiLang: UiLang): string {
  const own = b.abbrLocal?.trim();
  if (own && [...own].length <= MAX_OWN_ABBR && own !== b.nameLocal) return own;
  const lang = tableLang(editionLang) ?? uiLang;
  return bookAbbr(b.book, lang) ?? (lang === 'en' ? b.abbrEn : b.abbrDe);
}

/** Full name: the edition's own name, else the name in the edition's or the UI language. */
export function bookNameLabel(b: BookInfo, editionLang: string | undefined, uiLang: UiLang): string {
  if (b.nameLocal) return b.nameLocal;
  const lang = tableLang(editionLang) ?? uiLang;
  if (lang === 'pl') return bookName(b.book, 'pl') ?? b.nameEn;
  return lang === 'en' ? b.nameEn : b.nameDe;
}

/** Every form a typed book prefix may match, folded and without spaces. */
export function bookSearchKeys(b: BookInfo): string[] {
  return [b.nameDe, b.nameEn, b.abbrDe, b.abbrEn, b.nameLocal ?? '', b.abbrLocal ?? '', bookAbbr(b.book, 'pl') ?? '', bookName(b.book, 'pl') ?? '']
    .filter(Boolean)
    .map((n) => foldKey(n).replace(/ /g, ''));
}
