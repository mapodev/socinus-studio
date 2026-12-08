/**
 * Typed calls of the quick lookup (`commands/quick.rs`, FEATURES N44). Part of the IPC layer;
 * `api.ts` re-exports it. The popup window may only use `lookup`, `model`, `hide` and `open`.
 */
import { invoke } from '@tauri-apps/api/core';
import type { LText, Testament } from './api';
import type { UiLang } from '../app/i18n';

/** What a lookup or a tray entry opens in a workspace window. */
export type QuickTarget =
  | { kind: 'passage'; from: number; to: number }
  | { kind: 'strong'; testament: Testament; number: number }
  | { kind: 'word'; text: string }
  | { kind: 'plans' };

export type LookupRequest =
  | { kind: 'passage'; version: string; from: number; to: number }
  | { kind: 'strong'; testament: Testament; number: number }
  | { kind: 'word'; version: string; text: string };

export interface QuickVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  text: string;
}

export interface QuickStrong {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  def: LText | null;
}

export interface QuickHit {
  canonId: number;
  segs: { t: string; h: boolean }[];
}

export interface QuickPreview {
  version: string | null;
  protected: boolean;
  verses: QuickVerse[];
  more: boolean;
  strongs: QuickStrong[];
  hits: QuickHit[];
}

export interface TrayEntry {
  label: string;
  target: QuickTarget;
}

export interface TrayLabels {
  open: string;
  lookup: string;
  verseOfDay: string;
  recent: string;
  plans: string;
  presentation: string;
  nextSlide: string;
  prevSlide: string;
  endPresentation: string;
  keepRunning: string;
  quit: string;
}

export interface TrayModel {
  labels: TrayLabels;
  verse: TrayEntry | null;
  recent: TrayEntry[];
  plans: TrayEntry[];
}

export interface QuickSettings {
  hotkeyEnabled: boolean;
  /** Global-shortcut accelerator ("Alt+Space", "Control+Shift+KeyL"). */
  hotkey: string;
  trayEnabled: boolean;
  keepRunning: boolean;
}

export interface QuickStatus {
  settings: QuickSettings;
  defaultHotkey: string;
  hotkeyActive: boolean;
  /** `invalid`, `no-modifier`, `reserved:<what>`, `in-use`. */
  hotkeyProblem: string | null;
  trayActive: boolean;
  trayProblem: string | null;
}

/** Event to the popup: it was shown. */
export const QUICK_SHOWN = 'quick:shown';
/** Event to a workspace window: a target is waiting (`quickApi.takePending`). */
export const QUICK_OPEN = 'quick:open';
/** Event to all windows: the settings changed (tray menu toggle). */
export const QUICK_SETTINGS = 'quick:settings';

export const quickApi = {
  lookup: (request: LookupRequest, lang: UiLang) => invoke<QuickPreview>('quick_lookup', { request, lang }),
  model: () => invoke<TrayModel>('quick_model'),
  hide: (giveBack: boolean) => invoke<void>('quick_hide', { giveBack }),
  open: (target: QuickTarget) => invoke<void>('quick_open', { target }),
  show: () => invoke<void>('quick_show'),
  takePending: () => invoke<QuickTarget | null>('quick_take_pending'),
  trayUpdate: (model: TrayModel) => invoke<void>('quick_tray_update', { model }),
  status: () => invoke<QuickStatus>('quick_status'),
  set: (settings: QuickSettings) => invoke<QuickStatus>('quick_set', { settings }),
};
