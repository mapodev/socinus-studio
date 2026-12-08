/**
 * Footnote-ready copy (N32): a quote with its citation in the format of the target document.
 *
 * - `cited`: the quote with the citation after it (inline parenthetical or own line, per style);
 * - `word`: a Word footnote — RTF `\footnote` and HTML with Word's footnote markup, plain text
 *   with a superscript number as fallback;
 * - `latex`: `\footnote{…}`; `biblatex`: `\cite[][locator]{key}` (pair with the `.bib` entry);
 * - `markdown`: `[^n]` with the footnote definition below;
 * - `bibtex`: the `.bib` entry of the source alone (`bib.ts`).
 *
 * Every format returns a plain-text flavour; `cited` and `word` add HTML and RTF so the clipboard
 * (`clipboard_write`) can offer the richest flavour the target understands.
 */
import { bibEntry } from './bib';
import { CITE_WORDS, plainOf, sentence, type Citation, type CiteSource, type Rich } from './styles';

export type CopyFormat = 'cited' | 'word' | 'latex' | 'biblatex' | 'markdown' | 'bibtex';
export const COPY_FORMATS: readonly CopyFormat[] = ['cited', 'word', 'latex', 'biblatex', 'markdown', 'bibtex'];
/** Formats offered as "Copy as Footnote" (Edit menu, settings). */
export const FOOTNOTE_FORMATS: readonly CopyFormat[] = ['word', 'latex', 'biblatex', 'markdown'];

export interface ClipboardData {
  plain: string;
  html?: string;
  rtf?: string;
}

export interface CopyInput {
  /** The quoted text (already granted by the guard for protected sources). */
  text: string;
  /** Put the text in quotation marks (quotes); a lexicon entry is not a quotation. */
  quoted: boolean;
  citation: Citation;
  source: CiteSource;
  /** Footnote number for Markdown and the plain-text fallback of `word`. */
  n?: number;
}

/** Single-line text: line breaks of verse lists and paragraphs become spaces. */
export function tidy(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

function quoteOf(input: CopyInput): string {
  const body = tidy(input.text);
  if (!input.quoted) return body;
  const w = CITE_WORDS[input.citation.lang];
  return `${w.open}${body}${w.close}`;
}

// --- Escaping -------------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function htmlRich(r: Rich): string {
  return r.map((x) => (x.italic ? `<i>${escapeHtml(x.text)}</i>` : escapeHtml(x.text))).join('');
}

/** RTF text: control characters escaped, non-ASCII as `\uN?` (UTF-16 units, signed). */
export function escapeRtf(text: string): string {
  let out = '';
  for (let k = 0; k < text.length; k++) {
    const code = text.charCodeAt(k);
    const ch = text[k] as string;
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (ch === '\n') out += '\\line ';
    else if (code < 0x20) out += ' ';
    else if (code < 0x80) out += ch;
    else out += `\\u${code > 0x7fff ? code - 0x10000 : code}?`;
  }
  return out;
}

function rtfRich(r: Rich): string {
  return r.map((x) => (x.italic ? `{\\i ${escapeRtf(x.text)}}` : escapeRtf(x.text))).join('');
}

function rtfDoc(body: string): string {
  return `{\\rtf1\\ansi\\uc1\\ftnbj \\pard\\plain ${body}\\par}`;
}

const LATEX_SPECIAL: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  _: '\\_',
  '%': '\\%',
  '^': '\\^{}',
  '~': '\\~{}',
};

export function escapeLatex(text: string): string {
  return text.replace(/[\\{}$&#_%^~]/g, (c) => LATEX_SPECIAL[c] ?? c);
}

export function latexRich(r: Rich): string {
  return r.map((x) => (x.italic ? `\\emph{${escapeLatex(x.text)}}` : escapeLatex(x.text))).join('');
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]<>])/g, '\\$1');
}

function markdownRich(r: Rich): string {
  return r.map((x) => (x.italic ? `*${escapeMarkdown(x.text)}*` : escapeMarkdown(x.text))).join('');
}

const SUPERSCRIPT = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];
function superscript(n: number): string {
  return String(n)
    .split('')
    .map((d) => SUPERSCRIPT[Number(d)] ?? d)
    .join('');
}

// --- Formats --------------------------------------------------------------------------------

function cited(input: CopyInput): ClipboardData {
  const q = quoteOf(input);
  const { inText, placement } = input.citation;
  const sep = placement === 'inline' ? ' ' : '\n';
  return {
    plain: `${q}${sep}${plainOf(inText)}`,
    html: `<p>${escapeHtml(q)}${placement === 'inline' ? ' ' : '<br>'}${htmlRich(inText)}</p>`,
    rtf: rtfDoc(`${escapeRtf(q)}${placement === 'inline' ? ' ' : '\\line '}${rtfRich(inText)}`),
  };
}

/** Word's own footnote markup (what Word writes when it saves HTML); other editors show the note below. */
function wordHtml(q: string, note: Rich): string {
  const ref = (id: string, href: string) =>
    `<a style="mso-footnote-id:ftn1" href="#${href}" name="${id}" title=""><span class="MsoFootnoteReference"><span style="mso-special-character:footnote"></span></span></a>`;
  return (
    `<p class="MsoNormal">${escapeHtml(q)}${ref('_ftnref1', '_ftn1')}</p>` +
    `<div style="mso-element:footnote-list"><div style="mso-element:footnote" id="ftn1">` +
    `<p class="MsoFootnoteText">${ref('_ftn1', '_ftnref1')} ${htmlRich(note)}</p></div></div>`
  );
}

function word(input: CopyInput): ClipboardData {
  const q = quoteOf(input);
  const note = sentence(input.citation.note);
  const n = input.n ?? 1;
  return {
    plain: `${q}${superscript(n)}\n\n${superscript(n)} ${plainOf(note)}`,
    html: wordHtml(q, note),
    rtf: rtfDoc(`${escapeRtf(q)}{\\super\\chftn}{\\footnote\\pard\\plain{\\super\\chftn} ${rtfRich(note)}}`),
  };
}

function latex(input: CopyInput): ClipboardData {
  return { plain: `${escapeLatex(quoteOf(input))}\\footnote{${latexRich(sentence(input.citation.note))}}` };
}

function biblatex(input: CopyInput): ClipboardData {
  const { key, locator } = input.citation;
  const cite = locator === '' ? `\\cite{${key}}` : `\\cite[][${escapeLatex(locator)}]{${key}}`;
  return { plain: `${escapeLatex(quoteOf(input))}${cite}` };
}

function markdown(input: CopyInput): ClipboardData {
  const n = input.n ?? 1;
  return { plain: `${escapeMarkdown(quoteOf(input))}[^${n}]\n\n[^${n}]: ${markdownRich(sentence(input.citation.note))}` };
}

/** The clipboard flavours of a quote with its citation in one format. */
export function renderCopy(format: CopyFormat, input: CopyInput): ClipboardData {
  switch (format) {
    case 'cited':
      return cited(input);
    case 'word':
      return word(input);
    case 'latex':
      return latex(input);
    case 'biblatex':
      return biblatex(input);
    case 'markdown':
      return markdown(input);
    case 'bibtex':
      return { plain: bibEntry(input.source, input.citation.lang) };
  }
}
