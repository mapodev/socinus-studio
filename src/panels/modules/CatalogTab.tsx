/**
 * Module Manager › Catalogue (V040 F6, ADR 0007): free Bibles and commentaries from CrossWire and
 * eBible.org with search and filters. The list is offline (bundled snapshot or last refresh); only
 * "Update list" and "Download" reach the network, and only on click. A download is staged by Rust
 * and installed here through the normal import (`modulesApi.commit`, undoable).
 * Loaded lazily when the tab is first opened.
 */
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Check, Download, RefreshCw, Search } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { inTauri } from '../../ipc/api';
import { catalogApi, type CatalogEntry, type CatalogView } from '../../ipc/catalog';
import { moduleErrorCode, modulesApi, type ModuleInfo } from '../../ipc/modules';
import { useModuleError } from './moduleError';
import { installable, useModuleImport } from './importStore';
import { useShallow } from 'zustand/react/shallow';
import { formatSize } from './rich';
import {
  CATALOG_KINDS,
  EMPTY_FILTER,
  SOURCE_HOSTS,
  SOURCE_NAMES,
  filterEntries,
  installedIds,
  languageName,
  languageOptions,
  licenseOptions,
  percent,
  shownDescription,
  type CatalogFilter,
} from './catalog';

/** Rows rendered at first; "Show more" adds this many. */
const PAGE = 60;

type RowState = { phase: 'download'; received: number; total: number | null } | { phase: 'install' } | { phase: 'done'; titles: string[] } | { phase: 'error'; message: string };

function dateLabel(ms: number, lang: string): string {
  return new Date(ms).toLocaleDateString(lang === 'en' ? 'en-GB' : lang === 'pl' ? 'pl-PL' : 'de-DE', { year: 'numeric', month: 'long', day: 'numeric' });
}

function Row({ e, installed, state, busy, onDownload }: { e: CatalogEntry; installed: boolean; state?: RowState; busy: boolean; onDownload: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const pct = state?.phase === 'download' ? percent(state.received, state.total) : null;
  return (
    <div className="mm-card mc-entry">
      <div className="mm-card-head">
        <span className={`mm-kind k-${e.kind}`}>{t(`modules.kind.${e.kind}`)}</span>
        <span className="mm-lang" title={e.lang}>
          {languageName(e.lang, lang, e.langName)}
        </span>
        <span className="mm-format mc-license">{e.license}</span>
        {e.size > 0 && <span>{formatSize(e.size, lang)}</span>}
        <span className="mm-source" title={SOURCE_NAMES[e.source]}>
          {SOURCE_HOSTS[e.source]} · {e.key}
        </span>
      </div>
      <div className="mm-title">
        <span className="mm-name">{e.title}</span>
      </div>
      {e.description && <p className="mc-desc">{shownDescription(e.description)}</p>}
      <div className="mc-rights">
        <span className="mc-rights-label">{t('catalog.rights', { license: e.license })}</span>
        {e.copyright && <span className="mc-copyright">{e.copyright}</span>}
      </div>
      {state?.phase === 'download' && (
        <div className="mm-progress" role="status">
          <div className="mm-progress-text">
            <span>{t('catalog.downloading', { size: formatSize(state.received, lang) })}</span>
            {pct != null && <span>{pct} %</span>}
          </div>
          <div className="mm-bar">
            <span style={{ width: `${Math.max(3, pct ?? 30)}%` }} />
          </div>
        </div>
      )}
      {state?.phase === 'install' && <p className="mc-status" role="status">{t('catalog.installing')}</p>}
      {state?.phase === 'done' && <p className="mc-status ok">{t('catalog.done', { titles: state.titles.join(', ') })}</p>}
      {state?.phase === 'error' && <p className="mm-error">{state.message}</p>}
      <div className="mm-actions">
        {installed ? (
          <span className="mc-installed">
            <Check size={14} /> {t('catalog.installed')}
          </span>
        ) : (
          <button type="button" className="mm-btn primary" disabled={busy || !inTauri()} onClick={onDownload}>
            <Download size={14} /> {t('catalog.download')}
          </button>
        )}
      </div>
    </div>
  );
}

const NO_ENTRIES: CatalogEntry[] = [];

export default function CatalogTab({ hidden }: { hidden: boolean }) {
  const t = useT();
  const explainModule = useModuleError();
  // `modules.err.busy` names a running search index; the catalogue is busy with a download of its own.
  const explain = (e: unknown) => (moduleErrorCode(e) === 'busy' ? t('catalog.busy') : explainModule(e));
  const lang = useSettings((s) => s.uiLang);
  const { revision, bump } = useModuleImport(useShallow((s) => ({ revision: s.revision, bump: s.bump })));
  const [view, setView] = useState<CatalogView | null>(null);
  const [mods, setMods] = useState<ModuleInfo[]>([]);
  const [filter, setFilter] = useState<CatalogFilter>(EMPTY_FILTER);
  const [shown, setShown] = useState(PAGE);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [active, setActive] = useState<string | null>(null);

  const explainNow = useEffectEvent((e: unknown) => explain(e));
  useEffect(() => {
    if (!inTauri()) return;
    catalogApi
      .list()
      .then(setView)
      .catch((e) => setError(explainNow(e)));
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    modulesApi
      .list()
      .then(setMods)
      .catch(() => setMods([]));
  }, [revision]);
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | null = null;
    let gone = false;
    void catalogApi
      .onProgress((p) => setRows((r) => ({ ...r, [p.id]: { phase: 'download', received: p.received, total: p.total } })))
      .then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  const entries = view?.entries ?? NO_ENTRIES;
  const list = useMemo(() => filterEntries(entries, filter, lang), [entries, filter, lang]);
  const langs = useMemo(() => languageOptions(entries, lang), [entries, lang]);
  const licenses = useMemo(() => licenseOptions(entries), [entries]);
  const installed = useMemo(() => installedIds(mods), [mods]);
  const set = (p: Partial<CatalogFilter>) => {
    setFilter((f) => ({ ...f, ...p }));
    setShown(PAGE);
  };

  const refresh = () => {
    setRefreshing(true);
    setError(null);
    catalogApi
      .refresh()
      .then((v) => {
        setView(v);
        if (v.errors.length > 0) setError(v.errors.map((e) => `${SOURCE_HOSTS[e.id]}: ${explain(e.error)}`).join(' · '));
      })
      .catch((e) => setError(explain(e)))
      .finally(() => setRefreshing(false));
  };

  const download = async (e: CatalogEntry) => {
    setActive(e.id);
    setRows((r) => ({ ...r, [e.id]: { phase: 'download', received: 0, total: null } }));
    try {
      const staged = await catalogApi.download(e.id);
      setRows((r) => ({ ...r, [e.id]: { phase: 'install' } }));
      const titles: string[] = [];
      let firstError: string | null = staged.items.find((i) => i.error != null)?.error ?? null;
      for (const it of installable(staged)) {
        try {
          titles.push((await modulesApi.commit(staged.token, it.index)).title);
        } catch (err) {
          firstError ??= String(err);
        }
      }
      if (staged.items.length > titles.length) await modulesApi.discard(staged.token).catch(() => undefined);
      const duplicate = titles.length === 0 && staged.items.some((i) => i.duplicateOf != null);
      if (titles.length > 0) bump();
      setRows((r) => ({
        ...r,
        [e.id]: titles.length > 0 ? { phase: 'done', titles } : { phase: 'error', message: duplicate ? t('modules.duplicate') : explain(firstError ?? '') },
      }));
    } catch (err) {
      setRows((r) => ({ ...r, [e.id]: { phase: 'error', message: explain(err) } }));
    } finally {
      setActive(null);
    }
  };

  const status = view?.refreshed
    ? t('catalog.updated', { date: dateLabel(Math.max(0, ...view.sources.map((s) => s.fetched)), lang) })
    : view && view.sources.length > 0
      ? t('catalog.bundled', { date: dateLabel(Math.max(...view.sources.map((s) => s.fetched)), lang) })
      : '';

  return (
    <div className="mc-catalog" hidden={hidden}>
      <p className="mm-intro">{t('catalog.intro')}</p>
      <div className="mc-net">
        <div>
          <div className="mc-net-status">{status}</div>
          <div className="mc-net-note">{t('catalog.privacy')}</div>
        </div>
        <button type="button" className="mm-btn" disabled={refreshing || active != null || !inTauri()} onClick={refresh}>
          <RefreshCw size={14} className={refreshing ? 'spin' : undefined} /> {refreshing ? t('catalog.refreshing') : t('catalog.refresh')}
        </button>
      </div>
      {error && <p className="mm-error">{error}</p>}
      <div className="mc-filters">
        <label className="mc-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={filter.query} placeholder={t('catalog.search')} aria-label={t('catalog.search')} onChange={(ev) => set({ query: ev.target.value })} />
        </label>
        <select value={filter.lang} aria-label={t('catalog.language')} onChange={(ev) => set({ lang: ev.target.value })}>
          <option value="">{t('catalog.allLanguages')}</option>
          {langs.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name} ({l.count})
            </option>
          ))}
        </select>
        <select value={filter.kind} aria-label={t('catalog.type')} onChange={(ev) => set({ kind: ev.target.value as CatalogFilter['kind'] })}>
          <option value="">{t('catalog.allTypes')}</option>
          {CATALOG_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`modules.kind.${k}`)}
            </option>
          ))}
        </select>
        <select value={filter.license} aria-label={t('catalog.license')} onChange={(ev) => set({ license: ev.target.value })}>
          <option value="">{t('catalog.allLicenses')}</option>
          {licenses.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </div>
      {view && <div className="mc-count">{t('catalog.count', { n: list.length })}</div>}
      {view && list.length === 0 && <p className="mm-empty">{filter.kind === 'dictionary' || filter.kind === 'book' ? t('catalog.noKind') : t('catalog.none')}</p>}
      {list.slice(0, shown).map((e) => (
        <Row key={e.id} e={e} installed={installed.has(e.id)} state={rows[e.id]} busy={active != null || refreshing} onDownload={() => void download(e)} />
      ))}
      {list.length > shown && (
        <button type="button" className="mm-btn mc-more" onClick={() => setShown((n) => n + PAGE)}>
          {t('catalog.more', { n: list.length - shown })}
        </button>
      )}
      <p className="mm-own">{t('catalog.sources')}</p>
    </div>
  );
}
