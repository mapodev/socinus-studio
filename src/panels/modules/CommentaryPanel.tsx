/**
 * Commentary panel: imported commentaries on the link group's verse (all commentaries, verse
 * entries first) or a whole chapter of one commentary. Bible links and references in the text
 * move the link group.
 */
import './modules.css';
import './texts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { openPanel } from '../../app/workspaceApi';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { modulesApi, type CommentaryGroup, type ModuleInfo } from '../../ipc/modules';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { refLabel } from '../work/refs';
import { goToRange, RichText } from './RichText';
import { commentaryRange, commentaryTarget } from './rich';
import { useModuleImport } from './importStore';
import { useModuleError } from './ModulesPanel';

type Mode = 'verse' | 'chapter';

export function CommentaryPanel(props: PanelProps) {
  const t = useT();
  const explain = useModuleError();
  const [group] = usePanelGroup(props);
  const lang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const revision = useModuleImport((s) => s.revision);
  const moduleId = (props.params.moduleId as number | undefined) ?? null;
  const [mode, setMode] = useState<Mode>((props.params.mode as Mode | undefined) ?? 'verse');
  const [mods, setMods] = useState<ModuleInfo[] | null>(null);
  const [groups, setGroups] = useState<CommentaryGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canon = passage ? passage.book * 1_000_000 + passage.chapter * 1000 + (passage.verse ?? 1) : ((props.params.canonId as number | undefined) ?? 43_003_016);
  const book = Math.floor(canon / 1_000_000);
  const chapter = Math.floor(canon / 1000) % 1000;

  useEffect(() => {
    modulesApi
      .list()
      .then((l) => setMods(l.filter((m) => m.kind === 'commentary' && m.enabled)))
      .catch(() => setMods([]));
  }, [revision]);

  const chapterModule = moduleId ?? mods?.[0]?.id ?? null;
  useEffect(() => {
    let live = true;
    const load: Promise<CommentaryGroup[]> =
      mode === 'chapter' && chapterModule != null
        ? modulesApi.commentaryChapter(chapterModule, book, chapter).then((g) => [g])
        : modulesApi.commentaryVerse(canon).then((gs) => (moduleId != null ? gs.filter((g) => g.module.id === moduleId) : gs));
    load
      .then((g) => {
        if (!live) return;
        setGroups(g);
        setError(null);
      })
      .catch((e) => live && setError(explain(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canon, book, chapter, mode, moduleId, chapterModule, revision]);

  const setModule = (id: number | null) => props.api.updateParameters({ ...props.params, moduleId: id });
  const empty = useMemo(() => groups != null && groups.every((g) => g.items.length === 0), [groups]);

  return (
    <div className="panel commentary">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.commentary')}</span>
        <select
          className="rd-version"
          value={moduleId ?? ''}
          onChange={(e) => setModule(e.target.value ? Number(e.target.value) : null)}
          aria-label={t('panel.commentary')}
          title={mods?.find((m) => m.id === moduleId)?.title ?? t('commentary.all')}
        >
          <option value="">{t('commentary.all')}</option>
          {(mods ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.short} · {m.title}
            </option>
          ))}
        </select>
      </PanelHeader>
      <div className="mc-body">
        <div className="mc-head">
          <span className="mc-ref">{mode === 'chapter' ? commentaryRange(book * 1_000_000 + chapter * 1000, 0, lang, '') : refLabel(canon, canon, lang)}</span>
          <span className="mc-tabs" role="tablist">
            {(['verse', 'chapter'] as Mode[]).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {t(`commentary.${m}`)}
              </button>
            ))}
          </span>
        </div>
        {error && <p className="mm-error">{error}</p>}
        {mods && mods.length === 0 && <p className="muted">{t('commentary.none')}</p>}
        {mods && mods.length > 0 && empty && <p className="muted">{t('commentary.empty')}</p>}
        {(groups ?? [])
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <section key={g.module.id} className="mc-group">
              <div className="mc-module" title={g.module.title}>
                {g.module.short} · {g.module.title}
              </div>
              {g.items.map((it) => (
                <article key={it.id} className={`mc-item${it.canonFrom <= canon && it.canonTo >= canon && mode === 'chapter' ? ' focus' : ''}`}>
                  <button type="button" className="mc-item-ref" onClick={() => goToRange(group, ...commentaryTarget(it.canonFrom, it.canonTo))}>
                    {commentaryRange(it.canonFrom, it.canonTo, lang, t('commentary.book'))}
                  </button>
                  <RichText body={it.body} group={group} lang={g.module.lang || lang} />
                </article>
              ))}
            </section>
          ))}
      </div>
    </div>
  );
}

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
