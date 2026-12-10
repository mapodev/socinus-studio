/** One document that links somewhere ("Linked from", "In your notes"): title, kind, context. */
import type { LinkedDoc } from '../../ipc/notelinks';
import { useT } from '../../app/i18n';
import './docTexts';
import './links.css';

/** One linking document: title, kind and the text around the link. */
export function LinkedDocItem({ d, onOpen }: { d: LinkedDoc; onOpen: (d: LinkedDoc) => void }) {
  const t = useT();
  return (
    <button type="button" className="linked-doc" onClick={() => onOpen(d)}>
      <span className="linked-doc-title">{d.title || '…'}</span>
      {d.kind !== 'note' && <span className="linked-doc-kind">{t(`doc.kind.${d.kind}`)}</span>}
      {d.context && <span className="linked-doc-context">{d.context}</span>}
    </button>
  );
}
