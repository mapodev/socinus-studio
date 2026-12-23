// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateInfo, UpdateMode } from '../../ipc/updates';

const api = vi.hoisted(() => ({
  check: vi.fn<() => Promise<UpdateInfo | null>>(),
  download: vi.fn<(endLive: boolean) => Promise<boolean>>(),
  install: vi.fn<(endLive: boolean) => Promise<boolean>>(),
  restart: vi.fn<(endLive: boolean) => Promise<boolean>>(),
  openPage: vi.fn<() => Promise<void>>(),
  onProgress: vi.fn(() => Promise.resolve(() => undefined)),
  onFlush: vi.fn(() => Promise.resolve(() => undefined)),
  flushed: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  mode: vi.fn<() => Promise<UpdateMode>>(() => Promise.resolve('install')),
}));
vi.mock('../../ipc/updates', () => ({ updatesApi: api }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));
vi.mock('../../ipc/windows', async (orig) => ({ ...(await orig<typeof import('../../ipc/windows')>()), currentLabel: () => 'main' }));

const { UpdateDialog } = await import('./UpdateDialog');
const { UpdateSettings } = await import('./UpdateSettings');
const { checkForUpdates, flushPendingEdits, installUpdate, loadUpdateMode, startupCheck, useUpdateDialog, useUpdatePrefs } = await import('./updates');
const { useSettings } = await import('../store');
const { trackSave } = await import('../autosave');

const INFO: UpdateInfo = { version: '0.3.0', currentVersion: '0.2.0', notes: '- Updates from GitHub', date: '2026-12-09T10:00:00Z', mode: 'install' };

beforeEach(() => {
  useSettings.setState({ uiLang: 'en', autoUpdateCheck: true });
  useUpdatePrefs.setState({ lastCheck: null, skipped: null });
  useUpdateDialog.setState({ phase: { kind: 'closed' } });
  for (const f of Object.values(api)) f.mockClear();
  for (const step of [api.download, api.install, api.restart]) step.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe('update flow', () => {
  it('offers a new version with notes, install, later and skip', async () => {
    api.check.mockResolvedValue(INFO);
    render(<UpdateDialog />);
    await act(() => checkForUpdates(false));
    expect(screen.getByRole('dialog', { name: 'Update Available' })).toBeTruthy();
    expect(screen.getByText('Version 0.3.0 is available – you have 0.2.0.')).toBeTruthy();
    expect(screen.getByText('Updates from GitHub')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Install and Restart' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Download Page' })).toBeNull();
    expect(useUpdatePrefs.getState().lastCheck).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Skip This Version' }));
    expect(useUpdatePrefs.getState().skipped).toBe('0.3.0');
    expect(screen.queryByRole('dialog')).toBeNull();

    // The quiet check stays quiet about the skipped version; asking shows it again.
    await act(() => checkForUpdates(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(() => checkForUpdates(true));
    expect(screen.getByRole('dialog', { name: 'Update Available' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('only points .deb installs to the download page', async () => {
    api.check.mockResolvedValue({ ...INFO, mode: 'notice' });
    render(<UpdateDialog />);
    await act(() => checkForUpdates(false));
    expect(screen.queryByRole('button', { name: 'Install and Restart' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Download Page' }));
    expect(api.openPage).toHaveBeenCalledOnce();
  });

  it('reports "up to date" and errors only for a check the user asked for', async () => {
    render(<UpdateDialog />);
    api.check.mockResolvedValue(null);
    await act(() => checkForUpdates(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(() => checkForUpdates(true));
    expect(screen.getByRole('status').textContent).toMatch(/is up to date/);

    api.check.mockRejectedValue(new Error('offline'));
    await act(() => checkForUpdates(false));
    expect(useUpdateDialog.getState().phase.kind).toBe('current');
    await act(() => checkForUpdates(true));
    expect(screen.getByRole('alert').textContent).toMatch(/failed/);
  });

  it('installs, then restarts; a failure stays visible with the download page', async () => {
    await installUpdate(INFO);
    expect(api.download).toHaveBeenCalledOnce();
    expect(api.install).toHaveBeenCalledOnce();
    expect(api.restart).toHaveBeenCalledOnce();
    expect(useUpdateDialog.getState().phase.kind).toBe('installing');

    useUpdateDialog.setState({ phase: { kind: 'closed' } });
    api.install.mockRejectedValue(new Error('signature mismatch'));
    render(<UpdateDialog />);
    await act(() => installUpdate(INFO));
    expect(api.restart).toHaveBeenCalledOnce();
    expect(screen.getByText(/signature mismatch/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Download Page' })).toBeTruthy();
  });

  describe('while the Live Studio streams or records (audit B)', () => {
    const offered = async () => {
      api.check.mockResolvedValue(INFO);
      render(<UpdateDialog />);
      await act(() => checkForUpdates(true));
    };
    const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
    const liveRuns = () => screen.queryByRole('alert')?.textContent?.startsWith('A broadcast or recording is running in the Live Studio.') ?? false;

    it('asks before anything is downloaded; "Finish It First" goes back to the offer', async () => {
      api.download.mockResolvedValue(false);
      await offered();
      await click('Install and Restart');
      expect(liveRuns()).toBe(true);
      expect(api.download.mock.calls).toEqual([[false]]);
      expect(api.install).not.toHaveBeenCalled();
      await click('Finish It First');
      expect(liveRuns()).toBe(false);
      expect(api.restart).not.toHaveBeenCalled();
      // The stream has ended meanwhile.
      api.download.mockResolvedValue(true);
      await click('Install and Restart');
      expect(api.restart.mock.calls).toEqual([[false]]);
    });

    it('asks again for a stream that began during the download, and does not download twice', async () => {
      api.install.mockResolvedValueOnce(false);
      await offered();
      await click('Install and Restart');
      expect(liveRuns()).toBe(true);
      expect(api.restart).not.toHaveBeenCalled();
      await click('Finish It First');
      await click('Install and Restart');
      expect(api.download).toHaveBeenCalledOnce();
      expect(api.install.mock.calls).toEqual([[false], [false]]);
      expect(api.restart).toHaveBeenCalledOnce();
    });

    it('"Restart Anyway" tells every further step to end the session', async () => {
      api.restart.mockResolvedValueOnce(false);
      await offered();
      await click('Install and Restart');
      expect(liveRuns()).toBe(true);
      await click('Restart Anyway');
      expect(api.restart.mock.calls).toEqual([[false], [true]]);
      expect(api.install).toHaveBeenCalledOnce();
      expect(liveRuns()).toBe(false);
    });
  });

  it('runs the automatic check at most once a day and not when switched off', () => {
    api.check.mockResolvedValue(null);
    const now = Date.UTC(2026, 11, 9);
    expect(startupCheck(now)).toBe(true);
    useUpdatePrefs.setState({ lastCheck: now });
    expect(startupCheck(now + 3_600_000)).toBe(false);
    expect(startupCheck(now + 25 * 3_600_000)).toBe(true);
    useSettings.setState({ autoUpdateCheck: false });
    expect(startupCheck(now + 50 * 3_600_000)).toBe(false);
  });

  it('keeps the updater settings of the website build', async () => {
    render(<UpdateSettings />);
    expect(await act(() => loadUpdateMode())).toBe('install');
    expect(screen.getByRole('switch', { name: 'Check for updates automatically' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check Now' })).toBeTruthy();
    expect(screen.queryByText(/Microsoft Store/)).toBeNull();
  });

  it('confirms the flush only after the saves it started are written', async () => {
    let written = false;
    let finish: () => void = () => undefined;
    const onHide = () =>
      void trackSave(
        new Promise<void>((resolve) => {
          finish = () => {
            written = true;
            resolve();
          };
        }),
      );
    window.addEventListener('pagehide', onHide);
    const done = flushPendingEdits();
    await Promise.resolve();
    expect(api.flushed).not.toHaveBeenCalled();
    finish();
    await done;
    expect(written).toBe(true);
    expect(api.flushed).toHaveBeenCalledTimes(1);
    window.removeEventListener('pagehide', onHide);
  });
});
