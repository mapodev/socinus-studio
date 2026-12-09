// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupPlan } from '../../ipc/backup';

const plan: BackupPlan = {
  counts: { notes: 1 },
  userBytes: 1_000,
  sessions: 0,
  slides: 0,
  slidesBytes: 0,
  books: [],
  modules: [],
  targets: [
    { kind: 'removable', name: 'USB', path: '/Volumes/USB', free: 10_000_000_000, total: 20_000_000_000 },
    { kind: 'cloud', name: 'iCloud Drive', path: '/Users/x/Library/Mobile Documents/com~apple~CloudDocs', free: null, total: null },
  ],
};

vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => Promise.resolve(cmd === 'backup_plan' ? plan : null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => undefined) }));

const { FullExport } = await import('./FullBackup');
const { useSettings } = await import('../../app/store');

afterEach(cleanup);

describe('full backup to a cloud folder', () => {
  it('recommends a password while none is set', async () => {
    useSettings.setState({ uiLang: 'en' });
    const { container } = render(<FullExport />);
    await act(async () => undefined);
    const hint = () => screen.queryByText(/password is advisable for a cloud folder/);
    expect(hint()).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /iCloud Drive/ }));
    expect(hint()).toBeTruthy();
    fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: 'secret' } });
    expect(hint()).toBeNull();
  });
});
