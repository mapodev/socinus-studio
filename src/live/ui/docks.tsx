/**
 * The dock list of the Live Studio (1.0.0 package P, `docs/livestream/STUDIO.md` "Docks"): what each
 * dock of `layout.ts` shows, its icon and its styling context. Panels mount here, one entry each
 * (PLAN §13.6: "once P has landed, panels mount through P's dock list"); the dock's place in the
 * presets and its neighbours go into `layout.ts`. Every body stays mounted while the window is
 * open, whether its dock is open, closed or behind another tab (`StudioLayout.tsx`), because
 * several of them run things for the broadcast (hotkeys, mixer, cameras, run sheet, polls).
 */
import type { ComponentType } from 'react';
import {
  Activity,
  ArrowRightLeft,
  AudioLines,
  Blend,
  BookOpen,
  Camera,
  CirclePlay,
  Clapperboard,
  Disc,
  Keyboard,
  Layers,
  LayoutTemplate,
  Library,
  MonitorPlay,
  Presentation,
  Ratio,
  ScreenShare,
  Send,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import type { DockId } from '../layout';
import { EditorToolbar } from './CanvasEditor';
import { ContentPanel } from './ContentPanel';
import { ControlsPanel } from './ControlsPanel';
import { DestinationPanel } from './DestinationPanel';
import { DevicesPanel } from './DevicesPanel';
import { FiltersPanel } from './FiltersPanel';
import { FormatsPanel } from './FormatsPanel';
import { HotkeysPanel } from './HotkeysPanel';
import { LayersPanel } from './LayersPanel';
import { LibraryPanel } from './LibraryPanel';
import { MixerPanel } from './MixerPanel';
import { PresenterPanel } from './PresenterPanel';
import { PreviewPanel } from './PreviewPanel';
import { RecordPanel } from './RecordPanel';
import { ScenesPanel } from './ScenesPanel';
import { ScreenProbePanel } from './ScreenProbePanel';
import { SourcesPanel } from './SourcesPanel';
import { StatsPanel } from './StatsPanel';
import { HealthLine, MessageLine } from './StatusPanel';
import { TemplatesPanel } from './TemplatesPanel';
import { HaltedOutputs, TransitionPanel } from './TransitionPanel';
import { VersePanel } from './VersePanel';

/**
 * Styling context of a body (the panels' CSS was written for one of the window's former areas):
 * `side` for the sections of the former side column (`.live-side`), `dock` for the panels of the
 * former row under the preview (`.live-dock`), `program` for the preview.
 */
export type DockKind = 'program' | 'side' | 'dock';

export interface DockBody {
  Body: ComponentType;
  kind: DockKind;
  icon: LucideIcon;
  /** Text key of the dock's name (its tab and the "Docks" list); mostly the panel's own title. */
  titleKey: string;
}

/** The preview and program views with the editor's toolbar above and the status lines below. */
function ProgramDock() {
  return (
    <div className="live-programdock">
      <EditorToolbar />
      <div className="live-stage">
        <PreviewPanel />
      </div>
      <div className="live-programdock-status">
        <HealthLine />
        <MessageLine />
        <HaltedOutputs />
      </div>
    </div>
  );
}

export const DOCK_BODIES: Readonly<Record<DockId, DockBody>> = {
  program: { Body: ProgramDock, kind: 'program', icon: MonitorPlay, titleKey: 'live.dock.program' },
  scenes: { Body: ScenesPanel, kind: 'dock', icon: Clapperboard, titleKey: 'live.scenes.title' },
  layers: { Body: LayersPanel, kind: 'dock', icon: Layers, titleKey: 'live.layers.title' },
  sources: { Body: SourcesPanel, kind: 'dock', icon: SlidersHorizontal, titleKey: 'live.sources.title' },
  filters: { Body: FiltersPanel, kind: 'dock', icon: Blend, titleKey: 'live.filters.title' },
  mixer: { Body: MixerPanel, kind: 'dock', icon: AudioLines, titleKey: 'live.mixer.title' },
  transitions: { Body: TransitionPanel, kind: 'dock', icon: ArrowRightLeft, titleKey: 'live.studio.title' },
  controls: { Body: ControlsPanel, kind: 'side', icon: CirclePlay, titleKey: 'live.controls.title' },
  stats: { Body: StatsPanel, kind: 'side', icon: Activity, titleKey: 'live.stats.title' },
  verses: { Body: VersePanel, kind: 'side', icon: BookOpen, titleKey: 'live.dock.verses' },
  content: { Body: ContentPanel, kind: 'side', icon: Sparkles, titleKey: 'live.content.title' },
  presenter: { Body: PresenterPanel, kind: 'side', icon: Presentation, titleKey: 'live.presenter.title' },
  devices: { Body: DevicesPanel, kind: 'side', icon: Camera, titleKey: 'live.cameras.title' },
  formats: { Body: FormatsPanel, kind: 'side', icon: Ratio, titleKey: 'live.formats.title' },
  destinations: { Body: DestinationPanel, kind: 'side', icon: Send, titleKey: 'live.dest.title' },
  recording: { Body: RecordPanel, kind: 'side', icon: Disc, titleKey: 'live.record.title' },
  library: { Body: LibraryPanel, kind: 'side', icon: Library, titleKey: 'live.dock.library' },
  templates: { Body: TemplatesPanel, kind: 'side', icon: LayoutTemplate, titleKey: 'live.templates.title' },
  hotkeys: { Body: HotkeysPanel, kind: 'side', icon: Keyboard, titleKey: 'live.hotkeys.title' },
  screen: { Body: ScreenProbePanel, kind: 'side', icon: ScreenShare, titleKey: 'live.screen.title' },
};
