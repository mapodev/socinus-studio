/**
 * Startup marks for the cold-start budget (src-tauri/src/commands/perf.rs, FEATURES D5). Part of
 * the IPC layer; `api.ts` re-exports `markStartup`. Each stage is recorded once per app run.
 */
import { invoke } from '@tauri-apps/api/core';

export type StartupStage = 'page-start' | 'js-start' | 'workspace-restored' | 'chapter-ready';

const sent = new Set<StartupStage>();

function inTauriWindow(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Records a startup stage. `afterPaint` waits for the next frame to be painted first (the text is
 * on screen, not just in the DOM); a timeout stands in when frames are throttled (hidden window).
 * `at` (Unix ms) back-dates the stage, e.g. `performance.timeOrigin` for the start of the page.
 */
export function markStartup(stage: StartupStage, afterPaint = false, at?: number): void {
  if (sent.has(stage) || !inTauriWindow()) return;
  sent.add(stage);
  const send = () => void invoke('perf_mark', { stage, at: at ?? null }).catch(() => undefined);
  if (!afterPaint) return send();
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    send();
  };
  requestAnimationFrame(() => setTimeout(once, 0));
  setTimeout(once, 250);
}
