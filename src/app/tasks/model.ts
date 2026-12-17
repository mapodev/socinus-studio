/**
 * Task starts with checklists (FEATURES L05, "What would you like to do today?"): the start page
 * offers a few tasks ("Prepare a sermon", "Study a passage" …). A task asks for at most one input
 * (a passage or a topic), lays out the window with the panels it needs, linked to group A, and
 * keeps a short checklist of next steps for the window's session. Steps tick themselves when the
 * workspace shows they were done (a panel looked at, a document started, a word chosen) and can be
 * ticked or unticked by hand. Pure data and functions here; the dock and session wiring is in
 * `tasks.ts`, the layout builder in `layout.ts`.
 */
import { parseQuery, type DisplayLang } from '../../core/bibleref';
import type { Passage } from '../store';

export type TaskId = 'sermon' | 'passage' | 'doctrine' | 'work' | 'group' | 'livestream';

/** What a task asks before it starts. */
export type TaskInput = 'passage' | 'topic' | 'none';

/** How a step notices that it was done. */
export type StepCheck =
  /** Group A shows the task's passage (book and chapter). */
  | { kind: 'passage' }
  /** A word is chosen in group A (a click on a word in the reader, the lexicon, a word study). */
  | { kind: 'word' }
  /** A panel of this kind was the active panel. */
  | { kind: 'visited'; panel: string }
  /** A panel of this kind holds a document (`documentId`: notes, study, sermon). */
  | { kind: 'document'; panel: string }
  /** A panel of this kind has a value for `param` (a dossier, a work, a search query). */
  | { kind: 'param'; panel: string; param: string }
  /** The action ran (menus, palette, buttons). */
  | { kind: 'action'; action: string }
  /** Ticked by hand only. */
  | { kind: 'manual' };

export interface TaskStep {
  id: string;
  check: StepCheck;
}

/** Where a slot goes: next to an earlier slot of the layout (by index). */
export interface SlotPosition {
  ref: number;
  direction: 'right' | 'below' | 'within';
}

export interface LayoutSlot {
  panel: string;
  /** Parameters besides the link group; `input` is the topic of a topic task. */
  params?: (input: string) => Record<string, unknown>;
  position?: SlotPosition;
}

export interface TaskDef {
  id: TaskId;
  /** lucide icon name (resolved by the start page). */
  icon: string;
  input: TaskInput;
  layout: LayoutSlot[];
  /** Index of the slot that is active when the layout is ready. */
  focus: number;
  steps: TaskStep[];
}

const nav = () => ({ documentId: null, nav: Date.now() });

export const TASKS: readonly TaskDef[] = [
  {
    id: 'sermon',
    icon: 'Mic',
    input: 'passage',
    layout: [
      { panel: 'reader' },
      { panel: 'sermon', params: nav, position: { ref: 0, direction: 'right' } },
      { panel: 'crossrefs', position: { ref: 0, direction: 'below' } },
      { panel: 'wordstudy', position: { ref: 2, direction: 'within' } },
    ],
    focus: 0,
    steps: [
      { id: 'passage', check: { kind: 'passage' } },
      { id: 'crossrefs', check: { kind: 'visited', panel: 'crossrefs' } },
      { id: 'word', check: { kind: 'word' } },
      { id: 'outline', check: { kind: 'document', panel: 'sermon' } },
    ],
  },
  {
    id: 'passage',
    icon: 'BookOpen',
    input: 'passage',
    layout: [
      { panel: 'reader' },
      { panel: 'lexicon', position: { ref: 0, direction: 'right' } },
      { panel: 'crossrefs', position: { ref: 0, direction: 'below' } },
      { panel: 'compare', position: { ref: 2, direction: 'within' } },
      { panel: 'notes', position: { ref: 1, direction: 'below' } },
    ],
    focus: 0,
    steps: [
      { id: 'passage', check: { kind: 'passage' } },
      { id: 'word', check: { kind: 'word' } },
      { id: 'crossrefs', check: { kind: 'visited', panel: 'crossrefs' } },
      { id: 'compare', check: { kind: 'visited', panel: 'compare' } },
      { id: 'note', check: { kind: 'document', panel: 'notes' } },
    ],
  },
  {
    id: 'doctrine',
    icon: 'Scale',
    input: 'topic',
    layout: [
      { panel: 'search', params: (q) => ({ query: q }) },
      { panel: 'dossier', position: { ref: 0, direction: 'right' } },
      { panel: 'notes', position: { ref: 1, direction: 'below' } },
    ],
    focus: 0,
    steps: [
      { id: 'search', check: { kind: 'param', panel: 'search', param: 'query' } },
      { id: 'dossier', check: { kind: 'param', panel: 'dossier', param: 'id' } },
      { id: 'source', check: { kind: 'param', panel: 'work', param: 'workId' } },
      { id: 'note', check: { kind: 'document', panel: 'notes' } },
    ],
  },
  {
    id: 'work',
    icon: 'BookText',
    input: 'none',
    layout: [
      { panel: 'library' },
      { panel: 'reader', position: { ref: 0, direction: 'right' } },
      { panel: 'notes', position: { ref: 1, direction: 'below' } },
    ],
    focus: 0,
    steps: [
      { id: 'open', check: { kind: 'param', panel: 'work', param: 'workId' } },
      { id: 'cited', check: { kind: 'visited', panel: 'reader' } },
      { id: 'note', check: { kind: 'document', panel: 'notes' } },
    ],
  },
  {
    id: 'group',
    icon: 'Users',
    input: 'passage',
    layout: [
      { panel: 'reader' },
      { panel: 'study', params: nav, position: { ref: 0, direction: 'right' } },
      { panel: 'compare', position: { ref: 0, direction: 'below' } },
      { panel: 'crossrefs', position: { ref: 2, direction: 'within' } },
    ],
    focus: 0,
    steps: [
      { id: 'passage', check: { kind: 'passage' } },
      { id: 'compare', check: { kind: 'visited', panel: 'compare' } },
      { id: 'questions', check: { kind: 'document', panel: 'study' } },
      { id: 'handout', check: { kind: 'manual' } },
    ],
  },
  {
    id: 'livestream',
    icon: 'Radio',
    input: 'passage',
    layout: [
      { panel: 'reader' },
      { panel: 'slides', position: { ref: 0, direction: 'right' } },
      { panel: 'notes', position: { ref: 0, direction: 'below' } },
    ],
    focus: 0,
    steps: [
      { id: 'passage', check: { kind: 'passage' } },
      { id: 'slides', check: { kind: 'visited', panel: 'slides' } },
      { id: 'studio', check: { kind: 'action', action: 'live-studio' } },
      { id: 'test', check: { kind: 'manual' } },
    ],
  },
];

export function taskDef(id: string): TaskDef | undefined {
  return TASKS.find((t) => t.id === id);
}

/** Text keys of a task: title, short description, input label and each step. */
export const taskTitleKey = (id: TaskId) => `task.${id}.title`;
export const taskTextKey = (id: TaskId) => `task.${id}.text`;
export const stepKey = (id: TaskId, step: string) => `task.${id}.step.${step}`;

// --- State of a started task (saved with the session) ------------------------------------------

export interface TaskState {
  id: TaskId;
  /** The input as typed (a passage reference or a topic; empty for tasks without input). */
  input: string;
  /** The passage of a passage task. */
  passage?: Passage;
  /** Steps done (ticked automatically or by hand). */
  done: string[];
  /** Steps unticked by hand: not ticked automatically again. */
  off: string[];
  started: number;
  /** The checklist is folded to its title line. */
  collapsed?: boolean;
}

const MAX_INPUT = 120;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stepIds(def: TaskDef, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set(def.steps.map((s) => s.id));
  return [...new Set(raw.filter((s): s is string => typeof s === 'string' && known.has(s)))];
}

function parsePassage(raw: unknown): Passage | undefined {
  if (!isObject(raw)) return undefined;
  const { book, chapter, verse, verseTo } = raw;
  if (!Number.isInteger(book) || !Number.isInteger(chapter) || (book as number) < 1 || (book as number) > 66 || (chapter as number) < 1) return undefined;
  const p: Passage = { book: book as number, chapter: chapter as number };
  if (Number.isInteger(verse) && (verse as number) > 0) p.verse = verse as number;
  if (p.verse != null && Number.isInteger(verseTo) && (verseTo as number) >= p.verse) p.verseTo = verseTo as number;
  return p;
}

/** A saved task (session meta `task`), read defensively; null when absent or unusable. */
export function parseTask(raw: unknown): TaskState | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const def = taskDef(raw.id);
  if (!def) return null;
  const passage = parsePassage(raw.passage);
  if (def.input === 'passage' && !passage) return null;
  const task: TaskState = {
    id: def.id,
    input: typeof raw.input === 'string' ? raw.input.slice(0, MAX_INPUT) : '',
    done: stepIds(def, raw.done),
    off: stepIds(def, raw.off),
    started: typeof raw.started === 'number' && Number.isFinite(raw.started) ? raw.started : 0,
  };
  if (passage) task.passage = passage;
  if (raw.collapsed === true) task.collapsed = true;
  return task;
}

export type InputResult = { ok: true; input: string; passage?: Passage } | { ok: false; error: 'passage' | 'topic' };

/** Reads what the user typed for a task: a passage ("Joh 3,16", "Romans 8") or a topic. */
export function readTaskInput(def: TaskDef, text: string, lang: DisplayLang): InputResult {
  const input = text.replace(/\s+/g, ' ').trim().slice(0, MAX_INPUT);
  if (def.input === 'none') return { ok: true, input: '' };
  if (def.input === 'topic') return input.length >= 2 ? { ok: true, input } : { ok: false, error: 'topic' };
  const ref = input ? parseQuery(input, lang) : null;
  if (!ref) return { ok: false, error: 'passage' };
  const passage: Passage = { book: ref.book, chapter: ref.chapter };
  if (ref.verseFrom != null && (ref.chapterTo == null || ref.chapterTo === ref.chapter)) {
    passage.verse = ref.verseFrom;
    if (ref.verseTo != null && ref.verseTo > ref.verseFrom) passage.verseTo = ref.verseTo;
  }
  return { ok: true, input, passage };
}

export function newTask(def: TaskDef, input: string, passage: Passage | undefined, now: number): TaskState {
  const task: TaskState = { id: def.id, input, done: [], off: [], started: now };
  if (passage) task.passage = { ...passage };
  return task;
}

// --- Automatic ticks ----------------------------------------------------------------------------

/** What the window shows right now (or the action that just ran). */
export interface WorkspaceSnapshot {
  panels: { component: string; params: Record<string, unknown> }[];
  /** Component of the active panel. */
  active: string | null;
  passage: Passage;
  /** A word is chosen in group A. */
  word: boolean;
  /** An action that just ran. */
  action?: string;
}

function hasValue(v: unknown): boolean {
  if (v == null) return false;
  if (typeof v === 'string') return v.trim() !== '';
  return true;
}

export function stepSatisfied(check: StepCheck, snap: WorkspaceSnapshot, task: TaskState): boolean {
  switch (check.kind) {
    case 'passage':
      return !!task.passage && snap.passage.book === task.passage.book && snap.passage.chapter === task.passage.chapter;
    case 'word':
      return snap.word;
    case 'visited':
      return snap.active === check.panel;
    case 'document':
      return snap.panels.some((p) => p.component === check.panel && typeof p.params.documentId === 'number');
    case 'param':
      return snap.panels.some((p) => p.component === check.panel && hasValue(p.params[check.param]));
    case 'action':
      return snap.action === check.action;
    case 'manual':
      return false;
  }
}

/**
 * Ticks the steps the snapshot shows as done. Ticks stay (a closed panel does not untick a step);
 * steps the user unticked are left alone. Returns the same object when nothing changed.
 */
export function autoTick(task: TaskState, snap: WorkspaceSnapshot): TaskState {
  const def = taskDef(task.id);
  if (!def) return task;
  const add = def.steps.filter((s) => !task.done.includes(s.id) && !task.off.includes(s.id) && stepSatisfied(s.check, snap, task)).map((s) => s.id);
  if (add.length === 0) return task;
  return { ...task, done: orderSteps(def, [...task.done, ...add]) };
}

function orderSteps(def: TaskDef, ids: string[]): string[] {
  return def.steps.map((s) => s.id).filter((id) => ids.includes(id));
}

/** Ticks or unticks a step by hand. An unticked step is not ticked automatically again. */
export function toggleStep(task: TaskState, stepId: string): TaskState {
  const def = taskDef(task.id);
  if (!def || !def.steps.some((s) => s.id === stepId)) return task;
  if (task.done.includes(stepId)) return { ...task, done: task.done.filter((s) => s !== stepId), off: orderSteps(def, [...task.off, stepId]) };
  return { ...task, done: orderSteps(def, [...task.done, stepId]), off: task.off.filter((s) => s !== stepId) };
}

export function progress(task: TaskState): { done: number; total: number } {
  const def = taskDef(task.id);
  const total = def?.steps.length ?? 0;
  return { done: def ? def.steps.filter((s) => task.done.includes(s.id)).length : 0, total };
}
