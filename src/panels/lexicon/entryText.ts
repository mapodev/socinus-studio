/** Gloss, definition and source of a lexicon entry in the interface language, with fallback. */
import type { UiLang } from '../../app/i18n';
import type { LexiconEntry } from '../../ipc/api';

export interface EntryText {
  gloss: string | null;
  def: string | null;
  /** Language actually shown. */
  lang: UiLang;
  /** i18n key of the source line. */
  sourceKey: string | null;
}

const FALLBACK: Readonly<Record<UiLang, readonly UiLang[]>> = {
  de: ['de', 'en'],
  en: ['en', 'de'],
  pl: ['pl', 'en', 'de'],
};

const DE_SOURCES: Readonly<Record<string, string>> = {
  'strong-mt-opus': 'lexicon.source.machine',
  'strong-llm': 'lexicon.source.llm',
  'strong-de-regeln': 'lexicon.source.rules',
};

function textIn(entry: LexiconEntry, lang: UiLang): EntryText | null {
  const [gloss, def] =
    lang === 'de' ? [entry.glossDe, entry.defDe] : lang === 'pl' ? [entry.glossPl, entry.defPl] : [entry.glossEn, entry.defEn];
  if (!gloss && !def) return null;
  const sourceKey =
    lang === 'de'
      ? (DE_SOURCES[entry.defDeSource ?? ''] ?? null)
      : lang === 'pl'
        ? entry.plSource
          ? 'lexicon.source.polish'
          : null
        : 'lexicon.source.english';
  return { gloss: gloss ?? null, def: def ?? null, lang, sourceKey };
}

export function entryText(entry: LexiconEntry, ui: UiLang): EntryText {
  for (const lang of FALLBACK[ui]) {
    const text = textIn(entry, lang);
    if (text) {
      // A missing gloss falls back on its own (the Polish table has some definitions without gloss).
      if (!text.gloss) text.gloss = entry.glossEn ?? entry.glossDe ?? null;
      return text;
    }
  }
  return { gloss: null, def: null, lang: ui, sourceKey: null };
}
