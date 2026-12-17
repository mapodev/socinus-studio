// @vitest-environment happy-dom
/** QA 0.4.0 round 4: a new folder confirmed with Enter is created once, not again on blur. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const user = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  listFolders: vi.fn(),
  listTags: vi.fn(),
  createFolder: vi.fn(),
  renameFolder: vi.fn(),
}));
const sync = vi.hoisted(() => ({ conflicts: vi.fn() }));
const changes = vi.hoisted(() => ({ emit: null as null | ((area: string, change: unknown) => void) }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    userApi: { ...real.userApi, ...user },
    syncApi: { ...real.syncApi, ...sync },
    listenUserDataChanged: async (cb: (area: string, change: unknown) => void) => {
      changes.emit = cb;
      return () => undefined;
    },
  };
});

const { NotesPanel } = await import('./NotesPanel');

const props = () => ({ params: { group: 'A' }, api: { id: 'n', title: 'n', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  user.listDocuments.mockResolvedValue([]);
  user.listFolders.mockResolvedValue([]);
  user.listTags.mockResolvedValue([]);
  user.createFolder.mockImplementation(async (name: string) => ({ id: 3, name, position: 0 }));
  sync.conflicts.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('NotesPanel folders', () => {
  it('creates a folder once when Enter is followed by a blur', async () => {
    render(<NotesPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Neue Mappe' }));
    const input = await screen.findByRole('textbox', { name: 'Name der Mappe' });
    fireEvent.change(input, { target: { value: 'Predigten' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Name der Mappe' })).toBeNull());
    expect(user.createFolder).toHaveBeenCalledTimes(1);
    expect(user.createFolder).toHaveBeenCalledWith('Predigten');
  });
});

describe('NotesPanel conflict marks', () => {
  it('asks only for ids, and typing in a note does not reload them', async () => {
    render(<NotesPanel {...props()} />);
    await waitFor(() => expect(sync.conflicts).toHaveBeenCalledTimes(1));
    expect(sync.conflicts).toHaveBeenCalledWith(200, false);
    await waitFor(() => expect(changes.emit).not.toBeNull());
    // autosaves of a document's text: no conflict copy can come or go
    changes.emit?.('documents', { area: 'documents', ids: [1], edit: true });
    changes.emit?.('documents', { area: 'documents', ids: [1], edit: true });
    await waitFor(() => expect(user.listDocuments.mock.calls.length).toBeGreaterThan(1));
    expect(sync.conflicts).toHaveBeenCalledTimes(1);
    // a document that came or went does reload them
    changes.emit?.('documents', { area: 'documents', ids: [2] });
    await waitFor(() => expect(sync.conflicts).toHaveBeenCalledTimes(2));
  });
});
