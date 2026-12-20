/**
 * Books on air (docs/livestream/PLAN.md §13.2 item 12 and owner decision O10, package S4):
 *
 * - a **book-builder project**: headings become points, own text becomes text cards, Bible blocks
 *   verse entries (their first edition), quote blocks quote entries (references only), grouped per
 *   heading like a note (`group.docId` = `book:<id>`);
 * - a **passage of a personal book** (an imported third-party file): one text card with the book's
 *   title and author (from the file's metadata, else the file name) as its source line, at most
 *   `PERSONAL_PASSAGE_CHARS` per action. These files are not protected works, so the guard does
 *   not count them; the user is responsible for the rights (a one-time hint says so).
 *
 * Pure: no React, no IPC.
 */
import type { BlockData } from '../../../ipc/bookbuilder';
import { MAX_RUN_TITLE, newId as makeId, type RunItem, type RunText } from '../../scene/model';
import { DocBuilder, type DocSend } from './note';
import { cut } from './sermon';

/** Most characters of one personal-book passage put on air (O10). */
export const PERSONAL_PASSAGE_CHARS = 1200;

/** Own text of a book block without its Markdown-subset markers (`**`, `*`, list marks). */
export function bookText(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*(?:- |\d+\. )/, ''))
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .trim();
}

/** The entries of a book-builder project's blocks, in their order. */
export function bookEntries(blocks: readonly BlockData[], o: DocSend): RunItem[] {
  const b = new DocBuilder(o);
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
        b.heading(block.text);
        break;
      case 'text':
        b.text('', bookText(block.text));
        break;
      case 'bible':
        for (const p of block.passages) b.verse({ canonFrom: p.from, canonTo: p.to }, block.versions[0]);
        break;
      case 'quote':
        b.quote(block.anchor);
        break;
      default:
        break;
    }
  }
  return b.entries();
}

export interface PersonalPassage {
  /** The book's title (metadata), else its file name. */
  title: string;
  author: string | null;
  /** The selected text. */
  text: string;
}

/**
 * The text entry of a personal-book passage: the text cut to `PERSONAL_PASSAGE_CHARS` (at a word
 * when it can), the title as the card's kicker and "author: title" as its source line; `cut` says
 * whether the text was longer. Null for an empty selection.
 */
export function personalPassageEntry(p: PersonalPassage, newId: () => string = makeId): { entry: RunText; cut: boolean } | null {
  const text = p.text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return null;
  const chars = Array.from(text);
  let body = text;
  const longer = chars.length > PERSONAL_PASSAGE_CHARS;
  if (longer) {
    const head = chars.slice(0, PERSONAL_PASSAGE_CHARS - 2).join('');
    const space = head.search(/\s\S*$/);
    body = `${(space > PERSONAL_PASSAGE_CHARS * 0.8 ? head.slice(0, space) : head).trimEnd()} …`;
  }
  const title = cut(p.title, MAX_RUN_TITLE);
  const author = cut(p.author ?? '', MAX_RUN_TITLE);
  const source = cut([author, title].filter(Boolean).join(': '), MAX_RUN_TITLE);
  return { entry: { id: newId(), kind: 'text', title, text: body, source }, cut: longer };
}
