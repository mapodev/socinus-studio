/**
 * Import queue of the module manager, independent of any panel: files dropped onto the window or
 * chosen in a dialog are staged one after another; the previews wait here until the user adds or
 * discards them. `revision` counts installs and changes, so lists can reload.
 *
 * Batch import (F18): when several files arrive at once, every module found is installed without
 * a preview (duplicates and errors are skipped), and each file gets a result line. Failures never
 * stop the rest; `cancel` drops the files still waiting and discards the one being read.
 */
import { create } from 'zustand';
import { moduleErrorCode, modulesApi, type ImportProgress, type StageResult, type StagedModule } from '../../ipc/modules';

export interface ImportFailure {
  name: string;
  error: string;
}

/** Outcome of one file of a batch. */
export interface BatchResult {
  name: string;
  status: 'installed' | 'partial' | 'failed' | 'duplicate' | 'cancelled';
  /** Titles of the installed modules. */
  titles: string[];
  /** First error (`[module:<code>] …`), if any. */
  error: string | null;
}

interface QueueItem {
  path: string;
  batch: boolean;
  /** Chosen again in the dialog after Rust did not know the path (asked once). */
  repicked?: boolean;
}

interface ImportState {
  queue: QueueItem[];
  busy: boolean;
  progress: ImportProgress | null;
  staged: StageResult[];
  failures: ImportFailure[];
  /** Per-file results of batch imports (newest last). */
  results: BatchResult[];
  /** Files of the running batch: done so far and total (for "file 2 of 5"). */
  batchDone: number;
  batchTotal: number;
  revision: number;
  /** Queues files; several at once (or `batch`) install without preview. */
  enqueue: (paths: string[], batch?: boolean) => void;
  /** Drops the waiting files and discards the file being read. */
  cancel: () => void;
  /** Removes a staged item from the preview (after commit or discard). */
  dropItem: (token: string, index: number) => void;
  discard: (token: string) => void;
  dismissFailure: (i: number) => void;
  clearResults: () => void;
  bump: () => void;
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Items of a staged source that can be installed (no error, not yet installed). */
export function installable(r: StageResult): StagedModule[] {
  return r.items.filter((i) => i.error == null && i.duplicateOf == null);
}

/** Result line of one batch file from its staged items and the install outcomes. */
export function batchResult(name: string, r: StageResult, installed: string[], errors: string[]): BatchResult {
  const itemErrors = r.items.filter((i) => i.error != null && i.duplicateOf == null).map((i) => i.error!);
  const all = [...itemErrors, ...errors];
  const duplicates = r.items.filter((i) => i.duplicateOf != null).length;
  let status: BatchResult['status'];
  if (installed.length > 0) status = all.length > 0 ? 'partial' : 'installed';
  else if (duplicates > 0 && all.length === 0) status = 'duplicate';
  else status = 'failed';
  return { name, status, titles: installed, error: all[0] ?? null };
}

export const useModuleImport = create<ImportState>()((set, get) => {
  let unlisten: (() => void) | null = null;
  /** Bumped by `cancel`; a file that finishes reading under an older value is discarded. */
  let generation = 0;

  async function installAll(name: string, r: StageResult): Promise<BatchResult> {
    const installed: string[] = [];
    const errors: string[] = [];
    for (const it of installable(r)) {
      try {
        const m = await modulesApi.commit(r.token, it.index);
        installed.push(m.title);
      } catch (e) {
        errors.push(String(e));
      }
    }
    // Items with errors stay staged on the Rust side until discarded.
    if (r.items.length > installed.length) await modulesApi.discard(r.token).catch(() => undefined);
    return batchResult(name, r, installed, errors);
  }

  async function run(): Promise<void> {
    if (get().busy) return;
    set({ busy: true });
    if (!unlisten) {
      unlisten = await modulesApi.onProgress((p) => set({ progress: p })).catch(() => null);
    }
    // At most one dialog per run: after a drop of more files than Rust keeps approved, the user
    // chooses them again in one go (the dialog takes several), not in one dialog per file.
    let asked = false;
    while (get().queue.length > 0) {
      const [item, ...rest] = get().queue as [QueueItem, ...QueueItem[]];
      const name = baseName(item.path);
      const gen = generation;
      set({ queue: rest, progress: { token: '', phase: 'reading', item: 1, items: 1, name, percent: 0 } });
      try {
        const r = await modulesApi.stage(item.path);
        if (gen !== generation) {
          await modulesApi.discard(r.token).catch(() => undefined);
          set((s) => ({ results: [...s.results, { name, status: 'cancelled', titles: [], error: null }] }));
        } else if (item.batch) {
          const res = await installAll(name, r);
          set((s) => ({ results: [...s.results, res], revision: res.titles.length > 0 ? s.revision + 1 : s.revision }));
        } else {
          set((s) => ({ staged: [...s.staged, r] }));
        }
      } catch (e) {
        // Not (or no longer) approved in Rust (ADR 0009): the dialog opens at the file; what the
        // user chooses there is queued in its place.
        const ask = moduleErrorCode(e) === 'pick' && !item.repicked && !asked;
        if (ask) asked = true;
        const again = ask ? await modulesApi.pickFiles(item.path).catch(() => null) : null;
        if (again && again.length > 0 && gen === generation) {
          set((s) => ({
            queue: [...again.map((path) => ({ ...item, path, repicked: true })), ...s.queue],
            batchTotal: item.batch ? s.batchTotal + again.length - 1 : s.batchTotal,
          }));
          continue;
        }
        if (item.batch) set((s) => ({ results: [...s.results, { name, status: gen !== generation ? 'cancelled' : 'failed', titles: [], error: String(e) }] }));
        else set((s) => ({ failures: [...s.failures, { name, error: String(e) }] }));
      }
      if (item.batch) set((s) => ({ batchDone: s.batchDone + 1 }));
    }
    set({ busy: false, progress: null, batchDone: 0, batchTotal: 0 });
  }

  return {
    queue: [],
    busy: false,
    progress: null,
    staged: [],
    failures: [],
    results: [],
    batchDone: 0,
    batchTotal: 0,
    revision: 0,
    enqueue: (paths, batch) => {
      if (paths.length === 0) return;
      const asBatch = batch ?? paths.length > 1;
      set((s) => ({
        queue: [...s.queue, ...paths.map((path) => ({ path, batch: asBatch }))],
        batchTotal: asBatch ? s.batchTotal + paths.length : s.batchTotal,
      }));
      void run();
    },
    cancel: () => {
      generation += 1;
      const dropped = get().queue;
      set((s) => ({
        queue: [],
        results: [...s.results, ...dropped.filter((q) => q.batch).map((q) => ({ name: baseName(q.path), status: 'cancelled' as const, titles: [], error: null }))],
        batchTotal: s.batchTotal - dropped.filter((q) => q.batch).length,
      }));
    },
    dropItem: (token, index) =>
      set((s) => ({
        staged: s.staged
          .map((r) => (r.token === token ? { ...r, items: r.items.filter((i) => i.index !== index) } : r))
          .filter((r) => r.items.length > 0),
      })),
    discard: (token) => {
      modulesApi.discard(token).catch(() => undefined);
      set((s) => ({ staged: s.staged.filter((r) => r.token !== token) }));
    },
    dismissFailure: (i) => set((s) => ({ failures: s.failures.filter((_, j) => j !== i) })),
    clearResults: () => set({ results: [] }),
    bump: () => set((s) => ({ revision: s.revision + 1 })),
  };
});
