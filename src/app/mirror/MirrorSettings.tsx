/**
 * Settings › General › Markdown folder (V040 §2): the one-way mirror of the notes into a folder the
 * user picks in the native dialog (never automated). Off by default; studies and sermons optional.
 */
import { useEffect, useState } from 'react';
import { inTauri } from '../../ipc/api';
import { listenMirror, mirrorApi, type MirrorView } from '../../ipc/notelinks';
import { useT } from '../i18n';
import { useSettings } from '../store';
import '../../panels/notes/linkTexts';

/** Rust error codes (`[mirror:…]`) in plain words. */
export function mirrorError(e: unknown, t: (key: string) => string): string {
  const s = String(e);
  if (s.includes('[mirror:folder-missing]')) return t('mirror.folderMissing');
  if (s.includes('[mirror:no-folder]')) return t('mirror.noFolder');
  return s;
}

function Switch({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`set-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

export function MirrorSettings() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [v, setV] = useState<MirrorView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!inTauri()) return;
    const load = () => void mirrorApi.get().then(setV).catch(() => undefined);
    load();
    let off: (() => void) | undefined;
    let live = true;
    void listenMirror(load).then((f) => {
      if (live) off = f;
      else f();
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const call = async (p: Promise<MirrorView | null>) => {
    setBusy(true);
    try {
      const r = await p;
      if (r) setV(r);
      setError(null);
    } catch (e) {
      setError(mirrorError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const set = (patch: Partial<Pick<MirrorView, 'enabled' | 'studies' | 'sermons'>>) => {
    if (!v) return;
    void call(mirrorApi.set({ enabled: v.enabled, studies: v.studies, sermons: v.sermons, lang, ...patch }));
  };

  const status = v?.status;
  const lastError = status?.lastError ? mirrorError(status.lastError, t) : null;
  return (
    <>
      <div className="set-group-title">{t('mirror.title')}</div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mirror.enabled')}</div>
          <div className="set-hint">{t('mirror.hint')}</div>
        </div>
        <div className="set-control">
          <Switch label={t('mirror.enabled')} checked={!!v?.enabled} disabled={!v?.folder || busy} onChange={(on) => set({ enabled: on })} />
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-text">
          <div className="set-label">{t('mirror.folder')}</div>
          <div className="set-hint">
            {v?.folder ?? t('mirror.noFolder')}
            {v?.folder && !v.folderOk && <> · {t('mirror.folderMissing')}</>}
          </div>
        </div>
        <div className="set-control">
          <button type="button" className="set-button" disabled={!inTauri() || busy} onClick={() => void call(mirrorApi.pickFolder(lang))}>
            {t('mirror.choose')}
          </button>
        </div>
      </div>
      {v?.folder && (
        <>
          <div className="set-row">
            <div className="set-row-text">
              <div className="set-label">{t('mirror.studies')}</div>
            </div>
            <div className="set-control">
              <Switch label={t('mirror.studies')} checked={v.studies} disabled={busy} onChange={(on) => set({ studies: on })} />
            </div>
          </div>
          <div className="set-row">
            <div className="set-row-text">
              <div className="set-label">{t('mirror.sermons')}</div>
            </div>
            <div className="set-control">
              <Switch label={t('mirror.sermons')} checked={v.sermons} disabled={busy} onChange={(on) => set({ sermons: on })} />
            </div>
          </div>
          <div className="set-row">
            <div className="set-row-text">
              <div className="set-hint">
                {status?.lastAt != null ? t('mirror.status', { n: status.files, date: new Date(status.lastAt).toLocaleString(lang) }) : ''}
              </div>
              {(error || lastError) && <div className="set-hint error">{error ?? lastError}</div>}
            </div>
            <div className="set-control">
              <button type="button" className="set-button" disabled={!v.enabled || busy} onClick={() => void call(mirrorApi.runNow())}>
                {t('mirror.runNow')}
              </button>
              <button type="button" className="set-button" disabled={!v.folderOk} onClick={() => void mirrorApi.openFolder().catch((e: unknown) => setError(mirrorError(e, t)))}>
                {t('mirror.open')}
              </button>
            </div>
          </div>
        </>
      )}
      {!v?.folder && error && <p className="set-hint error">{error}</p>}
    </>
  );
}
