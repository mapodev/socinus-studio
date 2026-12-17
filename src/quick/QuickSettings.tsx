/**
 * Settings → General → Quick lookup and menu bar (FEATURES N44): hotkey on/off and its key
 * combination (recorded from a key press, checked by Rust: reserved by the system, needs a
 * modifier, already used by another program), the menu-bar/tray icon and "keep running".
 */
import { useEffect, useEffectEvent, useState } from 'react';
import { inTauri, listenAll, quickApi, QUICK_SETTINGS, type QuickSettings as Settings, type QuickStatus } from '../ipc/api';
import { useT } from '../app/i18n';
import { PLATFORM } from '../app/platform';
import { formatShortcut, shortcutFromEvent } from './hotkey';
import './texts';
import './quickSettings.css';
import { recordQuick, RUST_SETTINGS_CHANGED } from '../app/undo/handlers/settings';

const MAC = PLATFORM === 'macos';

function Switch({ checked, label, onChange, disabled }: { checked: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`set-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

/** Localized reason a hotkey cannot be used. */
export function problemText(code: string, t: (k: string, v?: Record<string, string | number>) => string): string {
  if (code.startsWith('reserved:')) return t('settings.quick.problem.reserved', { what: code.slice('reserved:'.length) });
  return t(`settings.quick.problem.${code}`);
}

export function QuickSettingsSection() {
  const t = useT();
  const [status, setStatus] = useState<QuickStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const save = (next: Settings) => {
    if (status) recordQuick(status.settings, next);
    return quickApi.set(next).then(setStatus).catch(() => undefined);
  };
  const saveRecorded = useEffectEvent((next: Settings) => save(next));

  useEffect(() => {
    if (!inTauri()) return;
    const load = () => void quickApi.status().then(setStatus).catch(() => undefined);
    load();
    let stop: (() => void) | undefined;
    let gone = false;
    void listenAll(QUICK_SETTINGS, load)
      .then((u) => (gone ? u() : (stop = u)))
      .catch(() => undefined);
    window.addEventListener(RUST_SETTINGS_CHANGED, load);
    return () => {
      gone = true;
      stop?.();
      window.removeEventListener(RUST_SETTINGS_CHANGED, load);
    };
  }, []);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecording(false);
        return;
      }
      const accel = shortcutFromEvent(e);
      if (!accel || !status) return;
      setRecording(false);
      void saveRecorded({ ...status.settings, hotkey: accel, hotkeyEnabled: true });
    };
    // Capture phase: before the settings dialog closes on Escape or the app runs a shortcut.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, status]);

  if (!inTauri() || !status) return null;
  const s = status.settings;
  const mod = MAC ? '⌘' : 'Ctrl+';

  return (
    <>
      <div className="set-group-title">{t('settings.quick')}</div>
      <Row label={t('settings.quick.hotkey')} hint={t('settings.quick.hotkeyHint', { mod })}>
        <div className="set-font">
          <Switch label={t('settings.quick.hotkey')} checked={s.hotkeyEnabled} onChange={(v) => void save({ ...s, hotkeyEnabled: v })} />
          <button type="button" className={`set-button qk-hotkey${recording ? ' on' : ''}`} disabled={!s.hotkeyEnabled} onClick={() => setRecording((r) => !r)} title={t('settings.quick.record')}>
            {recording ? t('settings.quick.recording') : <kbd>{formatShortcut(s.hotkey, MAC)}</kbd>}
          </button>
          {s.hotkey !== status.defaultHotkey && (
            <button type="button" className="set-button" onClick={() => void save({ ...s, hotkey: status.defaultHotkey, hotkeyEnabled: true })}>
              {t('settings.quick.reset')}
            </button>
          )}
        </div>
      </Row>
      {status.hotkeyProblem && (
        <div className="set-hint error qk-problem" role="alert">
          {problemText(status.hotkeyProblem, t)}
        </div>
      )}
      <Row label={t(MAC ? 'settings.quick.tray' : 'settings.quick.trayWin')} hint={t('settings.quick.trayHint')}>
        <Switch label={t(MAC ? 'settings.quick.tray' : 'settings.quick.trayWin')} checked={s.trayEnabled} onChange={(v) => void save({ ...s, trayEnabled: v })} />
      </Row>
      {status.trayProblem && (
        <div className="set-hint error qk-problem" role="alert">
          {t('settings.quick.trayProblem', { error: status.trayProblem })}
        </div>
      )}
      <Row label={t('settings.quick.keep')} hint={t('settings.quick.keepHint')}>
        <Switch label={t('settings.quick.keep')} checked={s.keepRunning} disabled={!s.trayEnabled} onChange={(v) => void save({ ...s, keepRunning: v })} />
      </Row>
    </>
  );
}
