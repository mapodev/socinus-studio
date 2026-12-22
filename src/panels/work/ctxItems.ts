/**
 * Context-menu contributions of the work reader. Work text is protected: the only copy entries are
 * those of the citations pack, which load the quote through the guard (`workQuotable`).
 */
import { contribute } from '../../app/contextmenu/registry';
import '../../app/contextmenu/hooks';
import { getDockApi, openPanel } from '../../app/workspaceApi';
import { movePanelToNewWindow } from '../../app/windows/workspace';
import { workQuotable } from '../../app/cite/copy';
import { citeChildren, copyAs } from '../../app/contextmenu/citeItems';
import { copyLink } from '../../app/deeplinks';
import { openBlockEchoes } from '../echoes/open';
import './live'; // "Show on stream" / "Add to run sheet" for a paragraph (Live package S6)

const openNew = (workId: number, blockId: number, window: boolean) => {
  openPanel('work', { workId, blockId, sectionId: null, nav: Date.now() });
  if (window) void movePanelToNewWindow(getDockApi()?.activePanel);
};

contribute<'workBlock'>([
  { id: 'workBlock.info', kinds: ['workBlock'], group: 'info', label: (t) => t.title },
  {
    id: 'workBlock.cite',
    kinds: ['workBlock'],
    group: 'copy',
    order: 10,
    label: 'ctx.work.cite',
    // Through the guard (`citeApi.workQuote`), loaded only when chosen.
    run: async (t) => t.message?.(await copyAs(() => workQuotable(t.workId, t.blockId), 'cited')),
  },
  { id: 'workBlock.citeAs', kinds: ['workBlock'], group: 'copy', order: 20, label: 'cite.copyAs', children: (t) => citeChildren(() => workQuotable(t.workId, t.blockId), t.message) },
  {
    id: 'workBlock.copyLink',
    kinds: ['workBlock'],
    group: 'copy',
    order: 30,
    visible: (t) => !!t.slug,
    label: 'ctx.verse.copyLink',
    run: (t) => copyLink({ kind: 'work', slug: t.slug!, lang: t.lang, block: t.blockId }),
  },
  { id: 'workBlock.report', kinds: ['workBlock'], group: 'more', order: 10, visible: (t) => t.report != null, label: 'ctx.work.report', run: (t) => t.report!() },
  { id: 'workBlock.mark', kinds: ['workBlock'], group: 'mark', order: 10, visible: (t) => t.mark != null, label: 'ctx.verse.highlight', run: (t) => t.mark!() },
  // Echoes in the library (FEATURES B21b): similar paragraphs of other authors' works.
  { id: 'workBlock.echoes', kinds: ['workBlock'], group: 'open', order: 5, label: 'ctx.work.echoes', run: (t) => openBlockEchoes(t.workId, t.blockId) },
  { id: 'workBlock.openPanel', kinds: ['workBlock'], group: 'open', order: 10, label: 'ctx.work.openPanel', run: (t) => openNew(t.workId, t.blockId, false) },
  { id: 'workBlock.openWindow', kinds: ['workBlock'], group: 'open', order: 20, label: 'ctx.verse.openWindow', run: (t) => openNew(t.workId, t.blockId, true) },
]);
