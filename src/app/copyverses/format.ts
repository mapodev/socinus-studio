/**
 * Copy Bible Verses (F4, after Logos): lays out loaded passages in a template and renders the
 * clipboard flavours (plain text, HTML, RTF). Pure; the dialog loads the verses (`load.ts`) and
 * writes the result with `clipboard_write`.
 *
 * Templates (`Layout`):
 * - `running`: running text with verse numbers ("16 Also hat Gott … 17 Denn …");
 * - `lines`: one verse per line with its number;
 * - `superscript`: running text with superscript numbers (`<sup>`, RTF `\super`, plain ¹⁶);
 * - `plain`: running text without numbers;
 * - `slides`: one paragraph per verse, separated by a blank line (for slides and handouts).
 *
 * Several editions are copied one after another (`sequential`) or verse by verse
 * (`interleaved`, each line labelled with the edition's abbreviation). The reference goes before
 * (own line) or after the text (inline in parentheses, own line for line layouts), short, long or
 * in the citation style from Settings › Citations. Quotation marks follow the text's language.
 */
import { formatReference, fromCanonId } from '../../core/bibleref';
import { escapeHtml, escapeRtf, type ClipboardData } from '../../core/cite/formats';
import { CITE_WORDS, cite, citeLangOf, verseReference, type CiteLang, type CiteStyleId, type Rich } from '../../core/cite/styles';
import { editionInfo } from '../../share/quote';
import { wholeChapters, type Range } from './passages';

export type Layout = 'running' | 'lines' | 'superscript' | 'plain' | 'slides';
export const LAYOUTS: readonly Layout[] = ['running', 'lines', 'superscript', 'plain', 'slides'];
export type RefPos = 'before' | 'after' | 'none';
export const REF_POSITIONS: readonly RefPos[] = ['before', 'after', 'none'];
/** `style`: the citation style of Settings › Citations. */
export type RefForm = 'short' | 'long' | 'style';
export const REF_FORMS: readonly RefForm[] = ['short', 'long', 'style'];
export type Arrange = 'sequential' | 'interleaved';

export interface CopyOptions {
  layout: Layout;
  refPos: RefPos;
  refForm: RefForm;
  arrange: Arrange;
  quotes: boolean;
  headings: boolean;
}

export const DEFAULT_OPTIONS: CopyOptions = { layout: 'running', refPos: 'after', refForm: 'short', arrange: 'sequential', quotes: true, headings: false };

/** One verse of an edition (local chapter and verse numbers). */
export interface FVerse {
  canonId: number;
  chapter: number;
  verse: number;
  text: string;
  /** Section heading(s) printed before the verse (only used with `headings`). */
  heading?: string | null;
}

export interface EditionText {
  code: string;
  title: string;
  /** Language of the text (`de`, `en`, `pl` …). */
  lang: string;
  verses: FVerse[];
  /** Shown instead of the text (a protected edition not loaded yet). */
  placeholder?: string;
}

export interface PassageText {
  range: Range;
  editions: EditionText[];
}

export interface FormatInput {
  passages: readonly PassageText[];
  options: CopyOptions;
  /** Citation style for `refForm: 'style'`. */
  style: CiteStyleId;
  /** Language of the reference: `auto` follows the text. */
  citeLang: 'auto' | CiteLang;
}

/** Largest plain text `clipboard_write` accepts (`commands/clipboard.rs::MAX_PLAIN_CHARS`). */
export const CLIPBOARD_MAX_CHARS = 32_000;
/** Largest HTML and RTF flavours (`MAX_HTML_BYTES`, `MAX_RTF_BYTES`); larger ones are left out. */
export const CLIPBOARD_MAX_HTML = 128 * 1024;
export const CLIPBOARD_MAX_RTF = 256 * 1024;

// --- Document model -------------------------------------------------------------------------

interface Run {
  text: string;
  sup?: boolean;
  bold?: boolean;
  italic?: boolean;
}
interface Para {
  runs: Run[];
  heading?: boolean;
}
/** Blocks are separated by a blank line; paragraphs of a block by a line break. */
type Block = Para[];

function refLangOf(input: FormatInput, textLang: string): CiteLang {
  return input.citeLang === 'auto' ? citeLangOf(textLang) : input.citeLang;
}

/** Canon ids for the reference: whole chapters as verse 0 … 999 ("Joh 3"). */
function refIds(r: Range): [number, number] {
  return wholeChapters(r) ? [r.from - (r.from % 1000), r.to - (r.to % 1000) + 999] : [r.from, r.to];
}

/** "Röm 8,28–30", "Römer 8,28–30", "Rom 8:28–30", "Romans 8:28–30", "Rz 8,28–30". */
export function referenceText(r: Range, lang: CiteLang, long: boolean): string {
  const [from, to] = refIds(r);
  if (lang === 'en' && !long) return formatReference(from, to, 'en', 'short').replace(/-/g, '–');
  return verseReference(from, to, lang, long);
}

function fromRich(r: Rich): Run[] {
  return r.map((x) => (x.italic ? { text: x.text, italic: true } : { text: x.text }));
}

/** The reference of a passage in the editions: [runs for an own line, runs for an inline parenthetical]. */
function referenceRuns(input: FormatInput, p: PassageText, eds: readonly EditionText[]): { line: Run[]; inline: Run[] } {
  const first = eds[0]!;
  const lang = refLangOf(input, first.lang);
  const { refForm } = input.options;
  if (refForm === 'style') {
    const [from, to] = refIds(p.range);
    const cites = eds.map((e) => cite({ type: 'verse', canonFrom: from, canonTo: to, edition: { code: e.code, title: e.title, lang: e.lang } }, input.style, lang));
    if (cites.length === 1) return { line: fromRich(cites[0]!.note), inline: fromRich(cites[0]!.inText) };
    // Several editions: the reference once, each edition's note after it ("; ").
    const notes = cites.flatMap((c, i) => (i === 0 ? fromRich(c.note) : [{ text: '; ' }, ...fromRich(c.note)]));
    return { line: notes, inline: [{ text: '(' }, ...notes, { text: ')' }] };
  }
  const long = refForm === 'long';
  const names = eds.map((e) => {
    const info = editionInfo(e.code, e.title, lang);
    return long ? info.name : info.abbreviation;
  });
  const ref = referenceText(p.range, lang, long);
  // Own line "Röm 8,28–30 (LUT)"; in parentheses after the text "(Röm 8,28–30 LUT)" / "(Römer 8,28–30, Lutherbibel 1912)".
  return { line: [{ text: `${ref} (${names.join(', ')})` }], inline: [{ text: `(${ref}${long ? ', ' : ' '}${names.join(', ')})` }] };
}

const SUPERSCRIPT: Readonly<Record<string, string>> = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
function superscriptDigits(s: string): string {
  return s.replace(/\d/g, (d) => SUPERSCRIPT[d] ?? d);
}

/** The number of a verse: "16", or "4,1" / "4:1" at the start of a new chapter of the passage. */
function numberOf(v: FVerse, prev: FVerse | null, lang: CiteLang): string {
  if (prev && prev.chapter !== v.chapter) return `${v.chapter}${lang === 'en' ? ':' : ','}${v.verse}`;
  return String(v.verse);
}

function numberRuns(layout: Layout, num: string): Run[] {
  switch (layout) {
    case 'running':
    case 'lines':
      return [{ text: `${num} `, bold: true }];
    case 'superscript':
      return [{ text: num, sup: true }];
    default:
      return [];
  }
}

function quoteMarks(lang: string): [string, string] {
  const w = CITE_WORDS[citeLangOf(lang)];
  return [w.open, w.close];
}

/** Wraps the text runs of the paragraphs in quotation marks (first text run opens, last closes). */
function quote(paras: Para[], lang: string): void {
  const body = paras.filter((p) => !p.heading && p.runs.some((r) => !r.sup && !r.bold));
  if (body.length === 0) return;
  const [open, close] = quoteMarks(lang);
  const firstPara = body[0]!;
  const i = firstPara.runs.findIndex((r) => !r.sup && !r.bold);
  firstPara.runs[i] = { ...firstPara.runs[i]!, text: open + firstPara.runs[i]!.text };
  const lastPara = body[body.length - 1]!;
  let j = lastPara.runs.length - 1;
  while (j > 0 && (lastPara.runs[j]!.sup || lastPara.runs[j]!.bold)) j -= 1;
  lastPara.runs[j] = { ...lastPara.runs[j]!, text: lastPara.runs[j]!.text + close };
}

function lineLayout(layout: Layout): boolean {
  return layout === 'lines' || layout === 'slides';
}

/** The text of one edition of a passage as paragraphs (without the reference). */
function editionParas(e: EditionText, o: CopyOptions, refLang: CiteLang): Para[] {
  if (e.placeholder !== undefined) return [{ runs: [{ text: e.placeholder, italic: true }] }];
  const paras: Para[] = [];
  let current: Para | null = null;
  let prev: FVerse | null = null;
  for (const v of e.verses) {
    if (o.headings && v.heading) {
      paras.push({ runs: [{ text: v.heading, bold: true }], heading: true });
      current = null;
    }
    const runs = [...numberRuns(o.layout, numberOf(v, prev, refLang)), { text: v.text.trim() }];
    if (lineLayout(o.layout) || !current) {
      current = { runs };
      paras.push(current);
    } else {
      current.runs.push({ text: ' ' }, ...runs);
    }
    prev = v;
  }
  if (o.quotes) quote(paras, e.lang);
  return paras;
}

/** Places the reference around the text of a block. */
function withReference(paras: Para[], ref: { line: Run[]; inline: Run[] }, o: CopyOptions): Block[] {
  if (o.refPos === 'none') return o.layout === 'slides' ? paras.map((p) => [p]) : [paras];
  if (o.layout === 'slides') {
    const blocks = paras.map((p) => [p]);
    return o.refPos === 'before' ? [[{ runs: ref.line, heading: true }], ...blocks] : [...blocks, [{ runs: ref.line }]];
  }
  if (o.refPos === 'before') return [[{ runs: ref.line, heading: true }, ...paras]];
  if (o.layout === 'lines' || paras.length === 0) return [[...paras, { runs: ref.line }]];
  const last = paras[paras.length - 1]!;
  return [[...paras.slice(0, -1), { ...last, runs: [...last.runs, { text: ' ' }, ...ref.inline] }]];
}

/** Interleaved editions: per verse one line per edition, labelled with its abbreviation. */
function interleavedParas(p: PassageText, input: FormatInput, refLang: CiteLang): Para[] {
  const o = input.options;
  const eds = p.editions;
  const byCanon = eds.map((e) => new Map(e.verses.map((v) => [v.canonId, v])));
  const order = [...new Set(eds.flatMap((e) => e.verses.map((v) => v.canonId)))].sort((a, b) => a - b);
  const paras: Para[] = [];
  for (const e of eds) if (e.placeholder !== undefined) paras.push({ runs: [{ text: `${label(e, refLang)}: `, bold: true }, { text: e.placeholder, italic: true }] });
  let prev: FVerse | null = null;
  for (const id of order) {
    const lines: Para[] = [];
    let numbered = false;
    eds.forEach((e, k) => {
      const v = byCanon[k]!.get(id);
      if (!v) return;
      if (k === 0 && o.headings && v.heading) paras.push({ runs: [{ text: v.heading, bold: true }], heading: true });
      const loc = { ...v, chapter: fromCanonId(id).chapter, verse: fromCanonId(id).verse };
      const num = numbered ? [] : numberRuns(o.layout === 'lines' ? 'running' : o.layout, numberOf(loc, prev, refLang));
      numbered = true;
      const line: Para = { runs: [...num, { text: `${label(e, refLang)}: `, bold: true }, { text: v.text.trim() }] };
      if (o.quotes) quote([line], e.lang);
      lines.push(line);
      prev = loc;
    });
    paras.push(...lines);
    if (o.layout === 'slides' && lines.length > 0) paras.push({ runs: [] });
  }
  if (paras.at(-1)?.runs.length === 0) paras.pop();
  return paras;
}

function label(e: EditionText, lang: CiteLang): string {
  return editionInfo(e.code, e.title, lang).abbreviation;
}

/** The document: blocks of paragraphs for all passages and editions. */
function layoutDoc(input: FormatInput): Block[] {
  const o = input.options;
  const blocks: Block[] = [];
  for (const p of input.passages) {
    const eds = p.editions;
    if (eds.length === 0) continue;
    if (o.arrange === 'interleaved' && eds.length > 1) {
      const refLang = refLangOf(input, eds[0]!.lang);
      const paras = interleavedParas(p, input, refLang);
      const ref = referenceRuns(input, p, eds);
      if (o.refPos === 'before') blocks.push([{ runs: ref.line, heading: true }, ...paras]);
      else if (o.refPos === 'after') blocks.push([...paras, { runs: ref.line }]);
      else blocks.push(paras);
      continue;
    }
    for (const e of eds) {
      const refLang = refLangOf(input, e.lang);
      blocks.push(...withReference(editionParas(e, o, refLang), referenceRuns(input, p, [e]), o));
    }
  }
  return blocks.filter((b) => b.length > 0);
}

// --- Rendering ------------------------------------------------------------------------------

function plainRun(r: Run): string {
  return r.sup ? superscriptDigits(r.text) : r.text;
}

function htmlRun(r: Run): string {
  let t = escapeHtml(r.text);
  if (r.italic) t = `<i>${t}</i>`;
  if (r.bold) t = `<b>${t}</b>`;
  if (r.sup) t = `<sup>${t}</sup>`;
  return t;
}

function rtfRun(r: Run): string {
  const t = escapeRtf(r.text);
  if (r.sup) return `{\\super ${t}}`;
  if (r.bold) return `{\\b ${t}}`;
  if (r.italic) return `{\\i ${t}}`;
  return t;
}

export interface Rendered extends ClipboardData {
  /** Characters of the plain flavour. */
  chars: number;
}

/** All clipboard flavours of the passages in the chosen template. */
export function renderCopyVerses(input: FormatInput): Rendered {
  const doc = layoutDoc(input);
  const plain = doc.map((b) => b.map((p) => p.runs.map(plainRun).join('')).join('\n')).join('\n\n');
  const html = doc.map((b) => b.map((p) => `<p${p.heading ? ' class="heading"' : ''}>${p.runs.map(htmlRun).join('')}</p>`).join('')).join('<p></p>');
  const rtfBody = doc.map((b) => b.map((p) => `${p.runs.map(rtfRun).join('')}\\par`).join('\n')).join('\n\\par\n');
  const rtf = `{\\rtf1\\ansi\\uc1\\deff0 \\pard\\plain\n${rtfBody}\n}`;
  const bytes = (t: string) => new TextEncoder().encode(t).length;
  return {
    plain,
    html: bytes(html) <= CLIPBOARD_MAX_HTML ? html : undefined,
    rtf: bytes(rtf) <= CLIPBOARD_MAX_RTF ? rtf : undefined,
    chars: [...plain].length,
  };
}
