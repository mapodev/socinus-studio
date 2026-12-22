/**
 * App undo/redo (V030-PLAN §3, §4.2). One timeline in Rust (`src-tauri/src/user/undo.rs`), filtered
 * per window: user data is journaled in Rust; shell state (settings, layout, sessions) is recorded
 * here as command-pattern entries (`recordUi`) whose `undo`/`redo` payloads are applied by the
 * handler registered for their `type`.
 *
 * - `recordUi`, `recordSettingsChange`, `recordInfo` never throw; a failed recording only loses the
 *   undo entry, never the change itself.
 * - A UI step whose handler fails is reverted in the timeline (`undo_mark`). Every failed step
 *   (handler, conflict, custom op, unreadable entry) shows a notice that offers to skip exactly
 *   that entry; Rust names it in the error (`undo.conflict:<id>` / `undo.failed:<id>`).
 * - `registerLocalUndo`: a focused editor that owns ⌘Z (the key routing is in `keys.ts`).
 * - Before every app undo, pending autosaves are written (`flushAllAutosaves`), so the last typing
 *   is its own entry and is undone first.
 * - `useUndo` / the menus read the state of this window (`store.ts`, refreshed on `undo-changed`).
 */
import { useMemo } from 'react';
import { undoApi, type UndoArgs, type UndoEntry, type UndoState, type UndoStep, type UndoUiEntry } from '../../ipc/undo';
import { flushAllAutosaves } from '../autosave';
import { translate, type UiLang } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { anchorLabel } from '../userData';
import type { Anchor } from '../../ipc/api';
import { refreshUndoState, useUndoStore } from './store';
import './texts';

export type UndoScope = 'settings' | 'session' | 'app';

export interface UiAction<P> {
  type: string;
  labelKey: string;
  args?: Record<string, string | number | null>;
  scope: UndoScope;
  undo: P;
  redo: P;
  coalesceKey?: string;
}

export interface UndoHandler<P> {
  undo(p: P): void | Promise<void>;
  redo(p: P): void | Promise<void>;
}

export interface LocalUndo {
  undo(): void;
  redo(): void;
}

// ---- session of this window ------------------------------------------------------------------

let session: string | null = null;

/** The session this window shows (set at session start); scopes `session` entries and the view. */
export function setUndoSession(id: string | null): void {
  session = id;
  void refreshUndoState(id);
}

export function undoSession(): string | null {
  return session;
}

// ---- recording -------------------------------------------------------------------------------

/**
 * Records a UI entry in the timeline. Never throws or rejects: resolves to the id of the entry (for
 * a toast's "Undo" through `undoEntry`), or null when recording failed.
 */
export function recordUi<P>(a: UiAction<P>): Promise<number | null> {
  try {
    const entry: UndoUiEntry = {
      type: a.type,
      labelKey: a.labelKey,
      args: a.args ?? {},
      scope: a.scope === 'session' ? `session:${session ?? 'local'}` : a.scope,
      undo: a.undo,
      redo: a.redo,
      coalesceKey: a.coalesceKey ?? null,
    };
    return undoApi.recordUi(entry).then(
      (id) => (typeof id === 'number' ? id : null),
      () => null,
    );
  } catch {
    // Recording is best effort: the change itself has happened.
    return Promise.resolve(null);
  }
}

const handlers = new Map<string, UndoHandler<unknown>>();

/** Registers how entries of `type` are undone/redone; returns the unregister function. */
export function registerUndoHandler<P>(type: string, h: UndoHandler<P>): () => void {
  const handler = h as UndoHandler<unknown>;
  handlers.set(type, handler);
  return () => {
    if (handlers.get(type) === handler) handlers.delete(type);
  };
}

export function undoHandler(type: string): UndoHandler<unknown> | undefined {
  return handlers.get(type);
}

type SettingsData = Record<string, unknown>;

/** The persisted settings (data fields, no setters). */
function settingsData(): SettingsData {
  return Object.fromEntries(Object.entries(useSettings.getState()).filter(([, v]) => typeof v !== 'function'));
}

registerUndoHandler<SettingsData>('settings.patch', {
  undo: (p) => {
    useSettings.setState(p);
  },
  redo: (p) => {
    useSettings.setState(p);
  },
});

let settingsDepth = 0;

/** True while `recordSettingsChange` runs its mutation: the setters it calls record nothing more (U2). */
export function recordingSettings(): boolean {
  return settingsDepth > 0;
}

/** Runs `mutate` and records the settings it changed as one `settings.patch` entry. */
export function recordSettingsChange(labelKey: string, mutate: () => void, coalesceKey?: string): void {
  const before = settingsData();
  settingsDepth += 1;
  try {
    mutate();
  } finally {
    settingsDepth -= 1;
  }
  try {
    const after = settingsData();
    const undo: SettingsData = {};
    const redo: SettingsData = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
      undo[k] = before[k];
      redo[k] = after[k];
    }
    if (Object.keys(redo).length === 0) return;
    recordUi({ type: 'settings.patch', labelKey, scope: 'settings', undo, redo, coalesceKey });
  } catch {
    // best effort, as recordUi
  }
}

/** Records an entry that is shown in History but cannot be undone (files written). Never throws. */
export function recordInfo(labelKey: string, args?: Record<string, string | number>): void {
  try {
    void undoApi.recordInfo(labelKey, (args ?? null) as UndoArgs | null).catch(() => undefined);
  } catch {
    // best effort
  }
}

// ---- local undo (editors) --------------------------------------------------------------------

const locals = new Map<HTMLElement, LocalUndo>();

/** An editor that owns ⌘Z/⇧⌘Z while focus is inside `el`; returns the unregister function. */
export function registerLocalUndo(el: HTMLElement, h: LocalUndo): () => void {
  locals.set(el, h);
  return () => {
    if (locals.get(el) === h) locals.delete(el);
  };
}

/** The registered editor containing `node`, if any. */
export function localUndoFor(node: Node | null): LocalUndo | undefined {
  for (let n = node; n; n = n.parentNode) {
    const h = locals.get(n as HTMLElement);
    if (h) return h;
  }
  return undefined;
}

/** Ends coalescing of edits (an editor lost focus): the next edit becomes a new entry. */
export function sealUndo(): void {
  void undoApi.seal().catch(() => undefined);
}

// ---- labels ----------------------------------------------------------------------------------

const MAX_ARG = 40;

/** The label of an entry in `lang` ("Delete Highlight", "Edit “Romans notes”"). */
export function entryLabel(e: Pick<UndoEntry, 'labelKey' | 'labelArgs'>, lang: UiLang): string {
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(e.labelArgs ?? {})) {
    if (typeof v === 'number') vars[k] = v;
    else if (typeof v === 'string') vars[k] = v.length > MAX_ARG ? `${v.slice(0, MAX_ARG - 1)}…` : v;
    else if (k === 'anchor' && v && typeof v === 'object') vars[k] = anchorLabel(v as Anchor, lang);
  }
  const text = translate(lang, e.labelKey, vars);
  return text === e.labelKey ? translate(lang, 'undo.action.unknown') : text;
}

/** "Undo Delete Highlight" / "Rückgängig: Markierung löschen" / "Cofnij: usuń zakreślenie". */
export function menuLabel(dir: 'undo' | 'redo', e: Pick<UndoEntry, 'labelKey' | 'labelArgs'>, lang: UiLang): string {
  let action = entryLabel(e, lang);
  // Polish continues the sentence after the colon in lower case (not names: "Utwórz „…”").
  if (lang === 'pl' && /^\p{Lu}\p{Ll}/u.test(action)) action = action[0]!.toLowerCase() + action.slice(1);
  return translate(lang, `undo.menu.${dir}`, { action });
}

/** Label overrides of the Edit menu for this window's state (none while a text field has focus). */
export function undoMenuLabels(s: UndoState | null, lang: UiLang, editing: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  if (!s || editing) return out;
  if (s.undo) out.undo = menuLabel('undo', s.undo, lang);
  if (s.redo) out.redo = menuLabel('redo', s.redo, lang);
  return out;
}

// ---- stepping --------------------------------------------------------------------------------

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** The entry a failed step names (`undo.conflict:<id>` / `undo.failed:<id>`), if any. */
export function failedEntry(e: unknown): { id: number; conflict: boolean } | null {
  const m = /undo\.(conflict|failed):(\d+)/.exec(String(e));
  return m ? { id: Number(m[2]), conflict: m[1] === 'conflict' } : null;
}

/** Tells that a step failed; offers to skip exactly entry `id` (it otherwise blocks ⌘Z). */
function notifyFailure(id: number | null, conflict: boolean): void {
  try {
    useUi.getState().showNotice({
      text: tr(conflict ? 'undo.conflict' : 'undo.failed'),
      error: true,
      action:
        id != null
          ? {
              label: tr('undo.skip'),
              run: () => {
                useUi.getState().showNotice(null);
                void undoApi.skip(id).catch(() => undefined);
              },
            }
          : undefined,
    });
  } catch {
    // nothing more to say
  }
}

/** Applies the UI part of a step; when the handler fails, reverts the step and says so. */
async function apply(step: UndoStep): Promise<boolean> {
  if (!step.ui) return true;
  try {
    const h = handlers.get(step.ui.type);
    if (!h) throw new Error(`no undo handler for ${step.ui.type}`);
    await (step.direction === 'undo' ? h.undo(step.ui.payload) : h.redo(step.ui.payload));
    return true;
  } catch {
    await undoApi.mark(step.entry.id, step.direction === 'undo' ? 'done' : 'undone').catch(() => undefined);
    notifyFailure(step.entry.id, false);
    return false;
  }
}

/** A step failed in Rust: say so and offer to skip the entry it names. */
function reportFailure(e: unknown): void {
  const f = failedEntry(e);
  notifyFailure(f?.id ?? null, f?.conflict ?? false);
}

async function flushEdits(): Promise<void> {
  await flushAllAutosaves().catch(() => undefined);
}

export async function undo(): Promise<void> {
  try {
    await flushEdits();
    const step = await undoApi.undo(session);
    if (step) await apply(step);
  } catch (e) {
    reportFailure(e);
  }
}

export async function redo(): Promise<void> {
  try {
    await flushEdits();
    const step = await undoApi.redo(session);
    if (step) await apply(step);
  } catch (e) {
    reportFailure(e);
  }
}

/**
 * Returns to the point right after entry `id` (History panel). The jump stops at the first step
 * that fails in Rust (the timeline stays where the last good step left it) and says so; a failing
 * UI step is reverted and said, the remaining steps still apply (they belong to other entries).
 */
export async function jumpTo(id: number): Promise<void> {
  try {
    await flushEdits();
    const jump = await undoApi.jump(session, id);
    for (const step of jump.steps) await apply(step);
    if (jump.failed) notifyFailure(jump.failed.id, jump.failed.conflict);
  } catch (e) {
    reportFailure(e);
  }
}

/**
 * Undoes entry `id` (a toast's "Undo", with the id its action returned) only if it is still what
 * ⌘Z would undo in this window; Rust checks and steps under one lock. Otherwise says that newer
 * changes came first and returns false.
 */
export async function undoEntry(id: number | null): Promise<boolean> {
  try {
    await flushEdits();
    const step = id != null ? await undoApi.undoEntry(session, id) : null;
    if (!step) {
      useUi.getState().showNotice({ text: tr('undo.entryNotOnTop'), error: true });
      return false;
    }
    return await apply(step);
  } catch (e) {
    reportFailure(e);
    return false;
  }
}

/** An action was too large to undo: the safety snapshot taken before is the way back. */
export function notifyTooLarge(): void {
  try {
    useUi.getState().showNotice({ text: tr('undo.tooLarge'), error: true });
  } catch {
    // nothing more to say
  }
}

export interface UndoView {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

/** The view of a state in `lang`: labels are the actions' own ("Delete Highlight"). */
export function undoView(s: UndoState | null, lang: UiLang): UndoView {
  return {
    canUndo: !!s?.canUndo,
    canRedo: !!s?.canRedo,
    undoLabel: s?.undo ? entryLabel(s.undo, lang) : null,
    redoLabel: s?.redo ? entryLabel(s.redo, lang) : null,
  };
}

/** Undo/redo availability and labels of this window. */
export function useUndo(): UndoView {
  const s = useUndoStore((x) => x.state);
  const lang = useSettings((x) => x.uiLang);
  return useMemo(() => undoView(s, lang), [s, lang]);
}
