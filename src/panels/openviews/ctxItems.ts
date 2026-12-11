/**
 * Verse context menu submenu "Atlas, synopsis, topics" (V040 features 7–10): what the open data
 * package has on the verse — its places, synopsis section, Nave topics and OT quotation — each
 * opening its panel in the verse's link group. Loaded from the panel registry.
 */
import { contribute } from '../../app/contextmenu/registry';
import { showPassageIn } from '../../app/contextmenu/common';
import type { DynamicChild, Tr } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import type { LinkGroup } from '../../app/store';
import { openViewsApi, type StudyLinks } from '../../ipc/openviews';
import { passageOf } from '../work/refs';
import './texts';

/** Menu entries for the study links of a verse (pure, tested). */
export function studyChildren(links: StudyLinks, canon: number, group: LinkGroup, tr: Tr): DynamicChild[] {
  if (!links.available) return [{ label: tr('ov.missing'), enabled: false }];
  const p = passageOf(canon, canon);
  const count = (n: number) => (n > 0 ? ` (${n})` : '');
  return [
    { label: tr('ctx.verse.atlas') + count(links.placesTotal), enabled: links.placesTotal > 0, run: () => showPassageIn('atlas', group, p, { place: null, socinian: null }) },
    {
      label: tr('ctx.verse.synopsis'),
      enabled: links.sections.length > 0,
      run: () => showPassageIn('synopsis', group, p, { harmony: links.sections[0]?.harmony, section: links.sections[0]?.id ?? null }),
    },
    { label: tr('ctx.verse.topics') + count(links.topicsTotal), enabled: links.topicsTotal > 0, run: () => showPassageIn('topical', group, p, { query: '', topic: null }) },
    {
      label: tr('ctx.verse.quotes'),
      enabled: links.quotes.length > 0,
      run: () => showPassageIn('quotes', group, p, { quote: links.quotes[0]?.id ?? null }),
    },
  ];
}

contribute<'verse' | 'verses'>({
  id: 'verse.studyViews',
  kinds: ['verse', 'verses'],
  group: 'study',
  order: 90,
  label: 'ov.rail.title',
  children: async (t, tr) => {
    const canon = t.canonIds[0];
    if (canon == null) return [];
    try {
      return studyChildren(await openViewsApi.links(canon), canon, t.host?.group ?? 'A', tr);
    } catch {
      return [{ label: tr('ov.missing'), enabled: false }];
    }
  },
});
