/**
 * Word-study report (PLAN-1.0.0 §5.2 CW2): the pure parts — book distribution over the whole
 * testament, renderings as stacked bars, the bounded works index, the excerpt anchors and the
 * Markdown file. `Report.tsx` renders the same model on screen.
 *
 * Content protection: the report shows work titles, section titles and verse references only.
 * The Markdown file adds at most `MAX_EXCERPTS` excerpts of at most `EXCERPT_CHARS` characters
 * (D3), and only the text the export guard grants (`userApi.exportQuotes`); refused or held-back
 * excerpts stay references.
 */
import { BOOKS } from '../../core/bibleref/books';
import { bookAbbr, bookName, formatReference } from '../../core/bibleref';
import type { Anchor, ExportedQuote, KwicRow, Testament, VersionRenderings, WordStudy, WorkRefHit, WorksResult } from '../../ipc/api';
import type { UiLang } from '../../app/i18n';
import { kwicParts } from './kwic';

/** Free editions offered in the concordance (and the source text, `SRC`). */
export const KWIC_EDITIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'] as const;
export const DEFAULT_KWIC: Readonly<Record<UiLang, string>> = { de: 'LUT1912', en: 'KJV', pl: 'PLBG' };
/** Concordance lines in the report and its files. */
export const REPORT_KWIC = 50;
/** Works and sections per work in the report (the panel's index goes up to 120 × 80). */
export const REPORT_WORKS = 10;
export const REPORT_SECTIONS = 3;
/** D3: excerpts per answer and characters per excerpt. */
export const MAX_EXCERPTS = 3;
export const EXCERPT_CHARS = 300;
/** Renderings per edition drawn as their own segment; the rest folds into "other". */
export const STACK_SEGMENTS = 5;

export interface BookCount {
  book: number;
  n: number;
}

/** Every book of the word's testament in canonical order, books without the word as 0. */
export function testamentBooks(testament: Testament, counts: readonly BookCount[]): BookCount[] {
  const by = new Map(counts.map((c) => [c.book, c.n]));
  const want = testament === 'OT' ? 'AT' : 'NT';
  return BOOKS.filter((b) => b.testament === want).map((b) => ({ book: b.id, n: by.get(b.id) ?? 0 }));
}

export interface StackSegment {
  /** Rendering, or `null` for the rest (rarer renderings and untranslated occurrences). */
  key: string | null;
  n: number;
  /** Share of the edition's occurrences, 0…1. */
  share: number;
  /** Colour slot 1…`STACK_SEGMENTS` (`--c-chart-<slot>`); `null` for the rest. */
  slot: number | null;
}

/** One edition's renderings as a 100 % bar: the most frequent ones, then the rest. */
export function renderingStack(r: Pick<VersionRenderings, 'items' | 'total'>, top = STACK_SEGMENTS): StackSegment[] {
  const total = Math.max(r.total, r.items.reduce((a, i) => a + i.n, 0));
  if (total <= 0) return [];
  const head = r.items.slice(0, top).filter((i) => i.n > 0);
  const segs: StackSegment[] = head.map((i, k) => ({ key: i.key, n: i.n, share: i.n / total, slot: k + 1 }));
  const rest = total - head.reduce((a, i) => a + i.n, 0);
  if (rest > 0) segs.push({ key: null, n: rest, share: rest / total, slot: null });
  return segs;
}

/** Editions with renderings: word lists without counts carry nothing to stack. */
export function stackedEditions(study: Pick<WordStudy, 'renderings'>): VersionRenderings[] {
  return study.renderings.filter((r) => r.total > 0 && r.items.length > 0);
}

export interface ReportWorks {
  lang: string;
  totalRefs: number;
  /** Works in the report (most references first), each with its first sections. */
  works: (WorkRefHit & { hiddenSections: number })[];
  /** Works with references beyond the report. */
  moreWorks: number;
}

/** The works index cut to the report's size. */
export function reportWorks(res: WorksResult, maxWorks = REPORT_WORKS, maxSections = REPORT_SECTIONS): ReportWorks {
  const works = res.works.slice(0, maxWorks).map((w) => ({
    ...w,
    sections: w.sections.slice(0, maxSections),
    hiddenSections: Math.max(0, w.sections.length - maxSections) + w.moreSections,
  }));
  return { lang: res.lang, totalRefs: res.totalRefs, works, moreWorks: res.moreWorks + Math.max(0, res.works.length - maxWorks) };
}

/**
 * Anchors of the excerpts a file may carry: the first section of each of the first works, at
 * most `MAX_EXCERPTS`, each the first `EXCERPT_CHARS` characters of the block that cites the
 * word's verse. Works without a known slug are skipped (the guard locates works by slug).
 */
export function excerptAnchors(works: ReportWorks, slugOf: (workId: number) => string | undefined): { workId: number; anchor: Anchor }[] {
  const out: { workId: number; anchor: Anchor }[] = [];
  for (const w of works.works) {
    if (out.length >= MAX_EXCERPTS) break;
    const s = w.sections[0];
    const slug = slugOf(w.workId);
    if (!s || !slug) continue;
    out.push({ workId: w.workId, anchor: { type: 'work', workSlug: slug, lang: works.lang, blockId: s.blockId, charStart: 0, charEnd: EXCERPT_CHARS } });
  }
  return out;
}

/**
 * An excerpt as the file shows it: at most `EXCERPT_CHARS` characters; one that fills them was cut
 * by the anchor (the guard grants exactly that range), so it ends at a word with an ellipsis.
 */
export function clipExcerpt(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (text.length < EXCERPT_CHARS) return t;
  const cut = t.slice(0, EXCERPT_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > EXCERPT_CHARS * 0.7 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export interface ReportModel {
  testament: Testament;
  strong: number;
  /** "G26", "H430". */
  label: string;
  lemma: string | null;
  translit: string | null;
  gloss: string | null;
  study: WordStudy;
  /** Edition titles by code. */
  titles: Readonly<Record<string, string>>;
  kwic: { version: string; total: number; rows: KwicRow[] } | null;
  works: ReportWorks | null;
}

export interface ReportLabels {
  /** Translates a report text key (`wsReport.*`, `wordstudy.*`). */
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** Morphology dimension and value labels in the UI language. */
  dimTitle: (dim: string) => string;
  valueLabel: (dim: string, key: string) => string;
}

const esc = (s: string) => s.replace(/([\\`*_[\]|<>#])/g, '\\$1');

function refOf(canonId: number, lang: UiLang): string {
  return formatReference(canonId, undefined, lang, 'short');
}

function pct(n: number, total: number): string {
  return total > 0 ? `${Math.round((n / total) * 100)} %` : '–';
}

/**
 * The report as Markdown. `quotes` are the guard's answers for `excerptAnchors` (same order);
 * a quote without text stays a reference.
 */
export function reportMarkdown(m: ReportModel, lang: UiLang, l: ReportLabels, quotes: readonly { workId: number; quote: ExportedQuote }[] = []): string {
  const { t } = l;
  const out: string[] = [];
  const head = [m.lemma, m.translit ? `(${m.translit})` : null, m.label].filter(Boolean).join(' ');
  out.push(`# ${esc(t('wsReport.title', { word: head }))}`, '');
  if (m.gloss) out.push(`*${esc(m.gloss)}*`, '');

  out.push(`## ${t('wsReport.summary')}`, '');
  out.push(`- ${t('wordstudy.total')}: ${m.study.total.toLocaleString(lang)}`);
  out.push(`- ${t('wordstudy.verses')}: ${m.study.verses.toLocaleString(lang)}`);
  out.push(`- ${t('wordstudy.books')}: ${m.study.books.length}`);
  out.push(`- ${t('wsReport.forms')}: ${m.study.formCount}`);
  out.push(`- ${t('wordstudy.testament')}: ${t(`wordstudy.${m.testament}`)}`, '');

  out.push(`## ${t(`wsReport.books.${m.testament}`)}`, '');
  out.push(`| ${t('wsReport.book')} | ${t('wsReport.count')} |`, '|---|---:|');
  for (const b of testamentBooks(m.testament, m.study.books)) {
    if (b.n > 0) out.push(`| ${esc(bookName(b.book, lang) ?? bookAbbr(b.book, lang) ?? String(b.book))} | ${b.n} |`);
  }
  out.push('');

  out.push(`## ${t('wordstudy.section.renderings')}`, '');
  const eds = stackedEditions(m.study);
  if (eds.length === 0) out.push(t('wordstudy.renderings.none'), '');
  else {
    out.push(`| ${t('wsReport.edition')} | ${t('wsReport.count')} | ${t('wsReport.renderings')} |`, '|---|---:|---|');
    for (const r of eds) {
      const items = renderingStack(r)
        .map((s) => `${s.key === null ? t('wsReport.other') : esc(s.key)} ${s.n} (${Math.round(s.share * 100)} %)`)
        .join(' · ');
      out.push(`| ${esc(m.titles[r.version] ?? r.version)} | ${r.total} | ${items} |`);
    }
    out.push('');
  }

  out.push(`## ${t('wordstudy.section.morph')}`, '');
  for (const d of m.study.morph) {
    const total = d.values.reduce((a, v) => a + v.n, 0);
    const vals = d.values.map((v) => `${esc(l.valueLabel(d.dim, v.key))} ${v.n} (${pct(v.n, total)})`).join(', ');
    out.push(`- **${esc(l.dimTitle(d.dim))}:** ${vals}`);
  }
  out.push('');

  if (m.kwic) {
    out.push(`## ${t('wsReport.kwic', { n: m.kwic.rows.length, total: m.kwic.total, edition: m.titles[m.kwic.version] ?? m.kwic.version })}`, '');
    for (const row of m.kwic.rows) {
      const p = kwicParts(row, 60);
      const ref = refOf(row.canonId, lang);
      out.push(p.found ? `- **${esc(ref)}** ${esc(p.before)}**${esc(p.keyword)}**${esc(p.after)}` : `- **${esc(ref)}** ${esc(p.after)}`);
    }
    out.push('');
  }

  if (m.works) {
    out.push(`## ${t('wordstudy.section.works')}`, '');
    if (m.works.works.length === 0) out.push(t('wordstudy.works.none'), '');
    else {
      out.push(t('wordstudy.works.summary', { refs: m.works.totalRefs, works: m.works.works.length + m.works.moreWorks }), '');
      for (const w of m.works.works) {
        const meta = [w.author, w.year].filter(Boolean).join(', ');
        out.push(`### ${esc(w.title)}${meta ? ` (${esc(meta)})` : ''}`, '');
        for (const s of w.sections) {
          const refs = s.canonIds.map((c) => refOf(c, lang)).join('; ');
          out.push(`- ${esc(s.title || t('wordstudy.works.untitled'))} — ${esc(refs)}`);
        }
        if (w.hiddenSections > 0) out.push(`- ${t('wordstudy.works.moreSections', { n: w.hiddenSections })}`);
        const q = quotes.find((x) => x.workId === w.workId)?.quote;
        if (q?.text) out.push('', `> ${esc(clipExcerpt(q.text))}`, `> — ${esc(q.citation)}`);
        out.push('');
      }
      if (m.works.moreWorks > 0) out.push(t('wordstudy.works.moreWorks', { n: m.works.moreWorks }), '');
      out.push(`*${t('wsReport.worksNote', { n: MAX_EXCERPTS, chars: EXCERPT_CHARS })}*`, '');
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
