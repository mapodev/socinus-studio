/**
 * "In your notes" (V040 §1): the user's notes, studies and sermons that name a verse — through a
 * `[[…]]` link, a passage link in the text, an embedded passage or a passage chip — from the link
 * index in Rust. Shown in the context rail beside the reader; nothing when no document names it.
 */
import { useEffect, useMemo, useState } from 'react';
import { inTauri } from '../../ipc/api';
import { linkIndexApi, type LinkedDoc } from '../../ipc/notelinks';
import { useT } from '../../app/i18n';
import { LIST_DELAY_MS, useUserDataChanged } from '../../app/userData';
import { createAutosave } from '../../app/autosave';
import { openDocument } from '../../app/workspaceApi';
import { LinkedDocItem } from './LinkedDocItem';
import { RETRY_MS } from './wikiShared';
import './linkTexts';

/** Listed at most (the query is bounded too). */
const LIMIT = 20;

export function VerseNotes({ canonId, className }: { canonId: number | null; className?: string }) {
  const t = useT();
  const [items, setItems] = useState<LinkedDoc[]>([]);
  const [incomplete, setIncomplete] = useState(false);
  const [tick, setTick] = useState(0);
  // autosaves come every second while a note is typed: reload once a burst rests (at the latest
  // after three times the delay), like the document lists
  const coalesce = useMemo(() => createAutosave(() => setTick((n) => n + 1), undefined, LIST_DELAY_MS, LIST_DELAY_MS * 3), []);
  useEffect(() => () => coalesce.cancel(), [coalesce]);
  useUserDataChanged(['documents'], () => coalesce.touch());
  useEffect(() => {
    if (canonId == null || !inTauri()) return setItems([]);
    let live = true;
    let retry: number | undefined;
    linkIndexApi
      .forPassage(canonId, canonId)
      .then((r) => {
        if (!live) return;
        setItems(r.docs.slice(0, LIMIT));
        setIncomplete(!r.complete);
        // the index catches up a bounded number of documents per query: ask again
        if (!r.complete) retry = window.setTimeout(() => setTick((n) => n + 1), RETRY_MS);
      })
      .catch(() => live && setItems([]));
    return () => {
      live = false;
      window.clearTimeout(retry);
    };
  }, [canonId, tick]);
  if (items.length === 0) return null;
  return (
    <section className={`backlinks verse-notes ${className ?? ''}`} aria-label={t('versenotes.title')}>
      <h3 className="cx-sec-title">{t('versenotes.title')}</h3>
      {items.map((d) => (
        <LinkedDocItem key={d.id} d={d} onOpen={(x) => openDocument(x.id, x.kind)} />
      ))}
      {incomplete && <p className="muted small">{t('backlinks.incomplete')}</p>}
    </section>
  );
}
