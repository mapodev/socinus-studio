/**
 * Global hotkeys of the Live Studio (`commands/live_hotkeys.rs`, `live/hotkeys.rs`; package L,
 * `src/live/hotkeys.ts`). Part of the IPC layer; `api.ts` re-exports it. The Live Studio window
 * only: it sends the bindings it wants system-wide and gets their action ids back as events.
 */
import { invoke } from './invoke';

/** Event to the Live Studio: a global hotkey was pressed (payload: the action id). */
export const LIVE_HOTKEY = 'live:hotkey';

/** A binding to register system-wide: an action id and an accelerator ("Control+Shift+Digit1"). */
export interface LiveGlobalBinding {
  action: string;
  key: string;
}

/** What became of a global binding (`live::hotkeys::GlobalAnswer`). */
export interface LiveGlobalAnswer {
  action: string;
  key: string;
  registered: boolean;
  /** `invalid`, `no-modifier`, `reserved:<what>`, `duplicate`, `in-use`, `off`. */
  problem: string | null;
}

export const liveHotkeysApi = {
  /** Replaces the window's global hotkeys (at most 32); unregistered when the window closes. */
  set: (bindings: LiveGlobalBinding[]) => invoke<LiveGlobalAnswer[]>('live_hotkeys_set', { bindings }),
};
