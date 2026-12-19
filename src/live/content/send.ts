/**
 * Workspace side of studio content on air (docs/livestream/PLAN.md §13.3, package S3): how a
 * panel puts something on the Live Studio's run sheet. Light on purpose (it is in the start chunk
 * through the context menu and the palette): the show model's cleaners and the bridge, nothing of
 * the Live Studio itself.
 *
 *     import { sendToLive, verseEntry } from '../../live/content/send';
 *     await sendToLive({ type: 'items', verb: 'queue', entries: [verseEntry('LUT1912', canonIds)] }, true);
 *
 * Entries are `RunItem`s of `scene/model.ts` (`id` from `newId()`, optional `group` and `notes`).
 * They are cleaned here with the show's own cleaners before they travel and again when the Live
 * Studio takes them. Protected work text never goes into an entry: a quote holds its reference
 * (`workId`, `blockId`, `start`, `end`) and the labels `author` and `work`.
 */
import { liveBridgeApi, type LiveControl, type LiveEntryEnvelope, type LiveSent, type LiveVerb } from '../../ipc/api';
import { cleanRunItem, newId, type RunItem, type RunVerse } from '../scene/model';

/** Most verses one entry carries (as "Show on stream" sends). */
export const MAX_ENTRY_VERSES = 200;

/**
 * Sends a message to the Live Studio (`open`: opens it when it is closed; it takes the message when
 * it has loaded). Entries are cleaned first; entries nothing could repair are left out.
 */
export function sendToLive(message: { type: 'items'; verb: LiveVerb; entries: RunItem[] } | { type: 'control'; action: LiveControl }, open = false): Promise<LiveSent> {
  if (message.type === 'control') return liveBridgeApi.send(message, open);
  const entries = message.entries.map((e) => cleanRunItem(e)).filter((e): e is RunItem => e !== null);
  // Entries are plain JSON objects; the envelope type only asks for `id` and `kind`.
  return liveBridgeApi.send({ type: 'items', verb: message.verb, entries: entries as unknown as LiveEntryEnvelope[] }, open);
}

/** Canon ids as the run sheet's pairs: each run of consecutive verses of one chapter is one pair. */
export function canonIdPairs(canonIds: readonly number[]): [number, number][] {
  const ids = [...new Set(canonIds.filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b).slice(0, MAX_ENTRY_VERSES);
  const out: [number, number][] = [];
  for (const id of ids) {
    const last = out.at(-1);
    if (last && id === last[1] + 1 && Math.floor(id / 1000) === Math.floor(last[1] / 1000)) last[1] = id;
    else out.push([id, id]);
  }
  return out;
}

/** A verse entry of an edition's canon ids (the Live Studio reads the text itself). */
export function verseEntry(edition: string, canonIds: readonly number[], extra: Pick<RunVerse, 'group' | 'notes'> = {}): RunVerse {
  return { id: newId(), kind: 'verse', ranges: canonIdPairs(canonIds), edition, ...extra };
}
