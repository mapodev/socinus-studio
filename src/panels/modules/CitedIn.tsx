/**
 * "Cited in your imported books" (F18): places in the user's imported books (EPUB, PDF, DOCX,
 * Markdown …) whose detected Bible references cover a verse, from the reverse reference index.
 * Shown in the context rail and below the cross references; nothing when no book cites the verse.
 */
import './indexTexts';
import './moduleIndex.css';
import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { useT } from '../../app/i18n';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { modIndexApi, type CitedIn } from '../../ipc/modindex';
import { useModuleImport } from './importStore';

/** Whitespace runs as one space (snippet and label are compared after this). */
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The snippet with the reference as written marked. */
function marked(snippet: string, rawLabel: string) {
  const label = squash(rawLabel);
  const at = label ? snippet.indexOf(label) : -1;
  if (at < 0) return snippet;
  return (
    <>
      {snippet.slice(0, at)}
      <mark>{label}</mark>
      {snippet.slice(at + label.length)}
    </>
  );
}

/** At most this many places are listed (the reverse index is bounded, too). */
const LIMIT = 30;

export function CitedInBooks({ canonId, className }: { canonId: number | null; className?: string }) {
  const t = useT();
  const revision = useModuleImport((s) => s.revision);
  // Bumped when a background indexing run ends: newly indexed books may cite the verse.
  const [indexed, setIndexed] = useState(0);
  const [items, setItems] = useState<CitedIn[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    let off: (() => void) | undefined;
    modIndexApi
      .onIndex((p) => {
        if (p.phase === 'done') setIndexed((n) => n + 1);
      })
      .then((f) => {
        if (live) off = f;
        else f();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => {
    if (canonId == null || !inTauri()) return setItems([]);
    let live = true;
    modIndexApi
      .citedIn(canonId, LIMIT)
      .then((r) => live && setItems(r))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [canonId, revision, indexed]);
  if (items.length === 0) return null;
  return (
    <section className={`cited ${className ?? ''}`} aria-label={t('cited.title')}>
      <h3 className="cited-title">{t('cited.title')}</h3>
      {items.map((c, i) => (
        <button
          key={`${c.module.id}-${c.sectionId}-${c.block}-${i}`}
          type="button"
          className="cited-item"
          title={t('cited.open')}
          onClick={() => openPanel('book', { moduleId: c.module.id, sectionId: c.sectionId, nav: Date.now() }, { reuse: true })}
        >
          <span className="cited-meta">
            <BookOpen size={12} aria-hidden="true" />
            <span className="cited-book">{c.module.title}</span>
            {c.sectionTitle && <span className="cited-section">{c.sectionTitle}</span>}
            <span className="cited-label">{squash(c.label)}</span>
          </span>
          <span className="cited-snippet" lang={c.module.lang || undefined}>
            {marked(squash(c.snippet), c.label)}
          </span>
        </button>
      ))}
    </section>
  );
}
