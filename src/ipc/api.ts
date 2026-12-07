/**
 * Einzige Stelle mit `invoke`: typisierte Aufrufe der Rust-Befehle (src-tauri/src/commands).
 * Neue Befehle hier ergänzen; Panels rufen nie `invoke` direkt auf.
 */
import { invoke } from '@tauri-apps/api/core';

export type Testament = 'OT' | 'NT';

export interface ContentStatus {
  ok: boolean;
  error: string | null;
  buildId: string | null;
  files: string[];
}

export interface VersionInfo {
  code: string;
  lang: string;
  title: string;
  license: string;
  attribution: string;
  protected: boolean;
  testaments: Testament[];
}

export interface BookInfo {
  book: number;
  osis: string;
  testament: Testament;
  nameDe: string;
  nameEn: string;
  abbrDe: string;
  abbrEn: string;
  nameLocal: string | null;
  chapterCount: number;
}

export interface VerseRow {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  text: string;
  tokensJson: string;
}

export interface StrongEntry {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  pronunciation: string | null;
  glossEn: string | null;
  defEn: string | null;
  glossDe: string | null;
  defDe: string | null;
  statsJson: string | null;
}

export interface SrcWord {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  glossEn: string | null;
}

export const api = {
  contentStatus: () => invoke<ContentStatus>('content_status'),
  listVersions: () => invoke<VersionInfo[]>('list_versions'),
  listBooks: (version: string) => invoke<BookInfo[]>('list_books', { version }),
  getChapter: (version: string, book: number, chapter: number) =>
    invoke<VerseRow[]>('get_chapter', { version, book, chapter }),
  getStrong: (testament: Testament, number: number) => invoke<StrongEntry | null>('get_strong', { testament, number }),
  getSrcWords: (ids: number[]) => invoke<SrcWord[]>('get_src_words', { ids }),
};

/** Läuft die Oberfläche im Tauri-Fenster (und nicht in einem gewöhnlichen Browser)? */
export function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
