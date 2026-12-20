/**
 * A note document on air (docs/livestream/PLAN.md §13.2 item 12,
 * package S4): headings become points, passage links and embedded verses become verse entries,
 * work-quote anchors become quote entries (references only, PLAN §13.4: `{workId, blockId, start,
 * end}` and two labels; the text comes through the guard when taken) and dossier embeds become
 * dossier entries (the free index fields; the excerpt comes through the guard when taken, O9).
 *
 * One group per heading (`group.docId` = `note:<id>`, `group.cueId` = `h<n>`;
 * before the first heading `top`), an outline of the headings before them and a recap after them.
 * Passages appear once per group. Pure: no React, no IPC (the caller passes the works list).
 */
import type { CanonRange } from '../../../app/docTitle';
import { formatReference } from '../../../core/bibleref';
import type { WorkInfo } from '../../../ipc/library';
import type { Anchor, DocJson } from '../../../ipc/user';
import { dossierRefOf } from '../../../panels/notes/dossierEmbed';
import { dossierById } from '../../../panels/slides/dossiers';
import { MAX_QUOTE_REFS, MAX_RUN_ITEMS, MAX_RUN_LABEL, MAX_RUN_TITLE, MAX_TEXT, newId as makeId, type RunItem } from '../../scene/model';
import { pointLabel, refLang } from './ids';
import { cut, GroupBuilder, withOutline } from './sermon';

/** Before the first heading. */
export const TOP_CUE = 'top';

export interface DocSend {
  /** `group.docId` (`noteDocId`, `bookDocId`). */
  docId: string;
  title: string;
  /** Edition of passages without one of their own (passage links). */
  edition: string;
  /** Works of the library, to find a quote anchor's work (`api.listWorks()`). */
  works: readonly Pick<WorkInfo, 'id' | 'slug' | 'lang' | 'title' | 'author'>[];
  /** Language of the dossier index fields and references (de, en, pl). */
  lang: string;
  newId?: () => string;
}

type WorkAnchor = Extract<Anchor, { type: 'work' }>;


/** Collects groups, headings and the quote count of one document (notes, book-builder projects). */
export class DocBuilder {
  readonly groups: GroupBuilder[] = [];
  readonly points: string[] = [];
  private quotes = 0;
  private count = 0;
  private readonly id: () => string;
  constructor(private readonly o: DocSend) {
    this.id = o.newId ?? makeId;
  }
  private get current(): GroupBuilder {
    if (this.groups.length === 0) this.groups.push(new GroupBuilder({ docId: this.o.docId, cueId: TOP_CUE, title: cut(this.o.title, MAX_RUN_LABEL), plannedS: null }, this.id));
    return this.groups[this.groups.length - 1]!;
  }
  heading(text: string): void {
    const title = cut(text.replace(/\s+/g, ' '), MAX_RUN_TITLE);
    if (!title) return;
    this.count += 1;
    const g = new GroupBuilder({ docId: this.o.docId, cueId: `h${this.count}`, title: cut(this.o.title, MAX_RUN_LABEL), plannedS: null }, this.id);
    this.groups.push(g);
    const point = { kind: 'point' as const, number: '', title, sub: '' };
    g.add(point);
    this.points.push(pointLabel(point));
  }
  verse(range: CanonRange, edition?: string | null): void {
    if (range.canonFrom > 0) this.current.verse(edition || this.o.edition, range);
  }
  quote(a: WorkAnchor): void {
    const w = this.o.works.find((x) => x.slug === a.workSlug && x.lang === a.lang);
    if (!w || this.quotes >= MAX_QUOTE_REFS) return;
    this.quotes += 1;
    const start = Math.max(0, Math.round(a.charStart));
    const end = Math.max(start, Math.round(a.charEnd));
    this.current.add({ kind: 'quote', workId: w.id, blockId: a.blockId, start, end: end > start ? end : null, author: cut(w.author ?? '', MAX_RUN_LABEL), work: cut(w.title, MAX_RUN_TITLE) });
  }
  dossier(id: string): void {
    const d = dossierById(id, this.o.lang);
    if (!d) return;
    this.current.add({ kind: 'dossier', dossierId: d.id, title: d.title, question: d.question, reference: formatReference(d.canonFrom, d.canonTo, refLang(this.o.lang), 'short') });
  }
  text(title: string, text: string): void {
    const body = cut(text, MAX_TEXT);
    if (body) this.current.add({ kind: 'text', title: cut(title, MAX_RUN_TITLE), text: body, source: '' });
  }
  entries(): RunItem[] {
    return withOutline(
      this.groups.flatMap((g) => g.items),
      this.points,
      { docId: this.o.docId, title: cut(this.o.title, MAX_RUN_LABEL) },
      this.o.title,
      this.id,
    ).slice(0, MAX_RUN_ITEMS);
  }
}

interface PmNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: PmNode[];
}

const kids = (n: PmNode): PmNode[] => (Array.isArray(n.content) ? n.content : []);
const plain = (n: PmNode): string => (n.type === 'hardBreak' ? ' ' : typeof n.text === 'string' ? n.text : kids(n).map(plain).join(''));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The entries of a note document (TipTap JSON) in document order. */
export function noteEntries(doc: DocJson, o: DocSend): RunItem[] {
  const b = new DocBuilder(o);
  const walk = (n: PmNode) => {
    switch (n.type) {
      case 'heading':
        b.heading(plain(n));
        return;
      case 'verseEmbed': {
        const a = n.attrs?.anchor as Anchor | null | undefined;
        if (a?.type === 'bible') b.verse({ canonFrom: num(a.canonFrom), canonTo: num(a.canonTo) }, a.version);
        else if (a?.type === 'work') b.quote(a);
        return;
      }
      case 'dossierEmbed': {
        const ref = dossierRefOf(n);
        if (ref) b.dossier(ref.id);
        return;
      }
      case 'text': {
        const link = n.marks?.find((m) => m.type === 'passageLink');
        if (link) b.verse({ canonFrom: num(link.attrs?.from), canonTo: num(link.attrs?.to) || num(link.attrs?.from) });
        return;
      }
      default:
        kids(n).forEach(walk);
    }
  };
  walk(doc as PmNode);
  return b.entries();
}
