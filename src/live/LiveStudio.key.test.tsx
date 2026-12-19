// @vitest-environment happy-dom
/** Audit 0.4.2: "Remove key" asks first and announces the result; cancelling keeps the key. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../ipc/api';

const state = vi.hoisted(() => ({ keys: ['d1'] as string[], answer: false, asked: [] as string[], deleted: [] as string[] }));

const settings = (): LiveSettings => ({
  config: {
    destinations: [{ id: 'd1', name: 'YouTube', preset: 'youtube', server: 'rtmps://a.rtmp.youtube.com/live2', output: 'landscape', enabled: true }],
    video: '720p30',
  },
  keys: [...state.keys],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
});

vi.mock('../ipc/api', async (original) => ({
  ...(await original<typeof import('../ipc/api')>()),
  inTauri: () => true,
  listenHere: async () => () => undefined,
  api: {
    listVersions: async () => [],
    confirmDialog: async (message: string) => {
      state.asked.push(message);
      return state.answer;
    },
  },
  liveApi: {
    settings: async () => settings(),
    takeCue: async () => null,
    status: async () => null,
    // Scene collection and media library (LibraryPanel): nothing saved yet.
    showLoad: async () => null,
    showSave: async (id: string) => ({ id, name: '', updatedAt: 0, scenes: 1, readOnly: false }),
    showList: async () => [],
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 0, maxItems: 0 }),
    keyDelete: async (id: string) => {
      state.deleted.push(id);
      state.keys = state.keys.filter((k) => k !== id);
    },
  },
}));

vi.mock('./support', () => ({
  probeEnvironment: async () => ({}),
  supportOf: () => ({ ok: true }),
}));

vi.mock('./engine', () => ({
  PUSH_BACKLOG_WARN: 100,
  LiveEngine: class {
    setCamera = async () => undefined;
    setMicrophone = async () => undefined;
    setLowerThird = async () => undefined;
    setMirror = () => undefined;
    requestKeyFrame = () => undefined;
    dispose = () => undefined;
  },
}));

const { LiveStudio } = await import('./LiveStudio');
const { useSettings } = await import('../app/store');
await import('./texts');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.keys = ['d1'];
  state.asked = [];
  state.deleted = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [], addEventListener: () => undefined, removeEventListener: () => undefined },
  });
});
afterEach(cleanup);

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => undefined);
}

/** The key fields are in the destination's editor (collapsed once a key is stored). */
async function openEditor() {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Edit' })));
}

describe('Live Studio stream key', () => {
  it('keeps the key when the confirmation is cancelled', async () => {
    state.answer = false;
    render(<LiveStudio />);
    await settle();
    await openEditor();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Remove key' })));
    await settle();
    expect(state.asked).toEqual(['Remove the stream key for “YouTube” from the keychain? Without it you cannot go live.']);
    expect(state.deleted).toEqual([]);
    expect(screen.getByText('The key is in the keychain.').getAttribute('role')).toBe('status');
  });

  it('removes the key after confirmation and announces it', async () => {
    state.answer = true;
    render(<LiveStudio />);
    await settle();
    await openEditor();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Remove key' })));
    await settle();
    expect(state.deleted).toEqual(['d1']);
    expect(screen.getByText('The stream key was removed from the keychain.').getAttribute('role')).toBe('status');
  });
});
