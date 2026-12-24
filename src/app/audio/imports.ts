/**
 * Ways into the audiobook import (plan 1.0.0 AB3): files and folders picked in Rust's dialogs, and
 * files dropped onto a workspace window through the shared drop routing (`src/app/dropClaims.ts`).
 * Each hands its paths to the audiobooks panel, which stages them and shows the preview.
 *
 * Drops: audio files (by extension) are always an audiobook import. ZIP archives and folders could
 * just as well be modules (`ModuleDrop`), so they go to the audiobooks only while that panel is on
 * screen, the way the reference auditor takes manuscripts while it is visible. Rust approved the
 * dropped paths before any of this runs (`commands::approved`), so the stage may read them.
 */
import { create } from 'zustand';
import { audiobooksApi, inTauri } from '../../ipc/api';
import { claimDrops } from '../dropClaims';
import { getDockApi } from '../workspaceApi';
import { audioErrorText, openAudiobooks } from './store';
import { useUi } from '../ui';

/** Extensions of the audio files the import reads (`commands/audiobooks.rs::EXTENSIONS` without `zip`). */
export const AUDIO_EXTENSIONS: readonly string[] = ['m4b', 'm4a', 'mp4', 'mp3', 'flac', 'ogg', 'oga', 'opus', 'wav', 'mka', 'webm'];

const AUDIO = new RegExp(`\\.(?:${AUDIO_EXTENSIONS.join('|')})$`, 'i');
const ARCHIVE = /\.zip$/i;
/** The last part of a path has no extension: a folder (a dropped folder of MP3 files). */
const NO_EXTENSION = /(?:^|[\\/])[^\\/.]+[\\/]?$/;

/** The dropped paths the audiobook import takes. */
export function audioDropClaim(paths: readonly string[], panelVisible: boolean): string[] {
  return paths.filter((p) => AUDIO.test(p) || (panelVisible && (ARCHIVE.test(p) || NO_EXTENSION.test(p))));
}

/** Paths waiting for the audiobooks panel to stage them. */
export interface ImportRequest {
  paths: string[];
  /** Distinguishes two requests with the same paths. */
  seq: number;
  /** Opens the book when the import added or replaced exactly one, or when it is already in the
   * library ("Open with" and the Downloads watch, AB5). */
  open?: boolean;
}

let seq = 0;

export const useAudioImport = create<{ request: ImportRequest | null }>()(() => ({ request: null }));

/**
 * Hands `paths` to the audiobooks panel (opened, or brought to the front). Paths still waiting (a
 * preview is open, the next drop waits for it) are kept: the new ones join them.
 */
export function requestAudioImport(paths: string[], options: { open?: boolean } = {}): void {
  if (paths.length === 0) return;
  seq += 1;
  const waiting = useAudioImport.getState().request;
  const all = waiting ? [...waiting.paths, ...paths.filter((p) => !waiting.paths.includes(p))] : paths;
  const open = options.open === true || waiting?.open === true;
  useAudioImport.setState({ request: { paths: all, seq, ...(open ? { open: true } : {}) } });
  openAudiobooks();
}

/** The waiting request, taken (only one panel stages it). */
export function takeAudioImport(): ImportRequest | null {
  const r = useAudioImport.getState().request;
  if (r) useAudioImport.setState({ request: null });
  return r;
}

/** Rust's file dialog (audio files and ZIP archives); `hint` opens it at a file to choose again. */
export async function pickAudiobookFiles(hint?: string): Promise<void> {
  if (!inTauri()) return;
  try {
    const paths = await audiobooksApi.pickFiles(hint);
    if (paths?.length) requestAudioImport(paths);
  } catch (e) {
    useUi.getState().showNotice({ text: audioErrorText(e), error: true });
  }
}

/** Rust's folder dialog (a folder of audio files). */
export async function pickAudiobookFolder(): Promise<void> {
  if (!inTauri()) return;
  try {
    const folder = await audiobooksApi.pickFolder();
    if (folder) requestAudioImport([folder]);
  } catch (e) {
    useUi.getState().showNotice({ text: audioErrorText(e), error: true });
  }
}

function panelVisible(): boolean {
  return getDockApi()?.panels.some((p) => p.api.component === 'audiobooks' && p.api.isVisible) ?? false;
}

/** Claims audiobook drops in this window; returns the release. */
export function startAudioDrops(): () => void {
  return claimDrops((paths) => {
    const taken = audioDropClaim(paths, panelVisible());
    requestAudioImport(taken);
    return taken;
  });
}
