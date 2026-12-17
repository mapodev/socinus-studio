// @vitest-environment happy-dom
/**
 * App undo of the save that made a conflict copy removes the copy the editor shows. The editor
 * then goes back to the original (the other device's text) instead of closing, or of saving the
 * next edits into a document that no longer exists.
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
let copyExists = true;
const doc = (id: number, title: string, updatedAt: number) => ({ id, title, kind, folderId: null, doc: bodies[kind], tags: [], createdAt: 0, updatedAt });

const user = vi.hoisted(() => ({
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(() => Promise.resolve()),
  moveDocument: vi.fn(() => Promise.resolve()),
  listFolders: vi.fn(() => Promise.resolve([])),
  listDocuments: vi.fn(() => Promise.resolve([])),
  resolveQuotes: vi.fn(() => Promise.resolve([])),
}));
const changed = vi.hoisted(() => ({ emit: (_area: string) => undefined as void }));

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: user,
  inTauri: () => true,
  listenUserDataChanged: (cb: (area: string) => void) => {
    changed.emit = cb;
    return Promise.resolve(() => undefined);
  },
  linksApi: { documentUid: () => Promise.resolve('0123456789abcdef') },
}));
vi.mock('../../ipc/notelinks', async (orig) => ({
  ...(await orig<typeof import('../../ipc/notelinks')>()),
  linkIndexApi: { backlinks: () => Promise.resolve({ docs: [], complete: true }), targets: () => Promise.resolve([]), resolveTitle: () => Promise.resolve(null) },
}));
vi.mock('../../app/docExport', () => ({ saveMarkdown: vi.fn(() => Promise.resolve(null)), savePdf: vi.fn(), printPdf: vi.fn() }));

const { NoteEditor } = await import('./NoteEditor');
const { StudyPanel } = await import('../study/StudyPanel');
const { SermonPanel } = await import('../sermon/SermonPanel');

let originalSaves = 0;
beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  copyExists = true;
  originalSaves = 0;
  user.getDocument.mockImplementation((id: number) => {
    if (id === COPY) return copyExists ? Promise.resolve(doc(COPY, 'Mine', 160)) : Promise.reject('not found');
    return Promise.resolve(doc(ORIGINAL, 'Phone', 150));
  });
  // the first save of the original meets the phone's change: it becomes the copy
  user.updateDocument.mockImplementation((id: number, title: string) => {
    if (id === ORIGINAL && originalSaves++ === 0) return Promise.resolve({ ...doc(ORIGINAL, 'Phone', 150), conflictCopy: doc(COPY, title, 160) });
    return Promise.resolve({ ...doc(id, title, 170), conflictCopy: null });
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const en = (key: string) => translate('en', key);

async function typeTitle(label: string, value: string) {
  const title = await screen.findByRole('textbox', { name: label });
  await act(async () => {
    fireEvent.change(title, { target: { value } });
    fireEvent.blur(title);
  });
}

/** The save became the copy; then app undo removes the copy and announces the change. */
async function copyThenUndo(label: string) {
  await typeTitle(label, 'Mine');
  await waitFor(() => expect(user.updateDocument).toHaveBeenCalledWith(ORIGINAL, 'Mine', expect.anything(), [], expect.anything()));
  copyExists = false;
  // app undo announces `all` (`commands/undo.rs::stepped`); a `documents` event right after an own
  // save is taken for that save's echo
  await act(async () => changed.emit('all'));
}

/** The editor shows the original again and the next edit is saved on top of it. */
async function expectBackOnOriginal(label: string) {
  await waitFor(() => expect((screen.getByRole('textbox', { name: label }) as HTMLInputElement).value).toBe('Phone'));
  user.updateDocument.mockClear();
  await typeTitle(label, 'Again');
  await waitFor(() => expect(user.updateDocument).toHaveBeenCalled());
  expect(user.updateDocument).toHaveBeenLastCalledWith(ORIGINAL, 'Again', expect.anything(), [], 150);
  expect(user.updateDocument).not.toHaveBeenCalledWith(COPY, expect.anything(), expect.anything(), expect.anything(), expect.anything());
}

function props(params: Record<string, unknown>): PanelProps {
  return { params, api: { id: 'p', title: 'p', updateParameters: vi.fn(), isActive: true } } as unknown as PanelProps;
}

describe('app undo removes the conflict copy the editor shows', () => {
  it('note editor: goes back to the original instead of closing', async () => {
    kind = 'note';
    const onDeleted = vi.fn();
    const onRedirect = vi.fn();
    render(<NoteEditor id={ORIGINAL} group="A" onDeleted={onDeleted} onRedirect={onRedirect} />);
    await copyThenUndo(en('notes.title'));
    await expectBackOnOriginal(en('notes.title'));
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('Bible study panel: follows back to the original', async () => {
    kind = 'study';
    const p = props({ documentId: ORIGINAL });
    render(<StudyPanel {...p} />);
    await copyThenUndo(en('study.title'));
    // the panel had followed the copy (the static params hide the way back; the save below shows it)
    expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: COPY }));
    await expectBackOnOriginal(en('study.title'));
  });

  it('sermon panel: follows back to the original', async () => {
    kind = 'sermon';
    const p = props({ documentId: ORIGINAL });
    render(<SermonPanel {...p} />);
    await copyThenUndo(en('sermon.title'));
    // the panel had followed the copy (the static params hide the way back; the save below shows it)
    expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: COPY }));
    await expectBackOnOriginal(en('sermon.title'));
  });
});
