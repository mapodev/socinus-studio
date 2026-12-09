import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleInfo, StageResult, StagedModule } from '../../ipc/modules';

const api = vi.hoisted(() => ({
  stage: vi.fn(),
  commit: vi.fn(),
  discard: vi.fn(),
  onProgress: vi.fn(),
}));

vi.mock('../../ipc/modules', () => ({ modulesApi: api }));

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
