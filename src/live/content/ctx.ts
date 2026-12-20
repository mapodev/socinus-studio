/**
 * "Add to run sheet" next to "Show on stream" in the context menus of verses and search hits
 * (package S3): queues the verses as a run-sheet entry of the Live Studio, which opens if it is
 * closed and takes the entry when it has loaded. Only the edition and canon ids travel.
 */
import { addTexts, translate } from '../../app/i18n';
import { contribute } from '../../app/contextmenu/registry';
import '../../app/contextmenu/hooks';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { sendToLive, verseEntry } from './send';
import './sendTexts';

addTexts({
  de: { 'ctx.verse.liveQueue': 'Zum Ablaufplan hinzufügen', 'live.content.queued': 'Im Ablaufplan des Live-Studios' },
  en: { 'ctx.verse.liveQueue': 'Add to run sheet', 'live.content.queued': 'Added to the Live Studio’s run sheet' },
  pl: { 'ctx.verse.liveQueue': 'Dodaj do planu transmisji', 'live.content.queued': 'Dodano do planu Studia na żywo' },
});

/** Queues verses at the end of the Live Studio's run sheet (opening it when closed). */
export async function queueVerses(version: string, canonIds: readonly number[]): Promise<void> {
  if (canonIds.length === 0) return;
  await sendToLive({ type: 'items', verb: 'queue', entries: [verseEntry(version, canonIds)] }, true);
  useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, 'live.content.queued') });
}

contribute({
  id: 'verse.liveQueue',
  kinds: ['verse', 'verses'],
  group: 'present',
  order: 21,
  label: 'ctx.verse.liveQueue',
  run: (t) => queueVerses(t.version, t.canonIds),
});
contribute({
  id: 'searchHit.liveQueue',
  kinds: ['searchHit'],
  group: 'present',
  order: 21,
  label: 'ctx.verse.liveQueue',
  run: (t) => queueVerses(t.version, [t.canonId]),
});

// "Send to Live Studio" for note documents (package S4): headings, passages, quotes and dossiers
// of a note, the run sheet of a sermon. The builders load when it is chosen.
contribute<'note'>({
  id: 'note.live',
  kinds: ['note'],
  group: 'present',
  order: 20,
  label: 'live.send.toLive',
  run: async (t) => {
    await (await import('./sendDocs')).noteToLive(t.documentId);
  },
});
