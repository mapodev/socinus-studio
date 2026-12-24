/**
 * App Sandbox of the Mac App Store edition (`commands/sandbox.rs`, docs/STORES.md). Part of the IPC
 * layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';

/** A folder picked in an earlier run that the sandboxed app could not reach again at start. */
export interface FolderAccessProblem {
  /** `sync`, `mirror`, `backup` or `recordings`. */
  key: string;
  /** The folder as the feature keeps it. */
  path: string;
  /**
   * `unavailable`: deleted or on a disk that is not connected; `moved`: moved or renamed;
   * `notGranted`: named by settings restored from another edition's backup, never chosen here.
   */
  reason: 'unavailable' | 'moved' | 'notGranted';
  /** Where a moved folder is now. */
  now: string | null;
}

export interface SandboxStatus {
  /** Runs in the App Sandbox (Mac App Store edition). */
  active: boolean;
  problems: FolderAccessProblem[];
}

const OUTSIDE: SandboxStatus = { active: false, problems: [] };
let cached: Promise<SandboxStatus> | null = null;

export const sandboxApi = {
  status: () => invoke<SandboxStatus>('sandbox_status'),
  /** Asked once per window; outside Tauri or on failure: not sandboxed. */
  cachedStatus: (): Promise<SandboxStatus> => (cached ??= invoke<SandboxStatus>('sandbox_status').then((s) => s ?? OUTSIDE, () => OUTSIDE)),
};
