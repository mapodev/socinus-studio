/**
 * Recording panel (1.0.0 package K, `record.ts`): start, pause and stop a recording with or
 * without a stream; which formats it takes (saved with the show) and the folder (chosen in the
 * system dialog Rust opens); while recording the elapsed time, size, free space and the time left
 * at this rate; afterwards the files with "Show in Finder".
 */
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { liveRecordApi, type LiveRecordInfo } from '../../ipc/api';
import { resumeOutput } from '../broadcast';
import { formatName } from './CanvasEditor';
import {
  canStartRecording,
  formatElapsed,
  formatRemaining,
  formatSize,
  pauseRecording,
  pollRecording,
  RECORD_POLL_MS,
  recordChoice,
  recordErrorText,
  startRecording,
  stopRecording,
  withRecordChoice,
} from '../record';
import { activeFormats, type RecordFormats } from '../scene/model';
import { useFail, useLive, useLiveStore, useSpeech } from '../store';
import './RecordPanel.css';

export function RecordPanel() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const recording = useLive((s) => s.recording);
  const phase = useLive((s) => s.phase);
  const files = useLive((s) => s.recordedFiles);
  const halted = useLive((s) => s.halted);
  const show = useLive((s) => s.show);
  const os = useLive((s) => s.settings.platform.os);
  const canStart = useLive(canStartRecording);
  const [info, setInfo] = useState<LiveRecordInfo | null>(null);

  const on = recording?.step === 'on';
  // Folder and free space: on open and after each recording (the free space changed).
  useEffect(() => {
    if (recording) return;
    let gone = false;
    liveRecordApi.info().then((i) => !gone && setInfo(i), fail);
    return () => {
      gone = true;
    };
  }, [recording, fail]);

  // Status every second while recording; Rust may stop it by itself (disk full).
  useEffect(() => {
    if (!on) return;
    void pollRecording(store, speech.current);
    const timer = setInterval(() => void pollRecording(store, speech.current), RECORD_POLL_MS);
    return () => clearInterval(timer);
  }, [on, store, speech]);

  const pickFolder = async () => {
    try {
      const next = await liveRecordApi.pickFolder();
      if (next) setInfo(next);
    } catch (e) {
      store.setState({ message: recordErrorText(e, t, uiLang) });
    }
  };
  const resetFolder = async () => {
    try {
      setInfo(await liveRecordApi.resetFolder());
    } catch (e) {
      fail(e);
    }
  };
  const reveal = (id: string) => void liveRecordApi.reveal(id).catch(fail);
  const choose = (formats: RecordFormats) => store.setState((s) => ({ show: withRecordChoice(s.show, formats) }));

  const active = activeFormats(show);
  const primary = active[0];
  const status = recording?.status ?? null;
  const busy = recording !== null && recording.step !== 'on';
  // Between steps of the stream (starting/stopping) the recording waits.
  const streamBusy = phase === 'starting' || phase === 'stopping';
  const paused = status?.state === 'paused';
  const choice = recordChoice(show);

  return (
    <section className="live-section live-record" aria-labelledby="live-record-title">
      <h2 id="live-record-title">{t('live.record.title')}</h2>
      {recording ? (
        <>
          <div className="live-record-state" role="status" data-state={status?.state ?? 'waiting'}>
            <span className="live-record-dot" aria-hidden="true" />
            <span className="live-record-label">{status?.state === 'paused' ? t('live.record.paused') : status?.state === 'recording' ? t('live.record.rec') : t('live.record.waiting')}</span>
            <span className="live-record-clock">{formatElapsed(status?.elapsedMs ?? 0)}</span>
          </div>
          {phase === 'recording' && <p className="live-note">{t('live.record.onlyRecording')}</p>}
          {status && (
            <p className="live-record-figures">
              <span>{formatSize(status.bytes, uiLang)}</span>
              {status.freeBytes !== null && <span>{t('live.record.free', { free: formatSize(status.freeBytes, uiLang) })}</span>}
              {status.remainingS !== null && <span>{t('live.record.remaining', { time: formatRemaining(status.remainingS, t) })}</span>}
            </p>
          )}
          {status?.lowDisk && info && <p className="live-note live-warn">{t('live.record.lowDisk', { stop: formatSize(info.stopBytes, uiLang) })}</p>}
          {status && status.droppedFragments > 0 && <p className="live-note live-warn">{t('live.record.dropped', { n: status.droppedFragments })}</p>}
          {/* Off air an output the worker stopped shows here (live, the transition panel shows it). */}
          {phase === 'recording' &&
            halted.map((h) => {
              const f = show.formats.find((x) => x.id === h.format);
              return (
                <div key={h.format} className="live-record-halted" role="status">
                  <p className="live-note live-warn">{t('live.record.halted', { format: f ? formatName(f, show.formats) : h.format })}</p>
                  <button type="button" onClick={() => void resumeOutput(store, speech.current, h.format)}>
                    {t('live.record.haltedResume')}
                  </button>
                </div>
              );
            })}
          <div className="live-row">
            <button type="button" className="live-record-stop" disabled={!on || streamBusy} onClick={() => void stopRecording(store, speech.current)}>
              {recording.step === 'stopping' ? t('live.record.stopping') : recording.step === 'starting' ? t('live.record.starting') : t('live.record.stop')}
            </button>
            <button type="button" disabled={!on || busy || status?.state === 'waiting'} aria-pressed={paused} onClick={() => void pauseRecording(store, speech.current, !paused)}>
              {paused ? t('live.record.resume') : t('live.record.pause')}
            </button>
          </div>
        </>
      ) : (
        <>
          <label className="live-field">
            {t('live.record.formats')}
            <select value={choice} onChange={(e) => choose(e.target.value as RecordFormats)}>
              <option value="primary">{t('live.record.formats.primary', { name: primary ? formatName(primary, show.formats) : '' })}</option>
              <option value="both">{t('live.record.formats.both')}</option>
            </select>
          </label>
          {choice === 'both' && active.length < 2 && <p className="live-note">{t('live.record.formats.one')}</p>}
          {info && (
            <div className="live-record-folder">
              <span className="live-record-path" title={info.folder}>
                {info.folder}
              </span>
              {info.freeBytes !== null && <span className="live-note">{t('live.record.free', { free: formatSize(info.freeBytes, uiLang) })}</span>}
              <div className="live-row">
                <button type="button" onClick={() => void pickFolder()}>
                  {t('live.record.folderPick')}
                </button>
                {!info.folderIsDefault && (
                  <button type="button" onClick={() => void resetFolder()}>
                    {t('live.record.folderReset')}
                  </button>
                )}
              </div>
            </div>
          )}
          <button type="button" className="live-record-start" disabled={!canStart} onClick={() => void startRecording(store, speech.current)}>
            {t('live.record.start')}
          </button>
        </>
      )}
      {!recording && files.length > 0 && (
        <div className="live-record-files">
          <span className="live-note">{t('live.record.files')}</span>
          <ul>
            {files.map((f) => (
              <li key={f.id}>
                <span className="live-record-name" title={f.name}>
                  {f.name}
                </span>
                <span className="live-note">
                  {formatElapsed(f.durationMs)} · {formatSize(f.bytes, uiLang)}
                </span>
                <button type="button" onClick={() => reveal(f.id)}>
                  {t(`live.record.reveal.${os === 'macos' || os === 'windows' ? os : 'linux'}`)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
