/**
 * Going live and ending a broadcast (W3, docs/livestream/PLAN.md §9), on the studio store. Shared
 * by the Go live button, the engine (encoders failed), the health poll (every destination gave
 * up) and the close request of the window. Also an output stopped while live (package I): its
 * destinations are turned off and on again (`outputHalted`, `resumeOutput`).
 *
 * With a recording (package K, `record.ts`) the encoders may already run: going live then joins
 * the recording's session, and ending the stream leaves the encoders and the recording running
 * (phase `recording`). Only a failing engine ends both. An output stopped while recording stays
 * stopped for the recording until "Resume"; its destinations stay off when going live meanwhile.
 */
import { errorText } from '../app/userData';
import { liveApi, liveRecordApi, preachingApi, type LiveSessionStatus } from '../ipc/api';
import { dateLabel } from '../panels/preachinglog/chapters';
import { SessionRecorder } from '../panels/preachinglog/recorder';
import { broadcastOver, goLiveFormats, goLiveIds } from './destinations';
import { AUDIO } from './encode';
import { startOutputs } from './engine/composition';
import { liveErrorText } from './errors';
import { activeFormats, type LiveShow } from './scene/model';
import type { HaltedOutput, LiveState, LiveStore, Speech } from './store';

/**
 * Saves the session log of the broadcast that just ended in the preaching log (nothing for a short
 * test or when no verse was shown); with `show`, its outputs dialog opens.
 */
export async function finishSession(store: LiveStore, sp: Speech, show: boolean): Promise<void> {
  const recorder = store.getState().recorder;
  store.setState({ recorder: null });
  const input = recorder?.finish(Date.now(), 'stream', sp.t('preaching.streamTitle', { date: dateLabel(recorder.startedAt, sp.uiLang) }));
  if (!input) return;
  try {
    const entry = await preachingApi.save(input);
    if (show) store.setState({ session: entry });
  } catch (e) {
    store.setState({ message: errorText(e, sp.t) });
  }
}

/**
 * Closes the recording (package K): Rust writes the end of its files and ends a session that is not
 * on air; the files stay in the store for "Show in Finder". The encoders are the caller's.
 */
export async function closeRecording(store: LiveStore, sp: Speech): Promise<void> {
  const recording = store.getState().recording;
  if (!recording || recording.step === 'stopping') return;
  store.setState({ recording: { ...recording, step: 'stopping' } });
  try {
    const result = await liveRecordApi.stop();
    store.setState({ recordedFiles: result.files });
  } catch (e) {
    store.setState({ message: liveErrorText(e, sp.t) });
  }
  store.setState({ recording: null });
}

/** A recording runs (or starts) and goes on when the stream ends. */
function keepsRecording(state: LiveState): boolean {
  return state.recording !== null && state.recording.step !== 'stopping';
}

/**
 * Ends the broadcast: the encoder stops (bounded, `WORKER_REPLY_MS`) and Rust stops publishing
 * whatever the encoder did. `why` (already translated) wins over errors of the stop itself. A
 * closed engine is replaced afterwards, so the preview comes back. While recording, only the
 * stream ends (`withRecording` ends the recording too: the engine failed).
 */
export async function endBroadcast(store: LiveStore, sp: Speech, why: string | null, withRecording = false): Promise<void> {
  const recording = keepsRecording(store.getState());
  if (recording && !withRecording) return endStreamOnly(store, sp, why);
  store.setState({ phase: 'stopping' });
  const engine = store.getState().engine;
  let problem: unknown = null;
  try {
    await engine?.stopEncoding();
  } catch (e) {
    problem = e;
  } finally {
    try {
      await liveApi.stop();
    } catch (e) {
      problem ??= e;
    }
    if (recording) await closeRecording(store, sp);
  }
  store.setState({ status: null, phase: 'off' });
  if (why) store.setState({ message: why });
  else if (problem) store.setState({ message: liveErrorText(problem, sp.t) });
  if (engine?.closed) store.setState((s) => ({ engineKey: s.engineKey + 1 }));
  await restoreHalted(store, sp);
  await finishSession(store, sp, true);
}

/**
 * Turns destinations on or off in the saved settings (the destination panel's way, J): while
 * live, Rust stops each one turned off (`stop_destination`) and starts each one turned on (it
 * rejoins at the next key frame). Ids that are gone are skipped. False when saving failed.
 */
async function setEnabled(store: LiveStore, sp: Speech, ids: readonly string[], enabled: boolean): Promise<boolean> {
  const config = store.getState().settings.config;
  if (!config.destinations.some((d) => ids.includes(d.id) && d.enabled !== enabled)) return true;
  try {
    const saved = await liveApi.setSettings({ ...config, destinations: config.destinations.map((d) => (ids.includes(d.id) ? { ...d, enabled } : d)) });
    store.setState({ settings: saved });
    return true;
  } catch (e) {
    store.setState({ message: liveErrorText(e, sp.t) });
    return false;
  }
}

/** Encoders run for the stream or for a recording off air: an output can stop and resume. */
function encoding(phase: LiveState['phase']): boolean {
  return phase === 'live' || phase === 'recording';
}

/**
 * The worker stopped output `format` while live (the lag fallback, or its encoder failed again):
 * its destinations would get sound only, so the ones that are on are turned off and remembered in
 * `store.halted`. `resumeOutput` or the end of the broadcast turns them on again. While recording
 * off air nothing is on air: the output is only remembered (the recording's file of it gets
 * sound only until "Resume").
 */
export async function outputHalted(store: LiveStore, sp: Speech, format: string, reason: HaltedOutput['reason']): Promise<void> {
  const state = store.getState();
  if (!encoding(state.phase) || state.halted.some((h) => h.format === format)) return;
  const destinations = state.phase === 'live' ? state.settings.config.destinations.filter((d) => d.enabled && d.output === format).map((d) => d.id) : [];
  store.setState((s) => ({ halted: [...s.halted, { format, reason, destinations }] }));
  await setEnabled(store, sp, destinations, false);
}

/**
 * Encodes a stopped output again (from a key frame) and turns its destinations on again. False
 * when it is not stopped, not live, or the encoder could not start (the message line says why).
 */
export async function resumeOutput(store: LiveStore, sp: Speech, format: string): Promise<boolean> {
  const { engine, phase, halted } = store.getState();
  const h = halted.find((x) => x.format === format);
  if (!h || !engine || !encoding(phase)) return false;
  // Out of the list while resuming, so a second request (a destination turned on) does nothing.
  store.setState((s) => ({ halted: s.halted.filter((x) => x !== h) }));
  const r = await engine.resumeOutput(format);
  if (!r.ok) {
    if (encoding(store.getState().phase)) store.setState((s) => ({ halted: [...s.halted, h], message: sp.t('live.encoderFailed', { message: liveErrorText(r.error ?? '', sp.t) }) }));
    // The broadcast ended meanwhile: its end did not see these destinations.
    else await setEnabled(store, sp, h.destinations, true);
    return false;
  }
  await setEnabled(store, sp, h.destinations, true);
  return true;
}

/** After the broadcast: the destinations a stopped output turned off are on again for the next one. */
async function restoreHalted(store: LiveStore, sp: Speech): Promise<void> {
  const ids = store.getState().halted.flatMap((h) => h.destinations);
  store.setState({ halted: [] });
  if (ids.length > 0) await setEnabled(store, sp, ids, true);
}

/** Ends the stream while the recording goes on: the encoders keep running for it. */
async function endStreamOnly(store: LiveStore, sp: Speech, why: string | null): Promise<void> {
  store.setState({ phase: 'stopping' });
  let problem: unknown = null;
  try {
    await liveApi.stop();
  } catch (e) {
    problem = e;
  }
  store.setState({ status: null, phase: 'recording' });
  if (why) store.setState({ message: why });
  else if (problem) store.setState({ message: liveErrorText(problem, sp.t) });
  // Stopped outputs stay stopped for the recording; their destinations are on for the next broadcast.
  const ids = store.getState().halted.flatMap((h) => h.destinations);
  store.setState((s) => ({ halted: s.halted.map((h) => ({ ...h, destinations: [] })) }));
  if (ids.length > 0) await setEnabled(store, sp, ids, true);
  await finishSession(store, sp, true);
}

/**
 * The engine cannot go on (encoders gave up, worker died, pushes refused): stop the stream and the
 * recording (Rust side too) and say why.
 */
export function engineFailed(store: LiveStore, sp: Speech, m: string): void {
  const phase = store.getState().phase;
  if (phase === 'recording') {
    void endRecordingOnly(store, sp, sp.t('live.record.ended', { message: liveErrorText(m, sp.t) }));
    return;
  }
  const why = sp.t('live.broadcastEnded', { message: liveErrorText(m, sp.t) });
  if (phase !== 'live' && phase !== 'starting') return store.setState({ message: why });
  void endBroadcast(store, sp, why, true);
}

/**
 * Ends a recording off air (record-only): the encoders stop first (their last packets still go
 * into the file), then Rust closes the files and the session. A closed engine is replaced.
 */
export async function endRecordingOnly(store: LiveStore, sp: Speech, why: string | null): Promise<void> {
  const { engine } = store.getState();
  let problem: unknown = null;
  try {
    await engine?.stopEncoding();
  } catch (e) {
    problem = e;
  }
  await closeRecording(store, sp);
  store.setState({ phase: 'off' });
  await restoreHalted(store, sp);
  if (why) store.setState({ message: why });
  else if (problem) store.setState({ message: liveErrorText(problem, sp.t) });
  if (engine?.closed) store.setState((s) => ({ engineKey: s.engineKey + 1 }));
}

/**
 * Health while live. When no destination is on air any more (each gave up — refused key, no
 * connection for 10 min — or was turned off), the broadcast ends and the error stays visible.
 */
export function applyStatus(store: LiveStore, sp: Speech, s: LiveSessionStatus | null): void {
  store.setState({ status: s });
  const dests = s?.destinations ?? [];
  if (store.getState().phase !== 'live' || !broadcastOver(dests)) return;
  const error = dests.find((d) => d.state === 'stopped' && d.error)?.error;
  const why = error ? liveErrorText(error, sp.t) : sp.t(dests.some((d) => d.state === 'stopped') ? 'live.state.stopped' : 'live.dest.allOff');
  void endBroadcast(store, sp, sp.t('live.broadcastEnded', { message: why }));
}

/**
 * Canvas formats of the broadcast: off air the ones a broadcast started now encodes (every format
 * a ready destination is routed to, `goLiveFormats`), else the ones encoded since going live or
 * since a recording started (phase `recording`).
 */
export function outputFormats(state: LiveState): string[] {
  if (state.phase === 'off') return goLiveFormats(state.settings.config, state.settings.keys, state.show.formats);
  return activeFormats(state.show).map((f) => f.id);
}

/** Destinations of the broadcast: enabled, with server and key, routed to one of its formats. */
export function readyDestinations(state: LiveState): string[] {
  return goLiveIds(state.settings.config, state.settings.keys, outputFormats(state));
}

/** `show` with exactly the formats `ids` on air (the same show when nothing changes). */
function withOnAir(show: LiveShow, ids: readonly string[]): LiveShow {
  if (show.formats.every((f) => f.active === ids.includes(f.id))) return show;
  return { ...show, formats: show.formats.map((f) => ({ ...f, active: ids.includes(f.id) })) };
}

/**
 * Starts the session in Rust, then the encoders; on air once both run. While recording off air the
 * encoders run already: the destinations of the encoded formats join the recording's session.
 */
export async function goLive(store: LiveStore, sp: Speech): Promise<void> {
  const state = store.getState();
  const { engine } = state;
  const destinations = readyDestinations(state);
  if (!engine || destinations.length === 0) return;
  if (state.phase === 'recording') return joinRecording(store, sp, destinations);
  if (state.phase !== 'off') return;
  // The routed formats go on air; the compositor follows the show at once (store subscription),
  // and the engine checks it encodes exactly these outputs.
  const show = withOnAir(state.show, outputFormats(state));
  if (show !== state.show) store.setState({ show });
  const outputs = startOutputs(show);
  store.setState({ phase: 'starting', message: null });
  try {
    await liveApi.start({ outputs, audioKbps: AUDIO.kbps, sampleRate: engine.sampleRate, channels: AUDIO.channels, destinations });
  } catch (e) {
    store.setState({ message: liveErrorText(e, sp.t), phase: 'off' });
    return;
  }
  try {
    await engine.startEncoding(outputs);
  } catch (e) {
    // The session runs but nothing would feed it: end it before saying why.
    await liveApi.stop().catch(() => undefined);
    store.setState({ message: sp.t('live.encoderFailed', { message: liveErrorText(e, sp.t) }), phase: 'off' });
    if (engine.closed) store.setState((s) => ({ engineKey: s.engineKey + 1 }));
    return;
  }
  // A failure reported while starting has already turned the phase back.
  if (store.getState().phase === 'starting') store.setState({ recorder: new SessionRecorder(Date.now()), session: null, phase: 'live' });
}

/** Goes live on the session of a running recording (the encoders run; their formats stay). */
async function joinRecording(store: LiveStore, sp: Speech, ready: string[]): Promise<void> {
  const state = store.getState();
  if (state.recording?.step !== 'on' || !state.engine) return;
  // An output stopped while recording sends no picture: its destinations are turned off (and
  // remembered, as when it stops live) instead of going on air with sound only.
  const stopped = new Set(state.halted.map((h) => h.format));
  const off = state.settings.config.destinations.filter((d) => ready.includes(d.id) && stopped.has(d.output));
  const destinations = ready.filter((id) => !off.some((d) => d.id === id));
  if (destinations.length === 0) return store.setState({ message: sp.t('live.record.haltedOnly') });
  if (off.length > 0) {
    if (!(await setEnabled(store, sp, off.map((d) => d.id), false))) return;
    store.setState((s) => ({ halted: s.halted.map((h) => ({ ...h, destinations: off.filter((d) => d.output === h.format).map((d) => d.id) })) }));
  }
  store.setState({ phase: 'starting', message: null });
  try {
    await liveApi.start({ outputs: startOutputs(state.show), audioKbps: AUDIO.kbps, sampleRate: state.engine.sampleRate, channels: AUDIO.channels, destinations });
  } catch (e) {
    // The recording may have ended meanwhile (disk full): then nothing encodes any more.
    store.setState({ message: liveErrorText(e, sp.t), phase: store.getState().recording ? 'recording' : 'off' });
    if (off.length > 0) {
      store.setState((s) => ({ halted: s.halted.map((h) => ({ ...h, destinations: [] })) }));
      await setEnabled(store, sp, off.map((d) => d.id), true);
    }
    return;
  }
  if (store.getState().phase === 'starting') store.setState({ recorder: new SessionRecorder(Date.now()), session: null, phase: 'live' });
}
