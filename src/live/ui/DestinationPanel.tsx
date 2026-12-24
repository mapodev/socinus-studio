/**
 * Destinations (1.0.0 package J): up to 16 at once, each with a platform preset (`platforms.ts`),
 * server URL, write-only stream key (keychain) and a route to a canvas format. A destination is
 * switched on and off with its checkbox, also while live: Rust starts or stops just that one
 * (`live_settings_set`) and the others go on. Its settings change off air, or while live once it
 * is turned off or gave up; a new key while live reconnects it. Platform hints and limits show
 * in the editor, with "Apply"/"Fit" for the routed format (shared by every destination on it).
 * Frame sizes, rates and bitrates are the show's canvas formats (`FormatsPanel`, package M).
 */
import { Pencil, RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { confirmPart, confirmStep } from '../../app/confirm';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { liveApi, type LiveConfig, type LiveDestination, type LiveDestStatus, type LivePreset } from '../../ipc/api';
import { readyDestinations } from '../broadcast';
import '../destinationTexts';
import { isActive, isLastActive, isReady, MAX_DESTINATIONS, newDestination, routeFor, routeOptions, type Route } from '../destinations';
import type { VideoSettings } from '../encode';
import { liveErrorText } from '../errors';
import { applySetting, fitFormat, platformName, platformOf, PLATFORMS, routeIssues, serverAllowed, type Platform, type PlatformSetting, type RouteIssue } from '../platforms';
import type { CanvasFormat } from '../scene/model';
import { changeConfig, inOrder } from '../settingsQueue';
import { useFail, useLive, useLiveStore } from '../store';
import { formatName } from './CanvasEditor';
import './DestinationPanel.css';

type T = (key: string, vars?: Record<string, string | number>) => string;

/** "720p · 30 fps · 4,5 Mbit/s" with the bitrate in the UI language's number format. */
function qualityLabel(v: Pick<VideoSettings, 'height' | 'fps' | 'kbps'>, lang: string, t: T): string {
  const mbps = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v.kbps / 1000);
  return t('live.qualityOption', { size: `${v.height}p`, fps: v.fps, mbps });
}

const settingLabel = (s: PlatformSetting, lang: string, t: T) => qualityLabel({ height: s.shortSide, fps: s.fps, kbps: s.kbps }, lang, t);
const formatLabel = (f: CanvasFormat, lang: string, t: T) => qualityLabel({ height: Math.min(f.output.w, f.output.h), fps: f.fps, kbps: f.videoKbps }, lang, t);

export function issueText(issue: RouteIssue, platform: string, t: T, lang: string): string {
  const n = (v: number) => new Intl.NumberFormat(lang).format(v);
  switch (issue.kind) {
    case 'orientation':
      return t('live.dest.issue.orientation', { platform, want: t(`live.dest.orientation.${issue.want}`), got: t(`live.dest.orientation.${issue.got}`) });
    case 'size':
      return t('live.dest.issue.size', { platform, max: issue.max });
    case 'fps':
      return t('live.dest.issue.fps', { platform, max: issue.max });
    case 'kbps':
      return t('live.dest.issue.kbps', { platform, max: n(issue.max) });
    case 'kbpsLow':
      return t('live.dest.issue.kbpsLow', { platform, min: n(issue.min) });
  }
}

/** Warnings of a destination: its route against the platform's limits, and the server's scheme. */
function warningsOf(d: LiveDestination, formats: readonly CanvasFormat[], t: T, lang: string): string[] {
  const p = platformOf(d.preset);
  const name = platformName(p, t);
  const format = formats.find((f) => f.id === d.output);
  const out = format ? routeIssues(p, format).map((i) => issueText(i, name, t, lang)) : [];
  if (!serverAllowed(p, d.server)) out.push(t('live.dest.issue.rtmps', { platform: name }));
  return out;
}

export function DestinationPanel() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const store = useLiveStore();
  const { fail } = useFail();
  const settings = useLive((s) => s.settings);
  const phase = useLive((s) => s.phase);
  const status = useLive((s) => s.status);
  const formats = useLive((s) => s.show.formats);
  // Joined to a string: a fresh array would re-render on every store change.
  const ready = useLive((s) => readyDestinations(s).join(' '));
  const offAir = phase === 'off';
  const config = settings.config;
  // The first destination that still needs a server or key starts open, so setting up is one step.
  const [open, setOpen] = useState<string | null>(() => config.destinations.find((d) => !isReady(d, settings.keys))?.id ?? null);
  const [addPreset, setAddPreset] = useState<LivePreset>('youtube');
  /** Bumped when a save moved a key out of the URL: the server field starts again from the saved URL. */
  const [savedRev, setSavedRev] = useState(0);

  const saveConfig = async (change: (config: LiveConfig) => LiveConfig): Promise<boolean> => {
    try {
      const saved = await changeConfig(store, change);
      if (saved.movedKeys.length > 0) {
        // The saved URL may equal the one before; restart the field so the pasted key disappears.
        setSavedRev((r) => r + 1);
        store.setState({ message: t('live.keyMovedFromUrl') });
      }
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };

  const updateDest = (id: string, patch: DestPatch) =>
    saveConfig((c) => ({ ...c, destinations: c.destinations.map((d) => (d.id === id ? { ...d, ...(typeof patch === 'function' ? patch(d) : patch) } : d)) }));

  const addDestination = async () => {
    let id = '';
    const add = (c: LiveConfig): LiveConfig => {
      const d = newDestination(addPreset, platformName(platformOf(addPreset), t), c, formats);
      id = d.id;
      return { ...c, destinations: [...c.destinations, d] };
    };
    if (await saveConfig(add)) setOpen(id);
  };

  const removeDestination = async (d: LiveDestination) => {
    if (!(await confirmStep(t('live.dest.removeConfirm', { name: confirmPart(d.name) }), t('live.dest.removeOk')))) return;
    // Rust deletes the key of a destination that is gone.
    if (await saveConfig((c) => ({ ...c, destinations: c.destinations.filter((x) => x.id !== d.id) }))) setOpen(null);
  };

  /** Off and on again: Rust restarts a destination that gave up. */
  const retry = async (d: LiveDestination) => {
    if (await updateDest(d.id, { enabled: false })) await updateDest(d.id, { enabled: true });
  };

  /** Stores or removes a key after the changes made before it (it is bound to the server saved then). */
  const changeKey = (run: () => Promise<void>) =>
    inOrder(store, async () => {
      await run();
      store.setState({ settings: await liveApi.settings() });
    });

  /** Puts new encoder settings on a canvas format of the show (autosaved like every show edit). */
  const setFormat = (id: string, change: (f: CanvasFormat) => CanvasFormat) =>
    store.setState((s) => ({ show: { ...s.show, formats: s.show.formats.map((f) => (f.id === id ? change(f) : f)) } }));

  /** Platforms of the enabled destinations routed to `formatId`. */
  const platformsOn = (formatId: string): Platform[] => config.destinations.filter((d) => d.enabled && d.output === formatId).map((d) => platformOf(d.preset));

  const statusOf = (id: string) => status?.destinations.find((s) => s.id === id);
  const full = config.destinations.length >= MAX_DESTINATIONS;
  // The session being started has read the destinations already: a change now would not reach it.
  const starting = phase === 'starting';
  return (
    <section className="live-section">
      <h2>{t('live.dest.title')}</h2>
      {config.destinations.length === 0 && <p className="live-note">{t('live.dest.empty')}</p>}
      <ul className="live-dest-list">
        {config.destinations.map((d) => {
          const s = statusOf(d.id);
          const editable = !starting && (offAir || !isActive(s));
          return (
            <li key={d.id} className="live-dest" data-state={s?.state ?? (d.enabled ? 'on' : 'off')}>
              <DestinationRow
                dest={d}
                status={s}
                warnings={warningsOf(d, formats, t, uiLang)}
                goesLive={ready.split(' ').includes(d.id)}
                formats={formats}
                keys={settings.keys}
                onAir={!offAir}
                lastActive={!offAir && isLastActive(d.id, status?.destinations ?? [])}
                busy={phase === 'starting' || phase === 'stopping'}
                open={open === d.id}
                onToggle={(enabled) => void updateDest(d.id, { enabled })}
                onRetry={() => void retry(d)}
                onOpen={() => setOpen(open === d.id ? null : d.id)}
              />
              {open === d.id && (
                <DestinationEditor
                  key={`${d.id}-${d.preset}-${savedRev}`}
                  dest={d}
                  editable={editable}
                  offAir={offAir}
                  starting={starting}
                  hasKey={settings.keys.includes(d.id)}
                  formats={formats}
                  onUpdate={(patch) => void updateDest(d.id, patch)}
                  onKeyChange={changeKey}
                  onRemove={() => void removeDestination(d)}
                  onFormat={(change) => setFormat(d.output, (f) => change(f, platformsOn(f.id)))}
                />
              )}
            </li>
          );
        })}
      </ul>
      <div className="live-row">
        <select aria-label={t('live.dest.addPlatform')} value={addPreset} disabled={full || starting} onChange={(e) => setAddPreset(e.target.value as LivePreset)}>
          {PLATFORMS.map((p) => (
            <option key={p.id} value={p.id}>
              {platformName(p, t)}
            </option>
          ))}
        </select>
        <button type="button" disabled={full || starting} onClick={() => void addDestination()}>
          {t('live.dest.add')}
        </button>
      </div>
      {full && <p className="live-note">{t('live.dest.full', { max: MAX_DESTINATIONS })}</p>}
    </section>
  );
}

interface RowProps {
  dest: LiveDestination;
  status: LiveDestStatus | undefined;
  warnings: string[];
  /** Goes out with the next "Go live" (enabled, ready, its format on air). */
  goesLive: boolean;
  formats: readonly CanvasFormat[];
  keys: readonly string[];
  onAir: boolean;
  lastActive: boolean;
  busy: boolean;
  open: boolean;
  onToggle: (enabled: boolean) => void;
  onRetry: () => void;
  onOpen: () => void;
}

/** One destination: on/off, name, platform and format, its state and numbers while live. */
function DestinationRow({ dest, status, warnings, goesLive, formats, keys, onAir, lastActive, busy, open, onToggle, onRetry, onOpen }: RowProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const platform = platformOf(dest.preset);
  const format = formats.find((f) => f.id === dest.output);
  const n = (v: number) => new Intl.NumberFormat(uiLang).format(v);
  // Turning the only destination on air off would end the stream unasked: "End stream" does that.
  // While live, one without server or key cannot start.
  const toggleBlocked = busy || (dest.enabled && lastActive) || (onAir && !dest.enabled && !isReady(dest, keys));
  const why = dest.enabled && lastActive ? t('live.dest.lastActive') : !isReady(dest, keys) ? t('live.dest.notReady') : undefined;
  return (
    <div className="live-dest-row">
      <input type="checkbox" checked={dest.enabled} disabled={toggleBlocked} title={why} aria-label={t('live.dest.toggle', { name: dest.name || platformName(platform, t) })} onChange={(e) => onToggle(e.target.checked)} />
      <div className="live-dest-text">
        <span className="live-dest-name">{dest.name || platformName(platform, t)}</span>
        <span className="live-dest-sub">
          {platformName(platform, t)}
          {format ? ` · ${formatName(format, formats)}` : ''}
        </span>
        {status ? (
          <span className={`live-dest-state live-state-${status.state}`}>
            {t(`live.state.${status.state}`)}
            {isActive(status) && ` · ${t('live.dest.stats', { kbps: n(status.kbps), dropped: n(status.dropped), reconnects: n(status.reconnects) })}`}
            {status.error && status.state !== 'live' && status.state !== 'off' ? ` · ${liveErrorText(status.error, t)}` : ''}
          </span>
        ) : (
          dest.enabled &&
          !goesLive && <span className="live-dest-sub live-warn">{isReady(dest, keys) ? t('live.dest.routeOff') : t('live.dest.notReady')}</span>
        )}
      </div>
      <div className="live-dest-actions">
        {warnings.length > 0 && (
          <span className="live-dest-warn" role="img" aria-label={warnings.join(' ')} title={warnings.join('\n')}>
            <TriangleAlert size={14} aria-hidden="true" />
          </span>
        )}
        {status?.state === 'stopped' && dest.enabled && (
          <button type="button" className="live-icon-button" aria-label={t('live.dest.retry')} title={t('live.dest.retry')} disabled={busy} onClick={onRetry}>
            <RotateCw size={14} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="live-icon-button" aria-label={open ? t('live.dest.done') : t('live.dest.edit')} aria-expanded={open} title={open ? t('live.dest.done') : t('live.dest.edit')} onClick={onOpen}>
          <Pencil size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** A change of one destination, or how to make it from the destination as saved last. */
type DestPatch = Partial<LiveDestination> | ((d: LiveDestination) => Partial<LiveDestination>);

interface EditorProps {
  dest: LiveDestination;
  /** Off air, or turned off / gave up while live; never while a start is under way. */
  editable: boolean;
  offAir: boolean;
  starting: boolean;
  hasKey: boolean;
  formats: readonly CanvasFormat[];
  onUpdate: (patch: DestPatch) => void;
  /** Runs a change of the stream key in its turn and shows the result. */
  onKeyChange: (run: () => Promise<void>) => Promise<void>;
  onRemove: () => void;
  /** Changes the routed format, given the platforms of every destination on it. */
  onFormat: (change: (f: CanvasFormat, platforms: Platform[]) => CanvasFormat) => void;
}

/** Settings of one destination: platform, name, route, server, key, hints, limits. */
function DestinationEditor({ dest, editable, offAir, starting, hasKey, formats, onUpdate, onKeyChange, onRemove, onFormat }: EditorProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const { fail } = useFail();
  const [keyInput, setKeyInput] = useState('');
  /** Result of the last key action, announced in the key's status line. */
  const [keyNote, setKeyNote] = useState<string | null>(null);
  /** The platform's setting for "Apply" (the editor is keyed by preset, so it starts at the recommended one). */
  const [settingIndex, setSettingIndex] = useState(0);
  const platform = platformOf(dest.preset);
  const name = platformName(platform, t);
  const format = formats.find((f) => f.id === dest.output);
  const issues = format ? routeIssues(platform, format) : [];

  const choosePreset = (p: LivePreset) => {
    const next = platformOf(p);
    onUpdate((d) => {
      const previous = platformOf(d.preset);
      return {
        preset: p,
        // A server the user typed stays when the new platform has none of its own.
        server: next.server || (previous.server && d.server === previous.server ? '' : d.server),
        name: !d.name || d.name === platformName(previous, t) ? platformName(next, t) : d.name,
        output: routeFor(p, formats, d.output),
      };
    });
  };

  const saveKey = async () => {
    if (!keyInput.trim()) return;
    try {
      await onKeyChange(async () => {
        await liveApi.keySet(dest.id, keyInput);
        setKeyInput('');
        setKeyNote(null);
      });
    } catch (e) {
      fail(e);
    }
  };

  const removeKey = async () => {
    // The key cannot be shown again: removing it means pasting it from the platform once more.
    if (!(await confirmStep(t('live.keyRemoveConfirm', { name: confirmPart(dest.name) }), t('live.keyRemoveOk')))) return;
    try {
      await onKeyChange(async () => {
        await liveApi.keyDelete(dest.id);
        setKeyNote(t('live.keyRemoved'));
      });
    } catch (e) {
      fail(e);
    }
  };

  const setting = platform.settings[settingIndex];
  return (
    <div className="live-dest-editor">
      {!editable && <p className="live-note">{t(starting ? 'live.dest.lockedStarting' : 'live.dest.lockedLive')}</p>}
      <label className="live-field">
        <span>{t('live.preset')}</span>
        <select value={dest.preset} disabled={!editable} onChange={(e) => choosePreset(e.target.value as LivePreset)}>
          {PLATFORMS.map((p) => (
            <option key={p.id} value={p.id}>
              {platformName(p, t)}
            </option>
          ))}
        </select>
      </label>
      {platform.hints.map((h) => (
        <p key={h} className={`live-note${dest.preset === 'tiktok' && h === 'where' ? ' live-warn' : ''}`}>
          {t(`live.platform.${platform.id}.${h}`)}
        </p>
      ))}
      <label className="live-field">
        <span>{t('live.dest.name')}</span>
        <TextInput value={dest.name} label={t('live.dest.name')} disabled={!editable} onCommit={(v) => onUpdate({ name: v })} />
      </label>
      <label className="live-field">
        <span>{t('live.dest.route')}</span>
        <select value={dest.output} disabled={!editable} onChange={(e) => onUpdate({ output: e.target.value as Route })}>
          {routeOptions(formats).map((f) => (
            <option key={f.id} value={f.id}>
              {formatName(f, formats)}
            </option>
          ))}
        </select>
      </label>
      {format && <p className="live-note">{t('live.dest.formatNow', { format: formatName(format, formats), setting: formatLabel(format, uiLang, t) })}</p>}
      {issues.map((i) => (
        <p key={i.kind} className="live-note live-warn">
          {issueText(i, name, t, uiLang)}
        </p>
      ))}
      {format && issues.some((i) => i.kind !== 'orientation') && (
        <button type="button" disabled={!offAir} onClick={() => onFormat(fitFormat)}>
          {t('live.dest.fit')}
        </button>
      )}
      {format && setting && (
        <div className="live-field">
          <span>{t('live.dest.setting', { platform: name })}</span>
          <div className="live-row">
            <select aria-label={t('live.dest.setting', { platform: name })} value={settingIndex} disabled={!offAir} onChange={(e) => setSettingIndex(Number(e.target.value))}>
              {platform.settings.map((s, i) => (
                <option key={`${s.shortSide}-${s.fps}-${s.kbps}`} value={i}>
                  {settingLabel(s, uiLang, t)}
                </option>
              ))}
            </select>
            <button type="button" disabled={!offAir} onClick={() => onFormat((f, platforms) => applySetting(f, setting, platforms))}>
              {t('live.dest.apply')}
            </button>
          </div>
          <span className="live-note">{t('live.dest.applyHint', { format: formatName(format, formats) })}</span>
        </div>
      )}
      <label className="live-field">
        <span>{t('live.server')}</span>
        <TextInput value={dest.server} label={t('live.server')} placeholder={t('live.serverPlaceholder')} disabled={!editable} onCommit={(server) => onUpdate({ server })} />
      </label>
      {dest.server.toLowerCase().startsWith('rtmp://') && <p className="live-note live-warn">{t(serverAllowed(platform, dest.server) ? 'live.plainRtmp' : 'live.dest.issue.rtmps', { platform: name })}</p>}
      <label className="live-field">
        <span>{t('live.key')}</span>
        <input type="password" autoComplete="off" spellCheck={false} value={keyInput} disabled={!editable} placeholder={t('live.keyPlaceholder')} onChange={(e) => setKeyInput(e.target.value)} />
      </label>
      <div className="live-row">
        <button type="button" disabled={!editable || !keyInput.trim()} onClick={() => void saveKey()}>
          {t('live.keySave')}
        </button>
        <button type="button" disabled={!editable || !hasKey} onClick={() => void removeKey()}>
          {t('live.keyRemove')}
        </button>
      </div>
      <p className="live-note" role="status">
        {keyNote ?? (hasKey ? t('live.keyStored') : t('live.keyMissing'))}
      </p>
      <p className="live-note">{t('live.dest.facts')}</p>
      <button type="button" className="live-dest-remove" disabled={!editable} onClick={onRemove}>
        {t('live.dest.remove')}
      </button>
    </div>
  );
}

/** Text field that saves on blur or Enter (not on every keystroke). */
function TextInput({ value, label, placeholder, disabled, onCommit }: { value: string; label: string; placeholder?: string; disabled: boolean; onCommit: (v: string) => void }) {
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
