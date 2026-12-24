/**
 * Complete backup / move to a new computer (FEATURES F19): the export with target choice, the
 * restore with preview, and the automatic backup to a folder. Mounted by `BackupDialog`.
 */
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import type { ImportMode } from '../../ipc/api';
import {
  backupApi,
  listenBackupAuto,
  listenBackupProgress,
  type AutoView,
  type BackupInclude,
  type BackupPlan,
  type BackupPreview,
  type BackupProgress,
  type BackupTarget,
  type PickedFile,
  type RestoreResult,
} from '../../ipc/backup';
import { recordInfo } from '../../app/undo';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import {
  applySettings,
  autoStatusLine,
  backupErrorKey,
  collectSettings,
  inCloud,
  countTotal,
  defaultInclude,
  exportBlocker,
  formatBytes,
  needsReload,
  nextAutoAt,
  partBytes,
  progressPercent,
  restoreChoices,
  restoreInclude,
  selectionBytes,
  spaceState,
} from './fullBackupModel';
import './backupTexts';
import './fullbackup.css';

type T = ReturnType<typeof useT>;

function useLang(): string {
  return useSettings((s) => s.uiLang);
}

/** Error text for a failed job; `null` for a cancel. */
function jobError(e: unknown, t: T): string | null {
  const key = backupErrorKey(e);
  if (key === null) return null;
  return key ? t(key) : errorText(e, t);
}

function useProgress(): BackupProgress | null {
  const [p, setP] = useState<BackupProgress | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void listenBackupProgress(setP)
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => undefined);
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return p;
}

function ProgressBar({ progress, onCancel }: { progress: BackupProgress | null; onCancel?: () => void }) {
  const t = useT();
  const pct = progressPercent(progress);
  return (
    <div className="fb-progress">
      <span className="small">{t(`fullBackup.phase.${progress?.phase ?? 'write'}`)}</span>
      <div className="fb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div style={{ width: `${pct}%` }} />
      </div>
      {onCancel && (
        <button type="button" onClick={onCancel}>
          {t('fullBackup.cancel')}
        </button>
      )}
    </div>
  );
}

function Check({ checked, disabled, onChange, label, detail }: { checked: boolean; disabled?: boolean; onChange?: (v: boolean) => void; label: string; detail?: string }) {
  return (
    <label className="fb-check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked)} />
      <span className="fb-check-label">{label}</span>
      {detail && <span className="fb-check-detail">{detail}</span>}
    </label>
  );
}

// ---- export ------------------------------------------------------------------------------------

export function FullExport() {
  const t = useT();
  const lang = useLang();
  const [plan, setPlan] = useState<BackupPlan | null>(null);
  const [inc, setInc] = useState<BackupInclude | null>(null);
  const [target, setTarget] = useState<BackupTarget | null>(null);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const progress = useProgress();

  const fail = useEffectEvent((e: unknown) => setError(errorText(e, t)));
  useEffect(() => {
    backupApi
      .plan()
      .then((p) => {
        setPlan(p);
        setInc(defaultInclude(p));
        setTarget(p.targets.find((x) => x.kind === 'removable') ?? null);
      })
      .catch(fail);
  }, []);

  if (!plan || !inc) return error ? <p className="error small">{error}</p> : <p className="muted small">…</p>;
  const sizes = partBytes(plan);
  const total = selectionBytes(plan, inc);
  const space = spaceState(target?.free, total);
  const set = (k: keyof BackupInclude) => (v: boolean) => setInc({ ...inc, [k]: v });
  const size = (n: number) => formatBytes(n, lang);

  const run = async () => {
    const blocker = exportBlocker(password, repeat);
    if (blocker) {
      setError(t(blocker));
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await backupApi.exportFull(inc, inc.settings ? collectSettings(localStorage) : null, password || null, target?.path ?? null);
      if (r) {
        recordInfo('undo.backup.export');
        setMessage(t('fullBackup.saved', { path: r.path, size: size(r.bytes) }) + (r.free != null ? ` ${t('fullBackup.savedFree', { free: size(r.free) })}` : ''));
      }
    } catch (e) {
      const text = jobError(e, t);
      if (text) setError(text);
      else setMessage(t('fullBackup.cancelled'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fb-section">
      <p className="muted small">{t('fullBackup.intro')}</p>
      <div className="fb-parts">
        <Check checked disabled label={t('fullBackup.part.user')} detail={size(sizes.user)} />
        <Check checked={inc.settings} onChange={set('settings')} label={t('fullBackup.part.settings')} />
        {plan.sessions > 0 && <Check checked={inc.sessions} onChange={set('sessions')} label={t('fullBackup.part.sessions', { n: plan.sessions })} />}
        {plan.slides > 0 && <Check checked={inc.slides} onChange={set('slides')} label={t('fullBackup.part.slides', { n: plan.slides })} detail={size(sizes.slides)} />}
        {plan.shows > 0 && <Check checked={inc.shows} onChange={set('shows')} label={t('fullBackup.part.shows', { n: plan.shows })} detail={size(sizes.shows)} />}
        {plan.books.length > 0 && <Check checked={inc.books} onChange={set('books')} label={t('fullBackup.part.books', { n: plan.books.length })} detail={size(sizes.books)} />}
        {plan.modules.length > 0 && (
          <Check checked={inc.modules} onChange={set('modules')} label={t('fullBackup.part.modules', { n: plan.modules.length })} detail={`${size(sizes.modules)} · ${t('fullBackup.part.modulesHint')}`} />
        )}
      </div>
      <p className="small">{t('fullBackup.total', { size: size(total) })}</p>
      <p className="muted small">{t('fullBackup.notIncluded')}</p>

      <div className="fb-targets" role="radiogroup" aria-label={t('fullBackup.target')}>
        <span className="fb-label">{t('fullBackup.target')}</span>
        {plan.targets.map((x) => (
          <button key={x.path} type="button" role="radio" aria-checked={target?.path === x.path} className={`fb-target${target?.path === x.path ? ' on' : ''}`} onClick={() => setTarget(x)} title={x.path}>
            <span>{x.name}</span>
            {x.free != null && <span className="fb-free">{t('fullBackup.target.free', { free: size(x.free) })}</span>}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={target == null} className={`fb-target${target == null ? ' on' : ''}`} onClick={() => setTarget(null)}>
          {t('fullBackup.target.other')}
        </button>
      </div>
      {!plan.targets.some((x) => x.kind === 'removable') && <p className="muted small">{t('fullBackup.target.none')}</p>}
      {target && (space === 'tight' || space === 'insufficient') && (
        <p className={space === 'insufficient' ? 'error small' : 'small fb-warn'}>{t(`fullBackup.space.${space}`, { free: size(target.free ?? 0) })}</p>
      )}

      <label>
        {t('backup.password')}
        <input type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
      </label>
      {password && (
        <label>
          {t('backup.passwordRepeat')}
          <input type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
        </label>
      )}
      <p className="muted small">{t('backup.passwordHint')}</p>
      {target?.kind === 'cloud' && !password && <p className="small fb-warn">{t('fullBackup.cloudNoPassword')}</p>}
      {busy ? (
        <ProgressBar progress={progress} onCancel={() => void backupApi.cancel()} />
      ) : (
        <div className="backup-actions">
          <button type="button" className="primary" disabled={space === 'insufficient' && target != null} onClick={() => void run()}>
            {t('fullBackup.save')}
          </button>
        </div>
      )}
      {message && <p className="success small">{message}</p>}
      {error && <p className="error small">{error}</p>}
      <AutoBackup plan={plan} />
      <p className="muted small">{t('fullBackup.syncSoon')}</p>
    </div>
  );
}

// ---- automatic backup --------------------------------------------------------------------------

const EVERY = [0, 1, 3, 7, 14, 30];
const KEEP = [1, 3, 5, 10, 20];

function AutoBackup({ plan }: { plan: BackupPlan }) {
  const t = useT();
  const lang = useLang();
  const [v, setV] = useState<AutoView | null>(null);
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => void backupApi.autoGet().then(setV).catch(() => undefined);
    load();
    let off: (() => void) | null = null;
    let gone = false;
    void listenBackupAuto(load)
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => undefined);
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  if (!v) return null;

  const save = (patch: Partial<AutoView> & { password?: string }) =>
    backupApi
      .autoSet({ enabled: v.enabled, everyDays: v.everyDays, onQuit: v.onQuit, keep: v.keep, modules: v.modules, ...patch })
      .then(setV)
      .catch((e) => setError(errorText(e, t)));
  const pick = (dir: string | null) =>
    backupApi
      .autoPickFolder(dir)
      .then((r) => r && setV(r))
      .catch((e) => setError(errorText(e, t)));
  const runNow = () => {
    setError(null);
    backupApi
      .autoRunNow(collectSettings(localStorage))
      .then(setV)
      .catch((e) => {
        const text = jobError(e, t);
        if (text) setError(text);
      });
  };
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const status = autoStatusLine(v);
  const next = nextAutoAt(v, Date.now());

  return (
    <details className="fb-auto" open={v.enabled}>
      <summary>{t('fullBackup.auto.title')}</summary>
      <p className="muted small">{t('fullBackup.auto.intro')}</p>
      <div className="fb-row">
        <span className="fb-label">{t('fullBackup.auto.folder')}</span>
        <span className="backup-file" title={v.folder ?? ''}>
          {v.folder ?? '—'}
        </span>
        <button type="button" onClick={() => void pick(null)}>
          {t('fullBackup.auto.chooseFolder')}
        </button>
      </div>
      {!v.folder && plan.targets.length > 0 && (
        <div className="fb-targets">
          {plan.targets.map((x) => (
            <button key={x.path} type="button" className="fb-target" onClick={() => void pick(x.path)} title={x.path}>
              {x.name}
            </button>
          ))}
        </div>
      )}
      {inCloud(v.folder, plan.targets) && !v.hasPassword && <p className="small fb-warn">{t('fullBackup.cloudNoPassword')}</p>}
      <Check checked={v.enabled} disabled={!v.folder} onChange={(enabled) => void save({ enabled })} label={t('fullBackup.auto.enabled')} />
      <div className="fb-row">
        <label className="fb-inline">
          {t('fullBackup.auto.everyLabel')}
          <select value={v.everyDays} onChange={(e) => void save({ everyDays: Number(e.target.value) })}>
            {EVERY.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? t('fullBackup.auto.onlyQuit') : n === 1 ? t('fullBackup.auto.daily') : t('fullBackup.auto.every', { n })}
              </option>
            ))}
          </select>
        </label>
        <label className="fb-inline">
          {t('fullBackup.auto.keepLabel')}
          <select value={v.keep} onChange={(e) => void save({ keep: Number(e.target.value) })}>
            {KEEP.map((n) => (
              <option key={n} value={n}>
                {n === 1 ? t('fullBackup.auto.keepOne') : t('fullBackup.auto.keep', { n })}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Check checked={v.onQuit} onChange={(onQuit) => void save({ onQuit })} label={t('fullBackup.auto.onQuit')} />
      {plan.modules.length > 0 && <Check checked={v.modules} onChange={(modules) => void save({ modules })} label={t('fullBackup.auto.modules')} />}
      {v.hasPassword ? (
        <div className="fb-row">
          <span className="small">{t('fullBackup.auto.passwordSet')}</span>
          <button type="button" onClick={() => void save({ password: '' })}>
            {t('fullBackup.auto.passwordRemove')}
          </button>
        </div>
      ) : (
        <>
          <div className="fb-row">
            <input type="password" aria-label={t('fullBackup.auto.password')} placeholder={t('fullBackup.auto.password')} value={pw} autoComplete="new-password" onChange={(e) => setPw(e.target.value)} />
            <button
              type="button"
              disabled={!pw}
              onClick={() => {
                void save({ password: pw });
                setPw('');
              }}
            >
              {t('fullBackup.auto.passwordSave')}
            </button>
          </div>
          <p className="muted small">{t('fullBackup.auto.cloudHint')}</p>
          <p className="muted small">{t('fullBackup.auto.passwordLocal')}</p>
        </>
      )}
      <div className="fb-row">
        <span className="small" role="status">
          {t(status.key, status.vars?.when != null ? { when: when(Number(status.vars.when)) } : undefined)}
          {next != null && v.folderOk && !v.running && ` · ${t('fullBackup.auto.next', { when: when(Math.max(next, Date.now())) })}`}
        </span>
        <button type="button" disabled={!v.folder || v.running} onClick={runNow}>
          {t('fullBackup.auto.runNow')}
        </button>
      </div>
      {v.status.lastPath && v.status.lastBytes != null && (
        <p className="muted small backup-file" title={v.status.lastPath}>
          {v.status.lastPath} · {formatBytes(v.status.lastBytes, lang)}
        </p>
      )}
      {v.status.lastError && status.key === 'fullBackup.auto.failed' && <p className="error small">{jobError(v.status.lastError, t) ?? v.status.lastError}</p>}
      {error && <p className="error small">{error}</p>}
    </details>
  );
}

// ---- restore -----------------------------------------------------------------------------------

/** Audiobook places, bookmarks and listening time entries of a backup (AB4). */
function audiobookCount(c: { audiobooks?: number; audiobookBookmarks?: number; listening?: number }): number {
  return (c.audiobooks ?? 0) + (c.audiobookBookmarks ?? 0) + (c.listening ?? 0);
}

function PreviewList({ p }: { p: BackupPreview }) {
  const t = useT();
  const lang = useLang();
  const c = p.counts as Record<string, number>;
  const size = (n: number) => formatBytes(n, lang);
  const date = p.createdAt ? new Date(p.createdAt).toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' }) : null;
  return (
    <div className="fb-preview">
      {date && <p className="small">{p.appVersion ? t('fullBackup.from', { date, version: p.appVersion }) : t('fullBackup.fromShort', { date })}</p>}
      <p className="small">
        {t(p.kind === 'socinusBible' ? 'backup.mobileContents' : 'backup.contents', { ...c })}
        {(c.memory ?? 0) > 0 && ` · ${t('memory.backupCount', { n: c.memory ?? 0 })}`}
      </p>
      {audiobookCount(c) > 0 && <p className="small">{t('fullBackup.audiobooks', { audiobooks: c.audiobooks ?? 0, audiobookBookmarks: c.audiobookBookmarks ?? 0, listening: c.listening ?? 0 })}</p>}
      {p.kind === 'full' && (
        <ul className="small muted">
          {p.settings > 0 && <li>{t('fullBackup.settingsCount', { n: p.settings })}</li>}
          {p.sessions > 0 && <li>{t('fullBackup.part.sessions', { n: p.sessions })}</li>}
          {p.slides > 0 && <li>{t('fullBackup.part.slides', { n: p.slides })}</li>}
          {p.shows > 0 && <li>{t('fullBackup.part.shows', { n: p.shows })}</li>}
          {p.books.length > 0 && <li>{t('fullBackup.part.books', { n: p.books.length })} · {size(p.books.reduce((a, b) => a + b.size, 0))}</li>}
          {p.modules.length > 0 && <li>{t('fullBackup.part.modules', { n: p.modules.length })} · {size(p.modules.reduce((a, b) => a + b.size, 0))}</li>}
        </ul>
      )}
    </div>
  );
}

export function Restore({ report }: { report?: (r: NonNullable<BackupPreview['report']>) => ReactNode }) {
  const t = useT();
  const lang = useLang();
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [password, setPassword] = useState('');
  const [inc, setInc] = useState<BackupInclude | null>(null);
  const [mode, setMode] = useState<ImportMode>('merge');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<RestoreResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const progress = useProgress();

  const fail = (e: unknown) => {
    const text = jobError(e, t);
    if (text) setError(text);
    else setMessage(t('fullBackup.cancelled'));
  };

  const loadPreview = async (pw: string | null) => {
    const p = await backupApi.preview(pw);
    setPreview(p);
    setInc(restoreInclude(p));
  };

  const choose = async () => {
    setError(null);
    setMessage(null);
    setDone(null);
    setPreview(null);
    setConfirm(false);
    try {
      const f = await backupApi.pick();
      if (!f) return;
      setPicked(f);
      setPassword('');
      if (!f.encrypted) await loadPreview(null);
    } catch (e) {
      fail(e);
    }
  };

  const run = async () => {
    if (!preview || !inc) return;
    if (mode === 'replace' && !confirm) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setError(null);
    setConfirm(false);
    try {
      const r = await backupApi.restore(mode, inc, picked?.encrypted ? password : null, inc?.settings ? collectSettings(localStorage) : null);
      setDone(r);
      recordInfo('undo.backup.restore', { n: countTotal(r.counts as unknown as Record<string, number>) + r.books + r.modules + r.slides + r.shows + r.sessions });
      if (r.settings) applySettings(localStorage, r.settings, mode);
      if (needsReload(preview, inc)) {
        setMessage(t('fullBackup.reloading'));
        setTimeout(() => void backupApi.reloadAll().catch(() => location.reload()), 1500);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const choices = preview ? restoreChoices(preview) : [];
  const set = (k: keyof BackupInclude) => (v: boolean) => inc && setInc({ ...inc, [k]: v });
  const partLabel = (k: keyof BackupInclude): string => {
    if (!preview) return '';
    switch (k) {
      case 'settings':
        return t('fullBackup.part.settings');
      case 'sessions':
        return t('fullBackup.part.sessions', { n: preview.sessions });
      case 'slides':
        return t('fullBackup.part.slides', { n: preview.slides });
      case 'shows':
        return t('fullBackup.part.shows', { n: preview.shows });
      case 'books':
        return t('fullBackup.part.books', { n: preview.books.length });
      case 'modules':
        return t('fullBackup.part.modules', { n: preview.modules.length });
    }
  };

  return (
    <div className="fb-section">
      {!picked && <p className="muted small">{t('fullBackup.restoreIntro')}</p>}
      <div className="backup-actions">
        <button type="button" disabled={busy} onClick={() => void choose()}>
          {t('fullBackup.choose')}
        </button>
        {picked && (
          <span className="backup-file" title={picked.name}>
            {picked.name} · {t(`fullBackup.fileKind.${picked.kind}`)} · {formatBytes(picked.size, lang)}
          </span>
        )}
      </div>
      {picked?.encrypted && !preview && (
        <>
          <p className="small">{t('backup.encrypted')}</p>
          <label>
            {t('backup.passwordEnter')}
            <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="backup-actions">
            <button type="button" disabled={!password || busy} onClick={() => void loadPreview(password).catch(fail)}>
              {t('fullBackup.showContents')}
            </button>
          </div>
        </>
      )}
      {preview && !done && (
        <>
          <PreviewList p={preview} />
          {picked && !picked.encrypted && preview.kind !== 'socinusBible' && <p className="muted small">{t('fullBackup.unencrypted')}</p>}
          {preview.report && report?.(preview.report)}
          {choices.length > 0 && inc && (
            <fieldset className="fb-parts">
              <legend className="fb-label">{t('fullBackup.restoreParts')}</legend>
              {choices.map((k) => (
                <Check key={k} checked={inc[k]} onChange={set(k)} label={partLabel(k)} />
              ))}
            </fieldset>
          )}
          <fieldset className="backup-mode">
            <label>
              <input type="radio" checked={mode === 'merge'} onChange={() => (setMode('merge'), setConfirm(false))} /> {t('backup.merge')}
            </label>
            <label>
              <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /> {t('backup.replace')}
            </label>
          </fieldset>
          {mode === 'replace' && <p className="muted small">{t('fullBackup.replaceSync')}</p>}
          {confirm && (
            <p className="small fb-warn" role="alert">
              {t('fullBackup.replaceWarn')}
            </p>
          )}
          {busy ? (
            <ProgressBar progress={progress} onCancel={preview.kind === 'full' ? () => void backupApi.cancel() : undefined} />
          ) : (
            <div className="backup-actions">
              <button type="button" className="primary" onClick={() => void run()}>
                {confirm ? t('fullBackup.replaceConfirm') : t('fullBackup.restore')}
              </button>
            </div>
          )}
        </>
      )}
      {done && (
        <div className="success small" role="status">
          <p>{t('fullBackup.restored', { ...(done.counts as unknown as Record<string, number>) })}</p>
          {done.books + done.modules + done.slides + done.sessions > 0 && (
            <p>{t('fullBackup.restoredMore', { books: done.books, modules: done.modules, slides: done.slides, sessions: done.sessions })}</p>
          )}
          {done.shows > 0 && <p>{t('fullBackup.restoredShows', { n: done.shows })}</p>}
          {done.showsBeside > 0 && <p>{t('fullBackup.showsBeside', { n: done.showsBeside })}</p>}
          {done.skippedModules > 0 && <p className="muted">{t('fullBackup.skipped', { n: done.skippedModules })}</p>}
          {(done.warnings?.length ?? 0) > 0 && <p className="error small">{t('fullBackup.restoreWarnings', { n: done.warnings.length })}</p>}
          {(done.counts.customPlansSkipped ?? 0) > 0 && <p className="muted">{t('backup.plansSkipped', { n: done.counts.customPlansSkipped ?? 0 })}</p>}
          {(done.counts.categoriesSkipped ?? 0) > 0 && <p className="muted">{t('bookmarks.categoriesSkipped', { n: done.counts.categoriesSkipped ?? 0 })}</p>}
          {(done.counts.searchesSkipped ?? 0) > 0 && <p className="muted">{t('backup.searchesSkipped', { n: done.counts.searchesSkipped ?? 0 })}</p>}
          {(done.counts.booksSkipped ?? 0) > 0 && <p className="muted">{t('book.backupSkipped', { n: done.counts.booksSkipped ?? 0 })}</p>}
          {(done.counts.kept ?? 0) > 0 && <p className="muted backup-kept">{t('backup.kept', { n: done.counts.kept ?? 0 })}</p>}
          {(done.counts.memory ?? 0) > 0 && <p className="muted">{t('memory.backupCount', { n: done.counts.memory ?? 0 })}</p>}
          {audiobookCount(done.counts) > 0 && (
            <p className="muted">{t('fullBackup.audiobooks', { audiobooks: done.counts.audiobooks ?? 0, audiobookBookmarks: done.counts.audiobookBookmarks ?? 0, listening: done.counts.listening ?? 0 })}</p>
          )}
        </div>
      )}
      {message && <p className="small">{message}</p>}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
