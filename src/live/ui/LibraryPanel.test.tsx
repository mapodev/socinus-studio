// @vitest-environment happy-dom
/** Scene collections and media library of the Live Studio (package C). */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaImport, LiveMediaItem, LiveSettings } from '../../ipc/api';

const state = vi.hoisted(() => ({
  items: [] as LiveMediaItem[],
  deletes: [] as { id: string; force: boolean }[],
  usedBy: [] as { id: string; name: string }[],
  confirms: [] as string[],
  importResult: null as LiveMediaImport | null,
  saves: [] as { id: string; name: string | null; show: { scenes: { name: string }[] } }[],
  exports: [] as string[],
  failSaves: false,
  confirmed: true,
  /** Shows a restored backup added. */
  restored: [] as { id: string; name: string; updatedAt: number; scenes: number; readOnly: boolean }[],
  dataChanged: new Set<(area: string) => void>(),
}));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  listenUserDataChanged: async (cb: (area: string) => void) => {
    state.dataChanged.add(cb);
    return () => void state.dataChanged.delete(cb);
  },
  liveMediaUrl: (id: string, thumb = false) => `livemedia://localhost/${id}${thumb ? '.thumb' : ''}`,
  liveApi: {
    showLoad: async () => ({ id: 'sunday', name: 'Sunday', updatedAt: 1, scenes: 1, readOnly: false, show: { schema: 1 }, repairs: [] }),
    showSave: async (id: string, show: { scenes: { name: string }[] }, name: string | null = null) => {
      if (state.failSaves) throw new Error('[live] show: No space left on device');
      state.saves.push({ id, name, show });
      return { id, name: name ?? 'Sunday', updatedAt: 2, scenes: show.scenes?.length ?? 1, readOnly: false };
    },
    showExport: async (name: string) => {
      state.exports.push(name);
      return true;
    },
    showList: async () => [
      { id: 'sunday', name: 'Sunday', updatedAt: 2, scenes: 1, readOnly: false },
      { id: 'future', name: 'Future', updatedAt: 1, scenes: 3, readOnly: true },
      ...state.restored,
    ],
    mediaList: async () => ({ items: state.items, totalBytes: state.items.reduce((n, i) => n + i.bytes, 0), maxBytes: 20 * 1024 ** 3, maxItems: 2000 }),
    mediaImport: async () => state.importResult,
    mediaDelete: async (id: string, force = false) => {
      state.deletes.push({ id, force });
      if (state.usedBy.length > 0 && !force) return { deleted: false, usedBy: state.usedBy };
      state.items = state.items.filter((i) => i.id !== id);
      return { deleted: true, usedBy: state.usedBy };
    },
  },
}));

vi.mock('../../app/confirm', () => ({
  confirmPart: (s: string) => s,
  confirmStep: async (message: string) => {
    state.confirms.push(message);
    return state.confirmed;
  },
}));

const { LibraryPanel } = await import('./LibraryPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const item = (id: string, patch: Partial<LiveMediaItem> = {}): LiveMediaItem => ({
  id: id.repeat(64).slice(0, 64),
  kind: 'image',
  format: 'png',
  name: 'Cross.png',
  bytes: 3 * 1024 * 1024,
  width: 1920,
  height: 1080,
  durationMs: null,
  addedAt: 1,
  thumb: 'jpg',
  ...patch,
});

async function settle() {
  for (let i = 0; i < 20; i++) await act(async () => undefined);
}

function mount() {
  const store = createLiveStore(settings);
  render(
    <LiveStoreContext value={store}>
      <LibraryPanel />
    </LiveStoreContext>,
  );
  return store;
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.items = [item('a'), item('b', { kind: 'video', format: 'mp4', name: 'Intro.mp4', durationMs: 65_000, thumb: null })];
  state.deletes = [];
  state.usedBy = [];
  state.confirms = [];
  state.importResult = null;
  state.saves = [];
  state.exports = [];
  state.failSaves = false;
  state.confirmed = true;
  state.restored = [];
});
afterEach(cleanup);

describe('Live Studio library panel', () => {
  it('opens the last scene collection and lists the media with sizes', async () => {
    const store = mount();
    await settle();
    expect(store.getState().showFile).toEqual({ id: 'sunday', name: 'Sunday' });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Sunday');
    expect(screen.getByRole('option', { name: 'Future (newer version, read-only)' })).toHaveProperty('disabled', true);
    expect(screen.getByText('Picture · PNG · 1920×1080 · 3 MB')).toBeTruthy();
    expect(screen.getByText('Video · MP4 · 1920×1080 · 1:05 · 3 MB')).toBeTruthy();
    expect(screen.getByText('2 files · 6 MB of 20 GB')).toBeTruthy();
    // Thumbnails come by id through the media protocol, never by path.
    expect(document.querySelector('img')!.getAttribute('src')).toBe(`livemedia://localhost/${item('a').id}.thumb`);
  });

  it('lists the collections a restored backup brought, without any action here', async () => {
    const store = mount();
    await settle();
    state.restored = [{ id: 'easter', name: 'Easter', updatedAt: 3, scenes: 2, readOnly: false }];
    // Another change of the user's data is none of the collections.
    state.dataChanged.forEach((cb) => cb('notes'));
    await settle();
    expect(screen.queryByRole('option', { name: 'Easter' })).toBeNull();
    state.dataChanged.forEach((cb) => cb('all'));
    await settle();
    expect(screen.getByRole('option', { name: 'Easter' })).toHaveProperty('disabled', false);
    // The open one stays open.
    expect(store.getState().showFile).toEqual({ id: 'sunday', name: 'Sunday' });
    cleanup();
    expect(state.dataChanged.size).toBe(0);
  });

  it('asks before unsaved changes are lost with a new collection (audit B10)', async () => {
    const store = mount();
    await settle();
    state.failSaves = true;
    state.confirmed = false;
    const edited = { ...store.getState().show };
    act(() => store.setState({ show: edited }));
    fireEvent.click(screen.getByRole('button', { name: 'New …' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(state.confirms).toEqual(['The latest changes to the scene collection Sunday could not be saved. Switch anyway and lose these changes?']);
    expect(store.getState().show).toBe(edited);
    expect(store.getState().showFile!.id).toBe('sunday');
  });

  it('explains every file the import refused', async () => {
    mount();
    await settle();
    state.importResult = {
      added: [item('c')],
      existing: [],
      failed: [
        { name: 'huge.png', reason: 'tooLarge', limit: 50 * 1024 * 1024 },
        { name: 'notes.txt', reason: 'unsupported', limit: null },
        { name: 'more.png', reason: 'tooMany', limit: 2000 },
      ],
    };
    fireEvent.click(screen.getByRole('button', { name: 'Import media …' }));
    await settle();
    expect(screen.getByText('Added: 1. Already in the library: 0.')).toBeTruthy();
    expect(screen.getByText('huge.png: the file is too large (at most 50 MB).')).toBeTruthy();
    expect(screen.getByText(/^notes\.txt: this format is not supported/)).toBeTruthy();
    expect(screen.getByText('more.png: the media library is full (at most 2000 files).')).toBeTruthy();
  });

  it('asks again before deleting media a saved collection uses', async () => {
    mount();
    await settle();
    state.usedBy = [{ id: 'sunday', name: 'Sunday' }];
    fireEvent.click(screen.getByRole('button', { name: 'Delete Intro.mp4' }));
    await settle();
    expect(state.deletes).toEqual([
      { id: item('b').id, force: false },
      { id: item('b').id, force: true },
    ]);
    expect(state.confirms[1]).toContain('Sunday');
    expect(screen.queryByRole('button', { name: 'Delete Intro.mp4' })).toBeNull();
  });
  it('“New …” starts a collection from a template; “Export …” writes the current one to a file', async () => {
    const store = mount();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'New …' }));
    await settle();
    const dialog = screen.getByRole('dialog', { name: 'New scene collection' });
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Scene collection 3');
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Twitch 1080p60/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Set up destinations/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    const created = state.saves.find((s) => s.name !== null)!;
    expect(created.name).toBe('Scene collection 3');
    expect(created.show.scenes.map((s) => s.name)).toContain('Just chatting (Twitch)');
    expect(store.getState().showFile).toEqual({ id: created.id, name: 'Scene collection 3' });
    fireEvent.click(screen.getByRole('button', { name: 'Export …' }));
    await settle();
    expect(state.exports).toEqual(['Scene collection 3']);
    expect(screen.getByText('Saved as a file.')).toBeTruthy();
  });
});
