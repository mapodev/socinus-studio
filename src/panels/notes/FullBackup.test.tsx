// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupPlan, BackupPreview, RestoreResult } from '../../ipc/backup';

const plan: BackupPlan = {
  counts: { notes: 1 },
  userBytes: 1_000,
  sessions: 0,
  slides: 0,
  slidesBytes: 0,
  shows: 2,
  showsBytes: 4_096,
  books: [],
  modules: [],
  targets: [
    { kind: 'removable', name: 'USB', path: '/Volumes/USB', free: 10_000_000_000, total: 20_000_000_000 },
    { kind: 'cloud', name: 'iCloud Drive', path: '/Users/x/Library/Mobile Documents/com~apple~CloudDocs', free: null, total: null },
  ],
};

const preview: BackupPreview = { kind: 'full', createdAt: 1, appVersion: '1.0.0', platform: 'macos', counts: { notes: 1 }, settings: 0, sessions: 0, slides: 0, shows: 2, books: [], modules: [], totalBytes: 100, report: null };
const restored = { counts: { notes: 1 }, settings: null, sessions: 0, slides: 0, shows: 2, showsBeside: 1, books: 0, modules: 0, skippedModules: 0, warnings: [] } as unknown as RestoreResult;
const answers: Record<string, unknown> = {
  backup_plan: plan,
  backup_pick_restore: { name: 'b.szbackup', kind: 'full', encrypted: false, size: 100 },
  backup_preview: preview,
  backup_restore: restored,
};
const invoke = vi.fn((cmd: string, _args?: unknown) => Promise.resolve(answers[cmd] ?? null));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => undefined) }));

const { FullExport, Restore } = await import('./FullBackup');
const { BackupDialog } = await import('./BackupDialog');
const { useSettings } = await import('../../app/store');

afterEach(cleanup);

describe('BackupDialog', () => {
  it('covers the window, not the dock panel it was opened from', async () => {
    render(<BackupDialog mode="export" onClose={() => undefined} />);
    await act(async () => undefined);
    expect(screen.getByRole('dialog').closest('.backup-backdrop')!.parentElement).toBe(document.body);
  });
});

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

describe('scene collections of the Live Studio', () => {
  it('go into the backup, and the dialog says that their media files do not', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(<FullExport />);
    await act(async () => undefined);
    expect((screen.getByRole('checkbox', { name: /scene collections \(2\)/ }) as HTMLInputElement).checked).toBe(true);
    for (const [uiLang, media] of [['en', /not included.*pictures, videos and sounds of the Live Studio media library/i], ['de', /nicht enthalten.*Bilder, Videos und Töne der Medienbibliothek/i], ['pl', /bez obrazów, filmów i dźwięków z biblioteki mediów/i]] as const) {
      act(() => useSettings.setState({ uiLang }));
      expect(screen.getByText(media)).toBeTruthy();
    }
  });

  it('are restored on request, and the result names those added beside existing ones', async () => {
    useSettings.setState({ uiLang: 'en' });
    render(<Restore />);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /choose/i })));
    expect((screen.getByRole('checkbox', { name: /scene collections \(2\)/ }) as HTMLInputElement).checked).toBe(true);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Restore' })));
    expect(invoke.mock.calls.find(([cmd]) => cmd === 'backup_restore')?.[1]).toMatchObject({ request: { mode: 'merge', include: { shows: true, slides: false } } });
    expect(screen.getByText(/scene collections: 2\. .*import the same files into the media library/)).toBeTruthy();
    expect(screen.getByText(/1 of them already existed here in another state/)).toBeTruthy();
  });
});
