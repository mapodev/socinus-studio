/**
 * The rebuttal as a note document (FEATURES N02): ProseMirror JSON for the notes panel, which
 * exports it as Markdown or PDF through the existing paths (`app/docExport.ts`). Pure.
 *
 * Content protection: work passages go in as `verseEmbed` nodes with a work anchor and **no text**
 * (Rust strips text of protected anchors anyway; display and export resolve them through the
 * guard). Footnote citations without a block range stay a citation line. Bible passages embed the
 * first free edition's text, as the note editor does. Dossier text (Socinian answer, received
 * summary, key-term notes) goes in as a `dossierEmbed` node with **no text** either: dossier id and
 * language only (Rust strips anything else); the note view and the export resolve it through the
 * guard (ADR 0002). Only the index data (title, label, question) is written as text.
 */
import type { ContextHit } from '../../ipc/context';
import type { ArgumentKind, Rebuttal, RebuttalEntry, WorkAnchor } from '../../ipc/dossier';
import type { DocJson } from '../../ipc/api';
import { refLabel } from '../work/refs';
import { termLabel } from '../dossier/terms';
import { DOSSIER_EMBED } from '../notes/dossierEmbed';

export interface RebuttalLabels {
  intro: string;
  received: string;
  socinian: string;
  terms: string;
  renderings: string;
  works: string;
  dossier: string;
  noDossier: string;
  kinds: Record<ArgumentKind, string>;
}

/** Work passages loaded for an entry (what the user saw; more only if they asked for more). */
export interface EntryWorks {
  hits: ContextHit[];
  anchors: (WorkAnchor | null)[];
}

type Node = Record<string, unknown>;

const text = (t: string): Node => ({ type: 'text', text: t });
const para = (t: string): Node => (t ? { type: 'paragraph', content: [text(t)] } : { type: 'paragraph' });
const heading = (level: number, t: string): Node => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const bullets = (items: string[]): Node => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [para(i)] })) });
const embed = (anchor: object, t: string | null): Node => ({ type: 'verseEmbed', attrs: { anchor, text: t } });
const dossierEmbed = (dossierId: string, lang: string): Node => ({ type: DOSSIER_EMBED, attrs: { dossierId, lang } });

function citation(h: ContextHit): string {
  return [h.workAuthor, h.workTitle].filter(Boolean).join(', ') + (h.sectionTitle ? ` – ${h.sectionTitle}` : '');
}

function entryNodes(e: RebuttalEntry, works: EntryWorks | undefined, labels: RebuttalLabels, lang: string): Node[] {
  const out: Node[] = [];
  const ref = refLabel(e.canonFrom, e.canonTo, lang);
  out.push(heading(2, e.dossier ? `${ref} — ${e.dossier.title}` : ref));
  const first = e.renderings.find((r) => r.verses.length > 0);
  if (first) {
    const last = first.verses[first.verses.length - 1]!;
    out.push(embed({ type: 'bible', version: first.version, canonFrom: first.verses[0]!.canonId, canonTo: last.canonId }, first.verses.map((v) => v.text).join(' ')));
  }
  const d = e.dossier;
  if (d) {
    out.push(para(d.question));
    // Granted dossier text: reference only (answer, received reading and key-term notes).
    if (d.socinian) out.push(dossierEmbed(d.id, lang));
    else out.push(para(`${labels.dossier}: ${d.title} · ${d.label} · socinusstudio://dossier/${d.id}`));
  } else {
    out.push(para(labels.noDossier));
  }
  // Key terms of a dossier travel inside its embed (their notes are dossier text).
  if (e.terms.length > 0 && !d?.socinian) {
    out.push(heading(3, labels.terms), bullets(e.terms.map((t) => termLabel(t) + (t.note ? ` — ${t.note}` : ''))));
  }
  if (e.renderings.length > 1) {
    out.push(heading(3, labels.renderings), bullets(e.renderings.map((r) => `${r.version}: ${r.verses.map((v) => v.text).join(' ')}`)));
  }
  if (works && works.hits.length > 0) {
    out.push(heading(3, labels.works));
    works.hits.forEach((h, i) => {
      const a = works.anchors[i];
      out.push(a ? embed(a, null) : para(citation(h)));
    });
  }
  return out;
}

/** The whole document; `works` holds the loaded work passages per entry index. */
export function rebuttalDoc(r: Rebuttal, works: ReadonlyMap<number, EntryWorks>, labels: RebuttalLabels, lang: string): DocJson {
  const content: Node[] = [para(labels.intro)];
  r.entries.forEach((e, i) => content.push(...entryNodes(e, works.get(i), labels, lang)));
  return { type: 'doc', content };
}

/** Title of the document: the first passages ("Response: John 1:1, John 10:30, …"). */
export function rebuttalTitle(r: Rebuttal, prefix: string, lang: string): string {
  const refs = r.entries.slice(0, 3).map((e) => refLabel(e.canonFrom, e.canonTo, lang));
  return `${prefix}: ${refs.join(', ')}${r.entries.length > 3 ? ' …' : ''}`;
}
