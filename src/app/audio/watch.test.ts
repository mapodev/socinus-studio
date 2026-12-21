// @vitest-environment happy-dom
/**
 * The Downloads watch in a window (plan 1.0.0 AB5): one question for what was found, asked when the
 * window has the focus, the import only on the click (with the book opened afterwards), and the
 * one-time offer after the first import.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudiobookFound } from '../../ipc/api';

const shop = vi.hoisted(() => ({ takeFound: vi.fn(), offerWatch: vi.fn(), setWatch: vi.fn(), watchState: vi.fn() }));
const listeners = vi.hoisted(() => new Map<string, () => void>());
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    audiobookShopApi: { ...real.audiobookShopApi, ...shop },
    listenHere: (event: string, cb: () => void) => {
      listeners.set(event, cb);
      return Promise.resolve(() => listeners.delete(event));
    },
  };
});
const imports = vi.hoisted(() => ({ requestAudioImport: vi.fn() }));
vi.mock('./imports', () => imports);

const { announceFound, foundText, offerWatchOnce, startDownloadsWatch } = await import('./watch');
const { useUi } = await import('../ui');
const { useSettings } = await import('../store');
const { AUDIOBOOK_FOUND } = await import('../../ipc/api');

const found = (path: string, over: Partial<AudiobookFound> = {}): AudiobookFound => ({ path, name: path.split('/').pop()!, catalogId: null, title: null, author: null, ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

let focused = true;
beforeEach(() => {
  focused = true;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  for (const f of [...Object.values(shop), imports.requestAudioImport]) f.mockReset();
  useUi.getState().showNotice(null);
  useSettings.getState().setUiLang('en');
});
afterEach(() => vi.restoreAllMocks());

describe('found audiobooks', () => {
  it('names one book by its title, several files by their number', () => {
    expect(foundText([found('/d/a.m4b', { title: 'On the Church', catalogId: 'x:en' })])).toBe('New audiobook found – import “On the Church”?');
    expect(foundText([found('/d/a.m4b')])).toBe('New audiobook found – import “a.m4b”?');
    // Part files of one edition are one book.
    const parts = [1, 2, 3].map((i) => found(`/d/teil-${i}.m4b`, { title: 'Dreieinigkeit', catalogId: 'trin:de' }));
    expect(foundText(parts)).toBe('New audiobook found – import “Dreieinigkeit”?');
    expect(foundText([found('/d/a.m4b', { title: 'A' }), found('/d/b.zip', { title: 'B' })])).toBe('2 new audiobook files found – import?');
    useSettings.getState().setUiLang('pl');
    expect(foundText([found('/d/a.m4b', { title: 'A' }), found('/d/b.zip', { title: 'B' })])).toBe('Znaleziono 2 nowe pliki audiobooków – zaimportować?');
  });

  it('imports nothing without the click, then imports all files and opens the book', () => {
    announceFound([found('/d/a.m4b', { title: 'A' })]);
    const n = useUi.getState().notice;
    expect(n?.action?.label).toBe('Import');
    expect(imports.requestAudioImport).not.toHaveBeenCalled();
    n!.action!.run();
    expect(imports.requestAudioImport).toHaveBeenCalledWith(['/d/a.m4b'], { open: true });
  });

  it('asks a window in the background when it gets the focus, once for everything found', () => {
    focused = false;
    announceFound([found('/d/a.m4b', { title: 'A', catalogId: 'a:de' })]);
    announceFound([found('/d/b.m4b', { title: 'B', catalogId: 'b:de' }), found('/d/a.m4b', { title: 'A', catalogId: 'a:de' })]);
    expect(useUi.getState().notice).toBeNull();
    focused = true;
    window.dispatchEvent(new Event('focus'));
    const n = useUi.getState().notice;
    expect(n?.text).toBe('2 new audiobook files found – import?');
    n!.action!.run();
    expect(imports.requestAudioImport).toHaveBeenCalledWith(['/d/a.m4b', '/d/b.m4b'], { open: true });
    window.dispatchEvent(new Event('focus'));
    expect(imports.requestAudioImport).toHaveBeenCalledTimes(1);
  });

  it('takes what waits when the window starts and on every announcement', async () => {
    shop.takeFound.mockResolvedValueOnce([]).mockResolvedValueOnce([found('/d/new.m4b', { title: 'New' })]);
    const stop = startDownloadsWatch();
    await flush();
    expect(shop.takeFound).toHaveBeenCalledTimes(1);
    expect(useUi.getState().notice).toBeNull();
    listeners.get(AUDIOBOOK_FOUND)!();
    await flush();
    expect(useUi.getState().notice?.text).toBe('New audiobook found – import “New”?');
    stop();
    expect(listeners.has(AUDIOBOOK_FOUND)).toBe(false);
  });
});

describe('the offer after the first import', () => {
  it('asks only when Rust says so, and turns the watch on with the click', async () => {
    shop.offerWatch.mockResolvedValue(false);
    await offerWatchOnce();
    expect(useUi.getState().notice).toBeNull();
    shop.offerWatch.mockResolvedValue(true);
    shop.setWatch.mockResolvedValue({ enabled: true, running: true, available: true, offered: true });
    await offerWatchOnce();
    const n = useUi.getState().notice;
    expect(n?.text).toBe('Watch the Downloads folder for new audiobooks? Studio asks before every import.');
    expect(n?.action?.label).toBe('Turn on');
    n!.action!.run();
    await flush();
    expect(shop.setWatch).toHaveBeenCalledWith(true);
    expect(useUi.getState().notice?.text).toBe('Studio now watches the Downloads folder.');
  });

  it('says why the watch could not be turned on', async () => {
    shop.offerWatch.mockResolvedValue(true);
    shop.setWatch.mockRejectedValue('[audiobook:watch] the Downloads folder cannot be read');
    await offerWatchOnce();
    useUi.getState().notice!.action!.run();
    await flush();
    expect(useUi.getState().notice).toMatchObject({ text: 'The Downloads folder cannot be read here.', error: true });
  });
});
