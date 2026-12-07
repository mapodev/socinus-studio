/**
 * Import queue of the module manager, independent of any panel: files dropped onto the window or
 * chosen in a dialog are staged one after another; the previews wait here until the user adds or
 * discards them. `revision` counts installs and changes, so lists can reload.
 */
import { create } from 'zustand';
import { modulesApi, type ImportProgress, type StageResult } from '../../ipc/modules';

export interface ImportFailure {
  name: string;
  error: string;
}

interface ImportState {
  queue: string[];
  busy: boolean;
  progress: ImportProgress | null;
  staged: StageResult[];
  failures: ImportFailure[];
  revision: number;
  enqueue: (paths: string[]) => void;
  /** Removes a staged item from the preview (after commit or discard). */
  dropItem: (token: string, index: number) => void;
  discard: (token: string) => void;
  dismissFailure: (i: number) => void;
  bump: () => void;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export const useModuleImport = create<ImportState>()((set, get) => {
  let unlisten: (() => void) | null = null;

  async function run(): Promise<void> {
    if (get().busy) return;
    set({ busy: true });
    if (!unlisten) {
      unlisten = await modulesApi.onProgress((p) => set({ progress: p })).catch(() => null);
    }
    while (get().queue.length > 0) {
      const [path, ...rest] = get().queue as [string, ...string[]];
      set({ queue: rest, progress: { token: '', phase: 'reading', item: 1, items: 1, name: baseName(path), percent: 0 } });
      try {
        const r = await modulesApi.stage(path);
        set((s) => ({ staged: [...s.staged, r] }));
      } catch (e) {
        set((s) => ({ failures: [...s.failures, { name: baseName(path), error: String(e) }] }));
      }
    }
    set({ busy: false, progress: null });
  }

  return {
    queue: [],
    busy: false,
    progress: null,
    staged: [],
    failures: [],
    revision: 0,
    enqueue: (paths) => {
      if (paths.length === 0) return;
      set((s) => ({ queue: [...s.queue, ...paths] }));
      void run();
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
    bump: () => set((s) => ({ revision: s.revision + 1 })),
  };
});
