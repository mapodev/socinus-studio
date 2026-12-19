/**
 * Program updates from the GitHub releases (src-tauri/src/commands/updates.rs, V030-PLAN §14).
 * The web view never contacts the network itself; Rust checks, downloads and verifies.
 */
import { invoke } from './invoke';
import { listenAll } from './windows';

/**
 * `install`: download, verify, install, restart. `notice`: only point to the download page (.deb,
 * debug builds). `store`: the Microsoft Store edition, which the Store updates (never checks itself).
 */
export type UpdateMode = 'install' | 'notice' | 'store';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
  /** RFC 3339 */
  date: string | null;
  mode: UpdateMode;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export const updatesApi = {
  /** Newer version or null (up to date). */
  check: () => invoke<UpdateInfo | null>('update_check'),
  /** Downloads, verifies and installs the update found by the last check (Windows: the installer ends the app). */
  install: () => invoke<void>('update_install'),
  restart: () => invoke<void>('update_restart'),
  openPage: () => invoke<void>('update_open_page'),
  /** How this build is updated (`store`: by the Microsoft Store, the app never checks). */
  mode: () => invoke<UpdateMode>('update_mode'),
  onProgress: (cb: (p: UpdateProgress) => void) => listenAll<UpdateProgress>('update-progress', (e) => cb(e.payload)),
  /** Every window: write pending edits now, the installer may end the app; then call `flushed`. */
  onFlush: (cb: () => void) => listenAll<null>('update-flush', () => cb()),
  /** This window's pending edits are written (the install waits for every workspace window, at most 5 s). */
  flushed: () => invoke<void>('update_flushed'),
};
