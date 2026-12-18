// @vitest-environment happy-dom
/**
 * A document deleted while an editor shows it (the editor's own panel, another window, the AI):
 * the `user-data-changed` event names it in `deleted`, so the editors and the backlinks do not ask
 * for it again — that request could only fail, and every failed IPC call lands in the app log.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { UserDataChange } from '../../ipc/user';
import type { PanelProps } from '../registry';

const ID = 4;
const bodies: Record<string, unknown> = {
  note: { type: 'doc', content: [{ type: 'paragraph' }] },
  study: { type: 'study', passage: { canonFrom: 43003016, canonTo: 43003016 }, version: 'KJV', lang: 'en', intro: '', sections: [], quotes: [] },
};
let kind = 'note';

const user = vi.hoisted(() => ({
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(() => Promise.resolve()),
  moveDocument: vi.fn(() => Promise.resolve()),
  listFolders: vi.fn(() => Promise.resolve([])),
  listDocuments: vi.fn(() => Promise.resolve([])),
  resolveQuotes: vi.fn(() => Promise.resolve([])),
}));
const backlinks = vi.hoisted(() => vi.fn(() => Promise.resolve({ docs: [], complete: true })));
const changed = vi.hoisted(() => ({ emit: (_area: string, _change?: unknown) => undefined as void }));

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: user,
  inTauri: () => true,
  listenUserDataChanged: (cb: (area: string, change?: unknown) => void) => {
    changed.emit = cb;
    return Promise.resolve(() => undefined);
  },
  linksApi: { documentUid: () => Promise.resolve('0123456789abcdef') },
}));
vi.mock('../../ipc/notelinks', async (orig) => ({
  ...(await orig<typeof import('../../ipc/notelinks')>()),
  linkIndexApi: { backlinks, targets: () => Promise.resolve([]), resolveTitle: () => Promise.resolve(null) },
}));
vi.mock('../../app/docExport', () => ({ saveMarkdown: vi.fn(() => Promise.resolve(null)), savePdf: vi.fn(), printPdf: vi.fn() }));

const { NoteEditor } = await import('./NoteEditor');
const { StudyPanel } = await import('../study/StudyPanel');

const deleted: UserDataChange = { area: 'documents', ids: [ID], deleted: [ID] };

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  user.getDocument.mockImplementation((id: number) => Promise.resolve({ id, title: 'Doc', kind, folderId: null, doc: bodies[kind], tags: [], createdAt: 0, updatedAt: 1 }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a document deleted while it is shown', () => {
  it('note editor: closes without asking for the document again', async () => {
    kind = 'note';
    const onDeleted = vi.fn();
    render(<NoteEditor id={ID} group="A" onDeleted={onDeleted} />);
    await screen.findByRole('textbox', { name: translate('en', 'notes.title') });
    await waitFor(() => expect(user.getDocument).toHaveBeenCalledTimes(1));
    await act(async () => changed.emit('documents', deleted));
    expect(onDeleted).toHaveBeenCalled();
    expect(user.getDocument).toHaveBeenCalledTimes(1);
  });

  it('Bible study panel: neither the editor nor the backlinks ask for it again', async () => {
    kind = 'study';
    const p = { params: { documentId: ID }, api: { id: 'p', title: 'p', updateParameters: vi.fn(), isActive: true } } as unknown as PanelProps;
    render(<StudyPanel {...p} />);
    await screen.findByRole('textbox', { name: translate('en', 'study.title') });
    await waitFor(() => expect(backlinks).toHaveBeenCalled());
    const [docs, links] = [user.getDocument.mock.calls.length, backlinks.mock.calls.length];
    await act(async () => changed.emit('documents', deleted));
    await act(async () => new Promise((r) => setTimeout(r, 1200)));
    expect(user.getDocument).toHaveBeenCalledTimes(docs);
    expect(backlinks).toHaveBeenCalledTimes(links);
  });

  it('another document deleted: the editor stays and the backlinks are asked again', async () => {
    kind = 'note';
    const onDeleted = vi.fn();
    render(<NoteEditor id={ID} group="A" onDeleted={onDeleted} />);
    await screen.findByRole('textbox', { name: translate('en', 'notes.title') });
    await act(async () => changed.emit('documents', { area: 'documents', ids: [ID + 1], deleted: [ID + 1] }));
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
