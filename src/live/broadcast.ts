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
import { addTexts } from '../app/i18n';
import { errorText } from '../app/userData';
import { liveApi, liveRecordApi, preachingApi, type LiveSessionStatus, type LiveSettings } from '../ipc/api';
import { dateLabel } from '../panels/preachinglog/chapters';
import { SessionRecorder } from '../panels/preachinglog/recorder';
import { broadcastOver, goLiveFormats, goLiveIds } from './destinations';
import { AUDIO } from './encode';
import { primaryVideo, startOutputs } from './engine/composition';
import type { FailCause, LiveEngine } from './engine';
import { liveErrorText } from './errors';
import { activeFormats, type LiveShow } from './scene/model';
import { changeConfig } from './settingsQueue';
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

/**
 * The window closes or the app quits while a session runs: the encoders stop (bounded,
 * `WORKER_REPLY_MS`) and every batch still on its way is handed to Rust first, so the stream and
 * the recording end with the last seconds encoded instead of losing them (QA 2026-12-19). Rust
 * stops the session afterwards (`live_close`, or on exit). A failure is only logged: the window
 * goes away anyway.
 */
export async function flushForExit(store: LiveStore): Promise<void> {
  const { engine } = store.getState();
  if (!engine || !encoding(store)) return;
  try {
    await engine.stopEncoding();
  } catch (e) {
    console.warn('[live] flush before closing:', e);
  }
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
  if (recording) endingBoth.add(store);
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
    endingBoth.delete(store);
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
  if (ids.length === 0) return true;
  try {
    await changeConfig(store, (config) => {
      if (!config.destinations.some((d) => ids.includes(d.id) && d.enabled !== enabled)) return config;
      // Marked before saving them off, so a crash right after never leaves them off unmarked.
      if (!enabled) markTurnedOff(ids, true);
      return { ...config, destinations: config.destinations.map((d) => (ids.includes(d.id) ? { ...d, enabled } : d)) };
    });
    if (enabled) markTurnedOff(ids, false);
    return true;
  } catch (e) {
    if (!enabled) markTurnedOff(ids, false);
    store.setState({ message: liveErrorText(e, sp.t) });
    return false;
  }
}

/**
 * Destinations this module turned off for a stopped output are saved off (Rust stops a destination
 * only through the settings) and turned on again when the output resumes or the broadcast ends. A
 * crash or power loss in between would leave them off for good (QA1 #12): they are also kept in
 * `localStorage`, and the studio turns them on again when it opens (`restoreTurnedOff`).
 */
export const TURNED_OFF_KEY = 'sozzini.live.turnedOffForHalt';

function turnedOff(): string[] {
  try {
    const list: unknown = JSON.parse(globalThis.localStorage?.getItem(TURNED_OFF_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function markTurnedOff(ids: readonly string[], off: boolean): void {
  if (ids.length === 0 || typeof localStorage === 'undefined') return;
  const now = turnedOff();
  const next = off ? [...new Set([...now, ...ids])] : now.filter((id) => !ids.includes(id));
  try {
    if (next.length > 0) localStorage.setItem(TURNED_OFF_KEY, JSON.stringify(next));
    else localStorage.removeItem(TURNED_OFF_KEY);
  } catch {
    // Storage full or off: nothing to restore after a crash, as before.
  }
}

/**
 * When the studio opens (no session runs then): destinations a stopped output turned off before
 * the app went down are turned on again. Resolves with the settings to start from.
 */
export async function restoreTurnedOff(settings: LiveSettings): Promise<LiveSettings> {
  const ids = turnedOff();
  if (ids.length === 0) return settings;
  const config = settings.config;
  if (!config.destinations.some((d) => ids.includes(d.id) && !d.enabled)) {
    markTurnedOff(ids, false);
    return settings;
  }
  try {
    const saved = await liveApi.setSettings({ ...config, destinations: config.destinations.map((d) => (ids.includes(d.id) ? { ...d, enabled: true } : d)) });
    markTurnedOff(ids, false);
    return saved;
  } catch (e) {
    console.warn('[live] destinations turned off for a stopped output could not be turned on again:', e);
    return settings;
  }
}

/** Broadcasts being ended together with their recording (`endBroadcast`): nothing encodes on. */
const endingBoth = new WeakSet<LiveStore>();

/**
 * Encoders run for the stream or for a recording off air: an output can stop and resume, a failed
 * engine is made again. Also while a stream joins a running recording (`starting`) or leaves it
 * (`stopping`): the recording goes on through both.
 */
function encoding(store: LiveStore): boolean {
  const state = store.getState();
  if (state.phase === 'live' || state.phase === 'recording') return true;
  return state.phase !== 'off' && keepsRecording(state) && !endingBoth.has(store);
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
  if (!encoding(store) || state.halted.some((h) => h.format === format)) return;
  const destinations = state.phase === 'live' ? state.settings.config.destinations.filter((d) => d.enabled && d.output === format).map((d) => d.id) : [];
  store.setState((s) => ({ halted: [...s.halted, { format, reason, destinations }] }));
  await setEnabled(store, sp, destinations, false);
}

/**
 * Encodes a stopped output again (from a key frame) and turns its destinations on again. False
 * when it is not stopped, not live, or the encoder could not start (the message line says why).
 */
export async function resumeOutput(store: LiveStore, sp: Speech, format: string): Promise<boolean> {
  const { engine, halted } = store.getState();
  const h = halted.find((x) => x.format === format);
  if (!h || !engine || !encoding(store)) return false;
  // Out of the list while resuming, so a second request (a destination turned on) does nothing.
  store.setState((s) => ({ halted: s.halted.filter((x) => x !== h) }));
  const r = await engine.resumeOutput(format);
  if (!r.ok) {
    if (encoding(store)) store.setState((s) => ({ halted: [...s.halted, h], message: sp.t('live.encoderFailed', { message: liveErrorText(r.error ?? '', sp.t) }) }));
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
 * The engine cannot go on (encoders gave up, worker died, pushes refused). On air or recording, an
 * engine that failed while the Rust session is fine (`worker`, `encoder`) is made again and
 * continues the session (`restartEngine`); refused pushes, or failures beyond the restart budget,
 * stop the stream and the recording (Rust side too) and say why.
 */
export function engineFailed(store: LiveStore, sp: Speech, m: string, cause: FailCause = 'worker'): void {
  if (encoding(store)) {
    void (cause === 'push' ? endAfterFailure(store, sp, m) : restartEngine(store, sp, m));
    return;
  }
  const phase = store.getState().phase;
  if (phase === 'off') {
    // Nothing was on air: say what failed and make a new engine, so the preview and the editor
    // work again (a dead engine drops every scene change). At most one new engine per
    // REBUILD_GAP_MS, so an engine that cannot start at all does not loop; a failure within the
    // gap gets its new engine when the gap is over (if the engine is still dead then).
    const now = Date.now();
    const last = offAirRebuilds.get(store) ?? -Infinity;
    const again = now - last >= REBUILD_GAP_MS;
    if (again) offAirRebuilds.set(store, now);
    else if (!laterRebuilds.has(store)) {
      laterRebuilds.add(store);
      setTimeout(
        () => {
          laterRebuilds.delete(store);
          const s = store.getState();
          if (s.phase !== 'off' || (s.engine && !s.engine.closed)) return;
          offAirRebuilds.set(store, Date.now());
          store.setState((st) => ({ engineKey: st.engineKey + 1 }));
        },
        last + REBUILD_GAP_MS - now,
      );
    }
    store.setState((s) => ({ message: sp.t('live.error', { message: liveErrorText(m, sp.t) }), ...(again ? { engineKey: s.engineKey + 1 } : {}) }));
    return;
  }
  const why = sp.t('live.broadcastEnded', { message: liveErrorText(m, sp.t) });
  if (phase !== 'starting') return store.setState({ message: why });
  void endBroadcast(store, sp, why, true);
}

/** The stream and the recording end after a failure the engine restart could not mend. */
async function endAfterFailure(store: LiveStore, sp: Speech, m: string): Promise<void> {
  // A stream that is ending already leaves its recording behind: that ends then.
  if (store.getState().phase === 'stopping') await stopped(store);
  const phase = store.getState().phase;
  if (phase === 'recording') await endRecordingOnly(store, sp, sp.t('live.record.ended', { message: liveErrorText(m, sp.t) }));
  else if (phase !== 'off') await endBroadcast(store, sp, sp.t('live.broadcastEnded', { message: liveErrorText(m, sp.t) }), true);
}

/** Resolves when phase `stopping` is over. */
function stopped(store: LiveStore): Promise<void> {
  return new Promise((resolve) => {
    const off = store.subscribe((s) => {
      if (s.phase === 'stopping') return;
      off();
      resolve();
    });
  });
}

/** Engines made again while on air at most within `ENGINE_RESTART_WINDOW_MS`; one more failure ends the broadcast. */
export const ENGINE_RESTARTS = 3;
export const ENGINE_RESTART_WINDOW_MS = 10 * 60_000;
const engineRestarts = new WeakMap<LiveStore, number[]>();
const restarting = new WeakSet<LiveStore>();
/**
 * A failure reported while a restart runs (`restartEngine`): the restart takes it up once its new
 * engine resumed the stopped outputs, so a new engine that dies meanwhile is not left dead on air
 * (QA2 Live #2).
 */
const failedWhileRestarting = new WeakMap<LiveStore, string>();

/** Takes one engine restart; false when the budget of the window is spent. */
function takeRestart(store: LiveStore): boolean {
  const now = Date.now();
  const recent = (engineRestarts.get(store) ?? []).filter((t) => now - t < ENGINE_RESTART_WINDOW_MS);
  if (recent.length >= ENGINE_RESTARTS) return false;
  engineRestarts.set(store, [...recent, now]);
  return true;
}

/**
 * The engine failed on air or while recording (GPU context lost when a projector is plugged in, the
 * worker died, the encoders gave up), QA1 #3: a new engine is made (the preview's next one) and
 * continues the Rust session with the old clock, so the destinations go on at its first key frame
 * and the recording continues (a new part where the configuration changed). Ends the stream only
 * when the engines keep failing (`ENGINE_RESTARTS` within `ENGINE_RESTART_WINDOW_MS`) or a new
 * engine cannot start. A failure while one restart runs belongs to it: until the new engine is
 * there it is the old engine's (or ends that start, which the loop retries); after that it is the
 * new engine's and is taken up when the stopped outputs are resumed.
 */
async function restartEngine(store: LiveStore, sp: Speech, first: string): Promise<void> {
  if (restarting.has(store)) {
    failedWhileRestarting.set(store, first);
    return;
  }
  const old = store.getState().engine;
  const originMs = old?.encodingOrigin ?? null;
  const sampleRate = old?.encodingSampleRate ?? null;
  if (!old || originMs === null || sampleRate === null) return endAfterFailure(store, sp, first);
  restarting.add(store);
  try {
    let reason = first;
    let failed: LiveEngine = old;
    for (;;) {
      // The broadcast ended meanwhile (its end cancels a start under way): nothing to continue.
      if (!encoding(store)) return;
      if (!takeRestart(store)) return await endAfterFailure(store, sp, reason);
      store.setState((s) => ({ message: sp.t('live.engineRestarting', { message: liveErrorText(reason, sp.t) }), engineKey: s.engineKey + 1 }));
      const next = await engineAfter(store, failed, true);
      if (!encoding(store)) return;
      if (!next) {
        reason = '[live] engine timeout: start';
        continue;
      }
      // Failures reported so far were the old engine's; from here on they are this one's.
      failedWhileRestarting.delete(store);
      try {
        await next.startEncoding(startOutputs(store.getState().show), { originMs, sampleRate });
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
        failed = next;
        continue;
      }
      // The broadcast ended while the new engine started: it encodes for nothing.
      if (!encoding(store)) {
        await next.stopEncoding().catch(() => undefined);
        return;
      }
      store.setState({ message: sp.t('live.engineRestarted') });
      // The new encoders run every output at its own size: a stopped one runs again.
      for (const h of store.getState().halted) await resumeOutput(store, sp, h.format);
      // The new engine failed meanwhile (each resume waits up to the worker's reply time): one
      // more restart within the budget, or the end of the stream.
      const later = failedWhileRestarting.get(store);
      if (later === undefined) return;
      failedWhileRestarting.delete(store);
      reason = later;
      failed = next;
    }
  } finally {
    restarting.delete(store);
    failedWhileRestarting.delete(store);
  }
}

/** Least time between two engines made after failures off air (`engineFailed`). */
export const REBUILD_GAP_MS = 10_000;
const offAirRebuilds = new WeakMap<LiveStore, number>();
/** Stores with a new engine planned for the end of the gap. */
const laterRebuilds = new WeakSet<LiveStore>();

/** Recordings being ended (`endRecordingOnly`): a second request waits for nothing and does nothing. */
const endingRecordings = new WeakSet<LiveStore>();

/**
 * Ends a recording off air (record-only): the encoders stop first (their last packets still go
 * into the file), then Rust closes the files and the session. A closed engine is replaced.
 */
export async function endRecordingOnly(store: LiveStore, sp: Speech, why: string | null): Promise<void> {
  // A double click on "Stop recording" or the status poll's stop at the same moment: one end only,
  // or the second would close the files before the first one's last batches arrived.
  if (endingRecordings.has(store)) return;
  endingRecordings.add(store);
  try {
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
  } finally {
    endingRecordings.delete(store);
  }
}

/**
 * Health while live. When no destination is on air any more (each gave up — refused key, no
 * connection for 10 min — or was turned off), the broadcast ends and the error stays visible.
 */
export function applyStatus(store: LiveStore, sp: Speech, s: LiveSessionStatus | null): void {
  // A poll that answers after the stream ended would bring back its destinations' states.
  const phase = store.getState().phase;
  if (phase === 'off' || phase === 'recording') return;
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

/** Going live is possible now (the Go live button's condition). */
export function canGoLive(s: LiveState): boolean {
  return !s.showLoading && (s.phase === 'off' || (s.phase === 'recording' && s.recording?.step === 'on')) && readyDestinations(s).length > 0;
}

/**
 * Starts the session in Rust, then the encoders; on air once both run. While recording off air the
 * encoders run already: the destinations of the encoded formats join the recording's session.
 */
export async function goLive(store: LiveStore, sp: Speech): Promise<void> {
  const state = store.getState();
  const { engine } = state;
  const destinations = readyDestinations(state);
  if (!engine || state.showLoading || destinations.length === 0) return;
  if (state.phase === 'recording') return joinRecording(store, sp, destinations);
  if (state.phase !== 'off') return;
  // The routed formats go on air; the compositor follows the show at once (store subscription),
  // and the engine checks it encodes exactly these outputs.
  const show = withOnAir(state.show, outputFormats(state));
  if (show !== state.show) store.setState({ show });
  const outputs = startOutputs(show);
  store.setState({ phase: 'starting', message: null });
  // Another first format (e.g. only a 9:16 destination is ready) changes the frame size: the
  // preview replaces the engine, and the old one would drop the start and time out.
  const current = await engineAfter(store, engine, frameKey(state.show) !== frameKey(show));
  if (!current) {
    store.setState({ message: sp.t('live.encoderFailed', { message: liveErrorText('[live] engine timeout: start', sp.t) }), phase: 'off' });
    return;
  }
  return startBroadcast(store, sp, current, outputs, destinations);
}

/** Primary frame size and rate of a show: the engine is made for these (`PreviewPanel`). */
function frameKey(show: LiveShow): string {
  const v = primaryVideo(show);
  return `${v.width}x${v.height}@${v.fps}`;
}

/** Longest wait for the preview's new engine after the frame size changed. */
export const ENGINE_SWAP_MS = 3000;

/** The engine to start: `engine`, or with `replaced` the preview's next one (null when none came). */
async function engineAfter(store: LiveStore, engine: LiveEngine, replaced: boolean): Promise<LiveEngine | null> {
  if (!replaced) return engine;
  const until = Date.now() + ENGINE_SWAP_MS;
  for (;;) {
    const e = store.getState().engine;
    if (e && e !== engine && !e.closed) return e;
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function startBroadcast(store: LiveStore, sp: Speech, engine: LiveEngine, outputs: ReturnType<typeof startOutputs>, destinations: string[]): Promise<void> {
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
  // Starting before the first await: a second click finds the phase taken.
  store.setState({ phase: 'starting', message: null });
  if (off.length > 0) {
    if (!(await setEnabled(store, sp, off.map((d) => d.id), false))) return store.setState({ phase: store.getState().recording ? 'recording' : 'off' });
    store.setState((s) => ({ halted: s.halted.map((h) => ({ ...h, destinations: off.filter((d) => d.output === h.format).map((d) => d.id) })) }));
  }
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

addTexts({
  de: {
    'live.engineRestarting': 'Die Bildverarbeitung ist ausgefallen ({message}). Sie wird neu gestartet, die Sendung läuft weiter.',
    'live.engineRestarted': 'Die Bildverarbeitung wurde neu gestartet. Die Sendung läuft weiter.',
  },
  en: {
    'live.engineRestarting': 'The picture engine failed ({message}). It is being restarted; the broadcast goes on.',
    'live.engineRestarted': 'The picture engine was restarted. The broadcast goes on.',
  },
  pl: {
    'live.engineRestarting': 'Przetwarzanie obrazu uległo awarii ({message}). Jest uruchamiane ponownie, transmisja trwa dalej.',
    'live.engineRestarted': 'Przetwarzanie obrazu zostało uruchomione ponownie. Transmisja trwa dalej.',
  },
});
