/** Run-sheet icons of the studio-content kinds (package S3). */
import { BookMarked, Columns3, FileText, GalleryHorizontal, Hash, Image, ListTree, MessageSquareQuote, Presentation, Scale, UserRound, CalendarDays, Languages } from 'lucide-react';
import type { RunKind } from '../scene/model';

const ICONS: Record<Exclude<RunKind, 'verse' | 'quiz'>, typeof Hash> = {
  point: Hash,
  outline: ListTree,
  text: FileText,
  quote: MessageSquareQuote,
  word: Languages,
  compare: Columns3,
  person: UserRound,
  timeline: GalleryHorizontal,
  picture: Image,
  dossier: Scale,
  plan: CalendarDays,
  slide: Presentation,
};

export function ContentIcon({ kind }: { kind: Exclude<RunKind, 'verse' | 'quiz'> }) {
  const Icon = ICONS[kind] ?? BookMarked;
  return <Icon size={13} aria-hidden="true" />;
}
