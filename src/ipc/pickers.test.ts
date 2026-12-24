import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
// The web-side dialog must not be used: a path it returns would not be approved in Rust.
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: () => Promise.reject(new Error('JS dialog used')),
  save: () => Promise.reject(new Error('JS dialog used')),
}));

const { booksApi } = await import('./books');
const { modulesApi } = await import('./modules');
const { api } = await import('./api');
const { bookApi } = await import('./bookbuilder');
const { audiobooksApi } = await import('./audiobooks');

describe('file pickers for imports are shown by Rust', () => {
  it('books and modules ask Rust, which approves the chosen paths', async () => {
    await booksApi.pickFile();
    await modulesApi.pickFiles();
    await modulesApi.pickFolder();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['books_pick', 'modules_pick_files', 'modules_pick_folder']);
  });

  it('audiobooks ask Rust too, and stage only what came back from it', async () => {
    invoke.mockClear();
    await audiobooksApi.pickFiles();
    await audiobooksApi.pickFolder();
    await audiobooksApi.stage(['/approved/by/rust.m4b']);
    expect(invoke.mock.calls).toEqual([
      ['audiobooks_pick_files', { hint: null }],
      ['audiobooks_pick_folder'],
      ['audiobooks_stage', { paths: ['/approved/by/rust.m4b'] }],
    ]);
  });
});

// QA 0.4.0 R2-N7: files are written only to targets chosen in a dialog Rust shows; the UI passes
// the one-time ticket it got back, never a path.
describe('save targets are chosen in Rust', () => {
  it('the writing commands send the ticket, not a path', async () => {
    invoke.mockClear();
    invoke.mockImplementationOnce(() => Promise.resolve({ ticket: 't1', path: '/Users/a/Mappe.pdf' }));
    const target = await api.pickSaveTarget('pdf', 'Mappe.pdf');
    expect(invoke.mock.calls[0]).toEqual(['save_target', { kind: 'pdf', name: 'Mappe.pdf' }]);
    await api.pdfSave('handout', {} as never, {} as never, target!.ticket);
    await bookApi.savePdf(7, 't2');
    await bookApi.saveMarkdown(7, 't3');
    await api.shareWritePng('t4', new Uint8Array([1]));
    const calls = invoke.mock.calls.slice(1) as unknown[][];
    expect(calls.map(([cmd]) => cmd)).toEqual(['pdf_save', 'book_save_pdf', 'book_save_markdown', 'share_write_png']);
    expect((calls[0]![1] as { ticket: string }).ticket).toBe('t1');
    expect(calls[1]![1]).toEqual({ projectId: 7, ticket: 't2' });
    expect(calls[2]![1]).toEqual({ projectId: 7, ticket: 't3' });
    expect(calls[3]![2]).toEqual({ headers: { 'x-ticket': 't4' } });
    expect(JSON.stringify(calls)).not.toContain('/Users/');
  });
});
