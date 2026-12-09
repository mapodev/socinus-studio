import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
// The web-side dialog must not be used: a path it returns would not be approved in Rust.
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: () => Promise.reject(new Error('JS dialog used')) }));

const { booksApi } = await import('./books');
const { modulesApi } = await import('./modules');

describe('file pickers for imports are shown by Rust', () => {
  it('books and modules ask Rust, which approves the chosen paths', async () => {
    await booksApi.pickFile();
    await modulesApi.pickFiles();
    await modulesApi.pickFolder();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['books_pick', 'modules_pick_files', 'modules_pick_folder']);
  });
});
