/** Panels of the module system (registered in `src/panels/registry.tsx`). */
import type { PanelDef } from '../registry';
import { ModulesPanel } from './ModulesPanel';
import { CommentaryPanel } from './CommentaryPanel';
import { DictionaryPanel } from './DictionaryPanel';
import { BookPanel } from './BookPanel';

export const MODULE_PANELS: PanelDef[] = [
  { id: 'modules', titleKey: 'panel.modules', component: ModulesPanel, icon: 'Package', linkable: false },
  { id: 'commentary', titleKey: 'panel.commentary', component: CommentaryPanel, icon: 'MessageSquareText', linkable: true },
  { id: 'dictionary', titleKey: 'panel.dictionary', component: DictionaryPanel, icon: 'BookA', linkable: true },
  { id: 'book', titleKey: 'panel.book', component: BookPanel, icon: 'BookMarked', linkable: true },
];
