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
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, userApi: { ...real.userApi, ...user } };
});

const { NotesPanel } = await import('./NotesPanel');

const props = () => ({ params: { group: 'A' }, api: { id: 'n', title: 'n', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  user.listDocuments.mockResolvedValue([]);
  user.listFolders.mockResolvedValue([]);
  user.listTags.mockResolvedValue([]);
  user.createFolder.mockImplementation(async (name: string) => ({ id: 3, name, position: 0 }));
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
