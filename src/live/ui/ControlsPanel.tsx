/**
 * The "Controls" dock (1.0.0 package P), OBS's dock of the same name: go live / end the stream
 * (`GoLivePanel`), start and stop a recording and studio mode, each with its hotkey. The buttons run
 * what the recording dock, the transitions dock and the hotkeys run (`record.ts`, `studio.ts`).
 */
import { Circle, Square } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { keyLabel, useHotkey } from '../hotkeys';
import { canStartRecording, formatElapsed, startRecording, stopRecording } from '../record';
import { studioOf } from '../scene/model';
import { useLive, useLiveStore, useSpeech } from '../store';
import { setStudioMode } from '../studio';
import { GoLivePanel } from './GoLivePanel';
import './ControlsPanel.css';

addTexts({
  de: {
    'live.controls.title': 'Steuerung',
    'live.controls.record': 'Aufnahme',
    'live.controls.recordOn': 'Aufnahme läuft',
    'live.controls.studio': 'Studiomodus',
    'live.controls.key': 'Taste: {key}',
  },
  en: {
    'live.controls.title': 'Controls',
    'live.controls.record': 'Record',
    'live.controls.recordOn': 'Recording',
    'live.controls.studio': 'Studio mode',
    'live.controls.key': 'Key: {key}',
  },
  pl: {
    'live.controls.title': 'Sterowanie',
    'live.controls.record': 'Nagrywanie',
    'live.controls.recordOn': 'Trwa nagrywanie',
    'live.controls.studio': 'Tryb studia',
    'live.controls.key': 'Klawisz: {key}',
  },
});

function Key({ action }: { action: string }) {
  const key = useHotkey(useLiveStore(), action);
  return key ? (
    <kbd className="live-controls-key" aria-hidden="true">
      {keyLabel(key)}
    </kbd>
  ) : null;
}

export function ControlsPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const recording = useLive((s) => s.recording);
  const phase = useLive((s) => s.phase);
  const canStart = useLive(canStartRecording);
  const studioOn = useLive((s) => studioOf(s.show).on);
  const recordKey = useHotkey(store, recording ? 'record-stop' : 'record-start');
  const studioKey = useHotkey(store, 'studio-mode');

  const on = recording?.step === 'on';
  const streamBusy = phase === 'starting' || phase === 'stopping';
  const recordDisabled = streamBusy || (recording ? !on : !canStart);
  // Failures go to the message line inside `record.ts`, as from the recording dock.
  const toggleRecord = () => void (on ? stopRecording(store, speech.current) : startRecording(store, speech.current));
  const elapsed = recording?.status?.elapsedMs ?? 0;

  return (
    <div className="live-controls">
      <GoLivePanel />
      <section className="live-section live-controls-more" aria-label={t('live.controls.title')}>
        <button
          type="button"
          className="live-controls-record"
          aria-pressed={recording !== null}
          disabled={recordDisabled}
          title={recordKey ? t('live.controls.key', { key: keyLabel(recordKey) }) : undefined}
          onClick={toggleRecord}
        >
          {recording ? <Square size={13} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
          <span>{recording ? t('live.controls.recordOn') : t('live.controls.record')}</span>
          {recording ? <span className="live-controls-clock" aria-hidden="true">
              {formatElapsed(elapsed)}
            </span> : <Key action="record-start" />}
        </button>
        <button
          type="button"
          className="live-controls-studio"
          aria-pressed={studioOn}
          title={studioKey ? t('live.controls.key', { key: keyLabel(studioKey) }) : undefined}
          onClick={() => setStudioMode(store, !studioOn)}
        >
          <span className="live-controls-led" aria-hidden="true" />
          <span>{t('live.controls.studio')}</span>
          <Key action="studio-mode" />
        </button>
      </section>
    </div>
  );
}
