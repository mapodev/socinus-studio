/**
 * Export of note documents, Bible studies and sermons (FEATURES B35) as Markdown and PDF.
 *
 * Markdown: the anchors of the document are resolved in one `userApi.exportQuotes` call (one
 * check of the export rule for the whole file, like a PDF); protected passages it does not grant
 * stay references with citation. PDF: the typed document goes to the Typst module as references
 * (`document`, `handout` or `sermon` template); Rust fetches and guards the texts itself.
 */
import { api, userApi, type Anchor, type DocJson, type ExportedQuote, type NoteDocument, type PdfAnyTemplate, type PdfData, type PdfOptions, type PdfSaved } from '../ipc/api';
import { noteExportAnchors, noteMarkdown, notePdfBlocks } from '../panels/notes/noteExport';
import { parseStudy, studyExportAnchors, studyMarkdown, studyPdfData } from '../panels/study/model';
import { parseSermon, sermonExportAnchors, sermonMarkdown, sermonPdfData, type SermonLabels } from '../panels/sermon/model';
import { rangeLabel } from './docTitle';
import type { UiLang } from './i18n';

/** Same limit as `RESOLVE_LIMIT` in src-tauri/src/commands/user.rs. */
const RESOLVE_LIMIT = 50;

export interface ExportContext {
  lang: UiLang;
  defaultVersion: string;
  /** Studies: leader version (answers, notes) or participant version. */
  leader: boolean;
  /** "reference only" hint for passages kept as reference (notes). */
  referenceOnly: string;
  sermon: SermonLabels;
}

async function resolve(anchors: Anchor[], defaultVersion: string): Promise<(ExportedQuote | undefined)[]> {
  if (anchors.length === 0) return [];
  return userApi.exportQuotes(anchors.slice(0, RESOLVE_LIMIT), defaultVersion);
}

/** The Markdown text of a document. */
export async function documentMarkdown(d: NoteDocument, ctx: ExportContext): Promise<string> {
  if (d.kind === 'study') {
    const s = parseStudy(d.doc);
    if (!s) throw new Error('invalid study');
    return studyMarkdown(s, d.title, rangeLabel(s.passage, s.lang), await resolve(studyExportAnchors(s), s.version), ctx.leader);
  }
  if (d.kind === 'sermon') {
    const s = parseSermon(d.doc);
    if (!s) throw new Error('invalid sermon');
    return sermonMarkdown(s, d.title, ctx.sermon, await resolve(sermonExportAnchors(s), s.version || ctx.defaultVersion));
  }
  const doc = d.doc as DocJson;
  return noteMarkdown(doc, d.title, await resolve(noteExportAnchors(doc), ctx.defaultVersion), ctx.referenceOnly);
}

/** Writes the document as Markdown to a file chosen in the save dialog; the path or `null`. */
export async function saveMarkdown(d: NoteDocument, ctx: ExportContext): Promise<string | null> {
  return userApi.saveMarkdown(d.title, await documentMarkdown(d, ctx));
}

/** Template and data of the PDF of a document. */
export function documentPdf(d: NoteDocument, leader: boolean): { template: PdfAnyTemplate; data: PdfData } {
  if (d.kind === 'study') {
    const s = parseStudy(d.doc);
    if (!s) throw new Error('invalid study');
    return { template: 'handout', data: studyPdfData(s, d.title, leader) };
  }
  if (d.kind === 'sermon') {
    const s = parseSermon(d.doc);
    if (!s) throw new Error('invalid sermon');
    return { template: 'sermon', data: sermonPdfData(s, d.title) };
  }
  return { template: 'document', data: { title: d.title, passages: [], versions: [], blocks: notePdfBlocks(d.doc as DocJson) } };
}

export function pdfOptions(lang: UiLang): PdfOptions {
  return { paper: 'a4', marginMm: 22, fontSize: 10.5, columns: 1, toc: false, lang };
}

function fileName(title: string): string {
  const stem = title.replace(/[^\p{L}\p{N} -]/gu, '_').slice(0, 80).trim();
  return `${stem || 'Socinus-Studio'}.pdf`;
}

/** Saves the PDF to a file chosen in the save dialog; `null` if cancelled. */
export async function savePdf(d: NoteDocument, ctx: Pick<ExportContext, 'lang' | 'leader'>, suffix = ''): Promise<PdfSaved | null> {
  const { template, data } = documentPdf(d, ctx.leader);
  const path = await api.pickPdfPath(fileName(suffix ? `${d.title} – ${suffix}` : d.title));
  if (!path) return null;
  return api.pdfSave(template, data, pdfOptions(ctx.lang), path);
}

/** Opens the PDF in the system viewer (print from there). */
export async function printPdf(d: NoteDocument, ctx: Pick<ExportContext, 'lang' | 'leader'>): Promise<PdfSaved> {
  const { template, data } = documentPdf(d, ctx.leader);
  return api.pdfOpen(template, data, pdfOptions(ctx.lang));
}
