/**
 * Small pure helpers of the dossier pages: key-term labels, the reader badge lookup and the
 * entity id of a Strong number.
 */
import data from '../../../src-tauri/data/dossiers.json';

export interface TermLike {
  testament: 'OT' | 'NT';
  strong: number;
  lemma?: string | null;
  translit?: string | null;
  gloss?: { text: string } | null;
}

/** "G3056" / "H430" (entity page id, lexicon notation). */
export function strongId(t: Pick<TermLike, 'testament' | 'strong'>): string {
  return `${t.testament === 'OT' ? 'H' : 'G'}${t.strong}`;
}

/** "λόγος (logos, G3056) – word" */
export function termLabel(t: TermLike): string {
  const head = t.lemma ? `${t.lemma} (${[t.translit, strongId(t)].filter(Boolean).join(', ')})` : strongId(t);
  return t.gloss?.text ? `${head} – ${t.gloss.text}` : head;
}

/** First verse of each dossier → dossier ids (index order). */
const STARTS = new Map<number, string[]>();
for (const d of data.dossiers) {
  const list = STARTS.get(d.canonFrom) ?? [];
  list.push(d.id);
  STARTS.set(d.canonFrom, list);
}

/**
 * Dossiers that begin at one of the canon IDs of a reader verse (badge beside the verse number).
 * Only the first verse of a dossier's range gets the badge, so ranges such as Phil 2:6–11 show one.
 */
export function dossiersStartingAt(canonIds: readonly number[]): string[] {
  const out: string[] = [];
  for (const c of canonIds) for (const id of STARTS.get(c) ?? []) if (!out.includes(id)) out.push(id);
  return out;
}
