/**
 * Errata reports (N35): a reader names a wrong passage in a work; the report carries everything
 * the publisher needs to find and fix it — work (slug, language, title), section, block id and
 * ordinal, content revision (`work.source_commit`), at most 200 characters of context (granted by
 * the guard in Rust, `errata_context`), the words in question, a proposed fix and a comment.
 *
 * It leaves the computer only when the reader sends it: as an e-mail (`mailto:`, address from
 * the settings) or as a `.json`/`.txt` file. The JSON is the import format; the mail carries the
 * same JSON on its last line so the publisher can import mails too.
 */
import type { CiteLang } from './styles';

export const DEFAULT_ERRATA_ADDRESS = 'errata@socinianism.com';
export const ERRATA_CONTEXT_MAX = 200;
export const ERRATA_QUOTED_MAX = 200;
export const ERRATA_FIX_MAX = 1000;
export const ERRATA_COMMENT_MAX = 2000;
/** Longest `mailto:` link (Rust checks the same bound, `cite::MAILTO_MAX`). */
export const MAILTO_MAX = 8000;
export const ERRATA_FORMAT = 'socinus-studio-errata';

/** What `errata_context` returns (the parts the report uses). */
export interface ErrataAnchor {
  work: { slug: string; lang: string; title: string; author: string | null; sourceCommit: string | null };
  section: { id: number; slug: string; title: string | null };
  blockId: number;
  blockOrdinal: number;
}

export interface ErrataInput {
  anchor: ErrataAnchor;
  context: string;
  cutBefore: boolean;
  cutAfter: boolean;
  /** Position of the named words in the block (characters), if found. */
  start: number | null;
  end: number | null;
  /** The words the reader named as wrong. */
  quoted: string;
  fix: string;
  comment: string;
  appVersion: string;
  /** ISO time stamp. */
  createdAt: string;
}

export interface ErrataReport {
  format: typeof ERRATA_FORMAT;
  version: 1;
  app: string;
  createdAt: string;
  work: { slug: string; lang: string; title: string; author: string | null; revision: string | null };
  section: { id: number; slug: string; title: string | null };
  block: { id: number; ordinal: number };
  range: { start: number; end: number } | null;
  quoted: string;
  context: string;
  proposedFix: string;
  comment: string;
}

function cap(text: string, max: number): string {
  const t = text.trim();
  return [...t].length <= max ? t : [...t].slice(0, max).join('');
}

/** The report; every free field trimmed and capped, the context never above 200 characters. */
export function errataReport(input: ErrataInput): ErrataReport {
  const { anchor } = input;
  const body = [...input.context].slice(0, ERRATA_CONTEXT_MAX).join('');
  return {
    format: ERRATA_FORMAT,
    version: 1,
    app: `Socinus Studio ${input.appVersion}`,
    createdAt: input.createdAt,
    work: { slug: anchor.work.slug, lang: anchor.work.lang, title: anchor.work.title, author: anchor.work.author, revision: anchor.work.sourceCommit },
    section: { id: anchor.section.id, slug: anchor.section.slug, title: anchor.section.title },
    block: { id: anchor.blockId, ordinal: anchor.blockOrdinal },
    range: input.start !== null && input.end !== null ? { start: input.start, end: input.end } : null,
    quoted: cap(input.quoted, ERRATA_QUOTED_MAX),
    context: `${input.cutBefore ? '…' : ''}${body}${input.cutAfter ? '…' : ''}`,
    proposedFix: cap(input.fix, ERRATA_FIX_MAX),
    comment: cap(input.comment, ERRATA_COMMENT_MAX),
  };
}

/** Number of context characters in a report (without the ellipses). */
export function contextLength(report: ErrataReport): number {
  return [...report.context.replace(/^…|…$/g, '')].length;
}

export function errataJson(report: ErrataReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

const LABELS: Readonly<Record<CiteLang, Record<string, string>>> = {
  de: {
    subject: 'Fehlermeldung',
    work: 'Werk',
    section: 'Abschnitt',
    block: 'Absatz',
    revision: 'Stand',
    quoted: 'Fehlerhafte Stelle',
    context: 'Zusammenhang',
    fix: 'Vorschlag',
    comment: 'Anmerkung',
    sent: 'Gesendet aus',
    machine: 'Maschinenlesbar',
  },
  en: {
    subject: 'Error report',
    work: 'Work',
    section: 'Section',
    block: 'Paragraph',
    revision: 'Revision',
    quoted: 'Wrong text',
    context: 'Context',
    fix: 'Proposed fix',
    comment: 'Comment',
    sent: 'Sent from',
    machine: 'Machine-readable',
  },
  pl: {
    subject: 'Zgłoszenie błędu',
    work: 'Dzieło',
    section: 'Rozdział',
    block: 'Akapit',
    revision: 'Wersja',
    quoted: 'Błędny fragment',
    context: 'Kontekst',
    fix: 'Propozycja poprawki',
    comment: 'Uwagi',
    sent: 'Wysłano z',
    machine: 'Dane do importu',
  },
};

export function errataSubject(report: ErrataReport, lang: CiteLang): string {
  return `[Errata] ${LABELS[lang].subject}: ${report.work.title} (${report.work.slug}/${report.work.lang}, #${report.block.id})`;
}

/** Human-readable report (the `.txt` file and the mail body without the JSON line). */
export function errataText(report: ErrataReport, lang: CiteLang): string {
  const l = LABELS[lang];
  const work = `${report.work.author ? `${report.work.author}, ` : ''}${report.work.title} (${report.work.slug}, ${report.work.lang})`;
  const lines = [
    `${l.work}: ${work}`,
    `${l.section}: ${report.section.title ?? report.section.slug} (${report.section.slug})`,
    `${l.block}: #${report.block.id} (${report.block.ordinal}${report.range ? `, ${report.range.start}–${report.range.end}` : ''})`,
    `${l.revision}: ${report.work.revision ?? '–'}`,
    '',
    `${l.quoted}: ${report.quoted || '–'}`,
    `${l.context}: ${report.context}`,
    '',
    `${l.fix}: ${report.proposedFix || '–'}`,
  ];
  if (report.comment) lines.push('', `${l.comment}:`, report.comment);
  lines.push('', `${l.sent} ${report.app}, ${report.createdAt}`);
  return `${lines.join('\n')}\n`;
}

/** Plausible single address (no list, no header injection). */
export function validAddress(address: string): boolean {
  return /^[^\s@,;?&<>"]+@[^\s@,;?&<>"]+\.[^\s@,;?&<>"]+$/.test(address.trim());
}

/**
 * `mailto:` link with subject and body. The JSON line is dropped, then the comment shortened, if
 * the link would exceed what mail programs accept.
 */
export function errataMailto(address: string, report: ErrataReport, lang: CiteLang): string {
  const to = validAddress(address) ? address.trim() : DEFAULT_ERRATA_ADDRESS;
  const build = (r: ErrataReport, withJson: boolean) => {
    const body = withJson ? `${errataText(r, lang)}\n${LABELS[lang].machine}:\n${JSON.stringify(r)}\n` : errataText(r, lang);
    return `mailto:${to}?subject=${encodeURIComponent(errataSubject(r, lang))}&body=${encodeURIComponent(body)}`;
  };
  let url = build(report, true);
  if (url.length <= MAILTO_MAX) return url;
  url = build(report, false);
  let r = report;
  while (url.length > MAILTO_MAX && r.comment.length > 0) {
    r = { ...r, comment: `${[...r.comment].slice(0, Math.max(0, [...r.comment].length - 200)).join('')}…`.replace(/^…$/, '') };
    url = build(r, false);
  }
  return url;
}

/** File name for a saved report: `errata-<slug>-<lang>-<block>`. */
export function errataFileName(report: ErrataReport): string {
  return `errata-${report.work.slug}-${report.work.lang}-${report.block.id}`;
}
