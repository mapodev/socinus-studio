/**
 * Word-study entries (package S6, pure; shared by the word study's "On air" button and the word
 * card): the free lexicon fields of a Strong number as a `word` run entry, with the licence line
 * the share card of a word prints (Strong's dictionary, STEPBible CC BY 4.0, and the note when the
 * explanation was machine-translated).
 */
import { BREAK, styledText } from '../../../panels/lexicon/lexiconMarkup';
import { MAX_WORD_MEANING, newId, type RunWord } from '../../scene/model';

/** Licence of the lexicon data (as `share/quote.ts` `STEP_LICENSE`). */
export const WORD_LICENCE = 'STEPBible.org, CC BY 4.0';
/** Source of the glosses and explanations. */
export const WORD_SOURCE = "Strong's Dictionary";

/**
 * Whole sentences of `text` up to `max` characters; a first sentence longer than that is cut at a
 * word with "…". Whitespace is collapsed.
 */
export function sentenceCut(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const sentences = t.match(/[^.!?;]+(?:[.!?;]+["'»«“”’)\]]*|$)\s*/g) ?? [t];
  let out = '';
  for (const s of sentences) {
    if ((out + s).trim().length > max) break;
    out += s;
  }
  out = out.trim();
  if (out) return out;
  const cut = t.lastIndexOf(' ', max - 2);
  return `${t.slice(0, cut > max / 2 ? cut : max - 2).trimEnd()} …`;
}

/** Plain text of a lexicon definition: its HTML subset (`<b>`, `<i>`, `<p>`, `<br>`) dropped, breaks as spaces. */
export function plainDefinition(html: string): string {
  // A paragraph's start is a break too (`styledText` breaks at its end only).
  return styledText(html.replace(/<p\s*>/gi, ' <p>'))
    .map((s) => (s.text === BREAK ? ' ' : s.text))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface WordFields {
  testament: 'OT' | 'NT';
  strong: number;
  lemma: string | null;
  translit: string | null;
  gloss: string | null;
  definition: string | null;
  /** The explanation was machine-translated: this note joins the licence line ('' otherwise). */
  translatedNote: string;
}

/** A `word` entry of the lexicon fields; null without a lemma. */
export function wordEntry(f: WordFields): RunWord | null {
  const lemma = (f.lemma ?? '').trim();
  if (!lemma) return null;
  return {
    id: newId(),
    kind: 'word',
    lemma,
    hebrew: f.testament === 'OT',
    translit: (f.translit ?? '').trim(),
    strong: `${f.testament === 'OT' ? 'H' : 'G'}${f.strong}`,
    gloss: (f.gloss ?? '').trim(),
    meaning: sentenceCut(plainDefinition(f.definition ?? ''), MAX_WORD_MEANING),
    licence: [f.translatedNote ? `${WORD_SOURCE} (${f.translatedNote})` : WORD_SOURCE, WORD_LICENCE].join('; '),
  };
}
