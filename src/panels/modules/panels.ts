/** Panels of the module system (registered in `src/panels/registry.tsx`). */
import type { PanelDef } from '../registry';
import { lazyPanel } from '../lazyPanel';
import { CommentaryPanel } from './CommentaryPanel';
import { DictionaryPanel } from './DictionaryPanel';
// Titles and menus need these texts before the lazy panels below are opened.
import './texts';
import '../mybooks/texts';

// Commentary and dictionary are part of the start bundle anyway (reader rail, lexicon); the
// module manager, book view and shelf load on first use.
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
