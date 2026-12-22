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
import { listenHere } from './windows';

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
  | { kind: 'gap'; missing: number[]; /** Set when the set numbers its tracks per disc. */ disc?: number }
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
  listeningStats: (view: ListeningView) => invoke<ListeningStats>('audiobooks_listening_stats', { view }),
  offers: () => invoke<AudiobookOffer[]>('audiobook_offers'),
  declineOffer: (id: string, updatedAt: number) => invoke<void>('audiobook_offer_decline', { id, updatedAt }),
};

// ---- other devices and statistics (plan 1.0.0 AB4) ---------------------------------------------------

/** A newer place of another device ("continue at chapter 12, 3:10 (from iPhone)", `audiobooks::sync::Offer`). */
export interface AudiobookOffer {
  audiobookId: string;
  /** On the delivery held here (what `audiobook_play` takes as `at`). */
  positionMs: number;
  /** Index in the book's chapter list (0-based). */
  chapterIndex: number;
  chapterTitle: string;
  chapterOffsetMs: number;
  rate: number;
  updatedAt: number;
  /** The other device's name, when the sync knows it. */
  device: string | null;
}

/** The period of the listening statistics (`audiobooks::stats::View`). */
export type ListeningView =
  | { period: 'days'; count: number }
  | { period: 'month'; year: number; month: number }
  | { period: 'year'; year: number }
  | { period: 'total' };

export interface ListeningSummary {
  listenedMs: number;
  contentMs: number;
  /** Calendar days of the period begun up to today. */
  elapsedDays: number;
  averageMs: number;
  listeningDays: number;
}

export interface ListeningBookTotal {
  bookKey: string;
  title: string;
  author: string | null;
  listenedMs: number;
  /** Whole percent; null for a book no longer held and not finished. */
  percent: number | null;
  finished: boolean;
  audiobookId: string | null;
}

/** Everything the listening statistics show for one period (`audiobooks::stats::Stats`). */
export interface ListeningStats {
  today: string;
  todayMs: number;
  firstDay: string | null;
  overall: ListeningSummary;
  streaks: { current: number; longest: number };
  /** Hours: the milestones reached and the next one. */
  milestones: { reached: number[]; next: number | null };
  finishedBooks: number;
  range: { from: string; to: string };
  /** One bar per day (`YYYY-MM-DD`) or per month of a year (`YYYY-MM`). */
  bars: { key: string; listenedMs: number }[];
  summary: ListeningSummary;
  books: ListeningBookTotal[];
}

// ---- the player (plan 1.0.0 AB2) -----------------------------------------------------------------
// One player for the whole app runs in Rust (`audiobooks::player`); every command answers with its
// state, `audiobooks://state` repeats it to every workspace window on each change, and
// `audiobooks://position` carries the position about 10 times a second while playing.

/** The sleep timer (`player::sleep::SleepOption`). */
export type AudiobookSleep = { kind: 'off' } | { kind: 'minutes'; minutes: number } | { kind: 'chapter-end' };
/** Minutes the sleep timer offers (others are refused). */
export const AUDIOBOOK_SLEEP_MINUTES: readonly number[] = [5, 10, 15, 30, 45, 60];
/** Speeds the player plays (ADR 0011 point 7); others are rounded into this. */
export const AUDIOBOOK_RATE = { min: 0.5, max: 3, step: 0.05 } as const;
/** The app's skips (also the media keys'). */
export const AUDIOBOOK_SKIP_MS = { back: 15_000, forward: 30_000 } as const;

export type AudiobookPlayerStatus = 'idle' | 'paused' | 'playing' | 'finished';
/** Why playback stopped by itself; explained by `audiobooks.err.<error>`. */
export type AudiobookPlayerError = 'missing' | 'unreadable' | 'no-output' | 'device-lost';

/** The player's state (`player::Snapshot`). */
export interface AudiobookPlayerState {
  id: string | null;
  title: string | null;
  author: string | null;
  status: AudiobookPlayerStatus;
  positionMs: number;
  totalMs: number;
  rate: number;
  chapterIndex: number | null;
  chapterTitle: string | null;
  chapterStartMs: number;
  chapterEndMs: number;
  chapters: number;
  sleep: AudiobookSleep;
  sleepRemainingMs: number | null;
  /** How far the last resume went back after a pause. */
  rewoundMs: number;
  error: AudiobookPlayerError | null;
}

/** The position while playing (`player::Position`). */
export interface AudiobookPosition {
  id: string;
  positionMs: number;
  chapterIndex: number | null;
  sleepRemainingMs: number | null;
  /** The sleep timer's fade (1 = full volume). */
  volume: number;
}

export const AUDIOBOOK_STATE = 'audiobooks://state';
export const AUDIOBOOK_POSITION = 'audiobooks://position';
/** Sent to every workspace window when the player starts (payload `"audiobook"`): read-aloud stops. */
export const AUDIO_OWNER = 'audio-owner';

const ms = (v: number) => Math.max(0, Math.round(v));

export const audiobookPlayerApi = {
  /** Plays book `id` (from `atMs`, else where it was left, a little before after a pause), or the loaded book. */
  play: (id?: string | null, atMs?: number | null) => invoke<AudiobookPlayerState>('audiobook_play', { id: id ?? null, at: atMs == null ? null : ms(atMs) }),
  /** Pauses; read-aloud calls it when it starts. Does nothing when nothing plays. */
  pause: () => invoke<AudiobookPlayerState>('audiobook_pause'),
  toggle: () => invoke<AudiobookPlayerState>('audiobook_toggle'),
  seek: (positionMs: number) => invoke<AudiobookPlayerState>('audiobook_seek', { positionMs: ms(positionMs) }),
  skip: (deltaMs: number) => invoke<AudiobookPlayerState>('audiobook_skip', { deltaMs: Math.round(deltaMs) }),
  chapter: (index: number) => invoke<AudiobookPlayerState>('audiobook_chapter', { index }),
  chapterStep: (forward: boolean) => invoke<AudiobookPlayerState>('audiobook_chapter_step', { forward }),
  rate: (rate: number) => invoke<AudiobookPlayerState>('audiobook_rate', { rate }),
  sleep: (option: AudiobookSleep) => invoke<AudiobookPlayerState>('audiobook_sleep', { option }),
  /** Stops and unloads the book (its position is saved). */
  stop: () => invoke<AudiobookPlayerState>('audiobook_stop'),
  state: () => invoke<AudiobookPlayerState>('audiobook_player_state'),
};

// The player sends its state, position and owner events to each workspace window by name
// (`audiobooks/player::emit_workspaces`): each window listens to its own copy only, or it would
// handle every event once per open window.

/** Subscribes to the player's state; resolves to the unsubscribe function. */
export function listenAudiobookState(cb: (s: AudiobookPlayerState) => void): Promise<() => void> {
  return listenHere<AudiobookPlayerState>(AUDIOBOOK_STATE, (e) => cb(e.payload));
}

/** Subscribes to the position while playing. */
export function listenAudiobookPosition(cb: (p: AudiobookPosition) => void): Promise<() => void> {
  return listenHere<AudiobookPosition>(AUDIOBOOK_POSITION, (e) => cb(e.payload));
}

/** Subscribes to "another player took the audio" (the audiobook player started). */
export function listenAudioOwner(cb: (owner: string) => void): Promise<() => void> {
  return listenHere<string>(AUDIO_OWNER, (e) => cb(e.payload));
}

/** Subscribes to the progress of a stage or commit (AB3's import dialog). */
export async function listenAudiobookProgress(cb: (p: AudiobookProgress) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<AudiobookProgress>(AUDIOBOOK_PROGRESS, (e) => cb(e.payload));
}

// ---- shop links and the Downloads watch (plan 1.0.0 AB5) --------------------------------------------

/** How this build points to the shop (Rust decides per build, `audiobooks::shop`): `link` opens the
 * shop and the product pages in the browser; `hint` (Mac App Store edition) shows a sentence only. */
export type AudiobookShopMode = 'link' | 'hint';

/** The Downloads watch (`audiobooks::watch`). */
export interface AudiobookWatchState {
  enabled: boolean;
  /** A watcher runs now. */
  running: boolean;
  /** The Downloads folder can be read here (not in the App Sandbox). */
  available: boolean;
  /** The panel offered the watch once already. */
  offered: boolean;
}

/** An audiobook that appeared in the Downloads folder (approved for the import). */
export interface AudiobookFound {
  path: string;
  name: string;
  catalogId: string | null;
  title: string | null;
  author: string | null;
}

/** Event to one window: found audiobooks wait (`audiobookShopApi.takeFound`). */
export const AUDIOBOOK_FOUND = 'audiobooks://found';

export const audiobookShopApi = {
  mode: () => invoke<AudiobookShopMode>('audiobooks_shop'),
  /** The shop, or the product page of a catalogue edition (by its id; Rust builds the address). */
  open: (edition?: string | null) => invoke<void>('audiobooks_shop_open', { edition: edition ?? null }),
  watchState: () => invoke<AudiobookWatchState>('audiobooks_watch_state'),
  setWatch: (enabled: boolean) => invoke<AudiobookWatchState>('audiobooks_watch_set', { enabled }),
  /** True once, after the first import: offer the watch now. */
  offerWatch: () => invoke<boolean>('audiobooks_watch_offer'),
  takeFound: () => invoke<AudiobookFound[]>('audiobooks_watch_take'),
};
