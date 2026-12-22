/**
 * Commentary panes of the split view (ADR 0012 point 2, plan 1.0.0 §3.4 item 12), pure part: how a
 * pane names an imported commentary module as its source (`cmt:<module id>`, next to the edition
 * codes of the Bible panes), and which entry of a chapter comments on the leader's top verse.
 */
import type { CommentaryItem } from '../../../ipc/modules';

const PREFIX = 'cmt:';

export const commentarySource = (moduleId: number): string => `${PREFIX}${moduleId}`;

/** Module id of a commentary source, null for every Bible source. */
export function commentaryId(source: string | undefined): number | null {
  const m = source ? /^cmt:(\d{1,9})$/.exec(source) : null;
  return m ? Number(m[1]) : null;
}

export const isCommentary = (source: string | undefined): boolean => commentaryId(source) != null;

/** Book and chapter of a canon id (`book·10⁶ + chapter·10³ + verse`). */
export function chapterOfCanon(canon: number): { book: number; chapter: number } {
  return { book: Math.floor(canon / 1_000_000), chapter: Math.floor(canon / 1000) % 1000 };
}

/**
 * The entry that comments on `canon`: one on exactly that verse first, else the narrowest passage
 * that covers it (earliest start on a tie); chapter introductions (verse 0) cover no verse. Null when
 * the module says nothing about the verse.
 */
export function entryFor(items: readonly CommentaryItem[], canon: number): CommentaryItem | null {
  let best: CommentaryItem | null = null;
  for (const it of items) {
    // An introduction starts at verse 0; the importer stores it up to verse 999 (`modules/writer.rs`).
    if (it.canonFrom % 1000 === 0) continue;
    if (it.canonFrom > canon || it.canonTo < canon) continue;
    if (!best) {
      best = it;
      continue;
    }
    const span = it.canonTo - it.canonFrom;
    const bestSpan = best.canonTo - best.canonFrom;
    if (span < bestSpan || (span === bestSpan && it.canonFrom < best.canonFrom)) best = it;
  }
  return best;
}
