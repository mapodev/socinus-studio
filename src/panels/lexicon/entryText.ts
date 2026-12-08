/**
 * Gloss, definition and source line of a lexicon entry. The core already picked the interface
 * language field by field (`LexiconEntry.gloss`/`def`, fallback flagged); here only the source of
 * the definition actually shown is named.
 */
import type { LexiconEntry, LText } from '../../ipc/api';

export interface EntryText {
  gloss: LText | null;
  def: LText | null;
  /** i18n key of the source line (for the language of the definition shown). */
  sourceKey: string | null;
}

const DE_SOURCES: Readonly<Record<string, string>> = {
  'strong-mt-opus': 'lexicon.source.machine',
  'strong-llm': 'lexicon.source.llm',
  'strong-de-regeln': 'lexicon.source.rules',
};

function sourceKey(entry: LexiconEntry, shown: LText | null): string | null {
  switch (shown?.lang) {
    case 'de':
      return DE_SOURCES[entry.defDeSource ?? ''] ?? null;
    case 'pl':
      return entry.plSource ? 'lexicon.source.polish' : null;
    case 'en':
      return 'lexicon.source.english';
    default:
      return null;
  }
}

export function entryText(entry: LexiconEntry): EntryText {
  return { gloss: entry.gloss, def: entry.def, sourceKey: sourceKey(entry, entry.def ?? entry.gloss) };
}
