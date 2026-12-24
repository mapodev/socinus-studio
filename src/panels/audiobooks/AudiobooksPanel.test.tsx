// @vitest-environment happy-dom
/**
 * The audiobooks panel (plan 1.0.0 AB3): shelf with "continue listening", a book's page with
 * chapters, bookmarks and details, deleting, the import preview from a drop to the summary, the
 * catalogue and the statistics — in English, with the empty shelf in German and Polish. AB4: the
 * offer to continue at another device's newer place, and the listening time. AB5: the shop links of
 * a website build, opened files that open their book, the Downloads watch's setting and offer.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudiobookCatalogItem, AudiobookDetail, AudiobookItem, AudiobookOffer, AudiobookStage, ListeningStats } from '../../ipc/api';
import { timingScale } from '../../testing/budget';
import type { PanelProps } from '../registry';

const books = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  catalog: vi.fn(),
  cover: vi.fn(),
  addBookmark: vi.fn(),
  setBookmarkNote: vi.fn(),
  deleteBookmark: vi.fn(),
  remove: vi.fn(),
  stage: vi.fn(),
  stagedCover: vi.fn(),
  commit: vi.fn(),
  discard: vi.fn(),
  pickFiles: vi.fn(),
  pickFolder: vi.fn(),
  offers: vi.fn(),
  declineOffer: vi.fn(),
  listeningStats: vi.fn(),
}));
const player = vi.hoisted(() => ({ play: vi.fn(), toggle: vi.fn(), state: vi.fn(), pause: vi.fn(), rate: vi.fn() }));
const shop = vi.hoisted(() => ({ mode: vi.fn(), open: vi.fn(), watchState: vi.fn(), setWatch: vi.fn(), offerWatch: vi.fn(), takeFound: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  const off = () => Promise.resolve(() => undefined);
  return {
    ...real,
    inTauri: () => true,
    audiobooksApi: { ...real.audiobooksApi, ...books },
    audiobookPlayerApi: { ...real.audiobookPlayerApi, ...player },
    audiobookShopApi: { ...real.audiobookShopApi, ...shop },
    listenAudiobookState: off,
    listenAudiobookPosition: off,
    listenAudioOwner: off,
    listenAudiobookProgress: off,
    listenUserDataChanged: off,
  };
});
const confirm = vi.hoisted(() => ({ confirmStep: vi.fn() }));
vi.mock('../../app/confirm', async (orig) => ({ ...(await orig<typeof import('../../app/confirm')>()), confirmStep: confirm.confirmStep }));

const { AudiobooksPanel } = await import('./AudiobooksPanel');
const { useSettings } = await import('../../app/store');
const { useUi } = await import('../../app/ui');
const { requestAudioImport } = await import('../../app/audio/imports');
const { invalidateLibrary } = await import('../../app/audio/library');
const { useAudio } = await import('../../app/audio/store');

function item(over: Partial<AudiobookItem> = {}): AudiobookItem {
  return {
    id: 'b1',
    bookKey: 'k1',
    deliveryKey: 'd1',
    catalogId: 'rakower-katechismus:en',
    workSlug: 'rakower-katechismus',
    lang: 'en',
    title: 'Racovian Catechism',
    author: 'Valentin Schmalz',
    totalMs: 3_600_000,
    delivery: 'complete',
    chapterSource: 'chpl',
    cover: null,
    createdAt: 1,
    updatedAt: 1,
    finishedAt: null,
    positionMs: 900_000,
    rate: 1,
    lastPlayedAt: Date.now() - 1000,
    parts: 1,
    chapters: 3,
    missing: false,
    ...over,
  } as AudiobookItem;
}

const racovian = item();
const church = item({ id: 'b2', bookKey: 'k2', catalogId: null, workSlug: null, title: 'On the Church', author: 'Fausto Sozzini', positionMs: 0, lastPlayedAt: null, createdAt: 2 });

function detail(b: AudiobookItem, over: Partial<AudiobookDetail> = {}): AudiobookDetail {
  return {
    ...b,
    parts: [{ partNo: 1, fileFp: 'fp', durationMs: b.totalMs, sizeBytes: 52_000_000, fileName: 'racovian.m4b', stored: true, container: 'mp4', codec: 'aac', missing: false }],
    chapters: [
      { partNo: 1, idx: 0, startMs: 0, endMs: 600_000, globalStartMs: 0, title: 'Preface' },
      { partNo: 1, idx: 1, startMs: 600_000, endMs: 1_800_000, globalStartMs: 600_000, title: 'Of the Holy Scripture' },
      { partNo: 1, idx: 2, startMs: 1_800_000, endMs: 3_600_000, globalStartMs: 1_800_000, title: 'Of the Way of Salvation' },
    ],
    bookmarks: [{ id: 'm1', audiobookId: b.id, positionMs: 700_000, note: 'Sola scriptura', createdAt: 5 }],
    ...over,
  } as AudiobookDetail;
}

const catalog: AudiobookCatalogItem[] = [
  { id: 'rakower-katechismus:de', workId: 'rakower-katechismus', rank: 1, workSlug: 'rakower-katechismus', lang: 'de', title: 'Rakower Katechismus', author: 'Valentin Schmalz', durationSec: 33_840, payhipId: 'b/a', cover: 'rakower-katechismus-de.jpg', owned: null },
  { id: 'rakower-katechismus:en', workId: 'rakower-katechismus', rank: 1, workSlug: 'rakower-katechismus', lang: 'en', title: 'Racovian Catechism', author: 'Valentin Schmalz', durationSec: 30_000, payhipId: 'b/b', cover: 'rakower-katechismus-en.jpg', owned: 'b1' },
] as AudiobookCatalogItem[];

const summary = (listenedMs: number, contentMs: number, days: number) => ({ listenedMs, contentMs, elapsedDays: 7, averageMs: Math.round(listenedMs / 7), listeningDays: days });
const noListening: ListeningStats = {
  today: '2026-12-21',
  todayMs: 0,
  firstDay: null,
  overall: summary(0, 0, 0),
  streaks: { current: 0, longest: 0 },
  milestones: { reached: [], next: 1 },
  finishedBooks: 0,
  range: { from: '2026-12-15', to: '2026-12-21' },
  bars: [],
  summary: summary(0, 0, 0),
  books: [],
};
const week = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'];
const listening: ListeningStats = {
  ...noListening,
  todayMs: 600_000,
  firstDay: '2026-11-02',
  overall: summary(18_000_000, 30_000_000, 12),
  streaks: { current: 3, longest: 9 },
  milestones: { reached: [1], next: 5 },
  finishedBooks: 1,
  bars: week.map((key, i) => ({ key, listenedMs: [0, 1_200_000, 0, 0, 2_400_000, 1_800_000, 600_000][i]! })),
  // 10 min at 2x: 10 min heard, 20 min of the book (the app's rule)
  summary: summary(6_000_000, 9_000_000, 4),
  books: [
    { bookKey: 'catalog:rakower-katechismus:en', title: 'Racovian Catechism', author: 'Valentin Schmalz', listenedMs: 4_800_000, percent: 25, finished: false, audiobookId: 'b1' },
    { bookKey: 'sha256:aa', title: 'A book from the phone', author: 'Someone', listenedMs: 1_200_000, percent: null, finished: false, audiobookId: null },
  ],
};
const offer: AudiobookOffer = { audiobookId: 'b1', positionMs: 700_000, chapterIndex: 1, chapterTitle: 'Of the Holy Scripture', chapterOffsetMs: 100_000, rate: 1.5, updatedAt: Date.now() - 60_000, device: 'iPhone' };

const watchOff = { enabled: false, running: false, available: true, offered: false };

function props(params: Record<string, unknown> = {}) {
  return { params, api: { id: 'ab', title: 'Audiobooks', updateParameters: vi.fn(), isVisible: true, onDidVisibilityChange: () => ({ dispose() {} }) } } as unknown as PanelProps;
}

beforeEach(() => {
  for (const f of [...Object.values(books), ...Object.values(player), ...Object.values(shop)]) f.mockReset();
  shop.mode.mockResolvedValue('link');
  shop.open.mockResolvedValue(undefined);
  shop.watchState.mockResolvedValue(watchOff);
  shop.setWatch.mockImplementation((enabled: boolean) => Promise.resolve({ ...watchOff, enabled, running: enabled, offered: true }));
  shop.offerWatch.mockResolvedValue(false);
  shop.takeFound.mockResolvedValue([]);
  books.list.mockResolvedValue([racovian, church]);
  books.get.mockImplementation((id: string) => Promise.resolve(detail(id === 'b1' ? racovian : church)));
  books.catalog.mockResolvedValue(catalog);
  books.cover.mockResolvedValue(new ArrayBuffer(0));
  books.discard.mockResolvedValue(undefined);
  books.offers.mockResolvedValue([]);
  books.declineOffer.mockResolvedValue(undefined);
  books.listeningStats.mockResolvedValue(noListening);
  player.state.mockResolvedValue({ id: null, status: 'idle' });
  confirm.confirmStep.mockReset();
  useAudio.setState({ player: null, clock: null });
  useUi.setState({ notice: null } as never);
  useSettings.setState({ uiLang: 'en' });
  invalidateLibrary();
});
afterEach(cleanup);

describe('shelf', () => {
  it('offers the book played last to go on with, and every book as a card', async () => {
    render(<AudiobooksPanel {...props()} />);
    const go = await screen.findByRole('region', { name: 'Continue listening' });
    expect(within(go).getByText('Racovian Catechism')).toBeTruthy();
    expect(within(go).getByRole('progressbar', { name: '25% heard' })).toBeTruthy();
    expect(screen.getByText('2 audiobooks')).toBeTruthy();
    expect(screen.getByText('New')).toBeTruthy();
    player.play.mockResolvedValue({ id: 'b1', status: 'playing' });
    fireEvent.click(within(go).getByRole('button', { name: /Resume/ }));
    await waitFor(() => expect(player.play).toHaveBeenCalledWith('b1', undefined));
  });

  it('filters by title or author and says when nothing matches', async () => {
    render(<AudiobooksPanel {...props()} />);
    const search = await screen.findByRole('searchbox', { name: 'Search title or author' });
    fireEvent.change(search, { target: { value: 'sozzini' } });
    expect(screen.getByText('1 audiobook')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(screen.getByText('Nothing found for “nothing like it”.')).toBeTruthy();
  });

  it('explains the import on an empty shelf, in German and Polish', async () => {
    books.list.mockResolvedValue([]);
    useSettings.setState({ uiLang: 'de' });
    const { unmount } = render(<AudiobooksPanel {...props()} />);
    expect(await screen.findByText('Noch keine Hörbücher')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Hörbuchdateien importieren/ }).length).toBeGreaterThan(0);
    unmount();
    useSettings.setState({ uiLang: 'pl' });
    render(<AudiobooksPanel {...props()} />);
    expect(await screen.findByText('Brak audiobooków')).toBeTruthy();
  });
});

describe('shelf with a loaded book', () => {
  it('says "Finished" on the card of a book the player has played to its end', async () => {
    // The player's answer to the panel's first state query: b2 played to its end, not yet stored as finished.
    player.state.mockResolvedValue({ id: 'b2', title: church.title, author: church.author, status: 'finished', positionMs: church.totalMs, totalMs: church.totalMs, rate: 1, chapterIndex: 2, chapterTitle: '', chapterStartMs: 0, chapterEndMs: church.totalMs, chapters: 3, sleep: { kind: 'off' }, sleepRemainingMs: null, rewoundMs: null, error: null });
    render(<AudiobooksPanel {...props()} />);
    await waitFor(() => expect(useAudio.getState().player?.status).toBe('finished'));
    const card = (await screen.findAllByText('On the Church')).map((e) => e.closest('li')).find(Boolean)!;
    expect(within(card).getByText('Finished')).toBeTruthy();
  });
});

describe('book page', () => {
  it('lists the chapters with the current one, and plays from a chapter', async () => {
    render(<AudiobooksPanel {...props({ bookId: 'b1', nav: 1 })} />);
    expect(await screen.findByRole('heading', { name: 'Racovian Catechism' })).toBeTruthy();
    const current = screen.getByRole('button', { name: 'Play chapter 2: Of the Holy Scripture' });
    expect(current.getAttribute('aria-current')).toBe('true');
    player.play.mockResolvedValue({ id: 'b1', status: 'playing' });
    fireEvent.click(screen.getByRole('button', { name: 'Play chapter 3: Of the Way of Salvation' }));
    await waitFor(() => expect(player.play).toHaveBeenCalledWith('b1', 1_800_000));
  });

  it('uses a link up: its chapter and section are not saved, and a link without a book keeps the open one', async () => {
    const view = props({ bookId: 'b1', chapter: 2, tab: 'bookmarks', nav: 1 });
    const update = view.api.updateParameters as ReturnType<typeof vi.fn>;
    const { rerender } = render(<AudiobooksPanel {...view} />);
    expect(await screen.findByRole('textbox', { name: 'Bookmark note' })).toBeTruthy();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ view: 'library', bookId: 'b1', chapter: null, tab: null }));
    fireEvent.click(screen.getByRole('tab', { name: 'Catalogue' }));
    expect(await screen.findByRole('button', { name: /In your library/ })).toBeTruthy();
    // A drop or "open the panel" (openAudiobooks()) names no book: the catalogue stays, the book stays saved.
    update.mockClear();
    rerender(<AudiobooksPanel {...view} params={{ view: 'catalogue', bookId: null, chapter: null, tab: null, nav: 2 }} />);
    expect(screen.getByRole('tab', { name: 'Catalogue' }).getAttribute('aria-selected')).toBe('true');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ view: 'catalogue', bookId: 'b1' }));
  });

  it('a panel opened by a link keeps no part of it in its saved parameters (QA2 #5)', async () => {
    // Dockview merges every update into the parameters.
    const saved: Record<string, unknown> = { bookId: 'b1', chapter: 2, tab: 'bookmarks', nav: 1 };
    const view = props({ ...saved });
    (view.api as unknown as { updateParameters: (p: Record<string, unknown>) => void }).updateParameters = (next) => Object.assign(saved, next);
    render(<AudiobooksPanel {...view} />);
    expect(await screen.findByRole('textbox', { name: 'Bookmark note' })).toBeTruthy();
    expect(saved).toMatchObject({ view: 'library', bookId: 'b1', chapter: null, tab: null, nav: null });
  });

  it('edits a bookmark’s note and deletes it with undo', async () => {
    books.setBookmarkNote.mockResolvedValue({});
    books.deleteBookmark.mockResolvedValue(undefined);
    books.addBookmark.mockResolvedValue({ id: 'm2' });
    render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    const note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    expect((note as HTMLTextAreaElement).value).toBe('Sola scriptura');
    fireEvent.change(note, { target: { value: 'Scripture alone' } });
    fireEvent.blur(note);
    await waitFor(() => expect(books.setBookmarkNote).toHaveBeenCalledWith('m1', 'Scripture alone'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete bookmark' }));
    await waitFor(() => expect(books.deleteBookmark).toHaveBeenCalledWith('m1'));
    const notice = useUi.getState().notice!;
    expect(notice.text).toBe('Bookmark deleted.');
    notice.action!.run();
    // With the note as shown, even before the book's details have reloaded after the save.
    expect(books.addBookmark).toHaveBeenCalledWith('b1', 700_000, 'Scripture alone');
  });

  it('saves a bookmark’s note shortly after typing, and when its panel closes without a blur', async () => {
    books.setBookmarkNote.mockResolvedValue({});
    const { unmount } = render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    const note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    note.focus();
    fireEvent.change(note, { target: { value: 'Scripture' } });
    await waitFor(() => expect(books.setBookmarkNote).toHaveBeenCalledWith('m1', 'Scripture'), { timeout: 2000 * timingScale() });
    fireEvent.change(note, { target: { value: 'Scripture alone' } });
    // ⌘W while typing: the textarea goes without a blur event.
    unmount();
    expect(books.setBookmarkNote).toHaveBeenLastCalledWith('m1', 'Scripture alone');
  });

  it('a note save that would run after Delete sends nothing; one under way that fails then says nothing (QA2 #14)', async () => {
    books.deleteBookmark.mockResolvedValue(undefined);
    render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    let note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    // Typed, then Delete before the delayed save (no blur on the way).
    fireEvent.change(note, { target: { value: 'Scripture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete bookmark' }));
    await waitFor(() => expect(books.deleteBookmark).toHaveBeenCalledWith('m1'));
    await act(async () => new Promise((r) => setTimeout(r, 900)));
    expect(books.setBookmarkNote).not.toHaveBeenCalled();
    cleanup();
    // A save under way (the blur before the click) fails because the bookmark is gone: no error.
    let fail: (e: unknown) => void = () => undefined;
    books.setBookmarkNote.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    fireEvent.change(note, { target: { value: 'Scripture alone' } });
    fireEvent.blur(note);
    expect(books.setBookmarkNote).toHaveBeenCalledWith('m1', 'Scripture alone');
    fireEvent.click(screen.getByRole('button', { name: 'Delete bookmark' }));
    await act(async () => fail(new Error('not found')));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(document.querySelector('.ab-error')).toBeNull();
  });

  it('a bookmark that could not be deleted keeps saving its note', async () => {
    books.deleteBookmark.mockRejectedValue(new Error('database is locked'));
    books.setBookmarkNote.mockResolvedValue({});
    const { unmount } = render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    const note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete bookmark' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.change(note, { target: { value: 'Scripture' } });
    fireEvent.blur(note);
    await waitFor(() => expect(books.setBookmarkNote).toHaveBeenCalledWith('m1', 'Scripture'));
    // Also the save when the row goes without a blur.
    fireEvent.change(note, { target: { value: 'Scripture alone' } });
    unmount();
    expect(books.setBookmarkNote).toHaveBeenLastCalledWith('m1', 'Scripture alone');
  });

  it('the save when the row goes says nothing when the bookmark was deleted elsewhere (QA2 #14)', async () => {
    books.setBookmarkNote.mockRejectedValue(new Error('not found'));
    const { unmount } = render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    const note = await screen.findByRole('textbox', { name: 'Bookmark note' });
    note.focus();
    fireEvent.change(note, { target: { value: 'Scripture' } });
    unmount();
    expect(books.setBookmarkNote).toHaveBeenCalledWith('m1', 'Scripture');
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(useUi.getState().notice).toBeNull();
  });

  it('a reload of an earlier save does not reset the note while a later save runs (QA2 #14)', async () => {
    let second: (v: unknown) => void = () => undefined;
    books.setBookmarkNote.mockResolvedValueOnce({}).mockImplementationOnce(() => new Promise((r) => (second = r)));
    render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'bookmarks', nav: 1 })} />);
    const note = (await screen.findByRole('textbox', { name: 'Bookmark note' })) as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: 'Scripture' } });
    fireEvent.blur(note);
    await waitFor(() => expect(books.setBookmarkNote).toHaveBeenCalledTimes(1));
    fireEvent.change(note, { target: { value: 'Scripture alone' } });
    fireEvent.blur(note);
    expect(books.setBookmarkNote).toHaveBeenLastCalledWith('m1', 'Scripture alone');
    // The details reload of the first save lands now, with the first save's note.
    books.get.mockImplementation((id: string) => Promise.resolve(detail(id === 'b1' ? racovian : church, { bookmarks: [{ id: 'm1', audiobookId: 'b1', positionMs: 700_000, note: 'Scripture', createdAt: 5 }] })));
    act(() => useAudio.setState({ player: { id: 'b1', status: 'paused' } as never }));
    await waitFor(() => expect(books.get.mock.calls.length).toBeGreaterThan(1));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(note.value).toBe('Scripture alone');
    await act(async () => second({}));
  });

  it('shows the details of the files, says missing files and deletes only after asking', async () => {
    books.get.mockResolvedValue(detail(racovian, { parts: [{ partNo: 1, fileFp: 'fp', durationMs: 1, sizeBytes: 52_000_000, fileName: 'racovian.m4b', stored: false, container: 'mp4', codec: 'aac', missing: true }] }));
    books.remove.mockResolvedValue(undefined);
    render(<AudiobooksPanel {...props({ bookId: 'b1', tab: 'details', nav: 1 })} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/Files of this audiobook are missing/)).toBeTruthy();
    expect(screen.getByText('racovian.m4b')).toBeTruthy();
    expect(screen.getByText('in its original place')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(true);

    confirm.confirmStep.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete audiobook' }));
    await waitFor(() => expect(confirm.confirmStep).toHaveBeenCalled());
    expect(books.remove).not.toHaveBeenCalled();
    confirm.confirmStep.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Delete audiobook' }));
    await waitFor(() => expect(books.remove).toHaveBeenCalledWith('b1'));
    expect(await screen.findByRole('searchbox', { name: 'Search title or author' })).toBeTruthy();
  });
});

describe('import', () => {
  const stage: AudiobookStage = {
    token: 'tok',
    books: [
      {
        index: 0,
        title: 'Racovian Catechism',
        author: 'Valentin Schmalz',
        lang: 'en',
        catalogId: 'rakower-katechismus:en',
        workSlug: 'rakower-katechismus',
        recognizedBy: 'tags',
        bookKey: 'k9',
        deliveries: [{ kind: 'complete', names: ['racovian.m4b'], totalMs: 3_600_000, sizeBytes: 52_000_000, chapters: 3, chapterSource: 'chpl', containers: ['mp4'], codecs: ['aac'], deliveryKey: 'd9', matchesCatalog: true }],
        problems: [{ kind: 'gap', missing: [3, 4] }, { kind: 'gap', missing: [2], disc: 2 }],
        plan: { kind: 'add' },
        cover: 'catalog',
        catalogCover: 'rakower-katechismus-en.jpg',
        heAac: true,
        canKeepInPlace: true,
      },
    ],
    rejected: [{ name: 'audible.aax', reason: 'drm' }],
    ignored: 2,
  } as AudiobookStage;

  it('previews dropped files and imports the chosen books', async () => {
    books.stage.mockResolvedValue(stage);
    books.commit.mockResolvedValue({ added: ['new1'], replaced: [], skipped: 0, failed: [] });
    render(<AudiobooksPanel {...props()} />);
    await screen.findByRole('region', { name: 'Continue listening' });
    act(() => requestAudioImport(['/m/racovian.m4b', '/m/audible.aax']));
    const dialog = await screen.findByRole('dialog', { name: 'Import audiobooks' });
    expect(await within(dialog).findByText('Recognized')).toBeTruthy();
    expect(within(dialog).getByText('New')).toBeTruthy();
    expect(within(dialog).getByText('Parts are missing: 3, 4')).toBeTruthy();
    expect(within(dialog).getByText('Parts of disc 2 are missing: 2')).toBeTruthy();
    expect(within(dialog).getByText(/HE-AAC/)).toBeTruthy();
    const why = within(dialog).getByRole('button', { name: '1 file not imported' });
    expect(why.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(why);
    expect(within(dialog).getByText('Copy-protected (DRM, e.g. Audible): cannot be played.')).toBeTruthy();
    expect(within(dialog).getByText(/1 audiobook chosen · copies 52 MB/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(books.commit).toHaveBeenCalledWith('tok', [{ index: 0, action: 'add', delivery: 0, keepInPlace: false }]));
    expect(await within(dialog).findByText('1 audiobook added.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(books.discard).not.toHaveBeenCalled();
  });

  it('leaves a running import alone when the panel closes, and says a failure afterwards', async () => {
    books.stage.mockResolvedValue(stage);
    let fail!: (e: unknown) => void;
    books.commit.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { unmount } = render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b']));
    const dialog = await screen.findByRole('dialog', { name: 'Import audiobooks' });
    await within(dialog).findByText('Recognized');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(books.commit).toHaveBeenCalledWith('tok', expect.any(Array)));
    unmount();
    // The commit moves the preview's files: closing must not delete them under it.
    expect(books.discard).not.toHaveBeenCalled();
    await act(async () => fail('disk full'));
    await waitFor(() => expect(books.discard).toHaveBeenCalledWith('tok'));
    expect(useUi.getState().notice).toMatchObject({ error: true });
  });

  it('discards the preview when cancelled', async () => {
    books.stage.mockResolvedValue(stage);
    render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b']));
    const dialog = await screen.findByRole('dialog', { name: 'Import audiobooks' });
    await within(dialog).findByText('Recognized');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(books.discard).toHaveBeenCalledWith('tok'));
    expect(books.commit).not.toHaveBeenCalled();
  });

  it('says why reading the files failed', async () => {
    books.stage.mockRejectedValue('[audiobook:expired] gone');
    render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b']));
    expect(await screen.findByText(/The preview has expired/)).toBeTruthy();
  });

  it('opens the book after importing a file the OS opened with the app (AB5)', async () => {
    books.stage.mockResolvedValue({ ...stage, rejected: [] });
    books.commit.mockResolvedValue({ added: ['b1'], replaced: [], skipped: 0, failed: [] });
    render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b'], { open: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Import audiobooks' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Import' }));
    expect(await screen.findByRole('heading', { name: 'Racovian Catechism' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(books.discard).not.toHaveBeenCalled();
  });

  it('just opens a book the library already holds (AB5)', async () => {
    const known = { ...stage.books[0]!, plan: { kind: 'duplicate' as const, id: 'b1', title: 'Racovian Catechism' } };
    books.stage.mockResolvedValue({ ...stage, books: [known], rejected: [] });
    render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b'], { open: true }));
    expect(await screen.findByRole('heading', { name: 'Racovian Catechism' })).toBeTruthy();
    await waitFor(() => expect(books.discard).toHaveBeenCalledWith('tok'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(books.commit).not.toHaveBeenCalled();
  });

  it('offers the Downloads watch once after an import (AB5)', async () => {
    books.stage.mockResolvedValue(stage);
    books.commit.mockResolvedValue({ added: ['new1'], replaced: [], skipped: 0, failed: [] });
    shop.offerWatch.mockResolvedValue(true);
    render(<AudiobooksPanel {...props()} />);
    act(() => requestAudioImport(['/m/racovian.m4b']));
    const dialog = await screen.findByRole('dialog', { name: 'Import audiobooks' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Import' }));
    await waitFor(() => expect(useUi.getState().notice?.text).toBe('Watch the Downloads folder for new audiobooks? Studio asks before every import.'));
    act(() => useUi.getState().notice!.action!.run());
    await waitFor(() => expect(shop.setWatch).toHaveBeenCalledWith(true));
    await waitFor(() => expect(useUi.getState().notice?.text).toBe('Studio now watches the Downloads folder.'));
  });
});

describe('shop links of a website build (AB5)', () => {
  it('opens the shop and the product page of an edition not in the library', async () => {
    render(<AudiobooksPanel {...props({ view: 'catalogue' })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the Socinianism shop in the browser' }));
    expect(shop.open).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'View Rakower Katechismus (German) in the shop, opens the browser' }));
    expect(shop.open).toHaveBeenLastCalledWith('rakower-katechismus:de');
    // The edition in the library opens there; no shop link and no hint line.
    expect(screen.queryByRole('button', { name: /Racovian Catechism \(English\) in the shop/ })).toBeNull();
    expect(screen.queryByText('Audiobooks of Socinianism – more at socinianism.com')).toBeNull();
    expect(document.body.textContent).not.toMatch(/€|\$|buy/i);
  });

  it('says why a link was refused', async () => {
    shop.open.mockRejectedValue('[audiobook:shop] this edition shows no shop links');
    render(<AudiobooksPanel {...props({ view: 'catalogue' })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the Socinianism shop in the browser' }));
    await waitFor(() => expect(useUi.getState().notice?.text).toBe('This edition of the app does not point to the shop.'));
  });
});

describe('the Downloads watch in the settings (AB5)', () => {
  // The popover is positioned after layout (hidden until then in this DOM): found by its label.
  const watchSwitch = () =>
    waitFor(() => {
      const sw = screen.getAllByRole('switch', { hidden: true }).find((e) => e.getAttribute('aria-label') === 'Watch for new audiobooks');
      if (!sw) throw new Error('no watch switch');
      return sw;
    });

  it('turns the watch on and off and shows when it runs', async () => {
    render(<AudiobooksPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Audiobook settings' }));
    const sw = await watchSwitch();
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/reads only their tags and asks before importing/)).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(shop.setWatch).toHaveBeenCalledWith(true));
    expect(await screen.findByText('Watching')).toBeTruthy();
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    await waitFor(() => expect(shop.setWatch).toHaveBeenLastCalledWith(false));
    await waitFor(() => expect(screen.queryByText('Watching')).toBeNull());
  });

  it('cannot be turned on where the Downloads folder cannot be read', async () => {
    shop.watchState.mockResolvedValue({ ...watchOff, available: false });
    render(<AudiobooksPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Audiobook settings' }));
    const sw = await watchSwitch();
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('The Downloads folder cannot be read on this computer.')).toBeTruthy();
  });
});

describe('catalogue and statistics', () => {
  it('lists the editions by work and opens an edition of the library', async () => {
    render(<AudiobooksPanel {...props({ view: 'catalogue' })} />);
    const owned = await screen.findByRole('button', { name: /In your library/ });
    expect(screen.getByText('Rakower Katechismus')).toBeTruthy();
    fireEvent.click(owned);
    expect(await screen.findByRole('heading', { name: 'Racovian Catechism' })).toBeTruthy();
  });

  it('shows the library’s numbers and the books in progress', async () => {
    render(<AudiobooksPanel {...props({ view: 'stats' })} />);
    expect(await screen.findByRole('img', { name: '13% of the library heard' })).toBeTruthy();
    expect(screen.getByText('In progress', { selector: 'h3' })).toBeTruthy();
    expect(screen.getByText('2 h')).toBeTruthy();
  });
});

describe('another device and the listening time (AB4)', () => {
  it('offers the phone’s newer place on the shelf: continue there or stay here', async () => {
    books.offers.mockResolvedValue([offer]);
    player.play.mockResolvedValue({ id: 'b1', status: 'playing' });
    render(<AudiobooksPanel {...props()} />);
    const card = await screen.findByRole('region', { name: 'A newer place from another device' });
    expect(within(card).getByText(/Continued on iPhone/)).toBeTruthy();
    expect(within(card).getByText(/Continue at chapter 2, 1:40/)).toBeTruthy();
    expect(within(card).getByText(/Of the Holy Scripture/)).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Stay here' }));
    await waitFor(() => expect(books.declineOffer).toHaveBeenCalledWith('b1', offer.updatedAt));
    fireEvent.click(within(card).getByRole('button', { name: /Continue there/ }));
    await waitFor(() => expect(player.play).toHaveBeenCalledWith('b1', 700_000));
    // playing here: the offer goes (this device's place is about to be the newest)
    await waitFor(() => expect(screen.queryByRole('region', { name: 'A newer place from another device' })).toBeNull());
  });

  it('says a failed start once: no speed change follows it', async () => {
    books.offers.mockResolvedValue([offer]);
    player.state.mockResolvedValue({ id: 'b1', status: 'paused', rate: 1 });
    player.play.mockRejectedValue('[audiobook:missing] gone');
    render(<AudiobooksPanel {...props()} />);
    const card = await screen.findByRole('region', { name: 'A newer place from another device' });
    await waitFor(() => expect(useAudio.getState().player?.id).toBe('b1'));
    fireEvent.click(within(card).getByRole('button', { name: /Continue there/ }));
    await waitFor(() => expect(useUi.getState().notice).toMatchObject({ error: true }));
    expect(player.rate).not.toHaveBeenCalled();
  });

  it('shows the offer on the book’s page, not while the book plays here', async () => {
    books.offers.mockResolvedValue([offer]);
    render(<AudiobooksPanel {...props({ bookId: 'b1' })} />);
    expect(await screen.findByRole('region', { name: 'A newer place from another device' })).toBeTruthy();
    cleanup();
    player.state.mockResolvedValue({ id: 'b1', status: 'playing' });
    useAudio.setState({ player: { id: 'b1', status: 'playing' } as never });
    render(<AudiobooksPanel {...props({ bookId: 'b1' })} />);
    await screen.findByRole('heading', { name: 'Racovian Catechism' });
    await act(async () => undefined);
    expect(screen.queryByRole('region', { name: 'A newer place from another device' })).toBeNull();
  });

  it('shows the listening time above the library and asks for months and years', async () => {
    books.listeningStats.mockResolvedValue(listening);
    render(<AudiobooksPanel {...props({ view: 'stats' })} />);
    const sec = await screen.findByRole('region', { name: 'Listening time' });
    expect(within(sec).getByText('Heard in the last 7 days')).toBeTruthy();
    expect(within(sec).getByText('1 h 40 min')).toBeTruthy();
    expect(within(sec).getByText(/2 h 30 min of the book/)).toBeTruthy();
    expect(within(sec).getByText(/4 listening days/)).toBeTruthy();
    expect(within(sec).getByText('Today 10 min')).toBeTruthy();
    expect(within(sec).getAllByRole('listitem', { name: /: / })).toHaveLength(7);
    expect(within(sec).getByRole('listitem', { name: 'Saturday, December 19: 40 min' })).toBeTruthy();
    expect(within(sec).getByText('days in a row')).toBeTruthy();
    expect(within(sec).getByText(/next goal 5 h/)).toBeTruthy();
    expect(within(sec).getByText('A book from the phone')).toBeTruthy();
    expect(books.listeningStats).toHaveBeenLastCalledWith({ period: 'days', count: 7 });

    fireEvent.click(within(sec).getByRole('tab', { name: 'Month' }));
    await waitFor(() => expect(books.listeningStats).toHaveBeenLastCalledWith({ period: 'month', year: 2026, month: 12 }));
    const later = await within(sec).findByRole('button', { name: 'Later' });
    expect((later as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sec).getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(books.listeningStats).toHaveBeenLastCalledWith({ period: 'month', year: 2026, month: 11 }));
    fireEvent.click(within(sec).getByRole('tab', { name: 'Year' }));
    await waitFor(() => expect(books.listeningStats).toHaveBeenLastCalledWith({ period: 'year', year: 2026 }));
    expect(screen.getByRole('img', { name: '13% of the library heard' })).toBeTruthy();
  });

  it('says when nothing was heard yet', async () => {
    render(<AudiobooksPanel {...props({ view: 'stats' })} />);
    expect(await screen.findByText(/No listening time yet/)).toBeTruthy();
  });
});
