// @vitest-environment happy-dom
/**
 * After a save turned into a conflict copy (the document changed on another device meanwhile), the
 * editor shows and edits the copy. Every action of the editor must then act on the copy too:
 * deleting, moving to a folder, exporting and the backlinks — never on the original, which now
 * holds the other device's text.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const ORIGINAL = 1;
const COPY = 9;
const bodies: Record<string, unknown> = {
  note: { type: 'doc', content: [{ type: 'paragraph' }] },
  study: { type: 'study', passage: { canonFrom: 43003016, canonTo: 43003016 }, version: 'KJV', lang: 'en', intro: '', sections: [], quotes: [] },
  sermon: { type: 'sermon', passage: null, version: 'KJV', lang: 'en', items: [] },
};
let kind = 'note';
const doc = (id: number, updatedAt: number) => ({ id, title: 'Doc', kind, folderId: null, doc: bodies[kind], tags: [], createdAt: 0, updatedAt });

const user = vi.hoisted(() => ({
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(() => Promise.resolve()),
  moveDocument: vi.fn(() => Promise.resolve()),
  listFolders: vi.fn(() => Promise.resolve([{ id: 5, name: 'Folder', parentId: null }])),
  listDocuments: vi.fn(() => Promise.resolve([])),
  resolveQuotes: vi.fn(() => Promise.resolve([])),
}));
const backlinks = vi.hoisted(() => vi.fn(() => Promise.resolve({ docs: [], complete: true })));

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: user,
  linksApi: { documentUid: () => Promise.resolve('0123456789abcdef') },
}));
vi.mock('../../ipc/notelinks', async (orig) => ({
  ...(await orig<typeof import('../../ipc/notelinks')>()),
  linkIndexApi: { backlinks, targets: () => Promise.resolve([]), resolveTitle: () => Promise.resolve(null) },
}));
vi.mock('../../app/docExport', () => ({ saveMarkdown: vi.fn(() => Promise.resolve(null)), savePdf: vi.fn(), printPdf: vi.fn() }));

const { NoteEditor } = await import('./NoteEditor');
const { StudyPanel } = await import('../study/StudyPanel');
const { SermonPanel } = await import('../sermon/SermonPanel');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  user.getDocument.mockImplementation((id: number) => Promise.resolve(doc(id, id === COPY ? 160 : 100)));
  // the original changed on the phone after the editor loaded it: the save becomes a copy
  user.updateDocument.mockImplementation((id: number) =>
    Promise.resolve(id === ORIGINAL ? { ...doc(ORIGINAL, 150), conflictCopy: doc(COPY, 160) } : { ...doc(id, 170), conflictCopy: null }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const en = (key: string) => translate('en', key);

/** Types a new title and leaves the field: the save turns into the conflict copy. */
async function editIntoCopy(label: string) {
  const title = await screen.findByRole('textbox', { name: label });
  await act(async () => {
    fireEvent.change(title, { target: { value: 'Mine' } });
    fireEvent.blur(title);
  });
  await waitFor(() => expect(user.updateDocument).toHaveBeenCalledWith(ORIGINAL, 'Mine', expect.anything(), [], 100));
}

async function expectActionsOnCopy(deleteLabel: string, confirmLabel: string) {
  await waitFor(() => expect(backlinks).toHaveBeenLastCalledWith(COPY));
  fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: '5' } });
  expect(user.moveDocument).toHaveBeenLastCalledWith(COPY, 5);
  await act(async () => void fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${en('doc.exportMarkdown')}`) })[0]!));
  expect(user.getDocument).toHaveBeenLastCalledWith(COPY);
  fireEvent.click(screen.getByRole('button', { name: deleteLabel }));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: confirmLabel })));
  expect(user.deleteDocument).toHaveBeenCalledWith(COPY);
  expect(user.deleteDocument).not.toHaveBeenCalledWith(ORIGINAL);
}

function props(params: Record<string, unknown>): PanelProps {
  return { params, api: { id: 'p', title: 'p', updateParameters: vi.fn(), isActive: true } } as unknown as PanelProps;
}

describe('editor actions after a conflict copy', () => {
  it('note editor: delete, folder, export and backlinks target the copy', async () => {
    kind = 'note';
    const onRedirect = vi.fn();
    render(<NoteEditor id={ORIGINAL} group="A" onDeleted={() => undefined} onRedirect={onRedirect} />);
    await editIntoCopy(en('notes.title'));
    expect(onRedirect).toHaveBeenCalledWith(COPY);
    await expectActionsOnCopy(en('notes.delete'), en('notes.deleteConfirm'));
  });

  it('Bible study panel: follows the copy and its actions target it', async () => {
    kind = 'study';
    const p = props({ documentId: ORIGINAL });
    render(<StudyPanel {...p} />);
    await editIntoCopy(en('study.title'));
    await waitFor(() => expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: COPY })));
    // the editor keeps its state (no reload of the copy, no lost focus)
    expect(user.getDocument).not.toHaveBeenCalledWith(COPY);
    expect((screen.getByRole('textbox', { name: en('study.title') }) as HTMLInputElement).value).toBe('Mine');
    await expectActionsOnCopy(en('study.delete'), en('study.deleteConfirm'));
  });

  it('sermon panel: follows the copy and its actions target it', async () => {
    kind = 'sermon';
    const p = props({ documentId: ORIGINAL });
    render(<SermonPanel {...p} />);
    await editIntoCopy(en('sermon.title'));
    await waitFor(() => expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: COPY })));
    await expectActionsOnCopy(en('sermon.delete'), en('sermon.deleteConfirm'));
  });
});
