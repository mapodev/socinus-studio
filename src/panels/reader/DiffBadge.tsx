/**
 * The marking's word on one parallel column or split pane (CW1b, `diffMarks.ts`): "base", the number of
 * differing words, "not marked" with its note, or that the base is hidden; and the button that opens
 * the column's "Mark differences against …" menu.
 */
import { Diff } from 'lucide-react';
import { useT } from '../../app/i18n';
import type { DiffStatus } from './diffMarks';

export function DiffBadge({ status, base, code }: { status: DiffStatus | null | undefined; base: string; code: string }) {
  const t = useT();
  if (!status) return null;
  let label: string;
  let title: string;
  switch (status.kind) {
    case 'base':
      label = t('reader.diff.base');
      title = t('reader.diff.baseTitle', { base });
      break;
    case 'word':
    case 'lemma':
      label = `≠ ${status.count}`;
      title = `${t('reader.diff.countTitle', { n: status.count, base })} ${t(status.kind === 'word' ? 'reader.diff.wordHint' : 'reader.diff.lemmaHint', { base })}`;
      break;
    case 'none':
      label = t('reader.diff.none');
      title = t('reader.diff.noneNote', { code, base });
      break;
    case 'absent':
      label = t('reader.diff.absent');
      title = t('reader.diff.absentNote', { base });
      break;
    default:
      label = t('reader.diff.none');
      title = t('reader.diff.unsupported');
  }
  return (
    <span className={`rd-diff-badge ${status.kind}`} title={title} aria-label={title} role="note">
      {label}
    </span>
  );
}

/** The notes of the unmarked columns in one line (parallel mode: across all columns). */
export function DiffNote({ statuses, base }: { statuses: ReadonlyMap<string, DiffStatus | null>; base: string }) {
  const t = useT();
  const none = [...statuses].filter(([, s]) => s?.kind === 'none').map(([code]) => t('reader.diff.noneNote', { code, base }));
  const absent = [...statuses.values()].some((s) => s?.kind === 'absent') ? [t('reader.diff.absentNote', { base })] : [];
  const unsupported = [...statuses.values()].some((s) => s?.kind === 'unsupported') ? [t('reader.diff.unsupported')] : [];
  const notes = [...absent, ...unsupported, ...none];
  if (notes.length === 0) return null;
  return (
    <p className="rd-diff-note" role="status">
      {notes.join(' ')}
    </p>
  );
}

export function DiffMenuButton({ onOpen }: { onOpen: (el: HTMLElement) => void }) {
  const t = useT();
  return (
    <button type="button" className="icon-btn rd-diff-btn" aria-haspopup="menu" aria-label={t('reader.diff.button')} title={t('reader.diff.button')} onClick={(e) => onOpen(e.currentTarget)}>
      <Diff size={13} />
    </button>
  );
}
