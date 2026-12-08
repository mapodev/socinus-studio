/**
 * Quotations to share (model: `share/quote.ts`, `share/citation.ts` of the Socinus Bible): text and
 * source line for Bible verses, work quotations and original-language words, as image card and as text.
 *
 * The source line is in the language of the text, not of the UI. Work quotations carry author,
 * work title, section and "Übersetzung Marcin Poholski"; several passages of one work follow each
 * other joined by "[…]". Citation styles for "As text": `citeStyles.ts`.
 */
import type { BookNames, PassageVerse, RefLang } from './passage';
import type { CardText } from './layout';
import { passageReference, refLangOf, versesText, nonEmpty } from './passage';

export type ShareLang = 'de' | 'en' | 'pl';

/** How a Bible quotation is cited in "As text" (the source obligation always applies). */
export interface EditionInfo {
  code: string;
  /** Full name ("Lutherbibel 1912"). */
  name: string;
  /** Abbreviation ("LUT"). */
  abbreviation: string;
  /** Name already carries an abbreviation in parentheses: then append with a comma instead of parentheses. */
  nameWithAbbreviation: boolean;
}

export interface PassageSource {
  names: BookNames;
  verses: readonly PassageVerse[];
  edition: EditionInfo;
  lang: RefLang;
  chapterEnds?: ReadonlyMap<number, number>;
}

export interface WorkSource {
  author: string | null;
  title: string;
  section: string | null;
  lang: ShareLang;
}

/** Origin of a quotation, from which the citation styles build their line. */
export type CiteSource =
  | { type: 'bible'; passage: PassageSource }
  | { type: 'work'; work: WorkSource }
  | { type: 'word'; label: string };

export interface Quote {
  kind: 'bible' | 'work' | 'word';
  lang: ShareLang;
  /** Main text as shown large on the card. */
  text: string;
  lemma: boolean;
  truncated: boolean;
  subtitle: readonly string[];
  body: string | null;
  reference: string;
  details: string[];
  license: string | null;
  /** Source line in one line (default style). */
  citation: string;
  /** Put the text in quotation marks (works). */
  quoted: boolean;
  /** Own text to share instead of main text and source line (original-language word). */
  plainText: string | null;
  cite: CiteSource;
}

export const TRANSLATOR = 'Marcin Poholski';

const L = {
  de: { translation: 'Übersetzung', open: '„', close: '“', hint: 'Geteilt aus', by: 'übersetzt von' },
  en: { translation: 'Translation', open: '“', close: '”', hint: 'Shared from', by: 'translated by' },
  pl: { translation: 'Tłumaczenie', open: '„', close: '”', hint: 'Udostępniono z', by: 'przełożył' },
} as const;

export function quoteMarks(lang: ShareLang): { open: string; close: string } {
  return L[lang];
}

/** Hint line below shared text, e.g. "Shared from Socinus Studio". */
export function appHint(lang: ShareLang, brand: string): string {
  return `${L[lang].hint} ${brand}`;
}

export function translationLine(lang: ShareLang): string {
  return `${L[lang].translation} ${TRANSLATOR}`;
}

/** Language of the source line of a work: German, Polish, otherwise English. */
export function workLanguage(lang: string): ShareLang {
  return refLangOf(lang);
}

// --- Editions ----------------------------------------------------------------------------

const EDITIONS: Record<string, { de: string; en: string; pl: string; abbr: string; abbreviated?: boolean }> = {
  LUT1912: { de: 'Lutherbibel 1912', en: 'Luther Bible 1912', pl: 'Biblia Lutra 1912', abbr: 'LUT' },
  ELB1905: { de: 'Elberfelder 1905', en: 'Elberfelder 1905', pl: 'Elberfelder 1905', abbr: 'ELB' },
  KJV: { de: 'King James Version', en: 'King James Version', pl: 'King James Version', abbr: 'KJV' },
  BSB: { de: 'Berean Standard Bible (BSB)', en: 'Berean Standard Bible (BSB)', pl: 'Berean Standard Bible (BSB)', abbr: 'BSB', abbreviated: true },
  PLBG: { de: 'Biblia Gdańska 1632', en: 'Biblia Gdańska 1632', pl: 'Biblia Gdańska 1632', abbr: 'BG' },
  RNT1630: {
    de: 'Rakower Neues Testament 1630, Edition Marcin Poholski',
    en: 'Racovian New Testament 1630, edition Marcin Poholski',
    pl: 'Nowy Testament Rakowski 1630, wydanie Marcin Poholski',
    abbr: 'RNT',
  },
};

/** Name and abbreviation of an edition in the language of the source line; unknown codes with their title. */
export function editionInfo(code: string, title: string, lang: ShareLang): EditionInfo {
  const known = EDITIONS[code];
  if (known === undefined) return { code, name: title, abbreviation: code, nameWithAbbreviation: false };
  return { code, name: known[lang], abbreviation: known.abbr, nameWithAbbreviation: known.abbreviated === true };
}

/** Passage and edition in one line: "Johannes 3,16 (Lutherbibel 1912)" or "John 3:16, Berean Standard Bible (BSB)". */
export function citationLine(reference: string, edition: EditionInfo): string {
  return edition.nameWithAbbreviation ? `${reference}, ${edition.name}` : `${reference} (${edition.name})`;
}

// --- Bible -------------------------------------------------------------------------------

/** Quotation from Bible verses of one edition. */
export function bibleQuote(source: PassageSource): Quote {
  const lang = source.lang;
  const reference = passageReference(source.names, source.verses, lang, 'long', source.chapterEnds);
  return {
    kind: 'bible',
    lang,
    text: versesText(source.verses, source.chapterEnds),
    lemma: false,
    truncated: false,
    subtitle: [],
    body: null,
    reference,
    details: [source.edition.name],
    license: null,
    citation: citationLine(reference, source.edition),
    quoted: false,
    plainText: null,
    cite: { type: 'bible', passage: source },
  };
}

/** Number of verses with text. */
export function verseCount(verses: readonly PassageVerse[]): number {
  return nonEmpty(verses).length;
}

// --- Works -------------------------------------------------------------------------------

/** One part of a work quotation; `adjacent` if it joins the previous one without omission. */
export interface QuotePart {
  text: string;
  adjacent: boolean;
}

/** Parts of a work quotation: adjacent paragraphs as a new line, omissions as "[…]". */
export function composeParts(parts: readonly QuotePart[]): string {
  return parts
    .map((p) => p.text.trim())
    .reduce((text, part, index) => {
      if (index === 0) return part;
      return `${text}${parts[index]?.adjacent === true ? '\n' : ' […] '}${part}`;
    }, '');
}

function sectionPart(work: WorkSource): string | null {
  const title = work.section?.trim() ?? '';
  return title === '' || title === work.title ? null : title;
}

/** Quotation from a work (the text already arrives limited from Rust). */
export function workQuote(work: WorkSource, text: string, truncated: boolean): Quote {
  const lang = work.lang;
  const section = sectionPart(work);
  const titleLine = [work.author === null ? null : work.title, section].filter((p): p is string => p !== null);
  const source = [work.author, work.title, section].filter((p): p is string => p !== null).join(', ');
  return {
    kind: 'work',
    lang,
    text,
    lemma: false,
    truncated,
    subtitle: [],
    body: null,
    reference: work.author ?? work.title,
    details: [...(titleLine.length === 0 ? [] : [titleLine.join(', ')]), translationLine(lang)],
    license: null,
    citation: `${source}. ${translationLine(lang)}`,
    quoted: true,
    plainText: null,
    cite: { type: 'work', work: { ...work, section } },
  };
}

// --- Original-language word --------------------------------------------------------------

export const STEP_LICENSE = 'STEPBible.org, CC BY 4.0';
export const CARD_DEFINITION_LIMIT = 240;

/** Shortens free text for the card at a word boundary, with "…". */
export function shorten(text: string, limit: number): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= limit) return trimmed;
  const cut = trimmed.lastIndexOf(' ', limit - 2);
  return `${trimmed.slice(0, cut > limit / 2 ? cut : limit - 2).trimEnd()} …`;
}

export function strongLabel(testament: 'OT' | 'NT', number: number): string {
  return `${testament === 'NT' ? 'G' : 'H'}${number}`;
}

export interface WordInput {
  lang: ShareLang;
  testament: 'OT' | 'NT';
  strong: number;
  lemma: string;
  translit: string | null;
  gloss: string | null;
  definition: string | null;
  /** Word form in the verse (original text) and its grammar, when shared from a verse. */
  surface?: string | null;
  morph?: string | null;
  /** Passage of the verse. */
  reference?: string | null;
  /** Origin of the explanation (license and source lines). */
  sources: string[];
}

const LEMMA_LABEL: Record<ShareLang, string> = { de: 'Grundform', en: 'Lemma', pl: 'Forma podstawowa' };
const MEANING_LABEL: Record<ShareLang, string> = { de: 'Bedeutung', en: 'Meaning', pl: 'Znaczenie' };

/** Original-language word with transliteration, number and meaning. */
export function wordQuote(input: WordInput): Quote {
  const { lang } = input;
  const label = strongLabel(input.testament, input.strong);
  const lemmaLine = [input.translit, label].filter((p): p is string => p !== null && p !== '').join(', ');
  const hasForm = input.surface != null && input.surface !== '';
  const formLines = hasForm ? [`${LEMMA_LABEL[lang]}: ${input.lemma}`, ...(input.morph ? [input.morph] : [])] : [];
  const meaning = [input.gloss, input.definition].filter((p): p is string => p !== null && p.trim() !== '');
  const reference = input.reference ?? label;
  const plain = [
    `${hasForm ? input.surface : input.lemma}${lemmaLine === '' ? '' : ` (${lemmaLine})`}`,
    ...(input.gloss === null ? [] : [`${MEANING_LABEL[lang]}: ${input.gloss}`]),
    ...(input.definition === null ? [] : ['', input.definition.trim()]),
    '',
    [...input.sources, STEP_LICENSE].join('; '),
  ];
  return {
    kind: 'word',
    lang,
    text: hasForm ? (input.surface as string) : input.lemma,
    lemma: true,
    truncated: false,
    subtitle: [lemmaLine, ...formLines].filter((l) => l !== ''),
    body: meaning.length === 0 ? null : shorten(meaning.join(': '), CARD_DEFINITION_LIMIT),
    reference,
    details: hasForm ? [label, ...input.sources] : [...input.sources],
    license: STEP_LICENSE,
    citation: [reference, ...input.sources].join(', '),
    quoted: false,
    plainText: plain.join('\n'),
    cite: { type: 'word', label: reference },
  };
}

/** Text of a card as CardText for typesetting. */
export function cardTextOf(quote: Quote, withBody = true): CardText {
  return {
    text: quote.text,
    lemma: quote.lemma,
    subtitle: quote.subtitle,
    body: withBody ? quote.body : null,
    reference: quote.reference,
    details: quote.details,
    license: quote.license,
  };
}
