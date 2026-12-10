/**
 * Export of a grammar search hit list (Markdown and the PDF document template): reference, the
 * verse in the original language with the matched words marked, and the STEPBible attribution.
 * The text is open data (TAGNT/TAHOT, CC BY 4.0); the export still goes through the usual save
 * paths (`user_save_markdown`, `pdf_save` with a save ticket). Pure.
 */
import type { PdfDocBlock, Seg } from '../../../ipc/api';

/** Most verses one export contains. */
export const EXPORT_MAX = 500;

export interface ExportHit {
  ref: string;
  segs: Seg[];
}

export interface ExportInput {
  title: string;
  /** The query in text form. */
  query: string;
  /** "12 verses, 14 hits · Gospels". */
  summary: string;
  /** Shown when the list was cut at `EXPORT_MAX`. */
  cut: string | null;
  hits: ExportHit[];
  attribution: string;
}

const mdEscape = (s: string) => s.replace(/([\\*_`[\]#<>|])/g, '\\$1');

export function hitMarkdown(h: ExportHit): string {
  return h.segs.map((s) => (s.h ? `**${mdEscape(s.t)}**` : mdEscape(s.t))).join('');
}

/** Plain text with the matched words in ‹ › (the PDF template has no inline styles). */
export function hitPlain(h: ExportHit): string {
  return h.segs.map((s) => (s.h ? `‹${s.t}›` : s.t)).join('');
}

export function exportMarkdown(input: ExportInput): string {
  return [
    `# ${mdEscape(input.title)}`,
    '',
    `\`${input.query.replace(/`/g, "'")}\``,
    '',
    input.summary,
    ...(input.cut ? ['', input.cut] : []),
    '',
    ...input.hits.map((h) => `- **${mdEscape(h.ref)}** ${hitMarkdown(h)}`),
    '',
    `*${input.attribution}*`,
    '',
  ].join('\n');
}

export function exportBlocks(input: ExportInput): PdfDocBlock[] {
  return [
    { kind: 'paragraph', level: 0, text: input.query },
    { kind: 'paragraph', level: 0, text: input.summary },
    ...(input.cut ? [{ kind: 'paragraph' as const, level: 0, text: input.cut }] : []),
    ...input.hits.map<PdfDocBlock>((h) => ({ kind: 'bullet', level: 0, text: `${h.ref}  ${hitPlain(h)}` })),
    { kind: 'paragraph', level: 0, text: input.attribution },
  ];
}
