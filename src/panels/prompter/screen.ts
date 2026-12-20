/**
 * The teleprompter on a second screen (FEATURES A5), owner side: opens and closes the `prompter`
 * window (full screen on the screen the presentation would not use, like `slides_present_open`),
 * sends it a frame whenever the run changes, and runs the keys and cue reports it sends back.
 */
import { api, emitToWindow, inTauri, listenHere } from '../../ipc/api';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorTextNow } from '../../app/userData';
import { prompterKey } from './model';
import { useRun, type RunState } from './run';
import { EV_P_CLOSED, EV_P_CUE, EV_P_FRAME, EV_P_KEY, EV_P_READY, PROMPTER_WINDOW, type PrompterFrame } from './sync';

export function prompterFrame(r: Pick<RunState, 'title' | 'blocks' | 'current' | 'jump' | 'playing' | 'settings' | 'clock' | 'live'>): PrompterFrame {
  return {
    lang: useSettings.getState().uiLang,
    title: r.title,
    blocks: r.blocks,
    current: r.current,
    jump: r.jump,
    playing: r.playing,
    settings: r.settings,
    clock: r.clock,
    live: r.live,
  };
}

function sendFrame(): void {
  const r = useRun.getState();
  if (!r.screen) return;
  emitToWindow(PROMPTER_WINDOW, EV_P_FRAME, prompterFrame(r)).catch(() => undefined);
}

let started = false;

function init(): void {
  if (started || !inTauri()) return;
  started = true;
  listenHere(EV_P_READY, () => sendFrame()).catch(() => undefined);
  listenHere<string>(EV_P_KEY, (e) => {
    const action = prompterKey(e.payload);
    if (action) useRun.getState().act(action);
  }).catch(() => undefined);
  listenHere<number>(EV_P_CUE, (e) => {
    if (Number.isInteger(e.payload)) useRun.getState().goToCue(e.payload, 'scroll');
  }).catch(() => undefined);
  listenHere(EV_P_CLOSED, () => useRun.getState().setScreen(false)).catch(() => undefined);
  useRun.subscribe((r, prev) => {
    if (!r.screen) return;
    if (r.screen !== prev.screen || r.blocks !== prev.blocks || r.current !== prev.current || r.jump !== prev.jump || r.playing !== prev.playing || r.settings !== prev.settings || r.clock !== prev.clock || r.title !== prev.title || r.live !== prev.live) {
      sendFrame();
    }
  });
  useSettings.subscribe((s, prev) => {
    if (s.uiLang !== prev.uiLang) sendFrame();
  });
}

/** Opens the prompter on a second screen; a failure is shown as a notice. */
export async function openScreen(): Promise<void> {
  if (!inTauri()) return;
  init();
  try {
    await api.prompterOpen(null);
    useRun.getState().setScreen(true);
    sendFrame();
  } catch (e) {
    const lang = useSettings.getState().uiLang;
    useUi.getState().showNotice({ text: translate(lang, 'prompter.screenFailed', { error: errorTextNow(e) }), error: true });
  }
}

export async function closeScreen(): Promise<void> {
  useRun.getState().setScreen(false);
  if (inTauri()) await api.prompterClose().catch(() => undefined);
}
