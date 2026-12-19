/**
 * Going live and ending a broadcast (W3, docs/livestream/PLAN.md §9), on the studio store. Shared
 * by the Go live button, the engine (encoders failed), the health poll (every destination gave
 * up) and the close request of the window.
 */
import { errorText } from '../app/userData';
import { liveApi, preachingApi, type LiveSessionStatus } from '../ipc/api';
import { dateLabel } from '../panels/preachinglog/chapters';
import { SessionRecorder } from '../panels/preachinglog/recorder';
import { broadcastOver, goLiveFormats, goLiveIds } from './destinations';
import { AUDIO } from './encode';
import { startOutputs } from './engine/composition';
import { liveErrorText } from './errors';
import { activeFormats, type LiveShow } from './scene/model';
import type { LiveState, LiveStore, Speech } from './store';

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
 * Ends the broadcast: the encoder stops (bounded, `WORKER_REPLY_MS`) and Rust stops publishing
 * whatever the encoder did. `why` (already translated) wins over errors of the stop itself. A
 * closed engine is replaced afterwards, so the preview comes back.
 */
export async function endBroadcast(store: LiveStore, sp: Speech, why: string | null): Promise<void> {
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
  }
  store.setState({ status: null, phase: 'off' });
  if (why) store.setState({ message: why });
  else if (problem) store.setState({ message: liveErrorText(problem, sp.t) });
  if (engine?.closed) store.setState((s) => ({ engineKey: s.engineKey + 1 }));
  await finishSession(store, sp, true);
}

/** The engine cannot go on (encoders gave up, worker died, pushes refused): stop the stream (Rust side too) and say why. */
export function engineFailed(store: LiveStore, sp: Speech, m: string): void {
  const why = sp.t('live.broadcastEnded', { message: liveErrorText(m, sp.t) });
  const phase = store.getState().phase;
  if (phase !== 'live' && phase !== 'starting') return store.setState({ message: why });
  void endBroadcast(store, sp, why);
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
 * a ready destination is routed to, `goLiveFormats`), else the ones on air since going live.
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

/** Starts the session in Rust, then the encoders; on air once both run. */
export async function goLive(store: LiveStore, sp: Speech): Promise<void> {
  const state = store.getState();
  const { engine } = state;
  const destinations = readyDestinations(state);
  if (!engine || destinations.length === 0) return;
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
