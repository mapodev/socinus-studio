/**
 * Settings become undoable where they are changed by the user: every setter of the settings
 * stores (`useSettings`, `useCiteSettings`) is wrapped once, so Settings, menus, the one box,
 * `ThemeSwitch` and the reader toolbar all record without code at each call site. Not recorded:
 * `setEffectiveScheme` (the automatic theme by OS or clock), changes that arrive from other
 * windows (they set the state directly) and the undo/redo steps themselves (also direct).
 * Sliders and repeated steps (zoom, text size, evening hours, errata address) coalesce.
 * The quick-lookup and MCP switches live in Rust; their panels record with `recordQuick`/`recordMcp`.
 */
import type { StoreApi, UseBoundStore } from 'zustand';
import { mcpApi } from '../../../ipc/api';
import { quickApi, type QuickSettings } from '../../../ipc/quick';
import { useCiteSettings } from '../../cite/settings';
import { translate } from '../../i18n';
import { useSettings } from '../../store';
import { useUi } from '../../ui';
import { recordingSettings, recordSettingsChange, recordUi, registerUndoHandler } from '../index';

/** Label of a setter's step; unknown setters (added later) get the generic one. */
export const SETTING_LABELS: Readonly<Record<string, string>> = {
  setScheme: 'undo.settings.theme',
  setThemeMode: 'undo.settings.theme',
  setEvening: 'undo.settings.evening',
  setZoom: 'undo.settings.zoom',
  setEditionOrder: 'undo.settings.edition-order',
  setUiLang: 'undo.settings.language',
  setFontSize: 'undo.settings.font-size',
  setDefaultVersion: 'undo.settings.bible',
  setReaderOption: 'undo.settings.reader',
  setHintsDismissed: 'undo.settings.hints',
  setStyle: 'undo.settings.citation',
  setCiteLang: 'undo.settings.citation',
  setFootnoteFormat: 'undo.settings.citation',
  setErrataAddress: 'undo.settings.errata',
};

/** Setters that are not user steps. */
const SKIP = new Set(['setEffectiveScheme']);
/** Setters that fire in bursts (sliders, steps, typing): one entry per burst. */
const COALESCE = new Set(['setZoom', 'setFontSize', 'setEvening', 'setErrataAddress']);

const WRAPPED = Symbol('undo-wrapped');
type Fn = ((...args: unknown[]) => unknown) & { [WRAPPED]?: true };
type Data = Record<string, unknown>;

function data(state: object): Data {
  return Object.fromEntries(Object.entries(state).filter(([, v]) => typeof v !== 'function'));
}

/** The changed keys of two states as an undo/redo pair; null when nothing changed. */
export function diffSettings(before: Data, after: Data): { undo: Data; redo: Data } | null {
  const undo: Data = {};
  const redo: Data = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
    undo[k] = before[k];
    redo[k] = after[k];
  }
  return Object.keys(redo).length > 0 ? { undo, redo } : null;
}

/**
 * Replaces every `set…` function of `store` with one that records its change: through
 * `record(label, mutate, coalesceKey)`. Idempotent.
 */
export function wrapSetters(store: StoreApi<object>, record: (label: string, mutate: () => void, coalesceKey?: string) => void): void {
  const state = store.getState() as Record<string, unknown>;
  const patch: Record<string, Fn> = {};
  for (const [key, value] of Object.entries(state)) {
    if (!key.startsWith('set') || typeof value !== 'function' || SKIP.has(key) || (value as Fn)[WRAPPED]) continue;
    const original = value as Fn;
    const label = SETTING_LABELS[key] ?? 'undo.settings.change';
    const wrapped: Fn = (...args: unknown[]) => {
      // Inside a recorded change (another setter, or `recordSettingsChange` by a caller): one entry.
      if (nested > 0 || recordingSettings()) return original(...args);
      let result: unknown;
      nested += 1;
      try {
        record(label, () => {
          result = original(...args);
        }, COALESCE.has(key) ? `setting:${key}` : undefined);
      } finally {
        nested -= 1;
      }
      return result;
    };
    wrapped[WRAPPED] = true;
    patch[key] = wrapped;
  }
  if (Object.keys(patch).length > 0) store.setState(patch);
}

/** Depth of wrapped setters running (a setter calling another records once). */
let nested = 0;

wrapSetters(useSettings as unknown as StoreApi<object>, recordSettingsChange);

// Citation settings: their own store and handler (not part of `settings.patch`).
const cite = useCiteSettings as unknown as UseBoundStore<StoreApi<object>>;
registerUndoHandler<Data>('settings.cite', { undo: (p) => cite.setState(p), redo: (p) => cite.setState(p) });
wrapSetters(cite, (label, mutate, coalesceKey) => {
  const before = data(cite.getState());
  mutate();
  const d = diffSettings(before, data(cite.getState()));
  if (d) recordUi({ type: 'settings.cite', labelKey: label, scope: 'settings', undo: d.undo, redo: d.redo, coalesceKey });
});

// --- Settings kept in Rust (quick lookup, MCP) -------------------------------------------------

/** Window event: settings kept in Rust changed by undo/redo (open settings pages reload). */
export const RUST_SETTINGS_CHANGED = 'sozzini:rust-settings';
const reloaded = () => window.dispatchEvent(new Event(RUST_SETTINGS_CHANGED));

registerUndoHandler<QuickSettings>('settings.quick', {
  undo: async (p) => {
    await quickApi.set(p);
    reloaded();
  },
  redo: async (p) => {
    await quickApi.set(p);
    reloaded();
  },
});

/** Records a change of the quick-lookup settings (hotkey, tray, keep running). */
export function recordQuick(before: QuickSettings, after: QuickSettings): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  recordUi({ type: 'settings.quick', labelKey: 'undo.settings.quick', scope: 'settings', undo: before, redo: after });
}

interface Mcp {
  enabled: boolean;
  userData: boolean;
}

/**
 * MCP access may only be narrowed by undo, redo and history jumps: switching access to the
 * user's notes or the server on again needs the user's own click (Marcin's decision). The
 * narrowing part of a step is applied; the widening part is skipped with a notice.
 */
export function narrowedMcp(current: Mcp, wanted: Mcp): { next: Mcp; skipped: boolean } {
  const next = { enabled: current.enabled && wanted.enabled, userData: current.userData && wanted.userData };
  const skipped = next.enabled !== wanted.enabled || next.userData !== wanted.userData;
  return { next, skipped };
}

const applyMcp = async (p: Mcp) => {
  const status = await mcpApi.status();
  const { next, skipped } = narrowedMcp({ enabled: status.enabled, userData: status.userData }, p);
  if (next.enabled !== status.enabled || next.userData !== status.userData) await mcpApi.set(next.enabled, next.userData);
  if (skipped) useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, 'undo.settings.mcp-click') });
  reloaded();
};
registerUndoHandler<Mcp>('settings.mcp', { undo: applyMcp, redo: applyMcp });

/** Records a change of the MCP switches. */
export function recordMcp(before: Mcp, after: Mcp): void {
  if (before.enabled === after.enabled && before.userData === after.userData) return;
  recordUi({ type: 'settings.mcp', labelKey: 'undo.settings.mcp', scope: 'settings', undo: before, redo: after });
}
