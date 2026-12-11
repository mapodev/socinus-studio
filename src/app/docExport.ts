/**
 * Export of note documents, Bible studies and sermons (FEATURES B35) as Markdown and PDF.
 *
 * Markdown: the anchors of the document are resolved in one `userApi.exportQuotes` call (one
 * check of the export rule for the whole file, like a PDF); protected passages it does not grant
 * stay references with citation. PDF: the typed document goes to the Typst module as references
 * (`document`, `handout` or `sermon` template); Rust fetches and guards the texts itself.
 * Dispute dossiers embedded in notes are resolved for both in one `dossierApi.embeds(…, 'export')`
 * call (30,000 characters per export, dossier export pot; ADR 0002).
 */
import { api, userApi, type Anchor, type DocJson, type ExportedQuote, type NoteDocument, type PdfAnyTemplate, type PdfData, type PdfOptions, type PdfSaved } from '../ipc/api';
import { noteExportAnchors, noteMarkdown, notePdfBlocks, type ExportDossiers } from '../panels/notes/noteExport';
import { noteDossierRefs, type DossierEmbedLabels } from '../panels/notes/dossierEmbed';
import { dossierApi } from '../ipc/dossier';
import '../panels/dossier/texts';
import '../panels/rebuttal/texts';
import { parseStudy, studyExportAnchors, studyMarkdown, studyPdfData } from '../panels/study/model';
import { parseSermon, sermonExportAnchors, sermonMarkdown, sermonPdfData, type SermonLabels } from '../panels/sermon/model';
import { rangeLabel } from './docTitle';
import { translate, type UiLang } from './i18n';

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

/** Same limit as `EMBEDS_PER_CALL` in src-tauri/src/commands/dossier.rs. */
const DOSSIERS_PER_EXPORT = 40;

function dossierLabels(lang: UiLang): DossierEmbedLabels {
  const tr = (key: string) => translate(lang, key);
  return {
    received: tr('rebuttal.received'),
    socinian: tr('rebuttal.socinian'),
    terms: tr('rebuttal.terms'),
    dossier: tr('rebuttal.dossier'),
    referenceOnly: tr('doc.referenceOnly'),
    kinds: { grammar: tr('dossier.kind.grammar'), context: tr('dossier.kind.context'), parallel: tr('dossier.kind.parallel'), text: tr('dossier.kind.text') },
  };
}

/** Text of the dossiers embedded in a note, granted for this export (beyond the cap: reference). */
async function exportDossiers(doc: DocJson, lang: UiLang): Promise<ExportDossiers | undefined> {
  const refs = noteDossierRefs(doc);
  if (refs.length === 0) return undefined;
  return { embeds: await dossierApi.embeds(refs.slice(0, DOSSIERS_PER_EXPORT), 'export'), labels: dossierLabels(lang) };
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
  return noteMarkdown(doc, d.title, await resolve(noteExportAnchors(doc), ctx.defaultVersion), ctx.referenceOnly, await exportDossiers(doc, ctx.lang));
}

/** Writes the document as Markdown to a file chosen in the save dialog; the path or `null`. */
export async function saveMarkdown(d: NoteDocument, ctx: ExportContext): Promise<string | null> {
  return userApi.saveMarkdown(d.title, await documentMarkdown(d, ctx));
}

/** Template and data of the PDF of a document. */
export async function documentPdf(d: NoteDocument, leader: boolean, lang: UiLang): Promise<{ template: PdfAnyTemplate; data: PdfData }> {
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
  const doc = d.doc as DocJson;
  return { template: 'document', data: { title: d.title, passages: [], versions: [], blocks: notePdfBlocks(doc, await exportDossiers(doc, lang)) } };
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
  const target = await api.pickSaveTarget('pdf', fileName(suffix ? `${d.title} – ${suffix}` : d.title));
  if (!target) return null;
  // Dossier text is granted only once the user has chosen where it goes.
  const { template, data } = await documentPdf(d, ctx.leader, ctx.lang);
  return api.pdfSave(template, data, pdfOptions(ctx.lang), target.ticket);
}

/** Opens the PDF in the system viewer (print from there). */
export async function printPdf(d: NoteDocument, ctx: Pick<ExportContext, 'lang' | 'leader'>): Promise<PdfSaved> {
  const { template, data } = await documentPdf(d, ctx.leader, ctx.lang);
  return api.pdfOpen(template, data, pdfOptions(ctx.lang));
}
