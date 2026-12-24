// @vitest-environment happy-dom
/**
 * The audiobook player in the UI (plan 1.0.0 AB3): the live position between events, the commands
 * and their notices, play/pause with nothing loaded, the speeds, this device's preferences with
 * undo, the cross-window audio owner (ADR 0011 point 7) and which drops the import takes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudiobookPlayerState } from '../../ipc/api';

const player = vi.hoisted(() => ({
  play: vi.fn(),
  pause: vi.fn(),
  toggle: vi.fn(),
  seek: vi.fn(),
  skip: vi.fn(),
  chapter: vi.fn(),
  chapterStep: vi.fn(),
  rate: vi.fn(),
  sleep: vi.fn(),
  stop: vi.fn(),
  state: vi.fn(),
}));
const books = vi.hoisted(() => ({ list: vi.fn(), addBookmark: vi.fn(), pickFiles: vi.fn(), pickFolder: vi.fn() }));
const events = vi.hoisted(() => ({ owner: null as ((o: string) => void) | null, state: [] as ((s: unknown) => void)[] }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    audiobookPlayerApi: player,
    audiobooksApi: { ...real.audiobooksApi, ...books },
    listenAudioOwner: (cb: (o: string) => void) => {
      events.owner = cb;
      return Promise.resolve(() => undefined);
    },
    listenAudiobookState: (cb: (s: unknown) => void) => {
      events.state.push(cb);
      return Promise.resolve(() => undefined);
    },
    listenAudiobookPosition: () => Promise.resolve(() => undefined),
    listenUserDataChanged: () => Promise.resolve(() => undefined),
  };
});
vi.mock('../../ipc/undo', async (orig) => {
  const real = await orig<typeof import('../../ipc/undo')>();
  return { ...real, undoApi: { ...real.undoApi, recordUi: vi.fn().mockResolvedValue(undefined) } };
});
const workspace = vi.hoisted(() => ({ openPanel: vi.fn(), dock: null as unknown }));
vi.mock('../workspaceApi', async (orig) => {
  const real = await orig<typeof import('../workspaceApi')>();
  return { ...real, openPanel: workspace.openPanel, getDockApi: () => workspace.dock };
});

const store = await import('./store');
const { useUi } = await import('../ui');
const { useSettings } = await import('../store');
const { undoHandler } = await import('../undo');
const { undoApi } = await import('../../ipc/undo');
const owner = await import('./owner');
const { claimSpeech, releaseSpeech } = await import('../speech/engine');
const imports = await import('./imports');
const { invalidateLibrary } = await import('./library');

function snap(over: Partial<AudiobookPlayerState> = {}): AudiobookPlayerState {
  return {
    id: 'b1',
    title: 'Rakower Katechismus',
    author: 'Valentin Schmalz',
    status: 'paused',
    positionMs: 10_000,
    totalMs: 600_000,
    rate: 1,
    chapterIndex: 0,
    chapterTitle: 'Vorrede',
    chapterStartMs: 0,
    chapterEndMs: 100_000,
    chapters: 3,
    sleep: { kind: 'off' },
    sleepRemainingMs: null,
    rewoundMs: null,
    error: null,
    ...over,
  } as AudiobookPlayerState;
}

beforeEach(() => {
  for (const f of [...Object.values(player), ...Object.values(books)]) f.mockReset();
  player.state.mockResolvedValue(snap({ id: null, status: 'idle' }));
  workspace.openPanel.mockReset();
  useAudio().setState({ player: null, clock: null });
  useUi.setState({ notice: null } as never);
  useSettings.setState({ uiLang: 'en' });
  store.useAudioPrefs.setState({ ...store.AUDIO_PREFS_DEFAULTS });
  invalidateLibrary();
});
afterEach(() => vi.useRealTimers());

function useAudio() {
  return store.useAudio;
}

describe('live position', () => {
  it('runs on between position events while playing, at the speed, at most half a second ahead', () => {
    store.applySnapshot(snap({ status: 'playing', rate: 2 }));
    const s = store.useAudio.getState();
    const at = s.clock!.at;
    expect(store.livePosition(s, at + 100)).toBe(10_200);
    expect(store.livePosition(s, at + 5_000)).toBe(11_000);
  });

  it('stays put while paused and never passes the end', () => {
    store.applySnapshot(snap({ status: 'paused' }));
    const s = store.useAudio.getState();
    expect(store.livePosition(s, s.clock!.at + 400)).toBe(10_000);
    store.applySnapshot(snap({ status: 'playing', positionMs: 599_900 }));
    const p = store.useAudio.getState();
    expect(store.livePosition(p, p.clock!.at + 400)).toBe(600_000);
  });

  it('ignores position events of another book', () => {
    store.applySnapshot(snap());
    store.applyPosition({ id: 'other', positionMs: 1, chapterIndex: 0, sleepRemainingMs: null, volume: 1 });
    expect(store.useAudio.getState().clock!.positionMs).toBe(10_000);
    store.applyPosition({ id: 'b1', positionMs: 20_000, chapterIndex: 0, sleepRemainingMs: null, volume: 1 });
    expect(store.useAudio.getState().clock!.positionMs).toBe(20_000);
  });
});

describe('commands', () => {
  it('skips by this device’s lengths and takes the answer', async () => {
    store.setAudioPrefs({ skipBackSec: 10, skipForwardSec: 45 });
    player.skip.mockResolvedValue(snap({ positionMs: 0 }));
    await store.player.skipBack();
    expect(player.skip).toHaveBeenLastCalledWith(-10_000);
    await store.player.skipForward();
    expect(player.skip).toHaveBeenLastCalledWith(45_000);
    expect(store.useAudio.getState().player?.positionMs).toBe(0);
  });

  it('says a failure in the user’s words', async () => {
    player.toggle.mockRejectedValue('[audiobook:not-loaded] nothing loaded');
    await store.player.toggle();
    expect(useUi.getState().notice?.text).toMatch(/No audiobook is loaded/);
    expect(useUi.getState().notice?.error).toBe(true);
  });

  it('steps through the speed presets and in fine steps within 0.5–3', () => {
    expect(store.nextRate(1, 1)).toBe(1.25);
    expect(store.nextRate(1.1, 1)).toBe(1.25);
    expect(store.nextRate(0.75, -1)).toBe(0.5);
    expect(store.nextRate(3, 1)).toBe(3);
    expect(store.fineRate(1, 1)).toBe(1.05);
    expect(store.fineRate(0.5, -1)).toBe(0.5);
    expect(store.fineRate(2.97, 1)).toBe(3);
  });

  it('play/pause toggles a loaded book, else resumes the last played one, else opens the panel', async () => {
    store.applySnapshot(snap());
    player.toggle.mockResolvedValue(snap({ status: 'playing' }));
    await store.playOrPause();
    expect(player.toggle).toHaveBeenCalled();

    store.useAudio.setState({ player: null, clock: null });
    books.list.mockResolvedValue([
      { id: 'gone', missing: true, lastPlayedAt: 99 },
      { id: 'last', missing: false, lastPlayedAt: 50 },
    ]);
    player.play.mockResolvedValue(snap({ id: 'last', status: 'playing' }));
    await store.playOrPause();
    expect(player.play).toHaveBeenCalledWith('last', undefined);

    invalidateLibrary();
    store.useAudio.setState({ player: null, clock: null });
    books.list.mockResolvedValue([]);
    await store.playOrPause();
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.objectContaining({ nav: expect.any(Number) }), { reuse: true });
  });

  it('sets a bookmark at the playing place and offers to show it', async () => {
    store.applySnapshot(snap({ positionMs: 65_000 }));
    books.addBookmark.mockResolvedValue({ id: 'm1' });
    await store.addBookmarkHere();
    expect(books.addBookmark).toHaveBeenCalledWith('b1', 65_000);
    const notice = useUi.getState().notice!;
    expect(notice.text).toBe('Bookmark added at 1:05.');
    notice.action!.run();
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.objectContaining({ bookId: 'b1', tab: 'bookmarks' }), { reuse: true });
  });
});

describe('answers and events in order', () => {
  it('keeps a newer state event over an older answer, and counts quick speed steps from the speed asked for', async () => {
    player.state.mockResolvedValue(snap({ rate: 1 }));
    const n = events.state.length;
    const release = store.connectAudio();
    const onState = events.state[n]!;
    await vi.waitFor(() => expect(useAudio().getState().player?.rate).toBe(1));
    let answer!: (s: AudiobookPlayerState) => void;
    player.rate.mockReturnValueOnce(new Promise<AudiobookPlayerState>((r) => (answer = r))).mockResolvedValueOnce(snap({ rate: 1.5 }));
    const first = store.player.stepRate(1);
    const second = store.player.stepRate(1);
    // The second click counts from the speed the first asked for, not from the state before it.
    expect(player.rate.mock.calls).toEqual([[1.25], [1.5]]);
    await second;
    onState(snap({ rate: 1.5 }));
    // The first answer arrives last, older than the event: it is not applied over it.
    answer(snap({ rate: 1.25 }));
    await first;
    expect(useAudio().getState().player?.rate).toBe(1.5);
    release();
  });
});

describe('links to the panel', () => {
  it('name book, chapter and section every time, so a reused panel never applies an earlier link again', () => {
    store.openAudiobooks({ bookId: 'b2' });
    expect(workspace.openPanel).toHaveBeenLastCalledWith('audiobooks', expect.objectContaining({ bookId: 'b2', chapter: null, tab: null }), { reuse: true });
    store.openAudiobooks();
    expect(workspace.openPanel).toHaveBeenLastCalledWith('audiobooks', expect.objectContaining({ bookId: null, chapter: null, tab: null }), { reuse: true });
  });
});

describe('preferences of this device', () => {
  it('records a change for undo and redo', () => {
    store.setAudioPrefs({ skipBackSec: 30 });
    expect(store.useAudioPrefs.getState().skipBackSec).toBe(30);
    const entry = vi.mocked(undoApi.recordUi).mock.calls.at(-1)![0];
    expect(entry).toMatchObject({ type: 'audiobooks.prefs', scope: 'settings', undo: { skipBackSec: 15 }, redo: { skipBackSec: 30 } });
    void undoHandler('audiobooks.prefs')!.undo(entry.undo);
    expect(store.useAudioPrefs.getState().skipBackSec).toBe(15);
  });

  it('records nothing when nothing changes', () => {
    vi.mocked(undoApi.recordUi).mockClear();
    store.setAudioPrefs({ skipBackSec: 15 });
    expect(undoApi.recordUi).not.toHaveBeenCalled();
  });
});

describe('one audio owner across windows', () => {
  it('stops read-aloud when the player starts, and pauses the player when read-aloud starts', async () => {
    const stop = owner.startAudioOwner();
    await Promise.resolve();
    const reader = { stop: vi.fn() };
    claimSpeech(reader);
    events.owner!('audiobook');
    expect(reader.stop).toHaveBeenCalled();

    player.pause.mockResolvedValue(snap());
    const again = { stop: vi.fn() };
    claimSpeech(again);
    expect(player.pause).toHaveBeenCalledTimes(1);
    releaseSpeech(again);
    stop();
  });

  it('gives the slot back when the player stops by itself', async () => {
    const stop = owner.startAudioOwner();
    await Promise.resolve();
    events.owner!('audiobook');
    for (const cb of events.state) cb(snap({ status: 'paused' }));
    const reader = { stop: vi.fn() };
    claimSpeech(reader);
    expect(player.pause).not.toHaveBeenCalled();
    releaseSpeech(reader);
    stop();
  });
});

describe('drops and dialogs', () => {
  it('takes audio files always, folders and ZIP archives while the panel is shown', () => {
    const paths = ['/m/Buch.m4b', '/m/teil1.MP3', '/m/Archiv.zip', '/m/Ordner', '/m/Notiz.txt', '/m/Bild.jpg'];
    expect(imports.audioDropClaim(paths, false)).toEqual(['/m/Buch.m4b', '/m/teil1.MP3']);
    expect(imports.audioDropClaim(paths, true)).toEqual(['/m/Buch.m4b', '/m/teil1.MP3', '/m/Archiv.zip', '/m/Ordner']);
    expect(imports.audioDropClaim(['C:\\Hörbücher\\Ordner'], true)).toEqual(['C:\\Hörbücher\\Ordner']);
  });

  it('hands chosen files to the panel once', async () => {
    books.pickFiles.mockResolvedValue(['/m/a.m4b']);
    await imports.pickAudiobookFiles();
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.anything(), { reuse: true });
    expect(imports.takeAudioImport()?.paths).toEqual(['/m/a.m4b']);
    expect(imports.takeAudioImport()).toBeNull();
    books.pickFiles.mockResolvedValue(null);
    await imports.pickAudiobookFiles();
    expect(imports.takeAudioImport()).toBeNull();
  });

  it('keeps files still waiting when more come (drop B while A’s preview is open, then C)', () => {
    imports.requestAudioImport(['/m/b.m4b']);
    imports.requestAudioImport(['/m/c.mp3', '/m/b.m4b'], { open: true });
    expect(imports.takeAudioImport()).toMatchObject({ paths: ['/m/b.m4b', '/m/c.mp3'], open: true });
    expect(imports.takeAudioImport()).toBeNull();
  });
});
