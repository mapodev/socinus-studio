// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MirrorView } from '../../ipc/notelinks';

const view = (patch: Partial<MirrorView> = {}): MirrorView => ({
  enabled: false,
  folder: null,
  studies: false,
  sermons: false,
  status: { lastAt: null, files: 0, lastError: null },
  folderOk: false,
  ...patch,
});

const api = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  pickFolder: vi.fn(),
  runNow: vi.fn(),
  openFolder: vi.fn(),
}));

vi.mock('../../ipc/notelinks', () => ({ mirrorApi: api, listenMirror: vi.fn(async () => () => undefined) }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));

import { MirrorSettings, mirrorError } from './MirrorSettings';
import { useSettings } from '../store';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MirrorSettings', () => {
  it('is off without a folder; the folder is chosen only through the picker', async () => {
    useSettings.setState({ uiLang: 'en' });
    api.get.mockResolvedValue(view());
    api.pickFolder.mockResolvedValue(view({ enabled: true, folder: '/Users/x/Vault', folderOk: true }));
    render(<MirrorSettings />);
    await act(async () => undefined);
    expect(screen.getByText('No folder chosen')).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Mirror notes as Markdown' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByText('Choose Folder…'));
    });
    expect(api.pickFolder).toHaveBeenCalledWith('en');
    expect(screen.getByText('/Users/x/Vault')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Mirror notes as Markdown' }).getAttribute('aria-checked')).toBe('true');
  });

  it('includes sermons on request', async () => {
    useSettings.setState({ uiLang: 'de' });
    api.get.mockResolvedValue(view({ enabled: true, folder: '/v', folderOk: true }));
    api.set.mockImplementation(async (input: { sermons: boolean }) => view({ enabled: true, folder: '/v', folderOk: true, sermons: input.sermons }));
    render(<MirrorSettings />);
    await act(async () => undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Auch Predigten' }));
    });
    expect(api.set).toHaveBeenCalledWith({ enabled: true, studies: false, sermons: true, lang: 'de' });
    expect(screen.getByRole('switch', { name: 'Auch Predigten' }).getAttribute('aria-checked')).toBe('true');
  });

  it('explains Rust error codes', () => {
    const t = (k: string) => k;
    expect(mirrorError('[mirror:folder-missing]', t)).toBe('mirror.folderMissing');
    expect(mirrorError('other', t)).toBe('other');
  });
});
