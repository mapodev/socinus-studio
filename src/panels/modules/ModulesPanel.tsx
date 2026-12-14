/**
 * Module manager: add modules (file/folder dialog or drag-and-drop anywhere on the window), see a
 * preview with real counts before installing, then enable/disable, rename, re-index or delete.
 * Errors are explained in plain language (DE/EN/PL) by their `[module:<code>]` code.
 * The "Catalogue" tab (lazy, `CatalogTab`) downloads free modules on click (ADR 0007).
 */
import { confirmPart, confirmStep } from '../../app/confirm';
import './modules.css';
import './texts';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BookOpen, FolderOpen, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { api, inTauri } from '../../ipc/api';
import { MODULE_KINDS, moduleErrorCode, modulesApi, type ModuleInfo, type ModuleStats, type StagedModule } from '../../ipc/modules';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { useModuleImport } from './importStore';
import { useShallow } from 'zustand/react/shallow';
import { formatSize } from './rich';
import { BatchResults, IndexStatus, ModuleExtras } from './ModuleIndex';
import { modIndexApi } from '../../ipc/modindex';
import { catalogOrigin, SOURCE_NAMES } from './catalog';

const CatalogTab = lazy(() => import('./CatalogTab'));
const TABS = ['installed', 'catalog'] as const;

/** Plain-language text of a module error (falls back to the raw message). */
export function useModuleError(): (e: unknown) => string {
  const t = useT();
  return (e) => {
    const code = moduleErrorCode(e);
    if (!code) return String(e);
    const key = `modules.err.${code}`;
    const text = t(key);
    return text === key ? String(e) : text;
  };
}

function errorDetail(e: string): string {
  return e.replace(/^\[module:[a-z-]+\]\s*/, '');
}

function StatsLine({ kind, stats }: { kind: ModuleInfo['kind']; stats: ModuleStats }) {
  const t = useT();
  const parts: string[] = [];
  if (kind === 'bible') {
    parts.push(stats.books === 1 ? t('modules.stat.book') : t('modules.stat.books', { n: stats.books }), t('modules.stat.verses', { n: stats.verses.toLocaleString() }));
  } else if (kind === 'book' && stats.pages > 0) {
    parts.push(t('modules.stat.pages', { n: stats.pages }));
  } else {
    parts.push(stats.entries === 1 ? t('modules.stat.entry') : t('modules.stat.entries', { n: stats.entries.toLocaleString() }));
  }
  const feats: string[] = [];
  if (stats.hasStrongs) feats.push(t('modules.feat.strongs'));
  if (stats.hasNotes) feats.push(t('modules.feat.notes'));
  if (stats.hasHeadings) feats.push(t('modules.feat.headings'));
  if (stats.hasRedLetters) feats.push(t('modules.feat.red'));
  if (stats.strongKeyed) feats.push(t('modules.feat.strongKeyed'));
  if (kind === 'book' && (stats.refs ?? 0) > 0) feats.push(t('modules.stat.refs', { n: stats.refs ?? 0 }));
  return (
    <div className="mm-stats">
      <span>{parts.join(' · ')}</span>
      {feats.length > 0 && <span className="mm-feats">{feats.join(' · ')}</span>}
      {kind === 'bible' && stats.mappedPct < 100 && <span className="mm-warn">{t('modules.stat.mapped', { n: stats.mappedPct })}</span>}
      {stats.skipped > 0 && <span className="mm-warn">{t('modules.stat.skipped', { n: stats.skipped })}</span>}
      {stats.truncated > 0 && <span className="mm-warn">{t('modules.stat.truncated', { n: stats.truncated })}</span>}
    </div>
  );
}

function License({ text }: { text: string }) {
  const t = useT();
  if (!text.trim()) return <p className="mm-license none">{t('modules.noLicense')}</p>;
  return (
    <details className="mm-license">
      <summary>{t('modules.license')}</summary>
      <p>{text}</p>
    </details>
  );
}

/** Licence notices of all imported modules (settings → About). Nothing if none is installed. */
export function ModuleLicenses() {
  const t = useT();
  const revision = useModuleImport((s) => s.revision);
  const [mods, setMods] = useState<ModuleInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    modulesApi
      .list()
      .then(setMods)
      .catch(() => setMods([]));
  }, [revision]);
  if (mods.length === 0) return null;
  return (
    <>
      <div className="set-group-title">{t('about.modules')}</div>
      <table className="set-editions">
        <tbody>
          {mods.map((m) => (
            <tr key={m.id}>
              <th>
                {m.title}
                <div className="set-hint">
                  {t(`modules.kind.${m.kind}`)} · {m.format}
                  {m.author ? ` · ${m.author}` : ''}
                </div>
              </th>
              <td className="mm-about-license">{m.license.trim() || t('modules.noLicense')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function StagedCard({ token, item }: { token: string; item: StagedModule }) {
  const t = useT();
  const explain = useModuleError();
  const { dropItem, bump } = useModuleImport();
  const [title, setTitle] = useState(item.title);
  const [short, setShort] = useState(item.short);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = () => {
    setBusy(true);
    modulesApi
      .commit(token, item.index, title, short)
      .then(() => {
        dropItem(token, item.index);
        bump();
      })
      .catch((e) => setError(explain(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className={`mm-card staged${item.error ? ' failed' : ''}`}>
      <div className="mm-card-head">
        <span className={`mm-kind k-${item.kind}`}>{t(`modules.kind.${item.kind}`)}</span>
        <span className="mm-format">{item.format}</span>
        {item.lang && <span className="mm-lang">{item.lang}</span>}
        <span className="mm-source" title={item.sourceName}>
          {item.sourceName}
        </span>
      </div>
      {item.error ? (
        <div className="mm-error">
          <p>{item.duplicateOf != null ? t('modules.duplicate') : explain(item.error)}</p>
          <details>
            <summary>{t('modules.err.detail')}</summary>
            <code>{errorDetail(item.error)}</code>
          </details>
        </div>
      ) : (
        <>
          <div className="mm-fields">
            <label>
              <span>{t('modules.title')}</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            </label>
            <label className="short">
              <span>{t('modules.short')}</span>
              <input value={short} onChange={(e) => setShort(e.target.value)} maxLength={16} />
            </label>
          </div>
          <StatsLine kind={item.kind} stats={item.stats} />
          <License text={item.license} />
          {error && <p className="mm-error">{error}</p>}
          <div className="mm-actions">
            <button type="button" className="mm-btn primary" disabled={busy || !title.trim()} onClick={add}>
              <Plus size={14} /> {t('modules.install')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Opens a Bible module in a new reader; if group A stands in a book the module lacks, it moves to the module's first book. */
async function openBible(m: ModuleInfo): Promise<void> {
  const books = await api.listBooks(m.code).catch(() => []);
  const links = useLinks.getState();
  const first = books[0];
  if (first && !books.some((b) => b.book === links.passage.A.book)) {
    links.setPassage('A', { book: first.book, chapter: 1, verse: 1 });
  }
  openPanel('reader', { version: m.code, group: 'A' }, {});
}

function openModule(m: ModuleInfo): void {
  switch (m.kind) {
    case 'bible':
      void openBible(m);
      break;
    case 'commentary':
      openPanel('commentary', { moduleId: m.id }, { reuse: true });
      break;
    case 'dictionary':
      openPanel('dictionary', { moduleId: m.id }, { reuse: true });
      break;
    case 'book':
      openPanel('book', { moduleId: m.id, nav: Date.now() }, { reuse: true });
      break;
    case 'crossrefs':
      openPanel('crossrefs', {}, { reuse: true });
      break;
    case 'devotions':
      openPanel('home', {}, { reuse: true });
      break;
  }
}

function InstalledCard({ m, onChange }: { m: ModuleInfo; onChange: (m: ModuleInfo | null) => void }) {
  const t = useT();
  const explain = useModuleError();
  const lang = useSettings((s) => s.uiLang);
  const [edit, setEdit] = useState(false);
  const [title, setTitle] = useState(m.title);
  const [short, setShort] = useState(m.short);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<ModuleInfo | void>, after?: (r: ModuleInfo | void) => void) => {
    setBusy(true);
    setError(null);
    p.then((r) => after?.(r))
      .catch((e) => setError(explain(e)))
      .finally(() => setBusy(false));
  };
  const origin = catalogOrigin(m.sourceName);
  const date = new Date(m.importedAt).toLocaleDateString(lang === 'en' ? 'en-GB' : lang === 'pl' ? 'pl-PL' : 'de-DE');
  return (
    <div className={`mm-card${m.enabled ? '' : ' off'}`}>
      <div className="mm-card-head">
        <span className={`mm-kind k-${m.kind}`}>{t(`modules.kind.${m.kind}`)}</span>
        <span className="mm-format">{m.format}</span>
        {m.lang && <span className="mm-lang">{m.lang}</span>}
        <label className="mm-toggle" title={t('modules.enabled')}>
          <input
            type="checkbox"
            checked={m.enabled}
            disabled={busy}
            onChange={(e) => act(modulesApi.setEnabled(m.id, e.target.checked), (r) => r && onChange(r))}
          />
          <span>{t('modules.enabled')}</span>
        </label>
      </div>
      {edit ? (
        <div className="mm-fields">
          <label>
            <span>{t('modules.title')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
          </label>
          <label className="short">
            <span>{t('modules.short')}</span>
            <input value={short} onChange={(e) => setShort(e.target.value)} maxLength={16} />
          </label>
          <button
            type="button"
            className="mm-btn primary"
            disabled={busy || !title.trim()}
            onClick={() =>
              act(modulesApi.rename(m.id, title, short), (r) => {
                if (r) onChange(r);
                setEdit(false);
              })
            }
          >
            {t('modules.save')}
          </button>
        </div>
      ) : (
        <div className="mm-title">
          <span className="mm-short">{m.short}</span>
          <span className="mm-name">{m.title}</span>
        </div>
      )}
      {m.author && <div className="mm-author">{m.author}</div>}
      <StatsLine kind={m.kind} stats={m.stats} />
      <div className="mm-meta">
        {origin && <span className="mm-badge mc-origin">{t('catalog.fromCatalogue', { source: SOURCE_NAMES[origin.source] })}</span>}
        <span>{t('modules.imported', { date })}</span>
        <span>{formatSize(m.size, lang)}</span>
        <span title={m.sourceName}>{m.sourceName}</span>
      </div>
      <ModuleExtras m={m} />
      <License text={m.license} />
      {error && <p className="mm-error">{error}</p>}
      <div className="mm-actions">
        <button type="button" className="mm-btn" disabled={!m.enabled} onClick={() => openModule(m)}>
          <BookOpen size={14} /> {t('modules.open')}
        </button>
        <button type="button" className="mm-btn" onClick={() => setEdit((v) => !v)}>
          {t('modules.rename')}
        </button>
        <button type="button" className="mm-btn" disabled={busy} onClick={() => act(modIndexApi.indexOne(m.id).then(() => undefined))} title={t('modules.reindex')} aria-label={t('modules.reindex')}>
          <RefreshCw size={14} />
        </button>
        <button
          type="button"
          className="mm-btn danger"
          disabled={busy}
          onClick={() => {
            void confirmStep(t('modules.deleteConfirm', { title: confirmPart(m.title) })).then((yes) => {
              if (yes) act(modulesApi.remove(m.id), () => onChange(null));
            });
          }}
          title={t('modules.delete')}
          aria-label={t('modules.delete')}
        >
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

/** The import progress bar: its own subscription, so progress events redraw only this. */
function ImportProgress() {
  const t = useT();
  const { busy, progress, queued } = useModuleImport(useShallow((s) => ({ busy: s.busy, progress: s.progress, queued: s.queue.length })));
  if (!busy || !progress) return null;
  const phaseText = t(progress.phase === 'unpacking' ? 'modules.unpacking' : progress.phase === 'indexing' ? 'modules.indexing' : 'modules.reading', { name: progress.name });
  return (
    <div className="mm-progress" role="status">
      <div className="mm-progress-text">
        <span>{phaseText}</span>
        {progress.items > 1 && <span>{t('modules.item', { item: progress.item, items: progress.items })}</span>}
        {queued > 0 && <span>+{queued}</span>}
      </div>
      <div className="mm-bar">
        <span style={{ width: `${Math.max(3, Math.min(100, progress.percent))}%` }} />
      </div>
    </div>
  );
}

export function ModulesPanel(props: PanelProps) {
  const t = useT();
  const explain = useModuleError();
  const { staged, failures, revision, enqueue, discard, dismissFailure, bump } = useModuleImport(useShallow((s) => ({ staged: s.staged, failures: s.failures, revision: s.revision, enqueue: s.enqueue, discard: s.discard, dismissFailure: s.dismissFailure, bump: s.bump })));
  const [mods, setMods] = useState<ModuleInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'installed' | 'catalog'>('installed');
  /** The catalogue stays mounted once opened (download state survives a tab switch). */
  const [catalogOpened, setCatalogOpened] = useState(false);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const showTab = (k: (typeof TABS)[number]) => {
    setTab(k);
    if (k === 'catalog') setCatalogOpened(true);
  };
  /** Arrow keys, Home and End move between the tabs (WAI-ARIA tabs, automatic activation). */
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const n = TABS.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    showTab(TABS[to]!);
    tabRefs.current[to]?.focus();
  };

  const load = useCallback(() => {
    modulesApi
      .list()
      .then((l) => {
        setMods(l);
        setError(null);
      })
      .catch((e) => setError(explain(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(load, [load, revision]);

  const grouped = useMemo(() => MODULE_KINDS.map((k) => ({ kind: k, items: (mods ?? []).filter((m) => m.kind === k) })).filter((g) => g.items.length > 0), [mods]);
  const tauri = inTauri();

  return (
    <div className="panel modules">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.modules')}</span>
      </PanelHeader>
      <div className="mm-body">
        <span className="mc-tabs mm-tabs" role="tablist">
          {TABS.map((k, i) => (
            <button
              key={k}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              aria-selected={tab === k}
              tabIndex={tab === k ? 0 : -1}
              className={tab === k ? 'on' : ''}
              onKeyDown={(e) => onTabKey(e, i)}
              onClick={() => showTab(k)}
            >
              {t(k === 'installed' ? 'catalog.tabInstalled' : 'catalog.tab')}
            </button>
          ))}
        </span>
        {catalogOpened && (
          <Suspense fallback={<p className="mm-empty">{t('catalog.loading')}</p>}>
            <CatalogTab hidden={tab !== 'catalog'} />
          </Suspense>
        )}
        <div className="mm-installed" hidden={tab !== 'installed'}>
          <p className="mm-intro">{t('modules.intro')}</p>
          <div className="mm-drop" aria-label={t('modules.drop')}>
            <Upload size={22} aria-hidden="true" />
            <div>
              <div className="mm-drop-title">{t('modules.drop')}</div>
              <div className="mm-drop-formats">{t('modules.formats')}</div>
            </div>
            <div className="mm-drop-buttons">
              <button type="button" className="mm-btn primary" disabled={!tauri} onClick={() => modulesApi.pickFiles().then((p) => p && enqueue(p))}>
                <Plus size={14} /> {t('modules.addFiles')}
              </button>
              <button type="button" className="mm-btn" disabled={!tauri} onClick={() => modulesApi.pickFolder().then((p) => p && enqueue([p]))}>
                <FolderOpen size={14} /> {t('modules.addFolder')}
              </button>
            </div>
          </div>

          <ImportProgress />

          <BatchResults explain={explain} />

          {failures.map((f, i) => (
            <div key={i} className="mm-card failed">
              <div className="mm-card-head">
                <span className="mm-source">{f.name}</span>
                <button type="button" className="mm-btn" onClick={() => dismissFailure(i)}>
                  ×
                </button>
              </div>
              <div className="mm-error">
                <p>{explain(f.error)}</p>
                <details>
                  <summary>{t('modules.err.detail')}</summary>
                  <code>{errorDetail(f.error)}</code>
                </details>
              </div>
            </div>
          ))}

          {staged.map((r) => (
            <section key={r.token} className="mm-section">
              <div className="mm-section-head">
                <h3>{t('modules.preview')}</h3>
                <button type="button" className="mm-btn" onClick={() => discard(r.token)}>
                  {t('modules.cancel')}
                </button>
              </div>
              {r.items.map((it) => (
                <StagedCard key={`${r.token}-${it.index}`} token={r.token} item={it} />
              ))}
            </section>
          ))}

          {error && <p className="mm-error">{error}</p>}
          {mods && mods.length > 0 && <IndexStatus onDone={load} />}
          {mods && mods.length === 0 && staged.length === 0 && <p className="mm-empty">{t('modules.empty')}</p>}
          {grouped.map((g) => (
            <section key={g.kind} className="mm-section">
              <h3>{t(`modules.kind.${g.kind}`)}</h3>
              {g.items.map((m) => (
                <InstalledCard
                  key={m.id}
                  m={m}
                  onChange={(n) => {
                    setMods((list) => (n ? (list ?? []).map((x) => (x.id === n.id ? n : x)) : (list ?? []).filter((x) => x.id !== m.id)));
                    bump();
                  }}
                />
              ))}
            </section>
          ))}
          <p className="mm-own">{t('modules.own')}</p>
        </div>
      </div>
    </div>
  );
}
