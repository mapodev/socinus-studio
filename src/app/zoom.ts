import { inTauri } from '../ipc/api';

/** Zoom of the whole UI (⌘+ / ⌘− / ⌘0): steps, clamping and applying it to the web view. */
export const ZOOM_MIN = 0.7;
/** 200 % (WCAG 1.4.4 Resize Text; 0.8). */
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;

export function clampZoom(z: unknown): number {
  const n = typeof z === 'number' && Number.isFinite(z) ? z : 1;
  return Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, n)) * 100) / 100;
}

/** One step bigger (`1`) or smaller (`-1`), rounded to whole percent. */
export function stepZoom(z: number, dir: 1 | -1): number {
  return clampZoom(Math.round((z + dir * ZOOM_STEP) * 100) / 100);
}

/** Percentage for display, e.g. 1.1 → "110 %". */
export function zoomLabel(z: number): string {
  return `${Math.round(z * 100)} %`;
}

/** Scales the whole web view: natively in the Tauri window, CSS zoom in a plain browser. */
export function applyZoom(z: number): void {
  if (inTauri()) {
    void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => getCurrentWebview().setZoom(z)).catch(() => undefined);
  } else {
    document.documentElement.style.zoom = String(z);
  }
}
