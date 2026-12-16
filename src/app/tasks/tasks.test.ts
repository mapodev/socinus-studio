// @vitest-environment happy-dom
/**
 * Task starts in a window: the layout, the checklist in the session (saved with `session_update`,
 * kept when the session's automatic title changes) and automatic ticks from dock, link groups and
 * actions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { setDockApi } = await import('../workspaceApi');
const { useLinks, useSettings } = await import('../store');
const { useSession, noteSessionEvent, flushSession } = await import('../sessions/sessions');
const { parseMeta } = await import('../sessions/model');
const { taskDef } = await import('./model');
const { connectTasks, currentTask, dismissTask, evaluateTask, setTaskCollapsed, startTask, toggleTaskStep } = await import('./tasks');

interface FakePanel {
  id: string;
  params: Record<string, unknown>;
  api: { component: string; setActive: () => void; updateParameters: (p: Record<string, unknown>) => void };
}

/** A dock with just what tasks and layouts use. */
function fakeDock() {
  const panels: FakePanel[] = [];
  const layoutFns: (() => void)[] = [];
  const activeFns: (() => void)[] = [];
  const dock = {
    panels,
    activePanel: undefined as FakePanel | undefined,
    clear() {
      panels.splice(0);
      dock.activePanel = undefined;
    },
    addPanel(o: { id: string; component: string; params?: Record<string, unknown>; position?: { referencePanel: string } }) {
      if (o.position && !panels.some((p) => p.id === o.position!.referencePanel)) throw new Error(`no panel ${o.position.referencePanel}`);
      const p: FakePanel = {
        id: o.id,
        params: { ...(o.params ?? {}) },
        api: {
          component: o.component,
          setActive: () => {
            dock.activePanel = p;
            activeFns.forEach((f) => f());
          },
          updateParameters: (params) => {
            p.params = params;
            layoutFns.forEach((f) => f());
          },
        },
      };
      panels.push(p);
      p.api.setActive();
      layoutFns.forEach((f) => f());
      return p;
    },
    getPanel: (id: string) => panels.find((p) => p.id === id),
    toJSON: () => ({ grid: {}, panels: Object.fromEntries(panels.map((p) => [p.id, { contentComponent: p.api.component, params: p.params }])) }),
    onDidLayoutChange: (fn: () => void) => (layoutFns.push(fn), { dispose: () => layoutFns.splice(layoutFns.indexOf(fn), 1) }),
    onDidActivePanelChange: (fn: () => void) => (activeFns.push(fn), { dispose: () => activeFns.splice(activeFns.indexOf(fn), 1) }),
  };
  return dock;
}

const savedMeta = () =>
  invoke.mock.calls
    .filter((c) => c[0] === 'session_update' && (c[1] as { patch: { meta?: unknown } }).patch.meta !== undefined)
    .map((c) => (c[1] as { patch: { meta: { parts: unknown[]; task?: { id: string; done: string[] } } } }).patch.meta);

let dock: ReturnType<typeof fakeDock>;
let disconnect: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  useSettings.setState({ uiLang: 'en' });
  useSession.setState({ id: 's1', name: '', renamed: false, meta: { parts: [] } });
  useLinks.setState({ passage: { A: { book: 1, chapter: 1 }, B: { book: 1, chapter: 1 }, C: { book: 1, chapter: 1 } }, word: { A: { testament: 'NT', strong: 3056 }, B: null, C: null } });
  dock = fakeDock();
  setDockApi(dock as never);
  disconnect = connectTasks(dock as never);
});

afterEach(() => {
  disconnect();
  setDockApi(null);
  vi.useRealTimers();
});

describe('starting a task', () => {
  it('lays out the window, moves group A to the passage and starts the checklist with what is already done', () => {
    startTask(taskDef('sermon')!, 'John 3:16', { book: 43, chapter: 3, verse: 16 });
    expect(dock.panels.map((p) => p.api.component)).toEqual(['reader', 'sermon', 'crossrefs', 'wordstudy']);
    expect(dock.activePanel?.api.component).toBe('reader');
    expect(useLinks.getState().passage.A).toEqual({ book: 43, chapter: 3, verse: 16 });
    // The word chosen before belongs to another study.
    expect(useLinks.getState().word.A).toBeNull();
    // Building the layout visits crossrefs and word study; that is no step of the user.
    expect(currentTask()).toMatchObject({ id: 'sermon', input: 'John 3:16', done: ['passage'], off: [] });
  });

  it('a second task replaces the first one', () => {
    startTask(taskDef('sermon')!, 'John 3', { book: 43, chapter: 3 });
    startTask(taskDef('doctrine')!, 'Trinity', undefined);
    expect(currentTask()).toMatchObject({ id: 'doctrine', input: 'Trinity', done: ['search'] });
    expect(dock.panels.map((p) => p.api.component)).toEqual(['search', 'dossier', 'notes']);
    expect(dock.panels[0]!.params.query).toBe('Trinity');
  });
});

describe('automatic ticks', () => {
  it('ticks from panels visited, documents started, words chosen and actions run', () => {
    startTask(taskDef('passage')!, 'John 1', { book: 43, chapter: 1 });
    dock.getPanel(dock.panels.find((p) => p.api.component === 'compare')!.id)!.api.setActive();
    expect(currentTask()!.done).toEqual(['passage', 'compare']);

    useLinks.getState().setWord('A', { testament: 'NT', strong: 3056 });
    vi.advanceTimersByTime(200);
    expect(currentTask()!.done).toEqual(['passage', 'word', 'compare']);

    const notes = dock.panels.find((p) => p.api.component === 'notes')!;
    notes.api.updateParameters({ ...notes.params, documentId: 12 });
    vi.advanceTimersByTime(200);
    expect(currentTask()!.done).toEqual(['passage', 'word', 'compare', 'note']);
  });

  it('ticks a step when its action runs', () => {
    startTask(taskDef('livestream')!, 'Ps 23', { book: 19, chapter: 23 });
    window.dispatchEvent(new CustomEvent('sozzini:action', { detail: 'live-studio' }));
    expect(currentTask()!.done).toEqual(['passage', 'studio']);
  });

  it('leaves alone a step the user unticked', () => {
    startTask(taskDef('passage')!, 'John 1', { book: 43, chapter: 1 });
    toggleTaskStep('passage');
    evaluateTask();
    expect(currentTask()!.done).toEqual([]);
  });
});

describe('persistence with the session', () => {
  it('saves the checklist with the session meta, coalesced, and flushes on unload', () => {
    startTask(taskDef('group')!, 'Mark 4', { book: 41, chapter: 4 });
    toggleTaskStep('handout');
    expect(savedMeta()).toEqual([]);
    vi.advanceTimersByTime(400);
    expect(savedMeta()).toHaveLength(1);
    expect(savedMeta()[0]!.task).toMatchObject({ id: 'group', done: ['passage', 'handout'] });

    setTaskCollapsed(true);
    flushSession();
    expect(savedMeta()).toHaveLength(2);
    expect(savedMeta()[1]!.task).toMatchObject({ collapsed: true });
  });

  it('a new automatic title keeps the checklist', () => {
    startTask(taskDef('doctrine')!, 'Logos', undefined);
    noteSessionEvent({ kind: 'search', text: 'Logos' });
    expect(useSession.getState().meta).toMatchObject({ parts: [{ kind: 'search', text: 'Logos' }], task: { id: 'doctrine' } });
    const titled = invoke.mock.calls.find((c) => c[0] === 'session_update' && (c[1] as { patch: { name?: string } }).patch.name === 'Logos');
    expect((titled![1] as { patch: { meta: { task?: unknown } } }).patch.meta.task).toMatchObject({ id: 'doctrine' });
  });

  it('a session started again reads its checklist back', () => {
    startTask(taskDef('sermon')!, 'Rom 8', { book: 45, chapter: 8 });
    const stored = JSON.parse(JSON.stringify(useSession.getState().meta));
    useSession.setState({ meta: { parts: [] } });
    expect(currentTask()).toBeNull();
    useSession.setState({ meta: parseMeta(stored) });
    expect(currentTask()).toMatchObject({ id: 'sermon', input: 'Rom 8', passage: { book: 45, chapter: 8 } });
  });

  it('closing the checklist removes it from the session (the layout stays)', () => {
    startTask(taskDef('work')!, '', undefined);
    dismissTask();
    expect(currentTask()).toBeNull();
    expect(useSession.getState().meta).toEqual({ parts: [] });
    expect(dock.panels.length).toBe(3);
    vi.advanceTimersByTime(400);
    expect(savedMeta().at(-1)).toEqual({ parts: [] });
  });
});
