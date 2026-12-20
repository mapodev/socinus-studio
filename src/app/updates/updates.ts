/**
 * Update flow (V030-PLAN §14): a quiet check at most once a day from the main window, "Check for
 * Updates…" on demand, and the dialog state. Nothing is installed without the user's click on
 * "Install and restart".
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { inTauri } from '../../ipc/api';
import { updatesApi, type UpdateInfo, type UpdateMode } from '../../ipc/updates';
import { currentLabel } from '../../ipc/windows';
import { PLATFORM, type Platform } from '../platform';
import { settleSaves } from '../autosave';
import { useSettings } from '../store';
import { errorTextNow } from '../userData';
import { dueForCheck, percent, shouldOffer } from './logic';

/** When the last check ran and which version the user skipped (not undoable, not in Settings). */
interface UpdatePrefs {
  lastCheck: number | null;
  skipped: string | null;
}

export const useUpdatePrefs = create<UpdatePrefs>()(persist((): UpdatePrefs => ({ lastCheck: null, skipped: null }), { name: 'sozzini.updates' }));

/**
 * Text key of a Store notice for this platform: the Store editions are the Mac App Store build on
 * macOS and the Microsoft Store MSIX on Windows (`update_mode` answers `store` for both).
 */
export function storeKey(key: 'store' | 'storeLabel' | 'storeHint', platform: Platform = PLATFORM): string {
  return `updates.${platform === 'macos' ? key.replace('store', 'appStore') : key}`;
}

export type UpdatePhase =
  | { kind: 'closed' }
  /** A Store edition: "Check for Updates…" says the Store updates the app. */
  | { kind: 'store' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'error'; message: string; info: UpdateInfo | null }
  | { kind: 'available'; info: UpdateInfo }
  | { kind: 'downloading'; info: UpdateInfo; percent: number | null }
  | { kind: 'installing'; info: UpdateInfo };

export const useUpdateDialog = create<{ phase: UpdatePhase }>()(() => ({ phase: { kind: 'closed' } }));

const setPhase = (phase: UpdatePhase) => useUpdateDialog.setState({ phase });

const busy = () => {
  const k = useUpdateDialog.getState().phase.kind;
  return k === 'checking' || k === 'downloading' || k === 'installing';
};

/** How this build is updated (Rust `update_mode`), asked once per window; null until known or off Tauri. */
export const useUpdateMode = create<{ mode: UpdateMode | null }>()(() => ({ mode: null }));

let modeAsked: Promise<UpdateMode | null> | null = null;

/** Asks Rust once how this build is updated; a failed answer counts as unknown (the website build's behaviour). */
export function loadUpdateMode(): Promise<UpdateMode | null> {
  if (!inTauri()) return Promise.resolve(null);
  modeAsked ??= Promise.resolve()
    .then(() => updatesApi.mode())
    .then(
      (mode) => {
        useUpdateMode.setState({ mode });
        return mode;
      },
      () => null,
    );
  return modeAsked;
}

/**
 * Checks for a newer version; `manual` opens the dialog at once and also reports "up to date". The
 * Microsoft Store edition never checks: asked by the user, it says that the Store updates it.
 */
export async function checkForUpdates(manual: boolean): Promise<void> {
  if (!inTauri() || busy()) return;
  if ((await loadUpdateMode()) === 'store') {
    if (manual) setPhase({ kind: 'store' });
    return;
  }
  if (busy()) return;
  if (manual) setPhase({ kind: 'checking' });
  try {
    const info = await updatesApi.check();
    useUpdatePrefs.setState({ lastCheck: Date.now() });
    const { skipped } = useUpdatePrefs.getState();
    if (info && shouldOffer(info.version, info.currentVersion, skipped, manual)) setPhase({ kind: 'available', info });
    else if (manual) setPhase({ kind: 'current' });
  } catch (e) {
    // The quiet check stays quiet (offline is normal); it tries again the next day.
    useUpdatePrefs.setState({ lastCheck: Date.now() });
    if (manual) setPhase({ kind: 'error', message: errorTextNow(e), info: null });
  }
}

/** The automatic check, from the main window only and at most once a day. */
export function startupCheck(now = Date.now()): boolean {
  if (!inTauri() || currentLabel() !== 'main' || useUpdateMode.getState().mode === 'store') return false;
  if (!dueForCheck(useSettings.getState().autoUpdateCheck, useUpdatePrefs.getState().lastCheck, now)) return false;
  void checkForUpdates(false);
  return true;
}

export function closeUpdate(): void {
  if (!busy()) setPhase({ kind: 'closed' });
}

/** "Skip this version": the automatic check stays quiet until a newer one appears. */
export function skipVersion(version: string): void {
  useUpdatePrefs.setState({ skipped: version });
  setPhase({ kind: 'closed' });
}

/** Downloads (with progress), installs and restarts. */
export async function installUpdate(info: UpdateInfo): Promise<void> {
  if (busy()) return;
  setPhase({ kind: 'downloading', info, percent: null });
  const stop = await updatesApi.onProgress((p) => {
    const phase = useUpdateDialog.getState().phase;
    if (phase.kind === 'downloading') setPhase({ ...phase, percent: percent(p.downloaded, p.total) });
  });
  try {
    await updatesApi.install();
    setPhase({ kind: 'installing', info });
    await updatesApi.restart();
  } catch (e) {
    setPhase({ kind: 'error', message: errorTextNow(e), info });
  } finally {
    stop();
  }
}

/**
 * Writes pending edits of this window (editors flush on `pagehide`, the layout on `beforeunload`),
 * waits until those saves are done and confirms it, so the install can go ahead.
 */
export async function flushPendingEdits(): Promise<void> {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('beforeunload'));
  await settleSaves();
  await updatesApi.flushed().catch(() => undefined);
}
