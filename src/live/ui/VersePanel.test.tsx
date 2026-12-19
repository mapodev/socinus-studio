// @vitest-environment happy-dom
/**
 * Bible layers drawer (package E): verse box with Enter, parts and verses, show/hide; the quiz card
 * with reveal; the run sheet (add, click through, reorder, remove); the verse and quiz source kinds
 * and their properties in the sources dock. Painters run on fakes.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { VerseSource } from '../scene/model';

const state = vi.hoisted(() => ({ cue: null as null | { version: string; canonIds: number[] }, painted: [] as [string, boolean][] }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  inTauri: () => false,
  listenHere: async () => () => undefined,
  api: {
    listVersions: async () => (await import('../sources/bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => (await import('../sources/bibleFakes')).fakeChapter(version, book, chapter),
  },
  liveApi: {
    takeCue: async () => {
      const c = state.cue;
      state.cue = null;
      return c;
    },
    mediaList: async () => ({ items: [], totalBytes: 0, maxBytes: 1, maxItems: 1 }),
  },
}));

vi.mock('../sources/verse', async (original) => {
  const real = await original<typeof import('../sources/verse')>();
  const fakes = await import('../sources/bibleFakes');
  return { ...real, startBibleLayers: (...a: Parameters<typeof real.startBibleLayers>) => real.startBibleLayers(a[0], a[1], a[2], a[3], fakes.fakeLayerDeps().deps) };
});

const { VersePanel } = await import('./VersePanel');
const { SourcesPanel } = await import('./SourcesPanel');
const { LayersPanel } = await import('./LayersPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { runSheetOf } = await import('../sources/bible');
const { editedScene } = await import('../scene/edit');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

beforeEach(() => {
  useSettings.setState({ uiLang: 'en', defaultVersion: 'KJV' });
  state.cue = null;
  // Recent passages live in this computer's storage.
  localStorage.clear();
  // The engine receives the painted layers.
  state.painted = [];
});
afterEach(() => cleanup());

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => undefined);
}

function mount() {
  const store = createLiveStore(settings);
  store.setState({ engine: { closed: false, sourceBitmap: (id: string, b: unknown) => void state.painted.push([id, b !== null]) } as never });
  render(
    <LiveStoreContext value={store}>
      <div className="live-dock">
        <LayersPanel />
        <SourcesPanel />
      </div>
      <aside className="live-side">
        <VersePanel />
      </aside>
    </LiveStoreContext>,
  );
  return store;
}

/** Texts of the verse and quiz previews (what is loaded or on air). */
const previews = () => [...document.querySelectorAll('.live-bible-preview')].map((e) => e.textContent);
const heads = () => [...document.querySelectorAll('.live-bible-preview strong')].map((e) => e.textContent);
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

async function showPassage(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Bible verse' }), { target: { value: text } });
  fireEvent.submit(screen.getByRole('textbox', { name: 'Bible verse' }).closest('form')!);
  await settle();
}

describe('verse box', () => {
  it('offers free editions only and shows a typed passage on Enter', async () => {
    const store = mount();
    await settle();
    const edition = screen.getByRole('combobox', { name: 'Edition' }) as HTMLSelectElement;
    expect([...edition.options].map((o) => o.value)).toEqual(['LUT1912', 'KJV']);
    expect(edition.value).toBe('KJV');
    expect(button('Show (Enter)').disabled).toBe(true);
    await showPassage('John 3:16-17');
    expect(heads()).toEqual(['John 3:16']);
    expect(screen.getByText('On screen')).toBeTruthy();
    expect(screen.getByText('1 / 3')).toBeTruthy();
    // The default verse layer of the show is painted.
    expect(state.painted.at(-1)).toEqual(['verse-1', true]);
    expect(store.getState().message).toBeNull();
    expect(screen.getByText(/Free Bible editions only/)).toBeTruthy();
  });

  it('pages through parts and verses, hides and shows, and lists recent passages', async () => {
    mount();
    await settle();
    await showPassage('John 3:17');
    expect(button('Previous part').disabled).toBe(true);
    fireEvent.click(button('Next part'));
    expect(heads()).toEqual(['John 3:17 (2/2)']);
    fireEvent.click(button('Next verse'));
    await settle();
    expect(heads()).toEqual(['John 3:18']);
    fireEvent.click(button('Hide'));
    expect(screen.getByText('Ready, hidden')).toBeTruthy();
    await settle();
    expect(state.painted.at(-1)).toEqual(['verse-1', false]);
    fireEvent.click(button('Show'));
    expect(screen.getByText('On screen')).toBeTruthy();
    const recent = within(screen.getByText('Recently shown').closest('div')!);
    expect(recent.getAllByRole('button').map((b) => b.textContent)).toEqual(['John 3:18 KJV', 'John 3:17 KJV']);
    fireEvent.click(recent.getByRole('button', { name: 'John 3:17 KJV' }));
    await settle();
    expect(heads()).toEqual(['John 3:17 (1/2)']);
  });

  it('shows a verse sent from a workspace window before the studio opened', async () => {
    state.cue = { version: 'LUT1912', canonIds: [43_003_016] };
    mount();
    await settle();
    expect(document.querySelector('.live-bible-preview strong')!.textContent).toBe('Joh 3,16');
    expect((screen.getByRole('combobox', { name: 'Edition' }) as HTMLSelectElement).value).toBe('LUT1912');
  });
});

describe('quiz card', () => {
  it('needs two answers, shows, reveals and hides the card', async () => {
    mount();
    await settle();
    expect(button('Show the quiz card').disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Question' }), { target: { value: 'Who built the ark?' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer A' }), { target: { value: 'Moses' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer B' }), { target: { value: 'Noah' } });
    fireEvent.click(button('Add an answer'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer C' }), { target: { value: 'Abraham' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Answer B is right' }));
    fireEvent.click(button('Show the quiz card'));
    await settle();
    expect(previews()).toContain('Who built the ark?On screenA) Moses   B) Noah   C) Abraham');
    // No quiz layer in the scene: the card goes to the lower third.
    expect(state.painted.at(-1)).toEqual(['verse-1', true]);
    fireEvent.click(button('Reveal the right answer'));
    expect(previews()).toContain('Who built the ark?On screenA) Moses   B) Noah ✓   C) Abraham');
    fireEvent.click(button('Hide the quiz card'));
    await settle();
    expect(previews()).toEqual([]);
    expect(state.painted.at(-1)).toEqual(['verse-1', false]);
  });
});

describe('run sheet', () => {
  it('collects three entries, steps and clicks through them, reorders and removes', async () => {
    const store = mount();
    await settle();
    expect(screen.getByText(/Empty\. Collect verses/)).toBeTruthy();
    await showPassage('John 3:16');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to the run sheet' })[0]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Question' }), { target: { value: 'Who?' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer A' }), { target: { value: 'Noah' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer B' }), { target: { value: 'Moses' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to the run sheet' })[1]!);
    // The quiz form starts over.
    expect((screen.getByRole('textbox', { name: 'Question' }) as HTMLTextAreaElement).value).toBe('');
    await showPassage('John 4:1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to the run sheet' })[0]!);

    const list = () => within(screen.getByRole('list', { name: 'Run sheet' }));
    const names = () => list().getAllByRole('button', { name: /^Show / }).map((b) => b.getAttribute('aria-label'));
    expect(names()).toEqual(['Show John 3:16', 'Show Who?', 'Show John 4:1']);
    expect(runSheetOf(store.getState().show)).toHaveLength(3);

    fireEvent.click(button('Next entry'));
    await settle();
    expect(list().getByRole('button', { name: 'Show John 3:16' }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(button('Next entry'));
    await settle();
    expect(previews()).toContain('Who?On screenA) Noah   B) Moses');
    fireEvent.click(list().getByRole('button', { name: 'Show John 4:1' }));
    await settle();
    expect(heads()).toEqual(['John 4:1']);
    expect(list().getByRole('button', { name: 'Show John 4:1' }).getAttribute('aria-current')).toBe('true');

    fireEvent.keyDown(list().getByRole('button', { name: 'Show John 4:1' }), { key: 'ArrowUp', altKey: true });
    expect(names()).toEqual(['Show John 3:16', 'Show John 4:1', 'Show Who?']);
    fireEvent.click(list().getByRole('button', { name: 'Remove Who?' }));
    expect(names()).toEqual(['Show John 3:16', 'Show John 4:1']);
    fireEvent.keyDown(list().getByRole('button', { name: 'Show John 3:16' }), { key: 'Delete' });
    expect(names()).toEqual(['Show John 4:1']);
    expect(runSheetOf(store.getState().show).map((r) => r.kind)).toEqual(['verse']);
  });
});

describe('sources dock', () => {
  it('adds verse and quiz layers and switches a verse layer to full screen', async () => {
    const store = mount();
    await settle();
    fireEvent.click(button('Add source'));
    const menu = within(screen.getByRole('menu', { name: 'Add source' }));
    expect(menu.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(expect.arrayContaining(['Bible verse', 'Bible quiz']));
    fireEvent.click(menu.getByRole('menuitem', { name: 'Bible verse' }));
    await settle();
    const added = store.getState().show.sources.at(-1) as VerseSource;
    expect(added).toMatchObject({ kind: 'verse', name: 'Bible verse 2', layout: 'lowerThird', style: 'ink' });
    const item = () => editedScene(store.getState().show).items.find((i) => i.sourceId === added.id)!;
    expect(item().layouts.landscape!.y).toBeGreaterThan(0.6);

    fireEvent.click(button(/Full screen/));
    await settle();
    expect(store.getState().show.sources.find((s) => s.id === added.id)).toMatchObject({ layout: 'fullScreen' });
    expect(item().layouts.landscape).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    fireEvent.click(screen.getByRole('radio', { name: 'Carmine' }));
    expect(store.getState().show.sources.find((s) => s.id === added.id)).toMatchObject({ style: 'carmine' });
    expect(screen.getByText(/Shows the verse of the verse box/)).toBeTruthy();

    fireEvent.click(button('Add source'));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Add source' })).getByRole('menuitem', { name: 'Bible quiz' }));
    await settle();
    expect(store.getState().show.sources.at(-1)).toMatchObject({ kind: 'quiz', style: 'ink' });
    expect(screen.getByText(/Shows the quiz card of the box/)).toBeTruthy();
  });
});
