/**
 * The destination (W3: one) and the stream quality: platform preset, server URL, write-only stream
 * key (keychain) and quality preset. Everything here changes only off air.
 */
import { useEffect, useState } from 'react';
import { confirmPart, confirmStep } from '../../app/confirm';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { liveApi, type LiveConfig, type LiveDestination, type LivePreset, type LiveVideoPreset } from '../../ipc/api';
import { videoSettings, type VideoSettings } from '../encode';
import { useFail, useLive, useLiveStore } from '../store';

const QUALITY_PRESETS: LiveVideoPreset[] = ['720p30', '1080p30'];

/** "720p · 30 fps · 4,5 Mbit/s" with the bitrate in the UI language's number format. */
function qualityLabel(v: VideoSettings, lang: string, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const mbps = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v.kbps / 1000);
  return t('live.qualityOption', { size: `${v.height}p`, fps: v.fps, mbps });
}

export function DestinationPanel() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const store = useLiveStore();
  const { fail } = useFail();
  const settings = useLive((s) => s.settings);
  const offAir = useLive((s) => s.phase === 'off');
  const config = settings.config;
  const dest: LiveDestination | undefined = config.destinations[0];
  const preset = config.video;

  const [keyInput, setKeyInput] = useState('');
  /** Result of the last key action, announced in the key's status line. */
  const [keyNote, setKeyNote] = useState<string | null>(null);
  /** Bumped when a save moved a key out of the URL: the server field starts again from the saved URL. */
  const [savedRev, setSavedRev] = useState(0);

  const saveConfig = async (next: LiveConfig) => {
    try {
      const saved = await liveApi.setSettings(next);
      store.setState({ settings: saved });
      if (saved.movedKeys.length > 0) {
        // The saved URL may equal the one before; restart the field so the pasted key disappears.
        setSavedRev((r) => r + 1);
        setKeyNote(null);
        store.setState({ message: t('live.keyMovedFromUrl') });
      }
    } catch (e) {
      fail(e);
    }
  };

  const updateDest = (patch: Partial<LiveDestination>) => {
    if (!dest) return;
    void saveConfig({ ...config, destinations: [{ ...dest, ...patch }, ...config.destinations.slice(1)] });
  };

  const choosePreset = (p: LivePreset) => {
    const server = settings.presets.find((x) => x.preset === p)?.server ?? '';
    const name = t(`live.preset.${p}`);
    updateDest({ preset: p, server: server || (dest?.preset === p ? dest.server : ''), name });
  };

  const saveKey = async () => {
    if (!dest || !keyInput.trim()) return;
    try {
      await liveApi.keySet(dest.id, keyInput);
      setKeyInput('');
      setKeyNote(null);
      store.setState({ settings: await liveApi.settings() });
    } catch (e) {
      fail(e);
    }
  };

  const removeKey = async () => {
    if (!dest) return;
    // The key cannot be shown again: removing it means pasting it from the platform once more.
    if (!(await confirmStep(t('live.keyRemoveConfirm', { name: confirmPart(dest.name) }), t('live.keyRemoveOk')))) return;
    try {
      await liveApi.keyDelete(dest.id);
      setKeyNote(t('live.keyRemoved'));
      store.setState({ settings: await liveApi.settings() });
    } catch (e) {
      fail(e);
    }
  };

  if (!dest) return null;
  const hasKey = settings.keys.includes(dest.id);
  return (
    <section className="live-section">
      <h2>{t('live.destination')}</h2>
      <label className="live-field">
        <span>{t('live.preset')}</span>
        <select value={dest.preset} disabled={!offAir} onChange={(e) => choosePreset(e.target.value as LivePreset)}>
          {settings.presets.map((p) => (
            <option key={p.preset} value={p.preset}>
              {t(`live.preset.${p.preset}`)}
            </option>
          ))}
        </select>
      </label>
      {dest.preset === 'youtube' && <p className="live-note">{t('live.youtubeHint')}</p>}
      {dest.preset === 'tiktok' && <p className="live-note live-warn">{t('live.tiktokHint')}</p>}
      <label className="live-field">
        <span>{t('live.server')}</span>
        <ServerInput key={savedRev} value={dest.server} label={t('live.server')} placeholder={t('live.serverPlaceholder')} disabled={!offAir} onCommit={(server) => updateDest({ server })} />
      </label>
      {dest.server.toLowerCase().startsWith('rtmp://') && <p className="live-note live-warn">{t('live.plainRtmp')}</p>}
      <label className="live-field">
        <span>{t('live.key')}</span>
        <input type="password" autoComplete="off" value={keyInput} disabled={!offAir} placeholder={t('live.keyPlaceholder')} onChange={(e) => setKeyInput(e.target.value)} />
      </label>
      <div className="live-row">
        <button type="button" disabled={!offAir || !keyInput.trim()} onClick={() => void saveKey()}>
          {t('live.keySave')}
        </button>
        <button type="button" disabled={!offAir || !hasKey} onClick={() => void removeKey()}>
          {t('live.keyRemove')}
        </button>
      </div>
      <p className="live-note" role="status">
        {keyNote ?? (hasKey ? t('live.keyStored') : t('live.keyMissing'))}
      </p>
      <label className="live-field">
        <span>{t('live.quality')}</span>
        <select value={preset} disabled={!offAir} onChange={(e) => void saveConfig({ ...config, video: e.target.value as LiveVideoPreset })}>
          {QUALITY_PRESETS.map((p) => (
            <option key={p} value={p}>
              {qualityLabel(videoSettings(p), uiLang, t)}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

/** Server URL field that saves on blur or Enter (not on every keystroke). */
function ServerInput({ value, label, placeholder, disabled, onCommit }: { value: string; label: string; placeholder: string; disabled: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() !== value) onCommit(text.trim());
  };
  return (
    <input
      value={text}
      disabled={disabled}
      spellCheck={false}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}
