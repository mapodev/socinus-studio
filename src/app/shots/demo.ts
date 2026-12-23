/**
 * Demo data of the screenshots that plain IPC calls cannot make in one step: audiobooks, the Live
 * Studio window and its run sheet. Scripts call them like IPC functions (`{ call: 'demo.openLive' }`).
 */
import { api, audiobookPlayerApi, audiobooksApi, liveApi, liveBridgeApi, syncApi } from '../../ipc/api';
import { sendToLive, verseEntry } from '../../live/content/send';
import { buildLayout, DOCK_IDS, writePrefs, type LayoutTree, type StudioAppearance } from '../../live/layout';
import { newId, type RunItem } from '../../live/scene/model';
import { LEGACY_CAMERA_KEY } from '../../live/sources/camera';
import { HISTORY_KEY } from '../../live/verses';
import { compareEntry } from '../../panels/compare/live';
import { quoteEntry } from '../../panels/work/live';
import { wordEntries } from '../../panels/wordstudy/live';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { sleep } from './dom';
import { askLive } from './link';
import still from './still.svg?raw';

/** How far each audiobook has been heard, as in the listening time of `shots-audiobooks.mjs`; the last played last. */
const HEARD: readonly [title: string, share: number][] = [
  ['Rational Religion', 1],
  ['On Justification', 1],
  ['On the One God, the Father', 0.45],
  ['Racovian Catechism', 0.332],
];

/** `still.svg` as a JPEG of 1920 × 1080. */
async function stillPicture(): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([still], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
    if (!blob) throw new Error('still picture not drawn');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const demo = {
  /**
   * Imports the audiobooks in `folder` and takes the listening time from the sync file `listening`
   * (both made by `scripts/shots-audiobooks.mjs`); returns the library, imported once per run.
   */
  async audiobooks(folder: string, listening: string) {
    if ((await audiobooksApi.list()).length === 0) {
      const { token, books, rejected } = await audiobooksApi.stage([folder]);
      if (rejected.length > 0) throw new Error(`refused: ${rejected.map((r) => `${r.name} (${r.reason})`).join(', ')}`);
      const done = await audiobooksApi.commit(token, books.map((b) => ({ index: b.index, action: 'add' as const })));
      if (done.failed.length > 0) throw new Error(`not imported: ${done.failed.map((f) => `${f.title}: ${f.error}`).join(', ')}`);
      await syncApi.join(listening, 'Study iMac', null);
      for (let i = 0; i < 150 && !(await syncApi.status()).lastSyncAt; i++) await sleep(100);
      await syncApi.unlink();
      const shelf = await audiobooksApi.list();
      for (const [title, share] of HEARD) {
        const { id, totalMs } = shelf.find((b) => b.title === title)!;
        await audiobookPlayerApi.play(id, share < 1 ? totalMs * share : totalMs - 1500);
        do await sleep(500);
        while (share === 1 && (await audiobookPlayerApi.state()).status === 'playing');
        await audiobookPlayerApi.stop();
      }
    }
    return audiobooksApi.list();
  },

  /** Saves the deck open in the slides panel (the run sheet takes only saved ones) and returns it. */
  async deck() {
    const { saveDeck, useSlides } = await import('../../panels/slides/store');
    await saveDeck('Demo');
    return useSlides.getState().deck;
  },

  /** The still picture that stands in for a camera, in the Live Studio's media library. */
  still: async () => liveBridgeApi.mediaPut(await stillPicture(), 'pulpit.jpg'),

  /** Opens the Live Studio with these docks and waits until it has loaded; it never opens a camera. */
  async openLive({ docks, appearance = 'dark' }: { docks: LayoutTree; appearance?: StudioAppearance }) {
    localStorage.setItem(LEGACY_CAMERA_KEY, JSON.stringify({ camera: null, mirror: true }));
    localStorage.removeItem(HISTORY_KEY);
    writePrefs({ layout: buildLayout(docks, (id) => id), known: [...DOCK_IDS], locked: false, appearance });
    await liveApi.open(null);
    await askLive([]);
  },

  /** Closes the Live Studio, so the next shot opens a fresh one. */
  async closeLive() {
    await askLive([{ call: 'stage.close' }]);
    while ((await liveBridgeApi.state()) !== null) await sleep(100);
  },

  /**
   * Fills the run sheet: John 3:16, the word card of G26, a comparison, a quote of `workId` and a
   * slide of `deckId`. The quote is only queued, so no text of the work is read.
   */
  async runSheet(workId: number, deckId: string) {
    const lang = useSettings.getState().uiLang;
    const works = await api.listWorks();
    const { blocks } = await api.getWorkSection(workId);
    const entries: (RunItem | null)[] = [
      verseEntry('BSB', [43003016]),
      ...(await wordEntries('NT', 26, lang, (key) => translate(lang, key))),
      compareEntry(43003016, 43003016, ['BSB', 'KJV']),
      quoteEntry({ workId, blockId: blocks[0]!.id, title: '' }, works),
      { id: newId(), kind: 'slide', deckId, index: 0 },
    ];
    await sendToLive({ type: 'items', verb: 'queue', entries: entries.filter((e) => e !== null) });
    for (let i = 0; i < 50; i++) {
      if ((await liveBridgeApi.state())?.entries.length === entries.length) return;
      await sleep(100);
    }
    throw new Error('the run sheet did not arrive');
  },
};
