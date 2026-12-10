/**
 * "In your notes" (V040 §1): the user's notes, studies and sermons that name a verse — through a
 * `[[…]]` link, a passage link in the text, an embedded passage or a passage chip — from the link
 * index in Rust. Shown in the context rail beside the reader; nothing when no document names it.
 */
import { useEffect, useState } from 'react';
import { inTauri } from '../../ipc/api';
import { linkIndexApi, type LinkedDoc } from '../../ipc/notelinks';
import { useT } from '../../app/i18n';
import { useUserDataChanged } from '../../app/userData';
import { openDocument } from '../../app/workspaceApi';
import { LinkedDocItem } from './LinkedDocItem';
import './linkTexts';

/** Listed at most (the query is bounded too). */
const LIMIT = 20;

export function VerseNotes({ canonId, className }: { canonId: number | null; className?: string }) {
  const t = useT();
  const [items, setItems] = useState<LinkedDoc[]>([]);
  const [tick, setTick] = useState(0);
  useUserDataChanged(['documents'], () => setTick((n) => n + 1));
  useEffect(() => {
    if (canonId == null || !inTauri()) return setItems([]);
    let live = true;
    linkIndexApi
      .forPassage(canonId, canonId)
      .then((r) => live && setItems(r.slice(0, LIMIT)))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [canonId, tick]);
  if (items.length === 0) return null;
  return (
    <section className={`backlinks verse-notes ${className ?? ''}`} aria-label={t('versenotes.title')}>
      <h3 className="cx-sec-title">{t('versenotes.title')}</h3>
      {items.map((d) => (
        <LinkedDocItem key={d.id} d={d} onOpen={(x) => openDocument(x.id, x.kind)} />
      ))}
    </section>
  );
}
