/**
 * Verse context menu "Add to Prayer List…" (V030 F6): one entry per prayer list creates a request
 * titled with the reference and linked to the verse(s), then opens its editor in the prayer panel.
 * Without any list, a default list is created first.
 */
import { contribute } from '../../app/contextmenu/registry';
import type { VerseTarget } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { anchorLabel } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { prayerApi, type PrayerRef } from '../../ipc/prayer';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** The verses of a target as one Bible anchor (valid for every edition). */
export function verseRef(t: Pick<VerseTarget, 'canonIds'>): PrayerRef {
  return { type: 'bible', version: null, canonFrom: t.canonIds[0]!, canonTo: t.canonIds[t.canonIds.length - 1]! };
}

async function addTo(t: VerseTarget, listId: number | null): Promise<void> {
  const ref = verseRef(t);
  const id = listId ?? (await prayerApi.createList(tr('prayer.defaultList'))).id;
  const title = anchorLabel(ref, useSettings.getState().uiLang);
  const item = await prayerApi.createItem(id, { title, body: '', schedule: 'none', refs: [ref] });
  openPanel('prayer', { listId: id, mode: 'lists', editItem: item.id }, { reuse: true });
}

contribute<'verse' | 'verses'>({
  id: 'verse.prayer',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 35,
  label: 'ctx.verse.prayer',
  children: async (t) => {
    const lists = await prayerApi.lists().catch(() => []);
    if (lists.length === 0) return [{ label: tr('prayer.ctx.newIn', { name: tr('prayer.defaultList') }), run: () => addTo(t, null) }];
    return lists.map((l) => ({ label: tr('prayer.ctx.newIn', { name: l.name }), run: () => addTo(t, l.id) }));
  },
});
