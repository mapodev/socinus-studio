/**
 * Audiobooks (src-tauri/src/commands/audiobooks.rs, ADR 0011, plan 1.0.0 AB1): import (pick → stage →
 * preview → commit or discard), the library, covers, bookmarks and the bundled catalogue. Part of the
 * IPC layer; panels never call `invoke` directly.
 *
 * Files are chosen in dialogs Rust shows (or dropped onto a window): only those paths can be staged.
 * Covers arrive as JPEG bytes (`ArrayBuffer`); an empty one means "no cover of its own" (catalogue
 * books use the bundled `/audiobooks/covers/<file>`).
 */
import { invoke } from './invoke';

export type AudiobookContainer = 'mp4' | 'mp3' | 'flac' | 'ogg' | 'wav' | 'matroska';
export type AudiobookCodec = 'aac' | 'he-aac' | 'alac' | 'mp3' | 'flac' | 'vorbis' | 'opus' | 'pcm';
export type ChapterSource = 'track' | 'chpl' | 'id3' | 'vorbis' | 'matroska' | 'none';

/** Why a file or folder was not imported (`audiobooks::Reject`). */
export type AudiobookReject =
  | 'drm'
  | 'unsupported'
  | 'truncated'
  | 'damaged'
  | 'too-large'
  | 'too-long'
  | 'too-many-chapters'
  | 'not-audio'
  | 'empty'
  | 'encrypted'
  | 'unsafe-archive'
  | 'nested-archive'
  | 'too-many-files';

export const AUDIOBOOK_REJECTS: readonly AudiobookReject[] = [
  'drm', 'unsupported', 'truncated', 'damaged', 'too-large', 'too-long', 'too-many-chapters', 'not-audio', 'empty', 'encrypted',
  'unsafe-archive', 'nested-archive', 'too-many-files',
];

export interface StagedDelivery {
  kind: 'complete' | 'parts';
  /** File names in playback order (never paths). */
  names: string[];
  totalMs: number;
  sizeBytes: number;
  chapters: number;
  chapterSource: ChapterSource;
  containers: AudiobookContainer[];
  codecs: AudiobookCodec[];
  /** The app's key of exactly these files. */
  deliveryKey: string;
  /** Within the catalogue duration of the edition (the shop's cut). */
  matchesCatalog: boolean;
}

export type StagedProblem =
  | { kind: 'gap'; missing: number[] }
  | { kind: 'duplicate'; track: number; disc: number | null; names: string[] }
  | { kind: 'version-mismatch'; completeMs: number; partsMs: number };

export type StagedPlan =
  | { kind: 'add' }
  | { kind: 'replace'; id: string; title: string }
  | { kind: 'duplicate'; id: string; title: string };

export interface StagedBook {
  index: number;
  title: string;
  author: string | null;
  lang: string | null;
  /** Catalogue edition `<work>:<lang>`. */
  catalogId: string | null;
  workSlug: string | null;
  recognizedBy: 'tags' | 'fingerprint' | 'chapters' | null;
  bookKey: string;
  /** The first is preferred. */
  deliveries: StagedDelivery[];
  problems: StagedProblem[];
  plan: StagedPlan;
  cover: 'catalog' | 'file' | null;
  catalogCover: string | null;
  /** HE-AAC plays without its high band (a note in the preview). */
  heAac: boolean;
  canKeepInPlace: boolean;
}

export interface AudiobookStage {
  token: string;
  books: StagedBook[];
  rejected: { name: string; reason: AudiobookReject }[];
  /** Files skipped silently (pictures, texts next to the audio). */
  ignored: number;
}

export interface AudiobookChoice {
  index: number;
  action: 'add' | 'replace' | 'skip';
  /** Index into `deliveries` (default 0). */
  delivery?: number;
  keepInPlace?: boolean;
}

export interface AudiobookCommit {
  added: string[];
  replaced: string[];
  skipped: number;
  failed: { title: string; error: string }[];
}

/** Event payload of `audiobooks://progress`. */
export interface AudiobookProgress {
  phase: 'scan' | 'unpack' | 'probe' | 'copy';
  done: number;
  total: number;
}

export const AUDIOBOOK_PROGRESS = 'audiobooks://progress';

export interface AudiobookItem {
  id: string;
  bookKey: string;
  deliveryKey: string;
  catalogId: string | null;
  workSlug: string | null;
  lang: string | null;
  title: string;
  author: string | null;
  totalMs: number;
  delivery: 'complete' | 'parts';
  chapterSource: ChapterSource;
  cover: 'catalog' | 'file' | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  positionMs: number;
  rate: number;
  lastPlayedAt: number | null;
  parts: number;
  chapters: number;
  /** A file is gone: the book cannot play until it is imported again. */
  missing: boolean;
}

export interface AudiobookPart {
  partNo: number;
  fileFp: string;
  durationMs: number;
  sizeBytes: number;
  fileName: string;
  stored: boolean;
  container: AudiobookContainer;
  codec: AudiobookCodec;
  missing: boolean;
}

export interface AudiobookChapter {
  partNo: number;
  idx: number;
  startMs: number;
  endMs: number;
  /** Start on the book's timeline. */
  globalStartMs: number;
  title: string;
}

export interface AudiobookBookmark {
  id: string;
  audiobookId: string;
  positionMs: number;
  note: string | null;
  createdAt: number;
}

export interface AudiobookDetail extends Omit<AudiobookItem, 'missing' | 'parts' | 'chapters'> {
  parts: AudiobookPart[];
  chapters: AudiobookChapter[];
  bookmarks: AudiobookBookmark[];
}

export interface AudiobookCatalogItem {
  id: string;
  workId: string;
  rank: number;
  workSlug: string | null;
  lang: 'de' | 'en' | 'pl';
  title: string;
  author: string;
  durationSec: number;
  payhipId: string;
  cover: string;
  /** Id of the library book of this edition. */
  owned: string | null;
}

/** Longest bookmark note (characters). */
export const AUDIOBOOK_NOTE_MAX = 2000;

/** URL of a bundled catalogue cover. */
export function catalogCoverUrl(file: string): string {
  return `/audiobooks/covers/${encodeURIComponent(file)}`;
}

/** The i18n key explaining an `[audiobook:<code>]` error, or null for other errors. */
export function audiobookErrorKey(e: unknown): string | null {
  const code = /\[audiobook:([a-z-]+)\]/.exec(String(e))?.[1];
  return code ? `audiobooks.err.${code}` : null;
}

export const audiobooksApi = {
  pickFiles: (hint?: string) => invoke<string[] | null>('audiobooks_pick_files', { hint: hint ?? null }),
  pickFolder: () => invoke<string | null>('audiobooks_pick_folder'),
  stage: (paths: string[]) => invoke<AudiobookStage>('audiobooks_stage', { paths }),
  stagedCover: (token: string, index: number) => invoke<ArrayBuffer>('audiobooks_staged_cover', { token, index }),
  commit: (token: string, choices: AudiobookChoice[]) => invoke<AudiobookCommit>('audiobooks_commit', { token, choices }),
  discard: (token: string) => invoke<void>('audiobooks_discard', { token }),
  list: () => invoke<AudiobookItem[]>('audiobooks_list'),
  get: (id: string) => invoke<AudiobookDetail>('audiobook_get', { id }),
  remove: (id: string) => invoke<void>('audiobook_delete', { id }),
  cover: (id: string) => invoke<ArrayBuffer>('audiobook_cover', { id }),
  bookmarks: (id: string) => invoke<AudiobookBookmark[]>('audiobook_bookmarks', { id }),
  addBookmark: (id: string, positionMs: number, note?: string | null) =>
    invoke<AudiobookBookmark>('audiobook_bookmark_add', { id, positionMs: Math.max(0, Math.round(positionMs)), note: note ?? null }),
  setBookmarkNote: (bookmarkId: string, note: string | null) => invoke<AudiobookBookmark>('audiobook_bookmark_note', { bookmarkId, note }),
  deleteBookmark: (bookmarkId: string) => invoke<void>('audiobook_bookmark_delete', { bookmarkId }),
  catalog: () => invoke<AudiobookCatalogItem[]>('audiobooks_catalog'),
};
