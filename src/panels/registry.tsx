/**
 * Panel-Register: jedes Werkzeug ist ein Panel mit Kennung, Titel und Komponente.
 * Neue Panels hier eintragen (eine Zeile) und ihre Komponente unter src/panels/<name>/ ablegen.
 */
import type { FunctionComponent } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import type { LinkGroup } from '../app/store';
import { HomePanel } from './home/HomePanel';
import { ReaderPanel } from './reader/ReaderPanel';
import { READER_PANELS } from './reader/panels';
import { LexiconPanel } from './lexicon/LexiconPanel';
import { SearchPanel } from './search/SearchPanel';
import { SharePanel } from './share/SharePanel';
import { LibraryPanel } from './library/LibraryPanel';
import { WorkPanel } from './work/WorkPanel';
import { GuidePanel } from './guide/GuidePanel';
import { ContextPanel } from './context/ContextPanel';
import { NotesPanel } from './notes/NotesPanel';
import { CollectionsPanel } from './collections/CollectionsPanel';
import { SlidesPanel } from './slides/SlidesPanel';
import { WordStudyPanel } from './wordstudy/WordStudyPanel';
import { PdfPanel } from './pdf/PdfPanel';
import { MODULE_PANELS } from './modules/panels';
import { StudyPanel } from './study/StudyPanel';
import { SermonPanel } from './sermon/SermonPanel';
import { EntityPanel } from './entity/EntityPanel';
import { ExplorePanel } from './explore/ExplorePanel';
import { AnswerPanel } from './answer/AnswerPanel';
import { ShortcutsPanel } from './shortcuts/ShortcutsPanel';
import { PlansPanel } from './plans/PlansPanel';
import { TopicsPanel } from './topics/TopicsPanel';
import { PersonsPanel } from './persons/PersonsPanel';

/** Gemeinsame Parameter aller Panels. */
export interface PanelParams {
  group?: LinkGroup | null;
  [key: string]: unknown;
}

export type PanelProps = IDockviewPanelProps<PanelParams>;

export interface PanelDef {
  id: string;
  /** i18n-Schlüssel des Titels. */
  titleKey: string;
  component: FunctionComponent<PanelProps>;
  /** Symbolname (lucide) für Seitenleiste und Befehlspalette. */
  icon: string;
  /** Kann einer Verknüpfungsgruppe folgen. */
  linkable: boolean;
}

export const PANELS: PanelDef[] = [
  { id: 'home', titleKey: 'panel.home', component: HomePanel, icon: 'House', linkable: false },
  { id: 'reader', titleKey: 'panel.reader', component: ReaderPanel, icon: 'BookOpen', linkable: true },
  { id: 'lexicon', titleKey: 'panel.lexicon', component: LexiconPanel, icon: 'Languages', linkable: true },
  { id: 'search', titleKey: 'panel.search', component: SearchPanel, icon: 'Search', linkable: true },
  { id: 'share', titleKey: 'panel.share', component: SharePanel, icon: 'Share2', linkable: false },
  { id: 'library', titleKey: 'panel.library', component: LibraryPanel, icon: 'Library', linkable: false },
  { id: 'work', titleKey: 'panel.work', component: WorkPanel, icon: 'BookText', linkable: true },
  { id: 'guide', titleKey: 'panel.guide', component: GuidePanel, icon: 'Compass', linkable: true },
  { id: 'context', titleKey: 'panel.context', component: ContextPanel, icon: 'PanelRight', linkable: true },
  { id: 'notes', titleKey: 'panel.notes', component: NotesPanel, icon: 'NotebookPen', linkable: true },
  { id: 'collections', titleKey: 'panel.collections', component: CollectionsPanel, icon: 'ListOrdered', linkable: true },
  ...READER_PANELS,
  { id: 'slides', titleKey: 'panel.slides', component: SlidesPanel, icon: 'Presentation', linkable: true },
  { id: 'wordstudy', titleKey: 'panel.wordstudy', component: WordStudyPanel, icon: 'ChartColumn', linkable: true },
  { id: 'pdf', titleKey: 'panel.pdf', component: PdfPanel, icon: 'FileText', linkable: true },
  ...MODULE_PANELS,
  { id: 'study', titleKey: 'panel.study', component: StudyPanel, icon: 'BookMarked', linkable: true },
  { id: 'sermon', titleKey: 'panel.sermon', component: SermonPanel, icon: 'Mic', linkable: true },
  { id: 'entity', titleKey: 'panel.entity', component: EntityPanel, icon: 'BookMarked', linkable: true },
  { id: 'explore', titleKey: 'panel.explore', component: ExplorePanel, icon: 'ChartScatter', linkable: true },
  { id: 'answer', titleKey: 'panel.answer', component: AnswerPanel, icon: 'MessageCircleQuestion', linkable: true },
  { id: 'shortcuts', titleKey: 'panel.shortcuts', component: ShortcutsPanel, icon: 'Keyboard', linkable: false },
  { id: 'plans', titleKey: 'panel.plans', component: PlansPanel, icon: 'CalendarCheck', linkable: false },
  { id: 'topics', titleKey: 'panel.topics', component: TopicsPanel, icon: 'Signpost', linkable: false },
  { id: 'persons', titleKey: 'panel.persons', component: PersonsPanel, icon: 'Users', linkable: false },
];

export function panelDef(id: string): PanelDef | undefined {
  return PANELS.find((p) => p.id === id);
}
