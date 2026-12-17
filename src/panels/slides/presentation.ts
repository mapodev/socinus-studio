/**
 * Presentation control in a workspace window: opens/closes the presentation window, pushes the
 * current frame whenever the state changes, and handles keys from both windows.
 *
 * Runs once per workspace window (not per panel instance), so a presentation keeps going when the
 * slides panel is hidden behind another tab.
 */
import { emitTo } from '@tauri-apps/api/event';
import { api, inTauri, listenHere } from '../../ipc/api';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorTextNow } from '../../app/userData';
import type { LayoutLabels } from './layout';
import { shownSlides, useSlides } from './store';
import { PresentationLog } from './sessionLog';
import { currentCueLabel, followSlides, initRun, useRun } from '../prompter/run';
import { EV_CLOSED, EV_FRAME, EV_KEY, EV_READY, keyAction, PRESENT_WINDOW, type PresentAction, type PresentFrame } from './sync';

export function slideLabels(): LayoutLabels {
  const lang = useSettings.getState().uiLang;
  return {
    wordmark: translate(lang, 'slides.wordmark'),
    wordStudy: translate(lang, 'slides.wordStudy'),
    quotePending: translate(lang, 'slides.quotePending'),
  };
}

/** The picture of the current state; after the last slide the end screen is black. */
export function currentFrame(): PresentFrame {
  const s = useSlides.getState();
  const slides = shownSlides(s);
  const end = s.current >= slides.length;
  return {
    slide: end ? null : (slides[s.current] ?? null),
    style: s.deck.style,
    theme: s.deck.theme,
    format: s.deck.format,
    labels: slideLabels(),
    blackout: s.blackout || end,
  };
}

function sendFrame(): void {
  if (!useSlides.getState().presenting) return;
  emitTo(PRESENT_WINDOW, EV_FRAME, currentFrame()).catch(() => undefined);
}

export async function startPresentation(): Promise<void> {
  if (!inTauri()) return;
  await api.slidesPresentOpen(useSlides.getState().monitor);
  useSlides.getState().setPresenting(true);
  sendFrame();
}

/**
 * Starts the presentation from a button or menu: a failure (a screen unplugged, the window could
 * not be created) is shown as a notice instead of disappearing as an unhandled rejection.
 */
export async function presentOrNotify(): Promise<void> {
  try {
    await startPresentation();
  } catch (e) {
    const lang = useSettings.getState().uiLang;
    useUi.getState().showNotice({ text: translate(lang, 'slides.presentFailed', { error: errorTextNow(e) }), error: true });
  }
}

export async function stopPresentation(): Promise<void> {
  useSlides.getState().setPresenting(false);
  if (inTauri()) await api.slidesPresentClose().catch(() => undefined);
}

export function runAction(action: PresentAction): void {
  const s = useSlides.getState();
  switch (action) {
    case 'next':
      s.step(1);
      break;
    case 'prev':
      s.step(-1);
      break;
    case 'first':
      s.goTo(0);
      break;
    case 'last':
      s.goTo(shownSlides(s).length - 1);
      break;
    case 'blackout':
      s.toggleBlackout();
      break;
    case 'end':
      void stopPresentation();
      break;
  }
}

function editable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

let started = false;

/** Installs the listeners once; safe to call from every panel mount. */
export function initPresentation(): void {
  if (started || !inTauri()) return;
  started = true;
  // Only events meant for this window: another window may run its own presentation.
  listenHere(EV_READY, () => sendFrame()).catch(() => undefined);
  listenHere<string>(EV_KEY, (e) => {
    // The window may show another presenter's pictures (the Bible quiz): its keys are not ours.
    if (!useSlides.getState().presenting) return;
    const action = keyAction(e.payload);
    if (action) runAction(action);
  }).catch(() => undefined);
  listenHere(EV_CLOSED, () => useSlides.getState().setPresenting(false)).catch(() => undefined);
  // Run sheet (A5): the current cue follows the slides of its deck (before the log hears of the
  // slide, so a cue's mark comes before its first slide's).
  initRun();
  useSlides.subscribe((s, prev) => followSlides(s, prev));
  // Session log (A4): every slide shown, saved in the preaching log when the presentation ends;
  // with a run sheet's deck also every cue.
  const log = new PresentationLog(Date.now, undefined, currentCueLabel);
  useRun.subscribe((r, prev) => {
    const id = r.blocks[r.current]?.cueId;
    if (!useSlides.getState().presenting || !id || id === prev.blocks[prev.current]?.cueId) return;
    const label = currentCueLabel();
    if (label) log.cue(label);
  });
  useSlides.subscribe((s, prev) => log.update(s, prev));
  useSlides.subscribe((s, prev) => {
    if (!s.presenting) return;
    if (
      s.presenting !== prev.presenting ||
      s.current !== prev.current ||
      s.blackout !== prev.blackout ||
      s.mode !== prev.mode ||
      s.deck !== prev.deck ||
      s.liveSlides !== prev.liveSlides
    ) {
      sendFrame();
    }
  });
  useSettings.subscribe((s, prev) => {
    if (s.uiLang !== prev.uiLang) sendFrame();
  });
  window.addEventListener('keydown', (e) => {
    if (!useSlides.getState().presenting || e.metaKey || e.ctrlKey || e.altKey) return;
    // In text fields only the page keys of presenter remotes navigate (live mode keeps its input focused).
    if (editable(e.target) && e.key !== 'PageDown' && e.key !== 'PageUp') return;
    const action = keyAction(e.key);
    if (!action) return;
    e.preventDefault();
    runAction(action);
  });
}
