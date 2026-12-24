/**
 * Started tasks in the window (FEATURES L05): starting a task lays out the window (one undo step,
 * like a layout preset) and puts the task's checklist into the session (meta `task`, saved with
 * the session by Rust like the link groups: per window, offline, never sent anywhere). While the
 * window runs, dock changes, the link groups and actions tick the checklist's steps.
 */
import type { DockviewApi } from 'dockview-react';
import { translate } from '../i18n';
import { useLinks, useSettings, type Passage } from '../store';
import { getDockApi } from '../workspaceApi';
import { recordLayoutChange } from '../undo/handlers/layout';
import { afterDiscard, unsavedWork } from '../unsaved';
import { setSessionTask, useSession } from '../sessions/sessions';
import { buildTaskLayout } from './layout';
import { autoTick, newTask, parseTask, taskTitleKey, toggleStep, type TaskDef, type TaskState, type WorkspaceSnapshot } from './model';
import './texts';

/** The task of this window's session, or null. */
export function currentTask(): TaskState | null {
  return parseTask(useSession.getState().meta.task);
}

/** React: the task of this window's session (re-renders when it changes). */
export function useTask(): TaskState | null {
  const raw = useSession((s) => s.meta.task);
  return raw === undefined ? null : parseTask(raw);
}

function save(task: TaskState | null): void {
  setSessionTask(task);
}

/** The workspace as the step checks see it. */
export function snapshot(api: Pick<DockviewApi, 'panels' | 'activePanel'> | null, action?: string): WorkspaceSnapshot {
  const links = useLinks.getState();
  return {
    panels: (api?.panels ?? []).map((p) => ({ component: p.api.component, params: (p.params ?? {}) as Record<string, unknown> })),
    active: api?.activePanel?.api.component ?? null,
    passage: links.passage.A,
    word: links.word.A != null,
    action,
  };
}

/** Building a task layout: its own panel changes tick nothing. */
let building = false;

/** Ticks the current task's steps from the workspace now. */
export function evaluateTask(action?: string): void {
  if (building) return;
  const task = currentTask();
  if (!task) return;
  const next = autoTick(task, snapshot(getDockApi(), action));
  if (next !== task) save(next);
}

/**
 * Starts a task: group A goes to the passage (the chosen word is cleared, so "study a word" waits
 * for a new one), the window gets the task's layout and the session the fresh checklist.
 */
export function startTask(def: TaskDef, input: string, passage?: Passage): void {
  // The task's layout replaces every panel: unsaved changes are asked about first (`unsaved.ts`).
  afterDiscard(unsavedWork(), 'closePanel', () => begin(def, input, passage));
}

function begin(def: TaskDef, input: string, passage?: Passage): void {
  const links = useLinks.getState();
  if (passage) links.setPassage('A', passage);
  if (links.word.A) links.setWord('A', null);
  const lang = useSettings.getState().uiLang;
  building = true;
  try {
    recordLayoutChange('undo.layout.preset', (api) => buildTaskLayout(api, def, input, lang), { name: translate(lang, taskTitleKey(def.id)) });
  } finally {
    building = false;
  }
  save(newTask(def, input, passage, Date.now()));
  evaluateTask();
}

export function toggleTaskStep(stepId: string): void {
  const task = currentTask();
  if (task) save(toggleStep(task, stepId));
}

export function setTaskCollapsed(collapsed: boolean): void {
  const task = currentTask();
  if (!task) return;
  const next = { ...task };
  if (collapsed) next.collapsed = true;
  else delete next.collapsed;
  save(next);
}

/** Removes the checklist (the layout stays). */
export function dismissTask(): void {
  if (currentTask()) save(null);
}

/** Ticks steps while the window runs: dock changes, link groups, actions. Returns the cleanup. */
export function connectTasks(api: DockviewApi): () => void {
  let timer: number | undefined;
  const soon = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => evaluateTask(), 150);
  };
  const subs = [api.onDidLayoutChange(soon), api.onDidActivePanelChange(() => evaluateTask())];
  const unsubLinks = useLinks.subscribe((s, prev) => {
    if (s.passage.A !== prev.passage.A || s.word.A !== prev.word.A) soon();
  });
  const onAction = (e: Event) => {
    const id = (e as CustomEvent<unknown>).detail;
    if (typeof id === 'string') evaluateTask(id);
  };
  window.addEventListener('sozzini:action', onAction);
  return () => {
    window.clearTimeout(timer);
    for (const s of subs) s.dispose();
    unsubLinks();
    window.removeEventListener('sozzini:action', onAction);
  };
}
