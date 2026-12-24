// @vitest-environment happy-dom
/**
 * Templates in the Live Studio window (package N): the scene gallery adds an editable scene and
 * sketches every template in 16:9 and 9:16, own templates are saved, added and deleted, and the
 * new-show dialog creates a blank show, a platform setup (with its destinations) or a show read
 * from a file.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveConfig, LiveSettings } from '../../ipc/api';

const ipc = vi.hoisted(() => ({ saved: [] as LiveConfig[], imported: null as unknown }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveApi: {
    setSettings: async (config: LiveConfig) => {
      ipc.saved.push(config);
      return { ...settings, config };
    },
    showImport: async () => ipc.imported,
  },
}));
vi.mock('../../app/confirm', () => ({ confirmPart: (s: string) => s, confirmStep: async () => true }));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { translate } = await import('../../app/i18n');
const { studioOf } = await import('../scene/model');
const { SCENE_TEMPLATES } = await import('../templates/scenes');
const { OWN_KEY } = await import('../templates/own');
const { TemplatesPanel } = await import('./TemplatesPanel');
const { NewShowDialog } = await import('./NewShowDialog');

const settings: LiveSettings = {
  config: { destinations: [{ id: 'yt', name: 'Main', preset: 'youtube', server: 'rtmps://a.rtmps.youtube.com/live2', output: 'landscape', enabled: true }], video: '1080p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

function mount(node: React.ReactNode) {
  const store = createLiveStore(settings);
  render(<LiveStoreContext value={store}>{node}</LiveStoreContext>);
  return store;
}

const click = (el: HTMLElement) => act(async () => void fireEvent.click(el));

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  localStorage.clear();
  ipc.saved = [];
  ipc.imported = null;
});
afterEach(cleanup);

describe('TemplatesPanel', () => {
  it('sketches every scene template in both formats and adds one as an editable scene', async () => {
    const store = mount(<TemplatesPanel />);
    await click(screen.getByRole('button', { name: 'Scene from a template …' }));
    const gallery = screen.getByRole('dialog', { name: 'Scene templates' });
    // Outside the dock, which would cut it (Sheet.tsx).
    expect(gallery.closest('.live-templates')).toBeNull();
    for (const tpl of SCENE_TEMPLATES) expect(within(gallery).getByRole('button', { name: `Add “${translate('en', `live.templates.scene.${tpl.id}`)}”` })).toBeTruthy();
    expect(within(gallery).getAllByRole('button', { name: /^Add “/ })).toHaveLength(SCENE_TEMPLATES.length);
    expect(within(gallery).getAllByRole('img', { name: / in 16:9$/ })).toHaveLength(SCENE_TEMPLATES.length);
    expect(within(gallery).getAllByRole('img', { name: / in 9:16$/ })).toHaveLength(SCENE_TEMPLATES.length);
    // 9:16 only: the landscape-only templates go.
    await click(within(gallery).getByRole('button', { name: '9:16' }));
    expect(within(gallery).queryByRole('button', { name: 'Add “Sermon”' })).toBeNull();
    expect(within(gallery).getByRole('button', { name: 'Add “Portrait talk (TikTok)”' })).toBeTruthy();
    await click(within(gallery).getByRole('button', { name: 'All' }));

    const before = store.getState().show;
    await click(within(gallery).getByRole('button', { name: 'Add “Sermon”' }));
    const show = store.getState().show;
    expect(show.scenes).toHaveLength(before.scenes.length + 1);
    const scene = show.scenes.at(-1)!;
    expect(scene.name).toBe('Sermon');
    // Off air: the new scene is on program and can be edited; undo takes it away again.
    expect(show.programSceneId).toBe(scene.id);
    expect(store.getState().editor.history.past.length).toBeGreaterThan(0);
    expect(screen.getByRole('status').textContent).toBe('Scene “Sermon” added.');
    // Escape closes the gallery.
    await act(async () => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('in studio mode a new scene is cued, not taken', async () => {
    const store = mount(<TemplatesPanel />);
    store.setState((s) => ({ show: { ...s.show, studio: { ...studioOf(s.show), on: true } } }));
    const program = store.getState().show.programSceneId;
    await click(screen.getByRole('button', { name: 'Scene from a template …' }));
    await click(screen.getByRole('button', { name: 'Add “Be right back”' }));
    const show = store.getState().show;
    expect(show.programSceneId).toBe(program);
    expect(studioOf(show).previewSceneId).toBe(show.scenes.at(-1)!.id);
  });

  it('saves the edited scene as an own template, adds it again and deletes it', async () => {
    const store = mount(<TemplatesPanel />);
    await click(screen.getByRole('button', { name: 'Scene as a template' }));
    const name = screen.getByRole('textbox', { name: 'Template name' });
    await act(async () => void fireEvent.change(name, { target: { value: 'My camera' } }));
    await click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('status').textContent).toBe('Saved as the template “My camera”.');
    expect(JSON.parse(localStorage.getItem(OWN_KEY)!).scenes[0].name).toBe('My camera');

    await click(screen.getByRole('button', { name: 'Scene from a template …' }));
    const n = store.getState().show.scenes.length;
    await click(screen.getByRole('button', { name: 'Add “My camera”' }));
    expect(store.getState().show.scenes).toHaveLength(n + 1);
    expect(store.getState().show.scenes.at(-1)!.name).toBe('My camera');
    await click(screen.getByRole('button', { name: 'Delete the template “My camera”' }));
    expect(screen.queryByRole('button', { name: 'Add “My camera”' })).toBeNull();
    expect(JSON.parse(localStorage.getItem(OWN_KEY)!).scenes).toEqual([]);
  });

  it('saves the whole collection as an own show template', async () => {
    mount(<TemplatesPanel />);
    await click(screen.getByRole('button', { name: 'Collection as a template' }));
    await act(async () => void fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), { target: { value: 'Sunday' } }));
    await click(screen.getByRole('button', { name: 'Save' }));
    expect(JSON.parse(localStorage.getItem(OWN_KEY)!).shows[0].name).toBe('Sunday');
  });
});

describe('NewShowDialog', () => {
  function open() {
    const created: { name: string; show: unknown }[] = [];
    const closed = vi.fn();
    const store = mount(
      <NewShowDialog
        defaultName="Scene collection 3"
        onCreate={async (name, show) => void created.push({ name, show })}
        onClose={closed}
      />,
    );
    return { store, created, closed };
  }

  it('covers the window, not the dock it was opened from, and Esc closes it', async () => {
    const { closed } = open();
    const dialog = screen.getByRole('dialog', { name: 'New scene collection' });
    expect(dialog.closest('.live-newshow-backdrop')!.parentElement).toBe(document.body);
    expect(document.activeElement).toBe(dialog);
    await act(async () => void fireEvent.keyDown(dialog, { key: 'Escape' }));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('creates a blank collection under the given name', async () => {
    const { created, closed } = open();
    expect(screen.getByRole('radio', { name: /^Blank/ }).getAttribute('aria-checked')).toBe('true');
    await act(async () => void fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Evening' } }));
    await click(screen.getByRole('button', { name: 'Create' }));
    expect(created).toEqual([{ name: 'Evening', show: undefined }]);
    expect(closed).toHaveBeenCalled();
    expect(ipc.saved).toEqual([]);
  });

  it('a platform setup brings its formats, scenes and destinations (without keys)', async () => {
    const { store, created } = open();
    const twitchTiktok = screen.getByRole('radio', { name: /^YouTube and TikTok at once/ });
    expect(within(twitchTiktok).getAllByRole('img')).toHaveLength(2);
    await click(twitchTiktok);
    expect(screen.getByRole('checkbox', { name: /^Set up destinations \(YouTube, TikTok\)/ })).toHaveProperty('checked', true);
    await click(screen.getByRole('button', { name: 'Create' }));
    expect(created).toHaveLength(1);
    const show = created[0]!.show as { formats: { id: string; active: boolean }[]; scenes: unknown[] };
    expect(show.formats.filter((f) => f.active).map((f) => f.id)).toEqual(['landscape', 'portrait']);
    expect(show.scenes.length).toBeGreaterThan(3);
    // YouTube kept (it already sends 16:9), TikTok added for 9:16, no key anywhere.
    expect(ipc.saved).toHaveLength(1);
    expect(ipc.saved[0]!.destinations.map((d) => [d.preset, d.output])).toEqual([
      ['youtube', 'landscape'],
      ['tiktok', 'portrait'],
    ]);
    expect(JSON.stringify(ipc.saved[0])).not.toMatch(/key/i);
    expect(store.getState().message).toMatch(/^Destinations added: TikTok\./);
  });

  it('can leave the destinations alone', async () => {
    const { created } = open();
    await click(screen.getByRole('radio', { name: /^Twitch/ }));
    await click(screen.getByRole('checkbox', { name: /^Set up destinations/ }));
    await click(screen.getByRole('button', { name: 'Create' }));
    expect(created).toHaveLength(1);
    expect(ipc.saved).toEqual([]);
  });

  it('opens a show from a file, checked', async () => {
    ipc.imported = { name: 'From the church PC', show: { schema: 1, formats: [], sources: [], scenes: [{ id: 's', name: 'One', items: [] }], programSceneId: 's' }, repairs: [] };
    const { created } = open();
    await click(screen.getByRole('button', { name: /From a file/ }));
    expect(created).toHaveLength(1);
    expect(created[0]!.name).toBe('From the church PC');
    expect((created[0]!.show as { formats: unknown[] }).formats).toHaveLength(1);
  });

  it('shows own show templates and deletes them', async () => {
    localStorage.setItem(
      OWN_KEY,
      JSON.stringify({ scenes: [], shows: [{ id: 'o1', name: 'Youth night', savedAt: 1, show: { schema: 1, formats: [], sources: [], scenes: [{ id: 's', name: 'One', items: [] }], programSceneId: 's' } }] }),
    );
    const { created } = open();
    await click(screen.getByRole('radio', { name: /^Youth night/ }));
    await click(screen.getByRole('button', { name: 'Create' }));
    expect((created[0]!.show as { scenes: { name: string }[] }).scenes[0]!.name).toBe('One');
    await click(screen.getByRole('button', { name: 'Delete the template “Youth night”' }));
    expect(screen.queryByRole('radio', { name: /^Youth night/ })).toBeNull();
  });
});
