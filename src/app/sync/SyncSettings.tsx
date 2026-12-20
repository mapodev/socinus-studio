/**
 * Settings › Sync (0.4.0): link this installation to a `.sscloud` file in a cloud folder (create
 * or open, optional encryption, join preview), then status, devices and conflicts. Loaded lazily
 * by the settings dialog. Folder and file dialogs open only on the user's click (Rust shows them).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Cloud, FolderOpen, RefreshCw } from 'lucide-react';
import {
  inTauri,
  listenSyncStatus,
  syncApi,
  type SyncConflict,
  type SyncDevice,
  type SyncInspect,
  type SyncStatus,
  type SyncTarget,
} from '../../ipc/api';
import { plural, useT } from '../i18n';
import { useSettings } from '../store';
import { useUserDataChanged } from '../userData';
import { copyReason, defaultDeviceName, errorKey, fileName, folderOf, needsAttention, passphraseProblem, previewTotals, providerOf, PROVIDERS, type Provider } from './logic';
import './texts';
import './indicatorTexts'; // `sync.state.*`
import './sync.css';
import { confirmPart, confirmStep } from '../confirm';
import { PhoneConnect } from './PhoneConnect';
import { useSandboxed } from '../sandbox';

type T = ReturnType<typeof useT>;

const PROVIDER_NAMES: Record<Provider, string> = {
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
  icloud: 'iCloud Drive',
  gdrive: 'Google Drive',
  nextcloud: 'Nextcloud',
  syncthing: 'Syncthing',
};

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      {children && <div className="set-control">{children}</div>}
    </div>
  );
}

function errText(t: T, e: unknown): string {
  const { key, code } = errorKey(e);
  return t(key, { code });
}

function Guide() {
  const t = useT();
  return (
    <details className="sync-guide">
      <summary>{t('sync.guide')}</summary>
      <ul>
        {PROVIDERS.map((p) => (
          <li key={p}>{t(`sync.guide.${p}`)}</li>
        ))}
      </ul>
      <p className="set-hint">{t('sync.guide.status')}</p>
    </details>
  );
}

function Passphrase({ value, again, onChange, onAgain, twice }: { value: string; again: string; onChange: (v: string) => void; onAgain: (v: string) => void; twice: boolean }) {
  const t = useT();
  const problem = twice && value ? passphraseProblem(value, again) : null;
  return (
    <div className="sync-pass">
      <input type="password" autoComplete="new-password" maxLength={256} aria-label={t('sync.passphrase')} placeholder={t('sync.passphrase')} value={value} onChange={(e) => onChange(e.target.value)} />
      {twice && (
        <input type="password" autoComplete="new-password" maxLength={256} aria-label={t('sync.passphraseAgain')} placeholder={t('sync.passphraseAgain')} value={again} onChange={(e) => onAgain(e.target.value)} />
      )}
      {problem && again && <div className="sync-problem">{t(`sync.pp.${problem}`)}</div>}
      {twice && <div className="set-hint">{t('sync.passphraseWarn')}</div>}
    </div>
  );
}

/** The wizard: create or open, place, device name, encryption, preview, start. */
function Setup({ onLinked }: { onLinked: (s: SyncStatus) => void }) {
  const t = useT();
  // App Sandbox: an existing sync file is picked by its folder (`commands/sync.rs` pick_file).
  const sandboxed = useSandboxed();
  const [mode, setMode] = useState<'create' | 'open' | null>(null);
  const [targets, setTargets] = useState<SyncTarget[] | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [name, setName] = useState(() => defaultDeviceName(typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent));
  // audit F7: a new set is encrypted unless the user turns encryption off on purpose
  const [encrypt, setEncrypt] = useState(true);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [inspect, setInspect] = useState<SyncInspect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode) syncApi.targets().then(setTargets).catch(() => setTargets([]));
  }, [mode]);

  const check = useCallback(
    async (path: string, passphrase?: string) => {
      setError(null);
      setInspect(null);
      try {
        const r = await syncApi.inspect(path, passphrase);
        setInspect(r);
        if (!r.valid && r.error) setError(errText(t, r.error));
      } catch (e) {
        setError(errText(t, e));
      }
    },
    [t],
  );

  const chooseTarget = (target: SyncTarget) => {
    setError(null);
    if (mode === 'open' || target.existing) {
      setMode('open');
      setFile(target.existing);
      if (target.existing) void check(target.existing);
    } else {
      setFolder(target.path);
    }
  };

  const pickOther = async () => {
    setError(null);
    try {
      if (mode === 'create') {
        const f = await syncApi.pickFolder();
        if (f) setFolder(f);
      } else {
        const f = await syncApi.pickFile();
        if (f) {
          setFile(f);
          void check(f);
        }
      }
    } catch (e) {
      setError(errText(t, e));
    }
  };

  const needPass = mode === 'open' && (inspect?.encrypted ?? false);
  const passOk = mode === 'create' ? !encrypt || passphraseProblem(pass, again) === null : !needPass || pass.length > 0;
  const ready = !busy && name.trim().length > 0 && passOk && (mode === 'create' ? !!folder : !!file && (inspect?.valid ?? false));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = mode === 'create' ? await syncApi.create(folder!, name.trim(), encrypt ? pass : null, !encrypt) : await syncApi.join(file!, name.trim(), needPass ? pass : null);
      setPass('');
      setAgain('');
      onLinked(s);
    } catch (e) {
      setError(errText(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (!mode) {
    return (
      <>
        <p className="set-hint sync-intro">{t('sync.intro')}</p>
        <div className="sync-choice">
          <button type="button" className="sync-card" onClick={() => setMode('create')}>
            <strong>{t('sync.create')}</strong>
            <span>{t('sync.createHint')}</span>
          </button>
          <button type="button" className="sync-card" onClick={() => setMode('open')}>
            <strong>{t('sync.open')}</strong>
            <span>{t('sync.openHint')}</span>
          </button>
        </div>
        <Guide />
      </>
    );
  }

  const totals = previewTotals(inspect?.preview ?? null);
  const chosen = mode === 'create' ? folder : file;
  return (
    <>
      <div className="set-group-title">{t(mode === 'create' ? 'sync.create' : 'sync.open')}</div>
      <div className="set-label">{t('sync.folders')}</div>
      <div className="sync-targets">
        {targets?.length === 0 && <p className="set-hint">{t('sync.noFolders')}</p>}
        {targets?.map((tg) => {
          const on = chosen != null && (chosen === tg.path || chosen === tg.existing);
          const p = providerOf(tg.name);
          return (
            <button key={tg.path} type="button" className={`sync-card sync-target${on ? ' on' : ''}`} aria-pressed={on} onClick={() => chooseTarget(tg)}>
              <Cloud size={16} aria-hidden />
              <strong>{p ? PROVIDER_NAMES[p] : tg.name}</strong>
              <span className="sync-path">{tg.path}</span>
              {tg.existing && <span className="sync-tag">{t('sync.hasFile')}</span>}
            </button>
          );
        })}
        <button type="button" className="sync-card sync-target" onClick={() => void pickOther()}>
          <FolderOpen size={16} aria-hidden />
          <strong>{t(mode === 'create' ? 'sync.otherFolder' : sandboxed ? 'sync.otherFileFolder' : 'sync.otherFile')}</strong>
        </button>
      </div>
      {chosen && (
        <p className="set-hint">
          {t('sync.chosen')}: <span className="sync-path">{mode === 'create' ? chosen : `${fileName(chosen)} · ${folderOf(chosen)}`}</span>
        </p>
      )}
      <Row label={t('sync.deviceName')} hint={t('sync.deviceNameHint')}>
        <input type="text" maxLength={80} value={name} aria-label={t('sync.deviceName')} onChange={(e) => setName(e.target.value)} />
      </Row>
      {mode === 'create' && (
        <Row label={t('sync.encrypt')} hint={t('sync.encryptHint')}>
          <button type="button" role="switch" aria-checked={encrypt} aria-label={t('sync.encrypt')} className={`set-switch${encrypt ? ' on' : ''}`} onClick={() => setEncrypt(!encrypt)}>
            <span />
          </button>
        </Row>
      )}
      {mode === 'create' && encrypt && <Passphrase value={pass} again={again} onChange={setPass} onAgain={setAgain} twice />}
      {mode === 'create' && !encrypt && (
        <p className="set-hint sync-plain-warn" data-testid="sync-plain-choice">
          <AlertTriangle size={14} aria-hidden /> {t('sync.plainChoice')}
        </p>
      )}
      {needPass && (
        <div className="sync-pass-row">
          <Passphrase value={pass} again="" onChange={setPass} onAgain={() => {}} twice={false} />
          <button type="button" className="set-button" disabled={!pass} onClick={() => file && void check(file, pass)}>
            {t('sync.check')}
          </button>
        </div>
      )}
      {(mode === 'create' ? !!folder : !!inspect?.valid) && (
        <div className="sync-preview">
          <div className="set-label">{t('sync.preview')}</div>
          <div className="set-hint">{mode === 'create' ? t('sync.previewCreate') : t('sync.previewLine', { here: totals.toHere, file: totals.toFile, matched: totals.matched })}</div>
          {inspect && inspect.devices.length > 0 && <div className="set-hint">{t('sync.devicesInFile', { names: inspect.devices.join(', ') })}</div>}
        </div>
      )}
      {error && <p className="sync-problem" role="alert">{error}</p>}
      <div className="sync-actions">
        <button type="button" className="set-button" onClick={() => { setMode(null); setFolder(null); setFile(null); setInspect(null); setError(null); }}>
          {t('sync.back')}
        </button>
        <button type="button" className="set-button sync-primary" disabled={!ready} onClick={() => void start()}>
          {t('sync.start')}
        </button>
      </div>
      <Guide />
    </>
  );
}

function StatusLine({ s }: { s: SyncStatus }) {
  const t = useT();
  const lang = useSettings((x) => x.uiLang);
  const date = (ms: number) => new Date(ms).toLocaleString(lang);
  const warn = needsAttention(s);
  return (
    <div className={`sync-status${warn ? ' warn' : ''}`} role="status">
      <div className="sync-state">
        {warn ? <AlertTriangle size={15} aria-hidden /> : <Cloud size={15} aria-hidden />}
        <strong>{s.userPaused ? t('syncInd.short.paused') : t(`sync.state.${s.state}`)}</strong>
      </div>
      {s.userPaused && <div className="set-hint">{t('syncInd.long.paused')}</div>}
      {s.rejoin && <div className="set-hint">{t('sync.rejoinPending')}</div>}
      {s.error === 'E_WRITE' && <div className="set-hint">{t('sync.writeFailed')}</div>}
      <div className="set-hint">{s.lastSyncAt ? t('sync.lastSync', { date: date(s.lastSyncAt) }) : t('sync.never')}</div>
      {s.lastForeign && <div className="set-hint">{t('sync.lastForeign', { device: s.lastForeign[0], date: date(s.lastForeign[1]) })}</div>}
      {s.pendingChanges > 0 && <div className="set-hint">{t('sync.pending', { n: s.pendingChanges })}</div>}
      {s.unplaced > 0 && <div className="set-hint">{t('sync.unplaced', { n: s.unplaced })}</div>}
      {s.refused > 0 && <div className="set-hint">{t('sync.refused', { n: s.refused })}</div>}
      {s.siblingsWaiting > 0 && <div className="set-hint">{t(plural('sync.copiesWaiting', s.siblingsWaiting, lang), { n: s.siblingsWaiting })}</div>}
      {s.siblingsRefused > 0 && <div className="set-hint">{t(plural('sync.copiesRefused', s.siblingsRefused, lang), { n: s.siblingsRefused })}</div>}
      {(s.siblingList?.length ?? 0) > 0 && (
        <details className="sync-copies">
          <summary>{t('sync.copiesList')}</summary>
          <ul>
            {s.siblingList.map((c) => (
              <li key={c.name}>
                <span className="sync-path">{c.name}</span> – {t(`sync.copy.${copyReason(c)}`)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Devices({ own }: { own: string }) {
  const t = useT();
  const lang = useSettings((x) => x.uiLang);
  const [list, setList] = useState<SyncDevice[]>([]);
  const [rename, setRename] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(errText(t, e));
  const load = useCallback(() => void syncApi.devices().then((l) => setList(l ?? [])).catch(() => setList([])), []);
  useEffect(load, [load, own]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    // the registry changes with a finished cycle; the event at the start of one (`syncing`) would
    // only ask while the cycle holds the engine
    void listenSyncStatus((s) => {
      if (s.state !== 'syncing') load();
    })
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => undefined);
    return () => {
      gone = true;
      off?.();
    };
  }, [load]);
  return (
    <>
      <div className="set-group-title">{t('sync.devices')}</div>
      <ul className="sync-list">
        {list.map((d) => (
          <li key={d.id}>
            {rename !== null && d.own ? (
              <form
                className="sync-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  void syncApi.renameDevice(rename).then(() => { setRename(null); load(); }).catch(fail);
                }}
              >
                <input type="text" maxLength={80} value={rename} aria-label={t('sync.deviceName')} onChange={(e) => setRename(e.target.value)} />
                <button type="submit" className="set-button" disabled={!rename.trim()}>{t('sync.rename')}</button>
              </form>
            ) : (
              <span className="sync-dev">
                <strong>{d.name}</strong>
                {d.own && <span className="sync-tag">{t('sync.thisDevice')}</span>}
                {d.clockAhead && <span className="sync-tag warn">{t('sync.clockAhead')}</span>}
                <span className="set-hint">
                  {[d.app, d.platform, d.appVersion].filter(Boolean).join(' · ')}
                  {d.lastSyncAt > 0 && ` · ${new Date(d.lastSyncAt).toLocaleString(lang)}`}
                </span>
              </span>
            )}
            {d.own && rename === null && (
              <button type="button" className="set-button" onClick={() => setRename(d.name)}>{t('sync.rename')}</button>
            )}
            {!d.own && (
              <button
                type="button"
                className="set-button"
                onClick={() => {
                  setError(null);
                  void confirmStep(t('sync.forgetConfirm', { name: confirmPart(d.name) })).then((yes) => {
                    if (yes) void syncApi.forgetDevice(d.id).then(load).catch(fail);
                  });
                }}
              >
                {t('sync.forget')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="sync-problem" role="alert">{error}</p>}
    </>
  );
}

function Conflicts() {
  const t = useT();
  const lang = useSettings((x) => x.uiLang);
  const [list, setList] = useState<SyncConflict[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => void syncApi.conflicts(200).then((l) => setList(l ?? [])).catch(() => setList([])), []);
  useEffect(load, [load]);
  useUserDataChanged(['all', 'notes', 'documents'], load);
  return (
    <>
      <div className="set-group-title">{t('sync.conflicts')}</div>
      <p className="set-hint">{t('sync.conflictsHint')}</p>
      {list.length === 0 ? (
        <p className="set-hint">{t('sync.noConflicts')}</p>
      ) : (
        <ul className="sync-list">
          {list.map((c) => (
            <li key={`${c.entity}:${c.id}`}>
              <span className="sync-dev">
                <span className="sync-mark">{t('sync.conflictMark')}</span>
                <strong>{c.title || t('sync.untitled')}</strong>
                <span className="set-hint">{new Date(c.createdAt).toLocaleString(lang)}</span>
              </span>
              <button
                type="button"
                className="set-button"
                onClick={() => {
                  setError(null);
                  void syncApi.keepConflict(c.entity, c.id).then(load).catch((e) => setError(errText(t, e)));
                }}
              >
                {t('sync.keep')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="sync-problem" role="alert">{error}</p>}
    </>
  );
}

function Linked({ s, onChange }: { s: SyncStatus; onChange: (s: SyncStatus) => void }) {
  const t = useT();
  const [pass, setPass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => {
    setError(null);
    p.then(() => syncApi.status().then(onChange)).catch((e) => setError(errText(t, e)));
  };
  return (
    <>
      <StatusLine s={s} />
      {s.held > 0 && (
        <div className="sync-prompt">
          <p>{t('sync.held', { n: s.held })}</p>
          <button type="button" className="set-button" onClick={() => run(syncApi.resolveHeld(true))}>{t('sync.heldKeep')}</button>
          <button type="button" className="set-button" onClick={() => run(syncApi.resolveHeld(false))}>{t('sync.heldRemove')}</button>
        </div>
      )}
      {(s.heldDeletes ?? 0) > 0 && (
        <div className="sync-prompt">
          <p>{t('sync.heldDeletes', { n: s.heldDeletes })}</p>
          <button type="button" className="set-button" onClick={() => run(syncApi.resolveDeletes(false))}>{t('sync.heldDeletesKeep')}</button>
          <button type="button" className="set-button" onClick={() => run(syncApi.resolveDeletes(true))}>{t('sync.heldDeletesApply')}</button>
        </div>
      )}
      {s.state === 'key' && (
        <div className="sync-pass-row">
          <Passphrase value={pass} again="" onChange={setPass} onAgain={() => {}} twice={false} />
          <button type="button" className="set-button" disabled={!pass} onClick={() => { run(syncApi.setPassphrase(pass)); setPass(''); }}>
            {t('sync.enterPassphrase')}
          </button>
        </div>
      )}
      {s.repairOffered && (
        <Row label={t('sync.repair')} hint={t('sync.repairHint')}>
          <button type="button" className="set-button" onClick={() => run(syncApi.repair())}>{t('sync.repair')}</button>
        </Row>
      )}
      <Row label={t('sync.file')} hint={<span className="sync-path">{s.file}</span>}>
        <span className={`sync-tag${s.encrypted ? '' : ' warn'}`}>{t(s.encrypted ? 'sync.encrypted' : 'sync.notEncrypted')}</span>
      </Row>
      {!s.encrypted && (
        <p className="set-hint sync-plain-warn" role="note">
          <AlertTriangle size={14} aria-hidden /> {t('sync.plainWarn')}
        </p>
      )}
      <PhoneConnect key={s.file ?? ''} encrypted={s.encrypted} />
      {error && <p className="sync-problem" role="alert">{error}</p>}
      <div className="sync-actions">
        <button type="button" className="set-button sync-primary" disabled={s.state === 'syncing' || !!s.userPaused} onClick={() => run(syncApi.now())}>
          <RefreshCw size={14} aria-hidden /> {t('sync.now')}
        </button>
        <button type="button" className="set-button" aria-pressed={!!s.userPaused} onClick={() => run(syncApi.pause(!s.userPaused))}>
          {s.userPaused ? t('syncInd.resume') : t('syncInd.pause')}
        </button>
        <button type="button" className="set-button" onClick={() => void confirmStep(t('sync.unlinkConfirm')).then((yes) => {
            if (yes) run(syncApi.unlink());
          })}>
          {t('sync.unlink')}
        </button>
        <button type="button" className="set-button" title={t('sync.startOverHint')} onClick={() => void confirmStep(t('sync.startOverConfirm')).then((yes) => {
            if (yes) run(syncApi.startOver(null));
          })}>
          {t('sync.startOver')}
        </button>
      </div>
      <Devices own={s.deviceId} />
      <Conflicts />
      <Guide />
    </>
  );
}

export default function SyncSettings() {
  const t = useT();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | undefined;
    let gone = false;
    syncApi.status().then(setStatus).catch((e) => setFailed(e ?? 'E_STATUS'));
    void listenSyncStatus(setStatus)
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => undefined);
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  if (!inTauri()) return <p className="set-hint">{t('sync.desktopOnly')}</p>;
  if (!status) return failed ? <p className="sync-problem" role="alert">{errText(t, failed)}</p> : null;
  return status.linked ? <Linked s={status} onChange={setStatus} /> : <Setup onLinked={setStatus} />;
}
