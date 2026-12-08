/**
 * Dispute dossiers embedded in note documents (`dossierEmbed` node, ADR 0002). The document holds
 * only the reference (dossier id + language; Rust strips anything else on save); the text is
 * resolved through the guard (`dossierApi.embeds`): for display under the dossier read throttle,
 * for Markdown/PDF export under the 30,000-character cap and the dossier export pot. Pure.
 */
import type { ArgumentKind, DossierEmbed, DossierRef } from '../../ipc/dossier';
import type { DocJson } from '../../ipc/api';
import { termLabel } from '../dossier/terms';

export const DOSSIER_EMBED = 'dossierEmbed';

export interface DossierEmbedLabels {
  received: string;
  socinian: string;
  terms: string;
  dossier: string;
  referenceOnly: string;
  kinds: Record<ArgumentKind, string>;
}

interface PmNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: PmNode[];
}

/** The reference of a `dossierEmbed` node, or null. */
export function dossierRefOf(n: PmNode): DossierRef | null {
  if (n.type !== DOSSIER_EMBED) return null;
  const id = n.attrs?.dossierId;
  const lang = n.attrs?.lang;
  return typeof id === 'string' && id && typeof lang === 'string' ? { id, lang } : null;
}

/** Embedded dossiers in document order (the order `noteMarkdown`/`notePdfBlocks` consume them). */
export function noteDossierRefs(doc: DocJson): DossierRef[] {
  const out: DossierRef[] = [];
  const walk = (n: PmNode) => {
    const r = dossierRefOf(n);
    if (r) out.push(r);
    else (Array.isArray(n.content) ? n.content : []).forEach(walk);
  };
  walk(doc as PmNode);
  return out;
}

/** One line of an exported dossier. */
export interface DossierLine {
  kind: 'heading' | 'paragraph' | 'bullet';
  text: string;
}

/** The export lines of a resolved dossier; without granted text only its source line. */
export function dossierLines(e: DossierEmbed | undefined, ref: DossierRef, labels: DossierEmbedLabels): DossierLine[] {
  const source = `${labels.dossier}: ${[e?.title, e?.label].filter(Boolean).join(' · ') || ref.id} · socinusstudio://dossier/${ref.id}`;
  if (!e || e.error || !e.socinian) return [{ kind: 'paragraph', text: `${source} (${labels.referenceOnly})` }];
  const out: DossierLine[] = [];
  if (e.common) out.push({ kind: 'heading', text: labels.received }, { kind: 'paragraph', text: e.common });
  out.push({ kind: 'heading', text: labels.socinian }, { kind: 'paragraph', text: e.socinian.summary });
  for (const a of e.socinian.arguments) out.push({ kind: 'bullet', text: `${labels.kinds[a.kind]}: ${a.text}` });
  if (e.terms.length > 0) {
    out.push({ kind: 'heading', text: labels.terms });
    for (const t of e.terms) out.push({ kind: 'bullet', text: termLabel(t) + (t.note ? ` — ${t.note}` : '') });
  }
  out.push({ kind: 'paragraph', text: source });
  return out;
}
