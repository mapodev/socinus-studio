/**
 * Library catalogue (PLAN §5.6): all works, filtered by language, author, year and a title/author
 * search, grouped by author. Opening a card shows the work in the `work` panel. "Ask this author"
 * (group heading) and "Ask these works" (header, for a narrowing filter) open the answer panel
 * scoped (`answer/askScope.ts`).
 */
import { useEffect, useMemo, useState } from 'react';
import { MessageCircleQuestion, Search } from 'lucide-react';
import { api, type WorkInfo } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openEntity, openWork } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { WORK_LANGS } from './texts';
import './library.css';
import { MyBooks } from '../modules/MyContent';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { errorText } from '../../app/userData';
import { askAbout } from '../answer/askScope';
import { catalogScope } from '../answer/scope';
import { FIND_ROOT } from '../../app/find/registry';
import { instantAttrs } from '../../app/instantTargets';

export interface CatalogFilter {
  query: string;
  lang: string;
  author: string;
  year: string;
}

/** Case- and accent-insensitive form for matching. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Applies the filter and groups by author (authors alphabetically, works by title). */
export function catalog(works: readonly WorkInfo[], f: CatalogFilter): { author: string | null; works: WorkInfo[] }[] {
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  const hits = works.filter((w) => {
    if (f.lang && w.lang !== f.lang) return false;
    if (f.author && (w.author ?? '') !== f.author) return false;
    if (f.year && String(w.yearOrig ?? '') !== f.year) return false;
    const hay = fold(`${w.title} ${w.author ?? ''}`);
    return words.every((word) => hay.includes(word));
  });
  const groups = new Map<string, WorkInfo[]>();
  for (const w of hits) {
    const key = w.author ?? '';
    const list = groups.get(key) ?? [];
    list.push(w);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([author, list]) => ({
      author: author || null,
      works: list.sort((a, b) => a.title.localeCompare(b.title) || a.lang.localeCompare(b.lang)),
    }));
}

/**
 * Whether the "My books" shelf shows above the catalogue: not under an author or year filter. Own
 * books have neither a catalogue author nor a year, so the filtered list shows only that author's
 * (or year's) works, and its first card is one of them, not "Add book".
 */
export function showsMyBooks(f: CatalogFilter): boolean {
  return !f.author && !f.year;
}

/**
 * Row key of an author group in the catalogue list: the author plus the works shown. The list
 * remembers measured heights per key, so a group that shrinks or grows under a filter must not
 * reuse its old height (that left blank space at the bottom and made the scroll position jump).
 */
export function groupKey(g: { author: string | null; works: readonly WorkInfo[] }): string {
  return `${g.author ?? ''}\u0001${g.works.map((w) => w.id).join(',')}`;
}

export function LibraryPanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [works, setWorks] = useState<WorkInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CatalogFilter>(() => ({
    query: '',
    lang: typeof props.params.lang === 'string' ? props.params.lang : uiLang,
    author: typeof props.params.author === 'string' ? props.params.author : '',
    year: '',
  }));
  // Library › Works by Author / by Language in the menus open the catalogue filtered (`nav` = new request).
  useEffect(() => {
    if (props.params.nav == null) return;
    setFilter({ query: '', lang: typeof props.params.lang === 'string' ? props.params.lang : '', author: typeof props.params.author === 'string' ? props.params.author : '', year: '' });
  }, [props.params.nav, props.params.lang, props.params.author]);

  useEffect(() => {
    api.listWorks().then(setWorks).catch((e) => setError(errorText(e, t)));
  }, [t]);

  const authors = useMemo(
    () => [...new Set(works.filter((w) => !filter.lang || w.lang === filter.lang).map((w) => w.author ?? ''))].filter(Boolean).sort((a, b) => a.localeCompare(b)),
    [works, filter.lang],
  );
  const years = useMemo(() => [...new Set(works.map((w) => w.yearOrig).filter((y): y is number => y != null))].sort((a, b) => a - b), [works]);
  const langs = useMemo(() => WORK_LANGS.filter((l) => works.some((w) => w.lang === l)), [works]);
  const groups = useMemo(() => catalog(works, filter), [works, filter]);
  const count = groups.reduce((n, g) => n + g.works.length, 0);
  const askScope = useMemo(() => catalogScope(filter, groups.flatMap((g) => g.works)), [filter, groups]);
  const set = (patch: Partial<CatalogFilter>) => setFilter((f) => ({ ...f, ...patch }));

  return (
    <div className="panel library">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.library')}</span>
        <span className="lib-count">{t('library.count', { n: count })}</span>
        {askScope && (
          <button type="button" className="icon-btn lib-ask-all" onClick={() => askAbout(askScope, askScope.kind === 'work' ? (groups[0]?.works[0]?.title ?? null) : null)} aria-label={t('answer.askWorks')} title={t('answer.askWorks')}>
            <MessageCircleQuestion size={16} />
          </button>
        )}
      </PanelHeader>
      <div className="lib-filters">
        <label className="lib-search">
          <Search size={15} />
          <input type="search" value={filter.query} placeholder={t('library.search')} onChange={(e) => set({ query: e.target.value })} aria-label={t('library.search')} />
        </label>
        <select value={filter.lang} onChange={(e) => set({ lang: e.target.value, author: '' })} aria-label={t('library.lang.all')}>
          <option value="">{t('library.lang.all')}</option>
          {langs.map((l) => (
            <option key={l} value={l}>
              {t(`library.lang.${l}`)}
            </option>
          ))}
        </select>
        <select value={filter.author} onChange={(e) => set({ author: e.target.value })} aria-label={t('library.author.all')}>
          <option value="">{t('library.author.all')}</option>
          {authors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        {years.length > 0 && (
          <select value={filter.year} onChange={(e) => set({ year: e.target.value })} aria-label={t('library.year.all')}>
            <option value="">{t('library.year.all')}</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="lib-body" {...FIND_ROOT}>
        {error && <p className="error">{error}</p>}
        {showsMyBooks(filter) && <MyBooks query={filter.query} />}
        {!error && works.length > 0 && count === 0 && <p className="muted">{t('library.empty')}</p>}
        <MeasuredList
          className="lib-groups"
          rowClassName="lib-group-row"
          scroll="parent"
          count={groups.length}
          estimate={160}
          itemKey={(i) => groupKey(groups[i]!)}
          findText={(i) => {
            const g = groups[i]!;
            return [g.author ?? t('library.author.unknown'), ...g.works.map((w) => [w.title, w.lang.toUpperCase(), w.yearOrig ?? '', w.edition ?? ''].join(' '))].join(' ');
          }}
          render={(i) => {
            const g = groups[i]!;
            return (
              <section className="lib-group">
                <h2 className="lib-author">
                  {g.author ? (
                    <button type="button" className="lib-author-link" onClick={() => openEntity('author', g.author!)} {...instantAttrs('author', g.author)}>
                      {g.author}
                    </button>
                  ) : (
                    t('library.author.unknown')
                  )}
                  {g.author && (
                    <button type="button" className="lib-ask" onClick={() => askAbout({ kind: 'author', author: g.author! }, g.author)} aria-label={t('answer.askAuthor')} title={t('answer.askAuthor')}>
                      <MessageCircleQuestion size={14} />
                    </button>
                  )}
                </h2>
                <div className="lib-grid">
                  {g.works.map((w) => (
                    <button key={w.id} type="button" className="lib-card" onClick={() => openWork(w.id)} lang={w.lang} {...instantAttrs('work', w.id)}>
                      <span className="lib-title">{w.title}</span>
                      <span className="lib-meta">
                        <span className="lib-lang">{w.lang.toUpperCase()}</span>
                        {w.yearOrig != null && <span>{w.yearOrig}</span>}
                        {w.edition && <span>{w.edition}</span>}
                        {w.status === 'wip' && <span className="lib-wip">{t('library.wip')}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            );
          }}
        />
      </div>
    </div>
  );
}
