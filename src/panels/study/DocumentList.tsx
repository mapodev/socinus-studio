/** Side list of Bible studies or sermons (shared by both editors), virtualised: it grows without bound. */
import type { NoteDocumentSummary } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { MeasuredList } from '../../app/virtual/MeasuredList';

export function DocumentList({ docs, selected, onSelect }: { docs: readonly NoteDocumentSummary[]; selected: number | null; onSelect: (id: number) => void }) {
  const t = useT();
  return (
    <MeasuredList
      as="ul"
      className="study-list"
      scroll="parent"
      count={docs.length}
      estimate={32}
      itemKey={(i) => docs[i]!.id}
      render={(i) => {
        const d = docs[i]!;
        return (
          <button type="button" className={`study-item${d.id === selected ? ' active' : ''}`} onClick={() => onSelect(d.id)}>
            {d.title || t('notes.untitled')}
          </button>
        );
      }}
    />
  );
}
