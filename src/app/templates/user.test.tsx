// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { DockviewReact, type DockviewApi, type SerializedDockview } from 'dockview-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { setDockApi } = await import('../workspaceApi');
const { undoHandler } = await import('../undo');
await import('../undo/handlers/layout');
const { listSaved } = await import('../layouts');
const { useUi } = await import('../ui');
const { useSettings } = await import('../store');
const { registerAction, runAction } = await import('../actions');
const { applyTemplate, applyUserTemplate } = await import('./apply');
const { TEMPLATES } = await import('./builtins');
const { TemplateFileProblem } = await import('./file');
const { fromSerialized, templatePanels } = await import('./model');
const { deleteTemplate, exportTemplate, importTemplate, importTemplateText, renameTemplate, saveCurrentAsTemplate, suggestedName } = await import('./user');
const { PANELS } = await import('../../panels/registry');

interface UiEntry {
  type: string;
  labelKey: string;
  args: Record<string, unknown>;
  undo: unknown;
  redo: unknown;
}

/** The recorded undo entries (`undo_record_ui`), oldest first. */
const recorded = (): UiEntry[] => invoke.mock.calls.filter((c) => c[0] === 'undo_record_ui').map((c) => (c[1] as { entry: UiEntry }).entry);
const last = () => recorded().at(-1)!;
const undoLast = async () => {
  const e = last();
  await act(async () => {
    await undoHandler(e.type)!.undo(e.undo);
  });
};
const kinds = (api: DockviewApi) => api.panels.map((p) => p.api.component).sort();

let api: DockviewApi;

async function startDock(): Promise<DockviewApi> {
  let a: DockviewApi | null = null;
  const Stub = () => <div>panel</div>;
  render(
    <div style={{ width: 1200, height: 800 }}>
      <DockviewReact components={Object.fromEntries(PANELS.map((p) => [p.id, Stub]))} onReady={(e) => (a = e.api)} />
    </div>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  if (!a) throw new Error('dockview did not start');
  setDockApi(a);
  return a;
}

beforeEach(async () => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  useUi.setState({ notice: null });
  useSettings.setState({ uiLang: 'de' });
  api = await startDock();
  act(() => {
    api.addPanel({ id: 'lexicon-1', component: 'lexicon', title: 'Lexikon', params: { group: 'B' } });
  });
});

afterEach(() => {
  cleanup();
  setDockApi(null as unknown as DockviewApi);
});

describe('applying templates', () => {
  it('Sermon preparation builds its panels in group A; undo brings the previous workspace back', async () => {
    act(() => applyTemplate('sermon'));
    expect(kinds(api)).toEqual(['guide', 'notes', 'reader', 'sermon', 'slides']);
    expect(api.panels.every((p) => (p.params as { group?: string }).group === 'A')).toBe(true);
    expect(last()).toMatchObject({ type: 'layout.snapshot', labelKey: 'undo.layout.preset', args: { name: 'Predigtvorbereitung' } });
    await undoLast();
    expect(kinds(api)).toEqual(['lexicon']);
    expect((api.panels[0]!.params as { group?: string }).group).toBe('B');
    // Redo builds it again.
    await act(async () => {
      await undoHandler('layout.snapshot')!.redo(last().redo);
    });
    expect(kinds(api)).toEqual(['guide', 'notes', 'reader', 'sermon', 'slides']);
  });

  it('every built-in has an action with ⌘1 … ⌘7, and runs through it', async () => {
    const { actionDef } = await import('../actions');
    TEMPLATES.forEach((t, i) => expect(actionDef(`layout-${t.id}`)?.keys, t.id).toBe(`mod+${i + 1}`));
    act(() => runAction('layout-parallel'));
    expect(kinds(api)).toEqual(['reader']);
    expect(api.panels[0]!.params).toMatchObject({ version: 'LUT1912', split: { panes: { p2: { source: 'RNT1630' }, p3: { source: 'KJV' } } } });
  });

  it('Live offers "Open Live Studio" after applying, which runs the live-studio action', () => {
    const run = vi.fn();
    registerAction('live-studio', { labelKey: 'action.liveStudio', run });
    act(() => applyTemplate('live'));
    expect(kinds(api)).toEqual(['collections', 'preachinglog', 'prompter', 'reader', 'slides']);
    const notice = useUi.getState().notice!;
    expect(notice.text).toBe('Der Arbeitsbereich „Live“ ist bereit.');
    expect(notice.action?.label).toBe('Live-Studio öffnen');
    notice.action!.run();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('an old saved layout of the former three-panel Parallel preset still applies as it was', () => {
    const old: SerializedDockview = {
      grid: {
        root: {
          type: 'branch',
          size: 800,
          data: [
            { type: 'leaf', size: 400, data: { views: ['reader-1'], activeView: 'reader-1', id: '1' } },
            { type: 'leaf', size: 400, data: { views: ['reader-2'], activeView: 'reader-2', id: '2' } },
            { type: 'leaf', size: 400, data: { views: ['reader-3'], activeView: 'reader-3', id: '3' } },
          ],
        },
        width: 1200,
        height: 800,
        orientation: 'HORIZONTAL' as SerializedDockview['grid']['orientation'],
      },
      panels: {
        'reader-1': { id: 'reader-1', contentComponent: 'reader', title: 'Bibel', params: { group: 'A', version: 'LUT1912' } },
        'reader-2': { id: 'reader-2', contentComponent: 'reader', title: 'Bibel', params: { group: 'A', version: 'RNT1630' } },
        'reader-3': { id: 'reader-3', contentComponent: 'reader', title: 'Bibel', params: { group: 'A', version: 'KJV' } },
        'gone-1': { id: 'gone-1', contentComponent: 'no-such-panel', title: 'x', params: {} },
      },
      activeGroup: '1',
    };
    localStorage.setItem('sozzini.layouts', JSON.stringify([{ name: 'Parallel (alt)', json: old }]));
    act(() => applyUserTemplate('Parallel (alt)'));
    expect(api.panels.map((p) => (p.params as { version?: string }).version)).toEqual(['LUT1912', 'RNT1630', 'KJV']);
    expect(last()).toMatchObject({ type: 'layout.snapshot', labelKey: 'undo.layout.apply', args: { name: 'Parallel (alt)' } });
  });

  it('a saved layout that cannot be used leaves the workspace and says so', () => {
    localStorage.setItem('sozzini.layouts', JSON.stringify([{ name: 'Kaputt', json: { grid: { root: { type: 'branch', data: [] } }, panels: {} } }]));
    act(() => applyUserTemplate('Kaputt'));
    expect(kinds(api)).toEqual(['lexicon']);
    expect(useUi.getState().notice).toMatchObject({ error: true, text: 'Die Vorlage „Kaputt“ ließ sich nicht anwenden.' });
  });
});

describe('my templates', () => {
  it('saves the current workspace, renames and deletes it, each undoable', async () => {
    expect(suggestedName()).toBe('Mein Arbeitsbereich 1');
    expect(saveCurrentAsTemplate('  Römer  ')).toBe('Römer');
    expect(listSaved().map((l) => l.name)).toEqual(['Römer']);
    expect(templatePanels(fromSerialized(listSaved()[0]!.json)!).map((p) => p.component)).toEqual(['lexicon']);
    expect(saveCurrentAsTemplate('   ')).toBeNull();

    saveCurrentAsTemplate('Galater');
    expect(renameTemplate('Römer', 'Galater')).toBeNull(); // taken
    expect(renameTemplate('Römer', 'Römerbrief')).toBe('Römerbrief');
    expect(listSaved().map((l) => l.name)).toEqual(['Römerbrief', 'Galater']); // order kept
    expect(last()).toMatchObject({ type: 'layout.renamed', labelKey: 'undo.layout.rename', args: { name: 'Römerbrief' } });
    await undoLast();
    expect(listSaved().map((l) => l.name)).toEqual(['Römer', 'Galater']);

    deleteTemplate('Galater');
    expect(listSaved().map((l) => l.name)).toEqual(['Römer']);
    expect(last()).toMatchObject({ type: 'layout.saved', labelKey: 'undo.layout.delete' });
    await undoLast();
    expect(listSaved().map((l) => l.name)).toEqual(['Römer', 'Galater']);
  });

  it('exports through the save dialog: only the arrangement goes into the file', async () => {
    act(() => {
      api.addPanel({ id: 'notes-1', component: 'notes', title: 'Notizen', params: { group: 'A', documentId: 17 }, position: { referencePanel: 'lexicon-1', direction: 'right' } });
    });
    saveCurrentAsTemplate('Mit Notizen');
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'save_target') return { ticket: 't-1', path: '/home/u/Mit Notizen.json' };
      if (cmd === 'save_text_file') return '/home/u/Mit Notizen.json';
      return undefined;
    });
    expect(await exportTemplate('Mit Notizen')).toBe('/home/u/Mit Notizen.json');
    expect(invoke).toHaveBeenCalledWith('save_target', { kind: 'json', name: 'Mit Notizen' });
    const write = invoke.mock.calls.find((c) => c[0] === 'save_text_file')![1] as { ticket: string; kind: string; content: string };
    expect(write).toMatchObject({ ticket: 't-1', kind: 'json' });
    expect(write.content).not.toContain('documentId');
    expect(JSON.parse(write.content)).toMatchObject({ format: 'socinus-studio-template', version: 1, name: 'Mit Notizen' });

    // Cancelled: nothing written.
    invoke.mockClear();
    invoke.mockResolvedValue(null);
    expect(await exportTemplate('Mit Notizen')).toBeNull();
    expect(invoke.mock.calls.some((c) => c[0] === 'save_text_file')).toBe(false);
  });

  it('imports a file: checked, numbered when the name is taken, opened where the last file was', async () => {
    saveCurrentAsTemplate('Mit Notizen');
    const text = JSON.stringify({ format: 'socinus-studio-template', version: 1, name: 'Mit Notizen', layout: { kind: 'group', panels: [{ component: 'reader', params: { group: 'A', version: 'KJV' } }] } });
    invoke.mockImplementation(async (cmd: string) => (cmd === 'template_pick' ? { path: '/home/u/a.json', text } : cmd === 'save_target' ? { ticket: 't', path: '/home/u/b.json' } : cmd === 'save_text_file' ? '/home/u/b.json' : undefined));
    expect(await importTemplate()).toBe('Mit Notizen (2)');
    expect(invoke.mock.calls.some((c) => c[0] === 'template_pick')).toBe(true);
    expect(last()).toMatchObject({ type: 'layout.saved', labelKey: 'undo.layout.import', args: { name: 'Mit Notizen (2)' } });
    act(() => applyUserTemplate('Mit Notizen (2)'));
    expect(api.panels.map((p) => [p.api.component, (p.params as { version?: string }).version])).toEqual([['reader', 'KJV']]);
    // The next dialog opens at the last file (imported or exported).
    const lastPick = () => invoke.mock.calls.filter((c) => c[0] === 'template_pick').at(-1)![1];
    await importTemplate();
    expect(lastPick()).toEqual({ hint: '/home/u/a.json' });
    await exportTemplate('Mit Notizen');
    await importTemplate();
    expect(lastPick()).toEqual({ hint: '/home/u/b.json' });
  });

  it('refuses a file with an unknown panel and saves nothing', () => {
    const text = JSON.stringify({ format: 'socinus-studio-template', version: 1, name: 'Fremd', layout: { kind: 'group', panels: [{ component: 'evil' }] } });
    expect(() => importTemplateText(text)).toThrow(TemplateFileProblem);
    expect(listSaved()).toEqual([]);
  });

  it('a template saved survives a restart: it lives in the local storage of the workspace', async () => {
    saveCurrentAsTemplate('Bleibt');
    vi.resetModules();
    const again = await import('../layouts');
    expect(again.listSaved().map((l) => l.name)).toEqual(['Bleibt']);
  });
});
