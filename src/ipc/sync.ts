/**
 * Sync through a `.sscloud` file (`commands/sync.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';
import type { Anchor } from './user';

/** Sync through a `.sscloud` file in a cloud folder (0.4.0, `commands/sync.rs`). */
export type SyncState =
  | 'unlinked' | 'syncing' | 'synced' | 'waiting' | 'missing' | 'key' | 'newer' | 'foreign' | 'otherSet'
  | 'security' | 'tooLarge' | 'removed' | 'readOnly' | 'error'
  /** Writing stopped after repeated write/verify failures or an internal error, until "Sync now". */
  | 'paused';

export interface SyncStatus {
  linked: boolean;
  state: SyncState;
  error: string | null;
  file: string | null;
  deviceName: string;
  deviceId: string;
  encrypted: boolean;
  lastSyncAt: number | null;
  lastCycleMs: number | null;
  rev: number;
  /** Changed entries not yet in the file. */
  pendingChanges: number;
  /** Entries this device keeps but cannot place (missing works, editions). */
  unplaced: number;
  notSynced: number;
  refused: number;
  conflicts: number;
  /** Returning-device prompt: entries that may have been deleted elsewhere. */
  held: number;
  /** Many deletes from the file at once wait for the user (the entries stay meanwhile). */
  heldDeletes: number;
  readOnly: boolean;
  repairOffered: boolean;
  /** A replacing restore waits for the re-join with the sync file (nothing is synced meanwhile). */
  rejoin: boolean;
  warnings: string[];
  /** Newest write of another device: name and time. */
  lastForeign: [string, number] | null;
  /** Conflicted copies of the sync file that wait to be merged (new, incomplete, locked, online only). */
  siblingsWaiting: number;
  /** Conflicted copies that will not merge as they are (another sync file, other encryption, damaged …). */
  siblingsRefused: number;
  /** Up to 10 of them, those that will not merge first, then those whose rename waits. */
  siblingList: SyncSibling[];
  /** Failed cycles in a row (transient errors are retried after 15 s → 5 min, others every 15 min). */
  consecutiveFailures?: number;
  /** The user paused sync: nothing is read or written until resumed (changes are kept). */
  userPaused?: boolean;
  /** When the next attempt after a failure is due (ms since 1970). */
  nextRetryAt?: number | null;
  /** The last cycle that read the file. */
  lastRun?: SyncRun | null;
}

/** One sync cycle as the status indicator's details show it. */
export interface SyncRun {
  /** End of the cycle (ms since 1970). */
  at: number;
  ms: number;
  error: string | null;
  /** The file was written and the write confirmed. */
  wrote: boolean;
  /** Own changes the write carried, per entity of the sync catalogue (`other`: unknown entities), largest first. */
  sent: [string, number][];
  /** Entries the merge changed here, per entity, largest first. */
  received: [string, number][];
}

/** A conflicted copy of the sync file made by the cloud service (spec §9.2). */
export interface SyncSibling {
  name: string;
  /** `retiring`: merged; the rename waits until the cloud service releases the file (or, with
   * `E_NAME_TOO_LONG`, cannot happen while the sync file's name is that long). */
  state: 'waiting' | 'refused' | 'retiring';
  code: string | null;
}

export interface SyncTarget {
  name: string;
  path: string;
  /** A sync file already in that folder. */
  existing: string | null;
}

export interface SyncPreview {
  toFile: Record<string, number>;
  toHere: Record<string, number>;
  matched: Record<string, number>;
}

export interface SyncInspect {
  valid: boolean;
  error: string | null;
  encrypted: boolean;
  devices: string[];
  preview: SyncPreview | null;
}

export interface SyncDevice {
  id: string;
  name: string;
  platform: string;
  app: string;
  appVersion: string;
  lastSyncAt: number;
  own: boolean;
  clockAhead: boolean;
}

export interface SyncConflict {
  entity: string;
  id: string;
  title: string;
  createdAt: number;
}

/** "Connect a phone": the join link for Socinus Bible and its QR code (no passphrase, no path). */
export interface SyncPhoneLink {
  link: string;
  provider: 'icloud' | 'dropbox' | 'onedrive' | 'gdrive' | 'nextcloud' | 'other';
  /** File name the phone looks for (`null` when the name cannot be carried). */
  fileName: string | null;
  /** Modules per side; `modules` holds `width * width` characters, `1` = dark, row by row. */
  width: number;
  modules: string;
}

export const syncApi = {
  status: () => invoke<SyncStatus>('sync_status'),
  targets: () => invoke<SyncTarget[]>('sync_targets'),
  /** Native folder dialog, opened by the user's click; `null` if cancelled. */
  pickFolder: () => invoke<string | null>('sync_pick_folder'),
  pickFile: () => invoke<string | null>('sync_pick_file'),
  inspect: (file: string, passphrase?: string | null) => invoke<SyncInspect>('sync_inspect', { file, passphrase: passphrase || null }),
  /** Without a passphrase only with `plaintext: true`, the user's explicit choice (audit F7). */
  create: (folder: string, deviceName: string, passphrase: string | null, plaintext = false) =>
    invoke<SyncStatus>('sync_create', { folder, deviceName, passphrase: passphrase || null, plaintext }),
  join: (file: string, deviceName: string, passphrase?: string | null) => invoke<SyncStatus>('sync_join', { file, deviceName, passphrase: passphrase || null }),
  unlink: () => invoke<SyncStatus>('sync_unlink'),
  now: () => invoke<void>('sync_now'),
  /** Pauses (`true`) or resumes sync; kept across restarts, resuming syncs at once. */
  pause: (paused: boolean) => invoke<SyncStatus>('sync_pause', { paused }),
  renameDevice: (name: string) => invoke<void>('sync_rename_device', { name }),
  devices: () => invoke<SyncDevice[]>('sync_devices'),
  forgetDevice: (deviceId: string) => invoke<void>('sync_forget_device', { deviceId }),
  resolveHeld: (keep: boolean) => invoke<void>('sync_resolve_held', { keep }),
  /** Many deletes arrived at once: apply them here too, or keep the entries everywhere. */
  resolveDeletes: (apply: boolean) => invoke<void>('sync_resolve_deletes', { apply }),
  /** `titles: false`: only entity and id (titles stay empty), for lists that mark their own entries. */
  conflicts: (limit?: number, titles = true) => invoke<SyncConflict[]>('sync_conflicts', { limit, titles }),
  keepConflict: (entity: string, id: string) => invoke<boolean>('sync_conflict_dismiss', { entity, id }),
  repair: () => invoke<SyncStatus>('sync_repair'),
  startOver: (passphrase?: string | null) => invoke<SyncStatus>('sync_start_over', { passphrase: passphrase || null }),
  setPassphrase: (passphrase: string) => invoke<void>('sync_set_passphrase', { passphrase }),
  phoneLink: () => invoke<SyncPhoneLink>('sync_phone_link'),
  /** Where this device reads now (spec §7.6); ignored while not linked. */
  setPlace: (anchor: Anchor) => invoke<void>('sync_set_place', { anchor }),
  /** Where another device offers to continue reading; `null` when there is nothing to offer. */
  placeOffer: () => invoke<PlaceOffer | null>('sync_place_offer'),
  /** Synced preferences Studio applies (spec §7.4); `null` when not linked. */
  prefs: () => invoke<Record<string, unknown> | null>('sync_prefs'),
  /** Records local preference values; `onlyMissing`: only keys the sync file does not hold yet. */
  putPrefs: (values: Record<string, unknown>, onlyMissing: boolean) => invoke<number>('sync_put_prefs', { values, onlyMissing }),
};

/** A reading place of another device (spec §7.6). */
export interface PlaceOffer {
  /** Record id and newest stamp: together they name one offer (a dismissal is kept per offer). */
  id: string;
  stamp: string;
  deviceName: string;
  platform: string;
  app: string;
  updatedAt: number;
  /** Verse place: canon id and the edition read there (`null`: unknown edition). */
  canonId: number | null;
  edition: string | null;
  /** Work place, placed in this device's content. */
  workSlug: string | null;
  lang: string | null;
  blockId: number | null;
}

/** Preferences or reading places of other devices arrived (spec §7.4, §7.6). */
export interface SyncShared {
  prefs: boolean;
  places: boolean;
  /** Sent once after linking (create or join). */
  linked?: boolean;
  /** A pull gave up while a sync cycle held the engine: pull again and fill what the file lacks. */
  fill?: boolean;
}

/** Subscribes to `sync-shared-changed`; resolves to the unsubscribe function. */
export async function listenSyncShared(cb: (s: SyncShared) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SyncShared>('sync-shared-changed', (e) => cb(e.payload));
}

/** Subscribes to `sync-status-changed`; resolves to the unsubscribe function. */
export async function listenSyncStatus(cb: (s: SyncStatus) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SyncStatus>('sync-status-changed', (e) => cb(e.payload));
}
