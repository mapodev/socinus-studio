/**
 * Local generations of the sync file (`src-tauri/src/commands/sync_history.rs`): the versions this
 * device kept in its app data folder, and the restore of one (entries live there but deleted or
 * changed now come back as local changes; nothing is deleted).
 */
import { invoke } from './invoke';

export interface SyncVersion {
  name: string;
  rev: number;
  size: number;
  /** When this device kept it (ms). */
  savedAt: number;
  /** From the file's header (ms); `null` when unreadable. */
  writtenAt: number | null;
  writtenBy: string | null;
  deviceName: string | null;
  /** Own bytes that failed their check (kept for a report; cannot be restored). */
  failed: boolean;
}

export const syncHistoryApi = {
  list: () => invoke<SyncVersion[]>('sync_history_list'),
  /** Returns the number of restored entries. */
  restore: (name: string) => invoke<number>('sync_history_restore', { name }),
};
