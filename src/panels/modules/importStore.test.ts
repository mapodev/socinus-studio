import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleInfo, StageResult, StagedModule } from '../../ipc/modules';

const api = vi.hoisted(() => ({
  stage: vi.fn(),
  commit: vi.fn(),
  discard: vi.fn(),
  onProgress: vi.fn(),
  pickFiles: vi.fn(),
}));

vi.mock('../../ipc/modules', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../ipc/modules')>()), modulesApi: api }));

import { batchResult, installable, useModuleImport } from './importStore';

function item(index: number, over: Partial<StagedModule> = {}): StagedModule {
  return {
    index,
    code: `U_${index}`,
    kind: 'book',
    format: 'docx',
    title: `Buch ${index}`,
    short: '',
    lang: 'de',
    license: '',
    description: '',
    author: '',
    sourceName: 'x',
    size: 1,
    stats: { books: 0, chapters: 0, verses: 0, entries: 1, mappedPct: 0, skipped: 0, truncated: 0, hasStrongs: false, hasNotes: false, hasHeadings: false, hasRedLetters: false, strongKeyed: false, testaments: [], pages: 0 },
    duplicateOf: null,
    error: null,
    ...over,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20 && useModuleImport.getState().busy; i++) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.onProgress.mockResolvedValue(() => undefined);
  api.discard.mockResolvedValue(undefined);
  api.commit.mockImplementation(async (token: string, index: number) => ({ id: index, title: `${token}-${index}` }) as unknown as ModuleInfo);
  useModuleImport.setState({ queue: [], busy: false, staged: [], failures: [], results: [], batchDone: 0, batchTotal: 0, revision: 0 });
});

describe('batch helpers', () => {
  it('installs only items without error or duplicate', () => {
    const r: StageResult = { token: 't', items: [item(0), item(1, { error: '[module:corrupt] x' }), item(2, { duplicateOf: 7, error: '[module:duplicate] y' })] };
    expect(installable(r).map((i) => i.index)).toEqual([0]);
    expect(batchResult('a.zip', r, ['Buch 0'], []).status).toBe('partial');
    expect(batchResult('a.zip', { token: 't', items: [item(0, { duplicateOf: 1, error: '[module:duplicate] y' })] }, [], []).status).toBe('duplicate');
    expect(batchResult('a.zip', { token: 't', items: [item(0, { error: '[module:empty] z' })] }, [], []).error).toBe('[module:empty] z');
  });
});

describe('batch import', () => {
  it('installs every file, a broken one does not stop the rest', async () => {
    api.stage.mockImplementation(async (path: string) => {
      if (path.endsWith('kaputt.xml')) throw new Error('[module:unknown-format] no module');
      return { token: path, items: [item(0)] } satisfies StageResult;
    });
    useModuleImport.getState().enqueue(['/a/eins.docx', '/a/kaputt.xml', '/a/drei.zip']);
    await settle();
    const s = useModuleImport.getState();
    expect(s.results.map((r) => [r.name, r.status])).toEqual([
      ['eins.docx', 'installed'],
      ['kaputt.xml', 'failed'],
      ['drei.zip', 'installed'],
    ]);
    expect(api.commit).toHaveBeenCalledTimes(2);
    expect(s.staged).toEqual([]);
    expect(s.revision).toBe(2);
    expect(s.busy).toBe(false);
  });

  it('a single file still opens the preview', async () => {
    api.stage.mockResolvedValue({ token: 't1', items: [item(0)] });
    useModuleImport.getState().enqueue(['/a/eins.docx']);
    await settle();
    expect(useModuleImport.getState().staged).toHaveLength(1);
    expect(api.commit).not.toHaveBeenCalled();
  });

  it('a file Rust does not know (any more) opens the dialog at it; the choice is imported instead', async () => {
    api.stage.mockImplementation(async (path: string) => {
      if (path === '/a/alt.docx') throw new Error('[module:pick] choose the file again');
      return { token: path, items: [item(0)] } satisfies StageResult;
    });
    api.pickFiles.mockResolvedValueOnce(['/a/neu.docx']);
    useModuleImport.getState().enqueue(['/a/alt.docx', '/a/zwei.docx']);
    await settle();
    const s = useModuleImport.getState();
    expect(api.pickFiles).toHaveBeenCalledWith('/a/alt.docx');
    expect(s.results.map((r) => [r.name, r.status])).toEqual([
      ['neu.docx', 'installed'],
      ['zwei.docx', 'installed'],
    ]);
    // Cancelled in the dialog: the file fails as before, and the dialog does not open again.
    api.pickFiles.mockResolvedValueOnce(null);
    useModuleImport.getState().enqueue(['/a/alt.docx']);
    await settle();
    expect(useModuleImport.getState().failures.map((f) => f.name)).toEqual(['alt.docx']);
    expect(api.pickFiles).toHaveBeenCalledTimes(2);
  });

  it('several files Rust does not know open one dialog, not one per file', async () => {
    api.stage.mockImplementation(async (path: string) => {
      if (path.startsWith('/old/')) throw new Error('[module:pick] choose the file again');
      return { token: path, items: [item(0)] } satisfies StageResult;
    });
    api.pickFiles.mockResolvedValueOnce(['/new/a.docx', '/new/b.docx']);
    useModuleImport.getState().enqueue(['/old/a.docx', '/old/b.docx', '/old/c.docx']);
    await settle();
    expect(api.pickFiles).toHaveBeenCalledTimes(1);
    expect(useModuleImport.getState().results.map((r) => [r.name, r.status])).toEqual([
      ['a.docx', 'installed'],
      ['b.docx', 'installed'],
      ['b.docx', 'failed'],
      ['c.docx', 'failed'],
    ]);
  });

  it('cancel drops waiting files and discards the running one', async () => {
    let release: (r: StageResult) => void = () => undefined;
    api.stage.mockImplementationOnce(() => new Promise<StageResult>((r) => (release = r)));
    useModuleImport.getState().enqueue(['/a/eins.docx', '/a/zwei.docx', '/a/drei.docx']);
    await new Promise((r) => setTimeout(r, 0));
    useModuleImport.getState().cancel();
    release({ token: 'late', items: [item(0)] });
    await settle();
    const s = useModuleImport.getState();
    expect(api.stage).toHaveBeenCalledTimes(1);
    expect(api.discard).toHaveBeenCalledWith('late');
    expect(api.commit).not.toHaveBeenCalled();
    expect(s.results.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });
});
