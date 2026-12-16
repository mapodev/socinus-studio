/**
 * Instant details (feature 08 gaps), pure part: which elements show a details card on hover, focus or
 * Alt+Enter (`RefHoverCard.tsx`), and what they point at. One host for every kind, so all cards
 * share the same delay, keys and placement:
 * - Bible passages: `data-passage-from`/`-to` (`refAttrs`), and note wiki links to a passage;
 * - words (Greek/Hebrew lemma by Strong number), authors, works, Bible books and dispute dossiers:
 *   `data-instant="<kind>:<id>"` (`instantAttrs`).
 * Cards show reference data only (lexicon, catalogue metadata, the dossier question, free Bible
 * editions); never text of the protected works.
 */
import type { Testament } from '../ipc/api';
import { LINK_GROUPS, type LinkGroup } from './store';

/** Rest time before a card opens (every kind). */
export const INSTANT_SHOW_DELAY = 380;
/** Grace time after leaving a target or card. */
export const INSTANT_HIDE_DELAY = 220;

export type InstantKind = 'word' | 'author' | 'work' | 'book' | 'dossier';

export type InstantTarget =
  | { kind: 'passage'; from: number; to: number; group: LinkGroup }
  | { kind: 'word'; testament: Testament; number: number }
  | { kind: 'author'; name: string }
  | { kind: 'work'; id: number }
  | { kind: 'book'; book: number; group: LinkGroup }
  | { kind: 'dossier'; id: string };

/** Elements that show a card. */
export const TARGET_SELECTOR = '[data-passage-from], [data-instant], a[data-wiki-target="ref"][data-wiki-from]';

/** Upper bound of an id in `data-instant` (author names, dossier ids). */
const MAX_ID = 200;

/** Attributes that make an element show a details card (hover, focus, Alt+Enter). */
export function instantAttrs(kind: InstantKind, id: string | number): Record<string, string> {
  return { 'data-instant': `${kind}:${String(id).slice(0, MAX_ID)}` };
}

/** Card for a Greek (NT) or Hebrew (OT) lemma. */
export function wordAttrs(testament: Testament, strong: number): Record<string, string> {
  return instantAttrs('word', `${testament === 'OT' ? 'H' : 'G'}${strong}`);
}

function groupOf(el: Element): LinkGroup {
  // The group may sit on the element or on a container (a whole work text).
  const g = el.closest('[data-passage-group]')?.getAttribute('data-passage-group') as LinkGroup | null | undefined;
  return g && LINK_GROUPS.includes(g) ? g : 'A';
}

/** Parses `data-instant` (and the passage attributes); null for anything malformed. */
export function parseInstant(value: string | null | undefined, group: LinkGroup = 'A'): InstantTarget | null {
  if (!value) return null;
  const i = value.indexOf(':');
  if (i <= 0) return null;
  const kind = value.slice(0, i);
  const id = value.slice(i + 1).trim();
  if (!id || id.length > MAX_ID) return null;
  switch (kind) {
    case 'word': {
      const m = /^([GH])(\d{1,5})$/i.exec(id);
      return m ? { kind: 'word', testament: m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT', number: Number(m[2]) } : null;
    }
    case 'author':
      return { kind: 'author', name: id };
    case 'work': {
      const n = Number(id);
      return Number.isInteger(n) && n > 0 ? { kind: 'work', id: n } : null;
    }
    case 'book': {
      const n = Number(id);
      return Number.isInteger(n) && n >= 1 && n <= 66 ? { kind: 'book', book: n, group } : null;
    }
    case 'dossier':
      return /^[a-z0-9-]+$/i.test(id) ? { kind: 'dossier', id } : null;
    default:
      return null;
  }
}

function passage(fromRaw: string | null, toRaw: string | null, group: LinkGroup): InstantTarget | null {
  const from = Number(fromRaw);
  const to = Number(toRaw ?? fromRaw);
  if (!Number.isFinite(from) || from <= 0) return null;
  return { kind: 'passage', from, to: Number.isFinite(to) && to >= from ? to : from, group };
}

/** What a target element points at. */
export function targetOf(el: Element): InstantTarget | null {
  const group = groupOf(el);
  if (el.hasAttribute('data-passage-from')) return passage(el.getAttribute('data-passage-from'), el.getAttribute('data-passage-to'), group);
  if (el.hasAttribute('data-instant')) return parseInstant(el.getAttribute('data-instant'), group);
  if (el.getAttribute('data-wiki-target') === 'ref') return passage(el.getAttribute('data-wiki-from'), el.getAttribute('data-wiki-to'), group);
  return null;
}

/** Same target (the card stays instead of reloading). */
export function targetKey(t: InstantTarget): string {
  switch (t.kind) {
    case 'passage':
      return `passage:${t.from}-${t.to}`;
    case 'word':
      return `word:${t.testament}${t.number}`;
    case 'author':
      return `author:${t.name}`;
    case 'work':
      return `work:${t.id}`;
    case 'book':
      return `book:${t.book}`;
    case 'dossier':
      return `dossier:${t.id}`;
  }
}

/**
 * The target for the keyboard (Alt+Enter): the focused element or its ancestor, else the target
 * at the caret (a passage link inside the note editor, which keeps the focus itself).
 */
export function keyboardTarget(doc: Document = document): Element | null {
  const active = doc.activeElement;
  const fromFocus = active?.closest?.(TARGET_SELECTOR);
  if (fromFocus) return fromFocus;
  const sel = doc.getSelection?.();
  const node = sel?.focusNode;
  const el = node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null;
  const atCaret = el?.closest(TARGET_SELECTOR);
  // Only inside the focused element (not a stale selection elsewhere).
  return atCaret && active && active !== doc.body && active.contains(atCaret) ? atCaret : null;
}
