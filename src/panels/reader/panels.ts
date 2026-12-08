/** Panels contributed by the reader area (registered in `src/panels/registry.tsx`). */
import type { PanelDef } from '../registry';
import { CrossrefsPanel } from '../crossrefs/CrossrefsPanel';
import { ComparePanel } from '../compare/ComparePanel';

export const READER_PANELS: PanelDef[] = [
  { id: 'crossrefs', titleKey: 'panel.crossrefs', component: CrossrefsPanel, icon: 'Link2', linkable: true },
  { id: 'compare', titleKey: 'panel.compare', component: ComparePanel, icon: 'Columns2', linkable: true },
];
