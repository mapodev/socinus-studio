/**
 * Export of a note document (B35): ProseMirror JSON → Markdown and → blocks of the PDF template
 * `document`. Embedded passages are exported through their anchors: `noteExportAnchors` lists them
 * in document order, the caller resolves them with `userApi.exportQuotes` (export guard) and
 * `noteMarkdown` takes the results in the same order. Embedded dispute dossiers likewise:
 * `noteDossierRefs` lists them, the caller resolves them with `dossierApi.embeds(…, 'export')`
 * (cap and dossier export pot in Rust) and passes the results in the same order. Pure.
 */
import type { Anchor, DocJson, ExportedQuote, PdfDocBlock } from '../../ipc/api';
import type { DossierEmbed } from '../../ipc/dossier';
import { dossierLines, dossierRefOf, type DossierEmbedLabels } from './dossierEmbed';

/** Resolved dossiers of a document (`noteDossierRefs` order) and the labels to print them. */
export interface ExportDossiers {
  embeds: readonly (DossierEmbed | undefined)[];
  labels: DossierEmbedLabels;
}

interface PmNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: PmNode[];
}

function children(n: PmNode): PmNode[] {
  return Array.isArray(n.content) ? n.content : [];
}

function anchorOf(n: PmNode): Anchor | null {
  const a = n.attrs?.anchor;
  return a && typeof a === 'object' && 'type' in a ? (a as Anchor) : null;
}

/** Plain text of an inline run, Markdown marks optional. */
function inline(nodes: PmNode[], md: boolean): string {
  return nodes
    .map((n) => {
      if (n.type === 'hardBreak') return md ? '  \n' : '\n';
      // Wiki links (V040 §1) keep their form in Markdown; plain text shows the label.
      if (n.type === 'wikiLink') {
        const label = typeof n.attrs?.label === 'string' ? n.attrs.label : '';
        return md ? `[[${label}]]` : label;
      }
      let t = n.text ?? '';
      if (!md || !t) return t;
      const marks = new Set((n.marks ?? []).map((m) => m.type));
      if (marks.has('bold')) t = `**${t}**`;
      if (marks.has('italic')) t = `*${t}*`;
      return t;
    })
    .join('');
}

/**
 * Automatic title of a note (FEATURES L65): the first heading, else the first line of text
 * (≤ 60 characters, cut at a word), else the first embedded passage (`embedLabel`), else `null`.
 */
export function noteAutoTitle(doc: DocJson, embedLabel: (a: Anchor) => string): string | null {
  let heading = null as string | null;
  let line = null as string | null;
  let embed = null as Anchor | null;
  const walk = (n: PmNode) => {
    if (n.type === 'heading' && heading == null) {
      const t = inline(children(n), false).trim();
      if (t) heading = t;
      return;
    }
    if (n.type === 'paragraph' && line == null) {
      const t = inline(children(n), false).split('\n')[0]!.trim();
      if (t) line = t;
      return;
    }
    if (n.type === 'verseEmbed') {
      embed ??= anchorOf(n);
      return;
    }
    children(n).forEach(walk);
  };
  walk(doc as PmNode);
  const shorten = (s: string) => {
    if (s.length <= 60) return s;
    const cut = s.slice(0, 60);
    const space = cut.lastIndexOf(' ');
    return `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, '')} …`;
  };
  if (heading) return shorten(heading);
  if (line) return shorten(line);
  return embed ? embedLabel(embed) : null;
}

/** Embedded passages in document order. */
export function noteExportAnchors(doc: DocJson): Anchor[] {
  const out: Anchor[] = [];
  const walk = (n: PmNode) => {
    if (n.type === 'verseEmbed') {
      const a = anchorOf(n);
      if (a) out.push(a);
      return;
    }
    children(n).forEach(walk);
  };
  walk(doc as PmNode);
  return out;
}

/** The document as Markdown; `resolved` are the export texts of `noteExportAnchors(doc)`. */
export function noteMarkdown(
  doc: DocJson,
  title: string,
  resolved: readonly (ExportedQuote | undefined)[],
  referenceOnly: string,
  dossiers?: ExportDossiers,
): string {
  let k = 0;
  let d = 0;
  const lines: string[] = [`# ${title}`, ''];
  const block = (n: PmNode, prefix: string, listDepth: number) => {
    switch (n.type) {
      case 'heading': {
        const level = Math.max(1, Math.min(5, Number(n.attrs?.level ?? 1))) + 1;
        lines.push(`${'#'.repeat(level)} ${inline(children(n), false)}`, '');
        return;
      }
      case 'paragraph': {
        const text = inline(children(n), true);
        lines.push(text ? text.split('\n').map((l) => prefix + l).join('\n') : prefix.trimEnd());
        if (!prefix) lines.push('');
        return;
      }
      case 'blockquote':
        children(n).forEach((c) => block(c, `${prefix}> `, listDepth));
        return;
      case 'bulletList':
      case 'orderedList': {
        let i = Number(n.attrs?.start ?? 1);
        for (const item of children(n)) {
          const marker = n.type === 'bulletList' ? '- ' : `${i++}. `;
          const [first, ...rest] = children(item);
          if (first?.type === 'paragraph') lines.push(`${prefix}${marker}${inline(children(first), true)}`);
          else if (first) block(first, prefix, listDepth + 1);
          for (const r of rest) block(r, `${prefix}   `, listDepth + 1);
        }
        if (listDepth === 0) lines.push('');
        return;
      }
      case 'verseEmbed': {
        const r = resolved[k++];
        const fallback = typeof n.attrs?.text === 'string' ? (n.attrs.text as string) : null;
        const text = r?.text ?? (r?.protected ? null : fallback);
        if (text) {
          lines.push(...text.split('\n').map((l) => `${prefix}> ${l}`), `${prefix}> — ${r?.citation ?? ''}`.trimEnd(), '');
        } else {
          lines.push(`${prefix}> *${r?.citation ?? ''}* (${referenceOnly})`, '');
        }
        return;
      }
      case 'dossierEmbed': {
        const ref = dossierRefOf(n);
        if (!ref) return;
        const e = dossiers?.embeds[d++];
        if (!dossiers) return;
        for (const l of dossierLines(e, ref, dossiers.labels)) {
          if (l.kind === 'heading') lines.push(`${prefix}#### ${l.text}`, '');
          else if (l.kind === 'bullet') lines.push(`${prefix}- ${l.text}`);
          else lines.push(`${prefix}${l.text}`, '');
        }
        lines.push('');
        return;
      }
      case 'horizontalRule':
        lines.push('---', '');
        return;
      default:
        children(n).forEach((c) => block(c, prefix, listDepth));
    }
  };
  children(doc as PmNode).forEach((n) => block(n, '', 0));
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/** Blocks of the PDF template `document` (own text; embedded passages by anchor only). */
export function notePdfBlocks(doc: DocJson, dossiers?: ExportDossiers): PdfDocBlock[] {
  const out: PdfDocBlock[] = [];
  let d = 0;
  const walk = (n: PmNode, depth: number, inQuote: boolean) => {
    switch (n.type) {
      case 'heading':
        out.push({ kind: 'heading', level: Number(n.attrs?.level ?? 1), text: inline(children(n), false) });
        return;
      case 'paragraph':
        out.push({ kind: inQuote ? 'quote' : 'paragraph', level: 0, text: inline(children(n), false) });
        return;
      case 'blockquote':
        children(n).forEach((c) => walk(c, depth, true));
        return;
      case 'bulletList':
      case 'orderedList': {
        let i = Number(n.attrs?.start ?? 1);
        for (const item of children(n)) {
          const [first, ...rest] = children(item);
          const text = first?.type === 'paragraph' ? inline(children(first), false) : '';
          out.push(
            n.type === 'bulletList' ? { kind: 'bullet', level: depth + 1, text } : { kind: 'ordered', level: depth + 1, text: `${i}. ${text}` },
          );
          i += 1;
          for (const r of first?.type === 'paragraph' ? rest : children(item)) walk(r, depth + 1, inQuote);
        }
        return;
      }
      case 'verseEmbed': {
        const anchor = anchorOf(n);
        if (anchor) out.push({ kind: 'embed', level: 0, text: '', anchor });
        return;
      }
      case 'dossierEmbed': {
        const ref = dossierRefOf(n);
        if (!ref) return;
        const e = dossiers?.embeds[d++];
        if (!dossiers) return;
        for (const l of dossierLines(e, ref, dossiers.labels)) {
          out.push(l.kind === 'heading' ? { kind: 'heading', level: 3, text: l.text } : { kind: l.kind, level: l.kind === 'bullet' ? depth + 1 : 0, text: l.text });
        }
        return;
      }
      default:
        children(n).forEach((c) => walk(c, depth, inQuote));
    }
  };
  children(doc as PmNode).forEach((n) => walk(n, 0, false));
  return out;
}
