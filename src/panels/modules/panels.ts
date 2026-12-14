/** Panels of the module system (registered in `src/panels/registry.tsx`). */
import type { PanelDef } from '../registry';
import { lazyPanel } from '../lazyPanel';
// Titles and menus need these texts before the lazy panels below are opened.
import './texts';
import '../mybooks/texts';

// Every module panel loads on first use; the reader rail and the lexicon use the small
// `RailCommentaries` and `DictEntries` modules, not these panels.
const CommentaryPanel = lazyPanel(() => import('./CommentaryPanel').then((m) => ({ default: m.CommentaryPanel })));
const DictionaryPanel = lazyPanel(() => import('./DictionaryPanel').then((m) => ({ default: m.DictionaryPanel })));
const ModulesPanel = lazyPanel(() => import('./ModulesPanel').then((m) => ({ default: m.ModulesPanel })));
const BookPanel = lazyPanel(() => import('./BookPanel').then((m) => ({ default: m.BookPanel })));
const MyBooksPanel = lazyPanel(() => import('../mybooks/MyBooksPanel').then((m) => ({ default: m.MyBooksPanel })));

export const MODULE_PANELS: PanelDef[] = [
  { id: 'modules', titleKey: 'panel.modules', component: ModulesPanel, icon: 'Package', linkable: false },
  { id: 'commentary', titleKey: 'panel.commentary', component: CommentaryPanel, icon: 'MessageSquareText', linkable: true },
  { id: 'dictionary', titleKey: 'panel.dictionary', component: DictionaryPanel, icon: 'BookA', linkable: true },
  { id: 'book', titleKey: 'panel.book', component: BookPanel, icon: 'BookMarked', linkable: true },
  { id: 'mybooks', titleKey: 'panel.mybooks', component: MyBooksPanel, icon: 'LibraryBig', linkable: false },
];
