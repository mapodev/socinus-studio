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
import { MODULE_PANELS } from './modules/panels';
// Texts of the lazy panels stay in the start bundle: titles, menus and the palette need them before
// a panel is opened (and the backup dialog of the app menu uses the notes texts).
import './answer/texts';
import './echoes/texts';
import './collections/texts';
import './topics/texts';
import './topics/ctxItems'; // own topic paths (A7): texts + "Add to Topic Path…" context-menu items
import '../app/crosslinks/ctxItems'; // own cross references and chains (A1): texts + "Link to…" / "Add to chain" items
import './context/texts';
import './timeline/texts';
import './entity/texts';
import './explore/texts';
import './library/texts';
import './notes/texts';
import './pdf/texts';
import './persons/texts';
import './plans/texts';
import './search/texts';
import './sermon/texts';
import './prompter/texts'; // run sheet + teleprompter (A5): panel title, cue kinds
import './share/texts';
import './slides/texts';
import './study/texts';
import './wordstudy/texts';
import './dossier/texts';
import './drill/texts';
import './rebuttal/texts';
import './textcrit/texts';
import './refaudit/texts';
import './bookmarks/ctxItems'; // texts + "Add Bookmark to" context-menu items
import './prayer/ctxItems'; // texts + verse menu "Add to Prayer List…"
import './preachinglog/texts'; // preaching log + session log (N20, A4): panel title, undo labels
import './quiz/texts'; // Bible quiz (N25/A9): panel title, undo labels
import './progress/texts'; // reading progress and coverage map (A2): panel title, undo labels
import './highlights/texts';
import './wordlist/texts';
import './trainer/texts'; // vocabulary and parsing trainer (N13): panel title, undo labels
import './instant/texts'; // Instant Details panel + corresponding-word highlighting (V040)
import './history/texts';
import './memory/ctxItems'; // memory verses: texts + verse context menu item
import './bookbuilder/ctxItems'; // texts + menu "Add to Book…" (V030 F17)
import './log/texts'; // Log panel, report hint, panel error notice (V031 P1/P2)
import './openviews/ctxItems'; // atlas, synopsis, topics, OT quotes: texts + verse context menu (V040 F7–F10)
import '../app/audio/texts'; // audiobooks (AB3): panel title, playback actions, palette hints
import './onair/register'; // "On air" dock (S9): panel title + drags of studio content to the Live Studio

import { lazyPanel } from './lazyPanel';

const SearchPanel = lazyPanel(() => import('./search/SearchPanel').then((m) => ({ default: m.SearchPanel })));
const SharePanel = lazyPanel(() => import('./share/SharePanel').then((m) => ({ default: m.SharePanel })));
const LibraryPanel = lazyPanel(() => import('./library/LibraryPanel').then((m) => ({ default: m.LibraryPanel })));
const WorkPanel = lazyPanel(() => import('./work/WorkPanel').then((m) => ({ default: m.WorkPanel })));
const GuidePanel = lazyPanel(() => import('./guide/GuidePanel').then((m) => ({ default: m.GuidePanel })));
const ContextPanel = lazyPanel(() => import('./context/ContextPanel').then((m) => ({ default: m.ContextPanel })));
const NotesPanel = lazyPanel(() => import('./notes/NotesPanel').then((m) => ({ default: m.NotesPanel })));
const SlidesPanel = lazyPanel(() => import('./slides/SlidesPanel').then((m) => ({ default: m.SlidesPanel })));
const WordStudyPanel = lazyPanel(() => import('./wordstudy/WordStudyPanel').then((m) => ({ default: m.WordStudyPanel })));
const PdfPanel = lazyPanel(() => import('./pdf/PdfPanel').then((m) => ({ default: m.PdfPanel })));
const StudyPanel = lazyPanel(() => import('./study/StudyPanel').then((m) => ({ default: m.StudyPanel })));
const SermonPanel = lazyPanel(() => import('./sermon/SermonPanel').then((m) => ({ default: m.SermonPanel })));
const EntityPanel = lazyPanel(() => import('./entity/EntityPanel').then((m) => ({ default: m.EntityPanel })));
const ExplorePanel = lazyPanel(() => import('./explore/ExplorePanel').then((m) => ({ default: m.ExplorePanel })));
const AnswerPanel = lazyPanel(() => import('./answer/AnswerPanel').then((m) => ({ default: m.AnswerPanel })));
const EchoesPanel = lazyPanel(() => import('./echoes/EchoesPanel').then((m) => ({ default: m.EchoesPanel })));
const CollectionsPanel = lazyPanel(() => import('./collections/CollectionsPanel').then((m) => ({ default: m.CollectionsPanel })));
const TopicsPanel = lazyPanel(() => import('./topics/TopicsPanel').then((m) => ({ default: m.TopicsPanel })));
const ShortcutsPanel = lazyPanel(() => import('./shortcuts/ShortcutsPanel').then((m) => ({ default: m.ShortcutsPanel })));
const PlansPanel = lazyPanel(() => import('./plans/PlansPanel').then((m) => ({ default: m.PlansPanel })));
const PersonsPanel = lazyPanel(() => import('./persons/PersonsPanel').then((m) => ({ default: m.PersonsPanel })));
const DossierPanel = lazyPanel(() => import('./dossier/DossierPanel').then((m) => ({ default: m.DossierPanel })));
const DrillPanel = lazyPanel(() => import('./drill/DrillPanel').then((m) => ({ default: m.DrillPanel })));
const RebuttalPanel = lazyPanel(() => import('./rebuttal/RebuttalPanel').then((m) => ({ default: m.RebuttalPanel })));
const WitnessPanel = lazyPanel(() => import('./textcrit/WitnessPanel').then((m) => ({ default: m.WitnessPanel })));
const TimelinePanel = lazyPanel(() => import('./timeline/TimelinePanel').then((m) => ({ default: m.TimelinePanel })));
const ConstructionPanel = lazyPanel(() => import('./textcrit/ConstructionPanel').then((m) => ({ default: m.ConstructionPanel })));
const RefAuditPanel = lazyPanel(() => import('./refaudit/RefAuditPanel').then((m) => ({ default: m.RefAuditPanel })));
const BookmarksPanel = lazyPanel(() => import('./bookmarks/BookmarksPanel').then((m) => ({ default: m.BookmarksPanel })));
const PrayerPanel = lazyPanel(() => import('./prayer/PrayerPanel').then((m) => ({ default: m.PrayerPanel })));
const PrompterPanel = lazyPanel(() => import('./prompter/PrompterPanel').then((m) => ({ default: m.PrompterPanel })));
const PreachingLogPanel = lazyPanel(() => import('./preachinglog/PreachingLogPanel').then((m) => ({ default: m.PreachingLogPanel })));
const TrainerPanel = lazyPanel(() => import('./trainer/TrainerPanel').then((m) => ({ default: m.TrainerPanel })));
const QuizPanel = lazyPanel(() => import('./quiz/QuizPanel').then((m) => ({ default: m.QuizPanel })));
const ProgressPanel = lazyPanel(() => import('./progress/ProgressPanel').then((m) => ({ default: m.ProgressPanel })));
const WordListPanel = lazyPanel(() => import('./wordlist/WordListPanel').then((m) => ({ default: m.WordListPanel })));
const InstantPanel = lazyPanel(() => import('./instant/InstantPanel').then((m) => ({ default: m.InstantPanel })));
const HighlightsPanel = lazyPanel(() => import('./highlights/HighlightsPanel').then((m) => ({ default: m.HighlightsPanel })));
const HistoryPanel = lazyPanel(() => import('./history/HistoryPanel').then((m) => ({ default: m.HistoryPanel })));
const MemoryPanel = lazyPanel(() => import('./memory/MemoryPanel').then((m) => ({ default: m.MemoryPanel })));
const BookBuilderPanel = lazyPanel(() => import('./bookbuilder/BookBuilderPanel').then((m) => ({ default: m.BookBuilderPanel })));
const LogPanel = lazyPanel(() => import('./log/LogPanel').then((m) => ({ default: m.LogPanel })));
const AtlasPanel = lazyPanel(() => import('./atlas/AtlasPanel').then((m) => ({ default: m.AtlasPanel })));
const SynopsisPanel = lazyPanel(() => import('./synopsis/SynopsisPanel').then((m) => ({ default: m.SynopsisPanel })));
const TopicalPanel = lazyPanel(() => import('./topical/TopicalPanel').then((m) => ({ default: m.TopicalPanel })));
const QuotesPanel = lazyPanel(() => import('./quotes/QuotesPanel').then((m) => ({ default: m.QuotesPanel })));
const AudiobooksPanel = lazyPanel(() => import('./audiobooks/AudiobooksPanel').then((m) => ({ default: m.AudiobooksPanel })));
const OnAirPanel = lazyPanel(() => import('./onair/OnAirPanel').then((m) => ({ default: m.OnAirPanel })));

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
  { id: 'wordlist', titleKey: 'panel.wordlist', component: WordListPanel, icon: 'BookA', linkable: true },
  { id: 'trainer', titleKey: 'panel.trainer', component: TrainerPanel, icon: 'Layers', linkable: false },
  { id: 'instant', titleKey: 'panel.instant', component: InstantPanel, icon: 'ScanSearch', linkable: true },
  { id: 'pdf', titleKey: 'panel.pdf', component: PdfPanel, icon: 'FileText', linkable: true },
  ...MODULE_PANELS,
  { id: 'study', titleKey: 'panel.study', component: StudyPanel, icon: 'BookMarked', linkable: true },
  { id: 'sermon', titleKey: 'panel.sermon', component: SermonPanel, icon: 'Mic', linkable: true },
  { id: 'prompter', titleKey: 'panel.prompter', component: PrompterPanel, icon: 'MonitorPlay', linkable: false },
  { id: 'entity', titleKey: 'panel.entity', component: EntityPanel, icon: 'BookMarked', linkable: true },
  { id: 'explore', titleKey: 'panel.explore', component: ExplorePanel, icon: 'ChartScatter', linkable: true },
  { id: 'answer', titleKey: 'panel.answer', component: AnswerPanel, icon: 'MessageCircleQuestion', linkable: true },
  { id: 'echoes', titleKey: 'panel.echoes', component: EchoesPanel, icon: 'Waves', linkable: true },
  { id: 'shortcuts', titleKey: 'panel.shortcuts', component: ShortcutsPanel, icon: 'Keyboard', linkable: false },
  { id: 'plans', titleKey: 'panel.plans', component: PlansPanel, icon: 'CalendarCheck', linkable: false },
  { id: 'topics', titleKey: 'panel.topics', component: TopicsPanel, icon: 'Signpost', linkable: false },
  { id: 'persons', titleKey: 'panel.persons', component: PersonsPanel, icon: 'Users', linkable: false },
  { id: 'dossier', titleKey: 'panel.dossier', component: DossierPanel, icon: 'Scale', linkable: false },
  { id: 'drill', titleKey: 'panel.drill', component: DrillPanel, icon: 'GraduationCap', linkable: false },
  { id: 'rebuttal', titleKey: 'panel.rebuttal', component: RebuttalPanel, icon: 'ScrollText', linkable: false },
  { id: 'witnesses', titleKey: 'panel.witnesses', component: WitnessPanel, icon: 'ScrollText', linkable: true },
  { id: 'timeline', titleKey: 'panel.timeline', component: TimelinePanel, icon: 'Milestone', linkable: true },
  { id: 'constructions', titleKey: 'panel.constructions', component: ConstructionPanel, icon: 'Waypoints', linkable: true },
  { id: 'refaudit', titleKey: 'panel.refaudit', component: RefAuditPanel, icon: 'FileSearch', linkable: true },
  { id: 'bookmarks', titleKey: 'panel.bookmarks', component: BookmarksPanel, icon: 'Bookmark', linkable: true },
  { id: 'prayer', titleKey: 'panel.prayer', component: PrayerPanel, icon: 'HandHeart', linkable: true },
  { id: 'preachinglog', titleKey: 'panel.preachinglog', component: PreachingLogPanel, icon: 'NotebookTabs', linkable: false },
  { id: 'quiz', titleKey: 'panel.quiz', component: QuizPanel, icon: 'Trophy', linkable: false },
  { id: 'progress', titleKey: 'panel.progress', component: ProgressPanel, icon: 'ChartNoAxesColumn', linkable: false },
  { id: 'highlights', titleKey: 'panel.highlights', component: HighlightsPanel, icon: 'Highlighter', linkable: true },
  { id: 'history', titleKey: 'panel.history', component: HistoryPanel, icon: 'History', linkable: false },
  { id: 'memory', titleKey: 'panel.memory', component: MemoryPanel, icon: 'Brain', linkable: false },
  { id: 'bookbuilder', titleKey: 'panel.bookbuilder', component: BookBuilderPanel, icon: 'BookPlus', linkable: false },
  { id: 'log', titleKey: 'panel.log', component: LogPanel, icon: 'Logs', linkable: false },
  { id: 'atlas', titleKey: 'panel.atlas', component: AtlasPanel, icon: 'MapPin', linkable: true },
  { id: 'synopsis', titleKey: 'panel.synopsis', component: SynopsisPanel, icon: 'Columns3', linkable: true },
  { id: 'topical', titleKey: 'panel.topical', component: TopicalPanel, icon: 'Tags', linkable: true },
  { id: 'quotes', titleKey: 'panel.quotes', component: QuotesPanel, icon: 'Quote', linkable: true },
  { id: 'audiobooks', titleKey: 'panel.audiobooks', component: AudiobooksPanel, icon: 'Headphones', linkable: false },
  { id: 'onair', titleKey: 'panel.onair', component: OnAirPanel, icon: 'RadioTower', linkable: false },
];

export function panelDef(id: string): PanelDef | undefined {
  return PANELS.find((p) => p.id === id);
}
