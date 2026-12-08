/**
 * Citation styles for "Copy as text": standard (like the app), scholarly German, SBL, Chicago.
 * Pure logic. Protected text (Racovian NT, works) carries the full source in every style.
 */
import { passageReference } from './passage';
import {
  appHint,
  quoteMarks,
  translationLine,
  TRANSLATOR,
  citationLine,
  type CiteSource,
  type PassageSource,
  type Quote,
  type WorkSource,
} from './quote';

export type CiteStyle = 'standard' | 'scholarlyDe' | 'sbl' | 'chicago';
export const CITE_STYLES: readonly CiteStyle[] = ['standard', 'scholarlyDe', 'sbl', 'chicago'];

/** "Fausto Sozzini" → "Sozzini, Fausto" (last word as family name). */
export function invertAuthor(author: string): string {
  const parts = author.trim().split(/\s+/);
  if (parts.length < 2) return author.trim();
  const family = parts[parts.length - 1] as string;
  return `${family}, ${parts.slice(0, -1).join(' ')}`;
}

function bibleCitation(p: PassageSource, style: CiteStyle): string {
  const protectedEdition = p.edition.code === 'RNT1630';
  switch (style) {
    case 'standard':
      return citationLine(passageReference(p.names, p.verses, p.lang, 'long', p.chapterEnds), p.edition);
    case 'scholarlyDe': {
      const ref = passageReference(p.names, p.verses, 'de', 'short', p.chapterEnds);
      return `${ref} (${protectedEdition ? p.edition.name : p.edition.abbreviation})`;
    }
    case 'sbl': {
      const ref = passageReference(p.names, p.verses, 'en', 'short', p.chapterEnds);
      return protectedEdition ? `${ref} (${p.edition.name})` : `${ref} ${p.edition.abbreviation}`;
    }
    case 'chicago': {
      const ref = passageReference(p.names, p.verses, 'en', 'short', p.chapterEnds);
      return `${ref} (${p.edition.name})`;
    }
  }
}

function workCitation(w: WorkSource, style: CiteStyle): string {
  const author = w.author;
  const section = w.section;
  switch (style) {
    case 'standard': {
      const source = [author, w.title, section].filter((p): p is string => p !== null).join(', ');
      return `${source}. ${translationLine(w.lang)}`;
    }
    case 'scholarlyDe': {
      const head = author === null ? w.title : `${invertAuthor(author)}: ${w.title}`;
      return `${[head, section].filter((p): p is string => p !== null).join(', ')}, übers. v. ${TRANSLATOR}.`;
    }
    case 'sbl': {
      const head = [author, w.title, section].filter((p): p is string => p !== null).join(', ');
      return `${head}, trans. ${TRANSLATOR}.`;
    }
    case 'chicago': {
      const head = [author, w.title].filter((p): p is string => p !== null).join(', ');
      return `${head}, trans. ${TRANSLATOR}${section === null ? '' : `, ${section}`}.`;
    }
  }
}

/** Source line of an origin in the chosen style. */
export function citationFor(source: CiteSource, style: CiteStyle): string {
  switch (source.type) {
    case 'bible':
      return bibleCitation(source.passage, style);
    case 'work':
      return workCitation(source.work, style);
    case 'word':
      return source.label;
  }
}

/** Share text: quote, source line, blank line, app hint. */
export function shareText(quote: Quote, style: CiteStyle, brand: string): string {
  if (quote.plainText !== null) return `${quote.plainText}\n\n${appHint(quote.lang, brand)}`;
  const marks = quoteMarks(quote.lang);
  const body = quote.quoted ? `${marks.open}${quote.text}${marks.close}` : quote.text;
  return `${body}\n${citationFor(quote.cite, style)}\n\n${appHint(quote.lang, brand)}`;
}
