// @vitest-environment happy-dom
/**
 * The controls dock (package P): going live sits here, the record button starts and stops a
 * recording, studio mode switches with its own button; each shows its hotkey.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';

const calls = vi.hoisted(() => ({ start: 0, stop: 0, canStart: true }));

vi.mock('../record', async (original) => ({
  ...(await original<typeof import('../record')>()),
  canStartRecording: () => calls.canStart,
  startRecording: async () => void calls.start++,
  stopRecording: async () => void calls.stop++,
}));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { setHotkeyMap } = await import('../hotkeys');
const { studioOf } = await import('../scene/model');
const { ControlsPanel } = await import('./ControlsPanel');
await import('../texts');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

function setup() {
  const store = createLiveStore(settings);
  render(
    <LiveStoreContext value={store}>
      <div className="live-side">
        <ControlsPanel />
      </div>
    </LiveStoreContext>,
  );
  return store;
}

const press = async (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  calls.start = 0;
  calls.stop = 0;
  calls.canStart = true;
});
afterEach(cleanup);

describe('controls dock', () => {
  it('holds the go-live button, the record button and studio mode', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Go live' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Studio mode' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('starts a recording, and stops a running one', async () => {
    const store = setup();
    await press('Record');
    expect(calls.start).toBe(1);
    await act(async () => store.setState({ recording: { step: 'on', status: null, formats: ['landscape'] } }));
    const button = screen.getByRole('button', { name: 'Recording' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.textContent).toContain('0:00');
    await press('Recording');
    expect(calls.stop).toBe(1);
    // Starting or stopping: nothing to press.
    await act(async () => store.setState({ recording: { step: 'stopping', status: null, formats: ['landscape'] } }));
    expect((screen.getByRole('button', { name: 'Recording' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('cannot record when the studio cannot (no engine yet)', () => {
    calls.canStart = false;
    setup();
    expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('switches studio mode and shows the hotkeys bound to these actions', async () => {
    const store = setup();
    await act(async () =>
      setHotkeyMap(store, {
        bindings: [
          { action: 'studio-mode', key: 'F5', global: false },
          { action: 'record-start', key: 'F9', global: false },
        ],
      }),
    );
    expect(screen.getByRole('button', { name: 'Studio mode' }).title).toBe('Key: F5');
    expect(screen.getByRole('button', { name: 'Record' }).title).toBe('Key: F9');
    expect(screen.getByText('F5', { selector: 'kbd' })).toBeTruthy();
    await press('Studio mode');
    expect(studioOf(store.getState().show).on).toBe(true);
    expect(screen.getByRole('button', { name: 'Studio mode' }).getAttribute('aria-pressed')).toBe('true');
    await press('Studio mode');
    expect(studioOf(store.getState().show).on).toBe(false);
  });
});
