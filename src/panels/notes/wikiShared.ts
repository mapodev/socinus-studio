/**
 * The editor-free parts of wiki links (V040 §1): link attributes, query detection and passage
 * parsing, plus the retry pause of the link index. Kept apart from `wikiLink.ts` (the Tiptap node
 * and suggestion plugin) so the reader's "In your notes" column and other start-bundle code do not
 * pull the whole editor into the first chunk.
 */
import { formatReference, parseQuery, type DisplayLang } from '../../core/bibleref';

/** Pause before asking an incomplete link index again. */
export const RETRY_MS = 1500;

export type WikiTarget = 'doc' | 'book' | 'ref' | 'title';

export interface WikiAttrs {
  target: WikiTarget;
  /** Document uid, book code, or the title (`title`); empty for `ref`. */
  key: string;
  /** Canon range of `ref` (0 otherwise). */
  from: number;
  to: number;
  label: string;
}

export const WIKI_LINK = 'wikiLink';
/** Longest query the autocomplete looks at (and longest typed `[[…]]`). */
export const MAX_WIKI_QUERY = 100;

/** The open `[[query` right before the cursor in a text block's text, if any. */
export function findWikiQuery(textBefore: string): { query: string; start: number } | null {
  const start = textBefore.lastIndexOf('[[');
  if (start < 0) return null;
  const query = textBefore.slice(start + 2);
  if (query.length > MAX_WIKI_QUERY || /[\]\n￼]/.test(query) || query.includes('[')) return null;
  return { query, start };
}

/** A Bible passage in German, English or Polish form ("Joh 1,1", "John 1:1"), else null. */
export function parsePassageQuery(text: string, lang: DisplayLang): { from: number; to: number } | null {
  const t = text.trim();
  if (!/\d/.test(t)) return null;
  for (const l of [lang, 'de', 'en'] as const) {
    const r = parseQuery(t, l);
    if (r) return { from: r.canonFrom, to: r.canonTo };
  }
  return null;
}

/** The link a typed `[[text]]` or `[[target|label]]` stands for: a passage, else a title. */
export function wikiFromText(text: string, lang: DisplayLang): WikiAttrs | null {
  const [rawTarget, rawLabel] = text.split('|');
  const target = (rawTarget ?? '').trim();
  if (!target) return null;
  const label = (rawLabel ?? '').trim() || target;
  const p = parsePassageQuery(target, lang);
  if (p) return { target: 'ref', key: '', from: p.from, to: p.to, label: rawLabel?.trim() ? label : formatReference(p.from, p.to, lang, 'short') };
  return { target: 'title', key: target, from: 0, to: 0, label };
}
