/**
 * Typed calls for citations and errata (`commands/cite.rs`) and the multi-flavour clipboard
 * (`commands/clipboard.rs`). Part of the IPC layer; `api.ts` re-exports `citeApi`.
 */
import { invoke } from '@tauri-apps/api/core';
import type { ClipboardData } from '../core/cite/formats';

export interface CiteWorkMeta {
  id: number;
  slug: string;
  lang: string;
  title: string;
  author: string | null;
  yearOrig: number | null;
  sourceCommit: string | null;
}

export interface CiteAnchor {
  work: CiteWorkMeta;
  section: { id: number; slug: string; title: string | null };
  blockId: number;
  blockOrdinal: number;
}

/** A work quote granted by the guard, with its citation data. */
export interface CiteWorkQuote extends CiteAnchor {
  text: string;
  truncated: boolean;
}

/** Context of an errata report: at most 200 characters around the named words. */
export interface ErrataContext extends CiteAnchor {
  context: string;
  cutBefore: boolean;
  cutAfter: boolean;
  start: number | null;
  end: number | null;
  contextStart: number | null;
  contextEnd: number | null;
}

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Browser fallback (dev server, tests): HTML via the async clipboard API where it exists. */
async function webClipboard(data: ClipboardData): Promise<string[]> {
  if (data.html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': new Blob([data.plain], { type: 'text/plain' }), 'text/html': new Blob([data.html], { type: 'text/html' }) }),
      ]);
      return ['plain', 'html'];
    } catch {
      // fall through to plain text
    }
  }
  await navigator.clipboard.writeText(data.plain);
  return ['plain'];
}

export const citeApi = {
  /** One work block (or a range of it) through the export guard, with citation data. */
  workQuote: (workId: number, blockId: number, start?: number, end?: number) =>
    invoke<CiteWorkQuote>('cite_work_quote', { workId, blockId, start: start ?? null, end: end ?? null }),
  /** Errata context (≤ 200 characters, guarded) around `needle`, or the block's start. */
  errataContext: (workId: number, blockId: number, needle: string | null) => invoke<ErrataContext>('errata_context', { workId, blockId, needle }),
  /** Saves a `.bib`, `.json` or `.txt` file through the save dialog; `null` if cancelled. */
  saveFile: (kind: 'bib' | 'json' | 'txt', name: string, content: string) => invoke<string | null>('cite_save_file', { kind, name, content }),
  /** Opens a `mailto:` link in the mail program. */
  openMail: (url: string) => invoke<void>('errata_open_mail', { url }),
  /** Plain text plus HTML/RTF where the platform supports them; returns the flavours written. */
  clipboardWrite: (data: ClipboardData): Promise<string[]> =>
    inTauri() ? invoke<string[]>('clipboard_write', { content: { plain: data.plain, html: data.html ?? null, rtf: data.rtf ?? null } }) : webClipboard(data),
};
