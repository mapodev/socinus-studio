// @vitest-environment happy-dom
/**
 * A save that fails for a reason other than "busy" (full disk, a title or tag over the limit) must
 * not forget the edit: it stays pending (no reload replaces it, closing retries it) and closing the
 * panel or quitting asks first (`unsaved.ts`), for notes, Bible studies and sermons alike.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { unsavedWork } from '../../app/unsaved';
import { TITLE_MAX } from '../../app/docTitle';
import { timingScale } from '../../testing/budget';
import type { PanelProps } from '../registry';

const ID = 7;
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

const failing = () => Promise.reject(new Error('[user] title is longer than 200 characters'));

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  user.getDocument.mockImplementation((id: number) => Promise.resolve({ id, title: 'Doc', kind, folderId: null, doc: bodies[kind], tags: [], createdAt: 0, updatedAt: 1 }));
  user.updateDocument.mockImplementation(failing);
});
afterEach(() => {
  cleanup();
  clearMocks();
  vi.clearAllMocks();
});

/** Answers the confirm dialogs in turn and records their messages. */
function answering(...answers: boolean[]): string[] {
  const asked: string[] = [];
  mockIPC((cmd, args) => {
    if (cmd !== 'confirm_dialog') return null;
    asked.push((args as { message: string }).message);
    return answers.shift();
  });
  return asked;
}

async function failedStudy(panelId: string) {
  kind = 'study';
  const updateParameters = vi.fn();
  const p = { params: { documentId: ID }, api: { id: panelId, title: 'p', updateParameters, isActive: true } } as unknown as PanelProps;
  const view = render(<StudyPanel {...p} />);
  const title = await screen.findByRole('textbox', { name: translate('en', 'study.title') });
  fireEvent.change(title, { target: { value: 'too long' } });
  await waitFor(() => expect(unsavedWork(panelId)).toHaveLength(1), { timeout: 3000 * timingScale() });
  return { view, p, updateParameters };
}

describe('a save that fails', () => {
  it('note editor: the edit stays pending, a reload does not replace it, closing asks and retries', async () => {
    kind = 'note';
    const panelApi = { id: 'notes-1' } as unknown as Parameters<typeof NoteEditor>[0]['panelApi'];
    const view = render(<NoteEditor id={ID} group="A" onDeleted={() => undefined} panelApi={panelApi} />);
    const title = await screen.findByRole('textbox', { name: translate('en', 'notes.title') });
    expect(title.getAttribute('maxlength')).toBe(String(TITLE_MAX));
    await waitFor(() => expect(user.getDocument).toHaveBeenCalledTimes(1));
    fireEvent.change(title, { target: { value: 'x'.repeat(TITLE_MAX + 50) } });
    await waitFor(() => expect(user.updateDocument).toHaveBeenCalledTimes(1), { timeout: 3000 * timingScale() });
    await waitFor(() => expect(unsavedWork('notes-1')).toHaveLength(1));
    // App undo in another window (`all`): the editor keeps the unsaved edit instead of reloading.
    await act(async () => changed.emit('all'));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(user.getDocument).toHaveBeenCalledTimes(1);
    // Closing the panel writes it once more (the disk may have room again).
    view.unmount();
    await waitFor(() => expect(user.updateDocument).toHaveBeenCalledTimes(2));
    expect(unsavedWork('notes-1')).toHaveLength(0);
  });

  it('note editor: a later successful save clears the question', async () => {
    kind = 'note';
    const panelApi = { id: 'notes-2' } as unknown as Parameters<typeof NoteEditor>[0]['panelApi'];
    render(<NoteEditor id={ID} group="A" onDeleted={() => undefined} panelApi={panelApi} />);
    const title = await screen.findByRole('textbox', { name: translate('en', 'notes.title') });
    await waitFor(() => expect(user.getDocument).toHaveBeenCalledTimes(1));
    fireEvent.change(title, { target: { value: 'too long' } });
    await waitFor(() => expect(unsavedWork('notes-2')).toHaveLength(1), { timeout: 3000 * timingScale() });
    user.updateDocument.mockImplementation((id: number, t: string, doc: unknown) => Promise.resolve({ id, title: t, kind: 'note', folderId: null, doc, tags: [], createdAt: 0, updatedAt: 2 }));
    fireEvent.change(title, { target: { value: 'short' } });
    await waitFor(() => expect(unsavedWork('notes-2')).toHaveLength(0), { timeout: 3000 * timingScale() });
  });

  it('note editor: typing again after a failure keeps the question until a save succeeds', async () => {
    kind = 'note';
    const panelApi = { id: 'notes-3' } as unknown as Parameters<typeof NoteEditor>[0]['panelApi'];
    render(<NoteEditor id={ID} group="A" onDeleted={() => undefined} panelApi={panelApi} />);
    const title = await screen.findByRole('textbox', { name: translate('en', 'notes.title') });
    await waitFor(() => expect(user.getDocument).toHaveBeenCalledTimes(1));
    fireEvent.change(title, { target: { value: 'too long' } });
    await waitFor(() => expect(unsavedWork('notes-3')).toHaveLength(1), { timeout: 3000 * timingScale() });
    // The next keystroke schedules another try: while it waits and runs, closing still asks.
    fireEvent.change(title, { target: { value: 'too long!' } });
    expect(unsavedWork('notes-3')).toHaveLength(1);
    await waitFor(() => expect(user.updateDocument).toHaveBeenCalledTimes(2), { timeout: 3000 * timingScale() });
    expect(unsavedWork('notes-3')).toHaveLength(1);
  });

  it('Bible study: "New" asks first and keeps the study on "keep"', async () => {
    const asked = answering(false, true);
    await failedStudy('study-2');
    const fresh = () => screen.getByRole('button', { name: new RegExp(translate('en', 'study.new')) });
    fireEvent.click(fresh());
    await waitFor(() => expect(asked).toHaveLength(1));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(screen.getByRole('textbox', { name: translate('en', 'study.title') })).toBeTruthy();
    fireEvent.click(fresh());
    await waitFor(() => expect(screen.queryByRole('textbox', { name: translate('en', 'study.title') })).toBeNull());
    expect(asked[0]).toContain('too long');
  });

  it('Bible study: a study opened from outside asks first; "keep" leaves the parameters as they were', async () => {
    const asked = answering(false);
    const { view, p, updateParameters } = await failedStudy('study-3');
    view.rerender(<StudyPanel {...({ ...p, params: { documentId: 8 } } as PanelProps)} />);
    await waitFor(() => expect(asked).toHaveLength(1));
    await waitFor(() => expect(updateParameters).toHaveBeenCalledWith({ documentId: ID }));
    expect(user.getDocument).not.toHaveBeenCalledWith(8);
  });

  it('Bible study: deleting after a failed save writes the study no more', async () => {
    await failedStudy('study-4');
    const calls = user.updateDocument.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'study.delete') }));
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'study.deleteConfirm') }));
    await waitFor(() => expect(user.deleteDocument).toHaveBeenCalledWith(ID));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(user.updateDocument).toHaveBeenCalledTimes(calls);
    expect(unsavedWork('study-4')).toHaveLength(0);
  });

  it('Bible study: closing the panel or quitting asks first', async () => {
    kind = 'study';
    const p = { params: { documentId: ID }, api: { id: 'study-1', title: 'p', updateParameters: vi.fn(), isActive: true } } as unknown as PanelProps;
    render(<StudyPanel {...p} />);
    const title = await screen.findByRole('textbox', { name: translate('en', 'study.title') });
    expect(title.getAttribute('maxlength')).toBe(String(TITLE_MAX));
    fireEvent.change(title, { target: { value: 'y'.repeat(TITLE_MAX + 1) } });
    await waitFor(() => expect(user.updateDocument).toHaveBeenCalled(), { timeout: 3000 * timingScale() });
    await waitFor(() => expect(unsavedWork('study-1')).toHaveLength(1));
    expect(unsavedWork()[0]!.title).toContain('y');
  });
});
