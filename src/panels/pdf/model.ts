/**
 * Pure logic of the PDF panel: passage input, outline lines, Strong input and the request that
 * goes to Rust. No React, no IPC — tested in `model.test.ts`.
 */
import { formatReference, parsePolishReferences, parseReferences, type DisplayLang, type Lang, type Ref } from '../../core/bibleref';
import type { PdfData, PdfOptions, PdfPassage, PdfTemplate, Testament } from '../../ipc/api';

export const TEMPLATES: readonly PdfTemplate[] = ['studyFolder', 'comparison', 'interlinear', 'wordStudy', 'handout', 'sermon', 'readerEdition'];

/** Versions a template needs at least and allows at most. */
export function versionBounds(template: PdfTemplate): { min: number; max: number } {
  switch (template) {
    case 'comparison':
      return { min: 2, max: 6 };
    case 'interlinear':
      return { min: 0, max: 1 };
    case 'readerEdition':
      return { min: 0, max: 0 };
    case 'wordStudy':
    case 'handout':
    case 'sermon':
      return { min: 1, max: 1 };
    case 'studyFolder':
      return { min: 1, max: 4 };
  }
}

export interface ParsedPassage extends PdfPassage {
  label: string;
}

function refLangs(uiLang: string): Lang[] {
  return uiLang === 'en' ? ['en', 'de'] : ['de', 'en'];
}

/**
 * Passages from free input like „Joh 3,16–21; Röm 3,21–28“. Whole chapters end in verse 999 so
 * that every version (also with longer chapters) is covered.
 */
export function parsePassages(input: string, uiLang: string): ParsedPassage[] {
  const text = input.trim();
  if (!text) return [];
  const passages = (refs: Ref[], label: DisplayLang) =>
    refs.map((r) => {
      const chapterOnly = r.verseFrom === undefined;
      const from = chapterOnly ? r.book * 1_000_000 + r.chapter * 1000 : r.canonFrom;
      const to = chapterOnly ? r.book * 1_000_000 + (r.chapterTo ?? r.chapter) * 1000 + 999 : Math.max(r.canonTo, r.canonFrom);
      return { from, to, label: formatReference(r.canonFrom, r.canonTo, label, 'short') };
    });
  // Polish short forms („J 3,16“, „Rz 8“) are not in the German/English tables; the Polish
  // interpreter knows those as well, but only takes the input as a whole.
  if (uiLang === 'pl') {
    const pl = parsePolishReferences(text);
    if (pl.length > 0) return passages(pl, 'pl');
  }
  for (const lang of refLangs(uiLang)) {
    const refs = parseReferences(text, { lang, minConfidence: 0.5 });
    if (refs.length > 0) return passages(refs, uiLang === 'pl' ? 'pl' : lang);
  }
  return [];
}

/**
 * Outline from lines: indentation (two spaces / tab) or leading „-“, „--“ mark sub-points;
 * Bible references in a line become its references.
 */
export function parseOutline(input: string, uiLang: string): NonNullable<PdfData['outline']> {
  const items: NonNullable<PdfData['outline']> = [];
  for (const raw of input.split('\n')) {
    if (!raw.trim()) continue;
    const indent = raw.replace(/\t/g, '  ').match(/^ */)?.[0].length ?? 0;
    const dashes = raw.trim().match(/^-+/)?.[0].length ?? 0;
    const level = Math.min(3, Math.max(Math.floor(indent / 2), dashes));
    const text = raw.trim().replace(/^-+\s*/, '');
    if (!text) continue;
    const refs = parsePassages(text, uiLang).map(({ from, to }) => ({ from, to }));
    items.push({ text, level, refs });
  }
  return items;
}

/** One question per non-empty line (a leading number or dash is dropped). */
export function parseQuestions(input: string): string[] {
  return input
    .split('\n')
    .map((l) => l.trim().replace(/^(\d+[.)]|[-–•])\s*/, ''))
    .filter((l) => l.length > 0);
}

/** „G26“, „g 26“, „H430“ → Strong reference. */
export function parseStrong(input: string): { testament: Testament; number: number } | null {
  const m = /^\s*([GHgh])\s?0*(\d{1,5})\s*$/.exec(input);
  if (!m) return null;
  return { testament: m[1]!.toUpperCase() === 'H' ? 'OT' : 'NT', number: Number(m[2]) };
}

export interface PdfForm {
  template: PdfTemplate;
  title: string;
  subtitle: string;
  passages: string;
  versions: string[];
  notes: Record<number, string>;
  crossRefs: boolean;
  workQuotes: boolean;
  strong: string;
  outline: string;
  questions: string;
  noteLines: number;
  /** Reader's edition: gloss lexemes occurring fewer times than this in their testament. */
  readerThreshold?: number;
  readerPlacement?: 'footnote' | 'margin';
  readerNames?: boolean;
}

/** Suggested gloss thresholds of a reader's edition (NT like the UBS Reader's GNT, OT like the RHB). */
export const READER_THRESHOLDS = { NT: 30, OT: 100 } as const;

/** Testament of a canon ID (`BBCCCVVV`, books 1–39 are the OT). */
export function testamentOf(canonId: number): 'OT' | 'NT' {
  return Math.floor(canonId / 1_000_000) <= 39 ? 'OT' : 'NT';
}

export const DEFAULT_OPTIONS: PdfOptions = { paper: 'a4', marginMm: 22, fontSize: 10.5, columns: 1, toc: false, lang: 'de' };

/** Why the form cannot be rendered yet (i18n key), or null. */
export function formProblem(form: PdfForm, uiLang: string): string | null {
  const { min, max } = versionBounds(form.template);
  if (form.template === 'wordStudy') {
    return parseStrong(form.strong) ? null : 'pdf.problem.strong';
  }
  const passages = parsePassages(form.passages, uiLang);
  if (passages.length === 0) return 'pdf.problem.passages';
  if (form.template === 'readerEdition') {
    return new Set(passages.map((p) => testamentOf(p.from))).size > 1 ? 'pdf.problem.testament' : null;
  }
  if (form.versions.length < min) return min === 2 ? 'pdf.problem.versions2' : 'pdf.problem.versions';
  if (form.versions.length > max) return 'pdf.problem.versionsMax';
  return null;
}

/** The request for Rust: references and own text only. */
export function buildData(form: PdfForm, uiLang: string): PdfData {
  const passages = parsePassages(form.passages, uiLang).map(({ from, to }) => ({ from, to }));
  const data: PdfData = {
    passages,
    versions: form.versions.slice(0, versionBounds(form.template).max || 1),
  };
  if (form.title.trim()) data.title = form.title.trim();
  if (form.subtitle.trim()) data.subtitle = form.subtitle.trim();
  switch (form.template) {
    case 'studyFolder':
      data.notes = Object.entries(form.notes)
        .map(([i, text]) => ({ passage: Number(i), text }))
        .filter((n) => n.passage < passages.length && n.text.trim().length > 0);
      data.crossRefs = form.crossRefs;
      data.workQuotes = form.workQuotes;
      break;
    case 'wordStudy': {
      const strong = parseStrong(form.strong);
      if (strong) data.strong = strong;
      data.passages = [];
      // Work excerpts belong to the word-study report (CW2); this panel prints the work index only.
      data.workQuotes = false;
      break;
    }
    case 'handout':
      data.outline = parseOutline(form.outline, uiLang);
      data.questions = parseQuestions(form.questions);
      data.noteLines = form.noteLines;
      break;
    case 'sermon':
      data.outline = parseOutline(form.outline, uiLang);
      data.noteLines = form.noteLines;
      break;
    case 'readerEdition': {
      const testament = passages[0] ? testamentOf(passages[0].from) : 'NT';
      data.versions = [];
      data.reader = {
        threshold: Math.max(1, Math.min(1000, Math.round(form.readerThreshold ?? READER_THRESHOLDS[testament]))),
        placement: form.readerPlacement ?? 'footnote',
        names: form.readerNames ?? false,
      };
      break;
    }
    case 'comparison':
    case 'interlinear':
      break;
  }
  return data;
}
