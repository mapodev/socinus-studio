/**
 * Citation styles (L17, PLAN §5.11): the source line of a Bible passage, a work quote or a lexicon
 * entry in six styles — plain (like the Socinus Bible app), Chicago (notes-bibliography), SBL,
 * APA, MLA and DIN ISO 690 — with the reference part in German, English or Polish.
 *
 * Pure logic. A citation is rich text (`Run[]`, titles in italics) so every output format
 * (`formats.ts`: plain text, HTML, RTF, LaTeX, Markdown) can render it.
 *
 * Shapes per style (EN; DE/PL use their own words and reference punctuation):
 *
 * | style   | verse                                  | work quote                                                          |
 * |---------|----------------------------------------|---------------------------------------------------------------------|
 * | plain   | (John 3:16, King James Version)        | (Faustus Socinus, On the Civil Magistrate, Chapter 1; Translation …) |
 * | chicago | (John 3:16 KJV) · note John 3:16 (KJV) | Faustus Socinus, *Title*, trans. … (Socinus Studio, rev. abc1234), Chapter 1 |
 * | sbl     | (John 3:16 KJV)                        | Faustus Socinus, *Title* (trans. …; Socinus Studio, rev. abc1234), Chapter 1 |
 * | apa     | (King James Version, 1769, John 3:16)  | (Socinus, n.d., Chapter 1)                                          |
 * | mla     | (King James Version, John 3.16)        | (Socinus, Chapter 1)                                                |
 * | din     | (King James Version, John 3:16)        | Socinus, Faustus: *Title*. Transl. by …. Socinus Studio, rev. abc1234. Chapter 1 |
 *
 * APA and MLA are author-date / parenthetical styles: their note is the parenthetical without
 * parentheses; the full reference entry comes from the `.bib` export (`bib.ts`).
 */
import { bookAbbr, formatReference, fromCanonId } from '../bibleref';
import { editionInfo, TRANSLATOR } from '../../share/quote';
import { plBookAbbr } from './plBooks';

export type CiteStyleId = 'plain' | 'chicago' | 'sbl' | 'apa' | 'mla' | 'din';
export const CITE_STYLE_IDS: readonly CiteStyleId[] = ['plain', 'chicago', 'sbl', 'apa', 'mla', 'din'];
export type CiteLang = 'de' | 'en' | 'pl';

/** Display names of the styles (the same in every UI language). */
export const CITE_STYLE_NAMES: Readonly<Record<CiteStyleId, string>> = {
  plain: 'Standard',
  chicago: 'Chicago (Notes-Bibliography)',
  sbl: 'SBL',
  apa: 'APA 7',
  mla: 'MLA 9',
  din: 'DIN ISO 690',
};

export interface Run {
  text: string;
  italic?: boolean;
}
export type Rich = readonly Run[];

export interface EditionRef {
  code: string;
  /** Title as the package names it (used for editions without a known name). */
  title: string;
  /** Language of the edition (`de`, `en`, …), for the `.bib` entry. */
  lang?: string;
}

export type CiteSource =
  | { type: 'verse'; canonFrom: number; canonTo: number; edition: EditionRef }
  | {
      type: 'work';
      slug: string;
      /** Language of the work (its text). */
      lang: string;
      title: string;
      author: string | null;
      section: string | null;
      yearOrig: number | null;
      /** Content revision (`work.source_commit`). */
      revision: string | null;
    }
  | { type: 'lexicon'; testament: 'OT' | 'NT'; number: number; lemma: string | null; translit: string | null };

export interface Citation {
  style: CiteStyleId;
  lang: CiteLang;
  /** The full note, without the final period (footnotes add it). */
  note: Rich;
  /** After a quote in running text: a parenthetical (`inline`) or a line of its own (`line`). */
  inText: Rich;
  placement: 'inline' | 'line';
  /** biblatex key and postnote (locator) for `\cite[][locator]{key}`. */
  key: string;
  locator: string;
}

interface Words {
  trans: string;
  transBy: string;
  translation: string;
  nd: string;
  rev: string;
  sv: string;
  open: string;
  close: string;
}

export const CITE_WORDS: Readonly<Record<CiteLang, Words>> = {
  de: { trans: 'übers. v.', transBy: 'Übers. von', translation: 'Übersetzung', nd: 'o. J.', rev: 'Rev.', sv: 's. v.', open: '„', close: '“' },
  en: { trans: 'trans.', transBy: 'Transl. by', translation: 'Translation', nd: 'n.d.', rev: 'rev.', sv: 's.v.', open: '“', close: '”' },
  pl: { trans: 'tłum.', transBy: 'Tłum.', translation: 'Tłumaczenie', nd: 'b.d.', rev: 'wer.', sv: 's.v.', open: '„', close: '”' },
};

/** Publisher of the digital editions (German UI name "Sozzini Studio"). */
export function publisher(lang: CiteLang): string {
  return lang === 'de' ? 'Sozzini Studio' : 'Socinus Studio';
}

/** Language of a citation: German and Polish, otherwise English. */
export function citeLangOf(lang: string): CiteLang {
  return lang === 'de' || lang === 'pl' ? lang : 'en';
}

/** Years of the known editions (APA); others from a year in their code or title. */
const EDITION_YEARS: Readonly<Record<string, number>> = { LUT1912: 1912, ELB1905: 1905, KJV: 1769, BSB: 2016, PLBG: 1632, RNT1630: 1630 };

export function editionYear(edition: EditionRef): number | null {
  const known = EDITION_YEARS[edition.code];
  if (known !== undefined) return known;
  const m = /(?:^|\D)(1[4-9]\d\d|20\d\d)(?!\d)/.exec(`${edition.code} ${edition.title}`);
  return m ? Number(m[1]) : null;
}

/**
 * Bible reference in the citation language: English with full book names ("John 3:16"), German
 * with Luther abbreviations ("Joh 3,16") or, for `long`, full names ("Johannes 3,16"), Polish with
 * the abbreviations of the Biblia Tysiąclecia ("J 3,16"). Ranges take an en dash.
 */
export function verseReference(canonFrom: number, canonTo: number, lang: CiteLang, long = false): string {
  const dash = (r: string) => r.replace(/-/g, '–');
  if (lang === 'en') return dash(formatReference(canonFrom, canonTo, 'en', 'long'));
  if (lang === 'de') return dash(formatReference(canonFrom, canonTo, 'de', long ? 'long' : 'short'));
  let out = formatReference(canonFrom, canonTo, 'de', 'short');
  for (const book of new Set([fromCanonId(canonFrom).book, fromCanonId(canonTo).book])) {
    const from = bookAbbr(book, 'de');
    const to = plBookAbbr(book);
    if (from !== undefined && to !== null) out = out.replace(new RegExp(`(^|-)${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?= )`), `$1${to}`);
  }
  return dash(out);
}

/** "Fausto Sozzini" → family name "Sozzini", inverted "Sozzini, Fausto" (last word as family name). */
export function authorParts(author: string): { family: string; inverted: string } {
  const parts = author.trim().split(/\s+/);
  const family = parts.at(-1) ?? author.trim();
  const given = parts.slice(0, -1);
  return { family, inverted: given.length === 0 ? family : `${family}, ${given.join(' ')}` };
}

const t = (text: string): Run => ({ text });
const i = (text: string): Run => ({ text, italic: true });

/** Joins runs, merging neighbours of the same kind (stable output for tests and renderers). */
export function rich(...runs: (Run | string | null | false | undefined)[]): Rich {
  const out: Run[] = [];
  for (const r of runs) {
    if (r === null || r === false || r === undefined) continue;
    const run = typeof r === 'string' ? t(r) : r;
    if (run.text === '') continue;
    const last = out.at(-1);
    if (last && (last.italic === true) === (run.italic === true)) out[out.length - 1] = { ...last, text: last.text + run.text };
    else out.push(run.italic ? { text: run.text, italic: true } : { text: run.text });
  }
  return out;
}

/** Plain string of rich text. */
export function plainOf(r: Rich): string {
  return r.map((x) => x.text).join('');
}

function paren(r: Rich): Rich {
  return rich('(', ...r, ')');
}

/** Rich text followed by a period unless it already ends with one (or ?, !, …). */
export function sentence(r: Rich): Rich {
  return /[.?!…]["”“»]?$/.test(plainOf(r)) ? r : rich(...r, '.');
}

function revisionShort(revision: string | null): string | null {
  const r = revision?.trim() ?? '';
  return r === '' ? null : r.slice(0, 7);
}

/** biblatex key from free text: lowercase ASCII letters, digits and hyphens. */
export function bibKey(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/ł/g, 'l')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'source'
  );
}

function verseCitation(s: Extract<CiteSource, { type: 'verse' }>, style: CiteStyleId, lang: CiteLang): Citation {
  const ed = editionInfo(s.edition.code, s.edition.title, lang);
  const name = ed.nameWithAbbreviation ? ed.name.replace(/\s*\([^)]*\)$/, '') : ed.name;
  const ref = verseReference(s.canonFrom, s.canonTo, lang);
  const base = { style, lang, key: bibKey(s.edition.code), locator: ref };
  switch (style) {
    case 'plain': {
      // Like the app: full book names.
      const long = verseReference(s.canonFrom, s.canonTo, lang, true);
      return { ...base, note: rich(`${long}, ${name}`), inText: rich(`(${long}, ${name})`), placement: 'inline' };
    }
    case 'chicago':
      return { ...base, note: rich(`${ref} (${ed.abbreviation})`), inText: rich(`(${ref} ${ed.abbreviation})`), placement: 'inline' };
    case 'sbl':
      return { ...base, note: rich(`${ref} ${ed.abbreviation}`), inText: rich(`(${ref} ${ed.abbreviation})`), placement: 'inline' };
    case 'apa': {
      const year = editionYear(s.edition);
      const note = rich(`${name}, ${year ?? CITE_WORDS[lang].nd}, ${ref}`);
      return { ...base, note, inText: paren(note), placement: 'inline' };
    }
    case 'mla': {
      // MLA separates chapter and verse with a period in English.
      const note = rich(`${name}, ${lang === 'en' ? ref.replace(/(\d):(\d)/g, '$1.$2') : ref}`);
      return { ...base, note, inText: paren(note), placement: 'inline' };
    }
    case 'din': {
      const note = rich(`${name}, ${ref}`);
      return { ...base, note, inText: paren(note), placement: 'inline' };
    }
  }
}

function workCitation(s: Extract<CiteSource, { type: 'work' }>, style: CiteStyleId, lang: CiteLang): Citation {
  const w = CITE_WORDS[lang];
  const section = s.section?.trim() && s.section.trim() !== s.title.trim() ? s.section.trim() : null;
  const rev = revisionShort(s.revision);
  const pub = `${publisher(lang)}${rev ? `, ${w.rev} ${rev}` : ''}`;
  const author = s.author?.trim() || null;
  const names = author ? authorParts(author) : null;
  const base = { style, lang, key: bibKey(`${s.slug}-${s.lang}`), locator: section ?? '' };
  const line = (note: Rich): Citation => ({ ...base, note, inText: sentence(note), placement: 'line' });
  const inline = (note: Rich): Citation => ({ ...base, note, inText: paren(note), placement: 'inline' });
  switch (style) {
    case 'plain':
      return inline(rich([author, s.title, section].filter((p): p is string => p !== null).join(', '), `; ${w.translation} ${TRANSLATOR}`));
    case 'chicago':
      return line(rich(author && `${author}, `, i(s.title), `, ${w.trans} ${TRANSLATOR} (${pub})`, section && `, ${section}`));
    case 'sbl':
      return line(rich(author && `${author}, `, i(s.title), ` (${w.trans} ${TRANSLATOR}; ${pub})`, section && `, ${section}`));
    case 'apa':
      return inline(rich(names ? names.family : i(s.title), `, ${s.yearOrig ?? w.nd}`, section && `, ${section}`));
    case 'mla':
      return inline(rich(names ? names.family : i(s.title), section && `, ${section}`));
    case 'din':
      return line(rich(names && `${names.inverted}: `, i(s.title), `. ${w.transBy} ${TRANSLATOR}. ${pub}`, section && `. ${section}`));
  }
}

const LEXICA = {
  NT: { short: 'TBESG', title: 'Translators Brief lexicon of Extended Strongs for Greek' },
  OT: { short: 'TBESH', title: 'Translators Brief lexicon of Extended Strongs for Hebrew' },
} as const;

export const LEXICON_ORG = 'STEPBible.org';
export const LEXICON_LICENSE = 'CC BY 4.0';

export function lexiconOf(testament: 'OT' | 'NT'): { short: string; title: string } {
  return LEXICA[testament];
}

function lexiconCitation(s: Extract<CiteSource, { type: 'lexicon' }>, style: CiteStyleId, lang: CiteLang): Citation {
  const w = CITE_WORDS[lang];
  const label = `${s.testament === 'NT' ? 'G' : 'H'}${s.number}`;
  const lemma = s.lemma?.trim() || label;
  const quoted = `${w.open}${lemma}${w.close}`;
  const lex = LEXICA[s.testament];
  const base = { style, lang, key: bibKey(lex.short), locator: label };
  const line = (note: Rich): Citation => ({ ...base, note, inText: sentence(note), placement: 'line' });
  const inline = (note: Rich): Citation => ({ ...base, note, inText: paren(note), placement: 'inline' });
  switch (style) {
    case 'plain':
      return line(rich(`${lemma}${s.translit ? ` (${s.translit})` : ''}, ${label} – ${LEXICON_ORG}, ${lex.short}, ${LEXICON_LICENSE}`));
    case 'chicago':
      return line(rich(i(lex.title), ` (${LEXICON_ORG}, ${LEXICON_LICENSE}), ${w.sv} ${quoted} (${label})`));
    case 'sbl':
      // American punctuation puts the comma inside the quotation marks.
      return line(rich(i(lex.short), `, ${w.sv} `, lang === 'en' ? `${w.open}${lemma},${w.close} ${label}` : `${quoted}, ${label}`));
    case 'apa':
      return inline(rich(`${LEXICON_ORG}, ${w.nd}, ${quoted}`));
    case 'mla':
      return inline(rich(`${quoted}, ${label}`));
    case 'din':
      return line(rich(`${LEXICON_ORG}: `, i(lex.title), `, ${w.sv} ${quoted} (${label})`));
  }
}

/** The citation of a source in a style and language. */
export function cite(source: CiteSource, style: CiteStyleId, lang: CiteLang): Citation {
  switch (source.type) {
    case 'verse':
      return verseCitation(source, style, lang);
    case 'work':
      return workCitation(source, style, lang);
    case 'lexicon':
      return lexiconCitation(source, style, lang);
  }
}
