/**
 * Recording of the program (1.0.0 package K, docs/livestream/RECORDING.md): the encoded outputs go
 * into fragmented MP4 files in Rust (`live/record.rs`), from the same packets the stream sends, so
 * nothing is encoded twice. A recording runs with or without a stream:
 *
 * - On air, it joins the session; ending the stream leaves it running (phase `recording`).
 * - Off air (record-only), Rust starts a session without destinations and the encoders start for
 *   it; going live then joins that session (`broadcast.ts`).
 *
 * It records the primary format (the first encoded one) or, with `show.recording.formats` =
 * `both`, every encoded format as its own file. Off air the encoded formats are the show's active
 * ones (the formats panel).
 */
import { addTexts } from '../app/i18n';
import { liveRecordApi, type LiveRecordStatus } from '../ipc/api';
import { closeRecording, endRecordingOnly } from './broadcast';
import { AUDIO } from './encode';
import { startOutputs } from './engine/composition';
import { liveErrorText } from './errors';
import { activeFormats, DEFAULT_RECORDING, type LiveShow, type RecordFormats } from './scene/model';
import type { LiveState, LiveStore, Speech } from './store';

type T = Speech['t'];

/** The status poll while recording (elapsed time, size, free space, a stop by Rust). */
export const RECORD_POLL_MS = 1000;

/** The canvas formats a recording takes, in the show's order (one or two). */
export function recordedFormats(show: LiveShow): string[] {
  const encoded = activeFormats(show).map((f) => f.id);
  return recordChoice(show) === 'both' ? encoded : encoded.slice(0, 1);
}

export function recordChoice(show: LiveShow): RecordFormats {
  return (show.recording ?? DEFAULT_RECORDING).formats;
}

/** `show` recording `formats` (saved with the show). */
export function withRecordChoice(show: LiveShow, formats: RecordFormats): LiveShow {
  return recordChoice(show) === formats && show.recording ? show : { ...show, recording: { formats } };
}

/** A recording can start now: the engine runs, nothing records, no show is being read, and off air or on air (not between). */
export function canStartRecording(state: LiveState): boolean {
  return !!state.engine && !state.showLoading && state.recording === null && (state.phase === 'off' || state.phase === 'live') && recordedFormats(state.show).length > 0;
}

/** Error text of a recording: low disk space with the free size, else as other live errors. */
export function recordErrorText(error: unknown, t: T, lang: string): string {
  const message = error instanceof Error ? error.message : String(error);
  const low = /\[live\] record: low disk space: (\d+)/.exec(message);
  if (low) return t('live.record.err.lowDisk', { free: formatSize(Number(low[1]), lang) });
  if (message.includes('[live] record:')) return t('live.record.err.other', { message: message.slice(message.indexOf('record:') + 7).trim() });
  return liveErrorText(error, t);
}

/**
 * Starts recording. On air the recording joins the session at the next key frame; off air the
 * session starts in Rust first, then the encoders (as when going live).
 */
export async function startRecording(store: LiveStore, sp: Speech): Promise<void> {
  const state = store.getState();
  const { engine } = state;
  if (!engine || !canStartRecording(state)) return;
  const offAir = state.phase === 'off';
  const formats = recordedFormats(state.show);
  const outputs = startOutputs(state.show);
  store.setState({ recording: { step: 'starting', status: null, formats }, recordedFiles: [], message: null, ...(offAir ? { phase: 'recording' as const } : {}) });
  let status: LiveRecordStatus;
  try {
    status = await liveRecordApi.start({
      outputs,
      audioKbps: AUDIO.kbps,
      sampleRate: engine.sampleRate,
      channels: AUDIO.channels,
      formats,
      showName: state.showFile?.name ?? '',
      utcOffsetMin: -new Date().getTimezoneOffset(),
    });
  } catch (e) {
    const message = recordErrorText(e, sp.t, sp.uiLang);
    store.setState({ recording: null, message, ...(offAir ? { phase: 'off' as const } : {}) });
    // The stream ended while the recording started (phase `recording`): nothing records, so the
    // encoders stop too instead of pushing into a session that is gone.
    if (!offAir && store.getState().phase === 'recording') await endRecordingOnly(store, sp, message);
    return;
  }
  if (offAir) {
    try {
      await engine.startEncoding(outputs);
    } catch (e) {
      // The session runs but nothing would feed it: end it before saying why.
      await liveRecordApi.stop().catch(() => undefined);
      store.setState({ recording: null, phase: 'off', message: sp.t('live.encoderFailed', { message: liveErrorText(e, sp.t) }) });
      if (engine.closed) store.setState((s) => ({ engineKey: s.engineKey + 1 }));
      return;
    }
  }
  // A failure reported while starting has already ended it.
  if (store.getState().recording?.step === 'starting') store.setState({ recording: { step: 'on', status, formats } });
}

/** Stops recording: off air the encoders stop too; on air the stream goes on. */
export async function stopRecording(store: LiveStore, sp: Speech): Promise<void> {
  const { recording, phase } = store.getState();
  if (recording?.step !== 'on') return;
  if (phase === 'recording') await endRecordingOnly(store, sp, null);
  else if (phase === 'live') await closeRecording(store, sp);
}

/** Pauses or resumes; the files go on without a gap at the next key frame after resuming. */
export async function pauseRecording(store: LiveStore, sp: Speech, paused: boolean): Promise<void> {
  if (store.getState().recording?.step !== 'on') return;
  try {
    await liveRecordApi.pause(paused);
  } catch (e) {
    store.setState({ message: recordErrorText(e, sp.t, sp.uiLang) });
  }
  await pollRecording(store, sp);
}

/**
 * One status poll. A recording Rust stopped by itself (disk at the stop mark, write error) ends
 * here with the reason: off air the encoders stop too, on air the stream goes on.
 */
export async function pollRecording(store: LiveStore, sp: Speech): Promise<void> {
  let status: LiveRecordStatus | null;
  try {
    status = await liveRecordApi.status();
  } catch {
    return;
  }
  const recording = store.getState().recording;
  if (recording?.step !== 'on') return;
  if (!status) {
    // The session is gone (closed elsewhere): nothing records any more; off air the encoders stop.
    if (store.getState().phase === 'recording') await endRecordingOnly(store, sp, null);
    else store.setState({ recording: null });
    return;
  }
  store.setState({ recording: { ...recording, status } });
  if (status.state !== 'stopped') return;
  const why = status.reason === 'diskFull' ? sp.t('live.record.stoppedDiskFull') : sp.t('live.record.stoppedError', { message: status.error ?? '' });
  if (store.getState().phase === 'recording') {
    await endRecordingOnly(store, sp, why);
  } else {
    await closeRecording(store, sp);
    store.setState({ message: why });
  }
}

/** "340 MB" / "1.2 GB" in the UI language. */
export function formatSize(bytes: number, lang: string): string {
  const units: [number, string][] = [
    [1024 ** 4, 'TB'],
    [1024 ** 3, 'GB'],
    [1024 ** 2, 'MB'],
    [1024, 'KB'],
  ];
  const [size, unit] = units.find(([s]) => bytes >= s) ?? [1, 'B'];
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: size >= 1024 ** 3 ? 1 : 0 }).format(bytes / size)} ${unit}`;
}

/** `0:05`, `12:34`, `1:02:03`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Remaining time at the current rate, rounded down: "3 h 20 min", "45 min", "< 1 min". */
export function formatRemaining(seconds: number, t: T): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return t('live.record.lessThanMinute');
  const h = Math.floor(minutes / 60);
  return h > 0 ? t('live.record.hoursMinutes', { h, m: minutes % 60 }) : t('live.record.minutes', { m: minutes });
}

addTexts({
  de: {
    'live.record.title': 'Aufnahme',
    'live.record.start': 'Aufnahme starten',
    'live.record.starting': 'Aufnahme startet …',
    'live.record.stop': 'Aufnahme beenden',
    'live.record.stopping': 'Dateien werden abgeschlossen …',
    'live.record.pause': 'Pausieren',
    'live.record.resume': 'Fortsetzen',
    'live.record.rec': 'REC',
    'live.record.paused': 'Pausiert',
    'live.record.waiting': 'Wartet auf das erste Bild …',
    'live.record.formats': 'Aufnehmen',
    'live.record.formats.primary': 'Hauptformat ({name})',
    'live.record.formats.both': 'Alle Sendeformate, je eine Datei',
    'live.record.formats.one': 'Nur ein Format ist aktiv: eine Datei.',
    'live.record.folderPick': 'Ordner wählen …',
    'live.record.folderReset': 'Standardordner',
    'live.record.free': '{free} frei',
    'live.record.remaining': 'Platz für etwa {time}',
    'live.record.lowDisk': 'Wenig Speicherplatz: Unter {stop} endet die Aufnahme von selbst.',
    'live.record.dropped': '{n|Abschnitt konnte|Abschnitte konnten} nicht rechtzeitig geschrieben werden.',
    'live.record.halted': 'Ausgabe {format} angehalten: Ihre Aufnahme hat nur Ton, bis sie fortgesetzt wird.',
    'live.record.haltedResume': 'Ausgabe fortsetzen',
    'live.record.haltedOnly': 'Live gehen geht nicht: Die Ausgabe der Ziele ist angehalten. Bitte zuerst fortsetzen.',
    'live.record.files': 'Zuletzt aufgenommen',
    'live.record.reveal.macos': 'Im Finder zeigen',
    'live.record.reveal.windows': 'Im Explorer zeigen',
    'live.record.reveal.linux': 'Im Ordner zeigen',
    'live.record.onlyRecording': 'Nur Aufnahme, nicht auf Sendung',
    'live.record.lessThanMinute': 'weniger als 1 Minute',
    'live.record.minutes': '{m} Min.',
    'live.record.hoursMinutes': '{h} Std. {m} Min.',
    'live.record.stoppedDiskFull': 'Die Aufnahme wurde beendet: Der Speicherplatz ist fast voll. Die Datei ist vollständig gespeichert.',
    'live.record.stoppedError': 'Die Aufnahme wurde beendet: Die Datei konnte nicht weitergeschrieben werden ({message}).',
    'live.record.ended': 'Die Aufnahme wurde beendet: {message}',
    'live.record.err.lowDisk': 'Zu wenig Speicherplatz für eine Aufnahme ({free} frei). Bitte Platz schaffen oder einen anderen Ordner wählen.',
    'live.record.err.other': 'Die Aufnahme ist fehlgeschlagen ({message}).',
    'live.record.closeConfirm': 'Die Aufnahme läuft noch. Aufnahme beenden und das Live-Studio schließen?',
  },
  en: {
    'live.record.title': 'Recording',
    'live.record.start': 'Start recording',
    'live.record.starting': 'Recording starts …',
    'live.record.stop': 'Stop recording',
    'live.record.stopping': 'Finishing the files …',
    'live.record.pause': 'Pause',
    'live.record.resume': 'Resume',
    'live.record.rec': 'REC',
    'live.record.paused': 'Paused',
    'live.record.waiting': 'Waiting for the first frame …',
    'live.record.formats': 'Record',
    'live.record.formats.primary': 'Main format ({name})',
    'live.record.formats.both': 'Every output format, one file each',
    'live.record.formats.one': 'Only one format is active: one file.',
    'live.record.folderPick': 'Choose folder …',
    'live.record.folderReset': 'Default folder',
    'live.record.free': '{free} free',
    'live.record.remaining': 'Room for about {time}',
    'live.record.lowDisk': 'Low disk space: below {stop} the recording stops by itself.',
    'live.record.dropped': '{n|part|parts} could not be written in time.',
    'live.record.halted': 'Output {format} stopped: its recording has sound only until it is resumed.',
    'live.record.haltedResume': 'Resume output',
    'live.record.haltedOnly': 'Cannot go live: the output of the destinations is stopped. Resume it first.',
    'live.record.files': 'Last recording',
    'live.record.reveal.macos': 'Show in Finder',
    'live.record.reveal.windows': 'Show in Explorer',
    'live.record.reveal.linux': 'Show in folder',
    'live.record.onlyRecording': 'Recording only, not on air',
    'live.record.lessThanMinute': 'less than 1 minute',
    'live.record.minutes': '{m} min',
    'live.record.hoursMinutes': '{h} h {m} min',
    'live.record.stoppedDiskFull': 'The recording stopped: the disk is almost full. The file is saved completely.',
    'live.record.stoppedError': 'The recording stopped: the file could not be written any further ({message}).',
    'live.record.ended': 'The recording stopped: {message}',
    'live.record.err.lowDisk': 'Not enough disk space to record ({free} free). Please free some space or choose another folder.',
    'live.record.err.other': 'Recording failed ({message}).',
    'live.record.closeConfirm': 'The recording is still running. Stop it and close the Live Studio?',
  },
  pl: {
    'live.record.title': 'Nagrywanie',
    'live.record.start': 'Rozpocznij nagrywanie',
    'live.record.starting': 'Nagrywanie się rozpoczyna …',
    'live.record.stop': 'Zakończ nagrywanie',
    'live.record.stopping': 'Zamykanie plików …',
    'live.record.pause': 'Pauza',
    'live.record.resume': 'Wznów',
    'live.record.rec': 'REC',
    'live.record.paused': 'Wstrzymane',
    'live.record.waiting': 'Oczekiwanie na pierwszą klatkę …',
    'live.record.formats': 'Nagrywaj',
    'live.record.formats.primary': 'Format główny ({name})',
    'live.record.formats.both': 'Wszystkie formaty transmisji, każdy w osobnym pliku',
    'live.record.formats.one': 'Aktywny jest tylko jeden format: jeden plik.',
    'live.record.folderPick': 'Wybierz folder …',
    'live.record.folderReset': 'Folder domyślny',
    'live.record.free': 'wolne: {free}',
    'live.record.remaining': 'Miejsca na około {time}',
    'live.record.lowDisk': 'Mało miejsca na dysku: poniżej {stop} nagrywanie zakończy się samo.',
    'live.record.dropped': 'Nie udało się zapisać na czas {n|fragmentu|fragmentów|fragmentów}.',
    'live.record.halted': 'Wyjście {format} zatrzymane: jego nagranie ma tylko dźwięk, dopóki nie zostanie wznowione.',
    'live.record.haltedResume': 'Wznów wyjście',
    'live.record.haltedOnly': 'Nie można nadawać: wyjście celów jest zatrzymane. Najpierw je wznów.',
    'live.record.files': 'Ostatnie nagranie',
    'live.record.reveal.macos': 'Pokaż w Finderze',
    'live.record.reveal.windows': 'Pokaż w Eksploratorze',
    'live.record.reveal.linux': 'Pokaż w folderze',
    'live.record.onlyRecording': 'Tylko nagrywanie, bez transmisji',
    'live.record.lessThanMinute': 'mniej niż 1 minutę',
    'live.record.minutes': '{m} min',
    'live.record.hoursMinutes': '{h} godz. {m} min',
    'live.record.stoppedDiskFull': 'Nagrywanie zostało zakończone: dysk jest prawie pełny. Plik został w całości zapisany.',
    'live.record.stoppedError': 'Nagrywanie zostało zakończone: nie udało się dalej zapisywać pliku ({message}).',
    'live.record.ended': 'Nagrywanie zostało zakończone: {message}',
    'live.record.err.lowDisk': 'Za mało miejsca na dysku do nagrywania (wolne: {free}). Zwolnij miejsce lub wybierz inny folder.',
    'live.record.err.other': 'Nagrywanie nie powiodło się ({message}).',
    'live.record.closeConfirm': 'Nagrywanie nadal trwa. Zakończyć je i zamknąć Studio na żywo?',
  },
});
