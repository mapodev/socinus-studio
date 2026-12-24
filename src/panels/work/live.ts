/**
 * Work quotes on air (docs/livestream/PLAN.md §13.2 item 7, package S6): "Show on stream" and "Add
 * to run sheet" in the paragraph menu of the work reader (`contribute` on `workBlock`, no edit of
 * `WorkPanel.tsx`). The entry holds the reference only, the whole block (`start`/`end` null, the
 * guard clamps it to 1,200 characters) and two labels for the run sheet; the Live Studio reads the
 * text through the guard (`live_quote`) when it is taken, and its first take is one export action.
 * Queueing costs nothing.
 */
import { contribute } from '../../app/contextmenu/registry';
import '../../app/contextmenu/hooks';
import type { WorkBlockTarget } from '../../app/contextmenu/types';
import { api, type WorkInfo } from '../../ipc/api';
import { sendEntries } from '../../live/content/OnAirButton';
import { newId, type RunQuote } from '../../live/scene/model';

/** The quote entry of a paragraph: reference and labels (author from the work list), never its text. */
export function quoteEntry(t: Pick<WorkBlockTarget, 'workId' | 'blockId' | 'title'>, works: readonly Pick<WorkInfo, 'id' | 'title' | 'author'>[]): RunQuote {
  const w = works.find((x) => x.id === t.workId);
  return { id: newId(), kind: 'quote', workId: t.workId, blockId: t.blockId, start: null, end: null, author: w?.author ?? '', work: w?.title || t.title };
}

const entries = async (t: WorkBlockTarget) => [quoteEntry(t, await api.listWorks().catch(() => []))];

contribute<'workBlock'>([
  { id: 'workBlock.live', kinds: ['workBlock'], group: 'present', order: 20, label: 'live.onAir.show', run: (t) => sendEntries(() => entries(t), 'show') },
  { id: 'workBlock.liveQueue', kinds: ['workBlock'], group: 'present', order: 21, label: 'live.onAir.queue', run: (t) => sendEntries(() => entries(t), 'queue') },
]);
