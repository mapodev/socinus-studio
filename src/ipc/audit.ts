/**
 * Reference auditor (FEATURES N29) and scripture index (N30): typed calls of
 * `src-tauri/src/commands/audit.rs`. The manuscript is read locally by the Rust core.
 */
import { invoke } from '@tauri-apps/api/core';
import type { UiLang } from '../app/i18n';

export type AuditLang = 'auto' | 'de' | 'en' | 'pl' | 'la';
export type PsalmNumbering = 'hebrew' | 'vulgate';
export type AuditSeverity = 'info' | 'warning' | 'error';
export type AuditFormat = 'docx' | 'odt' | 'markdown' | 'tex' | 'text' | 'pdf';
export type PageNumbering = 'none' | 'printed' | 'physical' | 'layout' | 'markers';
export type AuditExportFormat = 'csv' | 'markdown' | 'index-latex' | 'index-typst' | 'index-markdown';

export interface AuditOptions {
  lang: AuditLang;
  psalms: PsalmNumbering;
}

export interface AuditFlag {
  kind: 'no-chapter' | 'no-verse' | 'versification' | 'ambiguous' | 'chain' | 'psalm' | 'format' | 'deutero';
  severity: AuditSeverity;
  /** Ready to show, in the interface language. */
  message: string;
}

export interface AuditHit {
  part: 'body' | 'notes';
  page: number | null;
  line: number;
  found: string;
  context: string;
  /** Character offset and length of `found` in `context`. */
  at: number;
  len: number;
  /** 0 = deuterocanonical book (not checked). */
  book: number;
  /** Canonical ranges [from, to] (canon IDs). */
  ranges: [number, number][];
  label: string;
  corrected: string;
  flags: AuditFlag[];
}

export interface AuditReport {
  fileName: string;
  format: AuditFormat;
  lang: Exclude<AuditLang, 'auto'>;
  psalms: PsalmNumbering;
  pages: PageNumbering;
  scheme: string;
  lines: number;
  counts: { refs: number; errors: number; warnings: number; infos: number };
  hits: AuditHit[];
  truncated: boolean;
}

/** File types the auditor reads. */
export const AUDIT_EXTENSIONS = ['docx', 'odt', 'md', 'markdown', 'tex', 'txt', 'pdf'];

export const auditApi = {
  scan: (path: string, options: AuditOptions, ui: UiLang) => invoke<AuditReport>('audit_scan', { path, options, ui }),
  scanText: (text: string, options: AuditOptions, ui: UiLang) => invoke<AuditReport>('audit_scan_text', { text, options, ui }),
  /** Saves an export via the native save dialog; null when cancelled. */
  exportTo: (source: { path: string } | { text: string }, options: AuditOptions, ui: UiLang, format: AuditExportFormat) =>
    invoke<string | null>('audit_export', {
      path: 'path' in source ? source.path : null,
      text: 'text' in source ? source.text : null,
      options,
      ui,
      format,
    }),
  /** Native open dialog for one manuscript; null when cancelled. */
  pickFile: async (name: string): Promise<string | null> => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const r = await open({ multiple: false, directory: false, filters: [{ name, extensions: AUDIT_EXTENSIONS }] });
    return typeof r === 'string' ? r : null;
  },
};

/** Highest severity of a hit, or null. */
export function hitSeverity(hit: AuditHit): AuditSeverity | null {
  const order: AuditSeverity[] = ['error', 'warning', 'info'];
  return order.find((s) => hit.flags.some((f) => f.severity === s)) ?? null;
}

/** Does a dropped or picked path look like a manuscript the auditor reads? */
export function isManuscript(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return AUDIT_EXTENSIONS.includes(ext);
}

export type HitFilter = 'all' | 'flagged' | AuditSeverity;

export function filterHits(hits: AuditHit[], filter: HitFilter): AuditHit[] {
  if (filter === 'all') return hits;
  if (filter === 'flagged') return hits.filter((h) => h.flags.length > 0);
  return hits.filter((h) => hitSeverity(h) === filter);
}
