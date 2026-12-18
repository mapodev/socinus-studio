/**
 * The running quiz of a workspace window: presenter state, countdown, and the two outputs —
 * the presentation window of the slides (full screen on a second screen; it paints the quiz
 * pictures as slides and reports keys back) and the Live Studio's lower third ("show on stream").
 *
 * Offline only: no participant devices, no accounts; the host enters the points.
 */
import { emitTo } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { api, emitToWindow, inTauri, listenHere, liveApi, LIVE_QUIZ, type Quiz } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { slideLabels } from '../slides/presentation';
import { useSlides } from '../slides/store';
import { EV_CLOSED, EV_FRAME, EV_KEY, EV_READY, PRESENT_WINDOW, type PresentFrame } from '../slides/sync';
import { presenterLabels } from './labels';
import { frameSlide, initialState, keyAction, reduce, streamCard, type PresenterAction, type PresenterState } from './presenterMachine';

/** Window label of the Live Studio (`live::WINDOW_LABEL`). */
export const LIVE_WINDOW = 'live';
/** The Live Studio may open after the first card: while streaming the card is sent again this often. */
const RESEND_MS = 2000;
const TICK_MS = 200;

interface QuizSession {
  quiz: Quiz | null;
  state: PresenterState | null;
  presenting: boolean;
  streaming: boolean;
  /** Opens the presenter for `quiz` (fresh state). */
  open: (quiz: Quiz) => void;
  /** New content of the open quiz (after an edit); the state stays where it is. */
  setQuiz: (quiz: Quiz) => void;
  act: (a: PresenterAction) => void;
  close: () => void;
  setPresenting: (on: boolean) => void;
  setStreaming: (on: boolean) => void;
}

export const useQuizSession = create<QuizSession>((set, get) => ({
  quiz: null,
  state: null,
  presenting: false,
  streaming: false,
  open: (quiz) => set({ quiz, state: initialState(quiz) }),
  setQuiz: (quiz) =>
    set((s) => {
      if (!s.quiz || !s.state || s.quiz.id !== quiz.id) return { quiz, state: initialState(quiz) };
      const teams = quiz.body.teams.map((_, i) => s.state!.scores[i] ?? 0);
      const index = Math.min(s.state.index, Math.max(0, quiz.body.questions.length - 1));
      return { quiz, state: { ...s.state, scores: teams, index } };
    }),
  act: (a) => {
    const { quiz, state } = get();
    if (!quiz || !state) return;
    const next = reduce(state, quiz, a);
    if (next !== state) set({ state: next });
  },
  close: () => {
    if (get().presenting) void stopPresenting();
    if (get().streaming) void stopStreaming();
    set({ quiz: null, state: null });
  },
  setPresenting: (presenting) => set({ presenting }),
  setStreaming: (streaming) => set({ streaming }),
}));

function lang() {
  return useSettings.getState().uiLang;
}

/** The picture for the presentation window. */
export function currentFrame(): PresentFrame | null {
  const { quiz, state } = useQuizSession.getState();
  if (!quiz || !state) return null;
  const slide = frameSlide(quiz, state, presenterLabels(lang(), quiz));
  return { slide, style: 'paper', theme: 'socinus', format: '16:9', labels: slideLabels(), blackout: slide === null };
}

function sendFrame(): void {
  if (!useQuizSession.getState().presenting) return;
  const frame = currentFrame();
  if (frame) emitTo(PRESENT_WINDOW, EV_FRAME, frame).catch(() => undefined);
}

function sendCard(): void {
  const { quiz, state, streaming } = useQuizSession.getState();
  if (!streaming) return;
  const card = quiz && state ? streamCard(quiz, state, presenterLabels(lang(), quiz)) : null;
  emitToWindow(LIVE_WINDOW, LIVE_QUIZ, card).catch(() => undefined);
}

/** Full screen on another screen (the presentation window of the slides). */
export async function startPresenting(): Promise<void> {
  if (!inTauri()) return;
  // One presentation window: a running slide show gives way to the quiz.
  if (useSlides.getState().presenting) useSlides.getState().setPresenting(false);
  await api.slidesPresentOpen(useSlides.getState().monitor);
  useQuizSession.getState().setPresenting(true);
  sendFrame();
}

export async function stopPresenting(): Promise<void> {
  useQuizSession.getState().setPresenting(false);
  if (inTauri()) await api.slidesPresentClose().catch(() => undefined);
}

/** Puts the current step on the Live Studio's lower third (opens the studio if needed). */
export async function startStreaming(): Promise<void> {
  useQuizSession.getState().setStreaming(true);
  if (inTauri()) await liveApi.open(null);
  sendCard();
}

export async function stopStreaming(): Promise<void> {
  useQuizSession.getState().setStreaming(false);
  if (inTauri()) await emitToWindow(LIVE_WINDOW, LIVE_QUIZ, null).catch(() => undefined);
}

function editable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** Handles a key of the presenter; true when it was one. */
export function presenterKey(key: string): boolean {
  const s = useQuizSession.getState();
  if (!s.quiz || !s.state) return false;
  if (key === 'Escape') {
    if (s.presenting) void stopPresenting();
    return s.presenting;
  }
  const a = keyAction(key);
  if (!a) return false;
  s.act(a);
  return true;
}

let ticker: ReturnType<typeof setInterval> | null = null;
let last = 0;

function syncTicker(running: boolean): void {
  if (running && !ticker) {
    last = Date.now();
    ticker = setInterval(() => {
      const now = Date.now();
      useQuizSession.getState().act({ type: 'tick', ms: now - last });
      last = now;
    }, TICK_MS);
  } else if (!running && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

let started = false;

/** Installs the listeners once per window; safe to call from every panel mount. */
export function initQuizSession(): void {
  if (started) return;
  started = true;
  useQuizSession.subscribe((s, prev) => {
    syncTicker(!!s.state?.running);
    if (s.state !== prev.state || s.quiz !== prev.quiz || s.presenting !== prev.presenting) sendFrame();
    if (s.state !== prev.state || s.quiz !== prev.quiz || s.streaming !== prev.streaming) sendCard();
  });
  // A slide show taking over the presentation window ends the quiz's turn.
  useSlides.subscribe((s, prev) => {
    if (s.presenting && !prev.presenting && useQuizSession.getState().presenting) useQuizSession.getState().setPresenting(false);
  });
  useSettings.subscribe((s, prev) => {
    if (s.uiLang !== prev.uiLang) {
      sendFrame();
      sendCard();
    }
  });
  setInterval(sendCard, RESEND_MS);
  window.addEventListener('keydown', (e) => {
    const s = useQuizSession.getState();
    if (!s.quiz || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return;
    // Keys reach the quiz while it is on a screen or while focus is inside its presenter view.
    const inside = document.activeElement instanceof Element && !!document.activeElement.closest('.quiz-presenter');
    if (!s.presenting && !inside) return;
    if (presenterKey(e.key)) e.preventDefault();
  });
  if (!inTauri()) return;
  // Only events meant for this window: another window may run its own presentation.
  listenHere(EV_READY, () => sendFrame()).catch(() => undefined);
  listenHere<string>(EV_KEY, (e) => {
    if (useQuizSession.getState().presenting) presenterKey(e.payload);
  }).catch(() => undefined);
  listenHere(EV_CLOSED, () => useQuizSession.getState().setPresenting(false)).catch(() => undefined);
}
