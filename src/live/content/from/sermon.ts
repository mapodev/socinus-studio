/**
 * A sermon on air (docs/livestream/PLAN.md §13.3 "Linked run", package S4): its run sheet as
 * run-sheet entries, one group per cue (`group.docId` = `sermon:<document id>`, `group.cueId` =
 * the cue's id), so the Live Studio and the prompter can follow each other.
 *
 * - **point:** the point as a lower third, then a verse entry for every passage of its items in
 *   speaking order (references typed in the text, then the chips), each passage once per group;
 * - **reading:** its passages as verse entries;
 * - **illustration:** a text card with the illustration's text;
 * - **song, prayer, announcement** (and cues without passages): a point with the cue kind as its
 *   number and the cue title;
 * - an outline entry before the first cue and a recap entry after the last (`OUTLINE_CUE`,
 *   `RECAP_CUE`), when the sermon has points.
 *
 * The cue's own notes and the notes to self of its items go into the first entry's `notes` (the
 * speaker's, never painted). Pure: no React, no IPC; the entries are cleaned again when they travel.
 */
import { refLangOf, type CanonRange } from '../../../app/docTitle';
import { itemNumbers, parseChips, type SermonDoc, type SermonItem } from '../../../panels/sermon/model';
import { cueItems, PASSAGE_SRC, type Cue, type RunSheet } from '../../../panels/sermon/runsheet';
import { OUTLINE_CUE, pointLabel, RECAP_CUE, sermonDocId } from './ids';
import { MAX_OUTLINE_POINTS, MAX_RUN_ITEMS, MAX_RUN_LABEL, MAX_RUN_NOTES, MAX_TEXT, newId as makeId, type RunGroup, type RunItem, type RunItemOf, type RunKind } from '../../scene/model';

export interface SermonSend {
  /** The sermon's document id. */
  docId: number;
  title: string;
  /** Edition of the verse entries (the sermon's; a module edition falls back in the Live Studio). */
  edition: string;
  /** Translated text (the cue kinds `runsheet.kind.*`). */
  t: (key: string) => string;
  newId?: () => string;
}

/** An entry without its envelope (`id`, `group`, `notes`). */
export type RunPayload = { [K in RunKind]: Omit<RunItemOf<K>, 'id' | 'group' | 'notes'> }[RunKind];

/** At most `max` characters (code points), trimmed. */
export const cut = (s: string, max: number): string => {
  const chars = Array.from(s.trim());
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
};

/** A canon range as a verse entry's pair. */
const pairOf = (r: CanonRange): [number, number] => [Math.min(r.canonFrom, r.canonTo), Math.max(r.canonFrom, r.canonTo)];

/** Collects the entries of one group: verse passages once each, notes on the first entry. */
export class GroupBuilder {
  readonly items: RunItem[] = [];
  private readonly seen = new Set<string>();
  constructor(
    readonly group: RunGroup,
    private readonly id: () => string,
    private notes = '',
  ) {}
  /** Adds an entry (the group's notes go on the first). */
  add(item: RunPayload): void {
    const entry = { ...item, id: this.id(), group: this.group } as RunItem;
    const notes = cut(this.notes, MAX_RUN_NOTES);
    if (this.items.length === 0 && notes) entry.notes = notes;
    this.items.push(entry);
  }
  /** Adds a verse entry unless the group has that passage already. */
  verse(edition: string, range: CanonRange): void {
    const [from, to] = pairOf(range);
    const key = `${from}-${to}`;
    if (from <= 0 || this.seen.has(key)) return;
    this.seen.add(key);
    this.add({ kind: 'verse', ranges: [[from, to]], edition });
  }
  /** Notes added before the first entry go on it. */
  addNotes(text: string): void {
    const t = text.trim();
    if (t) this.notes = this.notes ? `${this.notes}\n\n${t}` : t;
  }
}

/** Passages of a cue's items in speaking order: typed references, then chips (notes to self are not spoken). */
function itemPassages(items: readonly SermonItem[], lang: SermonDoc['lang']): CanonRange[] {
  const out: CanonRange[] = [];
  for (const it of items) {
    if (it.kind === 'note') continue;
    out.push(...parseChips(it.text, refLangOf(lang)), ...it.refs);
  }
  return out;
}

/** The entries of a sermon's run sheet (empty when it has no cues). */
export function sermonEntries(doc: SermonDoc, sheet: RunSheet, o: SermonSend): RunItem[] {
  const id = o.newId ?? makeId;
  const docId = sermonDocId(o.docId);
  const title = cut(o.title, MAX_RUN_LABEL);
  const numbering = itemNumbers(doc.items, doc.numbering);
  const numbers = new Map(doc.items.map((it, i) => [it.id, numbering[i] ?? '']));
  const byCue = cueItems(doc, sheet);
  const groups: GroupBuilder[] = [];
  const points: string[] = [];
  const groupOf = (c: Cue) => ({ docId, cueId: c.id, title, plannedS: c.plannedS });

  for (const c of sheet.cues) {
    const items = byCue.get(c.id) ?? [];
    const g = new GroupBuilder(groupOf(c), id);
    g.addNotes(c.notes ?? '');
    for (const it of items) if (it.kind === 'note') g.addNotes(it.text);
    const kindName = o.t(`runsheet.kind.${c.kind}`);
    const named = () => g.add({ kind: 'point', number: kindName, title: c.title, sub: '' });
    switch (c.kind) {
      case 'point': {
        const number = c.src && c.src !== PASSAGE_SRC ? (numbers.get(c.src) ?? '') : '';
        const point = { kind: 'point' as const, number, title: c.title || kindName, sub: '' };
        g.add(point);
        points.push(pointLabel(point));
        for (const r of itemPassages(items, doc.lang)) g.verse(o.edition, r);
        break;
      }
      case 'reading':
        for (const r of c.refs ?? []) g.verse(o.edition, r);
        if (g.items.length === 0) named();
        break;
      case 'illustration': {
        const text = items
          .filter((it) => it.kind !== 'note')
          .map((it) => it.text.trim())
          .filter(Boolean)
          .join('\n\n');
        g.add({ kind: 'text', title: kindName, text: cut(text || c.title, MAX_TEXT), source: '' });
        break;
      }
      default:
        named();
    }
    groups.push(g);
  }

  return withOutline(
    groups.flatMap((g) => g.items),
    points,
    { docId, title },
    o.title,
    id,
  );
}

/**
 * `entries` with an outline entry before them and a recap entry after them when there are points
 * (at most `MAX_OUTLINE_POINTS`), within `MAX_RUN_ITEMS` (the recap is kept).
 */
export function withOutline(entries: readonly RunItem[], points: readonly string[], doc: { docId: string; title: string }, title: string, id: () => string): RunItem[] {
  const listed = points.map((p) => p.trim()).filter(Boolean).slice(0, MAX_OUTLINE_POINTS);
  if (listed.length === 0) return entries.slice(0, MAX_RUN_ITEMS);
  const entry = (cueId: string): RunItem => ({ id: id(), kind: 'outline', title: title.trim(), points: listed, active: null, group: { docId: doc.docId, cueId, title: doc.title, plannedS: null } });
  return [entry(OUTLINE_CUE), ...entries.slice(0, MAX_RUN_ITEMS - 2), entry(RECAP_CUE)];
}
