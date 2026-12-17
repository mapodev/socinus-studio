/**
 * Commentary section of the context rail. Its own module so the reader rail does not pull the
 * whole commentary panel into the start bundle (the panel loads on first use).
 */
import './modules.css';
import './texts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { openPanel } from '../../app/workspaceApi';
import { useT } from '../../app/i18n';
import { useSettings, type LinkGroup } from '../../app/store';
import { modulesApi, type CommentaryGroup } from '../../ipc/modules';
import { RichText } from './RichText';
import { useModuleImport } from './importStore';

/** One rail entry: long entries are cut with a fade and a "read all" button. */
function RailEntry({ body, group, lang }: { body: string; group: LinkGroup | null; lang: string }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [body]);
  return (
    <article className="mc-item">
      <div ref={box} className={`mc-rail-item${open ? ' open' : ''}${long ? ' long' : ''}`}>
        <RichText body={body} group={group} lang={lang} />
      </div>
      {long && !open && (
        <button type="button" className="mc-more" onClick={() => setOpen(true)}>
          {t('commentary.more')}
        </button>
      )}
    </article>
  );
}

/** Commentary section of the context rail: entries of all enabled commentaries on one verse. */
export function RailCommentaries({ canonId, group }: { canonId: number; group: LinkGroup | null }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const revision = useModuleImport((s) => s.revision);
  const [groups, setGroups] = useState<CommentaryGroup[]>([]);
  useEffect(() => {
    let live = true;
    modulesApi
      .commentaryVerse(canonId)
      .then((g) => live && setGroups(g))
      .catch(() => live && setGroups([]));
    return () => {
      live = false;
    };
  }, [canonId, revision]);
  if (groups.length === 0) return null;
  return (
    <section className="cx-sec mc-rail">
      <button type="button" className="cx-xrefs" onClick={() => openPanel('commentary', { group }, { reuse: true })} title={t('commentary.open')}>
        <span className="cx-sec-title">{t('commentary.rail')}</span>
        <ChevronRight size={14} />
      </button>
      {groups.map((g) => (
        <div key={g.module.id} className="mc-group">
          <div className="mc-module">{g.module.short}</div>
          {g.items.slice(0, 3).map((it) => (
            <RailEntry key={it.id} body={it.body} group={group} lang={g.module.lang || lang} />
          ))}
        </div>
      ))}
    </section>
  );
}
