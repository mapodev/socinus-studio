import { describe, expect, it } from 'vitest';
import { PANELS } from '../../panels/registry';
import { dictionaries } from '../i18n';
import { layoutPanels } from './layout';
import {
  autoTick,
  newTask,
  parseTask,
  progress,
  readTaskInput,
  stepKey,
  stepSatisfied,
  TASKS,
  taskDef,
  taskTextKey,
  taskTitleKey,
  toggleStep,
  type StepCheck,
  type TaskState,
  type WorkspaceSnapshot,
} from './model';
import './texts';

const REGISTERED = new Set(PANELS.map((p) => p.id));

/** Every panel kind a step check names. */
function checkPanel(c: StepCheck): string | null {
  return 'panel' in c ? c.panel : null;
}

const snap = (over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot => ({ panels: [], active: null, passage: { book: 1, chapter: 1 }, word: false, ...over });

describe('task definitions', () => {
  it('offers the six task starts with unique ids and steps', () => {
    expect(TASKS.map((t) => t.id)).toEqual(['sermon', 'passage', 'doctrine', 'work', 'group', 'livestream']);
    for (const t of TASKS) {
      const ids = t.steps.map((s) => s.id);
      expect(new Set(ids).size, t.id).toBe(ids.length);
      expect(t.steps.length, t.id).toBeGreaterThanOrEqual(3);
      expect(t.steps.some((s) => s.check.kind !== 'manual'), `${t.id} ticks something by itself`).toBe(true);
    }
  });

  it('lays out and checks only panels of the registry', () => {
    for (const t of TASKS) {
      for (const slot of t.layout) expect(REGISTERED.has(slot.panel), `${t.id}: layout panel ${slot.panel}`).toBe(true);
      for (const s of t.steps) {
        const p = checkPanel(s.check);
        if (p) expect(REGISTERED.has(p), `${t.id}.${s.id}: panel ${p}`).toBe(true);
      }
    }
  });

  it('places every slot next to an earlier one and focuses a slot of the layout', () => {
    for (const t of TASKS) {
      expect(t.layout[0]!.position, t.id).toBeUndefined();
      t.layout.forEach((slot, i) => {
        if (i > 0) expect(slot.position && slot.position.ref < i, `${t.id} slot ${i}`).toBe(true);
      });
      expect(t.focus >= 0 && t.focus < t.layout.length, t.id).toBe(true);
    }
  });

  it('a step that waits for a visit is not ticked by the panel focused at the start', () => {
    for (const t of TASKS) {
      const focused = t.layout[t.focus]!.panel;
      for (const s of t.steps) if (s.check.kind === 'visited') expect(s.check.panel, `${t.id}.${s.id}`).not.toBe(focused);
    }
  });

  it('the panels a step needs are in the layout or open from it (work, dossier pages)', () => {
    for (const t of TASKS) {
      const laid = new Set(t.layout.map((s) => s.panel));
      for (const s of t.steps) {
        const p = checkPanel(s.check);
        if (p && p !== 'work') expect(laid.has(p), `${t.id}.${s.id}: ${p} in the layout`).toBe(true);
      }
    }
  });

  it('has its texts in German, English and Polish', () => {
    const dicts = dictionaries();
    const keys = ['task.heading', 'task.checklist', 'task.progress', 'task.start', 'task.cancel', 'task.dismiss', 'task.collapse', 'task.expand', 'task.allDone', 'task.replaces'];
    for (const t of TASKS) {
      keys.push(taskTitleKey(t.id), taskTextKey(t.id), ...t.steps.map((s) => stepKey(t.id, s.id)));
      if (t.input !== 'none') keys.push(`task.input.${t.input}`, `task.input.${t.input}.example`, `task.error.${t.input}`);
      else keys.push('task.input.none');
    }
    for (const lang of ['de', 'en', 'pl'] as const) {
      const missing = keys.filter((k) => !dicts[lang][k]);
      expect(missing, lang).toEqual([]);
    }
  });
});

describe('task layout', () => {
  it('links linkable panels to group A and passes the topic to the search', () => {
    const panels = layoutPanels(taskDef('doctrine')!, 'Präexistenz', 'en', 7);
    expect(panels.map((p) => p.component)).toEqual(['search', 'dossier', 'notes']);
    expect(panels[0]!.params).toMatchObject({ group: 'A', query: 'Präexistenz' });
    expect(panels[1]!.params).toMatchObject({ group: null });
    expect(panels[1]!.position).toEqual({ referencePanel: panels[0]!.id, direction: 'right' });
    expect(panels[0]!.title).toBe('Search');
  });

  it('opens a new sermon document next to the reader', () => {
    const panels = layoutPanels(taskDef('sermon')!, 'Joh 3', 'de', 1);
    expect(panels.map((p) => p.component)).toEqual(['reader', 'sermon', 'crossrefs', 'wordstudy']);
    expect(panels[1]!.params).toMatchObject({ group: 'A', documentId: null });
    expect(new Set(panels.map((p) => p.id)).size).toBe(panels.length);
  });
});

describe('task input', () => {
  const sermon = taskDef('sermon')!;
  it('reads passages in German, English and Polish', () => {
    expect(readTaskInput(sermon, 'Joh 3,16', 'de')).toEqual({ ok: true, input: 'Joh 3,16', passage: { book: 43, chapter: 3, verse: 16 } });
    expect(readTaskInput(sermon, 'Romans 8:28-30', 'en')).toEqual({ ok: true, input: 'Romans 8:28-30', passage: { book: 45, chapter: 8, verse: 28, verseTo: 30 } });
    expect(readTaskInput(sermon, 'Rz 8', 'pl')).toMatchObject({ ok: true, passage: { book: 45, chapter: 8 } });
  });

  it('refuses what is no passage or too short a topic', () => {
    expect(readTaskInput(sermon, 'grace', 'en')).toEqual({ ok: false, error: 'passage' });
    expect(readTaskInput(sermon, '  ', 'en')).toEqual({ ok: false, error: 'passage' });
    expect(readTaskInput(taskDef('doctrine')!, 'x', 'en')).toEqual({ ok: false, error: 'topic' });
    expect(readTaskInput(taskDef('doctrine')!, '  Trinity   debate ', 'en')).toEqual({ ok: true, input: 'Trinity debate' });
    expect(readTaskInput(taskDef('work')!, 'anything', 'en')).toEqual({ ok: true, input: '' });
  });
});

describe('checklist ticks', () => {
  const study = (): TaskState => newTask(taskDef('passage')!, 'John 1', { book: 43, chapter: 1 }, 1000);

  it('ticks each kind of step from what the workspace shows', () => {
    const task = study();
    expect(stepSatisfied({ kind: 'passage' }, snap({ passage: { book: 43, chapter: 1, verse: 5 } }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'passage' }, snap({ passage: { book: 43, chapter: 2 } }), task)).toBe(false);
    expect(stepSatisfied({ kind: 'word' }, snap({ word: true }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'visited', panel: 'compare' }, snap({ active: 'compare' }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'document', panel: 'notes' }, snap({ panels: [{ component: 'notes', params: { documentId: null } }] }), task)).toBe(false);
    expect(stepSatisfied({ kind: 'document', panel: 'notes' }, snap({ panels: [{ component: 'notes', params: { documentId: 4 } }] }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'param', panel: 'dossier', param: 'id' }, snap({ panels: [{ component: 'dossier', params: { id: ' ' } }] }), task)).toBe(false);
    expect(stepSatisfied({ kind: 'param', panel: 'dossier', param: 'id' }, snap({ panels: [{ component: 'dossier', params: { id: 'john-1-1' } }] }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'action', action: 'live-studio' }, snap({ action: 'live-studio' }), task)).toBe(true);
    expect(stepSatisfied({ kind: 'manual' }, snap({ action: 'live-studio', word: true }), task)).toBe(false);
  });

  it('keeps ticks once done and in the order of the steps', () => {
    let task = study();
    task = autoTick(task, snap({ passage: { book: 43, chapter: 1 }, active: 'compare' }));
    expect(task.done).toEqual(['passage', 'compare']);
    task = autoTick(task, snap({ passage: { book: 1, chapter: 1 }, word: true }));
    expect(task.done).toEqual(['passage', 'word', 'compare']);
    expect(progress(task)).toEqual({ done: 3, total: 5 });
  });

  it('returns the same task when nothing new is done', () => {
    const task = autoTick(study(), snap({ passage: { book: 43, chapter: 1 } }));
    expect(autoTick(task, snap({ passage: { book: 43, chapter: 1 } }))).toBe(task);
  });

  it('ticks and unticks by hand; an unticked step is not ticked again automatically', () => {
    let task = autoTick(study(), snap({ passage: { book: 43, chapter: 1 } }));
    task = toggleStep(task, 'passage');
    expect(task.done).toEqual([]);
    expect(task.off).toEqual(['passage']);
    expect(autoTick(task, snap({ passage: { book: 43, chapter: 1 } })).done).toEqual([]);
    task = toggleStep(task, 'passage');
    expect(task).toMatchObject({ done: ['passage'], off: [] });
    task = toggleStep(task, 'note');
    expect(task.done).toEqual(['passage', 'note']);
    expect(toggleStep(task, 'nonsense')).toBe(task);
  });

  it('a manual step is ticked by hand only', () => {
    let task = newTask(taskDef('group')!, 'Mk 4', { book: 41, chapter: 4 }, 1);
    task = autoTick(task, snap({ passage: { book: 41, chapter: 4 }, active: 'compare', panels: [{ component: 'study', params: { documentId: 9 } }] }));
    expect(task.done).toEqual(['passage', 'compare', 'questions']);
    expect(toggleStep(task, 'handout').done).toEqual(['passage', 'compare', 'questions', 'handout']);
  });
});

describe('saved task (session meta)', () => {
  it('round-trips through JSON', () => {
    const task = toggleStep(newTask(taskDef('livestream')!, 'Ps 23', { book: 19, chapter: 23 }, 5), 'test');
    expect(parseTask(JSON.parse(JSON.stringify({ ...task, collapsed: true })))).toEqual({ ...task, collapsed: true });
  });

  it('reads damaged or foreign data defensively', () => {
    expect(parseTask(undefined)).toBeNull();
    expect(parseTask({ id: 'unknown' })).toBeNull();
    expect(parseTask({ id: 'sermon', input: 'x' })).toBeNull(); // a passage task without passage
    expect(parseTask({ id: 'sermon', passage: { book: 99, chapter: 1 } })).toBeNull();
    expect(parseTask({ id: 'doctrine', input: 7, done: ['search', 'search', 'evil', 3], off: 'x', started: 'now', collapsed: 'yes' })).toEqual({
      id: 'doctrine',
      input: '',
      done: ['search'],
      off: [],
      started: 0,
    });
    expect(parseTask({ id: 'work', input: 'y'.repeat(500) })!.input.length).toBe(120);
  });
});
