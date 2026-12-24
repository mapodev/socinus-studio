/**
 * The picture of the card on air stays decoded while it shows (QA2 Live #5): other cards loading
 * their pictures meanwhile (taken, cued, built ahead) must not close it, or a repaint (a new size,
 * style or page) paints the card without it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import { videoSettings } from '../encode';
import { defaultShow, type RunItem } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  api: {
    listVersions: async () => (await import('../sources/bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => (await import('../sources/bibleFakes')).fakeChapter(version, book, chapter),
  },
}));

interface FakeBitmap {
  width: number;
  height: number;
  closed: boolean;
  close: () => void;
}

vi.stubGlobal('fetch', async (url: string) => ({ ok: true, blob: async () => ({ url }) }));
vi.stubGlobal('createImageBitmap', async () => {
  const b: FakeBitmap = { width: 540, height: 720, closed: false, close: () => void (b.closed = true) };
  return b;
});

const { BibleLayers, withRunSheet } = await import('../sources/bible');
const { contentStateOf } = await import('./cards');
await import('./cards/point');
await import('./cards/person');
const { loadPicture, MAX_PICTURES, pictureOf } = await import('./cards/images');
const { startContent } = await import('./run');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const ENTRIES: RunItem[] = [
  { id: 'person-1', kind: 'person', name: 'Fausto Sozzini', dates: '1539–1604', role: 'Theologian', portrait: 'sozzini' },
  { id: 'point-1', kind: 'point', number: '1', title: 'Gott ist einer', sub: 'Dtn 6,4' },
];

let live: LiveStore;
let bible: InstanceType<typeof BibleLayers>;
let content: ReturnType<typeof startContent>;

beforeEach(async () => {
  live = createLiveStore(settings);
  const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
  live.setState({ show: withRunSheet(show, ENTRIES), showFile: { id: 'show-1', name: 'Show' } });
  const storage = new Map<string, string>();
  const said = { say: () => undefined, fail: () => undefined };
  bible = new BibleLayers(live, said, { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) } as unknown as Storage);
  bible.register();
  await bible.loadEditions();
  content = startContent(live, { say: () => undefined, fail: () => undefined, t: (k) => k, uiLang: () => 'en' });
});

afterEach(() => {
  content.dispose();
  bible.dispose();
});

let n = 0;
async function loadOthers(count: number) {
  for (let i = 0; i < count; i++) await loadPicture(`/history/other-${n++}.jpg`);
}

describe('the picture of the card on air (QA2 Live #5)', () => {
  it('stays while other pictures load, and goes once the card is off air', async () => {
    const url = '/history/sozzini.jpg';
    expect(await bible.goRun('person-1')).toBe(true);
    expect(contentStateOf(live).getState().card).toMatchObject({ entryId: 'person-1', pages: [{ portrait: url }] });
    const portrait = pictureOf(url) as unknown as FakeBitmap;
    expect(portrait).not.toBeNull();
    await loadOthers(MAX_PICTURES * 2);
    expect(pictureOf(url)).toBe(portrait);
    expect(portrait.closed).toBe(false);
    // Another card goes on air: the portrait is an ordinary picture again.
    expect(await bible.goRun('point-1')).toBe(true);
    await loadOthers(MAX_PICTURES);
    expect(pictureOf(url)).toBeNull();
    expect(portrait.closed).toBe(true);
  });
});
