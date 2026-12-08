/**
 * biblatex entries (`.bib`) for the sources of citations: Bible editions, works (with translator,
 * publisher and content revision) and the Strong lexicon. Keys match `Citation.key`, so a
 * `\cite[][locator]{key}` copied from Studio resolves against the exported entry.
 */
import { editionInfo, TRANSLATOR } from '../../share/quote';
import { authorParts, bibKey, editionYear, lexiconOf, LEXICON_LICENSE, LEXICON_ORG, publisher, citeLangOf, type CiteLang, type CiteSource } from './styles';
import { escapeLatex } from './formats';

const LANGID: Readonly<Record<string, string>> = { de: 'german', en: 'english', pl: 'polish', fr: 'french', es: 'spanish', it: 'italian', nl: 'dutch', la: 'latin', grc: 'greek' };

function entry(type: string, key: string, fields: readonly (readonly [string, string | number | null | undefined])[]): string {
  const lines = fields
    .filter((f): f is readonly [string, string | number] => f[1] !== null && f[1] !== undefined && String(f[1]).trim() !== '')
    .map(([name, value]) => `  ${name} = {${name === 'url' ? String(value) : escapeLatex(String(value))}},`);
  return `@${type}{${key},\n${lines.join('\n')}\n}\n`;
}

/** The `.bib` entry of a source; `lang` names the edition in that language. */
export function bibEntry(source: CiteSource, lang: CiteLang): string {
  switch (source.type) {
    case 'verse': {
      const ed = editionInfo(source.edition.code, source.edition.title, lang);
      const name = ed.nameWithAbbreviation ? ed.name.replace(/\s*\([^)]*\)$/, '') : ed.name;
      return entry('book', bibKey(source.edition.code), [
        ['title', name],
        ['shorttitle', ed.abbreviation],
        ['date', editionYear(source.edition)],
        ['langid', LANGID[source.edition.lang ?? '']],
      ]);
    }
    case 'work': {
      const author = source.author?.trim() ? authorParts(source.author).inverted : null;
      const workLang = citeLangOf(source.lang);
      return entry('book', bibKey(`${source.slug}-${source.lang}`), [
        ['author', author],
        ['title', source.title],
        ['translator', authorParts(TRANSLATOR).inverted],
        ['origdate', source.yearOrig],
        ['publisher', publisher(workLang)],
        ['version', source.revision?.trim().slice(0, 7)],
        ['langid', LANGID[source.lang]],
      ]);
    }
    case 'lexicon': {
      const lex = lexiconOf(source.testament);
      return entry('online', bibKey(lex.short), [
        ['title', lex.title],
        ['shorttitle', lex.short],
        ['organization', LEXICON_ORG],
        ['url', 'https://www.stepbible.org'],
        ['note', LEXICON_LICENSE],
      ]);
    }
  }
}
