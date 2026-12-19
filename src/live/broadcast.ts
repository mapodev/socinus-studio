/**
 * Going live and ending a broadcast (W3, docs/livestream/PLAN.md §9), on the studio store. Shared
 * by the Go live button, the engine (encoders failed), the health poll (every destination gave
 * up) and the close request of the window.
 */
import { errorText } from '../app/userData';
import { liveApi, preachingApi, type LiveSessionStatus } from '../ipc/api';
import { dateLabel } from '../panels/preachinglog/chapters';
import { SessionRecorder } from '../panels/preachinglog/recorder';
import { AUDIO, videoSettings } from './encode';
import { liveErrorText } from './errors';
import type { LiveStore, Speech } from './store';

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

/** Health while live. When every destination has given up (refused key, no connection for 10 min), the broadcast ends and their error stays visible. */
export function applyStatus(store: LiveStore, sp: Speech, s: LiveSessionStatus | null): void {
  store.setState({ status: s });
  const dests = s?.destinations ?? [];
  if (store.getState().phase !== 'live' || dests.length === 0 || !dests.every((d) => d.state === 'stopped')) return;
  const error = dests.find((d) => d.error)?.error;
  void endBroadcast(store, sp, sp.t('live.broadcastEnded', { message: error ? liveErrorText(error, sp.t) : sp.t('live.state.stopped') }));
}

/** Starts the session in Rust, then the encoders; on air once both run. */
export async function goLive(store: LiveStore, sp: Speech): Promise<void> {
  const { engine, settings } = store.getState();
  const dest = settings.config.destinations[0];
  if (!engine || !dest) return;
  const video = videoSettings(settings.config.video);
  store.setState({ phase: 'starting', message: null });
  try {
    await liveApi.start({
      outputs: [{ format: 'landscape', width: video.width, height: video.height, fps: video.fps, videoKbps: video.kbps }],
      audioKbps: AUDIO.kbps,
      sampleRate: engine.sampleRate,
      channels: AUDIO.channels,
      destinations: [dest.id],
    });
  } catch (e) {
    store.setState({ message: liveErrorText(e, sp.t), phase: 'off' });
    return;
  }
  try {
    await engine.startEncoding(video);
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
