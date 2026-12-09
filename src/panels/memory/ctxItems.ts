/**
 * Verse context menu item "Memorize" (V030-PLAN F5): adds the verse(s) in the reader's edition to
 * the memory verses (no deck). Loaded from the panel registry, so it is there before the panel opens.
 */
import { contribute } from '../../app/contextmenu/registry';
import { refText } from '../../app/contextmenu/common';
import type { VerseTarget } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { memoryApi } from '../../ipc/memory';
import { dayNumber } from '../plans/plans';
import './texts';

/** `memory_add` returns an existing verse unchanged; created before this long ago = not new. */
export const ALREADY_MS = 5_000;

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** One chapter, at most 30 verses (the bounds of `user::memory`). */
export function memorizable(t: Pick<VerseTarget, 'canonIds'>): boolean {
  const from = t.canonIds[0];
  const to = t.canonIds[t.canonIds.length - 1];
  return from != null && to != null && Math.floor(from / 1000) === Math.floor(to / 1000) && to - from < 30;
}

contribute<'verse' | 'verses'>({
  id: 'verse.memorize',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 45,
  label: 'ctx.verse.memorize',
  visible: memorizable,
  run: async (t) => {
    const canonFrom = t.canonIds[0]!;
    const canonTo = t.canonIds[t.canonIds.length - 1]!;
    try {
      const v = await memoryApi.add({ type: 'bible', canonFrom, canonTo }, t.version, '', dayNumber(new Date()));
      // A passage already in the deck comes back unchanged, with its old creation time.
      const already = v.createdAt < Date.now() - ALREADY_MS;
      t.host?.message(tr(already ? 'memory.already' : 'memory.added', { ref: refText(canonFrom, canonTo) }));
    } catch (e) {
      t.host?.message(errorText(e, tr), true);
    }
  },
});
