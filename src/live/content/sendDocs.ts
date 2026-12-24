/**
 * Sending documents to the Live Studio's run sheet (package S4, workspace side): a sermon's run
 * sheet, a note document, a book-builder project and a passage of a personal book (O10). Each
 * builds its entries with the pure builders of `from/`, queues them (`sendToLive`, verb `queue`,
 * opening the Live Studio when it is closed) and says how many went. Sending a document again
 * replaces its entries in place (same `group.docId`). Loaded on demand by the buttons and menus.
 */
import { plural, translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { api, userApi, type DocJson } from '../../ipc/api';
import { bookApi } from '../../ipc/bookbuilder';
import { parseSermon, type SermonDoc } from '../../panels/sermon/model';
import { buildRunSheet, type RunSheet } from '../../panels/sermon/runsheet';
import type { LiveVerb } from '../../ipc/api';
import type { RunItem } from '../scene/model';
import { bookEntries, PERSONAL_PASSAGE_CHARS, personalPassageEntry, type PersonalPassage } from './from/book';
import { confirmStep } from '../../app/confirm';
import type { Deck } from '../../panels/slides/deck';
import { bookDocId, noteDocId } from './from/ids';
import { deckEntries } from './from/slides';
import { noteEntries } from './from/note';
import { sermonEntries } from './from/sermon';
import { sendToLive } from './send';
import './sendTexts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const notice = (text: string, error = false) => useUi.getState().showNotice({ text, error });
const defaultEdition = (own?: string | null) => own || useSettings.getState().defaultVersion || 'LUT1912';

/** Queues entries and says so; an empty list says there was nothing to send. */
async function queue(entries: RunItem[], hint?: string): Promise<number> {
  if (entries.length === 0) {
    notice(tr('live.send.nothing'), true);
    return 0;
  }
  await sendToLive({ type: 'items', verb: 'queue', entries }, true);
  const n = entries.length;
  notice([tr(plural('live.send.sent', n, useSettings.getState().uiLang), { n }), hint ? tr(hint) : ''].filter(Boolean).join(' '));
  return n;
}

/**
 * A sermon's run sheet. Without a saved one it is built from the outline for this send; its cues
 * then have ids the prompter does not know, so the notice says to build the run sheet for "Follow".
 */
export function sermonToLive(doc: SermonDoc, sheet: RunSheet | null | undefined, docId: number, title: string): Promise<number> {
  const uiLang = useSettings.getState().uiLang;
  const run = sheet ?? buildRunSheet(doc, doc.wpm ?? 130, new Map(), uiLang);
  return queue(sermonEntries(doc, run, { docId, title, edition: defaultEdition(doc.version), t: (k) => tr(k) }), sheet ? undefined : 'live.send.noRunSheet');
}

/** A note document (a sermon document sends its run sheet). */
export async function noteToLive(documentId: number): Promise<number> {
  const d = await userApi.getDocument(documentId);
  const sermon = d.kind === 'sermon' ? parseSermon(d.doc) : null;
  if (sermon) return sermonToLive(sermon, sermon.runSheet, d.id, d.title);
  if (d.kind !== 'note') {
    notice(tr('live.send.nothing'), true);
    return 0;
  }
  const uiLang = useSettings.getState().uiLang;
  const works = await api.listWorks().catch(() => []);
  return queue(noteEntries(d.doc as DocJson, { docId: noteDocId(d.id), title: d.title, edition: defaultEdition(), works, lang: uiLang }));
}

/**
 * "Send deck to run sheet" (package S5): one `slide` entry per slide. The Live Studio reads the
 * saved deck, so a deck with unsaved changes (or never saved) is saved first, when the user agrees.
 */
export async function deckToLive(slides: { get: () => { deck: Deck; dirty: boolean }; save: () => Promise<void>; savedIds: () => Promise<readonly string[]> }): Promise<number> {
  const { deck, dirty } = slides.get();
  if (deck.slides.length === 0) {
    notice(tr('live.send.emptyDeck'), true);
    return 0;
  }
  const saved = (await slides.savedIds()).includes(deck.id);
  if (dirty || !saved) {
    if (!(await confirmStep(tr('live.send.saveDeck'), tr('live.send.saveAndSend')))) return 0;
    await slides.save();
    const after = slides.get();
    // Edited while saving, or another deck opened: the saved state is not what the user sees.
    if (after.deck.id !== deck.id || after.dirty) {
      notice(tr('live.send.deckChanged'), true);
      return 0;
    }
  }
  return queue(deckEntries(slides.get().deck));
}

/** A book-builder project. */
export async function bookToLive(projectId: number, title: string): Promise<number> {
  const [blocks, works] = await Promise.all([bookApi.blocks(projectId), api.listWorks().catch(() => [])]);
  const uiLang = useSettings.getState().uiLang;
  return queue(bookEntries(blocks.map((b) => b.data), { docId: bookDocId(projectId), title, edition: defaultEdition(), works, lang: uiLang }));
}

export const RIGHTS_HINT_KEY = 'sozzini.live.bookRightsHint';

/**
 * A passage of a personal book as a text card (O10): `show` puts it on air at once, `queue` adds
 * it to the run sheet. The first time, a hint says the user is responsible for the rights.
 */
export async function passageToLive(p: PersonalPassage, verb: Extract<LiveVerb, 'show' | 'queue'>): Promise<boolean> {
  const made = personalPassageEntry(p);
  if (!made) return false;
  await sendToLive({ type: 'items', verb, entries: [made.entry] }, true);
  let first = false;
  try {
    first = localStorage.getItem(RIGHTS_HINT_KEY) !== '1';
    localStorage.setItem(RIGHTS_HINT_KEY, '1');
  } catch {
    // Storage blocked: the hint shows again next time.
  }
  const parts = [tr(verb === 'show' ? 'live.send.passageShown' : 'live.send.passageQueued')];
  if (made.cut) parts.push(tr('live.send.passageCut', { n: PERSONAL_PASSAGE_CHARS }));
  if (first) parts.push(tr('live.send.rights'));
  notice(parts.join(' '));
  return true;
}
