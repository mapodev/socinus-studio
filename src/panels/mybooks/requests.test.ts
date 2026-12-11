import { describe, expect, it, vi } from 'vitest';

const openPanel = vi.hoisted(() => vi.fn());
vi.mock('../../app/workspaceApi', () => ({ openPanel }));
const invoke = vi.hoisted(() => vi.fn((_cmd: string, _args?: unknown): Promise<unknown> => Promise.resolve(null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { requestShelf, useShelfRequests, withChosenFile } = await import('./requests');

describe('requests to the shelf', () => {
  it('wait in memory and are taken once; the saved panel parameters never hold them', () => {
    requestShelf({ kind: 'files', paths: ['/Users/t/Predigt.docx'] });
    requestShelf({ kind: 'pick' });
    expect(openPanel).toHaveBeenCalledWith('mybooks', {}, { reuse: true });
    expect(useShelfRequests.getState().take()).toEqual([{ kind: 'files', paths: ['/Users/t/Predigt.docx'] }, { kind: 'pick' }]);
    expect(useShelfRequests.getState().take()).toEqual([]);
  });
});

describe('a file Rust no longer knows as chosen (ADR 0009)', () => {
  it('is chosen again in the dialog, which opens at it', async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'books_pick' ? '/Users/t/Predigt.docx' : null));
    const use = vi.fn<(p: string) => Promise<number>>().mockRejectedValueOnce('[module:pick] choose the document again').mockResolvedValueOnce(7);
    await expect(withChosenFile('/Users/t/Predigt.docx', use)).resolves.toBe(7);
    expect(invoke).toHaveBeenCalledWith('books_pick', { name: 'Documents', hint: '/Users/t/Predigt.docx' });
    expect(use).toHaveBeenCalledTimes(2);
  });

  it('gives null when the dialog is cancelled; other errors pass through', async () => {
    invoke.mockImplementation(() => Promise.resolve(null));
    await expect(withChosenFile('/a.docx', () => Promise.reject('[module:pick] again'))).resolves.toBeNull();
    await expect(withChosenFile('/a.docx', () => Promise.reject('[module:parse] broken'))).rejects.toBe('[module:parse] broken');
  });
});
