/**
 * Complete backup / move to a new computer (src-tauri/src/commands/fullbackup.rs, FEATURES F19).
 * Paths come from native dialogs; one job runs at a time; progress arrives as `backup-progress`.
 */
import { invoke } from './invoke';
import type { BackupCounts, ImportMode, MobileImportReport } from './api';

export interface BackupTarget {
  kind: 'removable' | 'cloud';
  name: string;
  path: string;
  free: number | null;
  total: number | null;
}

export interface BackupItem {
  title: string;
  kind: string;
  size: number;
}

export interface BackupPlan {
  counts: Partial<BackupCounts> & Record<string, number>;
  userBytes: number;
  sessions: number;
  slides: number;
  slidesBytes: number;
  /** Scene collections of the Live Studio. */
  shows: number;
  showsBytes: number;
  books: BackupItem[];
  modules: BackupItem[];
  targets: BackupTarget[];
}

export interface BackupInclude {
  settings: boolean;
  sessions: boolean;
  slides: boolean;
  /** Scene collections of the Live Studio, without the files of its media library. */
  shows: boolean;
  books: boolean;
  modules: boolean;
}

export interface ExportResult {
  path: string;
  bytes: number;
  free: number | null;
}

export type BackupFileKind = 'full' | 'data' | 'socinusBible';

export interface PickedFile {
  name: string;
  kind: BackupFileKind;
  encrypted: boolean;
  size: number;
}

export interface BackupPreview {
  kind: BackupFileKind;
  createdAt: number | null;
  appVersion: string | null;
  platform: string | null;
  counts: Partial<BackupCounts> & Record<string, number>;
  settings: number;
  sessions: number;
  slides: number;
  shows: number;
  books: BackupItem[];
  modules: BackupItem[];
  totalBytes: number;
  report: MobileImportReport | null;
}

export interface RestoreResult {
  counts: BackupCounts;
  settings: Record<string, string> | null;
  sessions: number;
  slides: number;
  shows: number;
  /** Of `shows`: added beside another state of the show, which stays as it is. */
  showsBeside: number;
  books: number;
  modules: number;
  skippedModules: number;
  /** Parts that failed after the user data was restored (details in the log). */
  warnings: string[];
}

export interface AutoStatus {
  lastAt: number | null;
  lastPath: string | null;
  lastBytes: number | null;
  lastError: string | null;
  failedAt: number | null;
}

export interface AutoView {
  enabled: boolean;
  folder: string | null;
  everyDays: number;
  onQuit: boolean;
  keep: number;
  modules: boolean;
  hasPassword: boolean;
  status: AutoStatus;
  running: boolean;
  folderOk: boolean;
  folderFree: number | null;
}

export interface AutoInput {
  enabled: boolean;
  everyDays: number;
  onQuit: boolean;
  keep: number;
  modules: boolean;
  /** `undefined` keeps the password, `''` removes it. */
  password?: string;
}

export type BackupPhase = 'write' | 'verify' | 'restore' | 'auto' | 'quit';

export interface BackupProgress {
  phase: BackupPhase;
  done: number;
  total: number;
}

export const backupApi = {
  plan: () => invoke<BackupPlan>('backup_plan'),
  targets: () => invoke<BackupTarget[]>('backup_targets'),
  /** Save dialog (opens at `directory` or the first USB stick), write, verify; `null` if the dialog was cancelled. */
  exportFull: (include: BackupInclude, settings: Record<string, string> | null, password: string | null, directory: string | null) =>
    invoke<ExportResult | null>('backup_export_full', { request: { include, settings, password: password || null, directory } }),
  cancel: () => invoke<void>('backup_cancel'),
  pick: () => invoke<PickedFile | null>('backup_pick_restore'),
  preview: (password: string | null) => invoke<BackupPreview>('backup_preview', { password: password || null }),
  /** `previousSettings`: the current settings, kept on disk before restored ones replace them. */
  restore: (mode: ImportMode, include: BackupInclude, password: string | null, previousSettings: Record<string, string> | null) =>
    invoke<RestoreResult>('backup_restore', { request: { mode, include, password: password || null, previousSettings } }),
  reloadAll: () => invoke<void>('backup_reload_all'),
  autoGet: () => invoke<AutoView>('backup_auto_get'),
  autoSet: (input: AutoInput) => invoke<AutoView>('backup_auto_set', { input }),
  autoPickFolder: (directory: string | null) => invoke<AutoView | null>('backup_auto_pick_folder', { directory }),
  autoTick: (settings: Record<string, string> | null) => invoke<AutoView>('backup_auto_tick', { settings }),
  autoRunNow: (settings: Record<string, string> | null) => invoke<AutoView>('backup_auto_run_now', { settings }),
};

/** Subscribes to progress events; resolves to the unsubscribe function. */
export async function listenBackupProgress(cb: (p: BackupProgress) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<BackupProgress>('backup-progress', (e) => cb(e.payload));
}

/** Subscribes to changes of the automatic backup status. */
export async function listenBackupAuto(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('backup-auto-changed', () => cb());
}

/** Subscribes to "a backup was restored" (every window reloads). */
export async function listenBackupRestored(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('backup-restored', () => cb());
}
