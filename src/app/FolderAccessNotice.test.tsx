// @vitest-environment happy-dom
/** Mac App Store edition: the notice about folders the sandboxed app cannot open (docs/STORES.md). */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SandboxStatus } from '../ipc/api';
import { useSettings } from './store';

const state = vi.hoisted(() => ({ status: { active: true, problems: [] } as SandboxStatus, label: 'main' }));

vi.mock('../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../ipc/api')>()),
  inTauri: () => true,
  sandboxApi: { status: async () => state.status, cachedStatus: async () => state.status },
}));
vi.mock('../ipc/windows', async (orig) => ({ ...(await orig<typeof import('../ipc/windows')>()), currentLabel: () => state.label }));

const { FolderAccessNotice } = await import('./FolderAccessNotice');

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  state.label = 'main';
  useSettings.setState({ uiLang: 'en' });
});

describe('FolderAccessNotice', () => {
  it('names each folder, why it is out of reach and where to choose it again', async () => {
    useSettings.setState({ uiLang: 'en' });
    state.status = {
      active: true,
      problems: [
        { key: 'sync', path: '/Volumes/Stick/Sync', reason: 'unavailable', now: null },
        { key: 'mirror', path: '/Users/x/Notes', reason: 'moved', now: '/Users/x/Archive/Notes' },
        { key: 'backup', path: '/Users/x/Backups', reason: 'notGranted', now: null },
      ],
    };
    render(<FolderAccessNotice />);
    await flush();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Sync folder (Settings › Sync)');
    expect(alert.textContent).toContain('on a disk that is not connected');
    expect(alert.textContent).toContain('moved to /Users/x/Archive/Notes');
    expect(alert.textContent).toContain('taken over from a backup, not chosen in this edition yet');
    fireEvent.click(screen.getByText('Got it'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows nothing without problems or outside the main window', async () => {
    state.status = { active: true, problems: [] };
    render(<FolderAccessNotice />);
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    state.status = { active: true, problems: [{ key: 'sync', path: '/x', reason: 'unavailable', now: null }] };
    state.label = 'win-2';
    render(<FolderAccessNotice />);
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has its texts in German and Polish too', async () => {
    state.status = { active: true, problems: [{ key: 'recordings', path: '/x', reason: 'notGranted', now: null }] };
    useSettings.setState({ uiLang: 'de' });
    render(<FolderAccessNotice />);
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('Aufnahmeordner (Live Studio › Aufnahme)');
    expect(screen.getByRole('alert').textContent).toContain('in dieser Ausgabe noch nicht ausgewählt');
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<FolderAccessNotice />);
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('jeszcze nie wybrany w tym wydaniu');
  });
});
