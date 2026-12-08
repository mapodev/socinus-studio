/**
 * Typed calls of the screenshot mode (`src-tauri/src/shots.rs`, debug builds only). Part of the
 * IPC layer; only `src/app/shots/` uses it. Outside the mode `shotsScript` gives null and the
 * other commands refuse.
 */
import { invoke } from '@tauri-apps/api/core';

export interface ShotCapture {
  path: string;
  width: number;
  height: number;
  /** Luminance spread of the image; near 0 = blank. */
  spread: number;
}

export const shotsScript = () => invoke<unknown>('shots_script');
export const shotsLog = (message: string) => invoke<void>('shots_log', { message });
export const shotsQuit = (code: number) => invoke<void>('shots_quit', { code });
export const shotsPresent = (label: string) => invoke<void>('shots_present', { label });
export const shotsQuick = (query: string) => invoke<void>('shots_quick', { query });
/** `crop` = [x, y, width, height] in CSS pixels of a page `viewWidth` wide (cut out afterwards). */
export const shotsCapture = (label: string, name: string, crop: [number, number, number, number] | null = null, viewWidth = 0) =>
  invoke<ShotCapture>('shots_capture', { label, name, crop, viewWidth });
